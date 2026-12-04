"use strict";
const WebSocket = require("ws"),
  { once } = require("node:events"),
  { randomUUID } = require("node:crypto"),
  { performance, monitorEventLoopDelay, createHistogram } = require("node:perf_hooks");
const driverDelay = monitorEventLoopDelay({ resolution: 10 });
driverDelay.enable();
let driverCpu;
const { STATE_PROTOCOL } = require("../../src/server/arena/state-stream");
const wire = require("../../public/shared/arena-wire");
const playerFields = wire.playerWireFields || wire.unpackPlayerChange;
const gapContext = require("./state-gap-context.cjs");
const clients = [];
// One bounded histogram per phase of re-entry for the entire driver.
const returnTimings = new Map();
function recordReturn(timings) {
  for (const [stage, ms] of Object.entries(timings)) {
    let hist = returnTimings.get(stage);
    if (!hist) {
      hist = createHistogram({ figures: 2 });
      returnTimings.set(stage, hist);
    }
    hist.record(Math.max(1, Math.round(ms * 1000)));
  }
}
const realistic = process.env.LOAD_REALISTIC === "1";
const roomChat = process.env.LOAD_ROOM_CHAT === "1";
const voluntaryExitMs = Number(process.env.LOAD_LOBBY_EXIT_MS);
// Optional bounded samples for offline wire-format comparisons. Synthetic
// load profiles only; never attached to the public game or every live packet.
let wireSamples = [], nextWireSample = 0;
let phase = "setup",
  beat = 0,
  timer,
  start;
const send = (c, m) => {
  if (c.ws.readyState === 1) c.ws.send(JSON.stringify({ spawnSerial: c.serial, ...m }));
};
function reportViewport(client, x, y) {
  if (client.ws.readyState !== WebSocket.OPEN) return;
  const report = { type: "viewport", x, y, width: 1800, height: 1200 };
  const world = client.viewWorld;
  const bounds = client.gridReports && world && wire.viewportBounds(report, world);
  const key = bounds ? world.width + ":" + world.height + ":" + bounds.join(":") : null;
  if (key !== null && key === client.lastViewportKey) {
    client.viewportTraffic.skipped++;
    return;
  }
  const data = JSON.stringify(report);
  client.ws.send(data);
  client.lastViewportKey = key;
  client.viewportTraffic.sent++;
  client.viewportTraffic.bytes += Buffer.byteLength(data);
}
function trackCast(client, type) {
  const id = randomUUID();
  client.requests.set(id, { type, at: performance.now(), connectionId: client.playerId });
  client.requested++;
  return id;
}
const reset = (c) =>
  Object.assign(c, {
    packets: 0,
    bytes: 0,
    gaps: [],
    longGaps: [],
    last: null,
    used: 0,
    usedByType: {},
    failures: {},
    fieldBytes: {},
    viewportTraffic: {sent:0, skipped:0, bytes:0},
    maxPacket: 0,
    requested: 0,
    actionLatency: [],
    successLatency: [],
  });
