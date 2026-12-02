"use strict";
const {BOOSTERS, BoosterError, publicCatalog} = require("../boosters/booster-catalog");
const {gifts} = require("../profiles/gift-catalog");
const exchange = require("./exchange-catalog");

const domains = ["booster", "gift", "exchange"];
const currencies = ["coins", "crystals", "bucks"];
const customId = /^studio-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const maxCustom = 128;
const original = {booster: new Map(), gift: new Map(), exchange: new Map()};
const rewards = new Map([
  ["coins", {id:"coins", name:"Монеты", icon:"assets/menu-icons/128/currency_coins.webp"}],
  ["crystals", {id:"crystals", name:"Кристаллы", icon:"assets/menu-icons/128/currency_crystals.webp"}],
]);
for (const item of BOOSTERS.values()) {
  if (item.ready) rewards.set(item.id, {id:item.id, name:item.name, icon:item.icon, usage:item.usage});
}
for (const item of publicCatalog().items.filter(item => item.purchasable)) {
  original.booster.set(item.id, {name:item.name, currency:item.price.currency, price:item.price.amount,
    purchaseLevel:item.purchaseLevel});
}
for (const gift of gifts) original.gift.set(gift.id, {name:gift.name, currency:gift.currency, price:gift.price});
for (let weekday = 0; weekday < 7; weekday++) {
  for (const item of exchange.offerList(weekday).filter(item => !item.reward.chest)) {
    original.exchange.set(item.id, {name:item.name, weekday, currency:item.cost.currency || "boosters",
      price:item.cost.amount, rewards:Object.entries(item.reward).map(([id, amount]) => ({id, amount}))});
  }
}
function fail(message, status = 400) { throw new BoosterError(message, status); }
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
function fields(value, allowed) {
  if (!record(value) || Object.keys(value).some(key => !allowed.includes(key))) fail("Неизвестное поле каталога.");
}
function plain(value, min, max) {
  if (typeof value !== "string" || value.trim().length < min || value.length > max ||
      /[\x00-\x1f\x7f<>]/u.test(value)) fail("Проверь длину и символы текста.");
  return value.trim();
}
function normalize(domain, value, customGift = false) {
  const allowed = ["currency", "price"];
  if (domain === "booster") allowed.push("purchaseLevel");
  if (domain === "exchange") allowed.push("name", "weekday", "rewards");
  if (customGift) allowed.push("name","description","iconId");
  fields(value, allowed);
  const costs = domain === "exchange" ? [...currencies, "boosters"] : currencies;
  if (!costs.includes(value.currency) || !integer(value.price, 1, 1000000)) fail("Проверь валюту и цену от 1 до 1 000 000.");
  const result = {currency:value.currency, price:value.price};
  if (domain === "booster") {
    if (!integer(value.purchaseLevel, 1, 1000)) fail("Уровень покупки должен быть от 1 до 1 000.");
    return {...result, purchaseLevel:value.purchaseLevel};
  }
  if (domain === "gift") {
    if (!customGift) return result;
    if (!original.gift.has(value.iconId)) fail("Выбери иконку из каталога подарков.");
    return {...result, name:plain(value.name,1,80), description:plain(value.description,1,240), iconId:value.iconId};
  }
  if (!integer(value.weekday, -1, 6)) fail("Выбери день недели или ежедневный показ.");
  if (value.currency === "boosters" && value.price % 10) fail("Цена в бустерах должна делиться на 10.");
  const name = plain(value.name, 1, 80);
  if (!Array.isArray(value.rewards) || !integer(value.rewards.length, 1, 8)) fail("В составе должно быть от 1 до 8 наград.");
  const seen = new Set();
  const list = value.rewards.map(row => {
    fields(row, ["id","amount"]);
    if (!rewards.has(row.id) || seen.has(row.id) || !integer(row.amount, 1, 1000000))
      fail("Выбери разные награды и укажи количество от 1 до 1 000 000.");
    seen.add(row.id);
    return {id:row.id, amount:row.amount};
  });
  return {...result, name, weekday:value.weekday, rewards:list};
}
const empty = Object.freeze({version:1, revision:0, booster:{}, gift:{}, exchange:{}});
const state = world => world?.administration?.studioCatalog || empty;
function definition(current, domain, id) {
  const base = original[domain].get(id);
  const override = Object.hasOwn(current[domain], id) && current[domain][id];
  if (!base && !override) return null;
  return {id, ...base, ...override, custom:!base, hidden:!!override?.hidden, revision:override?.revision || 0};
}
function validate(world) {
  const data = world?.administration?.studioCatalog;
  if (data === undefined) return;
  fields(data, ["version","revision",...domains]);
  if (data.version !== 1 || !integer(data.revision,1,Number.MAX_SAFE_INTEGER)) fail("Повреждена версия каталога.");
  for (const domain of domains) {
    const table = data[domain];
    if (!record(table) || Object.keys(table).length > original[domain].size + (domain === "booster" ? 0 : maxCustom))
      fail("Повреждён список товаров каталога.");
    let custom = 0;
    for (const [id, row] of Object.entries(table)) {
      if (!original[domain].has(id)) {
        if (domain === "booster" || !customId.test(id) || ++custom > maxCustom) fail("Неизвестный идентификатор товара.");
      }
      if (!record(row) || typeof row.hidden !== "boolean" || !integer(row.revision, 1, data.revision))
        fail("Повреждена запись каталога.");
      const {hidden, revision, ...values} = row;
      normalize(domain, values, domain === "gift" && !original.gift.has(id));
    }
  }
}
function checkRevision(value) {
  if (value !== undefined && !integer(value, 1, Number.MAX_SAFE_INTEGER)) fail("Неверная версия предложения.");
}
function quote(override, offeredRevision) {
  if (override?.hidden) fail("Предложение снято с продажи.", 409);
  if ((offeredRevision === undefined ? 0 : offeredRevision) !== (override?.revision || 0))
    fail("Предложение изменилось. Открой магазин заново.", 409);
}
function boostersForShop(world, catalog) {
  const mechanicsRevision = world?.administration?.studioMechanics?.revision;
  if (mechanicsRevision) catalog = {...catalog, mechanicsRevision};
  const settings = state(world);
  if (!settings.revision) return catalog;
  return {...catalog, studioRevision:settings.revision, items:catalog.items.map(item => {
    const offer = settings.booster[item.id];
    return offer ? {...item, price:{...item.price, currency:offer.currency, amount:offer.price},
      purchaseLevel:offer.purchaseLevel, shopHidden:offer.hidden, purchasable:!offer.hidden,
      offerRevision:offer.revision} : item;
  })};
}
function giftsForShop(world, catalog) {
  const settings = state(world).gift;
  const ids = Object.keys(settings);
  if (!ids.length) return catalog;
  const custom = ids.filter(id => !original.gift.has(id)).map(id => require("../profiles/gift-catalog").find(world,id));
  const firstEffect = catalog.findIndex(item => item.category !== "decorative");
  const display = custom.length ? [...catalog.slice(0,firstEffect),...custom,...catalog.slice(firstEffect)] : catalog;
  return display.flatMap(item => {
    const offer = settings[item.id];
    if (offer?.hidden) return [];
    return [offer ? {...item, price:offer.price, currency:offer.currency, offerRevision:offer.revision} : item];
  });
}
function rotation(now, world) {
  const settings = require("../runtime/game-mechanics").values(world);
  const catalog = require("../boosters/arena-booster-rules").catalogFor(settings);
  const baseline = exchange.rotation(now, catalog), table = state(world).exchange;
  if (!Object.keys(table).length) return baseline;
  const weekday = (new Date(now + 3 * 3600000).getUTCDay() + 6) % 7;
  const altered = new Map();
  for (const [id, row] of Object.entries(table)) {
    if (row.hidden || (row.weekday !== -1 && row.weekday !== weekday)) continue;
    const reward = Object.fromEntries(row.rewards.map(r => [r.id, r.amount]));
    const artwork = row.rewards.map(r => {
      const item = catalog.get(r.id) || rewards.get(r.id);
      return {icon:item.icon, count:r.amount, ...(item.usage && {hint:{name:item.name, usage:item.usage}})};
    });
    altered.set(id, {id, name:row.name, cost:{amount:row.price, ...(row.currency !== "boosters" && {currency:row.currency})},
      reward, icon:artwork[0].icon, artwork, description:exchange.describe(reward), offerRevision:row.revision});
  }
  const offers = baseline.offers.flatMap(offer => {
    if (!Object.hasOwn(table, offer.id)) return [offer];
    const updated = altered.get(offer.id);
    altered.delete(offer.id);
    return updated ? [updated] : [];
  });
  return {...baseline, offers:[...offers, ...altered.values()]};
}
module.exports = {domains, original, rewards, maxCustom, state, definition, normalize, validate, fields, integer, plain,
  fail, checkRevision, quote, boostersForShop, giftsForShop, rotation};
