"use strict";
const { createHash } = require("node:crypto");
const { BoosterError } = require("../../boosters/booster-catalog");
const { cakesPerPresent } = require("../../../../public/shared/winter-bustle");

const count = n => Number.isSafeInteger(n) && n >= 0;
function valid(state) {
  const s = state.toySettlement;
  return !!s && typeof s === "object" && !Array.isArray(s) &&
    [s.toys,s.presents,s.cakes,s.at].every(count) && s.cakes > 0 &&
    s.cakes === s.toys + s.presents * cakesPerPresent &&
    s.presents <= (state.presentsEarned || 0) - (state.presents || 0) &&
    (s.acknowledgedToys === undefined || (count(s.acknowledgedToys) && s.acknowledgedToys <= s.toys)) &&
    (s.acknowledgedPresents === undefined || (count(s.acknowledgedPresents) && s.acknowledgedPresents <= s.presents));
}

function version(profileId,runId,s) {
  return createHash("sha256").update(JSON.stringify([profileId,runId,s.toys,s.presents])).digest("base64url");
}
function view(profile) {
  const notices = [];
  for (const [runId,run] of Object.entries(profile.winterBustle?.runs || {})) {
    const s = run.toySettlement;
    if (!s) continue;
    const toys = s.toys - (s.acknowledgedToys || 0);
    const presents = s.presents - (s.acknowledgedPresents || 0);
    if (toys || presents) notices.push({id:version(profile.id,runId,s), runId, toys, presents,
      cakes:toys + presents * cakesPerPresent, at:s.at});
  }
  return notices.sort((a,b) => a.at-b.at || a.runId.localeCompare(b.runId));
}
function acknowledge(store,token,input,batch) {
  const {requestId,runId,noticeId} = input;
  if (typeof runId !== "string" || !runId || runId.length > 80 ||
      typeof noticeId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(noticeId))
    throw new BoosterError("Неверное уведомление.");
  return store.transactProfile(token,requestId,JSON.stringify(["winter-settlement-read",runId,noticeId]),p => {
    const runs = p.winterBustle?.runs;
    const s = runs && Object.hasOwn(runs,runId) && runs[runId].toySettlement;
    if (!s || version(p.id,runId,s) !== noticeId) throw new BoosterError("Обнови список наград.",409);
    s.acknowledgedToys = s.toys;
    s.acknowledgedPresents = s.presents;
  },undefined,undefined,batch);
}
module.exports = {valid,view,acknowledge};
