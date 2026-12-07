"use strict";

// Waiting for a durable arena result must not retain an abandoned request.
// Expiring a waiter never cancels the journal write or changes its ordering.
class ArenaWriteWaiters {
  constructor({ limit = 1024, perTransport = 8, timeoutMs = 3000 } = {}) {
    if (![limit, perTransport, timeoutMs].every(n => Number.isSafeInteger(n) && n > 0))
      throw new RangeError("Invalid arena wait budget");
    Object.assign(this, { limit, perTransport, timeoutMs });
    this.byBatch = new WeakMap();
    this.byTransport = new WeakMap();
    this.pending = new Set();
    this.rejected = this.timedOut = this.disconnected = 0;
  }
  wait(batch, transport, resume) {
    if (!batch) return true;
    if (transport?.destroyed || (transport?.readyState !== undefined && transport.readyState !== 1 &&
        typeof transport.readyState === "number")) return false;
    const count = transport ? this.byTransport.get(transport) || 0 : 0;
    if (this.pending.size >= this.limit || count >= this.perTransport) {
      this.rejected++;
      return false;
    }
    let members = this.byBatch.get(batch);
    if (!members) this.byBatch.set(batch, members = new Set());
    return new Promise(resolve => {
      const finish = ok => {
        if (!this.pending.delete(finish)) return;
        members.delete(finish);
        if (!members.size) this.byBatch.delete(batch);
        clearTimeout(timer);
        if (transport) {
          transport.off("close", closed);
          const remaining = this.byTransport.get(transport) - 1;
          if (remaining) this.byTransport.set(transport, remaining);
          else this.byTransport.delete(transport);
        }
        resolve(ok);
      };
      const closed = () => { this.disconnected++; finish(false); };
      const timer = setTimeout(() => { this.timedOut++; finish(false); }, this.timeoutMs);
      this.pending.add(finish);
      members.add(finish);
      if (transport) {
        this.byTransport.set(transport, count + 1);
        transport.once("close", closed);
      }
      resume();
    });
  }
  finish(batch, ok) {
    const members = this.byBatch.get(batch);
    if (members) for (const resolve of members) resolve(ok);
  }
  close() {
    for (const resolve of this.pending) resolve(false);
  }
  stats() {
    return { pending: this.pending.size, rejected: this.rejected, timedOut: this.timedOut, disconnected: this.disconnected };
  }
}
module.exports = { ArenaWriteWaiters };
