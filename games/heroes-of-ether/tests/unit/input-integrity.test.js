"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { inspect } = require("../../src/server/arena/input-integrity");
test("input integrity only attributes explicit server-state injection; ordinary repeats and aim are valid", () => {
  for (const input of [null, [], {}, {type:'chatSend',text:'speed=999'}, {type:'viewport',x:100,y:100,width:1920,height:1080},
    {type:'move',x:999999,y:-50,keepDirection:true}, {type:'split',sequence:4}, {type:'feed',sequence:8},
    {type:'useBooster',boosterId:'sphere',requestId:'same-operation',spawnSerial:1}, {type:'setTurbo',active:true,sequence:3,spawnSerial:1}])
    for(let n=0;n<100;n++) assert.equal(inspect(input),null);
  assert.deepEqual(inspect({type:'move',x:5,y:5,speed:999,mass:999}),
    {kind:'server-state-in-command',command:'move',fields:['mass','speed']});
  assert.deepEqual(inspect({type:'useBooster',boosterId:'sphere',shieldReadyAt:{sphere:0}}).fields,['shieldReadyAt']);
});
const { KillDetector, validate } = require("../../src/server/arena/kill-detector");
function guardFor(profiles, actionQueue) {
 const kill=new KillDetector({profiles,actionQueue});
 return {pending:kill.pending,report:(id,message)=>kill.report(id,{reason:"server-state-in-command",integrityEvidence:inspect(message),features:null,windows:[],modelReady:false,modelScore:null})};
}
test("a rejected command creates one durable case only for its authenticated sender", async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arena-integrity-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const filePath=path.join(dir,'profiles.json'),profiles=new ProfileStore({filePath}),a=profiles.open(),b=profiles.open();
  const before=structuredClone(profiles.data),guard=guardFor(profiles);
  const message={type:'move',targetId:b.profile.id,x:300,y:300,speed:1000};
  await Promise.all([guard.report(a.profile.id,message),guard.report(a.profile.id,message)]);
  const p=profiles.byId(a.profile.id),record=p.kill;
  validate(record);assert.equal(record.status,"new");assert(!p.moderation?.ban);
  for(const [key,value] of Object.entries(Object.values(before.profiles).find(p=>p.id===a.profile.id)))
    if(!['kill','revision'].includes(key)) assert.deepEqual(p[key],value,key);
  assert.deepEqual(profiles.byId(b.profile.id),Object.values(before.profiles).find(p=>p.id===b.profile.id));
  assert.equal(profiles.data.administration?.audit?.length||0,0);
  assert.deepEqual(record.integrityEvidence,{kind:'server-state-in-command',command:'move',fields:['speed']});
  const restored=new ProfileStore({filePath});assert.deepEqual(restored.byId(a.profile.id).kill,record);
  await guardFor(restored).report(a.profile.id,message);
  assert.deepEqual(restored.byId(a.profile.id).kill,record);
});
test("failed integrity commit never publishes a ban, audit or disconnect and permits a durable retry", async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arena-integrity-fail-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const filePath=path.join(dir,'profiles.json'),profiles=new ProfileStore({filePath}),a=profiles.open(),before=structuredClone(profiles.data),bytes=fs.readFileSync(filePath);
  const guard=guardFor(profiles),msg={type:'move',speed:100};
  fs.mkdirSync(filePath+'.tmp');await assert.rejects(guard.report(a.profile.id,msg));
  assert.deepEqual(profiles.data,before);assert.deepEqual(fs.readFileSync(filePath),bytes);assert(!profiles.byId(a.profile.id).moderation?.ban);assert.equal(guard.pending.size,0);
  fs.rmdirSync(filePath+'.tmp');await guard.report(a.profile.id,msg);assert.equal(profiles.byId(a.profile.id).kill.status,"new");
});

test("WAL failure and a competing save preserve progress before a durable integrity report", async t => {
  const {ArenaBoosterQueue}=require('../../src/server/profiles/arena-booster-queue');
  const {recover}=require('../../src/server/profiles/profile-journal');
  const {randomUUID}=require('node:crypto');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'integrity-wal-')),filePath=path.join(dir,'profiles.json');
  const profiles=new ProfileStore({filePath,journal:true,incrementalSettlement:true}),a=profiles.open(),queue=new ArenaBoosterQueue(profiles);
  t.after(async()=>{await queue.running;await profiles.close();fs.rmSync(dir,{recursive:true,force:true});});
  const before=structuredClone(profiles.data),stage=profiles.journal.stage.bind(profiles.journal);
  const guard=guardFor(profiles,queue),msg={type:'move',speed:100};
  profiles.journal.stage=async()=>{throw Error('injected WAL failure');};
  await assert.rejects(guard.report(a.profile.id,msg),/injected WAL failure/);await queue.running;
  assert.deepEqual(profiles.data,before);assert(!profiles.byId(a.profile.id).moderation?.ban);assert.equal(guard.pending.size,0);
  let release,entered,attempts=0;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);
  profiles.journal.stage=async next=>{if(++attempts===1){entered();await gate;}return stage(next);};
  const pending=guard.report(a.profile.id,msg);await ready;
  assert(!profiles.byId(a.profile.id).moderation?.ban);assert.equal(profiles.byId(a.profile.id).moderation?.ban||null,null);
  profiles.transact(a.token,randomUUID(),'concurrent-test-progress',p=>{p.wallet.coins+=7;});
  const coins=profiles.byId(a.profile.id).wallet.coins;release();await pending;await queue.running;
  assert(attempts>=2);assert.equal(profiles.byId(a.profile.id).kill.status,"new");assert.equal(profiles.byId(a.profile.id).wallet.coins,coins);
  const restored=Object.values(recover(filePath).data.profiles).find(p=>p.id===a.profile.id);
  assert.equal(restored.wallet.coins,coins);assert(!restored.moderation?.ban);assert.equal(restored.kill.reason,"server-state-in-command");
  assert.equal(profiles.data.administration?.audit?.length||0,0);
});
