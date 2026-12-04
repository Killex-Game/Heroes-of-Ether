"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),{randomBytes}=require('node:crypto');
const {Verifier,sign,HEADER}=require('../../src/server/admin/control-transport');
const {ControlAccess}=require('../../src/server/admin/control-access');
const transport=require('../../src/server/admin/control-transport');
const {ownerCookie,sessionCookie}=require('../../public/shared/platform-contract');
test('admin bridge forwards only game cookies and preserves their values and order',()=>{
 const supported=[sessionCookie+'=game',ownerCookie+'=a=b',ownerCookie+'_challenge=challenge'];
 assert.deepEqual(transport.forwardHeaders({cookie:supported.concat('analytics=other','broken').join('; '),origin:'http://localhost',authorization:'unused'}),
   {origin:'http://localhost',cookie:supported.join('; ')});
 assert.deepEqual(transport.forwardHeaders({cookie:'preference=yes'}),{});
 assert.deepEqual(transport.forwardHeaders({}),{});
});
test('the total bridge deadline releases a pending request and clears its timer on close',async t=>{
 const http=require('node:http'),{EventEmitter}=require('node:events');
 t.mock.timers.enable({apis:['setTimeout']});
 const req=new EventEmitter();
 req.end=()=>{};
 let destroyed=0;
 req.destroy=error=>{destroyed++;req.emit('error',error);req.emit('close');};
 t.mock.method(http,'request',()=>req);
 const pending=transport.request('http://127.0.0.1','/',{timeout:100});
 const check=assert.rejects(pending,{code:'ETIMEDOUT'});
 t.mock.timers.tick(99);
 assert.equal(destroyed,0);
 t.mock.timers.tick(1);
 await check;
 t.mock.timers.tick(1000);
 assert.equal(destroyed,1);
});
test('control signatures bind the endpoint, method, scope, time and a single loopback request',()=>{
 const key=randomBytes(32),now=100000,make=()=>({method:'GET',url:'/api/admin/players',headers:{[HEADER]:sign(key,'game','GET','/api/admin/players',{},now)},socket:{remoteAddress:'127.0.0.1'}});
 for(const mutate of [r=>r.method='POST',r=>r.url+='/other',r=>r.socket.remoteAddress='203.0.113.1',r=>r.headers[HEADER]+='x'])assert.throws(()=>{const r=make();mutate(r);new Verifier(key,()=>now).read(r,'game');},e=>e.status===403);
 assert.throws(()=>new Verifier(key,()=>now).read(make(),'control'),e=>e.status===403);
 assert.throws(()=>new Verifier(key,()=>now+10001).read(make(),'game'),e=>e.status===403);
 const verifier=new Verifier(key,()=>now),request=make();verifier.read(request,'game');assert.throws(()=>verifier.read(request,'game'),e=>e.status===403);
});
test('delegated studio access respects owner identity and moderator permissions',()=>{
 const key=randomBytes(32),now=100000,access=new ControlAccess({ownerId:'owner',key,now:()=>now});
 const path='/api/admin/studio-mechanics';
 function request(actor){return {method:'GET',url:path,socket:{remoteAddress:'127.0.0.1'},
   headers:{[HEADER]:sign(key,'game','GET',path,{actor},now)}};}
 assert.equal(access.allowRoute(request({id:'owner',role:'owner'}),path).role,'owner');
 assert.throws(()=>access.allowRoute(request({id:'staff',role:'moderator'}),path),e=>e.status===403);
 assert.throws(()=>access.principal(request({id:'owner',role:'moderator'})),e=>e.status===403);
});
test('delegated game access rejects a body changed after the gateway authenticated it',()=>{
 const key=randomBytes(32),now=100000,access=new ControlAccess({ownerId:'owner',key,now:()=>now});
 const body={amount:1},digest=require('node:crypto').createHash('sha256').update(JSON.stringify(body)).digest('hex');
 const req={method:'POST',url:'/api/admin/action',headers:{[HEADER]:sign(key,'game','POST','/api/admin/action',{actor:{id:'owner',role:'owner'},bodyHash:digest},now)},socket:{remoteAddress:'127.0.0.1'}};
 access.verifyBody(req,body);assert.throws(()=>access.verifyBody(req,{amount:100}),e=>e.status===403);
});
