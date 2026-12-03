'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const {temporary}=require('../temp');
const {ProfileStore}=require('../../src/server/profiles/profile-store');
const {ClanService}=require('../../src/server/clans/clan-service');
const {ClanArenaProgressShards}=require('../../src/server/profiles/clan-arena-progress-shards');
const {ArenaProgressPreparer}=require('../../src/server/profiles/arena-progress-preparer');
const {recover}=require('../../src/server/profiles/profile-journal');
const start=Date.parse('2026-11-15T05:00:00Z');
function comparable(data){const copy=structuredClone(data);for(const p of Object.values(copy.profiles))
  p.transactions.entries.forEach((e,i)=>{e.id='entry-'+i;});return copy;}
function fixture(t,pipeline=false,day=start,poolOptions={}){
 let cleanup,now=day-86400000;
 const dir=temporary({after:fn=>{cleanup=fn;}},'clan-progress-shards');
 const constructorBackend=!pipeline&&!Object.keys(poolOptions).length;
 const store=new ProfileStore({filePath:path.join(dir,'profiles.json'),journal:true,now:()=>now,arenaProgressShards:constructorBackend?3:0,
   clanDailyQuests:true,incrementalSettlement:true});
 const serial=new ProfileStore({now:()=>now,clanDailyQuests:true,incrementalSettlement:true});
 const pool=pipeline?new ArenaProgressPreparer({parallelism:3,computeBudgetMs:100}):store.arenaPreparer||new ClanArenaProgressShards({count:3,...poolOptions});
 store.arenaPreparer=pool;
 t.after(async()=>{await store.close();await serial.close();cleanup();});
 const users=Array.from({length:12},()=>store.open()),api=new ClanService(store);
 for(const u of users)store.transact(u.token,'clan-shard-seed-'+u.profile.id,'fixture',p=>{
   p.level=12;p.progress.xp=require('../../src/server/progression/experience-progression').xpForLevel(12);p.wallet.coins=10000;
 });
 for(let i=0;i<3;i++){
   const leader=users[i*4];api.mutate(leader.token,{action:'create',requestId:randomUUID(),name:'Клан '+i,prefix:'C'+i,emblem:'grove',privacy:'open'});
   const clanId=store.find(leader.token).clanId;
   for(const u of users.slice(i*4+1,i*4+4))api.mutate(u.token,{action:'apply',requestId:randomUUID(),clanId});
 }
 now=day;store.refreshCompetition();
 store.data={...store.data,clanQuests:{...store.data.clanQuests,arenaSettlementVersion:0}};
 for(const [i,u]of users.entries())store.startLife(u.profile.id,'life-'+i);
 const data=structuredClone(store.data),catalog=require('../../src/server/clans/daily-quests/catalog.json');
 for(const clan of Object.values(data.clans))clan.dailyQuests.board.quests=['xp','food','arenaMs'].map(metric=>({
   ...catalog.items.find(q=>q.metric===metric),progress:0,completedAt:null}));
 for(const p of Object.values(data.profiles))p.quests.items.forEach((q,i)=>{q.questId=['harvest','great_feast','hunter','feast'][i];});
 store.save(data);serial.data=structuredClone(store.data);
 const batch=n=>({id:'clan-tick-'+n,at:day+n*1000,progress:users.flatMap((u,i)=>[
   {type:'questSample',profileId:u.profile.id,lifeId:'life-'+i,food:10*n,rank:i+1},
   {type:'massPeak',profileId:u.profile.id,mass:1000+n*200},
   {type:'absorbed',profileId:u.profile.id,victimProfileId:users[(i+5)%12].profile.id,
     lifeId:'victim-'+n+'-'+i,victimPartId:'part-'+n+'-'+i,gain:30,victimDefeated:true},
 ])});
 return {store,serial,pool,users,batch};
}

