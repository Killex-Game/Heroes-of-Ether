"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { trackReentries, trackBossFramePhases } = require("../../scripts/benchmarks/mixed-joker-clients.cjs");

for (const mode of ["serial", "independent"]) {
  test("boss reentry scheduling and complete drain - " + mode, async () => {
    const calls = [], errors = [];
    const scheduler = trackReentries(mode, error => errors.push(error));
    const first = Promise.withResolvers();
    scheduler.start(async () => {
      calls.push("start first");
      await first.promise;
      calls.push("finish first");
      scheduler.start(() => calls.push("nested"));
    });
    const error = Error("reward unavailable");
    scheduler.start(() => { calls.push("second"); throw error; });
    let drained = false;
    const drain = scheduler.drain().then(() => { drained = true; });
    await nextTurn();
    assert.deepEqual(calls, mode === "serial" ? ["start first"] : ["start first", "second"]);
    assert.equal(drained, false);
    first.resolve();
    await drain;
    assert.deepEqual(errors, [error]);
    assert.deepEqual(calls, mode === "serial"
      ? ["start first", "finish first", "second", "nested"]
      : ["start first", "second", "finish first", "nested"]);
    await scheduler.drain();
  });
}

test("boss cadence counts stalls during play and excludes the closed room from phase time", () => {
  const clock = trackBossFramePhases();
  clock.reset(0);
  clock.frame(true, 10);
  clock.frame(false, 110);
  clock.frame(false, 160);
  assert.deepEqual(clock.sample(310), {
    forming:{frames:1, elapsedMs:100, hz:10}, fight:{frames:2, elapsedMs:200, hz:10},
  });
  clock.reset(310);
  assert.deepEqual(clock.sample(510).fight, {frames:0, elapsedMs:200, hz:0});
  clock.stop(560);
  clock.stop(600);
  clock.frame(true, 1560);
  assert.deepEqual(clock.sample(1660), {
    fight:{frames:0, elapsedMs:250, hz:0}, forming:{frames:1, elapsedMs:100, hz:10},
  });
  clock.stop(1660);
  clock.reset(1700);
  assert.deepEqual(clock.sample(2000).fight, {frames:0, elapsedMs:0, hz:null});
});
