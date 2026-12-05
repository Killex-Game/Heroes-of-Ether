"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { chromium, firefox, webkit } = require("playwright");
const { createGameServer } = require("../../src/server/game-server");
const { prepareContext, prepareProfile } = require("../helpers/browser-established-profile");

async function checkActions(dialog, selector) {
  const actions = dialog.locator(selector);
  await actions.locator("button:visible").first().waitFor();
  const offset = await actions.evaluate(row => {
    const buttons = [...row.querySelectorAll("button")].filter(button => button.getClientRects().length);
    const bounds = row.closest("dialog").getBoundingClientRect();
    const rects = buttons.map(button => button.getBoundingClientRect());
    const left = Math.min(...rects.map(rect => rect.left));
    const right = Math.max(...rects.map(rect => rect.right));
    return Math.abs((left + right - bounds.left - bounds.right) / 2);
  });
  assert.ok(offset <= 2, selector + " offset " + offset + " px");
}

async function visit(browser, url, token, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  try {
    await prepareContext(context);
    await context.addCookies([{ name: "sferorumiya_session", value: token, url }]);
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => !window.KillexBoot?.active && !document.querySelector("#playButton").disabled);
    await page.locator("#wardrobeSection").click();
    const wardrobe = page.locator("#skinsDialog[open]");
    await checkActions(wardrobe, ".cosmetics-actions");
    await wardrobe.getByRole("button", { name: "Готово", exact: true }).click();
    await page.locator("#clanSection").click();
    await page.getByRole("button", { name: "Создать клан", exact: true }).click();
    await checkActions(page.locator("#clanDialog[open]"), ".clan-form-actions");
  } finally {
    await context.close();
  }
}

(async () => {
  const app = createGameServer({ testBots: { enabled: false } });
  try {
    const session = app.profiles.open();
    prepareProfile(app.profiles, session);
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    for (const engine of [chromium, firefox, webkit]) {
      const browser = await engine.launch(engine === chromium ? { channel: "chrome" } : {});
      try {
        for (const width of [1440, 390, 320]) await visit(browser, url, session.token, width);
        console.log(engine.name() + " centered wardrobe and clan actions at 1440, 390 and 320 px");
      } finally {
        await browser.close();
      }
    }
  } finally {
    await app.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
