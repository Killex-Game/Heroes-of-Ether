"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { JokerBattle } = require("../../src/server/events/joker-and-magician/joker-battle");

function createBattle(scanAll) {
  const battle = new JokerBattle([{ id: "first" }, { id: "second" }], 1000, () => 0.4);
  if (scanAll) battle.looseFoodOrdinals = () => null;
  for (const orb of battle.food) orb.returnsAt = Infinity;
  for (const actor of battle.players) Object.assign(actor, { x: 259, y: 256 });
  const actor = battle.players[0];
  battle.split(actor, 1050, 1);
  assert.equal(actor.parts.length, 2);
  for (const [i, part] of actor.parts.entries()) Object.assign(part, { x: 245 + i * 30, y: 252 });
  return battle;
}

function orb(i) {
  return {
    id: i, x: 128 + (i * 37) % 800, y: 128 + (i * 23) % 400, radius: 7, value: 2,
    ejected: i % 4 !== 0, sourceId: i % 3 === 0 ? "first" : "outside", sourcePickupAt: 1400,
  };
}

function outcome(scanAll, count) {
  const battle = createBattle(scanAll);
  const queued = [];
  const credits = [];
  battle.queueNatural = (actor, amount, settle) => {
    credits.push([actor.id, amount]);
    queued.push(settle);
  };
  const food = battle.physics.ether = Array.from({ length: count }, (_, i) => orb(i));
  const snapshots = [];
  const observe = () => snapshots.push({
    food: battle.physics.ether.map(f => [f.id, !!f.reserved]),
    mass: battle.players.map(p => [p.mass, ...battle.bodies(p).map(c => c.mass)]),
    credits: credits.map(c => [...c]),
  });
  for (const actor of battle.players) battle.collectFood(actor, 1200);
  observe();
  while (queued.length) queued.shift()(false);
  observe();
  food.push({ ...orb(count), x: 257, y: 255, ejected: false });
  for (const actor of battle.players) battle.collectFood(actor, 1210);
  observe();
  while (queued.length) queued.shift()(true);
  observe();
  // A new same-length list can occupy different grid cells within the same tick.
  battle.physics.ether = battle.physics.ether.map(f => ({ ...f, x: 1050 + f.id % 150, y: 1150 }));
  for (const actor of battle.players) battle.collectFood(actor, 1600);
  observe();
  battle.physics.tick++;
  for (const orb of battle.physics.ether) { orb.x = 250; orb.y = 240; }
  for (const actor of battle.players) battle.collectFood(actor, 1650);
  while (queued.length) queued.shift()(true);
  observe();
  return snapshots;
}

test("boss loose ether uses arena pickup order across splits, reservations and same-tick replacements", () => {
  for (const count of [0, 47, 48, 128, 400])
    assert.deepEqual(outcome(false, count), outcome(true, count), "orb count " + count);
});
