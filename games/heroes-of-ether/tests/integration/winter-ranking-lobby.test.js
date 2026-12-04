"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");

test("winter leaderboard follows the event lobby, queue, battle and lease expiry", async t => {
  let now = Date.UTC(2026, 11, 5, 12);
  const profiles = new ProfileStore({ persist: false, now: () => now });
  const app = createGameServer({ profiles, wallNow: () => now, autoTick: false, testBots: { enabled: false } });
  t.after(() => app.close());
  app.events.apply("test", "start", { eventId: "winter-bustle", revision: 0, requestId: randomUUID() });
  const session = app.profiles.open(), view = randomUUID();
  app.httpServer.listen(0, "127.0.0.1");
  await once(app.httpServer, "listening");
  const base = "http://127.0.0.1:" + app.httpServer.address().port;
  const request = async (path, body) => {
    const response = await fetch(base + path, { method: body ? "POST" : "GET",
      headers: { Cookie: "sferorumiya_session=" + session.token, "X-Killex-Event-View": view,
        "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const ranking = () => request("/api/clans?scope=winterTops&eventBoard=arena");
  assert.equal((await ranking()).status, 409);
  assert.equal((await request("/api/joker/lobby", { action: "enter", view })).status, 200);
  assert.equal((await ranking()).status, 409);
  await request("/api/joker/lobby", { action: "leave", view });
  assert.equal((await request("/api/winter-bustle/lobby", { action: "enter", view })).status, 200);
  assert.equal((await ranking()).data.eventRanking.boardId, "arena");
  now += 90001;
  assert.equal((await ranking()).status, 409);
  await request("/api/winter-bustle/lobby", { action: "enter", view });
  const joined = await request("/api/winter-bustle", { action: "join", runId: app.events.active().id });
  assert.equal(joined.data.queued, true);
  assert.equal((await ranking()).status, 200);
  now = joined.data.deadline;
  await request("/api/winter-bustle"); // The waiting player remains in the lobby until the server starts the fight.
  app.tick();
  const duringBattle = await ranking();
  assert.equal(duringBattle.status, 409);
  assert.equal(duringBattle.data.code, "ARENA_ACTIVE");
});
