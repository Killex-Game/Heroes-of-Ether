"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const wire = require("../../public/shared/arena-wire");
const { ArenaStateStream } = require("../../src/server/arena/state-stream");
function client(protocol = wire.PROTOCOL) {
  const ws = { readyState: 1, bufferedAmount: 0, protocol };
  const buffers = [],
    packets = [],
    decoder = new wire.Decoder();
  const stream = new ArenaStateStream(
    ws,
    (_, data) => {
      buffers.push(data);
      packets.push(decoder.decode(JSON.parse(data)));
    },
    () => 0,
  );
  return { ws, stream, buffers, packets, decoder };
}

test("Ejected food cache preserves movement, metadata changes, room isolation and old frames", () => {
  const a = client(),
    b = client();
  const birth = { tick: 1, x: 10, y: 20 },
    otherBirth = { ...birth };
  const orb = { id: "same-room-local-id", x: 11, y: 21, value: 5, radius: 2, ejected: true, birth };
  let tick = 0;
  const publish = (c, value) => {
    c.stream.publish(state(++tick, [], [{ ...value }]));
    c.stream.acknowledge(c.stream.sequence);
    assert.deepEqual(
      [...c.decoder.food.values()],
      [{ ...value, x: Math.round(value.x * 10) / 10, y: Math.round(value.y * 10) / 10 }],
    );
    return JSON.parse(c.buffers.at(-1));
  };
  publish(a, orb);
  const first = structuredClone(a.packets[0]);
  const original = a.packets[0];
  assert.equal(publish(a, { ...orb, x: 11.01 }).foodDelta.upsert.length, 0);
  assert.equal(publish(a, { ...orb, x: 12 }).foodDelta.upsert[0].length, 3);
  assert.equal(publish(a, { ...orb, x: 12, value: 8 }).foodDelta.upsert[0][3].value, 8);
  publish(b, { ...orb, x: 900, color: "red", birth: otherBirth });
  birth.x = 15;
  publish(a, { ...orb, x: 13 });
  publish(a, { ...orb, extra: { quantity: 3 } });
  publish(a, { ...orb, extra: { quantity: 4 } });
  assert.deepEqual(original, first);
  assert.equal(b.decoder.food.get(orb.id).x, 900);
});

test("Projectile and hazard deltas retain exact geometry, metadata, order and old frame immutability", () => {
  const a = client(),
    b = client(),
    legacy = client(wire.LEGACY_PROTOCOL),
    stalled = client();
  stalled.ws.bufferedAmount = 100000;
  const frames = [
    {
      projectiles: [{ id: "held", held: true, x: 10.1234567, y: 8, length: 20 }],
      hazards: [{ id: "thorn", x: 50, y: 60, mass: 50, radius: 12 }],
    },
    {
      projectiles: [
        { id: "shot", x: 2, y: 3, dx: 0.70710678, dy: 0.70710678 },
        { id: "held", held: true, x: 11, y: 9, length: 21 },
      ],
      hazards: [{ id: "thorn", x: 50, y: 60, mass: 100, radius: 17 }],
    },
    { projectiles: [{ id: "held", x: 11, y: 9, landed: true }], hazards: [] },
    { projectiles: [], hazards: [{ id: "egg", type: "blue", x: 100, y: 120, mass: 50 }] },
  ];
  const saved = [];
  for (let i = 0; i < frames.length; i++) {
    const frame = { ...state(i, []), ...frames[i] };
    for (const c of [a, b, legacy, stalled]) c.stream.publish(frame);
    for (const c of [a, b, legacy]) {
      assert.deepEqual(c.packets.at(-1).projectiles, frame.projectiles);
      assert.deepEqual(c.packets.at(-1).hazards, frame.hazards);
      c.stream.acknowledge(c.stream.sequence);
    }
    assert.equal(a.buffers.at(-1), b.buffers.at(-1));
    saved.push(structuredClone(a.packets.at(-1)));
  }
  assert.deepEqual(a.packets, saved);
  const raw = JSON.parse(a.buffers[2]);
  assert.equal(raw.projectiles, undefined);
  assert.deepEqual(raw.projectilesDelta.removed, ["shot"]);
  assert.deepEqual(raw.projectilesDelta.upsert[0].unset, ["held", "length"]);
  assert.ok(Array.isArray(JSON.parse(legacy.buffers[2]).projectiles));
  stalled.ws.bufferedAmount = 0;
  stalled.stream.flush();
  assert.deepEqual(stalled.packets.at(-1).hazards, frames.at(-1).hazards);
  assert.deepEqual(stalled.packets.at(-1).projectiles, []);
});

