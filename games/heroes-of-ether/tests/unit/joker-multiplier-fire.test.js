"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {ProfileStore}=require("../../src/server/profiles/profile-store");
const {JokerBattle,collect,SHOTS}=require("../../src/server/events/joker-battle");
const {JokerEvent}=require("../../src/server/events/joker-event");
const {mutate}=require("../../src/server/events/joker-rewards");
const achievements=require("../../src/server/events/joker-achievements");
test("five independent purchases pay five degrees even across retries, at most 500 greatness",()=>{
  let now=10000;const store=new ProfileStore({persist:false,now:()=>now}),{token}=store.open();
  const buy=()=>({action:"boost",requestId:randomUUID()});
  store.find(token).wallet.bucks=0;
  assert.throws(()=>mutate(store,token,buy(),"r",now),/250/);
  store.find(token).wallet.bucks=1500;
  const initial=store.find(token).greatness || 0;
  for(let i=1;i<=6;i++){
    const req=buy();mutate(store,token,req,"r",now);mutate(store,token,req,"r",now);
    assert.throws(()=>mutate(store,token,buy(),"r",now),/уже действует/);
    const p=store.find(token);
    assert.equal(p.greatness-initial,Math.min(i,5)*100);
    assert.equal(achievements.view(p,null,now).find(x=>x.id==="joker_multiplier").claimed,Math.min(i,5));
    assert.equal(p.wallet.bucks,1500-250*i);now+=3600000;
  }
});
test("sixth elixir is personal, amplifies each shot and expires in the room",()=>{
  let now=10000;const store=new ProfileStore({persist:false,now:()=>now}),{token}=store.open();
  store.find(token).wallet.bucks=250;mutate(store,token,{action:"boost",requestId:randomUUID()},"r",now);
  const service=new JokerEvent(store,{active:()=>({id:"r",startsAt:now,manifest:{contentPack:"joker-v1"}})},()=>now);
  try{
    service.join(store.find(token),token);const room=[...service.rooms][0],p=room.players[0];
    const other=room.addPlayer({id:"other"});
    for(let i=0;i<8;i++){collect(p,now);collect(other,now);}
    assert.equal(p.stacks,6);assert.equal(other.stacks,5);
    assert.deepEqual(room.view(now).players.map(p=>p.stackLimit),[6,5]);
    p.level=120;
    assert(room.shoot(p,"warheads",now,p.x+100,p.y,true));assert.equal(p.stacks,5);
    assert(room.physics.combat.shots.length>1);
    assert(room.physics.combat.shots.every(s=>s.damage===SHOTS.warheads.damage*6));
    collect(p,now);now+=3600000;room.step(now);
    assert.equal(p.stacks,5);assert.equal(room.view(now).players[0].stackLimit,5);
  }finally{service.close();}
});
test("boss fires eight ordinary fire projectiles equally spaced around its casting part",()=>{
  const battle=new JokerBattle([{id:"p"}],1000,()=>.9),part=battle.tactics.parts[0],p=battle.players[0];
  Object.assign(p,{x:part.x+1000,y:part.y});battle.tactics.fire(2000,[p]);
  const shots=battle.physics.combat.shots;
  assert.equal(shots.length,8);
  assert(shots.every(s=>s.boosterId==="fire" && s.ownerId===battle.physics.combat.bossTarget.id));
  const angles=shots.map(s=>Math.atan2(s.y-part.y,s.x-part.x)).sort((a,b)=>a-b);
  for(let i=1;i<angles.length;i++) assert(Math.abs(angles[i]-angles[i-1]-Math.PI/4)<1e-6);
});
