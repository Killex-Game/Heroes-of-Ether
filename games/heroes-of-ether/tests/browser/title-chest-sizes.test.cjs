"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const engines = require("playwright");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { createGameServer } = require("../../src/server/game-server");
const titles = require("../../src/server/progression/title-chest-rewards");
const { receive } = require("../../src/server/progression/treasury-capacity");
const { sessionCookie } = require("../../public/shared/platform-contract");

async function paintedSize(card) {
  const img = card.locator(".title-chest-illustration img");
  await card.evaluate(element => element.scrollIntoView({block: "center", behavior: "instant"}));
  await img.page().waitForFunction(element => element.complete && element.naturalWidth > 0, await img.elementHandle());
  return img.evaluate(async element => {
    // Decode the selected file without srcset density correction for its native pixel count.
    const source = new Image();
    source.src = element.currentSrc;
    await source.decode();
    const canvas = document.createElement("canvas");
    canvas.width = source.naturalWidth;
    canvas.height = source.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(source, 0, 0);
    const {data} = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let left = canvas.width, top = canvas.height, right = 0, bottom = 0;
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        if (data[(y * canvas.width + x) * 4 + 3] < 32) continue;
        left = Math.min(left, x); right = Math.max(right, x + 1);
        top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
      }
    }
    const box = element.getBoundingClientRect(), slot = element.parentElement.getBoundingClientRect();
    const label = element.closest("article").querySelector("strong").getBoundingClientRect();
    const scale = box.width / canvas.width;
    return {
      width: (right - left) * scale, height: (bottom - top) * scale,
      source: canvas.width, required: box.width * devicePixelRatio,
      contained: box.left + left * scale >= slot.left - 1 && box.left + right * scale <= slot.right + 1 &&
        box.top + top * scale >= slot.top - 1 && box.top + bottom * scale <= Math.min(label.top, slot.bottom + 1),
    };
  });
}

async function main() {
  const now = Date.now(), profiles = new ProfileStore({persist: false});
  const auth = profiles.open(), profile = profiles.find(auth.token);
  profile.account = {...require("../../src/server/accounts/account-benefits").fresh(), premiumUntil: now + 86400000};
  profile.personal = {...profile.personal, introPending: false, guidePending: false};
  profile.loginReward = {date: require("../../src/server/accounts/account-benefits").loginRewardDay(now), day: 1};
  profile.greatness = titles.TITLES.at(-1).threshold;
  titles.awardTitles(profile, now);
  profile.honors.notified = titles.TITLES.length;
  for (const title of titles.TITLES) receive(profile, title.id, now);
  const app = createGameServer({profiles, autoTick: false});
  let browser;
  try {
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    const engine = process.argv[2] || "chromium";
    browser = await engines[engine].launch({headless: true, ...(engine === "chromium" ? {channel: "chrome"} : {})});
    for (const [width, height, dpr] of [[1440, 960, 1], [768, 1024, 2], [390, 844, 3], [844, 390, 4]]) {
      const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: dpr});
      try {
        await context.addCookies([{name: sessionCookie, value: auth.token, url}]);
        const page = await context.newPage(), errors = [];
        page.on("pageerror", err => errors.push(err.message));
        await page.goto(url, {waitUntil: "domcontentloaded", timeout: 60000});
        await page.waitForFunction(() => !document.getElementById("playButton").disabled);
        await page.locator("#shopSection").waitFor({state:"visible"});
        await page.evaluate(() => document.dispatchEvent(new CustomEvent("killex:open-chests", {detail: {category: "treasury"}})));
        const dialog = page.locator("#boosterDialog");
        await dialog.waitFor({state: "visible"});
        const cards = dialog.locator(".title-treasury-chest");
        await cards.last().waitFor({state:"attached"});
        assert.equal(await cards.count(), titles.TITLES.length);
        const sizes = [];
        for (const title of titles.TITLES) {
          const card = dialog.locator('.title-treasury-chest[data-chest-id="' + title.id + '"]');
          const size = await paintedSize(card);
          assert(size.contained, "Cropped art: " + title.id);
          assert(size.source + 1 >= size.required, "Upsampled art: " + title.id + " " + JSON.stringify(size));
          const prev = sizes.at(-1);
          if (prev) assert(size.width * size.height > prev.width * prev.height && size.height > prev.height, title.id);
          sizes.push(size);
        }
        const hero = sizes.at(-1);
        assert(hero.width > Math.max(...sizes.slice(0,-1).map(s => s.width)) * 1.1);
        assert.deepEqual(errors, []);
        if (process.env.TITLE_CHEST_PREVIEW && width === 1440) {
          const notices = page.locator("#achievementNotice[open] button", {hasText: "Отлично"});
          for (let count = 0; count < 30 && await notices.isVisible(); count++) await notices.click();
          await cards.last().evaluate(card => card.scrollIntoView({block: "end", behavior: "instant"}));
          assert(await dialog.evaluate(el => el.matches(":modal") &&
            el.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2))));
          await dialog.screenshot({path: process.env.TITLE_CHEST_PREVIEW});
        }
        console.log(engine, width, height, dpr, sizes.map(s => Math.round(s.width) + "x" + Math.round(s.height) + "@" + s.source).join(" "));
      } finally { await context.close(); }
    }
  } finally { await browser?.close(); await app.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
