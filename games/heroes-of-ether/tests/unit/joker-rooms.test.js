"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {JokerEvent}=require("../../src/server/events/joker-event");
const {JokerBattle}=require("../../src/server/events/joker-battle");
test("3001 simultaneous entrants get isolated parties of fifteen and a room-local warmup clock",()=>{
  let now=1000;
  const run={id:"test",manifest:{contentPack:"joker-v1"}};
  const service=new JokerEvent({data:{profiles:{}},transactProfile(){}},{active:()=>run},()=>now);
  const profile=i=>({id:"p"+i,name:"Player "+i,inventory:{},wallet:{}});
  try{
    for(let i=0;i<3001;i++){now+=1;service.join(profile(i),"t"+i);}
    assert.equal(service.rooms.size,201);
    const rooms=[...service.rooms],last=rooms.at(-1);
    assert(rooms.slice(0,-1).every(r=>r.players.length===15));
    assert.equal(service.state(profile(0)).count,15);
    assert.equal(service.state(profile(3000)).count,1);
    assert.equal(service.state(profile(3100)).deadline,last.deadline);
    assert.notEqual(last.deadline,rooms[0].deadline);
    assert.equal(service.positions.size,3001);
    service.leave("p2");assert.equal(service.state(profile(3)).count,14);
    service.join(profile(3000),"t3000");assert.equal(last.players.length,1);
    service.tick();
    assert(rooms.slice(0,-1).every(r=>!r.forming));
    assert(last.forming);assert.equal(service.state(profile(3100)).count,1);
    assert.equal(service.waiting.size,1);
  }finally{service.close();}
});
test("one payment persists until a destination is chosen and retries after opening return the same loot",()=>{
  const {ProfileStore}=require("../../src/server/profiles/profile-store");
  const {mutate,privateView}=require("../../src/server/events/joker-rewards");
  const {randomUUID}=require("node:crypto");
  const store=new ProfileStore({persist:false}),{token}=store.open(),at=Date.now();
  const act=(action,args={},requestId=randomUUID(),run="r")=>mutate(store,token,{action,requestId,...args},run,at);
  store.transactProfile(token,randomUUID(),"fixture",p=>{p.joker={runs:{r:{gems:49,wins:0,earned:0,boostUntil:0}},packs:0,chests:[]};});
  assert.throws(()=>act("buyChest",{mode:"reserve"}),/Нужно 50/);
  store.transactProfile(token,randomUUID(),"fund",p=>{p.joker.runs.r.gems=100;});
  act("buyChest",{mode:"reserve"});const id=privateView(store.find(token),"r").pendingChest;
  act("buyChest",{mode:"reserve"});assert.equal(store.find(token).joker.runs.r.gems,50);
  const key=randomUUID(),args={mode:"open",chestId:id};
  const first=act("claimPurchase",args,key,null);const replay=act("claimPurchase",args,key,null);
  assert.deepEqual(first.lastChest,replay.lastChest);assert.equal(privateView(store.find(token),"r").pendingChest,null);
  assert.throws(()=>act("claimPurchase",args,randomUUID(),null),/уже получен/);
  act("buyChest",{mode:"reserve"});const other=store.find(token).joker.pendingChest.id;
  act("claimPurchase",{mode:"store",chestId:other},randomUUID(),null);
  assert.equal(store.find(token).joker.runs.r.gems,0);assert(store.find(token).joker.chests.find(c=>c.id===other).stored);
});
test("W uses ordinary per-part feed cost, cooldown and life sequence with isolated pellets",()=>{
  const b=new JokerBattle([{id:"p",name:"Hero"}],1000),p=b.players[0];b.forming=true;
  b.aim(p,100,100);
  assert(b.split(p,1100));assert(b.feed(p,1200,1));assert.equal(p.mass,1390);
  assert.equal(b.physics.ether.length,2);assert(!b.feed(p,1201,1));assert(!b.feed(p,1210,2));
  assert(b.feed(p,1400,3));assert.equal(p.mass,1380);
  const c=new JokerBattle([],1000);assert.equal(c.physics.ether.length,0);
  b.physics.moveFeed(63000);assert.equal(b.physics.ether.length,0);
});
