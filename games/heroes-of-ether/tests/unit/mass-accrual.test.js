"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const accrual = require("../../src/server/arena/mass-accrual");
const progression = require("../../src/server/progression/experience-progression");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { Arena, radiusForMass } = require("../../src/server/arena/arena-simulation");
function fixture(vip = false, premium = false, mass = 50000) {
  const store = new ProfileStore(), opened = store.open(), p = store.find(opened.token);
  p.level = 501;
  p.progress = progression.freshProgress(501);
  p.account = { vipUntil: vip ? 1e9 : 0, premiumUntil: premium ? 1e9 : 0 };
  progression.applyEvent(p, { type: "lifeStarted", lifeId: "life" }, 0);
  const actor = { id: "actor", lifeId: "life", mass, account: { vip, premium } };
  accrual.reset(actor, 0);
  const step = (at, force = false, population = 1) => {
    const event = accrual.sample(actor, at, force, population);
    if (event) progression.applyEvent(p, event, at);
    return event;
  };
  const run = (from, to, population = 1) => {
    let last;
    for (let at = from + 50; at <= to; at += 50) last = step(at, false, population) || last;
    return last;
  };
  return { p, actor, step, run };
}

const round = n => Math.max(0, Math.ceil(n - 0.5));
for (const [vip,premium,xpFactor,killFactor] of [[false,false,1,1],[true,false,2,1],[false,true,1,2],[true,true,2,2]]) {
  test('Current mass payout '+vip+'/'+premium,()=>{
    for(const mass of [20,500,501,1500,1550,5000,10000,15000,29999,30000,75000,1000000]) for(const n of [1,17,30]){
      const f=fixture(vip,premium,mass); f.run(0,29950,n);
      assert.equal(f.p.progress.session.xp,0); f.step(30000,false,n);
      assert.equal(f.p.progress.session.xp,Math.min(f.p.progress.arenaXpTarget - f.p.progress.xp, Math.max(15, Math.min(500, round(mass/200*xpFactor)))));
      assert.equal(f.p.progress.session.kills,Math.min(75,round((mass*.0001+n/2)*killFactor)));
      progression.validateProgress(f.p);
    }
  });
}
test('Half ties down, above half up, no carry into a later payout',()=>{
  for(const [mass,xp] of [[299,15],[300,15],[301,15],[3099,15],[3100,15],[3101,16],[3299,16],[3300,16],[3301,17]]){
    const f=fixture(false,false,mass); f.run(0,60000); assert.equal(f.p.progress.session.xp,xp*2);
  }
  for(const [mass,kills] of [[9999,1],[10000,1],[10001,2],[10500,2]]){
    const f=fixture(false,false,mass);f.run(0,30000);assert.equal(f.p.progress.session.kills,kills);
  }
});
test('Mass, population and status are sampled at the payout, not averaged',()=>{
  const f=fixture(false,true,20);f.run(0,29950,30);f.actor.mass=50000;f.actor.account={vip:true};
  f.step(30000,false,2);assert.equal(f.p.progress.session.xp,500);assert.equal(f.p.progress.session.kills,6);
  f.actor.mass=10000;f.actor.account={premium:true};f.run(30000,60000,3);
  assert.equal(f.p.progress.session.xp,550);assert.equal(f.p.progress.session.kills,11);
});
test('No catch-up for long pauses, no early payout on death or departure',()=>{
  const f=fixture();f.run(0,29950);assert.equal(f.step(900000),null);assert.equal(f.p.progress.session.xp,0);
  f.step(900050);assert.equal(f.p.progress.session.xp,250);f.step(900100,true);assert.equal(f.actor.massAccrual.observedMs,0);
  f.actor.dead=true;assert.equal(f.step(930000),null);f.actor.dead=false;f.actor.isRemnant=true;assert.equal(f.step(960000),null);
});
test('Duplicate/reordered packets and old lives cannot mint XP; level cap retained',()=>{
  const f=fixture(true,true,15000);const e=f.run(0,30000);const saved=JSON.stringify(f.p.progress);
  progression.applyEvent(f.p,e,30000);progression.applyEvent(f.p,{...e,sequence:2,lifeId:'old'},30000);
  assert.equal(JSON.stringify(f.p.progress),saved);
  f.p.progress.arenaXpTarget=f.p.progress.xp+150;f.run(30000,60000);assert.equal(f.p.progress.session.xp,150);
  const kills=f.p.progress.kills;f.run(60000,90000);assert.equal(f.p.progress.kills,kills);
});
test('Previously persisted v1 units/remainders remain replayable',()=>{
  const f=fixture();const e={type:'massAccrual',lifeId:'life',sequence:1,xpUnits:accrual.XP_DENOMINATOR*1.5,baseXpUnits:0,killUnits:accrual.KILL_DENOMINATOR*1.5};
  progression.applyEvent(f.p,e,1000);assert.equal(f.p.progress.session.xp,1);
  progression.applyEvent(f.p,{...e,sequence:2},2000);assert.equal(f.p.progress.session.xp,3);assert.equal(f.p.progress.session.kills,3);
  assert.throws(()=>progression.applyEvent(f.p,{...e,ruleVersion:999,sequence:3},3000));
});
test('Persisted v2 payouts retain their exact value; new v3 multiplier is validated',()=>{
  for(const vip of [false,true]){
    const f=fixture(vip,false),e={type:'massAccrual',lifeId:'life',sequence:1,ruleVersion:2,xpUnits:100*accrual.XP_DENOMINATOR,baseXpUnits:50*accrual.XP_DENOMINATOR,killUnits:12*accrual.KILL_DENOMINATOR};
    progression.applyEvent(f.p,e,1000);assert.equal(f.p.progress.session.xp,100);assert.equal(f.p.progress.session.kills,12);
    for(const multiplier of [undefined,0,3,NaN])assert.throws(()=>progression.applyEvent(f.p,{...e,sequence:2,ruleVersion:3,xpMultiplier:multiplier},2000));
    assert.equal(f.p.progress.session.xp,100);
  }
});
test('Persisted v3 retains x2 even after VIP becomes x3; v4 accepts only current status factors',()=>{
  const f=fixture(true,true),e={type:'massAccrual',lifeId:'life',sequence:1,ruleVersion:3,xpMultiplier:2,
    xpUnits:10*accrual.XP_DENOMINATOR,baseXpUnits:10*accrual.XP_DENOMINATOR,killUnits:4*accrual.KILL_DENOMINATOR};
  progression.applyEvent(f.p,e,1000);assert.equal(f.p.progress.session.xp,20);
  for(const multiplier of [0,2,4,1.5])assert.throws(()=>progression.applyEvent(f.p,{...e,sequence:2,ruleVersion:4,xpMultiplier:multiplier},2000));
  progression.applyEvent(f.p,{...e,sequence:2,ruleVersion:4,xpMultiplier:3,xpUnits:10*accrual.XP_DENOMINATOR},2000);
  assert.equal(f.p.progress.session.xp,50);assert.equal(f.p.progress.session.kills,8);
});
test('Absorptions are 3/6/3/6 XP; natural kills do not count as actual defeats',()=>{
  for(const [vip,premium,xp] of [[false,false,3],[true,false,6],[false,true,3],[true,true,6]]){
    const f=fixture(vip,premium);progression.applyEvent(f.p,{type:'absorbed',victimProfileId:'v',lifeId:'v',gain:20},1000);
    assert.equal(f.p.progress.session.xp,xp);f.run(0,30000);assert.equal(f.p.progress.session.realAbsorptions,1);
  }
});
test('Room population excludes bots, dead players and remnants, counts split human once',()=>{
  const arena=new Arena({etherCount:0,world:{width:100000,height:100000}});
  for(let i=0;i<5;i++){const p=arena.addPlayer(0,'p'+i);Object.assign(p,{mass:30000,radius:radiusForMass(30000),x:1000+i*5000,y:1000,targetX:1000+i*5000,targetY:1000,stopped:true,nextMassDecayAt:Infinity,protectedUntil:Infinity});}
  arena.players.get('p2').isTestBot=true;arena.players.get('p3').dead=true;Object.assign(arena.players.get('p4'),{isRemnant:true,removeAt:1e9});
  assert.equal(arena.activeHumanCount(),2);
  const p=arena.players.get('p0');p.parts=[10000,20000].map((mass,i)=>({id:'part'+i,mass,radius:radiusForMass(mass),x:1000+i*200,y:1000,vx:0,vy:0,mergeAt:1e9}));arena.syncParts(p);
  for(let at=50;at<=30000;at+=50)arena.step(at);
  const e=arena.progressEvents.find(e=>e.type==='massAccrual'&&e.playerId===p.id);assert.equal(e.xpUnits/accrual.XP_DENOMINATOR,150);assert.equal(e.killUnits/accrual.KILL_DENOMINATOR,4);
});
test('Gift, potion and accessory XP effects still apply to natural awards',()=>{
  const f=fixture(true,true,10000);f.actor.giftModifiers={xp:.5};f.p.wardrobeState.legacyNovice=true;f.p.outfit={hat:'novice_hat'};
  f.run(0,30000);assert.equal(f.p.progress.session.xp,52);assert.equal(f.p.progress.session.kills,3);
});

