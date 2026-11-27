"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { ProfileStore } = require("../../src/server/profiles/profile-store"),
  activity = require("../../src/server/progression/activity-achievements"),
  progression = require("../../src/server/progression/experience-progression");
test("updated greatness scales are public and each new degree awards once without retroactive grants", () => {
  const now = Date.UTC(2026, 9, 23, 12),
    store = new ProfileStore({ now: () => now });
  for (const [id, rewards] of [
    ["pet_nursery", [25, 50, 75, 150]],
    ["pet_feeder", [10, 30, 50, 100]],
    ["loving", [25, 50, 75, 150, 300]],
    ["always_together", [25, 50, 75, 150, 300]],
    ["top", [25, 50, 75, 150, 300]],
    ["generous", [25, 50, 75, 150, 300]],
    ["needed", [25, 50, 75, 150, 300]],
    ["sociable", [25, 50, 75, 150, 300]],
    ["for_clan", [10, 30, 50, 100, 300]],
    ["investment", [10, 30, 50, 100, 300]],
    ["resident", [50, 150, 300, 500]],
    ["gamer", [25, 75, 150, 300]],
    ["jumper", [10, 30, 50, 100, 150]],
    ["regular", [25, 75, 150, 300, 500]],
    ["not_stingy", [50, 150, 300, 500, 2000]],
    ["wealthy", [50, 150, 300, 500, 1000]],
    ["spendthrift", [50, 150, 300, 500, 1000]],
    ["miner", [50, 150, 300, 500, 1000]],
    ["spendthrift_i", [50, 150, 300, 500, 1000]],
    ["banker", [50, 150, 300, 500, 1000]],
    ["spendthrift_ii", [50, 150, 300, 500, 1000]],
    ["strong_love", [25, 50, 75, 150, 300]],
    ["valuable", [25, 50, 75, 150, 300]],
    ["pet_trainer", [50, 100, 150, 300]],
    ["pet_master", [250, 500, 1500, 3000]],
    ["pet_exclusive", [250, 500]],
  ]) {
    const user = store.open(),
      p = store.find(user.token),
      def = activity.EXTRA_ACHIEVEMENTS.find((d) => d.id === id);
    p.account = {vipUntil: now + 86400000, premiumUntil: now + 86400000};
    assert.deepEqual(
      store.view(p).progress.achievements.find((d) => d.id === id).rewards,
      rewards,
      id,
    );
    let earned = 0;
    for (let tier = 0; tier < rewards.length; tier++) {
      p.activity.values[id] = def.cumulative
        ? def.thresholds[tier]
        : def.thresholds.slice(0, tier + 1).reduce((a, b) => a + b, 0);
      activity.awardExtra(p, now);
      earned += rewards[tier];
      assert.equal(p.greatness, earned, id + " degree " + tier);
      const copy = structuredClone(p);
      activity.awardExtra(p, now);
      assert.deepEqual(p, copy);
    }
    // A previously paid degree stays paid even when a balance reflects the older reward.
    p.greatness = 17;
    const old = structuredClone(p);
    activity.awardExtra(p, now);
    assert.deepEqual(p, old);
  }
  assert.deepEqual(progression.GREATNESS_REWARDS, [10, 30, 50, 100]);
  assert.deepEqual(
    activity.EXTRA_ACHIEVEMENTS.find((d) => d.id === "pet_master").rewards,
    [250, 500, 1500, 3000],
  );
  assert.deepEqual(
    activity.EXTRA_ACHIEVEMENTS.find((d) => d.id === "fan").rewards,
    [30, 50, 150, 300, 1000],
  );
});
