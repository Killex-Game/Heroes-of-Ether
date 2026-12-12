'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createHmac,randomUUID}=require('node:crypto'),{once}=require('node:events');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {ProfileStore}=require('../../src/server/profiles/profile-store');
const {createGameServer}=require('../../src/server/game-server');
const {Arena}=require('../../src/server/arena/arena-simulation');
const launch=require('../../src/server/platform/launch');
const {PlatformSessions}=require('../../src/server/platform/sessions');
const {validate}=require('../../src/server/platform/config');
const {versions}=require('../../public/shared/entry-documents');
const registration={name:'Мерлин',acceptedDocuments:versions};
const NOW=Date.UTC(2026,10,25,12), config={enabled:true,vkAppId:'123',okAppId:'789',appSecret:'test-app-secret',sessionSecret:'a'.repeat(64),requirePlatform:false};
function signed(extra={},secret=config.appSecret){const fields={vk_app_id:'123',vk_user_id:'456',vk_ts:String(NOW/1000),...extra};
 const q=Object.keys(fields).sort().map(k=>k+'='+encodeURIComponent(fields[k])).join('&');return q+'&sign='+createHmac('sha256',secret).update(q).digest('base64url');}
const ok={vk_client:'ok',vk_ok_app_id:'789',vk_ok_user_id:'9007199254740993'};
test('OK supports signed milliseconds with the same time limits as seconds',()=>{
 const params = signed({...ok,vk_ts:String(NOW)});
 const expected = launch.verify(signed(ok), config, NOW);
 for (const delta of [-30000, 0, 300000])
   assert.deepEqual(launch.verify(params,config,NOW+delta),expected);
 for (const delta of [-30001,300001]) assert.equal(launch.verify(params,config,NOW+delta),null);
 assert.equal(launch.verify(params.replace(String(NOW),String(NOW+1)),config,NOW),null);
 assert.equal(launch.verify(signed({vk_ts:String(NOW)}),config,NOW),null);
 for(const vk_ts of ['',String(NOW).slice(1),String(NOW)+'0','+'+NOW,NOW+'.0'])
   assert.equal(launch.verify(signed({...ok,vk_ts}),config,NOW),null);
});
test('OK launch failures stay anonymous and repeated diagnostics are bounded',t=>{
 const notices=[];
 t.mock.method(console,'warn',message=>notices.push(message));
 const fields=signed({...ok,vk_ok_app_id:'888'});
 assert.equal(launch.verifyRequest(fields,config,NOW),null);
 assert.equal(launch.verifyRequest(fields,config,NOW+1000),null);
 assert.equal(launch.verifyRequest(signed(ok),config,NOW+301000),null);
 assert.equal(launch.verifyRequest(signed(ok,'wrong-key'),config,NOW),null);
 assert.deepEqual(notices,['PLATFORM_LAUNCH_REJECTED ok ok-app','PLATFORM_LAUNCH_REJECTED ok expired','PLATFORM_LAUNCH_REJECTED ok signature']);
});
function store(t,journal=false){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'heroether-social-')); const filePath=path.join(dir,'profiles.json');const s=new ProfileStore({filePath,journal,now:()=>NOW});t.after(async()=>{await s.close();fs.rmSync(dir,{recursive:true,force:true});});return s;}
test('signed site and stable OK LongID; original VK ID does not move an OK profile',()=>{
 const a=launch.verify(signed(ok),config,NOW),b=launch.verify(signed({...ok,vk_user_id:'987',vk_original_vk_id:'456'}),config,NOW);
 assert.deepEqual(a,b);assert.equal(a.userId,'9007199254740993');assert.equal(launch.profileToken(a,config.sessionSecret),launch.profileToken(b,config.sessionSecret));
 assert.notEqual(launch.profileToken(a,config.sessionSecret),launch.profileToken(launch.verify(signed({vk_user_id:a.userId}),config,NOW),config.sessionSecret));
 assert.throws(()=>launch.profileToken({...a},config.sessionSecret),/NOT_VERIFIED/);
 for(const p of [{...ok,vk_ok_app_id:'790'},{...ok,vk_ok_user_id:''},{...ok,vk_ok_user_id:'9223372036854775808'},{vk_client:'evil'}, {vk_app_id:'124'},{vk_ts:String(NOW/1000-301)},{vk_ts:String(NOW/1000+31)},{vk_user_id:'0'},{vk_user_id:'0456'},{vk_ok_user_id:'123'}])assert.equal(launch.verify(signed(p),config,NOW),null);
 assert.equal(launch.verify(signed(ok)+'&vk_client=vk',config,NOW),null);
 assert.equal(launch.verify(signed(ok).replace('vk_client=ok','vk_client=vk'),config,NOW),null);
 assert.equal(launch.verify(signed()+'&client=ok',config,NOW).network,'vk');
});
test('released entry policy matches the official application and preserves private settings',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'heroether-entry-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'social-platforms.local.json'),load=()=>require('../../src/server/platform/config').read(dir);
 const input={...config,vkAppId:'54922331',okAppId:null};fs.writeFileSync(file,JSON.stringify(input));
 assert.deepEqual(load(),{...input,okAppId:'512005071599',requirePlatform:true});
 assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),input);
 fs.writeFileSync(file,JSON.stringify(config));assert.deepEqual(load(),config);
});
test('invalid configuration fails closed; disabled integration needs no credentials',()=>{
 assert.equal(validate(null),null);assert.equal(validate({enabled:false}),null);
 for(const bad of [{...config,vkAppId:123},{...config,sessionSecret:''},{...config,okAppId:789},{...config,requirePlatform:undefined}])assert.throws(()=>validate(bad),/CONFIG_INVALID/);
});
test('one new profile across login, device, restart and app-secret rotation; guests stay untouched',t=>{
 const s=store(t),guest=s.open(),before=structuredClone(s.find(guest.token));
 const identity=launch.verify(signed(ok),config,NOW),first=s.openPlatform(identity,config.sessionSecret,registration);
 s.transact(first.token,randomUUID(),'earned',p=>{p.wallet.coins+=7;p.inventory.freeze=3;});
 const again=s.openPlatform(launch.verify(signed({...ok,vk_user_id:'987'}),config,NOW),config.sessionSecret);
 assert.equal(again.profile.id,first.profile.id);assert.equal(again.profile.wallet.coins,107);assert.equal(Object.keys(s.data.profiles).length,2);assert.deepEqual(s.find(guest.token),before);
 const restored=new ProfileStore({filePath:s.filePath,now:()=>NOW}),rotated={...config,appSecret:'new-app-secret'};
 const binding=restored.find(first.token).platformIdentity;
 restored.find(first.token).platformIdentity=Object.fromEntries(Object.entries(binding).reverse());
 const next=restored.openPlatform(launch.verify(signed(ok,rotated.appSecret),rotated,NOW),config.sessionSecret);
 assert.equal(next.profile.id,first.profile.id);assert.equal(next.profile.inventory.freeze,3);
 assert.throws(()=>restored.openPlatform(identity,'b'.repeat(64)),/восстановить профиль/);assert.equal(Object.keys(restored.data.profiles).length,2);
});
test('failed save issues neither session nor profile; WAL restores the binding',async t=>{
 const s=store(t,true),sessions=new PlatformSessions(config,{now:()=>NOW}),identity=sessions.authenticate(signed());
 const before=s.data,save=s.save;s.save=()=>{throw Error('disk failed');};assert.throws(()=>sessions.issue(identity,s,undefined,registration),/disk failed/);assert.strictEqual(s.data,before);assert.equal(sessions.sessions.size,0);s.save=save;
 const result=sessions.issue(identity,s,undefined,registration),persisted=require('../../src/server/profiles/profile-journal').recover(s.filePath).data;
 assert(Object.values(persisted.profiles).some(p=>p.id===result.profile.id&&p.platformIdentity.userId==='456'));
});
test('bearer and socket tickets expire; invalid tickets never fall back to another cookie profile',t=>{
 let at=NOW;const s=store(t),sessions=new PlatformSessions(config,{now:()=>at,maxSessions:2}),identity=sessions.authenticate(signed());
 const a=sessions.issue(identity,s,undefined,registration),b=sessions.issue(identity,s,undefined,registration),fallback=()=>{throw Error('cookie fallback');};
 const req=raw=>({headers:{authorization:'Bearer '+raw}});
 assert.equal(s.find(sessions.token(req(a.ticket),fallback)).id,a.profile.id);
 assert.equal(sessions.token({headers:{'sec-websocket-protocol':'sferorumiya-state-v1, killex-session.'+b.ticket}},fallback),sessions.token(req(a.ticket),fallback));
 assert.throws(()=>sessions.issue(identity,s,undefined,registration),e=>e.status===503);assert.equal(sessions.token(req('b'.repeat(64)),fallback),undefined);
 at+=12*3600000;assert.equal(sessions.token(req(a.ticket),fallback),undefined);assert.equal(sessions.sessions.size,2);
 sessions.issue(identity,s,undefined,registration);assert.equal(sessions.sessions.size,1);
});
test('real HTTP launch without cookies, strict origin, no guest fallback, preserved admin frame protection',async t=>{
 const s=store(t),app=createGameServer({profiles:s,socialConfig:config,wallNow:()=>NOW,autoTick:false,arena:new Arena({etherCount:0})});
 t.after(()=>app.close());app.httpServer.listen(0,'127.0.0.1');await once(app.httpServer,'listening');const base='http://127.0.0.1:'+app.httpServer.address().port;
 const login=()=>fetch(base+'/api/platform/session',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({launch:signed(ok),registration})});
 const results=await Promise.all([login(),login()]),sessions=await Promise.all(results.map(r=>{assert.equal(r.status,200);return r.json();}));
 assert.equal(Object.keys(s.data.profiles).length,1);assert.notEqual(sessions[0].ticket,sessions[1].ticket);
 const read=await fetch(base+'/api/profile',{headers:{Authorization:'Bearer '+sessions[0].ticket}});assert.equal(read.status,200);const p=(await read.json()).profile;assert.equal(p.platform,'ok');assert.equal(read.headers.get('set-cookie'),null);
 const invalid=await fetch(base+'/api/profile',{headers:{Authorization:'Bearer '+'0'.repeat(64)}});assert.equal(invalid.status,401);assert.equal(Object.keys(s.data.profiles).length,1);
 const cross=await fetch(base+'/api/platform/session',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://evil.invalid'},body:JSON.stringify({launch:signed()})});assert.equal(cross.status,403);
 const page=await fetch(base+'/?'+signed());assert.equal(page.headers.get('referrer-policy'),'no-referrer');assert.equal(page.headers.get('x-frame-options'),null);
 const admin=await fetch(base+'/admin.html');assert.equal(admin.headers.get('x-frame-options'),'DENY');
 const WebSocket=require('ws'),ws=new WebSocket(base.replace('http:','ws:')+'/', ['sferorumiya-state-v1','killex-session.'+sessions[0].ticket],{headers:{Origin:base}});
 t.after(()=>ws.terminate());await once(ws,'open');assert.equal(ws.protocol,'sferorumiya-state-v1');ws.close();
});
test('platform-only server refuses anonymous registration',async t=>{
 const s=store(t),app=createGameServer({profiles:s,socialConfig:{...config,requirePlatform:true},autoTick:false,arena:new Arena({etherCount:0})});
 t.after(()=>app.close());app.httpServer.listen(0,'127.0.0.1');await once(app.httpServer,'listening');const r=await fetch('http://127.0.0.1:'+app.httpServer.address().port+'/api/profile');assert.equal(r.status,401);assert.equal(Object.keys(s.data.profiles).length,0);
});
test('direct site displays the inactive provider choice, signed VK and OK open the current account',async t=>{
 const profiles=store(t),legacy=profiles.open();
 const app=createGameServer({profiles,socialConfig:{...config,requirePlatform:true},wallNow:()=>NOW,autoTick:false});
 t.after(()=>app.close());app.httpServer.listen(0,'127.0.0.1');await once(app.httpServer,'listening');
 const base='http://127.0.0.1:'+app.httpServer.address().port;
 const guest={Cookie:'sferorumiya_session='+legacy.token};
 for(const path of ['/','/?ref=share','/index.html','/joker.html']){
   const response=await fetch(base+path,{headers:guest}),html=await response.text();
   assert.equal(response.status,200);assert.equal(html.match(/<button[^>]+disabled/g)?.length,2);
   assert.match(html,/Войти через VK/);assert.match(html,/Войти через ОК/);assert.doesNotMatch(html,/gameLoading|vk-bridge|social-platform\.js/);assert.match(html,/href="#terms"/);assert.match(html,/href="#policy"/);
 }
 assert.equal((await fetch(base+'/api/profile',{headers:guest})).status,401);
 const ids=[];
 for(const extra of [{},ok,{},ok]){
   const launch=signed(extra),shell=await fetch(base+'/?'+launch);
   assert.match(await shell.text(),ids.length < 2 ? /welcome\/register\.js/ : /gameLoading/);
   const login=await fetch(base+'/api/platform/session',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({launch, registration:{...registration,name:extra===ok?'Лисёнок':'Огонёк'}})});
   assert.equal(login.status,200);const {ticket}=await login.json();
   const {profile}=await(await fetch(base+'/api/profile',{headers:{...guest,Authorization:'Bearer '+ticket}})).json();
   assert.equal(profile.platform,extra===ok?'ok':'vk');ids.push(profile.id);
 }
 assert.notEqual(ids[0],ids[1]);assert.deepEqual(ids.slice(0,2),ids.slice(2));assert.equal(Object.keys(profiles.data.profiles).length,3);
 app.maintenance.set(true);
 const offline=await fetch(base+'/');assert.equal(offline.status,503);assert.match(await offline.text(),/maintenance/);
});
test('only a VK session can request the linked identities of the two people in an open mini-profile', async t => {
  const profiles = store(t);
  const app = createGameServer({profiles, socialConfig:config, wallNow:()=>NOW, autoTick:false, arena:new Arena({etherCount:0})});
  t.after(() => app.close());
  app.httpServer.listen(0, '127.0.0.1');
  await once(app.httpServer, 'listening');
  const base = 'http://127.0.0.1:' + app.httpServer.address().port;
  const enter = async fields => {
    const response = await fetch(base + '/api/platform/session', {method:'POST',
      headers:{'Content-Type':'application/json', Origin:base}, body:JSON.stringify({launch:signed(fields),registration:{...registration,name:'Герой'+(fields.vk_user_id||'ок')}})});
    assert.equal(response.status, 200);
    return response.json();
  };
  const viewer = await enter({vk_user_id:'111'}), player = await enter({vk_user_id:'222'}),
    partner = await enter({vk_user_id:'333'}), okViewer = await enter(ok), guest = profiles.open();
  const account = async session => {
    const response = await fetch(base + '/api/profile', {headers:{Authorization:'Bearer ' + session.ticket}});
    assert.equal(response.status, 200);
    return profiles.byId((await response.json()).profile.id);
  };
  const actor = await account(player), spouse = await account(partner);
  actor.social = {marriage:{partnerId:spouse.id, at:NOW}, gifts:[], invitations:[], inviteReadyAt:0};
  spouse.social = {marriage:{partnerId:actor.id, at:NOW}, gifts:[], invitations:[], inviteReadyAt:0};
  profiles.find(guest.token).personal.vkUrl = 'https://vk.com/id444';
  const read = async (id, headers, query='?vkPhotos=1') => {
    const response = await fetch(base + '/api/players/' + id + query, {headers});
    assert.equal(response.status, 200);
    return (await response.json()).player;
  };
  const vk = {Authorization:'Bearer ' + viewer.ticket};
  const observed = await read(actor.id, vk);
  assert.deepEqual(observed.vkPhotoUsers, {[actor.id]:'222', [spouse.id]:'333'});
  assert.equal(observed.platformIdentity, undefined);
  assert.equal(observed.social.marriage.partner.platformIdentity, undefined);
  assert.equal((await read(actor.id, vk, '')).vkPhotoUsers, undefined);
  assert.equal((await read(guest.profile.id, vk)).vkPhotoUsers, undefined);
  assert.equal((await read(actor.id, {Authorization:'Bearer ' + okViewer.ticket})).vkPhotoUsers, undefined);
  assert.equal((await read(actor.id, {Cookie:'sferorumiya_session=' + guest.token})).vkPhotoUsers, undefined);
  assert.equal(profiles.view(actor).vkPhotoUsers, undefined);
});
test('real PostgreSQL retains social identity and progress atomically',{skip:!process.env.HEROETHER_PG_TEST_CONFIG},async t=>{
 const {PostgreSQLState}=require('../../src/server/persistence/postgresql-state'),{pack}=require('../../src/server/persistence/state-snapshot');
 const cfg={...JSON.parse(fs.readFileSync(process.env.HEROETHER_PG_TEST_CONFIG,'utf8')),schema:'heroether_test_'+randomUUID().replaceAll('-','')};
 const state=new PostgreSQLState(cfg),s=store(t);
 try{
  const beforeWorld={...s.data,_journalRevision:1},before=pack(beforeWorld,{});await state.initialize(before);await state.acquire(before);
  const identity=launch.verify(signed(ok),config,NOW),a=s.openPlatform(identity,config.sessionSecret,registration);
  s.transact(a.token,randomUUID(),'earned',p=>{p.wallet.coins+=5;p.inventory.freeze=7;});
  const world={...s.data,_journalRevision:2},next=pack(world,{}),put=state.put;
  state.put=async function(client,docs){await put.call(this,client,docs.slice(0,1));throw Error('injected social save failure');};
  await assert.rejects(state.sync(next),/injected social/);state.put=put;assert.deepEqual((await state.read()).world,beforeWorld);
  await state.sync(next);const read=await state.read();assert.deepEqual(read.world,world);
  const restored=new ProfileStore({now:()=>NOW});restored.data=read.world;
  assert.deepEqual(restored.byId(a.profile.id).personal.acceptedDocuments,{...versions,acceptedAt:NOW});
  const reopened=restored.openPlatform(identity,config.sessionSecret);assert.equal(reopened.profile.id,a.profile.id);assert.equal(reopened.profile.inventory.freeze,7);assert.equal(reopened.profile.wallet.coins,105);
 }finally{assert(/^heroether_test_[a-f0-9]{32}$/.test(cfg.schema));await state.pool.query(`DROP SCHEMA ${state.table} CASCADE`);state.manifestValue=null;await state.close();}
});

