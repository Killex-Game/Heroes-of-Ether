"use strict";
const assert = require("node:assert/strict");
const {once} = require("node:events");
const {randomUUID} = require("node:crypto");
const {chromium, webkit} = require("playwright");
const {ProfileStore} = require("../../src/server/profiles/profile-store");
const {createGameServer} = require("../../src/server/game-server");
const {sessionCookie} = require("../../public/shared/platform-contract");
const {prepareProfile, prepareContext, clearInitialDialogs} = require("../helpers/browser-established-profile");
const {xpForLevel} = require("../../src/server/progression/experience-progression");

async function run(engine, width) {
  const profiles = new ProfileStore({persist:false}), user = profiles.open();
  const player = prepareProfile(profiles, user);
  const attained = width === 1440 ? 15000 : 2;
  const formattedLevel = attained.toLocaleString("ru-RU");
  const heading = "Уровень " + formattedLevel + " достигнут!";
  player.level = attained - 1;
  player.roulette.levelGrantedThrough = Math.max(6007, player.level);
  player.progress.xp = xpForLevel(attained) - 1;
  player.skinId = "ether-cartographer";
  player.greatness = 5000;
  require("../../src/server/progression/title-chest-rewards").awardTitles(player, Date.now());
  player.honors.notified = player.honors.claimed;
  const app = createGameServer({profiles, autoTick:false, testBots:{enabled:false}});
  let browser;
  try {
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    browser = await engine.launch(engine === chromium ? {channel:"chrome"} : {});
    const ctx = await browser.newContext({viewport:{width,height:900}, reducedMotion:"reduce"});
    await prepareContext(ctx);
    await ctx.addCookies([{name:sessionCookie, value:user.token, url}]);
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    await page.goto(url);
    await page.waitForFunction(() => !document.getElementById("playButton").disabled);
    await clearInitialDialogs(page);
    await page.locator("#questsSection").click();
    const quests = page.locator("#questsDialog");
    const trigger = quests.locator(".quest-chest-trigger:visible").first();
    await trigger.hover();
    await trigger.focus();
    const tooltip = quests.locator(".quest-rewards:visible").first();
    await tooltip.waitFor();
    const tip = await tooltip.evaluate(n => ({
      width:n.clientWidth, overflow:n.scrollWidth > n.clientWidth + 1,
      height:n.clientHeight, pad:parseFloat(getComputedStyle(n).paddingTop),
      values:n.querySelector(".quest-reward-values").children.length,
    }));
    assert(tip.pad <= 6 && !tip.overflow && tip.values >= 3 && tip.height < 115, JSON.stringify(tip));
    if (process.env.LEVEL_PROOF_DIR) await tooltip.screenshot({
      path:require("node:path").join(process.env.LEVEL_PROOF_DIR, "quest-tooltip-" + width + ".png"),
    });
    await quests.getByRole("button", {name:"Закрыть задания"}).click();
    await page.locator("#profileMedal").click();
    const road = page.locator(".titles-catalog-dialog[open]");
    await road.waitFor();
    const stats = await road.locator(".title-road-rewards").evaluateAll(nodes => nodes.map(node => {
      const rewards = [...node.querySelectorAll(".title-road-prize")];
      const top = n => Math.round(n.getBoundingClientRect().top);
      return {overflow:node.scrollWidth > node.clientWidth + 1, widest:Math.max(...rewards.map(n => n.offsetWidth)),
        count:rewards.length, detail:node.querySelector(".title-road-contents")?.innerText,
        beside:Math.abs(top(node.lastElementChild) - top(rewards[0])) < 14};
    }));
    assert.equal(stats.length, 10);
    assert(stats.every(s => !s.overflow && s.widest < 155 && s.count >= 3 && s.detail.includes("%")));
    if (width > 1000) assert(stats.every(s => s.beside));
    if (process.env.LEVEL_PROOF_DIR) await road.locator('[data-title-id="experienced"] .title-road-card').screenshot({
      path:require("node:path").join(process.env.LEVEL_PROOF_DIR, "titles-" + width + ".png"),
    });

    const id = randomUUID();
    profiles.applyArenaProgress(randomUUID(), [
      {type:"lifeStarted", lifeId:id}, {type:"survivalMinute", mass:1000, minutes:1},
      {type:"lifeEnded", lifeId:id, durationSeconds:60, reason:"left"},
    ].map(e => ({profileId:player.id, ...e})), Date.now());
    const refresh = () => page.evaluate(async () => {
      const data = await (await fetch("/api/profile", {cache:"no-store"})).json();
      document.dispatchEvent(new CustomEvent("killex:profile", {detail:data.profile}));
    });
    await refresh();
    assert.equal(await page.locator("#levelEarnedDialog").isVisible(), false);
    await road.getByRole("button", {name:"Закрыть титулы"}).click();
    const notice = page.locator("#levelEarnedDialog");
    await notice.waitFor();
    assert.equal(await notice.getByRole("heading").innerText(), heading);
    const geometry = await notice.evaluate(dialog => {
      const box = dialog.getBoundingClientRect();
      const buttons = [...dialog.querySelectorAll(".title-earned-actions button")].map(node => node.getBoundingClientRect());
      return {
        width:Math.ceil(box.width), height:Math.ceil(box.height),
        overflow:dialog.scrollWidth > dialog.clientWidth,
        sameRow:Math.abs(buttons[0].top - buttons[1].top) < 1,
        centered:Math.abs((buttons[0].left + buttons[1].right) / 2 - (box.left + box.width / 2)) < 1,
      };
    });
    assert(geometry.width <= (attained >= 10000 ? 360 : 315) && geometry.height <= 180 && !geometry.overflow &&
      geometry.sameRow && geometry.centered, JSON.stringify(geometry));
    console.log(engine.name(), width, "level dialog", geometry.width, "×", geometry.height);
    assert.deepEqual(await notice.locator(".level-earned-rewards strong").allTextContents(), ["+10","+1","+1"]);
    if (process.env.LEVEL_PROOF_DIR) {
      await notice.evaluate(async node => {
        await document.fonts.ready;
        await Promise.all([...node.querySelectorAll("img")].map(img => img.decode()));
      });
      await notice.screenshot({
        path:require("node:path").join(process.env.LEVEL_PROOF_DIR, "level-dialog-compact-" + width + ".png"),
      });
    }
    await notice.getByRole("button", {name:"Поделиться"}).click();
    const share = page.locator("#levelShareDialog");
    await share.locator("img").evaluate(img => img.decode());
    assert.equal(await share.locator("img").evaluate(img => img.naturalWidth), 1024);
    assert((await share.locator("img").getAttribute("alt")).includes(formattedLevel));
    const digits = await page.evaluate(async () => {
      const calls = [], original = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (value, x, y, ...rest) {
        if (/^\d$/.test(value)) calls.push([value, x, y, this.font]);
        return original.call(this, value, x, y, ...rest);
      };
      try {
        await import("/ui/progression/level-share.js?v=20261206-portrait-frame");
        await window.KillexLevelBanner(15000, "ether-cartographer");
        return calls;
      } finally { CanvasRenderingContext2D.prototype.fillText = original; }
    });
    assert.equal(digits.map(([value]) => value).join(""), "15000");
    assert.equal(new Set(digits.map(d => d[2])).size, 1);
    assert.equal(new Set(digits.map(d => d[3])).size, 1);
    assert(Math.abs((digits[1][1]-digits[0][1]) - (digits[4][1]-digits[3][1])) < .01);
    const actions = share.locator(".title-earned-actions button");
    assert.deepEqual(await actions.allTextContents(), ["Поделиться", "Отлично"]);
    assert.equal(await share.locator("[download]").count(), 0);
    await share.getByRole("button", {name:"Поделиться"}).click();
    assert(await share.isVisible());
    await share.getByRole("button", {name:"Отлично"}).click();
    await share.waitFor({state:"detached"});
    assert(await notice.isVisible());
    await page.addInitScript(() => {
      document.addEventListener("killex:profile", () => {
        const gate = document.createElement("dialog");
        gate.open = true;
        gate.id = "testBootNoticeGate";
        document.body.append(gate);
      }, {capture:true, once:true});
    });
    await page.reload();
    const gate = page.locator("#testBootNoticeGate");
    await gate.waitFor({state:"attached"});
    await page.waitForFunction(() => !window.KillexBoot?.active);
    assert.equal(await notice.isVisible(), false);
    await gate.evaluate(node => { node.remove(); document.dispatchEvent(new Event("killex:boot-ready")); });
    await notice.waitFor();
    assert.equal(await notice.getByRole("heading").innerText(),heading);
    assert.deepEqual(await notice.locator(".level-earned-rewards strong").allTextContents(), ["+10","+1","+1"]);
    await notice.getByRole("button", {name:"Отлично"}).click();
    await refresh();
    await page.reload();
    await page.waitForFunction(() => !document.getElementById("playButton").disabled);
    assert.equal(await notice.isVisible(), false);
    await page.locator("#testBootNoticeGate").evaluate(node => node.remove());
    if (width === 390) {
      await page.setViewportSize({width:320,height:568});
      await page.evaluate(async () => {
        const {profile} = await (await fetch("/api/profile")).json();
        profile.level = 15000;
        profile.progress.lastLife.levelReward = {levels:1,attainedLevel:15000,coins:10,crystals:1,tickets:1,fridayTokens:5};
        window.KillexLevelNoticeUI.update(profile);
      });
      await notice.waitFor();
      const fits = await notice.evaluate(dialog => {
        const box = dialog.getBoundingClientRect();
        const heading = dialog.querySelector("h2");
        const text = document.createRange();
        text.selectNodeContents(heading);
        const close = dialog.querySelector(".booster-close").getBoundingClientRect();
        const boxes = [...dialog.querySelectorAll(".title-earned-prize, .title-earned-actions button")]
          .map(node => node.getBoundingClientRect());
        return box.left >= 0 && box.right <= innerWidth && dialog.clientWidth >= dialog.scrollWidth &&
          [...text.getClientRects()].every(line => line.left >= box.left && line.right <= close.left) &&
          boxes.every(item => item.left >= box.left && item.right <= box.right);
      });
      assert(fits, "Long level number, close button and seasonal prize fit at 320 px");
      assert.equal(await notice.locator(".level-earned-rewards strong").count(), 4);
    }
    console.log(engine.name(), width, "10 titles, queue, confirmed rewards, square PNG, digit metrics and dismissal passed");
  } finally {await browser?.close(); await app.close();}
}
(async () => { await run(chromium,1440); await run(webkit,390); })().catch(e=>{console.error(e);process.exitCode=1;});
