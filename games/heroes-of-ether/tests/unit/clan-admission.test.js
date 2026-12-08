"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const {setup} = require('../fixtures/competition-clans.cjs');
const comp = require('../../src/server/clans/clan-competition-service');
const at=Date.parse('2026-11-16T04:59:00Z'),start=at+60000;
function fixture(){ const f=setup(12,null,at); f.set(at); return f.store.data; }
function leave(d,c){const id=c.members.pop();delete c.roles[id];const p=Object.values(d.profiles).find(p=>p.id===id);p.clanId=null;return id;}

test('9 participants cannot enter; 10 participants can, including after a weekly group is formed',()=>{
 const d=fixture(),c=Object.values(d.clans)[0];leave(d,c);assert.equal(comp.canEnterBattle(c),false);
 comp.advance(d,start,n=>n-1);assert.ok(!d.competition.day.pairs.some(p=>p.a===c.id||p.b===c.id));
 assert.ok(d.competition.day.pairs.length>=5);
});
test('departure during battle does not cancel it, but prevents the next battle',()=>{
 const d=fixture();comp.advance(d,start,n=>n-1);const pair=d.competition.day.pairs[0],c=d.clans[pair.a];
 leave(d,c);comp.advance(d,start+1000,n=>n-1);assert.ok(d.competition.day.pairs.some(p=>p.a===c.id||p.b===c.id));
 comp.advance(d,Date.parse('2026-11-16T21:00:00Z'),n=>n-1);assert.ok(d.competition.lastBattle[c.id]);
 comp.advance(d,start+86400000,n=>n-1);assert.ok(!d.competition.day.pairs.some(p=>p.a===c.id||p.b===c.id));
});
