'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
function fixture(){
  const timers=new Map(),requests=[];let serial=0,lobby=true;
  const context={window:{},document:{hidden:false},AbortController,
    setTimeout:(fn,ms)=>{const id=++serial;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id),
    fetch:(url,options)=>new Promise((resolve,reject)=>requests.push({url,options,resolve,reject})),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../public/ui/lobby/arena-picker.js'),'utf8'),context);
  const picker=Object.create(context.window.KillexArenaPicker.prototype);
  Object.assign(picker,{owner:{isLobby:()=>lobby},dialog:{open:true},cards:new Map(),status:{},title:{},paginate(){}});
  const reply=i=>requests[i].resolve({ok:true,json:async()=>({arenas:[]})});
  return{context,picker,timers,requests,reply,lobby:value=>{lobby=value;}};
}
test('closed, hidden and arena screens never poll arena choices',async()=>{
  const f=fixture();f.context.document.hidden=true;await f.picker.load();
  f.context.document.hidden=false;f.picker.dialog.open=false;await f.picker.load();
  f.picker.dialog.open=true;f.lobby(false);await f.picker.load();
  assert.equal(f.requests.length,0);assert.equal(f.timers.size,0);
});
test('stale arena choice request cannot install another polling timer',async()=>{
  const f=fixture(),first=f.picker.load(),second=f.picker.load();
  assert.equal(f.requests[0].options.signal.aborted,true);
  f.reply(1);await second;assert.equal([...f.timers.values()].filter(t=>t.ms===4000).length,2);
  f.reply(0);await first;assert.equal(f.timers.size,1);
  f.picker.stop();assert.equal(f.timers.size,0);
});
test('hiding aborts pending choices; showing restarts once and ignores the old response',async()=>{
  const f=fixture(),first=f.picker.load();
  f.context.document.hidden=true;f.picker.syncVisibility();
  assert.equal(f.requests[0].options.signal.aborted,true);
  f.context.document.hidden=false;f.picker.syncVisibility();assert.equal(f.requests.length,2);
  f.reply(0);await first;
  assert.equal([...f.timers.values()].filter(t=>t.ms===4000).length,1,'only the current request timeout exists');
  f.reply(1);await new Promise(r=>setImmediate(r));assert.equal(f.timers.size,1);
  f.picker.dialog.open=false;f.picker.stop();assert.equal(f.timers.size,0);
});

function reservationFixture() {
  const f = fixture();
  let nextId = 0;
  f.context.window.KillexRequestIds = { create: () => 'join-' + ++nextId };
  f.picker.preferred = () => null;
  f.refuse = (index, status, retryAfter = null) => f.requests[index].resolve({
    ok: false, status, headers: {get: () => retryAfter}, json: async () => ({ error: 'Отказ' }),
  });
  return f;
}

test('a first admission rate limit leaves no seat to cancel', async () => {
  const f = reservationFixture();
  const entered = f.picker.reserve();
  f.refuse(0, 429);
  await assert.rejects(entered, { message: 'Отказ', status: 429, serverResponse: true });
  assert.equal(f.picker.pending, null);
  assert.equal(f.requests.length, 1);
  assert.equal(f.timers.size, 0);
});

test('brief refusals retry the same seat twice and stop at the retry limit', async () => {
  for (const refusals of [1, 2, 3]) {
    const f=reservationFixture(), entering=f.picker.reserve();
    const waits = Math.min(refusals, 2);
    for (let attempt = 1; attempt <= waits; attempt++) {
      f.refuse(attempt - 1, 429, '1');
      await new Promise(resolve => setImmediate(resolve));
      const [timer] = f.timers.values();
      assert(timer.ms >= attempt * 1000 && timer.ms < attempt * 1500);
      assert.equal(f.requests.length, attempt);
      timer.fn();
      await new Promise(resolve => setImmediate(resolve));
    }
    if (refusals <= 2) {
      f.reply(waits);await entering;f.picker.joined();
    } else {
      f.refuse(waits,429,'1');await assert.rejects(entering,{status:429});
    }
    for (const req of f.requests)
      assert.deepEqual(JSON.parse(req.options.body), {requestId:'join-1',preferredArenaId:null});
    assert.equal(f.timers.size,0);
    assert.equal(f.requests.length, waits + 1);
    assert.equal(f.picker.pending,null);
  }
});

test('cancel and hiding during admission backoff do not request or cancel a seat', async () => {
  for (const hide of [true,false]) {
    const f=reservationFixture(), entering=f.picker.reserve();
    f.refuse(0,429,'2');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.timers.size,1);
    if (hide) {f.context.document.hidden=true;f.picker.syncVisibility();}
    else f.picker.cancelPending();
    await assert.rejects(entering,{status:429});
    assert.equal(f.timers.size,0);
    assert.equal(f.requests.length,1);
    assert.equal(f.picker.pending,null);
  }
});

test('a long admission delay is displayed immediately and an ambiguous retry still releases its seat', async () => {
  const long=reservationFixture(), refused=long.picker.reserve();
  long.refuse(0,429,'60');await assert.rejects(refused,{status:429});
  assert.equal(long.requests.length,1);
  assert.equal(long.timers.size,0);
  const f=reservationFixture(), entering=f.picker.reserve();
  f.refuse(0,429,'1');await new Promise(resolve=>setImmediate(resolve));
  [...f.timers.values()][0].fn();await new Promise(resolve=>setImmediate(resolve));
  f.requests[1].reject(Error('Lost reply'));await new Promise(resolve=>setImmediate(resolve));
  f.refuse(2,429,'1');await assert.rejects(entering,{status:429});
  assert.equal(f.requests[3].url,'/api/arena-reservations/cancel');
  assert(f.requests.every(req=>JSON.parse(req.options.body).requestId==='join-1'));
  f.reply(3);
});

test('a rate limit after a lost reply still cancels the original request ID', async () => {
  const f = reservationFixture();
  const entered = f.picker.reserve();
  f.requests[0].reject(Error('Disconnected'));
  await new Promise(resolve => setImmediate(resolve));
  f.refuse(1, 429);
  await assert.rejects(entered, { status: 429 });
  assert.deepEqual(f.requests.map(r => JSON.parse(r.options.body).requestId), ['join-1', 'join-1', 'join-1']);
  assert.equal(f.requests[2].url, '/api/arena-reservations/cancel');
  f.reply(2);
});

test('a cancelled attempt receiving its refusal cannot clear or cancel the next attempt', async () => {
  const f = reservationFixture();
  const first = f.picker.reserve();
  f.picker.cancelPending();
  const second = f.picker.reserve();
  f.refuse(0, 429);
  await assert.rejects(first, { status: 429 });
  assert.equal(f.picker.pending.requestId, 'join-2');
  assert.equal(f.requests.length, 3);
  f.reply(1);
  f.reply(2);
  await second;
  f.picker.joined();
  assert.equal(f.picker.pending, null);
});
