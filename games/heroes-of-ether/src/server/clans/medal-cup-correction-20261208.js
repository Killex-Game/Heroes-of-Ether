"use strict";
const rules = require("../../../public/shared/clan-competition-rules");

// Across the verified settlement only these two clans received gold. Both won silver.
// The personal ledger survives leaving a clan and is unique per player and season.
const seasonId = "clan-battle-2026-11-1795585538246";
const awardedAt = 1796704671534;
const affected = new Set(["50f27add-b88c-456d-8dd5-14fa5040f07e", "b9fdf7db-0b34-4d5d-8847-e1892899a896"]);
const sources = new Set([...affected].map(id => "battle-season:" + seasonId + ":" + id));
const matches = t => t.seasonId === seasonId && t.awardedAt === awardedAt && t.number === 4 && t.league === 2;
const replace = t => matches(t) ? { ...t, league: 1 } : t;

function apply(store) {
  const world = store.data;
  let clans = world.clans, profiles = world.profiles;
  const summary = { clans: 0, players: 0 };
  const issuedGold = Object.entries(clans).filter(([, clan]) => clan.competition?.trophies?.some(matches));
  if (!issuedGold.length || issuedGold.some(([id]) => !affected.has(id))) return summary;
  for (const [id, clan] of issuedGold) {
    const state = clan.competition;
    if (clans === world.clans) clans = { ...clans };
    clans[id] = { ...clan, competition: { ...state, trophies: state.trophies.map(replace) } };
    summary.clans++;
  }
  for (const [key, p] of Object.entries(profiles)) {
    const old = p.seasonTrophies?.find(matches);
    if (!old) continue;
    const next = { ...p, revision: p.revision + 1, seasonTrophies: p.seasonTrophies.map(replace) };
    if (!Number.isSafeInteger(next.revision)) throw Error("Profile revision overflow");
    const notices = p.clanChests?.notices;
    if (notices?.some(n => sources.has(n.result?.sourceId))) {
      const label = rules.trophyLabel(replace(old));
      next.clanChests = { ...p.clanChests, notices: notices.map(n => sources.has(n.result?.sourceId)
        ? { ...n, result: { ...n.result, headline: label },
            text: n.text.replace(rules.trophyLabel(old), label).replace(
              "Скидка клана: " + rules.SEASON_PRIZES[2].discount + "%",
              "Скидка клана: " + rules.SEASON_PRIZES[1].discount + "%") } : n) };
    }
    if (profiles === world.profiles) profiles = { ...profiles };
    profiles[key] = next;
    summary.players++;
  }
  if (summary.clans || summary.players) store.writeSnapshot({ ...world, clans, profiles });
  return summary;
}
module.exports = { apply };
