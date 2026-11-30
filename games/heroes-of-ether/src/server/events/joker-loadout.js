"use strict";
const slots = require("../../../public/shared/quick-slot-rules");
const { BOOSTERS, BoosterError, boosterRarity } = require("../boosters/booster-catalog");
const accounts = require("../accounts/account-benefits");

const weapons = require("./joker-weapons");
const items = [...BOOSTERS.values()].filter(item => item.ready &&
  (Object.hasOwn(weapons, item.id) || ["mass", "speed", "shield"].includes(item.kind)));
const catalog = new Map(items.map(item => [item.id, item]));

function selected(profile) {
  const saved = profile.jokerSlots ?? profile.quickSlots ?? [];
  return slots.keys.map((_, i) => catalog.has(saved[i]) && profile.inventory?.[saved[i]] > 0 ? saved[i] : null);
}

function view(profile, at, equipped = selected(profile)) {
  const benefits = accounts.benefits(profile, at);
  return {
    slots: slots.keys.map((key, i) => ({ key, id: equipped[i] || null,
      unlocked: slots.unlocked(i, benefits, profile.level) })),
    items: items.filter(item => profile.inventory?.[item.id] > 0 || equipped.includes(item.id))
      .map(item => ({ id: item.id, name: item.name, icon: item.icon, tier: boosterRarity(item), count: profile.inventory[item.id] || 0,
        allowed: slots.itemAllowed(item, profile.level), level: item.useLevel || 1 })),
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
  profile.jokerSlots = current;
}

function equippedItem(profile, equipped, index, at) {
  const item = catalog.get(equipped[index]);
  if (!Number.isInteger(index) || !slots.unlocked(index, accounts.benefits(profile, at), profile.level) ||
      !slots.itemAllowed(item, profile.level))
    throw new BoosterError("В этом слоте нет доступного бустера.", 409);
  return item;
}

module.exports = { catalog, selected, view, equip, equippedItem };
