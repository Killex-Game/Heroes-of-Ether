"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const engines = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { createGameServer } = require("../../src/server/game-server");
const { sessionCookie } = require("../../public/shared/platform-contract");
const { prepareProfile, prepareContext } = require("../helpers/browser-established-profile");

async function check(engine) {
  const profiles = new ProfileStore();
  const sender = profiles.open(), recipient = profiles.open();
  for (const user of [sender, recipient])
    prepareProfile(profiles, user).wallet = {coins: 10000, crystals: 1000, bucks: 1000};
  profiles.socialAction(sender.token, {action: "gift", giftId: "clover", targetId: recipient.profile.id,
    confirmed: true, requestId: randomUUID()});
  const game = createGameServer({profiles, autoTick: false, testBots: {enabled: false}});
  const browser = await engines[engine].launch(engine === "chromium" ? {channel: "chrome"} : {});
  try {
    game.httpServer.listen(0, "127.0.0.1");
    await once(game.httpServer, "listening");
    const url = "http://127.0.0.1:" + game.httpServer.address().port;
    const context = await browser.newContext({viewport: {width: 1366, height: 768}});
    await prepareContext(context);
    await context.addCookies([{name:sessionCookie, value:recipient.token, url}]);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(url, {waitUntil:"domcontentloaded", timeout:60000});
    await page.getByRole("button", {name:"Отправить в ответ", exact:true}).click({timeout:45000});
    const picker = page.locator("dialog[open]:has(.social-gift-grid)");
    await picker.locator(".social-gift-card").first().waitFor();
    await page.evaluate(() => window.KillexSocial.load(true));
    const unchanged = page.waitForResponse(r => new URL(r.url()).pathname === "/api/social");
    await page.evaluate(() => window.KillexSocial.load(true));
    const poll = await (await unchanged).json();
    assert.equal(poll.profileId, recipient.profile.id);
    assert.equal(poll.catalog, undefined);
    assert(poll.catalogVersion);
    assert((await picker.locator("h2").textContent()).includes(sender.profile.name));
    await picker.locator(".social-gift-card").filter({has:page.getByText("Череп",{exact:true})}).getByRole("button").click();
    await picker.locator(".social-gift-confirm").waitFor();
    assert.equal(await picker.locator("input[type=checkbox]").count(), 0);
    await picker.getByRole("button",{name:"Отмена"}).click();
    await picker.locator(".social-gift-card").filter({has:page.getByText("Клевер",{exact:true})}).getByRole("button").click();
    await picker.getByRole("checkbox", {name:"Подарить анонимно"}).waitFor();
    await picker.locator(".gift-message").fill("Спасибо за подарок!");
    await picker.getByRole("button",{name:"Подарить",exact:true}).click();
    await page.locator(".gift-sent-dialog[open]").getByRole("button",{name:"Отлично"}).click();
    const other = await browser.newContext(); await prepareContext(other);
    await other.addCookies([{name:sessionCookie,value:sender.token,url}]);
    const inbox = await other.newPage(); await inbox.goto(url);
    await inbox.locator(".gift-received-dialog[open]").getByText("Спасибо за подарок!",{exact:true}).waitFor();
    await inbox.reload();
    await inbox.locator(".gift-received-dialog[open]").getByText("Спасибо за подарок!",{exact:true}).waitFor();
    const ack = inbox.waitForResponse(res=>res.url().endsWith("/api/social/action") && res.request().postDataJSON()?.action==="gifts-seen");
    await inbox.getByRole("button",{name:"Спасибо!",exact:true}).click(); assert((await ack).ok());
    await other.close();
    await page.getByRole("button",{name:"Закрыть профиль игрока"}).click();
    await page.locator("#wardrobeSection").click();
    await page.locator("#skinsDialog").getByRole("button",{name:"Инвентарь", exact:true}).click();
    await page.getByRole("heading",{name:"Инвентарь",exact:true}).waitFor();
    assert.equal(await page.locator("#skinsDialog[open]").count(),0);
    assert.deepEqual(errors,[]);
    await context.close();
    console.log(engine + " passed gift reply, privacy and inventory navigation");
  } finally {
    await browser.close();
    await game.close();
  }
}
(async () => { for (const engine of ["chromium", "firefox", "webkit"]) await check(engine); })()
  .catch(error => { console.error(error);process.exitCode = 1; });
