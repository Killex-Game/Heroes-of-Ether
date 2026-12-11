"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),http=require('node:http'),{once}=require('node:events'),{randomUUID,randomBytes}=require('node:crypto');
const {temporary}=require('../temp'),{ProfileStore}=require('../../src/server/profiles/profile-store'),{OwnerAccess}=require('../../src/server/admin/owner-access'),{ControlAccess}=require('../../src/server/admin/control-access'),{createControlServer}=require('../../src/server/admin/control-server'),{createGameServer}=require('../../src/server/game-server'),{Arena}=require('../../src/server/arena/arena-simulation'),otp=require('../../src/server/admin/admin-otp');
test('player feedback reaches independent admin, moderator handles it offline, authentication and retries remain strict',async t=>{
 let at=Date.UTC(2026,10,17,12);const now=()=>at,dir=temporary(t,'feedback-http'),profiles=new ProfileStore({now}),owner=profiles.open(),player=profiles.open(),key=randomBytes(32);
 const access=new OwnerAccess({ownerId:owner.profile.id,now});
 const reserve=http.createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');const port=reserve.address().port;await new Promise(r=>reserve.close(r));
 const gameUrl='http://127.0.0.1:'+port,control=createControlServer({access,key,gameUrl,directory:path.join(dir,'control'),publicDir:path.resolve(__dirname,'../../public'),mediaDirectory:path.join(dir,'news-media'),now});
 control.server.listen(0,'127.0.0.1');await once(control.server,'listening');const base='http://127.0.0.1:'+control.server.address().port;
 let app=createGameServer({profiles,ownerAccess:new ControlAccess({ownerId:owner.profile.id,key,url:base,directory:path.join(dir,'control'),now}),wallNow:now,autoTick:false,arena:new Arena({etherCount:0}),testBots:{enabled:false}});
 app.httpServer.listen(port,'127.0.0.1');await once(app.httpServer,'listening');t.after(async()=>{if(app)await app.close();await control.close();});
 const password='Feedback isolated owner password';await access.login({password,setupCode:access.bootstrapCode},{method:'POST',headers:{host:new URL(base).host,origin:base,'content-type':'application/json'},socket:{remoteAddress:'127.0.0.1'}},{setHeader(){}},{id:owner.profile.id},true);access.session=null;
 function client(){let cookie='',csrf='';return async(route,body,extra={})=>{const r=await fetch(base+'/api/admin/'+route,{method:body?'POST':'GET',headers:{origin:base,cookie,...(body?{'content-type':'application/json','x-owner-csrf':csrf}:{}),...extra},...(body?{body:JSON.stringify(body)}:{})});if(r.headers.getSetCookie().length)cookie=r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');const data=await r.json();if(data.csrf)csrf=data.csrf;return{status:r.status,data};};}
 const ownerApi=client(),modApi=client();assert.equal((await ownerApi('feedback')).status,401);await ownerApi('auth/login',{login:'owner',password});
 const enroll=(await ownerApi('security/enroll-begin',{password})).data;await ownerApi('security/enroll-confirm',{enrollmentId:enroll.enrollmentId,code:otp.code(enroll.secret,Math.floor(at/30000))});at+=30000;
 const created=(await ownerApi('moderators',{action:'create',login:'helper',name:'Помощник',reason:'Изолированный тест',password,code:otp.code(enroll.secret,Math.floor(at/30000))})).data;
 const login=(await modApi('auth/login',{login:'helper',password:created.temporaryPassword})).data;
 assert.equal((await modApi('auth/verify',{code:otp.code(login.secret,Math.floor(at/30000)),newPassword:'Feedback personal moderator password'})).status,200);
 assert.equal((await modApi('metrics-history?range=1h')).status,403,'Grafana telemetry is owner-only');
 const send=async(body,headers={})=>{const r=await fetch(gameUrl+'/api/feedback',{method:'POST',headers:{origin:gameUrl,'content-type':'application/json',cookie:'sferorumiya_session='+player.token,...headers},body:JSON.stringify(body)});return{status:r.status,data:await r.json()};};
 const input={text:'<img src=x onerror=alert(1)>\n🌟'.repeat(20),requestId:randomUUID(),playerId:owner.profile.id,playerName:'Поддельный ник'};
 assert.equal((await send(input,{cookie:''})).status,401);assert.equal((await send(input,{origin:'https://evil.example'})).status,403);
 assert.equal((await send({...input,text:'а'.repeat(1001)})).status,400);
 const result=await send(input);assert.equal(result.status,200,JSON.stringify(result));assert.equal((await send(input)).data.number,result.data.number);
 assert.equal((await fetch(base+'/_control/feedback',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)})).status,403);
 const list=await modApi('feedback');assert.equal(list.status,200);assert.equal(list.data.total,1);const detail=(await modApi('feedback?number=1')).data;assert.equal(detail.playerId,player.profile.id);assert.equal(detail.playerName,player.profile.name);assert.equal(detail.dueAt-detail.createdAt,72*3600000);
 at+=60001;
 const sender=profiles.open();
 profiles.find(sender.token).wallet.bucks=120;
 const grant={action:'gift',giftId:'clover',targetId:player.profile.id,anonymous:true,message:'Спасибо за игру',confirmed:true,requestId:randomUUID()};
 profiles.socialAction(sender.token,grant);
 const received=profiles.publicPlayer(player.profile.id,player.profile.id).social.gifts[0].history[0];
 const outsider=profiles.publicPlayer(player.profile.id,sender.profile.id).social.gifts[0].history[0];
 assert.equal(outsider.message,grant.message);assert.equal(outsider.reportOrdinal,undefined);assert.equal(outsider.fromId,undefined);
 const complaint={text:'Прошу проверить сообщение',requestId:randomUUID(),gift:{recipientId:player.profile.id,id:'clover',ordinal:received.reportOrdinal,senderId:'forged',originalMessage:'forged'}};
 assert.equal((await send(complaint,{cookie:'sferorumiya_session='+sender.token})).status,404);
 const accepted=await send(complaint);assert.equal(accepted.status,200,JSON.stringify(accepted));assert.equal(accepted.data.number,2);
 assert.equal(JSON.stringify(accepted.data).includes(sender.profile.id),false);
 assert.equal((await send({...complaint,requestId:randomUUID()})).data.number,2);
 for(const reviewer of [ownerApi,modApi]){
   const ticket=(await reviewer('feedback?number=2')).data;assert.equal(ticket.gift.senderId,sender.profile.id);
   assert.equal(ticket.gift.recipientId,player.profile.id);assert.equal(ticket.gift.originalMessage,grant.message);
   assert.equal(ticket.gift.anonymous,true);assert.equal(ticket.gift.price,15);assert.equal(ticket.text,complaint.text);
 }
 const giftTicket=(await modApi('feedback?number=2')).data;
 assert.equal(giftTicket.dueAt-giftTicket.createdAt,48*3600000);
 const decision={number:2,version:1,status:'processed',requestId:randomUUID()};
 assert.equal((await modApi('feedback',decision)).status,400);
 decision.resolution='removed';
 const removed=await modApi('feedback',decision);assert.equal(removed.status,200,JSON.stringify(removed));
 assert.equal(removed.data.resolution,'removed');assert.equal((await modApi('feedback',decision)).data.version,2);
 for(const viewer of [player.profile.id,sender.profile.id]){
   const gift=profiles.publicPlayer(player.profile.id,viewer).social.gifts[0];
   assert.equal(gift.count,1);assert.equal(gift.history[0].message,undefined);
 }
 assert.equal((await modApi('feedback?number=2')).data.gift.originalMessage,grant.message);
 at+=60001;
 const report=await send({kind:'content',text:'Проверьте материал в профиле',requestId:randomUUID()});
 assert.equal(report.status,200);
 const open=(await modApi('feedback?status=complaints')).data.items;
 assert.deepEqual(open.map(t=>t.number),[report.data.number]);assert.equal(open[0].dueAt-open[0].createdAt,48*3600000);
 await app.close();app=null;assert.equal((await modApi('feedback?number=1')).status,200);
 const change={number:1,version:1,status:'processed',requestId:randomUUID()};assert.equal((await modApi('feedback',change,{'x-owner-csrf':'bad'})).status,403);
 assert.equal((await modApi('feedback',change)).data.status,'processed');assert.equal((await modApi('feedback',change)).data.version,2);
 assert.equal((await ownerApi('feedback?number=1')).data.handledBy,'Помощник');assert.equal((await modApi('moderators')).status,403);
 await modApi('logout',{});assert.equal((await modApi('feedback')).status,401);
});
