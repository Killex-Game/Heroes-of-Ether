"use strict";
const {randomInt} = require("node:crypto");
const {fullPresentLimit} = require("../../../../public/shared/winter-bustle");
const {BOOSTERS, BoosterError} = require("../../boosters/booster-catalog");
const bonuses = require("../../progression/chest-bonuses");
const lite = require("../../accounts/lite-account");
const receipts = require("../../profiles/operation-receipts");
const tiers = new Set(["common","advanced","rare","clan","event"]);
const pool = [...BOOSTERS.values()].filter(item => item.ready && tiers.has(item.tier)).map(item => item.id);

function grant(state, added) {
  const balance = (state.presents || 0) + added;
  const earned = (state.presentsEarned || 0) + added;
  if (![balance,earned].every(Number.isSafeInteger))
    throw new BoosterError("Достигнут предел подарков.",409);
  state.presents = balance;
  state.presentsEarned = earned;
}

function addCraft(state, quantity) {
  const count = (state.presentProgress || 0) + quantity;
  if (!Number.isSafeInteger(count)) throw new BoosterError("Достигнут предел подарков.",409);
  grant(state, Math.floor(count / 10) * state.stage);
  state.presentProgress = count % 10;
}

// End-of-run conversion consumes unopened boxes without counting as an opening.
function fullPresentsOpened(state) {
  const opened = (state.presentsEarned || 0) - (state.presents || 0) - (state.toySettlement?.presents || 0);
  return Math.min(fullPresentLimit, opened);
}

function available(p,runId,quantity) {
  const state = p.winterBustle?.runs?.[runId];
  if (!state || state.stage < 2) throw new BoosterError("Сначала улучши ёлку.",409);
  if (!state.presents) throw new BoosterError("Под ёлкой пока нет подарков.",409);
  if (state.presents < quantity) throw new BoosterError("Под ёлкой меньше трёх подарков.",409);
  return state;
}
function draw(p,store,at) {
  const items = {};
  const choices = pool.slice();
  const types = randomInt(1, Math.min(10, choices.length) + 1);
  for (let i = 0; i < types; i++) {
    const pick = randomInt(i, choices.length);
    [choices[i], choices[pick]] = [choices[pick], choices[i]];
    items[choices[i]] = 1;
  }
  for (let remaining = 100 - types; remaining > 0; remaining--)
    items[choices[randomInt(types)]]++;
  const factor = bonuses.multiplier(p,at);
  const base = bonuses.scale({items,coins:100,crystals:10,bucks:1,greatness:3,tickets:1,snowTokens:3*factor},
    factor,bonuses.greatnessMultiplier(p,at));
  return bonuses.preview(base,p,store.rouletteConfig,at,store.events,"winter");
}
function open(store,token,input,run,at,batch) {
  const {requestId,runId,quantity=1} = input;
  if (quantity !== 1 && quantity !== 3) throw new BoosterError("Можно открыть один или три подарка.",400);
  const key = JSON.stringify(["winter-bustle","openPresent",runId]).slice(0,-1) + ",";
  const p = store.find(token,batch?.next);
  const recorded = receipts.read(p,requestId);
  let prizes;
  if (recorded !== receipts.MISSING) {
    if (!recorded.startsWith(key)) throw new BoosterError("Этот номер уже использован.",409);
    const saved = JSON.parse(recorded)[3];
    prizes = Array.isArray(saved) ? saved : [saved];
    if (prizes.length !== quantity) throw new BoosterError("Этот номер уже использован.",409);
  } else {
    if (run?.id !== runId) throw new BoosterError("Этот запуск события уже закончился.",409);
    const opened = fullPresentsOpened(available(p,runId,quantity));
    prizes = Array.from({length:quantity}, (_, i) =>
      opened + i < fullPresentLimit ? draw(p,store,at) : {items:{cake:10}});
  }
  const signature = key + JSON.stringify(quantity === 1 ? prizes[0] : prizes) + "]";
  const result = store.transactProfile(token,requestId,signature,draft => {
    const state = available(draft,runId,quantity);
    const {add} = require("./workshop");
    const remainingFull = fullPresentLimit - fullPresentsOpened(state);
    for (const [index,prize] of prizes.entries()) {
      for (const [id,count] of Object.entries(prize.items)) add(draft.inventory,id,count);
      if (index >= remainingFull) continue;
      for (const key of ["coins","crystals","bucks"]) add(draft.wallet,key,prize[key]);
      add(draft,"greatness",prize.greatness);
      add(state,"snowTokens",prize.snowTokens);
      lite.grantTickets(draft,1);
      bonuses.opened(draft,store.rouletteConfig,at,store.events,"winter");
    }
    state.presents -= quantity;
  },undefined,undefined,batch);
  return quantity === 1 ? {...result,presentPrize:prizes[0]} : {...result,presentPrizes:prizes};
}
module.exports = {grant,addCraft,fullPresentsOpened,open};
