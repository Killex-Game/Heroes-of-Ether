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

test("loose ether index includes every real overlap once and preserves its original order", () => {
  const battle = createBattle(false);
  for (let seed = 1; seed <= 240; seed++) {
    let state = seed;
    function random() {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    }
    const cells = Array.from({ length: 1 + seed % 8 }, () => ({
      x: random() * battle.width, y: random() * battle.height, mass: 2 + random() * 9998,
    }));
    const factor = [0.75, 1, 1.25, 2][seed % 4];
    const food = battle.physics.ether = Array.from({ length: 47 + seed % 160 }, (_, i) => {
      const target = cells[i % cells.length];
      return {
        x: i % 5 ? random() * battle.width : target.x,
        y: i % 5 ? random() * battle.height : target.y,
        radius: 1 + random() * 24, ejected: i % 2 === 0,
      };
    });
    battle.physics.tick++;
    const ordinals = battle.looseFoodOrdinals(cells, factor);
    const hits = id => cells.some(c => {
      const f = food[id];
      const reach = (16 + Math.sqrt(c.mass) * 2.5) * (f.ejected ? 1 : factor) + f.radius;
      return Math.hypot(c.x - f.x, c.y - f.y) < reach;
    });
    const all = food.map((_, id) => id);
    const expected = all.filter(hits);
    assert(expected.length > 0, "expected overlap for seed " + seed);
    assert.deepEqual((ordinals || all).filter(hits), expected, "seed " + seed);
  }
});
