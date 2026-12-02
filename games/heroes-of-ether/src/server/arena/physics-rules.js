"use strict";

// Times are measured by the authoritative simulation. Speeds use world coordinates.
const fields = [
  ["physics", "baseSpeed", "Скорость при массе до 10", "ед. поля/с", 1, 500, 83.3, 0.1],
  ["physics", "minSpeed", "Минимальная скорость от массы", "ед. поля/с", 1, 500, 35, 0.1],
  ["physics", "speedMassExponent", "Степень замедления с ростом массы", "показатель", 0, 1, 0.1, 0.01],
  ["physics", "splitImpulse", "Начальный толчок части при делении", "ед. поля/такт", 0, 100, 20.7, 0.1],
  ["physics", "mergeDelayMs", "Задержка слияния частей игрока", "мс", 0, 120000, 30000],
  ["physics", "feedSpeed", "Скорость выброса массы на W", "ед. поля/с", 1, 2000, 420],
  ["physics", "feedCooldownMs", "Интервал выброса массы на W", "мс", 50, 10000, 200],
  ["physics", "spawnProtectionMs", "Защита при появлении на обычной арене", "мс", 0, 60000, 2000],
  ["mass", "baseStartMass", "Начальная масса без статусов", "ед. массы", 2, 5000, 20],
  ["mass", "vipStartMass", "Начальная масса VIP", "ед. массы", 2, 5000, 50],
  ["mass", "premiumStartMass", "Начальная масса Premium", "ед. массы", 2, 5000, 100],
  ["mass", "massLimit25", "Предел массы одного шара до 25 уровня", "ед. массы", 2, 30000, 5000],
  ["mass", "massLimit120", "Предел массы одного шара на уровнях 26-120", "ед. массы", 2, 30000, 18000],
  ["mass", "massLimit500", "Предел массы одного шара на уровнях 121-500", "ед. массы", 2, 30000, 24000],
  ["mass", "massLimitAbove500", "Предел массы одного шара с 501 уровня", "ед. массы", 2, 30000, 30000],
  ["mass", "minSplitMass", "Минимальная масса шара для деления", "ед. массы", 4, 5000, 4],
  ["mass", "feedMass", "Масса одной выбрасываемой частицы", "ед. массы", 1, 100, 5],
  ["mass", "absorptionGainPercent", "Получаемая доля массы поглощённого шара", "%", 0, 100, 80],
].map(([group, id, label, unit, min, max, initial, step = 1]) =>
  Object.freeze({id, group, label, unit, min, max, initial, step}));
Object.freeze(fields);
const defaults = Object.freeze(Object.fromEntries(fields.map(f => [f.id, f.initial])));
const projections = new WeakMap();

// Store writes replace the settings document. All rooms of one revision share the small projection.
function fromSettings(settings) {
  if (!settings || settings === defaults) return defaults;
  const cached = projections.get(settings);
  if (cached) return cached;
  const values = Object.fromEntries(fields.map(f => [f.id, settings[f.id] ?? f.initial]));
  const result = fields.some(f => values[f.id] !== f.initial) ? Object.freeze(values) : defaults;
  projections.set(settings, result);
  return result;
}
function forWorld(world) {
  return fromSettings(world?.administration?.studioMechanics?.values);
}
function validateCombination(rules) {
  if (rules.minSpeed > rules.baseSpeed)
    return "Минимальная скорость не может превышать скорость шара при массе до 10.";
  if (rules.massLimit25 > rules.massLimit120 || rules.massLimit120 > rules.massLimit500 ||
      rules.massLimit500 > rules.massLimitAbove500)
    return "Предел массы шара не может уменьшаться с ростом уровня.";
  if (rules.baseStartMass > rules.massLimit25 || rules.vipStartMass + rules.premiumStartMass > rules.massLimit25)
    return "Предел первого диапазона уровней должен вмещать начальную массу, в том числе при совмещении VIP и Premium.";
  return null;
}
function startMass(rules, account) {
  // Some embedded sessions only supply an explicit starting mass.
  if (account && !("vip" in account) && !("premium" in account) && Number.isSafeInteger(account.startMass))
    return account.startMass;
  return (account?.vip ? rules.vipStartMass : 0) + (account?.premium ? rules.premiumStartMass : 0) ||
    rules.baseStartMass;
}
module.exports = {fields, defaults, fromSettings, forWorld, validateCombination, startMass};
