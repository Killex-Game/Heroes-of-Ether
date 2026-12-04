/* Модульные проверки игровых правил. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { RequestLimits, PUBLIC_LIMIT_ENTRIES } = require("../../src/server/http/request-rate-limits");

test("Бюджеты запросов независимы; время восстанавливает токены, откат часов не даёт лишних", () => {
  let time = 0;
  const limiter = new RequestLimits({
    now: () => time,
    limits: { read: { capacity: 2, perSecond: 1 }, write: { capacity: 1, perSecond: 0.5 } },
  });
  assert.ok(limiter.take("a", "read").allowed);
  assert.ok(limiter.take("a", "read").allowed);
  assert.deepEqual(limiter.take("a", "read"), { allowed: false, retryAfter: 1 });
  assert.ok(limiter.take("a", "write").allowed);
  assert.deepEqual(limiter.take("a", "write"), { allowed: false, retryAfter: 2 });
  assert.ok(limiter.take("b", "read").allowed);
  time = 1000;
  assert.ok(limiter.take("a", "read").allowed);
  time = 0;
  assert.equal(limiter.take("a", "read").allowed, false);
  time = 1000;
  assert.equal(limiter.take("a", "read").allowed, false);
  time = 2000;
  assert.ok(limiter.take("a", "read").allowed);
});

test("Таблица адресов ограничена; наплыв новых адресов не сбрасывает активные ограничения", () => {
  let time = 0;
  const limiter = new RequestLimits({
    now: () => time,
    maxAddresses: 2,
    idleMs: 1000,
    limits: { read: { capacity: 1, perSecond: 1 } },
  });
  limiter.take("a", "read");
  limiter.take("b", "read");
  for (let i = 0; i < 10000; i++) assert.equal(limiter.take(`new-${i}`, "read").allowed, false);
  assert.equal(limiter.addresses.size, 2);
  assert.equal(limiter.take("a", "read").allowed, false);
  time = 1000;
  assert.ok(limiter.take("c", "read").allowed);
  assert.equal(limiter.addresses.size, 1);
});

test("Срок хранения не короче полного восстановления самого медленного бюджета", () => {
  let time = 0;
  const limiter = new RequestLimits({
    now: () => time,
    idleMs: 10,
    limits: { read: { capacity: 2, perSecond: 0.1 } },
  });
  limiter.take("a", "read");
  limiter.take("a", "read");
  time = 100;
  assert.equal(limiter.take("a", "read").allowed, false);
  assert.throws(() => limiter.take("a", "unknown"), RangeError);
  assert.throws(() => limiter.take("a", "constructor"), RangeError);
});

test("public request and chat budgets fit 30,000 active senders and reclaim idle records", () => {
  const { ChatService } = require("../../src/server/chat/chat-service");
  let time = 0;
  const http = new RequestLimits({now: () => time, maxAddresses: PUBLIC_LIMIT_ENTRIES});
  const chat = new ChatService({now: () => time}).limits;
  // The actual chat service keys these counters by profile ID.
  for (let i = 0; i < 30000; i++) {
    assert.ok(http.take(i, "api").allowed);
    assert.ok(http.take(i, "mutation").allowed);
    assert.ok(chat.take(i, "chat").allowed);
  }
  for (let i = 1; i < 40; i++) assert.ok(http.take(0, "mutation").allowed);
  assert.equal(http.take(0, "mutation").allowed, false);
  assert.ok(chat.take(0, "chat").allowed);
  assert.ok(chat.take(0, "chat").allowed);
  assert.deepEqual(chat.take(0, "chat"), {allowed:false, retryAfter:2});
  time = 1500;
  assert.deepEqual(chat.take(0, "chat"), {allowed:false, retryAfter:1});
  time = 2000;
  assert.ok(chat.take(0, "chat").allowed);
  time = 700000;
  assert.ok(http.take("return", "api").allowed);
  assert.ok(chat.take("return", "chat").allowed);
  assert.equal(http.addresses.size, 1);
  assert.equal(chat.addresses.size, 1);
});

test("activity in one budget extends the entry lifetime without changing the others", () => {
  let time = 0;
  const limiter = new RequestLimits({now: () => time, maxAddresses: 2, idleMs: 1000,
    limits: {read:{capacity:2, perSecond:2}, write:{capacity:1, perSecond:1}}});
  assert.ok(limiter.take("first", "write").allowed);
  assert.ok(limiter.take("second", "read").allowed);
  time = 750;
  assert.ok(limiter.take("first", "read").allowed);
  assert.deepEqual(limiter.take("first", "write"), {allowed:false, retryAfter:1});
  time = 1000;
  assert.ok(limiter.take("third", "write").allowed);
  assert.ok(limiter.addresses.has("first"));
  assert.equal(limiter.addresses.has("second"), false);
  assert.ok(limiter.take("first", "write").allowed);
  assert.equal(limiter.take("first", "write").allowed, false);
});
