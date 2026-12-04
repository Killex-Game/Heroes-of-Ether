"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install } = require("../../scripts/benchmarks/boss-cast-timing.cjs");
const { ArenaBoosterQueue } = require("../../src/server/profiles/arena-booster-queue");
const waitProbe = require("../../scripts/benchmarks/boss-queue-wait.cjs");

test("boss timing attributes a retried command to its mode and completion interval", t => {
  class Queue {
    use(command) { return command; }
    takeBatch(commands) { return commands; }
  }
  class Event {
    constructor(key, queue) { this.rules = { key }; this.actions = queue; }
    activate(command) { return this.actions.use(command); }
  }
  const queue = new Queue(), joker = new Event("joker", queue), winter = new Event("winter", queue);
  const prototypeUse = Queue.prototype.use, prototypeActivate = Event.prototype.activate, prototypeTake = Queue.prototype.takeBatch;
  let time = 0, finished = 0, failed = 0;
  const timing = install(Event, Queue, () => time);
  t.after(() => timing.close());
  const makeCommand = () => ({
    prepare: () => ({ valid: () => true, finish() { finished++; return "done"; } }),
    fail() { failed++; },
  });
  const pending = joker.activate(makeCommand());
  time = 7;
  const batch = [queue.use(makeCommand()), pending];
  assert.equal(queue.takeBatch(batch), batch);
  time = 10;
  pending.prepare();
  timing.reset();
  time = 40;
  queue.takeBatch([pending]);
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
  for (const [hist, expected] of [[ok.total, 40], [ok.wait, 10], [ok.afterFirstPrepare, 30], [ok.beforeSelection, 7], [ok.selectionToPrepare, 3]])
    assert.ok(Math.abs(hist.p95Ms - expected) < 0.1);
  assert.equal(refusal.unprepared, 1);
  assert.equal(refusal.wait.p95Ms, null);
  assert.equal(refusal.beforeSelection.count, 0);
  assert.equal(refusal.selectionToPrepare.count, 0);
  assert.equal(finished, 2);
  assert.equal(failed, 1);
  timing.reset();
  assert.equal(timing.sample()["joker.finished"].total.count, 0);
  assert.equal(timing.sample()["joker.finished"].beforeSelection.count, 0);
  assert.equal(timing.sample()["joker.finished"].selectionToPrepare.count, 0);
  timing.close();
  assert.equal(Queue.prototype.use, prototypeUse);
  assert.equal(Queue.prototype.takeBatch, prototypeTake);
  assert.equal(Event.prototype.activate, prototypeActivate);
});

test("boss wait divides missed selections by dependency, capacity and gift policy", async t => {
  class Queue extends ArenaBoosterQueue {
    async commit(work) { return work(); }
  }
  const queue = new Queue({}, {maxBatchSize: 2});
  let time = 0, release;
  const probe = waitProbe.install(Queue.prototype, () => time);
  t.after(() => probe.close());
  const pending = queue.commit(() => queue.commit(() => new Promise(resolve => { release = resolve; })));
  time = 3;
  const conflict = {owner:"a"}, tail = {owner:"c"};
  const one = probe.admit(queue, conflict, time), two = probe.admit(queue, tail, time);
  queue.waiting.push({owner:"other",target:"a"}, conflict, {owner:"b"}, tail);
  time = 9;
  release();
  await pending;
  time = 14;
  assert.deepEqual(queue.takeBatch().map(c=>c.owner), ["other","b"]);
  time = 21;
  assert.deepEqual(queue.takeBatch(), [conflict, tail]);
  assert.deepEqual(one.ms, {arrival:11, conflict:7, full:0, policy:0, previousCommit:6});
  assert.deepEqual(two.ms, {arrival:11, conflict:0, full:7, policy:0, previousCommit:6});
  time = 30;
  const later = {owner:"d"}, three = probe.admit(queue, later, time);
  queue.waiting.push({gift:true,owner:"e"}, later);
  time = 39;
  assert.equal(queue.takeBatch().length, 1);
  time = 50;
  assert.deepEqual(queue.takeBatch(), [later]);
  const totals = waitProbe.empty();
  for (const state of [one,two,three]) waitProbe.add(totals, state);
  assert.deepEqual(totals, {selected:3, ms:{arrival:31,conflict:7,full:7,policy:11,previousCommit:12},skips:{conflict:1,full:1,policy:1}});
});
