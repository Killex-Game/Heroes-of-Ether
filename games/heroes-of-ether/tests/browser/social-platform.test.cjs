'use strict';
// Real game HTTP + browser bootstrap; SDK host replies are mocked explicitly.
// Real VK/OK launch and payment tests require registered app credentials.
const test=require('node:test'),assert=require('node:assert/strict'),{once}=require('node:events'),{createHmac}=require('node:crypto');
const playwright=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {createGameServer}=require('../../src/server/game-server'),{Arena}=require('../../src/server/arena/arena-simulation');
const config={enabled:true,requirePlatform:false,vkAppId:'123',okAppId:'789',appSecret:'browser-test-secret',sessionSecret:'c'.repeat(64)};
for (const engine of ['chromium','firefox','webkit']) test(engine + ': VK portraits in the mini-profile only, with independent fallbacks', async t => {
  const app = createGameServer({socialConfig:config, autoTick:false, arena:new Arena({etherCount:0}), testBots:{enabled:false}});
  t.after(() => app.close());
  app.httpServer.listen(0, '127.0.0.1');
  await once(app.httpServer, 'listening');
  const base = 'http://127.0.0.1:' + app.httpServer.address().port;
  const linked = userId => {
    const identity = require('../../src/server/platform/launch').verify(signed('vk', userId), config);
    const opened = app.profiles.openPlatform(identity, config.sessionSecret, {name:'Герой'+userId,acceptedDocuments:require('../../public/shared/entry-documents').versions});
    return app.profiles.find(opened.token);
  };
  const player = linked('456'), spouse = linked('789'), guest = app.profiles.open().profile;
  spouse.skinId = 'crystal-guardian';
  const at = Date.now();
  for (const [subject, partner] of [[player,spouse],[spouse,player]]) {
    subject.personal.nameSet = true;
    subject.personal.introPending = false;
    subject.personal.guidePending = false;
    subject.social = {marriage:{partnerId:partner.id,at}, invitations:[], gifts:[], inviteReadyAt:0};
  }
  const browser = await playwright[engine].launch({headless:true, ...(engine==='chromium'?{channel:'chrome'}:{})});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/vendor/vk-bridge/browser.min.js', route => route.fulfill({contentType:'application/javascript', body:`
    window.vkCalls = [];
    window.vkBridge = {async send(method, params) {
      window.vkCalls.push([method, params]);
      if (method === 'VKWebAppInit') return {result:true};
      const id = params.user_id;
      if (window.photoMode === 'denied') throw Error('denied');
      if (window.photoMode === 'late') await new Promise(resolve => (window.pendingPhotos ||= []).push(resolve));
      const photo = 'https://sun9-12.userapi.com/' + (window.photoMode === 'broken' ? 'missing' : id) + '.png';
      if (id === 789 && window.photoMode === 'missing') return {id};
      if (window.photoMode === 'placeholder') return {id, photo_200:'https://vk.ru/images/camera_200.png'};
      if (window.photoMode === 'outside') return {id, photo_200:'https://photo.example.invalid/avatar.png'};
      if (window.photoMode === 'closed') return {id, is_closed:true, can_access_closed:false, photo_200:photo};
      return {id:window.photoMode === 'mismatch' ? 77 : id, photo_200:photo};
    }};
  `}));
  const external = [];
  await page.route('https://sun9-12.userapi.com/**', async route => {
    const headers = await route.request().allHeaders();
    external.push({referer:headers.referer, authorization:headers.authorization});
    if (route.request().url().endsWith('/missing.png')) return route.fulfill({status:404});
    return route.fulfill({contentType:'image/png', body:Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlGXzAAAAAASUVORK5CYII=', 'base64')});
  });
  await page.goto(base + '/?' + signed('vk'));
  await page.waitForFunction(() => window.KillexPlatformSession?.network() === 'vk' && window.KillexPlayerProfile);
  const open = id => page.evaluate(id => window.KillexPlayerProfile.open(id).then(() => null), id);
  const mode = value => page.evaluate(v => { window.photoMode = v; window.vkCalls.length = 0; }, value);
  const photos = page.locator('#playerProfileDialog img.vk-profile-photo');
  const hero = page.locator('#playerProfileDialog .public-player-avatar .avatar-disc > img');
  const ids = () => page.evaluate(() => window.vkCalls.filter(([key]) => key === 'VKWebAppGetUserInfo').map(([,p])=>p.user_id).sort());
  assert.deepEqual(await ids(), []);
  await open(player.id);
  await page.waitForFunction(() => document.querySelectorAll('#playerProfileDialog img.vk-profile-photo').length === 3);
  assert.deepEqual(await ids(), [456,789]);
  assert.equal(await page.locator('.public-spouse-button img.vk-profile-photo').getAttribute('src'), 'https://sun9-12.userapi.com/789.png');
  assert.equal(await page.locator('#lobby img.vk-profile-photo').count(), 0);
  assert(external.length && external.every(headers => !headers.referer && !headers.authorization));
  assert.equal(await hero.getAttribute('data-skin-id'), player.skinId);
  assert.equal(await page.locator('.public-player-social > .player-avatar img.vk-profile-photo').getAttribute('src'), 'https://sun9-12.userapi.com/456.png');
  await page.locator('.public-spouse-button').click();
  await page.waitForFunction(() => document.querySelector('.public-player-social > .player-avatar img.vk-profile-photo')?.src.endsWith('/789.png'));
  assert.equal(await hero.getAttribute('data-skin-id'), spouse.skinId);
  await mode('missing');
  await open(player.id);
  await page.waitForFunction(() => document.querySelectorAll('#playerProfileDialog img.vk-profile-photo').length === 2);
  assert.equal(await page.locator('.public-spouse-button img.vk-profile-photo').count(), 0);
  for (const failure of ['mismatch','denied','closed','placeholder','outside','broken']) {
    await mode(failure);
    const failedPhoto = failure === 'broken' ? page.waitForResponse('**/missing.png') : null;
    await open(player.id);
    if (failedPhoto) assert.equal((await failedPhoto).status(), 404);
    assert.deepEqual(await ids(), [456,789]);
    assert.equal(await photos.count(), 0);
    assert.equal(await page.locator('.public-spouse-button .avatar-disc img').count(), 1);
  }
  await mode('late');
  await open(player.id);
  await open(guest.id);
  await page.evaluate(() => window.pendingPhotos.forEach(done => done()));
  assert.equal(await photos.count(), 0);
  assert.deepEqual(await ids(), [456,789]);
});
function signed(site,userId='456'){const f={vk_app_id:'123',vk_user_id:userId,vk_ts:String(site==='ok'?Date.now():Math.floor(Date.now()/1000)),...(site==='ok'?{vk_client:'ok',vk_ok_app_id:'789',vk_ok_user_id:'9007199254740993'}:{})};const q=Object.keys(f).sort().map(k=>k+'='+encodeURIComponent(f[k])).join('&');return q+'&sign='+createHmac('sha256',config.appSecret).update(q).digest('base64url');}
for(const engine of ['chromium','firefox','webkit'])test(engine+': iframe session transport and reload for VK/OK; ordinary page has zero SDK requests',async t=>{
 const app=createGameServer({socialConfig:config,autoTick:false,arena:new Arena({etherCount:0}),testBots:{enabled:false}});t.after(()=>app.close());
 app.httpServer.listen(0,'127.0.0.1');await once(app.httpServer,'listening');const base='http://127.0.0.1:'+app.httpServer.address().port;
 const browser=await playwright[engine].launch({headless:true,...(engine==='chromium'?{channel:'chrome'}:{})});t.after(()=>browser.close());
 for (const site of ['vk','ok']) app.profiles.openPlatform(require('../../src/server/platform/launch').verify(signed(site), config), config.sessionSecret,{name:'Игрок'+site,acceptedDocuments:require('../../public/shared/entry-documents').versions});
 const context=await browser.newContext();
 await context.route('**/social-container*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><iframe style="width:100%;height:600px" src="'+base+'/platform-test?'+signed(new URL(route.request().url()).searchParams.get('site'))+'"></iframe>'}));
 await context.route('**/platform-test*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="referrer" content="no-referrer"><script src="/shared/social-platform.js"></script><body>Platform transport fixture</body>'}));
 let sdkRequests=0;
 await context.route('**/vendor/vk-bridge/browser.min.js',route=>{sdkRequests++;return route.fulfill({contentType:'application/javascript',body:'window.vkBridge={send:function(method){window.bridgeMethod=method;return Promise.resolve({result:true});}};'});});
 const ordinary=await context.newPage();await ordinary.goto(base+'/platform-test');assert.equal(await ordinary.evaluate(()=>!!window.KillexPlatformSession),false);assert.equal(sdkRequests,0);
 for(const site of ['vk','ok']){
  const page=await context.newPage();await page.goto(base.replace('127.0.0.1','localhost')+'/social-container?site='+site);
  const frame=page.frames().find(f=>f.url().includes('/platform-test'));
  assert(frame);await frame.waitForFunction(()=>window.KillexPlatformSession);
  const first=await frame.evaluate(async()=>{await KillexPlatformSession.ready;const r=await fetch('/api/profile');return {status:r.status,data:await r.json(),method:window.bridgeMethod,url:location.search,protocols:KillexPlatformSession.socketProtocols()};});
  assert.equal(first.status,200);assert.equal(first.data.profile.platform,site);assert.equal(first.method,'VKWebAppInit');assert.equal(first.url,'?social_launch=1');assert.equal(first.protocols.length,1);
  assert.equal(await frame.evaluate(async()=>(await fetch(new URL('/api/profile',location.href))).status),200);
  assert.equal((await context.cookies()).length,0);
  await frame.goto(frame.url());const reloaded=await frame.evaluate(async()=>{const r=await fetch('/api/profile');return r.json();});assert.equal(reloaded.profile.id,first.data.profile.id);
  const bad=await frame.evaluate(async()=>{sessionStorage.setItem('heroether.social-session.v1',JSON.stringify({ticket:'0'.repeat(64),network:'vk',expiresAt:Date.now()+100000}));return true;});assert(bad);
  await frame.goto(frame.url());assert.equal(await frame.evaluate(async()=>(await fetch('/api/profile')).status),401);
  await page.close();
 }
 assert.equal(Object.keys(app.profiles.data.profiles).length,2);
});

test('VK opens the actual lobby and the owned boss iframe uses the same profile', async t => {
  const app = createGameServer({ socialConfig: config, autoTick: false });
  t.after(() => app.close());
  app.httpServer.listen(0, '127.0.0.1');
  await once(app.httpServer, 'listening');
  const base = 'http://127.0.0.1:' + app.httpServer.address().port;
  const browser = await playwright.chromium.launch({channel:'chrome', headless:true});
  t.after(() => browser.close());
  const ctx = await browser.newContext();
  const parentServer = require('node:http').createServer((req, res) => {
    res.writeHead(200, {'Content-Type':'text/html'});
    res.end('<iframe src="'+base+'/?'+signed('vk')+'"></iframe>');
  });
  parentServer.listen(0, '127.0.0.1');
  await once(parentServer,'listening');
  t.after(() => parentServer.close());
  await ctx.route('**/vendor/vk-bridge/browser.min.js', route => route.fulfill({contentType:'application/javascript',
    body:'window.vkBridge={send: async () => ({ result:true })}' }));
  const page = await ctx.newPage();
  const observed = [];
  page.on("requestfailed", r => observed.push(new URL(r.url()).pathname+" "+r.failure()?.errorText));
  page.on("framenavigated", f => observed.push(f.url().split("?")[0]));
  page.on("pageerror", e => observed.push(e.name + " " + e.message.split("?")[0].slice(0,120)));
  page.on("response", r => { const p=new URL(r.url()).pathname; if(r.status()>=400 || p==="/api/platform/session" || p==="/") observed.push(r.status()+" "+p); });
  const initial = page.waitForResponse(r => r.url() === base + '/api/profile', {timeout:15000}).catch(() => undefined);
  await page.goto('http://127.0.0.1:'+parentServer.address().port+'/social-container-live');
  const firstVisit = page.frameLocator('iframe');
  await firstVisit.locator('#personalDialog[data-cosmos] #profileNickname').fill('Смельчак',{timeout:5000});
  const checklist = firstVisit.locator('.entry-checklist button');
  const viewer = firstVisit.locator('dialog.entry-document[open]');
  for(const index of [0,1]) {
    await checklist.nth(index).click();
    await viewer.getByRole('checkbox').check();
    await viewer.getByRole('button',{name:'Готово'}).click();
  }
  assert.equal(observed.some(line=>line.includes('/api/platform/session')),false);
  await firstVisit.locator('#personalDialog [type=submit]').click();
  const response = await initial;
  assert.ok(response,observed.slice(-15).join(", ")+" iframeCount="+page.frames().length);
  assert.equal(response.status(),200);
  const profile = (await response.json()).profile;
  assert.equal(profile.platform,'vk');
  const frame = page.frames().find(f => f.url().startsWith(base));
  await frame.waitForFunction(() => window.JokerTransition?.enter);
  await frame.evaluate(() => window.JokerTransition.enter(null,true));
  const event = await (async () => {
    const until = Date.now()+15000;
    while(Date.now()<until) {
      const child = frame.childFrames().find(f => f.url().includes('/joker.html'));
      if(child) return child;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error('The event frame did not open');
  })();
  await event.waitForFunction(() => window.KillexPlatformSession?.socketProtocols().length === 1);
  const eventProfile = await event.evaluate(async ()=>(await (await fetch('/api/profile')).json()).profile);
  assert.equal(eventProfile.id, profile.id);
  assert.equal(Object.keys(app.profiles.data.profiles).length,1);
});

test('VK and OK maintenance in a cross-origin frame dismisses the host preview before any login', async t => {
  const app = createGameServer({socialConfig:config, autoTick:false});
  t.after(() => app.close());
  app.httpServer.listen(0,'127.0.0.1');
  await once(app.httpServer,'listening');
  const base = 'http://127.0.0.1:' + app.httpServer.address().port;
  const browser = await playwright.chromium.launch({headless:true,channel:'chrome'});
  t.after(() => browser.close());
  for (const site of ['vk','ok']) {
    app.maintenance.set(true);
    const context = await browser.newContext();
    const page = await context.newPage();
    let logins = 0;
    page.on('request', req => { if(new URL(req.url()).pathname === '/api/platform/session') logins++; });
    const parentServer = require('node:http').createServer((req,res) => {
      res.writeHead(200,{'Content-Type':'text/html'});
      res.end(
      '<script>window.initCount=0;addEventListener("message",e=>{if(e.origin==='+JSON.stringify(base)+' && e.data.handler==="VKWebAppInit")window.initCount++})</script><iframe src="'+base+'/?'+signed(site)+'"></iframe>');
    });
    parentServer.listen(0,'127.0.0.1');
    await once(parentServer,'listening');
    t.after(()=>parentServer.close());
    await page.goto('http://127.0.0.1:'+parentServer.address().port+'/platform-host');
    await page.waitForFunction(() => window.initCount === 1);
    const frame = page.frames().find(f => f.url().startsWith(base));
    await frame.getByRole('heading',{name:'Техническое обновление'}).waitFor();
    assert.equal(logins,0);
    assert.equal((await frame.evaluate(async () => (await fetch('/api/profile')).status)),503);
    const launch = frame.url();
    app.maintenance.set(false);
    await frame.getByRole('button',{name:'Вернуться в игру'}).click();
    await frame.waitForFunction(() => document.documentElement.dataset.maintenance !== 'true');
    assert.equal(frame.url(),launch);
    await context.close();
  }
  assert.equal(Object.keys(app.profiles.data.profiles).length,0);
});

for (const [engine, device] of [['chromium','Pixel 7'], ['webkit','iPhone 13']]) {
  test(engine + ': mobile VK hide and restore reach lobby and boss frame while the document remains visible', async t => {
    const browser = await playwright[engine].launch(engine === 'chromium' ? {channel:'chrome'} : {});
    t.after(() => browser.close());
    const context = await browser.newContext(playwright.devices[device]);
    const root = require('node:path').resolve(__dirname, '../../public');
    const page = await context.newPage();
    const bridge = `window.vkBridge={subscribe(fn){window.hostEvent=type=>fn({detail:{type}})},send:async()=>({result:true})}`;
    const scripts = '<meta charset="utf-8"><script src="/shared/social-platform.js"></script><script src="/arena/game-audio.js"></script>';
    await page.route('https://vk-audio.test/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/vendor/vk-bridge/browser.min.js') return route.fulfill({contentType:'text/javascript',body:bridge});
      if (url.pathname === '/api/platform/session') return route.fulfill({json:{ticket:'a'.repeat(64),network:'vk',expiresAt:Date.now()+60000}});
      if (url.pathname.endsWith('.js')) return route.fulfill({path:require('node:path').join(root,url.pathname)});
      if (url.pathname === '/joker.html') return route.fulfill({contentType:'text/html',body:scripts+'<button>Играть</button>'});
      return route.fulfill({contentType:'text/html',body:'<script>window.JokerTransition={ownsFrame:w=>document.querySelector("iframe")?.contentWindow===w}</script>'+scripts+'<button>Играть</button><iframe src="/joker.html"></iframe>'});
    });
    await page.goto('https://vk-audio.test/?vk_app_id=123');
    await page.evaluate(()=>KillexPlatformSession.ready);
    const frames = page.frames();
    assert.equal(frames.length,2);
    for(const frame of frames){
      await frame.evaluate(()=>{
        class MediaProbe extends EventTarget {
          constructor(){super();this.paused=true;this.volume=1;this.currentTime=0;}
          play(){this.paused=false;return Promise.resolve();}
          pause(){this.paused=true;}
        }
        window.music=new KillexAudio.LobbyMusic({Audio:MediaProbe,volume:.5});
        window.effects=new KillexAudio.Player({Audio:MediaProbe,volume:.4});
        music.setActive(true);effects.unlock();
      });
      await frame.getByRole('button',{name:'Играть'}).click();
      assert.equal(await frame.evaluate(()=>!document.hidden && !music.audio.paused && effects.play('shop')),true);
    }
    const emit=type=>page.evaluate(type=>hostEvent(type),type);
    await emit('VKWebAppViewHide');await emit('VKWebAppViewHide');
    for(const frame of frames){
      assert.deepEqual(await frame.evaluate(()=>[document.hidden,KillexPlatformSession.viewHidden(),music.audio.paused,
        effects.voices.get('shop')[0].audio.paused,effects.play('title')]),[false,true,true,true,false]);
      await frame.getByRole('button',{name:'Играть'}).click();
      assert.equal(await frame.evaluate(()=>music.audio.paused),true);
    }
    await frames[1].evaluate(()=>music.setEnabled(false));
    await emit('VKWebAppViewRestore');await emit('VKWebAppViewRestore');
    for(const [index,frame] of frames.entries()){
      assert.deepEqual(await frame.evaluate(()=>[music.audio.paused,music.volume,effects.volume,effects.voices.get('shop')[0].audio.paused]),
        [index===1,.5,.4,true]);
    }
    await emit('VKWebAppViewHide');
    await page.evaluate(()=>Object.defineProperty(document,'hidden',{value:true,configurable:true}));
    await emit('VKWebAppViewRestore');
    assert.equal(await page.evaluate(()=>music.audio.paused),true);
    await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
    assert.equal(await page.evaluate(()=>music.audio.paused),false);
    for(const value of [null,{ticket:'a'.repeat(64),expiresAt:Date.now()-1,network:'vk'},{ticket:'a'.repeat(64),network:'vk'}]){
      await page.evaluate(value=>sessionStorage.setItem('heroether.social-session.v1',JSON.stringify(value)),value);
      await page.goto('https://vk-audio.test/?social_launch=1');
      const error=await page.evaluate(()=>KillexPlatformSession.ready.then(()=>'',e=>e.message));
      assert.match(error,/Открой игру заново/);assert.doesNotMatch(error,/Одноклассник|\bOK\b/i);
    }
  });
}

for (const engine of ['chromium', 'firefox', 'webkit']) test(engine + ': public links and first visit have separate consent state', async t => {
  const app = createGameServer({socialConfig:{...config,requirePlatform:true}, autoTick:false, arena:new Arena({etherCount:0})});
  t.after(() => app.close());
  app.httpServer.listen(0, '127.0.0.1');
  await once(app.httpServer, 'listening');
  const base = 'http://127.0.0.1:' + app.httpServer.address().port;
  const browser = await playwright[engine].launch({headless:true, ...(engine==='chromium'?{channel:'chrome'}:{})});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => {if (new URL(r.url()).pathname.startsWith('/api/')) requests.push(new URL(r.url()).pathname);});
  await page.route('**/vendor/vk-bridge/browser.min.js', route => route.fulfill({contentType:'application/javascript',body:`window.vkBridge={send:async method=>{if(method!=='VKWebAppInit')throw Error('unexpected SDK call');return {result:true}}};`}));
  const viewer = page.locator('.entry-document[open]');
  for (const [width, height] of [[1366,768],[390,780],[780,360]]) {
    await page.setViewportSize({width,height});
    const capture = async name => {
      if (process.env.ENTRY_PREVIEW && engine==='chromium') await page.screenshot({path:require('node:path').join(process.env.ENTRY_PREVIEW, name+'-'+width+'.png')});
    };
    await page.goto(base + '/#policy');
    await page.waitForFunction(() => document.getElementById('online').textContent==='0');
    assert.equal(await viewer.locator('h2').textContent(), 'Политика конфиденциальности');
    assert.equal(await viewer.locator('input').count(),0);
    await capture('policy');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !location.hash);
    assert.equal(await page.locator('.actions button:disabled').count(), 2);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('main .art .age').textContent(),'16+');
    assert.equal(await page.locator('main .site-footer a[data-document]').count(),3);
    assert.ok(await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const [art, age, card, footer, heading, online] = ['.cover','.age','main','.site-footer','h1','.online'].map(box);
      return age.top >= art.top && age.right <= art.right && age.left > art.left + art.width * .7 &&
        age.bottom < art.top + art.height * .23 && footer.bottom <= card.bottom &&
        footer.top >= art.bottom - .5 && online.left > heading.right && online.right < card.right &&
        document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight;
    }));
    await capture('site');
    await page.locator('.site-footer a[href="#about"]').click();
    assert.equal(await viewer.locator('h2').textContent(),'О нас');
    assert.match(await viewer.locator('article').textContent(),/Герои Эфира/);
    assert.equal(await viewer.locator('input, small, details').count(),0);
    await capture('about');
    await viewer.locator('header button').click();
    await page.waitForFunction(() => !location.hash);
    await page.goto(base + '/#about');
    await page.reload();
    assert.equal(await viewer.locator('h2').textContent(),'О нас');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !location.hash);
    for (const [hash,title] of [['terms','Пользовательское соглашение']]) {
      await page.locator('a[href="#'+hash+'"]').click();
      assert.equal(await viewer.locator('h2').textContent(),title);
      const {agreement} = require('../../public/shared/entry-documents').documents;
      assert.deepEqual(await viewer.locator('article p').allTextContents(),agreement.sections.flatMap(([,body])=>body.split('\n\n')));
      await viewer.locator('summary').click();
      await viewer.locator('details button').last().click();
      assert.equal(await page.evaluate(()=>location.hash),'#'+hash);
      assert(await viewer.locator('h3').last().evaluate(n=>{
        const area = n.closest('article').getBoundingClientRect();
        const rect = n.getBoundingClientRect();
        return rect.top >= area.top && rect.bottom <= area.bottom;
      }));
      await viewer.locator('header button').click();
      await page.waitForFunction(() => !location.hash);
    }
    requests.length = 0;
    await page.goto(base + '/?' + signed('ok'));
    const input = page.locator('#profileNickname');
    const rows = page.locator('.entry-checklist button');
    await rows.first().waitFor();
    assert.equal(await rows.count(),2);
    const save = page.locator('.personal-form [type=submit]');
    await input.fill('Арден');
    await capture('effi');
    await rows.first().click();
    await viewer.locator('footer button').click();
    assert.equal(await rows.first().getAttribute('aria-pressed'),'false');
    for (const i of [0,1,0]) {
      await rows.nth(i).click();
      assert.match(await viewer.locator("footer label").textContent(),i===0?/ознакомился с политикой/:/принимаю условия/);
      await viewer.locator('input').click();
      if (i===1) await capture('accept');
      await viewer.locator('footer button').click();
      assert.equal(await save.isEnabled(), i===1);
    }
    assert.equal(await input.inputValue(),'Арден');
    await input.press('Enter');
    assert.deepEqual(requests, []);
    assert.equal(Object.keys(app.profiles.data.profiles).length,0);
  }
  // The missing privacy mark is still off. Confirm it and submit once.
  await page.locator('.entry-checklist button').first().click();
  await viewer.locator('input').click();
  await viewer.locator('footer button').click();
  await page.route(url=>url.searchParams.get("social_launch")==="1",route=>route.fulfill({
    contentType:"text/html",body:"<title>Герои Эфира</title>"
  }));
  await page.locator('.personal-form [type=submit]').click();
  await page.waitForURL(base+'/?social_launch=1');
  assert.deepEqual(requests, ['/api/platform/session']);
  const profiles=Object.values(app.profiles.data.profiles);
  assert.equal(profiles.length,1);
  const {acceptedAt,...accepted}=profiles[0].personal.acceptedDocuments;
  assert.ok(acceptedAt>0);
  assert.deepEqual(accepted,require('../../public/shared/entry-documents').versions);
  assert.deepEqual(errors, []);
});
