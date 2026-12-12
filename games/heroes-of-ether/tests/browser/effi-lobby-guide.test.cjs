"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const engines = require("playwright");

test("Эффи ведёт по настоящему лобби, сохраняет шаг и пропускает бонусы после памятки", { timeout: 420000 }, async t => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "effi-guide-"));
  const server = spawn(process.execPath, [require.resolve("../../operations/local/welcome-preview/serve.cjs"), data], {
    env:{...process.env, KILLEX_WELCOME_PORT:"0"}, stdio:["ignore","pipe","inherit"], windowsHide:true,
  });
  t.after(async () => {
    const stopped = once(server, "exit"); server.kill(); await stopped;
    fs.rmSync(data,{recursive:true,force:true});
  });
  const [output] = await once(server.stdout,"data");
  const url = "http://127.0.0.1:" + String(output).trim().split(" ").at(-1);
  const engine = process.env.KILLEX_GUIDE_ENGINE || "chromium";
  const browser = await engines[engine].launch(engine === "chromium" ? {channel:"chrome",headless:true} : {headless:true});
  t.after(() => browser.close());
  for (const viewport of [{width:1366,height:768},{width:844,height:390}]) {
    const context = await browser.newContext({viewport,hasTouch:viewport.width < 900});
    const page = await context.newPage(), errors = [];
    page.setDefaultTimeout(35000);
    page.setDefaultNavigationTimeout(60000);
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      window.cosmosAudioAttempts = [];
      HTMLMediaElement.prototype.play = function () {
        if (!this.muted && this.volume && document.querySelector('dialog[data-cosmos="true"]'))
          window.cosmosAudioAttempts.push(this.src);
        return play.call(this);
      };
    });
    const open = () => page.locator("dialog[open]").evaluateAll(els => els.map(el => el.id || el.className));
    const shot = async name => {
      if (process.env.KILLEX_GUIDE_QA_ART)
        await page.screenshot({path:path.join(process.env.KILLEX_GUIDE_QA_ART, viewport.width+"-"+name+".png")});
    };
    if (viewport.width === 1366) {
      await page.route("**/api/profile", async route => {
        if (await page.evaluate(() => !window.simulateProfileOutage)) return route.continue();
        await route.fulfill({status:503, contentType:"application/json",body:JSON.stringify({error:"Недоступно"})});
      });
      await page.addInitScript(() => {
        window.simulateProfileOutage = !sessionStorage.getItem("profile-outage-retried");
        document.addEventListener("click", e => {
          if (e.target.id === "gameLoadingRetry") {
            window.simulateProfileOutage = false;
            sessionStorage.setItem("profile-outage-retried","1");
          }
        }, true);
        const decode = HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode = function () {
          return this.src.includes("/skins/") ? Promise.reject(new Error("Portrait unavailable")) : decode.call(this);
        };
      });
      await page.goto(url, {waitUntil:"domcontentloaded"});
      await page.locator("#gameLoadingRetry").waitFor();
      await page.locator("#gameLoadingRetry").click();
    } else await page.goto(url, {waitUntil:"domcontentloaded"});
    const nickname = page.locator("#personalDialog[open] #profileNickname");
    await nickname.fill("Путник"+viewport.width);
    await nickname.click();
    assert.equal(await page.evaluate(() => window.KillexAudio.play("shield")), false);
    assert((await page.evaluate(() => window.cosmosAudioAttempts))
      .every(src => new URL(src).pathname === "/assets/world/lobby/music/ether-rebirth-title-v1.mp3"),
      "Only the introductory title track should play during naming");
    assert.deepEqual(await open(), ["personalDialog"]);
    const checklist = page.locator('.entry-checklist button');
    const viewer = page.locator('dialog.entry-document[open]');
    for(const index of [0,1]) {
      await checklist.nth(index).click();
      await viewer.getByRole('checkbox').check();
      await viewer.getByRole('button',{name:'Готово'}).click();
    }
    await page.locator("#personalDialog [type=submit]").click();
    const layer = page.locator(".effi-tour-layer:popover-open");
    const next = layer.getByRole("button",{name:"Дальше",exact:true});
    const at = n => page.locator('.effi-tour-layer:popover-open[data-step="'+n+'"]').waitFor();
    const first = page.locator("#openSelfProfile");
    await at(0); assert.deepEqual(await open(), []);
    const checkActionsRight = async wrapper => {
      const offset = await wrapper.evaluate(container => {
        const buttons = [...container.querySelectorAll("button")].filter(button => button.getClientRects().length);
        const last = buttons.at(-1).getBoundingClientRect();
        const right = container.getBoundingClientRect().right - parseFloat(getComputedStyle(container).paddingRight);
        return Math.abs(right - last.right);
      });
      assert.ok(offset <= 2, "guide actions offset " + offset);
    };
    await shot("profile");
    assert.equal(await layer.getByRole("button",{name:"Пропустить шаг"}).count(),0);
    await first.click();
    await at(1); assert.deepEqual(await open(), ["playerProfileDialog"]);
    await next.waitFor();
    await checkActionsRight(layer.locator(".effi-tour-actions"));
    await next.click();
    await page.reload();
    await at(2); assert.deepEqual(await open(), ["playerProfileDialog"]);
    await next.click();
    await at(3);
    await next.click();
    const steps = await page.evaluate(() => window.KillexGuideContent.steps);
    assert.equal(steps[steps.findIndex(s => s[0] === "#newsSection")+1][0], "#settingsArea");
    for (let i=4; i<steps.length; i++) {
      await at(i); assert.deepEqual(await open(), []);
      const rect = await layer.locator(".effi-tour-card").boundingBox();
      if (steps[i][0] === ".lobby-balances") {
        for (const size of (viewport.width === 1366 ? [viewport, {width:390,height:844}] : [viewport])) {
          await page.setViewportSize(size);
          const card = layer.locator(".effi-currency-card");
          await page.waitForFunction(() => {
            const el = document.querySelector(".effi-currency-card"), target = document.querySelector(".lobby-balances");
            if (!el || !target) return false;
            const b = el.getBoundingClientRect(), t = target.getBoundingClientRect();
            return Math.abs(b.width - Math.min(464, innerWidth - 16)) < 1 &&
              b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight &&
              (b.top >= t.bottom || b.bottom <= t.top || b.left >= t.right || b.right <= t.left);
          });
          assert.ok(await card.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth));
          await shot("currencies-"+size.width);
        }
        await page.setViewportSize(viewport);
      }
      assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x+rect.width <= viewport.width+1 && rect.y+rect.height <= viewport.height+1,"Эффи внутри экрана, шаг "+i+" "+JSON.stringify(rect));
      if (i !== steps.length-1) await next.click();
    }
    await page.locator("#playButton").click();
    const primer = page.locator("#effiArenaPrimer[open]");
    await primer.waitFor(); assert.deepEqual(await open(), ["effiArenaPrimer"]);
    assert.equal(await primer.locator("kbd").count(), 22);
    await primer.locator("img").evaluateAll(images => Promise.all(images.map(img => img.decode())));
    await checkActionsRight(primer.locator("footer"));
    await shot("primer");
    const play = viewport.width === 1366;
    await primer.getByRole("button", {name:play?"На арену":"Остаться в лобби",exact:true}).click();
    await primer.waitFor({state:"detached"});
    if (play) {
      await page.waitForFunction(() => document.body.dataset.screen === "arena");
      assert.equal(await page.locator(".daily-login-dialog[open], #promotionsDialog[open]").count(),0);
      await page.locator("#leaveButton").click();
      await page.locator("#leaveYes").click();
      await page.locator("#lifeLobby").click();
    }
    await page.waitForFunction(() => document.body.dataset.screen === "lobby" &&
      !window.KillexLobbyGuide.holding && !!document.querySelector("dialog[open]"));
    assert.ok(!(await (await page.request.get(url+"/api/profile")).json()).profile.personal.guidePending);
    await page.reload();
    await page.waitForFunction(() => !window.KillexBoot.active);
    assert.equal(await layer.count(),0);
    for (let i = 0; i < 6; i++) {
      await page.locator("dialog[open]").evaluateAll(dialogs => dialogs.forEach(d => d.close()));
      await page.waitForTimeout(60);
    }
    const help = page.getByRole("button", {name:"Повторить обучение с Эффи"});
    const hr = await help.boundingBox(), gear = await page.locator("#settingsButton").boundingBox();
    assert.ok(hr && gear && hr.width >= 24 && hr.height >= 24 && hr.x + hr.width <= gear.x && gear.x - hr.x - hr.width < 16, JSON.stringify({hr,gear}));
    await help.click();
    const confirmation = page.getByRole("dialog", {name:"Пройти обучение с Эффи заново?"});
    await confirmation.waitFor();
    assert.equal(await layer.count(), 0);
    await confirmation.getByRole("button",{name:"Отмена"}).click();
    await confirmation.waitFor({state:"detached"});
    await help.click();
    await confirmation.waitFor();
    if (await page.evaluate(() => Boolean(document.fullscreenElement))) {
      // The first physical Escape leaves fullscreen. Wait for the game to process fullscreenchange.
      const exited = page.evaluate(() => new Promise(resolve =>
        document.addEventListener("fullscreenchange", () => setTimeout(resolve, 200), { once: true })));
      await page.keyboard.press("Escape");
      await exited;
    }
    await page.keyboard.press("Escape");
    await confirmation.waitFor({state:"detached"});
    assert.equal(await layer.count(), 0);
    await help.click();
    await confirmation.getByRole("button",{name:"Пройти заново"}).click();
    await at(0);
    await first.click();
    await at(1);
    await page.reload();
    await at(1);
    assert.ok(!(await (await page.request.get(url+"/api/profile")).json()).profile.personal.guidePending);
    await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes(".effiTour.")).forEach(key => localStorage.removeItem(key)));
    await page.goto(url+"/?preview=stars");
    await page.locator("#welcomeReplay input").fill("Герой");
    await page.locator("#welcomeReplay input").click();
    assert.equal(await page.evaluate(() => window.KillexAudio.play("shield")), false);
    assert((await page.evaluate(() => window.cosmosAudioAttempts))
      .every(src => new URL(src).pathname === "/assets/world/lobby/music/ether-rebirth-title-v1.mp3"),
      "Only the introductory title track should play during naming");
    await page.locator("#welcomeReplay[open] [type=submit]").click();
    await at(0);
    assert.deepEqual(errors,[]);
    await context.close();
  }
});
