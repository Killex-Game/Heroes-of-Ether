"use strict";
const {randomUUID} = require("node:crypto");
const {BoosterError} = require("../boosters/booster-catalog");
const identity = require("../../../public/shared/player-identity");
const catalog = require("../../../public/shared/skin-collection-preview");

const empty = Object.freeze({revision:0, packs:[], hidden:[]});
const read = world => world.administration?.avatarPacks || empty;
const builtins = new Map(identity.allSkins.map(s => [s.id, s]));
const reject = (text, status = 400) => { throw new BoosterError(text,status); };
const customId = id => typeof id === "string" && /^pack-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
const title = value => typeof value === "string" && value.trim().length > 0 && value.trim().length <= 64;

function normalize(input) {
  if (!title(input.name) || !["coins","crystals","bucks"].includes(input.currency) ||
      !Number.isSafeInteger(input.price) || input.price < 1 || input.price > 1000000000 ||
      !Array.isArray(input.members) || input.members.length < 1 || input.members.length > 12)
    reject("Укажи название, цену и от 1 до 12 аватарок.");
  const ids = new Set();
  const members = input.members.map(member => {
    if (!member || ids.has(member.id)) reject("Аватарки в наборе должны быть разными.");
    ids.add(member.id);
    const skin = builtins.get(member.id);
    if (skin) return {id:skin.id, name:skin.name};
    if (!identity.uploadedSkin(member.id) || !title(member.name)) reject("Выбери портрет и укажи его название.");
    return {id:member.id, name:member.name.trim()};
  });
  return {name:input.name.trim(), currency:input.currency, price:input.price, members};
}
function storefront(world) {
  const {packs, hidden, revision} = read(world);
  return {revision, packs:packs.filter(p => p.listed), hidden};
}
function adminView(world) {
  const state = read(world);
  const portraits = new Map(identity.allSkins.map(s => [s.id,{id:s.id,name:s.name,image:identity.skinSource(s,128)}]));
  for (const pack of state.packs) for (const m of pack.members) {
    if (!portraits.has(m.id)) portraits.set(m.id,{...m,image:identity.skinSource(m.id,128)});
  }
  return {...state, portraits:[...portraits.values()], builtins:catalog.collections.map(({id,name})=>({id,name}))};
}
async function apply(store, access, actor, input, media) {
  if (!access.isOwner(actor)) reject("Изменять наборы может только владелец.",403);
  if (!input || !customId(input.id) && !catalog.get(input.id)) reject("Неизвестный набор.");
  let definition;
  if (input.action === "save" && customId(input.id)) {
    definition = normalize(input);
    for (const member of definition.members) {
      if (identity.uploadedSkin(member.id) && !await media.exists(identity.skinSource(member.id))) reject("Сначала загрузи портрет.");
    }
  } else if (input.action !== "visibility" || typeof input.listed !== "boolean") reject("Некорректное изменение набора.");
  // Re-read after image checks so concurrent saves cannot overwrite a newer catalog.
  const state = read(store.data), prior = state.packs.find(p => p.id === input.id);
  if (state.revision !== input.revision) reject("Каталог изменился. Обнови список наборов.",409);
  let {packs,hidden} = state;
  if (definition) {
    const pack = {...definition,id:input.id,listed:prior?.listed || false,version:(prior?.version || 0)+1};
    packs = prior ? packs.map(p => p === prior ? pack : p) : [...packs,pack];
  } else if (prior) {
    packs = packs.map(p => p === prior ? {...p,listed:input.listed,version:p.version+1} : p);
  } else if (catalog.get(input.id)) {
    hidden = hidden.filter(id => id !== input.id);
    if (!input.listed) hidden.push(input.id);
  } else reject("Набор не найден.",404);
  const next = {revision:state.revision+1,packs,hidden};
  const admin = store.data.administration || {version:1, audit:[], receipts:{}};
  const at = store.now();
  const entry = {id:randomUUID(), at, actorId:actor.id, targetId:input.id,
    targetName:definition?.name || prior?.name || catalog.get(input.id).name, action:"avatarPacks",
    label:"Наборы аватарок", reason:definition ? "Сохранение набора" : input.listed ? "Размещение в магазине" : "Снятие с витрины"};
  store.save({...store.data, administration:{...admin,avatarPacks:next,audit:[...admin.audit,entry]}},at);
  return adminView(store.data);
}
module.exports = {read,storefront,adminView,apply,customId};
