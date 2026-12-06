"use strict";
const assert = require("node:assert/strict");
const {once} = require("node:events");
const {chromium} = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const {createGameServer} = require("../../src/server/game-server");
const accounts = require("../../src/server/accounts/account-benefits");

(async () => {
  const start = Math.floor(Date.now() / 60000) * 60000;
  const app = createGameServer({wallNow:()=>start, autoTick:false, mockPaymentsEnabled:true, testBots:{enabled:false}});
  let browser;
  try {
    app.httpServer.listen(0,"127.0.0.1");
    await once(app.httpServer,"listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    app.events.apply("test","start",{eventId:"joker-and-magician",revision:0,requestId:require("node:crypto").randomUUID()});
    browser = await chromium.launch({channel:"chrome"});
    for (const [width, crystals] of [[1280,35],[390,500]]) {
      const ctx = await browser.newContext({viewport:{width,height:850},hasTouch:width<500});
      try {
        const session = app.profiles.open(), personal = app.profiles.find(session.token);
        personal.name = "Проверка";
        personal.personal = {nameSet:true,introPending:false,guidePending:false,gender:"male",vkUrl:""};
        personal.loginReward = {date:accounts.loginRewardDay(Date.now()),day:1};
        personal.wallet = {coins:200,crystals,bucks:0};
        await ctx.addCookies([{name:"sferorumiya_session",value:session.token,url}]);
        const page = await ctx.newPage(), errors = [], purchases = [];
        page.setDefaultTimeout(10000);
        const achievement = page.locator("#achievementNotice[open]");
        await page.addLocatorHandler(achievement, () => achievement.getByRole("button",{name:"Отлично"}).click(), {noWaitAfter:true});
        const news = page.locator("#releaseNotesDialog[open]");
        await page.addLocatorHandler(news, () => news.getByRole("button",{name:"Закрыть новости"}).click());
        page.on("pageerror", e => errors.push(e.message));
        page.on("request", r => {
          if(r.method()==="POST" && /\/api\/(?:profile\/accessory|mock-payments\/confirm)$/.test(new URL(r.url()).pathname)) purchases.push(new URL(r.url()).pathname);
        });
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForFunction(()=>!window.KillexBoot?.active && !document.querySelector("#playButton")?.disabled);
        await page.evaluate(async()=>{
          for(let i=0;i<12;i++){
            document.querySelector("#achievementNotice[open] .sf-primary")?.click();
            document.querySelectorAll("dialog[open]:not(#achievementNotice)").forEach(d=>d.close());
            await new Promise(resolve=>setTimeout(resolve,60));
          }
        });
        await page.locator("#shopSection").click();
        const shop = page.locator("#boosterDialog");
        await shop.getByRole("button",{name:"Аксессуары",exact:true}).click();
        const hat = shop.locator('[data-accessory-id="cowboy_hat"] button');
        const coinHat = shop.locator('[data-accessory-id="sombrero_hat"] button');
        const topup = page.locator("#donationDialog");
        await coinHat.click();
        await topup.locator('#donationTab-coins[aria-selected="true"]').waitFor();
        // On touch devices the first Escape exits fullscreen and keeps the dialog open.
        if (await page.evaluate(() => !!document.fullscreenElement))
          await topup.locator(".booster-close").click();
        else await page.keyboard.press("Escape");
        await topup.waitFor({ state: "hidden" });
        assert.equal(await shop.isVisible(),true);
        assert.deepEqual(purchases,[]);
        if(crystals===35){
          await hat.focus(); await page.keyboard.press("Enter");
          await topup.locator('#donationTab-crystals[aria-selected="true"]').waitFor();
          assert.equal(await topup.locator(".donation-prices strong").first().innerText(),"1 голос");
          assert.deepEqual(purchases,[]);
          const pack = topup.locator('[data-package-id="source"] .donation-action');
          if (!(await pack.isVisible())) await topup.getByRole("button",{name:"Следующая страница"}).click();
          await pack.click();
          const mock=page.locator("#mockPaymentDialog");
          await mock.getByRole("button",{name:"Подтвердить",exact:true}).click();
          await page.waitForFunction(()=>document.querySelector("#chestRewardDialog[open]") || document.querySelector('#mockPaymentDialog[data-state="received"]'));
          const receipt=page.locator("#chestRewardDialog[open]");
          if(await receipt.count())await receipt.getByRole("button",{name:"Отлично",exact:true}).click();
          if(await mock.isVisible())await mock.getByRole("button",{name:"Готово",exact:true}).click();
          if(await topup.isVisible())await page.keyboard.press("Escape");
          assert.deepEqual(purchases,["/api/mock-payments/confirm"]);
        }
        const balance=app.profiles.find(session.token).wallet.crystals;
        assert(balance>=500);
        await hat.click();
        await hat.getByText("В Гардероб",{exact:true}).waitFor();
        assert.equal(app.profiles.find(session.token).wallet.crystals,balance-500);
        assert.equal(purchases.filter(p=>p==="/api/profile/accessory").length,1);
        assert.equal(await topup.isVisible(),false);
        const quotes=await page.evaluate(()=>{
          const p=KillexVirtualProducts.get("crystals:sparks");
          const show=profile=>KillexVirtualProducts.priceQuote(p,profile);
          const originalUrl=location.href;
          history.replaceState(null,"","?vk_app_id=123&vk_client=ok");
          const network=KillexPlatform.launchNetwork(), fallback=show(null).label;
          const tariffs={provider:"ok",enabled:true,prices:{[p.id]:{amount:7,originalAmount:12}}};
          const enabled=show({paymentCatalog:tariffs});
          const missing=show({paymentCatalog:{...tariffs,prices:{}}}).label;
          history.replaceState(null,"","?vk_app_id=123");
          const vk=show({paymentCatalog:tariffs}).label;
          history.replaceState(null,"",originalUrl);
          return {network,fallback,enabled,missing,vk};
        });
        assert.deepEqual(quotes,{network:"ok",fallback:"1 голос",enabled:{currency:"ok",label:"7 ОК",previousLabel:"12 ОК"},missing:"1 голос",vk:"1 голос"});
        if (width === 1280) {
          await page.keyboard.press("Escape");
          await page.evaluate(() => JokerTransition.enter());
          const event = page.frameLocator(".joker-event-layer iframe");
          await event.locator("#boost").click();
          await topup.locator('#donationTab-bucks[aria-selected="true"]').waitFor();
          await topup.locator('[data-package-id="change"] .donation-action').click();
          await page.locator("#mockPaymentDialog[open]").getByRole("button",{name:"Подтвердить",exact:true}).click();
          await page.locator("#chestRewardDialog[open]").getByRole("button",{name:"Отлично",exact:true}).click();
          await topup.locator(".booster-close").click();
          assert.equal(await event.locator("#boost").isVisible(),true);
          assert.equal(app.profiles.find(session.token).wallet.bucks,20);
        }
        assert.deepEqual(errors,[]);
        console.log(JSON.stringify({width,crystals,remaining:balance-500,orders:purchases,platformQuotes:true}));
      } finally {await ctx.close();}
    }
  } finally {await browser?.close();await app.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

