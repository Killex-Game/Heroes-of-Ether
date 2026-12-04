"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { ArenaBoosterQueue } = require("../../src/server/profiles/arena-booster-queue");
const { JokerEvent } = require("../../src/server/events/joker-and-magician/joker-event");
const { createServer } = require("node:http");
const { once, on } = require("node:events");
const WebSocket = require("ws");
const { finishReceiptProtocol } = require("../../public/shared/joker-wire");

test("boss settlement answers both an outstanding cast and a paid retry before finishing", t => {
  let now = 10000;
  const store = new ProfileStore({ persist: false, now: () => now });
  const { token } = store.open();
  const profile = store.find(token);
  profile.inventory.candy = 3;
  profile.quickSlots = ["candy"];
  const event = new JokerEvent(store, { active: () => ({ id: "run", manifest: { contentPack: "joker-v1" } }) }, () => now);
  t.after(() => event.close());
  event.join(profile, token);
  const room = event.positions.get(profile.id), actor = room.players[0];
  const responses = [];
  const ws = { readyState: 1, bufferedAmount: 0, send: raw => responses.push(JSON.parse(raw)), close() { this.readyState = 3; } };
  event.peers.set(profile.id, ws);
  room.begin(now);
  const paid = { key: "A", item: "candy", x: 10, y: 10, requestId: randomUUID(), room: room.id, life: actor.life };
  event.actions = new ArenaBoosterQueue(store);
  event.activate(room, actor, paid, ws);
  assert.equal(store.find(token).inventory.candy, 2);
  responses.length = 0;

  const queued = [];
  event.actions = { use: command => queued.push(command) };
  const unpaid = { ...paid, requestId: randomUUID() };
  const conflict = { ...paid, item: "rocket" };
  for (const msg of [unpaid, paid, conflict]) event.activate(room, actor, msg, ws);
  const priorMass = actor.mass;
  now = room.fightEndsAt;
  event.tickRoom(room, now);
  const end = responses.findIndex(r => r.finished);
  assert(end >= 0);
  const replies = responses.slice(0, end).filter(r => r.used);
  assert.deepEqual(replies.map(r => r.used), [unpaid.requestId, paid.requestId, paid.requestId]);
  assert(replies[0].error);
  assert.equal(replies[1].error, null);
  assert.match(replies[2].error, /другой операции/);
  for (const command of queued) new ArenaBoosterQueue(store).use(command);
  assert.equal(responses.filter(r => r.used).length, 3);
  assert.equal(store.find(token).inventory.candy, 2);
  assert.equal(actor.mass, priorMass);
});

test("a staged winter cast stays unpaid across settlement and journal recovery", { timeout: 15000 }, async t => {
  const { join } = require("node:path");
  const { temporary } = require("../temp");
  const receipts = require("../../src/server/profiles/operation-receipts");
  const winter = require("../../src/server/events/winter-bustle/winter-bustle");
  const manifest = require("../../config/event-manifests/winter-bustle.json");
  let now = Date.UTC(2026, 1, 1);
  const config = { filePath: join(temporary(t, "finish-cast"), "profiles.json"), journal: true, now: () => now };
  const store = new ProfileStore(config);
  const { token } = store.open();
  store.transactProfile(token, randomUUID(), "fixture", p => {
    p.inventory.candy = 3;
    p.quickSlots = ["candy"];
  });
  const run = { id: "winter-run", startsAt: now, endsAt: now + 3600000, manifest };
  const event = new JokerEvent(store, { data: { runs: [run], revision: 0 } }, () => now, { ...winter, key: "winter" });
  const queue = new ArenaBoosterQueue(store);
  event.actions = queue;
  const timing = require("../../scripts/benchmarks/boss-cast-timing.cjs").install(JokerEvent, ArenaBoosterQueue);
  t.after(() => timing.close());
  const stage = store.journal.stage.bind(store.journal);
  let allowStage, enteredStage;
  const gate = new Promise(resolve => { allowStage = resolve; });
  const entered = new Promise(resolve => { enteredStage = resolve; });
  let closed = false;
  t.after(async () => { allowStage(); await queue.running; event.close(); if (!closed) await store.close(); });
  const profile = store.find(token);
  event.join(profile, token);
  const room = event.positions.get(profile.id), actor = room.players[0];
  const messages = [];
  const ws = { readyState: 1, bufferedAmount: 0, send: raw => messages.push(JSON.parse(raw)), close() { this.readyState = 3; } };
  event.peers.set(profile.id, ws);
  room.begin(now);
  store.journal.stage = async (...args) => {
    const staged = await stage(...args);
    enteredStage();
    await gate;
    return staged;
  };
  const cmd = { key: "A", item: "candy", x: 1, y: 2, requestId: randomUUID(), room: room.id, life: actor.life };
  event.activate(room, actor, cmd, ws);
  await entered;
  now = room.fightEndsAt;
  event.tickRoom(room, now);
  allowStage();
  await queue.running;
  assert(messages.find(r => r.used === cmd.requestId)?.error);
  assert(messages.at(-1).finished);
  assert.equal(room.pendingCastReplies.size, 0);
  const timings = timing.sample();
  assert.equal(timings["winter.failed"].total.count, 1);
  assert.equal(timings["winter.finished"], undefined);
  await store.close();
  closed = true;
  const recovered = new ProfileStore(config);
  t.after(() => recovered.close());
  const saved = recovered.find(token);
  assert.equal(saved.inventory.candy, 3);
  assert.equal(receipts.read(saved, cmd.requestId), receipts.MISSING);
  assert.equal(saved.winterBustle.lastResult.id, room.id);
});

