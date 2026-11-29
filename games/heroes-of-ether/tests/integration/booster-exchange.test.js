"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const {ProfileStore} = require("../../src/server/profiles/profile-store");
const {rotation, offerList, secretPrizes} = require("../../src/server/shop/exchange-catalog");
const {exchange, view} = require("../../src/server/shop/booster-exchange");
const monday = Date.parse("2026-11-29T21:00:00Z");
test("Full treasury refuses storage without charging, and ordinary instant opening is atomic and retry-safe", () => {
  const f=setup(), T=require("../../src/server/progression/treasury-capacity");
  const C=require("../../src/server/clans/clan-chest-rewards");
  for (let i=0;i<7;i++) T.receive(f.p(),C.grant(f.p(),"low",monday).id,monday);
  const snapshot=structuredClone(f.p());
  const secret=f.input("secret",[{id:"freeze",count:600},{id:"hook",count:400}]);
  assert.throws(()=>f.run(secret),{message:T.FULL});
  const ordinary=f.input("v2-0-4",[{id:"hook",count:500}]);
  assert.throws(()=>f.run(ordinary),{message:T.FULL});
  assert.deepEqual(f.p(),snapshot);
  const now={...ordinary,destination:"open"};
  f.run(now); const after=structuredClone(f.p());
  assert.equal(T.stored(after),7);
  assert.equal(after.clanChests.items.length,7);
  assert(after.wallet.coins>snapshot.wallet.coins);
  assert.equal(f.run(now).replay,true);
  assert.deepEqual(f.p(), after);
});

test("Instant secret chest gives the actual prize once with seven occupied slots", t => {
  const f=setup(), treasury=require("../../src/server/progression/treasury-capacity");
  const chests=require("../../src/server/clans/clan-chest-rewards");
  const secret=require("../../src/server/shop/secret-chest");
  const draw=t.mock.method(secret,"draw",()=>({coins:450}));
  for(let i=0;i<7;i++) treasury.receive(f.p(),chests.grant(f.p(),"low",monday).id,monday);
  const request={...f.input("secret",[{id:"freeze",count:600},{id:"hook",count:400}]),destination:"open"};
  const before=structuredClone(f.p()), save=f.store.save;
  f.store.save=()=>{throw Error("disk full")};
  assert.throws(()=>f.run(request),/disk full/);
  assert.deepEqual(f.p(),before);
  f.store.save=save;
  const result=f.run(request), after=structuredClone(f.p());
  assert.deepEqual(result.reward,{coins:450});
  assert.equal(result.rewardText,"450 монет");
  assert.deepEqual(after.clanChests.items,before.clanChests.items);
  assert.equal(after.inventory.hook,before.inventory.hook-400);
  assert.equal(after.inventory.freeze,before.inventory.freeze-600);
  assert.equal(after.wallet.coins,before.wallet.coins+450);
  assert.deepEqual(after.exchangeProgress,{exchange_deals:1,exchange_secrets:1});
  f.setTime(monday+86400000);
  const replay=f.run(request);
  assert.equal(replay.replay,true);
  assert.equal(replay.rewardText,result.rewardText);
  assert.equal(draw.mock.callCount(),2);
  assert.deepEqual(f.p(),after);
  assert.throws(()=>f.run({...request,destination:"store"}),/уже использован/);
});

