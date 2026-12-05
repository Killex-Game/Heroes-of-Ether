"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Arena } = require("../../src/server/arena/arena-simulation");
const { prepareRoomStep, finishRoomStep } = require("../../src/server/arena/room-step");
const { ArenaStateStream } = require("../../src/server/arena/state-stream");
const wire = require("../../public/shared/arena-wire");
const { EventManager } = require("../../src/server/events/event-manager");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { temporary } = require("../temp");

function fixture(t) {
  let wall = Date.UTC(2026, 11, 5, 12);
  const now = () => wall;
  const filePath = path.join(temporary(t, "winter-field"), "profiles.json");
  const profiles = new ProfileStore({ filePath, now });
  const events = profiles.events = new EventManager({ now });
  const { token } = profiles.open();
  const arena = new Arena({ etherCount: 0 });
  const room = { id: "ordinary", arena, bots: { update: () => [], events: [], clearIfIdle: () => [] } };
  const p = arena.addPlayer(1000, "visitor");
  const profile = () => profiles.find(token);
  p.profileId = profile().id;
  profiles.startLife(p.profileId, p.lifeId);
  const apply = (progress, batch = randomUUID()) => profiles.applyArenaProgress(batch, progress, wall);
  const action = (name, fields) => {
    wall += 60000;
    return events.apply("test", name, { ...fields, revision: events.data.revision, requestId: randomUUID() });
  };
  const start = () => { action("start", {eventId: "winter-bustle"}); return events.active().id; };
  const stop = id => action("stop", {runId: id});
  const prepare = time => prepareRoomStep(room, time, wall, profiles, 15);
  return { filePath, profiles, arena, p, profile, room, apply, start, stop, prepare, token, now };
}

test("ordinary rooms maintain five real toys; contested contact, refill, life and run are authoritative", t => {
  const { arena, room, prepare, p, profile, start, stop, apply, profiles, token, filePath, now } = fixture(t);
  const gifts = time => arena.snapshot(time).winterGifts || [];
  prepare(1000);
  assert.deepEqual(gifts(1000), []);
  const first = start();
  arena.random = () => 0.4;
  const prepared = prepare(1100);
  const all = gifts(1100);
  assert.equal(all.length, 5);
  assert.equal(new Set(all.map(({id}) => id)).size, 5);
  assert(all.every(({x,y,radius}) => x >= radius && y >= radius &&
    x <= arena.world.width - radius && y <= arena.world.height - radius));
  const otherArena = new Arena({ etherCount: 0 });
  prepareRoomStep({ ...room, arena: otherArena }, 1100, now(), profiles, 15);
  const savedOther = structuredClone(otherArena.snapshot(1100).winterGifts);
  assert.equal(savedOther.length, 5);
  // Deterministic entropy puts all five at one location. Contested contact
  // obeys ordinary food ordering, including the test bot that gets there first.
  const position = {x: all[0].x, y: all[0].y};
  const bot = arena.addPlayer(1100, "bot");
  Object.assign(bot, position, {isTestBot: true, profileId: "test-profile"});
  Object.assign(p, {x: 700, y: 700});
  arena.collectEther(1100);
  assert.equal(gifts(1100).length, 5);
  Object.assign(p, position);
  const rival = arena.addPlayer(1100, "z-rival");
  Object.assign(rival, position, {profileId: "rival-profile"});
  arena.collectEther(1110);
  arena.collectEther(1111);
  assert.deepEqual(gifts(1111), []);
  assert.equal(all.length, 5);
  assert.equal(rival.winterGifts, 0);
  assert.deepEqual(otherArena.snapshot(1111).winterGifts, savedOther);
  const progress = finishRoomStep(room, 1111, profiles, prepared, []).progress.filter(e => e.type === "winterGiftGather");
  assert.equal(progress.length, 1);
  assert.equal(progress[0].count, 5);
  const old = profile();
  const before = structuredClone(old);
  const save = profiles.save;
  profiles.save = () => { throw Error("failed journal write"); };
  assert.throws(() => apply(progress), /failed journal write/);
  profiles.save = save;
  assert.deepEqual(old, before);
  const receipt = randomUUID();
  apply(progress, receipt);
  apply(progress, receipt);
  apply(progress);
  const state = profile().winterBustle.runs[first];
  assert.equal(state.toys.gift, 5);
  assert.deepEqual(state.stats, {});
  assert.equal(state.daily, undefined);
  assert.equal(state.presentsEarned, undefined);
  assert.equal(state.presentProgress, undefined);
  arena.random = () => 0.1;
  Object.assign(p, {x: 800, y: 800, targetX: 800, targetY: 800});
  bot.dead = true;
  arena.step(2100);
  assert.equal(gifts(2100).length, 2);
  arena.step(3100);
  assert.equal(gifts(3100).length, 4);
  arena.step(4100);
  assert.equal(gifts(4100).length, 5);
  const cakeBeforeEnd = profile().inventory.cake || 0;
  stop(first);
  prepare(4200);
  assert.deepEqual(gifts(4200), []);
  apply([{ ...progress[0], count: 6 }]);
  assert.equal(profile().winterBustle.runs[first].toys.gift, undefined);
  assert.equal(profile().winterBustle.runs[first].toySettlement.toys, 5);
  assert.equal(profile().inventory.cake, cakeBeforeEnd+5);
  const second = start();
  prepare(4300);
  assert.equal(gifts(4300).length, 5);
  apply([{ ...progress[0], count: 10 }]);
  apply([{ ...progress[0], runId: second, count: 2 }]);
  const end = {type: "lifeEnded", profileId: p.profileId, lifeId: p.lifeId, reason: "left", durationSeconds: 4};
  apply([end]);
  const life = profile().progress.lastLife;
  assert.deepEqual(life.eventItems.map(({eventId,itemId,runId,count}) => [eventId,itemId,runId,count]),
    [["winter-bustle","gift",first,5], ["winter-bustle","gift",second,2]]);
  const restored = new ProfileStore({filePath, now});
  assert.deepEqual(restored.find(token).progress.lastLife, life);
  assert.deepEqual(restored.find(token).winterBustle.runs, profile().winterBustle.runs);
  profiles.startLife(p.profileId, "another-visit");
  apply([{ ...progress[0], runId: second, count: 6 }]);
  assert.equal(profile().winterBustle.runs[second].toys.gift, 2);
  apply([{ ...progress[0], lifeId: "another-visit", runId: second, count: 1 }]);
  const recovered = new ProfileStore({filePath, now}).find(token);
  assert.equal(recovered.progress.lastLife.reason, "recovered");
  assert.equal(recovered.progress.lastLife.eventItems[0].count, 1);
  assert.equal(recovered.winterBustle.runs[second].toys.gift, 3);
});

