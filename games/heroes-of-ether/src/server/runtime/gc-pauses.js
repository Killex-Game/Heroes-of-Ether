"use strict";
const { PerformanceObserver } = require("node:perf_hooks");

const GC_BUCKET_SECONDS = Object.freeze([0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1]);

class GcPauses {
  constructor() {
    this.bins = new Float64Array(GC_BUCKET_SECONDS.length + 1);
    this.sumSeconds = 0;
    this.maxSeconds = 0;
  }
  start() {
    if (this.observer) return;
    this.observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) this.record(entry.duration);
    });
    this.observer.observe({ entryTypes: ["gc"] });
  }
  record(milliseconds) {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) return;
    const seconds = milliseconds / 1000;
    let bin = 0;
    while (bin < GC_BUCKET_SECONDS.length && seconds > GC_BUCKET_SECONDS[bin]) bin++;
    this.bins[bin]++;
    this.sumSeconds += seconds;
    this.maxSeconds = Math.max(this.maxSeconds, seconds);
  }
  snapshot() {
    let count = 0;
    const buckets = Array.from(this.bins, n => count += n);
    return { count, sumSeconds: this.sumSeconds, maxSeconds: this.maxSeconds, buckets };
  }
  close() {
    this.observer?.disconnect();
    this.observer = null;
  }
}
module.exports = { GcPauses, GC_BUCKET_SECONDS };
