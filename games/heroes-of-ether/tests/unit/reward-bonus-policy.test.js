"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const B = require("../../src/server/progression/chest-bonuses");
const {ProfileStore} = require("../../src/server/profiles/profile-store");

const now = Date.UTC(2026, 11, 4);
const lite = {events: [{id: "holiday", startsAt: now - 1, endsAt: now + 1}]};

function event(contentPack) {
  return {data: {runs: [{id: "run", startsAt: now - 1, endsAt: now + 1, manifest: {contentPack}}]}};
}

test("A chest preview predicts a single payout for Lite and each active event", () => {
  const store = new ProfileStore({now: () => now});
  const auth = store.open();
  const p = store.find(auth.token);
  const base = {tickets: 2, items: {rocket: 1}};
  assert.deepEqual(B.preview(base, p, lite, now, null, "quest"), base);
  assert.equal(B.ticketBonus(p, undefined, now), 0);
  p.lite = {events: {holiday: {}}};
  p.account = {...p.account, vipUntil: now + 1, premiumUntil: now + 1};
  assert.equal(B.multiplier(p, now), 2);
  assert.equal(B.greatnessMultiplier(p, now), 2);
  assert.equal(B.multiplier(p, now + 1), 1);
  assert.equal(B.greatnessMultiplier(p, now + 1), 1);
  assert.deepEqual(B.preview({}, p, lite, now, null, "quest"), {tickets: 1});
  assert.deepEqual(B.preview({}, p, lite, now + 1, null, "quest"), {});

  const friday = event("black-friday-v1");
  assert.deepEqual(B.preview(base, p, lite, now, friday, "quest"), {...base, tickets: 3, fridayTokens: 3});
  const before = p.roulette.tickets;
  B.opened(p, lite, now, friday, "quest");
  assert.equal(p.roulette.tickets, before + 1);
  assert.equal(p.blackFriday.runs.run.tokens, 3);

  const winter = event("winter-bustle-v1");
  assert.deepEqual(B.preview(base, p, lite, now, winter, "winter"), {...base, tickets: 3, winterGifts: 1});
  B.opened(p, lite, now, winter, "winter");
  assert.equal(p.roulette.tickets, before + 2);
  assert.equal(p.winterBustle.runs.run.toys.gift, 1);
  assert.deepEqual(base, {tickets: 2, items: {rocket: 1}});
});

test("Chest scaling applies the greatness multiplier independently and preserves unscaled rewards", () => {
  const base = {
    coins: 1, crystals: 2, bucks: 3, greatness: Number.MAX_SAFE_INTEGER,
    boosters: [0, 3], boosterCount: 2, common: 1, advanced: 3, rare: 4,
    items: { rocket: 2 }, tickets: 1, accountDays: { vip: 1 },
  };
  const expected = {
    coins: 2, crystals: 4, bucks: 6, greatness: Number.MAX_SAFE_INTEGER,
    boosters: [0, 6], boosterCount: 4, common: 2, advanced: 6, rare: 8,
    items: { rocket: 4 }, tickets: 1, accountDays: { vip: 1 },
  };
  const original = structuredClone(base);
  const reward = B.scale(base, 2, 1);
  assert.deepEqual(reward, expected);
  reward.accountDays.vip = 10;
  assert.deepEqual(base, original);
  for (const factor of [1, 2, 3, 4]) {
    assert.deepEqual(B.scale({coins: 3, greatness: 2}, factor), {coins: 3 * factor, greatness: 2 * factor});
  }
  assert.deepEqual(B.scale({}, 4), {});
  for (const invalid of [0, 5, 1.5, "2"]) {
    assert.throws(() => B.scale({}, invalid, 1), /множитель сундука/);
    assert.throws(() => B.scale({}, 1, invalid), /множитель величия/);
  }
  for (const invalid of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => B.scale({ items: { rocket: invalid } }, 1), /размер награды/);
  assert.throws(() => B.scale({ greatness: Number.MAX_SAFE_INTEGER }, 1, 2), /размер награды/);
});
