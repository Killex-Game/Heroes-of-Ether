"use strict";
const { randomInt } = require("node:crypto");
const { BOOSTERS } = require("../boosters/booster-catalog");
const { describe } = require("./exchange-catalog");

const bonusPool = [
  {kind:"coins", weight:25, limit:200},
  {kind:"crystals", weight:22, limit:80},
  {kind:"greatness", weight:20, limit:10},
  {kind:"rare", weight:16, limit:50},
  {kind:"event", weight:16, limit:30},
];
const boosterIds = new Map(["rare","event"].map(tier => [tier,
  [...BOOSTERS.values()].filter(item => item.ready && item.tier === tier && item.id !== "snowball").map(item => item.id)]));

function rollBonus({kind,limit}, random) {
  let remaining = 1 + random(limit);
  if (!boosterIds.has(kind)) return {[kind]:remaining};
  const choices = [...boosterIds.get(kind)];
  const types = 1 + random(Math.min(choices.length,remaining,3));
  const reward = {};
  for (let slots = types; slots > 0; slots--) {
    const [id] = choices.splice(random(choices.length),1);
    const count = slots === 1 ? remaining : 1 + random(remaining - slots + 1);
    reward[id] = count;
    remaining -= count;
  }
  return reward;
}
function draw(random = randomInt) {
  const slots = [{coins:50 + random(101)}, {crystals:15 + random(36)}];
  const pool = [...bonusPool];
  for (let i = 0; i < 3; i++) {
    let roll = random(pool.reduce((sum,row) => sum + row.weight,0));
    const index = pool.findIndex(row => (roll -= row.weight) < 0);
    slots.push(rollBonus(pool.splice(index,1)[0],random));
  }
  if (random(100) === 0) slots.push({vipHours:1});
  return {slots};
}

// Already sealed chests and receipts retain their original payout.
const legacyRows = [{coins:450},{crystals:80},{greatness:10},
  {axe:12,golden_shield:12,mega_poison:12},{laser:8,magician_card:8,ice_shield:8},{vipHours:1}];
function legacySlots(prize) {
  if (prize.greatness === 75 && Object.keys(prize).length === 1) return [prize];
  return legacyRows.filter(row => Object.entries(row).every(([id,n]) => Object.hasOwn(prize,id) && prize[id] === n));
}
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const between = (n,min,max) => Number.isSafeInteger(n) && n >= min && n <= max;
const single = (row,id,min,max) => record(row) && Object.keys(row).length === 1 && Object.hasOwn(row,id) && between(row[id],min,max);
function valid(prize) {
  if (!record(prize)) return false;
  if (!Object.hasOwn(prize,"slots")) {
    const rows = legacySlots(prize);
    return rows.length > 0 && rows.length <= 3 &&
      rows.reduce((sum,row) => sum + Object.keys(row).length,0) === Object.keys(prize).length;
  }
  const {slots} = prize;
  if (Object.keys(prize).length !== 1 || !Array.isArray(slots) || ![5,6].includes(slots.length) ||
      !single(slots[0],"coins",50,150) || !single(slots[1],"crystals",15,50) ||
      (slots.length === 6 && !single(slots[5],"vipHours",1,1))) return false;
  const used = new Set();
  for (const row of slots.slice(2,5)) {
    if (!record(row)) return false;
    const entries = Object.entries(row);
    const match = bonusPool.find(({kind,limit}) => {
      if (!boosterIds.has(kind)) return single(row,kind,1,limit);
      return entries.length > 0 && entries.length <= 3 &&
        entries.every(([id,n]) => boosterIds.get(kind).includes(id) && between(n,1,limit)) &&
        entries.reduce((sum,[,n]) => sum+n,0) <= limit;
    });
    if (!match || used.has(match.kind)) return false;
    used.add(match.kind);
  }
  return true;
}
function totals(prize) {
  if (!prize.slots) return prize;
  const sum = {};
  for (const row of prize.slots)
    for (const [id,n] of Object.entries(row)) sum[id] = (sum[id] || 0) + n;
  return sum;
}
function describePrize(prize) {
  return (prize.slots || legacySlots(prize)).map(describe).join(" - ");
}
function preview(id, prize, tickets = 0) {
  const {coins = 0, crystals = 0, greatness = 0, vipHours = 0, ...items} = totals(prize);
  return {id,coins,crystals,greatness,...(tickets && {tickets}),vipMs:vipHours * 3600000,items,...(prize.slots && {slots:prize.slots})};
}
module.exports = {draw,valid,totals,preview,describePrize};
