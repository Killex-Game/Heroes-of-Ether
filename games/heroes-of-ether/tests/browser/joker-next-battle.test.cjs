"use strict";

const assert = require("node:assert/strict");
const { on, once } = require("node:events");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("playwright");
const { WebSocketServer } = require("ws");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { JokerEvent } = require("../../src/server/events/joker-and-magician/joker-event");
const { BOOSTERS } = require("../../src/server/boosters/booster-catalog");

const publicDir = path.resolve(__dirname, "../../public");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".webp": "image/webp", ".svg": "image/svg+xml", ".mp3": "audio/mpeg", ".wav": "audio/wav" };
const fixture = boss => '<!doctype html><style>iframe{width:1100px;height:700px}</style>' +
  '<script>window.JokerTransition={view:"test-window",ownsFrame:()=>true,leave(){}}</script>' +
  '<iframe src="/joker.html' + (boss ? '?event=' + encodeURIComponent(boss) : '') + '"></iframe>';

async function checkBossBadges(frame,page,ws,battle,winter) {
  const ids = ["golden_shield","hook","laser","mega_poison","poison","stone","freeze"];
  if (winter) {
    await page.setViewportSize({width:844,height:390});
    await page.locator("iframe").evaluate(el=>{el.style.width="820px";el.style.height="370px";});
  }
  await frame.evaluate(() => {
    const tiles = new WeakMap(), paint = CanvasRenderingContext2D.prototype;
    const renderer = KillexEffects.Renderer.prototype, badge = renderer.badge;
    const clear = paint.clearRect, draw = paint.drawImage;
    const sample = window.bossBadges = {frames:0,visible:[]};
    renderer.badge = function(id,...args) {
      const tile = badge.call(this,id,...args);
      if (this.images.get(this.icons.get(id)?.url) instanceof HTMLCanvasElement) tiles.set(tile,id);
      return tile;
    };
    paint.clearRect = function(...args) {
      if(this.canvas.id==="field"){ sample.frames++; sample.visible=[]; }
      return clear.apply(this,args);
    };
    paint.drawImage = function(image,...args) {
      const id=tiles.get(image);
      if(id && this.canvas.id==="field") {
        const [x,y,w,h]=args;
        if(x>=0 && y>=0 && x+w<=this.canvas.clientWidth && y+h<=this.canvas.clientHeight) sample.visible.push(id);
      }
      return draw.call(this,image,...args);
    };
  });
  ws.send(JSON.stringify({effectIcons:ids.map(id=>{const {name,icon}=BOOSTERS.get(id);return {id,name,icon};})}));
  const me=battle.players[0], boss={id:0,x:me.x+15,y:me.y-20,r:55,mass:300};
  const snapshot={...battle,forming:false,boss,bossParts:[boss],bossShield:"golden_shield",bossControls:ids};
  ws.send(JSON.stringify({battle:snapshot,now:Date.now()}));
  await frame.waitForFunction(ids=>ids.every(id=>window.bossBadges.visible.includes(id)),ids);
  const before=await frame.evaluate(()=>window.bossBadges.frames);
  ws.send(JSON.stringify({battle:{...snapshot,bossShield:null,bossControls:[]},now:Date.now()}));
  await frame.waitForFunction(before=>window.bossBadges.frames>=before+3 && !window.bossBadges.visible.length,before);
}

