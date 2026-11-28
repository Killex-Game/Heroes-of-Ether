"use strict";
const { randomInt } = require("node:crypto");
const { secretPrizes } = require("./exchange-catalog");

function draw(random = randomInt) {
  let point = random(100);
  for (const [weight, prize] of secretPrizes) {
    if (point < weight) return { ...prize };
    point -= weight;
  }
  throw Error("Некорректная сумма вероятностей секретного сундука.");
}
function valid(prize) {
  return prize && secretPrizes.some(([, candidate]) =>
    Object.keys(prize).length === Object.keys(candidate).length &&
    Object.entries(candidate).every(([key,value]) => prize[key] === value));
}
function preview(id, prize) {
  const {coins = 0, crystals = 0, greatness = 0, vipHours = 0, ...items} = prize;
  return { id, coins, crystals, greatness, vipMs:vipHours * 3600000, items };
}
module.exports = { draw, valid, preview };
