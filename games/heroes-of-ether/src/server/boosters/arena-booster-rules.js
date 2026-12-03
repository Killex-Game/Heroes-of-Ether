"use strict";
const { BOOSTERS, BOOSTER_RULES } = require("./booster-catalog");

// Values are stored in the units shown to the owner. Timing fields are milliseconds.
const parameters = {
  cooldownMs: ["Перезарядка", "мс", 50, 300000],
  flightMs: ["Предельное время полёта", "мс", 50, 30000],
  flightSpeed: ["Скорость полёта", "ед/с", 1, 1500],
  maxDistance: ["Предельная дальность полёта", "ед.", 1, 5000],
  durationMs: ["Длительность эффекта", "мс", 50, 180000],
  tickMs: ["Интервал действия", "мс", 50, 10000],
  amount: ["Прибавка массы", "ед. массы", 1, 10000],
  multiplier: ["Скорость под эффектом", "% от обычной", 1, 300, 100],
  speedBonus: ["Прибавка скорости", "%", 0, 200, 100],
  reach: ["Длина луча", "ед.", 1, 3000],
  minDrain: ["Минимальная сила луча за такт", "ед. массы", 1, 1000],
  maxDrain: ["Максимальная сила луча за такт", "ед. массы", 1, 1000],
  speedMultiplier: ["Скорость под лучом", "% от обычной", 1, 100, 100],
  minHitMass: ["Минимальная масса для деления", "ед. массы", 2, 10000],
  splitLimitDamage: ["Потеря массы при лимите частей", "%", 0, 100, 100],
  pieces: ["Частей после удара", "шт.", 2, 16],
  fraction: ["Сжигаемая масса", "%", 1, 100, 100],
  growthFraction: ["Прибавка массы за секунду", "%", 1, 100, 100],
  pushDistance: ["Дистанция отталкивания", "ед.", 1, 2000],
  pullSpeed: ["Скорость притяжения", "ед/с", 1, 2000],
  pullDistance: ["Дистанция притяжения", "ед.", 1, 2000],
  pullMs: ["Время притяжения", "мс", 50, 10000],
  fan: ["Ракет в залпе", "шт.", 1, 12],
  fanAngleDegrees: ["Угол залпа", "°", 1, 180],
  destroyAtOrBelowMass: ["Порог уничтожения части", "ед. массы", 2, 10000],
  baseFireFraction: ["Сжигаемая масса без боевого питомца", "%", 1, 100, 100],
  swordShare: ["Доля массы отлетающей части", "%", 1, 99, 100],
  scatterMass: ["Масса рассыпанного эфира", "ед. массы", 10, 2500],
};

