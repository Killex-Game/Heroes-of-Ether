"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { chromium } = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const { createGameServer } = require("../../src/server/game-server");
const workshop = require("../../src/server/events/winter-bustle/workshop");
const { prepareProfile, prepareContext } = require("../helpers/browser-established-profile");

async function visit(browser, url, token, width, height) {
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: width < 500,
    timezoneId: "Asia/Yekaterinburg", reducedMotion: width < 500 ? "reduce" : "no-preference",
  });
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
    await page.goto(url);
    await page.waitForFunction(() => !window.KillexBoot?.active && !document.querySelector("#playButton").disabled);
    const tops = page.locator("#topsDialog[open]");
    async function checkBoard(name, own, unit) {
      const label = tops.getByRole("button", { name, exact: true });
      await label.click();
      await tops.locator(".ranking-board-bar h3", { hasText: name }).waitFor();
      assert.equal(await label.getAttribute("aria-pressed"), "true");
      assert((await tops.locator(".event-ranking-intro").innerText()).includes("00:00 МСК"));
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
    const fixed = await bounds(), tree = await frame.locator(".winter-tree").boundingBox();
    assert.equal(fixed.length,1);
    assert(fixed[0][0] >= tree.x + tree.width - 1);
    assert(fixed[0][0] + fixed[0][2] <= width);
    const prizes = ranks.locator(".event-ranking-prizes");
    assert.equal(await prizes.locator(".event-ranking-prize").count(),3);
    const prizeBox = await prizes.boundingBox();
    assert(prizeBox.y + prizeBox.height <= fixed[0][1] + 1);
    for (const [tab, own] of [[master,"Твоё место: 12. Создано игрушек: 1"],[arena,"Твоё место: 1. Получено жетонов: 12"]]) {
      await tab.click();
      const panel = ranks.getByRole("tabpanel");
      await panel.getByText(own,{exact:true}).waitFor();
      await panel.getByText("Итоги в 00:00 МСК",{exact:true}).waitFor();
      const rows = panel.locator("li.leaderboard-row");
      assert.equal(await rows.count(),10);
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
      assert.deepEqual(await bounds(),fixed,"Player count must not move either ranking");
      assert(await card.getByRole("button",{name:"Следующая страница — " + title}).isDisabled());
    }
    assert.equal(await frame.getByRole("button",{name:"Топы",exact:true}).count(),0);
    const rate=frame.locator(".winter-gift-rate");
    assert.equal(await rate.textContent(),"10 игрушек → 2");
    const [badge,treeColumn,rightPanel]=await Promise.all([rate,frame.locator(".winter-tree"),ranks].map(loc=>loc.boundingBox()));
    assert(badge.x+badge.width<=rightPanel.x && badge.x>=treeColumn.x-1);
    assert(Math.abs(badge.y-(width >= 500 ? rightPanel.y : treeColumn.y))<=2);
    await frame.locator(".winter-present-button").click();
    const giftBody=frame.locator("#winterPresentDialog .winter-sheet-body");
    assert.equal(await giftBody.locator("p").count(),0);
    assert.deepEqual((await giftBody.innerText()).split(/\n+/).map(s=>s.trim()).filter(Boolean),["Под ёлкой: " + (width >= 500 ? 2 : 1),"Открыть подарок"]);
    let openRequests = 0;
    page.on("request", r => {
      if (r.method() === "POST" && r.url().endsWith("/api/winter-bustle") && r.postDataJSON()?.action === "openPresent") openRequests++;
    });
    const prizeResponse = page.waitForResponse(r=>r.request().method()==="POST" &&
      r.url().endsWith("/api/winter-bustle") && r.request().postDataJSON()?.action==="openPresent");
    await frame.getByRole("button",{name:"Открыть подарок",exact:true}).click();
    const prize = (await (await prizeResponse).json()).presentPrize;
    assert(Object.keys(prize.items).length <= 10);
    const reveal = frame.locator(".winter-unwrapping[open]");
    await reveal.waitFor();
    const claim = reveal.getByRole("button",{name:"Получить",exact:true});
    if (width >= 500) {
      await reveal.locator(".winter-flying-reward").first().waitFor({state:"attached"});
      assert(await reveal.locator(".winter-collect").isDisabled());
    }
    await frame.locator('.winter-unwrapping[data-ready="true"]').waitFor();
    assert.equal(await frame.locator("#chestRewardDialog[open]").count(),0);
    const received = await reveal.locator("li").evaluateAll(tiles=>tiles.map(tile=>({
      name:tile.querySelector("img").alt, count:Number(tile.querySelector("strong").textContent.replace(/[^0-9]/g,"")),
      top:tile.getBoundingClientRect().top, color:getComputedStyle(tile).getPropertyValue("--reward-color")
    })));
    assert(new Set(received.map(item=>item.color)).size > 1);
    assert(Math.max(...received.map(item=>item.top))-Math.min(...received.map(item=>item.top)) < 1);
    for(const [name,key] of [["Снежные жетоны","snowTokens"],["Величие","greatness"],["Билеты рулетки","tickets"]])
      assert.equal(received.find(item=>item.name===name).count,prize[key]);
    await claim.click(); await reveal.waitFor({state:"detached"});
    assert.equal(openRequests,1);
    assert.equal(await frame.locator("#chestRewardDialog[open]").count(),0);
    await frame.getByRole("link",{name:/В обычное лобби/}).click();
    await page.locator(".joker-event-layer iframe").waitFor({state:"detached"});
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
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
        token = session.token;
        state.stage = 2;
        state.presentsEarned = state.presents = 2;
      }
    }
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    browser = await chromium.launch({ channel: "chrome" });
    for (const [width, height] of [[1440, 900], [390, 844]])
      await visit(browser, "http://127.0.0.1:" + app.httpServer.address().port, token, width, height);
    console.log("PASS winter rankings in both lobbies, MSK day, page, prizes and own score on desktop and mobile");
  } finally {
    await browser?.close();
    await app.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
