"use strict";
const alchemy = require("../events/ether-alchemy/alchemy-achievements");
const joker = require("../events/joker-and-magician/joker-achievements");
const lucky = require("../events/lucky-week/lucky-week");
const easter = require("../events/easter-hunt/easter-hunt");
const friday = require("../events/black-friday/black-friday");
const eggs = require("../../../public/shared/easter-rules").eggs;
const winter = require("../events/winter-bustle/workshop");

function jokerState(p) { return p.joker ||= { runs: {}, chests: [], packs: 0 }; }
function fields(p, store, at, add) {
  const group = "События";
  add("joker.packs", group, "Неоткрытые скретч-наборы", p.joker?.packs || 0,
    n => { jokerState(p).packs = n; });
  add("joker.pendingGems", group, "Камни Джокера между событиями", p.joker?.pendingGems || 0,
    n => { jokerState(p).pendingGems = n; });
  const run = store.events?.active?.(at);
  if (run?.manifest.contentPack === "joker-v1") {
    for (const [key, label] of [["gems", "Камни текущего Джокера"], ["boostUntil", "Тройная ставка до"]])
      add("joker." + run.id + "." + key, group, label, p.joker?.runs[run.id]?.[key] || 0, n => {
        const j = jokerState(p);
        joker.migrate(j);
        const saved = j.runs[run.id] ||= { wins: 0, earned: 0, gems: 0, boostUntil: 0 };
        saved[key] = n;
      }, key === "boostUntil" ? {format: "date", max: 8640000000000000} : {});
  }
  const market = friday.runAt(store.events, at);
  if (market) {
    add("friday." + market.id + ".tokens", group, "Жетоны Мани", p.blackFriday?.runs[market.id]?.tokens || 0, n => {
      p.blackFriday ||= { runs: {} };
      const state = p.blackFriday.runs[market.id] ||= { tokens: 0, completedOrders: 0, days: {}, purchases: {}, finalAt: null };
      state.tokens = n;
      friday.validate(p);
    });
  }
  const hunt = easter.runAt(store.events, at), basket = hunt && p.easter?.runs[hunt.id];
  if (basket) {
    for (const [i, egg] of eggs.entries()) {
      const max = Math.min(Number.MAX_SAFE_INTEGER, basket.found[i] + (basket.bonusEggs?.[i] || 0) + (basket.exchangedEggs?.[i] || 0));
      add("easter." + hunt.id + "." + egg.id, group, egg.name, basket.eggs[i], n => {
        basket.eggs[i] = n;
        easter.validate(p);
      }, { max });
    }
  }
}
function achievements(p, manager, at) {
  return [...lucky.view(p, manager, at), ...easter.achievementView(p, manager, at),
    ...friday.achievementView(p, manager, at), ...joker.view(p, manager, at), ...alchemy.view(p, manager, at),
    ...require("../events/winter-bustle/achievements").view(p,winter.runAt(manager,at))];
}
function history(p, manager) {
  const runs = new Map((manager?.data?.runs || []).map(r => [r.id, r]));
  const result = [];
  function facts(pack, rows, metrics) {
    for (const [id, state] of Object.entries(rows || {})) {
      const run = runs.get(id);
      const label = pack + (run ? "" : " - " + id);
      result.push({group: "История событий", label, value: metrics(state), at: run?.startsAt});
    }
  }
  facts("Джокер и Фокусник", p.joker?.runs, s => "Победы - " + s.wins + ", добыто камней - " + s.earned + ", остаток - " + s.gems);
  facts("Новогодняя суета", p.winterBustle?.runs, s => "Стадия ёлки - "+s.stage+", снежные жетоны - "+s.snowTokens+", победы - "+(s.stats.wins || 0));
  facts("Чёрная пятница", p.blackFriday?.runs, s => "Жетоны - " + s.tokens + ", заказы - " + s.completedOrders + ", сундуки - " + (s.openedChests || 0));
  facts("Пасхальная охота", p.easter?.runs, s => "Найдено яиц - " + s.found.reduce((a,b) => a+b,0) + ", фрагменты - " + s.fragments + ", игры - " + s.games);
  facts("Удачная неделя", p.eventAchievements, s => "Получено степеней - " + Object.values(s.claimed).reduce((a,b) => a+b,0));
  facts("Эфирная алхимия", p.alchemy?.achievements, s => "Собрано ингредиентов - " + (s.values.alchemy_ingredients || 0) + ", варок - " + (s.values.alchemy_brews || 0));
  return result;
}
module.exports = { fields, achievements, history };
