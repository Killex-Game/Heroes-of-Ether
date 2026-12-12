"use strict";
const { createHmac } = require('node:crypto');
const { verifyVkLaunchSignature } = require('./launch-signature');
const verified = new WeakSet();
const id = value => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;

// Current VK Games and linked OK Games use the signed vk_* launch contract.
// OK's vk_user_id can change when VK ID is linked; vk_ok_user_id is stable.
function verify(search, config, now = Date.now(), onReject) {
  if (!config || !id(config.vkAppId) || !Number.isFinite(now)) return null;
  const reject = reason => {
    if (onReject) onReject(reason);
    return null;
  };
  const p = verifyVkLaunchSignature(search, config.appSecret);
  if (!p) return reject('signature');
  if (p.vk_app_id !== config.vkAppId) return reject('app');
  if (!id(p.vk_user_id)) return reject('user');
  // Verify the exact signed string first. OK can supply a millisecond epoch.
  if (!p.vk_ts) return reject('missing-time');
  const milliseconds = p.vk_client === 'ok' && /^[1-9][0-9]{12}$/.test(p.vk_ts);
  if (!milliseconds && !/^[1-9][0-9]{0,10}$/.test(p.vk_ts)) return reject('timestamp');
  const age = now - Number(p.vk_ts) * (milliseconds ? 1 : 1000);
  if (age < -30000 || age > 300000) return reject(age < 0 ? 'future' : 'expired');
  let network = 'vk', userId = p.vk_user_id;
  if (p.vk_client === 'ok') {
    if (!id(config.okAppId) || p.vk_ok_app_id !== config.okAppId) return reject('ok-app');
    if (!id(p.vk_ok_user_id)) return reject('ok-user');
    network = 'ok'; userId = p.vk_ok_user_id;
  } else if ((p.vk_client && p.vk_client !== 'vk') || p.vk_ok_user_id || p.vk_ok_app_id || p.vk_original_vk_id) return reject('client');
  const identity = Object.freeze({ network, appId: config.vkAppId, userId,
    ...(network === 'ok' ? { okAppId: config.okAppId } : {}) });
  verified.add(identity);
  return identity;
}
function requireVerified(identity) {
  if (!verified.has(identity)) throw Error('PLATFORM_IDENTITY_NOT_VERIFIED');
  return identity;
}
function identityKey(identity) {
  return JSON.stringify(['heroether-social-v1', identity?.network, identity?.appId, identity?.okAppId || '', identity?.userId]);
}
function profileToken(identity, secret) {
  requireVerified(identity);
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret)) throw Error('PLATFORM_SESSION_SECRET_INVALID');
  // Separate persistent secret: rotating the provider app secret must not reset profiles.
  return createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(identityKey(identity))
    .digest('hex');
}
// Only fixed categories are logged. The requested client is an unverified hint.
const lastNotice = new Map();
function verifyRequest(search, config, now = Date.now()) {
  return verify(search, config, now, reason => {
    const ok = typeof search === 'string' && /(?:^|[?&])vk_(?:client=ok(?:&|$)|ok_app_id=)/.test(search);
    const key = (ok ? 'ok' : 'other') + ' ' + reason;
    const previous = lastNotice.get(key);
    if (previous !== undefined && now >= previous && now - previous < 30000) return;
    lastNotice.set(key, now);
    console.warn('PLATFORM_LAUNCH_REJECTED ' + key);
  });
}
module.exports = { verify, verifyRequest, requireVerified, profileToken, identityKey, id };
