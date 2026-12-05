"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const winter = require("../../src/server/events/winter-bustle/workshop");
const { temporary } = require("../temp");

test("concurrent HTTP openings across the personal limit credit one full prize and ten cakes", async t => {
  const now = Date.UTC(2026, 11, 5, 12);
  let app;
  t.after(() => app?.close());
  const filePath = path.join(temporary(t, "winter-present-http"), "profiles.json");
  const profiles = new ProfileStore({filePath, journal:true, now:() => now});
  app = createGameServer({profiles, wallNow:() => now, autoTick:false, testBots:{enabled:false}});
  app.events.apply("test", "start", {eventId:"winter-bustle", revision:0, requestId:randomUUID()});
  const run = app.events.active(), {token} = profiles.open();
  const other = profiles.open();
  for (const [visitor, spent, balance] of [[token,499,4],[other.token,0,1]]) {
    profiles.transact(visitor, randomUUID(), "old winter progress", p => {
      Object.assign(winter.enter(p, run), {stage:2,presentsEarned:spent+balance,presents:balance});
    });
  }
  app.httpServer.listen(0, "127.0.0.1");
  await once(app.httpServer, "listening");
  const url = "http://127.0.0.1:" + app.httpServer.address().port + "/api/winter-bustle";
  const request = async (visitor, id, quantity) => {
    const response = await fetch(url, {method:id ? "POST" : "GET",
      headers:{Cookie:"sferorumiya_session="+visitor,"Content-Type":"application/json"},
      body:id && JSON.stringify({action:"openPresent",runId:run.id,requestId:id,quantity})});
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.equal((await request(token)).fullPresentsOpened, 499);
  const a = randomUUID(), b = randomUUID(), c = randomUUID();
  const before = structuredClone(profiles.find(token));
  const [first, second, duplicate, independent] = await Promise.all([
    request(token,a,3), request(token,b), request(token,a,3), request(other.token,c),
  ]);
  assert.deepEqual(first.presentPrizes, duplicate.presentPrizes);
  const rewards = [...first.presentPrizes,second.presentPrize];
  const full = rewards.find(r => r.coins === 100);
  assert.ok(full);
  assert.equal(rewards.length,4);
  for (const reward of rewards.filter(r=>r!==full)) assert.deepEqual(reward, {items:{cake:10}});
  const profile = profiles.find(token);
  const counts = {...before.inventory, cake:(before.inventory.cake || 0)+30};
  for (const [id, quantity] of Object.entries(full.items)) counts[id] = (counts[id] || 0) + quantity;
  assert.deepEqual(profile.inventory, counts);
  assert.equal(profile.wallet.coins - before.wallet.coins, 100);
  assert.equal(profile.winterBustle.runs[run.id].toys.gift, 1);
  assert.equal(independent.presentPrize.coins, 100);
  assert.equal(independent.fullPresentsOpened, 1);
  const final = await request(token);
  assert.equal(final.presents, 0);
  assert.equal(final.fullPresentsOpened, 500);
  assert.equal(profile.winterBustle.runs[run.id].presentsEarned, 503);
});
