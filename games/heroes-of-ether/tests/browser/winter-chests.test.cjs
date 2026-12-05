"use strict";
const assert = require("node:assert/strict");
const {once} = require("node:events");
const {randomUUID} = require("node:crypto");
const {createGameServer} = require("../../src/server/game-server");
const {ProfileStore} = require("../../src/server/profiles/profile-store");
const treasury = require("../../src/server/progression/treasury-capacity");
const clan = require("../../src/server/clans/clan-chest-rewards");
const winter = require("../../src/server/events/winter-bustle/workshop");
const rules = require("../../public/shared/winter-bustle");
const {prepareContext,prepareProfile,clearInitialDialogs} = require("../helpers/browser-established-profile");
const engines = require(process.env.KILLEX_PLAYWRIGHT || "playwright");

async function check(engine) {
  const store = new ProfileStore(), user = store.open(), p = prepareProfile(store,user);
  const at = store.now(), run = {id:randomUUID()};
  for (let i=0; i<6; i++) treasury.receive(p,clan.grant(p,"low",at).id,at);
  Object.assign(winter.enter(p,run).toys,rules.stages[1].requires);
  winter.upgrade(p,run,2,at);
  const app = createGameServer({profiles:store,autoTick:false,testBots:{enabled:false}});
  const browser = await engines[engine].launch({headless:true,...(engine==="chromium" && {channel:"chrome"})});
  try {
    app.httpServer.listen(0,"127.0.0.1"); await once(app.httpServer,"listening");
    const url = "http://127.0.0.1:"+app.httpServer.address().port;
    const context = await browser.newContext(), page = await context.newPage(), errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await prepareContext(context);
    await context.addCookies([{name:"sferorumiya_session",value:user.token,url}]);
    await page.goto(url,{waitUntil:"domcontentloaded",timeout:45000}); await page.locator("#playButton:enabled").waitFor();
    await clearInitialDialogs(page);
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent("killex:open-chests",{detail:{category:"treasury"}})));
    const dialog = page.locator("#boosterDialog"), waiting = dialog.locator(".treasury-waiting-row").filter({hasText:"Зимний сундук"});
    assert.equal(await waiting.count(),2);
    assert.match(await waiting.first().innerText(),/Сгорит/);
    const stored = dialog.locator(".clan-owned-chest").filter({hasText:"Зимний сундук"});
    await stored.getByRole("button",{name:"Открыть"}).click();
    await page.locator("#chestConfirmDialog").getByRole("button",{name:"Да",exact:true}).click();
    const rewards = page.locator("#chestRewardDialog");
    await rewards.waitFor({state:"visible"});
    assert.match(await rewards.innerText(),/Зимний сундук/);
    const ether = rewards.getByRole("img",{name:"Эфир",exact:true});
    const pages = rewards.locator(".collection-pages [aria-live]");
    await rewards.locator(".chest-reward-item[data-page-ready]").first().waitFor();
    while (!await ether.isVisible()) {
      const current = await pages.textContent();
      assert(await rewards.getByRole("button",{name:"Следующая страница"}).isEnabled(),await rewards.innerText());
      await rewards.getByRole("button",{name:"Следующая страница"}).click();
      await page.waitForFunction(old => document.querySelector("#chestRewardDialog .collection-pages [aria-live]").textContent !== old,current);
    }
    assert(await ether.isVisible());
    assert.doesNotMatch(await rewards.innerText(),/награда титула/);
    await rewards.getByRole("button",{name:"Отлично"}).click();
    await rewards.waitFor({state:"hidden"});
    assert.equal(store.find(user.token).wallet.bucks,1);
    assert.equal(await stored.count(),1);
    assert.equal(await waiting.count(),1);
    await waiting.getByRole("button",{name:"Получить"}).click();
    await page.getByRole("button",{name:"Получить сразу",exact:true}).click();
    await rewards.waitFor({state:"visible"});
    await rewards.getByRole("button",{name:"Отлично"}).click();
    await rewards.waitFor({state:"hidden"});
    assert.equal(store.find(user.token).wallet.bucks,2);
    assert.equal(await waiting.count(),0);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); await app.close(); }
}
(async()=>{
  for(const name of ["chromium","firefox","webkit"]) {
    await check(name); console.log(name,"winter treasury and overflow passed");
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
