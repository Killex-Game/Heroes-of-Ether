"use strict";
const { copyRecord } = require("../../profiles/copy-record");
const tables = require("../../profiles/immutable-table-delta");
const { SettlementCache } = require("../../profiles/settlement-cache");
const { recipes, cakesPerPresent } = require("../../../../public/shared/winter-bustle");

const schedules = new WeakMap();
const empty = new Set();

function schedule(manager, at) {
  const data = manager?.data;
  if (!data) return null;
  const previous = schedules.get(data);
  if (previous && previous.runs === data.runs && previous.length === data.runs.length &&
      previous.revision === data.revision && at >= previous.from && at < previous.until) return previous;

  const ended = new Set();
  let from = -Infinity, until = Infinity;
  for (const run of data.runs) {
    if (run.manifest.contentPack !== "winter-bustle-v1") continue;
    const end = run.stoppedAt ?? run.endsAt;
    if (end < run.startsAt) continue; // cancelled before it began
    if (end <= at) {
      ended.add(run.id);
      from = Math.max(from, end);
    } else until = Math.min(until, end);
  }
  const result = { runs:data.runs, length:data.runs.length, revision:data.revision, from, until,
    ended, cache:new SettlementCache() };
  schedules.set(data,result);
  return result;
}

function pendingKeys(world, range, cache) {
  if (!range?.ended.size) return empty;
  return (cache || range.cache).matchingProfiles("winterToySettlement", world.profiles, profile => {
    if (!profile.winterBustle) return false;
    const room = Number.MAX_SAFE_INTEGER - (profile.inventory.cake || 0);
    if (!room) return false;
    return Object.entries(profile.winterBustle.runs).some(([id,run]) => {
      if (!range.ended.has(id)) return false;
      const available = Math.min(room, Number.MAX_SAFE_INTEGER - (run.toySettlement?.cakes || 0));
      return available > 0 && ((run.presents > 0 && available >= cakesPerPresent) ||
        recipes.some(toy => run.toys[toy.id] > 0));
    });
  }, range);
}

function due(world, manager, at, cache) {
  return pendingKeys(world, schedule(manager,at), cache).size > 0;
}

function settle(world, manager, at, cache) {
  const range = schedule(manager,at);
  const keys = pendingKeys(world,range,cache);
  if (!keys.size) return world;
  const profiles = copyRecord(world.profiles);
  for (const key of keys) {
    const profile = world.profiles[key];
    const winter = profile.winterBustle;
    const runs = { ...winter.runs };
    let cakes = profile.inventory.cake || 0;
    for (const [id,run] of Object.entries(winter.runs)) {
      if (!range.ended.has(id) || cakes === Number.MAX_SAFE_INTEGER) continue;
      const before = cakes;
      const prior = run.toySettlement;
      let room = Math.min(Number.MAX_SAFE_INTEGER - cakes, Number.MAX_SAFE_INTEGER - (prior?.cakes || 0));
      let toys = run.toys;
      for (const {id:toy} of recipes) {
        const amount = Math.min(toys[toy] || 0, room);
        if (!amount) continue;
        if (toys === run.toys) toys = { ...toys };
        toys[toy] -= amount;
        if (!toys[toy]) delete toys[toy];
        room -= amount;
        cakes += amount;
      }
      const toysConverted = cakes - before;
      const presents = run.presents || 0;
      const boxesConverted = Math.min(presents, Math.floor(room / cakesPerPresent));
      cakes += boxesConverted * cakesPerPresent;
      if (cakes === before) continue;
      const totalToys = (prior?.toys || 0) + toysConverted;
      const totalPresents = (prior?.presents || 0) + boxesConverted;
      const totalCakes = (prior?.cakes || 0) + (cakes - before);
      runs[id] = { ...run, toys, presents:presents-boxesConverted,
        toySettlement:{...prior, toys:totalToys, presents:totalPresents, cakes:totalCakes, at} };
    }
    profiles[key] = { ...profile, revision:profile.revision+1, inventory:{ ...profile.inventory,cake:cakes },
      winterBustle:{ ...winter,runs } };
  }
  // Clearing each toy in the same commit as the inventory credit also handles
  // a late confirmed arena pickup: only the newly arrived remainder is paid.
  tables.remember(profiles,world.profiles,[...keys],true);
  return { ...world, profiles };
}
module.exports = { due, settle };
