"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { once } = require("node:events");
const { linkSettings, start } = require("../../scripts/benchmarks/room-link-proxy.cjs");

test("link shaping is opt-in and requires both rates and a round-trip delay", () => {
  assert.equal(linkSettings({}), null);
  assert.throws(() => linkSettings({ LOAD_LINK_DOWN_KBPS: "600" }));
  const env = { LOAD_LINK_DOWN_KBPS: "600", LOAD_LINK_UP_KBPS: "128", LOAD_LINK_RTT_MS: "40" };
  assert.deepEqual(linkSettings(env), { downKbps: 600, upKbps: 128, rttMs: 40 });
  for (const value of ["", "0", "-1", "Infinity"]) assert.throws(() => linkSettings({ ...env, LOAD_LINK_DOWN_KBPS: value }));
});

test("independent connections receive every byte in order, including data after a request half-close", async t => {
  const body = Buffer.from(Array.from({ length: 131072 }, (_, i) => i % 251));
  const app = net.createServer({ allowHalfOpen: true }, socket => {
    const chunks = [];
    socket.on("data", chunk => chunks.push(chunk));
    socket.on("end", () => socket.end(Buffer.concat(chunks)));
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => new Promise(resolve => app.close(resolve)));
  const relay = await start(app.address().port, { downKbps: 6000, upKbps: 8000, rttMs: 40 });
  t.after(() => relay.close());
  const before = performance.now();
  await Promise.all([body, Buffer.from("Проверка")].map(async payload => {
    const client = net.connect(relay.port, "127.0.0.1");
    const received = [];
    client.on("data", data => received.push(data));
    const done = once(client, "end");
    client.end(payload);
    await done;
    assert.deepEqual(Buffer.concat(received), payload);
  }));
  // A 131072-byte response alone takes 174 ms at 6000 Kbit/s.
  assert(performance.now() - before >= 165);
  const info = await relay.stats();
  assert.equal(info.accepted, 2);
  assert.equal(info.downstreamBytes, body.length + Buffer.byteLength("Проверка"));
  assert.equal(info.upstreamBytes, info.downstreamBytes);
  assert(info.maxQueuedBytesPerDirection >= 65536);
});

test("stopping a relay releases a slow queued connection immediately", { timeout: 5000 }, async () => {
  const app = net.createServer(socket => socket.on("error", () => {}));
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const relay = await start(app.address().port, { downKbps: 1, upKbps: 1, rttMs: 500 });
  const client = net.connect(relay.port, "127.0.0.1");
  client.on("error", () => {});
  try {
    await once(client, "connect"); client.write(Buffer.alloc(16000));
    await relay.close();
  } finally {
    client.destroy();
    await new Promise(resolve => app.close(resolve));
  }
});
