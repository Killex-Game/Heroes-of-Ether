"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { Arena, radiusForMass } = require("../../src/server/arena/arena-simulation");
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
  arena.combat.update(5499);
  assert.equal(b.mass,1000);
  arena.combat.update(5500);
  assert.equal(b.mass,960);
  for(let t=5550;t<=11000;t+=50) arena.combat.update(t);
  assert.deepEqual([a.mass,b.mass,c.mass],[1387, 613, 1000]);
  arena.handleInput(a.id,{type:"move",x:c.x,y:c.y},11000);
  for(let t=11050;t<=17000;t+=50) arena.combat.update(t);
  assert.deepEqual([a.mass,b.mass,c.mass],[1774, 613, 613]);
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
    assert.deepEqual([a.mass,b.mass],id==="ice_shield"?[1000,1000]:[1624, 376],id);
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
test("Laser follows the outermost living part as the player aims, including after merging", () => {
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
  assert.equal(shot.sourcePartId,"west");
  assert.equal(shot.x,a.parts[0].x-a.parts[0].radius);
  assert.equal(shot.dx,-1);
  a.parts=null; a.mainPartId="joined";arena.combat.update(5150);
  assert.equal(shot.sourcePartId,"joined");
});
test("Laser slows both participants by ten percent only on draining steps", () => {
  const {arena,a,b}=scene(), speeds=new Map();
  arena.moveParts=(p,now,multiplier)=>speeds.set(p.id,multiplier);
  cast(arena,a,"laser",b.x,b.y);
  arena.step(5050);
  assert.deepEqual([speeds.get(a.id),speeds.get(b.id)],[.9,.9]);
  b.effects.ice_shield=18000;
  arena.step(5100);
  assert.deepEqual([speeds.get(a.id),speeds.get(b.id)],[1,1]);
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
  assert.equal(first.xpUnits,93000000);assert.equal(second.xpUnits,93000000);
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
  assert.deepEqual([a.mass,b.parts[0].mass,b.parts[1].mass,c.mass],[1080,960,960,1000]);
  b.parts[0].y=1600;
  arena.combat.update(5750);
  assert.deepEqual([a.mass,c.mass],[1120,960]);
  b.parts[0].y=1000;
  arena.combat.update(6000);
  assert.deepEqual([a.mass,b.parts[0].mass,b.parts[1].mass,c.mass],[1158,960,922,960]);
  assert.equal(a.mass+b.mass+c.mass,4000);
});
