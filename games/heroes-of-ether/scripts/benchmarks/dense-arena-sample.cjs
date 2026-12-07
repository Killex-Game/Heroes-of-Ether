"use strict";
const { performance, createHistogram } = require("node:perf_hooks");

function position(slot) {
  return { x: 1100 + (slot % 7) * 145, y: 850 + Math.floor(slot / 7) * 145 };
}

function distribution(histogram, divisor = 1) {
  if (!histogram.count) return { count: 0 };
  return { count: histogram.count, mean: histogram.mean / divisor,
    p95: histogram.percentile(95) / divisor, max: histogram.max / divisor };
}

// Only the benchmark server calls install. Each measurement owns its callbacks,
// including sends completed after the next phase starts.
function install(arenas) {
  const { ArenaStateStream } = require("../../src/server/arena/state-stream");
  const WebSocket = require("ws");
  let active, inFlush = 0;
  const flush = ArenaStateStream.prototype.flush;
  ArenaStateStream.prototype.flush = function (...args) {
    const sample = active, start = performance.now();
    inFlush++;
    try { return flush.apply(this, args); }
    finally {
      if (--inFlush === 0 && sample) sample.flushMs += performance.now() - start;
    }
  };
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data, options, callback) {
    const sample = active;
    if (!inFlush || !sample || typeof callback !== "function")
      return send.apply(this, arguments);
    const start = performance.now();
    sample.bytes.record(Math.max(1, Buffer.byteLength(data)));
    try {
      return send.call(this, data, options, function (...args) {
        if (!args[0]) sample.sendUs.record(Math.max(1, Math.round((performance.now() - start) * 1000)));
        else sample.sendErrors++;
        return callback.apply(this, args);
      });
    } finally { sample.enqueueMs += performance.now() - start; }
  };
  for (const arena of arenas) {
    const step = arena.step;
    arena.step = function (...args) {
      const value = step.apply(this, args);
      if (active) {
        let parts = 0;
        for (const player of this.players.values())
          if (!player.dead && !player.isRemnant) parts += this.bodies(player).length;
        active.steps++;
        active.parts += parts;
        active.maxParts = Math.max(active.maxParts, parts);
        active.shots += this.combat.shots.length;
        active.maxShots = Math.max(active.maxShots, this.combat.shots.length);
      }
      return value;
    };
  }
  return {
    start() {
      active = { steps: 0, parts: 0, maxParts: 0, shots: 0, maxShots: 0, bytes: createHistogram(),
        sendUs: createHistogram(), sendErrors: 0, flushMs: 0, enqueueMs: 0 };
    },
    stop() {
      const s = active;
      active = null;
      return { roomSteps: s.steps, meanParts: s.parts / s.steps, maxParts: s.maxParts,
        meanProjectiles: s.shots / s.steps, maxProjectiles: s.maxShots,
        frameBytes: distribution(s.bytes), socketWriteMs: distribution(s.sendUs, 1000),
        streamPrepareMs: s.flushMs - s.enqueueMs, enqueueMs: s.enqueueMs,
        outstandingWrites: s.bytes.count - s.sendUs.count - s.sendErrors, sendErrors: s.sendErrors };
    },
  };
}

// Run separately from timing. Precise V8 counters affect JIT optimisation.
async function countContacts() {
  const { Session } = require("node:inspector/promises");
  const session = new Session();
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
  return async () => {
    try {
      const { result } = await session.post("Profiler.takePreciseCoverage");
      function count(file, name) {
        const script = result.find(s => s.url.endsWith("/arena/" + file));
        // V8 omits loaded scripts with no executed function in this window.
        if (!script) {
          if (!require.cache[require.resolve("../../src/server/arena/" + file)])
            throw Error("Missing measured script " + file);
          return 0;
        }
        return script.functions.filter(f => f.functionName === name)
          .reduce((n, f) => n + f.ranges[0].count, 0);
      }
      return { absorptionEligibility: count("arena-simulation.js", "canAbsorb"),
        projectileIntersections: count("projectile-combat.js", "intersection") };
    } finally {
      await session.post("Profiler.stopPreciseCoverage");
      session.disconnect();
    }
  };
}

module.exports = { position, install, countContacts };
