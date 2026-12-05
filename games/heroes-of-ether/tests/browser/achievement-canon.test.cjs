"use strict";
const fs=require("fs"),path=require("path"),assert=require("assert/strict"),{once}=require("events"),pw=require("playwright");
const {ProfileStore}=require("../../src/server/profiles/profile-store"),{createGameServer}=require("../../src/server/game-server");
const engine=process.argv[2]||"chromium",out=process.env.KILLEX_TEST_ARTIFACTS||path.resolve(__dirname,"../../../../artifacts/news-medals-admin-20261114/achievements-"+engine);
fs.mkdirSync(out,{recursive:true});
const store=new ProfileStore(),auth=store.open(),p=store.find(auth.token);p.name="Проверка";p.personal={nameSet:true,introPending:false,guidePending:false,gender:"male",vkUrl:""};p.loginReward={date:require("../../src/server/accounts/account-benefits").loginRewardDay(store.now()),day:1};
const app=createGameServer({profiles:store,autoTick:false,testBots:{enabled:false}}),report={engine,checks:[],errors:[]};let browser;
(async()=>{
 app.httpServer.listen(0,"127.0.0.1");await once(app.httpServer,"listening");const url="http://127.0.0.1:"+app.httpServer.address().port;
 browser=await pw[engine].launch({headless:true,...(engine==="chromium"?{channel:"chrome"}:{})});const context=await browser.newContext({viewport:{width:1366,height:900}});
 await context.addCookies([{name:"sferorumiya_session",value:auth.token,url}]);const page=await context.newPage();page.on("pageerror",e=>report.errors.push(e.message));
 await page.goto(url);await page.waitForFunction(()=>!window.KillexBoot?.active && document.body.dataset.screen==="lobby");
 await page.evaluate(()=>document.querySelectorAll("dialog[open]").forEach(d=>d.close()));
 const ids=fs.readdirSync(path.resolve(__dirname,"../../public/assets/achievements/icons")).filter(s=>s.endsWith(".webp")).map(s=>s.slice(0,-5));
 await page.evaluate(ids=>{const gallery=document.createElement("dialog");gallery.id="canonGallery";gallery.style.cssText="width:1100px;max-width:95vw;max-height:95vh;background:#f7f0df;color:#253943;padding:16px;overflow:auto";const grid=document.createElement("div");grid.style.cssText="display:grid;grid-template-columns:repeat(10,1fr);gap:12px";for(const id of ids){const box=document.createElement("div");box.style.cssText="text-align:center;font:10px Arial;min-width:0";const badge=window.KillexAchievementBadge.create(id);box.append(badge,document.createElement("br"),id);grid.append(box);}gallery.append(grid);document.body.append(gallery);gallery.showModal();},ids);
 await page.locator("#canonGallery img").evaluateAll(imgs=>Promise.all(imgs.map(i=>i.decode())));
 assert.equal(await page.locator("#canonGallery .achievement-badge").evaluateAll(nodes=>new Set(nodes.map(n=>getComputedStyle(n,"::after").backgroundImage)).size),1);
 const enamel=await page.locator('#canonGallery [data-badge="fashionista"]').evaluate(n=>getComputedStyle(n,"::before").backgroundImage);assert.match(enamel,/radial-gradient/);
 await page.locator("#canonGallery").screenshot({path:path.join(out,"all-70-common-frames.png")});await page.evaluate(()=>document.getElementById("canonGallery").remove());
 // Keep the signed-in fixture profile. Background refreshes from the real server
 // have lower revisions and cannot replace the achievement being inspected.
 const profile={...store.view(p),revision:Number.MAX_SAFE_INTEGER},definitions=profile.progress.achievements.filter(a=>a.id!=="career");
 const winter=require("../../src/server/events/winter-bustle/achievements").definitions;
 const ordinary=definitions[0];
 for(const size of [{width:1366,height:900},{width:390,height:844},{width:320,height:568},{width:844,height:390}]){
  await page.setViewportSize(size);let reference;
  for(const a of [...definitions,...winter,ordinary]){
   await page.evaluate(({profile,a})=>{const p=structuredClone(profile);p.progress.achievements=[{...a,claimed:Math.max(1,a.thresholds?.length||1)}];window.KillexAchievementNoticeUI.update(p);},{profile,a});
   const notice=page.locator('#achievementNotice[open][data-achievement-notice="'+a.id+'"]');await notice.waitFor();await notice.locator(".achievement-symbol").evaluate(i=>i.decode());
   const banner=await notice.locator(".achievement-earned-banner").evaluate(n=>getComputedStyle(n).backgroundImage);
   assert.equal(banner.includes("/winter-bustle/album-5.webp"),a.id.startsWith("winter_"),a.id);
   if(a.id==="winter_make_gift") {
     await notice.evaluate(async n=>{
       const img=new Image();
       img.src=new URL("assets/events/winter-bustle/album-5.webp",document.baseURI);
       await img.decode();
       await document.fonts.ready;
     });
     await notice.screenshot({path:path.join(out,"winter-gift-"+size.width+".png")});
   }
   const box=await notice.evaluate(d=>{const b=d.getBoundingClientRect(),i=d.querySelector(".achievement-earned-icon").getBoundingClientRect(),desc=d.querySelector(".achievement-earned-description"),text=desc.getBoundingClientRect(),reward=d.querySelector(".achievement-earned-reward").getBoundingClientRect(),name=d.querySelector(".achievement-earned-name");return{x:b.x,y:b.y,w:b.width,h:b.height,right:b.right,bottom:b.bottom,iw:i.width,ih:i.height,descriptionBottom:text.bottom,rewardTop:reward.top,descriptionTop:text.top,nameBottom:name.getBoundingClientRect().bottom,nameClipped:name.scrollHeight>name.clientHeight+1,overflow:d.scrollHeight>d.clientHeight+1};});
   reference ||= {w:box.w,h:box.h};assert.deepEqual({w:box.w,h:box.h},reference,a.id);assert.equal(box.iw,112);assert.equal(box.ih,112);assert.ok(!box.overflow&&!box.nameClipped&&box.x>=0&&box.y>=0&&box.right<=size.width+1&&box.bottom<=size.height+1,a.id+JSON.stringify(box));assert.ok(box.descriptionBottom<=box.rewardTop+1&&box.descriptionTop>=box.nameBottom-1,a.id+JSON.stringify(box));
   if(["for_clan","fashionista","pet_level_zaya","banker"].includes(a.id))await notice.screenshot({path:path.join(out,a.id+"-"+size.width+".png")});
   report.checks.push({id:a.id,size:size.width,...box});
  }
 }
 await page.setViewportSize({width:1366,height:900});
 const fiveDegrees = [definitions.find(a=>a.thresholds?.length===5),winter.find(a=>a.id==="winter_make_gift")];
 const starColors = group => [...group.children].map(star => getComputedStyle(star).color);
 const gold="rgb(255, 186, 8)";
 report.starChecks=[];
 for(const a of fiveDegrees){
   assert.equal(a.thresholds.length,5);
   for(let degree=1;degree<=5;degree++){
     await page.evaluate(({profile,a,degree})=>{
       const fixture={...profile,progress:{...profile.progress,achievements:[{...a,value:a.thresholds[degree-1],claimed:degree}]}};
       const list=document.getElementById("achievementsDialog");
       if(!list.open)document.getElementById("achievementsButton").click();
       document.dispatchEvent(new CustomEvent("killex:profile",{detail:fixture}));
     },{profile,a,degree});
     const notice=page.locator('#achievementNotice[open][data-achievement-notice="'+a.id+'"]');
     await notice.waitFor();
     const listing=page.locator('#achievementsDialog [data-achievement="'+a.id+'"] .achievement-stars');
     const earnedNotice=notice.locator(".achievement-earned-stars");
     assert.deepEqual(await listing.evaluate(starColors),Array.from({length:5},(_,i)=>i<degree?gold:"rgb(197, 186, 200)"));
     assert.deepEqual(await earnedNotice.evaluate(starColors),Array.from({length:5},(_,i)=>i<degree?gold:"rgb(165, 160, 162)"));
     const group=a.id.startsWith("winter_")?"winter":"ordinary";
     if(degree===3){
       await notice.screenshot({path:path.join(out,"earned-stars-"+group+"-notice.png")});
       await notice.getByRole("button",{name:"Отлично"}).click();
       await listing.locator("..").screenshot({path:path.join(out,"earned-stars-"+group+"-list.png")});
     }
     report.starChecks.push({group,degree});
   }
 }
 assert.deepEqual(report.errors,[]);console.log(JSON.stringify({engine,frames:ids.length,notices:report.checks.length}));
})().catch(e=>{report.failure=e.stack;console.error(e);process.exitCode=1;}).finally(async()=>{fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report,null,2));await browser?.close();await app.close();});
