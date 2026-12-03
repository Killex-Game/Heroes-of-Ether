"use strict";
const { BoosterError } = require("../boosters/booster-catalog");

// The read-only forward is bound to loopback by the local monitoring service.
const ORIGIN = "http://127.0.0.1:19398";
const RANGES = new Map([
  ["1h", [3600, 15]], ["6h", [21600, 60]], ["24h", [86400, 300]],
  ["7d", [604800, 1800]], ["14d", [1209600, 3600]],
]);
const serverMetrics = [
  ["online", "killex_players_online", 1],
  ["tick", "killex_tick_work_seconds", 1000, 'quantile="0.95"'],
  ["gap", "killex_tick_interval_seconds", 1000, 'quantile="0.95"'],
  ["loop", "killex_event_loop_delay_seconds", 1000, 'quantile="0.99"'],
  ["network", "killex_network_transmit_bytes_total", 8e-6, "", true],
  ["cpu", "killex_game_cpu_seconds_total", 100, "", true],
  ["memory", "killex_game_resident_bytes", 1 / 1048576],
  ["gc", "killex_gc_pause_seconds_bucket", 1000, "", "histogram"],
  ["queue", "killex_booster_queue_actions", 1],
  ["saving", "killex_save_pending_bytes", 1 / 1048576],
  ["database", "killex_database_check_age_seconds", 1],
];
const views = new Set(["server","ordinary","joker","winter","lobby"]);
function metricsFor(view) {
  if (view === "server") return serverMetrics;
  const arena = `arena="${view}"`;
  const actions = view === "lobby" ? ["chat","gift","treasury"] : ["split","feed","booster","chat","join"];
  const timeKinds = view === "lobby" ? ["chat","gift","treasury"] : ["state","raf","first","reconnect","chat"];
  if (view === "joker" || view === "winter") { actions.push("reward"); timeKinds.push("reward"); }
  return [
    ...(view === "lobby" ? [] : [
      ["rooms","killex_room_count",1,arena], ["players","killex_room_players",1,arena],
      ["parts","killex_room_parts",1,arena], ["projectiles","killex_room_projectiles",1,arena],
      ["written","killex_room_socket_written_bytes_total",8e-6,arena,true],
      ["buffered","killex_room_socket_buffered_bytes",1/1024,arena],
      ["deliveries","killex_chat_deliveries_total",60,arena,true],
    ]),
    ...actions.map(key=>[key,"killex_actions_total",60,`${arena},action="${key}"`,true]),
    ...timeKinds.map(key=>[key+"Ms","killex_scenario_duration_seconds_bucket",1000,`${arena},kind="${key}"`,"histogram"]),
  ];
}
const panel = (key, expression) => `label_replace((${expression}), "panel", "${key}", "", "")`;
const selector = (metric, labels) => `${metric}{job="killex"${labels ? "," + labels : ""}}`;
function rangeQuery(step, metrics) {
  return metrics.map(([key, metric, multiplier, labels, counter]) => {
    const window = counter ? Math.max(60, step) : step;
    const samples = `${selector(metric, labels)}[${window}s]`;
    const calculation = counter === "histogram" ? `histogram_quantile(0.95, sum by (le) (rate(${samples})))`
      : counter ? `rate(${samples})` : `max_over_time(${samples})`;
    return panel(key, `max(${calculation}) * ${multiplier}`);
  }).join(" or ");
}
const alerts = new Map([
  ["KillexExporterUnavailable","exporter"], ["KillexGameSnapshotStale","stale"],
  ["KillexTickBudget","tick"], ["KillexNetworkApproachingLimit","bandwidth"],
  ["KillexDatabaseUnhealthy","database"],
]);
const statusQuery = [
  panel("scraping", 'max(up{job="killex"})'),
  panel("checked", 'max(timestamp(up{job="killex"}))'),
  panel("game", "max(" + selector("killex_game_metrics_available") + ")"),
  panel("sampleAt", "time() - min(" + selector("killex_game_snapshot_age_seconds") + ")"),
  panel("alarm", `max by (alertname) (ALERTS{alertstate="firing",alertname=~"${[...alerts.keys()].join("|")}"})`),
].join(" or ");

async function prometheus(path, params, signal) {
  const url = new URL(path, ORIGIN);
  url.search = new URLSearchParams({ ...params, timeout: "4s", limit: "20" });
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok) { await response.body?.cancel(); throw Error("Metrics service unavailable"); }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 512 * 1024) throw Error("Metrics response too large");
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (data.status !== "success" || !Array.isArray(data.data?.result) || data.data.result.length > 20)
    throw Error("Invalid metrics response");
  return data.data;
}

class PerformanceHistory {
  constructor({ now = Date.now, query = prometheus } = {}) {
    this.now = now;
    this.query = query;
    this.cache = new Map();
    this.pending = new Map();
  }
  async get(search) {
    const range = search.get("range") || "1h", view = search.get("view") || "server";
    if (!RANGES.has(range) || !views.has(view) || Array.from(search.keys()).some(key => !["range","view"].includes(key)) ||
        search.getAll("range").length > 1 || search.getAll("view").length > 1)
      throw new BoosterError("Выбери доступный период мониторинга.", 400);
    const key = view + "/" + range, cached = this.cache.get(key);
    if (cached && this.now() - cached.at < (range === "1h" ? 15000 : 60000)) return cached;
    if (this.pending.has(key)) return this.pending.get(key);
    const task = this.load(range,view).then(value => {
      this.cache.set(key, value);
      return value;
    }).catch(() => {
      throw new BoosterError("Нет связи с хранилищем метрик. Повторим запрос автоматически.", 503);
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, task);
    return task;
  }
  async load(range, view) {
    const [duration, step] = RANGES.get(range), metrics = metricsFor(view);
    const at = this.now(), end = Math.floor(at / 1000), start = end - duration;
    const signal = AbortSignal.timeout(5500);
    const [historical, current] = await Promise.all([
      this.query("/api/v1/query_range", { query: rangeQuery(step,metrics), start, end, step }, signal),
      this.query("/api/v1/query", { query: statusQuery }, signal),
    ]);
    if (historical.resultType !== "matrix" || current.resultType !== "vector")
      throw Error("Invalid metrics result type");
    const series = {};
    for (const row of historical.result) {
      const key = row.metric?.panel;
      if (!metrics.some(([id]) => id === key) || !Array.isArray(row.values)) continue;
      if (row.values.length > Math.ceil(duration / step) + 1) throw Error("Unexpected number of samples");
      series[key] = [];
      for (const [t, value] of row.values) {
        const n = Number(value);
        if (Number.isFinite(t) && t >= start && t <= end && Number.isFinite(n) && n >= 0)
          series[key].push([t, n]);
      }
    }
    const status = {}, alarms = [];
    for (const row of current.result) {
      const key = row.metric?.panel, value = Number(row.value?.[1]);
      if (["scraping", "checked", "game", "sampleAt"].includes(key) && Number.isFinite(value))
        status[key] = value;
      if (key === "alarm" && value === 1 && alerts.has(row.metric.alertname))
        alarms.push(alerts.get(row.metric.alertname));
    }
    return { at, start, end, step, series, status, alarms };
  }
}
module.exports = { PerformanceHistory };
