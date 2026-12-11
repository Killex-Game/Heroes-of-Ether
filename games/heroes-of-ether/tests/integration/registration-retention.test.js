"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { createGameServer } = require("../../src/server/game-server");
const { temporary } = require("../temp");

test("An idle registration survives the former expiry window and a restart", async t => {
  const filePath = path.join(temporary(t, "registration-retention"), "profiles.json");
  let at = Date.UTC(2026, 11, 11);
  const now = () => at;
  const profiles = new ProfileStore({ filePath, now });
  const guest = profiles.open();
  assert.equal(guest.profile.personal.nameSet, false);
  t.mock.timers.enable({ apis: ["setInterval"] });
  const app = createGameServer({ profiles, wallNow: now, autoTick: false, testRegistrationCleanup: true });
  try {
    at += 24 * 60 * 60 * 1000;
    t.mock.timers.tick(10000);
    assert.equal(profiles.find(guest.token).id, guest.profile.id);
  } finally { await app.close(); }
  const restored = new ProfileStore({ filePath, now });
  try {
    const reopened = restored.open(guest.token);
    assert.equal(reopened.profile.id, guest.profile.id);
    assert.equal(reopened.profile.personal.nameSet, false);
    assert.equal(Object.keys(restored.data.profiles).length, 1);
  } finally { await restored.close(); }
});
test("A missing cookie retry cannot create more guest profiles; a valid cookie still authenticates", async () => {
  const { createGameServer } = require("../../src/server/game-server");
  const { Arena } = require("../../src/server/arena/arena-simulation");
  const app = createGameServer({ autoTick: false, arena: new Arena({ etherCount: 0 }), testBots: { enabled: false } });
  await new Promise(resolve => app.httpServer.listen(0, "127.0.0.1", resolve));
  try {
    const url = "http://127.0.0.1:" + app.httpServer.address().port + "/api/profile";
    const first = await fetch(url), data = await first.json(), cookie = first.headers.get("set-cookie").split(";")[0];
    for (let i = 0; i < 3; i++) {
      const response = await fetch(url, { headers: { "X-Killex-Profile": data.profile.id } });
      assert.equal(response.status, 401); assert.match((await response.json()).error, /cookie/);
    }
    const valid = await fetch(url, { headers: { cookie, "X-Killex-Profile": data.profile.id } });
    assert.equal(valid.status, 200); assert.equal((await valid.json()).profile.id, data.profile.id);
    assert.equal(Object.keys(app.profiles.data.profiles).length, 1);
  } finally { await app.close(); }
});
