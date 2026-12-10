"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { summarize, combine, noteClose } = require("../../scripts/benchmarks/frame-freshness.cjs");
const peer = (readyState, last) => ({ ws: { readyState }, last });

test("freshness includes admitted peers who never received a frame or disconnected", () => {
  const all = [peer(1,1850),peer(1,1849),peer(1,null),peer(3,1975),peer(3,null),peer(1,999)];
  const result = summarize(all, 2000, 1000);
  assert.deepEqual(result, { admitted: 6, open: 4, fresh: 1, stale: 1,
    disconnected: 2, neverReceived: 3, unservedOpen: 2, maxAgeMs: 150, oldestSilenceMs: 1000, firstCloseMs: null, closes: {} });
  assert.equal(result.fresh + result.stale + result.unservedOpen + result.disconnected, result.admitted);
  assert.deepEqual(combine([summarize(all.slice(0, 3), 2000, 1000),
    summarize(all.slice(3), 2000, 1000)]), result);
});

test("phase reset neither admits a frame from preflight nor silently averages room percentages", () => {
  const a = summarize([peer(1,2010),peer(1,2100),peer(3,2100)], 2100, 2000);
  const b = summarize([peer(1,1999)], 2100, 2000);
  assert.equal(combine([a,b]).fresh, 2);
  assert.equal(combine([a,b]).admitted, 4);
  assert.equal(combine([a,b]).unservedOpen, 1);
  assert.throws(() => combine([a, summarize([], 2100, 2000, 200)]), /Inconsistent/);
});


test("closure time is phase-relative and excludes older or unobserved close events", () => {
  const a = peer(3,1050), b = peer(3,null), c = peer(3,970), d = peer(3,null);
  for (const [p, code, at] of [[a,1008,1080],[b,4005,1060],[c,1006,990],[d,1006,1110]])
    noteClose(p, code, at);
  const aResult = summarize([a,c],1100,1000), bResult = summarize([b,d],1100,1000);
  const full = combine([aResult, bResult]);
  assert.equal(full.disconnected,4);
  assert.equal(full.firstCloseMs,60);
  assert.deepEqual(full.closes,{policy:1,other:1});
  assert.deepEqual(aResult.closes,{policy:1});
});
