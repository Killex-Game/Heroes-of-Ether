"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const {ProfileStore}=require('../../src/server/profiles/profile-store');
function freeze(value){if(value&&typeof value==='object'&&!Object.isFrozen(value)){
  for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;}
function fixture(){
  const at=Date.parse('2026-11-12T12:00:00Z'),store=new ProfileStore({now:()=>at});
  const user=store.open();store.startLife(user.profile.id,'history-life');
  const p=store.find(user.token);
  p.progress.recentVictims={expired:at-1,active:at+60000};
  p.progress.absorptionVictims={expired:at-1,active:at+60000};
  const base=freeze(store.data),original=structuredClone(base);
  const event=e=>({profileId:p.id,lifeId:'history-life',...e});
  return {at,store,user,p,base,original,event};
}
test('mass and time samples retain immutable victim histories without changing expiry semantics',()=>{
  const f=fixture();
  const result=f.store.arenaProgressDraft(f.base,'sample-history',[
    f.event({type:'massPeak',mass:30000}),f.event({type:'lifeTime',durationSeconds:20})],f.at).next;
  const p=f.store.find(f.user.token,result);
  assert.equal(p.progress.maxMass,30000);
  for(const field of ['recentVictims','absorptionVictims'])assert.strictEqual(p.progress[field],f.p.progress[field]);
  assert.notStrictEqual(p.progress.session,f.p.progress.session);
  assert.deepEqual(f.base,f.original);
});
test('first absorption detaches histories; repeats, pruning and failed batches leave the base intact',()=>{
  const f=fixture(),hit=id=>f.event({type:'absorbed',victimProfileId:id,victimDefeated:true,gain:100});
  const events=[f.event({type:'lifeTime',durationSeconds:20}),hit('one'),hit('one'),hit('active'),hit('two')];
  const result=f.store.arenaProgressDraft(f.base,'absorb-history',events,f.at).next;
  const p=f.store.find(f.user.token,result);
  assert.equal(p.progress.absorptionKills,2);assert.equal(p.progress.absorbedMass,200);
  for(const field of ['recentVictims','absorptionVictims']){
    assert.notStrictEqual(p.progress[field],f.p.progress[field]);
    assert.deepEqual(p.progress[field],{active:f.at+60000,one:f.at+180000,two:f.at+180000});
  }
  assert.deepEqual(f.base,f.original);
  assert.throws(()=>f.store.arenaProgressDraft(f.base,'bad-history',[...events,f.event({type:'massPeak',mass:-1})],f.at));
  assert.strictEqual(f.store.data,f.base);assert.deepEqual(f.base,f.original);
});

test('natural ether receipts isolate the running life and count only new pickups', () => {
  const f = fixture();
  const gather = (natural, extra) => f.event({type: 'alchemyGather', natural, ...extra});
  const batch = [gather(5), gather(3), gather(50, {lifeId: 'old-life'}), gather(7)];
  const result = f.store.arenaProgressDraft(f.base, 'natural-only', batch, f.at).next;
  const p = f.store.find(f.user.token, result);
  assert.equal(p.alchemy.natural, (f.p.alchemy?.natural || 0) + 7);
  assert.equal(p.progress.session.alchemyNatural, 7);
  assert.strictEqual(p.activity, f.p.activity);
  assert.strictEqual(p.quests, f.p.quests);
  assert.equal(f.store.arenaProgressDraft(result, 'repeated-total', batch, f.at), null);
  assert.throws(() => f.store.arenaProgressDraft(f.base, 'invalid-total', [...batch, gather(-1)], f.at));
  const mixed = f.store.arenaProgressDraft(f.base, 'mixed', [...batch, f.event({type: 'massPeak', mass: 35000})], f.at).next;
  assert.equal(f.store.find(f.user.token, mixed).progress.maxMass, 35000);
  assert.equal(f.store.find(f.user.token, mixed).alchemy.natural, p.alchemy.natural);
  assert.deepEqual(f.base, f.original);
});

test('only previously checked and shared victim histories escape another scan', () => {
  const {validateProgress} = require('../../src/server/progression/experience-progression');
  const f = fixture(), p = structuredClone(f.p);
  let scans = 0;
  const source = {opponent: f.at};
  p.progress.recentVictims = new Proxy(source, {ownKeys(value) { scans++; return Reflect.ownKeys(value); }});
  const previous = {...p.progress};
  validateProgress(p, previous);
  validateProgress(p, previous);
  assert.equal(scans, 1);
  validateProgress(p);
  assert.equal(scans, 2);
  source.opponent = -1;
  assert.throws(() => validateProgress(p, previous));
  source.opponent = f.at;
  validateProgress(p, previous);
  p.progress.absorptionVictims = {unexpected: -1};
  assert.throws(() => validateProgress(p, previous));
});
