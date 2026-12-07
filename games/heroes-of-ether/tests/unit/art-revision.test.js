"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const context={window:{}};vm.runInNewContext(fs.readFileSync(require.resolve('../../public/shared/art-revision.js'),'utf8'),context);
const {url}=context.window.KillexArtRevision;
test('art revision preserves nonasset URLs and updates asset queries without accumulating revisions',()=>{
 for(const value of [null,undefined,'','data:image/png;base64,abc','https://example.org/assets/a.webp','/api/profile'])assert.equal(url(value),value);
 for(const source of ['assets/a.webp','/assets/a.webp?art=old','assets/a.webp?x=1&art=old&y=2#part']){
  const revised=url(source);assert.equal(url(revised),revised);assert.match(revised,/art=20261122b/);
 }
 assert.equal(url('assets/a.webp?art=old&x=1#part'),'assets/a.webp?x=1&art=20261122b#part');
 assert.equal(url('assets/a.webp?x=1&art=old&y=2#part'),'assets/a.webp?x=1&y=2&art=20261122b#part');
});

test('owner booster icons refresh old, unversioned and server-provided URLs consistently', () => {
  const art = context.window.KillexArtRevision;
  const catalog = require('../../public/shared/progression-asset-paths');
  for (const id of ['hook', 'sphere', 'speed']) {
    const path = 'assets/boosters/' + id + '/icon.png';
    assert.equal(art.boosterIcon(path + '?art=old'), catalog.booster(id));
    assert.equal(art.url(path), catalog.booster(id));
    assert.equal(art.boosterIcon(catalog.booster(id)), catalog.booster(id));
  }
  const overlay = 'assets/boosters/sphere/effects/sphere.webp';
  assert.equal(art.boosterIcon(overlay), overlay);
});

test('an interrupted image retries at most once and never restores a stale selection', () => {
  const callbacks = [];
  const local = { window: {}, setTimeout: action => callbacks.push(action) };
  vm.runInNewContext(fs.readFileSync(require.resolve('../../public/shared/art-revision.js'), 'utf8'), local);
  const { setImage } = local.window.KillexArtRevision;
  const sources = [];
  const image = {
    complete: true, isConnected: true, naturalWidth: 0,
    getAttribute: () => sources.at(-1),
    removeAttribute: key => assert.equal(key, "src"),
    set src(value) { sources.push(value); },
  };
  setImage(image, 'first.webp');
  image.onerror();
  setImage(image, 'next.webp');
  callbacks.shift()();
  assert.deepEqual(sources, ['first.webp', 'next.webp']);
  image.onerror();
  callbacks.shift()();
  assert.equal(image.onerror, null);
  assert.deepEqual(sources, ['first.webp', 'next.webp', 'next.webp']);
  setImage(image, 'removed.webp');
  image.onerror();
  image.isConnected = false;
  callbacks.shift()();
  assert.equal(sources.length, 4);
  assert.equal(callbacks.length, 0);
});
