"use strict";
const { find:findGift, groups:giftGroups } = require("./gift-catalog");
const { BoosterError } = require("../boosters/booster-catalog");
const SHOWCASE_MS = 48 * 60 * 60 * 1000, PAGE_SIZE = 40;
// Old histories retain a newest-first suffix. Before trimming again, the
// writer pins these ordinals so expiry or clock changes cannot shift a fence.
const ordinal = (gift, row, index) => row.ordinal ?? gift.count - index;
const visible = (row, now) => row.at + SHOWCASE_MS > now;
const publicRow = (row, reportOrdinal) => ({
  ...(row.anonymous ? { anonymous: true, at: row.at }
    : { fromId: row.fromId, fromName: row.fromName, at: row.at }),
  expiresAt: row.at + SHOWCASE_MS,
  ...(row.message && { message:row.message }),
  ...(reportOrdinal && { reportOrdinal }),
});
function countSender(senders, row, limit) {
  const id = row.anonymous ? null : row.fromId;
  const current = senders.get(id);
  if (current) current.count++;
  else if (senders.size >= limit) return false;
  else senders.set(id, id ? { id, name: row.fromName, count: 1 } : { anonymous: true, count: 1 });
  return true;
}
function overview(social, now, privateView = false, recipient = false, world) {
  const shown = [], pending = [], notices = [];
  let remaining = PAGE_SIZE, total = 0;
  for (const gift of giftGroups(social)) {
    const info = findGift(world,gift.id); if (!info) continue;
    const history = []; let count = 0, unread = 0, latestAt = 0, nextExpiry = Infinity;
    const senders = privateView ? new Map() : null;
    let moreSenders = false;
    for (let i = 0; i < gift.history.length; i++) {
      const row = gift.history[i]; if (!visible(row, now)) continue;
      count++; latestAt = Math.max(latestAt, row.at); nextExpiry = Math.min(nextExpiry, row.at + SHOWCASE_MS);
      if (remaining > 0) { history.push(publicRow(row, recipient && ordinal(gift,row,i))); remaining--; }
      if (row.id && !row.readAt && ordinal(gift, row, i) > (gift.noticeThrough || 0)) {
        unread++;
        if (senders && !countSender(senders, row, 4)) moreSenders = true;
        if (notices.length < PAGE_SIZE) notices.push({ row, gift: info, reportOrdinal:ordinal(gift,row,i) });
      }
    }
    if (count) shown.push({ id: gift.id, count, info, history, through:gift.count, latestAt, nextExpiry,
      historyMore: count > history.length, effectUntil: social.giftEffects?.[gift.id] || 0 });
    if (unread) {
      pending.push({ gift: info, count: unread, through: gift.count,
        ...(senders && { senders: [...senders.values()], moreSenders }) });
      total += unread;
    }
  }
  return { gifts: shown, pending, total, notices };
}
function senderPage(profile, giftId, through, offset, now, world) {
  const gift = giftGroups(profile.social).find(g => g.id === giftId);
  if (!gift || !findGift(world,giftId)) throw new BoosterError("Подарок не найден.", 404);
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
function page(profile, giftId, before, now, recipient = false, offset = 0, unread = false, world) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new BoosterError("Неверная страница подарков.",400);
  const gift = giftGroups(profile.social).find(g => g.id === giftId), info = findGift(world,giftId);
  if (!info || !gift) throw new BoosterError("Подарок не найден.", 404);
  if (before !== null && (!/^[1-9]\d{0,15}$/.test(before) || !Number.isSafeInteger(Number(before))))
    throw new BoosterError("Неверная страница подарков.", 400);
  const boundary = before === null ? Infinity : Number(before), history = [];
  let last = null, more = false;
  for (let i = 0; i < gift.history.length; i++) {
    const row = gift.history[i], seq = ordinal(gift, row, i);
    if (seq >= boundary || !visible(row, now)) continue;
    if (unread && (!recipient || !row.id || row.readAt || seq <= (gift.noticeThrough || 0))) continue;
    if (offset > 0) { offset--; continue; }
    if (history.length === PAGE_SIZE) { more = true; break; }
    history.push(publicRow(row, recipient && seq)); last = seq;
  }
  return { gift: info, history, nextBefore: more ? last : null, serverNow: now };
}
function complaintEvidence(store, recipient, ref) {
  // Gift ordinals are scoped to this authenticated recipient and gift type.
  // Anonymous senders and the original message only travel over the admin channel.
  const gift = findGift(store.data,ref?.id);
  const group = gift && giftGroups(recipient.social).find(g => g.id === gift.id);
  if (!group || ref.recipientId!==recipient.id || !Number.isSafeInteger(ref.ordinal) || ref.ordinal < 1 || ref.ordinal > group.count)
    throw new BoosterError("Подарок не найден.",404);
  let lo=0, hi=group.history.length;
  while(lo<hi) {
    const mid=Math.floor((lo+hi)/2);
    if(ordinal(group,group.history[mid],mid)>ref.ordinal) lo=mid+1;
    else hi=mid;
  }
  const row=group.history[lo];
  if(!row || ordinal(group,row,lo)!==ref.ordinal || !visible(row,store.now()))
    throw new BoosterError("Подарок больше не доступен в витрине.",404);
  const entries=store.byId(row.fromId)?.transactions?.entries || [];
  const matches=e=>e.at===row.at && e.gift?.giftId===gift.id && e.gift.targetId===recipient.id &&
    Boolean(e.gift.anonymous)===Boolean(row.anonymous);
  let transaction;
  if(row.requestId) transaction=entries.findLast(e=>e.requestId===row.requestId && matches(e));
  else {
    // Historical rows lack the request ID. Preserve the delivered text if attribution is ambiguous.
    for(const e of entries) if(matches(e) &&
      require("../chat/profanity").censorProfanity(e.gift.message||"")===(row.message||"")) {
      if(transaction){transaction=null;break;}
      transaction=e;
    }
  }
  const currency = transaction?.gift.currency || gift.currency;
  return { id:gift.id, ordinal:ref.ordinal, receiptId:row.id || null, name:gift.name, icon:gift.icon,
    description:gift.description, at:row.at, senderId:row.fromId, senderName:row.fromName,
    recipientId:recipient.id, recipientName:transaction?.gift.targetName || recipient.name,
    anonymous:!!row.anonymous, message:row.message || "",
    ...(transaction && {originalMessage:transaction.gift.message || "", transactionId:transaction.id,
      price:transaction.before[currency]-transaction.after[currency], currency}) };
}
module.exports = { overview, page, senderPage, ordinal, SHOWCASE_MS, PAGE_SIZE, complaintEvidence };
