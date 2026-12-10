"use strict";

// Benchmark telemetry only. Keep the original admitted peers as denominator,
// even when no frame ever arrives or a disconnect hides the final gap.
const DEFAULT_MAX_AGE_MS = 150;
function noteClose(peer, code, at) {
  const closeCategories = {1000:"normal",1001:"going-away",1006:"abnormal",1008:"policy",1011:"server-error"};
  peer.transportClose = { at, reason: closeCategories[code] || "other" };
}
function summarize(peers, observedAt, phaseStart, maxAgeMs = DEFAULT_MAX_AGE_MS) {
  const result = { admitted: peers.length, open: 0, fresh: 0, stale: 0,
    disconnected: 0, neverReceived: 0, unservedOpen: 0,
    maxAgeMs, oldestSilenceMs: 0, firstCloseMs: null, closes: {} };
  for (const peer of peers) {
    const hasFrame = Number.isFinite(peer.last) && peer.last >= phaseStart && peer.last <= observedAt;
    const age = Math.max(0, observedAt - (hasFrame ? peer.last : phaseStart));
    result.oldestSilenceMs = Math.max(result.oldestSilenceMs, age);
    if (!hasFrame) result.neverReceived++;
    if (peer.ws.readyState !== 1) {
      result.disconnected++;
      const close = peer.transportClose;
      if (close && close.at >= phaseStart && close.at <= observedAt) {
        const offset = close.at - phaseStart;
        result.firstCloseMs = result.firstCloseMs === null ? offset : Math.min(result.firstCloseMs, offset);
        result.closes[close.reason] = (result.closes[close.reason] || 0) + 1;
      }
      continue;
    }
    result.open++;
    if (!hasFrame) result.unservedOpen++;
    else if (age <= maxAgeMs) result.fresh++;
    else result.stale++;
  }
  return result;
}
function combine(rows) {
  if (!rows.length) return null;
  const result = { ...rows[0], closes: { ...rows[0].closes } };
  for (const row of rows.slice(1)) {
    if (row.maxAgeMs !== result.maxAgeMs) throw Error("Inconsistent benchmark freshness targets");
    for (const key of ["admitted","open","fresh","stale","disconnected","neverReceived","unservedOpen"])
      result[key] += row[key];
    result.oldestSilenceMs = Math.max(result.oldestSilenceMs, row.oldestSilenceMs);
    if (row.firstCloseMs !== null)
      result.firstCloseMs = result.firstCloseMs === null ? row.firstCloseMs : Math.min(result.firstCloseMs, row.firstCloseMs);
    for (const [reason, count] of Object.entries(row.closes))
      result.closes[reason] = (result.closes[reason] || 0) + count;
  }
  return result;
}
module.exports = { summarize, combine, noteClose };
