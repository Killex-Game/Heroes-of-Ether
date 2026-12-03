"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { GcPauses, GC_BUCKET_SECONDS } = require("../../src/server/runtime/gc-pauses");

test("GC duration buckets include their upper bound and retain independent snapshots", () => {
  const pauses = new GcPauses();
  const initial = pauses.snapshot();
  for (const ms of [1, 50, 1001, -1, Infinity, NaN]) pauses.record(ms);
  const next = pauses.snapshot();
  assert.equal(initial.count, 0);
  assert.equal(initial.buckets.length, GC_BUCKET_SECONDS.length + 1);
  assert.deepEqual(next.buckets, [1,1,1,1,2,2,2,2,2,3]);
  assert.equal(next.count, 3);
  assert.equal(next.maxSeconds, 1.001);
  assert.ok(Math.abs(next.sumSeconds - 1.052) < 1e-12);
  pauses.start();
  pauses.start();
  pauses.close();
  pauses.close();
});
