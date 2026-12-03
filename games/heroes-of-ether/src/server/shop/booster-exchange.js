"use strict";
const {createHash} = require("node:crypto");
const {BOOSTERS, BoosterError} = require("../boosters/booster-catalog");
const ledger = require("../profiles/operation-receipts");
const activity = require("../progression/activity-achievements");
const chests = require("../clans/clan-chest-rewards");
const catalog = require("./exchange-catalog");
const studio = require("./studio-items");
const secretChest = require("./secret-chest");
const fail = (message, status = 400) => { throw new BoosterError(message, status); };
const stepFor = item => item.tier === "potion" ? 1 : 10;
function ingredients(player, boosts = BOOSTERS) {
  const items = [];
  for (const [id, count] of Object.entries(player.inventory)) {
    const item = boosts.get(id);
    if (item?.ready && count >= stepFor(item)) items.push({id, name:item.name, usage:item.usage, icon:item.icon, count, step:stepFor(item), potion:item.tier === "potion"});
  }
  return items;
}
function view(player, at, world) {
  const settings = require("../runtime/game-mechanics").values(world);
  const boosts = require("../boosters/arena-booster-rules").catalogFor(settings);
  return {...studio.rotation(at, world), serverTime:at, playerId:player.id, inventory:ingredients(player,boosts), wallet:player.wallet, full:require("../progression/treasury-capacity").stored(player) >= chests.capacity(player,at), chestDay:player.exchangeChestDay || null};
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
function spendSelection(p,rows) {
  if (rows.some(([id,n])=>(p.inventory[id] || 0)<n)) fail("Запас бустеров изменился.",409);
  for (const [id,n] of rows) p.inventory[id] -= n;
}
function clearExhausted(p,rows) {
  const exhausted = new Set(rows.filter(([id]) => !p.inventory[id]).map(([id]) => id));
  if (p.alchemy && rows.some(([id]) => exhausted.has(id) && BOOSTERS.get(id).tier === "potion")) {
    const rules = require("../../../public/shared/alchemy-rules");
    const queue = rules.availableQueue(p);
    p.alchemy = {...p.alchemy, queue, equipped:queue[0] || null};
  }
  if (exhausted.size && p.quickSlots) p.quickSlots = p.quickSlots.map(id => exhausted.has(id) ? null : id);
}
function exchange(store, token, input, batch) {
  const now = store.now(), player = store.find(token, batch?.next);
  if (!player) fail("Сначала войди в игру.",401);
  if (typeof input.requestId !== "string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(input.requestId))
    fail("Неверный номер операции.");
  const rows = selection(input.items);
  if (input.destination !== undefined && !["store","open"].includes(input.destination)) fail("Неверный способ получения.");
  const instantSecret = input.offerId === "secret" && input.destination === "open";
  const resultFor = (prize,tickets = 0,gifts = 0) => instantSecret
    ? {reward:secretChest.totals(prize), rewardText:secretChest.describePrize(prize) + (tickets ? " - 1 билет рулетки" : ""),
      chestReward:{...secretChest.preview(input.requestId,prize,tickets),...(gifts && {winterGifts:gifts})}}
    : {reward:prize, rewardText:catalog.describe(prize)};
  studio.checkRevision(input.offerRevision);
  const fingerprint = createHash("sha256").update(JSON.stringify([input.day,input.offerId,rows,...(input.destination ? [input.destination] : []),
    ...(input.offerRevision ? [{offerRevision:input.offerRevision}] : [])])).digest("hex");
  const receipt = ledger.read(player,input.requestId);
  if (receipt !== ledger.MISSING) {
    let old;
    try { old = JSON.parse(receipt); } catch {}
    if (old?.[0] !== "booster-exchange" || old[1] !== fingerprint) fail("Этот номер уже использован.",409);
    return {replay:true, ...resultFor(old[2],old[3],old[4]), ...(batch ? {} : {profile:store.view(player)})};
  }
  const world = batch?.next || store.data;
  const rotation = studio.rotation(now, world);
  if (rotation.day !== input.day) fail("Наступил новый день. Выбери предложение заново.",409);
  const offer = rotation.offers.find(item => item.id === input.offerId);
  if (!offer) fail("Этого предложения сегодня нет.",409);
  studio.quote(studio.state(world).exchange[offer.id], input.offerRevision);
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
  const tickets = instantSecret ? require("../progression/chest-bonuses").ticketBonus(player,store.rouletteConfig,now) : 0;
  const gifts = instantSecret && require("../events/winter-bustle/workshop").runAt(store.events,now) ? 1 : 0;
  const signature = JSON.stringify(["booster-exchange", fingerprint, reward,...(gifts ? [tickets,gifts] : tickets ? [tickets] : [])]);
  const result = store.transactProfile(token,input.requestId,signature,p => {
    if (offered.chest && p.exchangeChestDay === rotation.day) fail("Сегодня этот сундук уже получен.",409);
    if (cost.currency) {
      if (p.wallet[cost.currency] < cost.amount) fail("Недостаточно валюты.",409);
      p.wallet[cost.currency] -= cost.amount;
      activity.spend(p,cost.currency,cost.amount,now);
    }
    spendSelection(p,rows);
    require("../progression/exchange-achievements").record(p, false);
    for (const [id,amount] of Object.entries(offered)) {
      if (id === "chest" || id === "secretChest") {
        const chest = chests.grant(p, id === "secretChest" ? "secret" : amount, now);
        if (input.destination === "open") {
          if (instantPrize) chest.secretPrize = instantPrize;
          else chests.act(p, "prepare", chest.id, now);
          chests.act(p, "open", chest.id, now, store.rouletteConfig);
          if (!instantPrize) require("../progression/chest-bonuses").opened(p, store.rouletteConfig, now, store.events, "clan");
          else require("../events/winter-bustle/workshop").gift(p,store.events,now);
        } else require("../progression/treasury-capacity").receive(p, chest.id, now);
        if (id === "chest") p.exchangeChestDay = rotation.day;
      }
      else if (id === "coins" || id === "crystals") credit(p.wallet,id,amount);
      else if (id === "greatness") credit(p,id,amount);
      else if (id === "vipHours") {
        p.account ||= require("../accounts/account-benefits").fresh();
        p.account.vipUntil = Math.max(now,p.account.vipUntil || 0);
        credit(p.account,"vipUntil",amount * 3600000);
      } else credit(p.inventory,id,amount);
    }
    clearExhausted(p,rows);
  },undefined,undefined,batch);
  return {...result,...resultFor(reward,tickets,gifts)};
}
module.exports = {view,exchange,ingredients,selection,spendSelection,clearExhausted};
