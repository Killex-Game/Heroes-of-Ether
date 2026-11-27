'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const layout=require('../../public/shared/news-layout');
const release=(version,date='2026-11-15')=>({id:'alfa-test-'+version,version:'Alfa-test '+version,date,changes:['Release '+version]});
test('same-day releases use descending numeric versions without changing the manifest or history',()=>{
 const base=layout.sources(['0.0.9','0.0.32','0.0.10','0.1.0','0.0.27','1.0.0'].map(v=>release(v)));
 const saved=structuredClone(base);
 assert.deepEqual(layout.merge(base,[]).map(r=>r.version),['1.0.0','0.1.0','0.0.32','0.0.27','0.0.10','0.0.9'].map(v=>'Alfa-test '+v));
 assert.deepEqual(base,saved);
});
test('dates, edited source identity and hidden releases retain their semantics',()=>{
 const base=layout.sources([release('0.0.32'),release('0.0.31'),release('0.0.30','2026-11-16')]);
 const edit={id:'editor-uuid',sourceId:'alfa-test-0.0.32',category:'release',date:'2026-11-15',body:'Edited',visible:true};
 assert.deepEqual(layout.merge(base,[edit]).map(r=>r.sourceId),['alfa-test-0.0.30','alfa-test-0.0.32','alfa-test-0.0.31']);
 assert.equal(layout.merge(base,[{...edit,visible:false}]).length,2);
 assert.equal(layout.merge(base,[{...edit,visible:false}],true).length,3);
});

test('stored built-in banners use the current art revision; uploaded images are unchanged',()=>{
 const {imageSource}=require('../../public/shared/news-layout');
 assert.equal(imageSource('assets/news/v1/news.webp'),'assets/news/v1/news.webp?art=20261123-interface-art');
 assert.equal(imageSource('assets/events/easter-hunt/banner.png?art=20261122b'),'assets/events/easter-hunt/banner.png?art=20261123-interface-art');
 const upload='/news-media/'+ 'a'.repeat(64)+'.png';assert.equal(imageSource(upload),upload);
});
test('alchemy opening has its own art and laboratory action for the active run',()=>{
 const event={contentPack:'ether-alchemy-v1',runId:'one',startsAt:Date.UTC(2026,10,28),title:'Эфирная алхимия'};
 const [preview]=layout.sources([],null,event),[active]=layout.sources([],event);
 assert.equal(preview.id,active.id);
 assert.equal(preview.action,null);
 assert.notEqual(preview.image,active.image);
 assert.equal(active.image,'assets/events/ether-alchemy/v1/opening.webp');
 assert.equal(active.caption,'Лаборатория открыта');
 assert.deepEqual(active.action,['В лабораторию','alchemyButton']);
 const image='/news-media/'+'a'.repeat(64)+'.png';
 assert.equal(layout.merge([active],[{id:'edited',sourceId:active.id,image}])[0].image,image);
 assert.equal(layout.sources([],{...event,contentPack:'unknown'})[0].image,layout.banners.event);
});
test('news restore accepts current named revisions but rejects extra query parameters and unsafe paths',()=>{
 const {normalize}=require('../../src/server/profiles/game-news');
 const article={title:'Новость',body:'Текст',date:'2026-11-23',category:'news',visible:true};
 assert.equal(normalize({...article,image:layout.banners.news}).image,'assets/news/v1/news.webp');
 for(const image of ['assets/news/v1/news.webp?art=current&other=1','assets/../secret.png?art=current','https://example.test/news.png?art=current'])assert.throws(()=>normalize({...article,image}),/баннер/);
});
