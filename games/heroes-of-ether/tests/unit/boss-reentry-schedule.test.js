"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { trackReentries } = require("../../scripts/benchmarks/mixed-joker-clients.cjs");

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
