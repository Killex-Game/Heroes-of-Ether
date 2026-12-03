"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { chromium } = require("playwright");
const makeFixture = require("../helpers/black-friday-fixture");
const { createGameServer } = require("../../src/server/game-server");

async function checkArena(browser, kind) {
  const fixture = makeFixture({ persist: false });
  fixture.command("stop", { runId: fixture.run.id });
  if (kind === "joker") fixture.command("start", { eventId: require("../../config/event-manifests/joker-and-magician.json").id });
  const profile = fixture.store.find(fixture.user.token);
  profile.name = "Арден";
  profile.personal = { nameSet: true, introPending: false, guidePending: false, gender: "male" };
  profile.level = 30;
  profile.progress.xp = require("../../src/server/progression/experience-progression").xpForLevel(30);
  profile.loginReward = {date:require("../../src/server/accounts/account-benefits").loginRewardDay(fixture.now()),day:1};
  profile.inventory.candy = 10;
  profile.quickSlots = ["candy"];
  const app = createGameServer({ profiles: fixture.store, events: fixture.manager, testBots: {enabled:false}, wallNow: fixture.now });
  const context = await browser.newContext({viewport:{width:844,height:390},isMobile:true,hasTouch:true});
  try {
    app.httpServer.listen(0,"127.0.0.1");
    await once(app.httpServer,"listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    await context.addCookies([{name:"sferorumiya_session",value:fixture.user.token,url}]);
    const page = await context.newPage();
    const commands = [];
    page.on("websocket", ws => ws.on("framesent", ({payload}) => {
      if (typeof payload !== "string" || !payload.startsWith("{")) return;
      const value = JSON.parse(payload);
      if (value.type === "emote") commands.push(value);
    }));
    await page.goto(url);
    await page.waitForFunction(() => !window.KillexBoot.active && !document.getElementById("playButton").disabled);
    for (let i = 0; i < 8; i++) {
      await page.evaluate(() => document.querySelectorAll("dialog[open]").forEach(d => {
        const button = [...d.querySelectorAll("button")].find(b => b.textContent.trim() === "Отлично");
        if (button) button.click(); else d.close();
      }));
      await page.waitForTimeout(80);
    }
    let view = page.mainFrame();
    if (kind === "joker") {
      await page.evaluate(() => { void window.JokerTransition.enter(); });
      const frame = await page.locator("iframe[src*='joker']").elementHandle();
      view = await frame.contentFrame();
      await view.locator("#play").tap();
    } else {
      await page.locator("#playButton").tap();
      await page.waitForFunction(() => document.body.dataset.screen === "arena");
    }
    const stick = view.locator("#joystick"), button = view.locator(".arena-emote-key").first();
    await stick.waitFor({state:"visible"});
    await button.waitFor({state:"visible"});
    const center = async el => { const r = await el.boundingBox(); return {x:r.x+r.width/2,y:r.y+r.height/2}; };
    const first = {id:1,...await center(stick)};
    first.x += 18;
    const second = {id:2,...await center(button)};
    const cdp = await context.newCDPSession(page);
    const touch = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", {type,touchPoints});
    await touch("touchStart",[first]);
    first.x += 5;
    await touch("touchMove",[first]);
    await touch("touchStart",[first,second]);
    for (let i = 0; !commands.length && i < 30; i++) await page.waitForTimeout(40);
    assert.equal(commands.length,1,kind + ": emote must be delivered before either finger lifts");
    assert.equal(commands[0].index,1);
    await touch("touchEnd",[second]);
    first.x += 4;
    await touch("touchMove",[first]);
    const active = await stick.evaluate(el => [...Array(12)].some((_,id) => el.hasPointerCapture(id)));
    assert.ok(active, kind + ": steering finger still captured");
    await touch("touchEnd",[]);
    await page.waitForTimeout(100);
    assert.equal(commands.length,1,kind + ": one tap must send once");
    console.log(kind + ": second finger sent one emote while steering");
  } finally { await context.close(); await app.close(); }
}

(async () => {
  const browser = await chromium.launch({channel:"chrome",headless:true});
  try { for (const kind of ["ordinary","joker"]) await checkArena(browser,kind); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
