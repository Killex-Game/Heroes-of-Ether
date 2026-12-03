"use strict";

const net = require("node:net");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { performance } = require("node:perf_hooks");

function linkSettings(env) {
  const values = [env.LOAD_LINK_DOWN_KBPS, env.LOAD_LINK_UP_KBPS, env.LOAD_LINK_RTT_MS];
  if (values.every(value => value === undefined)) return null;
  const [downKbps, upKbps, rttMs] = values.map(Number);
  if (!values.every(value => value !== undefined && String(value).trim() !== "") ||
      ![downKbps, upKbps].every(value => Number.isFinite(value) && value >= 1) ||
      !Number.isFinite(rttMs) || rttMs < 0 || rttMs > 60000) {
    throw Error("Set LOAD_LINK_DOWN_KBPS and LOAD_LINK_UP_KBPS to at least 1 and LOAD_LINK_RTT_MS to 0-60000.");
  }
  return { downKbps, upKbps, rttMs };
}

// One wake-up serves all directions that have bytes in transit. Idle clients
// own no timers. Each lane serializes ordered bytes at its own configured rate.
function scheduler() {
  const lanes = new Set();
  let timer, deadline = Infinity;
  function schedule(time) {
    if (time >= deadline) return;
    clearTimeout(timer);
    deadline = time;
    timer = setTimeout(pump, Math.max(0, Math.ceil(time - performance.now())));
  }
  function pump() {
    deadline = Infinity;
    const now = performance.now();
    let next = Infinity;
    for (const lane of lanes) {
      const time = lane.flush(now);
      if (time === Infinity) lanes.delete(lane);
      else next = Math.min(next, time);
    }
    schedule(next);
  }
  return {
    wake(lane, time) { lanes.add(lane); schedule(time); },
    remove(lane) {
      lanes.delete(lane);
      if (!lanes.size) { clearTimeout(timer); deadline = Infinity; }
    },
  };
}

function direction(source, sink, kbps, delayMs, clock, counts, key) {
  const resumeBytes = 32768, pauseBytes = 65536;
  let queue = [], head = 0, bytes = 0, tailTime = 0, blocked = false, closed = false;
  const lane = {
    flush(now) {
      if (closed || blocked) return Infinity;
      while (head < queue.length) {
        const { due, data } = queue[head];
        if (due > now) return due;
        head++;
        bytes -= data.length;
        counts[key] += data.length;
        blocked = !sink.write(data);
        if (bytes < resumeBytes && source.isPaused()) source.resume();
        if (blocked) return Infinity;
      }
      queue = [];
      head = 0;
      if (source.readableEnded && !sink.destroyed && !sink.writableEnded) sink.end();
      return Infinity;
    },
    close() { closed = true; queue = []; clock.remove(lane); },
  };
  function wake() {
    if (!blocked && !closed) clock.wake(lane, queue[head]?.due ?? performance.now());
  }
  source.on("data", chunk => {
    if (closed) return;
    if (head > 64) { queue = queue.slice(head); head = 0; }
    tailTime = Math.max(tailTime, performance.now() + delayMs);
    // Pace large TCP reads in MSS-sized slices to avoid artificial delays
    // from combining several WebSocket messages into one large local read.
    for (let offset = 0; offset < chunk.length; offset += 1460) {
      const data = chunk.subarray(offset, offset + 1460);
      tailTime += data.length * 8 / kbps;
      queue.push({ data, due: tailTime });
    }
    bytes += chunk.length;
    counts.maxQueuedBytesPerDirection = Math.max(counts.maxQueuedBytesPerDirection, bytes);
    if (bytes >= pauseBytes) source.pause();
    wake();
  });
  source.on("end", wake);
  sink.on("drain", () => { blocked = false; wake(); });
  return lane;
}

async function serve(port, settings) {
  const clock = scheduler(), pairs = new Set();
  const counts = { accepted: 0, downstreamBytes: 0, upstreamBytes: 0, maxQueuedBytesPerDirection: 0 };
  const server = net.createServer({ allowHalfOpen: true }, client => {
    const upstream = net.connect({ host: "127.0.0.1", port, allowHalfOpen: true });
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    counts.accepted++;
    const uplink = direction(client, upstream, settings.upKbps, settings.rttMs / 2, clock, counts, "upstreamBytes");
    const downlink = direction(upstream, client, settings.downKbps, settings.rttMs / 2, clock, counts, "downstreamBytes");
    function close() {
      if (!pairs.delete(close)) return;
      uplink.close(); downlink.close();
      client.destroy(); upstream.destroy();
    }
    pairs.add(close);
    for (const socket of [client, upstream]) {
      socket.on("error", close);
      socket.on("close", () => {
        if (!socket.readableEnded || (client.destroyed && upstream.destroyed)) close();
      });
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: server.address().port,
    stats: () => ({ ...counts, connections: pairs.size, sampledAt: performance.now(), cpu: process.cpuUsage() }),
    close() {
      for (const close of pairs) close();
      return new Promise(resolve => server.close(resolve));
    },
  };
}

async function start(port, settings) {
  const worker = fork(__filename, [String(port), JSON.stringify(settings)], { execArgv: [], stdio: ["ignore","ignore","inherit","ipc"] });
  const exited = new Promise(resolve => worker.once("exit", (code, signal) => resolve({ code, signal })));
  async function reply() {
    const result = await Promise.race([once(worker, "message").then(([value]) => value), exited]);
    if (Object.hasOwn(result, "code")) throw Error("Local link relay stopped: " + (result.signal || result.code));
    return result;
  }
  try {
    const ready = await reply();
    if (!Number.isInteger(ready.port)) throw Error("Local link relay did not bind");
    return {
      port: ready.port,
      async stats() { const answer = reply(); worker.send("stats"); return answer; },
      async close() { if (worker.connected) worker.disconnect(); await exited; },
    };
  } catch (error) {
    worker.kill();
    throw error;
  }
}

function interval(settings, before, after) {
  const elapsedMs = after.sampledAt - before.sampledAt;
  return {
    ...settings, elapsedMs, connections: after.connections, opened: after.accepted - before.accepted,
    downstreamBytes: after.downstreamBytes - before.downstreamBytes,
    upstreamBytes: after.upstreamBytes - before.upstreamBytes,
    maxQueuedBytesPerDirectionSinceStart: after.maxQueuedBytesPerDirection,
    relayCpuPercent: (after.cpu.user - before.cpu.user + after.cpu.system - before.cpu.system) / (elapsedMs * 10),
  };
}

module.exports = { linkSettings, start, interval };
if (require.main === module) {
  (async () => {
    const port = Number(process.argv[2]);
    if (!process.send || !Number.isInteger(port) || port < 1 || port > 65535) throw Error("Start the local relay from the arena benchmark");
    const proxy = await serve(port, JSON.parse(process.argv[3]));
    if (!process.connected) { await proxy.close(); return; }
    process.on("disconnect", () => proxy.close());
    process.on("message", command => { if (command === "stats") process.send(proxy.stats()); });
    process.send({ port: proxy.port });
  })().catch(error => { console.error(error.message); process.exitCode = 1; if (process.connected) process.disconnect(); });
}
