"use strict";
const { MARKER } = require("../testing/bot-identity");
const { BATTLE_MIN_MEMBERS } = require("../../../public/shared/clan-competition-rules");

function clanKinds(data) {
  const members = new Map(Object.values(data.profiles).map(p => [p.id, p]));
  const players = new Set(), bots = new Set();
  for (const c of Object.values(data.clans)) {
    const profiles = c.members.map(id => members.get(id));
    if (profiles.some(p => p?.clanId === c.id && p.testBot !== MARKER)) players.add(c.id);
    else if (profiles.length && profiles.every(p => p?.clanId === c.id && p.testBot === MARKER)) bots.add(c.id);
  }
  return { players, bots };
}

// Keep group IDs, scores and all existing human opponents whenever possible.
// Only fully identified test-bot clans can give up their place.
function prioritizePlayerClans(data, at) {
  const state = data.competition, week = state?.week;
  if (!week?.groups.length || state.day || state.season.settled || week.settled || at < week.start || at >= week.end) return false;
  const assigned = new Set(week.groups.flatMap(g => g.clans));
  const waiting = Object.values(data.clans).filter(c => !assigned.has(c.id) && c.members.length >= BATTLE_MIN_MEMBERS);
  if (!waiting.length) return false;
  const { players, bots } = clanKinds(data);
  if (!bots.size) return false;
  let changed = false;
  for (const league of new Set(waiting.filter(c => players.has(c.id)).map(c => c.competition.league))) {
    const groups = week.groups.filter(g => g.league === league);
    const ungrouped = waiting.filter(c => c.competition.league === league);
    const people = ungrouped.filter(c => players.has(c.id));
    const fillers = ungrouped.filter(c => bots.has(c.id));
    for (const group of groups) {
      while (group.clans.length <= 14 && people.length && people.length + fillers.length >= 2) {
        group.clans.push(people.shift().id, (people.shift() || fillers.shift()).id);
        changed = true;
      }
    }
    const seats = groups.flatMap(g => g.clans.map((id, i) => ({ g, id, i })))
      .filter(s => bots.has(s.id) || !data.clans[s.id])
      .sort((a, b) => (week.scores[a.id]?.kills || 0) - (week.scores[b.id]?.kills || 0));
    for (const seat of seats) {
      if (!people.length) break;
      seat.g.clans[seat.i] = people.shift().id;
      changed = true;
    }
  }
  return changed;
}
module.exports = { clanKinds, prioritizePlayerClans };
