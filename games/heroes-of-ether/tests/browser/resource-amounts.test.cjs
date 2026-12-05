"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { chromium } = require("playwright");
const { createGameServer } = require("../../src/server/game-server");
const { prepareProfile, prepareContext } = require("../helpers/browser-established-profile");

async function icon(host, resource) {
  const img = host.locator("img[data-resource="+resource+"]").first();
  await img.waitFor({state:"attached"});
  assert(await img.evaluate(async n => {
    await n.decode();
    return !!n.alt && n.naturalWidth > 0;
  }),resource);
  return img;
}

async function verify(app, browser, url, width) {
  const page = await browser.newPage({viewport:{width,height:width===390 ? 844 : 860},hasTouch:width===390});
  try {
    page.setDefaultTimeout(20000);
    const session=app.profiles.open(), player=prepareProfile(app.profiles,session);
    player.name="Кристалл";
    player.level=100;
    player.wallet={coins:14800,crystals:2350,bucks:800};
    await prepareContext(page.context());
    await page.context().addCookies([{name:"sferorumiya_session",value:session.token,url}]);
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    for (const [id,label] of [["releaseNotesDialog","Закрыть новости"],["achievementNotice","Отлично"],["titleEarnedDialog","Отлично"]]) {
      const dialog=page.locator("#"+id+"[open]");
      await page.addLocatorHandler(dialog,()=>dialog.getByRole("button",{name:label,exact:true}).click());
    }
    await page.goto(url,{waitUntil:"domcontentloaded",timeout:45000});
    await page.locator("#boosterExchangeButton").click();
    const exchange=page.locator("#boosterExchangeDialog[open]");
    const price=exchange.locator(".exchange-cost");
    await icon(price,"coins");
    assert.match(await price.innerText(),/Цена\s+\d/);
    assert.doesNotMatch(await price.innerText(),/монет/iu);
    await exchange.locator(".booster-close").click();
    await page.locator("#etherGeneratorButton").click();
    const generator = page.locator("#etherGeneratorDialog[open]");
    const natural = await icon(generator,"natural");
    const personal = generator.locator("#alchemyExchange img");
    assert.equal(await personal.count(),1);
    assert.notEqual(await natural.getAttribute("src"),await personal.getAttribute("src"));
    assert.equal(await personal.getAttribute("alt"),"эфира");
    assert.match(await generator.locator("#alchemyExchange").innerText(),/Создать\s+\d/);
    await generator.getByRole("button",{name:"Вернуться в лобби"}).click();
    await page.locator("#petsSection").click();
    const pets=page.locator("#petsDialog[open]");
    for(const id of ["coins","crystals","bucks"]) await icon(pets.locator(".pets-wallet"),id);
    const zaya=pets.locator('button[data-pet="zaya"]');
    await zaya.click();
    const petPrice=await icon(zaya,"coins");
    const box=await petPrice.boundingBox();
    assert(box && box.width<=24 && box.height<=24,"price icon uses inline dimensions at "+width);
    await pets.locator('[data-action="buy"]').click();
    const confirmation=page.locator(".pet-confirm-cost");
    await icon(confirmation,"coins");
    assert.doesNotMatch(await confirmation.innerText(),/монет/iu);
    await page.getByRole("button",{name:"Отмена",exact:true}).click();
    await pets.getByRole("button",{name:"В лобби",exact:true}).click();
    await page.locator("#questsSection").click();
    const quest=page.locator("#questsDialog[open] .quest-rewards").first();
    for(const id of ["coins","crystals"]) await icon(quest,id);
    await page.locator("#questsDialog .booster-close").click();
    assert.equal(await page.locator("#previewName").innerText(),"Кристалл");
    assert.equal(await page.locator("#previewName img").count(),0);
    await page.evaluate(()=>JokerTransition.enter());
    const frame=page.frameLocator(".joker-event-layer iframe");
    await frame.locator("#boost").click();
    for(const id of ["gems","bucks"]) await icon(frame.locator("#noticeText"),id);
    assert.match(await frame.locator("#noticeText").innerText(),/250/);
    assert.doesNotMatch(await frame.locator("#noticeText").innerText(),/эфира|драгоценных камней/iu);
    await frame.getByRole("button",{name:"Нет",exact:true}).click();
    assert.equal(app.profiles.find(session.token).wallet.bucks,800);
    assert.deepEqual(errors,[]);
  } finally {await page.context().close();}
}
(async()=>{
  const now=Math.floor(Date.now()/60000)*60000;
  const app=createGameServer({wallNow:()=>now,autoTick:false,testBots:{enabled:false}});
  let browser;
  try {
    app.events.apply("test","start",{eventId:"joker-and-magician",revision:0,requestId:randomUUID()});
    app.httpServer.listen(0,"127.0.0.1");
    await once(app.httpServer,"listening");
    const url="http://127.0.0.1:"+app.httpServer.address().port;
    browser=await chromium.launch({channel:"chrome"});
    for(const width of [1440,390]) await verify(app,browser,url,width);
    console.log("PASS resource icons and accessible amounts: exchange, pets, quests, Joker and literal player name at 1440/390.");
  } finally {await browser?.close();await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
