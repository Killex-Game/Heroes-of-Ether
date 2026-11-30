"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { Arena, RULES, radiusForMass, speedForMass } = require("../../src/server/arena/arena-simulation");
const specials = require("../../src/server/arena/event-specials");
const grant = require("../../src/server/events/arena-specials-grant");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { BOOSTERS } = require("../../src/server/boosters/booster-catalog");
const accrual = require("../../src/server/arena/mass-accrual");
const passives = require("../../src/server/arena/accessory-passives");
const renderer = require("../../public/shared/projectile-renderer");
function scene() {
  const arena = new Arena({ etherCount: 0, world: { width: 5000, height: 5000 } });
  const player = (x,y) => {
    const p = arena.addPlayer(0);
    Object.assign(p, { x,y,targetX:x,targetY:y,level:100,mass:1000,radius:radiusForMass(1000),protectedUntil:0 });
    return p;
  };
  return { arena, a:player(1000,1000), b:player(1200,1000), c:player(1000,1200) };
}
const cast = (arena,p,id,x,y,at=5000) => arena.prepareBooster(p.id,
  {boosterId:id,spawnSerial:p.spawnSerial,aimX:x,aimY:y},at)();
test("One release receipt covers all five inventories, preserves existing stock and excludes bots", () => {
  const store = new ProfileStore();
  const u=store.open(), v=store.open(), bot=store.open();
  store.find(bot.token).testBot="local-clan-test-v1";
  store.find(u.token).inventory.laser=8;
  const before=store.data;
  grant.issue(store);
  for(const id of grant.ITEMS) {
    assert.equal(store.find(u.token).inventory[id],id==="laser"?1008:1000);
    assert.equal(store.find(v.token).inventory[id],1000);
    assert.equal(store.find(bot.token).inventory[id],undefined);
  }
  const committed=store.data;
  grant.issue(store);
  assert.equal(store.data,committed);
  assert.equal(before.profiles[Object.keys(before.profiles)[0]].inventory.laser,8);
  assert.equal(committed.administration.audit.at(-1).after.count,2);
  const broken=structuredClone(before);
  Object.values(broken.profiles)[1].inventory.rose=Number.MAX_SAFE_INTEGER;
  assert.throws(()=>grant.apply(broken,1000));
  assert.equal(Object.values(broken.profiles)[0].inventory.laser,8);
});
test("Journal recovery preserves a spent grant without reissuing it and does not grant new registrations", t => {
  const filePath = require("node:path").join(require("../temp").temporary(t,"booster-grant"),"profiles.json");
  const store = new ProfileStore({ filePath, journal: true });
  const user = store.open();
  grant.issue(store);
  const current = store.find(user.token), key = Object.keys(store.data.profiles).find(k => store.data.profiles[k] === current);
  store.save({ ...store.data, profiles: { ...store.data.profiles,
    [key]: { ...current, inventory: { ...current.inventory, rose: current.inventory.rose - 1 }, revision: current.revision + 1 } } });
  const recovered = new ProfileStore({ filePath, journal: true });
  grant.issue(recovered);
  assert.equal(recovered.open(user.token).profile.inventory.rose,999);
  assert.equal(recovered.open().profile.inventory.rose || 0,0);
});
test("Laser conserves mass, switches along the ray, and ends at the original deadline", () => {
  const {arena,a,b,c}=scene();
  cast(arena,a,"laser",b.x,b.y);
  arena.combat.update(5099);
  assert.equal(b.mass,1000);
  arena.combat.update(5100);
  assert.equal(b.mass,990);
  for(let t=5150;t<=11000;t+=50) arena.combat.update(t);
  assert.deepEqual([a.mass,b.mass,c.mass],[1600, 400, 1000]);
  arena.handleInput(a.id,{type:"move",x:c.x,y:c.y},11000);
  for(let t=11050;t<=17000;t+=50) arena.combat.update(t);
  assert.deepEqual([a.mass,b.mass,c.mass],[2200, 400, 400]);
  assert.equal(arena.combat.shots.length,0);
});
test("Laser locks only the intersected part and respects receiver capacity and protection",() => {
  const {arena,a,b}=scene();
  b.x = 1400;
  b.parts=[{id:"first",x:b.x,y:b.y,mass:1000,radius:radiusForMass(1000)},
           {id:"second",x:b.x,y:b.y+230,mass:400,radius:radiusForMass(400)}];
  b.mainPartId="first";arena.syncParts(b);
  a.mass=17998;a.radius=radiusForMass(a.mass);
  cast(arena,a,"laser",b.parts[0].x,b.parts[0].y);
  arena.combat.update(11000);
  assert.deepEqual([a.mass,b.parts[0].mass,b.parts[1].mass],[18000,998,400]);
  arena.handleInput(a.id,{type:"move",x:b.parts[1].x,y:b.parts[1].y},11000);
  b.effects.golden_shield=18000;arena.combat.update(17000);
  assert.equal(b.parts[1].mass,400);
});
test("Laser transfers available units down to two and caps its rate against large targets", () => {
  for (const [mass, expected] of [[1,0],[2,0],[3,1],[9,7],[25,10],[1000,10],[6400,20],[24000,30]]) {
    const { arena, a, b } = scene();
    b.mass=mass; b.radius=radiusForMass(mass);
    cast(arena,a,"laser",b.x,b.y);
    arena.combat.update(5100);
    assert.deepEqual([a.mass,b.mass],[1000+expected,mass-expected]);
  }
  const { arena,a,b } = scene();
  cast(arena,a,"laser",b.x,b.y);
  for(let time=5100;time<=15000;time+=100) arena.combat.update(time);
  assert.deepEqual([a.mass,b.mass],[1998,2]);
});
test("Nut scatters exactly 250 natural mass once and uses the natural pickup counter", () => {
  const {arena,a,b}=scene(); b.x=3000;
  cast(arena,a,"nut",1800,1000);
  arena.combat.update(8000);
  assert.equal(arena.combat.shots.length,0);
  assert.equal(arena.ether.reduce((s,f)=>s+f.value,0),250);
  assert.equal(arena.ether.length,10);
  assert(arena.ether.every(orb => require("../../src/server/arena/food-snapshot").snapshotNatural(orb).artValue === "nut-cluster"));
  for (const f of arena.ether) { f.x=a.x;f.y=a.y; }
  arena.collectEther(8100);
  assert.equal(a.alchemyNatural,250);assert.equal(a.mass,1250);
  arena.combat.update(9000);assert.equal(arena.ether.length,0);
});
test("A fixed-length laser pierces ordinary and clan shields; an ice shield stops the transfer", () => {
  for (const id of ["colorful_shield","golden_shield","sphere","clan_shield","ice_shield"]) {
    const {arena,a,b}=scene();
    b.effects[id]=20000;
    cast(arena,a,"laser",b.x,b.y);
    arena.combat.update(11000);
    const shot=arena.combat.shots[0];
    assert.equal(shot.beamLength,210);
    assert.equal(shot.drainDistance>0,id!=="ice_shield");
    arena.combat.update(17000);
    assert.deepEqual([a.mass,b.mass],id==="ice_shield"?[1000,1000]:[1998, 2],id);
  }
});
test("A magician card passes regular and ice shields; a clan shield reflects it", () => {
  for (const id of ["colorful_shield","golden_shield","sphere","ice_shield","clan_shield"]) {
    const {arena,a,b}=scene(); arena.random=()=>0;
    b.effects[id]=20000;
    cast(arena,a,"magician_card",b.x,b.y);
    const shot=arena.combat.shots[0];
    const result=arena.combat.impact(shot,b,5050);
    if(id==="clan_shield"){assert.equal(result,"reflected");assert.equal(b.effects.poison,undefined);}
    else {assert(b.effects.poison>5050,id);assert(b.effects.mega_poison>5050);assert(b.effects.cake>5050);}
  }
});
test("Laser stays on the launch part through turns, independent movement and merging", () => {
  const {arena,a,b}=scene(); b.y=2500;
  a.parts=[{id:"west",x:900,y:1000,mass:500,radius:radiusForMass(500)},
    {id:"east",x:1100,y:1000,mass:500,radius:radiusForMass(500)}];
  a.mainPartId="east";arena.syncParts(a);
  cast(arena,a,"laser",1800,1000);
  const shot=arena.combat.shots[0];
  arena.combat.update(5050);
  assert.equal(shot.sourcePartId,"east");
  assert.equal(shot.x,a.parts[1].x+a.parts[1].radius);
  arena.handleInput(a.id,{type:"move",x:100,y:1000},5100);
  arena.combat.update(5100);
  assert.equal(shot.sourcePartId,"east");
  assert.equal(shot.x,a.parts[1].x-a.parts[1].radius);
  assert.equal(shot.dx,-1);
  a.parts[1].x+=35;
  arena.handleInput(a.id,{type:"move",x:a.x,y:a.y+200,keepDirection:true},5150);
  arena.combat.update(5150);
  assert.equal(shot.dx,0);
  assert.equal(shot.dy,1);
  assert.equal(shot.x,a.parts[1].x);
  assert.equal(arena.combat.snapshot()[0].partId,"east");
  a.parts.shift();arena.syncParts(a);arena.combat.update(5200);
  assert.equal(a.parts,null);
  assert.equal(shot.x,a.x);
  assert.equal(shot.y,a.y+a.radius);
  assert.ok(arena.splitPlayer(a,{spawnSerial:a.spawnSerial,sequence:1,x:a.x,y:a.y+400},5250));
  arena.combat.update(5300);
  assert.equal(arena.combat.snapshot()[0].partId,"east");
  a.parts=a.parts.filter(part=>part.id!=="east");arena.syncParts(a);
  assert.equal(arena.combat.snapshot().length,0);
  arena.combat.update(5350);
  assert.equal(arena.combat.snapshot().length,0);
});
test("Laser slows the caster through misses and each exposed player only during contact", () => {
  const {arena,a,b,c}=scene(), players=[a,b,c];
  c.y=1260;
  const move=(p,x,y,t)=>arena.handleInput(p.id,{type:"move",x,y,keepDirection:true},t);
  for(const p of players) move(p,p.x+1000,p.y,5000);
  function step(at,expected) {
    const start=players.map(p=>({x:p.x,y:p.y}));
    arena.step(at);
    players.forEach((p,i)=>{
      const moved=Math.hypot(p.x-start[i].x,p.y-start[i].y);
      const normal=speedForMass(p.mass)*RULES.TICK_MS/1000;
      assert.ok(Math.abs(moved/normal-expected[i])<1e-8,
        `time ${at}, player ${i}: moved ${moved/normal}, expected ${expected[i]}`);
    });
  }
  cast(arena,a,"laser",b.x,b.y);
  step(5050,[.6,.6,1]);
  step(5100,[.6,.6,1]);
  move(a,a.x,a.y+1000,5150);
  step(5150,[.6,1,.6]);
  c.effects.ice_shield=18000;
  step(5200,[.6,1,1]);
  move(a,a.x-1000,a.y,5250);
  step(5250,[.6,1,1]);
  move(a,c.x,c.y,16950);
  c.effects.ice_shield=0;
  step(16950,[.6,1,.6]);
  step(17000,[1,1,1]);
  step(17050,[1,1,1]);
});
test("An exposed player at the laser mass floor still slows, including split impulse", () => {
  const {arena,a,b}=scene();
  b.parts=[0,1].map(i=>({id:"target"+i,x:b.x,y:b.y+i*250,mass:RULES.MIN_PART_MASS,
    radius:radiusForMass(RULES.MIN_PART_MASS),vx:12,vy:0,mergeAt:20000}));
  arena.syncParts(b);
  arena.handleInput(b.id,{type:"move",x:b.x+500,y:b.y,keepDirection:true},5000);
  const oldX=b.parts[0].x, oldY=b.parts[0].y;
  const distance=Math.hypot(500,b.y-oldY);
  cast(arena,a,"laser",oldX,oldY);
  arena.step(5050);
  const normal=speedForMass(RULES.MIN_PART_MASS)*RULES.TICK_MS/1000;
  assert.equal(b.parts[0].mass,RULES.MIN_PART_MASS);
  assert.ok(Math.abs(b.parts[0].x-oldX-(normal*500/distance+12)*.6)<1e-8);
});
test("Ice shield chills on approach once; rose follows the hit player and expires on time",() => {
  const {arena,a,b}=scene();b.x=1100;
  cast(arena,a,"ice_shield",0,0);
  assert.equal(a.effects.ice_shield,25000);
  specials.iceAura(arena,a,5200); assert.equal(b.effects.freeze,15200);
  specials.iceAura(arena,a,5500); assert.equal(b.effects.freeze,15200);
  cast(arena,a,"rose",b.x,b.y,6000);arena.combat.update(6500);
  assert.equal(b.effects.rose,46500);assert.equal(a.effects.rose,undefined);
  assert.equal(passives.outgoing(b,BOOSTERS.get("donut"),7000).amount,525);
  assert.equal(passives.outgoing(b,BOOSTERS.get("donut"),46500).amount,500);
  assert.equal(b.skinId,a.skinId);
});
test("Rose grants XP only for observed active time and leaves kills unchanged",() => {
  const {arena, a:p}=scene();accrual.reset(p,0);let first,second;
  for(let t=50;t<=60000;t+=50){
    if(t===10000)specials.rose(arena,p,t);
    const event=accrual.sample(p,t);if(event){if(!first)first=event;else second=event;}
  }
  assert.equal(first.xpUnits,186000000);assert.equal(second.xpUnits,186000000);
  assert.equal(first.killUnits,second.killUnits);
});
test("A rose hit ends cake and egg growth on the recipient at impact", () => {
  const { arena, a, b } = scene();
  b.x = 1100;
  const cake = BOOSTERS.get("cake");
  for (const player of [a, b]) {
    arena.boosterEffects.apply(player, cake, 4000);
    cast(arena, player, "easter_egg", 0, 0, 4000);
  }
  b.effects.speed = 21000;
  cast(arena, a, "rose", b.x, b.y, 6000);
  arena.combat.update(6500);
  const mass = b.mass;
  assert.ok(mass > 1000);
  assert.equal(b.effects.rose, 46500);
  assert.equal(b.effects.speed, 21000);
  for (const id of ["cake", "easter_egg"]) {
    assert.equal(b.effects[id], undefined);
    assert.ok(a.effects[id] > 6500);
  }
  arena.boosterEffects.tick(b, 11500);
  assert.equal(b.mass, mass);
  arena.boosterEffects.apply(b, cake, 12000);
  arena.boosterEffects.tick(b, 13000);
  assert.ok(b.mass > mass);
});
test("Card can deal poison, mega poison and cake simultaneously, never immediate attacks", () => {
  const {arena,b}=scene();
  arena.random=()=>0;
  assert.deepEqual(specials.deal(arena,b,5000),["poison","mega_poison","cake"]);
  assert.equal(b.damageTicks.length,2);assert.equal(b.effects.cake,45000);
  for(let seed=1;seed<100;seed++){
    let x=seed;arena.random=()=>((x=(x*1664525+1013904223)>>>0)/4294967296);
    const hand=specials.deal(arena,b,5000);
    assert.equal(new Set(hand).size,3);assert(hand.every(id=>BOOSTERS.get(id).durationMs>0&&!["vortex","knuckles"].includes(id)));
  }
});
test("Under stone no steering step moves toward the cursor; sword, nuts and rose rotate",() => {
  const {arena,a}=scene();a.stopped=false;a.effects.stone=10000;
  const ys=[];
  for(let t=5000;t<10000;t+=27){a.x=1000;a.y=1000;a.targetX=3000;a.targetY=1000;arena.moveParts(a,t,1);
    assert(a.x<=1000);ys.push(a.y-1000);}
  assert(Math.min(...ys)<0&&Math.max(...ys)>0);
  for(const boosterId of ["fire_sword","nut","rose"])assert.notEqual(renderer.appearance({boosterId,spinMs:700},1).rotation,0);
});


