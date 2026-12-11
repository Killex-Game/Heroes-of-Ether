"use strict";
const { BoosterError } = require("../boosters/booster-catalog");
const DAY = 86400000;
const CATEGORIES = Object.freeze({ promotions: "Акции", coins: "Монеты", crystals: "Кристаллы", bucks: "Эфир", statuses: "Статусы", eventSubscriptions: "Событийные подписки", coupons: "Купоны", other: "Прочее" });
function options(input, now) {
  const from = input.from === undefined ? now - 30 * DAY : Number(input.from);
  const to = input.to === undefined ? now + 1 : Number(input.to);
  const mode = input.mode || "real", group = input.category || "all", query = input.q || "";
  const page = input.page === undefined ? 1 : Number(input.page), offset = Number(input.offset || 0);
  if (![from, to, page, offset].every(Number.isSafeInteger) || from < 0 || to <= from || to - from > 367 * DAY || page < 1 || Math.abs(offset) > 840 ||
      mode !== "real" || (group !== "all" && !Object.hasOwn(CATEGORIES, group)) || typeof query !== "string" || query.length > 64)
    throw new BoosterError("Проверь период (не более года) и фильтры отчёта.", 400);
  return { from, to, mode, category: group, page, offset, q: query.trim().normalize("NFKC").toLocaleLowerCase("ru") };
}
// Revenue starts with the first verified provider settlement.
class PaymentReport {
  constructor(now = Date.now) { this.now = now; }
  async read(input = {}) {
    const capturedAt = this.now();
    const filters = options(input, capturedAt);
    const offsetMs = filters.offset * 60000;
    const series = [];
    const first = Math.floor((filters.from + offsetMs) / DAY);
    const last = Math.floor((filters.to - 1 + offsetMs) / DAY);
    for (let day = first; day <= last; day++) {
      series.push({ day: new Date(day * DAY).toISOString().slice(0, 10), votes: 0 });
    }
    return {
      capturedAt, filters, realPaymentsAvailable: false, historyStartedAt: null,
      summary: { votes: 0, purchases: 0, buyers: 0, averageVotes: 0, netProfit: null },
      categories: Object.entries(CATEGORIES).map(([id, name]) => ({ id, name, votes: 0, count: 0 })),
      series, entries: [], page: 1, pages: 1, total: 0,
      limitations: ["Покупки за голоса временно недоступны до подключения оплаты."]
    };
  }
}
module.exports = { PaymentReport };
