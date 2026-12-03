"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {JokerEvent}=require("../../src/server/events/joker-and-magician/joker-event");
const {JokerBattle}=require("../../src/server/events/joker-and-magician/joker-battle");
test("Joker allows ordinary controls and stops accepting input when a player becomes blocked", t => {
  const { EventEmitter } = require("node:events");
  const { ProfileStore } = require("../../src/server/profiles/profile-store");
  const now = () => 10000;
  const store = new ProfileStore({persist:false, now});
  const {token} = store.open();
  const profile = store.find(token);
  const event = new JokerEvent(store, {active:() => ({id:"run", startsAt:now(), manifest:{contentPack:"joker-v1"}})}, now);
  t.after(() => event.close());
  event.join(profile, token);
  const room = event.positions.get(profile.id);
  const peer = Object.assign(new EventEmitter(), {
    readyState:1, bufferedAmount:0, send() {}, terminate() {this.readyState=3;}
  });
  event.ws.handleUpgrade = (_req, _socket, _head, accept) => accept(peer);
  event.attach({headers:{}}, {}, Buffer.alloc(0), profile);
  let aims = 0;
  room.aim = () => {aims++;};
  const move = JSON.stringify({x:1, y:0});
  peer.emit("message", move, false);
  assert.equal(aims, 1);
  event.blocked = id => id === profile.id;
  peer.emit("message", move, false);
  assert.equal(peer.readyState, 3);
  assert.equal(aims, 1);
});
test("event entrants use their signed-in profile and the ordinary per-life emote rules",()=>{
  const {ProfileStore}=require("../../src/server/profiles/profile-store");
  const now=10000,store=new ProfileStore({persist:false,now:()=>now}),{token}=store.open();
  const profile=store.find(token),event=new JokerEvent(store,{active:()=>({id:"run",startsAt:now,manifest:{contentPack:"joker-v1"}})},()=>now);
  try{
    event.join(profile,token);
    const room=event.positions.get(profile.id),actor=room.players[0],messages=[];
    event.emotes.join(room,{readyState:1,bufferedAmount:0});
    const send=(serial,at)=>event.emotes.send(room,actor,{index:2,spawnSerial:serial},at,(_,s)=>messages.push(JSON.parse(s)),true);
    assert.equal(actor.profileId,profile.id);
    assert.equal(send(actor.spawnSerial-1,now),false);
    assert.equal(send(actor.spawnSerial,now),true);
    assert.equal(send(actor.spawnSerial,now+1),false);
    assert.deepEqual(messages,[{type:"emote",playerId:profile.id,spawnSerial:actor.spawnSerial,index:2,variant:"pets"}]);
  }finally{event.close();}
});
test("Joker deadlines withstand alternating late host ticks without replaying a stalled interval",()=>{
  let now=1000; const event=new JokerEvent({}, {active:()=>null}, ()=>now);
  const intermediate=[],observed=[];
  event.rooms.add({step:at=>intermediate.push(at)});event.tickRoom=(_r,at)=>observed.push(at);
  try {
    for(const t of [1000,1050,1103,1150,1200,1250,1303,1350,1400,2200,2201,2250,2300]){now=t;event.tick();}
    assert.deepEqual(observed,[1000,1103,1200,1303,1400,2200,2300]);
    assert.deepEqual(intermediate,[1050,1150,1250,1350,2201,2250]);
  } finally {event.close();}
});
test("jitter does not add sweeps, projectile steps or food motion between ordinary physics ticks",()=>{
  const room=new JokerBattle([],1000);
  const calls=[];
  room.advance=(at,dt)=>calls.push([at,dt]);
  for(const at of [1049,1051,1099,1103,1152,1200,1201]) room.step(at);
  assert.deepEqual(calls,[[1050,.05],[1100,.05],[1150,.05],[1200,.05]]);
});
test("a boss room due while ordinary rooms run publishes exactly one current physics step", t => {
  let at = 1048;
  const event = new JokerEvent({}, {active: () => null}, () => at);
  t.after(() => event.close());
  event.nextStep = 1100;
  const room = new JokerBattle([], 1000);
  event.rooms.add(room);
  const frames = [], steps = [];
  room.advance = (now, dt) => steps.push([now, dt]);
  event.send = (_, payload) => frames.push(payload.now);
  const early = event.tick();
  assert.deepEqual(early, [room]);
  event.finishDueMotion(early);
  assert.deepEqual(frames, []);
  at = 1054;
  event.finishDueMotion(early);
  event.finishDueMotion(early);
  assert.deepEqual(steps, [[1050, 0.05]]);
  assert.deepEqual(frames, [1050]);
});
test("the late motion pass leaves removed rooms, waiting, settlement, and stall recovery alone", t => {
  let at = 1049;
  const event = new JokerEvent({}, {active: () => null}, () => at);
  t.after(() => event.close());
  event.nextStep = 1100;
  const add = () => {
    const room = new JokerBattle([], 1000);
    event.rooms.add(room);
    return room;
  };
  const forming = add(), removed = add(), expired = add(), slow = add(), paused = add();
  forming.forming = true;
  forming.deadline = 1200;
  expired.fightEndsAt = 1050;
  const early = event.tick();
  assert.deepEqual(early, [removed, expired, slow, paused]);
  event.rooms.delete(removed);
  paused.resumeAt = 1300;
  at = 1051;
  event.finishDueMotion([removed, expired, paused]);
  for (const room of [removed, expired, paused]) assert.equal(room.last, 1000);
  at = 1100;
  event.finishDueMotion(early);
  for (const room of [forming, removed, expired, slow, paused]) assert.equal(room.last, 1000);
  assert.equal(expired.end, 0);
});
test("boss motion across alternating early turns matches the fixed-step simulation", t => {
  let at = 1000;
  const makeRoom = () => {
    let seed = 281;
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const room = new JokerBattle([{id:"hero", name:"Hero"}], at, random);
    room.id = "test-boss";
    room.begin(at);
    return room;
  };
  const control = makeRoom(), candidate = makeRoom();
  const controlShots = new Map(), candidateShots = new Map();
  function state(room, shotIds) {
    const view = room.view(at);
    for (const shot of view.shots) {
      // Independently created projectiles use UUIDs. Preserve identity across snapshots.
      if (!shotIds.has(shot.id)) shotIds.set(shot.id, shotIds.size);
      shot.id = shotIds.get(shot.id);
    }
    return view;
  }
  const event = new JokerEvent({}, {active: () => null}, () => at);
  t.after(() => event.close());
  event.rooms.add(candidate);
  event.tickRoom = (room, now) => room.step(now);
  event.send = () => {};
  event.nextStep = 1100;
  for (let cycle = 0; cycle < 120; cycle++) {
    const start = 1000 + 100 * cycle;
    for (const room of [control, candidate]) {
      room.aim(room.players[0], 800 + cycle * 9, 1300 - cycle);
      if (cycle % 5 === 0) room.feed(room.players[0], start, cycle + 1);
    }
    at = start + 48;
    const early = event.tick();
    assert.deepEqual(early, [candidate]);
    at += 5;
    event.finishDueMotion(early);
    at = start + 100;
    control.step(at);
    event.tick();
    assert.equal(candidate.physics.tick,control.physics.tick);
    assert.deepEqual(state(candidate, candidateShots), state(control, controlShots));
  }
});
test("intermediate Joker physics publishes fresh motion once and leaves settlement to the regular turn",()=>{
  let at=1000;
  const event=new JokerEvent({}, {active:()=>null},()=>at);
  const room=new JokerBattle([],at),frames=[];
  room.advance=now=>{if(now>=1200)room.end=now;};
  event.rooms.add(room);
  event.tickRoom=(battle,now)=>{battle.step(now);};
  event.send=(battle,payload,snapshot)=>{assert.equal(snapshot,true);frames.push(payload.now);};
  try{
    for(const now of [1000,1049,1050,1051,1100,1150,1151,1199,1250]){at=now;event.tick();}
    assert.deepEqual(frames,[1050,1150]);
  }finally{event.close();}
});
test("Joker shares the arena skin and VIP or Premium name color on every part through expiration",()=>{
  const colors=require("../../public/shared/player-identity");
  const service=new JokerEvent({data:{profiles:{}}},{active:()=>({id:"test",manifest:{contentPack:"joker-v1"}})},()=>1000);
  try{
    const person={id:"hero",name:"Путник",skinId:"army-scout",account:{vipUntil:4000,premiumUntil:2000},inventory:{}};
    service.join(person,"token");const room=service.positions.get("hero");
    assert(room.split(room.players[0],1100));const player=t=>room.view(t).players[0];
    assert.equal(player(1500).skinId,"army-scout");assert.equal(player(1500).parts.length,2);
    assert.equal(colors.arenaNameColor(player(1500).account),"#ef8cff");
    assert.equal(colors.arenaNameColor(player(2000).account),"#ffdb32");
    assert.equal(colors.arenaNameColor(player(4000).account),"#fffaee");
  }finally{service.close();}
});
test("T is visible for everyone and supplies the standard two minutes with VIP",()=>{
  const abilities=require("../../src/server/events/joker-and-magician/joker-abilities");
  for(const [account,unlocked,count] of [[{},false,0],[{premiumUntil:10000},false,0],[{vipUntil:10000},true,120]]){
    const p=new JokerBattle([{id:"p"}],1000).players[0];abilities.start(p,{id:"p",level:2,account},1000);
    const slot=abilities.specialSlots(p,1000).find(s=>s.key==="T");assert.equal(slot.unlocked,unlocked);assert.equal(slot.count,count);
  }
});
test("tamer gems use Moscow days and the same three award tiers as Easter",()=>{
  const rankings=require("../../src/server/rankings/event-leaderboards"), rewards=require("../../src/server/events/joker-and-magician/joker-rewards");
  const at=Date.UTC(2026,10,30,20,59), day=rankings.dayAt(at),run={id:"r",startsAt:at-3600000,manifest:{contentPack:"joker-v1"}};
  const p={id:"p",joker:{runs:{r:{earned:11,wins:2,gems:0,boostUntil:0}},lastWin:{runId:"r",at:at-1,gems:5},packs:0}};
  assert.equal(rankings.leaders({profiles:{p}},run,day)[0].score,11);
  rewards.payout(p,"r",1,{id:"test",end:at+60000,runStartsAt:run.startsAt},1);
  assert.equal(rankings.leaders({profiles:{p}},run,day)[0].score,11);
  assert.equal(rankings.leaders({profiles:{p}},run,day+1)[0].score,8);
  assert.deepEqual(rankings.jokerPrizes.map(p=>[p.from,p.to,p.coins,p.crystals,p.bucks,p.tickets]),[[1,5,500,30,10,10],[6,20,250,15,7,5],[21,100,150,10,5,3]]);
});
test("3001 simultaneous entrants get isolated parties of fifteen and a room-local warmup clock",()=>{
  let now=1000;
  const run={id:"test",manifest:{contentPack:"joker-v1"}};
  const service=new JokerEvent({data:{profiles:{}},transactWorld(){},transactProfile(){}},{active:()=>run},()=>now);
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
    service.join(profile(3100),"t3100");
    assert.equal(service.positions.get("p3100"),last);
    service.join(profile(3101),"t3101");
    assert.equal(service.positions.get("p3101"),last);
    // First room regained its vacancy after the last room joined the forming pool.
    for(let i=0;i<12;i++)service.join(profile(3200+i),"t"+(3200+i));
    service.join(profile(3300),"t3300");
    assert.equal(rooms[0].players.length,15);
    service.tick();
    assert(rooms.every(r=>!r.forming));
    assert.equal(service.waiting.size,0);
  }finally{service.close();}
});
test("one payment persists until a destination is chosen and retries after opening return the same loot",()=>{
  const {ProfileStore}=require("../../src/server/profiles/profile-store");
  const {mutate,privateView}=require("../../src/server/events/joker-and-magician/joker-rewards");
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
  assert(b.split(p,1100));assert(b.feed(p,1200,1));assert.equal(p.mass,990);
  assert.equal(b.physics.ether.length,2);assert(!b.feed(p,1201,1));assert(!b.feed(p,1210,2));
  assert(b.feed(p,1400,3));assert.equal(p.mass,980);
  const c=new JokerBattle([],1000);assert.equal(c.physics.ether.length,0);
  b.physics.moveFeed(63000);assert.equal(b.physics.ether.length,0);
});
