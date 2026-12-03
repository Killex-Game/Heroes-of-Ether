"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("playwright");
const { WebSocketServer } = require("ws");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { JokerEvent } = require("../../src/server/events/joker-and-magician/joker-event");

const publicDir = path.resolve(__dirname, "../../public");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".webp": "image/webp", ".svg": "image/svg+xml" };
const fixture = '<!doctype html><style>iframe{width:1100px;height:700px}</style>' +
  '<script>window.JokerTransition={view:"test-window",ownsFrame:()=>true,leave(){}}</script>' +
  '<iframe src="/joker.html"></iframe>';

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

async function main() {
  const store = new ProfileStore({ persist: false });
  const owner = store.open();
  const run = { id: "test", startsAt: Date.now() - 360000, manifest: { contentPack: "joker-v1" } };
  const event = new JokerEvent(store, { active: () => run }, Date.now);
  const state = event.state(store.find(owner.token));
  event.close();
  const session = { room: null };
  const server = http.createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, "http://127.0.0.1");
      if (pathname === "/") {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(fixture);
      } else if (pathname === "/api/joker") {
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
        res.end(JSON.stringify({ ...state, room: session.room, queued: false, now: Date.now() }));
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
  const sockets = new WebSocketServer({ server, path: "/ws/joker" });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
    const url = "http://127.0.0.1:" + server.address().port;
    for (const scenario of ["already-closed", "late-close", "lost-connection"]) {
      await runScenario(browser, url, sockets, session, scenario);
      console.log("Passed", scenario);
    }
  } finally {
    await browser?.close();
    await new Promise(resolve => sockets.close(resolve));
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
