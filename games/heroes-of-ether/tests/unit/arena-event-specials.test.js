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
  return { arena, a:player(1000,1000), b:player(1350,1000), c:player(1000,1350) };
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
  for(let t=5050;t<=11000;t+=50) arena.combat.update(t);
  assert.deepEqual([a.mass,b.mass,c.mass],[1010,990,1000]);
  arena.handleInput(a.id,{type:"move",x:c.x,y:c.y},11000);
  for(let t=11050;t<=17000;t+=50) arena.combat.update(t);
  assert.deepEqual([a.mass,b.mass,c.mass],[1020,990,990]);
  assert.equal(arena.combat.shots.length,0);
});
test("Laser locks only the intersected part and respects receiver capacity and protection",() => {
  const {arena,a,b}=scene();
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
  for (const f of arena.ether) { f.x=a.x;f.y=a.y; }
  arena.collectEther(8100);
  assert.equal(a.alchemyNatural,250);assert.equal(a.mass,1250);
  arena.combat.update(9000);assert.equal(arena.ether.length,0);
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
  const p={effects:{},mass:1000};accrual.reset(p,0);let first,second;
  for(let t=50;t<=60000;t+=50){
    if(t===10000)specials.rose(p,t);
    const event=accrual.sample(p,t);if(event){if(!first)first=event;else second=event;}
  }
  assert.equal(first.xpUnits,93000000);assert.equal(second.xpUnits,93000000);
  assert.equal(first.killUnits,second.killUnits);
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

