"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { chromium } = require("playwright");
const { Arena } = require("../../src/server/arena/arena-simulation");
const { OwnerAccess } = require("../../src/server/admin/owner-access");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { createGameServer } = require("../../src/server/game-server");

async function main() {
  const profiles = new ProfileStore(), account = profiles.open(), guest = profiles.open();
  const access = new OwnerAccess({ ownerId: account.profile.id });
  const app = createGameServer({ profiles, ownerAccess: access, autoTick: false,
    arena: new Arena({etherCount: 0}), testBots: {enabled: false} });
  app.httpServer.listen(0, "127.0.0.1");
  await once(app.httpServer, "listening");
  const url = "http://127.0.0.1:" + app.httpServer.address().port;
  let browser;
  try {
    browser = await chromium.launch({channel: "chrome", headless: true});
    const context = await browser.newContext({viewport: {width: 1280, height: 820}});
    await context.addCookies([{name: "sferorumiya_session", value: account.token, url}]);
    const page = await context.newPage(), errors = [];
    page.setDefaultTimeout(7000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url + "/admin.html#studio");
    await page.locator("#password").fill("Studio browser fixture password");
    await page.locator("#setupCode").fill(access.bootstrapCode);
    await page.locator("#loginForm button[type=submit]").click();
    await page.locator("#studioPlayers input[type=search]").fill(guest.profile.id);
    await page.getByRole("button", {name:"Найти",exact:true}).click();
    await page.locator('#studioPlayers button[data-player="' + guest.profile.id + '"]').click();
    await page.getByRole("button", {name:"Профиль и достижения"}).waitFor();
    await page.locator("[data-studio=catalog]").click();
    await page.getByRole("heading", {name:"Каталог игры"}).waitFor();
    await page.locator("[data-studio=mechanics]").click();
    await page.getByRole("button", {name:"Сохранить механики"}).waitFor();
    await page.locator("[data-studio=rooms]").click();
    const reserve = page.getByLabel("Дополнительных мест в лобби");
    await reserve.fill("45");
    await page.getByLabel("Причина правки", {exact: true}).fill("Проверка сообщения о перезапуске");
    await page.locator("#studioRooms button[type=submit]").click();
    const banner = page.locator("#studioRestartNotice");
    await banner.waitFor();
    assert.match(await banner.innerText(), /Требуется перезапуск игры/);
    assert.match(await banner.innerText(), /30 → 45/);
    await page.reload();
    await page.locator("#studioRestartOpen").click();
    await reserve.waitFor();
    assert.equal(await reserve.inputValue(), "45");
    await page.getByLabel("Причина правки", {exact: true}).fill("Отмена отложенного изменения");
    await page.getByRole("button", {name:"Вернуть настройки сервера"}).click();
    await banner.waitFor({state:"hidden"});
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.locator("#studioRooms").evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    await page.locator("#logout").click();
    await page.locator("#workspace").waitFor({state:"hidden"});
    assert.equal(await page.locator("#studioRestartText").textContent(), "");
    assert.deepEqual(errors, []);
    console.log("Owner studio: login, player search, catalog, rules, persistent restart notice, reset, 390px and logout passed.");
  } finally { await browser?.close(); await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