test("entity spans preserve ordering on births, removals, movement and reconnection", () => {
  const old = client(wire.GROUPED_MOTION_PROTOCOL), next = client(wire.ENTITY_ORDER_PROTOCOL);
  const rows = Array.from({length: 9}, (_, i) => ({id: "long-entity-identifier-" + i, x: i, y: 0}));
  const reordered = [rows[5], rows[6], {...rows[1], x: 1.375}, {id: "birth", x: 8, y: 0}, rows[7], rows[8]];
  function publish(peer, tick, values) {
    peer.stream.publish({...state(tick, []), projectiles: values, hazards: [...values].reverse()});
    peer.stream.acknowledge(peer.stream.sequence);
    assert.deepEqual(peer.packets.at(-1).projectiles, values);
    assert.deepEqual(peer.packets.at(-1).hazards, [...values].reverse());
    return JSON.parse(peer.buffers.at(-1));
  }
  for (const peer of [old, next]) publish(peer, 1, rows);
  assert(publish(old, 2, reordered).projectilesDelta.ids);
  const packet = publish(next, 2, reordered);
  assert(packet.projectilesDelta.spans);
  assert(packet.projectilesDelta.moves);
  assert(packet.hazardsDelta.spans);
  publish(client(wire.ENTITY_ORDER_PROTOCOL), 2, reordered);
  for (const peer of [old, next]) publish(peer, 3, rows.slice(1, 3));
  for (const invalid of [[0, 3], [0, 1, 0, 1], [0, 2, 1, 1], [1, 1], [0, 1, 1]]) {
    assert.throws(() => next.decoder.entities("projectiles", {removed: [], upsert: [], spans: invalid}));
  }
});

test("projectile area references use the reordered view and preserve complete fields on fallback", () => {
  const old = client(wire.ENTITY_ORDER_PROTOCOL), modern = client(wire.PROJECTILE_AREA_PROTOCOL);
  const rows = Array.from({ length: 5 }, (_, i) => ({
    id: "vortex-part-" + i, boosterId: "vortex", areaRadius: 10, x: i + 10, y: 30, power: 1,
  }));
  const changing = [
    { ...rows[4], areaRadius: 14.25, x: Math.PI, y: Math.E },
    { ...rows[2], id: "new-vortex", areaRadius: 5 },
    { ...rows[0], areaRadius: 10.000000000001 },
    { ...rows[1], areaRadius: 15, x: 20 },
    { ...rows[3], areaRadius: 16, power: 2 },
  ];
  const publish = (peer, snapshot) => {
    peer.stream.publish(snapshot);
    peer.stream.acknowledge(peer.stream.sequence);
    assert.deepEqual(peer.packets.at(-1).projectiles, snapshot.projectiles);
    return JSON.parse(peer.buffers.at(-1)).projectilesDelta;
  };
  const first = { ...state(1, []), projectiles: rows }, next = { ...state(2, []), projectiles: changing };
  for (const peer of [old, modern]) assert.equal(publish(peer, first).areas, undefined);
  assert.equal(publish(old, next).areas, undefined);
  const delta = publish(modern, next);
  assert(delta.spans);
  assert.deepEqual(delta.areas, [[0, 14.25, Math.PI, Math.E], [2, 10.000000000001]]);
  assert.deepEqual(delta.upsert.map(r => r.id), ["new-vortex", rows[1].id, rows[3].id]);
  assert.deepEqual(modern.packets[0].projectiles, rows);
  assert.equal(publish(client(wire.PROJECTILE_AREA_PROTOCOL), next).areas, undefined);
  const { power, ...withoutPower } = changing[2];
  const last = { ...state(3, []), projectiles: [{ ...withoutPower, areaRadius: 20, label: "left" }] };
  assert.deepEqual(publish(modern, last).upsert[0].unset, ["power"]);
  for (const areas of [[[1, 2]], [[0, 2, 3]], [[0, Infinity]], [[0, 2, 3, NaN]]])
    assert.throws(() => modern.decoder.entities("projectiles", { removed: [], upsert: [], areas }));
});

