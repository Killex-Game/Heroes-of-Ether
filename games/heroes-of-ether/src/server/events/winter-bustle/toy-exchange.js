"use strict";
const rules = require("../../../../public/shared/winter-bustle");
const { BoosterError } = require("../../boosters/booster-catalog");
const workshop = require("./workshop");

const ids = rules.recipes.map(recipe => recipe.id);
function selectToys(selection) {
  const invalid = () => { throw new BoosterError("Выбери ровно " + rules.toyExchangeCost + " игрушек.", 400); };
  if (!Array.isArray(selection) || !selection.length || selection.length > ids.length) invalid();
  const counts = new Map();
  let total = 0;
  for (const row of selection) {
    if (!row || typeof row !== "object" || !Object.hasOwn(row, "id") || !Object.hasOwn(row, "quantity") ||
        Object.keys(row).length !== 2 ||
        !ids.includes(row.id) || counts.has(row.id) || !Number.isSafeInteger(row.quantity) ||
        row.quantity < 1 || row.quantity > rules.toyExchangeCost) invalid();
    counts.set(row.id, row.quantity);
    total += row.quantity;
  }
  if (total !== rules.toyExchangeCost) invalid();
  return ids.filter(id => counts.has(id)).map(id => [id, counts.get(id)]);
}
function mutate(store, token, input, run, at, batch) {
  const { action, runId, requestId } = input;
  const swap = action === "exchangeToys";
  const allowed = swap ? ["action","runId","requestId","selection"] : ["action","runId","requestId"];
  if (Object.keys(input).some(key => !allowed.includes(key)))
    throw new BoosterError("Проверь параметры операции.", 400);
  const items = swap ? selectToys(input.selection) : [];
  const signature = JSON.stringify(["winter-bustle", action, runId, items]);
  return store.transactProfile(token, requestId, signature, p => {
    if (run?.id !== runId) throw new BoosterError("Этот запуск события уже закончился.", 409);
    const state = workshop.enter(p, run);
    if (!swap) {
      if (state.snowTokens < rules.winterChestPrice) throw new BoosterError("Недостаточно снежных жетонов.", 409);
      state.snowTokens -= rules.winterChestPrice;
      workshop.queueWinterChest(p, run, {source:"snowTokens"}, at);
      return;
    }
    if (state.stage !== rules.stages.length) throw new BoosterError("Сначала улучши ёлку до пятой стадии.", 409);
    if ((state.toyExchangesUsed ?? 0) >= rules.toyExchangeLimit)
      throw new BoosterError("Все обмены этого события использованы.", 409);
    if (items.some(([id, quantity]) => (state.toys[id] ?? 0) < quantity))
      throw new BoosterError("Не хватает выбранных игрушек.", 409);
    workshop.add(p.wallet, "bucks", rules.toyExchangeYield);
    for (const [id, quantity] of items) state.toys[id] -= quantity;
    workshop.add(state, "toyExchangesUsed", 1);
  }, undefined, undefined, batch);
}
module.exports = {mutate};
