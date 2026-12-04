"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const wire = require("../../public/shared/arena-wire");
const { ArenaStateStream } = require("../../src/server/arena/state-stream");
const { ArenaStateWorkers } = require("../../src/server/arena/state-workers");

function peer(protocol, pool) {
  const ws = { playerId: "p0", protocol, readyState: 1, bufferedAmount: 0 }, decoder = new wire.Decoder(), raw = [], states = [];
  const send = (_, bytes) => {
    const packet = JSON.parse(bytes), value = decoder.decode(packet);
    raw.push(packet); delete value.playersDelta; delete value.foodDelta;
    states.push(structuredClone({ ...value, allFood: [...decoder.food.values()] }));
  };
  return { ws, raw, states, decoder, stream: pool ? pool.createStream("room", ws, send) : new ArenaStateStream(ws, send, () => 100) };
}
function scene(tick) {
  const players = Array.from({ length: 6 }, (_, i) => ({
    id: "p" + i, x: 100 + i * 10 + tick, y: 100, mass: 350.125 + tick, radius: 30,
    name: "Игрок 😀 " + i, account: { vip: true, premium: tick % 2 === 0, deadline: 9000 },
    pet: { id: "manya", level: 5, active: true, stock: { fire: tick }, vitality: 99 },
    boosterUses: { meat: tick }, forcedMovement: tick % 4 === 0,
    effects: [{ id: "golden_shield", remainingMs: 9000.123456789 - tick * 50 }, { id: "future_effect", remainingMs: 4.55 }],
    instantEffects: tick % 3 ? [{ id: "meat", remainingMs: 345 }] : null,
    ...(tick % 4 ? { futureExtension: { nested: [tick, null, "😀"] } } : {}),
    parts: Array.from({ length: 1 + tick % 4 }, (_, j) => ({ id: `p${i}c${j}`, x: 101 + tick + j, y: 100,
      mass: 87.53125, radius: 20.25, mergeMs: 9000 - tick * 50, mergeVersion: 1,
      ...(tick % 6 === 0 ? { birth: { tick, x: 100.123456, y: 200.654321 } } : {}) })),
  }));
  if (tick % 13 === 0) players.splice(2, 2);
  if (tick % 7 === 0) players.reverse();
  return { type: "state", tick, world: { width: 6000, height: 4000 }, players,
    ether: [{ id: "e1", x: 100 + tick, y: 100, value: 5, radius: 6, ejected: true,
      ...(tick % 5 ? { birth: { tick: 1, x: 100.123456789, y: 100 } } : { extra: "new" }) }],
    events: [{ type: "split", playerId: "p0", tick }], audioEvents: [], visualEvents: [],
    projectiles: [{ id: "s1", x: 100 + tick, y: 90, ownerId: "p1" }], hazards: [] };
}
test("effect schema preserves known and unknown effects, extensions, null and legacy arrays", () => {
  for (const value of [null, [], false, "extension", [{ id: "speed", remainingMs: 1.55 }],
    [{ id: "future", remainingMs: 123.456 }], [{ id: "speed", remainingMs: 10, extra: true }],
    [["legacy", 4]], [null, 3, false], [{ id: "__proto__", remainingMs: 4 }]])
    assert.deepEqual(wire.unpackEffects(wire.packEffects(value)), value);
  for (const value of [null, [2, []], [1, null], [1, [[1000, 2]]], [1, [[-1, 2]]], [1, [[1, "2"]]]])
    assert.throws(() => wire.unpackEffects(value));
});
test("shared effect countdowns preserve exact values and send full rows when the layout or precision changes", () => {
  const before = [{ id: "shield", remainingMs: 1500.5 }, { id: "new_effect", remainingMs: 500.125 }];
  const after = before.map(row => ({ ...row, remainingMs: row.remainingMs - 50 }));
  const delta = wire.effectTimerDelta(after, before);
  assert.equal(delta, 50);
  assert.deepEqual(wire.unpackEffects(delta, before), after);
  assert.equal(before[0].remainingMs, 1500.5);
  for (const changed of [after.slice(1), after.toReversed(), [{ ...after[0], label: "shield" }, after[1]],
    [after[0], { ...after[1], remainingMs: 0 }], [], null])
    assert.equal(wire.effectTimerDelta(changed, before), undefined);
  assert.equal(wire.effectTimerDelta(after, [{ ...before[0], extra: 0 }, before[1]]), undefined);
  assert.equal(wire.effectTimerDelta([{ id: "speed", remainingMs: 0.01 }], [{ id: "speed", remainingMs: 1e18 }]), undefined);
  for (const prior of [null, [], [{ id: "speed", remainingMs: 10, extra: 1 }]])
    assert.throws(() => wire.unpackEffects(delta, prior));
});
test("grouped part movements restore identical positions, fractional mass and independent merge and burn timers", () => {
  const initial = Array.from({ length: 16 }, (_, i) => ({
    id: "part-" + i, x: 50 + i, y: 70 - i, radius: 17.25, mass: 65.0125,
    mergeVersion: 0, mergeMs: 30000 + i * 50, burnMs: 6000,
  }));
  const packed = parts => wire.packPlayer({ parts }).parts;
  const base = packed(initial);
  for (const mode of ["uniform", "mixed", "differentTimers", "reordered"]) {
    const next = initial.map((p,i) => ({
      ...p, x: p.x + 3.25, y: p.y - 0.5,
      mergeMs: p.mergeMs - (mode === "differentTimers" ? 50 + i : 50),
      ...(mode === "mixed" && [0, 9, 15].includes(i) ? { mass: 67.0125, burnMs: p.burnMs + 0.25 } : {}),
    }));
    if (mode === "reordered") {
      next.reverse();
      next[1] = { ...next[1], id: "new-part", birth: { tick: 3, parentId: initial[0].id, x: 60, y: 70 } };
    }
    const compact = wire.formationDelta(packed(next), base, true);
    const legacy = wire.formationDelta(packed(next), base);
    const blob = typeof compact === "string" ? compact : compact.data;
    assert.equal(blob[0], mode === "mixed" || mode === "reordered" ? "!" : "~");
    assert(JSON.stringify(compact).length < JSON.stringify(legacy).length);
    const d = new wire.Decoder();
    const decode = parts => d.decode({ playersDelta: { removed: [], upsert: [{id:"p",parts}] } }).players[0].parts;
    const previous = decode(base);
    assert.deepEqual(decode(compact),next);
    assert.deepEqual(previous.map(({ birth, ...part }) => part),initial);
  }
  assert.equal(wire.formationDelta(base,base,true),"");
});
test("player schema validates masks, row lengths and extension collisions", () => {
  assert.equal(wire.resolvePlayerId(0, ["a", "z"]), "a");
  for (const invalid of [-1, 0.5, NaN, Infinity, 2, 2 ** 54])
    assert.throws(() => wire.resolvePlayerId(invalid, ["a", "z"]), /Invalid player reference/);
  for (const value of [["p", -1], ["p", 65536], ["p", 1], ["p", 0, 1], ["p", 0, { x: 4 }],
    ["p", 0, { id: "q" }], ["p", 0, {}, {}], [4, 0], ["p", 64, [1, [[999, 2]]]]])
    assert.throws(() => wire.unpackPlayerChange(value));
  const extension = JSON.parse('{"__proto__":{"test":1},"unknown":[1,null]}');
  const value = wire.unpackPlayerChange(["p", 1, 0, extension]);
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.deepEqual(value.__proto__, { test: 1 }); assert.deepEqual(value.unknown, [1, null]);
  assert.equal(value.x, 0);
});
test("mixed schema versions yield exact states through splits, field deletion, view changes and backpressure", () => {
  const peers = [wire.PROTOCOL, wire.SCHEMA_PROTOCOL, wire.PLAYER_SCHEMA_PROTOCOL, wire.FOOD_MOTION_PROTOCOL, wire.PLAYER_REF_PROTOCOL, wire.EFFECT_TIMER_PROTOCOL, wire.GROUPED_MOTION_PROTOCOL].map(protocol => peer(protocol));
  let retained, original;
  for (let tick = 1; tick <= 120; tick++) {
    const frame = scene(tick);
    for (const c of peers) {
      c.stream.viewport = tick % 19 < 4 ? { x: 3000, y: 3000, width: 400, height: 400 } : null;
      c.ws.bufferedAmount = tick % 11 < 3 ? 100000 : 0;
      c.ws.playerId = tick > 80 ? "p1" : "p0";
      if (tick % 5) c.stream.acknowledge(c.stream.sequence);
      c.stream.publish(frame);
    }
    for (const c of peers.slice(1)) assert.deepEqual(c.states, peers[0].states);
    if (tick === 10) { retained = peers[2].states.at(-1); original = structuredClone(retained); }
  }
  assert.deepEqual(retained, original);
  assert(peers[2].raw.some(p => p.playersDelta.upsert.some(Array.isArray)));
  assert(peers[0].raw.every(p => p.playersDelta.upsert.every(row => !Array.isArray(row))));
  assert(peers.slice(0,-3).every(c => c.raw.every(p => !p.playersDelta.refs)));
  assert(peers.at(-1).raw.some(p => p.playersDelta.upsert.some(row => typeof row[0] === "number")));
  assert(peers.at(-1).raw.some(p => p.playersDelta.removed.some(ref => typeof ref === "number")));
  const rejoin = peer(wire.EFFECT_TIMER_PROTOCOL); rejoin.stream.publish(scene(121));
  assert(rejoin.raw[0].playersDelta.upsert.every(row => typeof row[0] === "string"));
  const fresh = peer(wire.PROTOCOL); fresh.stream.publish(scene(121));
  assert.deepEqual(rejoin.states, fresh.states);
});
test("timer deltas depend on each connection's sent baseline and its negotiated protocol", () => {
  const peers = [wire.EFFECT_TIMER_PROTOCOL, wire.PLAYER_REF_PROTOCOL, wire.EFFECT_TIMER_PROTOCOL].map(protocol => peer(protocol));
  for (let tick = 1; tick <= 4; tick++) {
    const frame = scene(tick);
    for (const p of frame.players) {
      p.effects = [{ id: "speed", remainingMs: 1000 - 50 * tick }];
      p.instantEffects = [{ id: "future", remainingMs: 500 - 10 * tick }];
    }
    for (const [i, c] of peers.entries()) {
      c.stream.acknowledge(c.stream.sequence);
      c.ws.bufferedAmount = i === 2 && tick === 3 ? 100000 : 0;
      c.stream.publish(frame);
    }
  }
  function lastField(c, key) {
    const row = c.raw.at(-1).playersDelta.upsert[0];
    const preceding = row[1] & ((1 << wire.playerKeys.indexOf(key)) - 1);
    return row[2 + preceding.toString(2).replace(/0/g, "").length];
  }
  for (const [key, elapsed] of [["effects", 50], ["instantEffects", 10]]) {
    assert.equal(lastField(peers[0], key), elapsed);
    assert(Array.isArray(lastField(peers[1], key)));
    assert.equal(lastField(peers[2], key), elapsed * 2);
  }
  for (const c of peers.slice(1)) assert.deepEqual([...c.decoder.players], [...peers[0].decoder.players]);
});
for (const protocol of [wire.PLAYER_SCHEMA_PROTOCOL, wire.PLAYER_REF_PROTOCOL, wire.EFFECT_TIMER_PROTOCOL, wire.GROUPED_MOTION_PROTOCOL])
test(protocol + " survives encoding worker failure and starts a complete fresh baseline", async t => {
  const pool = new ArenaStateWorkers({ maxWorkers: 1, onError: () => {} }); t.after(() => pool.close());
  const worker = peer(protocol, pool), legacy = peer(wire.PROTOCOL);
  async function until(fn) { const end = Date.now() + 5000; while (!fn()) { if (Date.now() > end) throw Error("Worker timeout"); await delay(5); } }
  for (let tick = 1; tick < 6; tick++) {
    const frame = scene(tick); for (const c of [worker, legacy]) c.stream.publish(frame);
    await until(() => worker.raw.at(-1)?.tick === tick);
    assert.deepEqual(worker.states.at(-1), legacy.states.at(-1));
    for (const c of [worker, legacy]) c.stream.acknowledge(c.stream.sequence);
  }
  await worker.stream.room.lane.worker.terminate(); await until(() => pool.stats.failures === 1 && worker.raw.at(-1).stateReset);
  assert.deepEqual([...worker.decoder.players], [...legacy.decoder.players]);
  assert.deepEqual([...worker.decoder.food], [...legacy.decoder.food]);
});

