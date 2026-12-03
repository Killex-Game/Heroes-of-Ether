"use strict";
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

const fields = [
  ["updates", "game_updates_hertz"],
  ["resident", "game_resident_bytes"],
  // RSS covers all threads. The V8 fields describe the main isolate, and
  // arrayBuffers is already included in external.
  ["heap", "game_heap_bytes"],
  ["heapTotal", "game_heap_total_bytes"],
  ["external", "game_external_bytes"],
  ["arrayBuffers", "game_array_buffers_bytes"],
  ["boosterQueue", "booster_queue_actions"],
  ["arenaBatches", "save_queue_batches"],
  ["pendingBytes", "save_pending_bytes"],
  ["walRevision", "journal_revision"],
  ["online", "players_online"],
  ["arenaOnline", "players_in_arena"],
  ["lobbyOnline", "players_in_lobby"],
  ["connections", "arena_connections"],
  ["parts", "arena_parts"],
  ["rooms", "arena_rooms"],
  ["dbUp", "database_healthy"],
  ["dbRevision", "database_revision"],
  ["dbRevisionLag", "database_pending_revisions"],
];
const quantiles = [
  ["tick_work", "tick_work_seconds"],
  ["tick_interval", "tick_interval_seconds"],
  ["loop", "event_loop_delay_seconds"],
];
const modes = ["ordinary", "joker", "winter", "lobby"];
const actions = ["split", "feed", "booster", "chat", "gift", "treasury", "reward", "join"];

function valid(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
function render(sample, now = Date.now()) {
  const lines = [];
  const typed = new Set();
  function emit(name, value, type = "gauge", labels = "", family = name) {
    if (!valid(value)) return;
    if (!typed.has(family)) {
      lines.push("# TYPE killex_" + family + " " + type);
      typed.add(family);
    }
    lines.push("killex_" + name + labels + " " + value);
  }
  const snapshot = sample?.game;
  const age =
    valid(snapshot?.capturedAt) && snapshot.capturedAt <= now + 1000
      ? Math.max(0, (now - snapshot.capturedAt) / 1000)
      : null;
  const available = age !== null && age <= 25 && !!snapshot.metrics;
  emit("game_snapshot_age_seconds", age);
  emit("game_metrics_available", Number(available));
  const host = sample?.host || {};
  emit("exporter_collection_seconds", sample?.duration);
  emit("exporter_last_collection_timestamp_seconds", sample?.at / 1000);
  if (sample?.at && now - sample.at <= 25000) {
    emit("game_cpu_seconds_total", host.cpu, "counter");
    emit("game_cpu_throttled_seconds_total", host.throttled, "counter");
    emit("game_cgroup_memory_bytes", host.memory);
    emit("game_cgroup_anon_bytes", host.anon);
    emit("game_cgroup_file_bytes", host.file);
    emit("game_cgroup_kernel_bytes", host.kernel);
    emit("game_oom_kills_total", host.oom, "counter");
    emit("network_transmit_bytes_total", host.transmit, "counter");
    emit("network_receive_bytes_total", host.receive, "counter");
    emit("network_transmit_dropped_packets_total", host.txDropped, "counter");
  }
  if (available) {
    const m = snapshot.metrics;
    if (valid(m.dbContentionAt) && now / 1000 - m.dbContentionAt <= 90) {
      emit("db_contention_age_seconds", Math.max(0, now / 1000 - m.dbContentionAt));
      emit("db_lock_waiters", m.dbWaiters);
      emit("db_oldest_lock_wait_seconds", m.dbOldestWait);
      emit("db_deadlocks_total", m.dbDeadlocks, "counter");
    }
    for (const [key, name] of fields) emit(name, m[key]);
    for (const kind of ["read", "write", "failed"])
      emit("database_operations_total", m["db_" + kind], "counter", '{kind="' + kind + '"}');
    const gc = m.gc;
    if (
      Array.isArray(gc?.buckets) &&
      gc.buckets.length === 10 &&
      gc.buckets.every(valid) &&
      gc.buckets.at(-1) === gc.count
    ) {
      const family = "gc_pause_seconds";
      const bounds = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, "+Inf"];
      bounds.forEach((le, i) =>
        emit(family + "_bucket", gc.buckets[i], "histogram", '{le="' + le + '"}', family),
      );
      emit(family + "_count", gc.count, "histogram", "", family);
      emit(family + "_sum", gc.sumSeconds, "histogram", "", family);
      emit("gc_max_pause_seconds", gc.maxSeconds);
    }
    for (const [key, name] of quantiles)
      for (const q of ["95", "99"]) emit(name, m[key + q], "gauge", '{quantile="0.' + q + '"}');
    for (const [key, name] of [
      ["dbCheckAt", "database_check_age_seconds"],
      ["dbSyncAt", "database_sync_age_seconds"],
    ])
      if (valid(m[key])) emit(name, Math.max(0, now / 1000 - m[key]));
    for (const mode of modes) {
      const room = m.scenarios?.[mode];
      if (!room) continue;
      const label = '{arena="' + mode + '"}';
      emit("room_count", room.rooms, "gauge", label);
      emit("room_players", room.players, "gauge", label);
      emit("room_parts", room.parts, "gauge", label);
      emit("room_projectiles", room.projectiles, "gauge", label);
      emit("room_socket_written_bytes_total", room.socketBytes, "counter", label);
      emit("room_socket_buffered_bytes", room.bufferedBytes, "gauge", label);
      emit("chat_deliveries_total", room.chatDeliveries, "counter", label);
      for (const action of actions)
        emit(
          "actions_total",
          room.actions?.[action],
          "counter",
          '{arena="' + mode + '",action="' + action + '"}',
        );
      for (const kind of [
        "raf",
        "state",
        "first",
        "reconnect",
        "chat",
        "gift",
        "treasury",
        "reward",
      ]) {
        const h = room.timings?.[kind];
        const bounds = [0.016, 0.033, 0.05, 0.1, 0.25, 0.5, 1, 3, "+Inf"];
        if (
          !h ||
          !Array.isArray(h.bins) ||
          h.bins.length !== bounds.length ||
          !h.bins.every(valid) ||
          !valid(h.sum)
        )
          continue;
        const family = "scenario_duration_seconds",
          labels = 'arena="' + mode + '",kind="' + kind + '"';
        let count = 0;
        bounds.forEach((le, i) => {
          count += h.bins[i];
          emit(family + "_bucket", count, "histogram", "{" + labels + ',le="' + le + '"}', family);
        });
        emit(family + "_count", count, "histogram", "{" + labels + "}", family);
        emit(family + "_sum", h.sum / 1000, "histogram", "{" + labels + "}", family);
      }
    }
  }
  return lines.join("\n") + "\n";
}

