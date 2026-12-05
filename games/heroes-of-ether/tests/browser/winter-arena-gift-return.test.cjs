"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const engines = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { createGameServer } = require("../../src/server/game-server");
const { sessionCookie } = require("../../public/shared/platform-contract");
const { prepareProfile, prepareContext, clearInitialDialogs } = require("../helpers/browser-established-profile");

async function visit(browser) {
  const profiles = new ProfileStore({persist:false});
  const sender = profiles.open(), recipient = profiles.open();
  prepareProfile(profiles, sender).wallet = {coins:10000,crystals:1000,bucks:1000};
  prepareProfile(profiles, recipient);
  const app = createGameServer({profiles, testBots:{enabled:false}});
  try {
    app.events.apply("test", "start", {eventId:"winter-bustle", revision:0, requestId:randomUUID()});
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer,"listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    const context = await browser.newContext({viewport:{width:1440,height:900}});
    try {
      await prepareContext(context);
      await context.addCookies([{name:sessionCookie,value:recipient.token,url}]);
      const page = await context.newPage(), errors = [], audioRequests = [];
      page.on("pageerror", e => errors.push(e.message));
      page.on("request", r => { if (r.url().includes("roulette-tick-selected")) audioRequests.push(r.url()); });
      if (process.env.KILLEX_DECOR_BASELINE) await page.route("**/winter-bustle/decor.js*", route =>
        route.fulfill({path:process.env.KILLEX_DECOR_BASELINE,contentType:"application/javascript"}));
      await page.goto(url);
      await page.waitForFunction(() => window.KillexWinterDecor && !window.KillexBoot?.active).catch(error=>{throw Error(error.message+"; "+errors.join(", "));});
      await clearInitialDialogs(page);
      await page.locator("#playButton").click();
      await page.locator("#arena").waitFor({state:"visible"});
      profiles.socialAction(sender.token, {action:"gift",giftId:"clover",targetId:recipient.profile.id,
        message:"Подарок к возвращению",confirmed:true,requestId:randomUUID()});
      await page.locator("#leaveButton").click();
      await page.locator("#leaveYes").click();
      await page.locator("#lifeLobby").waitFor();
      const session = await context.newCDPSession(page);
      const events = [];
      session.on("Tracing.dataCollected", batch => events.push(...batch.value));
      await session.send("Tracing.start",{categories:"devtools.timeline,blink.user_timing",options:"record-as-much-as-possible"});
      await page.locator("#lifeLobby").click();
      const gift = page.locator(".gift-received-dialog[open]");
      await gift.getByText("Подарок к возвращению",{exact:true}).first().waitFor();
      await gift.locator("canvas.winter-edges").waitFor();
      const rimCount = await page.locator("canvas.winter-edges").count();
      assert(rimCount > 2);
      const ended = new Promise(resolve=>session.once("Tracing.tracingComplete",resolve));
      await session.send("Tracing.end");
      await ended;
      const syncs = events.filter(e=>e.name==="FireAnimationFrame" && e.ph==="X" &&
        events.some(c=>c.name==="FunctionCall" && c.tid===e.tid && c.ts>=e.ts && c.ts<e.ts+e.dur && c.args?.data?.url?.includes("/winter-bustle/decor.js")));
      const layouts = syncs.map(f=>events.filter(e=>e.tid===f.tid && e.name==="Layout" && e.ts>=f.ts && e.ts<f.ts+f.dur));
      assert(syncs.length,"recorded winter decoration frames");
      console.log(JSON.stringify({rimCount,frames:syncs.length,frameMs:syncs.map(f=>+(f.dur/1000).toFixed(2)),layouts:layouts.map(x=>x.length)}));
      if (!process.env.KILLEX_DECOR_BASELINE) {
        assert(Math.max(...layouts.map(x=>x.length))<=2,"winter frames should batch geometry before painting");
        assert.deepEqual(audioRequests,[]);
      }
      const ack = page.waitForResponse(r=>r.url().endsWith("/api/social/action") && r.request().postDataJSON()?.action==="gifts-seen");
      await gift.getByRole("button",{name:"Спасибо!",exact:true}).click();
      assert((await ack).ok());
      await gift.waitFor({state:"detached"});
      assert.deepEqual(errors,[]);
    } finally { await context.close(); }
  } finally { await app.close(); }
}
(async()=>{
  const browser=await engines.chromium.launch({channel:process.env.KILLEX_BROWSER_CHANNEL||"msedge"});
  try { await visit(browser); } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