test("compact part births retain parent identities, appearance order and older frames", () => {
  const parent = "01234567-89ab-cdef-0123-456789abcdef";
  const child = "00000000-0000-0000-0000-000000000001";
  const absent = "fedcba98-7654-3210-fedc-ba9876543210";
  const part = (id, birth) => ({
    id, x: 30, y: 40, mass: 100, radius: 5, mergeVersion: 0, mergeMs: 0, burnMs: 0,
    ...(birth ? { birth } : {}),
  });
  const special = "~ABCDEFGHIJKLMNOPQRSTUV";
  const origin = { tick: 9, x: 0, y: 7.25 };
  const phases = [
    [part(parent), part(special)],
    [part(parent), part(special), part(child, { ...origin, parentId: parent })],
    [part(child, { ...origin, parentId: absent }), part(special, { ...origin, note: "future" })],
    [part(special, { ...origin, parentId: "~literal" }), part(child)],
    [part(child), part(parent, origin)],
    [],
  ];
  const decoder = new wire.Decoder();
  let previous, retained;
  for (const [phase, next] of phases.entries()) {
    const rows = wire.packPlayer({ parts: next }).parts;
    const field = wire.formationDelta(rows, previous, true, true);
    assert.equal(typeof field.m, "string");
    if (phase === 1) {
      assert.equal(field.p, 2);
      assert.equal(field.b[0][4], 0);
    }
    const value = decoder.decode({ playersDelta: { removed: [], upsert: [{ id: "owner", parts: field }] } }).players[0].parts;
    assert.deepEqual(value, next);
    if (retained) assert.deepEqual(retained, phases[phase - 1]);
    previous = rows;
    retained = value;
  }
});
