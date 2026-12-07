"use strict";
const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { randomUUID } = require("node:crypto");
const { loadConfig, safeError, driverErrorCode } = require("./postgresql-config");
const { DatabaseRecoveryTrace } = require("./database-recovery-trace");
class DatabaseSync {
  static async open(root) {
    const config = loadConfig(root);
    if (!config) return null;
    const sync = new DatabaseSync(root, config);
    try {
      await sync.command("open");
      return sync;
    } catch (error) {
      await sync.worker.terminate();
      throw error;
    }
  }
  constructor(root, config) {
    this.root = root;
    this.config = { ...config, writerId: randomUUID() };
    this.serial = 0;
    this.startedAt = Date.now();
    this.trace = new DatabaseRecoveryTrace();
    this.spawn();
  }
  spawn() {
    this.failed = false;
    const worker = (this.worker = new Worker(path.join(__dirname, "database-worker.js"), {
      workerData: { root: this.root, config: this.config },
    }));
    worker.on("message", (message) => {
      if (worker !== this.worker || !message || typeof message !== "object") return;
      if ("metrics" in message) this.metrics = message.metrics;
      if ("metricsError" in message) this.metricsError = message.metricsError;
      if (message.health) this.health = message.health;
      const pending = this.waiting;
      // Metrics are unsolicited messages, including after collection stops.
      // An absent response id must never match an absent pending command.
      if (!pending || message.id !== pending.id) return;
      if (message.type === 'database-phase') {
        this.trace.enter(message.phase);
        return;
      }
      if (message.type === 'database-retry') {
        this.trace.failed(message.error, message.driverCode);
        this.trace.enter('retry_write');
        return;
      }
      this.waiting = null;
      clearTimeout(pending.timeout);
      if (message.error) {
        this.trace.failed(message.error, message.driverCode);
        pending.reject(Object.assign(Error(message.error), { code: message.error }));
      } else {
        this.trace.enter(null);
        if (pending.command === 'sync' && Number.isFinite(message.result?.syncedAt))
          this.trace.confirmed(message.result.syncedAt);
        pending.resolve(message.result);
      }
    });
    let workerError = false;
    const failed = (kind, detail) => {
      if (worker !== this.worker) return;
      if (kind === 'error') {
        workerError = true;
        const code = detail?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'DATABASE_WORKER_OUT_OF_MEMORY'
          : detail?.code === 'ERR_WORKER_INIT_FAILED' ? 'DATABASE_WORKER_INIT_FAILED' : 'DATABASE_WORKER_ERROR';
        this.workerFailure = { at: Date.now(), kind, code };
        this.trace.failed(code, driverErrorCode?.(detail));
        // Keep the useful category without logging driver messages, paths,
        // connection strings or stack traces that may contain credentials.
        console.error(`PostgreSQL worker: ${code}.`);
      } else if (!workerError) {
        if (!this.failed && !this.closing) this.trace.failed('DATABASE_WORKER_EXIT');
        this.workerFailure = {
          at: Date.now(), kind: 'exit', code: 'DATABASE_WORKER_EXIT',
          exitCode: Number.isInteger(detail) && detail >= 0 && detail <= 255 ? detail : null,
        };
      }
      this.failed = true;
      if (this.waiting) {
        clearTimeout(this.waiting.timeout);
        this.waiting.reject(
          Object.assign(Error("DATABASE_WORKER_FAILED"), { code: "DATABASE_WORKER_FAILED" }),
        );
        this.waiting = null;
      }
    };
    worker.on("error", error => failed('error', error));
    worker.on("exit", code => failed('exit', code));
    if(this.metricsEnabled)this.sendMetricsControl(true);
  }
  command(command, profileSnapshot = null) {
    if (this.waiting || this.failed)
      return Promise.reject(
        Object.assign(Error("DATABASE_WORKER_UNAVAILABLE"), { code: "DATABASE_WORKER_UNAVAILABLE" }),
      );
    return new Promise((resolve, reject) => {
      const id = ++this.serial;
      if (command === 'open') this.trace?.begin();
      this.trace?.enter(command === 'resume' || command === 'open' ? 'connect' : command === 'sync' ? 'write' : command);
      const timeout = setTimeout(() => {
        this.failed = true;
        this.waiting = null;
        void this.worker.terminate();
        const code = command === 'prepare' ? 'DATABASE_PREPARE_TIMEOUT' : 'DATABASE_SYNC_TIMEOUT';
        this.trace?.failed(code);
        reject(Object.assign(Error(code), { code }));
      // Cold snapshot reads include the complete database and checksum scan.
      // Allow throttled cold transfers to finish their full verification.
      // Keep ordinary writes bounded separately; no arena ACK waits on PostgreSQL.
      }, command === "open" || command === "resume" ? 1260000 : command === 'prepare' ? 120000 : 45000);
      this.waiting = { id, command, timeout, resolve, reject };
      this.worker.postMessage({ id, command, profileSnapshot });
    });
  }
  attach(profiles, chat) {
    this.profiles = profiles;
    this.chat = chat;
    this.timer = setInterval(
      () => this.flush().catch((error) => this.warn(error)),
      this.config.intervalMs,
    );
    this.timer.unref();
    void this.flush().catch((error) => this.warn(error));
  }
  warn(error) {
    const code = safeError(error);
    if (this.lastError !== code)
      console.error(`${'PostgreSQL'}: ${code}. Прогресс остаётся в локальном журнале.`);
    this.lastError = code;
  }
  flush(final = false) {
    if (this.running) return this.running;
    this.running = (async () => {
      this.trace?.begin();
      this.trace?.enter('local_checkpoint');
      // Read the same durable revision from pinned checkpoint + sealed WAL.
      // A regular PostgreSQL sync must not rewrite the whole world on disk first.
      // Only paths/revision cross the worker boundary; no live-world clone.
      if (!final) await this.chat?.writer?.checkpoint();
      const journal = this.profiles?.journal;
      const pinned = !final ? await journal.pinSnapshot() : null;
      // A successfully closed journal has folded every sealed segment into
      // its checkpoint. It stays immutable through shutdown and needs no lease.
      const checkpoint = final && journal?.closed
        ? { file: journal.file, revision: journal.revision, files: [] } : null;
      const source = pinned ? { file: pinned.file, revision: pinned.revision,
        ...(pinned.files ? { files: pinned.files } : {}) } : checkpoint;
      try {
      if (this.failed) {
        await this.worker.terminate();
        this.spawn();
        try {
          await this.command("resume", source);
        } catch (error) {
          // A worker that failed to read/acquire its source has no verified
          // manifest. The next flush must resume again, never send sync to it.
          this.failed = true;
          throw error;
        }
      }
      // Hashing the durable checkpoint happens before the network deadline.
      // Preparation never advances cloud health or acknowledges a saved revision.
      await this.command('prepare', source);
      const result = await this.command("sync", source);
      this.lastError = null;
      return result;
      } finally {
        // A timeout must stop the reader before unlinking its inputs.
        if (this.failed) await this.worker.terminate();
        if (pinned?.releaseAsync) await pinned.releaseAsync();
        else pinned?.release();
      }
    })().catch(error => {
      if (this.trace?.phase === 'local_checkpoint') this.trace.failed(safeError(error), driverErrorCode?.(error));
      throw error;
    }).finally(() => {
      this.running = null;
    });
    return this.running;
  }
  pause() {
    clearInterval(this.timer);
  }
  monitoring(){
    const health=require('./database-health').syncHealth(this.health,Date.now(),this.config.intervalMs);
    if(this.health?.connected&&!this.health?.syncedAt&&Date.now()-this.startedAt<Math.max(90000,this.config.intervalMs*3))health.state='starting';
    return {enabled:true,backend:'postgresql',health:this.failed?{...health,state:'error',lastError:'DATABASE_WORKER_FAILED'}:this.lastError?{...health,state:'error',lastError:this.lastError}:health,metrics:this.metrics||null,metricsError:this.metricsError||null,
      ...(this.trace?.incident || this.trace?.lastRecovery ? { recovery: this.trace.incident || this.trace.lastRecovery } : {}),
      ...(this.workerFailure?{lastWorkerFailure:this.workerFailure}:{})};
  }
  sendMetricsControl(enabled){
    try{this.worker.postMessage({type:'metrics-control',enabled});return true;}
    catch(_){this.metrics=null;this.metricsError='DATABASE_METRICS_UNAVAILABLE';return false;}
  }
  setMetrics(enabled){
    if(this.metricsEnabled===!!enabled)return true;
    if(!this.sendMetricsControl(!!enabled))return false;
    this.metricsEnabled=!!enabled;return true;
  }
  async close(final = true) {
    this.closing = true;
    this.pause();
    try {
      await this.running?.catch((error) => this.warn(error));
      if (final) {
        try { await this.flush(true); }
        catch (error) {
          if (safeError(error) !== 'PG_CONNECTION_FAILED') throw error;
          // A closed journal pins the same immutable final revision. The
          // database adapter reconciles a lost COMMIT acknowledgement by digest.
          await this.flush(true);
        }
      }
      await this.command("close");
    } catch (error) {
      this.warn(error);
    } finally {
      await this.worker.terminate();
    }
  }
}
module.exports = { DatabaseSync };
