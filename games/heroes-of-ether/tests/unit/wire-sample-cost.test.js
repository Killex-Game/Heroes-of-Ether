'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {analyze}=require('../../scripts/benchmarks/wire-sample-cost.cjs');
test('wire audit counts UTF-8 and separates nested attribution without double counting',()=>{
  const packet={type:'state',playersDelta:{removed:[],upsert:[{id:'я',name:'Игрок 🐉',parts:'AA=='}]},
    foodDelta:{removed:[],upsert:[['e1',1,2,{value:5}]],moves:'AA=='}};
  const r=analyze([packet]),size=value=>Buffer.byteLength(JSON.stringify(value));
  assert.equal(r.packetBytes,size(packet));
  assert.equal(r.valueBytes,Object.values(packet).reduce((sum,value)=>sum+size(value),0));
  assert.equal(r.valueBytes+r.keyAndSyntaxBytes,r.packetBytes);
  assert.equal(r.playerFields.name,size('Игрок 🐉'));
  assert.equal(r.fields.playersDelta,size(packet.playersDelta));
  assert.equal(r.playerUpdates,1);assert.equal(r.foodMetadataRows,1);
  assert(size(packet)>JSON.stringify(packet).length);
});
test('wire audit rejects unrelated messages and handles an empty sample',()=>{
  assert.throws(()=>analyze([{type:'boosterResult'}]));
  assert.equal(analyze([]).packetBytes,0);
});

test('schema rows attribute the transmitted references and effect timers without a player baseline', () => {
  const { playerKeys } = require('../../public/shared/arena-wire');
  const bit = key => 2 ** playerKeys.indexOf(key);
  const mask = bit('x') + bit('parts') + bit('effects');
  const formation = { order:[0, 'новая'], data:'AA==', births:[[1, { tick:2, x:3, y:4 }]] };
  const makeRow = id => [id, mask, 12, formation, 25, { name:'Лёд' }];
  const packet = { type:'state', playersDelta:{ refs:1, upsert:[makeRow(0), makeRow('id')] } };
  const report = analyze([packet]);
  const size = value => Buffer.byteLength(JSON.stringify(value));
  assert.equal(report.playerFields.id, size(0) + size('id'));
  assert.equal(report.playerFields.parts, 2 * size(formation));
  assert.equal(report.playerFields.effects, 2 * size(25));
  assert.equal(report.playerFields.name, 2 * size('Лёд'));
  assert.equal(report.schemaMaskBytes, 2 * size(mask));
  assert.equal(report.partFormats.formation, report.playerFields.parts);
  assert.equal(report.formationFields.order, 2 * size(formation.order));
  assert.equal(report.formationFields.births, 2 * size(formation.births));
  assert.equal(report.fields.playersDelta, size(packet.playersDelta));
  assert.equal(report.playerFields['0'], undefined);
  assert.deepEqual(packet.playersDelta.upsert, [makeRow(0), makeRow('id')]);
});

test('motion, grouped motion, full parts and field deltas are counted separately', () => {
  const parts = ['AA==', '~AA==', '!AA==', [['p', 0, 0]], { rows:[] }];
  const packet = { type:'state', playersDelta:{ upsert:parts.map((value, i) => ({ id:String(i), parts:value })) } };
  const result = analyze([packet]);
  assert.equal(result.playerUpdates, parts.length);
  assert.deepEqual(Object.keys(result.partFormats).sort(), ['fieldDeltas','full','groupedMotion','motion']);
  assert.equal(Object.values(result.partFormats).reduce((a, b) => a + b, 0), result.playerFields.parts);
  assert.equal(result.packetBytes, Buffer.byteLength(JSON.stringify(packet)));
});

test('streamed frames charge actual wire bytes and return independent snapshots', () => {
  const { PacketCost } = require('../../scripts/benchmarks/wire-sample-cost.cjs');
  const packet = { type:'state', playersDelta:{ upsert:[{ id:'я', x:3 }] } };
  const raw = JSON.stringify(packet, null, 2);
  const accumulator = new PacketCost();
  assert.throws(() => accumulator.add(undefined), /Expected a synthetic state packet/);
  accumulator.add(JSON.parse(raw), Buffer.byteLength(raw));
  const first = accumulator.report();
  accumulator.add(packet);
  assert.equal(first.packets, 1);
  assert.equal(first.packetBytes, Buffer.byteLength(raw));
  assert.equal(accumulator.report().packetBytes, first.packetBytes + Buffer.byteLength(JSON.stringify(packet)));
  assert.equal(accumulator.report().playerFields.x, 2 * first.playerFields.x);
});
