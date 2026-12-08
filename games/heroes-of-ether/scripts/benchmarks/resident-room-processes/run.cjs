"use strict";
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {fork}=require('node:child_process'),{randomUUID,randomBytes}=require('node:crypto');
const {ProfileStore}=require('../../../src/server/profiles/profile-store');
const {recover}=require('../../../src/server/profiles/profile-journal');
const {freshProgress}=require('../../../src/server/progression/experience-progression');
const {RoomProgressSink}=require('./progress-sink.cjs');
const {DurableCasts}=require('./durable-casts.cjs');
const {BOOSTERS}=require('../../../src/server/boosters/booster-catalog');
const wire = require('../../../public/shared/arena-wire');
const protocol = process.env.ROOM_BENCH_PROTOCOL || wire.PROTOCOL;
if (!Object.entries(wire).some(([name, value]) => name.endsWith('PROTOCOL') && name !== 'LIFE_PROFILE_PROTOCOL' && value === protocol))
  throw Error('Unknown room benchmark protocol');
const durableCasts=process.env.ROOM_BENCH_DURABLE_CASTS==='1';
const {summary}=require('./room-fixture.cjs');
const count=Number(process.argv[2]||3),workers=Number(process.argv[3]||3),seconds=Number(process.argv[4]||30);
const remote = process.env.ROOM_BENCH_REMOTE;
const publicEntry = process.env.ROOM_BENCH_PUBLIC_ENTRY === '1';
const remoteTunnelPort = Number(process.env.ROOM_BENCH_TUNNEL_PORT || 0);
const ticketEntry = process.env.ROOM_BENCH_ENTRY_TICKETS === '1';
const resumeOnAck = process.env.ROOM_BENCH_RESUME_CLOCK === undefined
  ? ticketEntry : process.env.ROOM_BENCH_RESUME_CLOCK === '1';
const loseOneAck = process.env.ROOM_BENCH_LOSE_REMOTE_ACK === '1';
if (loseOneAck && (!remote || !ticketEntry || !process.env.ROOM_BENCH_DATABASE_ROOT))
  throw Error('Lost acknowledgement check needs remote room admission and a test database');
const remoteGame = process.env.ROOM_BENCH_GAME_ORIGIN;
if(remoteGame && (!remote || !ticketEntry || new URL(remoteGame).protocol!=='wss:'))
  throw Error('Remote game clients require ticket admission and verified TLS');
const playersPerRoom = Number(process.env.ROOM_BENCH_PLAYERS_PER_ROOM || 35);
// A full first room makes the next automatic admission choose the other owner.
const automaticEntry = ticketEntry && playersPerRoom === 30;
if (!Number.isInteger(playersPerRoom) || playersPerRoom < 1 || playersPerRoom > 35) throw Error('Invalid players per room');
const peerCount=Math.max(1,Math.min(count,Number(process.env.ROOM_BENCH_PEERS)||1));
if(process.env.ROOM_BENCH_INPUTS && process.env.ROOM_BENCH_INPUTS!=='socket')throw Error('Invalid inputs');
if(process.env.ROOM_BENCH_SCENARIO && process.env.ROOM_BENCH_SCENARIO!=='balanced-split')throw Error('Invalid scenario');
if(process.env.ROOM_BENCH_INPUTS==='socket'&&!durableCasts)throw Error('Socket inputs require durable casts');
if (publicEntry && (!ticketEntry || (remote && !(Number.isInteger(remoteTunnelPort) && remoteTunnelPort > 0 && remoteTunnelPort <= 65535))))
  throw Error("Public entry requires ticket admission and a private forwarding port for a remote owner");
if (remote && (workers !== 2 || peerCount !== 2)) throw Error('Use one room process and one generator per host');
if (ticketEntry && (playersPerRoom>30 || peerCount!==count || workers!==count))
  throw Error('Ticketed run needs one owner and driver per room within its configured 30 seats');
