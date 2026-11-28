"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const path = require("node:path");
const { test } = require("node:test");
const playwright = require("playwright");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { createGameServer } = require("../../src/server/game-server");
const { sessionCookie } = require("../../public/shared/platform-contract");
const { prepareProfile, prepareContext } = require("../helpers/browser-established-profile");

test("Mobile lobby shortcuts fit with different event schedules and a full countdown", async t => {
  const profiles = new ProfileStore();
  const auth = profiles.open();
  prepareProfile(profiles, auth);
  const game = createGameServer({profiles, autoTick:false, testBots:{enabled:false}});
  game.httpServer.listen(0, "127.0.0.1");
  await once(game.httpServer, "listening");
  t.after(() => game.close());
  const url = "http://127.0.0.1:" + game.httpServer.address().port;
  const engine = process.env.KILLEX_GUIDE_ENGINE || "chromium";
  const browser = await playwright[engine].launch(engine === "chromium" ? {channel:"chrome"} : {});
  t.after(() => browser.close());
  const context = await browser.newContext({hasTouch:true});
  await prepareContext(context);
  await context.addCookies([{name:sessionCookie, value:auth.token, url}]);
  const page = await context.newPage();
  await page.goto(url, {waitUntil:"domcontentloaded", timeout:60000});
  await page.waitForFunction(() => !window.KillexBoot.active && document.querySelector("#accountButton .account-button-icons"));
  await page.evaluate(() => document.querySelectorAll("dialog[open]").forEach(d => d.close()));

  await page.setViewportSize({width:1366, height:768});
  for (const id of ["accountButton","promotionsButton","rouletteButton","alchemyButton"]) {
    const button = page.locator("#" + id);
    await button.evaluate(el => { el.hidden = false; });
    assert.equal(await button.evaluate(el => !!el.closest("[title],[data-booster-hint]") ||
      !!el.querySelector("[title],[data-booster-hint]")), false, id);
    await button.hover({force:true});
    assert.equal(await page.locator("#boosterTooltip:popover-open").count(), 0, id);
  }

  for (const [width, height] of [[844,390],[1280,597],[390,844],[320,568],[667,375]]) {
    await page.setViewportSize({width, height});
    for (const count of [3, 4, 5]) {
      const measurements = await page.locator(".lobby-shortcuts").evaluate((row, n) => {
        const rect = el => el.getBoundingClientRect().toJSON();
        const promo = row.querySelector("#promotionsButton");
        promo.hidden = false;
        const timer = promo.querySelector(".promotions-countdown");
        timer.textContent = "12 д 16:15:59";
        row.querySelector("#alchemyButton").hidden = n < 4;
        row.querySelector("#blackFridayButton").hidden = n < 5;
        row.querySelector("#rouletteButton").classList.toggle("is-locked", n === 4);
        const badge = row.querySelector("#rouletteTicketBadge");
        badge.textContent = "12";
        badge.hidden = n !== 5;
        return {
          buttons: [...row.querySelectorAll("button:not([hidden])")].map(el => ({
            id: el.id, box: rect(el), border: getComputedStyle(el).borderTopWidth,
            radius: getComputedStyle(el).borderRadius, shadow: getComputedStyle(el).boxShadow,
            face: getComputedStyle(el).backgroundImage, before:getComputedStyle(el,"::before").content,
            children: [...el.children]
              .filter(c => !c.hidden && getComputedStyle(c).display !== "none" && getComputedStyle(c).visibility !== "hidden")
              .map(rect)
          })),
          caption: rect(promo.querySelector("strong")), timer: rect(timer),
        };
      }, count);
      const {buttons, caption, timer} = measurements;
      assert.equal(buttons.length, count);
      for (const {id, box, children, border, radius, shadow, face, before} of buttons) {
        assert.ok(Math.abs(box.width - buttons[0].box.width) <= 1 && box.height === 44, id+" at "+width);
        assert.equal(border, "1px", id);
        assert.equal(radius, buttons[0].radius, id);
        assert.ok(shadow.includes("inset") && shadow === buttons[0].shadow, id);
        assert.notEqual(face, "none", id);
        assert.ok(["none","normal"].includes(before), id);
        if (Math.abs(box.y - buttons[0].box.y) < 44) assert.equal(box.y, buttons[0].box.y, id);
        for (const c of children) assert.ok(c.left >= box.left-1 && c.right <= box.right+1 &&
          c.top >= box.top-1 && c.bottom <= box.bottom+1, id+" overflow at "+width+" with "+count+" buttons");
      }
      assert.ok(timer.top >= caption.bottom-0.5, "Countdown below title at "+width);
      if (count === 4 && process.env.KILLEX_GUIDE_QA_ART && [844,390].includes(width))
        await page.locator(".lobby-shortcuts").screenshot({path:path.join(process.env.KILLEX_GUIDE_QA_ART,"buttons-"+engine+"-"+width+".png")});
    }
  }
});
