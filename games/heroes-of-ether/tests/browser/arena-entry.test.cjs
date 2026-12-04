"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { sessionCookie } = require("../../public/shared/platform-contract");
const { prepareProfile, prepareContext, clearInitialDialogs } = require("../helpers/browser-established-profile");
const engines = require(process.env.KILLEX_PLAYWRIGHT || "playwright");

async function visit(browser, mode) {
  const store = new ProfileStore({ persist: false }), user = store.open();
  prepareProfile(store, user);
  const app = createGameServer({ profiles: store, testBots: { enabled: false } });
  const context = await browser.newContext({ reducedMotion: "reduce" });
  let accepted, release;
  const received = new Promise(resolve => { accepted = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  try {
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    await prepareContext(context);
    await context.addCookies([{ name: sessionCookie, value: user.token, url }]);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const seen = [], errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (["/api/arena-entry","/api/profile/loadout","/api/arena-reservations"].includes(path))
        seen.push({ path, body: request.postDataJSON() });
    });
    if (mode === "legacy") await page.route("**/api/profile", async route => {
      const response = await route.fetch(), data = await response.json();
      delete data.supportsArenaEntry;
      await route.fulfill({ response, json: data });
    });
    if (mode === "rollback") await page.route("**/api/arena-entry", route =>
      route.fulfill({ status: 404, json: { error: "Такой операции нет." } }));
    if (mode === "cancel") await page.route("**/api/arena-entry", async route => {
      // Deliver the original request after the player has already cancelled.
      accepted();
      await gate;
      const response = await route.fetch();
      await route.fulfill({ response });
    });
    let refused = false;
    if (mode === "retry") await page.route("**/api/arena-entry", route => {
      if (!refused) {
        refused = true;
        return route.fulfill({ status: 429, headers: { "Retry-After": "1" }, json: { error: "Подожди немного." } });
      }
      return route.continue();
    });
    await page.addInitScript(() => {
      for (const name of ["killex:arena-profile","killex:profile"])
        document.addEventListener(name, event => { window.testEntryWallet = event.detail.wallet.coins; });
    });
    await page.goto(url);
    await page.waitForFunction(() => !window.KillexBoot?.active);
    await clearInitialDialogs(page);
    await page.locator("#playButton:enabled").waitFor();
    const marker = store.find(user.token).wallet.coins + 9;
    if (mode !== "cancel") store.find(user.token).wallet.coins = marker;
    await page.locator("#playButton").click();
    if (mode === "cancel") {
      await received;
      await page.getByRole("button", {name:"Отмена",exact:true}).filter({visible:true}).click();
      await page.waitForFunction(() => !window.KillexArenaTransition.active);
      store.find(user.token).wallet.coins = marker;
      release();
    }
    await page.waitForFunction(coins => window.testEntryWallet === coins, marker);
    await page.locator(mode === "cancel" ? "#lobby" : "#arena").waitFor({state:"visible"});
    const fallback = ["/api/profile/loadout", "/api/arena-reservations"];
    const expected = {legacy:fallback, rollback:["/api/arena-entry", ...fallback], retry:["/api/arena-entry","/api/arena-entry"]};
    assert.deepEqual(seen.map(call => call.path), expected[mode] || ["/api/arena-entry"]);
    if (mode === "retry") assert.deepEqual(seen[0].body, seen[1].body);
    if (mode === "cancel") {
      for (let i=0; i<30 && app.arenaRooms.directory.players.get(user.profile.id)?.state === "reserved"; i++) await delay(25);
      assert.notEqual(app.arenaRooms.directory.players.get(user.profile.id)?.state, "reserved");
    }
    assert.deepEqual(errors, []);
  } finally { release(); await context.close(); await app.close(); }
}

(async () => {
  for (const name of ["chromium", "firefox", "webkit"]) {
    const browser = await engines[name].launch({headless:true, ...(name === "chromium" && {channel:"chrome"})});
    try {
      for (const mode of ["success","legacy","rollback","retry","cancel"]) {
        await visit(browser, mode);
        console.log(name, mode, "passed");
      }
    } finally { await browser.close(); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
