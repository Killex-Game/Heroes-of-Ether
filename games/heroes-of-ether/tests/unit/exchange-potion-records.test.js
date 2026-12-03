"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const {ProfileStore} = require("../../src/server/profiles/profile-store");
const {exchange,view} = require("../../src/server/shop/booster-exchange");
const {EventManager} = require("../../src/server/events/event-manager");
const alchemy = require("../../src/server/events/ether-alchemy/ether-alchemy");
const ranks = require("../../src/server/rankings/event-leaderboards");

test("Potions count ten in barter, sell singly for coins, and only arena use updates the record", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const store = new ProfileStore({now:()=>now}), user = store.open(), p = ()=>store.find(user.token);
  Object.assign(p().inventory, {alchemy_strength:4,hook:280});
  const state = view(p(),now);
  assert.equal(state.inventory.find(i=>i.id==="alchemy_strength").step,1);
  const order = (offerId,items) => ({offerId,items,day:state.day,requestId:randomUUID()});
  const sale = order("potion-coins",[{id:"alchemy_strength",count:1}]);
  const before = p().wallet.coins, uses = p().progress.boosterUses;
  exchange(store,user.token,sale);
  assert(exchange(store,user.token,sale).replay);
  assert.equal(p().wallet.coins,before+100);
  assert.throws(()=>exchange(store,user.token,order("potion-coins",[{id:"hook",count:10}])));
  exchange(store,user.token,order("v2-0-2",[{id:"hook",count:280},{id:"alchemy_strength",count:2}]));
  assert.equal(p().inventory.alchemy_strength,1);
  assert.equal(p().progress.boosterUses,uses);
  const lifeId=randomUUID();
  const event = e=>store.applyArenaProgress(randomUUID(),[{...e,profileId:p().id,lifeId}],now);
  event({type:"lifeStarted"});
  for(const [i,source] of ["accessory","pet","inventory"].entries()) {
    const e={type:"arenaAction",metric:"boosterUses",boosterId:"laser",sequence:i+1,source};
    event(e);event(e);
  }
  assert.equal(p().progress.boosterUses,uses+2);
});
test("Daily alchemy ranks count produced bottles once by Moscow calendar day", () => {
  let now = Date.parse("2026-11-28T20:59:00Z");
  const store=new ProfileStore({now:()=>now}), user=store.open(), p=()=>store.find(user.token);
  const manager=store.events=new EventManager({now:()=>now});
  manager.apply("test","start",{eventId:alchemy.manifest.id,requestId:randomUUID(),revision:manager.data.revision});
  const run=manager.active(), potion=alchemy.rules.get("strength");
  p().alchemy={version:1,natural:0,ingredients:Object.fromEntries(potion.ingredients.map(i=>[i.id,i.count*4])),learned:[],equipped:null};
  const input=()=>({action:"brew",runId:run.id,potionId:potion.id,requestId:randomUUID()});
  const first=input(), day=ranks.dayAt(now);
  alchemy.mutate(store,user.token,first);assert(alchemy.mutate(store,user.token,first).replay);
  now+=60000;
  alchemy.mutate(store,user.token,input());alchemy.mutate(store,user.token,input());
  assert.equal(ranks.leaders(store.data,run,day)[0].score,potion.yield);
  assert.equal(ranks.leaders(store.data,run,day+1)[0].score,potion.yield*2);
});

test("Mixed potion sale pays per bottle, retries once, and rejects insufficient stock atomically",()=>{
  const now=Date.UTC(2026,10,28,12), store=new ProfileStore({now:()=>now});
  const user=store.open(), p=()=>store.find(user.token), day=view(p(),now).day;
  const other=[...require("../../src/server/boosters/booster-catalog").BOOSTERS.values()].find(b=>b.tier==="potion" && b.id!=="alchemy_strength").id;
  Object.assign(p().inventory,{alchemy_strength:1103,[other]:1});
  const coins=p().wallet.coins, order=(items)=>({offerId:"potion-coins",items,day,requestId:randomUUID()});
  const three=order([{id:"alchemy_strength",count:2},{id:other,count:1}]);
  assert.deepEqual(exchange(store,user.token,three).reward,{coins:300});
  assert.deepEqual(exchange(store,user.token,three).reward,{coins:300});
  assert.equal(p().wallet.coins,coins+300);
  for(const bad of [[],[{id:"alchemy_strength",count:5},{id:other,count:1}],[{id:"alchemy_strength",count:Number.MAX_SAFE_INTEGER}]])
    assert.throws(()=>exchange(store,user.token,order(bad)));
  assert.equal(p().inventory.alchemy_strength,1101);
  exchange(store,user.token,order([{id:"alchemy_strength",count:1101}]));
  assert.equal(p().inventory.alchemy_strength,0);
  assert.equal(p().wallet.coins,coins+110400);
});