for(const failStartup of [false,true])test('prestarted clan calculators retain exact rewards and recovery, failedStartup='+failStartup,async t=>{
 const f=fixture(t),before=structuredClone(f.store.data),ready=f.pool.warm();
 if(failStartup)f.pool.fail('test-startup');
 assert.equal(await ready,!failStartup);assert.deepEqual(f.store.data,before,'readiness does not save or change any game data');
 for(let n=1;n<=2;n++){
  const b=f.batch(n);await f.store.applyArenaGroup([b]);f.serial.applyArenaProgress(b.id,b.progress,b.at);
  assert.deepEqual(comparable(f.store.data),comparable(f.serial.data));
 }
 assert.deepEqual(recover(f.store.filePath).data.profiles,f.store.data.profiles);
 assert.deepEqual(recover(f.store.filePath).data.clans,f.store.data.clans);
});
for(const pipeline of [false,true])test(`clan progress respects an owner-scheduled extra quest season, pipeline=${pipeline}`,async t=>{
 const day=Date.parse('2027-01-15T05:00:00Z'),f=fixture(t,pipeline,day);
 const schedule=[{start:Date.parse('2026-12-31T21:00:00Z'),mode:'quests'}];
 for(const s of [f.store,f.serial]) {
   const next={...s.data,clanQuests:{...s.data.clanQuests,calendarSchedule:schedule}};
   s.save(next,day);
 }
 const b=f.batch(1);await f.store.applyArenaGroup([b]);f.serial.applyArenaProgress(b.id,b.progress,b.at);
 assert.deepEqual(comparable(f.store.data),comparable(f.serial.data));
 assert.equal(Object.values(f.store.data.clans).reduce((n,c)=>n+c.dailyQuests.board.quests.find(q=>q.metric==='food').progress,0),120);
 assert.deepEqual(recover(f.store.filePath).data.clans,f.store.data.clans);
});
for(const pipeline of [false,true])test(`clan-partitioned progress preserves shared boards, rewards and WAL, pipeline=${pipeline}`,async t=>{
 const f=fixture(t,pipeline);
 for(let n=1;n<=8;n++){
   const b=f.batch(n),base=f.store.data,before=structuredClone(base);
   const result=await f.store.applyArenaGroup([b]);assert.equal(result.length,1);
   f.serial.applyArenaProgress(b.id,b.progress,b.at);
   assert.deepEqual(base,before);assert.deepEqual(comparable(f.store.data),comparable(f.serial.data));
 }
 assert.equal(f.pool.stats.failures,0);if(pipeline)assert.equal(f.pool.stats.shards.failures,0);
 assert.equal(Object.values(f.store.data.clans).reduce((n,c)=>n+Object.keys(c.dailyQuests.board.contributors).length,0),12);
 assert.deepEqual(await f.store.applyArenaGroup([f.batch(8)]),[[]]);
 assert.deepEqual(recover(f.store.filePath).data.profiles,f.store.data.profiles);
});
for(const pipeline of [false,true])test('natural XP and kills survive clan lane projection and retries, pipeline='+pipeline,async t=>{
 const f=fixture(t,pipeline),accrual=require('../../src/server/arena/mass-accrual');
 for(const s of [f.store,f.serial]){
   const d=structuredClone(s.data);
   for(const c of Object.values(d.clans))c.dailyQuests.board.quests=['xp','kills'].map(metric=>({
     ...require('../../src/server/clans/daily-quests/catalog.json').items.find(q=>q.metric===metric),progress:0,completedAt:null}));
   s.save(d);
 }
 const progress=f.users.map((u,i)=>({type:'massAccrual',ruleVersion:2,profileId:u.profile.id,lifeId:'life-'+i,
   sequence:1,xpUnits:10*accrual.XP_DENOMINATOR,baseXpUnits:10*accrual.XP_DENOMINATOR,killUnits:3*accrual.KILL_DENOMINATOR}));
 for(const id of ['natural-lanes','natural-lanes-retry']){
   const b={id,at:start+30000,progress};await f.store.applyArenaGroup([b]);f.serial.applyArenaProgress(id,progress,b.at);
   assert.deepEqual(comparable(f.store.data),comparable(f.serial.data));
   for(const c of Object.values(f.store.data.clans))assert.deepEqual(c.dailyQuests.board.quests.map(q=>q.progress),[40,12]);
 }
 assert.equal(f.pool.stats.failures,0);assert.deepEqual(recover(f.store.filePath).data.clans,f.store.data.clans);
});