if(![1,2,3,10,20].includes(count)||!Number.isInteger(workers)||workers<1||workers>count||seconds<10||seconds>3600)throw Error('Invalid load');
const output=path.resolve(process.argv[5]||path.join(__dirname,'../../../../../artifacts/room-processes-20261110/resident-'+count+'-'+workers));
const children=[];let store,services,aborted=false,shuttingDown=false;
async function spawn(file, index){
  if (remote && index === 1 && (file==='child.cjs'||(!remoteGame&&!publicEntry))) {
    const child = await require('./remote-node.cjs').connect(file === 'child.cjs' ? 'room' : 'players');
    children.push(child);
    return child;
  }
  const execArgv=file==='child.cjs'&&process.env.ROOM_BENCH_PROFILE_ROOMS==='1'?
  ['--cpu-prof','--cpu-prof-dir='+output]:[];
  const peerCpus=file==='peers.cjs'&&process.env.ROOM_BENCH_PEER_CPUS;
  if(peerCpus&&(process.platform!=='linux'||!/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(peerCpus)))
    throw Error('Peer CPU affinity requires a Linux CPU list');
  const child=fork(path.join(__dirname,file),[],{execArgv:peerCpus?['-c',peerCpus,process.execPath]:execArgv,
    ...(peerCpus?{execPath:'/usr/bin/taskset'}:{}),stdio:['ignore','ignore','pipe','ipc'],serialization:'advanced'});
  children.push(child);child.stderr.on('data',b=>process.stderr.write(b));return child;}
