"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const rules = require("../../public/shared/arena-emotes");
const { ArenaEmotes } = require("../../src/server/arena/emotes");
const { Renderer, placement } = require("../../public/arena/emote-renderer");
const accessories = require("../../public/arena/accessory-renderer");

test("emotion keys are bounded and ignore repeats, shortcuts and IME", () => {
  for (let n = 1; n <= 9; n++) {
    assert.equal(rules.key({ code: "Digit" + n, key: String(n) }), n);
    assert.equal(rules.key({ code: "Numpad" + n, key: String(n) }), n);
  }
  for (const code of ["Digit0", "Numpad0", "KeyA", "F1", "Digit10"])
    assert.equal(rules.key({ code }), null);
  for (const flag of ["repeat", "isComposing", "ctrlKey", "altKey", "metaKey", "shiftKey", "defaultPrevented"])
    assert.equal(rules.key({ code: "Digit1", [flag]: true }), null);
  assert.equal(rules.key({ code: "Numpad1", key: "End" }), null);
});

test("emotions are room-local, bounded, replaceable and never queue slow sockets", () => {
  const service = new ArenaEmotes(), room = {}, other = {}, sent = [];
  const peer = () => ({ readyState: 1, bufferedAmount: 0 });
  const a = peer(), b = peer(), c = peer(), slow = { ...peer(), bufferedAmount: 16385 };
  service.join(room, a); service.join(room, b); service.join(other, c); service.join(room, slow);
  const p = { id: "actor", profileId: "account", spawnSerial: 1, parts: [{}] };
  const source = structuredClone(p), send = (ws, packet) => sent.push([ws, JSON.parse(packet)]);
  assert(service.send(room, p, { index: 8, spawnSerial: 1, playerId: "victim" }, 0, send));
  assert.deepEqual(sent.map(r => r[0]), [a, b]);
  assert(sent.every(r => r[1].playerId === "actor" && r[1].index === 8));
  assert(!service.send(room, p, { index: 9, spawnSerial: 1 }, 4999, send));
  service.leave(room, b);
  assert(service.send(room, p, { index: 9, spawnSerial: 1 }, 5000, send));
  assert.equal(sent.length, 3); assert.equal(sent[2][0], a);
  assert.deepEqual(p, source);
});

test("dead, departed, stale and malformed requests cannot broadcast an emotion", () => {
  for (const patch of [{ dead: true }, { isRemnant: true }, { profileId: null }, { parts: [] }]) {
    const s = new ArenaEmotes();
    assert(!s.send({}, { id: "p", profileId: "a", spawnSerial: 1, parts: [{}], ...patch },
      { index: 1, spawnSerial: 1 }, 0, () => assert.fail("unexpected send")));
  }
  for (const input of [{ index: 0 }, { index: 10 }, { index: "1" }, { index: 1.2 },
    { index: 1, spawnSerial: 2 }, { index: 1, spawnSerial: "1" }]) {
    const s = new ArenaEmotes();
    assert(!s.send({}, { id: "p", profileId: "a", spawnSerial: 1, parts: [{}] },
      { spawnSerial: 1, ...input }, 0, () => assert.fail("unexpected send")));
  }
});

test("emote overlaps every hat, stays centered and scales with each body", () => {
  const hats = [null, "novice_hat", "rabbit_ears", "title_emperor_hat", "magician_hat", "sombrero_hat"];
  for (const hat of hats) for (const scale of [0.1, 0.5, 1, 2]) for (const radius of [8, 30, 150, 600]) {
    const body = { x: 140, y: 200, radius }, outfit = { hat };
    const rect = placement(outfit, body, scale);
    assert(Math.abs(rect.x + rect.width / 2 - body.x) < 1e-9);
    assert(rect.y + rect.height <= body.y - radius);
    for (const accessory of accessories.placements(outfit, { ...body, scale }))
      { assert(rect.y < accessory.y); assert(rect.y + rect.height > accessory.y); }
    assert(rect.width * scale >= 24 - 1e-9 && rect.width * scale <= 64 + 1e-9);
  }
});

test("renderer replaces one emotion per player, expires without timers and bounds texture memory", () => {
  let loaded = 0;
  const r = new Renderer(() => { loaded++; return { complete: true, naturalWidth: 128 }; });
  const ctx = { drawImage(...args) { this.calls.push(args); }, calls: [] };
  const p = { id: "p", spawnSerial: 1 }, body = { x: 50, y: 80, radius: 20 };
  r.receive({ playerId: "p", spawnSerial: 1, index: 1 }, 0);
  for (let i = 0; i < 4; i++) r.draw(ctx, p, { ...body, x: 50 + i * 60 }, 1, 20);
  assert.equal(ctx.calls.length, 4); assert.equal(loaded, 1);
  r.receive({ playerId: "p", spawnSerial: 1, index: 2 }, 100);
  assert.equal(r.active.size, 1); assert.equal(loaded, 1);
  r.draw(ctx, { ...p, spawnSerial: 2 }, body, 1, 150);
  r.draw(ctx, { ...p, departure: {} }, body, 1, 150);
  assert.equal(ctx.calls.length, 4);
  r.prune(3100); assert.equal(r.active.size, 0);
  for (let i = 0; i < 2000; i++) r.receive({ playerId: "p" + i, spawnSerial: 1, index: i % 9 + 1 }, i);
  assert.equal(r.active.size, 512); assert.equal(loaded, 1);
  const remote = {id: "p1999", spawnSerial: 1};
  r.draw(ctx, remote, body, 1, 2000, {left: 300, top: 300, right: 400, bottom: 400});
  assert.equal(loaded, 1);
  r.draw(ctx, remote, body, 1, 2000, {left: 0, top: 0, right: 200, bottom: 200});
  assert.equal(loaded, 2);
  r.clear(); assert.equal(r.active.size, 0);
});

