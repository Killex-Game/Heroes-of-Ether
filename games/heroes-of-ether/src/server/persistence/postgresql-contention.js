"use strict";
const { Pool } = require("pg");
const { connection } = require("./postgresql-config");

// Only aggregate lock waits of this game's database role. The deadlock counter is database-wide.
const QUERY = `SELECT count(DISTINCT l.pid) AS waiters,
  coalesce(max(extract(epoch FROM clock_timestamp() - l.waitstart)),0) AS oldest,
  (SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()) AS deadlocks
  FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
  WHERE NOT l.granted AND a.datname=current_database() AND a.usename=current_user`;

function makePool(config) {
  const pool = new Pool({ ...connection(config), max: 1, idleTimeoutMillis: 90000,
    connectionTimeoutMillis: 2000, statement_timeout: 1500, allowExitOnIdle: true,
    options: "-c default_transaction_read_only=on", application_name: "HeroEther-monitoring" });
  pool.on("error", () => {});
  return pool;
}

class DatabaseContention {
  constructor(config, createPool = makePool, now = Date.now) {
    this.config = config; this.createPool = createPool; this.now = now;
    this.nextAt = 0; this.value = null;
  }
  sample() {
    if (this.pending || this.now() < this.nextAt) return this.pending;
    this.nextAt = this.now() + 60000;
    try { this.pool ??= this.createPool(this.config); }
    catch { this.value = null; return; }
    const pool = this.pool;
    this.pending = (async () => {
      const { rows: [row] } = await pool.query(QUERY);
      if (this.pool !== pool) return;
      const waiters = Number(row.waiters), deadlocks = Number(row.deadlocks), oldest = Number(row.oldest);
      this.value = row.deadlocks != null && Number.isSafeInteger(waiters) && waiters >= 0 &&
        Number.isSafeInteger(deadlocks) && deadlocks >= 0 && Number.isFinite(oldest) && oldest >= 0
        ? { sampledAt: this.now(), waiters, oldestWaitSeconds: oldest, deadlocks } : null;
    })().catch(() => { if (this.pool === pool) this.value = null; }).finally(() => { this.pending = null; });
    return this.pending;
  }
  snapshot() {
    return this.value && this.now() - this.value.sampledAt <= 90000 ? this.value : null;
  }
  stop() {
    const pool = this.pool;
    this.pool = null; this.value = null;
    if (pool) pool.end().catch(() => {});
  }
}

module.exports = { DatabaseContention };
