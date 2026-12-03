"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { once } = require("node:events"), { performance } = require("node:perf_hooks");
const { setTimeout: delay } = require("node:timers/promises");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { HTTP_LIMITS } = require("../../src/server/http/request-rate-limits");
const { lobbySession } = require("../../scripts/benchmarks/arena-lobby-session.cjs");
const { Decoder } = require("../../public/shared/arena-wire");

test("browser entry prepares equipment, honors a refused reservation and sees a new life", {timeout:15000}, async t => {
  const before = process.env.LOAD_ARENA_ENTRY;
  process.env.LOAD_ARENA_ENTRY = "browser";
  t.after(() => {
    if (before === undefined) delete process.env.LOAD_ARENA_ENTRY;
    else process.env.LOAD_ARENA_ENTRY = before;
  });
  let rateTime = 0;
  const profiles = new ProfileStore({filePath:null});
  const player = profiles.open(), id = profiles.find(player.token).id;
  const app = createGameServer({profiles, rateNow:()=>rateTime, testBots:{enabled:false},
    httpLimits:{...HTTP_LIMITS,mutation:{capacity:2,perSecond:1}}});
  const calls = [];
  app.httpServer.on("request", (req,res) => {
    if (req.method !== "POST") return;
    res.on("finish", () => {
      calls.push([req.url,res.statusCode]);
      if (req.url === "/api/arena-reservations" && res.statusCode === 429) rateTime += 1000;
    });
  });
  app.httpServer.listen(0,"127.0.0.1");
  await once(app.httpServer,"listening");
  const client = {}, completed = [];
  let session, nextEntry, decoder, playerId, ready;
  const firstState = new Promise(resolve => { ready=resolve; });
  t.after(async () => {client.ws?.terminate();await app.close();});
  const setup = {token:player.token,profileId:id,roomId:"arena-1",url:"ws://127.0.0.1:"+app.httpServer.address().port};
  session = lobbySession(client,setup,(_raw,packet) => {
    if (packet.type === "welcome") {
      playerId=packet.id;
      decoder=new Decoder();
    }
    if (packet.type === "state") {
      const self=decoder.decode(packet).players.find(p=>p.id===playerId);
      if (self) ready(self.spawnSerial);
    }
    if (packet.type === "lifeEnded") {
      rateTime += 1000;
      client.lastLifeEndAt = performance.now();
      nextEntry = session.finishLife(packet);
    }
  }, result=>completed.push(result));
  await session.enter();
  client.ws.send(JSON.stringify({type:"leaveLife",spawnSerial:await firstState}));
  const deadline = performance.now()+10000;
  while (!completed.length && !session.metrics.errors && performance.now()<deadline) await delay(20);
  await nextEntry;
  assert.equal(session.metrics.lastError,null);
  assert.equal(completed.length,1);
  assert.equal(session.metrics.preparedLoadouts,2);
  assert.equal(session.metrics.refusedReturns,1);
  assert.equal(session.metrics.recoveredAfterRefusal,1);
  assert.deepEqual(calls,[
    ["/api/profile/loadout",200],["/api/arena-reservations",200],
    ["/api/profile/loadout",200],["/api/arena-reservations",429],["/api/arena-reservations",200]]);
});