test('clan shard crash falls back without partial clan contributions',async t=>{
 const f=fixture(t),b=f.batch(1),pending=f.store.applyArenaGroup([b]);
 await f.pool.lanes.find(Boolean).worker.terminate();await pending;
 f.serial.applyArenaProgress(b.id,b.progress,b.at);
 assert.equal(f.pool.stats.failures,1);assert.deepEqual(comparable(f.store.data),comparable(f.serial.data));
});
test('clan sharded fsync failure publishes no profile or board and retry remains exact',async t=>{
 const f=fixture(t),b=f.batch(1),base=f.store.data;
 const fault=t.mock.method(fs,'fsync',(fd,done)=>setImmediate(()=>done(Error('injected flush failure'))));
 await assert.rejects(f.store.applyArenaGroup([b]),/injected flush failure/);fault.mock.restore();
 assert.equal(f.store.data,base);assert.deepEqual(recover(f.store.filePath).data.profiles,base.profiles);
 await f.store.applyArenaGroup([b]);f.serial.applyArenaProgress(b.id,b.progress,b.at);
 assert.deepEqual(comparable(f.store.data),comparable(f.serial.data));
});
test('concurrent clan membership and wallet change invalidates all shard output',async t=>{
 const f=fixture(t),b=f.batch(1),pending=f.store.applyArenaGroup([b]);
 for(const s of [f.store,f.serial])s.transact(f.users[0].token,'concurrent-clan-wallet-1','fixture',p=>{p.wallet.coins+=17;});
 assert.equal(await pending,null);assert.equal(f.pool.stats.conflicts,1);
 await f.store.applyArenaGroup([b]);f.serial.applyArenaProgress(b.id,b.progress,b.at);
 assert.deepEqual(comparable(f.store.data),comparable(f.serial.data));
});

test('direct clan calculations transfer only participating profiles and their clan, without a world replica',async t=>{
 const f=fixture(t),participants=new Set(f.users.slice(0,2).map(u=>u.profile.id));
 const batch=f.batch(1);batch.progress=batch.progress.filter(e=>participants.has(e.profileId));
 const before=f.store.data,requests=[],submit=f.pool.submit.bind(f.pool);
 f.pool.submit=(lane,input,events,ctx)=>{requests.push(input);return submit(lane,input,events,ctx);};
 await f.store.applyArenaGroup([batch]);f.serial.applyArenaProgress(batch.id,batch.progress,batch.at);
 assert.deepEqual(comparable(f.store.data),comparable(f.serial.data));
 assert.equal(requests.length,1,'members of the same clan must share one calculation lane');
 assert.deepEqual(new Set(Object.values(requests[0].profiles).map(p=>p.id)),participants);
 assert.equal(Object.keys(requests[0].clans).length,1);
 assert.equal(f.pool.lanes.filter(Boolean).length,1);
 assert.equal(Object.keys(f.pool.lanes.find(Boolean).base.profiles).length,2);
 for(const [key,p]of Object.entries(before.profiles))if(!participants.has(p.id))assert.equal(f.store.data.profiles[key],p);
 assert.equal(f.pool.stats.failures,0);assert.equal(f.pool.stats.conflicts,0);
 assert.deepEqual(recover(f.store.filePath).data.profiles,f.store.data.profiles);
});

test('clan calculation replicas remain bounded across player churn and restore exact rewards after eviction',async t=>{
 const f=fixture(t,false,start,{count:1,maxResidentProfiles:2,maxResidentClans:1});
 for(let n=1;n<=25;n++){
   const actor=f.users[(n-1)%f.users.length],b=f.batch(n);
   b.progress=b.progress.filter(e=>e.profileId===actor.profile.id);
   if(n===13){
     const before=f.store.data,fault=t.mock.method(fs,'fsync',(fd,done)=>setImmediate(()=>done(Error('evicted replica flush failure'))));
     await assert.rejects(f.store.applyArenaGroup([b]),/evicted replica flush failure/);fault.mock.restore();
     assert.equal(f.store.data,before);assert.deepEqual(recover(f.store.filePath).data.profiles,before.profiles);
   }
   if(n===17){
     const pending=f.store.applyArenaGroup([b]);
     for(const store of [f.store,f.serial])store.transact(actor.token,'eviction-concurrent-wallet','fixture',p=>{p.wallet.coins+=17;});
     assert.equal(await pending,null);
   }
   await f.store.applyArenaGroup([b]);f.serial.applyArenaProgress(b.id,b.progress,b.at);
   assert.deepEqual(comparable(f.store.data),comparable(f.serial.data));
   const lane=f.pool.lanes[0];
   assert(Object.keys(lane.base.profiles).length<=2);assert(Object.keys(lane.base.clans).length<=1);
   assert.equal(lane.recentProfiles.size,Object.keys(lane.base.profiles).length);
   assert.equal(lane.recentClans.size,Object.keys(lane.base.clans).length);
 }
 assert(f.pool.stats.evictedProfiles>0);assert(f.pool.stats.evictedClans>0);
 assert.equal(f.pool.stats.failures,0);assert.equal(f.pool.stats.conflicts,1);
 assert.deepEqual(recover(f.store.filePath).data.profiles,f.store.data.profiles);
 assert.deepEqual(recover(f.store.filePath).data.clans,f.store.data.clans);
});

