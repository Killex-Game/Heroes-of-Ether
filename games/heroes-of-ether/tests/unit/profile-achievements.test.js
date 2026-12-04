"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { profileWithAchievements } = require("../../src/server/http/profile-achievements");

test("achievement transfer preserves owner, order, newly earned stages and event resets", () => {
  const arena = { id: "king", description: "Тест", thresholds: [50, 100], value: 45, claimed: 0 };
  const event = { id: "joker_wins", rewards: [5], value: 9, claimed: 1 };
  const profile = (id, achievements) => ({ id, wallet: { coins: 2 }, progress: { level: 5, achievements } });
  const first = profile("one", [arena, event]);
  assert.deepEqual(profileWithAchievements(first), { profile: first });
  const { achievementVersion } = profileWithAchievements(first, "a1");
  assert.match(achievementVersion, /^a1-[\w-]{43}$/);
  const other = profile("two", [{ ...arena, value: 51, claimed: 1 }, { ...event, value: 0, claimed: 0 }]);
  const compact = profileWithAchievements(other, achievementVersion);
  assert.equal(compact.profile.id, "two");
  assert.equal(compact.profile.progress.achievements, undefined);
  assert.deepEqual(compact.achievementValues, [[51, 1], [0, 0]]);
  assert.deepEqual(first.progress.achievements.map((row, i) => ({
    ...row, value: compact.achievementValues[i][0], claimed: compact.achievementValues[i][1],
  })), other.progress.achievements);
  for (const changed of [[arena], [event, arena], [{ ...arena, thresholds: [60, 100] }, event],
    [arena, { ...event, available: false }], [], [arena, { ...event, description: "Новое" }]]) {
    const source = profile("one", changed);
    const response = profileWithAchievements(source, achievementVersion);
    assert.notEqual(response.achievementVersion, achievementVersion);
    assert.strictEqual(response.profile, source);
    assert.equal(response.achievementValues, undefined);
  }
  const unsupported = profile("one", [{ id: "historical", value: 1 }]);
  assert.deepEqual(profileWithAchievements(unsupported, achievementVersion), { profile: unsupported });
});