async function readSmall(file, limit) {
  const handle = await fs.open(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(limit + 1);
    let size = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      size += bytesRead;
      if (size > limit) throw Error("Monitoring file exceeds limit");
      if (!bytesRead) return buffer.toString("utf8", 0, size);
    }
  } finally {
    await handle.close();
  }
}
async function optional(file, limit = 4096) {
  try {
    return await readSmall(file, limit);
  } catch {
    return null;
  }
}
function routeDevice(routes) {
  const defaults = (routes || "")
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(
      (cols) =>
        cols[1] === "00000000" &&
        cols[7] === "00000000" &&
        parseInt(cols[3], 16) & 1 &&
        /^[a-zA-Z0-9_.-]{1,15}$/.test(cols[0]) &&
        cols[0] !== "lo",
    );
  defaults.sort((a, b) => Number(a[6]) - Number(b[6]));
  return defaults[0]?.[0];
}
function number(text) {
  if (typeof text !== "string" || !/^\d+$/.test(text.trim())) return undefined;
  const value = Number(text.trim());
  return Number.isSafeInteger(value) ? value : undefined;
}
function counters(text) {
  return Object.fromEntries(
    (text || "")
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/)),
  );
}
async function collect({
  file,
  cgroup = "/sys/fs/cgroup/system.slice/heroether-play.service",
  routes = "/proc/net/route",
  interfaces = "/sys/class/net",
}) {
  const start = performance.now();
  const [raw, route, cpu, memory, events, memoryStat] = await Promise.all([
    optional(file, 65536),
    optional(routes, 65536),
    optional(path.join(cgroup, "cpu.stat")),
    optional(path.join(cgroup, "memory.current")),
    optional(path.join(cgroup, "memory.events")),
    optional(path.join(cgroup, "memory.stat"), 16384),
  ]);
  let game = null;
  try {
    if (raw) game = JSON.parse(raw);
  } catch {}
  const cpuStat = counters(cpu);
  const serviceMemory = counters(memoryStat);
  const host = {
    cpu: number(cpuStat.usage_usec) / 1e6,
    throttled: number(cpuStat.throttled_usec) / 1e6,
    memory: number(memory),
    anon: number(serviceMemory.anon),
    file: number(serviceMemory.file),
    kernel: number(serviceMemory.kernel),
    oom: number(counters(events).oom_kill),
  };
  const dev = routeDevice(route);
  if (dev) {
    const dir = path.join(interfaces, dev, "statistics");
    const [tx, rx, drops] = await Promise.all(
      ["tx_bytes", "rx_bytes", "tx_dropped"].map((key) => optional(path.join(dir, key))),
    );
    Object.assign(host, { transmit: number(tx), receive: number(rx), txDropped: number(drops) });
  }
  return { game, host, duration: (performance.now() - start) / 1000, at: Date.now() };
}

function start(options) {
  let state,
    busy = false;
  async function update() {
    if (busy) return;
    busy = true;
    try {
      state = await collect(options);
    } finally {
      busy = false;
    }
  }
  const timer = setInterval(() => update().catch(() => {}), 5000);
  timer.unref();
  const server = http.createServer(
    { maxHeaderSize: 4096, requestTimeout: 4000, headersTimeout: 4000 },
    (req, res) => {
      if (req.url !== "/metrics" || (req.method !== "GET" && req.method !== "HEAD")) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : render(state));
    },
  );
  server.maxConnections = 16;
  server.keepAliveTimeout = 3000;
  server.once("close", () => clearInterval(timer));
  return update()
    .then(
      () =>
        new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(options.port ?? 9319, "127.0.0.1", () => resolve(server));
        }),
    )
    .catch((error) => {
      clearInterval(timer);
      throw error;
    });
}
module.exports = { collect, render, routeDevice, start };
if (require.main === module) {
  start({ file: "/run/heroether-metrics/game.json" })
    .then((server) => {
      process.once("SIGTERM", () => server.close());
      process.once("SIGINT", () => server.close());
    })
    .catch(() => {
      console.error("Could not start local metrics exporter");
      process.exitCode = 1;
    });
}
