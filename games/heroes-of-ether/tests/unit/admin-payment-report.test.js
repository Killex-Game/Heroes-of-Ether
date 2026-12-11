"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { PaymentReport } = require("../../src/server/admin/payment-report");

test("Finance reports return empty revenue until a provider is connected", async () => {
  const at = Date.UTC(2026, 11, 11, 20, 59);
  const service = new PaymentReport(() => at);
  const report = await service.read({ from: at, to: at + 120000, offset: 180 });
  assert.equal(report.realPaymentsAvailable, false);
  assert.equal(report.summary.votes, 0);
  assert.equal(report.summary.netProfit, null);
  assert.deepEqual(report.entries, []);
  assert.deepEqual(report.series, [{day: "2026-12-11", votes: 0}, {day: "2026-12-12", votes: 0}]);
  for (const invalid of [{mode: "test"}, {category: "__proto__"}, {offset: 9999}, {q: "x".repeat(65)}, {from: at, to: at}]) {
    await assert.rejects(service.read(invalid), /Проверь/);
  }
});
