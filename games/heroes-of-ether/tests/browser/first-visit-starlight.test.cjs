"use strict";
const assert = require("node:assert/strict");
const {once} = require("node:events");
const {chromium, firefox, webkit} = require("playwright");
const {createGameServer} = require("../../src/server/game-server");
const {prepareContext} = require("../helpers/browser-established-profile");
const {ProfileStore} = require("../../src/server/profiles/profile-store");

(async () => {
  const engine = process.argv[2] || "chromium";
  const browser = await ({chromium, firefox, webkit})[engine].launch(engine === "chromium" ? {channel:"chrome"} : {});
  const game = createGameServer({profiles:new ProfileStore(), autoTick:false, testBots:{enabled:false}});
  try {
    game.httpServer.listen(0, "127.0.0.1");
    await once(game.httpServer, "listening");
    const url = "http://127.0.0.1:" + game.httpServer.address().port;
    const mobile = engine === "webkit";
    const context = await browser.newContext({
      viewport: mobile ? {width:390,height:780} : {width:1366,height:768},
      isMobile:mobile, hasTouch:mobile,
    });
    await prepareContext(context);
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(90000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(url);
    const intro = page.locator("#personalDialog[open][data-cosmos]");
    await intro.waitFor({timeout:45000});
    const field = intro.locator("#profileNickname");
    assert.equal(await field.inputValue(), "");
    await page.keyboard.press("Escape");
    assert(await intro.isVisible());
    assert.equal(await field.evaluate(el => el.validity.valueMissing), true);
    await page.waitForFunction(() => document.querySelector(".welcome-typed")?.textContent.endsWith("героя!"));
    const words = await intro.locator(".welcome-typed").textContent();
    assert.match(words, /твой путь лежит в мир Эфира/);
    assert.equal(await intro.locator(".welcome-transcript").textContent(), words);
    assert.equal(await intro.locator("canvas").count(), 2);
    const sample = () => intro.locator("canvas").evaluateAll(nodes => nodes.map(c => c.toDataURL()));
    const [fixedBefore, animatedBefore] = await sample();
    await page.waitForTimeout(400);
    const [fixedAfter, animatedAfter] = await sample();
    assert.equal(fixedAfter, fixedBefore);
    assert.notEqual(animatedAfter, animatedBefore);

    const name = "Эфир" + Math.random().toString(36).slice(2, 8);
    await field.fill(name);
    // A failed save must keep the draft and the mandatory dialog for a retry.
    const save = intro.getByRole("button", {name:"Войти в мир Эфира"});
    assert(await save.isDisabled());
    const draft = await field.inputValue();
    const checklist = intro.locator('.entry-checklist button');
    const viewer = page.locator('dialog.entry-document[open]');
    await checklist.first().click();
    await viewer.getByRole('button',{name:'Закрыть'}).click();
    assert.equal(await checklist.first().getAttribute('aria-pressed'),'false');
    for (const [index,check] of [[0,true],[1,true],[0,false],[0,true]]) {
      await checklist.nth(index).click();
      await viewer.getByRole('checkbox').setChecked(check);
      await viewer.getByRole('button',{name:'Готово'}).click();
      assert.equal(await checklist.nth(index).getAttribute('aria-pressed'),String(check));
      assert.equal(await save.isEnabled(), (await intro.locator('[aria-pressed=true]').count())===2);
    }
    assert.equal(await field.inputValue(),draft);
    await page.route("**/api/profile/personal", route =>
      route.fulfill({status:409, contentType:"application/json", body:JSON.stringify({error:"Ник уже занят."})}), {times:1});
    await save.click();
    await page.locator(".system-message-toast.is-visible").filter({hasText:"Ник уже занят."}).waitFor();
    assert.equal(await field.inputValue(), name);
    await save.click();
    await intro.waitFor({state:"detached"});
    const profile = await page.evaluate(async () => {
      const data = await (await fetch("/api/profile")).json();
      return data.profile || data;
    });
    assert.equal(profile.name, name);
    assert.equal(profile.personal.introPending, false);
    assert.equal(profile.personal.guidePending, true);
    // The full interactive tour has its own browser scenario; resume here as a returning hero.
    assert.ok((await page.request.post(url + "/api/profile/lobby-guide/finish", {
      data: {requestId: require("node:crypto").randomUUID()}
    })).ok());
    // Preview links must behave just like a regular visit in the public game.
    await page.goto(url + "/?preview=stars");
    await page.waitForFunction(() => !window.KillexBoot?.active && !document.getElementById("playButton")?.disabled);
    assert.equal(await page.locator("[data-cosmos], #welcomeReplay").count(), 0);
    await page.locator(".daily-login-done").click();
    await page.locator(".daily-login-dialog[open]").waitFor({state:"detached"});
    await page.locator("#editProfile").click();
    const editor = page.locator("#personalDialog[open]");
    await editor.getByRole("heading", {name:"Личные данные"}).waitFor();
    assert.equal(await editor.locator("#profileNickname").inputValue(), name);
    assert.equal(await editor.locator(".welcome-cosmos").count(), 0);
    assert.deepEqual(errors, []);
    console.log(engine, "passed first visit, stars, validation, retry, persistence, returning player and ordinary editor");
    await context.close();
  } finally {
    await browser.close();
    await game.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
