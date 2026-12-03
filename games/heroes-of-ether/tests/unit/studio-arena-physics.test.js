"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {Arena, speedForMass, absorptionGain} = require("../../src/server/arena/arena-simulation");
const {JokerBattle} = require("../../src/server/events/joker-and-magician/joker-battle");
const {defaults} = require("../../src/server/runtime/game-mechanics");
const {ArenaProgressShards} = require("../../src/server/profiles/arena-progress-shards");
const {ProfileStore} = require("../../src/server/profiles/profile-store");

test("room snapshot governs movement, W, split and status starts while a second world keeps default physics", () => {
  const first = new Arena({etherCount:0}), second = new Arena({etherCount:0});
  const before = first.addPlayer(0, "existing", {vip:true, premium:false});
  const settings = {...defaults, baseSpeed:104.5, speedMassExponent:0, splitImpulse:12.3,
    mergeDelayMs:530, feedSpeed:275, feedMass:9, feedCooldownMs:450, minSplitMass:10,
    baseStartMass:22, vipStartMass:65, premiumStartMass:110, spawnProtectionMs:700,
    massLimit25:210, absorptionGainPercent:57};
  first.setPhysics(settings);
  assert.equal(before.mass, 50);
  first.resetPlayer(before, 400);
  assert.equal(before.mass, 65);
  assert.equal(before.protectedUntil, 1100);
  const p = first.addPlayer(0, "player", {vip:true, premium:true, startMass:150});
  assert.equal(p.mass, 175);
  assert.equal(first.addPlayer(0, "standard").mass, 22);
  assert.equal(second.addPlayer(0, "default", {vip:true,premium:true}).mass, 150);
  Object.assign(p, {x:400, y:250, targetX:1000, targetY:250, protectedUntil:0});
  first.moveParts(p, 3000, 1);
  assert.ok(Math.abs(p.x - (400 + 104.5 * 0.05)) < 1e-9);
  assert.equal(first.massCapacity(p, p), 35);
  assert.equal(first.snapshot(3000).players.find(row=>row.id===p.id).massLimit, 210);
  assert.equal(first.feedPlayer(p, {sequence:1, spawnSerial:p.spawnSerial, x:800, y:250}, 3000), true);
  assert.equal(first.ether[0].value, 9);
  assert.equal(first.ether[0].vx, 275);
  assert.equal(p.mass, 166);
  assert.equal(p.feedReadyAt, 3450);
  assert.equal(first.splitPlayer(p, {sequence:1, spawnSerial:p.spawnSerial}, 3010), true);
  assert.deepEqual(p.parts.map(part=>part.mass), [83, 83]);
  assert.equal(p.parts[1].vx, 12.3);
  assert.equal(p.mergeAt, 3540);
  first.setPhysics({...settings, mergeDelayMs:900});
  assert.equal(p.mergeAt, 3540);
  assert.equal(speedForMass(1000, second.physics), Math.max(35,83.3 * Math.pow(100,-0.1)));
  assert.equal(absorptionGain(100, first.physics), 57);
});

test("Joker copies shared movement for the next room and retains event start, split count and total mass cap", () => {
  const configured = {...defaults, baseSpeed:110, speedMassExponent:0, vipStartMass:75, jokerStartMass:1200,
    massLimit25:300, minSplitMass:20, feedMass:12, feedCooldownMs:350};
  const fight = new JokerBattle([{id:"actor"}], 3000, ()=>0.5, configured);
  const p = fight.players[0];
  assert.equal(p.mass, 1200);
  assert.equal(fight.physics.maxParts, 8);
  assert.equal(fight.physics.massCapacity(p), 8800);
  assert.equal(speedForMass(p.mass, fight.physics.physics), 110);
  assert.equal(fight.feed(p, 5000, 1), true);
  assert.equal(p.mass, 1188);
  assert.equal(fight.view(5000).feedCooldownMs, 350);
  assert.equal(fight.view(5000).minSplitMass, 20);
});

test("a progress shard applies the same edited per-part mass cap as lobby and the durable owner", async t => {
  const at = Date.UTC(2026,11,3,12);
  const store = new ProfileStore({now:()=>at});
  const token = store.open().token, p = store.find(token);
  const quests = require("../../src/server/progression/personal-quests");
  const row = p.quests.items.find(item=>quests.CATALOG.some(q=>q.id===item.questId && q.tier==="medium"));
  row.questId="heavyweight"; row.progress=100;
  const previousAppearance = store.arenaAppearance(p);
  const access = new (require("../../src/server/admin/owner-access").OwnerAccess)({ownerId:p.id});
  require("../../src/server/admin/studio-mechanics").apply(store,access,p,{revision:0,
    requestId:"studio-cap-edit-owner", reason:"Проверка лимита массы", changes:{massLimit25:210,vipStartMass:66}});
  assert.notEqual(store.arenaAppearance(p),previousAppearance);
  assert.deepEqual(store.arenaAppearance(p).account,store.identity(p).account);
  assert.deepEqual(store.identity(p).account.startMassByStatus,{vip:66,premium:100});
  assert.ok(store.view(p).quests.items.every(item=>item.questId!=="heavyweight"));
  const batch = {id:"studio-cap-sample",at,progress:[{profileId:p.id,type:"lifeStarted",lifeId:"life",mass:20}]};
  const local = store.arenaProgressDraft(store.data,batch.id,batch.progress,at);
  const workers = new ArenaProgressShards({count:1});
  t.after(()=>workers.close());
  const computed = await workers.prepare(store,[batch]);
  const key = Object.keys(store.data.profiles)[0];
  assert.ok(computed, JSON.stringify(workers.stats));
  assert.deepEqual(computed.snapshot.profiles[key].quests, local.next.profiles[key].quests);
  assert.ok(computed.snapshot.profiles[key].quests.items.every(item=>item.questId!=="heavyweight"));
});
