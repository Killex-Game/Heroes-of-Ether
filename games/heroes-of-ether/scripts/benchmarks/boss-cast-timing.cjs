"use strict";
const { createHistogram, performance } = require("node:perf_hooks");

// The benchmark owns one server process. Only commands admitted through a
// boss's activate method are measured. Keep no player IDs or request bodies.
function install(BossEvent, ArenaBoosterQueue, now = () => performance.now(), { queueCauses = false } = {}) {
  const activate = BossEvent.prototype.activate, use = ArenaBoosterQueue.prototype.use;
  const waitCauses = queueCauses ? require("./boss-queue-wait.cjs") : null;
  const causeProbe = waitCauses?.install(ArenaBoosterQueue.prototype, now);
  const takeBatch = ArenaBoosterQueue.prototype.takeBatch;
  const firstSelections = new WeakMap();
  const histograms = new Map();
  let context;
  function record(mode, outcome, start, selection, firstPreparation, attempts, causes) {
    const key = mode + "." + outcome;
    let rows = histograms.get(key);
    if (!rows) {
      rows = {
        total: createHistogram(), wait: createHistogram(), afterFirstPrepare: createHistogram(),
        beforeSelection: createHistogram(), selectionToPrepare: createHistogram(),
        retried: 0, unprepared: 0,
        causes: waitCauses?.empty(),
      };
      histograms.set(key, rows);
    }
    const end = now();
    const micros = ms => Math.max(1, Math.round(ms * 1000));
    rows.total.record(micros(end - start));
    if (selection !== undefined) {
      rows.beforeSelection.record(micros(selection - start));
      if (firstPreparation !== undefined) rows.selectionToPrepare.record(micros(firstPreparation - selection));
    }
    if (firstPreparation === undefined) rows.unprepared++;
    else {
      rows.wait.record(micros(firstPreparation - start));
      rows.afterFirstPrepare.record(micros(end - firstPreparation));
    }
    if (attempts > 1) rows.retried++;
    waitCauses?.add(rows.causes, causes);
  }
  BossEvent.prototype.activate = function (...args) {
    const previous = context;
    context = this;
    try { return activate.apply(this, args); }
    finally { context = previous; }
  };
  ArenaBoosterQueue.prototype.takeBatch = function (...args) {
    const batch = takeBatch.apply(this, args);
    let selectedAt;
    for (const command of batch) {
      const state = firstSelections.get(command);
      if (state && state.at === undefined) {
        selectedAt ??= now();
        state.at = selectedAt;
      }
    }
    return batch;
  };
  ArenaBoosterQueue.prototype.use = function (command) {
    if (!context || context.actions !== this) return use.call(this, command);
    const mode = context.rules.key, started = now();
    const causes = causeProbe?.admit(this, command, started);
    const selection = {};
    firstSelections.set(command, selection);
    let firstPreparation, attempts = 0, completed = false;
    function complete(outcome) {
      if (completed) return;
      completed = true;
      firstSelections.delete(command);
      record(mode, outcome, started, selection.at, firstPreparation, attempts, causes);
    }
    const prepare = command.prepare, fail = command.fail;
    command.prepare = function (...args) {
      firstPreparation ??= now();
      attempts++;
      const prepared = prepare.apply(this, args);
      const finish = prepared.finish;
      prepared.finish = function (...finishArgs) {
        const result = finish.apply(this, finishArgs);
        complete("finished");
        return result;
      };
      return prepared;
    };
    command.fail = function (...args) {
      try { return fail.apply(this, args); }
      finally { complete("failed"); }
    };
    return use.call(this, command);
  };
  function summary(hist) {
    return { count: hist.count, p50Ms: hist.count ? hist.percentile(50) / 1000 : null,
      p95Ms: hist.count ? hist.percentile(95) / 1000 : null, maxMs: hist.count ? hist.max / 1000 : null };
  }
  return {
    sample() {
      return Object.fromEntries([...histograms].map(([key, row]) => [key, {
        total: summary(row.total), wait: summary(row.wait), afterFirstPrepare: summary(row.afterFirstPrepare),
        beforeSelection: summary(row.beforeSelection), selectionToPrepare: summary(row.selectionToPrepare),
        retried: row.retried, unprepared: row.unprepared,
        ...(row.causes && {selectionCauses: structuredClone(row.causes)}),
      }]));
    },
    reset() {
      for (const row of histograms.values()) {
        row.total.reset(); row.wait.reset(); row.afterFirstPrepare.reset();
        row.beforeSelection.reset(); row.selectionToPrepare.reset();
        row.retried = row.unprepared = 0;
        if (row.causes) row.causes = waitCauses.empty();
      }
    },
    close() {
      BossEvent.prototype.activate = activate;
      ArenaBoosterQueue.prototype.use = use;
      ArenaBoosterQueue.prototype.takeBatch = takeBatch;
      causeProbe?.close();
    },
  };
}
module.exports = { install };
