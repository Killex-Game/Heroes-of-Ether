"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const {ArenaDirectory}=require('../../src/server/arena/arena-directory');
const {arenaName}=require('../../src/server/arena/arena-names');
test('30-seat rooms preserve the 400-player admission limit and 30 lobby seats',()=>{
  const directory=new ArenaDirectory({now:()=>5000});
  const ready=()=>{for(const room of directory.rooms.values())if(room.status==='starting')directory.markReady(room.id);};
  ready();
  for(let i=0;i<400;i++){
    const id='capacity-'+i;assert(directory.enterLobby(id).ok);
    const r=directory.reserve(id);assert(r.ok);ready();
    assert(directory.confirm(id,r.ticket,r.workerLease).ok);
  }
  const rooms=directory.list();assert.equal(rooms.length,14);assert.equal(arenaName('arena-14'),'Кси');
  assert.equal(rooms.reduce((n,r)=>n+r.playing,0),400);
  assert(rooms.every(r=>r.capacity===30&&r.playing<=30&&!r.joinable));
  for(let i=0;i<30;i++)assert(directory.enterLobby('lobby-'+i).ok);
  assert.equal(directory.reserve('lobby-0').code,'ARENAS_FULL');
  assert.equal(directory.enterLobby('overflow').code,'ONLINE_LIMIT');
  assert(directory.leaveArena('capacity-0'));
  assert(directory.reserve('lobby-0').ok);
  assert.equal(directory.occupancy(),400);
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