test("Laser keeps independent clocks for every intersected part across owners and shields", () => {
  const {arena,a,b,c}=scene();
  b.parts=[{id:"first",x:1170,y:1000,mass:1000,radius:radiusForMass(1000)},
           {id:"second",x:1210,y:1000,mass:1000,radius:radiusForMass(1000)}];
  b.mainPartId="first"; arena.syncParts(b);
  c.x=1240; c.y=1000; c.effects.ice_shield=5350;
  cast(arena,a,"laser",1600,1000);
  arena.combat.update(5250);
  arena.combat.update(5500);
  assert.deepEqual([a.mass,b.parts[0].mass,b.parts[1].mass,c.mass],[1120,950,950,980]);
  b.parts[0].y=1600;
  arena.combat.update(5750);
  assert.deepEqual([a.mass,c.mass],[1170,950]);
  b.parts[0].y=1000;
  arena.combat.update(6000);
  assert.deepEqual([a.mass,b.parts[0].mass,b.parts[1].mass,c.mass],[1240,930,900,930]);
  assert.equal(a.mass+b.mass+c.mass,4000);
});

test("Cake ends Rose immediately and preserves the elapsed Rose XP fraction",()=>{
  const {arena,a,b}=scene();
  specials.rose(arena,b,5000);
  arena.boosterEffects.apply(b,BOOSTERS.get("cake"),7000,true);
  assert(!b.effects.rose); assert(b.effects.cake>7000);
  assert.equal(b.roseEndsAt,7000);
  specials.rose(arena,b,7500);
  assert(!b.effects.cake);assert.equal(b.roseEndsAt,47500);
});
test("A harpoon into spawn protection pulls only its owner",()=>{
  const {arena,a,b}=scene();b.protectedUntil=12000;
  const before=a.x, victim=b.x;
  arena.combat.impact({id:"test",boosterId:"harpoon",ownerId:a.id,ownerLife:a.lifeId,dx:1,dy:0,x:b.x,y:b.y},b,5000);
  arena.combat.movePull(a,6000);
  assert.equal(a.x-before,require("../../src/server/boosters/booster-catalog").BOOSTER_RULES.HARPOON_SPEED);
  assert.equal(b.x,victim);
});