test("Stationary mine/web/stone and hazards are sent once, then removed on leaving the viewport", () => {
  const c = client();
  const frame = {
    ...state(1, []),
    world: { width: 5000, height: 4000 },
    projectiles: ["mine", "web", "stone"].map((boosterId, i) => ({
      id: boosterId,
      boosterId,
      x: 150 + i * 10,
      y: 150,
      landed: true,
      moving: false,
    })),
    hazards: [{ id: "thorn", x: 150, y: 150, radius: 25, mass: 50 }],
  };
  c.stream.viewport = { x: 150, y: 150, width: 600, height: 400 };
  c.stream.publish(frame);
  c.stream.acknowledge(1);
  c.stream.publish({ ...frame, tick: 2 });
  const unchanged = JSON.parse(c.buffers.at(-1));
  assert.deepEqual(unchanged.projectilesDelta, { removed: [], upsert: [] });
  assert.deepEqual(unchanged.hazardsDelta, { removed: [], upsert: [] });
  c.stream.acknowledge(2);
  c.stream.viewport = { x: 4000, y: 3000, width: 600, height: 400 };
  c.stream.publish({ ...frame, tick: 3 });
  assert.deepEqual(c.packets.at(-1).projectiles, []);
  assert.deepEqual(c.packets.at(-1).hazards, []);
  c.stream.acknowledge(3);
  c.stream.viewport = { x: 150, y: 150, width: 600, height: 400 };
  c.stream.publish({ ...frame, tick: 4 });
  assert.deepEqual(c.packets.at(-1).projectiles, frame.projectiles);
  assert.deepEqual(c.packets.at(-1).hazards, frame.hazards);
});
const part = (id, x = 0) => ({
  id,
  x,
  y: 20,
  mass: 50,
  radius: 30,
  mergeVersion: 0,
  mergeMs: 0,
  burnMs: 0,
});
const state = (tick, players, ether = []) => ({
  type: "state",
  tick,
  players,
  ether,
  events: [],
  audioEvents: [],
  visualEvents: [],
});

test("sparse frames preserve cached shots, hazards, food and reliable presentation changes across a stall", () => {
  const before = client(wire.PROJECTILE_AREA_PROTOCOL);
  const after = client(wire.SPARSE_FRAME_PROTOCOL);
  const food = [{ id: "e1", x: 20, y: 30, value: 2 }];
  const shot = { id: "shot", x: 12, y: 30, radius: 5 };
  const thorn = { id: "thorn", x: 10, y: 15, radius: 3 };
  const hero = { id: "hero", x: 10, y: 20, mass: 50, radius: 30 };
  for (let tick = 1; tick <= 12; tick++) {
    const frame = state(tick, [hero], tick < 8 ? food : []);
    frame.projectiles = tick < 6 ? [shot] : [];
    frame.hazards = tick < 10 ? [thorn] : [];
    if (tick === 3) frame.audioEvents = [{ type: "split", id: "audio", playerId: "hero" }];
    for (const peer of [before, after]) {
      peer.ws.bufferedAmount = tick === 3 ? 100000 : 0;
      peer.stream.publish(frame);
      peer.stream.acknowledge(peer.stream.sequence);
    }
    assert.deepEqual(after.packets.at(-1), before.packets.at(-1));
    if (tick === 2) {
      const packet = JSON.parse(after.buffers.at(-1));
      for (const key of ["projectilesDelta", "hazardsDelta", "foodDelta", "visualEvents", "events", "audioEvents"])
        assert(!Object.hasOwn(packet, key), key);
      assert.equal(packet.q, 2);
    }
  }
  assert(after.packets.some(p => p.audioEvents.some(e => e.id === "audio")));
  assert(after.buffers.reduce((n, b) => n + b.length, 0) < before.buffers.reduce((n, b) => n + b.length, 0));
});