async function checkInterruptedChat(browser, url, sockets, session, battle, winter) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 } });
  const connections = [];
  const track = socket => connections.push(socket);
  sockets.on("connection", track);
  session.room = "first";
  session.conditional = false;
  const nextConnection = () => once(sockets, "connection", { signal: AbortSignal.timeout(10000) });
  try {
    const connecting = nextConnection();
    await page.goto(url + (winter ? "/?event=winter" : "/"));
    const [first, upgrade] = await connecting;
    const { finishReceiptProtocol } = require("../../public/shared/joker-wire");
    assert(upgrade.headers["sec-websocket-protocol"].split(/,\s*/).includes(finishReceiptProtocol));
    const frame = page.frames().find(frame => frame.url().includes("/joker.html"));
    const showBattle = ws => ws.send(JSON.stringify({ battle, now: Date.now() }));
    showBattle(first);
    await frame.locator("#arena").waitFor({state:"visible"});
    await frame.locator("#leave").click();
    const confirmLeave = frame.getByRole("dialog", {name:"Покинуть бой?"});
    const stay = confirmLeave.getByRole("button", {name:"Остаться"});
    const exit = confirmLeave.getByRole("button", {name:"Выйти"});
    const iframe = page.locator("iframe");
    for (const width of ["390px", "1100px"]) {
      await iframe.evaluate((el, width) => { el.style.width = width; }, width);
      const [left, right, dialog] = await Promise.all([stay.boundingBox(), exit.boundingBox(), confirmLeave.boundingBox()]);
      assert.equal(left.width, right.width, "Boss exit actions have equal widths");
      assert(Math.abs((left.x + right.x + right.width) / 2 - (dialog.x + dialog.width / 2)) < 1);
      assert(left.x >= dialog.x && right.x + right.width <= dialog.x + dialog.width);
    }
    await stay.click();
    assert(await confirmLeave.isHidden());
    const splits = [];
    first.on("message", raw => {const packet = JSON.parse(raw); if (packet.key === "Space") splits.push(packet);});
    await require("../helpers/game-space")(page, frame);
    assert.equal(splits.length, 0, "A boss arena behind a dialog cannot receive Space");
    // A non-modal parent menu need not move keyboard focus out of the arena iframe.
    await frame.locator("#leave").focus();
    await page.evaluate(() => {
      const menu = document.createElement("div");
      menu.id = "parent-menu";
      if (menu.showPopover) menu.popover = "manual";
      else menu.setAttribute("role", "dialog");
      menu.append(document.createElement("button"));
      document.body.append(menu);
      if (menu.showPopover) menu.showPopover();
    });
    assert(await page.evaluate(() => document.activeElement.tagName === "IFRAME"));
    await page.keyboard.press("Space");
    await page.locator("#parent-menu").evaluate(menu => menu.remove());
    const emote = frame.locator(".arena-emote-key").first();
    await emote.evaluate(button => button.addEventListener("click", () => {button.dataset.testClicks = String(Number(button.dataset.testClicks || 0) + 1);},true));
    await emote.click();
    // The emote normally blurs after a mouse click. Exercise the focused HUD case too.
    await emote.focus();
    assert(await emote.evaluate(button => button === document.activeElement));
    const splitPacket = (async () => {
      for await (const [raw] of on(first, "message", { signal: AbortSignal.timeout(5000) })) {
        if (JSON.parse(raw).key === "Space") return true;
      }
    })();
    await page.keyboard.down("Space");
    await page.keyboard.down("Space");
    await page.keyboard.up("Space");
    assert(await splitPacket);
    assert.equal(splits.length,1,"Holding Space after focusing a HUD button sends one split");
    assert.equal(await emote.getAttribute("data-test-clicks"),"1","Space cannot replay the emote");
    assert(await frame.locator("#notice").isHidden());
    await frame.locator(".arena-chat-toggle").click();
    const text = "  Атакуем вместе!  ";
    const chatInput = frame.locator(".chat-input");
    await chatInput.fill("  Атакуем");
    await chatInput.press("End");
    await chatInput.press("Space");
    await chatInput.pressSequentially("вместе!  ");
    assert.equal(await chatInput.inputValue(), text);
    assert.equal(splits.length,1,"Typing a space in chat cannot split the player");
    const incoming = (async () => {
      for await (const [raw] of on(first, "message", { signal: AbortSignal.timeout(5000) })) {
        const packet = JSON.parse(raw);
        if (packet.type === "chatSend") return packet;
      }
    })();
    await frame.locator(".chat-send").click();
    assert.equal((await incoming).text, text);
    session.room = null;
    const finishSeen = (async () => {
      for await (const [raw] of on(first, "message", { signal: AbortSignal.timeout(5000) })) {
        const packet = JSON.parse(raw);
        if (packet.type === "bossFinishSeen") return packet.room;
      }
    })();
    first.send(JSON.stringify({ finished: true, confirmRoom: "first" }));
    assert.equal(await finishSeen, "first");
    await frame.locator("#lobby").waitFor({ state: "visible" });
    const closed = once(first, "close");
    first.close();
    await closed;
    const opening = nextConnection();
    await frame.locator("#play").click();
    const [second] = await opening;
    const sent = [];
    second.on("message", raw => { const m = JSON.parse(raw); if (m.type === "chatSend") sent.push(m); });
    showBattle(second);
    await frame.getByRole("button", { name: "Черновик сообщения" }).click();
    assert.equal(await frame.locator(".chat-input").inputValue(), text);
    await frame.locator(".chat-input").fill("");
    await frame.locator(".arena-chat-toggle").click();
    assert.equal(await frame.locator(".arena-chat-label").textContent(), "Чат арены");
    assert.equal(sent.length, 0);
    await checkBossBadges(frame,page,second,battle,winter);
  } finally {
    sockets.off("connection", track);
    await page.close();
    for (const ws of connections) ws.terminate();
  }
}

