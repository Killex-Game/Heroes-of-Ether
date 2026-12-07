"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const {ArenaDirectory}=require('../../src/server/arena/arena-directory');
const {arenaName}=require('../../src/server/arena/arena-names');
for (const configured of [0, 400]) test(
  configured ? 'explicit overrides still cap legacy arenas at 400' : 'automatic admission fills every available room seat',
  ()=>{
  const directory=new ArenaDirectory({now:()=>5000, policy:{maximumArenaPlayers:configured}});
  const capacity=configured || 420;
  const ready=()=>{for(const room of directory.rooms.values())if(room.status==='starting')directory.markReady(room.id);};
  ready();
  for(let i=0;i<capacity;i++){
    const id='capacity-'+i;assert(directory.enterLobby(id).ok);
    const r=directory.reserve(id);assert(r.ok);ready();
    assert(directory.confirm(id,r.ticket,r.workerLease).ok);
  }
  const rooms=directory.list();assert.equal(rooms.length,14);assert.equal(arenaName('arena-14'),'Кси');
  assert.equal(rooms.reduce((n,r)=>n+r.playing,0),capacity);
  assert(rooms.every(r=>r.capacity===30&&r.playing<=30&&!r.joinable));
  for(let i=0;i<30;i++)assert(directory.enterLobby('lobby-'+i).ok);
  assert.equal(directory.reserve('lobby-0').code,'ARENAS_FULL');
  assert.equal(directory.enterLobby('overflow').code,'ONLINE_LIMIT');
  assert(directory.leaveArena('capacity-0'));
  assert(directory.reserve('lobby-0').ok);
  assert.equal(directory.occupancy(),capacity);
});

test('reservations and lobby presence expire exactly on the next deadline, including a clock rollback',()=>{
  let now=5000;
  const directory=new ArenaDirectory({now:()=>now,policy:{workerHeartbeatTtlMs:600000,lobbyPresenceTtlMs:100,reservationTtlMs:20}});
  for(const room of directory.rooms.values())directory.markReady(room.id);
  directory.enterLobby('reserved');
  const r=directory.reserve('reserved');
  assert(r.ok);
  directory.enterLobby('renewed');
  now=5019;directory.sweep();
  assert.equal(directory.players.get('reserved').state,'reserved');
  now=5020;directory.sweep();
  assert.equal(directory.players.get('reserved').state,'lobby');
  now=5099;directory.enterLobby('renewed');
  now=5119;directory.sweep();
  assert(directory.players.has('reserved'));
  now=5120;directory.sweep();
  assert(!directory.players.has('reserved'));
  assert(directory.players.has('renewed'));
  now=4900;directory.enterLobby('renewed');
  now=5000;directory.sweep();
  assert(!directory.players.has('renewed'));
});

test('room totals follow lease loss, cancelled seats, disconnected players and maintenance reset',()=>{
  let clock=100;
  const d=new ArenaDirectory({now:()=>clock});
  for(const room of d.rooms.values()) d.markReady(room.id);
  for(const id of ['arrived','pending','spectator']) d.enterLobby(id);
  const first=d.reserve('arrived','arena-1');
  assert(d.confirm('arrived',first.ticket,first.workerLease).ok);
  assert(d.reserve('pending','arena-1').ok);
  d.remnants.set('departed-body','arena-1');
  const summary=()=>[d.occupancy(),d.roomOccupancy(null),d.roomOccupancy('arena-1'),d.list()[0].playing];
  assert.deepEqual(summary(),[3,1,3,2]);
  assert(d.disconnect('arrived'));
  assert.deepEqual(summary(),[2,1,2,1]);
  assert(d.markOffline('arena-1',first.workerLease));
  assert.deepEqual(summary(),[0,2,0,0]);
  const lease=d.markReady('arena-1'),again=d.reserve('pending','arena-1');
  assert(d.confirm('pending',again.ticket,lease).ok);
  d.clearPlayers();
  assert.deepEqual(summary(),[0,0,0,0]);
  d.enterLobby('future');
  clock+=d.policy.lobbyPresenceTtlMs;
  d.sweep();
  assert.equal(d.players.size,0);
});
