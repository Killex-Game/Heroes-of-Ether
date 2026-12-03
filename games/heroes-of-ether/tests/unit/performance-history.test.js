"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { PerformanceHistory } = require("../../src/server/admin/performance-history");
const params = value => new URLSearchParams(value);

test("overview accepts known periods and restricts the size and contents of the owner's response", async () => {
  const at = 1764658800;
  const requests = [];
  const history = new PerformanceHistory({now: () => at * 1000, query: async (endpoint, input, signal) => {
    requests.push([endpoint, input]);
    assert.ok(signal instanceof AbortSignal);
    return endpoint.endsWith("query_range") ? {
      resultType:"matrix", result:[
        {metric:{panel:"tick",instance:"hidden"},values:[[at-3601,"1"],[at-15,"1.2"],[at,"NaN"]]},
        {metric:{panel:"secret"},values:[[at,"222"]]},
      ],
    } : {resultType:"vector", result:[{metric:{panel:"scraping"},value:[at,"1"]}]};
  }});
  const [first, second] = await Promise.all([history.get(params("range=1h")), history.get(params(""))]);
  assert.equal(requests.length, 2);
  assert.equal(second, first);
  assert.deepEqual(first.series, {tick:[[at-15,1.2]]});
  assert.deepEqual(first.status, {scraping:1});
  assert.equal(requests[0][1].end-requests[0][1].start,3600);
  assert.doesNotMatch(JSON.stringify(first), /hidden|secret/);
  for (const invalid of ["range=1w","range=6h&query=one","range=6h&range=14d","view=custom","view=server&view=joker"])
    await assert.rejects(history.get(params(invalid)), {status:400});
  for (const range of ["6h","24h","7d","14d"])
    assert.ok((await history.get(params("range="+range))).step >= 60);
  for (const view of ["joker","ordinary","lobby"]) {
    const index = requests.length;
    await history.get(params("view=" + view));
    assert.ok(requests[index][1].query.includes('arena="' + view + '"'));
    assert.match(requests[index][1].query,/histogram_quantile\(0\.95/);
    assert.ok(requests[index][1].query.includes('action="chat"'));
    assert.equal(requests[index][1].query.includes("killex_chat_deliveries_total"), view !== "lobby");
  }
});

test("dashboard retrieves new samples after cache expiry and surfaces a real gap on source failure", async () => {
  let at = Date.now(), failed = false, count = 0;
  const history = new PerformanceHistory({now:() => at, query:async endpoint => {
    count++;
    if (failed) throw Error("upstream internal error");
    return {resultType:endpoint.endsWith("query_range")?"matrix":"vector",result:[]};
  }});
  assert.deepEqual((await history.get(params(""))).series,{});
  at+=15000;
  failed=true;
  await assert.rejects(history.get(params("")), error => error.status===503 && !error.message.includes("internal"));
  failed=false;
  assert.deepEqual((await history.get(params(""))).status,{});
  assert.equal(count,6);
});
