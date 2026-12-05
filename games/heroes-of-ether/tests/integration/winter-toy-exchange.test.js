"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const winter = require("../../src/server/events/winter-bustle/winter-bustle");
const chestRules = require("../../src/server/events/winter-bustle/winter-chests");
const accounts = require("../../src/server/accounts/account-benefits");
const treasury = require("../../src/server/progression/treasury-capacity");
const { temporary } = require("../temp");

const now = Date.UTC(2026, 11, 5, 12);
const buy = {action:"buyWinterChest"};
const swap = {action:"exchangeToys", selection:[{id:"ball",quantity:75},{id:"gift",quantity:25}]};

function fixture(t) {
  let app;
  t.after(() => app?.close());
  const filePath = path.join(temporary(t, "winter-exchange"), "profiles.json");
  const profiles = new ProfileStore({filePath, journal:true, now:() => now});
  app = createGameServer({profiles, wallNow:() => now, autoTick:false, testBots:{enabled:false}});
  app.events.apply("test", "start", {eventId:"winter-bustle", revision:0, requestId:randomUUID()});
  const run = app.events.active(), {token} = profiles.open();
  const configure = (visit, fields, change) => profiles.transact(visit, randomUUID(), "fixture", p => {
    Object.assign(winter.enter(p,run), fields);
    change?.(p);
  });
  const input = (command, requestId = randomUUID()) => ({runId:run.id, requestId, ...command});
  const apply = (command, active = run) => winter.mutate(profiles,token,command,active,now);
  const player = () => profiles.find(token);
  const state = () => player().winterBustle.runs[run.id];
  return {app, profiles, filePath, run, token, configure, input, apply, player, state};
}

test("old paid tree stages survive a recipe change; the next upgrade debits only the confirmed new recipe", async t => {
  const f = fixture(t);
  const oldCost = {ball:40,snowman:40,gift:50,berry:40,cane:20,snowflake:5};
  const newCost = {ball:40,snowman:40,gift:50,berry:40,cane:20,snowflake:15};
  const previous = f.input({action:"upgrade",stage:3});
  const previousIdentity = JSON.stringify(["winter-bustle","upgrade",f.run.id,null,3,[]]);
  f.profiles.transactProfile(f.token,previous.requestId,previousIdentity,p => {
    Object.assign(winter.enter(p,f.run), {stage:3,toys:{...oldCost}});
  });
  const openTree = new ProfileStore({filePath:f.filePath,now:()=>now});
  try {
    const saved = structuredClone(openTree.find(f.token));
    assert(winter.mutate(openTree,f.token,previous,null,now).replay);
    assert.deepEqual(openTree.find(f.token),saved);
  } finally { await openTree.close(); }

  f.app.httpServer.listen(0,"127.0.0.1");
  await once(f.app.httpServer,"listening");
  const url = "http://127.0.0.1:"+f.app.httpServer.address().port+"/api/winter-bustle";
  const send = async input => {
    const res = await fetch(url,{method:"POST",headers:{Cookie:"sferorumiya_session="+f.token,
      "Content-Type":"application/json"},body:JSON.stringify(input)});
    return {status:res.status,body:await res.json()};
  };
  const upgrade = f.input({action:"upgrade",stage:4,quotedRecipe:JSON.stringify(newCost)});
  assert.equal((await send(upgrade)).status,409);
  assert.deepEqual(f.state().toys,oldCost);
  assert.equal(f.state().stage,3);

  f.configure(f.token,{toys:{...newCost,ball:41,star:2}});
  const before = structuredClone(f.player());
  for (const quotedRecipe of [undefined,JSON.stringify(oldCost)]) {
    const res = await send({...upgrade,quotedRecipe});
    assert.equal(res.status,409);
    assert.match(res.body.error,/Обнови страницу/);
    assert.deepEqual(f.player(),before);
  }
  assert.equal((await send(upgrade)).status,200);
  assert.equal(f.state().stage,4);
  assert.deepEqual(f.state().toys,{ball:1,snowman:0,gift:0,berry:0,cane:0,snowflake:0,star:2});
  assert.equal(f.player().winterBustle.chests.length,3);
  const paid = structuredClone(f.player());
  assert.equal((await send(upgrade)).status,200);
  assert.deepEqual(f.player(),paid);
});

