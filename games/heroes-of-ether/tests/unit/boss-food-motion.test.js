"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const wire = require("../../public/shared/joker-wire");
const { packFoodMotion } = require("../../src/server/events/joker-and-magician/boss-motion-packing");

const points = Array.from({ length: 64 }, (_, i) => [100 + i, 500 - i, 4, i % 3]);
const initial = { context: { id: "boss" }, food: points, shots: [], players: [] };
const moves = points.map(([x, y]) => [x + 0.1, y - 0.2]);
const motion = foodOps => ({ motion: 1, players: [], shots: [], foodOps });

test("ordered moving food survives copies, seeks, spawns and a second update", () => {
  const first = wire.readUpdate(initial);
  const before = structuredClone(first);
  const ops = [...moves.slice(0, 24), 3, [48], ...moves.slice(48), [902, 103, 5, 1]];
  const update = motion(ops);
  const packed = packFoodMotion(update, first.frame.food);
  assert.equal(typeof packed.foodDeltas, "string");
  assert(JSON.stringify(packed).length < JSON.stringify(update).length);
  const next = wire.readUpdate(packed, first);
  assert.deepEqual(next, wire.readUpdate(update, first));
  assert.deepEqual(first, before);
  assert.equal(next.frame.foodDeltas, undefined);
  const follow = motion(next.frame.food.map(([x, y]) => [Math.round(x * 10 + 7) / 10, y]));
  const second = packFoodMotion(follow, next.frame.food);
  assert.equal(typeof second.foodDeltas, "string");
  assert.deepEqual(wire.readUpdate(second, next), wire.readUpdate(follow, next));
});

test("sparse or unrepresentable motion retains the exact legacy packet", () => {
  for (const update of [initial, motion(moves.slice(0, 7)), motion([64]),
    motion([...moves.slice(0, 20), [1.125, 4]]), motion(moves.map(() => [9999999, 9999999]))]) {
    assert.equal(packFoodMotion(update, points), update);
  }
});

test("invalid packed food cannot apply a partial frame", () => {
  const previous = wire.readUpdate(initial);
  const packed = packFoodMotion(motion(moves), previous.frame.food);
  const bytes = Buffer.from(packed.foodDeltas, "base64");
  for (const edit of [
    { foodDeltas: "!" }, { foodOps: undefined }, { foodDeltas: undefined },
    { foodOps: [-65] }, { foodOps: [[64], -1] },
    { foodDeltas: bytes.subarray(1).toString("base64") },
    { foodDeltas: Buffer.concat([bytes, Buffer.from([0])]).toString("base64") }
  ]) assert.equal(wire.readUpdate({ ...packed, ...edit }, previous), null);
  assert.equal(wire.readUpdate(packed), null);
  assert.deepEqual(previous.frame.food, points);
});