const q = (a) => {
  a.sort((a, b) => a - b);
  return {
    p50: a[Math.floor(a.length * 0.5)] || 0,
    p95: a[Math.floor(a.length * 0.95)] || 0,
    p99: a[Math.floor(a.length * 0.99)] || 0,
    max: a.at(-1) || 0,
  };
};
process.on("message", async (m) => {
  try {
    let result;
    if (m.type === "connect") {
      const c = {
        seq: 0,
        audit: require("./load-ack-audit.cjs").createAckAudit(m.token),
        boosters: m.boosters,
        potion:m.potion,potionPending:false,potionReadyAt:0,
        requests: new Map(),
        chat: { requested: 0, acknowledged: 0, received: 0, wrongRoom: 0, refused: 0 },
        profileId: m.profileId,
        roomId: m.roomId,
        indexInRoom: m.indexInRoom ?? clients.length,
      };
      reset(c);
      clients.push(c);
      let acceptWelcome;
      function receiveFrame(raw, v) {
        const at = performance.now();
        if (roomChat && v.type === "chatMessage") {
          const match = /^Сигнал (arena-\d+) /.exec(v.message?.text);
          if (match) {
            c.chat.received++;
            if (match[1] !== c.roomId) c.chat.wrongRoom++;
          }
          return;
        }
        if (roomChat && v.type === "chatResult") {
          const request = c.requests.get(v.requestId);
          if (!request || request.type !== "arena:chat") throw Error("Unexpected arena chat reply");
          c.requests.delete(v.requestId);
          if (!v.ok) c.chat.refused++;
          else {
            if (v.message?.text !== request.text || v.message.author?.id !== c.profileId)
              throw Error("Different chat message acknowledged");
            c.chat.acknowledged++;
            c.audit(v.requestId, "arena:chat", {messageId:v.message.id});
          }
          return;
        }
        if (v.type === "welcome") {
          c.playerId = v.id;
          c.lastViewportKey = null;
          c.viewWorld = v.world;
          c.gridReports = process.env.LOAD_VIEWPORT_GRID !== "0" && typeof wire.viewportBounds === "function" &&
            v.viewportGridVersion === wire.VIEWPORT_GRID_VERSION;
          if (c.lobby && voluntaryExitMs) {
            const firstOffset = c.lobby.metrics.welcomes === 1 ? m.firstExitOffsetMs || 0 : 0;
            c.nextExit = at + voluntaryExitMs + firstOffset + c.indexInRoom * 37;
          }
          acceptWelcome?.({ playerId: v.id });
        }
        if (v.type === "lifeEnded" && v.result?.id) {
          c.lastLifeEndAt = at;
          if (process.env.LOAD_ACK_DIR)
            for (const request of c.requests.values())
              if (request.connectionId === c.playerId) request.resultAt ??= at;
          if (c.lobby) void c.lobby.finishLife(v);
          else if (process.env.LOAD_REJOIN === "1") send(c, { type: "continueLife", lifeId: v.result.id });
        }
        if (v.type === "leaveResult" && !v.ok && c.nextExit === Infinity)
          c.nextExit = at + 8000;
        if (v.type === "boosterResult") {
          const request = c.requests.get(v.requestId);
          const type = request?.type || "unknown";
          if(type===c.potion){c.potionPending=false;if(v.ok)c.potionLife=c.serial;else c.potionReadyAt=at+2000;}
          if (request) c.actionLatency.push(at - request.at);
          c.requests.delete(v.requestId);
          if (v.ok) {
            c.audit(v.requestId, "booster:" + type);
            if (request) c.successLatency.push(at - request.at);
            c.used++;
            c.usedByType[type] = (c.usedByType[type] || 0) + 1;
          } else c.failures[v.message] = (c.failures[v.message] || 0) + 1;
        }
        if (v.type !== "state") return;
        if (v.world) c.viewWorld = v.world;
        if (process.env.LOAD_CAPTURE_WIRE && c === clients[0] && at >= nextWireSample && wireSamples.length < 5) {
          wireSamples.push(raw.toString());
          nextWireSample = at + 5000;
        }
        if (c === clients[0] && process.env.LOAD_CAPACITY !== "1")
          c.packetSizes = Object.fromEntries(
            Object.entries(v).map(([k, value]) => [k, Buffer.byteLength(JSON.stringify(value))]),
          );
        // The 35 renderers normally run on 35 other machines. This driver parses
        // actual packets and ACKs them, but does not render/decode 35 entire worlds
        // on the same two CPU cores as the server under test.
        let previousIds;
        const usesTimers = c.ws.protocol === wire.EFFECT_TIMER_PROTOCOL || c.ws.protocol === wire.GROUPED_MOTION_PROTOCOL || c.ws.protocol === wire.ENTITY_ORDER_PROTOCOL || c.ws.protocol === wire.PROJECTILE_AREA_PROTOCOL || c.ws.protocol === wire.SPARSE_FRAME_PROTOCOL || c.ws.protocol === wire.ROOM_HEADER_PROTOCOL;
        if ((usesTimers || c.ws.protocol === wire.PLAYER_REF_PROTOCOL) && v.playersDelta) {
          if (!c.visibleIds || v.stateReset) { c.visibleIds = new Set(); c.sortedIds = null; }
          if (v.playersDelta.refs) previousIds = c.sortedIds ??= [...c.visibleIds].sort();
          for (const ref of v.playersDelta.removed) {
            c.visibleIds.delete(wire.resolvePlayerId(ref, previousIds));
            c.sortedIds = null;
          }
          for (const row of v.playersDelta.upsert) if (typeof row[0] === "string") {
            c.visibleIds.add(row[0]);
            c.sortedIds = null;
          }
        }
        const ownRow = (v.playersDelta?.upsert || v.players)?.find((p) =>
          (Array.isArray(p) ? (previousIds ? wire.resolvePlayerId(p[0], previousIds) : p[0]) : p.id) === c.playerId);
        const previousSerial = c.serial, me = playerFields(ownRow, previousIds);
        if (me?.spawnSerial !== undefined) c.serial = me.spawnSerial;
        if (me?.x !== undefined) c.x = me.x;
        if (me?.y !== undefined) c.y = me.y;
        c.packets++;
        c.bytes += raw.length;
        c.maxPacket = Math.max(c.maxPacket, raw.length);
        if (process.env.LOAD_WIRE_DIAG === "1") {
          for (const [key, value] of Object.entries(v))
            c.fieldBytes[key] = (c.fieldBytes[key] || 0) + Buffer.byteLength(JSON.stringify(value));
          if (c === clients[0]) for (const p of v.playersDelta?.upsert || [])
            for (const [key, value] of Object.entries(usesTimers ? wire.playerWireFields(p, previousIds) : wire.unpackPlayerChange(p, previousIds))) {
              const encodedTimer = usesTimers && (key === "effects" || key === "instantEffects");
              const label = (encodedTimer ? "samplePlayerWire:" : "samplePlayer:") + key;
              c.fieldBytes[label] = (c.fieldBytes[label] || 0) + Buffer.byteLength(JSON.stringify(value));
            }
        }
        const stateSequence = v.q ?? v.stateSequence;
        gapContext.record(c, at, previousSerial, stateSequence);
        if (c.last !== null) c.gaps.push(at - c.last);
        c.last = at;
        if (stateSequence) {
          const source = c.ws;
          setTimeout(() => {
            if (c.ws === source) send(c, { type: "stateAck", sequence: stateSequence });
          }, 60);
        }
      }
      if (process.env.LOAD_REJOIN === "lobby") {
        c.lobby = require("./arena-lobby-session.cjs").lobbySession(c, m, receiveFrame, recordReturn);
        result = await c.lobby.enter();
      } else {
        const welcome = new Promise(resolve => { acceptWelcome = resolve; });
        c.ws = new WebSocket(m.url,
          [process.env.LOAD_PROTOCOL || wire.PROTOCOL, ...(m.ticket ? ["ticket." + m.ticket] : [])],
          { headers: { Cookie: "sferorumiya_session=" + m.token } });
        c.ws.on("error", () => {});
        c.ws.on("message", raw => receiveFrame(raw, JSON.parse(raw)));
        await once(c.ws, "open");
        result = await welcome;
      }
    } else if (m.type === "drainReturns") {
      clearInterval(timer);
      const begin = performance.now();
      function outstanding(c) {
        return c.requests.size || (!c.lobby.metrics.errors && (c.lobby.transitioning() || c.nextExit === Infinity));
      }
      while (clients.some(outstanding) && performance.now() - begin < 10000)
        await new Promise(resolve => setTimeout(resolve, 25));
      result = {
        elapsedMs: performance.now() - begin,
        pendingClients: clients.filter(outstanding).length,
        pendingTransitions: clients.filter(c => c.lobby.transitioning() || c.nextExit === Infinity).length,
        actionPending: clients.reduce((sum, c) => sum + c.requests.size, 0),
        ...(process.env.LOAD_ACK_DIR && {
          unconfirmed: clients.flatMap(c => Array.from(c.requests, ([id, request]) => ({
            profileId: c.profileId, id, type: request.type === "arena:chat" ? request.type : "booster:" + request.type,
            socketClosed: request.connectionId !== c.playerId || c.ws.readyState !== WebSocket.OPEN,
            msBeforeLifeResult: request.resultAt === undefined ? null : Math.round(request.resultAt - request.at),
            ageMs: Math.round(performance.now() - request.at),
          }))),
        }),
        ...(roomChat && { roomChat: clients.map(c => c.chat) }),
        sessions: clients.map(c => ({...c.lobby.metrics})),
        returnTimingMs: Object.fromEntries(Array.from(returnTimings, ([stage, hist]) => [stage, {
          count: hist.count, p50: hist.percentile(50) / 1000, p95: hist.percentile(95) / 1000,
          p99: hist.percentile(99) / 1000, max: hist.max / 1000,
        }])),
      };
    } else if (m.type === "phase") {
      phase = m.name;
      clients.forEach(reset);
      start = performance.now();
      wireSamples = [];
      nextWireSample = start + 1000;
      driverCpu = process.cpuUsage();
      driverDelay.reset();
    } else if (m.type === "start")
      timer = setInterval(() => {
        beat++;
        for (const [i, c] of clients.entries()) {
          if (c.lobby && (c.lobby.transitioning() || c.ws.readyState !== WebSocket.OPEN)) continue;
          if (c.nextExit && performance.now() >= c.nextExit && !c.requests.size && Number.isInteger(c.serial)) {
            send(c, { type: "leaveLife" });
            c.nextExit = Infinity;
            continue;
          }
          if (c.nextExit === Infinity) continue;
          if (roomChat && c.ws.readyState === WebSocket.OPEN && beat % 240 === (i * 17 + 3) % 240) {
            const id = randomUUID();
            const text = "Сигнал " + c.roomId + " " + String(beat);
            c.requests.set(id, {type:"arena:chat", at:performance.now(), connectionId:c.playerId, text});
            c.chat.requested++;
            send(c, {type:"chatSend", requestId:id, text});
          }
          const index = c.indexInRoom,
            x = 250 + (index % 7) * 480 + Math.cos(beat / 20 + index) * 160,
            y = 200 + Math.floor(index / 7) * 440 + Math.sin(beat / 20 + index) * 160;
          send(c, { type: "move", x, y });
          if(c.potion && c.serial!==undefined && c.potionLife!==c.serial && !c.potionPending && performance.now()>=c.potionReadyAt){
            const requestId = trackCast(c, c.potion);
            c.potionPending = true;
            send(c,{type:"useBooster",boosterId:c.potion,requestId});
          }
          // Fixed, explicitly reported viewport, including a generous server margin.
          if (process.env.LOAD_VISIBILITY !== "0" && beat % 3 === 0)
            reportViewport(c, c.x ?? x, c.y ?? y);
          if ((phase === "split" || phase === "combined") && (!realistic || beat % 37 === i % 37))
            send(c, { type: "split", sequence: ++c.seq });
          if ((phase === "feed" || phase === "combined") && (realistic ? beat % 7 === i % 7 : beat % 2 === 0))
            send(c, { type: "feed", sequence: ++c.seq, x, y });
          if(realistic && beat % 53 === i % 53)send(c,{type:"emote",index:Math.floor(beat/53)%9+1});
          if ((phase === "boosters" || phase === "combined") && beat % 20 === i % 20) {
            const boosterId =
              c.boosters[
                (Math.floor(beat / 20) + (process.env.LOAD_COMBAT === "1" ? i : 0)) %
                  c.boosters.length
              ];
            const requestId = trackCast(c, boosterId);
            const peers = clients.filter((p) => p.roomId === c.roomId);
            const target =
              process.env.LOAD_COMBAT === "1" ? peers[(index + 1) % peers.length] : null;
            send(c, {
              type: "useBooster",
              boosterId,
              requestId,
              aimX: target?.x ?? x + 250,
              aimY: target?.y ?? y,
            });
          }
        }
      }, 100);
    else if (m.type === "stats") {
      if (process.env.LOAD_CAPTURE_WIRE) {
        const fs = require("node:fs"), path = require("node:path");
        fs.mkdirSync(process.env.LOAD_CAPTURE_WIRE, {recursive:true});
        fs.writeFileSync(path.join(process.env.LOAD_CAPTURE_WIRE, process.pid + "-" + phase + ".ndjson"), wireSamples.join("\n") + "\n");
      }
      const elapsed = performance.now() - start;
      const cpu = process.cpuUsage(driverCpu);
      const targetHz = require("./capacity-assessment.cjs").TARGETS.updatesHz;
      let minimumHz = Infinity, belowTarget = 0;
      for (const client of clients) {
        const hz = client.packets * 1000 / elapsed;
        minimumHz = Math.min(minimumHz, hz);
        if (hz < targetHz) belowTarget++;
      }
      result = {
        ordinaryCadence: { clients: clients.length, minimumHz: clients.length ? minimumHz : null, belowTarget },
        ...(process.env.LOAD_REJOIN === "lobby" ? { lobbySessions: clients.map(c => ({...c.lobby.metrics})) } : {}),
        driver: { clients: clients.length, cpuPercent: (cpu.user + cpu.system) / elapsed / 10,
          loopP99Ms: driverDelay.percentile(99) / 1e6, loopMaxMs: driverDelay.max / 1e6 },
        connections: clients.filter((c) => c.ws.readyState === 1).length,
        viewportTraffic: require("./merge-action-counts.cjs").mergeCounts(clients, "viewportTraffic"),
        rooms: [...new Set(clients.map((c) => c.roomId))].map((roomId) => {
          const peers = clients.filter((c) => c.roomId === roomId);
          return {
            roomId,
            connections: peers.filter((c) => c.ws.readyState === 1).length,
            updatesPerClient:
              ((peers.reduce((s, c) => s + c.packets, 0) / peers.length) * 1000) / elapsed,
            gaps: q(peers.flatMap((c) => c.gaps)),
          };
        }),
        updatesPerClient:
          ((clients.reduce((s, c) => s + c.packets, 0) / clients.length) * 1000) / elapsed,
        networkMbps: (clients.reduce((s, c) => s + c.bytes, 0) * 8) / elapsed / 1000,
        clientGaps: q(clients.flatMap((c) => c.gaps)),
        longestStateGaps: gapContext.combine(clients.map(c=>({longestStateGaps:c.longGaps}))),
        boosters: clients.reduce((s, c) => s + c.used, 0),
        actionRequests: clients.reduce((s, c) => s + c.requested, 0),
        actionPending: clients.reduce((s, c) => s + c.requests.size, 0),
        actionLatencyMs: q(clients.flatMap(c => c.actionLatency)),
        successfulActionLatencyMs: q(clients.flatMap(c => c.successLatency)),
        oldestPendingActionMs: Math.max(0, ...clients.flatMap(c => [...c.requests.values()].map(r => performance.now() - r.at))),
        usedByType: clients.reduce((a, c) => {
          for (const [key, n] of Object.entries(c.usedByType)) a[key] = (a[key] || 0) + n;
          return a;
        }, {}),
        failures: clients.reduce((a, c) => {
          for (const [key, n] of Object.entries(c.failures)) a[key] = (a[key] || 0) + n;
          return a;
        }, {}),
        wireFields: clients.reduce((a, c) => {
          for (const [key, n] of Object.entries(c.fieldBytes)) a[key] = (a[key] || 0) + n;
          return a;
        }, {}),
        perClientBytes: clients.map((c) => ({ packets: c.packets, bytes: c.bytes, max: c.maxPacket })),
      };
    }
    if (m.type === "stats") result.packetSizes = clients[0]?.packetSizes;
    process.send({ id: m.id, result });
  } catch (e) {
    process.send({ id: m.id, error: e.stack });
  }
});
process.on("disconnect", () => {
  clearInterval(timer);
  clients.forEach(c => c.ws?.terminate());
  process.exit();
});