for (const mode of ["joker", "winter"]) {
  test(`${mode} returns the outcome of casts crossing the finish frame without affecting the next room`, { timeout: 10000 }, async t => {
    let now = Date.UTC(2026, 1, 1);
    const store = new ProfileStore({ persist: false, now: () => now });
    const { token } = store.open();
    const profile = store.find(token);
    profile.inventory.candy = 3;
    profile.quickSlots = ["candy"];
    const run = { id: "run", startsAt: now, endsAt: now + 3600000, manifest: require("../../config/event-manifests/winter-bustle.json") };
    const event = mode === "winter"
      ? new JokerEvent(store, { data: { runs: [run], revision: 0 } }, () => now, { ...require("../../src/server/events/winter-bustle/winter-bustle"), key: "winter" })
      : new JokerEvent(store, { active: () => ({ id: "run", manifest: { contentPack: "joker-v1" } }) }, () => now);
    event.actions = new ArenaBoosterQueue(store);
    event.join(profile, token);
    const room = event.positions.get(profile.id);
    const server = createServer();
    server.on("upgrade", (req, socket, head) => event.attach(req, socket, head, profile));
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(async () => {
      event.close();
      await new Promise(resolve => server.close(resolve));
      await store.close();
    });
    const address = "ws://127.0.0.1:" + server.address().port;
    const ws = new WebSocket(address, [finishReceiptProtocol]);
    const frames = on(ws, "message");
    t.after(() => frames.return());
    const until = async predicate => {
      for (;;) {
        const { value } = await frames.next();
        const frame = JSON.parse(value[0]);
        if (predicate(frame)) return frame;
      }
    };
    await once(ws, "open");
    now = room.deadline;
    event.tickRoom(room, now);
    const paid = { key: "A", item: "candy", x: 10, y: 10, requestId: randomUUID(), room: room.id, life: room.players[0].life };
    ws.send(JSON.stringify(paid));
    assert.equal((await until(frame => frame.used === paid.requestId)).error, null);
    now = room.fightEndsAt;
    event.tickRoom(room, now);
    assert.equal((await until(frame => frame.finished)).confirmRoom, room.id);
    assert.equal(event.occupied(profile.id), false);
    event.join(store.find(token), token);
    const nextRoom = event.positions.get(profile.id);
    assert.notEqual(nextRoom.id, room.id);
    const next = new WebSocket(address);
    await once(next, "open");
    const nextPeer = event.peers.get(profile.id);
    const late = { ...paid, requestId: randomUUID() };
    const chatId = randomUUID();
    const nextCast = { ...paid, room: nextRoom.id, requestId: randomUUID(), life: nextRoom.players[0].life };
    for (const msg of [paid, { ...paid, item: "rocket" }, late, nextCast, {type:"chatSend", requestId:chatId}])
      ws.send(JSON.stringify(msg));
    assert.equal((await until(frame => frame.used === paid.requestId)).error, null);
    assert.match((await until(frame => frame.used === paid.requestId)).error, /другой операции/);
    assert.match((await until(frame => frame.used === late.requestId)).error, /завершён/);
    assert.equal((await until(frame => frame.type === "chatResult" && frame.requestId === chatId)).ok, false);
    const closed = once(ws, "close");
    ws.send(JSON.stringify({ type: "bossFinishSeen", room: mode === "joker" ? room.id : nextRoom.id }));
    // The winter client deliberately misses the handshake and hits the deadline.
    assert.equal((await closed)[0], 1000);
    const receipts = require("../../src/server/profiles/operation-receipts");
    for (const id of [late.requestId, nextCast.requestId]) assert.equal(receipts.read(store.find(token), id), receipts.MISSING);
    assert.equal(store.find(token).inventory.candy, 2);
    assert.equal(event.peers.get(profile.id), nextPeer);
    assert.equal(event.positions.get(profile.id), nextRoom);
    assert.equal(next.readyState, WebSocket.OPEN);
  });
}

for (const confirmed of [false, true]) {
  test("a full snapshot queue preserves the final boss result, negotiated receipt " + confirmed, t => {
    const store = new ProfileStore({persist:false});
    const {token} = store.open(), profile = store.find(token);
    const event = new JokerEvent(store, {active:()=>({id:"run",manifest:{contentPack:"joker-v1"}})}, Date.now);
    t.after(()=>event.close());
    event.join(profile,token);
    const room = event.positions.get(profile.id);
    const ws = new (require("node:events").EventEmitter)();
    const packets = [];
    Object.assign(ws, {readyState:WebSocket.OPEN, bufferedAmount:65536, confirmBossFinish:confirmed,
      send(raw) { packets.push(JSON.parse(raw)); },
      close() { this.readyState=WebSocket.CLOSED; this.emit("close"); }});
    event.peers.set(profile.id,ws);
    event.send(room,{now:Date.now()},true);
    assert.deepEqual(packets,[]);
    event.clean(room,{finished:true,timedOut:true});
    assert.deepEqual(packets,[{finished:true,timedOut:true,...(confirmed && {confirmRoom:room.id})}]);
    if (confirmed) event.replyAfterFinish(ws,{type:"bossFinishSeen",room:room.id});
    assert.equal(ws.readyState,WebSocket.CLOSED);
    assert.equal(event.peers.size,0);
    assert.equal(event.positions.size,0);
  });
}
