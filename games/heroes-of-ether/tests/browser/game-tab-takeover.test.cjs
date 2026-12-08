"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const engines = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { sessionCookie } = require("../../public/shared/platform-contract");
const { prepareProfile, prepareContext, clearInitialDialogs } = require("../helpers/browser-established-profile");

async function checkConcurrentStarts(browser, url, sharedStorage) {
  const context = await browser.newContext();
  try {
    if (!sharedStorage) await context.addInitScript(() => {
      for (const method of ["getItem", "setItem"]) {
        const original = Storage.prototype[method];
        Storage.prototype[method] = function (key, ...args) {
          if (key === "killex.active-game-tab.v1") throw new DOMException("Storage disabled", "SecurityError");
          return original.call(this, key, ...args);
        };
      }
    });
    await context.route("**/test-game-tab", route => route.fulfill({
      contentType: "text/html",
      body: '<script src="/shared/request-identifiers.js"></script><script src="/shared/game-tab.js"></script>'
    }));
    const pages = await Promise.all([context.newPage(), context.newPage(), context.newPage()]);
    await Promise.all(pages.map(page => page.goto(url + "/test-game-tab", { waitUntil: "commit" })));
    const pending = new Map(pages.map(page => [
      page, page.waitForURL("**/game-paused.html", { timeout: 15000 }).then(() => page)
    ]));
    while (pending.size > 1) pending.delete(await Promise.race(pending.values()));
    assert.equal(pages.filter(page => page.url().endsWith("/test-game-tab")).length, 1);
  } finally { await context.close(); }
}

async function run(engine) {
  const profiles = new ProfileStore();
  const auth = profiles.open();
  const profile = prepareProfile(profiles, auth);
  const app = createGameServer({ profiles, testBots: { enabled: false } });
  let browser;
  try {
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    browser = await engines[engine].launch(engine === "chromium" ? { channel: "chrome" } : {});
    const context = await browser.newContext();
    context.setDefaultTimeout(15000);
    await prepareContext(context);
    await context.addCookies([{ name: sessionCookie, value: auth.token, url }]);
    const first = await context.newPage();
    await first.goto(url);
    await first.waitForFunction(() => window.KillexBoot && !KillexBoot.active);
    await clearInitialDialogs(first);
    const wsReady = once(app.httpServer, "upgrade", { signal: AbortSignal.timeout(15000) });
    await first.locator("#playButton").click();
    const [, socket] = await wsReady;
    await first.locator("#arena").waitFor({ state: "visible" });
    const socketClosed = new Promise(resolve => socket.once("close", resolve));
    const popup = first.waitForEvent("popup");
    await first.evaluate(() => { window.open(location.href); });
    const second = await popup;
    await first.waitForURL("**/game-paused.html");
    await second.waitForFunction(() => window.KillexBoot && !KillexBoot.active);
    await first.bringToFront();
    await first.reload();
    assert.equal(await first.getByRole("link", { name: "Играть здесь" }).count(), 1);
    assert.equal(new URL(second.url()).pathname, "/");
    await clearInitialDialogs(second);
    await second.locator("#playButton").click();
    await second.locator("#arena").waitFor({ state: "visible" });
    assert.ok(socket.destroyed, "The old server connection must close before the next arena entry");
    await socketClosed;
    const response = await context.request.get(url + "/api/profile");
    assert.equal((await response.json()).profile.id, profile.id);

    const third = await context.newPage();
    await third.goto(url);
    await second.waitForURL("**/game-paused.html");
    await third.waitForFunction(() => window.KillexBoot && !KillexBoot.active);
    await clearInitialDialogs(third);
    await third.evaluate(() => JokerTransition.enter());
    const bossFrame = third.frameLocator('iframe[src*="joker.html"]');
    await bossFrame.locator("body[data-joker-entry]").waitFor({ state: "attached" });
    assert.equal(new URL(third.url()).pathname, "/");

    const independent = await browser.newPage();
    await independent.goto(url);
    await independent.waitForFunction(() => window.KillexBoot && !KillexBoot.active);
    assert.equal(new URL(third.url()).pathname, "/");
    await first.getByRole("link", { name: "Играть здесь" }).click();
    await third.waitForURL("**/game-paused.html");
    await first.waitForFunction(() => window.KillexBoot && !KillexBoot.active);
    assert.equal(new URL(independent.url()).pathname, "/");
    assert.equal(new URL(second.url()).pathname, "/game-paused.html");
    await first.evaluate(() => JokerTransition.enter());
    await first.frameLocator('iframe[src*="joker.html"]').locator("body[data-joker-entry]").waitFor({ state: "attached" });
    const leaseKey = "killex.event-view.owner.v1";
    const owner = await first.evaluate(key => JSON.parse(localStorage.getItem(key)), leaseKey);
    assert.equal(owner.view, await first.evaluate(() => JokerTransition.view));
    await first.evaluate(() => JokerTransition.leave());
    const lease = async (action, view) => {
      const response = await context.request.post(url + "/api/joker/lobby", { data:{action,view} });
      assert.equal(response.status(), 200);
    };
    const serverBusy = async () => (await (await context.request.get(url + "/api/joker/lobby")).json()).busy;
    const notice = first.getByRole("dialog", {name:"Событие открыто в другой вкладке"});
    await lease("enter", owner.view);
    await first.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [leaseKey, owner]);
    await first.evaluate(() => JokerTransition.checkBusy());
    await notice.getByRole("button", {name:"Играть здесь"}).click();
    await notice.waitFor({state:"hidden"});
    assert.equal(await serverBusy(), false);

    const anotherView = require("node:crypto").randomUUID();
    await lease("enter", anotherView);
    await first.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [leaseKey, owner]);
    await first.evaluate(() => JokerTransition.checkBusy());
    await notice.getByRole("button", {name:"Играть здесь"}).click();
    await notice.getByText(/другом устройстве/).waitFor();
    assert.equal(await serverBusy(), true);
    await notice.getByRole("button", {name:"Закрыть"}).click();
    await first.evaluate(() => JokerTransition.checkBusy());
    assert.equal(await notice.isVisible(), false);
    await first.evaluate(() => JokerTransition.enter());
    await notice.waitFor();
    await first.keyboard.press("Escape");
    await notice.waitFor({state:"hidden"});
    assert.equal(await serverBusy(), true);
    await lease("leave", anotherView);
    await checkConcurrentStarts(browser, url, true);
    await checkConcurrentStarts(browser, url, false);
    console.log(engine + ": arena socket closed, profile and reentry verified, event frame released, reload, manual return, isolated browser and concurrent starts with and without storage passed");
  } finally {
    try { await browser?.close(); } finally { await app.close(); }
  }
}

(async () => {
  for (const engine of process.argv.slice(2).length ? process.argv.slice(2) : ["chromium", "firefox", "webkit"]) await run(engine);
})().catch(error => { console.error(error); process.exitCode = 1; });