const descriptions = {
  laser:"Луч следует за прицелом и переносит массу с каждой задетой части. У каждой части остаётся минимум 2 единицы. На время контакта луч замедляет обоих игроков. Ледяной щит защищает от луча.",
  nut:"При взрыве рассыпает природный эфир.",
  snowball:"Делит задетый шар как Ракета и накладывает Заморозку.",
  ice_shield:"Защищает от вражеских эффектов и накладывает Заморозку на приблизившихся соперников.",
  rose:"Превращает игрока в белого голубя, снимает эффекты Торта и Пасхального яйца, даёт +5% к опыту арены и положительным бустерам.",
  magician_card:"При попадании накладывает три разных случайных эффекта. Клановый щит отражает карту.",
  easter_egg:"Периодически увеличивает массу каждой своей части.",
  speed:"Временно ускоряет игрока.",
  colorful_shield:"Защищает от негативных бустеров.",
  sphere:"Защищает от негативных бустеров.",
  golden_shield:"Защищает от негативных бустеров и ускоряет игрока.",
  freeze:"Замедляет задетого соперника.",
  hook:"Притягивает соперника.",
  harpoon:"Притягивает игрока в направлении выстрела.",
  web:"Обездвиживает соперника. После приземления остаётся ловушкой.",
  stone:"Путает направление движения и броска бустеров. После приземления остаётся ловушкой, которая действует и на тебя.",
  rocket:"Делит задетую часть на три части. При достижении лимита частей снимает массу.",
  glove:"Отталкивает задетого игрока.",
  mine:"Делит задетую часть. После приземления остаётся ловушкой.",
  axe:"Делит задетую часть. При достижении лимита частей снимает массу.",
  knuckles:"Делит соперника до лимита его частей. При попадании в щит рикошетит и может поразить других игроков.",
  poison:"Сжигает массу задетого соперника за время действия яда.",
  mega_poison:"Сжигает массу задетого соперника за время действия яда.",
  lock:"Временно запрещает поглощать игроков и еду.",
  sponge:"Запускает обычное соединение текущих частей без ожидания.",
  fire:"Пронзает щиты. Активный боевой питомец задаёт свой процент поджога. Усиления и сопротивление изменяют урон. При достижении порога часть сгорает.",
  cake:"Каждую секунду добавляет массу задетому игроку.",
  warheads:"Выпускает веер ракет. Каждая делит задетую часть на 80%, 10% и 10%.",
  vortex:"Все твои части притягивают соперников и еду вокруг. Щит защищает игрока.",
  awl:"Снимает щит с соперника.",
  clan_shield:"Отражает летящие снаряды и поглощает установленные ловушки. Огонь пробивает щит, Шило снимает.",
  fire_sword:"Делит задетый шар на две части. Одна из них отлетает по ходу удара. Клановый щит отражает меч.",
};
const fields = [];
const settingsByItem = new Map();
for (const item of BOOSTERS.values()) {
  if (!item.ready || item.kind === "potion") continue;
  const entries = [];
  for (const [key, [label, unit, lower, upper, scale = 1]] of Object.entries(parameters)) {
    if (key === "flightMs" && item.kind === "laser") continue;
    let value = item[key];
    if (key === "flightSpeed" && item.kind !== "laser" && item.flightMs) value ??= BOOSTER_RULES.FLIGHT_SPEED;
    if (value === undefined) continue;
    const min = key === "multiplier" && item.kind === "speed" ? 100 : lower;
    const max = key === "multiplier" && (item.kind === "slow" || item.id === "snowball") ? 100 : upper;
    const field = Object.freeze({id:"booster_" + item.id + "_" + key, label, unit, min, max,
      initial:Math.round(value * scale), group:"boosters", section:item.name});
    fields.push(field);
    entries.push({key, field, scale});
  }
  settingsByItem.set(item.id, entries);
}
Object.freeze(fields);

function validateValues(values) {
  if (values.booster_laser_minDrain > values.booster_laser_maxDrain)
    throw Error("Минимальная сила Лазера превышает максимальную.");
  for (const id of ["poison", "mega_poison", "easter_egg", "laser"]) {
    if (values["booster_" + id + "_tickMs"] > values["booster_" + id + "_durationMs"])
      throw Error("Интервал действия превышает длительность эффекта: " + BOOSTERS.get(id).name + ".");
  }
}
const cache = new WeakMap();
function catalogFor(values) {
  if (!values) return BOOSTERS;
  if (cache.has(values)) return cache.get(values);
  let catalog = BOOSTERS;
  for (const [id, entries] of settingsByItem) {
    let item;
    for (const {key, field, scale} of entries) {
      const value = values[field.id] ?? field.initial;
      if (value === field.initial) continue;
      if (!item) item = {...BOOSTERS.get(id)};
      item[key] = value / scale;
    }
    if (!item) continue;
    if (item.kind === "laser") item.flightMs = item.durationMs;
    const summary = entries.map(({field}) =>
      field.label + " " + (values[field.id] ?? field.initial) + " " + field.unit + ".").join(" ");
    item.effect = item.usage = (descriptions[id] || "Добавляет массу главной части игрока.") + " " + summary;
    if (catalog === BOOSTERS) catalog = new Map(BOOSTERS);
    catalog.set(id, Object.freeze(item));
  }
  cache.set(values, catalog);
  return catalog;
}
// Reuse one delta for every connected ordinary arena client after an owner edit.
function catalogUpdate(previous, current, revision) {
  if (previous === current) return null;
  const items = [];
  for (const item of current.values()) {
    const old = previous.get(item.id);
    if (item === old || (item.usage === old.usage && item.effect === old.effect &&
      item.cooldownMs === old.cooldownMs && item.durationMs === old.durationMs && item.flightMs === old.flightMs)) continue;
    items.push({id:item.id, usage:item.usage, effect:item.effect, cooldownMs:item.cooldownMs,
      durationMs:item.durationMs, flightMs:item.flightMs});
  }
  return items.length ? {type:"boosterCatalogUpdate",revision,items} : null;
}
module.exports = { fields, validateValues, catalogFor, catalogUpdate };
