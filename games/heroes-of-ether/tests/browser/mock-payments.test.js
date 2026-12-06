"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { chromium } = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { sessionCookie } = require("../../public/shared/platform-contract");
const { prepareProfile, prepareContext, clearInitialDialogs } = require("../helpers/browser-established-profile");

async function run() {
  const now = Date.now(), day = 86400000;
  const store = new ProfileStore({persist:false, now:() => now});
  const app = createGameServer({profiles:store, wallNow:() => now, autoTick:false, testBots:{enabled:false}});
  let browser;
  try {
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    browser = await chromium.launch({channel:"chrome"});
    for (const width of [1440, 390]) {
      const user = store.open();
      const p = prepareProfile(store, user), initialWallet = structuredClone(p.wallet);
      p.account = {...require("../../src/server/accounts/account-benefits").fresh(), vipUntil:now + day};
      const context = await browser.newContext({viewport:{width,height:900}});
      await prepareContext(context);
      await context.addCookies([{name:sessionCookie,value:user.token,url}]);
      const page = await context.newPage();
      let simulated = 0;
      page.on("request", req => { if (req.url().includes("/api/mock-payments/")) simulated++; });
      await page.goto(url);
      await page.waitForFunction(() => !window.KillexBoot?.active && document.querySelector("#accountButton"));
      await clearInitialDialogs(page);
      await page.locator("#accountButton").click();
      for (const kind of ["vip","premium"]) {
        const tab = page.locator('.account-plan-tabs [data-kind="'+kind+'"]');
        if (await tab.isVisible()) await tab.click();
        const button = page.locator(".account-plan."+kind+" button");
        assert.match(await button.innerText(), /бесплатно на 3 дня/);
        await button.click();
        await page.waitForFunction(kind => document.querySelector(".account-plan."+kind+" button").textContent.includes("недоступна"),kind);
        assert.ok(await button.isDisabled());
      }
      assert.equal(store.find(user.token).account.vipUntil, now + 4 * day);
      assert.equal(store.find(user.token).account.premiumUntil, now + 3 * day);
      assert.deepEqual(store.find(user.token).wallet, initialWallet);
      await page.keyboard.press("Escape");
      if (width===1440) {
        await page.locator('#walletStatus .currency-add[data-currency="coins"]').click();
        const paid = page.locator("#donationDialog .donation-action");
        assert.equal(await paid.count(),6);
        assert.equal(await page.locator("#donationDialog .donation-action:enabled").count(),0);
        assert.equal(await page.locator("#donationDialog .donation-bonus-card").count(),2);
      }
      assert.equal(simulated,0);
      await context.close();
      console.log("Free statuses and closed checkout verified at width",width);
    }
  } finally { await browser?.close(); await app.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
