"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const playwright = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const { createGameServer } = require("../../src/server/game-server");
const workshop = require("../../src/server/events/winter-bustle/workshop");
const { prepareProfile, prepareContext } = require("../helpers/browser-established-profile");

// Measure the visible halo itself. Hide only the icon and its number for this capture.
async function checkHalo(tile) {
  const capture = await tile.screenshot({style:
    ".winter-reward-line li {background:#000 !important} .winter-reward-line :is(img,strong) {visibility:hidden !important}"});
  const delta = await tile.evaluate(async (node, png) => {
    const sample = new Image();
    sample.src = "data:image/png;base64," + png;
    await sample.decode();
    const canvas = document.createElement("canvas");
    canvas.width = sample.width;
    canvas.height = sample.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(sample, 0, 0);
    const {data} = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let weight = 0, xSum = 0, ySum = 0;
    for (let i = 0; i < data.length; i += 4) {
      const w = data[i] + data[i+1] + data[i+2], pixel = i / 4;
      xSum += w * (pixel % canvas.width + .5);
      ySum += w * (Math.floor(pixel / canvas.width) + .5);
      weight += w;
    }
    if (!weight) throw Error("Missing reward glow");
    const box = node.getBoundingClientRect(), icon = node.querySelector("img").getBoundingClientRect();
    return Math.max(Math.abs(xSum / weight * box.width / canvas.width - (icon.left - box.left + icon.width/2)),
      Math.abs(ySum / weight * box.height / canvas.height - (icon.top - box.top + icon.height/2)));
  }, capture.toString("base64"));
  assert(delta < 2.5, "The halo should be centered behind its icon, offset: " + delta);
}

