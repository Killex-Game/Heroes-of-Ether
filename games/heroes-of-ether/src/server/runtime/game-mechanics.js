"use strict";
const alchemy = require("../../../public/shared/alchemy-rules");
const weapons = require("../events/joker-and-magician/joker-weapons");
const physics = require("../arena/physics-rules");
const boosterRules = require("../boosters/arena-booster-rules");
const {BOOSTERS} = require("../boosters/booster-catalog");
const petSkills = Object.values(require("../../../public/shared/pet-rules").abilities);
const damaging = Object.entries(weapons).filter(([,rule]) => rule.damage > 0);
const damageKey = id => "damage_" + id;
function damageField([id, rule]) {
  const item = BOOSTERS.get(id) ?? petSkills.find(s => s.id === id);
  let unit = "ОЗ за попадание";
  if (item.fan) unit = "ОЗ за одну ракету в залпе";
  if (rule.ticks) unit = `ОЗ за такт, ${rule.ticks} тактов по ${rule.period / 1000} с`;
  if (rule.channel) unit = `ОЗ за ${rule.period} мс контакта с частью босса`;
  return [damageKey(id), item.name, unit, 0, 1000000, rule.damage, "damage"];
}

// Values in the persisted document use the units displayed in the editor.
const fields = [
  ["exchangeCost", "Стоимость обмена", "природного эфира", 1, 10000000, alchemy.NATURAL_PER_EXCHANGE, "generator"],
  ["exchangeYield", "Выдача за обмен", "концентрированного эфира", 1, 10000, alchemy.CONCENTRATED_PER_EXCHANGE, "generator"],
  ["jokerHealth", "Здоровье Джокера", "ОЗ", 1, 10000000, 384000, "joker"],
  ["jokerStartMass", "Масса игрока при входе и возрождении", "ед. массы", 100, 10000, 1000, "joker"],
  ["jokerWaitSeconds", "Ожидание сбора", "с", 1, 600, 60, "joker"],
  ["jokerFightSeconds", "Продолжительность боя", "с", 5, 3600, 300, "joker"],
  ["jokerCastSeconds", "Интервал массового заклинания", "с", 1, 600, 30, "joker"],
  ...damaging.map(damageField),
].map(([id, label, unit, min, max, initial, group]) => Object.freeze({id, label, unit, min, max, initial, group}));
fields.push(...physics.fields, ...boosterRules.fields);
Object.freeze(fields);
const defaults = Object.freeze(Object.fromEntries(fields.map(field => [field.id, field.initial])));
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const projections = new WeakMap();
function inRange(value, field) {
  if (!Number.isFinite(value) || value < field.min || value > field.max) return false;
  const step = field.step ?? 1;
  if (Number.isInteger(step)) return Number.isSafeInteger(value) && (value - field.min) % step === 0;
  const units = (value - field.min) / step;
  return Math.abs(units - Math.round(units)) <= 8 * Number.EPSILON * Math.max(1, Math.abs(value / step));
}
function validateCombination(settings) {
  const problem = physics.validateCombination(settings);
  if (problem) throw Error(problem);
  boosterRules.validateValues(settings);
}
function validate(saved) {
  if (saved === undefined) return;
  if (!record(saved) || saved.version !== 1 || !Number.isSafeInteger(saved.revision) || saved.revision < 1 ||
      !record(saved.values) || Object.keys(saved.values).some(id => !Object.hasOwn(defaults, id)) ||
      !fields.every(f => Object.hasOwn(saved.values, f.id) ? inRange(saved.values[f.id], f) : !["generator","joker"].includes(f.group)))
    throw Error("Повреждены настройки игровых механик.");
  validateCombination({...defaults, ...saved.values});
}
function values(world) {
  const saved = world?.administration?.studioMechanics?.values;
  if (!saved) return defaults;
  if (!projections.has(saved)) projections.set(saved, Object.freeze({...defaults, ...saved}));
  return projections.get(saved);
}
function battleWeapons(settings) {
  let table = weapons;
  for (const [id, rule] of damaging) {
    const damage = settings[damageKey(id)] ?? rule.damage;
    if (damage === rule.damage) continue;
    if (table === weapons) table = {...weapons};
    table[id] = {...rule, damage};
  }
  return table;
}
module.exports = { fields, defaults, record, inRange, validateCombination, validate, values, battleWeapons };
