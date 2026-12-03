"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { sessionCookie } = require("../../public/shared/platform-contract");

for (const [endpoint, manifest] of [["joker", "joker-and-magician"], ["winter-bustle", "winter-bustle"]]) {
  test(endpoint + " validates the entire lobby view for the current player on every poll", async t => {
    let now = Date.UTC(2026, 10, 20, 10);
    const profiles = new ProfileStore({ persist: false, now: () => now });
    const app = createGameServer({ profiles, autoTick: false, now: () => now, wallNow: () => now });
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    t.after(() => app.close());
    app.events.apply("test", "start", { eventId: manifest, requestId: randomUUID(), revision: app.events.data.revision });
    const user = profiles.open(), neighbor = profiles.open(), profile = profiles.find(user.token);
    profile.account = { ...require("../../src/server/accounts/account-benefits").fresh(), premiumUntil: now + 3000 };
    profile.inventory.rocket = 2;
    const url = "http://127.0.0.1:" + app.httpServer.address().port + "/api/" + endpoint;
    async function poll(who, known, command) {
      const headers = { Cookie: sessionCookie + "=" + who.token };
      if (known) headers["X-Killex-Event-State"] = known;
      if (command) headers["Content-Type"] = "application/json";
      const res = await fetch(url, { headers, method: command ? "POST" : "GET", body: command && JSON.stringify(command) });
      assert.equal(res.status, 200);
      return { value: await res.json(), tag: res.headers.get("X-Killex-Event-State") };
    }
    const first = await poll(user, "v1");
    assert.equal(first.value.id, profile.id);
    assert.equal(first.value.loadout.slots.at(-1).unlocked, true);
    assert(first.tag);
    assert.deepEqual((await poll(user)).value, first.value);
    now += 1000;
    assert.deepEqual(await poll(user, first.tag), { value: { unchanged: true, now }, tag: first.tag });
    const other = await poll(neighbor, first.tag);
    assert.equal(other.value.id, neighbor.profile.id);
    assert.notEqual(other.tag, first.tag);
    now += 2100;
    const expired = await poll(user, first.tag);
    assert.equal(expired.value.loadout.slots.at(-1).unlocked, false);
    assert.notEqual(expired.tag, first.tag);
    profile.inventory.rocket--;
    const inventory = await poll(user, expired.tag);
    assert.equal(inventory.value.loadout.items.find(item => item.id === "rocket").count, 1);
    assert.notEqual(inventory.tag, expired.tag);
    const join = await poll(user, inventory.tag, { action: "join", runId: first.value.runId, requestId: randomUUID() });
    assert(join.value.room);
    assert.equal(join.tag, null);
    const joined = await poll(user, inventory.tag);
    assert.equal(joined.value.room, join.value.room);
    assert.deepEqual((await poll(user, joined.tag)).value, { unchanged: true, now });
  });
}
