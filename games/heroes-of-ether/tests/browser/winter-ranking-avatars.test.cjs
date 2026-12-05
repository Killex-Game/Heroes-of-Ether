"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { chromium } = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const { createGameServer } = require("../../src/server/game-server");
const appearance = require("../../src/server/profiles/league-appearance");
const winter = require("../../src/server/events/winter-bustle/workshop");
const { prepareProfile, prepareContext } = require("../helpers/browser-established-profile");

async function check(browser,url,token,width,height) {
  const context = await browser.newContext({viewport:{width,height}, deviceScaleFactor:2, reducedMotion:"reduce"});
  try {
    await prepareContext(context);
    await context.addCookies([{name:"sferorumiya_session",value:token,url}]);
    const page = await context.newPage();
    for (const [id,label] of [["releaseNotesDialog","Закрыть новости"],["achievementNotice","Отлично"]])
      await page.addLocatorHandler(page.locator("#"+id+"[open]"), dialog =>
        dialog.getByRole("button",{name:label,exact:true}).click(),{noWaitAfter:true});
    await page.goto(url);
    await page.waitForFunction(() => !window.KillexBoot?.active && !document.querySelector("#playButton").disabled);
    await page.locator("#winterShortcut").click();
    const ranks = page.frameLocator(".joker-event-layer iframe").locator(".winter-rankings");
    for (const board of ["Топ мастеров","Топ арены"]) {
      await ranks.getByRole("tab",{name:board}).click();
      const list = ranks.getByRole("tabpanel").locator("ol");
      await list.locator("li[data-player-id]").first().waitFor();
      const portraits = list.locator(".player-avatar");
      assert.equal(await portraits.count(),3);
      await list.evaluate(async node => {await Promise.all([...node.querySelectorAll("img")].map(img => img.decode()));});
      await list.locator("canvas.appearance-rim-canvas").evaluate(async canvas => {
        for (let frame=0; frame<100; frame++) {
          const data=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
          if (data.some((n,i)=>i%4===3 && n>32)) return;
          await new Promise(resolve=>requestAnimationFrame(resolve));
        }
        throw Error("The equipped VIP frame never painted");
      });
      const data = await portraits.evaluateAll(nodes => nodes.map(host => {
        const box = el => {
          if (!el) return null;
          const {x,y,width,height} = el.getBoundingClientRect();
          return {x,y,width,height};
        };
        const skin = host.querySelector(".avatar-disc img"), frame = host.querySelector(".league-avatar-frame,.appearance-rim-canvas");
        return {id:host.dataset.avatarFrame,skin:skin.currentSrc.split("/").slice(-2,-1)[0],
          host:box(host),disc:box(host.querySelector(".avatar-disc")),skinBox:box(skin),
          frame:box(frame),framePosition:frame && getComputedStyle(frame).position,
          presence:box(host.querySelector(".player-online-indicator")),shadow:getComputedStyle(host).boxShadow,frameOrder:frame && getComputedStyle(frame).zIndex};
      }));
      if (process.env.KILLEX_TEST_ARTIFACTS && board === "Топ мастеров") {
        const rows=list.locator("li[data-player-id]");
        await rows.first().scrollIntoViewIfNeeded();
        const first=await rows.first().boundingBox(), last=await rows.last().boundingBox();
        await page.screenshot({path:path.join(process.env.KILLEX_TEST_ARTIFACTS,"winter-ranking-avatars-"+width+".png"),
          clip:{x:first.x,y:first.y,width:first.width,height:last.y+last.height-first.y}});
      }
      assert.equal(new Set(data.map(row=>row.skin)).size,3);
      for (const row of data) {
        assert(Math.abs(row.host.width-row.disc.width) <= 1 && Math.abs(row.host.height-row.disc.height) <= 1,
          "The portrait disc must fill its own slot: " + JSON.stringify(row));
        assert.equal(row.shadow,"none","A second square rim must not appear behind the equipped frame");
        assert(row.skinBox.width > row.host.width*0.8);
        assert(row.presence.width < row.host.width/2);
        if (row.id === "default") continue;
        assert(row.frame, "Selected frame missing: "+row.id);
        assert.equal(row.framePosition,"absolute");
        assert(Number(row.frameOrder)>0);
        const mid = (box,axis,size) => box[axis]+box[size]/2;
        assert(Math.abs(mid(row.host,"x","width")-mid(row.frame,"x","width"))<=row.host.width/3);
        assert(Math.abs(mid(row.host,"y","height")-mid(row.frame,"y","height"))<=row.host.height/3);
      }
    }
  } finally { await context.close(); }
}

(async()=>{
  const now=Math.floor(Date.now()/60000)*60000;
  const app=createGameServer({wallNow:()=>now,testBots:{enabled:false}});
  let browser;
  try {
    app.events.apply("test","start",{eventId:"winter-bustle",revision:0,requestId:randomUUID()});
    const run=app.events.active();
    let token;
    for (const [i,[name,skin,frame]] of [
      ["Север","moon-dragon","bronze"],["Флора","forest-spirit","vip"],["Искра","sun-phoenix","default"]
    ].entries()) {
      const session=app.profiles.open(), p=prepareProfile(app.profiles,session);
      p.name=name; p.skinId=skin;
      if (frame==="vip") p.account={...require("../../src/server/accounts/account-benefits").fresh(),vipUntil:now+3600000};
      if (frame!=="default") {
        appearance.grant(p,0,now);
        appearance.update(p,{slot:"frames",themeId:frame},{},now);
      }
      const s=winter.enter(p,run);
      s.stats={craft:3-i,tokens:3-i};
      winter.recordDaily(s,"craft",3-i,now);
      winter.recordDaily(s,"tokens",3-i,now);
      if (frame==="default") token=session.token;
    }
    app.httpServer.listen(0,"127.0.0.1");
    await once(app.httpServer,"listening");
    browser=await chromium.launch({channel:"chrome"});
    const url="http://127.0.0.1:"+app.httpServer.address().port;
    for (const [width,height] of [[1440,900],[390,844],[844,390]]) await check(browser,url,token,width,height);
    console.log("PASS winter ranking avatars and frames on both boards at three sizes");
  } finally {await browser?.close(); await app.close();}
})().catch(err=>{console.error(err); process.exitCode=1;});
