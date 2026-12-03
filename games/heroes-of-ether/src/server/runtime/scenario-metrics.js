"use strict";
const { bounds, histogram, add } = require("../../../public/shared/arena-sample");
const modes = ["ordinary", "joker", "winter", "lobby"];
const actions = {
  ordinary: ["join", "split", "feed", "booster", "chat", "gift"],
  joker: ["join", "split", "feed", "booster", "chat", "gift", "reward"],
  lobby: ["gift", "treasury", "chat"],
};
const measures = {
  ordinary: ["raf", "state", "first", "reconnect", "chat", "gift"],
  joker: ["raf", "state", "first", "reconnect", "chat", "gift", "reward"],
  lobby: ["gift", "treasury", "chat"],
};
actions.winter=actions.joker;
measures.winter=measures.joker;
function entry(mode) {
  return {
    actions: Object.fromEntries(actions[mode].map((k) => [k, 0])),
    timings: Object.fromEntries(measures[mode].map((k) => [k, histogram()])),
    ...(mode === "lobby" ? {} : { chatDeliveries: 0 }),
  };
}
function valid(v) {
  return Number.isSafeInteger(v) && v >= 0;
}
function validHistogram(h, max = Number.MAX_SAFE_INTEGER) {
  if (
    !h ||
    !Array.isArray(h.bins) ||
    h.bins.length !== bounds.length + 1 ||
    !h.bins.every(valid) ||
    !valid(h.sum)
  )
    return false;
  let lower = 0,
    upper = 0,
    count = 0;
  for (let i = 0; i < h.bins.length; i++) {
    count += h.bins[i];
    lower += h.bins[i] * (bounds[i - 1] || 0);
    upper += h.bins[i] * (bounds[i] || 60000);
  }
  return count <= max && h.sum >= lower && h.sum <= upper;
}
function project(raw) {
  const data = {};
  for (const mode of modes) {
    const source = raw?.[mode];
    if (!source) continue;
    const out = (data[mode] = { actions: {}, timings: {} });
    for (const key of [
      "rooms",
      "players",
      "parts",
      "projectiles",
      "socketBytes",
      "bufferedBytes",
      "chatDeliveries",
    ]) {
      if (valid(source[key])) out[key] = source[key];
    }
    for (const key of actions[mode])
      if (valid(source.actions?.[key])) out.actions[key] = source.actions[key];
    for (const key of measures[mode])
      if (validHistogram(source.timings?.[key])) {
        const h = source.timings[key];
        out.timings[key] = { bins: h.bins.slice(), sum: h.sum };
      }
  }
  return data;
}
class ScenarioMetrics {
  constructor() {
    this.data = Object.fromEntries(modes.map((m) => [m, entry(m)]));
    this.active = { ordinary: new Map(), joker: new Map(), winter: new Map() };
    this.retired = { ordinary: 0, joker: 0, winter: 0 };
    this.clients = new WeakMap();
  }
  action(mode, key, count = 1) {
    this.data[mode].actions[key] += count;
  }
  elapsed(mode, key, ms) {
    add(this.data[mode].timings[key], ms);
  }
  chat(mode, recipients, ms) {
    this.action(mode, "chat");
    this.elapsed(mode, "chat", ms);
    this.data[mode].chatDeliveries += recipients;
  }
  socket(mode, ws, socket) {
    if (!socket || !Number.isFinite(socket.bytesWritten)) return;
    const start = socket.bytesWritten;
    this.active[mode].set(ws, { socket, start });
    this.action(mode, "join");
    ws.once("close", () => {
      this.active[mode].delete(ws);
      this.retired[mode] += Math.max(0, socket.bytesWritten - start);
    });
  }
  client(mode, ws, p, now) {
    const previous = this.clients.get(ws) || { first: false, last: -Infinity };
    if (Object.hasOwn(p, "first")) {
      if (
        previous.first ||
        !valid(p.first) ||
        p.first > 60000 ||
        typeof p.reconnect !== "boolean" ||
        Object.keys(p).length !== 3
      )
        return;
      this.elapsed(mode, p.reconnect ? "reconnect" : "first", p.first);
      previous.first = true;
    } else {
      if (now - previous.last < 25000 || Object.keys(p).length !== 3) return;
      for (const key of ["raf", "state"])
        if (!validHistogram(p[key], 18000) || p[key].sum > 90000) return;
      for (const key of ["raf", "state"]) {
        const h = this.data[mode].timings[key],
          delta = p[key];
        for (let i = 0; i < h.bins.length; i++) h.bins[i] += delta.bins[i];
        h.sum += delta.sum;
      }
      previous.last = now;
    }
    this.clients.set(ws, previous);
  }
  snapshot(rooms, joker, winter=[]) {
    for (const [mode, list] of [
      ["ordinary", rooms],
      ["joker", joker],
      ["winter", winter],
    ]) {
      const row = this.data[mode];
      row.rooms = row.players = row.parts = row.projectiles = row.bufferedBytes = 0;
      row.socketBytes = this.retired[mode];
      for (const [ws, { socket, start }] of this.active[mode]) {
        row.socketBytes += Math.max(0, socket.bytesWritten - start);
        row.bufferedBytes += ws.bufferedAmount || 0;
      }
      for (const room of list) {
        const sim = room.arena || room.physics;
        row.rooms++;
        row.projectiles += sim.combat?.shots?.length || 0;
        for (const p of sim.players.values())
          if (!p.dead && !p.isRemnant && !p.abandoned) {
            row.players++;
            row.parts += p.parts?.length || 1;
          }
      }
    }
    return this.data;
  }
}
module.exports = { ScenarioMetrics, project };
