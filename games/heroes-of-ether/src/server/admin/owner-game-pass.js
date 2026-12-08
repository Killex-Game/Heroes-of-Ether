"use strict";
const { randomBytes, createHash, createHmac, timingSafeEqual } = require("node:crypto");
const NAME = "killex_owner_game";
const digest = value => createHash("sha256").update(value).digest();

// Authenticate the nonce locally before looking up a live session in the control service.
function mac(key, nonce) {
  return createHmac("sha256", key).update("owner-game-v1:").update(nonce).digest("base64url");
}
function authentic(key, pass) {
  if (typeof pass !== "string" || !/^[\w-]{43}\.[\w-]{43}$/.test(pass)) return false;
  const [nonce, tag] = pass.split(".");
  return timingSafeEqual(Buffer.from(mac(key, nonce)), Buffer.from(tag));
}
function read(req) {
  const match = (req.headers.cookie || "").match(/(?:^|;\s*)killex_owner_game=([\w-]{43}(?:\.[\w-]{43})?)(?=;|$)/);
  return match?.[1];
}

function issue(access, req, res, key) {
  const secure = access.guardTransport(req);
  access.authorize(req);
  if (!access.ownerAuthenticated(req)) return false;
  const nonce = randomBytes(32).toString("base64url");
  const value = key ? nonce + "." + mac(key, nonce) : nonce;
  access.session.gamePass = digest(value);
  const seconds = Math.max(0, Math.floor((access.session.absolute - access.now()) / 1000));
  res.setHeader("Set-Cookie", NAME + "=" + value + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=" + seconds + (secure ? "; Secure" : ""));
  return true;
}

function valid(access, value) {
  const session = access.session, at = access.now();
  return !!(typeof value === "string" && /^[\w-]{43}(?:\.[\w-]{43})?$/.test(value) && session?.gamePass &&
    at < session.until && at < session.absolute && access.security.ownerValid(session) &&
    timingSafeEqual(session.gamePass, digest(value)));
}
module.exports = { read, issue, valid, authentic };
