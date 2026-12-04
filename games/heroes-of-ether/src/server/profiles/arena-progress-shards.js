"use strict";
const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { difference } = require("./profile-journal");
const { applyTransfer } = require("./profile-transfer");
const { setField, assignFields } = require("./copy-record");
const tableDeltas = require("./immutable-table-delta");
const { profileKeys } = require("./profile-index");
const physicsRules = require("../arena/physics-rules");
const optionKeys = ["petEvents", "baseRouletteConfig", "promotionConfig", "unlockLeagueBackgrounds",
  "unlockLeagueFrames", "unlockClanCrests"];
function calculationContext(store, keys = optionKeys) {
  const physics = physicsRules.forWorld(store.data);
  return { options: Object.fromEntries(keys.map(k => [k, store[k]])),
    physics: physics === physicsRules.defaults ? undefined : physics,
    accessories: store.data.administration?.studioAccessories,
    events: store.events?.data, rankingReady: store.eventRankingReady?.() !== false };
}
const sameContext = (store, ctx) => store.events?.data === ctx.events &&
  (store.eventRankingReady?.() !== false) === ctx.rankingReady && optionKeys.every(k => store[k] === ctx.options[k]);
function sameCalculationContext(previous, next) {
  if (!previous || previous.events !== next.events || previous.rankingReady !== next.rankingReady ||
      previous.physics !== next.physics || previous.accessories !== next.accessories) return false;
  const keys = Object.keys(next.options);
  return keys.length === Object.keys(previous.options).length && keys.every(key =>
    Object.hasOwn(previous.options, key) && previous.options[key] === next.options[key]);
}
function laneFor(id, count) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash >>> 0) % count;
}
class ArenaProgressShards {
  constructor({ count = 3, timeoutMs = 10000, maxResidentProfiles = 256, maxResidentClans = 256 } = {}) {
    if (!Number.isInteger(count) || count < 1 || count > 8) throw Error("Invalid progress shard count");
    for (const limit of [maxResidentProfiles, maxResidentClans])
      if (!Number.isInteger(limit) || limit < 1 || limit > 10000) throw Error('Invalid calculation residency limit');
    this.maxResidentProfiles = maxResidentProfiles; this.maxResidentClans = maxResidentClans;
    this.count = count; this.timeoutMs = timeoutMs; this.sequence = 0; this.lanes = [];
    this.stats = { jobs: 0, conflicts: 0, failures: 0, computeMs: 0, transferMs: 0, roundTripMs: 0,
      residentProfiles: 0, residentClans: 0, evictedProfiles: 0, evictedClans: 0, contextTransfers: 0,
      warmupMs: 0, warmedLanes: 0 };
  }
  warm() {
    if(this.failed || this.closed)return Promise.resolve(false);
    return this.warmPromise ||= (async()=>{
      const started=performance.now();let timer;
      try {
        const lanes=Array.from({length:this.count},(_,index)=>this.lane(index));
        for(const lane of lanes)lane.worker.ref();
        timer=setTimeout(()=>this.fail('warmup-timeout'),this.timeoutMs);
        const ready=await Promise.all(lanes.map(lane=>lane.ready));
        const complete=ready.every(Boolean)&&!this.failed&&!this.closed;
        if(complete)this.stats.warmedLanes=lanes.length;
        return complete;
      }catch{this.fail('warmup');return false;}
      finally{
        clearTimeout(timer);this.stats.warmupMs=performance.now()-started;
        for(const lane of this.lanes.filter(Boolean))if(!lane.pending)lane.worker.unref();
      }
    })();
  }
  lane(index) {
    if (this.lanes[index]) return this.lanes[index];
    const worker = new Worker(path.join(__dirname, "arena-progress-shard-worker.js"));
    const lane = { worker, base: { profiles: {}, clans: {} }, recentProfiles: new Map(), recentClans: new Map(),
      residentProfiles: 0, residentClans: 0 };
    lane.ready=new Promise(resolve=>{lane.resolveReady=resolve;});
    this.lanes[index] = lane;
    worker.on("message", m => {
      if(m.type==='ready'){
        lane.resolveReady?.(!this.failed&&!this.closed);lane.resolveReady=null;
        return;
      }
      if (!lane.pending || m.id !== lane.pending.id) return;
      const { resolve, reject, timer } = lane.pending;
      clearTimeout(timer); lane.pending = null; worker.unref();
      if (m.failed) reject(Error("Profile shard failed"));
      else {
        try {
          let predicted = lane.base;
          for (const step of m.steps || [m]) {
            step.before = predicted;
            predicted = applyTransfer(predicted, step.patch);
            if (step.clanXp.length) {
              predicted.clans = { ...predicted.clans };
              for (const [id, earned] of step.clanXp)
                predicted.clans[id] = { ...predicted.clans[id], xp: predicted.clans[id].xp + earned };
            }
            step.predicted = predicted;
          }
          lane.prediction = { id: m.id, world: predicted };
          // This reference stays inside the owning process. Reuse its immutable
          // rows when publishing a checked result instead of applying the same
          // patch twice and losing identity with the next worker baseline.
          m.predicted = predicted;
          resolve(m);
        } catch (error) { reject(error); }
      }
    });
    worker.on("error", () => this.fail("worker-error"));
    worker.on("exit", () => { if (!this.closed && !this.failed) this.fail("worker-exit"); });
    worker.unref();
    return lane;
  }
  submit(index, input, batch, ctx) {
    const lane = this.lane(index), id = ++this.sequence;
    if (lane.pending) throw Error("Concurrent profile shard job");
    const prior = lane.prediction?.world || lane.base;
    // Retain a bounded idle working set so alternating samples do not resend
    // complete histories, and player churn cannot accumulate the entire world.
    const residency = require('./calculation-residency');
    const profiles = residency.retain(prior.profiles, input.profiles, lane.recentProfiles, this.maxResidentProfiles);
    const clans = residency.retain(prior.clans, input.clans, lane.recentClans, this.maxResidentClans);
    const world = { profiles: profiles.table, clans: clans.table };
    this.stats.evictedProfiles += profiles.evicted; this.stats.evictedClans += clans.evicted;
    if (Object.hasOwn(input, 'clanQuests')) world.clanQuests = input.clanQuests;
    if (input.competition) world.competition = input.competition;
    const patch = difference(world, prior);
    const adopt = lane.prediction?.id ?? null;
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.fail("timeout"); }, this.timeoutMs);
      lane.pending = { id, resolve, reject, timer };
    });
    lane.worker.ref();
    // Event history and configuration are immutable between owner updates.
    // Send them once per lane revision, instead of structured-cloning the same
    // complete event archive and catalog on every small progress sample.
    const changedContext = !sameCalculationContext(lane.context, ctx);
    try { lane.worker.postMessage({ id, adopt, patch,
      ...(Array.isArray(batch) ? { batches: batch } : { batch }), ...(changedContext ? { context: ctx } : {}) });
      lane.context = ctx; if (changedContext) this.stats.contextTransfers++; }
    catch { this.fail("send"); }
    lane.base = world;
    lane.residentProfiles = profiles.size; lane.residentClans = clans.size;
    this.stats.residentProfiles = this.lanes.reduce((n, item) => n + (item?.residentProfiles || 0), 0);
    this.stats.residentClans = this.lanes.reduce((n, item) => n + (item?.residentClans || 0), 0);
    return result;
  }
  async prepare(store, batches) {
    if (this.failed || this.closed) return undefined;
    // Returning undefined selects the caller's canonical progress path. These
    // partial inputs cannot represent shared daily quest boards or settlement.
    if (store.data.clanQuests || store.clanDailyQuests) return undefined;
    if (this.pending) throw Error("Concurrent arena progress preparation");
    this.pending = true;
    const base = store.data, ctx = calculationContext(store), started = performance.now(), batch = batches[0];
    try {
      if (base.progressReceipt === batch.id) return { snapshot: base, changes: [[]] };
      const keys = profileKeys(base.profiles);
      const groups = Array.from({length: this.count}, () => ({ profiles: {}, clans: {}, progress: [] }));
      const order = new Set();
      for (const event of batch.progress) {
        const key = keys.get(event.profileId);
        if (!key) continue;
        order.add(event.profileId);
        const p = base.profiles[key], group = groups[laneFor(p.id, this.count)];
        setField(group.profiles, key, p);
        group.progress.push(event);
        if (p.clanId && Object.hasOwn(base.clans, p.clanId))
          setField(group.clans, p.clanId, { xp: base.clans[p.clanId].xp });
      }
      const jobs = groups.flatMap((group, index) => group.progress.length ? [this.submit(index,
        { profiles: group.profiles, clans: group.clans },
        { id: batch.id, at: batch.at, progress: group.progress }, ctx)] : []);
      this.stats.jobs++;
      this.stats.transferMs += performance.now() - started;
      const results = await Promise.all(jobs);
      this.stats.roundTripMs += performance.now() - started;
      if (store.data !== base || !sameContext(store, ctx)) {
        this.stats.conflicts++; return null;
      }
      const mergeAt = performance.now(), changed = new Set(), clanXp = new Map();
      const combined = { set: {}, remove: [], tables: { profiles: { set: {}, remove: [] }, profileEdits: {} } };
      const assigned = new Set();
      for (const result of results) {
        this.stats.computeMs += result.computeMs;
        for (const id of result.ids) changed.add(id);
        // Patches contain only disjoint profile keys; clans are additive and
        // checked separately, never last-writer-wins on a shared clan balance.
        if (result.ids.length) {
          const patch = result.patch;
          if (Object.keys(patch.set).length || patch.remove.length ||
              Object.keys(patch.tables || {}).some(key => !["profiles", "profileEdits"].includes(key)))
            throw Error("Invalid shard result scope");
          for (const key of [...Object.keys(patch.tables.profiles?.set || {}),
            ...Object.keys(patch.tables.profileEdits || {}), ...(patch.tables.profiles?.remove || [])]) {
            if (assigned.has(key)) throw Error("Overlapping shard profiles");
            assigned.add(key);
          }
          if (patch.tables.profiles?.set) assignFields(combined.tables.profiles.set, patch.tables.profiles.set);
          combined.tables.profiles.remove.push(...(patch.tables.profiles?.remove || []));
          if (patch.tables.profileEdits) assignFields(combined.tables.profileEdits, patch.tables.profileEdits);
        }
        for (const [id, amount] of result.clanXp) {
          if (!base.clans[id] || !Number.isSafeInteger(amount) || amount < 0) throw Error("Invalid clan XP delta");
          clanXp.set(id, (clanXp.get(id) || 0) + amount);
        }
      }
      if (!changed.size) return { snapshot: base, changes: [[]] };
      let next = { ...applyTransfer(base, combined), progressReceipt: batch.id };
      if (clanXp.size) {
        next.clans = { ...base.clans };
        for (const [id, earned] of clanXp) {
          const xp = base.clans[id].xp + earned;
          if (!Number.isSafeInteger(xp)) throw Error("Clan XP overflow");
          next.clans[id] = { ...base.clans[id], xp };
        }
      }
      // Exactly one global settlement, at the original FIFO timestamp.
      const snapshot = store.prepareSnapshot(next, batch.at, undefined, base);
      this.stats.transferMs += performance.now() - mergeAt;
      return { snapshot, changes: [[...order].filter(id => changed.has(id))] };
    } catch {
      this.fail("calculation"); return undefined;
    } finally { this.pending = false; }
  }
  fail(reason) {
    if (this.failed || this.closed) return;
    this.failed = true; this.stats.failures++; this.stats.failureReason = reason;
    for (const lane of this.lanes.filter(Boolean)) {
      lane.resolveReady?.(false);lane.resolveReady=null;
      if (lane.pending) {
        clearTimeout(lane.pending.timer); lane.pending.reject(Error("Profile shard unavailable")); lane.pending = null;
      }
      lane.stopped = lane.worker.terminate();
    }
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    for (const lane of this.lanes.filter(Boolean)) {
      lane.resolveReady?.(false);lane.resolveReady=null;
      if (lane.pending) {
        clearTimeout(lane.pending.timer); lane.pending.reject(Error("Profile shard closed")); lane.pending = null;
      }
      lane.stopped ||= lane.worker.terminate();
    }
    await Promise.all(this.lanes.filter(Boolean).map(lane => lane.stopped));
  }
}
module.exports = { ArenaProgressShards, laneFor, calculationContext };
