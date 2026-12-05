"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const winter = require("../../src/server/events/winter-bustle/workshop");
const notices = require("../../src/server/events/winter-bustle/settlement-notices");
const { fullPresentsOpened } = require("../../src/server/events/winter-bustle/tree-presents");
const { temporary } = require("../temp");

test("lobby notifications survive restarts, acknowledge only the displayed profile and settlement, and show late deltas", async t => {
  let now = Date.UTC(2026,11,5,12), app;
  t.after(() => app?.close());
  const filePath = path.join(temporary(t,"winter-notice"),"profiles.json");
  const profiles = new ProfileStore({filePath, journal:true, now:() => now});
  app = createGameServer({profiles, wallNow:() => now, autoTick:false, testBots:{enabled:false}});
  const {token} = profiles.open(), other = profiles.open().token;
  const event = (action,fields) => app.events.apply("test",action,{
    ...fields,revision:app.events.data.revision,requestId:randomUUID()});
  const start = () => {now = Math.ceil(now / 60000) * 60000; event("start",{eventId:"winter-bustle"}); return app.events.active();};
  const stop = run => {now++; event("stop",{runId:run.id}); profiles.refreshCompetition();};
  const first = start();
  for (const visit of [token,other]) {
    profiles.transact(visit,randomUUID(),"seed prizes",p => {
      Object.assign(winter.enter(p,first),{stage:2,toys:{gift:3},presents:2,presentsEarned:6});
    });
  }
  assert.deepEqual(profiles.view(profiles.find(token)).winterSettlementNotices,[]);
  stop(first);
  app.httpServer.listen(0,"127.0.0.1");
  await once(app.httpServer,"listening");
  const url = "http://127.0.0.1:"+app.httpServer.address().port+"/api/profile";
  async function request(visit,body) {
    const response = await fetch(url+(body?"/winter-settlement/read":""),{
      method:body?"POST":"GET",headers:{Cookie:"sferorumiya_session="+visit,"Content-Type":"application/json"},
      body:body && JSON.stringify(body)});
    return {status:response.status,...await response.json()};
  }
  const visible = async visit => (await request(visit)).profile.winterSettlementNotices;
  const [original] = await visible(token), [independent] = await visible(other);
  assert.notEqual(independent.id,original.id);
  assert.deepEqual([original.runId,original.toys,original.presents,original.cakes,original.at],[first.id,3,2,23,now]);
  assert.equal(fullPresentsOpened(profiles.find(token).winterBustle.runs[first.id]),4);
  const mark = n => ({requestId:randomUUID(),runId:n.runId,noticeId:n.id});
  const old = mark(original);
  assert.equal((await request(other,old)).status,409);
  assert.equal((await request("",old)).status,401);
  assert.deepEqual(await visible(other),[independent]);
  const late = (run,toyCount,presentCount) => profiles.transact(token,randomUUID(),"late prizes",p => {
    const s = winter.enter(p,run);
    s.toys.gift = (s.toys.gift || 0)+toyCount;
    s.presents = (s.presents || 0)+presentCount;
    s.presentsEarned = (s.presentsEarned || 0)+presentCount;
  });
  late(first,1,1);
  assert.equal((await request(token,old)).status,409);
  const [updated] = await visible(token);
  assert.notEqual(updated.id,original.id);
  assert.deepEqual([updated.toys,updated.presents,updated.cakes],[4,3,34]);
  const confirmed = mark(updated);
  const before = profiles.find(token);
  const fail = t.mock.method(profiles,"save",()=>{throw Error("failed read receipt");});
  assert.throws(() => notices.acknowledge(profiles,token,confirmed),/failed read receipt/);
  fail.mock.restore();
  assert.equal(profiles.find(token),before);
  const responses = await Promise.all([request(token,confirmed),request(token,confirmed)]);
  assert.deepEqual(responses.map(r => r.status),[200,200]);
  assert.ok(responses.every(r => r.profile.winterSettlementNotices.length === 0));
  assert.deepEqual(profiles.find(token).inventory,before.inventory);
  assert.deepEqual(profiles.find(token).wallet,before.wallet);
  assert.equal(fullPresentsOpened(profiles.find(token).winterBustle.runs[first.id]),4);
  now++;
  late(first,1,1);
  const [delta] = await visible(token);
  assert.deepEqual([delta.toys,delta.presents,delta.cakes],[1,1,11]);
  assert.notEqual(delta.id,updated.id);
  const replay = await request(token,confirmed);
  assert.equal(replay.status,200);
  assert.equal(replay.replay,true);
  assert.deepEqual(replay.profile.winterSettlementNotices,[delta]);
  const next = start();
  late(next,0,1);
  stop(next);
  const pending = await visible(token);
  assert.equal(pending.length,2);
  assert.deepEqual(pending[0],delta);
  assert.deepEqual([pending[1].runId,pending[1].toys,pending[1].presents,pending[1].cakes],[next.id,0,1,10]);
  assert.deepEqual(await visible(other),[independent]);
  await app.close();
  const restored = new ProfileStore({filePath,now:()=>now});
  try {
    assert.deepEqual(restored.view(restored.find(token)).winterSettlementNotices,pending);
    assert.equal(notices.acknowledge(restored,token,confirmed).replay,true);
    const latest = mark(pending[1]);
    assert.deepEqual(notices.acknowledge(restored,token,latest).profile.winterSettlementNotices,[delta]);
    assert.throws(() => notices.acknowledge(restored,token,{...latest,noticeId:delta.id,runId:delta.runId}), {status:409});
    assert.deepEqual(notices.acknowledge(restored,token,mark(delta)).profile.winterSettlementNotices,[]);
    assert.deepEqual(restored.view(restored.find(other)).winterSettlementNotices,[independent]);
  } finally { await restored.close(); }
});

test("saved settlement verifies amounts, previously acknowledged counts and unopened boxes", () => {
  const saved = {toys:1,presents:2,cakes:21,at:1};
  const state = {presentsEarned:10,presents:4,toySettlement:saved};
  assert.ok(notices.valid(state));
  assert.equal(fullPresentsOpened(state),4);
  assert.equal(fullPresentsOpened({...state,toySettlement:undefined}),6);
  assert.equal(fullPresentsOpened({...state,presentsEarned:1000}),500);
  for (const fields of [{toys:-1},{at:1.5},{cakes:22},{presents:7,cakes:71},
    {acknowledgedPresents:3},{acknowledgedToys:2},{acknowledgedToys:null},
    {toys:Number.MAX_SAFE_INTEGER,cakes:Number.MAX_SAFE_INTEGER}]) {
    assert.equal(notices.valid({...state,toySettlement:{...saved,...fields}}),false);
  }
  assert.ok(notices.valid({...state,toySettlement:{...saved,acknowledgedPresents:2,acknowledgedToys:1}}));
});
