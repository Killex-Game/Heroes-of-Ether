"use strict";
const { groupForLevel } = require("../../../public/shared/arena-names");
// Shared by simulation and quest eligibility: one authoritative mass limit.
const { defaults } = require("./physics-rules");
const massLimitForLevel = (level, physics = defaults) =>
  level <= 25 ? physics.massLimit25 : level <= 120 ? physics.massLimit120 :
    level <= 500 ? physics.massLimit500 : physics.massLimitAbove500;
function totalMassLimitForLevel(level, physics) {
  const current = Number.isSafeInteger(level) && level > 0 ? level : 1;
  return massLimitForLevel(current, physics) * groupForLevel(current).maxParts;
}
module.exports = { massLimitForLevel, totalMassLimitForLevel };