test("event rows preserve JSON, unknown extensions and delivery order for mixed spectators", () => {
  for (const protocols of [[wire.ROOM_HEADER_PROTOCOL, wire.EVENT_ROW_PROTOCOL], [wire.EVENT_ROW_PROTOCOL, wire.ROOM_HEADER_PROTOCOL]]) {
    const peers = protocols.map(client);
    const [old, modern] = protocols[0] === wire.EVENT_ROW_PROTOCOL ? [...peers].reverse() : peers;
    for (let tick = 1; tick <= 4; tick++) {
      const frame = {
        ...state(tick, []),
        events: [{ type: "absorbed", victimId: "p", victimPartId: "p1", victimX: 0, victimY: -10.125, tick }],
        audioEvents: [{ id: String(tick), type: "contact", targetId: null, x: -0, y: 1.23456789012345, optional: undefined }],
        visualEvents: [
          { type: "hold", tick, hold: null, shot: { extra: ["ёж", false] } },
          { type: "hold", tick, hold: true, targets: [], shot: {} },
          { type: "drop", tick, key: "a", x: 1, y: 2 },
          { type: "drop", reason: "stop", tick, key: "b", x: 0, y: 0 },
          { type: "extension", tick, "hold,shot": 5 }, [0, "extension", tick, null, null],
        ],
      };
      for (const p of peers) {
        p.ws.bufferedAmount = tick === 2 ? 100000 : 0;
        p.stream.publish(frame);
        p.stream.acknowledge(p.stream.sequence);
      }
      assert.deepEqual(modern.packets.at(-1), old.packets.at(-1));
      for (const section of ["events", "audioEvents", "visualEvents"]) {
        assert(Array.isArray(JSON.parse(old.buffers.at(-1))[section]));
        assert(Array.isArray(JSON.parse(modern.buffers.at(-1))[section].r));
      }
      assert(modern.buffers.at(-1).length < old.buffers.at(-1).length);
      if (tick === 3) assert.deepEqual(modern.packets.at(-1).events.map(e => e.tick), [2, 3]);
    }
    const late = client(wire.EVENT_ROW_PROTOCOL);
    const frame = { ...state(5, []), visualEvents: [[2, "literal", 5, "a", 3, 4], { extension: 1 }] };
    late.stream.publish(frame);
    assert.deepEqual(JSON.parse(late.buffers[0]).visualEvents, frame.visualEvents);
    assert.deepEqual(late.packets[0].visualEvents, frame.visualEvents);
  }
});

test("malformed event batches cannot partially replace the decoder's room header", () => {
  const decoder = new wire.Decoder();
  decoder.decode({ q: 1, h: { b: "original" }, c: 0 });
  for (const r of [
    null, [[200]], [[0, "short"]], [[0, 1, 2, 3, 4, 5, "extra"]],
    [["0", 1, 2, 3, 4, 5]], [[25, ["extension"]]], [[-1, "wrong"]], [[-1, [], "extra"]],
  ]) {
    assert.throws(() => decoder.decode({ q: 2, h: { b: "changed" }, c: 0, audioEvents: { r } }), /Invalid arena event/);
    assert.equal(decoder.decode({ q: 3, h: 0, c: 0 }).backgroundId, "original");
  }
});

test("room headers follow the last delivered frame, including changed and removed map fields", () => {
  const legacy = client(wire.SPARSE_FRAME_PROTOCOL), modern = client(wire.ROOM_HEADER_PROTOCOL);
  const late = client(wire.ROOM_HEADER_PROTOCOL);
  const meta = { serverVersion: "0.6.0", backgroundId: "snow", world: { width: 4800, height: 3200 } };
  const headers = [meta, meta, { ...meta, backgroundId: "night" }, meta, { ...meta, world: { width: 6200, height: 4200 } },
    { world: { width: 6200, height: 4200, layers: [1, 2] }, backgroundId: null }, {}];
  for (const [i, header] of headers.entries()) {
    const frame = { ...state(i + 1, []), ...header, extension: { i } };
    for (const peer of [legacy, modern]) {
      peer.ws.bufferedAmount = i === 2 ? 100000 : 0;
      peer.stream.publish(frame);
      peer.stream.acknowledge(peer.stream.sequence);
    }
    assert.deepEqual(modern.packets.at(-1), legacy.packets.at(-1));
    const raw = JSON.parse(modern.buffers.at(-1));
    if (i === 1 || i === 3) assert.equal(raw.h, 0);
    if (i === 3) {
      late.stream.publish(frame);
      assert.equal(late.packets[0].backgroundId, "snow");
      assert.deepEqual(late.packets[0].world, meta.world);
      assert.notEqual(JSON.parse(late.buffers[0]).h, 0);
    }
    if (i === 4) assert.equal(raw.h.w, 6200);
  }
  assert.deepEqual(modern.packets[0].world, meta.world);
  assert(!Object.hasOwn(modern.packets.at(-1), "world"));
  assert.throws(() => new wire.Decoder().decode({ q: 2, h: 0, c: 0 }), /Missing arena header/);
  assert.throws(() => modern.decoder.decode({ q: 2, h: 0, c: 0, stateReset: true }), /Missing arena header/);
});

