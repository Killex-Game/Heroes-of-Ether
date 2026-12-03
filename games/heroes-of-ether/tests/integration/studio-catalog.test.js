"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const {randomUUID} = require("node:crypto");
const {once} = require("node:events");
const {temporary} = require("../temp");
const {ProfileStore} = require("../../src/server/profiles/profile-store");
const {createGameServer} = require("../../src/server/game-server");
const {OwnerAccess} = require("../../src/server/admin/owner-access");
const catalog = require("../../src/server/admin/studio-catalog");
const items = require("../../src/server/shop/studio-items");
const monday = Date.parse("2026-11-30T12:00:00+03:00");
const custom = {name:"Учебный набор", weekday:-1, currency:"coins", price:13,
  rewards:[{id:"freeze",amount:7},{id:"crystals",amount:3}]};
function fixture(t, journal = false) {
  const filePath = journal ? path.join(temporary(t,"studio-catalog"),"world.json") : null;
  const store = new ProfileStore({filePath, journal, now:() => monday});
  const owner = store.open(), player = store.open(), access = new OwnerAccess({ownerId:owner.profile.id,now:() => monday});
  const command = extra => ({revision:catalog.view(store).revision, requestId:randomUUID(), reason:"Проверка витрины", ...extra});
  const edit = extra => catalog.apply(store,access,owner.profile,command(extra));
  return {store,owner,player,access,filePath,edit,command};
}
test("owner catalog rejects stale, unauthorized and invalid changes; audit, receipts and custom content survive recovery",async t => {
  const f = fixture(t,true), create = f.command({action:"create",domain:"exchange",values:custom});
  const original = f.store.data;
  assert.throws(() => catalog.apply(f.store,f.access,f.player.profile,create),{status:403});
  for (const values of [{...custom,rewards:[]},{...custom,rewards:[{id:"__proto__",amount:1}]},
    {...custom,rewards:[custom.rewards[0],custom.rewards[0]]},{...custom,currency:"boosters",price:11},{...custom,code:"x"},
    {...custom,weekday:7},{...custom,price:0}]) assert.throws(() => f.edit({action:"create",domain:"exchange",values}),{status:400});
  assert.strictEqual(f.store.data,original);
  const save = f.store.save;
  f.store.save = () => { throw Error("disk full"); };
  assert.throws(() => catalog.apply(f.store,f.access,f.owner.profile,create),/disk full/);
  assert.strictEqual(f.store.data,original);
  f.store.save = save;
  const result = catalog.apply(f.store,f.access,f.owner.profile,create);
  const id = result.itemId;
  assert.equal(result.revision,1);
  assert.equal(result.groups.exchange.find(row => row.id === id).name,custom.name);
  const audit = f.store.data.administration.audit.at(-1);
  assert.equal(audit.before,null); assert.equal(audit.after.price,13);
  assert.equal(catalog.apply(f.store,f.access,f.owner.profile,create).itemId,id);
  assert.throws(() => f.edit({...create,reason:"Другая правка"}),{status:409});
  assert.throws(() => f.edit({action:"edit",domain:"exchange",id,values:custom,revision:0}),{status:409});
  f.edit({action:"hide",domain:"exchange",id});
  assert.ok(!items.rotation(monday,f.store.data).offers.some(row => row.id === id));
  f.edit({action:"restore",domain:"exchange",id});
  f.edit({action:"edit",domain:"exchange",id,values:{...custom,weekday:1,price:21}});
  assert.ok(!items.rotation(monday,f.store.data).offers.some(row => row.id === id));
  assert.equal(items.rotation(monday+86400000,f.store.data).offers.find(row => row.id === id).cost.amount,21);
  f.edit({action:"edit",domain:"exchange",id:"v2-0-1",values:{...custom,weekday:4}});
  assert.ok(!items.rotation(monday,f.store.data).offers.some(row => row.id === "v2-0-1"));
  assert.equal(items.rotation(monday+4*86400000,f.store.data).offers.filter(row => row.id === "v2-0-1").length,1);
  assert.throws(() => f.edit({action:"delete",domain:"gift",id:"ring"}),{status:409});
  await f.store.close();
  const restored = new ProfileStore({filePath:f.filePath, now:() => monday});
  assert.deepEqual(catalog.view(restored),catalog.view(f.store));
  assert.equal(catalog.apply(restored,f.access,f.owner.profile,create).replay,true);
  catalog.apply(restored,f.access,f.owner.profile,f.command({action:"delete",domain:"exchange",id}));
  assert.ok(!catalog.view(restored).groups.exchange.some(row => row.id === id));
});
test("public HTTP listings, confirmed prices, grants, stale cards and replays follow owner edits in the running game",async t => {
  const f = fixture(t);
  const app = createGameServer({profiles:f.store, ownerAccess:f.access, wallNow:() => monday,
    autoTick:false, testBots:{enabled:false}});
  app.httpServer.listen(0,"127.0.0.1"); await once(app.httpServer,"listening"); t.after(() => app.close());
  const base = "http://127.0.0.1:" + app.httpServer.address().port;
  const request = async (route,body,expected=200,headers={}) => {
    const response = await fetch(base + route, {method:body ? "POST" : "GET",
      headers:{Cookie:"sferorumiya_session=" + f.player.token, Origin:base, "Content-Type":"application/json",...headers},
      ...(body && {body:JSON.stringify(body)})});
    const data = await response.json(); assert.equal(response.status,expected,JSON.stringify(data)); return data;
  };
  const buyer = () => f.store.find(f.player.token);
  const getBooster = async () => (await request("/api/profile")).catalog.items.find(row => row.id === "freeze");
  const old = await getBooster(), beforeCoins = buyer().wallet.coins, beforeCrystals = buyer().wallet.crystals;
  const oldCount = buyer().inventory.freeze || 0;
  const first = await request("/api/profile");
  const known = { "X-Killex-Catalog": first.catalogVersion };
  assert.match(first.catalogVersion, /^[\w-]{43}$/);
  const next = await request("/api/profile",null,200,known);
  assert.equal(next.catalog, undefined);
  assert.equal(next.profile.id, f.player.profile.id);
  assert.deepEqual(next.profile.wallet, first.profile.wallet);
  assert.equal(next.catalogVersion, first.catalogVersion);
  f.edit({action:"edit",domain:"booster",id:"freeze",values:{currency:"crystals",price:3,purchaseLevel:1}});
  const changed = await request("/api/profile",null,200,known);
  assert.notEqual(changed.catalogVersion, first.catalogVersion);
  assert.equal(changed.catalog.items.find(row => row.id === "freeze").price.amount, 3);
  require("../../src/server/admin/studio-mechanics").apply(f.store,f.access,f.owner.profile,{
    revision:0, requestId:randomUUID(), reason:"Проверка времени заморозки",
    changes:{booster_freeze_durationMs:8000},
  });
  const tuned = await request("/api/profile",null,200,{"X-Killex-Catalog":changed.catalogVersion});
  assert.notEqual(tuned.catalogVersion, changed.catalogVersion);
  assert.equal(tuned.catalog.items.find(row => row.id === "freeze").durationMs, 8000);
  await request("/api/profile",null,401,{"X-Killex-Catalog":tuned.catalogVersion,
    "X-Killex-Profile":f.player.profile.id,Cookie:""});
  const booster = await getBooster(); assert.equal(booster.price.amount,3); assert.equal(booster.price.currency,"crystals");
  const purchase = {requestId:randomUUID(),boosterId:"freeze",quantity:10,offerRevision:booster.offerRevision};
  await request("/api/shop/buy",{...purchase,offerRevision:old.offerRevision},409);
  await request("/api/shop/buy",purchase);
  assert.equal(buyer().wallet.crystals,beforeCrystals-3); assert.equal(buyer().inventory.freeze,oldCount+10);
  f.edit({action:"hide",domain:"booster",id:"freeze"});
  assert.equal((await getBooster()).shopHidden,true);
  assert.equal((await request("/api/shop/buy",purchase)).replay,true);
  await request("/api/shop/buy",{...purchase,requestId:randomUUID()},409);
  assert.equal(buyer().inventory.freeze,oldCount+10);
  f.edit({action:"edit",domain:"gift",id:"ring",values:{currency:"coins",price:11}});
  const gifts = (await request("/api/social")).catalog, ring = gifts.find(row => row.id === "ring");
  assert.equal(ring.price,11); assert.equal(ring.currency,"coins");
  const send = {action:"gift",requestId:randomUUID(),targetId:f.owner.profile.id,giftId:ring.id,confirmed:true,offerRevision:ring.offerRevision};
  await request("/api/social/action",{...send,offerRevision:undefined},409);
  await request("/api/social/action",send);
  assert.equal(buyer().wallet.coins,beforeCoins-11);
  assert.equal(f.store.find(f.owner.token).social.gifts.find(r => r.id === "ring").count,1);
  f.edit({action:"hide",domain:"gift",id:"ring"});
  assert.ok(!(await request("/api/social")).catalog.some(row => row.id === "ring"));
  assert.equal((await request("/api/social/action",send)).replay,true);
  assert.equal(f.store.socialState(f.owner.token).social.gifts.find(row => row.id === "ring").count,1);
  await request("/api/social/action",{...send,requestId:randomUUID()},409);
  const id = f.edit({action:"create",domain:"exchange",values:custom}).itemId;
  const rotation = await request("/api/exchange"), offer = rotation.offers.find(row => row.id === id);
  assert.deepEqual(offer.cost,{currency:"coins",amount:13}); assert.deepEqual(offer.reward,{freeze:7,crystals:3});
  const exchange = {day:rotation.day,offerId:id,items:[],offerRevision:offer.offerRevision,requestId:randomUUID()};
  assert.deepEqual((await request("/api/exchange",exchange)).reward,offer.reward);
  assert.equal(buyer().wallet.coins,beforeCoins-24); assert.equal(buyer().wallet.crystals,beforeCrystals);
  assert.equal(buyer().inventory.freeze,oldCount+17);
  f.edit({action:"edit",domain:"exchange",id,values:{...custom,price:31}});
  assert.equal((await request("/api/exchange")).offers.find(row => row.id === id).cost.amount,31);
  await request("/api/exchange",{...exchange,requestId:randomUUID()},409);
  f.edit({action:"delete",domain:"exchange",id});
  const replay = await request("/api/exchange",exchange); assert.equal(replay.replay,true); assert.deepEqual(replay.reward,offer.reward);
  assert.equal(buyer().wallet.coins,beforeCoins-24); assert.equal(buyer().inventory.freeze,oldCount+17);
  await request("/api/exchange",{...exchange,requestId:randomUUID()},409);
});
test("custom decorative gift keeps its image, private complaint evidence, notices and delivered text after repricing, archive and recovery",async t => {
  const f = fixture(t,true);
  const values = {name:"Медаль друзей",description:"Памятный подарок.",iconId:"ring",currency:"coins",price:17};
  assert.throws(() => f.edit({action:"create",domain:"gift",values:{...values,iconId:"https://example.com/image"}}),{status:400});
  const id = f.edit({action:"create",domain:"gift",values}).itemId;
  const sale = () => f.store.socialState(f.player.token).catalog.find(g => g.id === id);
  assert.equal(sale().category,"decorative"); assert.equal(sale().name,values.name);
  assert.match(sale().icon,/ring\.webp$/); assert.equal(sale().durationMs,0);
  const send = {action:"gift-anonymous",confirmed:true,anonymous:true,message:"Привет, герой!",targetId:f.owner.profile.id,
    offerRevision:sale().offerRevision,giftId:id,requestId:randomUUID()};
  const start = f.store.find(f.player.token).wallet.coins;
  assert.equal(f.store.socialAction(f.player.token,send).replay,false);
  f.edit({action:"edit",domain:"gift",id,values:{currency:"crystals",price:1}});
  assert.throws(() => f.edit({action:"edit",domain:"gift",id,values:{...values,name:"Другое имя"}}),{status:400});
  assert.throws(() => f.edit({action:"delete",domain:"gift",id}),{status:409});
  f.edit({action:"hide",domain:"gift",id});
  assert.equal(sale(),undefined);
  assert.throws(() => f.store.socialAction(f.player.token,{...send,requestId:randomUUID()}),{status:409});
  assert.equal(f.store.socialAction(f.player.token,send).replay,true);
  await f.store.close();
  const restored = new ProfileStore({filePath:f.filePath,now:() => monday}), recipient = restored.find(f.owner.token);
  assert.equal(restored.find(f.player.token).wallet.coins,start-17);
  assert.equal(recipient.social.gifts.length,0);
  assert.equal(recipient.social.studioGifts.length,1);
  assert.equal(restored.socialState(f.owner.token).social.giftSummary.groups[0].gift.name,values.name);
  const history = require("../../src/server/profiles/gift-history");
  const page = history.page(recipient,id,null,monday,true,0,false,restored.data);
  assert.equal(page.gift.name,values.name); assert.equal(page.history[0].message,send.message);
  assert.equal(page.history[0].anonymous,true); assert.equal(page.history[0].fromId,undefined);
  const ref = {id,ordinal:1,recipientId:f.owner.profile.id};
  const complaint = history.complaintEvidence(restored,recipient,ref);
  assert.equal(complaint.senderId,f.player.profile.id); assert.equal(complaint.originalMessage,send.message);
  assert.equal(complaint.currency,"coins"); assert.equal(complaint.price,17);
  assert.deepEqual(history.senderPage(recipient,id,1,0,monday,restored.data).senders,[{anonymous:true,count:1}]);
  restored.socialAction(f.owner.token,{action:"gifts-seen",requestId:randomUUID(),through:[{giftId:id,through:1}]});
  assert.equal(restored.socialState(f.owner.token).social.giftSummary.total,0);
  const result = catalog.apply(restored,f.access,f.owner.profile,f.command({action:"restore",domain:"gift",id}));
  assert.equal(result.groups.gift.find(g => g.id === id).hidden,false);
  assert.equal(restored.socialState(f.player.token).catalog.find(g => g.id === id).currency,"crystals");
});
