"use strict";
// Reconstruct pre-provider account histories in isolated tests. This module is excluded from the game build.
const { BoosterError } = require("../../src/server/boosters/booster-catalog");
const accounts = require("../../src/server/accounts/account-benefits");
const lite = require("../../src/server/accounts/lite-account");
const promotions = require("../../src/server/shop/promotion-offers");
const blackFriday = require("../../src/server/events/black-friday/black-friday");
const transactions = require("../../src/server/profiles/transaction-history");
const operationReceipts = require("../../src/server/profiles/operation-receipts");
const virtualProducts = require("../../public/shared/virtual-product-catalog");
const requestPattern = /^[a-zA-Z0-9_-]{16,80}$/;
function purchase(store, token, input) {
  const product = store.virtualProduct(input.productId);
  if (!product) throw new BoosterError("Этот игровой продукт не найден.");
  if (input.confirmed !== true) throw new BoosterError("Сначала подтверди тестовую покупку.");
  const history = {
    requestId: input.requestId, actorId: store.find(token)?.id, kind: "payment",
    label: product.name, detail: product.description,
    payment: { provider: "mock", simulated: true, status: "confirmed", productId: product.id, votes: product.votes },
  };
  const quota = require("./legacy-purchase-limit");
  const current = store.find(token);
  // Reject exhausted accounts before copying their inventories and histories.
  // Existing receipts still follow the normal replay/conflict path.
  if (current && typeof input.requestId === "string" && requestPattern.test(input.requestId) &&
      operationReceipts.read(current, input.requestId) === operationReceipts.MISSING)
    quota.assertAvailable(current, store.now());
  const result = store.transactProfile(
    token,
    input.requestId,
    JSON.stringify(
      ["lite", "manya-coupon"].includes(product.type)
        ? ["mock-purchase", product.id, input.eventId, ...(product.type === "manya-coupon" && input.destination ? [input.destination] : [])]
        : ["mock-purchase", product.id],
    ),
    (p) => {
      const beforePurchase = transactions.snapshot(p);
      quota.assertAvailable(p, store.now());
      if (product.type === "manya-coupon") {
        blackFriday.activateCoupon(p, store.events, input.eventId, store.now(), input.destination, store.rouletteConfig);
      } else if (product.type === "lite") {
        lite.activate(p, store.rouletteConfig, store.now(), input.eventId);
        require("../../src/server/events/lucky-week/lucky-week").record(
          p,
          require("../../src/server/events/lucky-week/lucky-week").runAt(store.events, store.now()),
          "lucky_lite",
          1,
        );
      } else if (product.type === "promotion") {
        if (product.weekendId && (product.promotionRevision || 0) !== (input.promotionRevision ?? 0))
          throw new BoosterError("Условия акции изменились. Обнови список акций и открой покупку заново.", 409);
        promotions.grant(p, product, store.promotionSettings(), store.now());
        blackFriday.activity(
          p,
          store.events,
          {
            purchasedBoosters: Object.values({ ...product.boosters, ...product.exactBoosters }).reduce(
              (sum, n) => sum + n,
              0,
            ),
          },
          store.now(),
        );
      } else if (product.type === "currency") {
        const at = store.now();
        const before = transactions.snapshot(p);
        const promo = blackFriday.runAt(store.events, at);
        if (
          input.currencyPromoRunId !== undefined &&
          input.currencyPromoRunId !== (promo?.id || null)
        )
          throw new BoosterError("Условия акции изменились. Открой покупку заново.", 409);
        const amount = product.amount * (promo ? 2 : 1);
        const balance = p.wallet[product.currency] + amount;
        if (!Number.isSafeInteger(balance))
          throw new BoosterError("Превышен допустимый баланс валюты.");
        p.wallet[product.currency] = balance;
        const achievement = { coins: "wealthy", crystals: "miner", bucks: "banker" }[
          product.currency
        ];
        // Полный состав купленного пакета, включая его процентный бонус.
        // Ежедневные подарки учитываются отдельно и сюда не попадают.
        const purchased = p.activity.values[achievement] + amount;
        if (!Number.isSafeInteger(purchased))
          throw new BoosterError("Превышен допустимый прогресс покупки.");
        p.activity.values[achievement] = purchased;
        const fridayTokens = blackFriday.rewardCurrencyPack(p, promo, product.votes, at);
        transactions.record(p, before, at, {
          ...history,
          reward: { [product.currency]: amount, ...(fridayTokens ? { fridayTokens } : {}) },
        });
      } else {
        const at = store.now();
        p.account ||= accounts.fresh();
        const key = product.kind + "Until";
        const until = Math.max(at, p.account[key]) + product.days * 86400000;
        const weeks = p.activity.values[product.kind] + 1;
        if (
          !Number.isSafeInteger(until) ||
          until > 8640000000000000 ||
          !Number.isSafeInteger(weeks)
        )
          throw new BoosterError("Превышен допустимый срок статуса.");
        p.account[key] = until;
        p.activity.values[product.kind] = weeks;
      }
      if (product.type !== "currency") transactions.record(p, beforePurchase, store.now(), history);
    },
  );
  return {
    ...result,
    ...(product.type === "currency"
      ? {
          reward: transactions.currencyReward(
            store.find(token),
            input.requestId,
            product.currency,
          ),
        }
      : {}),
    payment: {
      simulated: true,
      status: "confirmed",
      requestId: input.requestId,
      productId: product.id,
      votes: store.find(token).transactions?.entries.findLast(e=>e.requestId===input.requestId && e.payment)?.payment.votes ?? product.votes,
    },
  };
}
function activate(store, token, input) {
  if (!["vip", "premium"].includes(input.kind)) throw new BoosterError("Выбери VIP или Premium.");
  return store.transactProfile(
    token,
    input.requestId,
    JSON.stringify(["account-test-week", input.kind]),
    (p) => {
      const at = store.now();
      p.account ||= accounts.fresh();
      const key = input.kind + "Until";
      if (p.account[key] > at)
        throw new BoosterError(
          "Этот статус уже активен. Повторное продление пока недоступно.",
          409,
        );
      p.account[key] = at + virtualProducts.get(`account:${input.kind}`).days * 86400000;
      const weeks = p.activity.values[input.kind] + 1;
      if (!Number.isSafeInteger(weeks))
        throw new BoosterError("Превышен допустимый срок статуса.");
      p.activity.values[input.kind] = weeks;
    },
  );
}
module.exports = { purchase, activate };
