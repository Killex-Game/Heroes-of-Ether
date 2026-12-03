"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const { chromium } = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const { createGameServer } = require("../../src/server/game-server");
const { awardTitles } = require("../../src/server/progression/title-chest-rewards");
const { loginRewardDay } = require("../../src/server/accounts/account-benefits");
const workshop = require("../../src/server/events/winter-bustle/workshop");

async function visit(app, browser, url, run, width, height) {
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 500,
    reducedMotion: "reduce",
  });
  try {
    const session = app.profiles.open(),
      hero = app.profiles.find(session.token);
    hero.name = "Мастер";
    hero.personal = {
      nameSet: true,
      introPending: false,
      guidePending: false,
      gender: "male",
      vkUrl: "",
    };
    hero.loginReward = { date: loginRewardDay(app.profiles.now()), day: 1 };
    hero.greatness = 105;
    awardTitles(hero, app.profiles.now());
    hero.honors.notified = 1;
    hero.wallet.coins = 400;
    hero.wallet.bucks = 400;
    require("../../src/server/events/ether-alchemy/ether-alchemy").creditNatural(hero, 100);
    hero.inventory.hook = 100;
    Object.assign(workshop.enter(hero, run).toys, { ball: 10, snowman: 10, gift: 10 });
    await context.addCookies([{ name: "sferorumiya_session", value: session.token, url }]);
    // A sparse checkout can read pre-existing art from the developer's full checkout.
    if (process.env.KILLEX_TEST_ASSETS) {
      const assets = path.resolve(process.env.KILLEX_TEST_ASSETS);
      await context.route("**/assets/**", (route) => {
        const asset = decodeURIComponent(new URL(route.request().url()).pathname).slice(
          "/assets/".length,
        );
        const target = path.resolve(assets, asset);
        const local = path.resolve(__dirname, "../../public/assets", asset);
        if (target.startsWith(assets + path.sep) && !fs.existsSync(local) && fs.existsSync(target))
          return route.fulfill({ path: target });
        return route.continue();
      });
    }
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [],
      missing = [],
      sockets = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => {
      if (r.status() >= 400 && r.url().includes("/winter-bustle/"))
        missing.push(new URL(r.url()).pathname);
    });
    page.on("websocket", (s) => sockets.push(new URL(s.url()).pathname));
    for (const [selector, name] of [
      ["#achievementNotice", "Отлично"],
      ["#releaseNotesDialog", "Закрыть новости"],
      ["#titleEarnedDialog", "Отлично"],
      ["#collectionEarnedDialog", "Отлично"],
    ]) {
      const modal = page.locator(selector + "[open]");
      await page.addLocatorHandler(
        modal,
        () => modal.getByRole("button", { name, exact: true }).click(),
        { noWaitAfter: true },
      );
    }
    await page.goto(url);
    await page.waitForFunction(
      () => !window.KillexBoot?.active && !document.querySelector("#playButton").disabled,
    );
    await page.locator("#profileMedal").click();
    const titles = page.locator(".titles-catalog-dialog[open]");
    await titles.waitFor();
    assert.equal(await titles.locator(".title-road-step").count(), 10);
    await titles.getByRole("button", { name: "Закрыть титулы" }).click();
    await page.locator("#winterShortcut").click();
    const frame = page.frameLocator("iframe");
    const compact = width < 500;
    await frame.locator("#winterFir").waitFor();
    await frame.locator("#winterFir").evaluate((image) => image.decode());
    await frame.locator("#winterStages").click();
    assert.equal(await frame.locator("#winterStagesDialog figure").count(), 5);
    await frame.locator("#winterStagesDialog .winter-close").click();
    assert(await frame.locator("body").evaluate((el) => el.scrollWidth <= innerWidth));
    if (compact) {
      const [left, tree, right] = await Promise.all(
        [".winter-craft .winter-portal", "#winterFir", ".winter-boss .winter-portal"].map((s) =>
          frame.locator(s).boundingBox(),
        ),
      );
      assert(left.x + left.width <= tree.x + 1 && tree.x + tree.width <= right.x + 1);
      await frame.locator(".winter-craft .winter-portal").click();
    }
    const craft = frame.locator("#winterCraft"),
      say = frame.locator("#winterStatus");
    for (const id of ["ball", "star"]) {
      await frame.locator('[data-toy="' + id + '"]').click();
      await craft.click();
      await say.getByText(id === "ball" ? /Ёлочный шар/ : /Звезда/).waitFor();
      if (id === "ball") assert(await craft.isDisabled());
      else {
        const player = app.profiles.find(session.token),
          view = workshop.view(player, run);
        assert.equal(view.toys.star, 1);
        assert(view.greatness >= view.greatnessFloor);
        assert.equal(await craft.isDisabled(), view.greatness - 5 < view.greatnessFloor);
      }
    }
    await frame.locator('[data-toy="snowman"]').click();
    await craft.click();
    for (let i = 0; i < 10; i++) await frame.getByRole("button", { name: "Добавить Крюк" }).click();
    await frame.getByRole("button", { name: "Создать снеговика" }).click();
    await frame.locator("#winterIngredients").waitFor({ state: "hidden" });
    if (compact) await frame.locator("#winterCraftSheet .winter-close").click();
    await frame.locator("#winterUpgrade").click();
    await frame.locator("#winterUpgradeDialog .winter-primary").click();
    await frame.locator("#winterRewardDialog").waitFor();
    assert.equal(await frame.locator("#winterRewardDialog .winter-prizes figure").count(), 2);
    await frame.locator("#winterRewardDialog .winter-primary").click();
    const after = app.profiles.find(session.token);
    assert.equal(after.alchemy.natural, 0);
    const progress = workshop.view(after, run);
    assert.equal(progress.stage, 2);
    assert.equal(progress.chests.length, 3);
    assert.equal(progress.toys.gift, 0);
    assert.equal(progress.toys.snowman, 1);
    if (compact) await frame.locator(".winter-boss .winter-portal").click();
    await frame.locator("#winterMitten").click();
    await frame.locator("#actions").getByText("Купить").click();
    await frame.locator("#winterMitten:disabled").waitFor();
    assert.equal(app.profiles.find(session.token).wallet.bucks, 150);
    await frame.locator("#play").click();
    await frame.locator("#arena:not([hidden])").waitFor();
    assert(sockets.includes("/ws/winter-bustle"));
    await frame.getByRole("button", { name: "← В лобби" }).click();
    await frame.locator("#actions").getByRole("button", { name: "Выйти" }).click();
    await frame.locator("#lobby:not([hidden])").waitFor();
    await frame.getByRole("link", { name: /В обычное лобби/ }).click();
    await page.locator("iframe").waitFor({ state: "detached" });
    if (compact) {
      app.events.apply("test", "stop", {runId:run.id,revision:app.events.data.revision,requestId:randomUUID()});
      await page.evaluate(async () => {
        const {profile} = await (await fetch("/api/profile", {cache:"no-store"})).json();
        document.dispatchEvent(new CustomEvent("killex:profile",{detail:profile}));
      });
      await page.locator("#winterShortcut").waitFor({state:"hidden"});
      assert.equal(await page.locator(".winter-edges").count(), 0);
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(missing, []);
  } finally {
    await context.close();
  }
}
(async () => {
  const at = Math.floor(Date.now() / 60000) * 60000;
  let startedAt;
  const app = createGameServer({
    wallNow: () => (startedAt ? at + Date.now() - startedAt : at),
    testBots: { enabled: false },
  });
  let browser;
  try {
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const quiet = await browser.newPage();
    const winterRequests = [];
    quiet.on("request", (r) => {
      if (new URL(r.url()).pathname.includes("/winter-bustle"))
        winterRequests.push(new URL(r.url()).pathname);
    });
    await quiet.goto(url);
    await quiet.waitForFunction(
      () => !window.KillexBoot?.active && !document.querySelector("#playButton").disabled,
    );
    assert(await quiet.locator("#winterShortcut").isHidden());
    assert.deepEqual(winterRequests, []);
    await quiet.close();
    app.events.apply("test", "start", {
      eventId: "winter-bustle",
      revision: 0,
      requestId: randomUUID(),
    });
    startedAt = Date.now();
    const run = app.events.active();
    assert(run);
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ])
      await visit(app, browser, url, run, width, height);
    console.log(
      "PASS winter lobby, titles, ingredients, tree rewards, mitten and live arena at 1440×900 and 390×844",
    );
  } finally {
    await browser?.close();
    await app.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
