"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { chromium, firefox, webkit } = require("playwright");
const { OwnerAccess } = require("../../src/server/admin/owner-access");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { createGameServer } = require("../../src/server/game-server");
const { createControlServer } = require("../../src/server/admin/control-server");

async function run(engine = chromium) {
  const profiles = new ProfileStore(), owner = profiles.open();
  const access = new OwnerAccess({ownerId:owner.profile.id});
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),"killex-metrics-ui-"));
  const game = createGameServer({ profiles, ownerAccess:access, autoTick:false, testBots:{enabled:false} });
  game.httpServer.listen(0, "127.0.0.1");
  await once(game.httpServer,"listening");
  let unavailable = false, delayed, started;
  const control = createControlServer({
    access, gameUrl:"http://127.0.0.1:"+game.httpServer.address().port, key:randomBytes(32),
    directory:path.join(directory,"control"), mediaDirectory:path.join(directory,"news-media"),
    publicDir:path.resolve(__dirname,"../../public"),
    historyQuery:async (endpoint, input) => {
      if (delayed) { started(); await delayed; }
      if (unavailable) throw Error("Collector offline");
      if (endpoint.endsWith("query_range")) return {
        resultType:"matrix",result:[{metric:{panel:input.query.includes("killex_actions_total") ? "chat" : "tick"},values:[[input.start+input.step,"10"],[input.end,"68.7"]]}],
      };
      const t = Math.floor(Date.now()/1000);
      return { resultType:"vector", result:[
        ...Object.entries({scraping:1,checked:t,game:1,sampleAt:t}).map(([panel,v])=>({metric:{panel},value:[t,v]})),
        {metric:{panel:"alarm",alertname:"KillexTickBudget"},value:[t,1]},
      ]};
    },
  });
  control.server.listen(0,"127.0.0.1");
  await once(control.server,"listening");
  const base = "http://127.0.0.1:" + control.server.address().port;
  let browser;
  try {
    assert.equal((await fetch(base+"/api/admin/metrics-history")).status,401);
    const password = randomBytes(24).toString("hex");
    const req = {method:"POST",socket:{remoteAddress:"127.0.0.1"},headers:{host:new URL(base).host,origin:base,"content-type":"application/json"}};
    await access.login({password,setupCode:access.bootstrapCode},req,{setHeader(){}},{id:owner.profile.id},true);
    access.session = null;
    browser = await engine.launch({...(engine===chromium?{channel:"chrome"}:{}),headless:true});
    const context = await browser.newContext({viewport:{width:1366,height:820}});
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    const login = await context.request.post(base+"/api/admin/auth/login", {
      headers:{origin:base},data:{login:"owner",password},
    });
    assert.ok(login.ok());
    await page.goto(base+"/admin.html#overview");
    await page.locator("#metricHistoryStatus").filter({hasText:"такты дольше 50 мс"}).waitFor();
    assert.equal(await page.locator("#metricHistoryGraphs article").count(),1);
    assert.equal(await page.locator("#metricHistoryGraphs summary").textContent(),"Без измерений (10)");
    const plot = page.locator("#metricHistoryGraphs svg path");
    assert.equal(((await plot.getAttribute("d")).match(/M/g)||[]).length,2,"gap not joined");
    await page.locator("#metricHistoryView").selectOption("joker");
    await page.locator("#metricHistoryGraphs h3").filter({hasText:"Сообщения чата"}).waitFor();
    await page.locator("#metricHistoryRange").selectOption("7d");
    await page.locator("#metricHistoryGraphs svg").waitFor();
    await page.setViewportSize({width:390,height:844});
    const section = page.locator("#metricHistory");
    assert.ok(await section.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(process.env.KILLEX_MONITORING_SCREENSHOT) await section.screenshot({path:process.env.KILLEX_MONITORING_SCREENSHOT});
    unavailable = true;
    await page.locator("#metricHistoryRange").selectOption("6h");
    await page.locator("#metricHistoryStatus").filter({hasText:"Нет связи"}).waitFor();
    assert.equal(await plot.count(),0);
    unavailable = false;
    let resume;
    delayed = new Promise(resolve => { resume=resolve; });
    const waiting = new Promise(resolve => { started=resolve; });
    const status = await (await context.request.get(base+"/api/admin/auth/status")).json();
    const read = context.request.get(base+"/api/admin/metrics-history?range=24h");
    await waiting;
    try {
      const logout = await context.request.post(base+"/api/admin/logout", {
        headers:{origin:base,"X-Owner-CSRF":status.csrf},data:{},
      });
      assert.ok(logout.ok());
    } finally { resume(); }
    assert.equal((await read).status(),401,"logout while waiting withholds the owner result");
    assert.deepEqual(errors,[]);
    console.log(engine.name()+": owner overview, periods, alarms, history gaps, phone width and collector outage passed.");
  } finally {
    await browser?.close();
    await control.close();
    await game.close();
    await fs.rm(directory,{recursive:true,force:true});
  }
}
run({chromium,firefox,webkit}[process.argv[2]]).catch(error=>{console.error(error);process.exitCode=1;});
