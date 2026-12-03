"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { mkdir, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const { createGameServer } = require("../../src/server/game-server");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { loginRewardDay } = require("../../src/server/accounts/account-benefits");
const catalog = require("../../public/shared/league-appearance");

const output = process.env.KILLEX_SCENE_EVIDENCE;
async function capture(page, name) {
  const png = await page.screenshot();
  if (output) await writeFile(path.join(output, name + ".png"), png);
  return png;
}

async function frozenStars(page, opacity, time = 1250) {
  await page.evaluate(
    ([opacity, time]) => {
      for (const animation of document.getAnimations()) {
        animation.pause();
        animation.currentTime = time;
      }
      for (const layer of document.querySelectorAll(".league-sparkles"))
        layer.style.setProperty("opacity", opacity);
    },
    [opacity, time],
  );
}

async function measurePixels(reader, images) {
  return reader.evaluate(
    async (pngs) => {
      const rasters = await Promise.all(
        pngs.map(async (png) => {
          const bitmap = await createImageBitmap(
            await (await fetch("data:image/png;base64," + png)).blob(),
          );
          const canvas = document.createElement("canvas");
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(bitmap, 0, 0);
          bitmap.close();
          return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        }),
      );
      return rasters.slice(1).map((raster) => {
        let sum = 0,
          visiblePixels = 0,
          peak = 0;
        for (let i = 0; i < raster.length; i += 4) {
          const delta = Math.max(
            ...[0, 1, 2].map((c) => Math.abs(raster[i + c] - rasters[0][i + c])),
          );
          sum += delta;
          if (delta >= 20) visiblePixels++;
          peak = Math.max(delta, peak);
        }
        return { sum, visiblePixels, peak };
      });
    },
    images.map((png) => png.toString("base64")),
  );
}

async function checkArt(page, reader, url, width, kind) {
  await page.setViewportSize({ width, height: kind === "lobby" ? 800 : 180 });
  await page.goto(url);
  const animations = await page.evaluate(() => document.getAnimations().length);
  assert.equal(animations, 16);
  await frozenStars(page, "0");
  const blank = await page.screenshot();
  await frozenStars(page, "0.18");
  const before = await capture(page, kind + "-" + width + "-before");
  await frozenStars(page, "");
  const after = await capture(page, kind + "-" + width + "-after");
  const [old, current] = await measurePixels(reader, [blank, before, after]);
  assert.ok(
    current.sum > old.sum * 3 && current.visiblePixels > old.visiblePixels,
    JSON.stringify({ width, kind, old, current }),
  );
  await frozenStars(page, "", 2800);
  const [motion] = await measurePixels(reader, [after, await page.screenshot()]);
  assert.ok(motion.visiblePixels > 0, kind + " movement");
  await page.goto(url + "#still");
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(url);
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  return { width, kind, animations, old, current };
}

(async () => {
  const profiles = new ProfileStore({ unlockLeagueBackgrounds: true });
  const app = createGameServer({ profiles, autoTick: false, testBots: { enabled: false } });
  let browser;
  try {
    if (output) await mkdir(output, { recursive: true });
    const user = profiles.open(),
      p = profiles.find(user.token);
    p.name = "Хранитель лиги";
    p.personal = {
      nameSet: true,
      introPending: false,
      guidePending: false,
      gender: "male",
      vkUrl: "",
    };
    p.appearance.lobbyBackground = p.appearance.profileBackground = "bronze";
    p.loginReward = { date: loginRewardDay(Date.now()), day: 1 };
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    browser = await chromium.launch({ channel: "chrome" });
    const reader = await browser.newPage(),
      art = await browser.newPage();
    const results = [];
    for (const { id } of catalog.themes) {
      for (const kind of ["lobby", "profile"]) {
        await art.goto(new URL(catalog.source(id, kind), url).href);
        const style = await art
          .locator(".league-sparkles")
          .first()
          .evaluate((el) => getComputedStyle(el).opacity);
        assert.ok(Number(style) >= 0.8, id + " " + kind + " opacity " + style);
      }
    }
    for (const width of [1280, 390]) {
      const context = await browser.newContext({
        viewport: { width, height: 800 },
        hasTouch: width < 450,
      });
      try {
        await context.addCookies([{ name: "sferorumiya_session", value: user.token, url }]);
        const game = await context.newPage();
        await game.goto(url);
        await game.waitForSelector('#lobby[data-league-background="bronze"]');
        await game.waitForFunction(() => !window.KillexBoot?.active);
        const news = game.locator("#releaseNotesDialog[open]");
        await news.getByRole("button", { name: "Закрыть новости" }).click();
        for (const kind of ["lobby", "profile"]) {
          if (kind === "profile")
            await game.evaluate((id) => window.KillexPlayerProfile.open(id), p.id);
          const host = game.locator(kind === "lobby" ? "#lobby" : ".public-player-hero");
          await host.waitFor();
          await game.waitForFunction(
            (el) => getComputedStyle(el).backgroundImage.includes("bronze-"),
            await host.elementHandle(),
          );
          const src = new URL(catalog.source("bronze", kind), url).href;
          assert.ok(
            (await host.evaluate((el) => getComputedStyle(el).backgroundImage)).includes(src),
          );
          if (output) await capture(game, "game-" + kind + "-" + width);
          await game.emulateMedia({ reducedMotion: "reduce" });
          assert.ok(
            (await host.evaluate((el) => getComputedStyle(el).backgroundImage)).includes(
              src + "#still",
            ),
          );
          await game.emulateMedia({ reducedMotion: "no-preference" });
          results.push(await checkArt(art, reader, src, width, kind));
        }
      } finally {
        await context.close();
      }
    }
    console.log(JSON.stringify(results));
    if (output) await writeFile(path.join(output, "pixels.json"), JSON.stringify(results, null, 2));
  } finally {
    await browser?.close();
    await app.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