test("selection requires exactly 100 owned toys on the completed tree; currency and scope come from the server", t => {
  const f = fixture(t);
  f.configure(f.token, {stage:4,toys:{ball:250,gift:50}});
  assert.throws(() => f.apply(f.input(swap)), {status:409});
  f.configure(f.token, {stage:5});
  const before = f.player();
  assert.equal(winter.view(before,f.run).toyExchangesUsed, 0);
  for (const selection of [[], null, {}, [{id:"ball",quantity:99}], [{id:"ball",quantity:101}],
    [{id:"ball",quantity:99.5},{id:"gift",quantity:0.5}], [{id:"ball",quantity:"100"}],
    [{id:"ball",quantity:100},{id:"star",quantity:0}], [{id:"ball",quantity:101},{id:"gift",quantity:-1}],
    [{id:"ball",quantity:50},{id:"ball",quantity:50}], [{id:"unknown",quantity:100}],
    [{id:"__proto__",quantity:100}], [{id:"ball",quantity:Number.MAX_SAFE_INTEGER+1}],
    [{id:"ball",count:100}], [{id:"ball",quantity:100,bucks:50}]]) {
    assert.throws(() => f.apply(f.input({action:"exchangeToys",selection})), {status:400});
  }
  for (const arg of [{...swap,quantity:3},{...buy,selection:[]},{...swap,toyExchangesUsed:0}])
    assert.throws(() => f.apply(f.input(arg)), {status:400});
  assert.throws(() => f.apply(f.input({...swap,selection:[{id:"star",quantity:100}]})), {status:409});
  assert.throws(() => f.apply(f.input(swap), null), {status:409});
  assert.throws(() => f.apply(f.input({...buy,runId:"past-run"})), {status:409});
  assert.equal(f.player(), before);
  const req = f.input(swap);
  f.apply(req);
  assert.equal(f.apply({...req,selection:[...swap.selection].reverse()}).replay, true);
  assert.throws(() => f.apply({...req,selection:[{id:"ball",quantity:100}]}), {status:409});
  assert.throws(() => f.apply(f.input(buy,req.requestId)), {status:409});
  assert.deepEqual(f.state().toys, {ball:175,gift:25});
  assert.equal(f.state().toyExchangesUsed, 1);
  assert.equal(f.player().wallet.bucks, before.wallet.bucks+1);
  for (const key of ["stats","daily","presents","presentsEarned","presentProgress"])
    assert.deepEqual(f.state()[key], before.winterBustle.runs[f.run.id][key]);
  for (const used of [-1,0.5,101,"1"]) {
    const bad = structuredClone(f.player());
    bad.winterBustle.runs[f.run.id].toyExchangesUsed = used;
    assert.throws(() => winter.validate(bad));
  }
});

test("failed persistence and overflowing wallet leave the swap and chest purchase retryable", t => {
  const f = fixture(t);
  f.configure(f.token, {stage:5,toys:{ball:75,gift:25},snowTokens:50},
    p => {p.wallet.bucks = Number.MAX_SAFE_INTEGER;});
  let before = f.player();
  assert.throws(() => f.apply(f.input(swap)), {status:409});
  assert.equal(f.player(), before);
  f.configure(f.token, {}, p => {p.wallet.bucks = 7;});
  before = f.player();
  const exchange = f.input(swap), purchase = f.input(buy), save = f.profiles.save;
  f.profiles.save = () => { throw Error("failed journal write"); };
  try {
    assert.throws(() => f.apply(exchange), /failed journal write/);
    assert.throws(() => f.apply(purchase), /failed journal write/);
  } finally { f.profiles.save = save; }
  assert.equal(f.player(), before);
  f.apply(exchange);
  f.apply(purchase);
  assert.deepEqual(f.state().toys, {ball:0,gift:0});
  assert.equal(f.player().wallet.bucks, 8);
  assert.equal(f.player().winterBustle.chests.length, 1);
  assert.equal(f.state().snowTokens, 0);
  assert.equal(f.state().toyExchangesUsed, 1);
});

