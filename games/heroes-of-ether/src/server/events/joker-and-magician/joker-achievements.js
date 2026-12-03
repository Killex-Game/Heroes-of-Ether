"use strict";
const { DEFAULT_REWARDS } = require("../../progression/achievement-stages");

// Each degree starts a fresh counter, as in the other event achievements.
const entries = [
  ["pursuit", "По следу Джокера", "боёв", [3, 5, 15, 30, 50], "Участвовать в боях с Джокером. Бой засчитывается, когда бой отыгран."],
  ["wins", "Занавес для Джокера", "побед", [3, 5, 15, 30, 50], "Побеждать Джокера."],
  ["podium", "Первая тройка", "побед", [1, 3, 6, 15, 30], "Побеждать, заняв 1-3 место среди игроков по урону Джокеру. Нужно хотя бы раз нанести урон."],
  ["scratch", "Карты на стол", "наборов", [1, 5, 10, 25, 50], "Открывать скретч-карты Джокера."],
  ["chests", "Тайник беглецов", "сундуков", [1, 2, 5, 10, 20], "Открыть сундуки беглецов."],
  ["gems", "Камни короны", "камней", [10, 50, 150, 400, 1000], "Получать драгоценные камни за бои с Джокером."],
  ["multiplier", "Тройная ставка", "покупок", [1, 1, 1, 1, 1], "Покупать множитель драгоценных камней ×3.", [100, 100, 100, 100, 100]],
];
const definitions = entries.map(([key, name, unit, thresholds, description, rewards = DEFAULT_REWARDS]) => ({
  id: "joker_" + key, name, unit, thresholds, description, category: "event", available: true,
  fixedReward: true, exception: false, cumulative: false, rewards,
}));
function legacyRunId(j) {
  return j?.lastResult?.runId || j?.lastWin?.runId || Object.keys(j?.runs || {}).at(-1);
}
function migrate(j) {
  if (!j.achievements && !j.paidDegrees) return;
  // Bind old counters to an existing run before creating the next one.
  const run = j.runs[legacyRunId(j)];
  if (run && !run.achievements) {
    if (j.achievements) run.achievements = j.achievements;
    if (j.paidDegrees) run.paidDegrees = j.paidDegrees;
  }
  delete j.achievements;
  delete j.paidDegrees;
}
function confirmedTotals(run) {
  return {joker_pursuit:run.wins || 0, joker_wins:run.wins || 0, joker_gems:run.earned || 0};
}
function degree(total, thresholds) {
  let claimed = 0, value = total;
  while (claimed < thresholds.length && value >= thresholds[claimed]) value -= thresholds[claimed++];
  return { claimed, value: claimed === thresholds.length ? thresholds.at(-1) : value };
}
const formerThresholds = {
  joker_pursuit:[1,4,15,30,75], joker_wins:[1,4,10,25,60], joker_scratch:[1,4,10,25,60],
};
function paidDegrees(j,d,total) {
  if (!j?.achievements) return 0;
  return j.paidDegrees?.[d.id] ?? degree(total,formerThresholds[d.id] || d.thresholds).claimed;
}
function progress(j,d) {
  const total = j?.achievements?.[d.id] || 0;
  const current = degree(total,d.thresholds);
  const paid = paidDegrees(j,d,total);
  return paid > current.claimed ? {claimed:paid,value:paid===d.thresholds.length ? d.thresholds.at(-1) : 0} : current;
}
function record(p, j, changes) {
  const saved = j.achievements;
  const totals = saved || confirmedTotals(j);
  let reward = 0;
  for (const d of definitions) {
    const before = totals[d.id] || 0;
    const after = before + (changes[d.id] || 0);
    if (!Number.isSafeInteger(after) || after < before) throw Error("Некорректный прогресс события Джокера.");
    const earned = degree(after, d.thresholds).claimed;
    const paid = paidDegrees(j,d,before);
    (j.paidDegrees ||= {})[d.id] = Math.max(paid,earned);
    for (let n = paid; n < earned; n++) reward += d.rewards[n];
    totals[d.id] = after;
  }
  j.achievements = totals;
  p.greatness = (p.greatness || 0) + reward;
}
function view(p, manager, at) {
  const run = manager?.active?.(at);
  if (run?.manifest.contentPack !== "joker-v1") return [];
  const j = p.joker, state = j?.runs?.[run.id];
  const current = state?.achievements ? state : j?.achievements && legacyRunId(j) === run.id ? j : state;
  return definitions.map(d => ({
    ...d, eventRunId:run.id, ...progress(current,d),
    description: "Джокер и Фокусник. " + d.description,
  }));
}
module.exports = { definitions, migrate, record, view };
