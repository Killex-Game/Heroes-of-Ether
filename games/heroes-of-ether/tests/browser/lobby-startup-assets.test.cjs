"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { chromium } = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { grant } = require("../../src/server/profiles/league-appearance");
const { sessionCookie } = require("../../public/shared/platform-contract");
const { prepareProfile, prepareContext, clearInitialDialogs } = require("../helpers/browser-established-profile");

(async () => {
  const profiles = new ProfileStore({ persist: false });
  const auth = profiles.open();
  const hero = prepareProfile(profiles, auth);
  grant(hero, 4, Date.now());
  hero.appearance.avatarFrame = "diamond";
  const app = createGameServer({ profiles, testBots: { enabled: false } });
  let browser;
  try {
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    browser = await chromium.launch({ channel: "chrome" });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await prepareContext(context);
    await context.addCookies([{ name: sessionCookie, value: auth.token, url }]);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const retired = [];
    page.on("request", request => {
      if (request.url().includes("azure-champagne.webp")) retired.push(request.url());
    });
    const requests = new Map();
    const diamond = "/assets/profile/frames/leagues/512/diamond.webp";
    const packs = "/assets/currencies/ether/packs/";
    const treasure = packs + "treasure.png";
    await page.route(/\/(?:currencies\/ether\/packs\/|frames\/leagues\/512\/diamond\.webp)/, route => {
      const path = new URL(route.request().url()).pathname;
      const attempts = (requests.get(path) || 0) + 1;
      requests.set(path, attempts);
      if ((path === diamond || path === treasure) && attempts === 1)
        return route.abort("connectionclosed");
      return route.continue();
    });
    await page.addInitScript(() => {
      const NativeAudio = window.Audio;
      window.Audio = function (...args) {
        const audio = new NativeAudio(...args);
        if (args[0]?.includes("shield-selected-v1.wav") && !window.firstShield) window.firstShield = audio;
        return audio;
      };
    });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.KillexBoot && !KillexBoot.active && !document.querySelector("#playButton").disabled);
    const manifest = page.locator('link[rel="manifest"]');
    assert.equal(await manifest.getAttribute("href"), "/game-manifest.json");
    assert.equal(await manifest.getAttribute("crossorigin"), "use-credentials");
    await clearInitialDialogs(page);
    await page.waitForFunction(() => document.querySelector('#openSelfProfile img[src*="diamond.webp"]')?.naturalWidth > 0);
    assert.equal(requests.get(diamond), 2);
    assert.deepEqual(retired, [], "no obsolete background during boot or profile hydration");
    assert.equal([...requests.keys()].filter(path => path.startsWith(packs)).length, 0);
    const wardrobe = page.locator("#skinsDialog");
    assert.equal(await wardrobe.locator(".appearance-collection").count(), 0);

    await page.locator('#walletStatus .currency-add[data-currency="bucks"]').click();
    await page.waitForFunction(() => {
      const images = [...document.querySelectorAll('#donationDialog img[src*="/ether/packs/"]')];
      return images.length === 6 && images.every(image => image.naturalWidth > 0);
    });
    assert.equal(requests.get(treasure), 2);
    await page.locator("#donationDialog .booster-close").click();
    await page.locator("#wardrobeSection").click();
    for (const [label, slot] of [
      ["Рамки профиля", "avatarFrame"], ["Ободки шара", "arenaFrame"],
      ["Тема оформления", "set"], ["Рамки профиля", "avatarFrame"],
    ]) {
      await wardrobe.getByRole("button", { name: label, exact: true }).click();
      const active = wardrobe.locator(".appearance-collection:visible");
      assert.equal(await active.getAttribute("data-appearance-slot"), slot);
      assert.ok(await active.locator(".appearance-card").count() > 1);
    }
    assert.equal(await wardrobe.locator(".appearance-collection").count(), 3);
    await wardrobe.getByRole("button", { name: "Закрыть гардероб" }).click();
    const shield = "/assets/gameplay/audio/shield-selected-v1.wav";
    const shieldRequests = [];
    await page.route("**" + shield + "*", route => {
      const url = new URL(route.request().url());
      shieldRequests.push(url.search);
      return url.search ? route.continue() : route.abort("failed");
    });
    await page.locator("#playButton").click();
    await page.locator("#arena").waitFor({ state: "visible" });
    await page.waitForFunction(() => window.firstShield?.error);
    assert.deepEqual(shieldRequests, [""]);
    assert(await page.evaluate(() => window.KillexAudio.play("shield")));
    await page.waitForFunction(() => window.firstShield.currentTime > 0.04 && !window.firstShield.muted);
    assert.deepEqual(shieldRequests, ["", "?retry=1"]);
    await page.locator("#leaveButton").click();
    await page.locator("#leaveYes").click();
    await page.locator("#lifeLobby").click();
    await page.locator("#lobby").waitFor({ state: "visible" });
    assert.deepEqual(errors, []);
    console.log("Lobby, interrupted images, top-up, wardrobe and arena round trip passed");
  } finally {
    await browser?.close();
    await app.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
