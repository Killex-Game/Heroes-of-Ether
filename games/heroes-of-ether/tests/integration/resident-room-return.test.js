"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {temporary} = require("../temp");
const {RoomFailover} = require("../../scripts/benchmarks/resident-room-processes/room-failover.cjs");
const {run} = require("../../scripts/benchmarks/resident-room-processes/check-node-loss.cjs");

test("a lost room and a lost booster acknowledgement preserve the same life, item and payout", async t => {
  const result = await run(temporary(t, "room-return"), {loseCast: true});
  assert.ok(result.sameLife && result.sameRoom && result.repeatedFinish);
  assert.ok(result.lostCastConfirmation && result.neighbourStillPlaying && result.playerLinkLostFirst);
  assert.equal(result.confirmedXp, result.finalXp);
});

test("a temporary writer failure keeps the lost lease available for settlement retry", async () => {
  const child = {connected: false}, lease = "worker-lease";
  const seat = {arenaId: "arena-2", lease, handle: {}};
  const delegatedSessions = new Map([["player", seat]]);
  let attempts = 0;
  const store = {
    data: {roomProgress: {"arena-2": {epoch: "epoch", sequence: 1}}},
    byId: () => ({progress: {session: {id: "life", activitySeconds: 8}}}),
    now: () => 1234,
    async applyArenaProgress(key, events) {
      assert.equal(key, "lost-room:arena-2:epoch");
      assert.deepEqual(events.map(e => [e.type, e.profileId, e.lifeId]), [["lifeEnded", "player", "life"]]);
      if (++attempts === 1) throw Error("Writer unavailable");
    },
  };
  const sink = {store, owners: new Map([["arena-2", {child}]]), barrier: async () => {},
    release(id) { this.owners.delete(id); }};
  const admission = {owners: new Map([["arena-2", {child, lease}]]), disconnect() { this.owners.clear(); },
    app: {arenaRooms: {delegatedSessions, releaseDelegated(id, handle) {
      assert.equal(handle, seat.handle);
      return delegatedSessions.delete(id);
    }}}};
  const recovery = new RoomFailover(admission, sink);
  await assert.rejects(recovery.disconnected(child), /Writer unavailable/);
  assert.equal(delegatedSessions.size, 1);
  assert.equal(sink.owners.get("arena-2").fenced, true);
  await recovery.disconnected(child);
  await recovery.disconnected(child);
  assert.equal(attempts, 2);
  assert.equal(delegatedSessions.size, 0);
  assert.equal(recovery.outcomes.get("arena-2").outcome, "settled");
});

test("an interrupted seat survives a missing heartbeat and expires on a healthy owner", async () => {
  const {TicketAdmissions} = require("../../scripts/benchmarks/resident-room-processes/ticket-admissions.cjs");
  const left = [];
  let now = 0, alive = true;
  const rooms = {now: () => now, attachOwner: () => "lease", directory: {heartbeat: () => alive},
    releaseDelegated: id => left.push(id)};
  const admission = new TicketAdmissions({arenaRooms: rooms}), child = {};
  admission.bind(child, "room");
  admission.recoverInterrupted = true;
  const owner = admission.owners.get("room");
  owner.handles.set("first", {profileId: "player"});
  owner.handles.set("second", {profileId: "other"});
  const lost = {type: "leaveRoom", roomId: "room", handle: "first", interrupted: true};
  const heartbeat = {type: "roomHeartbeat", roomId: "room"};
  await admission.receive(child, lost);
  await admission.receive(child, {...lost, handle: "second", interrupted: false});
  now = 59000;
  await admission.receive(child, lost);
  await admission.receive(child, heartbeat);
  assert.deepEqual(left, ["other"]);
  alive = false;
  now = 61000;
  await admission.receive(child, heartbeat);
  assert.ok(owner.handles.has("first"));
  alive = true;
  await admission.receive(child, heartbeat);
  await admission.receive(child, heartbeat);
  assert.deepEqual(left, ["other", "player"]);
  assert.equal(owner.detached.size, 0);
});

test("silent room control is retired even without a TCP close frame", {timeout: 5000}, async t => {
  const {once} = require("node:events");
  const {WebSocket, WebSocketServer} = require("ws");
  const {watchRoomChannel} = require("../../scripts/benchmarks/resident-room-processes/remote-node.cjs");
  const server = new WebSocketServer({host: "127.0.0.1", port: 0});
  t.after(() => server.close());
  await once(server, "listening");
  const connected = once(server, "connection");
  const peer = new WebSocket("ws://127.0.0.1:" + server.address().port, {autoPong: false});
  t.after(() => peer.terminate());
  const [control] = await connected;
  const closed = once(control, "close");
  watchRoomChannel(control, 250);
  const [code] = await closed;
  assert.equal(code, 1006);
});
