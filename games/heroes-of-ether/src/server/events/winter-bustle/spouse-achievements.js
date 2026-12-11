"use strict";
const workshop = require("./workshop");
const achievements = require("./achievements");

// Each pending action belongs to this marriage. Divorce discards it even if
// the same two players marry again in the same event run.
function married(a, b) {
  const first = a.social?.marriage, second = b?.social?.marriage;
  return first && second && first.partnerId === b.id && second.partnerId === a.id &&
    first.at === second.at && !a.testBot && !b.testBot;
}
const earned = (p, run, key) => (p.winterBustle?.runs?.[run.id]?.stats?.[key] || 0) > 0;
function award(p, run, key) {
  if (earned(p, run, key)) return;
  // The arena draft shares the winter archive. Detach just this run and its
  // counters before handing it to the standard achievement reward path.
  const winter = p.winterBustle || { runs: {}, chests: [] }, old = winter.runs[run.id];
  p.winterBustle = { ...winter, runs: { ...winter.runs } };
  if (old) p.winterBustle.runs[run.id] = { ...old, stats: { ...old.stats } };
  achievements.record(p, workshop.enter(p, run), { [key]: 1 });
}
function gift(sender, recipient, manager, at) {
  if (!married(sender, recipient)) return;
  const run = workshop.runAt(manager, at);
  if (!run || (earned(sender, run, "spouse_gifts") && earned(recipient, run, "spouse_gifts"))) return;
  if (recipient.social.marriage.winterGiftRun !== run.id) {
    sender.social.marriage.winterGiftRun = run.id;
    return;
  }
  for (const p of [sender, recipient]) {
    delete p.social.marriage.winterGiftRun;
    award(p, run, "spouse_gifts");
  }
}
function validId(id) { return typeof id === "string" && id.length > 0 && id.length <= 128; }
function validVisit(mark) {
  return mark && [mark.runId, mark.roomId, mark.visitId, mark.partnerVisitId].every(validId) &&
    mark.visitId !== mark.partnerVisitId && Number.isSafeInteger(mark.marriageAt) && mark.marriageAt >= 0;
}
function validMarriage(marriage) {
  return (marriage.winterGiftRun === undefined || validId(marriage.winterGiftRun)) &&
    (marriage.winterLevelVisit === undefined || validVisit(marriage.winterLevelVisit));
}
function setLevelVisit(p, mark) {
  p.social = { ...p.social, marriage: { ...p.social.marriage } };
  if (mark) p.social.marriage.winterLevelVisit = mark;
  else delete p.social.marriage.winterLevelVisit;
}
function level(p, partner, mark, manager, at) {
  if (!married(p, partner) || !validVisit(mark) || mark.marriageAt !== p.social.marriage.at) return;
  const run = workshop.runAt(manager, at);
  if (!run || run.id !== mark.runId || (earned(p, run, "spouse_levels") && earned(partner, run, "spouse_levels"))) return;
  const other = partner.social.marriage.winterLevelVisit;
  if (other?.runId !== run.id || other.roomId !== mark.roomId ||
      other.visitId !== mark.partnerVisitId || other.partnerVisitId !== mark.visitId) {
    setLevelVisit(p, mark);
    return;
  }
  for (const spouse of [p, partner]) {
    setLevelVisit(spouse, null);
    award(spouse, run, "spouse_levels");
    require("../../progression/title-chest-rewards").awardTitles(spouse, at);
  }
}
module.exports = { gift, level, validMarriage };
