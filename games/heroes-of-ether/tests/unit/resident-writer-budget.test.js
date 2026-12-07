"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {RoomProgressSink} = require("../../scripts/benchmarks/resident-room-processes/progress-sink.cjs");
test("resident writer preserves its default and permits only bounded compute slices", () => {
  assert.equal(new RoomProgressSink({}).syncBudgetMs,8);
  assert.equal(new RoomProgressSink({}, {syncBudgetMs:16}).syncBudgetMs,16);
  for (const syncBudgetMs of [0,3,25,1000,8.5,NaN]) {
    assert.throws(()=>new RoomProgressSink({}, {syncBudgetMs}),/compute budget/);
  }
});

test("an idle writer does not report fabricated queue or durability samples", () => {
  const sink = new RoomProgressSink({});
  assert.deepEqual(sink.timingReport(), {
    calendarRefreshMs: { n: 0, p50: 0, p95: 0, max: 0 },
    preparationMs: { n: 0, p50: 0, p95: 0, max: 0 },
    publicationMs: { n: 0, p50: 0, p95: 0, max: 0 }, publishConflicts: 0,
  });
});
