"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { once } = require("node:events");
const { chromium } = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const fixture = require("../helpers/black-friday-fixture")();
const { createGameServer } = require("../../src/server/game-server");
const { xpForLevel } = require("../../src/server/progression/experience-progression");
const { loginRewardDay } = require("../../src/server/accounts/account-benefits");

async function rankingGeometry(dialog) {
  return dialog.evaluate((root) => {
    const rect = (node) => {
      const { x, y, width, height, right, bottom } = node.getBoundingClientRect();
      return { x, y, width, height, right, bottom };
    };
    const textRect = (node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return rect(range);
    };
    const contained = (child, host) =>
      child.x >= host.x - 1 &&
      child.y >= host.y - 1 &&
      child.right <= host.right + 1 &&
      child.bottom <= host.bottom + 1;
    const selector = (s) => root.querySelector(s);
    const table = selector(".ranking-table"),
      footer = selector(".ranking-footer"),
      pager = selector(".clan-pager");
    const mine = selector(".clan-my-rank"),
      prizes = selector(".event-ranking-prizes,.daily-ranking-prizes");
    const columns = selector(".ranking-columns");
    const rows = [...table.querySelectorAll(".leaderboard-row")];
    const actionOverflow = rows.flatMap((row) => {
      const button = row.querySelector(".clan-join");
      if (!button) return [];
      return contained(rect(button), rect(row)) && contained(textRect(button), rect(button))
        ? []
        : [row.dataset.place];
    });
    const badTab = [...root.querySelectorAll(".tops-nav > button")]
      .filter((n) => !contained(textRect(n), rect(n)))
      .map((n) => n.textContent);
    const clippedPrizes = prizes
      ? [...prizes.children]
          .filter((card) => [...card.children].some((child) => !contained(rect(child), rect(card))))
          .map((card) => card.firstElementChild.textContent)
      : [];
    const header = [...columns.children].map((node) => textRect(node));
    const firstRow = rows[0] && rect(rows[0]);
    return {
      actionOverflow,
      badTab,
      clippedPrizes,
      table: rect(table),
      rows: rows.length,
      firstRow,
      columnsOverlap: columns.offsetHeight && header[1].x - header[0].right < 3,
      personalOverlapsPager:
        !!mine &&
        !(
          rect(mine).y >= rect(pager).bottom - 1 ||
          rect(mine).bottom <= rect(pager).y + 1 ||
          rect(mine).right <= rect(pager).x - 1 ||
          rect(mine).x >= rect(pager).right + 1
        ),
      footerVisible: contained(rect(footer), rect(root)) && contained(rect(pager), rect(root)),
      scrollable: table.scrollHeight > table.clientHeight + 1,
      tableVisible: rect(table).height >= Math.min(firstRow?.height || 30, 40),
      prizesVisible:
        !prizes || (rect(prizes).height >= 30 && rect(prizes).bottom <= rect(footer).y + 1),
    };
  });
}

