"use strict";
const assert = require("node:assert/strict"), {once} = require("node:events");
const {chromium} = require("playwright");
const {ProfileStore} = require("../../src/server/profiles/profile-store");
const {createGameServer} = require("../../src/server/game-server");
const {rotation} = require("../../src/server/shop/exchange-catalog");
const {sessionCookie} = require("../../public/shared/platform-contract");
const {prepareProfile,prepareContext} = require("../helpers/browser-established-profile");
(async () => {
  const profiles=new ProfileStore(), user=profiles.open(), p=prepareProfile(profiles,user);
  p.wallet.coins=10000;p.inventory.hook=1200;
  const game=createGameServer({profiles,autoTick:false,testBots:{enabled:false}}),browser=await chromium.launch({channel:"chrome"});
  try {
    game.httpServer.listen(0,"127.0.0.1");await once(game.httpServer,"listening");
    const url="http://127.0.0.1:"+game.httpServer.address().port;
    const context=await browser.newContext({viewport:{width:1366,height:768},hasTouch:true});
    await prepareContext(context);await context.addCookies([{name:sessionCookie,value:user.token,url}]);
    const page=await context.newPage(); const errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.goto(url,{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=> !window.KillexBoot?.active && !playButton.disabled);
    await page.locator("#boosterExchangeButton").click();
    const d=page.locator("#boosterExchangeDialog");
    await d.locator(".exchange-offer").first().waitFor();
    assert.equal(await d.locator(".exchange-offer").count(),8);
    const initialClock=await d.locator("time").textContent();
    assert.match(initialClock,/До смены предложений \d{2}:\d{2}:\d{2}/);
    await page.waitForFunction(t => document.querySelector("#boosterExchangeDialog time").textContent!==t,initialClock);
    await d.locator("img").evaluateAll(imgs=>Promise.all(imgs.map(async img=>{
      try { await img.decode(); } catch { throw Error("Не загружена иконка обменника: "+img.getAttribute("src")); }
    })));
    const first=rotation(Date.now()).offers[0], before=profiles.find(user.token).wallet[first.cost.currency];
    await d.getByRole("button",{name:"Обменять",exact:true}).click();
    await page.getByRole("dialog",{name:"Обмен завершён"}).waitFor();
    assert.equal(profiles.find(user.token).wallet[first.cost.currency],before-first.cost.amount);
    const award=page.locator('#achievementNotice[data-achievement-notice="exchange_deals"]');
    await award.getByRole("button",{name:"Отлично",exact:true}).click();
    await page.getByRole("dialog",{name:"Обмен завершён"}).getByRole("button").click();
    await d.locator(".exchange-offer").nth(2).click();
    const offer=rotation(Date.now()).offers[2];
    for(let i=0;i<offer.cost.amount/10;i++) await d.getByRole("button",{name:"Добавить 10 - Крюк",exact:true}).click();
    await d.getByRole("button",{name:"Обменять",exact:true}).click();
    await page.getByRole("dialog",{name:"Обмен завершён"}).waitFor();
    await page.getByRole("dialog",{name:"Обмен завершён"}).getByRole("button").click();
    assert.equal(profiles.find(user.token).inventory.hook,1200-offer.cost.amount+(offer.reward.hook||0));
    await d.locator(".exchange-offer").filter({hasText:"Секретный сундук"}).click();
    const contents=d.locator(".exchange-description");
    const actual=await contents.evaluate(node=>Array.from(node.childNodes,part=>part.nodeType===Node.TEXT_NODE ? part.textContent : part.alt).join(""));
    assert.equal(actual,rotation(Date.now()).offers.find(offer=>offer.id==="secret").description);
    for(const id of ["coins","crystals"]) assert(await contents.locator("img[data-resource="+id+"]").first().isVisible());
    if(process.env.KILLEX_TEST_ARTIFACTS)await page.screenshot({path:process.env.KILLEX_TEST_ARTIFACTS+"/exchange-desktop.png"});
    await d.locator(".booster-close").click();
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(()=>{
      window.landscapeCalls=[];
      Object.defineProperty(document,"fullscreenEnabled",{configurable:true,value:false});
      screen.orientation.lock=async(mode)=>{landscapeCalls.push(mode);throw Error("unavailable")};
    });
    await page.locator("#playButton").click();
    await page.locator(".arena-rotate-dialog[open]").waitFor();
    assert.deepEqual(await page.evaluate(()=>landscapeCalls),["landscape"]);
    await page.getByRole("button",{name:"В лобби",exact:true}).click();
    await page.waitForFunction(()=>!playButton.disabled && !document.querySelector(".arena-rotate-dialog[open]"));
    await page.locator("#playButton").click();await page.locator(".arena-rotate-dialog[open]").waitFor();
    await page.setViewportSize({width:844,height:390});
    await page.waitForFunction(()=>!document.querySelector(".arena-rotate-dialog[open]"));
    assert.deepEqual(errors,[]);console.log("Currency, barter, secret odds, rotation refusal, cancellation and landscape continuation passed.");
  } finally {await browser.close();await game.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
