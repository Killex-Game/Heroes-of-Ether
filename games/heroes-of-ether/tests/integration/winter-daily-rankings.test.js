"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const path = require("node:path");
const {temporary} = require("../temp");
const {ProfileStore} = require("../../src/server/profiles/profile-store");
const {EventManager} = require("../../src/server/events/event-manager");
const {BossEvent} = require("../../src/server/events/joker-and-magician/joker-event");
const winter = require("../../src/server/events/winter-bustle/winter-bustle");
const manifest = require("../../config/event-manifests/winter-bustle.json");
const rankings = require("../../src/server/rankings/event-leaderboards");
const start = Date.UTC(2026,11,5,20,45), day = rankings.dayAt(start), midnight = rankings.dayEnd(day);
const dayMs = 86400000;
const choices = [{id:"craft",title:"Топ мастеров"},{id:"arena",title:"Топ арены"}];

function fixture(t, journal = false) {
  let at = start;
  const now = () => at, events = new EventManager({now});
  const run = {id:"winter-test",manifest,startsAt:start,endsAt:midnight+2*dayMs};
  events.data.runs.push(run);
  const stores = [];
  t.after(async()=>{for(const store of stores) await store.close();});
  const filePath = journal ? path.join(temporary(t,"winter-daily-rankings"),"profiles.json") : undefined;
  function open() {
    const store = new ProfileStore({filePath,journal,now});
    store.events = events;
    stores.push(store);
    return store;
  }
  const store = open(), {token} = store.open(), p = () => store.find(token);
  const service = new BossEvent(store,events,now,{...winter,key:"winter"});
  t.after(() => service.close());
  const room = (end=at) => ({id:randomUUID(),runId:run.id,end,timedOut:false,
    ranking:() => [{id:p().id,damage:10,fieldGems:3}],tokens:new Map([[p().id,token]])});
  const view = id => rankings.view(store,p(),1,id);
  const craft = (toy, extra={}) => winter.mutate(store,token,
    {action:"craft",requestId:randomUUID(),runId:run.id,toy,...extra},run,at);
  return {store,open,run,events,token,p,service,room,craft,view,time:v=>{at=v;}};
}

test("craft and arena count only issued items, with atomic action and independent daily prize receipts",async t => {
  const f = fixture(t,true);
  f.store.transactProfile(f.token,randomUUID(),"winter-test-supplies",p=>{
    p.inventory.freeze=300;
    p.wallet.bucks=250;
    const s = winter.enter(p,f.run);
    s.stats.craft=55;
    s.stats.tokens=100;
  });
  assert.deepEqual(f.view().boards,choices);
  assert.equal(f.view().boardId,"craft");
  assert.equal(f.view().mine,null);
  assert.equal(f.view("arena").mine,null);
  assert.deepEqual(f.view().prizes,rankings.jokerPrizes);
  const batch = {requestId:randomUUID(),selection:[{id:"freeze",count:300}]};
  const failure = t.mock.method(f.store.journal,"commit",()=>{throw Error("failed craft commit");});
  assert.throws(()=>f.craft("snowman",batch),/failed craft commit/);
  assert.equal(f.view().mine,null);
  failure.mock.restore();
  f.craft("snowman",batch);
  assert.equal(f.craft("snowman",batch).replay,true);
  f.store.transactProfile(f.token,randomUUID(),"chest-gift",p=>winter.gift(p,f.events,start));
  assert.equal(f.view().mine.score,3);
  winter.mutate(f.store,f.token,{action:"mitten",runId:f.run.id,requestId:randomUUID()},f.run,start);
  const room = f.room();
  f.service.settle(room);
  f.service.settle(room);
  f.service.settle(f.room());
  assert.equal(f.view("arena").mine.score,66);
  f.craft("cane");
  assert.equal(f.p().winterBustle.runs[f.run.id].snowTokens,16);
  assert.equal(f.view("arena").mine.score,66);
  assert.equal(f.view().mine.score,4);
  const wallet = {...f.p().wallet};
  const otherAwards = new ProfileStore({now:()=>midnight});
  otherAwards.events = f.events;
  otherAwards.eventRankingReady = () => false;
  otherAwards.data = structuredClone(f.store.data);
  otherAwards.refreshCompetition();
  const baseline = otherAwards.find(f.token);
  f.time(midnight);
  const failedAward = t.mock.method(f.store.journal,"commit",()=>{throw Error("failed prize commit");});
  assert.throws(()=>f.store.refreshCompetition(),/failed prize commit/);
  assert.deepEqual(f.p().wallet,wallet);
  assert.equal(f.store.data.eventDailyRankingResults?.[rankings.resultKey(f.run.id,day,"arena")],undefined);
  failedAward.mock.restore();
  f.store.refreshCompetition();
  assert.equal(f.view().mine,null);
  assert.equal(f.view("arena").mine,null);
  for (const [id,score] of [["craft",4],["arena",66]]) {
    const result = f.store.data.eventDailyRankingResults[rankings.resultKey(f.run.id,day,id)];
    assert.equal(result.boardId,id);
    assert.equal(result.entries[0].score,score);
    assert.deepEqual(result.entries[0].reward,{coins:500,crystals:30,bucks:10,tickets:10});
  }
  assert.equal(f.p().wallet.coins,baseline.wallet.coins+1000);
  assert.equal(f.p().wallet.crystals,baseline.wallet.crystals+60);
  assert.equal(f.p().wallet.bucks,baseline.wallet.bucks+20);
  assert.equal(f.p().roulette.tickets,baseline.roulette.tickets+20);
  const paid = structuredClone(f.p());
  await f.store.close();
  const reopened = f.open();
  reopened.refreshCompetition();
  assert.deepEqual(reopened.find(f.token),paid);
  rankings.validate(reopened.data);
  assert.equal(rankings.due(reopened.data,f.events,midnight),false);
});

