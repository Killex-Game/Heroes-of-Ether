"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install } = require("../../scripts/benchmarks/boss-cast-timing.cjs");

test("boss timing attributes a retried command to its mode and completion interval", t => {
  class Queue { use(command) { return command; } }
  class Event {
    constructor(key, queue) { this.rules = { key }; this.actions = queue; }
    activate(command) { return this.actions.use(command); }
  }
  const queue = new Queue(), joker = new Event("joker", queue), winter = new Event("winter", queue);
  const prototypeUse = Queue.prototype.use, prototypeActivate = Event.prototype.activate;
  let time = 0, finished = 0, failed = 0;
  const timing = install(Event, Queue, () => time);
  t.after(() => timing.close());
  const makeCommand = () => ({
    prepare: () => ({ valid: () => true, finish() { finished++; return "done"; } }),
    fail() { failed++; },
  });
  const pending = joker.activate(makeCommand());
  time = 10;
  pending.prepare();
  timing.reset();
  time = 40;
  const retry = pending.prepare();
  assert.equal(retry.valid(), true);
  assert.equal(retry.finish(), "done");
  const denied = winter.activate(makeCommand());
  denied.fail();
  queue.use(makeCommand()).prepare().finish();
  const result = timing.sample();
  assert.deepEqual(Object.keys(result).sort(), ["joker.finished", "winter.failed"]);
  const ok = result["joker.finished"], refusal = result["winter.failed"];
  assert.equal(ok.total.count, 1);
  assert.equal(ok.retried, 1);
  for (const [hist, expected] of [[ok.total, 40], [ok.wait, 10], [ok.afterFirstPrepare, 30]])
    assert.ok(Math.abs(hist.p95Ms - expected) < 0.1);
  assert.equal(refusal.unprepared, 1);
  assert.equal(refusal.wait.p95Ms, null);
  assert.equal(finished, 2);
  assert.equal(failed, 1);
  timing.reset();
  assert.equal(timing.sample()["joker.finished"].total.count, 0);
  timing.close();
  assert.equal(Queue.prototype.use, prototypeUse);
  assert.equal(Event.prototype.activate, prototypeActivate);
});
