"use strict";
const { randomInt } = require("node:crypto");
const { BOOSTERS, BoosterError } = require("../../boosters/booster-catalog");
const bonuses = require("../../progression/chest-bonuses");
const treasury = require("../../progression/treasury-capacity");

const categories = [
  {tier:"clan", min:5, max:10},
  {tier:"rare", min:30, max:50},
].map(rule => ({
  ...rule, ids:[...BOOSTERS.values()].filter(item => item.ready && item.tier === rule.tier).map(item => item.id),
}));
const between = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;

function draw(p, at, random = randomInt) {
  const items = {};
  for (const {min,max,ids} of categories) {
    const count = min + random(max - min + 1);
    for (let i=0; i<count; i++) {
      const id = ids[random(ids.length)];
      items[id] = (items[id] || 0) + 1;
    }
  }
  const factor = bonuses.multiplier(p,at), greatnessFactor = bonuses.greatnessMultiplier(p,at);
  return {...bonuses.scale({coins:30+random(21), crystals:5+random(6), greatness:5, bucks:1, items},
    factor,greatnessFactor), factor,greatnessFactor};
}

function validReward(r) {
  if (!r || ![1,2].includes(r.factor) || ![1,2].includes(r.greatnessFactor) ||
      !between(r.coins/r.factor,30,50) || !between(r.crystals/r.factor,5,10) ||
      r.greatness !== 5*r.greatnessFactor || r.bucks !== r.factor ||
      !r.items || typeof r.items !== "object" || Array.isArray(r.items)) return false;
  const totals = {clan:0, rare:0};
  for (const [id,amount] of Object.entries(r.items)) {
    const item = BOOSTERS.get(id);
    if (!item?.ready || !Object.hasOwn(totals,item.tier) || !between(amount/r.factor,1,50)) return false;
    totals[item.tier] += amount/r.factor;
  }
  return categories.every(({tier,min,max})=>between(totals[tier],min,max));
}

function act(p,id,at,opening) {
  treasury.fill(p,at);
  const chest = p.winterBustle?.chests.find(c=>c.id === id);
  if (!chest) throw new BoosterError("Зимний сундук уже недоступен.",409);
  if (!opening) {
    chest.reward ??= draw(p,at);
    return;
  }
  if (!chest.reward) throw new BoosterError("Сначала открой зимний сундук.",409);
  const reward = chest.reward;
  function credit(balance,key,amount) {
    const next = (balance[key] || 0) + amount;
    if (!Number.isSafeInteger(next)) throw new BoosterError("Достигнут предел баланса.",409);
    balance[key] = next;
  }
  for (const key of ["coins","crystals","bucks"]) credit(p.wallet,key,reward[key]);
  credit(p,"greatness",reward.greatness);
  for (const [key,amount] of Object.entries(reward.items)) credit(p.inventory,key,amount);
  p.winterBustle.chests = p.winterBustle.chests.filter(c=>c.id !== id);
}
module.exports = {act,draw,validReward};