async function runScenario(browser, url, sockets, session, scenario) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 } });
  const errors = [];
  const connections = [];
  const track = socket => connections.push(socket);
  sockets.on("connection", track);
  session.room = "first";
  session.conditional = scenario === "lost-connection";
  session.shortPolls = 0;
  try {
    page.on("pageerror", error => errors.push(error.message));
    // Hold only the periodic lobby refresh. A successful result should allow
    // immediate admission even while the next poll has not happened yet.
    await page.addInitScript(() => {
      const interval = window.setInterval.bind(window);
      window.setInterval = (call, ms, ...args) => {
        if (ms !== 1800) return interval(call, ms, ...args);
        window.triggerLobbyPoll = () => call(...args);
        return 0;
      };
    });
    const nextConnection = () => once(sockets, "connection", { signal: AbortSignal.timeout(5000) });
    const firstConnection = nextConnection();
    await page.goto(url);
    const [first] = await firstConnection;
    const frame = page.frames().find(frame => frame.url().endsWith("/joker.html"));
    await frame.waitForFunction(() => typeof window.triggerLobbyPoll === "function");
    if (scenario === "lost-connection") {
      const closed = once(first, "close");
      first.terminate();
      await closed;
      await delay(550);
      assert.equal(connections.length, 1);
      const recovered = nextConnection();
      await frame.evaluate(() => window.triggerLobbyPoll());
      await recovered;
      assert(session.shortPolls > 0, "Reconnection also works after a clock-only response");
    } else {
      session.room = null;
      first.send(JSON.stringify({ finished: true }));
      if (scenario === "already-closed") {
        const closed = once(first, "close");
        first.close(1000);
        await closed;
      }
      const join = page.waitForResponse(response => response.url() === url + "/api/joker" &&
        response.request().method() === "POST" && response.request().postDataJSON().action === "join");
      const connected = nextConnection();
      await Promise.all([
        join.then(async response => {
          assert.equal((await response.json()).room, "second");
          if (scenario === "late-close") first.close(1000);
          await connected;
        }),
        frame.getByRole("button", { name: "Играть", exact: true }).click(),
      ]);
    }
    assert.equal(connections.length, 2);
    assert.deepEqual(errors, []);
  } catch (error) {
    throw new Error(`${scenario}, room ${session.room}, ${connections.length} connections. ${errors.join(" ")}`, { cause: error });
  } finally {
    sockets.off("connection", track);
    await page.close();
    for (const socket of connections) socket.terminate();
  }
}

async function checkLobbyPollBackoff(browser, url, session, winter) {
  const page = await browser.newPage();
  const endpoint = url + (winter ? "/api/winter-bustle" : "/api/joker");
  session.room = null;
  session.conditional = false;
  let reads = 0, rejectNextRead = false;
  try {
    await page.clock.install();
    await page.addInitScript(() => {
      const interval = window.setInterval.bind(window);
      window.setInterval = (call, ms, ...args) => {
        if (ms !== 1800) return interval(call, ms, ...args);
        window.triggerLobbyPoll = () => call(...args);
        return 0;
      };
    });
    await page.route(endpoint, async route => {
      if (route.request().method() === "GET") {
        reads++;
        if (rejectNextRead) {
          rejectNextRead = false;
          return route.fulfill({ status: 429, headers: { "Retry-After": "15" }, json: { error: "Подожди немного." } });
        }
      }
      return route.continue();
    });
    await page.goto(url + (winter ? "/?event=winter" : "/"));
    const frame = page.frames().find(f => f.url().includes("/joker.html"));
    await frame.waitForFunction(() => typeof window.triggerLobbyPoll === "function");
    const poll = () => frame.evaluate(() => window.triggerLobbyPoll());
    const initial = reads;
    rejectNextRead = true;
    await poll();
    assert.equal(reads, initial + 1);
    await page.clock.fastForward(11000);
    await Promise.all([poll(), poll(), poll()]);
    assert.equal(reads, initial + 1, "The page respects the advertised minimum");
    await page.clock.fastForward(6000);
    await poll();
    assert.equal(reads, initial + 2, "The page recovers as soon as its polling window opens");
    await poll();
    assert.equal(reads, initial + 3, "Successful reads clear the backoff");

    rejectNextRead = true;
    await poll();
    const join = page.waitForResponse(r => r.url() === endpoint && r.request().method() === "POST" && r.request().postDataJSON().action === "join");
    const button = frame.getByRole("button", { name: winter ? "В бой" : "Играть", exact: true });
    await Promise.all([join, button.click()]);
    assert.equal(session.room, "second", "A player can still enter during the read cooldown");
  } finally { await page.close(); }
}