function wait(child,type,timeout=60000){return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{cleanup();reject(Error('Child timeout: '+type));},timeout);
  function cleanup(){clearTimeout(timer);child.off('message',onMessage);child.off('exit',onExit);}
  function onMessage(m){if(m.type===type){cleanup();resolve(m);}}
  function onExit(code){cleanup();reject(Error('Child exited before '+type+': '+code));}
  child.on('message',onMessage);child.once('exit',onExit);
});}
async function run(){
  if(os.freemem()<1800*1048576)throw Error('Need at least 1800 MiB free before isolated run');
  fs.mkdirSync(output,{recursive:true});
  const full=process.env.ROOM_BENCH_FULL_WORLD==='1';
  const fixture=full?(process.env.ROOM_BENCH_FIXTURE
    ? JSON.parse(fs.readFileSync(process.env.ROOM_BENCH_FIXTURE))
    : require('../database-room-fixture.cjs').createFixture()):null;
  if(fixture&&!Object.values(fixture.data.profiles).every(p=>p.testFixture==='database-capacity-20261110'))throw Error('Synthetic fixture marker required');
  const lobbyCount=full?30:0;
  const filePath=path.join(output,'data/profiles.json');
  fs.mkdirSync(path.dirname(filePath),{recursive:true});
  if(fs.existsSync(filePath))throw Error('Use a new output directory');
  const world=fixture?.data||{version:13,profiles:{},clans:{}};
  const fixtureProfiles=Object.values(world.profiles);
  const { itemAllowed }=require('../../../public/shared/quick-slot-rules');
  const tokens=new Map(),boosters=[...BOOSTERS.values()].filter(b=>itemAllowed(b,600)).map(b=>b.id);
  for(let i=0;i<count*playersPerRoom;i++){
    const fresh=fixture?null:new ProfileStore(),auth=fixture?{token:fixture.tokens[i]}:fresh.open(),p=fixture?fixtureProfiles[i]:fresh.find(auth.token);
    p.level=600;p.progress=freshProgress(600);p.name='Load '+i;p.skinId='moon-dragon';
    p.personal.nameSet=true;p.personal.introPending=false;
    tokens.set(p.id,auth.token);
    if(durableCasts){
      p.account=require('../../../src/server/accounts/account-benefits').fresh();
      p.account.vipUntil=p.account.premiumUntil=Date.now()+86400000;
      p.quickSlots=Array.from({length:6},(_,j)=>boosters[(i*6+j)%boosters.length]);
      const stock=Math.max(200,Math.ceil(seconds/6)+100);
      for(const id of p.quickSlots)p.inventory[id]=stock;

    }
    if(fresh)Object.assign(world.profiles,fresh.data.profiles);
  }
  const lobbyTokens=fixture?.tokens.slice(count*playersPerRoom,count*playersPerRoom+lobbyCount)||[];
  for(const p of fixtureProfiles.slice(count*playersPerRoom,count*playersPerRoom+lobbyCount)){
    p.wallet.coins=1000000;p.inventory.candy=100;
    p.account=require('../../../src/server/accounts/account-benefits').fresh();
    p.account.vipUntil=p.account.premiumUntil=Date.now()+86400000;
  }
  store=new ProfileStore({filePath,journal:true,incrementalSettlement:true});
  const eventKind=process.env.ROOM_BENCH_EVENT;
  if(eventKind){
    if(!['black-friday','easter-hunt'].includes(eventKind))throw Error('Invalid fixture event');
    // Isolated EventManager only; never sends an administrative command to play.
    const eventAt=Math.floor(Date.now()/60000)*60000;
    const manager=new (require('../../../src/server/events/event-manager').EventManager)({now:()=>eventAt});
    manager.apply('fixture','start',{requestId:randomUUID(),revision:manager.data.revision,
      eventId:require('../../../src/server/events/'+eventKind).manifest.id});
    manager.now=()=>Date.now();store.events=manager;
  }
  store.save(world);
  if(process.env.ROOM_BENCH_INDEPENDENT_PROGRESS)
    store.arenaPreparer=new (require('./independent-progress.cjs').IndependentProgress)(Number(process.env.ROOM_BENCH_INDEPENDENT_PROGRESS),{
      maxBatchSize:Number(process.env.ROOM_BENCH_CALCULATION_BATCH||32)});
  if(process.env.ROOM_BENCH_PROGRESS_WORKERS)
    store.arenaPreparer=new (require('../../../src/server/profiles/arena-progress-preparer').ArenaProgressPreparer)({
      parallelism:Number(process.env.ROOM_BENCH_PROGRESS_WORKERS),computeBudgetMs:50});
  const journalStats={bytes:0,peakPendingBytes:0,encodes:[],checkpoints:[],sampledFields:{}};
  const encode=store.journal.encode.bind(store.journal),checkpoint=store.journal.requestCheckpoint.bind(store.journal);
  store.journal.encode=next=>{const started=performance.now(),buffer=encode(next);
    journalStats.encodes.push(performance.now()-started);journalStats.bytes+=buffer.length;
    if(process.env.ROOM_BENCH_JOURNAL_DETAIL==='1' && journalStats.encodes.length%32===0){
      const change=JSON.parse(buffer.subarray(65).toString()).change;
      const add=(k,v)=>journalStats.sampledFields[k]=(journalStats.sampledFields[k]||0)+Buffer.byteLength(JSON.stringify(v));
      const fields=(patch,prefix)=>{for(const [k,v] of Object.entries(patch.set||{}))add(prefix+k,v);
        for(const [k,v] of Object.entries(patch.nested||{}))fields(v,prefix+k+'.');};
      fields(change,'world.');
      for(const [k,table] of Object.entries(change.tables)){
        if(k==='profileEdits')for(const patch of Object.values(table))fields(patch,'profile.');
        else add(k,table);
      }
    }
    journalStats.peakPendingBytes=Math.max(journalStats.peakPendingBytes,store.journal.pendingBytes+buffer.length);return buffer;};
  store.journal.requestCheckpoint=async()=>{const started=performance.now(),already=store.journal.running;
    await checkpoint();if(!already)journalStats.checkpoints.push(performance.now()-started);};
  const sink=new RoomProgressSink(store,{maxBatchSize:Number(process.env.ROOM_BENCH_WRITER_BATCH||64)}),all=Object.values(store.data.profiles),key=randomBytes(24).toString('hex');
  const casts=durableCasts?new DurableCasts(store,sink,tokens):null;
  services=await require('./services.cjs').startServices(store,output,lobbyTokens,casts?.queue,ticketEntry?count:0);
  const admission = services.admission;
  const configs=Array.from({length:count},(_,i)=>({id:ticketEntry?'arena-'+(i+1):'room-'+i,epoch:randomUUID(),profiles:all.slice(i*playersPerRoom,(i+1)*playersPerRoom)}));
  for(const c of configs)sink.claim(c.id,c.epoch,c.profiles.map(p=>p.id));
  let ipcBytes=0,acks=0,errors=0;const delays=[];
  const failover = process.env.ROOM_BENCH_RECOVERY === "1" && ticketEntry ?
    new (require("./room-failover.cjs").RoomFailover)(admission, sink, casts) : null;
  let lostAck = null;
  const shards=[];
  for(let i=0;i<workers;i++){
    const child=await spawn('child.cjs',i),subset=configs.filter((_,n)=>n%workers===i);
    if(admission){
      for(const c of subset)admission.bind(child,c.id,c.profiles);
      child.once('exit',()=>{
        if (failover && !shuttingDown) failover.disconnected(child).catch(error=>{console.error(error.message);aborted=true;});
        else admission.disconnect(child);
      });
    }
    for(const config of subset){sink.bind(config.id,config.epoch,child);casts?.claim(child,config);}
    child.on('message',m=>{
      if(admission && ['claimRoom','leaveRoom','roomHeartbeat'].includes(m.type))return admission.receive(child,m);
      if(m.type!=='progress'){casts?.receive(child,m);return;}
      const at=performance.now();ipcBytes+=Buffer.byteLength(JSON.stringify(m));
      (failover ? failover.commit(child,m.batch) : sink.commitFrom(child,m.batch)).then(ack=>{
        acks++;delays.push(performance.now()-at);
        if (loseOneAck && i === 1) {
          if (!lostAck) {
            lostAck = {roomId:ack.roomId, epoch:ack.epoch, sequence:ack.sequence, confirmedAgain:false};
            return;
          }
          if (ack.epoch === lostAck.epoch && ack.sequence === lostAck.sequence) lostAck.confirmedAgain = true;
        }
        if(child.connected)child.send({type:'ack',...ack});
      },error=>{if(errors++<3)console.error(error.stack);});
    });
    const ready=wait(child,'ready');child.send({type:'init',rooms:subset,key:ticketEntry?undefined:key,durableCasts,ticketEntry,
      resumeOnAck, checkpoints: !!failover});
    const shard = {child,subset,...await ready};
    if (publicEntry) for (const room of subset) {
      const rooms = admission.app.arenaRooms;
      rooms.registerTransport(room.id, rooms.delegatedRooms.get(room.id), remote && i===1 ? remoteTunnelPort : shard.port);
    }
    shards.push(shard);
  }
  const urlsByShard=shards.map(s=>s.subset.flatMap(c=>Array.from({length:playersPerRoom},(_,i)=>
    `ws://127.0.0.1:${s.port}/?room=${c.id}&player=${i}&key=${key}`)));
  const peerProcesses=[];
  for(let i=0;i<peerCount;i++){
    const peer=await spawn('peers.cjs',i);
    const localToRoom = remote || (process.env.ROOM_BENCH_PEER_PER_OWNER === '1' && peerCount === workers);
    let urls=localToRoom ? urlsByShard[i] : urlsByShard.flat().filter((_,j)=>j%peerCount===i);
    if(admission){
      urls=[];
      const shard=shards[i], room=shard.subset[0];
      for(const [index,p] of room.profiles.entries()){
        const seat=await admission.book(room.id,p.id,index,tokens.get(p.id),automaticEntry);
        const origin=publicEntry ? 'ws://127.0.0.1:'+admission.app.httpServer.address().port :
          i===1 && remoteGame ? remoteGame : 'ws://127.0.0.1:'+shard.port;
        urls.push({url:new URL(seat.path,origin).href,ticket:seat.ticket,...(publicEntry ? {session:tokens.get(p.id)} : {})});
        await new Promise(resolve=>setTimeout(resolve,150));
      }
    }
    const ready=wait(peer,'ready');
    peer.send({type:'connect',urls});await ready;peerProcesses.push(peer);
  }
  const start=performance.now(),cpu=process.cpuUsage();let peakRss=process.memoryUsage().rss,minFree=os.freemem();
  let windowAt=start,windowAck=0,windowCast=0;
  const monitor=setInterval(()=>{peakRss=Math.max(peakRss,process.memoryUsage().rss);minFree=Math.min(minFree,os.freemem());
    if(seconds>=3600&&performance.now()-windowAt>=60000){
      const castSamples=casts?.metrics.latency||[];
      console.log(JSON.stringify({windowSeconds:Math.round((performance.now()-start)/1000),
        writerDelay:summary(delays.slice(windowAck)),castLatency:summary(castSamples.slice(windowCast)),
        progressPending:sink.pending.size,castsPending:casts?.queue.waiting.length||0,
        writerRssMiB:Math.round(process.memoryUsage().rss/1048576),freeMiB:Math.round(os.freemem()/1048576),errors}));
      windowAt=performance.now();windowAck=delays.length;windowCast=castSamples.length;
    }
    if(minFree<850*1048576)aborted=true;},1000);
  for(const s of shards)s.child.send({type:'start'});
  if(process.env.ROOM_BENCH_INPUTS==='socket')for(const peer of peerProcesses)peer.send({type:'startInputs'});
  await services.start();
  console.log(JSON.stringify({started:true,rooms:count,players:count*playersPerRoom,processes:workers,seconds,output}));
  while(!aborted&&performance.now()-start<seconds*1000)await new Promise(r=>setTimeout(r,250));
  if(process.env.ROOM_BENCH_INPUTS==='socket')await Promise.all(peerProcesses.map(async peer=>{
    const done=wait(peer,'inputsStopped');peer.send({type:'stopInputs'});await done;
  }));
  shuttingDown=true;
  const reports=await Promise.all(shards.map(async s=>{const done=wait(s.child,'report');s.child.send({type:'stop'});return(await done).report;}));
  const peerReports=await Promise.all(peerProcesses.map(async peer=>{
    const done=wait(peer,'report');peer.send({type:'stop'});return(await done).report;
  }));
  clearInterval(monitor);const used=process.cpuUsage(cpu);
  const progressWorker=store.arenaPreparer?.stats;
  const serviceResults=await services.close();store=null;
  serviceResults.testDatabaseRemoved=await services.removeSyntheticDatabase();services=null;
  const saved=recover(filePath).data;
  const cursors=Object.values(saved.roomProgress);const rooms=reports.flatMap(r=>r.rooms);
  const report={scope:'isolated resident simulation + direct WebSocket state + local durable progress'+
      (durableCasts?' + real inventory/WAL casts':' (casts bypass inventory)')+
      (full?' + 1280 synthetic profiles/128 clans/30 real HTTP lobby clients':'')+
      (serviceResults.database?' + PostgreSQL verified':'')+(admission?'; ordinary HTTP reservations and delegated owner redemption on isolated profiles':'; no production arena admission in this run'),
    admission:admission?{admitted:admission.admitted,denied:admission.denied,automatic:automaticEntry,publicEntry}:null,
    peerLocation:remote && (remoteGame || publicEntry) ? 'primary including cross-host room connections' : remote ? 'beside each room' : 'local',
    resumeOnAck,
    lostAcknowledgement:lostAck,
    rooms:count,players:count*playersPerRoom,processes:workers,seconds,aborted,shards:reports,peers:peerReports,
    scenario:{inputs:process.env.ROOM_BENCH_INPUTS||'in-process tick-based',layout:process.env.ROOM_BENCH_SCENARIO||'mixed-mass',event:eventKind||null,mixedSocial:process.env.LOAD_MIXED_SOCIAL==='1',respawnDelayMs:Number(process.env.ROOM_BENCH_RESPAWN_DELAY_MS)||0,meanAlive:rooms.reduce((sum,r)=>sum+r.meanAlive,0)},
    viewMode:process.env.ROOM_BENCH_VIEWS==='camera'?'synthetic moving mass-dependent cameras':
      process.env.ROOM_BENCH_INPUTS==='socket'?'socket-reported cameras':'whole room',peerProcesses:peerCount,
    peerCpuAffinity:process.env.ROOM_BENCH_PEER_CPUS||null,
    writer:{cpuMs:(used.user+used.system)/1000,peakRss,ipcBytes,acks,errors,delayMs:summary(delays),queueWaitMs:summary(sink.queueWaitMs),...sink.metrics},
    journal:{...journalStats,encodes:summary(journalStats.encodes),checkpoints:summary(journalStats.checkpoints)},
    progressWorker,
    ...serviceResults,
    casts:casts&&{...casts.metrics,latency:summary(casts.metrics.latency),waiting:casts.queue.waiting.length,restages:casts.queue.restages},
    placement:shards.map((shard,index)=>({host:remote&&index===1?'secondary':'primary',rooms:shard.subset.map(c=>c.id),pid:shard.pid})),
    minFreeMiB:Math.round(minFree/1048576),durableSequences:cursors.reduce((s,c)=>s+c.sequence,0),
    pending:rooms.reduce((s,r)=>s+r.outbox,0),pendingCommandReplies:casts?.commandReplies.size||0,allBoosters:[...new Set(rooms.flatMap(r=>Object.keys(r.boosters)))].sort()};
  fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({done:true,aborted,pending:report.pending,errors,boosters:report.allBoosters.length,
    minHz:Math.min(...reports.flatMap(r=>(r.measuredRooms||r.rooms).map(room=>room.ticks/(r.elapsed/1000)))),
    pauses:rooms.reduce((s,r)=>s+r.pauses,0),writerP95:report.writer.delayMs.p95,minFreeMiB:report.minFreeMiB}));
  if(aborted||report.pending||errors||loseOneAck && !lostAck?.confirmedAgain||admission && (admission.admitted!==report.players || admission.denied ||
      peerReports.some(peer=>peer.connectedAtEnd!==peer.clients || peer.failures) || report.pendingCommandReplies))
    process.exitCode=1;
}
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{
  for(const child of children)if(child.connected)child.kill();
  if(services)await services.close();
  else if(store)await store.close();
});