async function visit(browser, url, token, width, height, timezoneId, endsAt) {
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: width < 500,
    timezoneId, reducedMotion: width < 500 ? "reduce" : "no-preference",
  });
  context.setDefaultTimeout(30000);
  try {
    await prepareContext(context);
    await context.addCookies([{ name: "sferorumiya_session", value: token, url }]);
    const page = await context.newPage();
    for (const [id, name] of [
      ["achievementNotice", "Отлично"], ["releaseNotesDialog", "Закрыть новости"],
      ["titleEarnedDialog", "Отлично"], ["collectionEarnedDialog", "Отлично"],
    ]) await page.addLocatorHandler(page.locator("#" + id + "[open]"), dialog =>
      dialog.getByRole("button", { name, exact: true }).click(), { noWaitAfter: true });
    const errors = [], reads = [], boardReads = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname === "/api/clans") reads.push(url.searchParams.get("scope"));
      if (url.searchParams.get("scope")==="winterTops") boardReads.push(url.searchParams.get("eventBoard"));
    });
    await page.goto(url,{waitUntil:"domcontentloaded"});
    await page.waitForFunction(() => !window.KillexBoot?.active && !document.querySelector("#playButton").disabled);
    const tops = page.locator("#topsDialog[open]");
    const options = {timeZone: timezoneId, hour:"2-digit", minute:"2-digit"};
    const localTime = new Intl.DateTimeFormat("ru-RU", options).format(endsAt);
    const localDeadline = new Intl.DateTimeFormat("ru-RU", {...options, day:"2-digit", month:"2-digit"}).format(endsAt);
    async function checkBoard(name, own, unit) {
      const label = tops.getByRole("button", { name, exact: true });
      await label.click();
      await tops.locator(".ranking-board-bar h3", { hasText: name }).waitFor();
      assert.equal(await label.getAttribute("aria-pressed"), "true");
      assert((await tops.locator(".event-ranking-intro").innerText()).includes("Итоги " + localDeadline + "."));
      assert.equal(await tops.locator(".event-ranking-prize").count(), 3);
      assert.equal(await tops.locator(".ranking-columns span").last().innerText(), unit);
      assert.equal(await tops.locator(".clan-my-rank").innerText(), own);
    }
    await page.locator("#rankingsButton").click();
    await checkBoard("Топ мастеров", "Твоё место: 12. Создано игрушек: 1", "игрушек");
    await tops.getByRole("button", { name: /Следующая страница/ }).click();
    await tops.locator(".clan-pager span", { hasText: "2 / 2" }).waitFor();
    assert.equal(await tops.locator(".ranking-table [data-place]").count(), 2);
    await checkBoard("Топ арены", "Твоё место: 1. Получено жетонов: 12", "жетонов");
    assert.equal(await tops.locator(".clan-pager span").innerText(), "1 / 2");
    await tops.getByRole("button", { name: "Закрыть топы" }).click();

    const first = page.waitForResponse(r=>new URL(r.url()).searchParams.get("scope")==="winterTops");
    await page.locator("#winterShortcut").click();
    const response = await first;
    assert.equal(response.status(),200);
    assert(await response.request().headerValue("X-Killex-Event-View"));
    assert.deepEqual(Object.keys(await response.json()).sort(), ["eventRanking", "profile"]);
    const frame = page.frameLocator(".joker-event-layer iframe");
    const ranks = frame.locator(".winter-rankings");
    const bounds = () => ranks.locator(":scope > section").evaluateAll(cards => cards.map(card => {
      const box = card.getBoundingClientRect();
      return [box.x,box.y,box.width,box.height];
    }));
    const master = ranks.getByRole("tab",{name:"Топ мастеров"});
    const arena = ranks.getByRole("tab",{name:"Топ арены"});
    await ranks.getByText("Твоё место: 12. Создано игрушек: 1",{exact:true}).waitFor();
    assert.deepEqual(boardReads,["craft"]);
    if (width === 1440) {
      const panel = ranks.getByRole("tabpanel");
      for (const [w,h] of [[1870,854],[1366,668],[1024,720],[375,667],[320,568],[568,320],[780,360]]) {
        await page.setViewportSize({width:w,height:h});
        await panel.getByText(h < 520 || w < 540 && h < 720 ? "1 / 3" : "1 / 2",{exact:true}).waitFor();
        const fits = await frame.locator("#lobby").evaluate(async lobby => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const doc = document.scrollingElement, list = lobby.querySelector(".winter-ranking-body:not([hidden]) ol");
          return doc.scrollHeight <= innerHeight && doc.scrollWidth <= innerWidth && list.scrollHeight <= list.clientHeight &&
            [".winter-craft",".winter-boss",".winter-tree-actions",".winter-ranking-body:not([hidden]) .winter-ranking-pager"]
              .every(selector => {
                const rect = lobby.querySelector(selector).getBoundingClientRect();
                return rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight;
              });
        });
        assert(fits,"Winter lobby needs scrolling at " + w + "×" + h);
      }
      for (const [direction,first,last] of [["Следующая",6,10],["Следующая",11,12],["Предыдущая",6,10]]) {
        await panel.getByRole("button",{name:new RegExp(direction)}).click();
        await panel.getByText(Math.ceil(first/5) + " / 3",{exact:true}).waitFor();
        const places = await panel.locator("li:visible .clan-rank").allInnerTexts();
        assert.deepEqual(places,Array.from({length:last-first+1},(_,i)=>String(first+i)));
      }
      await page.setViewportSize({width,height});
      await panel.getByText("1 / 2",{exact:true}).waitFor();
    }
    const fixed = await bounds(), tree = await frame.locator(".winter-tree").boundingBox();
    assert.equal(fixed.length,1);
    assert(fixed[0][0] >= tree.x + tree.width - 1);
    assert(fixed[0][0] + fixed[0][2] <= width);
    const layout = await frame.locator(".winter-room").evaluate(room => {
      const box = selector => {
        const {top,right,bottom,left}=room.querySelector(selector).getBoundingClientRect();
        return {top,right,bottom,left};
      };
      return {headerBottom:room.parentElement.querySelector("header").getBoundingClientRect().bottom,
        chest:box(".winter-finale-strip .winter-prize-icon > img"),
        first:box(".winter-finale-strip"),last:box(".winter-craft"),prizes:box(".event-rank-summary"),
        table:box(".winter-rankings .winter-card"),limit:box(".winter-gift-limit"),
        rate:box(".winter-gift-rate"),wallet:box(".winter-token-wallet"),pile:box(".winter-gift-pile"),
        fir:box(".winter-tree-picture"),overflow:room.scrollWidth-room.clientWidth};
    });
    const close=(a,b)=>Math.abs(a-b)<=1;
    assert(close(layout.first.top,layout.prizes.top) && close(layout.last.bottom,layout.table.bottom),JSON.stringify(layout));
    if (width >= 951) {
      assert(layout.first.top >= layout.headerBottom && layout.first.top-layout.headerBottom <= 20,JSON.stringify(layout));
      assert(layout.chest.bottom-layout.chest.top >= 40,JSON.stringify(layout));
    }
    assert(close(layout.limit.top,layout.rate.top) && close(layout.rate.top,layout.wallet.top),JSON.stringify(layout));
    assert(layout.limit.right<=layout.rate.left+1 && layout.wallet.left-layout.rate.right>=0 && layout.wallet.left-layout.rate.right<=6);
    assert(layout.overflow<=1 && layout.pile.left>=layout.fir.left-1 && layout.pile.right<=layout.fir.right+1);
    assert(Math.abs(layout.pile.bottom-layout.fir.bottom-(layout.fir.bottom-layout.fir.top)*.0035)<=1);
    if(process.env.KILLEX_TEST_ARTIFACTS){
      await page.mouse.move(1,1);
      await frame.locator("#winterFir").evaluate(img=>img.decode());
      await page.screenshot({path:require("node:path").join(process.env.KILLEX_TEST_ARTIFACTS,"winter-trade-columns-"+width+".png")});
    }
    const prizes = ranks.locator(".event-ranking-prizes");
    assert.equal(await prizes.locator(".event-ranking-prize").count(),3);
    const prizeBox = await prizes.boundingBox();
    assert(prizeBox.y + prizeBox.height <= fixed[0][1] + 1);
    for (const [tab, own] of [[master,"Твоё место: 12. Создано игрушек: 1"],[arena,"Твоё место: 1. Получено жетонов: 12"]]) {
      await tab.click();
      const panel = ranks.getByRole("tabpanel");
      await panel.getByText(own,{exact:true}).waitFor();
      await panel.getByText("Итоги в " + localTime,{exact:true}).waitFor();
      const rows = panel.locator("li.leaderboard-row");
      assert.equal(await rows.count(),10);
      const tenth = rows.nth(9).locator(".clan-rank");
      assert.equal(await tenth.innerText(),"10");
      assert(await tenth.evaluate(cell => {
        const digits = document.createRange();
        digits.selectNodeContents(cell);
        const box = digits.getBoundingClientRect();
        return digits.getClientRects().length === 1 && box.right <= cell.nextElementSibling.getBoundingClientRect().left;
      }), "Both digits of tenth place must stay on the same line and clear the avatar");
      assert(await rows.nth(9).evaluate(row => {
        const last = row.getBoundingClientRect(), box = row.parentElement.getBoundingClientRect();
        return last.bottom <= box.bottom + 1 && row.parentElement.scrollTop === 0;
      }),"Tenth player must be visible without scrolling");
      await panel.getByRole("button",{name:/Следующая страница/}).click();
      await panel.getByText("2 / 2",{exact:true}).waitFor();
      assert.equal(await rows.count(),2);
      assert.deepEqual(await bounds(),fixed,"Changing tabs or pages must not move the card");
    }
    await arena.focus(); await page.keyboard.press("ArrowLeft");
    assert.equal(await master.getAttribute("aria-selected"),"true");
    await page.route(/\/api\/clans\?.*scope=winterTops/, async route => {
      const response = await route.fetch();
      const payload = await response.json();
      const board = payload.eventRanking;
      board.rows = board.boardId === "craft" ? [] : board.rows.slice(0,1);
      board.pages = board.page = 1;
      board.mine = null;
      await route.fulfill({response,json:payload});
    });
    for (const [i,title] of ["Топ мастеров","Топ арены"].entries()) {
      await ranks.getByRole("tab",{name:title}).click();
      const card = ranks.getByRole("tabpanel");
      await card.getByRole("button",{name:"Предыдущая страница — " + title}).click();
      await card.getByText("1 / 1",{exact:true}).waitFor();
      assert.equal(await card.locator("ol li:not(.winter-rank-empty)").count(),i);
      const position = await card.locator("ol > li").evaluate(row => {
        const table = row.parentElement.getBoundingClientRect(), item = row.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(row);
        const text = range.getBoundingClientRect();
        return {
          dx: (text.left + text.right - table.left - table.right) / 2,
          dy: (text.top + text.bottom - table.top - table.bottom) / 2,
          top: item.top - table.top,
        };
      });
      if (i === 0) {
        assert(Math.abs(position.dx) <= 2 && Math.abs(position.dy) <= 2, JSON.stringify(position));
      } else {
        assert(position.top <= 2, "The first participant stays in the top row");
      }
      assert.deepEqual(await bounds(),fixed,"Player count must not move either ranking");
      assert(await card.getByRole("button",{name:"Следующая страница — " + title}).isDisabled());
    }
    assert.equal(await frame.getByRole("button",{name:"Топы",exact:true}).count(),0);
    const limit = frame.locator(".winter-gift-limit");
    assert.equal(await limit.innerText(), (width >= 500 ? "0" : "3") + "/500");
    const help = frame.locator("#boosterTooltip:popover-open p").filter({hasText:"только 10 бустеров"});
    if (width >= 500) {
      await limit.hover();
      await help.waitFor();
      await page.mouse.move(1,1);
      await limit.focus();
    } else await limit.tap();
    await help.waitFor();
    assert.match(await help.innerText(), /Первые 500 открытых подарков/);
    assert(await help.getByAltText("Торт",{exact:true}).isVisible());
    await page.keyboard.press("Escape");
    const rate=frame.locator(".winter-gift-rate");
    assert.equal(await rate.textContent(),"10 игрушек → 2");
    const [badge,treeColumn,rightPanel]=await Promise.all([rate,frame.locator(".winter-tree"),ranks].map(loc=>loc.boundingBox()));
    if(width>=576){
      assert(badge.x+badge.width<=rightPanel.x && badge.x>=treeColumn.x-1);
      assert(Math.abs(badge.y-rightPanel.y)<=2);
    }else{
      assert(badge.y+badge.height<=rightPanel.y);
    }
    const counter = await limit.boundingBox();
    assert(counter.x >= 0 && counter.x + counter.width <= badge.x + 1,
      "The counter and the crafting rate occupy separate sides of the tree");
    await frame.locator(".winter-present-button").click();
    const giftBody=frame.locator("#winterPresentDialog .winter-sheet-body");
    assert.equal(await giftBody.locator("p").count(),0);
    assert.equal(await giftBody.locator("strong").innerText(), "Под ёлкой: " + (width >= 500 ? 4 : 1));
    const batchButton = giftBody.getByRole("button",{name:"Открыть 3 подарка",exact:true});
    assert.equal(await batchButton.isEnabled(), width >= 500);
    let openRequests = 0;
    page.on("request", r => {
      if (r.method() === "POST" && r.url().endsWith("/api/winter-bustle") && r.postDataJSON()?.action === "openPresent") openRequests++;
    });
    const prizeResponse = page.waitForResponse(r=>r.request().method()==="POST" &&
      r.url().endsWith("/api/winter-bustle") && r.request().postDataJSON()?.action==="openPresent");
    if(width>=500)await frame.locator("body").evaluate(body=>{
      window.winterObservedRewardFlight=null;
      const observer=new MutationObserver(records=>{
        for(const record of records)for(const added of record.addedNodes){
          if(!(added instanceof Element)||!added.matches(".winter-flying-reward"))continue;
          const overlay=added.closest(".winter-unwrapping[open]");
          if(!overlay||!added.isConnected)continue;
          window.winterObservedRewardFlight={boxes:overlay.querySelectorAll(".winter-gift-stage").length,claimDisabled:overlay.querySelector(".winter-collect").disabled};
          observer.disconnect();return;
        }
      });
      observer.observe(body,{childList:true,subtree:true});
    });
    if (width >= 500) await batchButton.click();
    else await giftBody.getByRole("button",{name:"Открыть подарок",exact:true}).click();
    const result = await (await prizeResponse).json();
    const giftPrizes = width >= 500 ? result.presentPrizes : [result.presentPrize];
    assert.equal(giftPrizes.length,width >= 500 ? 3 : 1);
    const reveal = frame.locator(".winter-unwrapping[open]");
    await reveal.waitFor();
    const claim = reveal.getByRole("button",{name:"Получить",exact:true});
    await frame.locator('.winter-unwrapping[data-ready="true"]').waitFor();
    if(width>=500){
      assert.deepEqual(await reveal.evaluate(()=>window.winterObservedRewardFlight),{boxes:3,claimDisabled:true},
        "The reward must visibly fly from the open present while collection is disabled");
    }
    assert.equal(await frame.locator("#chestRewardDialog[open]").count(),0);
    const lines = reveal.getByRole("list");
    assert.equal(await lines.count(),giftPrizes.length);
    await checkHalo(lines.first().locator("li").first());
    if (width >= 500) {
      const booster = lines.first().locator("img").first();
      for (const icon of [booster, reveal.getByAltText("Монеты",{exact:true}).first(),
        reveal.getByAltText("Кристаллы",{exact:true}).first(), reveal.getByAltText("Снежные жетоны",{exact:true}).first()]) {
        const label = await icon.getAttribute("alt");
        await icon.hover();
        const tip = frame.locator("#boosterTooltip:popover-open");
        await tip.waitFor();
        assert.equal(await tip.innerText(), label);
        assert.equal(await tip.locator("img").count(), 0);
      }
    }
    let previousBottom = 0;
    for (const [i,prize] of giftPrizes.entries()) {
      assert(Object.keys(prize.items).length <= 10);
      const line = lines.nth(i), bounds = await line.boundingBox();
      assert(bounds.y >= previousBottom - 1);
      previousBottom = bounds.y + bounds.height;
      const received = await line.locator("li").evaluateAll(tiles=>tiles.map(tile=>({
        name:tile.querySelector("img").alt, count:Number(tile.querySelector("strong").textContent.replace(/[^0-9]/g,"")),
        top:tile.getBoundingClientRect().top, color:getComputedStyle(tile).getPropertyValue("--reward-color")
      })));
      assert(new Set(received.map(item=>item.color)).size > 1);
      assert(Math.max(...received.map(item=>item.top))-Math.min(...received.map(item=>item.top)) < 1);
      for(const [name,key] of [["Снежные жетоны","snowTokens"],["Величие","greatness"],["Билеты рулетки","tickets"]])
        assert.equal(received.find(item=>item.name===name).count,prize[key]);
    }
    await claim.click(); await reveal.waitFor({state:"detached"});
    assert.equal(openRequests,1);
    assert.equal(await frame.locator("#chestRewardDialog[open]").count(),0);
    await frame.getByRole("link",{name:/В обычное лобби/}).click();
    await page.locator(".joker-event-layer iframe").waitFor({state:"detached"});
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function checkLimit(browser, url, token) {
  const page = await browser.newPage({ viewport: {width: 1440, height: 900}, reducedMotion: "reduce" });
  page.setDefaultTimeout(30000);
  try {
    await prepareContext(page.context());
    await page.context().addCookies([{name:"sferorumiya_session", value:token, url}]);
    for (const [id,label] of [["releaseNotesDialog","Закрыть новости"],["achievementNotice","Отлично"]]) {
      const dialog = page.locator("#" + id + "[open]");
      await page.addLocatorHandler(dialog, () => dialog.getByRole("button",{name:label,exact:true}).click());
    }
    await page.goto(url,{waitUntil:"domcontentloaded"});
    await page.locator("#winterShortcut").click();
    const frame = page.frameLocator(".joker-event-layer iframe");
    const limit = frame.locator(".winter-gift-limit");
    await limit.getByText("499/500").waitFor();
    const screenshot = async name => {
      if (process.env.KILLEX_TEST_ARTIFACTS)
        await page.screenshot({path:require("node:path").join(process.env.KILLEX_TEST_ARTIFACTS, name + ".png")});
    };
    await screenshot("winter-present-limit");
    for (const quantity of [3,1]) {
      await frame.locator(".winter-present-button").click();
      const contents = frame.locator("#winterPresentDialog .winter-sheet-body");
      assert.equal(await contents.locator("p").count(),0);
      await contents.getByRole("button",{name:quantity === 3 ? "Открыть 3 подарка" : "Открыть подарок",exact:true}).click();
      const reveal = frame.locator('.winter-unwrapping[data-ready="true"]');
      await reveal.waitFor();
      const lines = reveal.getByRole("list");
      assert.equal(await lines.count(),quantity);
      if (quantity === 3) {
        assert(await lines.first().locator("li").count() > 1);
        assert(await reveal.getByAltText("Монеты",{exact:true}).isVisible());
        for (const size of [{width:390,height:844},{width:667,height:375},{width:1440,height:900}]) {
          await page.setViewportSize(size);
          const boxes = await lines.evaluateAll(nodes => nodes.map(n => {
            const box = n.getBoundingClientRect();
            return {left:box.left,right:box.right,top:box.top,bottom:box.bottom};
          }));
          assert(boxes.every(box=>box.left>=0 && box.right<=size.width && box.top>=0 && box.bottom<=size.height));
          assert(boxes[0].bottom<=boxes[1].top+1 && boxes[1].bottom<=boxes[2].top+1);
        }
        for (const i of [1,2]) {
          assert.equal(await lines.nth(i).locator("li").count(),1);
          assert.equal(await lines.nth(i).getByAltText("Торт").count(),1);
          assert.equal(await lines.nth(i).locator("strong").innerText(),"×10");
        }
        await screenshot("winter-three-present-rewards");
      } else {
        const rows = lines.first().locator("li");
        assert.equal(await rows.count(),1);
        assert.equal(await rows.locator("img").getAttribute("alt"),"Торт");
        assert.equal(await rows.locator("strong").innerText(),"×10");
        await rows.locator("img").evaluate(img => img.decode());
        await screenshot("winter-present-cake");
      }
      await reveal.getByRole("button",{name:"Получить"}).click();
      await limit.getByText("500/500").waitFor();
    }
    for (const [width,height] of [[1024,768],[844,390],[667,375],[320,844],[390,844]]) {
      await page.setViewportSize({width,height});
      const [counter,rate,wallet] = await Promise.all([limit,frame.locator(".winter-gift-rate"),frame.locator(".winter-token-wallet")].map(node=>node.boundingBox()));
      assert(Math.abs(counter.y-rate.y)<=1 && Math.abs(rate.y-wallet.y)<=1,"Balances wrap at " + width+"px");
      assert(counter.x+counter.width<=rate.x+1 && rate.x+rate.width<=wallet.x+1 && wallet.x+wallet.width<=width,"Balances overlap at " + width+"px");
      if(width===844){
        await frame.locator(".winter-boss .winter-portal").waitFor();
        await screenshot("winter-trade-columns-landscape");
        for(const [card,id] of [[".winter-craft","#winterCraftSheet"],[".winter-boss","#winterBossSheet"]]){
          await frame.locator(card+" .winter-portal").click();
          const sheet=frame.locator(id+"[open]");
          await sheet.getByRole("button",{name:"Закрыть",exact:true}).click();
        }
      }
    }
    await screenshot("winter-present-limit-mobile");
  } finally { await page.context().close(); }
}

