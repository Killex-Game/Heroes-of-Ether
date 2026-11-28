"use strict";
const { DEFAULT_REWARDS } = require("./achievement-stages");

const definitions = [
  { id: "exchange_deals", name: "Первая сделка", unit: "обменов",
    thresholds: [1, 10, 50, 150, 300], description: "Совершать обмены в Обменнике." },
  { id: "exchange_secrets", name: "Хранитель секретов", unit: "сундуков",
    thresholds: [1, 3, 10, 25, 50], description: "Открывать секретные сундуки в Сокровищнице." },
];
function validate(p) {
  if (p.exchangeProgress === undefined) return;
  const counters = p.exchangeProgress;
  if (!counters || definitions.some(d => !Number.isSafeInteger(counters[d.id]) || counters[d.id] < 0) ||
      counters.exchange_secrets > counters.exchange_deals) throw Error("Повреждены счётчики обменника.");
}
function record(p, secret, onlySecret = false) {
  const counters = p.exchangeProgress ||= { exchange_deals: 0, exchange_secrets: 0 };
  for (const d of definitions) {
    if ((d.id === "exchange_secrets" && !secret) || (d.id === "exchange_deals" && onlySecret)) continue;
    const value = ++counters[d.id];
    const crossed = d.thresholds.indexOf(value);
    if (crossed !== -1) p.greatness += DEFAULT_REWARDS[crossed];
  }
  if (!Number.isSafeInteger(p.greatness)) throw Error("Переполнение величия.");
  validate(p);
}
function view(p) {
  return definitions.map(d => {
    const value = p.exchangeProgress?.[d.id] || 0;
    return { ...d, category: "economy", available: true, exception: true, cumulative: true,
      value, rewards: DEFAULT_REWARDS, claimed: d.thresholds.filter(n => value >= n).length };
  });
}
module.exports = { record, opened: p => record(p, true, true), view, validate };

