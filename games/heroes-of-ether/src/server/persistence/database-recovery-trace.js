"use strict";

// Diagnostics are independent of the acknowledged revision and the admission gate.
class DatabaseRecoveryTrace {
  constructor(write = record => console.info("PostgreSQL recovery " + JSON.stringify(record)), now = Date.now) {
    this.write = write;
    this.now = now;
  }
  begin() {
    this.attemptAt = this.now();
    this.phase = null;
    this.timings = {};
    if (this.incident) this.incident.attempts++;
  }
  enter(phase) {
    if (!this.timings) this.begin();
    const now = this.now();
    if (this.phase) this.timings[this.phase] = (this.timings[this.phase] || 0) + Math.max(0, now - this.phaseAt);
    this.phaseAt = now;
    this.phase = phase;
    if (phase === "remote_read" && this.incident && !this.incident.reconnectedAt) this.incident.reconnectedAt = now;
  }
  failed(code, driverCode) {
    const at = this.now();
    const phase = this.phase || "idle";
    this.enter(phase);
    this.incident ??= { startedAt: at, lastConfirmedAt: this.lastConfirmedAt ?? null, attempts: 1 };
    const failure = { at, phase, code, ...(driverCode ? { driverCode } : {}), timingsMs: { ...this.timings } };
    this.incident.firstFailure ??= failure;
    this.incident.lastFailure = failure;
    this.write({ event: "failure", startedAt: this.incident.startedAt, lastConfirmedAt: this.incident.lastConfirmedAt,
      attempt: this.incident.attempts, ...failure });
  }
  confirmed(at) {
    this.lastConfirmedAt = at;
    if (!this.incident) return;
    this.enter(null);
    this.lastRecovery = { ...this.incident, confirmedAt: at, durationMs: Math.max(0, at - this.incident.startedAt),
      timingsMs: { ...this.timings } };
    this.write({ event: "recovered", ...this.lastRecovery });
    this.incident = null;
  }
}
module.exports = { DatabaseRecoveryTrace };
