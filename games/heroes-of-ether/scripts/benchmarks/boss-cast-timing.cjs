"use strict";
const { createHistogram, performance } = require("node:perf_hooks");

// The benchmark owns one server process. Only commands admitted through a
// boss's activate method are measured. Keep no player IDs or request bodies.
function install(BossEvent, ArenaBoosterQueue, now = () => performance.now()) {
  const activate = BossEvent.prototype.activate, use = ArenaBoosterQueue.prototype.use;
  const histograms = new Map();
  let context;
  function record(mode, outcome, start, firstPreparation, attempts) {
    const key = mode + "." + outcome;
    let rows = histograms.get(key);
    if (!rows) {
      rows = {
        total: createHistogram(), wait: createHistogram(), afterFirstPrepare: createHistogram(),
        retried: 0, unprepared: 0,
      };
      histograms.set(key, rows);
    }
    const end = now();
    const micros = ms => Math.max(1, Math.round(ms * 1000));
    rows.total.record(micros(end - start));
    if (firstPreparation === undefined) rows.unprepared++;
    else {
      rows.wait.record(micros(firstPreparation - start));
      rows.afterFirstPrepare.record(micros(end - firstPreparation));
    }
    if (attempts > 1) rows.retried++;
  }
  BossEvent.prototype.activate = function (...args) {
    const previous = context;
    context = this;
    try { return activate.apply(this, args); }
    finally { context = previous; }
  };
  ArenaBoosterQueue.prototype.use = function (command) {
    if (!context || context.actions !== this) return use.call(this, command);
    const mode = context.rules.key, started = now();
    let firstPreparation, attempts = 0, completed = false;
    function complete(outcome) {
      if (completed) return;
      completed = true;
      record(mode, outcome, started, firstPreparation, attempts);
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
        retried: row.retried, unprepared: row.unprepared,
      }]));
    },
    reset() {
      for (const row of histograms.values()) {
        row.total.reset(); row.wait.reset(); row.afterFirstPrepare.reset();
        row.retried = row.unprepared = 0;
      }
    },
    close() {
      BossEvent.prototype.activate = activate;
      ArenaBoosterQueue.prototype.use = use;
    },
  };
}
module.exports = { install };