async function checkResultRewards(browser, url, session, winter) {
  const page = await browser.newPage();
  session.room = null;
  session.conditional = false;
  session.result = {id:"finished",rank:1,damage:100,gems:10,tokens:10,nuts:10,snowballs:10,presents:1};
  try {
    await page.goto(url + (winter ? "/?event=winter" : "/"));
    const frame = page.frameLocator("iframe");
    const notice = frame.locator("#notice[open]");
    await notice.waitFor();
    const icons = notice.locator("#noticeText img");
    assert.equal(await icons.count(), winter ? 4 : 2);
    for (const icon of await icons.all()) {
      await icon.hover();
      assert(await frame.locator("#boosterTooltip").isHidden(), "Reward hovered with the pointer must stay unobstructed");
      assert(await icon.evaluate(img => {
        const bounds = img.getBoundingClientRect();
        return img.alt && !img.closest("[title],[data-booster-hint]") &&
          document.elementFromPoint(bounds.x + bounds.width/2, bounds.y + bounds.height/2) === img;
      }));
      const buttons = notice.locator("#actions button");
      assert(await buttons.evaluateAll(items => items.every(button => {
        const b = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(b.x + b.width/2, b.y + b.height/2));
      })), "Reward controls must be reachable beneath the pointer");
    }
    if (winter) {
      await notice.getByRole("button",{name:"Хорошо"}).click();
      await frame.locator('[data-toy="berry"]').hover();
      const tip = frame.getByRole("tooltip");
      await tip.locator('img[data-resource="natural"]').waitFor();
      assert.equal((await tip.locator("p").innerText()).trim(), "100");
    }
  } finally { delete session.result; await page.close(); }
}

async function checkBossMusic(browser, url, sockets, session, battle, boss, track, joinInProgress = false) {
  const page = await browser.newPage();
  const downloads = [];
  page.on("request", request => downloads.push(new URL(request.url()).pathname));
  const waiting = "/assets/events/before-the-blizzard-ticks.mp3";
  session.room = boss ? "music" : null;
  let socket;
  try {
    const connected = once(sockets, "connection", {signal:AbortSignal.timeout(10000)});
    await page.goto(url + (boss ? "/?event=" + boss : "/"));
    const frame = page.frames().find(child => child.url().includes("/joker.html"));
    const snapshot = fields => socket.send(JSON.stringify({battle:{...battle,...fields},now:Date.now()}));
    const playing = path => frame.waitForFunction(path => {
      const audio = document.getElementById("music");
      return audio.currentSrc.endsWith(path) && !audio.paused && audio.currentTime > 0;
    }, path);
    if (!boss) {
      await frame.locator("#lobby").click({position:{x:12,y:12}});
      await playing("/assets/events/joker/toccata-electropulse.mp3");
      const audio = await frame.locator("#music").evaluate(player => ({loop:player.loop, duration:player.duration}));
      assert(audio.loop && Math.abs(audio.duration - 48) < 0.1);
      assert(!downloads.includes(waiting) && !downloads.includes(track));
      await frame.getByRole("button", {name:"Играть",exact:true}).click();
    }
    [socket] = await connected;
    if (!joinInProgress) {
      snapshot({forming:true});
      await frame.locator("#field").click();
      await playing(waiting);
      const volume = await frame.locator("#music").evaluate(audio => audio.volume);
      await frame.evaluate(() => {
        window.KillexPlatformSession = {viewHidden:()=>true};
        document.dispatchEvent(new Event("killex:platform-visibility"));
      });
      await frame.locator("#field").click();
      assert(await frame.locator("#music").evaluate(audio=>audio.paused));
      await frame.evaluate(() => {
        delete window.KillexPlatformSession;
        document.dispatchEvent(new Event("killex:platform-visibility"));
      });
      await playing(waiting);
      assert.equal(await frame.locator("#music").evaluate(audio=>audio.volume),volume);
      if (track) assert(!downloads.includes(track));
    }
    const me = battle.players[0];
    snapshot({forming:false,bossParts:[{id:0,x:me.x,y:me.y,r:55,mass:300}]});
    await frame.locator("#field").click();
    if (track) await playing(track);
    else {
      await frame.waitForFunction(() => {
        const audio = document.getElementById("music");
        return audio.paused && !audio.hasAttribute("src");
      });
      assert(!downloads.some(path => path.endsWith("/battle.wav") || path.endsWith("/neon-blizzard.mp3")));
    }
    assert.equal(downloads.includes(waiting), !joinInProgress);
  } finally {
    await page.close();
    socket?.terminate();
    session.room = null;
  }
}

