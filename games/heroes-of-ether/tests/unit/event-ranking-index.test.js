"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const boards = require("../../src/server/rankings/event-leaderboards");
const tables = require("../../src/server/profiles/immutable-table-delta");
const run = { id: "dec", startsAt: 0, endsAt: 86400000 * 5, manifest: { contentPack: "joker-v1" } };
function profile(i, score) {
  return { id: "id" + String(i).padStart(4, "0"), name: "name" + i,
    joker: { runs: { dec: { dailyEarned: { 0: score, 1: i % 5 } } } } };
}
function check(store, day, p) {
  const expected = boards.leaders(store.data, run, day);
  const live = boards.liveStandings(store, run, day, p);
  assert.deepEqual(live, { top: expected.slice(0, 100), total: expected.length,
    mine: expected.find(r => r.id === p.id) || null });
}
test("event lobby and exact personal rank follow edits, key rotation, days and legacy earnings", () => {
  const table = Object.fromEntries(Array.from({ length: 156 }, (_,i) => ["k"+i,profile(i,i % 19)]));
  tables.remember(table, {}, Object.keys(table));
  const store = {data:{profiles:table},journal:true};
  const viewer = table.k20;
  check(store,0,viewer);check(store,1,viewer);
  const next = {...table,rotated:viewer,k4:{...table.k4,testBot:true},k9:profile(9,1000)};
  delete next.k20;
  next.k21={id:table.k21.id,joker:{runs:{dec:{earned:42}},lastWin:{at:1000,runId:"dec",gems:2}}};
  tables.remember(next,table,["k20","rotated","k4","k9","k21"]);
  store.data.profiles=next;
  check(store,0,viewer);check(store,0,next.k21);check(store,1,viewer);check(store,0,next.k4);
  store.byId=id=>Object.values(next).find(p=>p.id===id);
  check(store,0,{id:next.k21.id});
  assert.equal(boards.liveStandings(store,run,0,viewer).top.length,100);
  const mutable = {data:{profiles:{k:profile(1,4)}}};
  check(mutable,0,mutable.data.profiles.k);
  mutable.data.profiles.k.joker.runs.dec.dailyEarned[0]=100;
  check(mutable,0,mutable.data.profiles.k);
});
test("settled event views retain the exact prize recorded for the player", () => {
  const p=profile(22,999);
  const recorded={id:p.id,score:2,rank:1,reward:{tickets:4}};
  p.level=6;
  const visible={skinId:"moon-dragon",appearance:{avatarFrame:"default"},account:{vip:true,premium:false}};
  const store={data:{profiles:{p},clans:{},eventDailyRankingResults:{"dec:0":{entries:[recorded]}}},
    events:{data:{runs:[run]}},now:()=>1000,byId:()=>p,arenaAppearance:()=>visible};
  const shown=boards.view(store,p);
  assert.deepEqual(shown.mine,recorded);
  assert.deepEqual(shown.rows,[{...recorded,name:p.name,level:6,online:false,clanPrefix:"",...visible}]);
});
