"use strict";
// Offline operator tool. The expected digests are computed from a restored backup.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function resetWorld(source, at, calendar) {
  const {
    version, _journalRevision, serviceAvailability, administration, gameNews, promoCodes,
    clanQuests, dailyPrizes, eventRankingStartedAt, eventDailyRankingStartedAt,
    luckyRankingStartedAt, luckyDailyRankingStartedAt, winterDailyRankingStartedAt,
  } = source;
  const cleared = new Set(["profiles", "clans", "competition", "clanQuestRewards", "gameGrants",
    "eventRankingResults", "eventDailyRankingResults", "winterDailyRankingResults",
    "luckyRankingResults", "luckyDailyRankingResults", "progressReceipt", "testGrants"]);
  const kept = { version, serviceAvailability, administration, gameNews, dailyPrizes,
    eventRankingStartedAt, eventDailyRankingStartedAt, luckyRankingStartedAt,
    luckyDailyRankingStartedAt, winterDailyRankingStartedAt };
  for (const key of Object.keys(source)) {
    assert(Object.hasOwn(kept, key) || cleared.has(key) || ["clanQuests","promoCodes","_journalRevision"].includes(key),
      "Review world field before resetting: " + key);
  }
  const world = Object.fromEntries(Object.entries(kept).filter(([, value]) => value !== undefined));
  world._journalRevision = (_journalRevision || 0) + 1;
  // Do not settle leaderboards for periods belonging to the archived world.
  for (const key of ["eventRankingStartedAt", "eventDailyRankingStartedAt", "luckyRankingStartedAt",
    "luckyDailyRankingStartedAt", "winterDailyRankingStartedAt"]) {
    if (Object.hasOwn(world, key)) world[key] = at;
  }
  world.profiles = {};
  world.clans = {};
  if (promoCodes) world.promoCodes = { ...promoCodes, items: promoCodes.items.map(item => ({ ...item, redeemed: 0 })) };
  if (clanQuests) {
    const { questSeason, questSeasonHistory, ...settings } = clanQuests;
    world.clanQuests = { ...settings, nextAt: 0, seasons: settings.seasons.filter(s => !s.cancelled && s.endsAt > at) };
  } else {
    world.clanQuests = { version: 1, revision: 0, seasons: [], enabledAt: at, nextAt: 0 };
  }
  world.clanQuests.numberingStartsAt = calendar.season(at, world.clanQuests.calendarSchedule).start;
  return world;
}

function candidate(source, at, calendar, pack) {
  assert(Number.isSafeInteger(at) && at > 0);
  const world = resetWorld(source.world, at, calendar);
  const auxiliary = { ...source.auxiliary };
  const chat = auxiliary["clan-chat.json"];
  if (chat) auxiliary["clan-chat.json"] = {
    version: chat.version, _journalRevision: (chat._journalRevision || 0) + 1,
    clans: {}, achievementCounts: {}, messageReceipts: {},
  };
  return { world, auxiliary, snapshot: pack(world, auxiliary) };
}
function plan(source, at, calendar, snapshots) {
  const next = candidate(source, at, calendar, snapshots.pack);
  return { at, source: source.snapshot.digest, target: next.snapshot.digest,
    world: source.snapshot.worldHash, chat: snapshots.hash(source.auxiliary["clan-chat.json"] || null),
    profiles: Object.keys(source.world.profiles).length, clans: Object.keys(source.world.clans).length };
}
async function apply(root, ticket, codeRoot = root) {
  const load = name => require(path.join(codeRoot, name));
  const snaps = load("src/server/persistence/state-snapshot");
  const journal = load("src/server/profiles/profile-journal");
  const calendar = load("public/shared/clan-season-calendar");
  const config = load("src/server/persistence/postgresql-config").loadConfig(root);
  assert(config, "Configured PostgreSQL required");
  const dir = fs.realpathSync(path.join(root, "data"));
  const unlock = load("src/server/runtime/process-lock").acquireServerLock(path.join(dir, "server.lock"));
  const db = new (load("src/server/persistence/postgresql-state").PostgreSQLState)(config);
  try {
    const local = snaps.readLocal(dir, true);
    let cloud = await db.read();
    let next;
    if (cloud.snapshot.digest === ticket.source) {
      assert.equal(local.snapshot.digest, ticket.source, "Files differ from restored backup");
      assert.deepEqual(plan(local, ticket.at, calendar, snaps), ticket);
      next = candidate(local, ticket.at, calendar, snaps.pack);
      cloud = null;
      await db.acquire(local.snapshot);
      await db.sync(next.snapshot);
    } else {
      assert.equal(cloud.snapshot.digest, ticket.target, "Unexpected PostgreSQL state");
      next = cloud;
    }
    // A restart between the cloud commit and either file rename resumes here.
    assert.equal(next.snapshot.digest, ticket.target);
    assert([ticket.world, next.snapshot.worldHash].includes(local.snapshot.worldHash));
    assert([ticket.chat, snaps.hash(next.auxiliary["clan-chat.json"] || null)].includes(snaps.hash(local.auxiliary["clan-chat.json"] || null)));
    assert.deepEqual(local.auxiliary["game-events.json"], next.auxiliary["game-events.json"]);
    const checkpoints = [["profiles.json", next.world]];
    if (next.auxiliary["clan-chat.json"]) checkpoints.push(["clan-chat.json", next.auxiliary["clan-chat.json"]]);
    for (const [name, value] of checkpoints) {
      const file = path.join(dir, name);
      journal.atomicSnapshot(file, value);
      assert.deepEqual(journal.recover(file).data, value);
      for (const wal of [...journal.segments(file), file + ".wal"]) {
        if (!fs.existsSync(wal)) continue;
        assert.equal(fs.realpathSync(wal), wal);
        assert(fs.lstatSync(wal).isFile());
        fs.unlinkSync(wal);
      }
    }
    assert.equal(snaps.readLocal(dir, true).snapshot.digest, ticket.target);
    assert.equal((await db.read()).snapshot.digest, ticket.target);
    return { previousProfiles: ticket.profiles, previousClans: ticket.clans, profiles: 0, clans: 0,
      revision: next.snapshot.revision, season: calendar.forWorld(ticket.at, next.world.clanQuests).number };
  } finally { try { await db.close(); } finally { unlock(); } }
}
if (require.main === module) {
  const [command, root, filename] = process.argv.slice(2);
  assert(command === "apply" && path.isAbsolute(root) && path.isAbsolute(filename), "Expected apply ROOT VERIFIED_PLAN");
  apply(root, JSON.parse(fs.readFileSync(filename, "utf8")))
    .then(result => console.log(JSON.stringify(result)))
    .catch(error => { console.error(error.code || error.message); process.exitCode = 1; });
}
module.exports = { resetWorld, candidate, plan, apply };
