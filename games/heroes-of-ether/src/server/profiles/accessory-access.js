"use strict";
const catalog = require("../../../public/shared/accessory-catalog");
const preview = require("../../../config/accessory-preview.json");
const previewEligible = item => item?.previewOnly || item?.eventId === "winter-bustle";
if (
  typeof preview.enabled !== "boolean" ||
  !Array.isArray(preview.profileIds) ||
  !Array.isArray(preview.accessoryIds) ||
  preview.profileIds.some((id) => typeof id !== "string" || !id) ||
  preview.accessoryIds.some((id) => !previewEligible(catalog.item(id)))
)
  throw Error("Некорректная настройка тестового гардероба.");
// Серверная витрина для конкретных ID. Имя, клиентские флаги и кошелёк не дают доступ.
function isOwned(profile, id, rules = catalog.scope(profile?.outfit)) {
  return (
    rules.isOwned(profile, id) ||
    !!(
      preview.enabled &&
      previewEligible(rules.item(id)) &&
      preview.profileIds.includes(profile?.id) &&
      preview.accessoryIds.includes(id)
    )
  );
}
function outfit(profile, rules = catalog.scope(profile?.outfit)) {
  const worn = rules.outfit(profile.outfit);
  for (const slot of catalog.slots) if (worn[slot] && !isOwned(profile,worn[slot],rules)) worn[slot] = null;
  return worn;
}
// Порядок E фиксирован: все заряды бабочки, затем шапки.
function abilities(profile,rules = catalog.scope(profile?.outfit)) {
  const worn = outfit(profile,rules);
  return [worn.bow, worn.hat].filter((id) => catalog.abilityList(rules.item(id)).length);
}
function ability(profile,rules) {
  return abilities(profile,rules)[0] || null;
}
module.exports = { isOwned, outfit, ability, abilities };
