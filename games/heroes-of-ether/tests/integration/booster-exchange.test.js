"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const {ProfileStore} = require("../../src/server/profiles/profile-store");
const {rotation, offerList} = require("../../src/server/shop/exchange-catalog");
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

test("Lite grants one separate ticket on opening, including VIP and replay after the offer ends",t=>{
  const f=setup(), secret=require("../../src/server/shop/secret-chest");
  const lite=require("../../src/server/accounts/lite-account");
  const slots=[{coins:50},{crystals:15},{coins:1},{crystals:1},{greatness:1},{vipHours:1}];
  t.mock.method(secret,"draw",()=>({slots}));
  const endsAt=monday+60000, config={events:[{id:"lite-test",startsAt:monday,endsAt}],testEnabled:false};
  f.store.rouletteConfig=config;
  lite.activate(f.p(),config,monday,"lite-test");
  const start=f.p().roulette.tickets;
  const order=destination=>({...f.input("secret",[{id:"hook",count:1000}]),destination});
  f.p().inventory.hook=3000;
  f.run(order("store"));
  const chestId=f.p().clanChests.items.at(-1).id;
  const action=type=>({action:type,chestId,requestId:randomUUID()});
  f.store.clanChestAction(f.token,action("prepare"));
  const preview=require("../../src/server/clans/clan-chest-rewards").view(f.p(),monday,config).items.find(c=>c.id===chestId).reward;
  assert.equal(preview.tickets,1); assert.equal(preview.slots.length,6); assert.equal(f.p().roulette.tickets,start);
  const open=action("open");
  f.store.clanChestAction(f.token,open); f.store.clanChestAction(f.token,open);
  assert.equal(f.p().roulette.tickets,start+1);
  const instant=order("open"), result=f.run(instant);
  assert.equal(result.chestReward.tickets,1); assert.equal(result.chestReward.slots.length,6);
  assert.equal(f.p().roulette.tickets,start+2);
  f.setTime(endsAt);
  assert.deepEqual(f.run(instant).chestReward,result.chestReward);
  assert.equal(f.run(order("open")).chestReward.tickets,undefined);
  assert.equal(f.p().roulette.tickets,start+2);
});

