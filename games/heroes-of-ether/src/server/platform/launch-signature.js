"use strict";
const { createHmac, timingSafeEqual } = require("node:crypto");
function parseLaunch(search) {
  if (typeof search !== "string" || Buffer.byteLength(search) > 8192) return null;
  const pairs = search.replace(/^\?/, "").split("&");
  if (!pairs.length || pairs.length > 64) return null;
  const params = new Map();
  for (const pair of pairs) {
    const equals = pair.indexOf("=");
    if (equals < 1) return null;
    const decode = (value) => decodeURIComponent(value.replace(/\+/g, " "));
    const key = decode(pair.slice(0, equals));
    const value = decode(pair.slice(equals + 1));
    if (!/^[a-zA-Z0-9_]+$/.test(key) || params.has(key)) return null;
    params.set(key, value);
  }
  return params;
}

// Signature verification alone is not authentication: app, age and user checks
// below are required before issuing the opaque verified identity.
function verifyVkLaunchSignature(search, secret) {
  if (typeof secret !== "string" || !secret) return null;
  try {
    const params = parseLaunch(search);
    const sign = params?.get("sign");
    if (!sign || !/^[A-Za-z0-9_-]{43}$/.test(sign)) return null;
    const signedKeys = [...params.keys()].filter((key) => key.startsWith("vk_")).sort();
    if (!signedKeys.length) return null;
    const canonical = signedKeys
      .map((key) => `${key}=${encodeURIComponent(params.get(key))}`)
      .join("&");
    const expected = createHmac("sha256", secret).update(canonical).digest();
    const received = Buffer.from(sign, "base64url");
    if (received.length !== expected.length || received.toString("base64url") !== sign) return null;
    if (!timingSafeEqual(received, expected)) return null;
    // Unsigned parameters must never become identity / permissions.
    return Object.freeze(Object.fromEntries(signedKeys.map((key) => [key, params.get(key)])));
  } catch (_) {
    return null;
  }
}

module.exports = { verifyVkLaunchSignature };
