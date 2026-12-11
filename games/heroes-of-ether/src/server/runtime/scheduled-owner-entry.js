"use strict";
const passCookie = require("../admin/owner-game-pass");

// Bind a validated control-panel pass to the existing owner profile.
class ScheduledOwnerEntry {
  constructor(maintenance, access, profiles, now, platformOnly = false) {
    Object.assign(this, {maintenance, access, profiles, now, platformOnly});
    this.requestTokens = new WeakMap();
    this.window = null;
    this.grant = null;
  }
  reset() { this.window = null; this.grant = null; }
  eligible() {
    if (this.maintenance.manual || this.maintenance.held || this.maintenance.automatic?.length) return false;
    const window = this.maintenance.desired();
    return window ? window.mode === "maintenance" : this.platformOnly;
  }
  valid() { return !!this.grant && this.now() < this.grant.until && this.eligible(); }
  permitsToken(token) { return !!token && this.grant?.token === token && this.valid(); }
  permits(req) {
    return this.grant?.pass === passCookie.read(req) && this.valid();
  }
  async admit(req) {
    const pass = passCookie.read(req);
    if (!pass || !this.eligible()) return false;
    if (!this.access.ownerId) return false;
    if (this.permits(req)) {
      this.requestTokens.set(req, this.grant.token);
      return true;
    }
    const window = this.window ||= {};
    const allowed = await this.check(pass);
    if (!allowed || this.window !== window || !this.eligible()) return false;
    if (!this.profiles.byId(this.access.ownerId)) return false;
    const token = this.profiles.ownerGameToken();
    this.requestTokens.set(req, token);
    this.grant = {pass, token, until:this.now() + 4000};
    return true;
  }
  async check(pass) {
    try {
      return this.access.checkGamePass ? await this.access.checkGamePass(pass) : passCookie.valid(this.access, pass);
    } catch { return false; }
  }
  async refresh() {
    const grant = this.grant;
    if (!grant || this.checking) return;
    this.checking = true;
    try {
      const allowed = this.eligible() && await this.check(grant.pass);
      if (this.grant === grant) {
        if (allowed) grant.until = this.now() + 4000;
        else this.reset();
      }
    } finally { this.checking = false; }
  }
}
module.exports = { ScheduledOwnerEntry };
