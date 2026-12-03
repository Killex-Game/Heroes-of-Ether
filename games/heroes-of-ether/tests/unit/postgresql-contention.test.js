"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseContention } = require("../../src/server/persistence/postgresql-contention");

test("independent lock sampling is bounded, expires and never publishes a closed pool's data", async () => {
  let now = 1000, finish, queries = 0, ended = 0;
  const pool = { query: async () => {queries++; return new Promise(resolve => {finish = resolve;});},
    end: async () => {ended++;} };
  const sample = new DatabaseContention({}, () => pool, () => now);
  const row = { rows: [{waiters:"2", oldest:"0.35", deadlocks:"3"}] };
  const pending = sample.sample();
  assert.equal(sample.sample(), pending);
  finish(row); await pending;
  assert.deepEqual(sample.snapshot(), {sampledAt:1000, waiters:2, oldestWaitSeconds:.35, deadlocks:3});
  now += 59000; await sample.sample(); assert.equal(queries,1);
  now += 32000; assert.equal(sample.snapshot(),null);
  const last = sample.sample(); sample.stop(); finish(row); await last;
  assert.equal(queries,2); assert.equal(ended,1); assert.equal(sample.snapshot(),null);
});

test("a diagnostic connection failure does not reject the persistence worker's telemetry", async () => {
  const noConnection = new DatabaseContention({}, () => {throw Error("unavailable");});
  await noConnection.sample(); assert.equal(noConnection.snapshot(),null);
  const failed = new DatabaseContention({}, () => ({query: async () => {throw Error("timeout");}}));
  await failed.sample(); assert.equal(failed.snapshot(),null);
});
