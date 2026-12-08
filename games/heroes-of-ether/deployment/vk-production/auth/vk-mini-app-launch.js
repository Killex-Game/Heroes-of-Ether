"use strict";
const { verifyVkLaunchSignature } = require("../../../src/server/platform/launch-signature");
const verifiedIdentities = new WeakSet();
const positiveId = (value) => typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);

function verifyVkMiniAppLaunch(
  search,
  { secret, appId, now = Date.now(), maxAgeSeconds = 300, futureSkewSeconds = 30 } = {},
) {
  if (
    !positiveId(appId) ||
    !Number.isFinite(now) ||
    now < 0 ||
    !Number.isInteger(maxAgeSeconds) ||
    maxAgeSeconds < 1 ||
    maxAgeSeconds > 3600 ||
    !Number.isInteger(futureSkewSeconds) ||
    futureSkewSeconds < 0 ||
    futureSkewSeconds > 60
  )
    return null;
  const params = verifyVkLaunchSignature(search, secret);
  if (
    !params ||
    params.vk_app_id !== appId ||
    !positiveId(params.vk_user_id) ||
    !/^[1-9][0-9]{0,10}$/.test(params.vk_ts || "")
  )
    return null;
  const timestamp = Number(params.vk_ts);
  const age = now / 1000 - timestamp;
  if (age > maxAgeSeconds || age < -futureSkewSeconds) return null;
  const identity = Object.freeze({ provider: "vk-mini-apps", appId, userId: params.vk_user_id });
  verifiedIdentities.add(identity);
  return identity;
}

function requireVerifiedIdentity(identity) {
  if (!identity || !verifiedIdentities.has(identity)) {
    throw Object.assign(Error("AUTH_UNVERIFIED_IDENTITY"), { code: "AUTH_UNVERIFIED_IDENTITY" });
  }
  return identity;
}
module.exports = { verifyVkLaunchSignature, verifyVkMiniAppLaunch, requireVerifiedIdentity };
