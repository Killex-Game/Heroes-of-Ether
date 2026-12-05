"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { temporary } = require("../temp");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { EventManager } = require("../../src/server/events/event-manager");
const workshop = require("../../src/server/events/winter-bustle/workshop");
const settlement = require("../../src/server/events/winter-bustle/toy-settlement");
const manifest = require("../../config/event-manifests/winter-bustle.json");

for (const manual of [true,false]) {
  test("Winter leftovers pay offline inventories once across a failed save and restart on " +
      (manual ? "manual stop" : "scheduled expiry"), async t => {
    let time = Date.UTC(2026,11,5,10);
    const now = () => time, events = new EventManager({now});
    events.apply("owner","start",{eventId:"winter-bustle",revision:0,requestId:randomUUID()});
    const run = events.active();
    let store;
    t.after(() => store?.close());
    const options = {now, filePath:path.join(temporary(t,"winter-leftovers"),"profiles.json"),
      journal:true, incrementalSettlement:manual};
    const open = () => { const s = new ProfileStore(options); s.events = events; return s; };
    store = open();
    const profiles = [store.open(),store.open()];
    const stocks = [{gift:5,snowman:10},{ball:1,berry:2,cane:3,snowflake:4,star:5}];
    for (const [i,{token}] of profiles.entries()) {
      store.transact(token,randomUUID(),"seed remaining toys",p => {
        Object.assign(workshop.enter(p,run),{stage:i ? 5 : 1,toys:stocks[i],presents:300,presentsEarned:600});
        p.inventory.cake = 4;
        p.account = require("../../src/server/accounts/account-benefits").fresh();
        p.account.vipUntil = p.account.premiumUntil = run.endsAt + 86400000;
      });
    }
    assert.equal(settlement.due(store.data, events, time),false);
    if (manual) {
      time += 60000;
      events.apply("owner","stop",{runId:run.id,revision:events.data.revision,requestId:randomUUID()});
    } else {
      await store.close();
      time = run.endsAt;
      store = open(); // The process was down at the deadline.
    }
    assert.equal(settlement.due(store.data,events,time),true);
    const broken = t.mock.method(store.journal,"commit",() => { throw Error("offline conversion write failed"); });
    assert.throws(() => store.refreshCompetition(),/offline conversion write failed/);
    broken.mock.restore();
    for (const [i,{token}] of profiles.entries()) {
      assert.equal(store.find(token).inventory.cake,4);
      assert.deepEqual(store.find(token).winterBustle.runs[run.id].toys,stocks[i]);
    }
    assert(store.refreshCompetition());
    for (const {token} of profiles) {
      const p=store.find(token), state=p.winterBustle.runs[run.id];
      assert.equal(p.inventory.cake,3019);
      assert.deepEqual(state.toys,{});
      assert.equal(state.presents,0);
      assert.equal(state.presentsEarned,600);
      assert.deepEqual(state.toySettlement,{toys:15,presents:300,cakes:3015,at:time});
    }
    assert.equal(settlement.due(store.data,events,time),false);
    await store.close();
    store = open();
    store.refreshCompetition();
    assert.equal(store.find(profiles[0].token).inventory.cake,3019);
    const nextStart = time+60000;
    time = nextStart;
    events.apply("owner","start",{eventId:"winter-bustle",revision:events.data.revision,requestId:randomUUID()});
    const later = events.active();
    store.transact(profiles[0].token,randomUUID(),"confirmed previous arena pickup",p => {
      p.winterBustle.runs[run.id].toys.gift = 1;
      workshop.enter(p,later).toys.gift = 3;
    });
    const p=store.find(profiles[0].token);
    assert.equal(p.inventory.cake,3020);
    assert.deepEqual(p.winterBustle.runs[run.id].toys,{});
    assert.deepEqual(p.winterBustle.runs[later.id].toys,{gift:3});
    assert.equal(store.find(profiles[1].token).inventory.cake,3019);
  });
}

test("An inventory at its representable limit retains any unpaid toys for later settlement", () => {
  const events={data:{runs:[{id:"snow",manifest,startsAt:100,endsAt:200}]}};
  const p={revision:1,inventory:{cake:Number.MAX_SAFE_INTEGER-1},
    winterBustle:{runs:{snow:{toys:{gift:3}}}}};
  const original={profiles:{user:p}};
  const next=settlement.settle(original,events,200);
  assert.equal(next.profiles.user.inventory.cake,Number.MAX_SAFE_INTEGER);
  assert.equal(next.profiles.user.winterBustle.runs.snow.toys.gift,2);
  assert.equal(original.profiles.user.winterBustle.runs.snow.toys.gift,3);
  assert.equal(settlement.due(next,events,200),false);
  const user={...next.profiles.user,inventory:{cake:6}};
  const resumed=settlement.settle({profiles:{user}},events,201);
  assert.equal(resumed.profiles.user.inventory.cake,8);
  assert.deepEqual(resumed.profiles.user.winterBustle.runs.snow.toys,{});
});
