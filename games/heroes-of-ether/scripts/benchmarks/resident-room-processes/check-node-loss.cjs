"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const {fork} = require("node:child_process"), {randomUUID} = require("node:crypto");
const {once} = require("node:events"), {setTimeout: delay} = require("node:timers/promises");
const {WebSocket} = require("ws");
const {ProfileStore} = require("../../../src/server/profiles/profile-store");
const {recover} = require("../../../src/server/profiles/profile-journal");
const {RoomProgressSink} = require("./progress-sink.cjs");
const {RoomFailover} = require("./room-failover.cjs");
const {decodeRoom} = require("../../../src/server/arena/resident/room-checkpoint");
const {DurableCasts} = require("./durable-casts.cjs");
const {PROTOCOL} = require("../../../public/shared/arena-wire");

async function waitFor(check, label, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = check();
    if (result) return result;
    await delay(25);
  }
  throw Error("Timeout: " + label);
}
async function run(root, {loseCast = process.env.ROOM_BENCH_LOSE_CAST_ACK === "1"} = {}) {
  const file = path.join(root, "data", "profiles.json");
  fs.mkdirSync(path.dirname(file), {recursive: true});
  assert.ok(!fs.existsSync(file), "Fresh synthetic world required");
  const store = new ProfileStore({filePath: file, journal: true});
  const tokens = new Map(), clients = [], roomId = "arena-2";
  let child, services, timer, recovery, failure, browserPeer;
  const check = () => { if (failure) throw failure; };
  try {
    for (const name of ["Returning", "Waiting", "Neighbour"]) {
      const {profile, token} = store.open();
      store.transact(token, randomUUID(), "test-setup", p => {
        p.name = name; p.personal.nameSet = true; p.personal.introPending = false; p.personal.guidePending = false;
        p.inventory.meat = 2; p.quickSlots = ["meat", null, null, null, null, null];
      });
      tokens.set(profile.id, token);
    }
    const [id, waiting, neighbour] = tokens.keys();
    const sink = new RoomProgressSink(store), casts = new DurableCasts(store, sink, tokens);
    services = await require("./services.cjs").startServices(store, root, [], casts.queue, 2);
    const {admission} = services, {app} = admission;
    const castId = randomUUID();
    let undelivered = false, stagedImage, recoveredCursor, appliedCasts, recoveredParts;
    const receiveCast = casts.receive.bind(casts);
    casts.receive = (worker, msg) => {
      if (loseCast && msg.type === "castValidation" && msg.requestId === castId && msg.valid) {
        stagedImage = msg.checkpoint;
      }
      return receiveCast(worker, msg);
    };
    const adopt = app.adoptFencedRoom;
    app.adoptFencedRoom = (roomId, lease, room, at) => {
      adopt(roomId, lease, room, at);
      const player = [...room.arena.players.values()].find(p => p.profileId === id);
      recoveredParts = room.arena.bodies(player).map(part => part.id);
      recoveredCursor = store.data.roomProgress[roomId];
      appliedCasts = casts.owners.get(roomId).appliedCount;
    };
    const reply = casts.reply.bind(casts);
    casts.reply = (worker, msg) => {
      if (loseCast && msg.type === "castCommit" && msg.requestId === castId) {undelivered = true; return;}
      reply(worker, msg);
    };
    const failover = new RoomFailover(admission, sink, casts);
    const origin = "http://127.0.0.1:" + app.httpServer.address().port;
    const headers = id => ({"Content-Type": "application/json", Cookie: "sferorumiya_session=" + tokens.get(id)});
    async function book(id, preferredArenaId) {
      const p = store.byId(id);
      const response = await fetch(origin + "/api/arena-entry", {method: "POST", headers: headers(id),
        body: JSON.stringify({profileId: id, requestId: randomUUID(), preferredArenaId,
          loadout: {skinId: p.skinId, quickSlots: p.quickSlots}})});
      const data = await response.json();
      assert.equal(response.status, 200, data.code || data.error);
      return data;
    }
    async function dial(id, seat) {
      const socket = new WebSocket(origin.replace("http:", "ws:") + (seat.wsPath || seat.path),
        [PROTOCOL, "ticket." + seat.ticket], {headers: headers(id), origin});
      socket.on("error", () => {});
      const messages = [], peer = {socket, messages, states: 0};
      clients.push(peer);
      socket.on("message", bytes => {
        const m = JSON.parse(bytes);
        if (m.type === "state") {
          peer.states++;
          const sequence = m.stateSequence ?? m.q;
          if (sequence && socket.readyState === 1) socket.send(JSON.stringify({type: "stateAck", sequence}));
        }
        else messages.push(m);
      });
      try { await once(socket, "open"); }
      catch (error) { throw Error("Socket " + (seat.wsPath || seat.path) + ": " + error.message); }
      return peer;
    }
    child = process.env.ROOM_BENCH_REMOTE ? await require("./remote-node.cjs").connect("room") :
      fork(path.join(__dirname, "child.cjs"), [], {execArgv: [], serialization: "advanced",
        env: {...process.env, ROOM_BENCH_INPUTS: "socket", ROOM_BENCH_SCENARIO: "balanced-split"}});
    const config = {id: roomId, epoch: randomUUID(), profiles: [id, waiting].map(id => store.byId(id))};
    sink.claim(roomId, config.epoch, [id, waiting]);
    sink.bind(roomId, config.epoch, child); casts.claim(child, config); admission.bind(child, roomId, config.profiles);
    let ready, receipt, oldState, preCut, dropped = false;
    child.on("message", async m => {
      try {
        if (m.type === "ready") { ready = m; return; }
        if (["claimRoom", "leaveRoom", "roomHeartbeat"].includes(m.type)) return await admission.receive(child, m);
        if (m.type !== "progress") return casts.receive(child, m);
        if (dropped && !loseCast) return;
        const ack = await failover.commit(child, m.batch);
        if (!dropped && m.batch.progress.some(e => e.profileId === id && e.type === "massAccrual") && store.byId(id).progress.session?.xp > 0) {
          dropped = true;
          preCut = structuredClone(store.byId(id).progress.session);
          oldState = decodeRoom(m.batch.checkpoint, ack, casts.owners.get(roomId).appliedCount, roomId).room.arena;
          assert.deepEqual(await failover.commit(child, m.batch), ack);
          assert.deepEqual(store.byId(id).progress.session, preCut);
          receipt = ack;
          if (loseCast && child.connected) child.send({type: "ack", ...ack});
        } else if (child.connected) child.send({type: "ack", ...ack});
      } catch (error) { failure = error; }
    });
    child.once("exit", () => {recovery = failover.disconnected(child); recovery.catch(e => { failure = e; });});
    child.send({type: "init", rooms: [config], ticketEntry: true, checkpoints: true, durableCasts: true});
    await waitFor(() => ready, "remote ready");
    app.arenaRooms.registerTransport(roomId, app.arenaRooms.delegatedRooms.get(roomId),
      Number(process.env.ROOM_BENCH_TUNNEL_PORT || ready.port));
    const remote = await dial(id, await admission.book(roomId, id, 0, tokens.get(id)));
    if (process.env.ROOM_BENCH_BROWSER) {
      browserPeer = await require("./recovery-browser.cjs").open(origin, tokens.get(waiting), roomId);
    } else await dial(waiting, await admission.book(roomId, waiting, 1, tokens.get(waiting)));
    const primary = await dial(neighbour, await book(neighbour, "arena-1"));
    child.send({type: "start"});
    timer = setInterval(() => {try {app.tick();} catch(e){failure=e;}}, 50);
    await waitFor(() => {check();return receipt;}, "confirmed mass award", 65000);
    if (browserPeer) await browserPeer.playing();
    const before = [...oldState.players.values()].find(p => p.profileId === id);
    if (loseCast) {
      remote.socket.send(JSON.stringify({type: "booster", boosterId: "meat", requestId: castId,
        sequence: 1, spawnSerial: before.spawnSerial, x: before.x, y: before.y, aimX: before.x, aimY: before.y}));
      await waitFor(() => {check();return undelivered;}, "durable debit before delivery of the cast");
      assert.equal(store.byId(id).inventory.meat, 1);
    }
    if (loseCast) {
      remote.socket.terminate();
      await waitFor(() => {check(); return admission.owners.get(roomId)?.detached.size;}, "player link lost before worker control");
      assert.ok(app.arenaRooms.delegatedSessions.has(id), "Interrupted link must keep its claimed seat");
    }
    const primaryBefore = primary.states, start = Date.now();
    if (process.env.ROOM_BENCH_CUT_MARKER) fs.writeFileSync(process.env.ROOM_BENCH_CUT_MARKER, "armed", {flag:"wx"});
    else child.kill();
    await waitFor(() => {check();return recovery;}, "worker loss", 60000);
    check(); assert.equal(failover.outcomes.get(roomId)?.outcome, "resumed", JSON.stringify(failover.outcomes.get(roomId)));
    assert.equal(store.byId(id).progress.session.id, preCut.id);
    const held = app.arenaRooms.returns.get(id);
    if (loseCast) {
      assert.equal(held.player.boosterUses.meat, 1);
      assert.ok(held.player.mass > before.mass);
    }
    assert.equal(held.player.id, before.id);
    assert.equal(held.player.lifeId, before.lifeId);
    assert.equal(held.player.spawnSerial, before.spawnSerial);
    // The arena keeps simulating between the XP receipt and the later cast.
    // Compare the worker's last confirmed bodies at the instant of adoption,
    // before another ordinary tick can legitimately merge parts.
    const source = loseCast ? decodeRoom(stagedImage, recoveredCursor, appliedCasts, roomId).room.arena : oldState;
    const retainedParts = source.bodies(source.players.get(before.id)).map(part => part.id);
    assert.deepEqual(recoveredParts, retainedParts);
    const reservation = await book(id);
    assert.equal(reservation.resumed, true);
    assert.equal(reservation.arenaId, roomId);
    const newPeer = await dial(id, reservation);
    const welcome = await waitFor(() => newPeer.messages.find(m=>m.type === "welcome"), "real game welcome");
    assert.equal(welcome.id, before.id); assert.equal(welcome.arenaId, roomId);
    const recoveryMs = Date.now() - start;
    assert.equal(store.byId(id).progress.session.id, preCut.id);
    assert.ok(store.byId(id).progress.session.xp >= preCut.xp);
    await assert.rejects(dial(waiting, reservation), /409/);
    const exit = JSON.stringify({type: "leaveLife", spawnSerial: before.spawnSerial});
    newPeer.socket.send(exit);
    const first = await waitFor(() => newPeer.messages.find(m=>m.type === "lifeEnded"), "final result");
    const total = store.byId(id).progress.xp, settled = structuredClone(store.byId(id).progress.lastLife);
    assert.equal(first.result.id, preCut.id); assert.equal(settled.id, preCut.id);
    assert.equal(total, preCut.xp);
    newPeer.socket.send(exit);
    await waitFor(() => newPeer.messages.filter(m=>m.type === "lifeEnded").length === 2, "repeated finish");
    assert.equal(store.byId(id).progress.xp, total);
    assert.deepEqual(store.byId(id).progress.lastLife, settled);
    await waitFor(() => primary.states > primaryBefore, "neighbouring room still publishing");
    assert.equal(primary.socket.readyState, 1);
    assert.notEqual(remote.socket.readyState, 1);
    if (browserPeer) await browserPeer.recovered();
    const durable = Object.values(recover(file).data.profiles).find(p => p.id === id);
    if (loseCast) assert.equal(durable.inventory.meat, 1);
    assert.equal(durable.progress.xp, total);assert.equal(durable.progress.lastLife.id, preCut.id);
    const verified = await services.close();
    return {testPostgreSQLMatched: verified.database?.matched ?? null, physicalHosts: process.env.ROOM_BENCH_REMOTE ? 2 : 1, externalCut: !!process.env.ROOM_BENCH_CUT_MARKER,
      browserAutomaticReturn: !!browserPeer, playerLinkLostFirst: loseCast, lostCastConfirmation: undelivered, sequence: receipt.sequence, retainedParts: retainedParts.length, sameRoom: true, sameLife: true,
      recoveryMs, confirmedXp: preCut.xp, finalXp: total, repeatedFinish: true, neighbourStillPlaying: true};
  } finally {
    clearInterval(timer);
    await browserPeer?.close();
    for (const {socket} of clients) if(socket.readyState===1) socket.terminate();
    if(child?.connected) child.kill();
    if (services) { await services.close(); await services.removeSyntheticDatabase(); }
    else await store.close();
  }
}
if (require.main === module) {
  const root = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "killex-loss-"));
  run(root.path).then(result=>console.log(JSON.stringify(result))).catch(error=>{
    console.error(error.stack);process.exitCode = 1;
  }).finally(() => root.remove());
}
module.exports = {run};
