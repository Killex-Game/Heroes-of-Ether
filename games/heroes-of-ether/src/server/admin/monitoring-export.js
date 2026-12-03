"use strict";
const fs = require("node:fs/promises");
const { syncHealth } = require("../persistence/database-health");

function finite(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
function projection(perf, database, now, dbIntervalMs) {
  if (!finite(perf?.capturedAt) || perf.capturedAt > now + 1000 || now - perf.capturedAt > 25000)
    return null;
  const metrics = {};
  function set(key, value, scale = 1) {
    if (finite(value)) metrics[key] = value * scale;
  }
  for (const [field, name] of [
    ["tickWorkMs", "tick_work"],
    ["tickIntervalMs", "tick_interval"],
  ]) {
    const sample = perf[field];
    if (sample?.count > 0) for (const q of ["95", "99"]) set(name + q, sample["p" + q], 0.001);
  }
  if (perf.eventLoop?.samples > 0) {
    set("loop95", perf.eventLoop.p95Ms, 0.001);
    set("loop99", perf.eventLoop.p99Ms, 0.001);
  }
  set("updates", perf.updatesHz);
  set("resident", perf.memoryMiB?.resident, 1048576);
  set("heap", perf.memoryMiB?.heapUsed, 1048576);
  set("heapTotal", perf.memoryMiB?.heapTotal, 1048576);
  set("external", perf.memoryMiB?.external, 1048576);
  set("arrayBuffers", perf.memoryMiB?.arrayBuffers, 1048576);
  if (typeof perf.persistence?.checkpointActive === "boolean")
    set("checkpointActive", Number(perf.persistence.checkpointActive));
  set("boosterQueue", perf.persistence?.queuedActions);
  set("arenaBatches", perf.persistence?.arenaBatches);
  set("pendingBytes", perf.persistence?.pendingWalBytes);
  set("walRevision", perf.persistence?.walRevision);
  set("online", perf.online?.total);
  set("arenaOnline", perf.online?.arena);
  set("lobbyOnline", perf.online?.lobby);
  set("connections", perf.arena?.connections);
  set("parts", perf.arena?.parts);
  set("rooms", perf.arena?.rooms);
  if (perf.database?.health || database) {
    const health = perf.database?.health || syncHealth(database, now, dbIntervalMs);
    set("dbUp", Number(health.state === "ok"));
    if (finite(health.checkAgeMs)) set("dbCheckAt", now - health.checkAgeMs, 0.001);
    if (finite(health.syncAgeMs)) set("dbSyncAt", now - health.syncAgeMs, 0.001);
    set("dbRevision", health.revision);
    set(
      "dbRevisionLag",
      finite(health.revision) && finite(perf.persistence?.walRevision)
        ? Math.max(0, perf.persistence.walRevision - health.revision)
        : null,
    );
  }
  if (perf.database?.metrics && !perf.database.metricsError) {
    for (const key of ["read", "write", "failed"]) set("db_" + key, perf.database.metrics[key]);
    const query = perf.database.metrics.contention;
    if (
      finite(query?.sampledAt) &&
      query.sampledAt <= now + 1000 &&
      now - query.sampledAt <= 90000
    ) {
      set("dbContentionAt", query.sampledAt, 0.001);
      set("dbWaiters", query.waiters);
      set("dbOldestWait", query.oldestWaitSeconds);
      set("dbDeadlocks", query.deadlocks);
    }
  }
  const gc = perf.gc;
  if (
    finite(gc?.count) &&
    finite(gc.sumSeconds) &&
    finite(gc.maxSeconds) &&
    Array.isArray(gc.buckets) &&
    gc.buckets.length === 10 &&
    gc.buckets.every(
      (n, i) => Number.isSafeInteger(n) && n >= 0 && (!i || n >= gc.buckets[i - 1]),
    ) &&
    gc.buckets[9] === gc.count
  ) {
    metrics.gc = {
      count: gc.count,
      sumSeconds: gc.sumSeconds,
      maxSeconds: gc.maxSeconds,
      buckets: [...gc.buckets],
    };
  }
  if (perf.scenarios)
    metrics.scenarios = require("../runtime/scenario-metrics").project(perf.scenarios);
  return { capturedAt: perf.capturedAt, metrics };
}

async function smallJson(file, limit = 65536) {
  const handle = await fs.open(file, "r");
  try {
    const bytes = Buffer.allocUnsafe(limit + 1);
    let length = 0;
    for (;;) {
      const result = await handle.read(bytes, length, bytes.length - length, length);
      length += result.bytesRead;
      if (length > limit) throw Error("Large monitoring source");
      if (!result.bytesRead) return JSON.parse(bytes.toString("utf8", 0, length));
    }
  } finally {
    await handle.close();
  }
}

class MonitoringExport {
  constructor({ file, databaseFile, dbIntervalMs = 30000, performance, now = Date.now }) {
    Object.assign(this, { file, databaseFile, dbIntervalMs, performance, now });
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.sample(), 10000);
    this.timer.unref();
    this.sample();
  }
  sample() {
    if (this.running || this.closed) return this.running;
    this.running = (async () => {
      const [perf, database] = await Promise.all([
        this.performance(),
        smallJson(this.databaseFile).catch(() => null),
      ]);
      const value = projection(perf, database, this.now(), this.dbIntervalMs);
      if (!value || this.closed) return;
      const next = this.file + ".tmp";
      await fs.writeFile(next, JSON.stringify(value), { mode: 0o644 });
      await fs.chmod(next, 0o644);
      await fs.rename(next, this.file);
    })()
      .catch(() => {})
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    await this.running;
  }
}

module.exports = { MonitoringExport, projection, smallJson };