test('calculation lanes reuse event context, propagate stop/config changes, and preserve canonical rewards',async t=>{
 const f=fixture(t),{EventManager}=require('../../src/server/events/event-manager'),E=require('../../src/server/events/easter-hunt/easter-hunt');
 const events=new EventManager({now:()=>start});
 events.apply('fixture','start',{eventId:E.manifest.id,revision:events.data.revision,requestId:randomUUID()});
 f.store.events=events;f.serial.events=events;
 const run=events.active(),messages=[],seen=new WeakSet(),lane=f.pool.lane.bind(f.pool);
 f.pool.lane=index=>{const result=lane(index);if(!seen.has(result.worker)){
   seen.add(result.worker);const post=result.worker.postMessage.bind(result.worker);
   result.worker.postMessage=message=>{messages.push({lane:index,context:Object.hasOwn(message,'context')});return post(message);};
 }return result;};
 let lanes=0;
 for(let n=1;n<=5;n++){
   if(n===3)events.apply('fixture','stop',{runId:run.id,revision:events.data.revision,requestId:randomUUID()});
   if(n===4)for(const store of [f.store,f.serial])store.petEvents={...store.petEvents};
   const b=f.batch(n);
   for(const [i,u]of f.users.entries()){
     b.progress.push({type:'easterPickup',profileId:u.profile.id,lifeId:'life-'+i,runId:run.id,eggType:0});
   }
   const from=messages.length;await f.store.applyArenaGroup([b]);f.serial.applyArenaProgress(b.id,b.progress,b.at);
   assert.deepEqual(comparable(f.store.data),comparable(f.serial.data));
   const current=messages.slice(from);if(n===1)lanes=current.length;
   assert.equal(current.length,lanes);assert.equal(current.filter(m=>m.context).length,[1,3,4].includes(n)?lanes:0);
 }
 assert.equal(f.pool.stats.contextTransfers,lanes*3);assert.equal(f.pool.stats.failures,0);
 assert.equal(f.pool.stats.conflicts,0);
 for(const u of f.users)assert.deepEqual(f.store.find(u.token).easter.runs[run.id].found,[2,0,0,0]);
 assert.deepEqual(recover(f.store.filePath).data.profiles,f.store.data.profiles);
});

test('reused event context still expires at its exact time boundary',async t=>{
 const f=fixture(t),{EventManager}=require('../../src/server/events/event-manager'),E=require('../../src/server/events/easter-hunt/easter-hunt');
 const events=new EventManager({now:()=>start});
 events.apply('fixture','start',{eventId:E.manifest.id,revision:events.data.revision,requestId:randomUUID()});
 const runId=events.active().id;
 events.apply('fixture','reschedule',{runId,endsAt:start+60000,revision:events.data.revision,requestId:randomUUID()});
 f.store.events=events;f.serial.events=events;
 let transfers;
 for(const [index,elapsed]of [1000,59999,60000,60001].entries()){
  const b={id:'context-expiry-'+index,at:start+elapsed,progress:f.users.map((u,i)=>({
   type:'easterPickup',profileId:u.profile.id,lifeId:'life-'+i,runId,eggType:0,
  }))};
  await f.store.applyArenaGroup([b]);f.serial.applyArenaProgress(b.id,b.progress,b.at);
  assert.deepEqual(comparable(f.store.data),comparable(f.serial.data));
  if(index===0)transfers=f.pool.stats.contextTransfers;
  assert.equal(f.pool.stats.contextTransfers,transfers);
 }
 for(const u of f.users)assert.deepEqual(f.store.find(u.token).easter.runs[runId].found,[2,0,0,0]);
 assert.equal(f.pool.stats.failures,0);assert.equal(f.pool.stats.conflicts,0);
 assert.deepEqual(recover(f.store.filePath).data.profiles,f.store.data.profiles);
});