function setup(){
  let now = monday;
  const store = new ProfileStore({now:()=>now}), u = store.open(), p = () => store.find(u.token);
  Object.assign(p().inventory,{freeze:600,hook:800});p().wallet.coins=1500;
  const run = (input,roll=0) => exchange(store,u.token,input,undefined,()=>roll);
  const input = (offerId,items=[])=>({offerId,items,day:rotation(now).day,requestId:randomUUID()});
  return {store,token:u.token,p,input,run,setTime:n=>now=n};
}
test("Seven Moscow days each rotate five distinct offers; the secret chest is always present",()=>{
  const all=[];
  for(let i=0;i<7;i++) {
    const at=monday+i*86400000,s=rotation(at);
    assert.deepEqual(s.offers.slice(0,5),offerList(i));
    assert.equal(s.offers.filter(o=>o.cost.currency).length,2);
    assert.equal(s.offers[5].cost.amount,1000);assert.equal(s.until,at+86400000);
    assert.deepEqual(rotation(s.until-1).offers,s.offers);
    all.push(...s.offers.slice(0,5).map(o=>o.id));
  }
  assert.equal(new Set(all).size,35);
  assert.equal(rotation(monday-1).offers[0].id,"v2-6-0");
  assert.equal(secretPrizes.reduce((sum,[weight])=>sum+weight,0),100);
});
test("Currency price, exact batch debit, empty quick slots and replay survive midnight",()=>{
  const f=setup(), first=f.input("v2-0-0");f.run(first);
  assert.equal(f.p().wallet.coins,500);assert.equal(f.p().inventory.magician_card,50);
  f.p().inventory.freeze=20; f.p().quickSlots=["freeze","hook"];
  const bundle=f.input("v2-0-2",[{id:"freeze",count:20},{id:"hook",count:280}]);
  f.run(bundle);assert.equal(f.p().inventory.hook,520);assert.equal(f.p().inventory.freeze,0);
  assert.equal(f.p().inventory.ice_shield,50);assert.equal(f.p().inventory.rose,50);
  f.setTime(monday+86400000);
  assert.equal(f.run(first).replay,true);assert.equal(f.run({...bundle,items:bundle.items.toReversed()}).replay,true);
  assert.throws(()=>f.run({...bundle,requestId:randomUUID()}),/новый день/);
  assert.throws(()=>f.run({...bundle,items:[]}),/уже использован/);
});
test("Invalid selections, insufficient stock and failed persistence debit nothing",()=>{
  const f=setup();
  for(const items of [[{id:"freeze",count:5}],[{id:"freeze",count:10},{id:"freeze",count:30}],
    [{id:"fake",count:40}],[{id:"mine",count:40}],[],[{id:"hook",count:50}]]){
    const snap=structuredClone(f.p());assert.throws(()=>f.run(f.input("v2-0-2",items)));
    assert.deepEqual(f.p(),snap);
  }
  const snap=structuredClone(f.p()),save=f.store.save;
  f.store.save=()=>{throw Error("disk full")};
  const input=f.input("secret",[{id:"freeze",count:600},{id:"hook",count:400}]);
  assert.throws(()=>f.run(input,99),/disk full/);assert.deepEqual(f.p(),snap);
  f.store.save=save; const result=f.run(input);assert.deepEqual(result.reward,{secretChest:1});
  assert.equal(f.p().clanChests.items[0].stored,true);
  assert.equal(f.p().account?.vipUntil || 0,0);
  assert.deepEqual(f.run(input,0).reward,result.reward);
  assert.equal(f.p().inventory.hook,400);
});
test("Daily chest enters treasury once; guaranteed odds boundaries and VIP extension",(t)=>{
  const f=setup(), pick=()=>f.input("v2-0-4",[{id:"freeze",count:500}]);
  f.run(pick());assert.equal(f.p().clanChests.items.length,1);
  assert.equal(f.p().clanChests.items[0].tier,"low");assert.throws(()=>f.run(pick()),/уже получен/);
  assert.equal(view(f.p(),monday).chestDay,rotation(monday).day);
  let r=0;
  for (const [weight,reward] of secretPrizes){
    for(const edge of [r,r+weight-1]){
      f.p().inventory.hook=1000;f.p().account ||= require("../../src/server/accounts/account-benefits").fresh();f.p().account.vipUntil=monday+7200000;
      const secret=require("../../src/server/shop/secret-chest"), draw=secret.draw;
      const stub=t.mock.method(secret,"draw",()=>draw(max=>max===100 ? edge : 0));
      f.run(f.input("secret",[{id:"hook",count:1000}]));
      const chestId=f.p().clanChests.items.at(-1).id;
      f.store.clanChestAction(f.token,{action:"prepare",chestId,requestId:randomUUID()});
      stub.mock.restore();
      assert.deepEqual(f.p().clanChests.items.at(-1).secretPrize,reward);
      const request={action:"open",chestId,requestId:randomUUID()};
      f.store.clanChestAction(f.token,request);
      assert.equal(f.store.clanChestAction(f.token,request).replay,true);
      if(reward.vipHours)assert.equal(f.p().account.vipUntil,monday+10800000);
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
  assert.equal(f.p().greatness,before+25);
  const chestId=f.p().clanChests.items.at(-1).id;
  f.store.clanChestAction(f.token,{action:"prepare",chestId,requestId:randomUUID()});
  const prize = f.p().clanChests.items.at(-1).secretPrize.greatness || 0;
  f.store.clanChestAction(f.token,{action:"open",chestId,requestId:randomUUID()});
  assert.equal(f.p().greatness,before+50+prize);
  assert.deepEqual(tracker.view(f.p()).map(a=>[a.value,a.claimed]),[[1,1],[1,1]]);
  for(let i=1;i<300;i++) tracker.record(f.p(),i<50);
  assert.equal(f.p().greatness,before+1200+prize);
  assert.deepEqual(tracker.view(f.p()).map(a=>[a.value,a.claimed]),[[300,5],[50,5]]);
  assert.throws(()=>tracker.validate({exchangeProgress:{exchange_deals:1,exchange_secrets:2}}));
});

test("Crystal sale pays for complete mixed groups only and a replay cannot pay twice", () => {
  const f=setup(), other=[...require("../../src/server/boosters/booster-catalog").BOOSTERS.values()]
    .find(item => item.tier==="potion" && item.id!=="alchemy_strength").id;
  Object.assign(f.p().inventory,{alchemy_strength:5,[other]:1});
  const before=f.p().wallet.crystals;
  for(const count of [0,1,2,4]) {
    assert.throws(()=>f.run(f.input("potion-crystals",[{id:"alchemy_strength",count}])));
    assert.equal(f.p().inventory.alchemy_strength,5);
  }
  const order=f.input("potion-crystals",[{id:"alchemy_strength",count:5},{id:other,count:1}]);
  assert.deepEqual(f.run(order).reward,{crystals:100});
  assert(f.run(order).replay);
  assert.equal(f.p().wallet.crystals,before+100);
  assert.equal(f.p().inventory[other],0);
});
test("Saturday eggs become usable dated stock; Tuesday bundle credits both rewards", () => {
  const f=setup(), saturday=monday+5*86400000, easter=require("../../src/server/events/easter-hunt");
  f.setTime(saturday);
  assert.throws(()=>f.run(f.input("5-0")));
  const purchase=f.input("v2-5-0");
  f.run(purchase);f.run(purchase);
  assert.equal(easter.count(f.p(),saturday),250);
  assert.equal(f.p().wallet.coins,500);
  assert.equal(view(f.p(),saturday).inventory.find(item=>item.id==="easter_egg").count,250);
  assert.equal(easter.count(f.p(),easter.expiresAt(saturday)),0);
  f.setTime(monday+86400000);
  const candy=f.p().inventory.candy||0;
  f.run(f.input("v2-1-2",[{id:"freeze",count:300}]));
  assert.equal(f.p().inventory.candy,candy+300);
  assert.equal(f.p().wallet.coins,600);
});
test("Latest expired battle entitlement returns once, stored or redeemed claims never duplicate", () => {
  const C=require("../../src/server/clans/clan-chest-rewards"), T=require("../../src/server/progression/treasury-capacity");
  const f=setup(), p=f.p(), id="clan-"+randomUUID(), clanId=randomUUID();
  p.clanId=clanId;
  p.clanChests={items:[],notices:[],battleReward:{clanId,chestId:id,tier:"low",status:"expired",endedAt:monday,expiresAt:monday+3*3600000}};
  const original=structuredClone(p);
  for(const signature of [["clan-chest","open",id],["store-chest",id]]) {
    const copy=structuredClone(original);
    copy.receipts[randomUUID()]=JSON.stringify(signature);
    assert.equal(C.migrateBattleClaim(copy),false);
  }
  assert(C.migrateBattleClaim(p));C.validate(p);
  assert.equal(C.migrateBattleClaim(p),false);
  assert.equal(C.view(p,monday+90*86400000).items[0].id,id);
  const quest=C.grant(p,"low",monday+1,{clanId,questReceipt:"daily"});
  const stored=C.grant(p,"medium",monday+1);
  T.receive(p,stored.id,monday+2);
  const newer=C.grant(p,"high",monday+3,{clanId});
  assert.deepEqual(p.clanChests.items.map(x=>x.id),[quest.id,stored.id,newer.id]);
  const superseded=structuredClone(original);
  superseded.clanChests.items=[newer];
  assert.equal(C.migrateBattleClaim(superseded),false);
});

test("Secret chest pays all three table rows once through both opening paths", t => {
  const f=setup(), secret=require("../../src/server/shop/secret-chest"), original=secret.draw;
  const treasury=require("../../src/server/progression/treasury-capacity");
  const loot={axe:12,golden_shield:12,mega_poison:12,laser:8,magician_card:8,ice_shield:8,vipHours:1};
  const draw=t.mock.method(secret,"draw",()=>{
    const rolls=[99,2,67,67];
    return original(()=>rolls.shift());
  });
  for (const destination of ["store","open"]) {
    f.p().inventory.hook=1000;
    const before=structuredClone(f.p()), input={...f.input("secret",[{id:"hook",count:1000}]),destination};
    const result=f.run(input);
    if(destination==="store"){
      const id=f.p().clanChests.items.at(-1).id;
      const prepare=()=>f.store.clanChestAction(f.token,{action:"prepare",chestId:id,requestId:randomUUID()});
      prepare();prepare();
      assert.deepEqual(f.p().clanChests.items.at(-1).secretPrize,loot);
      const open={action:"open",chestId:id,requestId:randomUUID()};
      f.store.clanChestAction(f.token,open);assert(f.store.clanChestAction(f.token,open).replay);
    } else {
      assert.deepEqual(result.reward,loot);
      assert.equal(result.rewardText.split(" • ").length,3);
    }
    const paid=structuredClone(f.p()), replay=f.run(input);
    assert(replay.replay);assert.deepEqual(replay.reward,result.reward);assert.equal(replay.rewardText,result.rewardText);
    assert.deepEqual(f.p(),paid);assert.equal(treasury.stored(paid),0);
    for(const [key,value] of Object.entries(loot))
      if(key!=="vipHours")assert.equal(paid.inventory[key],(before.inventory[key]||0)+value);
    assert.equal(paid.account.vipUntil,Math.max(monday,before.account?.vipUntil||0)+3600000);
  }
  assert.equal(draw.mock.callCount(),2);
});
test("Secret draws contain one to three complete distinct rows; VIP has one chance per chest",()=>{
  const secret=require("../../src/server/shop/secret-chest");
  const total=rows=>rows.reduce((sum,[weight])=>sum+weight,0);
  function check(chosen,rolls,remaining,count){
    if(chosen.length<count){
      let point=0;
      for(const row of remaining){
        check([...chosen,row],[...rolls,[total(remaining),point]],remaining.filter(other=>other!==row),count);
        point+=row[0];
      }
      return;
    }
    const result=secret.draw(max=>{const [expected,point]=rolls.shift();assert.equal(max,expected);return point;});
    assert.equal(rolls.length,0);assert.deepEqual(result,Object.assign({},...chosen.map(([,prize])=>prize)));
    assert(secret.valid(result));
    assert.equal(secret.describePrize(result).split(" • ").length,count);
    assert.equal(!!result.vipHours,!!chosen[0][1].vipHours);
  }
  let firstPoint=0;
  for(const first of secretPrizes){
    for(const count of [1,2,3])
      check([first],[[100,firstPoint],[3,count-1]],secretPrizes.filter(other=>other!==first&&!other[1].vipHours),count);
    firstPoint+=first[0];
  }
  assert(secret.valid({greatness:75}));
  for(const bad of [null,[],{}, {axe:12}, {coins:451}, {coins:450,extra:1}, {greatness:75,coins:450},
    {coins:450,crystals:80,greatness:10,vipHours:1}])assert(!secret.valid(bad));
});