test("opt-in sockets receive ordered batches, legacy sockets remain immediate and joins have no history", () => {
  const stream = new ArenaEmotes(), room = {}, elsewhere = {};
  const socket = () => ({readyState: 1, bufferedAmount: 0, received: []});
  const old = socket(), modern = socket(), other = socket(), late = socket(), slow = socket();
  slow.bufferedAmount = 32000;
  stream.join(room, old); stream.join(room, modern, true); stream.join(room, slow, true);
  stream.join(elsewhere, other, true);
  const a = {profileId: "a", id: "a", mass: 100, spawnSerial: 1},
    b = {profileId: "b", id: "b", mass: 100, spawnSerial: 1};
  const send = (peer, packet) => peer.received.push(JSON.parse(packet));
  assert(stream.send(room, a, {index: 1, spawnSerial: 1}, 10, send));
  assert(stream.send(room, b, {index: 2, spawnSerial: 1}, 10, send, true));
  assert.equal(stream.send(room, a, {index: 3, spawnSerial: 1}, 11, send), false);
  assert.deepEqual(old.received.map(e => e.index), [1, 2]);
  assert.deepEqual(modern.received, []);
  stream.join(room, late, true); // Flush existing recipients before admitting late.
  assert.deepEqual(modern.received, [{type:"emoteBatch",emotes:old.received}]);
  for (const peer of [late, slow, other]) assert.deepEqual(peer.received, []);
  assert.deepEqual(stream.stats, {accepted: 2, singleFrames: 2, batchFrames: 1, deliveredEmotes: 4});
  stream.send(room, a, {index: 3, spawnSerial: 1}, 5010, send);
  stream.leave(room, modern);
  stream.flush(room);
  assert.equal(modern.received.length, 1);
  assert.equal(late.received[0].index, 3);
});

test("negotiation is exact and a timed batch never sends an extra wire packet", t => {
  const { supportsEmoteBatch } = require("../../src/server/arena/emotes");
  const opt = rules.BATCH_PROTOCOL;
  for (const [header, expected] of [[undefined, false], [opt, true], ["first, " + opt + " ,last", true], [opt + "-other", false]]) {
    assert.equal(supportsEmoteBatch({ headers: { "sec-websocket-protocol": header } }), expected);
  }
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stream = new ArenaEmotes(), room = {}, peer = { readyState: 1, bufferedAmount: 0 };
  const emit = i => stream.send(room, { id: String(i), profileId: String(i), mass: 100, spawnSerial: 1 },
    { index: i % 9 + 1, spawnSerial: 1 }, 0, send);
  const packets = [];
  const send = (_, packet) => packets.push(JSON.parse(packet));
  stream.join(room, peer, true);
  for (let i = 0; i < 31; i++) assert(emit(i));
  assert.deepEqual(packets, []);
  assert(emit(31));
  assert.equal(packets[0].emotes.length, 32);
  t.mock.timers.tick(40);
  assert.equal(packets.length, 1);
  assert(emit(32));
  t.mock.timers.tick(39);
  assert.equal(packets.length, 1);
  t.mock.timers.tick(1);
  assert.equal(packets.length, 2);
  assert.equal(packets[1].type, "emote");
  assert.equal(packets[1].playerId, "32");
  assert.equal(stream.stats.deliveredEmotes, 33);
});

test("closed sockets and failed writes are not counted as deliveries", () => {
  const stream = new ArenaEmotes(), room = {}, actor = { id: "p", profileId: "a", mass: 100, spawnSerial: 1 };
  const closed = { readyState: 3, bufferedAmount: 0 }, refused = { readyState: 1, bufferedAmount: 0 };
  stream.join(room, closed);
  stream.join(room, refused);
  stream.flush({});
  assert(stream.send(room, actor, { index: 1, spawnSerial: 1 }, 0, socket => {
    assert.equal(socket, refused);
    return false;
  }));
  assert.deepEqual(stream.stats, { accepted: 1, singleFrames: 0, batchFrames: 0, deliveredEmotes: 0 });
  assert.equal(stream.send({}, { ...actor, mass: 0 }, { index: 1, spawnSerial: 1 }, 0, () => {}), false);
});
