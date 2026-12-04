"use strict";
const slots = require("../../../../public/shared/quick-slot-rules");
const { BOOSTERS, BoosterError, boosterRarity } = require("../../boosters/booster-catalog");
const accounts = require("../../accounts/account-benefits");

const items = [...BOOSTERS.values()].filter(item => item.ready && item.kind !== "potion");
const catalog = new Map(items.map(item => [item.id, item]));

function selected(profile) {
  const saved = profile.quickSlots ?? profile.jokerSlots ?? [];
  return slots.keys.map((_, i) => catalog.has(saved[i]) && profile.inventory?.[saved[i]] > 0 ? saved[i] : null);
}

const rulesForItem = item => ({id:item.id,name:item.name,icon:item.icon,tier:boosterRarity(item),level:item.useLevel || 1});
const descriptions = new Map(items.map(item=>[item.id,rulesForItem(item)]));
function describe(item,profile) {
  return {...descriptions.get(item.id),count:profile.inventory[item.id]||0,allowed:slots.itemAllowed(item,profile.level)};
}
function equippedSlot(profile, account, equipped, key, index) {
  return {key, id:equipped[index] || null, unlocked:slots.unlocked(index, account, profile.level)};
}
function equippedSlots(profile, account, equipped) {
  return slots.keys.map((key,index) => equippedSlot(profile, account, equipped, key, index));
}
function appendBattleSlots(list, profile, account, actor, activeCatalog) {
  for (const [index,key] of slots.keys.entries()) {
    const slot = equippedSlot(profile, account, actor.equipped, key, index);
    const definition = catalog.get(slot.id);
    if (definition) {
      Object.assign(slot, descriptions.get(slot.id));
      slot.count = profile.inventory[slot.id] || 0;
      slot.allowed = slots.itemAllowed(definition, profile.level);
    } else slot.count = 0;
    slot.cooldownMs = activeCatalog.get(slot.id)?.cooldownMs || 0;
    slot.readyAt = actor.itemReady[slot.id] || 0;
    slot.index = index;
    list.push(slot);
  }
}
function view(profile, at, equipped = selected(profile)) {
  return {
    slots:equippedSlots(profile,accounts.benefits(profile,at),equipped),
    items:items.filter(item=>profile.inventory?.[item.id]>0 || equipped.includes(item.id)).map(item=>describe(item,profile)),
  };
}

function equip(profile, index, id, at) {
  const account = accounts.benefits(profile, at);
  if (!Number.isInteger(index) || !slots.unlocked(index, account, profile.level))
    throw new BoosterError("Слот G открывается с 12 уровня, слот H доступен с Premium.", 409);
  const current = selected(profile);
  if (id !== null) {
    const item = catalog.get(id);
    if (!item || !slots.itemAllowed(item, profile.level) || !(profile.inventory[id] > 0))
      throw new BoosterError("Выбери доступный бустер из своего инвентаря.", 409);
    const previous = current.indexOf(id);
    if (previous >= 0 && previous !== index) {
      current[previous] = slots.unlocked(previous, account, profile.level) ? current[index] : null;
    }
  }
  current[index] = id;
  profile.quickSlots = current;
  delete profile.jokerSlots;
}

function equippedItem(profile, equipped, index, at) {
  const item = catalog.get(equipped[index]);
  if (!Number.isInteger(index) || !slots.unlocked(index, accounts.benefits(profile, at), profile.level) ||
      !slots.itemAllowed(item, profile.level))
    throw new BoosterError("В этом слоте нет доступного бустера.", 409);
  return item;
}

module.exports = { catalog, selected, describe, equippedSlots, appendBattleSlots, view, equip, equippedItem };
