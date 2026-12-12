"use strict";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const { chromium } = require(process.env.KILLEX_PLAYWRIGHT || "playwright");
const { createGameServer } = require("../../src/server/game-server");
const { awardTitles } = require("../../src/server/progression/title-chest-rewards");
const { loginRewardDay } = require("../../src/server/accounts/account-benefits");
const workshop = require("../../src/server/events/winter-bustle/workshop");
const { BOOSTERS } = require("../../src/server/boosters/booster-catalog");

async function resourceCopy(locator) {
  return locator.evaluate(element => {
    const copy = element.cloneNode(true);
    for (const img of copy.querySelectorAll("img")) img.replaceWith(img.alt);
    return copy.textContent;
  });
}
async function assertCenteredActions(dialog, selector) {
  const offset = await dialog.evaluate((host, selector) => {
    const buttons = [...host.querySelectorAll(selector)].map(button => button.getBoundingClientRect());
    const box = host.getBoundingClientRect();
    return (buttons[0].left + buttons.at(-1).right - box.left - box.right) / 2;
  }, selector);
  assert(Math.abs(offset) <= 1, selector + " shifted from the dialog center by " + offset + " px");
}
async function visit(app, browser, url, run, width, height, advanceClock) {
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 500,
    reducedMotion: "reduce",
  });
  try {
    const session = app.profiles.open(),
      hero = app.profiles.find(session.token);
    hero.name = "Мастер";
    hero.personal = {
      nameSet: true,
      introPending: false,
      guidePending: false,
      gender: "male",
      vkUrl: "",
    };
    hero.loginReward = { date: loginRewardDay(app.profiles.now()), day: 1 };
    hero.greatness = 105;
    hero.level = 12;
    hero.progress.xp = require("../../src/server/progression/experience-progression").xpForLevel(hero.level);
    const now = app.profiles.now();
    hero.pets.owned.manya = { games: 100, vitalityMs: 3000000, purchasedAt: now, refillAt: now + 60000 };
    hero.wallet.crystals = 150;
    awardTitles(hero, app.profiles.now());
    hero.honors.notified = 1;
    hero.wallet.coins = 400;
    hero.wallet.bucks = 400;
    require("../../src/server/events/ether-alchemy/ether-alchemy").creditNatural(hero, 100);
    for (const [id,item] of BOOSTERS) if (item.ready) hero.inventory[id] = 1400;
    hero.inventory.hook = 100;
    hero.inventory.snowball = 10;
    hero.inventory.rocket = 741001;
    hero.quickSlots = ["snowball", "rocket", "warheads", "glove", "web", "cake"];
    const finalUpgrade = width < 500;
    const tree = workshop.enter(hero, run);
    tree.stage = finalUpgrade ? 4 : 1;
    tree.snowTokens = 50;
    // The mobile player has already opened all fifty presents.
    tree.presentsEarned = finalUpgrade ? 50 : 1;
    tree.presents = finalUpgrade ? 0 : 1;
    const required = require("../../public/shared/winter-bustle").stages[tree.stage].requires;
    Object.assign(tree.toys, required);
    await context.addCookies([{ name: "sferorumiya_session", value: session.token, url }]);
    // A sparse checkout can read pre-existing art from the developer's full checkout.
    if (process.env.KILLEX_TEST_ASSETS) {
      const assets = path.resolve(process.env.KILLEX_TEST_ASSETS);
      await context.route("**/assets/**", (route) => {
        const asset = decodeURIComponent(new URL(route.request().url()).pathname).slice(
          "/assets/".length,
        );
        const target = path.resolve(assets, asset);
        const local = path.resolve(__dirname, "../../public/assets", asset);
        if (target.startsWith(assets + path.sep) && !fs.existsSync(local) && fs.existsSync(target))
          return route.fulfill({ path: target });
        return route.continue();
      });
    }
    await context.addInitScript(() => {
      const drawn = new WeakSet(), sprigs = new WeakMap(), draw = CanvasRenderingContext2D.prototype.drawImage;
      window.winterRimDrewArt = canvas => drawn.has(canvas);
      window.winterRimSprigs = canvas => sprigs.get(canvas);
      CanvasRenderingContext2D.prototype.drawImage = function(image, ...args) {
        if (this.canvas.classList.contains("winter-edges") && /\/(sprig-|drift\d)/.test(image.src || "")) drawn.add(this.canvas);
        const name = this.canvas.classList.contains("winter-edges") && image.src?.match(/\/(sprig-[\w-]+)\.webp/)?.[1];
        if (name && args.length === 4) {
          const [x,y,w,h] = args, matrix = this.getTransform();
          if (!sprigs.has(this.canvas)) sprigs.set(this.canvas, new Map());
          sprigs.get(this.canvas).set(name, {x:matrix.e+x*matrix.a, y:matrix.f+y*matrix.d, w:w*matrix.a, h:h*matrix.d});
        }
        return draw.call(this, image, ...args);
      };
    });
    await context.addInitScript(() => {
      const NativeAudio = window.Audio;
      window.Audio = class extends NativeAudio {
        constructor(src) {
          super(src);
          if (src?.includes("tavern-circle")) window.seasonalMusicPlayer = this;
        }
      };
    });
    const page = await context.newPage();
    const expectLightsOnly = async host => {
      const rim = host.locator(":scope > .winter-edges");
      await rim.waitFor();
      assert(await rim.evaluate(canvas => canvas.width > 0 && canvas.height > 0 &&
        !!canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data.some(v => v) &&
        !window.winterRimDrewArt(canvas)), "Paint lights without snow or fir");
    };
    page.setDefaultTimeout(15000);
    const errors = [],
      missing = [],
      sockets = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => {
      if (r.status() >= 400 && (r.url().includes("/winter-bustle/") || r.url().includes("/item_slot_")))
        missing.push(new URL(r.url()).pathname);
    });
    let battleMusicRequests = 0;
    page.on("request", request => {
      if (new URL(request.url()).pathname.endsWith("/winter-bustle/neon-blizzard.mp3")) battleMusicRequests++;
    });
    let rosterEdits = 0;
    page.on("websocket", s => {
      const pathname = new URL(s.url()).pathname;
      sockets.push(pathname);
      if (pathname === "/ws/winter-bustle") s.on("framereceived", ({payload}) => {
        if (typeof payload === "string" && payload.startsWith('{"rosterEdit":')) rosterEdits++;
      });
    });
    for (const [selector, name] of [
      ["#achievementNotice", "Отлично"],
      ["#releaseNotesDialog", "Закрыть новости"],
      ["#titleEarnedDialog", "Отлично"],
      ["#collectionEarnedDialog", "Отлично"],
    ]) {
      const modal = page.locator(selector + "[open]");
      await page.addLocatorHandler(
        modal,
        () => modal.getByRole("button", { name, exact: true }).click(),
        { noWaitAfter: true },
      );
    }
    await page.goto(url);
    await page.waitForFunction(
      () => !window.KillexBoot?.active && !document.querySelector("#playButton").disabled,
    );
    await page.locator("#profileMedal").click();
    const titles = page.locator(".titles-catalog-dialog[open]");
    await titles.waitFor();
    assert.equal(await titles.locator(".title-road-step").count(), 10);
    await titles.getByRole("button", { name: "Закрыть титулы" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".winter-edges").length > 0);
    await page.locator("#boosterExchangeButton").click();
    const exchange = page.locator("#boosterExchangeDialog[open]");
    const exchangeTrim = exchange.locator(".winter-edges");
    await exchangeTrim.waitFor();
    const completeRim = await exchangeTrim.evaluate(canvas => {
      const frame = canvas.parentElement.getBoundingClientRect(), art = canvas.getBoundingClientRect();
      return art.top < frame.top && art.left < frame.left && art.right > frame.right &&
        art.bottom > frame.bottom && getComputedStyle(canvas).pointerEvents === "none" &&
        document.documentElement.scrollWidth <= innerWidth;
    });
    assert(completeRim, "Exchange rim needs painting space outside all four sides");
    await exchange.getByRole("button", {name:"Закрыть обменник"}).click();
    await exchangeTrim.waitFor({state:"detached"});
    await page.locator("#accountButton").click();
    const statuses = page.locator("#accountDialog[open]");
    await statuses.locator(":scope > canvas.winter-edges").waitFor();
    assert(await statuses.locator(".account-plan").count() >= 2);
    assert(await statuses.locator(".account-plan").evaluateAll(cards =>
      cards.every(card => !/sprig-|drift[0-9]/.test(getComputedStyle(card, "::after").backgroundImage))));
    await statuses.getByRole("button", {name:"Закрыть статусы"}).click();
    await page.locator("#petsSection").click();
    const pets = page.locator("#petsDialog[open]");
    await expectLightsOnly(pets);
    await pets.locator('[data-pet="manya"].pet-choice').click();
    assert.equal(await pets.locator(".pet-choice").count(), 4);
    for (const selector of [".pets-heading", ".pet-choice", ".pet-care", ".pet-details"]) {
      const panel = pets.locator(selector).first();
      assert(await panel.evaluate(el => {
        const edge = getComputedStyle(el, "::after");
        return edge.pointerEvents === "none" && edge.borderImageSource === "none" &&
          edge.backgroundImage.includes("svg") && edge.boxShadow.includes("inset") &&
          edge.borderRadius === getComputedStyle(el).borderRadius;
      }), selector);
    }
    await pets.getByRole("button", {name:"Развитие", exact:true}).click();
    await pets.getByRole("button", {name:"Способности", exact:true}).click();
    await pets.locator("[data-action=food]").click();
    const food = page.locator("dialog.pet-confirm[open]");
    await expectLightsOnly(food);
    await food.getByRole("button", {name:"Отмена"}).click();
    await food.waitFor({state:"hidden"});
    await pets.getByRole("button", {name:"В лобби", exact:true}).click();
    await pets.waitFor({state:"hidden"});
    await page.locator("#hallOfFameSection").click();
    const hall = page.locator("#hallOfFameDialog[open]");
    await expectLightsOnly(hall);
    for (const [name, id] of [["Правила","hallRulesDialog"], ["Все герои","hallHeroesDialog"]]) {
      await hall.getByRole("button", {name, exact:true}).click();
      const sheet = page.locator("#" + id + "[open]");
      await expectLightsOnly(sheet);
      await sheet.locator(".booster-close").click();
    }
    await hall.getByRole("button", {name:"В лобби", exact:true}).click();
    await page.locator("#eventsSection").click();
    const calendar = page.locator("#eventsDialog[open]");
    await expectLightsOnly(calendar);
    for (const [index, art] of [[2, "drift2"], [3, "drift0"], [4, "sprig-baubles"]]) {
      assert(await calendar.locator('[data-event-index="' + index + '"]').evaluate((card, name) =>
        getComputedStyle(card, "::after").backgroundImage.includes(name), art));
    }
    await calendar.getByRole("button", {name:"В лобби", exact:true}).click();
    // Wait for the decorated profile and XP rims before sampling the visible labels.
    await page.evaluate(() => Promise.all(["gift-medium", "cane-medium", "berries-short"].map(async sprig => {
      const image = new Image();
      const revision = sprig.endsWith("-short") ? "20261203-rims" : "20261203-ornaments";
      image.src = "assets/events/winter-bustle/sprig-" + sprig + ".webp?v=" + revision;
      await image.decode();
    })));
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const obscured = await page.evaluate(() => {
      const result = [];
      for (const selector of ["#previewName", "#progressLevel", "#progressXp", "#boosterExchangeButton"]) {
        const node = document.querySelector(selector);
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        while (walker.nextNode()) {
          if (!walker.currentNode.textContent.trim()) continue;
          range.selectNodeContents(walker.currentNode);
          const text = range.getBoundingClientRect();
          for (const canvas of document.querySelectorAll(".winter-edges")) {
            const box = canvas.getBoundingClientRect();
            const left = Math.max(box.left, text.left), right = Math.min(box.right, text.right);
            const top = Math.max(box.top, text.top), bottom = Math.min(box.bottom, text.bottom);
            if (right <= left || bottom <= top) continue;
            const xScale = canvas.width / box.width, yScale = canvas.height / box.height;
            const x = Math.floor((left - box.left) * xScale), y = Math.floor((top - box.top) * yScale);
            const width = Math.max(1, Math.floor((right - left) * xScale));
            const height = Math.max(1, Math.floor((bottom - top) * yScale));
            const pixels = canvas.getContext("2d").getImageData(x, y, width, height).data;
            for (let i = 0; i < pixels.length; i += 4) {
              const progressText = selector === "#progressLevel" || selector === "#progressXp";
              if (pixels[i + 3] > 160 && (progressText || (pixels[i + 1] > pixels[i] * 1.15 && pixels[i + 1] > pixels[i + 2] * 1.6))) {
                result.push(selector);
                break;
              }
            }
          }
        }
      }
      return result;
    });
    assert.deepEqual(obscured, [], "Spruce artwork must leave lobby text readable");
    if (width > 900) {
      for (const [selector, name, side, axis] of [
        [".profile-card", "sprig-gift-medium", "bottom", .48],
        [".progress-experience", "sprig-cane-medium", "top", .44],
        [".promo-products", "sprig-left-short", "left", .42],
      ]) {
        assert(await page.locator(selector).evaluate((panel, [name,side,axis]) => {
          const border = panel.getBoundingClientRect()[side];
          return [...document.querySelectorAll(".winter-edges")].some(canvas => {
            const pos = window.winterRimSprigs(canvas)?.get(name);
            if (!pos) return false;
            const rect = canvas.getBoundingClientRect();
            const stem = side === "left" ? rect.left+(pos.x+axis*pos.w)*rect.width/canvas.width :
              rect.top+(pos.y+axis*pos.h)*rect.height/canvas.height;
            return Math.abs(stem-border) <= 2;
          });
        }, [name,side,axis]), name + " stem lies on " + side + " border");
      }
    }
    const coversGarland = await page.locator(".progress-experience").evaluate(node => {
      const edge = node.getBoundingClientRect();
      const from = edge.left + edge.width * .72, to = edge.left + edge.width * .9;
      const y = edge.top + 2 + 6 * Math.max(.46, Math.min(1, innerWidth / 1680));
      return Array.from(document.querySelectorAll(".winter-edges")).some(canvas => {
        const box = canvas.getBoundingClientRect();
        if (box.left > from || box.right < to || box.top > y || box.bottom <= y) return false;
        const dx = canvas.width / box.width, dy = canvas.height / box.height;
        const data = canvas.getContext("2d").getImageData(Math.floor((from - box.left) * dx),
          Math.floor((y - box.top) * dy), Math.floor((to - from) * dx), 1).data;
        let opaque = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i] > 180) opaque++;
        return opaque > data.length / 4 * .65;
      });
    });
    assert(coversGarland, "The XP sprig must cover the upper garland lamps");
    const trimmed = await page.locator("#walletStatus .sf-currency, #accountButton, #rouletteButton, #playButton").evaluateAll(nodes =>
      nodes.map(node => {
        const style = getComputedStyle(node, "::after");
        return style.backgroundImage.includes("winter-bustle/") && style.pointerEvents === "none";
      }));
    assert.equal(trimmed.length, 6);
    assert(trimmed.every(Boolean), "All three balances and all three buttons have non-interactive winter trim");
    const snowOnly = await page.locator("#walletStatus .sf-currency, #accountButton, #rouletteButton").evaluateAll(nodes =>
      nodes.every(node => {
        const drift = getComputedStyle(node, "::after");
        const currency = node.classList.contains("sf-currency");
        const rim = currency ? parseFloat(getComputedStyle(node, "::before").top) : 0;
        const top = node.clientTop + parseFloat(drift.top) + new DOMMatrixReadOnly(drift.transform).m42;
        const snowHeight = parseFloat(drift.height);
        const seat = drift.backgroundImage.includes("drift0.webp") ? 0.80 : 0.74;
        const counter = node.querySelector("#rouletteTicketBadge:not([hidden])");
        if (counter && getComputedStyle(counter).position === "absolute") {
          const snowRight = node.getBoundingClientRect().left + node.clientLeft +
            parseFloat(drift.left) + parseFloat(drift.width);
          if (snowRight > counter.getBoundingClientRect().left - 2) return false;
        }
        return drift.backgroundImage.includes("/drift") && !drift.backgroundImage.includes("/sprig-") &&
          Math.abs(top + snowHeight * seat - rim) <= 1.1;
      }));
    assert(snowOnly, "Balances, Status and Roulette show snow only");
    // Compare the rendered face with and without its snow layer. This catches
    // clipped multi-layer backgrounds even when the pseudo-element box fits.
    const play = page.locator("#playButton");
    const shots = [];
    for (const style of ["", "#playButton { --winter-drift-c: none !important; }"]) {
      shots.push((await play.screenshot({scale:"css", animations:"disabled", style})).toString("base64"));
    }
    const snowRows = await play.evaluate(async (button, images) => {
      const left = Math.floor(parseFloat(getComputedStyle(button, "::after").left));
      const pixels = await Promise.all(images.map(async source => {
        const img = new Image();
        img.src = "data:image/png;base64," + source;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(left, 0, 64, 10).data;
      }));
      return Array.from({length:10}, (_,y) => {
        let changed = 0;
        for (let x=0; x<64; x++) {
          const i = (64*y+x)*4;
          if (Math.abs(pixels[0][i]-pixels[1][i]) > 32) changed++;
        }
        return changed;
      });
    }, shots);
    assert(Math.max(...snowRows.slice(1,4)) > 12 && snowRows.slice(7).every(n => n < 2),
      "The painted snow should just overlap the Play rim: " + snowRows);

    for (const button of await page.locator("#walletStatus .currency-add, #playButton, #accountButton").all()) {
      await button.scrollIntoViewIfNeeded();
      assert(await button.evaluate(node => {
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }), "Winter trim must leave the control clickable");
    }
    await page.evaluate(() => scrollTo(0,0));
    const wrongArt = [];
    const recordArt = request => {
      if (request.resourceType() === "image" && /\/assets\/(?:events\/joker\/|characters\/(?:joker|magician)\/|profile\/gifts\/event-v1\/joker-mask)/.test(new URL(request.url()).pathname))
        wrongArt.push(new URL(request.url()).pathname);
    };
    page.on("request", recordArt);
    let releaseWorkshop, requestedWorkshop;
    const delayed = new Promise(resolve => { releaseWorkshop = resolve; });
    const requested = new Promise(resolve => { requestedWorkshop = resolve; });
    await page.route("**/winter-bustle/workshop.js*", async route => {
      requestedWorkshop();
      await delayed;
      await route.continue();
    }, {times: 1});
    try {
      await page.waitForFunction(() => window.seasonalMusicPlayer?.src.endsWith("/ether-winter-tale-v1.mp3"));
      await page.locator("#winterShortcut").focus();
      await page.keyboard.press("Shift");
      await page.waitForFunction(() => !window.seasonalMusicPlayer.paused && window.seasonalMusicPlayer.currentTime > 0.1);
      await page.evaluate(() => {
        const audio = window.seasonalMusicPlayer;
        window.treeMusicInterruptions = [];
        for (const type of ["pause", "emptied"]) audio.addEventListener(type, () => window.treeMusicInterruptions.push(type));
      });
      await page.locator("#winterShortcut").click();
      await requested;
      const loading = page.locator(".winter-entry[open]");
      assert.equal(await loading.locator("h2").innerText(), "Новогодняя суета");
      assert(await loading.evaluate(node => node.contains(document.elementFromPoint(innerWidth/2, innerHeight/2))));
    } finally { releaseWorkshop(); }
    const frame = page.frameLocator("iframe");
    const compact = width < 500;
    await frame.locator("#winterFir").waitFor();
    const lobbyMusicPlaying = () => page.waitForFunction(() => {
      const audio = window.seasonalMusicPlayer;
      return !audio.paused && audio.currentSrc.endsWith("/ether-winter-tale-v1.mp3") && audio.currentTime > 0;
    });
    await lobbyMusicPlaying();
    assert.deepEqual(await page.evaluate(() => window.treeMusicInterruptions), [], "No pause or reload on entering the tree lobby");
    const tour = frame.locator("dialog.winter-effi[open]");
    await tour.waitFor();
    const portrait = tour.locator(".effi-portrait");
    await portrait.evaluate(img => img.decode());
    assert(await portrait.evaluate(img => img.naturalWidth === 256 && img.getBoundingClientRect().width >= 64));
    if (process.env.KILLEX_EFFI_PREVIEWS)
      await tour.locator(".effi-tour-card").screenshot({path:path.join(process.env.KILLEX_EFFI_PREVIEWS,"winter-effi-"+width+".png")});
    assert.equal(await tour.locator("small").innerText(), "1 / 9");
    const titleFits = () => tour.evaluate(dialog => {
      const close = dialog.querySelector(".winter-close").getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(dialog.querySelector("h2"));
      return Array.from(range.getClientRects()).every(r => r.bottom <= close.top || r.top >= close.bottom || r.right + 3 <= close.left);
    });
    assert(await titleFits(), "welcome title clears the close button");
    if (!compact) {
      for (const size of [{width:768,height:1024},{width:320,height:568}]) {
        await page.setViewportSize(size);
        await frame.locator("body").evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        const fits = await tour.locator(".effi-tour-card").evaluate(card => {
          const box = card.getBoundingClientRect();
          return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight
            && card.scrollWidth <= card.clientWidth && card.scrollHeight <= card.clientHeight;
        });
        assert(fits && await titleFits(), "winter welcome at " + size.width);
      }
      await page.setViewportSize({width,height});
    }
    const nextStep = tour.getByRole("button", {name:"Дальше"});
    await nextStep.click();
    assert.equal(await tour.locator("h2").innerText(), "Мастерская");
    await tour.getByRole("button", {name:"Назад"}).click();
    await nextStep.click();
    await tour.getByRole("button", {name:"Отложить экскурсию"}).click();
    assert(!app.profiles.find(session.token).winterBustle.guideComplete);
    const winterFrame = page.frames().find(child => child.url().includes("joker.html"));
    await winterFrame.goto(winterFrame.url());
    await tour.waitFor();
    assert.equal(await tour.locator("small").innerText(), "2 / 9");
    for (let step = 2; step <= 9; step++) {
      const rect = await tour.locator(".effi-tour-card").evaluate(node => {
        const b = node.getBoundingClientRect();
        return b.x >= -1 && b.y >= -1 && b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1;
      });
      assert(rect, "guide card outside viewport at step " + step);
      assert(await tour.locator(".effi-tour-ring").isVisible());
      if (width === 390 && [2, 7].includes(step)) {
        const aligned = await tour.evaluate((dialog, selector) => {
          const portal = document.querySelector(selector).getBoundingClientRect();
          const ring = dialog.querySelector(".effi-tour-ring").getBoundingClientRect();
          const x = portal.left + portal.width / 2, y = portal.top + portal.height / 2;
          return portal.width > 0 && portal.height > 0 && x >= ring.left && x <= ring.right && y >= ring.top && y <= ring.bottom;
        }, (step === 2 ? ".winter-craft" : ".winter-boss") + " .winter-portal");
        assert(aligned, "Guide points at the visible entry for step " + step);
      }
      const actionsFit = await tour.locator(".effi-tour-actions").evaluate(row => {
        const buttons = [...row.querySelectorAll("button")].filter(el => !el.hidden);
        const pager = row.querySelector("small").getBoundingClientRect();
        const first = buttons[0].getBoundingClientRect(), last = buttons.at(-1).getBoundingClientRect();
        return pager.right <= first.left && Math.abs(last.right - row.getBoundingClientRect().right) <= 1;
      });
      assert(actionsFit, "winter guide navigation at step " + step);
      assert(await titleFits(), "winter guide title clears the close button at step " + step);
      if (step < 9) await nextStep.click();
    }
    await tour.getByRole("button", {name:"Завершить"}).click();
    await tour.waitFor({state:"detached"});
    assert.equal(app.profiles.find(session.token).winterBustle.guideComplete,true);
    await winterFrame.goto(winterFrame.url());
    const help = frame.getByRole("button",{name:"Повторить экскурсию с Эффи"});
    await help.waitFor();
    assert.equal(await tour.count(),0);
    await help.click();
    assert.equal(await tour.locator("small").innerText(),"1 / 9");
    await tour.getByRole("button", {name:"Отложить экскурсию"}).click();

    const tokenSrc = await frame.locator(".winter-gift-badges .winter-token-wallet .ruby").evaluate(async img => {
      await img.decode();
      return img.naturalWidth === 256 && img.src.includes("snow-token.webp?art=20261205-snow-token") ? img.src : "";
    });
    assert(tokenSrc, "Winter lobby must load the current snow token");
    const preview = frame.getByRole("region",{name:"Призы за украшенную ёлочку"});
    assert.equal(await preview.locator(".winter-prize-icon").count(),7);
    await preview.locator("img").evaluateAll(images=>Promise.all(images.map(img=>img.decode())));
    const stripBox = await preview.boundingBox(), bossBox = await frame.locator(".winter-boss").boundingBox();
    assert(stripBox.y + stripBox.height <= bossBox.y + 1);
    const bow = preview.getByRole("button",{name:"Снежный узор",exact:true});
    const bowBox = await bow.locator("img").boundingBox();
    const medalBox = await preview.getByRole("button",{name:"Главная ёлка"}).locator("img").boundingBox();
    assert(bowBox.width > medalBox.width && (compact || bowBox.width > 36));
    assert(medalBox.height < (await preview.locator(".winter-prize-icon > img").first().boundingBox()).height);
    if (compact) await bow.tap(); else await bow.hover();
    const tip = frame.locator("#boosterTooltip");
    await tip.waitFor(); assert(await tip.locator('img[data-resource="iceShield"]').isVisible());
    assert.match(await resourceCopy(tip),/×3\s+Заморозка/iu);
    const key = tip.locator("kbd.description-key");
    assert.equal(await key.textContent(), "E");
    assert(await key.evaluate(el => getComputedStyle(el).borderBottomWidth === "3px"));
    const giftTile = preview.getByRole("button",{name:"Ёлочка из льда"});
    await giftTile.focus();
    await tip.locator('img[data-resource="crystals"]').evaluate(img => img.decode());
    assert.match(await resourceCopy(tip),/100 кристаллов/);
    assert.doesNotMatch(await tip.innerText(),/кристалл/iu);
    await preview.getByRole("button",{name:"Главная ёлка"}).focus();
    assert(await tip.locator('img[data-resource="greatness"]').isVisible());
    await preview.getByRole("button",{name:"Шапка полярника"}).focus();
    assert.match(await tip.innerText(),/15%/);
    await page.keyboard.press("Escape"); await tip.waitFor({state:"hidden"});
    assert.equal(await preview.getByRole("img",{name:"Кристаллы"}).count(),1);

    await expectLightsOnly(frame.locator("#lobby"));
    const groundPresents = frame.locator(".winter-gift-pile");
    assert.equal(await groundPresents.getAttribute("data-tier"), finalUpgrade ? "3" : "1");
    assert(await groundPresents.isVisible());
    assert(await frame.locator("body").evaluate(body => !getComputedStyle(body).backgroundImage.includes("url(")));
    for (const host of [page.locator("#lobby"), frame.locator("#lobby")]) {
      const background = await host.evaluate(el => getComputedStyle(el).backgroundImage);
      assert.match(background, /winter-bustle\/tile\.webp/);
    }
    const winterClose = frame.locator("#winterUpgradeDialog .winter-close");
    const referenceClose = frame.locator("#noticeClose");
    const artwork = el => [getComputedStyle(el).backgroundImage, getComputedStyle(el, "::after").backgroundImage];
    assert.deepEqual(await winterClose.evaluate(artwork), await referenceClose.evaluate(artwork));
    await frame.locator("#winterFir").evaluate((image) => image.decode());
    assert(await frame.locator("#music").evaluate(audio => audio.paused && !audio.hasAttribute("src")));
    await page.locator(".winter-entry[open]").waitFor({state:"hidden"});
    await frame.locator(".winter-recipes").evaluate(recipes => {
      const queue = document.querySelector("#queue");
      let writes = 0;
      const changes = new MutationObserver(records => {
        writes += records.filter(record => recipes.contains(record.target)).length;
        if (records.some(record => record.target === queue)) {
          changes.disconnect();
          queue.dataset.recipeWrites = String(writes);
        }
      });
      changes.observe(recipes, { attributes:true, childList:true, subtree:true });
      changes.observe(queue, { childList:true });
    });
    const idlePoll = await page.waitForResponse(async response =>
      new URL(response.url()).pathname === "/api/winter-bustle" &&
      response.request().method() === "GET" && (await response.json()).unchanged === true);
    assert.equal(await idlePoll.headerValue("X-Killex-Event-State"),
      await idlePoll.request().headerValue("X-Killex-Event-State"));
    assert.equal(await frame.locator("#queue[data-recipe-writes]").getAttribute("data-recipe-writes"), "0",
      "An unchanged poll must preserve the recipe buttons and their accessible names");
    assert.deepEqual(wrongArt, [], "Winter must never load Joker artwork");
    page.off("request", recordArt);
    const headings = await frame.locator("#lobby h1, #lobby h2, .winter-portal strong").evaluateAll(nodes =>
      nodes.filter(node => node.getClientRects().length).map(node => getComputedStyle(node).fontFamily));
    assert(headings.length > 0 && headings.every(font => !/Georgia|(?:^|,\s*)serif(?:$|,)/i.test(font)));
    assert.equal(await frame.getByRole("button", {name:"Все стадии"}).count(), 0);
    assert.equal(await frame.locator("#winterStagesDialog").count(), 0);
    assert(await frame.locator("body").evaluate((el) => el.scrollWidth <= innerWidth));
    assert.equal(await frame.locator(".winter-present-button").innerText(), "Подарки под ёлкой " + tree.presents);
    const rate=frame.locator(".winter-gift-rate strong");
    assert.equal(await rate.innerText(),finalUpgrade ? "4" : "1");
    if (!finalUpgrade) {
      await frame.locator(".winter-present-button").click();
      const present=frame.locator("#winterPresentDialog");
      await assertCenteredActions(present, ".winter-present-actions button");
      assert.equal(await present.locator("p").count(),0);
      const lockedPresent = present.getByRole("button",{name:"Открыть подарок"});
      assert(await lockedPresent.isDisabled());
      assert.match(await present.innerText(),/Под ёлкой: 1/);
      await lockedPresent.hover();
      await present.getByRole("tooltip").getByText("Сначала улучши ёлку до 2-й стадии.").waitFor();
      await lockedPresent.focus();
      await page.keyboard.press("Enter");
      assert.equal(app.profiles.find(session.token).winterBustle.runs[run.id].presents, 1);
      await present.getByRole("button",{name:"Закрыть",exact:true}).click();
    }
    if (compact) {
      const [boss, craft, tree] = await Promise.all(
        [".winter-boss .winter-portal", ".winter-craft .winter-portal", "#winterFir"].map(s => frame.locator(s).boundingBox())
      );
      const ranks = await frame.locator(".winter-rankings").boundingBox();
      assert(boss.y + boss.height <= craft.y + 1 && tree.x + tree.width <= ranks.x + 1);
      assert(craft.x + craft.width <= ranks.x + 1);
      await frame.locator(".winter-craft .winter-portal").click();
    }
    const craft = frame.locator("#winterCraft");
    const craftPanel = frame.locator(compact ? "#winterCraftSheet" : ".winter-craft");
    let recipeLayout;
    for (const [toy, price] of Object.entries({ball:"100 природного эфира",snowman:"1 зелье - 10 очков",
      gift:"при открытии сундука",berry:"100 природного эфира",cane:"50 снежных жетонов или 50 кристаллов",
      snowflake:"100 снежных жетонов",star:"5 величия"})) {
      const recipe = frame.locator('[data-toy="' + toy + '"]');
      if (compact) await recipe.focus(); else await recipe.hover();
      const hint = frame.locator("#boosterTooltip:popover-open p");
      await hint.waitFor();
      assert((await resourceCopy(hint)).includes(price));
      await recipe.click();
      const bounds = await Promise.all([craftPanel.boundingBox(), frame.locator(".winter-recipes").boundingBox()]);
      if (recipeLayout) assert.deepEqual(bounds, recipeLayout, "Changing the toy must keep the workshop and recipe grid stationary");
      recipeLayout = bounds;
    }
    await frame.locator('[data-toy="gift"]').click();
    assert.match(await resourceCopy(frame.locator("#winterCost")),/500 монет/);
    assert(await craft.isDisabled());
    await frame.locator('[data-toy="cane"]').click();
    const caneActions = frame.getByRole("group", {name:"Создать леденец"});
    const payTokens = caneActions.getByRole("button", {name:"Создать за 50 снежных жетонов"});
    const payCrystals = caneActions.getByRole("button", {name:"Создать за 50 кристаллов"});
    assert(await craft.isHidden());
    assert(await payTokens.isEnabled() && await payCrystals.isEnabled());
    await payTokens.locator('img[data-resource="snowTokens"]').evaluate(img => img.decode());
    await payCrystals.locator('img[data-resource="crystals"]').evaluate(img => img.decode());
    const [leftPay,rightPay] = await Promise.all([payTokens.boundingBox(),payCrystals.boundingBox()]);
    assert(leftPay.x + leftPay.width <= rightPay.x && Math.abs(leftPay.y - rightPay.y) < 1);
    await payTokens.focus();
    await frame.getByRole("tooltip").locator('img[data-resource="snowTokens"]').first().waitFor();
    await page.keyboard.press("Escape");
    if (process.env.KILLEX_TEST_ARTIFACTS) {
      const workshopPanel = frame.locator(compact ? "#winterCraftSheet" : ".winter-craft");
      await workshopPanel.screenshot({path:path.join(process.env.KILLEX_TEST_ARTIFACTS,"winter-cane-" + width + ".png")});
    }

    const payments = [];
    let releasePurchase;
    const pendingPurchase = new Promise(resolve => { releasePurchase = resolve; });
    const holdCane = async route => {
      const req = route.request();
      const body = req.method() === "POST" && req.postDataJSON();
      if (body && body.action === "craft" && body.toy === "cane") {
        payments.push(body.currency);
        if (payments.length === 1) await pendingPurchase;
      }
      await route.continue();
    };
    await page.route("**/api/winter-bustle", holdCane);
    await payCrystals.press("Space");
    assert.deepEqual(payments, [], "Space cannot craft a toy using crystals");
    try {
      await payTokens.press("Enter");
      assert(await payTokens.isDisabled() && await payCrystals.isDisabled());
      await payCrystals.press("Space");
    } finally { releasePurchase(); }
    const canes = frame.locator('[data-toy="cane"] small');
    await canes.filter({hasText:"×" + ((required.cane || 0) + 1)}).waitFor();
    assert.equal(app.profiles.find(session.token).wallet.crystals,150);
    assert(await payTokens.isDisabled() && await payCrystals.isEnabled());
    await payTokens.press("Enter");
    if (compact) await payCrystals.tap(); else await payCrystals.click();
    await canes.filter({hasText:"×" + ((required.cane || 0) + 2)}).waitFor();
    await page.unroute("**/api/winter-bustle", holdCane);
    assert.deepEqual(payments, ["snowTokens","crystals"]);
    assert.equal(app.profiles.find(session.token).wallet.crystals,100);
    assert.equal(workshop.view(app.profiles.find(session.token), run).snowTokens,0);
    for (const id of ["ball", "star"]) {
      await frame.locator('[data-toy="' + id + '"]').click();
      assert(await caneActions.isHidden() && await craft.isVisible());
      if (id === "star") assert.match(await resourceCopy(frame.locator("#winterHint")), /^Доступно [\d\s]+ величия$/);
      await craft.click();
      await frame.locator('[data-toy="' + id + '"] small')
        .filter({hasText:new RegExp("^×" + ((required[id] || 0) + 1) + "$")}).waitFor();
      if (id === "ball") assert(await craft.isDisabled());
      else {
        const player = app.profiles.find(session.token),
          view = workshop.view(player, run);
        assert.equal(view.toys.star, (required.star || 0) + 1);
        assert(view.greatness >= view.greatnessFloor);
        assert.equal(await craft.isDisabled(), view.greatness - 5 < view.greatnessFloor);
      }
    }
    await frame.locator('[data-toy="snowman"]').click();
    await craft.click();
    const picker = frame.locator("#winterIngredients");
    await assertCenteredActions(picker, ".winter-material-footer button");
    assert(await picker.locator(".winter-material").count() >= 30);
    for (const size of (compact ? [{width:320,height:568}, {width,height}] :
        [{width:844,height:390}, {width,height}])) {
      await page.setViewportSize(size);
      await picker.evaluate(node => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const layout = await picker.evaluate(node => {
        const list = node.querySelector(".winter-materials"), submit = node.querySelector("footer button");
        const dialog = node.getBoundingClientRect(), head = node.querySelector("header").getBoundingClientRect();
        const footer = submit.getBoundingClientRect(), box = list.getBoundingClientRect();
        list.scrollTop = list.scrollHeight;
        const end = list.lastElementChild.getBoundingClientRect();
        const reachable = end.bottom <= box.bottom + 2;
        list.scrollTop = 0;
        return {fits:dialog.top >= 0 && dialog.bottom <= innerHeight && head.top >= dialog.top &&
          footer.bottom <= dialog.bottom && box.bottom <= footer.top && list.scrollWidth <= list.clientWidth + 1,
          reachable, columns:getComputedStyle(list).gridTemplateColumns.split(" ").length};
      });
      assert(layout.fits && layout.reachable, JSON.stringify({size,layout}));
      assert.equal(layout.columns, size.width < 575 ? 1 : size.width < 900 ? 2 : 3);
    }
    const hook = picker.getByRole("spinbutton",{name:"Количество: Крюк",exact:true});
    await hook.fill("101");
    assert(await picker.locator("footer button").isDisabled());
    await hook.fill("90");
    await picker.getByRole("button", {name:"Добавить Крюк",exact:true}).click();
    assert.equal(await hook.inputValue(),"100");
    await picker.getByRole("spinbutton",{name:"Количество: Зелье силы",exact:true}).fill("10");
    await picker.evaluate((_, compact) => {
      const fetch = window.fetch;
      window.craftReceiptIds = [];
      window.fetch = async (...args) => {
        const response = await fetch(...args);
        if (!String(args[0]).endsWith("/api/winter-bustle") || !args[1]?.body) return response;
        const body = JSON.parse(args[1].body);
        if (body.action !== "craft" || body.toy !== "snowman") return response;
        window.craftReceiptIds.push(body.requestId);
        if (window.craftReceiptIds.length > 1) { window.fetch = fetch; return response; }
        if (!response.ok) throw new Error("Craft fixture did not commit");
        await response.arrayBuffer();
        return compact ? new Response("", {status:200}) :
          Response.json({error:"Не удалось получить ответ от игры."}, {status:503});
      };
    },compact);
    const submit = picker.getByRole("button",{name:"Создать ×2",exact:true});
    await submit.click();
    await frame.locator("#actions").getByRole("button",{name:"Хорошо"}).click();
    await submit.click();
    await frame.locator("#winterIngredients").waitFor({ state: "hidden" });
    const craftIds = await picker.evaluate(() => window.craftReceiptIds);
    assert.equal(craftIds.length,2);
    assert.equal(craftIds[0],craftIds[1]);
    if (compact) await frame.locator("#winterCraftSheet .winter-close").click();
    await frame.locator("#winterUpgrade").click();
    await assertCenteredActions(frame.locator("#winterUpgradeDialog"), ".winter-sheet-body > .winter-primary");
    await frame.locator("#winterUpgradeDialog .winter-primary").click();
    await frame.locator("#winterRewardDialog").waitFor();
    await assertCenteredActions(frame.locator("#winterRewardDialog"), ".winter-sheet-body > .winter-primary");
    const prizes = frame.locator("#winterRewardDialog .winter-prizes");
    assert.equal(await prizes.locator(".winter-prize-icon").count(), finalUpgrade ? 7 : 2);
    if (finalUpgrade) {
      for (const name of ["Красная огненная коза 2027","Снежный узор","Шапка полярника","Ёлочка из льда","Главная ёлка"])
        await prizes.getByRole("button",{name,exact:true}).waitFor();
      await prizes.locator("img").evaluateAll(images => Promise.all(images.map(img => img.decode())));
    }
    await frame.locator("#winterRewardDialog .winter-primary").click();
    if (!finalUpgrade) {
      await frame.locator(".winter-present-button").click();
      const unlocked = frame.locator("#winterPresentDialog").getByRole("button",{name:"Открыть подарок"});
      assert(await unlocked.isEnabled());
      assert.equal(await unlocked.getAttribute("data-booster-hint"), null);
      await frame.locator("#winterPresentDialog .winter-close").click();
    }
    const after = app.profiles.find(session.token);
    assert.equal(after.alchemy.natural, 0);
    const progress = workshop.view(after, run);
    assert.equal(progress.stage, finalUpgrade ? 5 : 2);
    assert.equal(await rate.innerText(),String(progress.stage));
    assert.equal(progress.chests.length, 3);
    assert.equal(progress.toys.gift, 0);
    assert.equal(progress.toys.snowman, 2);
    if (compact) await frame.locator(".winter-boss .winter-portal").click();
    const inventorySlots = frame.locator("#equipment");
    await inventorySlots.getByText("741001", {exact:true}).waitFor();
    const line = await inventorySlots.locator(".booster-slot").evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().top));
    assert.equal(line.length,6);
    assert(Math.max(...line)-Math.min(...line)<1,"Six slots fit on one row");
    const slotImage = await inventorySlots.locator(".booster-slot").first()
      .evaluate(slot => getComputedStyle(slot).backgroundImage);
    assert.match(slotImage, /\/assets\/ui\/svg\/surfaces\/item_slot_/);
    assert(!slotImage.includes("/ui/assets/"));
    const slotGeometry = await inventorySlots.evaluate(row =>
      [...row.querySelectorAll(".booster-slot")].map(button => {
        const box = button.getBoundingClientRect(), key = button.querySelector(".booster-slot-key").getBoundingClientRect();
        const count = button.querySelector(".booster-slot-count")?.getBoundingClientRect();
        const top = box.top + button.clientTop, left = box.left + button.clientLeft;
        const right = left + button.clientWidth, bottom = top + button.clientHeight;
        return { key: button.dataset.key, square: Math.abs(box.width - box.height) <= 1,
          keyInside: key.left >= left && key.bottom <= bottom &&
            Math.abs(right - key.right - button.clientWidth * .10) <= 1 &&
            Math.abs(key.top - top - button.clientHeight * .08) <= 1,
          stockInside: !count || (count.left >= left && count.top >= top &&
            Math.abs(right - count.right - button.clientWidth * .10) <= 1 &&
            Math.abs(bottom - count.bottom - button.clientHeight * .09) <= 1),
        };
      })
    );
    assert(slotGeometry.every(slot => slot.square && slot.keyInside && slot.stockInside),
      "Inventory shortcuts and stock must fit in their square slots at " + width + ": " + JSON.stringify(slotGeometry));
    async function checkBossActions() {
      const [play,mitten,queue] = await Promise.all(["#play","#winterMitten","#queue"].map(s=>frame.locator(s).boundingBox()));
      assert(Math.abs(play.y-mitten.y)<1 && Math.abs(play.height-mitten.height)<1);
      assert(play.x+play.width<=mitten.x && mitten.x+mitten.width<=width);
      assert(queue.y>=play.y+play.height-1);
    }
    await checkBossActions();
    const mittenButton = frame.locator("#winterMitten");
    if (compact) await mittenButton.focus(); else await mittenButton.hover();
    await tip.waitFor();
    assert.match(await resourceCopy(tip),/утраивает снежные жетоны за бой со Злой белкой/);
    await mittenButton.click();
    await frame.locator("#actions").getByText("Купить").click();
    await frame.locator('#winterMitten[aria-disabled="true"]').waitFor();
    await frame.locator("#actions").waitFor({state:"hidden"});
    await frame.locator("#play").focus();
    await mittenButton.focus();
    await tip.waitFor();
    assert.match(await resourceCopy(tip),/за победу также утраивает орехи, снежки и новогодние подарки/i);
    await page.keyboard.press("Enter");
    assert(await frame.locator("#actions").isHidden());
    await page.keyboard.press("Escape");
    await checkBossActions();
    assert.equal(app.profiles.find(session.token).wallet.bucks, 150);
    await frame.locator("#play").evaluate(() => {
      window.bossCombatOpenedAt = performance.now();
      const NativeSocket = window.WebSocket;
      window.WebSocket = class extends NativeSocket {
        constructor(...args) {
          super(...args);
          if (new URL(this.url).pathname === "/ws/winter-bustle") window.winterMusicSocket = this;
        }
      };
      const sample = JokerMotion.prototype.sample;
      JokerMotion.prototype.sample = function(time) {
        sample.call(this, time);
        if (this.presentation && !this.presentation.forming && this.presentation.bossParts.length)
          window.squirrelSpawnFrame = true;
      };
      const audio = document.getElementById("music");
      const play = audio.play;
      audio.play = function() {
        if (this.src.endsWith("/neon-blizzard.mp3") && !window.squirrelSpawnFrame) window.prematureWinterMusic = true;
        return play.call(this);
      };
      const readUpdate = JokerWire.readUpdate;
      JokerWire.readUpdate = (packet, previous) => {
        const decoded = readUpdate(packet, previous);
        if (packet.foodOps && decoded?.frame.food.length) window.receivedLooseFood = true;
        return decoded;
      };
      const unpack = JokerWire.unpackEtherMap;
      JokerWire.unpackEtherMap = layout => {
        const points = unpack(layout);
        window.decodedWinterEtherMap = points;
        return points;
      };
    });
    await frame.locator("#play").click();
    await frame.locator("#arena:not([hidden])").waitFor();
    await frame.locator('#music[data-mode="waiting"]').waitFor({state:"attached"});
    assert(await page.evaluate(() => window.seasonalMusicPlayer.paused), "Lobby music pauses for the countdown");
    assert(sockets.includes("/ws/winter-bustle"));
    const arenaFrame = page.frames().find(f => new URL(f.url()).pathname.endsWith("/joker.html"));
    await arenaFrame.waitForFunction(() => {
      const audio = document.getElementById("music");
      return audio.currentSrc.endsWith("/before-the-blizzard-ticks.mp3") && !audio.paused && audio.currentTime > 0;
    });
    await frame.locator("#settingsButton").click();
    const musicVolume = frame.locator("#musicVolume");
    await musicVolume.press("Home");
    assert.equal(await page.locator("#musicVolume").inputValue(), "0");
    assert(await frame.locator("#music").evaluate(audio => audio.paused));
    await musicVolume.press("End");
    await frame.locator("#closeSettings").click();
    await arenaFrame.waitForFunction(() => !document.getElementById("music").paused);
    assert(await page.evaluate(() => window.seasonalMusicPlayer.paused));
    const map = await (await arenaFrame.waitForFunction(() => window.decodedWinterEtherMap)).jsonValue();
    const eagerWeapons = await arenaFrame.evaluate(() => performance.getEntriesByType("resource")
      .filter(entry => entry.startTime >= window.bossCombatOpenedAt)
      .map(entry => new URL(entry.name))
      .filter(url => !url.search && /\/assets\/boosters\/(?:(?:rocket|axe|hook)\/icon\.png|fire\/icons\/64\.webp)$/.test(url.pathname))
      .map(url => url.pathname));
    assert.deepEqual(eagerWeapons, [], "Entering a boss arena must not fetch extra weapon art");
    assert.equal(map.length, 200);
    assert(map.every(orb => Number.isInteger(orb.x) && Number.isInteger(orb.y) &&
      orb.radius > 0 && orb.value > 0 && /^#[0-9a-f]{6}$/i.test(orb.color)));
    await frame.locator("#arena").evaluate((_, id) => {
      const expand = JokerWire.expand;
      JokerWire.expand = (frame, roster) => {
        const battle = expand(frame, roster);
        const player = battle?.players.find(p => p.id === id);
        if (player?.parts.length > 1) window.decodedSplitIds = player.parts.map(part => part.id);
        return battle;
      };
    }, hero.id);
    if (compact) {
      await page.setViewportSize({width:844,height:390});
      const stick = await frame.locator("#joystick").boundingBox(), split = await frame.locator("#split").boundingBox();
      const finger = (id,box) => ({id,x:box.x+box.width/2,y:box.y+box.height/2});
      const first = finger(1,stick), second = finger(2,split);
      const touch = await context.newCDPSession(page);
      for(const [type,touchPoints] of [["touchStart",[first]],["touchStart",[first,second]],["touchEnd",[first]],["touchEnd",[]]])
        await touch.send("Input.dispatchTouchEvent",{type,touchPoints});
      await touch.detach();
    } else {
      await arenaFrame.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press("Space");
    }
    const cells = await (await arenaFrame.waitForFunction(() => window.decodedSplitIds)).jsonValue();
    assert(cells.every(id => typeof id === "string") && new Set(cells).size === cells.length);
    assert(rosterEdits > 0);
    if(compact){
      const gauge = await frame.locator("#power").evaluate(panel => {
        const {left,right} = panel.getBoundingClientRect();
        return [...panel.querySelectorAll(".elixir-heading strong,.elixir-scale span:not([hidden]),.elixir-track")].every(node=>{
          const rect=node.getBoundingClientRect();return rect.left>=left && rect.right<=right+0.5;
        });
      });
      assert(gauge, "All mobile elixir labels fit inside the meter");
      await page.setViewportSize({width,height});
    }
    assert.equal(battleMusicRequests, 0, "No battle music download while the room is forming");
    advanceClock(60000);
    await frame.locator("#fightCountdown:not([hidden])").waitFor();
    await arenaFrame.waitForFunction(() => {
      const audio = document.getElementById("music");
      return audio.currentSrc.endsWith("/winter-bustle/neon-blizzard.mp3") && audio.loop && !audio.paused && audio.currentTime > 0;
    });
    assert.equal(await arenaFrame.evaluate(() => !!window.prematureWinterMusic), false);
    await frame.locator("#arena canvas").first().press("w");
    await arenaFrame.waitForFunction(() => window.receivedLooseFood);
    // Sample the real canvas and live room snapshots after using both equipped weapons.
    await arenaFrame.evaluate(() => {
      const prototype = KillexProjectiles.Renderer.prototype, draw = prototype.draw;
      window.bossRocketFlight = {};
      prototype.draw = function(ctx, options) {
        const weapons = options.shots.filter(s => s.boosterId === "rocket" || s.boosterId === "warheads");
        if (!weapons.length) return draw.call(this, ctx, options);
        const tile = this.images.get(this.icons.get("rocket"));
        const drawImage = ctx.drawImage;
        const sizes = [];
        ctx.drawImage = function(image, ...args) {
          if (image === tile && image instanceof HTMLCanvasElement) sizes.push(args[2]*options.scale);
          return drawImage.call(this, image, ...args);
        };
        try { return draw.call(this, ctx, options); }
        finally {
          ctx.drawImage = drawImage;
          if (sizes.length) for (const id of new Set(weapons.map(w => w.boosterId))) {
            const count = weapons.filter(w => w.boosterId === id).length;
            if (!window.bossRocketFlight[id] || count > window.bossRocketFlight[id].count) {
              window.bossRocketFlight[id] = {count, size:sizes[0]};
            }
          }
        }
      };
    });
    for (const [key, id, count] of [["S","rocket",1], ["D","warheads",BOOSTERS.get("warheads").fan]]) {
      await frame.locator('#weapons button[data-key="'+key+'"]').click();
      const sample = await (await arenaFrame.waitForFunction(({id,count}) => {
        const seen = window.bossRocketFlight[id];
        return seen?.count === count && seen;
      }, {id,count})).jsonValue();
      assert(sample.size >= 25.73 && sample.size <= 44.47, "Rocket size at the boss camera zoom");
      console.log("Boss flight", width, id, sample.count, sample.size);
    }
    const contrast = await frame.locator(".arena-head .health").evaluate(panel => {
      function luminance(color) {
        const [r, g, b] = color.match(/[\d.]+/g).map(Number).map(value => value / 255)
          .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
        return .2126 * r + .7152 * g + .0722 * b;
      }
      const background = luminance(getComputedStyle(panel).backgroundColor);
      return [...panel.querySelectorAll("strong, span, small")].map(label =>
        (luminance(getComputedStyle(label).color) + .05) / (background + .05));
    });
    assert(contrast.length === 3 && contrast.every(value => value >= 4.5), "Boss HUD text contrast");
    for (const viewport of width < 500 ? [[320,568], [844,390], [width,height]] : [[width,height]]) {
      await page.setViewportSize({width:viewport[0],height:viewport[1]});
      assert(await frame.locator(".arena-head .health").evaluate(panel => {
        const box = panel.getBoundingClientRect();
        return ["#leave", "#arenaEmoteHotkeys", ".leaderboard"].every(selector => {
          const other = document.querySelector(selector).getBoundingClientRect();
          return other.bottom <= box.top || other.top >= box.bottom || other.right <= box.left || other.left >= box.right;
        });
      }), "Health and countdown share no space with controls or the damage ranking at " + viewport.join("x"));
    }
    const fieldToken = frame.locator("#fieldGems img");
    await fieldToken.evaluate(img => img.decode());
    assert.equal(await fieldToken.evaluate(img => img.src),tokenSrc,"Arena and lobby must use the same snow token");
    const slotArt = frame.locator('#arena img[src*="snowball.webp"]').first();
    await slotArt.waitFor();
    await slotArt.evaluate(img => img.decode());
    const snowball = await slotArt.evaluate(async img => {
      const renderer = new KillexProjectiles.Renderer();
      const url = "assets/events/winter-bustle/snowball.webp";
      renderer.setCatalog([{ id:"snowball", icon:url, target:"direction" }]);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 80;
      const ctx = canvas.getContext("2d");
      const scene = { now:0, scale:1, top:0, left:0, right:80, bottom:80,
        shots:[{boosterId:"snowball", x:40, y:40, heading:0}] };
      renderer.draw(ctx, scene);
      const pending = renderer.images.get(url);
      if (pending instanceof Image) await pending.decode();
      await new Promise(done => requestAnimationFrame(done));
      ctx.clearRect(0,0,80,80);
      renderer.draw(ctx,scene);
      const alpha = (x,y) => ctx.getImageData(x,y,1,1).data[3];
      return {slot:img.currentSrc, rendered:renderer.images.get(url) instanceof HTMLCanvasElement,
        center:alpha(40,40), corners:[[23,23],[57,23],[23,57],[57,57]].map(([x,y])=>alpha(x,y))};
    });
    assert(snowball.slot.includes("20261203-rims") && snowball.rendered && snowball.center > 200);
    assert.deepEqual(snowball.corners, [0,0,0,0]);
    await frame.getByRole("button", { name: "← В лобби" }).click();
    assert.match(await frame.locator("#notice").evaluate(el=>getComputedStyle(el).backgroundImage), /255, 248, 235/);
    const artworkURLs = await referenceClose.evaluate(artwork);
    for(const [i,name] of ["button_round_default","icon_close"].entries()){
      assert(artworkURLs[i].includes(name), artworkURLs[i]);
      assert(await referenceClose.evaluate(async(el,url)=>{
        const image=new Image();image.src=url.match(/url\(["']?([^"')]+)/)[1];
        await image.decode();return image.naturalWidth>0;
      },artworkURLs[i]));
    }
    await referenceClose.click();
    assert.equal(await frame.locator("#notice").isVisible(),false);
    const socketCount = sockets.filter(path => path === "/ws/winter-bustle").length;
    await arenaFrame.evaluate(() => {
      window.musicBeforeReconnect = document.querySelector("#music").currentTime;
      window.winterMusicSocket.close();
    });
    await arenaFrame.waitForFunction(() => window.winterMusicSocket.readyState === WebSocket.OPEN);
    assert(sockets.filter(path => path === "/ws/winter-bustle").length > socketCount);
    assert(await frame.locator("#music").evaluate(audio =>
      !audio.paused && audio.currentTime >= window.musicBeforeReconnect));
    await frame.getByRole("button", { name: "← В лобби" }).click();
    await frame.locator("#actions").getByRole("button", { name: "Выйти" }).click();
    await frame.locator("#lobby:not([hidden])").waitFor();
    assert(await frame.locator("#music").evaluate(audio => audio.paused && !audio.hasAttribute("src")));
    await lobbyMusicPlaying();
    await page.evaluate(() => { window.treeMusicInterruptions.length = 0; });
    await frame.getByRole("link", { name: /В обычное лобби/ }).click();
    await page.locator("iframe").waitFor({ state: "detached" });
    await lobbyMusicPlaying();
    assert.deepEqual(await page.evaluate(() => window.treeMusicInterruptions), [], "No pause or reload on leaving the tree lobby");
    if (compact) {
      app.events.apply("test", "stop", {runId:run.id,revision:app.events.data.revision,requestId:randomUUID()});
      await page.evaluate(async () => {
        const {profile} = await (await fetch("/api/profile", {cache:"no-store"})).json();
        document.dispatchEvent(new CustomEvent("killex:profile",{detail:profile}));
      });
      await page.locator("#winterShortcut").waitFor({state:"hidden"});
      assert.equal(await page.locator(".winter-edges").count(), 0);
      assert.equal(await page.locator("body.winter-trim-active").count(), 0);
      await page.waitForFunction(() => window.seasonalMusicPlayer.currentSrc.endsWith("/tavern-circle-v1.mp3"));
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(missing, []);
  } finally {
    await context.close();
  }
}
(async () => {
  const at = Math.floor(Date.now() / 60000) * 60000;
  let startedAt;
  const app = createGameServer({
    wallNow: () => (startedAt ? at + Date.now() - startedAt : at),
    testBots: { enabled: false },
  });
  let browser;
  try {
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const url = "http://127.0.0.1:" + app.httpServer.address().port;
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const quiet = await browser.newPage();
    const winterRequests = [];
    quiet.on("request", (r) => {
      if (new URL(r.url()).pathname.includes("/winter-bustle"))
        winterRequests.push(new URL(r.url()).pathname);
    });
    await quiet.goto(url);
    await quiet.waitForFunction(
      () => !window.KillexBoot?.active && !document.querySelector("#playButton").disabled,
    );
    assert(await quiet.locator("#winterShortcut").isHidden());
    assert.deepEqual(winterRequests, []);
    await quiet.close();
    app.events.apply("test", "start", {
      eventId: "winter-bustle",
      revision: 0,
      requestId: randomUUID(),
    });
    startedAt = Date.now();
    const run = app.events.active();
    assert(run);
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ])
      await visit(app, browser, url, run, width, height, ms => { startedAt -= ms; });
    console.log(
      "PASS winter lobby, titles, ingredients, tree rewards, mitten and live arena at 1440×900 and 390×844",
    );
  } finally {
    await browser?.close();
    await app.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
