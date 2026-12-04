"use strict";
const assert = require("node:assert/strict");
const {once} = require("node:events");
const {randomUUID} = require("node:crypto");
const {chromium} = require("playwright");
const {createGameServer} = require("../../src/server/game-server");
const {ProfileStore} = require("../../src/server/profiles/profile-store");
const {sessionCookie} = require("../../public/shared/platform-contract");
const {prepareProfile, prepareContext, clearInitialDialogs} = require("../helpers/browser-established-profile");

// Observe real badge paint calls without changing receipt, decode or animation timing.
function watchBadges() {
  const renderer = KillexEffects.Renderer.prototype;
  const paint = CanvasRenderingContext2D.prototype;
  const catalog = renderer.setCatalog, badge = renderer.badge, load = renderer.loadIcon;
  const stamp = paint.drawImage, text = paint.fillText;
  const sample = window.effectSample = {starts:[], fallback:0, artwork:0, fresh:0, frames:0, candyLoads:0};
  let painting = false, previous;
  renderer.setCatalog = function(items, ...rest) {
    const result = catalog.call(this, items, ...rest);
    sample.starts.push({catalog:items.length, images:this.images.size});
    return result;
  };
  renderer.loadIcon = function(url) {
    if (painting && !this.images.has(url)) sample.candyLoads++;
    return load.call(this,url);
  };
  renderer.badge = function(id, ...args) {
    painting = id === "candy";
    try {
      const tile = badge.call(this, id, ...args);
      if (painting) {
        sample.frames++;
        if (previous !== tile) sample.fresh++;
        previous = tile;
      }
      return tile;
    } finally { painting = false; }
  };
  paint.fillText = function(...args) {
    if (painting) sample.fallback++;
    return text.apply(this, args);
  };
  paint.drawImage = function(...args) {
    if (painting) sample.artwork++;
    return stamp.apply(this, args);
  };
}

async function visit(browser, app, url, eventId, shortcut, clock) {
  clock.align();
  app.events.apply("test","start",{eventId, revision:app.events.data.revision, requestId:randomUUID()});
  clock.resume();
  const context = await browser.newContext();
  let releaseArt;
  const artAvailable = new Promise(resolve => { releaseArt=resolve; });
  try {
    const auth = app.profiles.open(), hero = prepareProfile(app.profiles,auth);
    hero.inventory.candy = 5;
    hero.quickSlots[0] = "candy";
    await prepareContext(context);
    await context.addCookies([{name:sessionCookie, value:auth.token, url}]);
    const page = await context.newPage(), net = await context.newCDPSession(page);
    // Keep this one real image in flight until the first frame uses its fallback.
    await page.route("**/assets/boosters/candy/icon.png*", async route => {
      await artAvailable;
      await route.continue();
    });
    await net.send("Network.enable");
    await net.send("Network.setCacheDisabled",{cacheDisabled:true});
    const resources = [];
    net.on("Network.requestWillBeSent", event => {
      const stack = event.initiator.stack?.callFrames || [];
      if (stack.some(row => row.functionName === "loadIcon" && row.url.includes("booster-effect-renderer.js")))
        resources.push(event.request.url);
    });
    await page.goto(url,{waitUntil:"domcontentloaded"});
    await page.waitForFunction(() => !window.KillexBoot?.active && !document.getElementById("playButton").disabled);
    await clearInitialDialogs(page);
    await page.locator(shortcut).click();
    const frame = page.frameLocator(".joker-event-layer iframe");
    await frame.locator("#play:enabled").waitFor();
    await frame.locator("body").evaluate(watchBadges);
    await frame.locator("#play").click();
    await frame.locator("#arena:not([hidden])").waitFor();
    const eventFrame = page.frames().find(item => new URL(item.url()).pathname === "/joker.html");
    await eventFrame.waitForFunction(() => window.effectSample.starts.length > 0);
    const opening = resources.length;
    clock.fight();
    await frame.locator("#fightCountdown:not([hidden])").waitFor();
    await frame.locator("#weapons button").first().click();
    await eventFrame.waitForFunction(() => window.effectSample.fallback);
    releaseArt();
    await eventFrame.waitForFunction(() => window.effectSample.artwork && window.effectSample.frames >= 6);
    assert.equal(app.profiles.find(auth.token).inventory.candy,4);
    const sample = await eventFrame.evaluate(() => window.effectSample);
    console.log(JSON.stringify({eventId,...sample,openingRequests:opening,firstAndRepeatRequests:resources.length-opening}));
    return {sample,opening,display:resources.length-opening};
  } finally {
    releaseArt();
    await context.close();
    app.events.apply("test","stop",{runId:app.events.active().id,revision:app.events.data.revision, requestId:randomUUID()});
  }
}

(async () => {
  let base = 0, date = Math.floor(Date.now()/60000)*60000;
  const now = () => date + (base ? Date.now()-base : 0);
  const clock = {
    align() { date = Math.ceil(now()/60000)*60000; base=0; },
    resume() { base = Date.now(); },
    fight() { date += 60500; },
  };
  const profiles = new ProfileStore({persist:false,now});
  const app = createGameServer({profiles,testBots:{enabled:false},wallNow:now});
  let browser;
  try {
    app.httpServer.listen(0,"127.0.0.1"); await once(app.httpServer,"listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    browser = await chromium.launch({channel:"chrome",headless:true});
    const results = [];
    for (const [id,shortcut] of [["joker-and-magician","#jokerShortcut"],["winter-bustle","#winterShortcut"]])
      results.push(await visit(browser,app,url,id,shortcut,clock));
    for (const {sample,opening,display} of results) {
      assert(sample.starts[0].catalog > 40);
      assert.equal(sample.starts[0].images,0);
      assert.equal(opening,0);
      assert(display <= 1);
      assert.deepEqual([sample.candyLoads,sample.fallback,sample.artwork,sample.fresh],[1,1,1,2]);
    }
  } finally { await browser?.close(); await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
