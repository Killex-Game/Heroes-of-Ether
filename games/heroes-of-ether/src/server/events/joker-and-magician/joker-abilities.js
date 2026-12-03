"use strict";
const pets = require("../../pets/arena-pets");
const rules = require("../../../../public/shared/pet-rules");
const accessories = require("../../arena/accessory-abilities");
const turbo = require("../../arena/turbo-ability");
const { benefits } = require("../../accounts/account-benefits");
const { boosterLimitForLevel } = require("../../arena/arena-simulation");
const { BOOSTERS } = require("../../boosters/booster-catalog");
const loadout = require("./joker-loadout");

function start(p, profile, now) {
  p.level = profile.level;
  p.account = benefits(profile, now);
  p.boosterItemReadyAt = p.itemReady;
  turbo.reset(p, now);
  pets.start(p, profile, now, now);
  accessories.start(p, profile);
}
function limit(profile, now) {
  return boosterLimitForLevel(profile.level) + benefits(profile, now).slotBonus;
}
function specialSlots(p, now, catalog = BOOSTERS) {
  const result = [], pet = p.pet;
  if (pet) {
    const add = (key, kind) => result.push({ ...rules.abilities[kind], key, count: pet.stock[kind],
      cooldownMs: rules.ABILITY_COOLDOWN_MS, readyAt: Math.max(pet.readyAt[kind] || 0, kind === "fire" ? p.itemReady.fire || 0 : 0), kind });
    if (["drakosha","manya"].includes(pet.id)) add("Q","fire");
    add("R",pet.id === "zaya" ? "carrot" : pet.stock.claw > 0 ? "claw" : "glove");
  }
  const stock = p.accessoryAbilities?.stock || [];
  const charge = stock.find(s=>s.count>0) || stock[0];
  if (charge) {
    const item = catalog.get(charge.boosterId);
    result.push({ key:"E", id:item.id,name:item.name,icon:item.icon,count:charge.count,cooldownMs:item.cooldownMs,readyAt:p.itemReady[item.id]||0 });
  }
  const t = turbo.view(p,now);
  result.push({key:"T",id:"turbo",name:"Турбо",unlocked:t.totalMs>0,icon:"assets/boosters/turbo/icon.svg",
    count:Math.ceil(t.remainingMs/1000),active:t.active,sequence:t.sequence});
  return result;
}
function hud(p,profile,now,catalog=BOOSTERS) {
  const account=benefits(profile,now), max=boosterLimitForLevel(profile.level)+account.slotBonus;
  const special=specialSlots(p,now,catalog);
  const list=loadout.equippedSlots(profile,account,p.equipped).map((slot,i)=>{
    const definition=loadout.catalog.get(slot.id);
    const item=definition && loadout.describe(definition,profile);
    return {...slot,...item,count:Math.min(item?.count||0,Math.max(0,max-(p.uses[slot.id]||0))),
      cooldownMs: catalog.get(slot.id)?.cooldownMs || 0, readyAt:p.itemReady[slot.id]||0,index:i};
  });
  return [...special.filter(s=>s.key!=="T"),...list,...special.filter(s=>s.key==="T")];
}
function useSpecial(p,key,item,now) {
  if(key==="E"){
    p.accessoryAbilities.stock.find(s=>s.count>0).count--;
  }else{
    p.pet.stock[item.kind]--;
    p.pet.readyAt[item.kind]=now+rules.ABILITY_COOLDOWN_MS;
    if(item.kind==="fire")p.itemReady.fire=p.pet.readyAt.fire;
  }
}
const petItems = new Map(Object.entries(rules.abilities).map(([kind,item]) => [item.id,
  {...item,...(kind==="carrot"?{kind:"mass",amount:500}:pets.projectile(kind)), cooldownMs:rules.ABILITY_COOLDOWN_MS}]));
function itemFor(id, catalog = BOOSTERS) {
  const item = catalog.get(id);
  if (item) return item;
  const pet = petItems.get(id);
  if (catalog === BOOSTERS || !pet?.pet) return pet;
  const kind = id.slice(4);
  return {...pet, ...pets.projectile(kind, undefined, catalog)};
}
module.exports = { start, limit, hud, specialSlots, useSpecial, itemFor, pets, turbo };
