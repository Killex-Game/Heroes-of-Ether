"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const path = require("node:path");
const { chromium } = require("playwright");
const { createGameServer } = require("../../src/server/game-server");
const workshop = require("../../src/server/events/winter-bustle/workshop");
const { prepareProfile, prepareContext } = require("../helpers/browser-established-profile");

async function visit(app, browser, url, run, width, stage) {
  const mobile = width === 390;
  const page = await browser.newPage({viewport:{width,height:mobile ? 844 : 900}, hasTouch:mobile, reducedMotion:"reduce"});
  page.setDefaultTimeout(12000);
  try {
    const session = app.profiles.open();
    const hero = prepareProfile(app.profiles,session);
    const tree = workshop.enter(hero,run);
    tree.stage = stage;
    tree.snowTokens = 74;
    if (stage === 1) tree.presents = tree.presentsEarned = 1;
    if (stage === 5) tree.toyExchangesUsed = 99;
    Object.assign(tree.toys,{ball:64,snowman:43,gift:19,berry:8,cane:26,snowflake:3,star:1});
    const oldEther = hero.wallet.bucks;
    const saved = () => app.profiles.find(session.token);
    const winter = () => saved().winterBustle.runs[run.id];
    await prepareContext(page.context());
    await page.context().addCookies([{name:"sferorumiya_session",value:session.token,url}]);
    for (const [id,label] of [["releaseNotesDialog","Закрыть новости"],["achievementNotice","Отлично"],["titleEarnedDialog","Отлично"]]) {
      const dialog = page.locator("#" + id + "[open]");
      await page.addLocatorHandler(dialog, () => dialog.getByRole("button",{name:label,exact:true}).click());
    }
    const errors = [];
    page.on("pageerror", e=>errors.push(e.message));
    const screenshot = async name => {
      if (process.env.KILLEX_TEST_ARTIFACTS)
        await page.screenshot({path:path.join(process.env.KILLEX_TEST_ARTIFACTS,name + ".png")});
    };
    await page.goto(url);
    await page.locator("#winterShortcut").click();
    const frame = page.frameLocator(".joker-event-layer iframe");
    const exchange = frame.locator("#winterExchangeToys");
    const dialog = frame.locator("#winterTrade");
    await frame.locator("#winterFir").waitFor();
    if (stage < 5) {
      assert(await exchange.isHidden());
    } else {
      await exchange.click();
      const confirm = dialog.getByRole("button",{name:"Обменять",exact:true});
      const ball = dialog.getByRole("spinbutton",{name:"Ёлочный шар",exact:true});
      const snow = dialog.getByRole("spinbutton",{name:"Снеговик",exact:true});
      assert.equal(await dialog.locator(".winter-trade-remaining").innerText(),"Обменов осталось: 1 из 100");
      await ball.fill("60");
      assert(await confirm.isDisabled());
      assert.equal(await dialog.locator("output").innerText(),"Выбрано: 60 / 100");
      if (!mobile) await screenshot("winter-exchange-selection");
      await snow.fill("41");
      assert(await confirm.isDisabled());
      await snow.fill("40");
      assert(await confirm.isEnabled());
      if (mobile) await screenshot("winter-exchange-mobile");
      assert(await dialog.evaluate(node => node.clientWidth >= node.scrollWidth && node.getBoundingClientRect().bottom <= innerHeight));
      // Leave the server request pending long enough to make a repeat click observable.
      let resume;
      const gate = new Promise(resolve => { resume = resolve; });
      const endpoint = "**/api/winter-bustle";
      const hold = async route => {
        if (route.request().method() === "POST" && route.request().postDataJSON().action === "exchangeToys") await gate;
        await route.continue();
      };
      await page.route(endpoint,hold);
      await confirm.click();
      assert(await confirm.isDisabled());
      assert(await snow.isDisabled());
      resume();
      await dialog.waitFor({state:"hidden"});
      await page.unroute(endpoint,hold);
      assert.equal(winter().toys.ball,4);
      assert.equal(winter().toys.snowman,3);
      assert.equal(saved().wallet.bucks,oldEther+1);
      await exchange.click();
      assert.equal(await dialog.locator(".winter-trade-remaining").innerText(),"Обменов осталось: 0 из 100");
      assert(await ball.isDisabled());
      assert(await confirm.isDisabled());
      await dialog.getByRole("button",{name:"Закрыть",exact:true}).click();
    }
    if (mobile) await frame.locator(".winter-craft .winter-portal").click();
    const chestTile = frame.getByRole("button", {name:"Зимний сундук за 50 снежных жетонов"});
    const grid = frame.locator(".winter-recipes");
    assert.equal(await grid.getByRole("button").count(), 8);
    assert(await chestTile.evaluate(tile => tile.previousElementSibling.dataset.toy === "star"
      && tile.parentElement.lastElementChild === tile));
    const [starBox,chestBox] = await Promise.all([grid.locator('[data-toy="star"]').boundingBox(), chestTile.boundingBox()]);
    assert(Math.abs(chestBox.y - starBox.y) < 1 && chestBox.x > starBox.x);
    assert(Math.abs(chestBox.height - starBox.height) < 1);
    if (stage === 1 && !mobile) await screenshot("winter-workshop-chest-tile");
    if (mobile) await screenshot("winter-workshop-chest-mobile");
    await chestTile.click();
    assert.equal((await dialog.locator("output").innerText()).trim(),"74");
    assert(await dialog.locator('output img[data-resource="snowTokens"]').isVisible());
    assert.equal(await dialog.locator(".winter-trade-price").getByAltText("снежных жетонов",{exact:true}).count(),1);
    assert.equal((await dialog.locator(".winter-trade-price strong").innerText()).trim(),"Цена: 50");
    if (stage === 5 && !mobile) await screenshot("winter-chest-purchase");
    assert.equal(saved().winterBustle.chests.length,0);
    const purchase = dialog.getByRole("button",{name:"Купить сундук",exact:true});
    const reject = async route => {
      if (route.request().method() !== "POST" || route.request().postDataJSON().action !== "buyWinterChest") return route.continue();
      await route.fulfill({status:409, json:{error:"Не хватает снежных жетонов."}});
    };
    await page.route("**/api/winter-bustle",reject);
    await purchase.click();
    await dialog.getByRole("alert").getByRole("img", {name:"снежных жетонов"}).waitFor();
    assert.equal(winter().snowTokens,74);
    await page.unroute("**/api/winter-bustle",reject);
    await purchase.click();
    await dialog.waitFor({state:"hidden"});
    assert.equal(winter().snowTokens,24);
    assert.equal(saved().winterBustle.chests.length,1);
    await frame.locator("#winterBuyChest").click();
    assert(await purchase.isDisabled());
    assert.equal((await dialog.locator("output").innerText()).trim(),"24");
    assert(await dialog.locator('output img[data-resource="snowTokens"]').isVisible());
    if (stage === 1) {
      await dialog.getByRole("button",{name:"Закрыть",exact:true}).click();
      await frame.locator(".winter-present-button").click();
      const present = frame.locator("#winterPresentDialog");
      const open = present.getByRole("button", {name:"Открыть подарок"});
      await open.hover();
      await present.getByRole("tooltip").getByText("Сначала улучши ёлку до 2-й стадии.").waitFor();
      await screenshot("winter-first-stage-gift");
      await present.getByRole("button",{name:"Закрыть",exact:true}).click();
      await frame.locator("#winterUpgrade").click();
      await frame.locator("#winterUpgradeDialog .winter-primary").click();
      await frame.locator("#winterRewardDialog .winter-primary").click();
      await frame.locator(".winter-present-button").click();
      await open.click();
      await frame.getByRole("button",{name:"Получить",exact:true}).click();
      assert.equal(winter().presents, 0);
    }
    assert.deepEqual(errors,[]);
  } finally { await page.context().close(); }
}

(async () => {
  const now = Math.floor(Date.now()/60000)*60000;
  const app = createGameServer({wallNow:()=>now,testBots:{enabled:false}});
  let browser;
  try {
    app.events.apply("test","start",{eventId:"winter-bustle",revision:0,requestId:randomUUID()});
    const run = app.events.active();
    app.httpServer.listen(0,"127.0.0.1");
    await once(app.httpServer,"listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    browser = await chromium.launch({channel:"chrome"});
    for (const [width,stage] of [[1440,1],[1440,5],[390,5]]) await visit(app,browser,url,run,width,stage);
    console.log("PASS winter workshop trades: old tree, mixed selection, 99 to 100, pending, error and chest purchase on desktop and mobile.");
  } finally { await browser?.close(); await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