test('new VK and OK users leave no profile or ticket until a valid nickname and both current documents are accepted', t => {
  const s = store(t), sessions = new PlatformSessions(config, {now: () => NOW});
  for (const [index, fields] of [{}, ok].entries()) {
    const query = '?' + signed(fields);
    const identity = sessions.authenticate(query);
    const name = ['Мерлин', 'Эмбер'][index];
    assert.equal(sessions.needsRegistration(query, s), true);
    for (const input of [undefined, {name}, {name, acceptedDocuments: {privacy: versions.privacy}},
      {name, acceptedDocuments: {agreement: versions.agreement}},
      {name, acceptedDocuments: {...versions, privacy: 'expired'}},
      {...registration, name: index ? 'Мерлин' : ''}]) {
      assert.throws(() => sessions.issue(identity, s, undefined, input));
      assert.equal(Object.keys(s.data.profiles).length, index);
      assert.equal(s.socialBindings.size, index);
      assert.equal(sessions.sessions.size, index * 2);
    }
    const {profile} = sessions.issue(identity, s, undefined, {name, acceptedDocuments: versions});
    assert.deepEqual(s.byId(profile.id).personal.acceptedDocuments, {...versions, acceptedAt: NOW});
    assert.equal(sessions.needsRegistration(query, s), false);
    assert.equal(sessions.issue(identity, s).profile.id, profile.id);
  }
});