test('Current rule pays 100 XP for 10000 mass with VIP; persisted v4 through v6 retain their amounts',()=>{
  const old=fixture(true,true),event={type:'massAccrual',lifeId:'life',sequence:1,ruleVersion:4,xpMultiplier:3,xpUnits:10*accrual.XP_DENOMINATOR,baseXpUnits:10*accrual.XP_DENOMINATOR,killUnits:8*accrual.KILL_DENOMINATOR};
  progression.applyEvent(old.p,event,1000);assert.equal(old.p.progress.session.kills,8);
  progression.applyEvent(old.p,{...event,ruleVersion:5,sequence:2},2000);assert.equal(old.p.progress.session.xp,60);
  progression.applyEvent(old.p,{...event,ruleVersion:6,sequence:3,xpUnits:20*accrual.XP_DENOMINATOR},3000);assert.equal(old.p.progress.session.xp,120);
  const fresh=fixture(true,true,10000),next=fresh.run(0,30000,3);assert.equal(next.ruleVersion,9);assert.equal(fresh.p.progress.session.kills,5);assert.equal(fresh.p.progress.session.xp,100);
  const saved=JSON.stringify(fresh.p.progress);progression.applyEvent(fresh.p,next,30001);assert.equal(JSON.stringify(fresh.p.progress),saved);
  for(const multiplier of [undefined,0,3,4,1.5])assert.throws(()=>progression.applyEvent(fresh.p,{...next,sequence:2,xpMultiplier:multiplier},30002));
});