async function main() {
  const store = new ProfileStore({ persist: false });
  const owner = store.open();
  const run = { id: "test", startsAt: Date.now() - 360000, manifest: { contentPack: "joker-v1" } };
  const event = new JokerEvent(store, { active: () => run }, Date.now);
  const profile = store.find(owner.token);
  const state = event.state(profile);
  const winterState = { ...state, ...require("../../src/server/events/winter-bustle/workshop").view(
    profile, { ...run, endsAt: Date.now() + 3600000 }, store, Date.now()), guideComplete: true };
  event.join(profile, owner.token);
  const battle = event.positions.get(profile.id).view(Date.now());
  event.close();
  const session = { room: null };
  const server = http.createServer(async (req, res) => {
    try {
      const { pathname, searchParams } = new URL(req.url, "http://127.0.0.1");
      if (pathname === "/") {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(fixture(searchParams.get("event")));
      } else if (pathname === "/api/joker" || pathname === "/api/winter-bustle") {
        if (req.method === "POST") {
          let body = "";
          for await (const chunk of req) body += chunk;
          if (JSON.parse(body).action === "join") session.room = "second";
        }
        res.setHeader("Content-Type", "application/json");
        if (session.conditional && req.method === "GET") {
          const tag = "fixture-" + session.room;
          res.setHeader("X-Killex-Event-State", tag);
          if (req.headers["x-killex-event-state"] === tag) {
            session.shortPolls++;
            res.end(JSON.stringify({ unchanged: true, now: Date.now() }));
            return;
          }
        }
        const selected = pathname === "/api/winter-bustle" ? winterState : state;
        res.end(JSON.stringify({ ...selected, lastResult: session.result, room: session.room, queued: false, now: Date.now() }));
      } else if (pathname.startsWith("/api/")) {
        res.setHeader("Content-Type", "application/json");
        res.end("{}");
      } else {
        const file = path.resolve(publicDir, "." + pathname);
        if (!file.startsWith(publicDir + path.sep)) { res.writeHead(404).end(); return; }
        const body = await fs.readFile(file);
        res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
        res.end(body);
      }
    } catch (error) {
      res.writeHead(error.code === "ENOENT" ? 404 : 500).end();
    }
  });
  const sockets = new WebSocketServer({ server });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
      executablePath: process.env.KILLEX_BROWSER_EXECUTABLE || undefined });
    const url = "http://127.0.0.1:" + server.address().port;
    for (const winter of [true, false]) {
      await checkResultRewards(browser, url, session, winter);
      console.log("Passed reward hover for", winter ? "squirrel" : "joker");
    }
    await checkBossMusic(browser, url, sockets, session, battle, null, null);
    await checkBossMusic(browser, url, sockets, session, battle, "joker", null, true);
    await checkBossMusic(browser, url, sockets, session, battle, "winter", "/assets/events/winter-bustle/neon-blizzard.mp3", true);
    await checkBossMusic(browser, url, sockets, session, battle, "unscored", null);
    console.log("Passed lobby music, shared countdown, silent Joker combat, squirrel music and direct entry");
    for (const scenario of ["already-closed", "late-close", "lost-connection"]) {
      await runScenario(browser, url, sockets, session, scenario);
      console.log("Passed", scenario);
    }
    for (const winter of [false, true]) {
      await checkLobbyPollBackoff(browser, url, session, winter);
      console.log("Passed lobby poll backoff for", winter ? "squirrel" : "joker");
      await checkInterruptedChat(browser, url, sockets, session, battle, winter);
      console.log("Passed retained chat draft for", winter ? "squirrel" : "joker");
    }
  } finally {
    await browser?.close();
    await new Promise(resolve => sockets.close(resolve));
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
