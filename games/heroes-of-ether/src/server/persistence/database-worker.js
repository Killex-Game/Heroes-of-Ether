"use strict";
const path = require("node:path");
const { parentPort, workerData } = require("node:worker_threads");
const {readLocal}=require('./state-snapshot');
const { safeError, driverErrorCode } = require('./postgresql-config');
const { atomicSnapshot } = require("../profiles/profile-journal");
const dataDir = path.join(workerData.root, "data");
const State = require('./postgresql-state').PostgreSQLState;
const state = new State(workerData.config);
const contention = new (require('./postgresql-contention').DatabaseContention)(workerData.config);
const {PinnedWorldReader} = require('./pinned-world-reader');
const {SnapshotBuilder} = require('./snapshot-builder');
let pinnedReader = new PinnedWorldReader();
let builder = new SnapshotBuilder({immutableSource:pinnedReader});
const checkpoints = new (require('./checkpoint-cache').CheckpointCache)(dataDir,
  (directory,journal,snapshot)=>readLocal(directory,journal,snapshot,(world,auxiliary)=>builder.pack(world,auxiliary),pin=>pinnedReader.read(pin)));
let status = { mode:'postgresql-with-local-journal',backend:'postgresql', connected: false };
let metricTimer=null;
// Optional graph telemetry must not turn a successful database command into
// a failed persistence reply or an unhandled worker rejection.
let metricsError=null;
let prepared = null;
function telemetry(){
  try{
    const metrics=state.metrics();
    return {metrics:metrics ? {...metrics,contention:contention.snapshot()} : null,metricsError};
  }
  catch(_){metricsError='DATABASE_METRICS_UNAVAILABLE';return {metrics:null,metricsError};}
}
function report(values) {
  status = { ...status, ...values, checkedAt: Date.now() };
  atomicSnapshot(path.join(dataDir, 'postgresql-status.json'), status);
}
// Phase diagnostics never acknowledge a cloud revision or refresh syncedAt.
state.onProgress = values => report(values);
// Commands are serial and coalesced by the parent. No per-player work queue.
parentPort.on("message", async ({ id, command, type, enabled, profileSnapshot }) => {
  if(type==='metrics-control'){
    clearInterval(metricTimer);metricTimer=null;
    try{
      state.metrics.enable(enabled);metricsError=null;
      if(enabled){
        contention.sample();
        metricTimer=setInterval(()=>{contention.sample();parentPort.postMessage({type:'metrics',...telemetry()});},5000);
        metricTimer.unref();
      }else contention.stop();
    }catch(_){metricsError='DATABASE_METRICS_UNAVAILABLE';}
    parentPort.postMessage({type:'metrics',...telemetry()});return;
  }
  try {
    let result;
    const phase = name => parentPort.postMessage({ type: 'database-phase', id, phase: name });
    if (command === "open" || command === "resume") {
      await state.client.connect();
      result = await state.acquire(() => command === "resume" && profileSnapshot
        ? checkpoints.snapshot(profileSnapshot)
        : readLocal(dataDir, command === "open", profileSnapshot,
            (world,auxiliary)=>builder.pack(world,auxiliary),pin=>pinnedReader.read(pin)).snapshot, phase);
      report({ ...result, connected: true, lastError: null });
    } else if (command === 'prepare') {
      if (!profileSnapshot && pinnedReader.previous) {
        // The journal has closed. Its incrementally replayed world and encoded
        // records can be released before reading the final checkpoint in full.
        pinnedReader = new PinnedWorldReader();
        builder = new SnapshotBuilder({immutableSource:pinnedReader});
        checkpoints.key = null;
        checkpoints.value = null;
      }
      const started = Date.now(), previousSnapshot = checkpoints.value, previousRead = pinnedReader.stats;
      const snapshot = checkpoints.snapshot(profileSnapshot);
      const pinnedRead = snapshot === previousSnapshot ? { cacheHit: true, readFiles: 0, replayed: 0 }
        : profileSnapshot && pinnedReader.stats !== previousRead ? { cacheHit: false, ...pinnedReader.stats } : null;
      state.prepare(snapshot);
      prepared = { snapshot, source: JSON.stringify(profileSnapshot), elapsedMs: Date.now() - started, pinnedRead };
      result = { prepared: true, revision: snapshot.revision, prepareMs: prepared.elapsedMs, pinnedRead };
    } else if (command === "sync") {
      const started = Date.now(), ready = prepared?.source === JSON.stringify(profileSnapshot) ? prepared : null;
      prepared = null;
      const snapshot = ready ? ready.snapshot : checkpoints.snapshot(profileSnapshot);
      state.onRetry = error => parentPort.postMessage({ type: 'database-retry', id,
        error: safeError(error), driverCode: driverErrorCode(error) });
      try { result = await state.sync(snapshot); }
      finally { state.onRetry = null; }
      // PostgreSQL only needs acknowledged document hashes for the next delta.
      // The unchanged immutable checkpoint can reuse that compact index too.
      if (checkpoints.value === snapshot) checkpoints.value = state.previous;
      result = { ...result, prepareMs: ready?.elapsedMs ?? null, writeMs: Date.now() - started,
        pinnedRead: ready?.pinnedRead ?? null };
      report({ ...result, connected: true, lastError: null });
    } else if (command === "close") {
      clearInterval(metricTimer);contention.stop();
      await state.close();
      report({ connected: false, stopped: true });
    } else throw Object.assign(Error("Unknown command"), { code: "DATABASE_COMMAND" });
    parentPort.postMessage({ id, result, health:status, ...telemetry() });
  } catch (error) {
    prepared = null;
    const code = safeError(error);
    try {
      report({ connected: false, lastError: code });
    } catch (_) {
      /* Original failure retained. */
    }
    parentPort.postMessage({ id, error: code, driverCode: driverErrorCode?.(error), health:status, ...telemetry() });
  }
});
