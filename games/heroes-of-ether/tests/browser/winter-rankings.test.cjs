"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { chromium } = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const { createGameServer } = require("../../src/server/game-server");
const workshop = require("../../src/server/events/winter-bustle/workshop");
const { prepareProfile, prepareContext } = require("../helpers/browser-established-profile");

async function visit(browser, url, token, width, height) {
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: width < 500,
    timezoneId: "Asia/Yekaterinburg", reducedMotion: "reduce",
  });
  try {
    await prepareContext(context);
    await context.addCookies([{ name: "sferorumiya_session", value: token, url }]);
    const page = await context.newPage();
    for (const [id, name] of [
      ["achievementNotice", "Отлично"], ["releaseNotesDialog", "Закрыть новости"],
      ["titleEarnedDialog", "Отлично"], ["collectionEarnedDialog", "Отлично"],
    ]) await page.addLocatorHandler(page.locator("#" + id + "[open]"), dialog =>
      dialog.getByRole("button", { name, exact: true }).click(), { noWaitAfter: true });
    const errors = [], reads = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname === "/api/clans") reads.push(url.searchParams.get("scope"));
    });
    await page.goto(url);
    await page.waitForFunction(() => !window.KillexBoot?.active && !document.querySelector("#playButton").disabled);
    const tops = page.locator("#topsDialog[open]");
    async function checkBoard(name, own, unit) {
      const label = tops.getByRole("button", { name, exact: true });
      await label.click();
      await tops.locator(".ranking-board-bar h3", { hasText: name }).waitFor();
      assert.equal(await label.getAttribute("aria-pressed"), "true");
      assert((await tops.locator(".event-ranking-intro").innerText()).includes("00:00 МСК"));
      assert.equal(await tops.locator(".event-ranking-prize").count(), 3);
      assert.equal(await tops.locator(".ranking-columns span").last().innerText(), unit);
      assert.equal(await tops.locator(".clan-my-rank").innerText(), own);
    }
    await page.locator("#rankingsButton").click();
    await checkBoard("Топ мастеров", "Твоё место: 12. Создано игрушек: 1", "игрушек");
    await tops.getByRole("button", { name: /Следующая страница/ }).click();
    await tops.locator(".clan-pager span", { hasText: "2 / 2" }).waitFor();
    assert.equal(await tops.locator(".ranking-table [data-place]").count(), 2);
    await checkBoard("Топ арены", "Твоё место: 1. Получено жетонов: 12", "жетонов");
    assert.equal(await tops.locator(".clan-pager span").innerText(), "1 / 2");
    await tops.getByRole("button", { name: "Закрыть топы" }).click();

    await page.locator("#winterShortcut").click();
    const frame = page.frameLocator(".joker-event-layer iframe");
    const trigger = frame.getByRole("button", { name: "Топы", exact: true });
    await trigger.waitFor();
    await page.locator(".winter-entry[open]").waitFor({ state: "hidden" });
    await page.clock.install();
    assert.equal(reads.filter(scope => scope === "winterTops").length, 0);
    const request = page.waitForResponse(response => new URL(response.url()).searchParams.get("scope") === "winterTops");
    await trigger.click();
    const response = await request;
    assert.equal(response.status(), 200);
    assert(await response.request().headerValue("X-Killex-Event-View"));
    assert.deepEqual(Object.keys(await response.json()).sort(), ["eventRanking", "profile"]);
    await checkBoard("Топ мастеров", "Твоё место: 12. Создано игрушек: 1", "игрушек");
    assert.equal(await tops.locator(".tops-nav button").count(), 2);
    await checkBoard("Топ арены", "Твоё место: 1. Получено жетонов: 12", "жетонов");
    const refreshed = page.waitForResponse(response => {
      const q = new URL(response.url()).searchParams;
      return q.get("scope") === "winterTops" && q.get("eventBoard") === "arena";
    });
    await page.clock.fastForward(31000);
    assert.equal((await refreshed).status(), 200);
    await tops.getByRole("button", { name: "Закрыть топы" }).click();
    await trigger.waitFor();
    const closedCount = reads.length;
    await page.clock.fastForward(31000);
    assert.equal(reads.length, closedCount);
    await frame.getByRole("link", { name: /В обычное лобби/ }).click();
    await page.locator(".joker-event-layer iframe").waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

(async () => {
  const at = Math.floor(Date.now() / 60000) * 60000;
  const app = createGameServer({ wallNow: () => at, testBots: { enabled: false } });
  let browser;
  try {
    app.events.apply("test", "start", { eventId: "winter-bustle", revision: 0, requestId: randomUUID() });
    const run = app.events.active();
    let token;
    for (let i = 1; i <= 12; i++) {
      const session = app.profiles.open();
      const p = prepareProfile(app.profiles, session);
      p.name = "Мастер " + i;
      const state = workshop.enter(p, run);
      state.stats = { craft: i, tokens: 13 - i };
      workshop.recordDaily(state, "craft", i, at);
      workshop.recordDaily(state, "tokens", 13 - i, at);
      if (i === 1) token = session.token;
    }
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    browser = await chromium.launch({ channel: "chrome" });
    for (const [width, height] of [[1440, 900], [390, 844]])
      await visit(browser, "http://127.0.0.1:" + app.httpServer.address().port, token, width, height);
    console.log("PASS winter rankings in both lobbies, MSK day, page, prizes and own score on desktop and mobile");
  } finally {
    await browser?.close();
    await app.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
