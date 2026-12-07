"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const {ArenaDirectory}=require('../../src/server/arena/arena-directory');
const {arenaName}=require('../../src/server/arena/arena-names');
test('lobby and ordinary arenas accept players beyond former global limits within each level band', () => {
  const directory = new ArenaDirectory({now: () => 5000, levelGroups: true});
  const ready = () => {
    for (const room of directory.rooms.values()) if (room.status === 'starting') directory.markReady(room.id);
  };
  ready();
  for (let i = 0; i < 500; i++) assert.ok(directory.enterLobby('player-' + i).ok);
  for (let i = 0; i < 450; i++) {
    const id = 'player-' + i;
    const group = i < 420 ? 'sandbox' : 'glade';
    const seat = directory.reserve(id, null, group);
    assert.ok(seat.ok);
    assert.ok(directory.confirm(id, seat.ticket, seat.workerLease, group).ok);
    ready();
  }
  const sandbox = directory.list('sandbox');
  assert.ok(sandbox.length > 14);
  assert.equal(new Set(sandbox.map(room => room.name)).size, sandbox.length);
  assert.equal(arenaName('arena-14'), 'Кси');
  assert.equal(arenaName('arena-100'), 'Арена 100');
  assert.equal(directory.roomOccupancy(null), 50);
  assert.equal(directory.occupancy(), 450);
  assert.ok(sandbox.every(room => room.capacity === 15 && room.playing <= 15));
  assert.ok(directory.list('glade').every(room => room.capacity === 30 && room.playing <= 30));
  assert.equal(directory.list('arena').length, 1);
  const full = sandbox.find(room => room.playing === 15);
  assert.equal(directory.reserve('player-450', full.id, 'sandbox', true).code, 'CLAN_ARENA_FULL');
  const redirect = directory.reserve('player-450', full.id, 'sandbox');
  assert.ok(redirect.ok && redirect.redirected);
  assert.equal(directory.rooms.get(redirect.arenaId).group, 'sandbox');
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