test("the 100th HTTP exchange is credited once under contention and survives restart; the limit is personal and per run", async t => {
  const f = fixture(t), other = f.profiles.open().token;
  f.configure(f.token, {stage:5, toyExchangesUsed:99, toys:{ball:250,gift:50}, snowTokens:50});
  f.configure(other, {stage:5, toys:{ball:75,gift:25}});
  f.app.httpServer.listen(0, "127.0.0.1");
  await once(f.app.httpServer, "listening");
  const url = "http://127.0.0.1:" + f.app.httpServer.address().port + "/api/winter-bustle";
  const request = async (token, input) => {
    const response = await fetch(url, {method:"POST", headers:{
      Cookie:"sferorumiya_session="+token, "Content-Type":"application/json"}, body:JSON.stringify(input)});
    return {status:response.status, state:await response.json()};
  };
  const oldBucks = f.player().wallet.bucks;
  const attempts = [f.input(swap),f.input(swap)];
  const purchases = [f.input(buy),f.input(buy)];
  const responses = await Promise.all([...attempts.map(body => request(f.token,body)),
    request(other,attempts[0]),...purchases.map(body => request(f.token,body))]);
  assert.deepEqual(responses.slice(0,2).map(r => r.status).sort(), [200,409]);
  assert.equal(responses[2].status, 200);
  assert.deepEqual(responses.slice(3).map(r => r.status).sort(), [200,409]);
  const chest = purchases[responses.slice(3).findIndex(r => r.status === 200)];
  assert.equal((await request(f.token,chest)).status,200);
  const accepted = attempts[responses.findIndex(r => r.status === 200)];
  const duplicate = await request(f.token,accepted);
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.state.toyExchangesUsed, 100);
  assert.equal(duplicate.state.ether, oldBucks+1);
  assert.equal(duplicate.state.snowTokens, 0);
  assert.equal(duplicate.state.chests.length, 1);
  assert.deepEqual(f.state().toys, {ball:175,gift:25});
  assert.equal(f.profiles.find(other).winterBustle.runs[f.run.id].toyExchangesUsed, 1);
  assert.equal((await request(f.token,{...chest,requestId:accepted.requestId})).status, 409);
  await f.app.close();
  const restored = new ProfileStore({filePath:f.filePath, now:() => now});
  try {
    const run = f.run;
    const apply = (body, active) => winter.mutate(restored,f.token,body,active,now);
    assert.equal(apply(chest,null).replay, true);
    assert.equal(apply(accepted,run).replay, true);
    assert.throws(() => apply(f.input(swap),run), {status:409});
    assert.throws(() => apply(f.input(buy),null), {status:409});
    const next = {...run,id:randomUUID()};
    assert.throws(() => apply(f.input(swap),next), {status:409});
    assert.equal(winter.view(restored.find(f.token),next).toyExchangesUsed, 0);
    restored.transact(f.token,randomUUID(),"second tree",p => {
      Object.assign(winter.enter(p,next), {stage:5,toys:{ball:100}});
    });
    const newSwap = {action:"exchangeToys",runId:next.id,requestId:accepted.requestId,selection:[{id:"ball",quantity:100}]};
    assert.throws(() => apply(newSwap,next), {status:409});
    apply({...newSwap,requestId:randomUUID()},next);
    assert.equal(winter.view(restored.find(f.token),next).toyExchangesUsed, 1);
    assert.equal(winter.view(restored.find(f.token),run).toyExchangesUsed, 100);
    assert.equal(restored.find(f.token).wallet.bucks, oldBucks+2);
  } finally { await restored.close(); }
});

