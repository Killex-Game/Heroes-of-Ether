"use strict";
const { BoosterError } = require("../boosters/booster-catalog");
const accounts = require("./account-benefits");
const days = 3;
const both = Object.freeze({ vip: days, premium: days });
const seen = new WeakMap();
const kinds = new Map();
for (const kind of Object.keys(both)) {
  for (const order of [["mock-purchase", "account:" + kind], ["account-test-week", kind], ["first-status", kind]])
    kinds.set(JSON.stringify(order), kind);
}
// Only direct activations consume the offer. Duration from chests or other rewards is additive.
function remaining(offers, signature) {
  const kind = kinds.get(signature);
  return kind && offers[kind] ? Object.freeze({ ...offers, [kind]: 0 }) : offers;
}
function available(receipts) {
  let offers = seen.get(receipts);
  if (offers) return offers;
  offers = both;
  for (const id in receipts) {
    offers = remaining(offers, receipts[id]);
    if (!offers.vip && !offers.premium) break;
  }
  seen.set(receipts, offers);
  return offers;
}
// Lobby transactions append one immutable receipt. Carry the result forward without rescanning history.
function appended(previous, next, signature) {
  const offers = seen.get(previous);
  if (offers) seen.set(next, remaining(offers, signature));
}
function claim(store, token, input, batch) {
  const { kind } = input;
  if (kind !== "vip" && kind !== "premium") throw new BoosterError("Выбери VIP или Premium.");
  return store.transactProfile(token, input.requestId, JSON.stringify(["first-status", kind]), p => {
    if (!available(p.receipts)[kind]) throw new BoosterError("Бесплатная активация этого статуса уже использована.", 409);
    p.account ||= accounts.fresh();
    const key = kind + "Until";
    const until = Math.max(store.now(), p.account[key]) + days * 86400000;
    if (!Number.isSafeInteger(until) || until > 8640000000000000) throw new BoosterError("Превышен допустимый срок статуса.", 409);
    p.account[key] = until;
  }, undefined, undefined, batch);
}
module.exports = { available, appended, claim };
