"use strict";
const { DEFAULT_REWARDS } = require("../progression/achievement-stages");

// Each degree starts a fresh counter, as in the other event achievements.
const entries = [
  ["pursuit", "По следу Джокера", "боёв", [1, 4, 15, 30, 75], "Участвовать в боях с Джокером. Бой засчитывается, когда заканчивается сбор отряда."],
  ["wins", "Занавес для Джокера", "побед", [1, 4, 10, 25, 60], "Побеждать Джокера вместе с отрядом."],
  ["podium", "Первая тройка", "побед", [1, 3, 6, 15, 30], "Побеждать, заняв одно из первых трёх мест среди игроков по урону Джокеру. Нужен хотя бы один пункт урона."],
  ["scratch", "Карты на стол", "наборов", [1, 4, 10, 25, 60], "Открывать скретч-наборы Джокера. Три карты одного набора считаются за одно открытие."],
  ["chests", "Тайник беглецов", "сундуков", [1, 2, 5, 10, 20], "Открывать сундуки беглецов сразу после покупки или из сокровищницы."],
  ["gems", "Камни короны", "камней", [10, 50, 150, 400, 1000], "Получать драгоценные камни за бои с Джокером. Учитываются места по урону и действующий множитель."],
];
const definitions = entries.map(([key, name, unit, thresholds, description]) => ({
  id: "joker_" + key, name, unit, thresholds, description, category: "event", available: true,
  fixedReward: true, exception: false, cumulative: false, rewards: DEFAULT_REWARDS,
}));
function confirmedTotals(joker) {
  const runs = Object.values(joker?.runs || {});
  const wins = runs.reduce((sum, run) => sum + (run.wins || 0), 0);
  const last = joker?.lastWin;
  return {
    joker_pursuit: wins, joker_wins: wins,
    joker_podium: last?.damage > 0 && last.rank >= 1 && last.rank <= 3 ? 1 : 0,
    joker_scratch: Number(Boolean(joker?.lastPrize)) + Number(Boolean(joker?.deck)),
    joker_chests: Number(Boolean(joker?.lastChest)),
    joker_gems: runs.reduce((sum, run) => sum + (run.earned || 0), 0),
  };
}
function degree(total, thresholds) {
  let claimed = 0, value = total;
  while (claimed < thresholds.length && value >= thresholds[claimed]) value -= thresholds[claimed++];
  return { claimed, value: claimed === thresholds.length ? thresholds.at(-1) : value };
}
function record(p, changes) {
  const j = p.joker ||= {runs:{}, chests:[], packs:0};
  const saved = j.achievements;
  const totals = saved || confirmedTotals(j);
  let reward = 0;
  for (const d of definitions) {
    const before = totals[d.id] || 0;
    const after = before + (changes[d.id] || 0);
    if (!Number.isSafeInteger(after) || after < before) throw Error("Некорректный прогресс события Джокера.");
    const earned = degree(after, d.thresholds).claimed;
    const paid = saved ? degree(before, d.thresholds).claimed : 0;
    for (let n = paid; n < earned; n++) reward += d.rewards[n];
    totals[d.id] = after;
  }
  j.achievements = totals;
  p.greatness = (p.greatness || 0) + reward;
}
function view(p, manager, at) {
  if (manager?.active?.(at)?.manifest.contentPack !== "joker-v1" && !p.joker?.achievements) return [];
  return definitions.map(d => ({
    ...d, ...degree(p.joker?.achievements?.[d.id] || 0, d.thresholds),
    description: "Джокер и Фокусник. " + d.description,
  }));
}
module.exports = { definitions, record, view };
