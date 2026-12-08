"use strict";
const { validateWorld } = require("../clans/clan-service");
const { reconcileBattleMembership } = require("../clans/clan-chest-rewards");
const history = require("./transaction-history");
const competition = require("../clans/clan-competition-service");
const quests = require("../clans/daily-quests/service");

const marker = "local-clan-test-v1";
const without = (record, excluded) => Object.fromEntries(
  Object.entries(record).filter(([key]) => !excluded.has(key)),
);

function retireTestPopulation(store, at = store.now()) {
  const world = store.data;
  const entries = Object.entries(world.profiles);
  const ids = new Set();
  for (const [, profile] of entries) {
    if (profile.testBot === marker) ids.add(profile.id);
    else if (profile.testBot) throw Error("Unrecognized legacy player marker");
  }
  const summary = { removedPlayers: ids.size, disbandedClans: 0, disbandedMixed: 0,
    retainedMixed: 0, releasedMembers: 0, refundedCoins: 0 };
  if (!ids.size) return summary;
  if (ids.has(store.ownerId)) throw Error("Unexpected game owner marker");
  validateWorld(world, { allowRetiredSkins: true });

  const removedClans = new Set();
  const refunds = new Map();
  const clans = { ...world.clans };
  for (const [id, original] of Object.entries(world.clans)) {
    const members = original.members.filter(member => !ids.has(member));
    if (ids.has(original.ownerId)) {
      removedClans.add(id);
      delete clans[id];
      if (members.length) summary.disbandedMixed++;
      summary.disbandedClans++;
      for (const applicant of original.applications) {
        const fee = original.applicationFees[applicant];
        if (fee && !ids.has(applicant)) refunds.set(applicant, (refunds.get(applicant) || 0) + fee);
      }
      continue;
    }
    const applications = original.applications.filter(member => !ids.has(member));
    const clan = { ...original, members, applications,
      roles: without(original.roles, ids), applicationFees: without(original.applicationFees, ids) };
    if (members.length !== original.members.length) summary.retainedMixed++;
    if (clan.testOnly === marker) {
      delete clan.testOnly;
      delete clan.testSeedKey;
      delete clan.testDisplayNameVersion;
    }
    if (original.competition) clan.competition = { ...original.competition,
      joined: without(original.competition.joined, ids), recruits: without(original.competition.recruits, ids) };
    const board = original.dailyQuests?.board;
    if (board) {
      const clean = { ...board, eligible: without(board.eligible, ids) };
      if (board.contributors) clean.contributors = without(board.contributors, ids);
      clan.dailyQuests = { ...original.dailyQuests, board: clean };
    }
    clans[id] = clan;
  }

  const profiles = { ...world.profiles };
  for (const [key, original] of entries) {
    if (ids.has(original.id)) { delete profiles[key]; continue; }
    const leave = removedClans.has(original.clanId);
    const fee = refunds.get(original.id) || 0;
    const invitations = original.social?.invitations || [];
    const removeSpouse = ids.has(original.social?.marriage?.partnerId);
    if (!leave && !fee && !removeSpouse && !invitations.some(i => ids.has(i.fromId))) continue;
    const p = profiles[key] = structuredClone(original);
    if (leave) {
      p.clanId = null;
      reconcileBattleMembership(p);
      summary.releasedMembers++;
    }
    if (fee) {
      const before = history.snapshot(p);
      if (!Number.isSafeInteger(p.wallet.coins + fee)) throw Error("Clan fee refund overflow");
      p.wallet.coins += fee;
      history.record(p, before, at, { kind: "clan", label: "Возврат платы за заявку в клан" });
      summary.refundedCoins += fee;
    }
    if (p.social) {
      p.social.invitations = invitations.filter(i => !ids.has(i.fromId));
      if (removeSpouse) p.social.marriage = null;
    }
    p.revision++;
  }

  const next = { ...world, profiles, clans };
  if (world.competition?.week) {
    const state = next.competition = { ...world.competition };
    const week = state.week = { ...state.week };
    // The current schedule retains its original group sizes until the next draw.
    // Normal disbandment already excludes missing opponents from play and rewards.
    week.groups = week.groups.filter(g => g.clans.some(id => clans[id]));
    if (week.scores) week.scores = without(week.scores, removedClans);
    if (state.day) {
      const day = state.day = { ...state.day };
      day.pairs = day.pairs.filter(p => clans[p.a] && clans[p.b]);
      const paired = new Set(day.pairs.flatMap(p => [p.a, p.b]));
      day.rosters = Object.fromEntries([...paired].map(id => [id, day.rosters[id].filter(p => !ids.has(p))]));
      day.scores = Object.fromEntries(Object.entries(day.scores || {}).filter(([id]) => paired.has(id)));
    }
    for (const period of [week, state.day]) {
      if (!period?.scores) continue;
      for (const [id, score] of Object.entries(period.scores)) {
        if (score.members) period.scores[id] = { ...score, members: without(score.members, ids) };
      }
    }
    competition.validate(next);
  }
  const season = world.clanQuests?.questSeason;
  if (season && !season.settledAt) {
    const cleaned = { ...season, scores: without(season.scores, removedClans) };
    if (season.contributors) cleaned.contributors = Object.fromEntries(
      Object.entries(season.contributors).filter(([id]) => !removedClans.has(id))
        .map(([id, members]) => [id, members.filter(member => !ids.has(member))]),
    );
    next.clanQuests = { ...world.clanQuests, questSeason: cleaned };
  }
  validateWorld(next, { allowRetiredSkins: true });
  quests.validate(next);
  store.writeSnapshot(next);
  return summary;
}
module.exports = { retireTestPopulation };
