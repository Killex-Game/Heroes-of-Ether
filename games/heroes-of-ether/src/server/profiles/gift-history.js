"use strict";
const { gifts } = require("./gift-catalog");
const { BoosterError } = require("../boosters/booster-catalog");
const SHOWCASE_MS = 48 * 60 * 60 * 1000, PAGE_SIZE = 40;
const catalog = new Map(gifts.map(g => [g.id, g]));
// Old histories retain a newest-first suffix. Before trimming again, the
// writer pins these ordinals so expiry or clock changes cannot shift a fence.
const ordinal = (gift, row, index) => row.ordinal ?? gift.count - index;
const visible = (row, now) => row.at + SHOWCASE_MS > now;
const publicRow = row => ({
  ...(row.anonymous ? { anonymous: true, at: row.at }
    : { fromId: row.fromId, fromName: row.fromName, at: row.at }),
  expiresAt: row.at + SHOWCASE_MS,
});
function countSender(senders, row, limit) {
  const id = row.anonymous ? null : row.fromId;
  const current = senders.get(id);
  if (current) current.count++;
  else if (senders.size >= limit) return false;
  else senders.set(id, id ? { id, name: row.fromName, count: 1 } : { anonymous: true, count: 1 });
  return true;
}
function overview(social, now, privateView = false) {
  const shown = [], pending = [], notices = [];
  let remaining = PAGE_SIZE, total = 0;
  for (const gift of social?.gifts || []) {
    const info = catalog.get(gift.id); if (!info) continue;
    const history = []; let count = 0, unread = 0, latestAt = 0, nextExpiry = Infinity;
    const senders = privateView ? new Map() : null;
    let moreSenders = false;
    for (let i = 0; i < gift.history.length; i++) {
      const row = gift.history[i]; if (!visible(row, now)) continue;
      count++; latestAt = Math.max(latestAt, row.at); nextExpiry = Math.min(nextExpiry, row.at + SHOWCASE_MS);
      if (remaining > 0) { history.push(publicRow(row)); remaining--; }
      if (row.id && !row.readAt && ordinal(gift, row, i) > (gift.noticeThrough || 0)) {
        unread++;
        if (senders && !countSender(senders, row, 4)) moreSenders = true;
        if (notices.length < PAGE_SIZE) notices.push({ row, gift: info });
      }
    }
    if (count) shown.push({ id: gift.id, count, info, history, latestAt, nextExpiry,
      historyMore: count > history.length, effectUntil: social.giftEffects?.[gift.id] || 0 });
    if (unread) {
      pending.push({ gift: info, count: unread, through: gift.count,
        ...(senders && { senders: [...senders.values()], moreSenders }) });
      total += unread;
    }
  }
  return { gifts: shown, pending, total, notices };
}
function senderPage(profile, giftId, through, offset, now) {
  const gift = profile.social?.gifts?.find(g => g.id === giftId);
  if (!gift || !catalog.has(giftId)) throw new BoosterError("Подарок не найден.", 404);
  if (!Number.isSafeInteger(through) || through < 1 || through > gift.count ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > through)
    throw new BoosterError("Неверная страница отправителей.", 400);
  const senders = new Map();
  let more = false;
  for (let i = 0; i < gift.history.length; i++) {
    const row = gift.history[i], n = ordinal(gift, row, i);
    if (n <= (gift.noticeThrough || 0)) break;
    if (n > through || !row.id || row.readAt || !visible(row, now)) continue;
    if (!countSender(senders, row, offset + PAGE_SIZE)) more = true;
  }
  return { senders: [...senders.values()].slice(offset), nextOffset: more ? offset + PAGE_SIZE : null };
}
function page(profile, giftId, before, now, recipient = false) {
  const gift = profile.social?.gifts.find(g => g.id === giftId);
  if (!catalog.has(giftId) || !gift) throw new BoosterError("Подарок не найден.", 404);
  if (before !== null && (!/^[1-9]\d{0,15}$/.test(before) || !Number.isSafeInteger(Number(before))))
    throw new BoosterError("Неверная страница подарков.", 400);
  const boundary = before === null ? Infinity : Number(before), history = [];
  let last = null, more = false;
  for (let i = 0; i < gift.history.length; i++) {
    const row = gift.history[i], seq = ordinal(gift, row, i);
    if (seq >= boundary || !visible(row, now)) continue;
    if (history.length === PAGE_SIZE) { more = true; break; }
    history.push({ ...publicRow(row), ...(recipient && row.message ? {message:row.message} : {}) }); last = seq;
  }
  return { gift: catalog.get(giftId), history, nextBefore: more ? last : null, serverNow: now };
}
module.exports = { overview, page, senderPage, ordinal, SHOWCASE_MS, PAGE_SIZE };
