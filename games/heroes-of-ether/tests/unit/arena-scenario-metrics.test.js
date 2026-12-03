"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const { EventEmitter } = require("node:events");
const { ScenarioMetrics, project } = require("../../src/server/runtime/scenario-metrics");
const { histogram, add } = require("../../public/shared/arena-sample");
const { render } = require("../../scripts/monitoring/prometheus-exporter.cjs");
const { projection } = require("../../src/server/admin/monitoring-export");

test("room counts and socket byte counters include closed connections once", () => {
  const scenarios = new ScenarioMetrics(),
    ws = new EventEmitter(),
    socket = { bytesWritten: 100 };
  ws.bufferedAmount = 4;
  scenarios.socket("ordinary", ws, socket);
  socket.bytesWritten += 280;
  scenarios.chat("ordinary", 3, 21);
  const rooms = [
    {
      arena: {
        combat: { shots: [1, 2] },
        players: new Map([
          [1, { parts: [1, 2, 3] }],
          [2, { dead: true }],
        ]),
      },
    },
  ];
  const boss = [
    {
      physics: {
        combat: { shots: [1] },
        players: new Map([
          [1, { parts: [1] }],
          [2, { abandoned: true }],
        ]),
      },
    },
  ];
  const data = scenarios.snapshot(rooms, boss);
  assert.equal(data.ordinary.rooms, 1);
  assert.equal(data.ordinary.players, 1);
  assert.equal(data.ordinary.parts, 3);
  assert.equal(data.joker.projectiles, 1);
  assert.equal(data.joker.parts, 1);
  assert.equal(data.ordinary.socketBytes, 280);
  assert.equal(data.ordinary.bufferedBytes, 4);
  assert.equal(data.ordinary.chatDeliveries, 3);
  assert.equal(data.ordinary.actions.chat, 1);
  ws.emit("close");
  socket.bytesWritten += 200;
  ws.emit("close");
  assert.equal(scenarios.snapshot(rooms, boss).ordinary.socketBytes, 280);
  assert.equal(data.ordinary.bufferedBytes, 0);
  assert.equal(data.ordinary.actions.join, 1);
});

test("client telemetry uses bounded fixed buckets and discards duplicate, oversized and inconsistent samples", () => {
  const metrics = new ScenarioMetrics(),
    ws = {};
  const raf = histogram(),
    state = histogram();
  add(raf, 16);
  add(raf, 50);
  add(state, 52);
  const p = { type: "clientTiming", raf, state };
  const mode = "joker";
  metrics.client(mode, ws, { type: "clientTiming", first: 77, reconnect: true }, 1000);
  metrics.client(mode, ws, { type: "clientTiming", first: 3, reconnect: false }, 1001);
  metrics.client(mode, ws, p, 2000);
  metrics.client(mode, ws, p, 2100);
  metrics.client(mode, ws, { ...p, raf: { bins: [...raf.bins], sum: 90001 } }, 32000);
  metrics.client(mode, ws, { ...p, raf: { bins: [0, 0, 0, 0, 0, 0, 0, 0, 2], sum: 5 } }, 32000);
  metrics.client(mode, ws, { ...p, hidden: "private" }, 32000);
  metrics.client(mode, ws, p, 32001);
  const stateData = project({ ...metrics.data, spoof: { id: "never" } });
  assert.equal(stateData.joker.timings.raf.sum, 132);
  assert.equal(stateData.joker.timings.state.sum, 104);
  assert.equal(stateData.joker.timings.reconnect.sum, 77);
  assert.equal(stateData.joker.timings.first.sum, 0);
  assert.equal(stateData.ordinary.timings.raf.sum, 0);
  assert.equal(stateData.spoof, undefined);
  const m = render(
    { game: { capturedAt: 1000, metrics: { scenarios: stateData } }, at: 1000 },
    1000,
  );
  assert.match(
    m,
    /killex_scenario_duration_seconds_bucket\{arena="joker",kind="raf",le="0.016"\} 2\n/,
  );
  assert.match(m, /killex_scenario_duration_seconds_count\{arena="joker",kind="raf"\} 4\n/);
  assert.match(m, /killex_scenario_duration_seconds_sum\{arena="joker",kind="raf"\} 0.132\n/);
  assert.equal(m.split("# TYPE killex_scenario_duration_seconds histogram").length, 2);
});

test("GC publishes cumulative buckets and database lock observations expire independently", () => {
  const now = 100000;
  const gc = {
    count: 4,
    sumSeconds: 0.11,
    maxSeconds: 0.06,
    buckets: [0, 0, 1, 2, 3, 4, 4, 4, 4, 4],
  };
  const perf = {
    capturedAt: now,
    gc,
    database: {
      metrics: {
        contention: { sampledAt: now - 85000, waiters: 3, oldestWaitSeconds: 1.2, deadlocks: 1 },
        read: 7,
      },
    },
  };
  const game = projection(perf, null, now),
    sample = { at: now, game };
  const m = render(sample, now);
  assert.match(m, /killex_gc_pause_seconds_bucket\{le="\+Inf"\} 4\n/);
  assert.match(m, /killex_gc_pause_seconds_sum 0.11\n/);
  assert.match(m, /killex_db_lock_waiters 3\n/);
  assert.match(m, /killex_database_operations_total\{kind="read"\} 7\n/);
  assert.doesNotMatch(render(sample, now + 7000), /killex_db_lock_waiters/);
  assert.equal(projection({ ...perf, gc: { ...gc, count: 5 } }, null, now).metrics.gc, undefined);
});

test("visible browser frames exclude hidden-tab gaps and disconnect releases document listener", () => {
  const window = {},
    visibility = new Set(),
    sent = [];
  let t = 0,
    onClose;
  const document = {
    hidden: false,
    addEventListener: (_, fn) => visibility.add(fn),
    removeEventListener: (_, fn) => visibility.delete(fn),
  };
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    addEventListener: (_, fn) => (onClose = fn),
    send: (raw) => sent.push(JSON.parse(raw)),
  };
  const source = fs.readFileSync(require.resolve("../../public/shared/arena-sample"), "utf8");
  vm.runInNewContext(source, {
    window,
    document,
    Math: Object.assign(Object.create(Math), { random: () => 0 }),
    performance: { now: () => t },
  });
  const sample = window.KillexArenaSample.start(socket, true);
  t = 10;
  sample.state();
  sample.raf(t);
  t = 27;
  sample.raf(t);
  sample.state();
  document.hidden = true;
  visibility.forEach((fn) => fn());
  t = 30010;
  sample.raf(t);
  sample.state();
  assert.equal(sent.length, 1);
  document.hidden = false;
  visibility.forEach((fn) => fn());
  t = 30020;
  sample.raf(t);
  sample.state();
  assert.deepEqual(sent[0], { type: "clientTiming", first: 10, reconnect: true });
  assert.equal(sent[1].raf.sum, 17);
  assert.equal(sent[1].state.sum, 17);
  onClose();
  assert.equal(visibility.size, 0);
});