test("VIP and Premium separately or together do not multiply secret chest tickets",()=>{
  const lite=require("../../src/server/accounts/lite-account");
  for (const vip of [false,true]) for(const premium of [false,true]) for(const withLite of [false,true]) {
    const f=setup();
    f.store.rouletteConfig={events:[{id:"fixed",startsAt:monday,endsAt:monday+60000}]};
    f.p().account={...require("../../src/server/accounts/account-benefits").fresh(),
      vipUntil:vip?monday+60000:0,premiumUntil:premium?monday+60000:0};
    if(withLite) lite.activate(f.p(),f.store.rouletteConfig,monday,"fixed");
    const before=f.p().roulette.tickets;
    const result=f.run({...f.input("secret",[{id:"hook",count:800},{id:"freeze",count:200}]),destination:"open"});
    assert.equal(result.chestReward.tickets||0,Number(withLite));
    assert.equal(f.p().roulette.tickets-before,Number(withLite));
  }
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
  assert(!Object.hasOwn(rotation(monday).offers[5],"chances"));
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
test("Daily clan chest enters the treasury once",(t)=>{
  const f=setup(), pick=()=>f.input("v2-0-4",[{id:"freeze",count:500}]);
  f.run(pick());assert.equal(f.p().clanChests.items.length,1);
  assert.equal(f.p().clanChests.items[0].tier,"low");assert.throws(()=>f.run(pick()),/уже получен/);
  assert.equal(view(f.p(),monday).chestDay,rotation(monday).day);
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
  const prize = require("../../src/server/shop/secret-chest").totals(f.p().clanChests.items.at(-1).secretPrize).greatness || 0;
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
test("Saturday eggs remain usable after the event; Tuesday bundle credits both rewards", () => {
  const f=setup(), saturday=monday+5*86400000;
  f.setTime(saturday);
  assert.throws(()=>f.run(f.input("5-0")));
  const purchase=f.input("v2-5-0");
  f.run(purchase);f.run(purchase);
  assert.equal(f.p().inventory.easter_egg,250);
  assert.equal(f.p().wallet.coins,500);
  assert.equal(view(f.p(),saturday).inventory.find(item=>item.id==="easter_egg").count,250);
  assert.equal(view(f.p(),saturday+366*86400000).inventory.find(item=>item.id==="easter_egg").count,250);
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

test("Instant and stored secret chests award the same five slots and optional VIP exactly once", t => {
  const f=setup(), secret=require("../../src/server/shop/secret-chest");
  const slots=[{coins:150},{crystals:50},{coins:200},{axe:12,golden_shield:38},{laser:30},{vipHours:1}];
  const prize={slots}, total=secret.totals(prize);
  assert(secret.valid(prize));
  const draw=t.mock.method(secret,"draw",()=>structuredClone(prize));
  for(const destination of ["store","open"]){
    f.p().inventory.hook=1000;
    f.p().account ||= require("../../src/server/accounts/account-benefits").fresh();
    f.p().account.vipUntil=monday+7200000;
    const before=structuredClone(f.p()), request={...f.input("secret",[{id:"hook",count:1000}]),destination};
    const result=f.run(request);
    if(destination==="store"){
      const id=f.p().clanChests.items.at(-1).id;
      for(let i=0;i<2;i++) f.store.clanChestAction(f.token,{action:"prepare",chestId:id,requestId:randomUUID()});
      assert.deepEqual(f.p().clanChests.items.at(-1).secretPrize,prize);
      const req={action:"open",chestId:id,requestId:randomUUID()};
      f.store.clanChestAction(f.token,req); assert(f.store.clanChestAction(f.token,req).replay);
    }else{
      assert.deepEqual(result.reward,total);
      assert.deepEqual(result.chestReward.slots,slots);
    }
    const paid=structuredClone(f.p()), replay=f.run(request);
    assert(replay.replay);assert.deepEqual(replay.reward,result.reward);assert.equal(replay.rewardText,result.rewardText);
    assert.deepEqual(paid,f.p());assert.equal(paid.wallet.coins-before.wallet.coins,350);
    assert.equal(paid.wallet.crystals-before.wallet.crystals,50);assert.equal(paid.account.vipUntil,monday+10800000);
    for(const id of ["axe","golden_shield","laser"])assert.equal(paid.inventory[id]-(before.inventory[id]||0),total[id]);
  }
  assert.equal(draw.mock.callCount(),2);
});

test("Secret chest bounds, distinct bonus categories, independent VIP and sealed legacy prizes",()=>{
  const secret=require("../../src/server/shop/secret-chest");
  const {BOOSTERS}=require("../../src/server/boosters/booster-catalog");
  const kinds=new Set(),items=new Set();let seed=20261202;
  const next=max=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return Math.floor(seed/4294967296*max);};
  for(let i=0;i<5000;i++){
    const prize=secret.draw(next);assert(secret.valid(prize));
    const {slots}=prize;
    assert(slots[0].coins>=50 && slots[0].coins<=150 && slots[1].crystals>=15 && slots[1].crystals<=50);
    const bonuses=slots.slice(2,5).map(row=>{
      const ids=Object.keys(row),kind=BOOSTERS.get(ids[0])?.tier || ids[0];
      const cap={coins:200,crystals:80,greatness:10,rare:50,event:30}[kind];
      assert(Object.values(row).reduce((s,n)=>s+n,0)<=cap);
      if(["rare","event"].includes(kind)) for(const id of ids){assert.equal(BOOSTERS.get(id).tier,kind);items.add(id);}
      kinds.add(kind);return kind;
    });
    assert.equal(new Set(bonuses).size,3);
  }
  assert.equal(kinds.size,5);
  const expected=[...BOOSTERS.values()].filter(i=>i.ready && i.id!=="snowball" && ["rare","event"].includes(i.tier));
  assert.deepEqual(items,new Set(expected.map(i=>i.id)));
  for(let roll=0;roll<100;roll++){
    const {slots}=secret.draw(max=>max===100?roll:0);
    assert.equal(slots.length,roll===0?6:5);
    if(roll===0)assert.deepEqual(slots[5],{vipHours:1});
  }
  const high=secret.draw(max=>max-1);assert.equal(high.slots[0].coins,150);assert.equal(high.slots[1].crystals,50);
  assert(secret.valid({greatness:75}));assert(secret.valid({coins:450,laser:8,magician_card:8,ice_shield:8}));
  for(const bad of [null,[],{}, {axe:12}, {coins:451}, {slots:[{coins:49},{crystals:15},{coins:5},{crystals:1},{greatness:1}]},
    {slots:[{coins:50},{crystals:15},{coins:5},{coins:1},{greatness:1}]},
    {slots:[{coins:50},{crystals:15},{axe:25,golden_shield:26},{laser:1},{greatness:1}]}])assert(!secret.valid(bad));
});
