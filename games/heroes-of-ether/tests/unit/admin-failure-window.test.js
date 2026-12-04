"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { AdminSecurity } = require("../../src/server/admin/admin-security");

test("проверка входа расходует память только на ошибки и сохраняет действующий лимит до границы окна", () => {
  let time = 0;
  const security = new AdminSecurity({ now: () => time });
  security.checkLimit("first");
  assert.equal(security.failures.size, 0);
  security.failed("first");
  time = 5;
  security.failed("second");
  time = 10;
  security.failed("first");
  const limited = error => error.status === 429;
  time = 0;
  assert.throws(() => security.checkLimit("first", 2), limited);
  time = 900000;
  security.checkLimit("first", 2);
  assert.throws(() => security.checkLimit("first", 1), limited);
  time += 5;
  security.checkLimit("second", 1);
  assert.deepEqual([...security.failures.keys()], ["first"]);
  time += 5;
  security.checkLimit("first", 1);
  assert.equal(security.failures.size, 0);
});

test("заполненная таблица сохраняет действующие записи и освобождается по сроку", () => {
  let time = 0;
  const security = new AdminSecurity({ now: () => time });
  for (let i=0; i<4096; i++) security.failed("case-" + i);
  const limited = error => error.status === 429;
  assert.throws(() => security.checkLimit("fresh"), limited);
  assert.throws(() => security.checkLimit("case-0", 1), limited);
  time = 1;
  security.failed("pending");
  assert.equal(security.failures.size, 4096);
  time = 900000;
  assert.throws(() => security.checkLimit("pending"), limited);
  time++;
  security.checkLimit("pending");
  assert.equal(security.failures.size, 0);
});
