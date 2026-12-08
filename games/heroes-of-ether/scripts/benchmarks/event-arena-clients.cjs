"use strict";
// Synthetic credentials and a loopback host supplied by room-input-load only.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID, createHash } = require("node:crypto");
const { appendFileSync } = require("node:fs");
const path = require("node:path");
const WebSocket = require("ws");
const wire = require("../../public/shared/joker-wire");
const { sessionCookie } = require("../../public/shared/platform-contract");

async function createEventArenaClients({ url, kind, users, ackDir, repeatFinishedBattles = false, connectInterval = 0 }) {
  assert.match(url, /^ws:\/\/127\.0\.0\.1:[0-9]+$/);
  assert(["winter-bustle", "joker-and-magician"].includes(kind));
  const endpoint = kind === "winter-bustle" ? kind : "joker";
  const clients = [];
  let timer, beat = 0, stopped = false, decodeErrors = 0;
  let completedVisits = 0, rejoins = 0, rejoinErrors = 0;
  let windowStart;
  let frames = 0, bytes = 0, casts = 0, chat = 0, emotes = 0, gaps = [], acknowledgements = [];
  const send = (client, value) => {
    if (client.ws?.readyState === WebSocket.OPEN) client.ws.send(JSON.stringify(value));
  };
  function flush() {
    if (!ackDir || !acknowledgements.length) return;
    appendFileSync(path.join(ackDir, "event-arena.ndjson"), acknowledgements.join("\n") + "\n", { mode: 0o600 });
    acknowledgements = [];
  }
  function stop() {
    stopped = true;
    clearInterval(timer);
    for (const client of clients) client.ws?.terminate();
    flush();
  }
  async function join(client, user) {
    let finished = false;
    const headers = { Cookie: sessionCookie + "=" + user.token, "Content-Type": "application/json", ...(user.address ? { "X-Real-IP": user.address } : {}) };
    const response = await fetch(url.replace(/^ws:/, "http:") + "/api/" + endpoint, {
      method: "POST", headers, body: JSON.stringify({ action: "join" }), signal: AbortSignal.timeout(8000),
    });
    const entry = await response.json();
    assert.equal(response.status, 200, "Event arena admission failed");
    assert.ok(entry.room, "No event arena assigned");
    if (stopped) return;
    const ws = new WebSocket(url + "/ws/" + endpoint, ["joker-frame-v4", wire.foodOrderProtocol, wire.etherMapProtocol, require("../../public/shared/arena-emotes").BATCH_PROTOCOL], { headers, handshakeTimeout: 8000 });
    Object.assign(client, { ws, room: entry.room, sequence: 0, actor: null, forming: true,
      roster: null, hud: null, wireState: null, requests: new Map() });
    ws.on("error", () => {});
    ws.on("close", code => {
      if (!stopped && repeatFinishedBattles && finished && code === 1000) {
        join(client, user).then(() => { if (!stopped) rejoins++; }, () => { if (!stopped) rejoinErrors++; });
      }
    });
    ws.on("message", raw => {
      try {
        bytes += raw.length;
        const message = JSON.parse(raw);
        if (message.finished && !finished) { finished = true; completedVisits++; }
        if (message.roster) {
          client.roster = message.roster;
          if (!message.keepWireState) client.wireState = null;
        }
        if (message.hud) client.hud = message.hud;
        if (message.type === "emote") emotes++;
        if (message.type === "emoteBatch") emotes += message.emotes.length;
        if (message.type === "chatResult" && message.ok) {
          chat++;
          acknowledgements.push(JSON.stringify({ id: message.requestId, key: client.key, type: "event-chat" }));
        }
        if (message.used) {
          const item = client.requests.get(message.used);
          client.requests.delete(message.used);
          if (item && !message.error) {
            casts++;
            acknowledgements.push(JSON.stringify({ id: message.used, key: client.key, type: "event-booster:" + item }));
          }
        }
        let battle;
        if (message.battleUpdate) {
          client.wireState = wire.readUpdate(message.battleUpdate, client.wireState);
          if (!client.wireState) { decodeErrors++; return; }
          battle = wire.expand(client.wireState.frame, client.roster);
        } else if (message.battleFrame) battle = wire.expand(message.battleFrame, client.roster);
        if (!battle) return;
        const actor = battle.players.find(player => player.id === client.id);
        client.actor = actor;
        client.forming = battle.forming;
        client.battle = battle;
        client.serverAt = message.now;
        frames++;
        client.receivedFrames++;
        const at = performance.now();
        if (client.last !== undefined && gaps.length < 65536) gaps.push(at - client.last);
        client.last = at;
      } catch { decodeErrors++; }
    });
    await once(ws, "open");
  }
  try {
    for (const [index, user] of users.entries()) {
      if (connectInterval > 0) await new Promise(resolve => setTimeout(resolve, connectInterval));
      const client = { id: user.id, index, receivedFrames: 0, key: createHash("sha256").update(user.token).digest("hex") };
      clients.push(client);
      await join(client, user);
    }
  } catch (error) {
    stop();
    throw error;
  }
  function start() {
    timer = setInterval(() => {
      beat++;
      for (const c of clients) {
        const a = c.actor;
        if (!a || a.dead || c.forming) continue;
        const x = a.x + Math.cos(beat / 11 + c.index) * 220;
        const y = a.y + Math.sin(beat / 11 + c.index) * 220;
        const command = { x, y, room: c.room, life: a.life };
        send(c, command);
        if (beat % 37 === c.index % 37)
          send(c, { ...command, key: "Space", sequence: ++c.sequence });
        if (beat % 7 === c.index % 7)
          send(c, { ...command, key: "W", sequence: ++c.sequence });
        if (beat % 53 === c.index % 53)
          send(c, { type: "emote", spawnSerial: a.life, index: (c.index % 8) + 1 });
        if (c.index % 5 === 0 && beat % 120 === c.index % 120)
          send(c, { type: "chatSend", requestId: randomUUID(), text: "Сбор перед ударом " + beat });
        if (beat % 20 === c.index % 20 && c.requests.size < 8) {
          const slots = (c.hud || []).filter(slot => Number.isInteger(slot.index) && slot.allowed && slot.unlocked &&
            slot.id && slot.count > 0 && (slot.readyAt || 0) <= c.serverAt);
          if (!slots.length) continue;
          const slot = slots[(c.index + Math.floor(beat / 20)) % slots.length], requestId = randomUUID();
          c.requests.set(requestId, slot.id);
          send(c, { ...command, key: slot.key, item: slot.id, requestId });
        }
      }
    }, 100);
  }
  function reset() {
    windowStart = performance.now();
    frames = bytes = casts = chat = emotes = 0;
    gaps = [];
    for (const client of clients) {
      client.last = undefined;
      client.receivedFrames = 0;
    }
  }
  function stats() {
    flush();
    const elapsed = performance.now() - windowStart;
    const leastFrames = clients.reduce((min, client) => Math.min(min, client.receivedFrames), Infinity);
    const minimumHz = clients.length && elapsed > 0 ? leastFrames * 1000 / elapsed : null;
    const sorted = gaps.slice().sort((a, b) => a - b);
    return { kind, clients: clients.length, connected: clients.filter(c => c.ws?.readyState === WebSocket.OPEN).length,
      completedVisits, rejoins, rejoinErrors, frames, bytes, casts, chat, emotes, decodeErrors,
      leastFrames: clients.length ? leastFrames : null, minimumHz,
      frameRecipients: clients.filter(client => client.receivedFrames > 0).length,
      frameGapP99Ms: sorted.length ? sorted[Math.floor(sorted.length * 0.99)] : null };
  }
  return { start, reset, stats, stop };
}
module.exports = { createEventArenaClients };

if (require.main === module && process.send) {
  let driver;
  process.on("message", async ({ id, type, options }) => {
    try {
      if (type === "setup" && !driver) driver = await createEventArenaClients(options);
      else if (type === "start") driver.start();
      else if (type === "phase") driver.reset();
      else if (type === "stop") driver.stop();
      else if (type !== "stats") throw Error("Invalid event benchmark command");
      process.send({ id, result: type === "stats" ? driver.stats() : null });
    } catch (error) {
      process.send({ id, error: error.message });
    }
  });
  process.on("disconnect", () => { driver?.stop(); process.exit(); });
}
