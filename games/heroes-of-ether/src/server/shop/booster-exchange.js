"use strict";
const {createHash} = require("node:crypto");
const {BOOSTERS, BoosterError} = require("../boosters/booster-catalog");
const ledger = require("../profiles/operation-receipts");
const activity = require("../progression/activity-achievements");
const easter = require("../events/easter-hunt");
const chests = require("../clans/clan-chest-rewards");
const catalog = require("./exchange-catalog");
const secretChest = require("./secret-chest");
const fail = (message, status = 400) => { throw new BoosterError(message, status); };
const stepFor = item => item.tier === "potion" ? 1 : 10;
function view(player, at) {
  const items = [];
  for (const [id, count] of Object.entries(player.inventory)) {
    const item = BOOSTERS.get(id);
    const available = id === "easter_egg" ? easter.count(player, at) : count;
    if (item?.ready && available >= stepFor(item)) items.push({id, name:item.name, icon:item.icon, count:available, step:stepFor(item), potion:item.tier === "potion"});
  }
  return {...catalog.rotation(at), serverTime:at, playerId:player.id, inventory:items, wallet:player.wallet, full:require("../progression/treasury-capacity").stored(player) >= chests.capacity(player,at), chestDay:player.exchangeChestDay || null};
}
function selection(input) {
  if (!Array.isArray(input) || input.length > 100) fail("Выбери не более 100 видов бустеров.");
  const counts = new Map();
  for (const row of input) {
    const item = BOOSTERS.get(row?.id);
    if (!item?.ready || counts.has(row.id) ||
        !Number.isSafeInteger(row.count) || row.count <= 0 || row.count % stepFor(item))
      fail("Выбирай бустеры по 10 штук, зелья по одному.");
    counts.set(row.id,row.count);
  }
  return [...counts].sort(([a],[b]) => a.localeCompare(b));
}
function credit(object, key, amount) {
  const value = (object[key] || 0) + amount;
  if (!Number.isSafeInteger(value)) fail("Баланс переполнен.",409);
  object[key] = value;
}
function exchange(store, token, input, batch) {
  const now = store.now(), player = store.find(token, batch?.next);
  if (!player) fail("Сначала войди в игру.",401);
  if (typeof input.requestId !== "string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(input.requestId))
    fail("Неверный номер операции.");
  const rows = selection(input.items);
  if (input.destination !== undefined && !["store","open"].includes(input.destination)) fail("Неверный способ получения.");
  const instantSecret = input.offerId === "secret" && input.destination === "open";
  const describeReward = instantSecret ? secretChest.describePrize : catalog.describe;
  const fingerprint = createHash("sha256").update(JSON.stringify([input.day,input.offerId,rows,...(input.destination ? [input.destination] : [])])).digest("hex");
  const receipt = ledger.read(player,input.requestId);
  if (receipt !== ledger.MISSING) {
    let old;
    try { old = JSON.parse(receipt); } catch {}
    if (old?.[0] !== "booster-exchange" || old[1] !== fingerprint) fail("Этот номер уже использован.",409);
    return {replay:true, reward:old[2], rewardText:describeReward(old[2]), ...(batch ? {} : {profile:store.view(player)})};
  }
  const rotation = catalog.rotation(now);
  if (rotation.day !== input.day) fail("Наступил новый день. Выбери предложение заново.",409);
  const offer = rotation.offers.find(item => item.id === input.offerId);
  if (!offer) fail("Этого предложения сегодня нет.",409);
  const cost = offer.cost;
  if (cost.potions && rows.some(([id]) => BOOSTERS.get(id).tier !== "potion")) fail("Для этого обмена нужно зелье.");
  const total = rows.reduce((sum,[id,n]) => sum + n * (BOOSTERS.get(id).tier === "potion" && !cost.potions ? 10 : 1), 0);
  if (cost.variable && (!Number.isSafeInteger(total) || total < cost.amount || total % cost.amount))
    fail(cost.amount === 3 ? "Выбери зелья группами по 3." : "Выбери доступное количество зелий.");
  if (!cost.variable && total !== (cost.currency ? 0 : cost.amount)) fail("Количество выбранных бустеров не совпадает с ценой.");
  let offered = offer.id === "secret" ? {secretChest:1} : offer.reward;
  if (cost.variable) {
    const [currency, perGroup] = Object.entries(offer.reward)[0];
    const payout = total / cost.amount * perGroup;
    if (!Number.isSafeInteger(payout)) fail("Слишком большое количество зелий.");
    offered = {[currency]:payout};
  }
  const instantPrize = instantSecret ? secretChest.draw() : null;
  const reward = instantPrize || offered;
  const signature = JSON.stringify(["booster-exchange", fingerprint, reward]);
  const result = store.transactProfile(token,input.requestId,signature,p => {
    if (offered.chest && p.exchangeChestDay === rotation.day) fail("Сегодня этот сундук уже получен.",409);
    if (cost.currency) {
      if (p.wallet[cost.currency] < cost.amount) fail("Недостаточно валюты.",409);
      p.wallet[cost.currency] -= cost.amount;
      activity.spend(p,cost.currency,cost.amount,now);
    }
    for (const [id,n] of rows) {
      if ((p.inventory[id] || 0) < n) fail("Запас бустеров изменился.",409);
      if (id === "easter_egg") easter.consume(p,now,n);
      p.inventory[id] -= n;
    }
    require("../progression/exchange-achievements").record(p, false);
    for (const [id,amount] of Object.entries(offered)) {
      if (id === "chest" || id === "secretChest") {
        const chest = chests.grant(p, id === "secretChest" ? "secret" : amount, now);
        if (input.destination === "open") {
          if (instantPrize) chest.secretPrize = instantPrize;
          else chests.act(p, "prepare", chest.id, now);
          chests.act(p, "open", chest.id, now);
          if (!instantPrize) require("../progression/chest-bonuses").opened(p, store.rouletteConfig, now, store.events, "clan");
        } else require("../progression/treasury-capacity").receive(p, chest.id, now);
        if (id === "chest") p.exchangeChestDay = rotation.day;
      }
      else if (id === "coins" || id === "crystals") credit(p.wallet,id,amount);
      else if (id === "greatness") credit(p,id,amount);
      else if (id === "vipHours") {
        p.account ||= require("../accounts/account-benefits").fresh();
        p.account.vipUntil = Math.max(now,p.account.vipUntil || 0);
        credit(p.account,"vipUntil",amount * 3600000);
      } else if (id === "easter_egg") {
        easter.expire(p,now);
        require("../profiles/promo-codes").grant(p,[{kind:"booster",id,amount}],now);
      } else credit(p.inventory,id,amount);
    }
    const exhausted = new Set(rows.filter(([id]) => !p.inventory[id]).map(([id]) => id));
    if (p.alchemy && rows.some(([id]) => exhausted.has(id) && BOOSTERS.get(id).tier === "potion")) {
      const rules = require("../../../public/shared/alchemy-rules");
      const queue = rules.availableQueue(p);
      p.alchemy = {...p.alchemy, queue, equipped:queue[0] || null};
    }
    if (exhausted.size && p.quickSlots) p.quickSlots = p.quickSlots.map(id => exhausted.has(id) ? null : id);
  },undefined,undefined,batch);
  return {...result,reward,rewardText:describeReward(reward)};
}
module.exports = {view,exchange};