test('Each full observed tick independently grants 15–500 XP and at most 75 natural kills', () => {
  for (const [mass, xp, kills] of [[0,15,0], [2800,15,1], [3000,15,1], [3200,16,1],
    [69800,349,7], [70000,350,7], [70200,351,8], [99800,499,10], [100000,500,10], [100200,500,11],
    [140000,500,14], [200000,500,20], [740000,500,74], [750000,500,75], [760000,500,75]]) {
    const f = fixture(false, false, mass);
    f.run(0, 30000);
    assert.deepEqual([f.p.progress.session.xp, f.p.progress.session.kills], [xp, kills]);
  }
  const f = fixture(true, true, 800000);
  f.actor.giftModifiers = { xp: 1.25 };
  f.actor.potion = { id: 'knowledge' };
  f.actor.roseStartedAt = 0;
  f.actor.roseEndsAt = 60000;
  f.p.wardrobeState.legacyNovice = true;
  f.p.outfit = { hat: 'novice_hat' };
  f.run(0, 30000, 30);
  assert.deepEqual([f.p.progress.session.xp, f.p.progress.kills], [500, 75]);
  f.run(30000, 60000, 30);
  assert.deepEqual([f.p.progress.session.xp, f.p.progress.kills], [1000, 150]);
  progression.applyEvent(f.p, { type: 'absorbed', victimProfileId: 'separate', gain: 20 }, 60001);
  assert.equal(f.p.progress.session.realAbsorptions, 1);
  assert.equal(f.p.progress.kills, 152);
  assert.ok(f.p.progress.session.xp > 1000);
});

test('The tick minimum respects remaining level XP, time observed, life and sequence', () => {
  const f = fixture(false, false, 20);
  f.p.progress.arenaXpTarget = f.p.progress.xp + 6;
  f.run(0, 29950);
  assert.equal(f.p.progress.session.xp, 0);
  const e = f.step(30000);
  assert.equal(f.p.progress.session.xp, 6);
  progression.applyEvent(f.p, e, 30001);
  f.run(30000, 60000);
  assert.equal(f.p.progress.session.xp, 6);
});

test('A recorded v8 tick keeps its 350 XP cap, followed by a new tick capped at the remaining level XP', () => {
  const f = fixture(true, true, 800000);
  f.p.progress.arenaXpTarget = f.p.progress.xp + 760;
  const stored = {type: 'massAccrual', lifeId: 'life', ruleVersion: 8, sequence: 1, xpMultiplier: 2,
    xpUnits: 700 * accrual.XP_DENOMINATOR, baseXpUnits: 700 * accrual.XP_DENOMINATOR,
    killUnits: 90 * accrual.KILL_DENOMINATOR};
  progression.applyEvent(f.p, stored, 0);
  assert.deepEqual([f.p.progress.session.xp, f.p.progress.kills], [350, 75]);
  f.actor.massAccrual.sequence = stored.sequence;
  const fresh = f.run(0, 30000);
  assert.deepEqual([fresh.ruleVersion, f.p.progress.session.xp, f.p.progress.kills], [9, 760, 150]);
  progression.applyEvent(f.p, fresh, 30001);
  assert.deepEqual([f.p.progress.session.xp, f.p.progress.kills], [760, 150]);
});

test('Recorded v7 ticks replay with their original floor and ceiling', () => {
  const f = fixture(true, true, 1000000);
  for (const [sequence, xp, kills] of [[1,1,1], [2,500,90]]) {
    progression.applyEvent(f.p, { type: 'massAccrual', ruleVersion: 7, xpMultiplier: 1,
      lifeId: 'life', sequence, xpUnits: xp * accrual.XP_DENOMINATOR,
      baseXpUnits: xp * accrual.XP_DENOMINATOR, killUnits: kills * accrual.KILL_DENOMINATOR }, sequence);
  }
  assert.deepEqual([f.p.progress.session.xp, f.p.progress.session.kills], [501, 91]);
});