test("buying a winter chest on each tree stage charges exactly 50 tokens, with ordinary VIP and Premium rewards only on opening", t => {
  const f = fixture(t);
  for (const [stage,vip,premium] of [[1,false,false],[2,true,false],[3,false,true],[4,true,true],[5,false,false]]) {
    f.configure(f.token, {stage,snowTokens:49}, p => {
      p.account = {...accounts.fresh(),vipUntil:vip?now+3600000:0,premiumUntil:premium?now+3600000:0};
    });
    const purchase = f.input(buy);
    assert.throws(() => f.apply(purchase), {status:409});
    f.configure(f.token, {snowTokens:50});
    const before = f.player();
    f.apply(purchase);
    assert.equal(f.apply(purchase).replay, true);
    const chest = f.player().winterBustle.chests.at(-1);
    assert.ok(chest.stored);
    assert.equal(chest.source, "snowTokens");
    assert.equal(chest.stage, undefined);
    assert.equal(chest.reward, undefined);
    assert.equal(f.state().stage, stage);
    assert.equal(f.state().snowTokens, 0);
    assert.deepEqual(f.player().wallet, before.wallet);
    assert.deepEqual(f.player().inventory, before.inventory);
    assert.deepEqual(f.state().toys, before.winterBustle.runs[f.run.id].toys);
    assert.deepEqual(f.state().stats, before.winterBustle.runs[f.run.id].stats);
    assert.deepEqual(f.state().daily, before.winterBustle.runs[f.run.id].daily);
    assert.equal(winter.view(f.player(),f.run).toyExchangesUsed,0);
    assert.equal(winter.regalia(f.player()).length,stage === 5 ? 1 : 0);
    f.profiles.prepareChest(f.token,chest.id,randomUUID());
    const reward = f.player().winterBustle.chests.at(-1).reward;
    assert.ok(chestRules.validReward(reward));
    assert.equal(reward.factor, vip ? 2 : 1);
    assert.equal(reward.greatnessFactor, premium ? 2 : 1);
    const claim = randomUUID();
    f.profiles.openChest(f.token,chest.id,claim);
    assert.equal(f.profiles.openChest(f.token,chest.id,claim).replay,true);
    assert.equal(f.player().wallet.coins, before.wallet.coins+reward.coins);
    assert.equal(f.player().wallet.bucks, before.wallet.bucks+reward.bucks);
    assert.equal(f.state().toys.gift, (before.winterBustle.runs[f.run.id].toys.gift || 0)+1);
    assert.equal(f.player().winterBustle.chests.length, 0);
  }
});

test("a purchased first-stage chest survives restart outside a full treasury and takes the next free slot", async t => {
  const f = fixture(t);
  f.configure(f.token, {snowTokens:450});
  const requests = Array.from({length:9}, () => f.input(buy));
  for (const req of requests) f.apply(req);
  const chests = f.player().winterBustle.chests;
  assert.equal(chests.length, 9);
  assert.equal(chests.filter(c => c.stored).length, 7);
  const waiting = chests.filter(c => !c.stored);
  assert.equal(waiting.length, 2);
  assert.ok(waiting.every(c => c.waitingSince === now && c.expiresAt === now+3*3600000));
  await f.app.close();
  const restored = new ProfileStore({filePath:f.filePath, now:() => now});
  try {
    const p = () => restored.find(f.token);
    assert.equal(p().winterBustle.runs[f.run.id].stage,1);
    assert.equal(winter.mutate(restored,f.token,requests[7],null,now).replay,true);
    assert.deepEqual(p().winterBustle.chests,chests);
    const first = chests.find(c => c.stored).id;
    restored.prepareChest(f.token,first,randomUUID());
    restored.openChest(f.token,first,randomUUID());
    assert.equal(p().winterBustle.chests.find(c => c.id === waiting[0].id).stored, true);
    assert.equal(p().winterBustle.chests.find(c => c.id === waiting[1].id).expiresAt, now+3*3600000);
    restored.transact(f.token,randomUUID(),"expire waiting",v => treasury.fill(v,now+3*3600000));
    assert.equal(p().winterBustle.chests.filter(c => !c.stored).length,0);
    assert.equal(p().winterBustle.chests.length,7);
    assert.equal(p().winterBustle.runs[f.run.id].snowTokens,0);
  } finally { await restored.close(); }
});

test("all seven toy kinds can fund one exchange and existing craft receipts retain their original identity", t => {
  const f = fixture(t);
  const toys = {ball:10,snowman:20,gift:30,berry:1,cane:17,snowflake:20,star:2};
  f.configure(f.token, {stage:5, toys});
  const old = f.input({action:"craft",toy:"ball"});
  f.profiles.transact(f.token,old.requestId,JSON.stringify(["winter-bustle","craft",f.run.id,"ball",null,[]]), () => {});
  const before = f.player();
  assert.equal(f.apply(old,null).replay, true);
  assert.equal(f.player(),before);
  const selection = Object.entries(toys).map(([id,quantity]) => ({id,quantity}));
  assert.throws(() => f.apply(f.input({action:"exchangeToys",selection},old.requestId)),{status:409});
  const exchange = f.input({action:"exchangeToys",selection});
  f.apply(exchange);
  assert.equal(f.player().wallet.bucks,before.wallet.bucks+1);
  assert.deepEqual(Object.values(f.state().toys),Array(7).fill(0));
  const entries = f.player().transactions.entries.filter(e => e.requestId === exchange.requestId);
  assert.equal(entries.length,1);
  assert.equal(entries[0].label,"Обмен ёлочных игрушек");
});
