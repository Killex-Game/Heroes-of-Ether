'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const calendar = require('../../public/shared/clan-season-calendar');
const snapshots = require('../../src/server/persistence/state-snapshot');
const {ProfileStore} = require('../../src/server/profiles/profile-store');
const {ScheduledOwnerEntry} = require('../../src/server/runtime/scheduled-owner-entry');
const reset = require('../../scripts/development/reset-for-release.cjs');
const launch = Date.UTC(2026, 11, 11);
function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-world-test-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  return root;
}
test('world reset starts each clan mode at one, including an early switch and year boundary', () => {
  const start = calendar.season(launch).start;
  const switchAt = launch + 86400000;
  const settings = {seasons:[], calendarSchedule:[{start, mode:'quests', switches:[{at:switchAt, mode:'battle'}]}]};
  const world = reset.resetWorld({profiles:{}, clans:{}, clanQuests:settings, eventDailyRankingStartedAt:start}, launch, calendar);
  const control = JSON.parse(JSON.stringify(world.clanQuests));
  assert.equal(world.eventDailyRankingStartedAt, launch);
  const first = calendar.forWorld(launch, control);
  const second = calendar.forWorld(first.end, control);
  const third = calendar.forWorld(second.end, control);
  assert.deepEqual([first,second,third].map(s=>[s.mode,s.number]), [['quests',1],['battle',1],['battle',2]]);
  assert.equal(calendar.forWorld(third.end, control).number, 2);
  assert.throws(() => reset.resetWorld({unexpectedLedger:{}}, launch, calendar), /Review world field/);
});
test('only an authenticated panel entry provisions the owner and later entries reuse saved progress', async t => {
  const filePath = path.join(temp(t), 'profiles.json');
  const ownerId = randomUUID();
  const pass = 'a'.repeat(43);
  const open = () => {
    const profiles = new ProfileStore({filePath});
    profiles.ownerId = ownerId;
    const entry = new ScheduledOwnerEntry({desired:()=>null}, {ownerId, checkGamePass:async p=>p===pass}, profiles, Date.now, true);
    return {profiles,entry};
  };
  const request = p => ({headers:{cookie:'killex_owner_game='+p}});
  const {profiles,entry} = open();
  assert.equal(await entry.admit(request('b'.repeat(43))), false);
  assert.equal(Object.keys(profiles.data.profiles).length, 0);
  const req = request(pass);
  assert.deepEqual(await Promise.all([entry.admit(req), entry.admit(request(pass))]), [true,true]);
  const token = entry.requestTokens.get(req);
  assert.equal(Object.keys(profiles.data.profiles).length, 1);
  assert.equal(profiles.find(token).id, ownerId);
  assert.equal(profiles.find(token).level, 1);
  assert.equal(profiles.find(token).personal.nameSet, false);
  profiles.transact(token, randomUUID(), 'fund', p=>{p.wallet.coins += 10;});
  const again = open();
  const next = request(pass);
  assert.equal(await again.entry.admit(next), true);
  assert.equal(again.profiles.find(again.entry.requestTokens.get(next)).wallet.coins, 110);
  assert.equal(Object.keys(again.profiles.data.profiles).length, 1);
});
test('offline reset validates its backup, clears PostgreSQL and chat, and can finish again after a partial file install',
  {skip:!process.env.HEROETHER_PG_TEST_CONFIG}, async t => {
  const root = temp(t);
  const data = path.join(root,'data');
  fs.mkdirSync(data);
  fs.mkdirSync(path.join(root,'config'));
  const config = {...JSON.parse(fs.readFileSync(process.env.HEROETHER_PG_TEST_CONFIG)),schema:'heroether_test_'+randomUUID().replaceAll('-','')};
  fs.writeFileSync(path.join(root,'config/postgresql.local.json'),JSON.stringify(config));
  const game = path.resolve(__dirname,'../..');
  const save = (name, value) => fs.writeFileSync(path.join(data,name),JSON.stringify(value));
  const old = {version:1, _journalRevision:42, profiles:{older:{level:77}},clans:{former:{score:4}},competition:{season:7}};
  const chat = {version:1,_journalRevision:8,clans:{},achievementCounts:{older:1},messageReceipts:{}};
  save('profiles.json',old);save('clan-chat.json',chat);save('game-events.json',{version:1,events:[]});
  const source = snapshots.readLocal(data,true);
  const state = new (require('../../src/server/persistence/postgresql-state').PostgreSQLState)(config);
  await state.initialize(source.snapshot);
  try {
    const ticket = reset.plan(source,launch,calendar,snapshots);
    await assert.rejects(reset.apply(root,{...ticket, target:'invalid'},game));
    assert.equal((await state.read()).snapshot.digest,source.snapshot.digest);
    const result = await reset.apply(root,ticket,game);
    assert.deepEqual([result.previousProfiles,result.previousClans,result.profiles,result.clans,result.season], [1,1,0,0,1]);
    // The database committed first. Reproduce an interruption before the chat file rename.
    save('clan-chat.json',chat);
    await reset.apply(root,ticket,game);
    const persisted = await state.read();
    assert.equal(persisted.snapshot.digest,ticket.target);
    assert.equal(snapshots.readLocal(data,true).snapshot.digest,ticket.target);
    assert.deepEqual(persisted.auxiliary['clan-chat.json'].achievementCounts,{});
  } finally {
    assert.match(config.schema,/^heroether_test_[a-f0-9]{32}$/);
    await state.pool.query('DROP SCHEMA '+state.table+' CASCADE');
    await state.close();
  }
});
