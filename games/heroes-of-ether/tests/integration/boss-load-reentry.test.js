"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { EventManager } = require("../../src/server/events/event-manager");
const { manifest } = require("../../src/server/events/joker-and-magician/joker-rewards");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { createGameServer } = require("../../src/server/game-server");
const { connectParty, prepareParty } = require("../../scripts/benchmarks/mixed-joker-clients.cjs");
const { auditBossResults } = require("../../scripts/benchmarks/audit-capacity.cjs");

test("the same boss clients see their payout and a first frame in successive matches", async t => {
  let now = Math.floor(Date.now() / 60000) * 60000;
  const events = new EventManager({ now: () => now });
  for (const [action, options] of [["upload", {manifest}], ["start", {eventId:manifest.id}]])
    events.apply("fixture", action, {...options, requestId:randomUUID(), revision:events.data.revision});
  const profiles = new ProfileStore({persist:false, now:() => now});
  const app = createGameServer({profiles, events, autoTick:false, wallNow:() => now, testBots:{enabled:false}});
  for (const [key,value] of Object.entries({LOAD_JOKER_REJOIN:"1",LOAD_JOKER_PROTOCOL:"v4"})) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const members = prepareParty(profiles, undefined, 3);
  app.httpServer.listen(0, "127.0.0.1");
  await once(app.httpServer, "listening");
  let party;
  t.after(async () => { party?.close(); await app.close(); });
  party = await connectParty("http://127.0.0.1:" + app.httpServer.address().port, members);
  async function tickUntil(check) {
    const limit = Date.now() + 5000;
    do {
      now += 50;
      await app.tick();
      await delay(10);
      if (check(party.sample())) return;
    } while (Date.now() < limit);
    assert.fail("Expected boss lifecycle transition");
  }
  await tickUntil(sample => sample.stateByClient.every(client => client.frames > 0));
  const rooms = [];
  for (let round = 1; round <= 2; round++) {
    const room = party.sample().members[0].room;
    rooms.push(room);
    now += 61000;
    await app.tick();
    now += 301000;
    await tickUntil(sample => sample.reentryFrames.every(count => count === round));
    assert(party.sample().members.every(member => member.room !== room));
  }
  const {settlements, reentryFrames} = await party.drain();
  assert.deepEqual(reentryFrames, [2,2,2]);
  for (const proof of settlements) assert.deepEqual(proof.results.map(r=>r.room), rooms);
  const byId = new Map(members.map(p => [p.id, profiles.byId(p.id)]));
  assert.deepEqual(auditBossResults(settlements, byId), {players:3, rooms:2, awards:6, gems:0});
  const inconsistent = structuredClone(settlements);
  inconsistent[0].packs++;
  assert.throws(() => auditBossResults(inconsistent, byId));
});
