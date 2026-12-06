"use strict";
const legacyPurchase = require("../helpers/legacy-purchase");

const test = require("node:test"), assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto"), { once } = require("node:events");
const path = require("node:path");
const { temporary } = require("../temp");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { createGameServer } = require("../../src/server/game-server");
const quota = require("../helpers/legacy-purchase-limit");
const { loginRewardResetAt } = require("../../src/server/accounts/account-benefits");
const NOW = Date.UTC(2026, 10, 22, 10);
const order = (productId = "coins:handful") => ({ productId, confirmed: true, requestId: randomUUID() });

test("Five purchases across products and sessions; durable replay and next-day reset", t => {
  let now = NOW;
  const filePath = path.join(temporary(t, "mock-limit"), "profiles.json");
  let store = new ProfileStore({ filePath, now: () => now });
  const { token } = store.open();
  const orders = ["coins:handful", "crystals:sparks", "bucks:change", "account:vip", "account:premium"].map(order);
  for (const input of orders) legacyPurchase.purchase(store, token, input);
  assert.equal(quota.used(store.find(token), now), 5);
  const before = structuredClone(store.find(token)), rejected = order();
  assert.throws(() => legacyPurchase.purchase(store, token, rejected), e => e.code === "MOCK_DAILY_LIMIT" && e.status === 429);
  assert.deepEqual(store.find(token), before);
  store = new ProfileStore({ filePath, now: () => now });
  assert.throws(() => legacyPurchase.purchase(store, token, rejected), e => e.code === "MOCK_DAILY_LIMIT");
  assert.equal(legacyPurchase.purchase(store, token, orders[0]).replay, true);
  assert.throws(() => legacyPurchase.purchase(store, token, { ...orders[0], productId: "crystals:sparks" }), /номер уже использован/);
  assert.equal(quota.used(store.find(token), now), 5);
  now = loginRewardResetAt(now) - 1;
  assert.throws(() => legacyPurchase.purchase(store, token, rejected), e => e.code === "MOCK_DAILY_LIMIT");
  now++;
  legacyPurchase.purchase(store, token, rejected);
  assert.equal(quota.used(store.find(token), now), 1);
  assert.equal(legacyPurchase.purchase(store, token, orders[0]).replay, true);
  assert.equal(quota.used(store.find(token), now), 1);
});

test("Failed persistence does not consume quota; exhausted account fails before profile copy", () => {
  const store = new ProfileStore({ now: () => NOW }), { token } = store.open();
  const input = order(), save = store.save.bind(store), before = structuredClone(store.find(token));
  store.save = () => { throw Error("disk failure"); };
  assert.throws(() => legacyPurchase.purchase(store, token, input), /disk failure/);
  assert.deepEqual(store.find(token), before);
  assert.equal(quota.used(store.find(token), NOW), 0);
  store.save = save;
  legacyPurchase.purchase(store, token, input);
  for (let i = 1; i < 5; i++) legacyPurchase.purchase(store, token, order());
  store.transactProfile = () => { throw Error("expensive profile draft was reached"); };
  assert.throws(() => legacyPurchase.purchase(store, token, order()), e => e.code === "MOCK_DAILY_LIMIT");
});

test("Existing journal counts only confirmed mock purchases in the current server day", () => {
  const start = loginRewardResetAt(NOW) - 86400000;
  const entry = (id, at, payment = { provider: "mock", simulated: true, status: "confirmed" }) => ({ id, at, requestId: id, payment });
  const profile = { transactions: { entries: [entry("old", start - 1), entry("today", start),
    entry("today", start + 1), entry("gift", start + 2, null),
    entry("real", start + 3, { provider: "real", simulated: false, status: "confirmed" }),
    entry("failed", start + 4, { provider: "mock", simulated: true, status: "failed" })] } };
  assert.equal(quota.used(profile, NOW), 1);
  assert.equal(quota.used(profile, loginRewardResetAt(NOW)), 0);
});
