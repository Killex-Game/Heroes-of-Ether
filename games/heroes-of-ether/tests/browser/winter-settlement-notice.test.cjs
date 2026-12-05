"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const path = require("node:path");
const { chromium } = require("playwright");
const { createGameServer } = require("../../src/server/game-server");
const workshop = require("../../src/server/events/winter-bustle/workshop");
const { prepareProfile, prepareContext } = require("../helpers/browser-established-profile");

async function visit(browser, url, session, width) {
  const page = await browser.newPage({viewport:{width,height:width < 600 ? 844 : 820}, reducedMotion:"reduce"});
  page.setDefaultTimeout(12000);
  await prepareContext(page.context());
  await page.context().addCookies([{name:"sferorumiya_session",value:session.token,url}]);
  for (const selector of ["#releaseNotesDialog[open] .booster-close","#achievementNotice[open] .booster-close","#titleEarnedDialog[open] .booster-close"]) {
    const button = page.locator(selector).first();
    await page.addLocatorHandler(button,() => button.click());
  }
  await page.goto(url);
  return page;
}

(async () => {
  const start = Math.floor(Date.now()/60000)*60000;
  let time = start;
  const app = createGameServer({wallNow:()=>time,testBots:{enabled:false}});
  let browser;
  try {
    app.events.apply("test","start",{eventId:"winter-bustle",revision:0,requestId:randomUUID()});
    const run = app.events.active(), sessions = [];
    for (const [toys,presents] of [[17,3],[2,1],[0,0]]) {
      const session = app.profiles.open();
      prepareProfile(app.profiles,session);
      app.profiles.transact(session.token,randomUUID(),"prepare winter inventory",p => {
        Object.assign(workshop.enter(p,run),{stage:2,toys:{ball:toys},presents,presentsEarned:presents});
        if (toys === 17) require("../../src/server/admin/adjustment-notices").append(app.profiles.data,p,
          {at:time,before:{coins:5},after:{coins:7},reason:"Награда турнира"},
          {action:"wallet",amount:2},"Модератор");
      });
      sessions.push(session);
    }
    app.httpServer.listen(0,"127.0.0.1");
    await once(app.httpServer,"listening");
    const url = "http://127.0.0.1:"+app.httpServer.address().port;
    browser = await chromium.launch({channel:"chrome"});
    const arena = await visit(browser,url,sessions[1],1160);
    const errors = [];
    arena.on("pageerror",error=>errors.push(error.message));
    await arena.locator("#playButton").click();
    await arena.locator("#arena").waitFor({state:"visible"});
    time += 60000;
    app.events.apply("test","stop",{runId:run.id,revision:app.events.data.revision,requestId:randomUUID()});
    app.profiles.refreshCompetition();
    assert.equal(await arena.locator("#winterSettlementNotice[open]").count(),0);
    await arena.locator("#leaveButton").click();
    await arena.locator("#leaveYes").click();
    await arena.locator("#lifeResultDialog[open]").waitFor();
    assert.equal(await arena.locator("#winterSettlementNotice[open]").count(),0);
    await arena.locator("#lifeLobby").click();
    const afterFight = arena.locator("#winterSettlementNotice[open]");
    await afterFight.getByRole("heading",{name:"Торт ×12"}).waitFor();
    await afterFight.getByRole("button",{name:"Хорошо"}).click();
    await afterFight.waitFor({state:"hidden"});

    const page = await visit(browser,url,sessions[0],1280);
    page.on("pageerror",error=>errors.push(error.message));
    const previous = page.locator(".admin-adjustment-dialog[open]");
    await previous.getByRole("button",{name:"Понятно"}).click();
    const dialog = page.locator("#winterSettlementNotice[open]");
    await dialog.getByRole("heading",{name:"Торт ×47"}).waitFor();
    assert.deepEqual(await dialog.locator("dd").allTextContents(),["17 × 1 = 17","3 × 10 = 30"]);
    assert(await dialog.locator(".chest-reward-art").evaluate(n => n.complete && n.naturalWidth>0));
    if (process.env.KILLEX_TEST_ARTIFACTS)
      await page.screenshot({path:path.join(process.env.KILLEX_TEST_ARTIFACTS,"winter-settlement-notice.png")});
    await page.setViewportSize({width:390,height:844});
    assert(await dialog.evaluate(node => node.clientWidth >= node.scrollWidth && node.getBoundingClientRect().bottom <= innerHeight));
    // A pickup confirmed after the first conversion changes the notice version.
    app.profiles.transact(sessions[0].token,randomUUID(),"settle outstanding pickup",p => {
      p.winterBustle.runs[run.id].toys.gift=1;
    });
    app.profiles.refreshCompetition();
    const endpoint = "**/api/profile/winter-settlement/read";
    const refresh = page.waitForResponse(r=>r.status()===409 && r.url().endsWith("/winter-settlement/read"));
    await dialog.getByRole("button",{name:"Хорошо"}).click();
    await refresh;
    await dialog.getByRole("heading",{name:"Торт ×48"}).waitFor();
    const ids = [];
    let attempts = 0;
    await page.route(endpoint,async route=>{
      ids.push(route.request().postDataJSON().requestId);
      if (++attempts===1) {
        const response = await route.fetch();
        assert.equal(response.status(),200);
        await route.abort("failed"); // Commit succeeded but the browser never received the reply.
      } else await route.continue();
    });
    const accept = dialog.getByRole("button",{name:"Хорошо"});
    await accept.click();
    await dialog.getByRole("status").filter({hasText:"Нажми ещё раз"}).waitFor();
    await accept.click();
    await dialog.waitFor({state:"hidden"});
    assert.equal(attempts,2);
    assert.equal(ids[0],ids[1]);
    const profile = async current=>(await (await current.request.get(url+"/api/profile")).json()).profile;
    assert.deepEqual((await profile(page)).winterSettlementNotices,[]);
    await page.context().close();

    for (const session of [sessions[0],sessions[2]]) {
      const fresh = await visit(browser,url,session,390);
      await fresh.locator("#playButton").click({trial:true});
      assert.deepEqual((await profile(fresh)).winterSettlementNotices,[]);
      assert.equal(await fresh.locator("#winterSettlementNotice").count(),0);
      await fresh.context().close();
    }
    assert.deepEqual(errors,[]);
    console.log("PASS winter settlement after combat and offline, queue, stale receipt, retry, relogin and zero payout.");
  } finally { await browser?.close(); await app.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
