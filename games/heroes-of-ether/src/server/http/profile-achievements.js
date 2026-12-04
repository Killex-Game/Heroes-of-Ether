"use strict";
const { createHash } = require("node:crypto");

// Only the descriptions and rules are reusable. Every reply carries the
// current player's counters, including resets when an event starts again.
function profileWithAchievements(profile, offer) {
  if (offer !== "a1" && !(typeof offer === "string" && /^a1-[\w-]{43}$/.test(offer)))
    return { profile };
  const rows = profile.progress?.achievements;
  if (!Array.isArray(rows) || !rows.every(row => row && Number.isFinite(row.value) && Number.isFinite(row.claimed)))
    return { profile };
  const definitions = rows.map(({ value, claimed, ...definition }) => definition);
  const version = "a1-" + createHash("sha256").update(JSON.stringify(definitions)).digest("base64url");
  if (offer !== version) return { profile, achievementVersion: version };
  const { achievements, ...progress } = profile.progress;
  return {
    profile: { ...profile, progress },
    achievementVersion: version,
    achievementValues: achievements.map(({ value, claimed }) => [value, claimed]),
  };
}
module.exports = { profileWithAchievements };
