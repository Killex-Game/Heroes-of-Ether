"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const catalog = require("../../public/shared/virtual-product-catalog");
test("Баннеры Лайта и Купона Мани видны только в сроки их событий", () => {
  const blackFriday = {active:true, startsAt:1000, endsAt:2000};
  const lite = {available:true, startsAt:1000, endsAt:1500};
  const ids = (profile, time) => catalog.eventBannerProducts(profile, time).map(p => p.product.id).sort();
  const profile = {roulette:{lite}, blackFriday};
  assert.deepEqual(ids(profile, 999), []);
  assert.deepEqual(ids(profile, 1000), ["account:lite","event:manya-coupon"]);
  assert.deepEqual(ids(profile, 1500), ["event:manya-coupon"]);
  assert.deepEqual(ids(profile, 2000), []);
  assert.deepEqual(ids({roulette:{lite:{...lite,endsAt:null}},blackFriday:{...blackFriday,active:false}}, 1100), []);
});