test("a delayed arena commit rolls into today only after yesterday's award is sealed",t=>{
  const f = fixture(t), room = f.room(midnight-1);
  const failedBattle = t.mock.method(f.store,"save",()=>{throw Error("battle write failed");});
  assert.throws(()=>f.service.settle(room),/battle write failed/);
  failedBattle.mock.restore();
  assert.equal(f.view("arena").mine,null);
  f.time(midnight);
  f.store.refreshCompetition();
  const receipt = f.store.data.eventDailyRankingResults[rankings.resultKey(f.run.id,day,"arena")];
  assert.deepEqual(receipt.entries,[]);
  f.service.settle(room);
  f.service.settle(room);
  assert.equal(f.view("arena").mine.score,11);
  assert.equal(f.p().winterBustle.lastResult.at,midnight-1);
  assert.deepEqual(receipt.entries,[]);
  const p = structuredClone(f.p());
  delete p.winterBustle;
  winter.payout(p,f.run.id,1,room,10,3,f.run.id,midnight,{});
  assert.deepEqual(p.winterBustle.runs[f.run.id].daily,{[day]:{tokens:11}});
  const oldRun = "previous-run";
  winter.payout(p,oldRun,1,room,10,3,f.run.id,midnight);
  assert.equal(p.winterBustle.runs[oldRun].daily,undefined);
});

