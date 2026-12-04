'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const wire=require('../../public/shared/arena-wire');
const {ArenaStateStream}=require('../../src/server/arena/state-stream');
const {ArenaStateWorkers}=require('../../src/server/arena/state-workers');
function client(protocol,pool){
  const ws={readyState:1,bufferedAmount:0,protocol,playerId:'p'},decoder=new wire.Decoder(),raw=[],states=[];
  const send=(_,data)=>{const packet=JSON.parse(data);raw.push(packet);const decoded=decoder.decode(packet);
    delete decoded.foodDelta;states.push(structuredClone(decoded));};
  const stream=pool?pool.createStream('room',ws,send):new ArenaStateStream(ws,send,()=>0);
  return {ws,decoder,raw,states,stream};
}
function snapshot(tick,ether){return {type:'state',tick,world:{width:6000,height:4000},
  players:[{id:'p',name:'Путник 😀',x:100,y:100,mass:100,radius:20,parts:[{id:'part',x:100,y:100,mass:100,radius:20}]}],
  ether,projectiles:[],hazards:[],events:[],audioEvents:[],visualEvents:[]};}
test('relative food positions match v10 through reorders, view reentry and worker recovery',async t=>{
  const pool=new ArenaStateWorkers({maxWorkers:1,onError:()=>{}});
  t.after(()=>pool.close());
  const current=client(wire.FOOD_MOTION_PROTOCOL,pool), legacy=client(wire.PLAYER_SCHEMA_PROTOCOL);
  const local=client(wire.FOOD_MOTION_PROTOCOL);
  const wait=async predicate=>{
    const end=Date.now()+5000;
    while(!predicate()){if(Date.now()>end)throw Error('Worker timeout');await delay(5);}
  };
  let sawRelative=false;
  for(let tick=1;tick<=18;tick++){
    const ids=[0xffffffff,0,18,65536,17,0x80000000];
    if(tick%3===0)ids.reverse();if(tick===8)ids.length=3;
    const ether=ids.map((id,j)=>({id:'e'+id.toString(36),x:tick===3?-0.5:tick===6?6553.5:(j+tick/10),y:4100-tick-j/10,value:5,radius:6,color:'#bfa3ff',ejected:true}));
    const frame=snapshot(tick,ether);
    if(tick===10)for(const p of [legacy,local,current])p.stream.viewport={x:4000,y:2000,width:500,height:500};
    if(tick===12)for(const p of [legacy,local,current])p.stream.viewport=null;
    for(const p of [legacy,local,current])p.stream.publish(frame);
    await wait(()=>current.raw.at(-1)?.tick===tick);
    assert.deepEqual(current.states.at(-1),legacy.states.at(-1));
    assert.deepEqual([...local.decoder.food],[...legacy.decoder.food]);
    assert.deepEqual([...current.decoder.food],[...legacy.decoder.food]);
    sawRelative ||= !!current.raw.at(-1).foodDelta.relativeMoves;
    for(const p of [legacy,local,current])p.stream.acknowledge(p.stream.sequence);
  }
  assert(sawRelative);
  await current.stream.room.lane.worker.terminate();
  await wait(()=>pool.stats.failures===1);
  assert.equal(current.raw.at(-1).stateReset,true);
  assert.deepEqual([...current.decoder.food],[...legacy.decoder.food]);
});
test('food visibility preserves changes across bit 31, reordered rows and a partial last word', () => {
  const peer = client(wire.GROUPED_MOTION_PROTOCOL);
  const initial = Array.from({length: 65}, (_, i) => ({
    id: 'orb-' + i, x: i === 31 || i === 63 ? 5500 : 100, y: 100, value: 1, radius: 3,
  }));
  peer.stream.viewport = {x: 100, y: 100, width: 500, height: 500};
  const publish = (tick, rows) => {
    peer.stream.publish(snapshot(tick, rows));
    peer.stream.acknowledge(peer.stream.sequence);
    return peer.raw.at(-1).foodDelta;
  };
  const first = publish(1, initial);
  assert.equal(first.upsert.length, 63);
  const changed = initial.slice(0, 64);
  changed[0] = {...initial[0], x: 5500};
  changed[30] = {...initial[33], value: 8};
  changed[31] = {...initial[31], x: 100};
  changed[32] = {...initial[32], id: 'new'};
  changed[33] = initial[30];
  changed[63] = {...initial[63], x: 110};
  const second = publish(2, changed);
  assert.deepEqual(second.removed, ['orb-0', 'orb-32', 'orb-64']);
  assert.deepEqual(second.upsert.map(row => row[0]), ['orb-33', 'orb-31', 'new', 'orb-63']);
  peer.stream.viewport = null;
  const third = publish(3, changed);
  assert.deepEqual(third.removed, []);
  assert.deepEqual(third.upsert.map(row => row[0]), ['orb-0']);
  assert.deepEqual([...peer.decoder.food.keys()].sort(), changed.map(row => row.id).sort());
});
test('food schema preserves every subset, birth precision and extension metadata',()=>{
  const base={value:5,radius:6,color:'#bfa3ff',artValue:3,ejected:true,birth:{tick:9,x:1.2345678901234,y:-3.4567890123456}};
  for(let mask=0;mask<64;mask++){
    const meta=Object.fromEntries(Object.entries(base).filter((_,i)=>mask&(1<<i)));
    assert.deepEqual(wire.unpackFoodMetadata(wire.packFoodMetadata(meta)),meta);
  }
  for(const meta of [{...base,extra:'расширение 😀'},{birth:{...base.birth,other:3}},{birth:[1,2,3]},{birth:null},{value:0,ejected:false}])
    assert.deepEqual(wire.unpackFoodMetadata(wire.packFoodMetadata(meta)),meta);
  for(const bad of [[128],[64],[1],[0,1],[96,[1,2]],[96,[1,'x',3]]])assert.throws(()=>wire.unpackFoodMetadata(bad));
});
test('v9 and v8 decode identically through metadata deletion, skipped ACKs, movement and reconnect',()=>{
  const a=client(wire.PROTOCOL),b=client(wire.SCHEMA_PROTOCOL),oldFrames=[];
  const birth={tick:1,x:12.3456789,y:98.7654321};
  for(let tick=0;tick<30;tick++){
    const ether=tick===21?[]:[{id:'w1',x:100+tick,y:100,value:5,radius:6,color:'#bfa3ff',
      ...(tick<9?{artValue:3,ejected:true,birth}:{}),...(tick>12&&tick<20?{extra:'😀'}:{})}];
    const frame=snapshot(tick,ether);
    for(const c of [a,b]){c.stream.publish(frame);if(tick%5===0)c.stream.acknowledge(c.stream.sequence);}
    assert.deepEqual(b.states,a.states);assert.deepEqual([...b.decoder.food],[...a.decoder.food]);
    if(tick===0){assert(!Array.isArray(a.raw[0].foodDelta.upsert[0][3]));assert(Array.isArray(b.raw[0].foodDelta.upsert[0][3]));}
    oldFrames.push(structuredClone(b.states.at(-1)));
    if(tick===29){const join=client(wire.SCHEMA_PROTOCOL);join.stream.publish(frame);
      a.stream.acknowledge(a.stream.sequence);b.stream.acknowledge(b.stream.sequence);
      assert.deepEqual([...join.decoder.food],[...b.decoder.food]);}
  }
  const before=structuredClone(b.states);b.stream.publish(snapshot(31,[]));assert.deepEqual(b.states.slice(0,before.length),before);
});
test('schema works in worker encoding, separate room histories and lane recovery',async t=>{
  const pool=new ArenaStateWorkers({maxWorkers:1,onError:()=>{}});t.after(()=>pool.close());
  const a=client(wire.SCHEMA_PROTOCOL,pool),b=client(wire.SCHEMA_PROTOCOL),legacy=client(wire.PROTOCOL,pool);
  async function until(fn){const deadline=Date.now()+5000;while(!fn()){if(Date.now()>deadline)throw Error('Worker timeout');await delay(5);}}
  for(let tick=1;tick<=5;tick++){
    const frame=snapshot(tick,[{id:'w1',x:100+tick,y:100,value:5,radius:6,color:'#bfa3ff',birth:{tick:1,x:100.12345678,y:100}}]);
    for(const c of [a,b,legacy]){c.stream.publish(frame);}
    await until(()=>a.raw.at(-1)?.tick===tick&&legacy.raw.at(-1)?.tick===tick);
    assert.deepEqual(a.raw.at(-1),b.raw.at(-1));assert.deepEqual(a.states.at(-1),legacy.states.at(-1));
    for(const c of [a,b,legacy])c.stream.acknowledge(c.stream.sequence);
  }
  await a.stream.room.lane.worker.terminate();await until(()=>pool.stats.failures===1);
  assert.equal(a.raw.at(-1).stateReset,true);assert.deepEqual([...a.decoder.food],[...b.decoder.food]);
});
