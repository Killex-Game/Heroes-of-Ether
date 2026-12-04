"use strict";
const path = require("node:path"), fs = require("node:fs"), assert = require("node:assert/strict");
// Compare an independent baseline with this checkout, using the same serialized player states.
const [before, out, order = "ABBABAABABBABAAB"] = process.argv.slice(2);
if (!before || !out || !/^[AB]+$/.test(order) || !order.includes("A") || !order.includes("B"))
  throw Error("Usage: node boss-hud-serialization.cjs BASELINE_GAME OUTPUT_JSON [AB_ORDER]");
const after = path.resolve(__dirname, "../..");
const modules = game => {
  const local = suffix => require(path.resolve(game,suffix));
  return {abilities:local("src/server/events/joker-and-magician/joker-abilities"),
    catalog:local("src/server/boosters/booster-catalog").BOOSTERS, account:local("src/server/accounts/account-benefits")};
};
const [old, candidate] = [before,after].map(modules);
const cases = [];
for (const level of [1,12,108]) for (const expiry of [0,10000,15000]) for (const n of [0,3,6])
for(const pet of [null,"manya","drakosha","zaya"]) for (const now of [9999,10000,10500]) {
  const slots=["rocket","freeze","fire","nut","warheads","snowball"].slice(0,n);
  const profile={level,account:{vipUntil:expiry,premiumUntil:expiry},inventory:{rocket:1200,freeze:0,fire:1,nut:5,warheads:12,snowball:3}};
  const actor={equipped:slots, itemReady:{fire:10400,rocket:10050}, account:old.account.benefits(profile,now),
    pet:pet && {id:pet,stock:{fire:2,claw:now<10000?1:0,glove:2,carrot:1},readyAt:{fire:11300,claw:11500}},
    accessoryAbilities:{stock:pet ? [{boosterId:"freeze",count:2}] : []},
    turbo:{active:!!pet,at:9900,usedMs:2500,sequence:4}};
  cases.push({profile,actor,now});
}
const a = item=>JSON.stringify(old.abilities.hud(item.actor,item.profile,item.now,old.catalog));
const b = item=>JSON.stringify(candidate.abilities.hud(item.actor,item.profile,item.now,candidate.catalog,item.actor.account));
let bytes=0;
for(const item of cases){const expected=a(item);assert.equal(b(item),expected);bytes+=Buffer.byteLength(expected);}

let sink=0;
function bench(method, rounds) {
  const t=performance.now();
  for(let i=0;i<rounds;i++)for(const item of cases)sink+=method(item).length;
  return (performance.now()-t)*1000/(rounds*cases.length);
}
bench(a,12);bench(b,12);
const data={cases:cases.length,bytes,rounds:24,order,unit:"microseconds per serialized HUD",samples:{A:[],B:[]}};
for(const name of order)data.samples[name].push(bench(name==="A"?a:b,data.rounds));
data.checksum=sink; fs.writeFileSync(out,JSON.stringify(data)); console.log(JSON.stringify(data));
