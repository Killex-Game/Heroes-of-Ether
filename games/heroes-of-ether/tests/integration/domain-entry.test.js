'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { createServer } = require('../../deployment/domain-entry/handoff.cjs');
const contract = require('../../public/shared/platform-contract');
const oldHost = '195.208.123.221', host = 'heroesether.ru';

async function fixture(t, options) {
  const server = createServer(options);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return (stage, params, token, requestHost = stage === 'prepare' ? oldHost : host, source = stage === 'arrive' ? oldHost : requestHost) =>
    new Promise((resolve, reject) => {
      const req = require('node:http').request({
        host:'127.0.0.1', port:server.address().port, path:'/_game-entry/' + stage, method:'POST',
        headers: { Host:requestHost, Origin:'https://' + source, 'Content-Type':'application/x-www-form-urlencoded', Cookie:token ? contract.sessionCookie + '=' + token : '' }
      }, async res => {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve(new Response(Buffer.concat(chunks), {status:res.statusCode, headers:res.headers}));
      });
      req.on('error', reject);
      req.end(new URLSearchParams(params).toString());
    });
}
async function ticket(response) {
  assert.equal(response.status, 200);
  const match = /name="ticket" value="([0-9a-f]{64})"/.exec(await response.text());
  assert.ok(match);
  return match[1];
}
test('only the old game session is carried over, once, preserving the destination', async t => {
  const request = await fixture(t);
  const token = randomBytes(32).toString('hex');
  const target = '/joker.html?event=winter#tree';
  const first = await ticket(await request('prepare', {target}, token));
  const second = await ticket(await request('arrive', {ticket:first}));
  assert.notEqual(first, second);
  const response = await request('finish', {ticket:second});
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), 'https://' + host + target);
  assert.equal(response.headers.getSetCookie().length, 1);
  assert.equal(response.headers.get('set-cookie'), contract.sessionCookie + '=' + token + '; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=31536000');
  assert.equal((await request('finish', {ticket:second})).status, 410);
});
test('an existing different domain profile needs an explicit choice', async t => {
  const request = await fixture(t);
  const a = randomBytes(32).toString('hex'), b = randomBytes(32).toString('hex');
  for (const choice of ['current', 'previous']) {
    const first = await ticket(await request('prepare', {target:'/'}, a));
    const second = await ticket(await request('arrive', {ticket:first}));
    const offer = await request('finish', {ticket:second}, b);
    assert.equal(offer.headers.get('set-cookie'), null);
    const response = await request('choose', {ticket:await ticket(offer), profile:choice}, b);
    assert.equal(response.status, 303);
    assert.equal(response.headers.has('set-cookie'), choice === 'previous');
  }
});
test('fresh browser, expired tickets and bounded pending transfers', async t => {
  let clock = 0;
  const request = await fixture(t, {now:() => clock, maxPending:1});
  const fresh = await request('prepare', {target:'/'});
  assert.equal(fresh.status, 303);
  assert.equal(fresh.headers.get('set-cookie'), null);
  const token = randomBytes(32).toString('hex');
  const id = await ticket(await request('prepare', {target:'/'}, token));
  assert.equal((await request('prepare', {target:'/'}, token)).status, 503);
  clock += 121000;
  assert.equal((await request('arrive', {ticket:id})).status, 410);
  assert.equal((await request('prepare', {target:'/'}, token)).status, 200);
});