test("tied ranks, independent award recovery, empty days and rescheduling",t=>{
  const f = fixture(t), other=f.store.open(), bot=f.store.open();
  for (const token of [f.token,other.token,bot.token]) {
    const p=f.store.find(token), s=winter.enter(p,f.run);
    s.stats={craft:3,tokens:8};
    s.daily={[day]:{craft:3,tokens:token===other.token?4:8}};
    if(token===bot.token)p.testBot=true;
  }
  const craft=f.view(), arena=f.view("arena");
  assert.equal(craft.total,2);
  const ids=[f.p().id,other.profile.id].sort((a,b)=>a.localeCompare(b));
  assert.deepEqual(craft.rows.map(p=>p.id),ids);
  assert.deepEqual(arena.rows.map(p=>p.id),[f.p().id,other.profile.id]);
  // An existing receipt for exactly one board must not suppress the other.
  const partial=structuredClone(f.store.data), craftKey=rankings.resultKey(f.run.id,day,"craft");
  partial.eventDailyRankingResults={[craftKey]:{
    title:choices[0].title,boardId:"craft",runId:f.run.id,day,endsAt:midnight,settledAt:midnight,
    entries:craft.rows.map(({id,score,rank})=>({id,score,rank})),
  }};
  const completed=rankings.settle(partial,f.events,midnight);
  assert.deepEqual(completed.eventDailyRankingResults[craftKey],partial.eventDailyRankingResults[craftKey]);
  const arenaKey=rankings.resultKey(f.run.id,day,"arena");
  assert.deepEqual(completed.eventDailyRankingResults[arenaKey].entries.map(r=>r.id),[f.p().id,other.profile.id]);
  assert.equal(Object.values(completed.profiles).find(p=>p.id===f.p().id).wallet.coins,f.p().wallet.coins+500);
  f.run.stoppedAt=midnight;
  assert.equal(rankings.due(completed,f.events,midnight+dayMs),false);
  delete f.run.stoppedAt;
  const empty=rankings.settle(completed,f.events,midnight+dayMs);
  assert.deepEqual(empty.eventDailyRankingResults[rankings.resultKey(f.run.id,day+1,"craft")].entries,[]);
  const checked={...empty,get profiles(){throw Error("population scan after settlement");}};
  assert.equal(rankings.due(checked,f.events,midnight+dayMs),false);
  assert.equal(rankings.settle(checked,f.events,midnight+dayMs),checked);
  f.run.stoppedAt=start+1000;
  f.time(start+2000);
  assert.equal(f.view(),null);
  f.events.data.runs.push({...f.run,id:"winter-next",startsAt:start+2000,stoppedAt:null});
  assert.equal(f.view("arena").mine,null);
  const joker={...f.run,id:"joker",stoppedAt:null,manifest:{contentPack:"joker-v1"}};
  f.events.data.runs.push(joker);
  assert.equal(f.view().title,"Укротители");
  assert.equal(f.view("arena").runId,"winter-next");
  assert.equal(f.view().boards.length,3);
});

test("a battle completed inside the original run can still enter its open final day after a stop",t=>{
  const f=fixture(t);
  f.run.stoppedAt=start+60000;
  f.events.data.revision++;
  f.time(start+120000);
  const beforeStop=f.room(start+59999);
  f.service.settle(beforeStop);
  f.service.settle(beforeStop);
  const endedAtStop=f.room(f.run.stoppedAt);
  f.service.settle(endedAtStop);
  let state=f.p().winterBustle.runs[f.run.id];
  assert.equal(state.snowTokens,22);
  assert.deepEqual(state.daily,{[day]:{tokens:11}});
  assert.equal(state.stats.tokens,undefined);
  f.time(midnight);
  f.store.refreshCompetition();
  const receipt=f.store.data.eventDailyRankingResults[rankings.resultKey(f.run.id,day,"arena")];
  assert.equal(receipt.entries[0].score,11);
  f.service.settle(f.room(start+59998));
  state=f.p().winterBustle.runs[f.run.id];
  assert.equal(state.snowTokens,33);
  assert.deepEqual(state.daily,{[day]:{tokens:11}});
  assert.deepEqual(f.store.data.eventDailyRankingResults[rankings.resultKey(f.run.id,day,"arena")],receipt);
});

test("archived undated totals remain intact; invalid dated counts and mismatched receipts are rejected",t=>{
  const f=fixture(t), s=winter.enter(f.p(),f.run);
  s.stats={craft:50,tokens:100};
  const legacy=structuredClone(f.store.data);
  delete legacy.winterDailyRankingStartedAt;
  const installed=rankings.settle(legacy,f.events,f.run.endsAt+dayMs);
  assert.equal(installed.eventDailyRankingResults,undefined);
  const saved=Object.values(installed.profiles).find(p=>p.id===f.p().id);
  assert.deepEqual(saved.winterBustle.runs[f.run.id],s);
  winter.validate(saved);
  for (const daily of [[],{bad:{craft:1}},{[day]:{craft:-1}},{[day]:{unknown:1}},
    {[day]:{craft:30},[day+1]:{craft:21}}, {[day]:{tokens:Number.MAX_SAFE_INTEGER},[day+1]:{tokens:1}}]) {
    const invalid=structuredClone(saved);
    invalid.winterBustle.runs[f.run.id].daily=daily;
    assert.throws(()=>winter.validate(invalid),/Повреждены данные зимнего события/);
  }
  const closed=rankings.settle(f.store.data,f.events,midnight);
  rankings.validate(closed);
  closed.eventDailyRankingResults[rankings.resultKey(f.run.id,day,"craft")].boardId="arena";
  assert.throws(()=>rankings.validate(closed),/Повреждён итог/);
});

