"use strict";
const { createHash, createHmac, randomBytes } = require("node:crypto");

// Only a repeated coincidence among the same three distinct accounts produces
// a review. The transient cohort key never leaves this bounded in-memory map.
class GiftCoordination {
  constructor(report, onError, limit = 2048) {
    this.report = report;
    this.onError = onError;
    this.limit = limit;
    this.salt = randomBytes(32);
    this.groups = new Map();
  }
  observe(id, body, at, address, agent, stalled) {
    if (!address || !agent || !body.giftId || typeof body.targetId !== "string") return;
    const key = createHmac("sha256", this.salt).update(JSON.stringify([address, agent.slice(0,256), body.giftId])).digest("hex");
    let group = this.groups.get(key);
    this.groups.delete(key);
    if (stalled) return;
    if (!group || at < group.last - 250 || at - group.last > 300000)
      group = { last: at, recent: [], rounds: [], members: "" };
    if (this.groups.size >= this.limit) this.groups.delete(this.groups.keys().next().value);
    this.groups.set(key, group);
    group.last = Math.max(group.last, at);
    group.recent = group.recent.filter(e => Math.abs(e.at - at) <= 250 && e.id !== id);
    group.recent.push({id, at, target:body.targetId, request:body.requestId});
    if (group.recent.length !== 3) return;
    const round = group.recent.sort((a,b) => a.id.localeCompare(b.id));
    group.recent = [];
    if (Math.max(...round.map(e=>e.at)) - Math.min(...round.map(e=>e.at)) > 250) return;
    const members = round.map(e=>e.id).join(",");
    if (group.members !== members) { group.members = members; group.rounds = []; }
    if (group.rounds.length && group.last - group.rounds.at(-1).at < 1000) return;
    group.rounds = group.rounds.filter(e=>group.last - e.at <= 300000);
    group.rounds.push({ at:group.last, round });
    if (group.rounds.length > 64) group.rounds.shift();
    if (group.rounds.length < 12 || group.last - group.rounds[0].at < 90000) return;
    const rounds = group.rounds;
    group.rounds = [];
    const digest = createHash("sha256").update(JSON.stringify(rounds)).digest("hex");
    for (const [i, actor] of round.entries()) {
      const times = rounds.map(r=>r.round[i].at);
      const evidence = {reason:"gift-dispatch-pattern",features:null,windows:[],modelReady:false,modelScore:null,
        giftEvidence:{version:1,domain:"gift-dispatch-v1",sourceSha256:digest,eventsSha256:digest,start:times[0],end:times.at(-1),
          count:times.length,recipients:new Set(rounds.map(r=>r.round[i].target)).size,
          synchronizedRounds:times.length,maxSpreadMs:250,
          longestSeries:1,medianIntervalMs:0,peakPerMinute:1,relatedIds:round.filter(e=>e!==actor).map(e=>e.id)}};
      const gaps=times.slice(1).map((t,j)=>t-times[j]).sort((a,b)=>a-b);
      evidence.giftEvidence.medianIntervalMs=Math.round((gaps[Math.floor((gaps.length-1)/2)]+gaps[Math.floor(gaps.length/2)])/2);
      let left=0, consecutive=1;
      for(let j=1;j<times.length;j++){
        while(times[j]-times[left]>=60000)left++;
        consecutive=times[j]-times[j-1]<=10000?consecutive+1:1;
        evidence.giftEvidence.longestSeries=Math.max(evidence.giftEvidence.longestSeries,consecutive);
        evidence.giftEvidence.peakPerMinute=Math.max(evidence.giftEvidence.peakPerMinute,j-left+1);
      }
      Promise.resolve().then(()=>this.report(actor.id,evidence)).catch(this.onError);
    }
  }
}
module.exports = { GiftCoordination };
