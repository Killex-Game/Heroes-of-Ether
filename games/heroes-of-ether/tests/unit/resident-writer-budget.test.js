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

test("worker queue waiting is sampled only for the consumed prefix", async () => {
  const store = { data:{roomProgress:{room:{epoch:"e",sequence:0}}} };
  let reply;
  store.arenaPreparer = {prepare:async()=>reply};
  const sink = new RoomProgressSink(store);
  sink.queue = [1,2].map(sequence => ({
    queuedAt:performance.now(), hash:"hash-" + sequence,
    batch:{roomId:"room",epoch:"e",sequence,at:1,progress:[]},
  }));
  // A speculative conflict consumes no queue entries.
  reply = null;
  assert.equal(await sink.prepareInWorker(),null);
  assert.deepEqual(sink.queueWaitMs,[]);
  // A calculation bound returns only a valid prefix.
  reply = {snapshot:store.data,changes:[[]]};
  const result = await sink.prepareInWorker();
  assert.equal(result.selected.length,1);
  assert.equal(sink.queueWaitMs.length,1);
  assert.equal(sink.queue[0].calculationStarted,true);
  assert.equal(sink.queue[1].calculationStarted,undefined);
});