async function main() {
  const player = fixture.p();
  player.name = "Проверка";
  player.personal = {
    nameSet: true,
    introPending: false,
    guidePending: false,
    gender: "male",
    vkUrl: "",
  };
  player.level = 16;
  player.progress.xp = xpForLevel(16);
  player.loginReward = { date: loginRewardDay(fixture.now()), day: 1 };
  player.wallet.coins = 100000;
  player.quickSlots = ["freeze", "hook", "candy", "rocket"];
  Object.assign(player.inventory, {
    freeze: 2242,
    hook: 10,
    candy: 222,
    rocket: 15,
    meat: 4,
    shield: 30,
  });
  const app = createGameServer({
    profiles: fixture.store,
    events: fixture.manager,
    wallNow: fixture.now,
    autoTick: false,
    testBots: { enabled: false },
  });
  let browser;
  const out = process.env.KILLEX_TEST_ARTIFACTS,
    violations = [];
  try {
    if (out) await fs.mkdir(out, { recursive: true });
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    browser = await chromium.launch({ channel: "chrome" });
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    for (const [w, h] of [
      [320, 568],
      [390, 844],
      [430, 932],
      [844, 320],
      [915, 412],
      [1366, 768],
    ]) {
      const mobile = w < 1000;
      const ctx = await browser.newContext({
        viewport: { width: w, height: h },
        isMobile: mobile,
        hasTouch: mobile,
      });
      try {
        await ctx.addCookies([{ name: "sferorumiya_session", value: fixture.user.token, url }]);
        const page = await ctx.newPage();
        await page.addLocatorHandler(page.locator("#releaseNotesDialog[open]"), (dlg) =>
          dlg.getByRole("button", { name: "Закрыть новости" }).click(),
        );
        await page.addLocatorHandler(page.locator("#achievementNotice[open]"), (dlg) =>
          dlg.getByRole("button", { name: "Отлично" }).click(),
        );
        await page.clock.setFixedTime(new Date(fixture.now()));
        page.setDefaultTimeout(25000);
        await page.route("**/api/clans?*", async (route) => {
          const res = await route.fetch(),
            data = await res.json(),
            params = new URL(route.request().url()).searchParams;
          const clanPage = Number(params.get("page") || 1),
            eventPage = Number(params.get("playerPage") || 1);
          const clanNames = ["Агарио Голодные игры", "Северное созвездие", "Герои Эфира"];
          Object.assign(data, {
            mine: null,
            applications: [],
            page: clanPage,
            pages: 14,
            playerPage: eventPage,
            playerPages: 14,
            playerTotal: 140,
            myRank: 110,
          });
          data.clans = Array.from({ length: 10 }, (_, i) => ({
            id: "clan-" + i,
            rank: 10 * (clanPage - 1) + i + 1,
            prefix: "АРТ",
            name: clanNames[i % 3],
            emblem: "lion",
            progress: { level: 5 },
            greatness: 3024341 - i,
            treasury: 548092,
            count: 10,
            capacity: 15,
            privacy: i % 2 ? "open" : "closed",
          }));
          const players = Array.from({ length: 10 }, (_, i) => ({
            ...data.profile,
            id: "layout-player-" + i,
            rank: 10 * (eventPage - 1) + i + 1,
            name: "Искатель приключений " + i,
            score: 8150 - i,
            greatness: 35102 - i,
            dailyScore: 411 - i,
          }));
          data.playerLeaders = players;
          data.eventRanking = {
            title: "Топ исполнителей",
            unit: "жетонов",
            endsAt: fixture.now() + 3600000,
            prizes: [
              { from: 1, to: 3, greatness: 30, bucks: 3, coins: 500, crystals: 10 },
              { from: 4, to: 10, greatness: 20, bucks: 2, coins: 200, crystals: 6 },
              { from: 11, to: 50, greatness: 10, bucks: 1, coins: 100, crystals: 2 },
              { from: 51, to: 100, coins: 50, crystals: 1 },
            ],
            ...data.eventRanking,
            rows: players,
            page: eventPage,
            pages: 14,
            mine: null,
          };
          await route.fulfill({ response: res, json: data });
        });
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
        await page.waitForFunction(
          () => !window.KillexBoot?.active && !document.querySelector("#playButton").disabled,
        );
        await page.evaluate((id) => {
          localStorage.setItem(
            KillexPlatform.storageKey(".releaseNotes.v1." + id),
            KillexRelease.id,
          );
          for (const d of document.querySelectorAll("dialog[open]")) d.close();
        }, player.id);
        const slotGeometry = await page.locator("#lobby .loadout-slot").evaluateAll((slots) =>
          slots.map((slot) => {
            const b = slot.getBoundingClientRect(),
              labels = [
                ...slot.querySelectorAll(".booster-slot-count,.booster-slot-key,.loadout-lock"),
              ].filter((el) => getComputedStyle(el).visibility === "visible");
            return {
              width: b.width,
              height: b.height,
              margin: Math.min(
                ...labels.flatMap((el) => {
                  const rect = el.getBoundingClientRect();
                  return [rect.x - b.x, b.right - rect.right, rect.y - b.y, b.bottom - rect.bottom];
                }),
              ),
            };
          }),
        );
        if (mobile && slotGeometry.some((s) => Math.abs(s.width - s.height) > 1 || s.margin < 2))
          violations.push({ w, h, slotGeometry });
        if (out)
          await page
            .locator("#lobby .lobby-loadout")
            .screenshot({ path: path.join(out, "slots-" + w + ".png") });
        await page.locator("#rankingsButton").click();
        const dialog = page.locator("#topsDialog");
        for (const section of ["clans", "event", "daily"]) {
          if (section === "daily") {
            await dialog.getByRole("button", { name: "Топ игроков", exact: true }).click();
            await dialog.getByRole("button", { name: "Киллы за день", exact: true }).click();
            await dialog.locator(".daily-ranking-board .ranking-players-table").waitFor();
          } else {
            await dialog
              .getByRole("button", {
                name: section === "clans" ? "Топ кланов" : "Топ исполнителей",
                exact: true,
              })
              .click();
            await dialog
              .locator(
                section === "clans"
                  ? ".ranking-clans-table"
                  : ".event-ranking-board .ranking-players-table",
              )
              .waitFor();
          }
          await dialog.locator(".leaderboard-row").last().waitFor();
          const geometry = await rankingGeometry(dialog);
          if (
            geometry.actionOverflow.length ||
            geometry.badTab.length ||
            geometry.clippedPrizes.length ||
            geometry.columnsOverlap ||
            geometry.personalOverlapsPager ||
            !geometry.footerVisible ||
            !geometry.tableVisible ||
            !geometry.prizesVisible ||
            geometry.rows !== 10
          )
            violations.push({ w, h, section, ...geometry });
          if (out) await dialog.screenshot({ path: path.join(out, section + "-" + w + ".png") });
          if (section === "clans") {
            const lastJoin = dialog.locator(".clan-ranking-row .clan-join").last();
            await lastJoin.click();
            const confirm = page.locator(".clan-join-dialog[open]");
            await confirm.getByRole("button", { name: "Отмена" }).click();
          }
          if (section !== "clans") {
            const prizes = dialog.locator(".daily-ranking-prizes,.event-ranking-prizes");
            const lastPrize = prizes.locator(":scope > :last-child");
            await lastPrize.scrollIntoViewIfNeeded();
            const inner = await lastPrize.boundingBox(),
              outer = await prizes.boundingBox();
            assert.ok(
              inner.y >= outer.y - 1 && inner.y + inner.height <= outer.y + outer.height + 1,
              "last reward readable",
            );
          }
          if (section === "event") {
            const next = dialog.getByRole("button", { name: "Следующая страница исполнителей" });
            await next.click();
            await dialog.getByText("2 / 14", { exact: true }).waitFor();
            await dialog.locator('.leaderboard-row[data-place="11"]').first().waitFor();
          }
        }
      } finally {
        await ctx.close();
      }
    }
    if (violations.length) console.error(JSON.stringify(violations, null, 2));
    assert.equal(violations.length, 0, "Clipped controls or overlapping ranking rows");
    console.log("Six viewports passed for populated clan, event and daily rankings, paging and lobby slots.");
  } finally {
    await browser?.close();
    await app.close();
  }
}
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
