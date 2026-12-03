"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {ProfileStore}=require("../../src/server/profiles/profile-store");
const {JokerBattle,collect,SHOTS}=require("../../src/server/events/joker-and-magician/joker-battle");
const {JokerEvent}=require("../../src/server/events/joker-and-magician/joker-event");
const {mutate}=require("../../src/server/events/joker-and-magician/joker-rewards");
const achievements=require("../../src/server/events/joker-and-magician/joker-achievements");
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
    assert.equal(achievements.view(p,{active:()=>({id:"r",manifest:{contentPack:"joker-v1"}})},now).find(x=>x.id==="joker_multiplier").claimed,Math.min(i,5));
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
test("Joker aims the awl then re-aims one hook at the same life",()=>{
  const battle=new JokerBattle([{id:"p"}],1000,()=>.45);
  const tactics=battle.tactics,source=tactics.parts[0],p=battle.players[0];
  const combat=battle.physics.combat;
  Object.assign(p,{x:source.x+850,y:source.y,protectedUntil:0});
  p.effects.golden_shield=10000;
  tactics.fire(2000,[p]);
  const [awl]=combat.shots;
  assert.equal(awl.boosterId,"awl");
  assert(awl.x>source.x);
  combat.impact(awl,p,2150,p);
  assert(!(p.effects.golden_shield>2150));
  tactics.projectiles(2649);
  assert.equal(combat.shots.length,1);
  Object.assign(p,{x:source.x,y:source.y+700});
  tactics.projectiles(2650);
  const hook=combat.shots[1];
  assert.equal(hook.boosterId,"hook");
  assert(hook.y>source.y && Math.abs(hook.x-source.x)<1e-6);
  combat.impact(hook,p,2750,p);
  assert(combat.pulls.has(p.id));
  tactics.projectiles(3000);
  assert.equal(combat.shots.length,2);
});
test("a queued hook is cancelled if the target leaves, respawns, or its casting part disappears",()=>{
  for(const invalidate of [(t,p)=>p.abandoned=true,(t,p)=>p.life++,(t,p)=>p.offline=2100,
    (t,p)=>p.guardUntil=5000,t=>t.parts=[]]){
    const b=new JokerBattle([{id:"a"},{id:"b"}],1000,()=>.45);
    const source=b.tactics.parts[0],p=b.players[0];
    Object.assign(p,{x:source.x+800,y:source.y});
    b.tactics.fire(2000,[p]);invalidate(b.tactics,p);
    b.tactics.projectiles(2650);
    assert.deepEqual(b.physics.combat.shots.map(s=>s.boosterId),["awl"]);
  }
});
