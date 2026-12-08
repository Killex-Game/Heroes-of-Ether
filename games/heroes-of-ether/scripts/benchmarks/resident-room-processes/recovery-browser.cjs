"use strict";
const assert = require("node:assert/strict");
async function open(origin, token, roomId) {
  const {chromium} = require(process.env.PLAYWRIGHT_MODULE || "playwright-core");
  const browser = await chromium.launch({headless: true, executablePath: process.env.ROOM_BENCH_BROWSER});
  try {
    const context = await browser.newContext({viewport: {width: 1280, height: 840}});
    await context.addCookies([{name: "sferorumiya_session", value: token, url: origin}]);
    const page = await context.newPage(), greetings = [], errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("websocket", socket => {
      if (process.env.ROOM_BENCH_BROWSER_DEBUG) console.log("ws", new URL(socket.url()).pathname);
      socket.on("framereceived", frame => {
        const data = JSON.parse(frame.payload);
        if (data.type === "welcome") greetings.push(data);
      });
    });
    if (process.env.ROOM_BENCH_BROWSER_DEBUG) page.on("response", async response => {
      const route = new URL(response.url()).pathname;
      if (route.startsWith("/api/") && (response.status() >= 400 || route.includes("arena")))
        console.log("browser", response.status(), route);
    });
    if (process.env.ROOM_BENCH_BROWSER_DEBUG) page.on("requestfailed", request => {
      if (request.resourceType() === "script") console.log("script", new URL(request.url()).pathname, request.failure()?.errorText);
    });
    await page.goto(origin);
    const play = page.locator("#playButton");
    await page.waitForFunction(() => document.getElementById("previewName")?.textContent?.trim() === "Waiting" &&
      !document.getElementById("playButton").disabled);
    // The player in this fixture has already completed onboarding.
    // Startup dialogs open successively; acknowledge them before entering the arena.
    for (let i = 0; i < 25; i++) {
      await page.evaluate(() => document.querySelectorAll("dialog[open]").forEach(d => d.close()));
      await page.waitForTimeout(100);
    }
    await Promise.all([page.waitForEvent("websocket", ws => ws.url().endsWith("/ws/" + roomId)), play.click({timeout: 10000})]).catch(async error => {
      const state = await page.evaluate(() => ({page: location.pathname, screen: document.body.dataset.screen,
        dialogs: Array.from(document.querySelectorAll("dialog[open]"), node => node.id),
        status: document.getElementById("lobbyStatus")?.textContent}));
      throw Error(error.message + " " + JSON.stringify({state, errors}));
    });
    const playing = () => page.waitForFunction(() => document.body.dataset.screen === "arena" &&
      !document.getElementById("connectionLostDialog").open && !document.getElementById("arena").hidden);
    return {playing, close: () => browser.close(), async recovered() {
      const deadline = Date.now() + 25000;
      while (greetings.length < 2 && Date.now() < deadline) await page.waitForTimeout(100);
      assert.equal(greetings.length, 2, "The browser should automatically return through the normal entry");
      assert.equal(greetings[1].resumed, true);
      assert.equal(greetings[0].id, greetings[1].id);
      assert.equal(greetings[1].arenaId, roomId);
      await playing();
      assert.deepEqual(errors, []);
    }};
  } catch (error) {
    const page = browser.contexts()[0]?.pages()[0];
    const state = await page?.evaluate(() => ({preview: document.getElementById("previewName")?.textContent,
      boot: !!window.KillexBoot, catalog: !!window.KillexIdentity, tabs: document.title,
      scripts: document.scripts.length, dialogs: Array.from(document.querySelectorAll("dialog[open]"), d => d.id)}));
    await browser.close();
    throw Error(error.message + " " + JSON.stringify(state));
  }
}
module.exports = {open};
