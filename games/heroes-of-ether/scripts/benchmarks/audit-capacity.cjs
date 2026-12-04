"use strict";
// Recover only the synthetic benchmark's private WAL and verify observed ACKs.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const { recover } = require("../../src/server/profiles/profile-journal");
const receipts = require("../../src/server/profiles/operation-receipts");
const history = require("../../src/server/profiles/transaction-history");
function audit(directory, { unconfirmed, bossSettlements } = {}) {
  const output = path.resolve(directory);
  const runs = fs.readdirSync(output).filter(n => /^(local|database)-\d+-\d+$/.test(n));
  let summary, resident;
  if (!runs.length && fs.existsSync(path.join(output, "report.json"))) {
    resident = JSON.parse(fs.readFileSync(path.join(output, "report.json")));
    assert(resident.scope.startsWith("isolated resident simulation"), "Unknown report");
    assert.equal(resident.aborted, false); assert.equal(resident.pending, 0);
    assert.equal(resident.writer.errors, 0); assert.equal(resident.casts.failures, 0);
    summary = { code: 0, evidence: output, mixedSocial: resident.scenario.mixedSocial };
  } else {
    assert.equal(runs.length, 1, "Select an output containing exactly one load run");
    summary = JSON.parse(fs.readFileSync(path.join(output, runs[0], "summary.json")));
    assert.equal(summary.code, 0, "The load process did not close normally");
  }
  if (unconfirmed === undefined) {
    const last = summary.rows?.at(-1);
    unconfirmed = [
      ...(last?.lobbyDrain || []).flatMap(driver => driver.unconfirmed || []),
      ...(last?.jokerDrain?.unconfirmed || []),
    ];
  }
  const world = recover(path.join(summary.evidence, "data/profiles.json")).data;
  const chat = recover(path.join(summary.evidence, "data/clan-chat.json")).data;
  function chatReceipt(profileId, requestId) {
    const key = createHash("sha256").update(JSON.stringify([profileId, requestId])).digest("hex");
    return chat.messageReceipts?.[key];
  }
  const profiles = Object.values(world.profiles);
  assert(profiles.length > 0 && profiles.every(p => p.testFixture === "database-capacity-20261110"), "Synthetic world marker missing");
  const byId = new Map(profiles.map(p => [p.id, p]));
  bossSettlements ??= summary.rows?.at(-1)?.jokerDrain?.settlements;
  const seen = new Set(), types = {}, giftCounts = new Map();
  let acknowledged = 0, gifts = 0, notices = 0, deposits=0, created=0;
  const treasury=new Map();
  const alchemy = summary.alchemyInventoryVersion === 1 ? require("./alchemy-load-audit.cjs").createAudit(
    JSON.parse(fs.readFileSync(path.join(summary.evidence, "alchemy-baseline.json")))) : null;
  for (const file of fs.readdirSync(path.join(output, "acks"))) {
    if (!file.endsWith(".ndjson")) continue;
    for (const line of fs.readFileSync(path.join(output, "acks", file), "utf8").split("\n").filter(Boolean)) {
      const ack = JSON.parse(line), p = world.profiles[ack.key];
      assert(p, "ACK owner missing"); assert(!seen.has(ack.id), "Duplicate successful ACK"); seen.add(ack.id);
      if (["lobby:chat", "joker:chat", "winter:chat", "arena:chat"].includes(ack.type)) {
        const receipt = chatReceipt(p.id, ack.id);
        assert(receipt, "Chat ACK absent from recovered chat WAL");
        if (ack.type === "arena:chat") assert.equal(receipt.id, ack.messageId);
      } else assert.notEqual(receipts.read(p, ack.id), receipts.MISSING, "ACK absent from recovered WAL");
      types[ack.type] = (types[ack.type] || 0) + 1;
      alchemy?.observe(ack, p);
      if(ack.type==='lobby:clan-create') {
        assert(world.clans[ack.clanId]?.ownerId===p.id,'Created clan missing');created++;
        const entries=p.transactions.entries.filter(e=>e.requestId===ack.id);
        assert.equal(entries.length,1);assert.equal(entries[0].after.coins-entries[0].before.coins,-1500);
      } else if(ack.type==='lobby:clan-deposit') {
        const entries=p.transactions.entries.filter(e=>e.requestId===ack.id);
        assert.equal(entries.length,1);assert.equal(entries[0].after.bucks-entries[0].before.bucks,-ack.amount);
        treasury.set(ack.clanId,(treasury.get(ack.clanId)||0)+ack.amount);deposits++;
      } else if(ack.type==='lobby:clan-buy') {
        assert.equal(ack.boosterId,'warheads');treasury.set(ack.clanId,(treasury.get(ack.clanId)||0)-100);
      }
      if (ack.type === "lobby:gift") {
        assert.equal(ack.giftId, "chocolates", "Unexpected test gift");
        const target = byId.get(ack.targetId), gift = target?.social?.gifts.find(g => g.id === ack.giftId);
        assert(gift, "Acknowledged gift missing from recipient");
        const entries = p.transactions.entries.filter(e => e.requestId === ack.id);
        assert.equal(entries.length, 1, "Gift must debit exactly once");
        assert.equal(entries[0].after.coins - entries[0].before.coins, -250, "Incorrect gift charge");
        const key = ack.targetId + ":" + p.id;
        const count = (giftCounts.get(key) || 0) + 1; giftCounts.set(key, count);
        assert(gift.history.filter(h => h.fromId === p.id).length >= count, "Acknowledged gift history lost");
        gifts++;
      } else if (ack.type === "lobby:gift-read") {
        const notice = p.social.gifts.flatMap(g => g.history).find(h => h.id === ack.noticeId);
        assert(notice?.readAt > 0, "Acknowledged read status lost"); notices++;
      }
      acknowledged++;
    }
  }
  for (const p of profiles) {
    receipts.validate(p, world.version); history.validate(p);
    assert(Object.values(p.inventory).every(n => Number.isSafeInteger(n) && n >= 0), "Invalid inventory");
  }
  assert(acknowledged > 100, "Insufficient successful action coverage");
  if (summary.mixedSocial) assert(gifts > 0 && notices > 0, "Mixed social acknowledgments missing");
  if(summary.realistic){assert.equal(created,summary.lobby-(summary.scenario?.linkedLobby||0));assert(deposits>0);
    for(const [id,amount]of treasury)assert.equal(world.clans[id]?.treasury,amount,'Treasury debit/credit mismatch');}
  let applied;
  if (resident) {
    const appliedIds = new Set();
    for (const name of fs.readdirSync(path.join(output, "applied"))) {
      for (const line of fs.readFileSync(path.join(output, "applied", name), "utf8").split("\n").filter(Boolean)) {
        const row = JSON.parse(line), p = byId.get(row.profileId);
        assert(p && seen.has(row.requestId), "Effect without observed durable ACK");
        assert(!appliedIds.has(row.requestId), "Effect applied twice");
        assert.notEqual(receipts.read(p, row.requestId), receipts.MISSING, "Applied effect absent from WAL");
        appliedIds.add(row.requestId);
      }
    }
    applied = appliedIds.size;
    assert.equal(applied, resident.casts.completed, "Committed cast missing its effect");
    assert.equal(applied, Object.entries(types).reduce((n,[type,count])=>n+(type.startsWith("booster:")?count:0),0));
  }
  const report = { acknowledged, recovered: acknowledged, duplicates: 0, profiles: profiles.length,
    types, gifts, notices, deposits, created, ...(resident ? { appliedEffects: applied } : {}), validInventoriesAndTransactions: true };
  if (bossSettlements) report.bossSettlements = auditBossResults(bossSettlements, byId);
  if (unconfirmed.length) {
    const counts = { confirmedDuringClose: 0, committedWithoutReply: 0, noReceipt: 0 };
    const pendingIds = new Set();
    const actions = [];
    for (const { profileId, id, type, socketClosed, msBeforeFinish, msBeforeLifeResult } of unconfirmed) {
      const profile = byId.get(profileId);
      assert(profile && id && !pendingIds.has(id), "Invalid unconfirmed action");
      pendingIds.add(id);
      let outcome = "confirmedDuringClose";
      if (!seen.has(id)) {
        const committed = ["joker:chat", "winter:chat", "arena:chat"].includes(type) ? Boolean(chatReceipt(profileId, id))
          : receipts.read(profile, id) !== receipts.MISSING;
        outcome = committed ? "committedWithoutReply" : "noReceipt";
      }
      counts[outcome]++;
      actions.push({ type: type || "unknown", outcome,
        ...(typeof socketClosed === "boolean" && { socketClosed }),
        ...(Number.isFinite(msBeforeFinish) && { msBeforeFinish }),
        ...(Number.isFinite(msBeforeLifeResult) && { msBeforeLifeResult }),
      });
    }
    report.unconfirmed = counts;
    report.unconfirmedActions = actions;
  }
  if (alchemy) report.alchemy = alchemy.finish(world);
  if (summary.retainedHistory) {
    const bytes = fs.readFileSync(path.join(output, "synthetic-world.json"));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), summary.fixtureSha256, "Historical source changed");
    const fixture = JSON.parse(bytes);
    assert.deepEqual(fixture.summary.retainedHistory, summary.retainedHistory);
    report.retainedHistory = require("./retained-capacity-fixture.cjs").verify(fixture, world);
  }
  fs.writeFileSync(path.join(output, "ack-audit.json"), JSON.stringify(report, null, 2) + "\n");
  return report;
}
if (require.main === module) {
  if (!process.argv[2]) throw Error("Usage: node scripts/benchmarks/audit-capacity.cjs OUTPUT_DIRECTORY");
  console.log(JSON.stringify(audit(process.argv[2])));
}
function auditBossResults(proofs, byId) {
  const rooms = new Map(), participants = new Set();
  let awards = 0, gems = 0;
  const winter = proofs.some(proof => proof.boss === "winter");
  const totals = {tokens:0,nuts:0,snowballs:0,positiveDamage:0,timedOutAwards:0};
  for (const proof of proofs) {
    assert(!participants.has(proof.profileId), "Repeated boss participant");
    participants.add(proof.profileId);
    const player = byId.get(proof.profileId), run = player?.joker?.runs?.[proof.runId];
    assert(player, "Missing boss participant");
    assert.equal(proof.boss === "winter", winter, "Mixed events in one settlement audit");
    if (winter) require("./boss-load-event.cjs").verifyWinterInventory(proof, player);
    else {
      assert.equal(run?.earned || 0, proof.earned);
      assert.equal(run?.wins || 0, proof.wins);
      assert.equal(player.joker?.packs || 0, proof.packs);
      const last = proof.results.at(-1);
      if (last) {
        assert.equal(player.joker.lastResult.id, last.room);
        assert.equal(player.joker.lastResult.gems, last.gems);
        assert.equal(player.joker.lastResult.rank, last.rank);
      }
    }
    const visited = new Set();
    for (const result of proof.results) {
      assert(!visited.has(result.room), "Duplicate boss reward for the same room");
      visited.add(result.room);
      if (!rooms.has(result.room)) rooms.set(result.room, new Set());
      const ranks = rooms.get(result.room);
      assert(!ranks.has(result.rank), "Duplicate rank in one boss match");
      ranks.add(result.rank);
      if (result.rank === 1) assert.notEqual(receipts.read(player, (winter ? "winter-win-" : "joker-win-") + result.room), receipts.MISSING);
      awards++;
      if (winter) {
        for (const key of ["tokens","nuts","snowballs"]) totals[key] += result[key];
        totals.positiveDamage += Number(result.damage > 0);
        totals.timedOutAwards += Number(result.timedOut);
      } else gems += result.gems;
    }
  }
  for (const ranks of rooms.values()) {
    for (let rank = 1; rank <= ranks.size; rank++) assert(ranks.has(rank), "Missing rank in completed boss match");
  }
  return {players:participants.size, rooms:rooms.size, awards, ...(winter ? totals : {gems})};
}
module.exports = { audit, auditBossResults };
