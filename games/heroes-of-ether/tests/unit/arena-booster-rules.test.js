"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Arena, radiusForMass } = require("../../src/server/arena/arena-simulation");
const { BOOSTERS, publicCatalog } = require("../../src/server/boosters/booster-catalog");
const { catalogFor, catalogUpdate, fields } = require("../../src/server/boosters/arena-booster-rules");
const { validateCombination, defaults } = require("../../src/server/runtime/game-mechanics");
const { JokerBattle } = require("../../src/server/events/joker-and-magician/joker-battle");
const { rotation } = require("../../src/server/shop/studio-items");

const overrides = {
  booster_meat_amount: 180, booster_meat_cooldownMs: 2000,
  booster_warheads_fan: 3, booster_warheads_flightSpeed: 115, booster_warheads_maxDistance: 200,
  booster_speed_durationMs: 4100, booster_speed_multiplier: 120,
  booster_fire_baseFireFraction: 10, booster_fire_destroyAtOrBelowMass: 40,
};
const settings = Object.freeze({...defaults, ...overrides});
function scene() {
  const arena = new Arena({etherCount:0, world:{width:6000, height:6000}});
  arena.boosters = catalogFor(settings);
  const player = arena.addPlayer(0, "a");
  Object.assign(player, {x:1000,y:1000,protectedUntil:0,level:121,mass:1000,radius:radiusForMass(1000)});
  return {arena, player};
}
function cast(arena,p,id,now) {
  arena.prepareBooster(p.id, {boosterId:id,spawnSerial:p.spawnSerial,aimX:p.x+1000,aimY:p.y}, now)();
}
test("owner booster fields derive from every usable non-potion item with valid defaults", () => {
  assert.equal(catalogFor(defaults), BOOSTERS);
  assert.equal(catalogFor({}), BOOSTERS);
  assert.equal(catalogFor(settings), catalogFor(settings));
  const ids = new Set(fields.map(field => field.id));
  assert.equal(ids.size, fields.length);
  for (const entry of BOOSTERS.values()) if (entry.ready && entry.kind !== "potion")
    assert(ids.has("booster_" + entry.id + "_cooldownMs"));
  validateCombination(settings);
  assert.throws(() => validateCombination({...settings,booster_laser_minDrain:45}), /Лазера/);
  assert.throws(() => validateCombination({...settings,booster_easter_egg_durationMs:99}), /Интервал/);
  const meat = publicCatalog(catalogFor(settings)).items.find(item=>item.id==="meat");
  assert.match(meat.usage,/180 ед/);
  assert.equal(meat.cooldownMs, 2000);
  assert.equal(catalogFor(settings).get("poison"), BOOSTERS.get("poison"));
  assert.equal(BOOSTERS.get("meat").amount, 700);
});
test("an open client applies compact changes once and recovers after a stale profile response", () => {
  const fs = require("node:fs"), vm = require("node:vm");
  const window = {};
  vm.runInNewContext(fs.readFileSync(require.resolve("../../public/ui/boosters/shop-and-inventory-dialog.js"),"utf8"), {window});
  const client = Object.create(window.KillexBoosterUI.prototype);
  let rendered = 0;
  Object.assign(client, {catalog:publicCatalog(), loading:true, pendingCatalogUpdates:[],game:{},render:()=>rendered++});
  const before = catalogFor(defaults), after = catalogFor(settings);
  const update = JSON.parse(JSON.stringify(catalogUpdate(before,after,12)));
  assert.deepEqual(update.items.map(item=>item.id).sort(), ["fire","meat","speed","warheads"]);
  client.receive(update);
  client.receive(update);
  assert.equal(rendered,1);
  assert.equal(client.item("meat").cooldownMs,2000);
  const older = publicCatalog();
  for(const pending of client.pendingCatalogUpdates) client.applyCatalogUpdate(older,pending);
  assert.equal(older.items.find(item=>item.id==="meat").cooldownMs,2000);
  assert.equal(client.applyCatalogUpdate(older,update),false);
  client.loading=false;
  client.receive(catalogUpdate(after,before,13));
  assert.equal(client.item("meat").cooldownMs,100);
  assert.equal(client.item("meat").usage,BOOSTERS.get("meat").usage);
  assert.equal(catalogUpdate(after,catalogFor({...settings}),14),null);
});
test("a laser and an active Easter egg keep their power, cadence and expiry when regular arena settings change", () => {
  const {arena,player}=scene();
  arena.boosters=catalogFor({...defaults,booster_laser_maxDrain:5,booster_laser_minDrain:5,
    booster_laser_tickMs:200,booster_laser_durationMs:1200,booster_laser_speedMultiplier:80,
    booster_laser_reach:350,booster_easter_egg_amount:80,booster_easter_egg_tickMs:500,
    booster_easter_egg_durationMs:1000});
  const target=arena.addPlayer(0,"b");
  Object.assign(target,{x:1200,y:1000,protectedUntil:0,mass:1000,radius:radiusForMass(1000)});
  cast(arena,player,"laser",5000); cast(arena,player,"easter_egg",5000);
  arena.boosters=BOOSTERS;
  arena.combat.update(5200);
  assert.equal(target.mass,995);
  assert.equal(player.laserSpeedMultiplier,0.8);
  assert.equal(arena.combat.shots[0].beamLength,350);
  assert.equal(arena.combat.shots[0].landsAt,6200);
  arena.boosterEffects.tick(player,7000);
  assert.equal(player.mass,1165);
});
test("normal arena applies actual mass, cooldown, strength and expiry after a settings change", () => {
  const {arena,player} = scene();
  cast(arena,player,"meat",5000);
  assert.equal(player.mass,1180);
  assert.throws(()=>cast(arena,player,"meat",6999),/Подожди/);
  cast(arena,player,"meat",7000);
  assert.equal(player.mass,1360);
  cast(arena,player,"speed",8000);
  assert.equal(player.effects.speed,12100);
  assert.equal(player.effectStrengths.speed,1.2);
  cast(arena,player,"warheads",9000);
  assert.equal(arena.combat.shots.length,3);
  for (const s of arena.combat.shots) {
    assert.equal(s.speed,115);
    assert.equal(s.maxDistance,200);
  }
  cast(arena,player,"fire",9500);
  const shot = arena.combat.shots.at(-1);
  const target = arena.addPlayer(0,"b");
  Object.assign(target,{protectedUntil:0, mass:100,radius:radiusForMass(100)});
  arena.boosters = BOOSTERS;
  arena.combat.impact(shot,target,9900,arena.mainBody(target));
  assert.equal(target.mass,90);
  assert.equal(target.dead,false);
});
test("Joker player volleys and boss projectiles share room rules, newly created rooms take the new settings", () => {
  const people = [{id:"p1",name:"Игрок"}];
  const battle = new JokerBattle(people,1000,()=>0.4,settings);
  const player=battle.players[0];
  Object.assign(player,{level:121,protectedUntil:0});
  battle.prepareUse(player,"warheads",5000,player.x+700,player.y)();
  assert.equal(battle.physics.combat.shots.length,3);
  assert(battle.physics.combat.shots.every(s=>s.speed===115 && s.damage===battle.weapons.warheads.damage));
  battle.physics.combat.bossCast(battle.tactics.parts[0],0,"warheads",6000)();
  assert.equal(battle.physics.combat.shots.length,6);
  assert.equal(battle.physics.combat.shots.at(-1).maxDistance,200);
  const next = new JokerBattle(people,1000,()=>0.4,defaults);
  assert.equal(next.physics.boosters.get("warheads").fan,5);
  assert.equal(battle.physics.boosters.get("warheads").fan,3);
});
test("exchange hints use the owner rules displayed in the shop", () => {
  const world={administration:{studioMechanics:{values:{booster_rose_durationMs:18000}}}};
  let found = false;
  for(let day=0;day<7;day++) for(const offer of rotation(day*86400000,world).offers)
    for(const art of offer.artwork||[]) if(art.hint?.name==="Роза"){
      assert.match(art.hint.usage,/18000 мс/); found=true;
    }
  assert(found);
});
