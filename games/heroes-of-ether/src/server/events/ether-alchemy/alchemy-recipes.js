"use strict";
const rules = require("../../../../public/shared/alchemy-rules");
const {BoosterError} = require("../../boosters/booster-catalog");
const limits = Object.freeze({maxYield:1000,maxIngredient:1000});
const base = new Map(rules.potions.map(p => [p.id,
  Object.freeze({id:p.id,revision:0,yield:p.yield,ingredients:p.ingredients})]));
const current = (world,id) => world?.administration?.studioRecipes?.items[id] ?? base.get(id);
function view(world) {
  return {revision:world?.administration?.studioRecipes?.revision ?? 0,
    recipes:rules.potions.map(p => current(world,p.id))};
}
const integer = (v,max) => Number.isSafeInteger(v) && v > 0 && v <= max;
function normalize(count, ingredients) {
  if (!integer(count,limits.maxYield)) throw new BoosterError("Выход рецепта - от 1 до 1 000 зелий.");
  if (!Array.isArray(ingredients) || !ingredients.length || ingredients.length > rules.ingredients.length)
    throw new BoosterError("Выбери хотя бы один ингредиент.");
  const byId = new Map();
  for (const row of ingredients) {
    if (!row || Object.keys(row).some(k => k !== "id" && k !== "count") || !rules.ingredient(row.id) ||
        !integer(row.count,limits.maxIngredient) || byId.has(row.id))
      throw new BoosterError("Проверь ингредиенты и количество от 1 до 1 000 для каждого.");
    byId.set(row.id,row.count);
  }
  return {yield:count, ingredients:rules.ingredients.filter(i => byId.has(i.id)).map(i => ({id:i.id,count:byId.get(i.id)}))};
}
function validate(saved) {
  if (saved === undefined) return;
  if (!saved || saved.version !== 1 || !integer(saved.revision,Number.MAX_SAFE_INTEGER) ||
      !saved.items || typeof saved.items !== "object" || Array.isArray(saved.items))
    throw Error("Повреждены настройки рецептов алхимии.");
  for (const [id,recipe] of Object.entries(saved.items)) {
    if (!base.has(id) || recipe?.id !== id || !integer(recipe.revision,saved.revision))
      throw Error("Повреждён рецепт алхимии.");
    normalize(recipe.yield,recipe.ingredients);
  }
}
module.exports = { limits, base, current, view, normalize, validate };