test("v18 keeps stationary gifts in the room header; legacy and fresh viewers see only their own totals", t => {
  const { arena, prepare, start, stop, p } = fixture(t);
  const run = start();
  prepare(1000);
  Object.assign(p, {winterGiftRun: run, winterGifts: 3});
  for (const protocol of ["", wire.SPARSE_FRAME_PROTOCOL, wire.ROOM_HEADER_PROTOCOL]) {
    for (const playerId of [p.id, "spectator"]) {
      const packets = [], decoder = new wire.Decoder();
      const stream = new ArenaStateStream({protocol,playerId,readyState:1,bufferedAmount:0},
        (_, bytes) => packets.push(JSON.parse(bytes)), () => 1000);
      for (let tick = 0; tick < 2; tick++) {
        arena.tick++;
        const snapshot = arena.snapshot(1000 + tick);
        stream.publish(snapshot);
        const packet = packets.at(-1), state = decoder.decode(packet);
        assert.equal(state.winterGifts.length, 5);
        assert.equal(state.players.find(row => row.id === p.id).winterGifts, playerId === p.id ? 3 : undefined);
        if (protocol === wire.ROOM_HEADER_PROTOCOL)
          assert.equal(tick ? packet.h : packet.h.g.length, tick ? 0 : 5);
        stream.acknowledge(stream.sequence);
      }
    }
  }
  stop(run);
  prepare(2000);
  assert.equal(arena.snapshot(2000).players[0].winterGifts, undefined);
});

test("journal worker credits confirmed contacts once, at their original tick, through a stop and rejoin", async t => {
  const now = Date.UTC(2026, 11, 5, 12);
  let wall = now;
  let store;
  t.after(() => store?.close());
  const dir = temporary(t, "winter-gift-worker");
  const filePath = path.join(dir, "profiles.json");
  store = new ProfileStore({filePath, journal: true, arenaProgressWorker: true, now: () => wall});
  const events = store.events = new EventManager({now: () => wall});
  events.apply("test", "start", {eventId: "winter-bustle", revision: 0, requestId: randomUUID()});
  const runId = events.active().id, {profile} = store.open();
  const startingCakes = profile.inventory.cake || 0;
  store.startLife(profile.id, "first-visit");
  const progress = [{type: "winterGiftGather", profileId: profile.id, lifeId: "first-visit", runId, count: 10}];
  wall += 60000;
  events.apply("test", "stop", {runId, revision: events.data.revision, requestId: randomUUID()});
  assert.deepEqual(await store.applyArenaProgress("delayed", progress, now, true), [profile.id]);
  assert.deepEqual(await store.applyArenaProgress("replayed", progress, now, true), []);
  const ended = { type: "lifeEnded", profileId: profile.id, lifeId: "first-visit", reason: "left", durationSeconds: 60 };
  assert.deepEqual(await store.applyArenaProgress("ended", [ended], wall, true), [profile.id]);
  const saved = require("../../src/server/profiles/profile-journal").recover(filePath).data;
  const p = Object.values(saved.profiles).find(p => p.id === profile.id);
  assert.equal(p.winterBustle.runs[runId].toys.gift, undefined);
  assert.equal(p.winterBustle.runs[runId].toySettlement.toys, 10);
  assert.equal(p.inventory.cake, startingCakes+10);
  assert.equal(p.winterBustle.runs[runId].presentsEarned, undefined);
  assert.equal(p.progress.lastLife.eventItems[0].count, 10);
  assert.equal(store.arenaPreparer.stats.failures, 0);
});
