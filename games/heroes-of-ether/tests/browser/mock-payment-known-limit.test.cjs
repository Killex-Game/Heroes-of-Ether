"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { chromium } = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { loginRewardResetAt } = require("../../src/server/accounts/account-benefits");
const { sessionCookie } = require("../../public/shared/platform-contract");
const { prepareProfile, prepareContext, clearInitialDialogs } = require("../helpers/browser-established-profile");

(async()=>{
  let now=Date.now();
  const profiles=new ProfileStore({persist:false,now:()=>now});
  const first=profiles.open(), other=profiles.open();
  for(const user of [first,other]) prepareProfile(profiles,user);
  const original={productId:"coins:handful",confirmed:true,requestId:randomUUID()};
  profiles.confirmMockPurchase(first.token,original);
  for(let i=1;i<5;i++) profiles.confirmMockPurchase(first.token,{...original,requestId:randomUUID()});
  const before=profiles.find(first.token).wallet.coins;
  const app=createGameServer({profiles,mockPaymentsEnabled:true,wallNow:()=>now,testBots:{enabled:false}});
  let browser;
  try {
    app.httpServer.listen(0,"127.0.0.1"); await once(app.httpServer,"listening");
    const url="http://127.0.0.1:"+app.httpServer.address().port;
    browser=await chromium.launch({channel:"msedge"});
    const context=await browser.newContext(); await prepareContext(context);
    const session=user=>context.addCookies([{name:sessionCookie,value:user.token,url}]);
    await session(first);
    const page=await context.newPage();
    let requests=0;
    page.on("request",r=>{if(r.url().endsWith("/api/mock-payments/confirm"))requests++;});
    const ready=async()=>{
      await page.goto(url);
      await page.waitForFunction(()=>window.KillexMockPayments && !window.KillexBoot?.active);
      await clearInitialDialogs(page);
    };
    const open=async(productId)=>{
      await page.evaluate(async productId=>{
        const {profile}=await(await fetch("/api/profile")).json();
        window.KillexMockPayments.open(productId,{getProfile:()=>profile,unavailable:()=>false,updateProfile(){}});
      },productId);
    };
    const modal=page.locator("#mockPaymentDialog");
    const done=()=>modal.getByRole("button",{name:"Понятно",exact:true}).click();
    await ready(); await open("coins:purse");
    await modal.getByRole("button",{name:"Подтвердить",exact:true}).click();
    await done();
    await ready(); await open("coins:handful"); await done();
    assert.equal(requests,1);
    // A previous request still has a receipt even after the day's quota has been exhausted.
    await page.evaluate(({profileId,requestId})=>{
      sessionStorage.setItem(KillexPlatform.storageKey(".")+"mockPayment."+profileId+".coins:handful.regular",requestId);
    },{profileId:first.profile.id,requestId:original.requestId});
    await open("coins:handful");
    await modal.getByRole("button",{name:"Проверить операцию",exact:true}).click();
    await modal.getByRole("button",{name:"Готово",exact:true}).click();
    assert.equal(requests,2); assert.equal(profiles.find(first.token).wallet.coins,before);
    await session(other); await ready(); await open("coins:purse");
    await modal.getByRole("button",{name:"Отмена",exact:true}).click();
    now=loginRewardResetAt(now)+1000; await session(first); await page.clock.setSystemTime(now); await ready();
    await open("coins:purse"); await modal.getByRole("button",{name:"Подтвердить",exact:true}).click();
    await modal.getByRole("button",{name:"Готово",exact:true}).click();
    assert.equal(requests,3);
    console.log("PASS confirmed quota, reopen after reload, replay, independent account, next day");
  } finally {await browser?.close();await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
