"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const WebSocket = require("ws");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { createGameServer } = require("../../src/server/game-server");
const { sessionCookie } = require("../../public/shared/platform-contract");
const manifest = require("../../config/event-manifests/joker-and-magician.json");

function waitForPacket(socket, matches) {
  return new Promise(resolve => {
    function read(raw) {
      const packet = JSON.parse(raw);
      if (!matches(packet)) return;
      socket.off("message", read);
      resolve(packet);
    }
    socket.on("message", read);
  });
}

for (const committed of [true, false]) {
  test("boss result follows the pending chat reply, committed = " + committed, { timeout: 8000 }, async t => {
    let at = Date.UTC(2026, 11, 1);
    const profiles = new ProfileStore({ persist: false, now: () => at });
    const app = createGameServer({ profiles, now: () => at, wallNow: () => at, autoTick: false });
    const sockets = [];
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    t.after(async () => { resume(); for (const socket of sockets) socket.terminate(); await app.close(); });
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const address = "127.0.0.1:" + app.httpServer.address().port;
    const users = [profiles.open(), profiles.open()];
    const cookie = user => sessionCookie + "=" + user.token;
    async function join(user) {
      const response = await fetch("http://" + address + "/api/joker", {
        method: "POST", headers: { Cookie: cookie(user), "Content-Type": "application/json" },
        body: JSON.stringify({ action: "join" })
      });
      assert.equal(response.status, 200);
      return response.json();
    }
    async function connect(user) {
      const socket = new WebSocket("ws://" + address + "/ws/joker", { headers: { Cookie: cookie(user) } });
      sockets.push(socket);
      await once(socket, "open");
      return socket;
    }
    for (const [action, input] of [["upload", { manifest }], ["start", { eventId: manifest.id }]]) {
      app.events.apply("test", action, { ...input, revision: app.events.data.revision, requestId: randomUUID() });
    }
    const room = await join(users[0]);
    assert.equal((await join(users[1])).room, room.room);
    const sender = await connect(users[0]), listener = await connect(users[1]);
    const started = waitForPacket(sender, m => m.battle && !m.battle.forming);
    at = room.deadline;
    app.tick();
    const { battle } = await started;
    const requestId = randomUUID(), original = app.chat.send.bind(app.chat);
    let observed;
    const entered = new Promise(resolve => { observed = resolve; });
    app.chat.send = async (...args) => {
      const accepted = committed && await original(...args);
      observed();
      await gate;
      if (accepted) return accepted;
      args[5]();
      return original(...args);
    };
    const packets = [];
    sender.on("message", raw => {
      const m = JSON.parse(raw);
      if (m.type === "chatResult" && m.requestId === requestId) packets.push(m.ok ? "accepted" : "declined");
      if (m.finished) packets.push("finished");
    });
    sender.send(JSON.stringify({ type: "chatSend", requestId, text: "Привет!" }));
    await entered;
    const listenerFinished = waitForPacket(listener, m => m.finished);
    const senderFinished = waitForPacket(sender, m => m.finished);
    at = battle.fightEndsAt;
    app.tick();
    await listenerFinished;
    assert.deepEqual(packets, []);
    const nextRoom = await join(users[1]);
    assert.notEqual(nextRoom.room, room.room);
    const rejoined = await connect(users[1]);
    const lateMessages = [];
    rejoined.on("message", raw => { const m = JSON.parse(raw); if (m.type === "chatMessage") lateMessages.push(m); });
    assert.equal((await join(users[0])).room, nextRoom.room);
    const otherRoomFrames = [];
    sender.on("message", raw => {
      const packet = JSON.parse(raw);
      if (packet.battle?.id === nextRoom.room) otherRoomFrames.push(packet);
    });
    const newFrame = waitForPacket(rejoined, m => m.battle?.id === nextRoom.room);
    at += 100;
    app.tick();
    await newFrame;
    const oldDrained = once(sender, "pong");
    sender.ping();
    await oldDrained;
    assert.equal(otherRoomFrames.length, 0);
    await connect(users[0]);
    resume();
    await senderFinished;
    // WebSocket pong follows queued data on the newly joined listener.
    const drained = once(rejoined, "pong");
    rejoined.ping();
    await drained;
    assert.deepEqual(packets, [committed ? "accepted" : "declined", "finished"]);
    assert.equal(lateMessages.length, 0);
    assert.equal(app.chat.history(null, "", room.room).messages.length, Number(committed));
    assert.equal(app.chat.history(null, "", nextRoom.room).messages.length, 0);
  });
}
