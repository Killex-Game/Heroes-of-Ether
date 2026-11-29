"use strict";
const { randomInt } = require("node:crypto");
const { secretPrizes, describe } = require("./exchange-catalog");

const MAX_POSITIONS = 3;
function pick(rows, random) {
  const total = rows.reduce((sum, [weight]) => sum + weight, 0);
  let point = random(total);
  for (const row of rows) {
    if (point < row[0]) return row;
    point -= row[0];
  }
  throw Error("Некорректный результат розыгрыша секретного сундука.");
}

function draw(random = randomInt) {
  const first = pick(secretPrizes, random);
  const reward = { ...first[1] };
  const count = 1 + random(MAX_POSITIONS);
  // VIP is rolled once per chest. Extra slots use the remaining ordinary rows.
  const remaining = secretPrizes.filter(row => row !== first && !row[1].vipHours);
  for (let slot = 1; slot < count; slot++) {
    const row = pick(remaining, random);
    Object.assign(reward, row[1]);
    remaining.splice(remaining.indexOf(row), 1);
  }
  return reward;
}

function positions(prize) {
  // Older chests can already have a revealed, unpaid greatness reward.
  if (prize.greatness === 75 && Object.keys(prize).length === 1) return [prize];
  return secretPrizes.map(([, reward]) => reward).filter(reward =>
    Object.entries(reward).every(([key, amount]) => Object.hasOwn(prize, key) && prize[key] === amount));
}

function valid(prize) {
  if (!prize || typeof prize !== "object" || Array.isArray(prize)) return false;
  const rows = positions(prize);
  return rows.length > 0 && rows.length <= MAX_POSITIONS &&
    rows.reduce((count, row) => count + Object.keys(row).length, 0) === Object.keys(prize).length;
}

function describePrize(prize) {
  return positions(prize).map(describe).join(" • ");
}
function preview(id, prize) {
  const {coins = 0, crystals = 0, greatness = 0, vipHours = 0, ...items} = prize;
  return { id, coins, crystals, greatness, vipMs:vipHours * 3600000, items };
}
module.exports = { draw, valid, preview, describePrize };