test("gift avatar extensions switch and expire through v8 and v10 deltas without changing equipped skin", () => {
  for (const protocol of [wire.PROTOCOL, wire.PLAYER_SCHEMA_PROTOCOL]) {
    const c=client(protocol);let tick=0;
    for (const visual of ["hex","curse","hex",""]) {
      const player={id:"hero",x:100,y:100,radius:20,mass:100,skinId:"moon-dragon",...(visual?{giftVisual:visual}:{})};
      c.stream.publish(state(++tick,[player]));c.stream.acknowledge(c.stream.sequence);
      const decoded=c.packets.at(-1).players.find(p=>p.id==="hero");
      assert.equal(decoded.giftVisual,visual||undefined);assert.equal(decoded.skinId,"moon-dragon");
    }
  }
});
test("v5 decodes the same formations and moving projectiles as v4 after stalls and reorders", () => {
  const current = client(), old = client(wire.PRESENTATION_PROTOCOL);
  let sawParts = false, sawShots = false;
  const makePart = (i, t) => ({
    ...part("cell-" + i, 5800.21 - t * (i + 0.33)),
    y: 0.03 + i * t / 9, mass: 732.123456789 - i * t / 13,
    mergeMs: 3434232 - 50 * t, burnMs: t * 0.02, mergeVersion: t % 2,
    ...(i === 1 && t <= 3 ? { birth: { tick: 1, x: 4, y: 5 } } : {}),
  });
  for (let t = 1; t <= 10; t++) {
    const parts = Array.from({ length: t < 5 ? 12 : 16 }, (_, i) => makePart(i, t));
    const shots = ["held", "fire", ...(t >= 4 ? ["moving"] : [])]
      .map((id, i) => ({ id, x: 200 / (i + t), y: 4000 - t * 0.01234567, landed: false }));
    if (t >= 4) shots.reverse();
    const snapshot = { ...state(t, [{ id: "p", parts }]), projectiles: shots };
    for (const peer of [old, current]) {
      peer.ws.bufferedAmount = t === 6 || t === 7 ? 100000 : 0;
      peer.stream.publish(snapshot);
      peer.stream.acknowledge(peer.stream.sequence);
    }
    assert.deepEqual(current.packets.at(-1).players, old.packets.at(-1).players);
    assert.deepEqual(current.packets.at(-1).projectiles, old.packets.at(-1).projectiles);
    const raw = JSON.parse(current.buffers.at(-1));
    sawParts ||= typeof raw.playersDelta.upsert[0]?.parts === "string";
    sawShots ||= !!raw.projectilesDelta.moves;
    assert.equal(JSON.parse(old.buffers.at(-1)).projectilesDelta.moves, undefined);
  }
  assert.ok(sawParts && sawShots);
});
test("v4 and v3 peers sharing a snapshot receive the same W positions across skipped ticks", () => {
  const current = client(), legacy = client(wire.ENTITY_PROTOCOL);
  const pellet = { id: "e1z141z3", ejected: true, x: 10, y: 11, value: 5 };
  const absorption = {
    type: "absorbed", victimId: "p", victimPartId: "part", tick: 1, victimX: 7, victimY: 8,
    lifeId: "life", killer: { name: "Other" },
  };
  const first = { ...state(1, [], [pellet]), events: [absorption] };
  for (const peer of [legacy, current]) peer.stream.publish(first);
  assert.deepEqual(legacy.packets[0].events[0], absorption);
  assert.deepEqual(current.packets[0].events[0], {
    type: "absorbed", victimId: "p", victimPartId: "part", tick: 1, victimX: 7, victimY: 8,
  });
  const next = state(2, [], [{ ...pellet, x: 6553.5, y: 0.1 }]);
  for (const peer of [current, legacy]) peer.stream.publish(next);
  assert.ok(JSON.parse(current.buffers[1]).foodDelta.moves);
  assert.equal(JSON.parse(legacy.buffers[1]).foodDelta.moves, undefined);
  assert.deepEqual(current.packets[1].etherDelta, legacy.packets[1].etherDelta);
  current.ws.bufferedAmount = 100000;
  current.stream.publish(state(3, [], []));
  current.stream.publish(state(4, [], [{ ...pellet, x: 7000, value: 8 }]));
  current.ws.bufferedAmount = 0;
  current.stream.flush();
  assert.deepEqual(current.decoder.food.get(pellet.id), { ...pellet, x: 7000, value: 8 });
  assert.deepEqual(current.packets[0].etherDelta.upsert, [pellet]);
});
test("Compact state reconstructs split, merge, fire, appearance, departure and food metadata, without mutating previous frames", () => {
  const c = client();
  const frames = [
    state(
      1,
      [{ id: "p", name: "First", parts: [part("a")] }],
      [{ id: "food", x: 0, y: 0, value: 5, birth: { x: 2 } }],
    ),
    state(
      2,
      [
        {
          id: "p",
          name: "First",
          parts: [part("a", 5), { ...part("b", 4), birth: { x: 5, y: 20 } }],
        },
      ],
      [{ id: "food", x: 5, y: 0, value: 5, birth: { x: 2 } }],
    ),
    state(
      3,
      [
        {
          id: "p",
          name: "New",
          parts: [{ ...part("a", 8), burnMs: 2000 }, part("b", 9)],
          departure: { remainingMs: 500 },
        },
      ],
      [{ id: "food", x: 10, y: 0, value: 5 }],
    ),
    state(4, [{ id: "p", name: "New", parts: [{ ...part("a", 12), mass: 100, radius: 40 }] }], []),
    state(5, [], []),
    state(
      6,
      [{ id: "p", name: "Respawn", parts: [part("c")] }],
      [{ id: "food", x: 9, y: 9, value: 1 }],
    ),
  ];
  const saved = [];
  for (const snapshot of frames) {
    c.stream.publish(snapshot);
    c.stream.acknowledge(c.stream.sequence);
    const packet = c.packets.at(-1);
    assert.deepEqual(packet.players, snapshot.players);
    assert.deepEqual([...c.decoder.food.values()], snapshot.ether);
    saved.push(structuredClone(packet));
  }
  assert.deepEqual(c.packets, saved);
  assert.equal(new wire.Decoder().decode({ players: [{ id: "legacy" }] }).players[0].id, "legacy");
});
test("Compact coalescing and reconnect use each connection's actual history", () => {
  const fast = client(),
    slow = client(),
    newcomer = client();
  for (let tick = 0; tick < 50; tick++) {
    const snapshot = state(
      tick,
      [{ id: "p", parts: tick < 10 ? [part("old", tick)] : [part("new", tick)] }],
      [{ id: "f", x: tick, y: 0, value: 5 }],
    );
    fast.stream.publish(snapshot);
    slow.stream.publish(snapshot);
    fast.stream.acknowledge(fast.stream.sequence);
    if (tick === 49) newcomer.stream.publish(snapshot);
  }
  assert.equal(slow.packets.length, 4);
  slow.stream.acknowledge(4);
  for (const c of [slow, newcomer]) {
    assert.deepEqual(c.packets.at(-1).players, fast.packets.at(-1).players);
    assert.deepEqual([...c.decoder.food.values()], [...fast.decoder.food.values()]);
  }
});
test("Identical receiver histories share UTF-8 buffers; skipped histories remain isolated", () => {
  const a = client(),
    b = client();
  for (let i = 0; i < 5; i++) {
    const snapshot = state(i, [{ id: "p", parts: [part("a", i)] }]);
    a.stream.publish(snapshot);
    b.stream.publish(snapshot);
    a.stream.acknowledge(a.stream.sequence);
    b.stream.acknowledge(b.stream.sequence);
    assert.ok(Buffer.isBuffer(a.buffers.at(-1)));
    assert.equal(a.buffers.at(-1), b.buffers.at(-1));
  }
  const newcomer = client(),
    snapshot = state(9, [{ id: "p", parts: [part("a", 9)] }]);
  a.stream.publish(snapshot);
  newcomer.stream.publish(snapshot);
  assert.notEqual(a.buffers.at(-1), newcomer.buffers.at(-1));
  assert.deepEqual(a.packets.at(-1).players, newcomer.packets.at(-1).players);
});
