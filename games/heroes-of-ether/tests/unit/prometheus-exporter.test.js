"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { collect, render, routeDevice, start } = require("../../scripts/monitoring/prometheus-exporter.cjs");
const { MonitoringExport, projection } = require("../../src/server/admin/monitoring-export");

test("exports fresh finite aggregates and omits stale game series while host sampling continues", () => {
  const now = 100000;
  const game = projection(
    {
      capturedAt: now,
      memoryMiB: { resident: 12, heapTotal: 4, external: 2, arrayBuffers: 1 },
      tickWorkMs: { count: 2, p95: 5, p99: 8 },
      persistence: { queuedActions: 0, walRevision: 10 },
      online: { total: 0 },
      privateSecret: "player",
    },
    { revision: 8, connected: true, checkedAt: now - 1000, syncedAt: now - 8000 },
    now,
  );
  const sample = { game, host: { transmit: 24000, cpu: 8.5 }, at: now };
  const live = render(sample, now);
  assert.match(live, /killex_game_heap_total_bytes 4194304\n/);
  assert.match(live, /killex_game_external_bytes 2097152\n/);
  assert.match(live, /killex_game_array_buffers_bytes 1048576\n/);
  assert.match(live, /killex_tick_work_seconds\{quantile="0.95"\} 0.005\n/);
  assert.match(live, /killex_booster_queue_actions 0\n/);
  assert.match(live, /killex_database_pending_revisions 2\n/);
  assert.match(live, /killex_database_check_age_seconds 1\n/);
  assert.doesNotMatch(live, /player\n|NaN|undefined|Infinity/);
  const stale = render({ ...sample, at: now + 30000 }, now + 30000);
  assert.match(stale, /killex_network_transmit_bytes_total 24000\n/);
  assert.match(stale, /killex_game_metrics_available 0\n/);
  assert.doesNotMatch(stale, /killex_tick_work_seconds/);
  assert.equal(projection({ capturedAt: now + 10000 }, null, now), null);
  assert.match(
    render(
      { at: now, game: { capturedAt: now, metrics: { dbCheckAt: 0 / 0, secret: "never" } } },
      now,
    ),
    /killex_game_metrics_available 1\n/,
  );
});
test("uses exactly the active external default route with smallest metric", () => {
  const routes = [
    "lo 00000000 0 0001 0 0 0 00000000",
    "eth1 00000000 0 0003 0 0 10 00000000",
    "enp3s0 00000000 0 0003 0 0 4 00000000",
    "../other 00000000 0 0003 0 0 0 00000000",
    "tun0 00000000 0 0000 0 0 1 00000000",
  ].join("\n");
  assert.equal(routeDevice(routes), "enp3s0");
  assert.equal(routeDevice(""), undefined);
});
test("exports only available cgroup memory components even without a game snapshot", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "killex-memory-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const options = { cgroup: dir, routes: path.join(dir, "no-route"), file: path.join(dir, "no-snapshot") };
  const stat = path.join(dir, "memory.stat");
  await fs.writeFile(stat, "anon 8192\nfile 0\nkernel 1024\nfile_mapped 4096\n");
  const data = render(await collect(options));
  assert.match(data, /killex_game_cgroup_anon_bytes 8192\n/);
  assert.match(data, /killex_game_cgroup_file_bytes 0\n/);
  assert.match(data, /killex_game_cgroup_kernel_bytes 1024\n/);
  assert.doesNotMatch(data, /killex_game_heap_total_bytes/);
  await fs.writeFile(stat, "anon invalid\nfile 128\n");
  const partial = render(await collect(options));
  assert.match(partial, /killex_game_cgroup_file_bytes 128\n/);
  assert.doesNotMatch(partial, /killex_game_cgroup_(anon|kernel)_bytes/);
});
test("collector coalesces reads, publishes atomically and remains operational through a failed source", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "killex-metrics-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "game.json"),
    databaseFile = path.join(directory, "db.json");
  await fs.writeFile(databaseFile, '{"revision":5,"private":"hidden"}');
  let calls = 0,
    resolve;
  const e = new MonitoringExport({
    file,
    databaseFile,
    now: () => 50000,
    performance: () => {
      calls++;
      return new Promise((done) => (resolve = done));
    },
  });
  const a = e.sample(),
    b = e.sample();
  assert.equal(a, b);
  assert.equal(calls, 1);
  resolve({ capturedAt: 50000, arena: { parts: 4 }, owner: "private" });
  await a;
  const data = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(data.metrics.parts, 4);
  assert.doesNotMatch(JSON.stringify(data), /private|hidden/);
  e.performance = async () => {
    throw Error("offline");
  };
  await e.sample();
  assert.deepEqual(data, JSON.parse(await fs.readFile(file, "utf8")));
  await e.close();
  const server = await start({
    port: 0,
    file: path.join(directory, "missing"),
    routes: path.join(directory, "no-route"),
    cgroup: directory,
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  const response = await fetch(base + "/metrics");
  assert.equal(response.status, 200);
  assert.match(await response.text(), /killex_game_metrics_available 0\n/);
  assert.equal((await fetch(base + "/metrics", { method: "POST" })).status, 404);
  assert.equal((await fetch(base + "/")).status, 404);
});
