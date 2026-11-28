"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const path = require("node:path");
const { test } = require("node:test");
const playwright = require("playwright");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { gifts } = require("../../src/server/profiles/gift-catalog");
const { createGameServer } = require("../../src/server/game-server");
const { sessionCookie } = require("../../public/shared/platform-contract");
const { prepareProfile, prepareContext, clearInitialDialogs } = require("../helpers/browser-established-profile");

test("Lobby effects keep every active gift accessible and follow the visible temporary avatar", async t => {
  const profiles = new ProfileStore(), auth = profiles.open();
  const player = prepareProfile(profiles, auth);
  const game = createGameServer({profiles, autoTick:false, testBots:{enabled:false}});
  game.httpServer.listen(0, "127.0.0.1");
  await once(game.httpServer, "listening");
  t.after(() => game.close());
  const url = "http://127.0.0.1:" + game.httpServer.address().port;
  const engine = process.env.KILLEX_GUIDE_ENGINE || "chromium";
  const browser = await playwright[engine].launch(engine === "chromium" ? {channel:"chrome"} : {});
  t.after(() => browser.close());
  const timed = gifts.filter(gift => gift.durationMs);
  for (const [width, height] of [[1466,916],[844,390],[320,568]]) {
    const context = await browser.newContext({viewport:{width,height}, hasTouch:width < 961});
    await prepareContext(context);
    await context.addCookies([{name:sessionCookie,value:auth.token,url}]);
    const page = await context.newPage();
    await page.clock.install();
    player.social ||= { marriage:null, invitations:[], gifts:[], inviteReadyAt:0 };
    player.social.giftEffects = {};
    await page.goto(url, {waitUntil:"domcontentloaded",timeout:60000});
    await page.waitForFunction(() => !window.KillexBoot.active && document.querySelector(".progress-status-row"));
    await clearInitialDialogs(page);
    await page.evaluate(() => document.fonts.ready);
    const rail = page.locator(".lobby-gift-effects"), chip = rail.locator("button"), clock = page.locator("#skinPreview time");
    const geometry = () => page.evaluate(() => {
      const panel = document.querySelector(".showcase").getBoundingClientRect();
      return ["#skinPreview",".progress-greatness","#playButton",".showcase"].map(selector => {
        const {x,y,width,height} = document.querySelector(selector).getBoundingClientRect();
        return [x - panel.x, y - panel.y, width, height].map(v => Math.round(v * 100) / 100);
      });
    });
    const publish = () => page.evaluate(profile => document.dispatchEvent(new CustomEvent("killex:profile", {detail:profile})), profiles.view(player));
    const before = await geometry();
    assert.equal(await chip.count(),0);
    assert.equal(await clock.count(),0);
    const now = Date.now();
    player.social.giftEffects = Object.fromEntries(timed.map(g => [g.id, now + 3600000]));
    player.social.giftEffects.curse = now + 600000;
    player.social.giftEffects.infection = now + 1200000;
    await publish();
    assert.equal(await chip.count(), timed.length);
    assert.deepEqual(await geometry(), before);
    const railBounds = await rail.boundingBox(), last = await chip.last().boundingBox();
    assert.ok(last.x + last.width <= railBounds.x + railBounds.width + 1, "All icons fit at "+width);
    assert.ok(await chip.evaluateAll(nodes => nodes.every(n => n.querySelector("img").getAttribute("src"))));
    const disc = page.locator("#lobbySkin").locator("..");
    assert.equal(await disc.getAttribute("data-gift-visual"),"curse");
    assert.match(await clock.textContent(), /^00:(09|10):\d\d$/);
    if (width === 1466) await chip.first().hover();
    else await chip.first().tap();
    const tip = page.locator("#boosterTooltip:popover-open .tooltip-effect-countdown");
    await tip.waitFor({timeout:5000});
    assert.match(await tip.textContent(), /^Осталось: /);
    const focusNode = await chip.first().elementHandle();
    await publish();
    assert.ok(await chip.first().evaluate((node, previous) => node === previous, focusNode));
    await page.keyboard.press("Escape");
    if (process.env.KILLEX_GUIDE_QA_ART) await page.locator(".showcase").screenshot({
      path:path.join(process.env.KILLEX_GUIDE_QA_ART,"gifts-"+engine+"-"+width+".png")
    });
    await page.clock.fastForward(601000);
    await page.waitForFunction(() => document.querySelector("#lobbySkin").parentElement.dataset.giftVisual === "infection");
    assert.equal(await chip.count(), timed.length-1);
    assert.match(await clock.textContent(), /^00:09:\d\d$/);
    await page.clock.fastForward(3601000);
    await page.waitForFunction(() => !document.querySelector("#skinPreview time, .lobby-gift-chip, #skinPreview .gift-avatar-overlay"));
    assert.deepEqual(await geometry(), before);
    await context.close();
  }
});
