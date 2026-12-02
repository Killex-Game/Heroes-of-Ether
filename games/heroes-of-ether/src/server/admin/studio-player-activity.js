"use strict";
const activity = require("../progression/activity-achievements");
const honors = require("../progression/title-chest-rewards");
const { BoosterError } = require("../boosters/booster-catalog");
const details = require("../profiles/profile-validation");
const { gifts } = require("../profiles/gift-catalog");
const social = require("../profiles/player-social");
// These counters are accumulated directly by the respective game actions.
// Time, pet progress and other derived achievements have separate sources.
const counters = new Set(["wealthy", "spendthrift", "miner", "spendthrift_i", "banker", "spendthrift_ii",
  "top", "generous", "needed", "sociable", "investment", "not_stingy", "jumper", "marriage",
  "league_fighter", "victory_march", "cup_keeper", "champion_dynasty", "clan_quest_help", "clan_quest_five", "clan_quest_seasons"]);
function settle(p, at) {
  try { activity.validateActivity(p); }
  catch { throw new BoosterError("Значение ниже прогресса уже полученной степени достижения.", 409); }
  activity.awardExtra(p, at);
  honors.awardTitles(p, at);
  activity.validateActivity(p);
}
function fields(p, store, at, add) {
  for (const d of activity.EXTRA_ACHIEVEMENTS.filter(d => counters.has(d.id))) {
    add("activity." + d.id, "Счётчики достижений", d.name + " (" + d.unit + ")", p.activity.values[d.id], n => {
      p.activity.values[d.id] = n;
      settle(p, at);
    });
  }
  add("arenaSeconds", "Прогресс", "Время на арене, с", p.activity.arenaSeconds, n => {
    p.activity.arenaSeconds = n;
    p.activity.values.gamer = Math.floor(n / 3600);
    settle(p, at);
  });
  add("gender", "Личные настройки", "Пол", details.GENDERS.indexOf(p.personal?.gender || "unspecified"), n => {
    p.personal = {...(p.personal || {nameSet: false}), gender: details.GENDERS[n]};
    details.validate(p);
  }, {max: 2, options: ["Не указан", "Мужской", "Женский"]});
  for (const gift of gifts.filter(g => g.stat || g.bundlePercent)) {
    add("giftEffect." + gift.id, "Эффекты подарков", gift.name + " до", p.social?.giftEffects?.[gift.id] || 0, n => {
      p.social ||= {marriage: null, invitations: [], gifts: [], inviteReadyAt: 0};
      p.social.giftEffects = {...p.social.giftEffects, [gift.id]: n};
      social.validate(p, store.data);
    }, {format: "date", max: 8640000000000000});
  }
}
module.exports = { fields };
