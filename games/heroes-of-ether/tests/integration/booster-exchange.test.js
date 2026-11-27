"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const {ProfileStore} = require("../../src/server/profiles/profile-store");
const {rotation, offerList, secretPrizes} = require("../../src/server/shop/exchange-catalog");
const {exchange, view} = require("../../src/server/shop/booster-exchange");
const monday = Date.parse("2026-11-29T21:00:00Z");
function setup(){
  let now = monday;
  const store = new ProfileStore({now:()=>now}), u = store.open(), p = () => store.find(u.token);
  Object.assign(p().inventory,{freeze:600,hook:800});p().wallet.coins=500;
  const run = (input,roll=0) => exchange(store,u.token,input,undefined,()=>roll);
  const input = (offerId,items=[])=>({offerId,items,day:rotation(now).day,requestId:randomUUID()});
  return {store,p,input,run,setTime:n=>now=n};
}
test("Seven Moscow days each rotate five distinct offers; the secret chest is always present",()=>{
  const all=[];
  for(let i=0;i<7;i++) {
    const at=monday+i*86400000,s=rotation(at);
    assert.deepEqual(s.offers.slice(0,5),offerList(i));
    assert.equal(s.offers.filter(o=>o.cost.currency).length,2);
    assert.equal(s.offers[5].cost.amount,1000);assert.equal(s.until,at+86400000);
    assert.deepEqual(rotation(s.until-1).offers,s.offers);
    all.push(...s.offers.slice(0,5).map(o=>JSON.stringify([o.cost,o.reward])));
  }
  assert.equal(new Set(all).size,35);
  assert.equal(rotation(monday-1).offers[0].id,"6-0");
  assert.equal(secretPrizes.reduce((sum,[weight])=>sum+weight,0),100);
});
test("Currency price, exact batch debit, empty quick slots and replay survive midnight",()=>{
  const f=setup(), first=f.input("0-0");f.run(first);
  assert.equal(f.p().wallet.coins,400);assert.equal(f.p().inventory.magician_card,1);
  f.p().inventory.freeze=20; f.p().quickSlots=["freeze","hook"];
  const bundle=f.input("0-2",[{id:"freeze",count:20},{id:"hook",count:20}]);
  f.run(bundle);assert.equal(f.p().inventory.hook,780);assert.equal(f.p().inventory.freeze,5);
  assert.equal(f.p().inventory.sphere,3);
  f.setTime(monday+86400000);
  assert.equal(f.run(first).replay,true);assert.equal(f.run({...bundle,items:bundle.items.toReversed()}).replay,true);
  assert.throws(()=>f.run({...bundle,requestId:randomUUID()}),/новый день/);
  assert.throws(()=>f.run({...bundle,items:[]}),/уже использован/);
});
test("Invalid selections, insufficient stock and failed persistence debit nothing",()=>{
  const f=setup();
  for(const items of [[{id:"freeze",count:5}],[{id:"freeze",count:10},{id:"freeze",count:30}],
    [{id:"fake",count:40}],[{id:"mine",count:40}],[],[{id:"hook",count:50}]]){
    const snap=structuredClone(f.p());assert.throws(()=>f.run(f.input("0-2",items)));
    assert.deepEqual(f.p(),snap);
  }
  const snap=structuredClone(f.p()),save=f.store.save;
  f.store.save=()=>{throw Error("disk full")};
  const input=f.input("secret",[{id:"freeze",count:600},{id:"hook",count:400}]);
  assert.throws(()=>f.run(input,99),/disk full/);assert.deepEqual(f.p(),snap);
  f.store.save=save; const result=f.run(input,99);assert.equal(result.reward.vipHours,1);
  assert.equal(f.p().account.vipUntil,monday+3600000);
  assert.deepEqual(f.run(input,0).reward,result.reward);
  assert.equal(f.p().inventory.hook,400);
});
test("Daily chest enters treasury once; guaranteed odds boundaries and VIP extension",()=>{
  const f=setup(), pick=()=>f.input("0-4",[{id:"freeze",count:80}]);
  f.run(pick());assert.equal(f.p().clanChests.items.length,1);
  assert.equal(f.p().clanChests.items[0].tier,"low");assert.throws(()=>f.run(pick()),/уже получен/);
  assert.equal(view(f.p(),monday).chestDay,rotation(monday).day);
  let r=0;
  for (const [weight,reward] of secretPrizes){
    for(const edge of [r,r+weight-1]){
      f.p().inventory.hook=1000;f.p().account ||= require("../../src/server/accounts/account-benefits").fresh();f.p().account.vipUntil=monday+7200000;
      const result=f.run(f.input("secret",[{id:"hook",count:1000}]),edge);
      assert.deepEqual(result.reward,reward);if(reward.vipHours)assert.equal(f.p().account.vipUntil,monday+10800000);
    }
    r+=weight;
  }
});

test("Exchange milestones use lifetime totals, grant fixed greatness once and read untouched profiles",()=>{
  const f=setup(), tracker=require("../../src/server/progression/exchange-achievements");
  assert.deepEqual(tracker.view(f.p()).map(a=>[a.value,a.claimed]),[[0,0],[0,0]]);
  assert.equal(f.p().exchangeProgress,undefined);
  f.p().account ||= require("../../src/server/accounts/account-benefits").fresh();
  f.p().account.premiumUntil=monday+3600000;
  const before=f.p().greatness, receipt=f.input("secret",[{id:"hook",count:800},{id:"freeze",count:200}]);
  f.run(receipt,0); f.run(receipt,0);
  assert.equal(f.p().greatness,before+50);
  assert.deepEqual(tracker.view(f.p()).map(a=>[a.value,a.claimed]),[[1,1],[1,1]]);
  for(let i=1;i<300;i++) tracker.record(f.p(),i<50);
  assert.equal(f.p().greatness,before+1200);
  assert.deepEqual(tracker.view(f.p()).map(a=>[a.value,a.claimed]),[[300,5],[50,5]]);
  assert.throws(()=>tracker.validate({exchangeProgress:{exchange_deals:1,exchange_secrets:2}}));
});
