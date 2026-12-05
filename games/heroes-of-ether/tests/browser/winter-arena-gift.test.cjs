"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { writeFileSync } = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { Arena } = require("../../src/server/arena/arena-simulation");
const { createGameServer } = require("../../src/server/game-server");
const { prepareProfile, prepareContext } = require("../helpers/browser-established-profile");

async function main() {
  const arena = new Arena({ etherCount: 0 });
  const start = Math.floor(Date.now() / 60000) * 60000;
  let startedAt;
  const wallNow = () => start + (startedAt ? Date.now() - startedAt : 0);
  const app = createGameServer({ arena, wallNow, testBots: { enabled: false } });
  let browser;
  try {
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion:"reduce" });
    const user = app.profiles.open();
    prepareProfile(app.profiles, user);
    await prepareContext(context);
    await context.addCookies([{ name: "sferorumiya_session", value: user.token, url }]);
    // Follow the workshop painting and glass through the cached sprite to the actual game canvas.
    await context.addInitScript(() => {
      const flags = new WeakMap(), draw = CanvasRenderingContext2D.prototype.drawImage;
      window.drewGiftInGlass = false;
      CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
        const path = source.src || "";
        const bits = (path.includes("/winter-bustle/toy-3.webp") ? 1 : 0)
          | (path.includes("/ingredient-shell.svg") ? 2 : 0) | (flags.get(source) || 0);
        const result = draw.call(this, source, ...args);
        if(path.includes("/winter-bustle/toy-3.webp"))
          window.giftPainting = {width:source.naturalWidth,height:source.naturalHeight,paintedWidth:args[2],paintedHeight:args[3]};
        if (bits) {
          if (this.canvas.id === "game" && bits === 3) {
            window.drewGiftInGlass = true;
            const transform=this.getTransform();
            if(window.giftCaptureScale===transform.a && !window.giftCapture){
              const [x,y,w,h]=args, center=transform.transformPoint({x:x+w/2,y:y+h/2});
              const side=72;
              if(center.x>=side && center.y>=side && center.x<this.canvas.width-side && center.y<this.canvas.height-side){
                const record={scale:transform.a,size:w*transform.a,painting:window.giftPainting};
                if(window.giftCaptureArt){
                  const crop=document.createElement("canvas");crop.width=crop.height=side;
                  draw.call(crop.getContext("2d"),this.canvas,Math.round(center.x-side/2),Math.round(center.y-side/2),side,side,0,0,side,side);
                  record.arena=crop.toDataURL();record.sprite=source.toDataURL();
                }
                window.giftCapture=record;
              }
            }
          }
          else flags.set(this.canvas, (flags.get(this.canvas) || 0) | bits);
        }
        return result;
      };
    });
    const page = await context.newPage(), requests = [], errors = [];
    page.setDefaultTimeout(12000);
    page.on("request", r => requests.push(new URL(r.url()).pathname));
    page.on("pageerror", e => errors.push(e.message));
    const announcement = page.getByRole("button", { name: "Закрыть объявление об ивенте" });
    await page.addLocatorHandler(announcement, () => announcement.click());
    const news = page.locator("#releaseNotesDialog[open]").getByRole("button", { name: "Закрыть новости" });
    await page.addLocatorHandler(news, () => news.click());
    const earned = page.locator("#achievementNotice[open] .booster-close");
    await page.addLocatorHandler(earned, () => earned.click());
    const enter = async () => {
      await page.goto(url);
      await page.locator("#playButton").click();
      await page.locator("#arena").waitFor({ state: "visible" });
    };
    const leave = async () => {
      await page.locator("#leaveYes").click();
      await page.locator("#lifeResultDialog").waitFor({ state: "visible" });
      await page.locator("#lifeLobby").click();
      await page.locator("#lobby").waitFor({ state: "visible" });
    };

    await enter();
    assert(await page.locator("#arenaWinterGifts").isHidden());
    await page.locator("#leaveButton").click();
    assert(await page.locator("#leaveWinterGifts").isHidden());
    await leave();
    assert(!requests.some(path => path.endsWith("/winter-bustle/toy-3.webp")));

    app.events.apply("test", "start", { eventId: "winter-bustle", revision: 0, requestId: randomUUID() });
    startedAt = Date.now();
    await enter();
    const hud = page.locator("#arenaWinterGifts");
    await hud.waitFor({ state: "visible" });
    assert.equal(await hud.locator("b").textContent(), "0");
    const player = [...arena.players.values()].find(p => p.profileId === user.profile.id && !p.isRemnant);
    const gifts = arena.snapshot(performance.now()).winterGifts;
    assert.equal(gifts.length, 5);
    const gift = gifts.find(item => gifts.every(other => item === other || Math.hypot(item.x-other.x,item.y-other.y) > 160));
    assert(gift);
    const place = (x, y) => Object.assign(player, { x, y, targetX: x, targetY: y, stopped: true });
    place(gift.x + (gift.x < arena.world.width/2 ? 110 : -110), gift.y);
    await page.waitForFunction(() => window.drewGiftInGlass);
    await page.evaluate(art=>{
      window.giftCaptureArt=art;
      const view=window.KillexArenaView,original=view.updateZoom;
      view.updateZoom=function(camera,...args){
        original.call(this,camera,...args);
        if(window.giftCaptureScale)camera.scale=window.giftCaptureScale;
      };
    },Boolean(process.env.KILLEX_TEST_ARTIFACTS));
    const observations=[];
    for(const [name,scale,size] of [["far",.5,26],["near",1,46]]){
      await page.evaluate(zoom=>{window.giftCapture=null;window.giftCaptureScale=zoom;},scale);
      await page.waitForFunction(()=>window.giftCapture);
      const observation=await page.evaluate(()=>window.giftCapture);
      assert(Math.abs(observation.size-size)<.01,"Unchanged outer glass diameter at "+name+" zoom");
      if(process.env.KILLEX_TEST_ARTIFACTS){
        for(const kind of ["arena","sprite"]){
          const bytes=Buffer.from(observation[kind].split(",")[1],"base64");
          writeFileSync(path.join(process.env.KILLEX_TEST_ARTIFACTS,"winter-arena-gift-"+name+"-"+kind+".png"),bytes);
        }
      }
      observations.push(observation.painting);
    }
    await page.evaluate(()=>{window.giftCaptureScale=0;});
    for(const {width,height,paintedWidth,paintedHeight} of observations){
      assert(Math.abs(width*paintedHeight-height*paintedWidth)<.01,"The arena must retain the workshop gift's original proportions");
    }
    // The voluntary leave confirmation stays live while the arena continues underneath.
    await page.locator("#leaveButton").click();
    await page.locator("#leaveWinterGifts").waitFor({ state: "visible" });
    place(gift.x, gift.y);
    await page.waitForFunction(() => ["arenaWinterGifts", "leaveWinterGifts"].every(
      id => document.querySelector("#" + id + " b").textContent === "1"));
    assert.equal(await hud.locator("img").getAttribute("src"), "assets/events/winter-bustle/toy-3.webp");
    await page.locator("#leaveYes").click();
    const received = page.locator("#lifeEventCounts span").filter({ has: page.getByAltText("Подарок", { exact: true }) });
    await received.waitFor({ state: "visible" });
    assert.equal(await received.locator("b").textContent(), "1");
    await page.locator("#lifeLobby").click();

    // A fresh entry shows its own count even though the previous toy belongs to the workshop.
    await enter();
    await hud.waitFor({ state: "visible" });
    assert.equal(await hud.locator("b").textContent(), "0");
    assert.deepEqual(errors, []);
    console.log("PASS winter arena gift: inactive, sprite in glass, live pickup, confirmation, result and new entry.");
  } finally {
    await browser?.close();
    await app.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
