"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { apply } = require("../../src/server/clans/medal-cup-correction-20261208");
const rules = require("../../public/shared/clan-competition-rules");
test("Четвёртый сезон: исправление полок и уведомления атомарно и не повторяет выплаты", () => {
  const id = "50f27add-b88c-456d-8dd5-14fa5040f07e";
  const gold = { seasonId: "clan-battle-2026-11-1795585538246", awardedAt: 1796704671534, number: 4, year: 2026, league: 2 };
  const silver = { ...gold, league: 1 }, previous = { ...gold, number: 2, seasonId: "older" };
  const notice = { result: { sourceId: "battle-season:" + gold.seasonId + ":" + id, headline: rules.trophyLabel(gold) },
    text: rules.trophyLabel(gold) + ". Награда: 3500 монет. Скидка клана: 6%." };
  const player = { revision: 4, clanId: null, seasonTrophies: [previous, gold], clanChests: { notices: [notice] },
    wallet: { coins: 3500 }, inventory: { cake: 7 }, receipts: { example: 1 } };
  const world = { clans: { [id]: { competition: { trophies: [previous, gold] } },
    other: { competition: { trophies: [silver] } } }, profiles: { left: player, already: { ...player, seasonTrophies: [silver] } } };
  const original = structuredClone(world);
  assert.throws(() => apply({ data: world, writeSnapshot() { throw Error("disk"); } }), /disk/);
  assert.deepEqual(world, original);
  const store = { data: world, writes: 0, writeSnapshot(next) { this.data = next; this.writes++; } };
  assert.deepEqual(apply(store), { clans: 1, players: 1 });
  const next = store.data.profiles.left;
  assert.deepEqual(next.seasonTrophies, [previous, silver]);
  assert.deepEqual(store.data.clans[id].competition.trophies, next.seasonTrophies);
  assert.equal(next.clanChests.notices[0].result.headline, rules.trophyLabel(silver));
  assert.match(next.clanChests.notices[0].text, /3500 монет\. Скидка клана: 4%/);
  for (const field of ["wallet", "inventory", "receipts"]) assert.equal(next[field], player[field]);
  assert.equal(store.data.profiles.already, world.profiles.already);
  assert.deepEqual(apply(store), { clans: 0, players: 0 });
  assert.equal(store.writes, 1);
});