(async () => {
  const at = Math.floor(Date.now() / 60000) * 60000;
  const app = createGameServer({ wallNow: () => at, testBots: { enabled: false } });
  let browser;
  try {
    app.events.apply("test", "start", { eventId: "winter-bustle", revision: 0, requestId: randomUUID() });
    const run = app.events.active();
    let token;
    for (let i = 1; i <= 12; i++) {
      const session = app.profiles.open();
      const p = prepareProfile(app.profiles, session);
      p.name = "Мастер " + i;
      const state = workshop.enter(p, run);
      state.stats = { craft: i, tokens: 13 - i };
      workshop.recordDaily(state, "craft", i, at);
      workshop.recordDaily(state, "tokens", 13 - i, at);
      if (i === 1) {
        p.winterBustle.guideComplete = true;
        token = session.token;
        state.stage = 2;
        state.presentsEarned = state.presents = 4;
      }
    }
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const engine = process.env.KILLEX_BROWSER || "chromium";
    browser = await playwright[engine].launch(engine === "chromium" ? { channel: "chrome" } : {});
    const endsAt = require("../../src/server/rankings/event-leaderboards").dayEnd(
      require("../../src/server/rankings/event-leaderboards").dayAt(at));
    for (const [width, height, zone] of [[1440, 900, "Asia/Yekaterinburg"], [390, 844, "America/Los_Angeles"]])
      await visit(browser, "http://127.0.0.1:" + app.httpServer.address().port, token, width, height, zone, endsAt);
    const session = app.profiles.open();
    const profile = prepareProfile(app.profiles, session);
    const tree = workshop.enter(profile, run);
    profile.winterBustle.guideComplete = true;
    tree.stage = 2;
    tree.presents = 4;
    tree.presentsEarned = 503;
    tree.snowTokens = 1234567;
    await checkLimit(browser, "http://127.0.0.1:" + app.httpServer.address().port, session.token);
    console.log("PASS winter rankings in both lobbies, local deadlines in two time zones, paging, prizes and own score");
  } finally {
    await browser?.close();
    await app.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