test("another player's event standings expose only identity fields used by the table",t=>{
  const f=fixture(t), other=f.store.open(), p=f.store.find(other.token);
  const s=winter.enter(p,f.run);
  s.stats={craft:2,tokens:8};
  s.daily={[day]:{craft:2,tokens:8}};
  p.account={...require("../../src/server/accounts/account-benefits").fresh(),vipUntil:midnight,
    currencyClaims:{vip:{coins:day}}};
  p.alchemy={equipped:"alchemy_strength",queue:["alchemy_strength"]};
  p.social={...p.social,giftEffects:{hex:midnight,infection:midnight,other:midnight}};
  f.store.isOnline=id=>id===p.id;
  assert.equal(f.store.identity(p).account.currencyBonuses.vip.coins.claimed,true);
  assert.equal(f.store.identity(p).potionEquipped,"alchemy_strength");
  t.mock.method(f.store,"identity",()=>{throw Error("full player projection");});
  for (const [id,score] of [["craft",2],["arena",8]]) {
    assert.deepEqual(f.view(id).rows,[{
      id:p.id,score,rank:1,name:p.name,level:p.level,online:true,clanPrefix:"",skinId:p.skinId,
      appearance:{avatarFrame:"default"},account:{vip:true,premium:false},
      giftAppearance:{hex:midnight,infection:midnight},
    }]);
  }
});

test("authenticated rankings HTTP response protects rivals in both the cold and cached player lists",async t=>{
  let app;
  t.after(()=>app?.close());
  const f=fixture(t,true), other=f.store.open();
  const rules=require("../../public/shared/alchemy-rules"), potion=rules.potions[0].id;
  f.store.transactProfile(other.token,randomUUID(),"rankings-private-fixture",p=>{
    p.account={...require("../../src/server/accounts/account-benefits").fresh(),premiumUntil:midnight,
      currencyClaims:{premium:{crystals:day}}};
    p.alchemy={version:1,natural:250,ingredients:{},learned:[potion],equipped:potion,queue:[potion]};
    const state=winter.enter(p,f.run);
    state.stats.craft=state.stats.tokens=8;
    state.daily={[day]:{craft:8,tokens:8}};
  });
  const {createGameServer}=require("../../src/server/game-server");
  app=createGameServer({profiles:f.store,events:f.events,autoTick:false,now:()=>start,wallNow:()=>start});
  await new Promise(resolve=>app.httpServer.listen(0,"127.0.0.1",resolve));
  const base="http://127.0.0.1:"+app.httpServer.address().port+"/api/clans?scope=rankings&eventBoard=";
  const cookie=require("../../public/shared/platform-contract").sessionCookie+"="+f.token;
  const full=f.store.identity(f.store.find(other.token));
  assert.equal(full.account.currencyBonuses.premium.crystals.claimed,true);
  assert.deepEqual(full.potionQueue,[potion]);
  assert.equal(app.clans.playerRanks.boards.has("greatness"),false);
  let cachedRows;
  for (const board of ["craft","arena"]) {
    const response=await fetch(base+board,{headers:{Cookie:cookie}});
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(data.eventRanking.boardId,board);
    const standing=data.playerLeaders.find(row=>row.id===other.profile.id);
    const eventStanding=data.eventRanking.rows.find(row=>row.id===other.profile.id);
    assert.equal(standing.name,full.name);
    assert.equal(standing.skinId,full.skinId);
    assert.equal(standing.level,full.level);
    assert.deepEqual(standing.account,{vip:false,premium:true});
    assert.deepEqual(standing.appearance,{avatarFrame:full.appearance.avatarFrame});
    assert.deepEqual(eventStanding.account,standing.account);
    assert.deepEqual(Object.keys(standing).sort(),[
      "account","appearance","clanPrefix","greatness","id","level","name","online",
      "rank","skinId","title","totalXp",
    ].sort());
    assert.equal(data.profile.id,f.p().id);
    assert.equal(data.mine,null);
    const rows=app.clans.playerRanks.boards.get("greatness").rows;
    if (cachedRows) assert.equal(rows,cachedRows);
    cachedRows=rows;
  }
});
