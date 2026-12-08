"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const {JokerBattle,SHOTS}=require("../../src/server/events/joker-and-magician/joker-battle");
const {JokerEvent}=require("../../src/server/events/joker-and-magician/joker-event");
const {BOOSTERS}=require("../../src/server/boosters/booster-catalog");
const {Arena}=require("../../src/server/arena/arena-simulation");
const {EventLobbyViews}=require("../../src/server/runtime/event-lobby-views");

function encounter() {
  const b=new JokerBattle([{id:"a"}],1000,()=>.3), p=b.players[0], part=b.tactics.parts[0];
  Object.assign(p,{x:part.x-480,y:part.y,guardUntil:0,protectedUntil:0});
  const combat=b.physics.combat, target=combat.bossTarget;
  const hit=(id,now,base=id)=>{
    const booster={...BOOSTERS.get(base),id};
    const shot={id:"test-"+id,ownerId:p.id,ownerLife:p.lifeId,boosterId:id,effectBooster:booster,damage:SHOTS[id].damage,
      sourcePartId:p.mainPartId,x:part.x-10,y:part.y,dx:1,dy:0,landsAt:now+1000,route:[]};
    return combat.impact(shot,target,now,part);
  };
  return {b,p,part,combat,target,hit};
}
test("web holds for 1400 ms, stone slows for 2100 ms, hook pulls and web cancels its impulse",()=>{
  const {b,part,hit,target,combat,p}=encounter(), before={x:part.x,y:part.y};
  hit("web",1000);b.tactics.step(2399,.05);
  assert.equal(target.effects.web,2400);assert.equal(part.x,before.x);assert.equal(part.y,before.y);
  hit("hook",2399);assert(!combat.pulls.has(target.id));
  hit("hook",2400);assert(combat.pulls.has(target.id));b.tactics.step(2600,.05);
  assert(part.x<before.x-100);hit("web",2601);assert(!combat.pulls.has(target.id));
  const other=encounter(), baseline=encounter();other.hit("stone",1000);
  const orig=other.part.x;other.b.tactics.step(1100,.05);baseline.b.tactics.step(1100,.05);
  assert(Math.abs((other.part.x-orig)/(baseline.part.x-orig)-.5)<1e-6);
  assert.equal(other.target.effects.stone,3100);
  assert.deepEqual(other.b.tactics.view(3100).bossControls,[]);assert.equal(p.damage,0);
});
test("Joker alternates standard shield types; shots reflect, pierce, or remove the appropriate shield",()=>{
  const {b,p,hit,target}=encounter();b.tactics.step(46000,.05);
  assert.equal(b.tactics.shield(46000),"clan_shield");assert.equal(target.effects.clan_shield,76000);
  assert.equal(hit("rocket",46020),"reflected");assert.equal(p.damage,0);
  assert.equal(hit("pet_glove",46025,"axe"),"reflected");
  hit("pet_claw",46030,"awl");assert(!b.tactics.shield(46030));assert.equal(p.damage,SHOTS.pet_claw.damage);
  b.tactics.step(116000,.05);assert.equal(b.tactics.shield(116000),"golden_shield");
  assert.equal(target.effects.golden_shield,151000);
  hit("web",116010);assert(!target.effects.web);
  hit("pet_glove",116020,"axe");assert(!b.tactics.shield(116020));
  b.tactics.equipShield(116100);hit("awl",116110);assert(!b.tactics.shield(116110));
});
test("boss effects reach full and sparse frames, stack across players and vanish with the actual effect",()=>{
  const {b,hit,combat,target,p}=encounter(), wire=require("../../public/shared/joker-wire");
  let keys, decoded;
  const expectIcons=(now,ids)=>{
    const packed=wire.pack(b.view(now)), updates=wire.updates(packed.frame,keys);
    decoded=wire.readUpdate(keys ? wire.sparseUpdate(updates.delta,keys) : updates.full,decoded);
    assert.deepEqual(wire.expand(decoded.frame,JSON.parse(packed.roster)).bossControls,[...ids].sort());
    keys=updates.keys;
  };
  expectIcons(1000,[]);
  hit("poison",1000);hit("mega_poison",1000);
  const second=b.addPlayer({id:"second"});
  b.impact({boosterId:"poison",damage:1000},b.boss,1300,second);
  hit("hook",1300);hit("stone",1300);
  expectIcons(1300,["poison","mega_poison","hook","stone"]);
  hit("web",1400);hit("snowball",1400);
  b.tactics.equipShield(1400);
  combat.laserSlowed.add(target);
  const shield=b.tactics.shield(1400);
  expectIcons(1400,["poison","mega_poison","stone","web","freeze",shield,"laser"]);
  hit("awl",1401);combat.laserSlowed.clear();
  for(let at=1500;at<=5000;at+=50) b.advance(at,.05);
  expectIcons(5000,["poison","mega_poison","freeze"]);
  for(let at=5050;at<=5300;at+=50) b.advance(at,.05);
  expectIcons(5300,["mega_poison","freeze"]);
  p.abandoned=true;
  expectIcons(5301,["freeze"]);
  expectIcons(12000,[]);
});
test("one minute of gathering is separate from five minutes of combat and a timeout pays the battle reward without a victory",t=>{
  const b=new JokerBattle([{id:"a"}],1000);b.forming=true;
  assert.equal(b.view(60000).fightEndsAt,null);b.begin(61000);assert.equal(b.view(61000).fightEndsAt,361000);
  b.step(360999);assert(!b.end);b.step(361001);assert.equal(b.end,361000);assert(b.timedOut&&b.hp>0);
  const profile={id:"a",greatness:0};
  b.runId="event";b.runStartsAt=1000;b.tokens=new Map([["a","token"]]);b.players[0].damage=300;
  b.players[0].fieldGems=1;
  const service=new JokerEvent({transactWorld(token,id,sig,apply){apply(null,null,[profile]);}},
    {active:()=>({id:b.runId,manifest:{contentPack:"joker-v1"}})},()=>b.end);
  t.after(()=>service.close());
  service.settle(b);
  assert.equal(profile.joker.runs.event.wins,0);
  assert.equal(profile.joker.lastResult.base,8);
  assert.equal(profile.joker.lastResult.fieldGems,1);
  assert.equal(profile.joker.runs.event.gems,9);
  assert.equal(profile.joker.runs.event.packs,1);
  assert.equal(profile.joker.runs.event.achievements.joker_podium,0);
  assert(profile.joker.lastResult.timedOut);assert(!profile.joker.lastWin);
});
test("a room tick fault does not stall the next room or replay the same tick",t=>{
  const bad={id:"bad"},good={id:"good"},seen=[];
  const service=new JokerEvent({}, {active:()=>null}, ()=>12000);
  t.after(()=>service.close());
  service.rooms.add(bad);service.rooms.add(good);
  service.tickRoom=room=>{seen.push(room);if(room===bad)throw Error("test fault");};
  service.tick();
  assert.deepEqual(seen,[bad,good]);assert.equal(bad.last,12000);assert.equal(bad.resumeAt,13000);
});
test("stone turns sword, complete fan and laser by one quarter-turn choice per use on both arenas",()=>{
  for (const event of [false,true]) for(const [rng,angle] of [[.1,Math.PI/2],[.5,Math.PI],[.9,-Math.PI/2]]){
    const b=new JokerBattle([{id:"a"}],1000),a=event?b.physics:new Arena({etherCount:0});
    const p=event?b.players[0]:a.addPlayer(1000,"a");a.random=()=>rng;
    Object.assign(p,{x:900,y:900,stopped:true,protectedUntil:0});p.effects.stone=3000;
    for(const [id,t] of [["fire_sword",2000],["warheads",2000],["laser",2000],["fire_sword",3000]]){
      const before=a.combat.shots.length;
      a.combat.prepare(p,BOOSTERS.get(id),{aimX:1500,aimY:900},t)();
      const shots=a.combat.shots.slice(before), expected=t===3000?0:angle;
      const x=shots.reduce((s,v)=>s+v.dx,0),y=shots.reduce((s,v)=>s+v.dy,0);
      assert(Math.cos(Math.atan2(y,x)-expected)>.999,id);
      assert(shots.every(s=>s.stoneTurn===shots[0].stoneTurn));
    }
  }
});
test("only the owning tab can renew or release its event view; a lost tab eventually expires",()=>{
  let now=0;const views=new EventLobbyViews(()=>now),first="a".repeat(32),second="b".repeat(32);
  views.enter("p",first);views.leave("p",second);assert.throws(()=>views.enter("p",second),{code:"EVENT_LOBBY_BUSY"});
  now=60000;views.enter("p",first);now=149999;assert.equal(views.current("p"),first);
  now++;views.enter("p",second);views.leave("p",first);assert.equal(views.current("p"),second);
});
test("event lobby ownership tracks the event across renewals, exit and expiry", () => {
  let now = 0;
  const views = new EventLobbyViews(() => now), view = "a".repeat(32);
  views.enter("p", view, "joker");
  assert.equal(views.current("p", "winter"), null);
  assert.equal(views.current("p"), view);
  assert.throws(() => views.enter("p", view, "winter"), { code: "EVENT_LOBBY_BUSY" });
  views.leave("p", view, "winter");
  views.leave("p", null, "winter");
  assert.equal(views.current("p", "joker"), view);
  views.leave("p", view, "joker");
  views.enter("p", view, "winter");
  now += 60000;
  views.enter("p", view, "winter");
  now += 89999;
  assert.equal(views.current("p", "winter"), view);
  now++;
  assert.equal(views.current("p", "winter"), null);
});