test('public pages and online count need no session, set no cookies and do not count readers', async t => {
  const s = store(t), app = createGameServer({profiles:s, socialConfig:{...config,requirePlatform:true}, wallNow:()=>NOW, autoTick:false, arena:new Arena({etherCount:0})});
  t.after(() => app.close());
  app.httpServer.listen(0, '127.0.0.1');
  await once(app.httpServer, 'listening');
  const base = 'http://127.0.0.1:' + app.httpServer.address().port;
  const {documents} = require('../../public/shared/entry-documents');
  for (const [url, key] of [['/terms','agreement'], ['/policy','privacy']]) {
    const res = await fetch(base + url);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('set-cookie'), null);
    const html = await res.text();
    assert(html.includes(documents[key].title) && html.includes(versions[key]));
    for (const [i, [heading, text]] of documents[key].sections.entries()) {
      assert(html.includes(`<a href="#section-${i}">${heading}</a>`));
      assert(html.includes(`<section id="section-${i}"><h2>${heading}</h2>`));
      for (const clause of text.split('\n\n')) assert(html.includes(`<p>${clause}</p>`));
    }
    assert.doesNotMatch(html, /[\u2013\u2014]/u);
    assert.doesNotMatch(html, /<script/);
    const head = await fetch(base + url, {method:'HEAD'});
    assert.equal(head.status,200);
    assert.equal(await head.text(),'');
  }
  const online = await fetch(base + '/api/online');
  assert.equal(online.headers.get('set-cookie'),null);
  assert.deepEqual(await online.json(), {total:0});
  assert.equal(Object.keys(s.data.profiles).length, 0);
});
