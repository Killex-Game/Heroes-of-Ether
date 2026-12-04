"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const wire = require("../../public/shared/arena-wire");
const { ArenaStateStream } = require("../../src/server/arena/state-stream");

function client(protocol) {
  const decoder = new wire.Decoder(), packets = [], frames = [], bytes = [];
  const ws = { protocol, playerId: "p", readyState: 1, bufferedAmount: 0 };
  const stream = new ArenaStateStream(ws, (_, data) => {
    const packet = JSON.parse(data);
    packets.push(packet); frames.push(decoder.decode(packet)); bytes.push(data.length);
  }, () => 0);
  return { ws, stream, packets, frames, bytes };
}
function scene(t) {
  let parts = Array.from({ length: t % 8 === 0 ? 8 : 16 }, (_, i) => ({
    id: "part-" + (i === 15 ? "new-" + Math.floor(t / 4) : i),
    x: 100 + i * 15.453 - t * 1.001, y: 500 - i * t * 0.017,
    mass: 480000 / (i + 3 + t * 0.13), radius: 20 + i / 3,
    mergeVersion: Math.floor(t / 4), mergeMs: 30000 - t * 50, burnMs: i % 3 ? 0 : 300 - t,
    ...(t % 7 < 3 ? { birth: { tick: Math.floor(t / 7), x: i / 7, y: i / 13 } } : {}),
  }));
  if (t % 3 === 0) parts.reverse();
  if (t % 17 === 0) parts = [];
  return { type: "state", tick: t, world: { width: 6000, height: 4000 },
    players: [{ id: "p", parts, x: 100, y: 500 }, { id: "other", x: 100, y: 500, parts }],
    ether: [], projectiles: [], hazards: [], events: [], audioEvents: [], visualEvents: [] };
}
test("v8 reconstructs reorders, births, merges, burns and stalled snapshots exactly like v7", () => {
  const current = client(wire.PROTOCOL), old = client(wire.PRIVATE_STATE_PROTOCOL);
  const saved = [];
  for (let t = 1; t <= 120; t++) {
    const state = scene(t);
    for (const c of [current, old]) {
      c.ws.bufferedAmount = t % 9 < 2 ? 100000 : 0;
      c.stream.viewport = { x: t % 11 ? 100 : 5000, y: 500, width: 800, height: 600 };
      c.stream.acknowledge(c.stream.sequence);
      c.stream.publish(structuredClone(state));
    }
    assert.deepEqual(current.frames.at(-1)?.players, old.frames.at(-1)?.players);
    if (current.frames.length > saved.length) saved.push(structuredClone(current.frames.at(-1).players));
    assert.deepEqual(current.frames.map(f => f.players), saved, "published old frames are immutable");
  }
  assert.ok(current.packets.some(p => p.playersDelta.upsert.some(p => p.parts?.order)));
  assert.ok(old.packets.every(p => p.playersDelta.upsert.every(p => p.parts?.order === undefined)));
  const size = c => c.bytes.reduce((a, b) => a + b, 0);
  assert.ok(size(current) < size(old) * 0.65, `${size(current)} vs ${size(old)}`);
});
test("v8 preserves JSON fallback for unsupported numeric values and metadata removal", () => {
  const current = client(wire.PROTOCOL), old = client(wire.PRIVATE_STATE_PROTOCOL);
  for (const x of [undefined, 1e20, 5, -1e20, 0]) {
    const frame = scene(3);
    frame.players[0].parts[0].x = x;
    for (const c of [current, old]) {
      c.stream.acknowledge(c.stream.sequence); c.stream.publish(frame);
    }
    assert.deepEqual(current.frames.at(-1).players, old.frames.at(-1).players);
  }
});

test("integer part masses use exact signed changes; fractional and wide changes retain doubles", () => {
  const part = (id, mass) => [id, 100, 200, mass, 10, 0, 0, 0];
  const previous = [part("a", 1600), part("b", 600)];
  for (const [first, second, packed] of [[1605, 588, true], [1600, 588, true],
    [1600.25, 588, false], [1600, 0x3fffffff + 600, true], [1605, 0x40000000 + 600, false], [1600, 600, false]]) {
    const next = [part("a", first), part("b", second)];
    const original = wire.motionDelta(next, previous, false, true);
    const candidate = wire.motionDelta(next, previous, false, true, true);
    assert.equal(candidate.startsWith("$"), packed);
    if (!packed) assert.equal(candidate, original);
  }
  assert.equal(wire.motionDelta([part("a", 1600)], [part("a", 1600.5)], false, false, true),
    wire.motionDelta([part("a", 1600)], [part("a", 1600.5)]));
});

test("v22 preserves the owner and spectator views across splits, fractional masses and congestion", () => {
  const owner = [client(wire.PART_BIRTH_PROTOCOL), client(wire.INTEGER_MASS_PROTOCOL)];
  const spectators = [client(wire.INTEGER_MASS_PROTOCOL), client(wire.PART_BIRTH_PROTOCOL)];
  for (const c of spectators) c.ws.playerId = null;
  let smaller = false;
  for (let tick = 1; tick <= 85; tick++) {
    const state = scene(tick);
    for (const [i, part] of state.players[0].parts.entries()) {
      part.mass = tick % 13 === 0 && i === 1 ? 17.5 : 50 + i * 7 + tick % 11;
      part.x = Math.round(part.x); part.y = Math.round(part.y); part.radius = Math.round(part.radius);
    }
    for (const pair of [owner, spectators]) {
      for (const c of pair) {
        c.ws.bufferedAmount = tick % 11 < 3 ? 100000 : 0;
        c.stream.acknowledge(c.stream.sequence); c.stream.publish(state);
      }
      assert.equal(pair[0].frames.length, pair[1].frames.length);
      for (const key of ["players", "ether", "projectiles", "hazards", "events"])
        assert.deepEqual(pair[0].frames.at(-1)?.[key], pair[1].frames.at(-1)?.[key]);
    }
    if (owner[1].bytes.at(-1) < owner[0].bytes.at(-1)) smaller = true;
  }
  for (const [peer, expectsCompactMass] of [[owner[0], false], [owner[1], true], [spectators[0], true], [spectators[1], false]]) {
    const hasMarker = peer.packets.some(packet => JSON.stringify(packet.playersDelta).includes('"$'));
    assert.equal(hasMarker, expectsCompactMass);
  }
  assert.ok(smaller);
});
