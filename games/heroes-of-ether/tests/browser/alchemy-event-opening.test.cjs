"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const playwright = require("playwright");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { EventManager } = require("../../src/server/events/event-manager");
const { createGameServer } = require("../../src/server/game-server");
const { manifest, potions } = require("../../public/shared/alchemy-rules");
const { sessionCookie } = require("../../public/shared/platform-contract");
const { prepareProfile, prepareContext } = require("../helpers/browser-established-profile");

async function check(browser, viewport, legacy) {
  const startsAt = Math.floor(Date.now() / 60000) * 60000;
  let now = startsAt - 60000;
  const clock = () => now;
  const profiles = new ProfileStore({ now: clock });
  const events = new EventManager({ now: clock });
  profiles.events = events;
  events.apply("fixture", "start", { revision: events.data.revision, requestId: randomUUID(), eventId: manifest.id, startsAt });
  const auth = profiles.open();
  const player = prepareProfile(profiles, auth);
  const queued = ["fortitude", "prosperity"];
  player.alchemy = {...player.alchemy, learned: potions.slice(0, -2).map(p => p.id), queue: queued, equipped: queued[0]};
  for (const id of queued) player.inventory["alchemy_" + id] = 5;
  const runKey = "event-announcement.v1:" + player.id + ":" + events.data.runs[0].id;
  const game = createGameServer({ profiles, events, wallNow: clock, autoTick: false, testBots: { enabled:false } });
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 1000 });
  const errors = [];
  try {
    game.httpServer.listen(0, "127.0.0.1");
    await once(game.httpServer, "listening");
    const url = "http://127.0.0.1:" + game.httpServer.address().port;
    await prepareContext(context);
    await context.addCookies([{ name: sessionCookie, value: auth.token, url }]);
    const page = await context.newPage();
    page.on("pageerror", err => errors.push(err.message));
    page.setDefaultTimeout(12000);
    const ready = () => page.waitForFunction(() => window.KillexNews && !window.KillexBoot?.active && !playButton.disabled);
    const paper = page.locator("#releaseNotesDialog[open]");
    await page.clock.setFixedTime(new Date(now));
    await page.goto(url, {waitUntil:"domcontentloaded", timeout:60000});
    await ready();
    await page.locator("#newsSection").click();
    await paper.locator('.news-section-tile[data-category="event"]').click();
    assert.equal(await paper.locator("figcaption").textContent(), "Скоро в Эфире");
    assert.match(await paper.locator("figure img").getAttribute("src"), /banner-v2.webp/);
    assert.equal(await paper.locator(".news-event-link").count(), 0);
    await paper.getByRole("button", { name: "Закрыть новости" }).click();
    await page.waitForFunction(() => !releaseNotesDialog.open);
    assert.equal(await page.evaluate(k => localStorage.getItem(k), runKey), null);
    if (legacy) await page.evaluate(k => localStorage.setItem(k, "1"), runKey);
    now = startsAt;
    await page.clock.setFixedTime(new Date(now));
    await page.reload({waitUntil:"domcontentloaded", timeout:60000});
    await ready();
    await paper.getByRole("button", { name: "В лабораторию" }).waitFor();
    assert.equal(await paper.locator("figcaption").textContent(), "Лаборатория открыта");
    assert.match(await page.locator(".promo-offers").evaluate(el => el.style.backgroundImage), /opening.webp/);
    await page.waitForFunction(() => document.querySelector("#releaseNotesDialog figure img")?.naturalWidth === 1200);
    if (process.env.KILLEX_TEST_ARTIFACTS) await page.screenshot({ path: path.join(process.env.KILLEX_TEST_ARTIFACTS, "opening-" + viewport.width + ".png") });
    await paper.getByRole("button", { name: "В лабораторию" }).click();
    await page.locator("#alchemyDialog[open]").waitFor();
    assert.equal(await page.evaluate(k => localStorage.getItem(k), runKey), "1");
    const lab = page.locator("#alchemyDialog[open]");
    await page.waitForFunction(() => [...document.querySelectorAll(".alchemy-shelf img")].every(img => img.complete && img.naturalWidth));
    assert.equal(await lab.locator('.alchemy-potion[data-learned="true"]').count(),14);
    const stocked = lab.locator('.alchemy-potion[data-potion="'+potions.at(-2).id+'"]');
    const unknown = lab.locator('.alchemy-potion[data-potion="'+potions.at(-1).id+'"]');
    assert.equal(await stocked.locator("img").evaluate(img => getComputedStyle(img).opacity), "1");
    assert.match(await stocked.getAttribute("aria-label"), /в запасе 5, рецепт не изучен/);
    for (const [index, id] of queued.entries()) {
      const bottle = lab.locator(`.alchemy-shelf [data-potion="${id}"]`);
      assert.equal(await bottle.locator(".alchemy-potion-count").textContent(), "5");
      assert.equal(await bottle.evaluate(el => getComputedStyle(el).outlineStyle), "none", id);
      const equip = lab.locator(`.alchemy-recipe[data-potion="${id}"] [data-action="equip"]`);
      assert.equal(await equip.textContent(), `Z: ${index + 1}, Убрать`);
    }
    assert.equal(await unknown.locator("img").evaluate(img => getComputedStyle(img).opacity), "0");
    assert.equal(await unknown.evaluate(el => getComputedStyle(el,"::after").content), '"?"');
    const room = lab.locator(".alchemy-stage");
    if (process.env.KILLEX_TEST_ARTIFACTS) await page.screenshot({path:path.join(process.env.KILLEX_TEST_ARTIFACTS,"lab-"+viewport.width+".png")});
    await room.locator(".alchemy-potion").nth(7).click();
    const recipes = lab.locator(".alchemy-recipes");
    await page.waitForFunction(() => {
      const strip = document.querySelector(".alchemy-recipes");
      return Math.round(strip.scrollLeft / strip.clientWidth) === 7;
    });
    await lab.locator(".alchemy-recipe-header button").nth(1).click();
    await page.waitForFunction(() => {
      const strip = document.querySelector(".alchemy-recipes");
      return Math.abs(strip.scrollLeft / strip.clientWidth - 8) < .01;
    });
    assert(await recipes.evaluate(n => n.parentElement.classList.contains("alchemy-recipe-frame")));
    await page.reload({waitUntil:"domcontentloaded", timeout:60000});
    await ready();
    await page.waitForFunction(() => document.querySelector(".promo-offers").style.backgroundImage.includes("opening.webp"));
    assert.equal(await paper.count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await game.close();
  }
}

(async () => {
  const browser = await playwright.chromium.launch({ channel: "chrome" });
  try {
    await check(browser, {width:1366,height:768}, true);
    await check(browser, {width:844,height:390}, false);
    console.log("Alchemy opening: scheduled preview, live announcement, CTA and acknowledgement on desktop and mobile passed.");
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });

