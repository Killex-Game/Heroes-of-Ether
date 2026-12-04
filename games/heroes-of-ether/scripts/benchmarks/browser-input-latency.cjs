"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { once } = require("node:events");
const { Transform } = require("node:stream");

const root = path.resolve(process.env.ARENA_LATENCY_GAME || path.join(__dirname, "../.."));
const { createGameServer } = require(path.join(root, "src/server/game-server"));
const { Arena } = require(path.join(root, "src/server/arena/arena-simulation"));
const { loginRewardDay } = require(path.join(root, "src/server/accounts/account-benefits"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Only the local game's downstream WebSocket bytes pass through the limiter.
// HTTP assets, the handshake request, and upstream controls use the normal path.
async function startLink(port, kbps, trace) {
  const sockets = new Set();
  const metrics = { bytes: 0, releasedBytes: 0, releases: [], upgrades: 0 };
  const proxy = http.createServer((req, res) => {
    const upstream = http.request(
      { hostname: "127.0.0.1", port, path: req.url, method: req.method, headers: req.headers },
      (response) => {
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
      },
    );
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  const track = (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  };
  proxy.on("connection", track);
  proxy.on("upgrade", (req, downstream, head) => {
    const upstream = net.connect(port, "127.0.0.1");
    track(upstream);
    upstream.setNoDelay(true);
    downstream.setNoDelay(true);
    metrics.upgrades++;
    let timer;
    const pipe = new Transform({
      transform(chunk, encoding, done) {
        metrics.bytes += chunk.length;
        const forward = () => {
          if (trace) {
            metrics.releasedBytes += chunk.length;
            metrics.releases.push({ end: metrics.releasedBytes, at: Date.now() });
          }
          done(null, chunk);
        };
        if (!kbps) return forward();
        timer = setTimeout(forward, Math.ceil((chunk.length * 8) / kbps));
      },
      destroy(err, done) {
        clearTimeout(timer);
        done(err);
      },
    });
    const close = () => {
      upstream.destroy();
      downstream.destroy();
      pipe.destroy();
    };
    upstream.on("error", close);
    downstream.on("error", close);
    downstream.once("close", close);
    upstream.once("connect", () => {
      const headers = [];
      for (let i = 0; i < req.rawHeaders.length; i += 2)
        headers.push(req.rawHeaders[i] + ": " + req.rawHeaders[i + 1]);
      upstream.write(
        [req.method + " " + req.url + " HTTP/" + req.httpVersion, ...headers, "", ""].join("\r\n"),
      );
      if (head.length) upstream.write(head);
      downstream.pipe(upstream);
      upstream.pipe(pipe).pipe(downstream);
    });
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  return {
    url: "http://127.0.0.1:" + proxy.address().port,
    metrics,
    close: async () => {
      const closed = new Promise((resolve) => proxy.close(resolve));
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}

function observeControls() {
  let pending = null,
    decodedX,
    drawnX;
  let bufferDistance, targetDelay, playbackRate;
  const bufferState = () => ({ distanceMs: bufferDistance, targetDelay, rate: playbackRate });
  let active = false,
    previousCursor,
    previousFrame;
  const playback = {
    frames: 0,
    repeated: 0,
    backwards: 0,
    biggestRewindMs: 0,
    repeatedMs: 0,
    gaps: [],
  };
  const samples = [],
    sent = { move: 0, stateAck: 0 };
  function position(kind, x, previous, sequence) {
    if (!pending || pending.sentAt === undefined || !Number.isFinite(previous) || !Number.isFinite(x)) return;
    // Count displacement from the turning point. At high refresh rates a visible
    // reversal can span several frames, each individually below the threshold.
    const edge = kind === "decoded" ? "decodedEdge" : "drawnEdge";
    const before = pending.sign * previous, current = pending.sign * x;
    pending[edge] = Math.min(pending[edge] ?? before, before, current);
    if (current <= before || current - pending[edge] <= 0.1) return;
    if (kind === "decoded" && pending.decodedAt === undefined) {
      pending.decodedAt = performance.now();
      pending.decodedWall = Date.now();
      pending.sequence = sequence;
    }
    if (kind === "drawn" && pending.decodedAt !== undefined) {
      samples.push({
        sign: pending.sign,
        moveIndex: pending.moveIndex,
        sequence: pending.sequence,
        bufferAtSend: pending.bufferAtSend,
        bufferAtDraw: bufferState(),
        decodedWall: pending.decodedWall,
        sent: pending.sentAt - pending.at,
        decoded: pending.decodedAt - pending.at,
        drawn: performance.now() - pending.at,
      });
      pending = null;
    }
  }
  window.arenaLatency = {
    samples,
    sent,
    playback,
    protocol: "",
    begin() {
      active = true;
    },
    timeline(cursor, now, latest, delay, rate) {
      bufferDistance = latest - cursor;
      targetDelay = delay;
      playbackRate = rate;
      if (active && previousFrame !== undefined) {
        const gap = now - previousFrame;
        playback.frames++;
        playback.gaps.push(gap);
        if (cursor === previousCursor) {
          playback.repeated++;
          playback.repeatedMs += gap;
        }
        if (cursor < previousCursor) {
          playback.backwards++;
          playback.biggestRewindMs = Math.max(playback.biggestRewindMs, previousCursor - cursor);
        }
      }
      previousFrame = now;
      previousCursor = cursor;
    },
    arm(sign) {
      if (pending) throw Error("Previous movement still pending");
      pending = { sign };
    },
    decode(x, sequence) {
      position("decoded", x, decodedX, sequence);
      decodedX = x;
    },
    draw(x) {
      position("drawn", x, drawnX);
      drawnX = x;
    },
  };
  window.addEventListener(
    "pointermove",
    (e) => {
      if (
        pending &&
        pending.at === undefined &&
        e.isTrusted &&
        Math.sign(e.clientX - innerWidth / 2) === pending.sign
      )
        pending.at = performance.now();
    },
    true,
  );
  const Native = WebSocket;
  window.WebSocket = class extends Native {
    constructor(...args) {
      super(...args);
      this.addEventListener("open", () => {
        window.arenaLatency.protocol = this.protocol;
      });
    }
    send(data) {
      const p = JSON.parse(data);
      if (Object.hasOwn(sent, p.type)) sent[p.type]++;
      if (
        p.type === "move" &&
        pending?.at !== undefined &&
        pending.sentAt === undefined &&
        pending.sign * (p.x - decodedX) > 5
      ) {
        pending.sentAt = performance.now();
        pending.moveIndex = sent.move;
        pending.bufferAtSend = bufferState();
      }
      return super.send(data);
    }
  };
}

function addObservers(source) {
  function insert(anchor, line) {
    assert.equal(source.split(anchor).length, 2, "Expected exactly one " + anchor);
    source = source.replace(anchor, anchor + "\n" + line);
  }
  insert("bodyMotion.advance(now);", "window.arenaLatency.timeline(bodyMotion.cursor, now, bodyMotion.latest, bodyMotion.playbackDelayMs, bodyMotion.rate);");
  insert(
    "message = wireDecoder.decode(message);",
    "const measuredPlayer = wireDecoder.players.get(myId); if (measuredPlayer) window.arenaLatency.decode(measuredPlayer.x, message.stateSequence);",
  );
  insert("drawPlayer(p, d, part, elapsed);", "if (p.id === myId) window.arenaLatency.draw(d.x);");
  return source;
}

function stats(samples, key) {
  const values = samples.map((s) => s[key]).sort((a, b) => a - b);
  const p = (n) => Number(values[Math.ceil(values.length * n) - 1].toFixed(2));
  return { p50: p(0.5), p95: p(0.95), max: p(1) };
}

// The synthetic browser and server share a system clock. Sequence numbers and
// byte offsets join the same input and state frame across the loopback proxy.
// Byte accounting is opt-in. JSON is reserialized only inside this local probe.
function measurePacketFields() {
  const values = {};
  let frames = 0,
    bytes = 0,
    active = false;
  return {
    start() {
      active = true;
    },
    add(packet, size) {
      if (!active) return;
      frames++;
      bytes += size;
      for (const [field, value] of Object.entries(packet)) {
        const amount = Buffer.byteLength(JSON.stringify(value));
        values[field] = (values[field] || 0) + amount;
      }
    },
    finish() {
      active = false;
      return { frames, bytes, fieldValueBytes: values };
    },
  };
}

function traceSocket(app, fieldSizes) {
  const received = [],
    snapshots = new Map();
  app.wss.prependListener("connection", (socket) => {
    assert.equal(socket.extensions, "");
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString());
      if (message.type === "move") received.push(Date.now());
    });
    const send = socket.send;
    socket.send = function (data, ...args) {
      const at = Date.now();
      const result = send.call(this, data, ...args);
      const offset = this._socket.bytesWritten;
      const packet = JSON.parse(data.toString());
      if (fieldSizes && packet.type === "state") fieldSizes.add(packet, Buffer.byteLength(data));
      const sequence = packet.stateSequence ?? packet.q;
      if (packet.type === "state" && Number.isSafeInteger(sequence))
        snapshots.set(sequence, { at, offset });
      return result;
    };
  });
  return { received, snapshots };
}

function transportBreakdown(samples, wire, releases) {
  const rows = samples.map((sample) => {
    const input = wire.received[sample.moveIndex - 1];
    const frame = wire.snapshots.get(sample.sequence);
    assert(
      Number.isFinite(input) && frame,
      `Missing input or state frame (move=${sample.moveIndex}/${wire.received.length} seq=${sample.sequence} captured=${wire.snapshots.size})`,
    );
    const release = releases.find((chunk) => chunk.end >= frame.offset);
    assert(release, "Missing downstream frame boundary");
    const row = {
      receiveToSnapshot: frame.at - input,
      snapshotToShaperExit: release.at - frame.at,
      shaperExitToDecode: sample.decodedWall - release.at,
    };
    assert(
      Object.values(row).every((ms) => ms >= -2),
      "Clock or byte alignment mismatch " + JSON.stringify(row),
    );
    return row;
  });
  return Object.fromEntries(Object.keys(rows[0]).map((key) => [key, stats(rows, key)]));
}

// A deliberate pause blocks this in-memory server while the browser keeps painting.
async function measureServerPause(page, pauseMs) {
  const snapshot = () =>
    page.evaluate(() => {
      const { frames, repeated, backwards, biggestRewindMs } = window.arenaLatency.playback;
      return { frames, repeated, backwards, biggestRewindMs };
    });
  const before = await snapshot();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pauseMs);
  await page.waitForTimeout(500);
  const after = await snapshot();
  return {
    pauseMs,
    frames: after.frames - before.frames,
    heldFrames: after.repeated - before.repeated,
    backwards: after.backwards - before.backwards,
    biggestRewindMs: after.biggestRewindMs,
  };
}

async function trial(browser, kbps, turns, clientFile, warmupMs, pauseMs) {
  let seed = 8723;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const arena = new Arena({ random, backgroundRandom: random });
  const center = { x: arena.world.width / 2, y: arena.world.height / 2 };
  arena.chooseSpawn = () => center;
  const app = createGameServer({ arena, testBots: { enabled: false } });
  let link, context, motion;
  try {
    app.httpServer.listen(0, "127.0.0.1");
    await once(app.httpServer, "listening");
    const fieldSizes = process.env.ARENA_LATENCY_BYTES === "1" ? measurePacketFields() : null;
    const wire =
      process.env.ARENA_LATENCY_TRACE === "1" || fieldSizes ? traceSocket(app, fieldSizes) : null;
    link = await startLink(app.httpServer.address().port, kbps, Boolean(wire));
    const auth = app.profiles.open(),
      profile = app.profiles.find(auth.token);
    profile.name = "Проверка управления";
    profile.personal = { nameSet: true, introPending: false, guidePending: false, gender: "male" };
    profile.loginReward = { date: loginRewardDay(Date.now()), day: 1 };
    context = await browser.newContext({ viewport: { width: 1000, height: 680 } });
    await context.addCookies([{ name: "sferorumiya_session", value: auth.token, url: link.url }]);
    await context.addInitScript(observeControls);
    const page = await context.newPage(),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/game-client.js*", (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: addObservers(fs.readFileSync(clientFile, "utf8")),
      }),
    );
    if (process.env.ARENA_LATENCY_MOTION) {
      const file = fs.readFileSync(process.env.ARENA_LATENCY_MOTION, "utf8");
      await page.route("**/shared/arena-motion.js*", (route) =>
        route.fulfill({ contentType: "application/javascript", body: file }),
      );
    }
    await page.goto(link.url);
    await page.waitForFunction(
      () => !window.KillexBoot?.active && !document.querySelector("#playButton").disabled,
    );
    const close = page.getByRole("button", { name: "Закрыть новости", exact: true });
    if (await close.isVisible()) await close.click();
    await page.locator("#playButton").click();
    await page.waitForFunction(
      () => document.body.dataset.screen === "arena" && window.arenaLatency.sent.stateAck > 5,
    );
    const actor = [...arena.players.values()].find((p) => p.profileId === profile.id);
    assert(actor);
    const initialLife = actor.spawnSerial;
    // Keep twelve nearby moving bodies in view and clear of the measured player's horizontal path.
    const neighbors = Array.from({ length: 12 }, (_, i) => {
      const p = arena.addPlayer(performance.now(), "probe-neighbor-" + i);
      const x = center.x - 280 + (i % 6) * 112,
        y = center.y + (i < 6 ? -200 : 200);
      p.x = p.targetX = x;
      p.y = p.targetY = y;
      return { p, x, y };
    });
    let t = 0;
    motion = setInterval(() => {
      for (const [i, { p, x, y }] of neighbors.entries())
        arena.handleInput(
          p.id,
          { type: "move", x: x + 40 * Math.sin(t + i), y },
          performance.now(),
        );
      t += 0.16;
    }, 75);
    await sleep(warmupMs);
    await page.evaluate(() => window.arenaLatency.begin());
    fieldSizes?.start();
    const startBytes = link.metrics.bytes,
      start = performance.now();
    for (let i = 0; i <= turns; i++) {
      const sign = i % 2 ? -1 : 1;
      await page.evaluate((s) => window.arenaLatency.arm(s), sign);
      await page.mouse.move(sign === 1 ? 820 : 180, 340);
      await page.waitForFunction((count) => window.arenaLatency.samples.length === count, i + 1, {
        timeout: 5000,
      });
      await sleep(91 + ((i * 19) % 62));
    }
    const packetBytes = fieldSizes?.finish();
    const durationMs = performance.now() - start,
      bytes = link.metrics.bytes - startBytes;
    const result = await page.evaluate(() => {
      const { samples, sent, playback, protocol } = window.arenaLatency;
      return { samples, sent, playback, protocol };
    });
    const samples = result.samples.slice(1);
    assert.equal(samples.length, turns);
    assert.equal(arena.players.size, 13);
    assert.equal(actor.spawnSerial, initialLife);
    assert.equal(arena.players.get(actor.id), actor);
    assert(samples.every((s) => s.sent >= 0 && s.decoded >= s.sent && s.drawn >= s.decoded));
    assert.deepEqual(errors, []);
    assert.equal(result.playback.backwards, 0);
    const playback = result.playback;
    const frameP95 = stats(
      playback.gaps.map((gap) => ({ gap })),
      "gap",
    ).p95;
    for (const sample of samples) sample.afterDecode = sample.drawn - sample.decoded;
    const serverPause = pauseMs ? await measureServerPause(page, pauseMs) : undefined;
    if (wire) assert.equal(link.metrics.upgrades, 1, "Expected a single measured WebSocket");
    const transportMs = wire ? transportBreakdown(samples, wire, link.metrics.releases) : undefined;
    for (const sample of samples) delete sample.decodedWall;
    return {
      serverPause,
      transportMs,
      packetBytes,
      downKbps: kbps,
      turns,
      actors: arena.players.size,
      protocol: result.protocol,
      durationMs,
      bytes,
      shaperInputKbps: (bytes * 8) / durationMs,
      pointerToSendMs: stats(samples, "sent"),
      pointerToDecodeMs: stats(samples, "decoded"),
      pointerToDrawMs: stats(samples, "drawn"),
      decodeToDrawMs: stats(samples, "afterDecode"),
      playback: {
        frames: playback.frames,
        repeated: playback.repeated,
        repeatedMs: playback.repeatedMs,
        frameP95,
      },
      sent: result.sent,
      samples,
    };
  } finally {
    clearInterval(motion);
    await context?.close();
    await link?.close();
    await app.close();
  }
}

async function main() {
  // Trial-only override. Each invocation starts an isolated game process.
  const { ArenaStateStream, MAX_IN_FLIGHT } = require(
    path.join(root, "src/server/arena/state-stream"),
  );
  const frameWindow = Number(process.env.ARENA_LATENCY_MAX_IN_FLIGHT || MAX_IN_FLIGHT);
  assert(Number.isSafeInteger(frameWindow) && frameWindow >= 1 && frameWindow <= MAX_IN_FLIGHT);
  if (frameWindow < MAX_IN_FLIGHT) {
    const canSend = ArenaStateStream.prototype.canSend;
    ArenaStateStream.prototype.canSend = function () {
      return (
        canSend.call(this) &&
        (!this.acknowledged || this.sequence - this.acknowledgedSequence < frameWindow)
      );
    };
  }
  const limits = (process.env.ARENA_LATENCY_LINKS || "0,256,256,0").split(",").map(Number);
  const turns = Number(process.env.ARENA_LATENCY_TURNS || 32);
  assert(limits.length && limits.every((n) => Number.isSafeInteger(n) && n >= 0));
  assert(Number.isSafeInteger(turns) && turns >= 4);
  const warmupMs = Number(process.env.ARENA_LATENCY_WARMUP_MS ?? 9000);
  const pauseMs = Number(process.env.ARENA_LATENCY_PAUSE_MS || 0);
  assert(Number.isSafeInteger(warmupMs) && warmupMs >= 0);
  assert(Number.isSafeInteger(pauseMs) && pauseMs >= 0 && pauseMs <= 2000);
  const engine = process.env.ARENA_LATENCY_ENGINE || "chromium";
  assert(["chromium", "firefox", "webkit"].includes(engine));
  const browser = await require("playwright-core")[engine].launch({
    ...(engine === "chromium" ? { channel: "chrome" } : {}),
    headless: true,
  });
  try {
    for (const limit of limits) {
      const result = await trial(
        browser,
        limit,
        turns,
        process.env.ARENA_LATENCY_CLIENT || path.join(root, "public/game-client.js"),
        warmupMs,
        pauseMs,
      );
      console.log(JSON.stringify({ maximumUnacknowledgedFrames: frameWindow, ...result }));
    }
  } finally {
    await browser.close();
  }
}
module.exports = { observeControls };
if (require.main === module) main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
