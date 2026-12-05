"use strict";
const assert=require("node:assert/strict"), {once}=require("node:events"),{chromium}=require("playwright");
const {ProfileStore}=require("../../src/server/profiles/profile-store"), {BOOSTERS}=require("../../src/server/boosters/booster-catalog");
const {createGameServer}=require("../../src/server/game-server");
const {sessionCookie}=require("../../public/shared/platform-contract");
const {prepareProfile,prepareContext}=require("../helpers/browser-established-profile");
(async()=>{
 const store=new ProfileStore(),u=store.open(),p=prepareProfile(store,u);
 for(const item of BOOSTERS.values()) if(item.ready) p.inventory[item.id]=200;
 const game=createGameServer({profiles:store,autoTick:false,testBots:{enabled:false}}),browser=await chromium.launch({channel:"chrome"});
 try {
  game.httpServer.listen(0,"127.0.0.1");await once(game.httpServer,"listening");const url="http://127.0.0.1:"+game.httpServer.address().port;
  for(const [width,height,touch] of [[1440,900,false],[844,390,true],[390,700,true]]){
   const ctx=await browser.newContext({viewport:{width,height},hasTouch:touch});await prepareContext(ctx);
   await ctx.addCookies([{name:sessionCookie,value:u.token,url}]);const page=await ctx.newPage();await page.goto(url);
   await page.waitForFunction(()=>!window.KillexBoot?.active && !playButton.disabled);
   if(!touch) {
    const layout=await page.evaluate(()=>Object.fromEntries([".profile-card",".lobby-wallet-actions",".lobby-event-actions",".lobby-balances","#boosterExchangeButton","#etherGeneratorButton","#promoCodeSection"].map(s=>{const b=document.querySelector(s).getBoundingClientRect();return [s,[b.x,b.y,b.width,b.height]];})));console.log(layout);
    assert(layout["#boosterExchangeButton"][1]<layout["#etherGeneratorButton"][1]);
    assert(Math.max(...Object.values(layout).slice(0,4).map(a=>a[1]))-Math.min(...Object.values(layout).slice(0,4).map(a=>a[1]))<3);
   }
   await page.locator("#boosterExchangeButton").click();const d=page.locator("#boosterExchangeDialog");
   if(touch) await d.locator("select").selectOption("secret");else await d.locator(".exchange-offer").filter({hasText:"Секретный сундук"}).click();
   const stats=()=>d.evaluate(e=>{
    const grid=e.querySelector(".exchange-stock"),head=e.querySelector("header"),submit=e.querySelector(".exchange-detail > button");
    return {top:head.getBoundingClientRect().top,bottom:submit.getBoundingClientRect().bottom,limit:e.getBoundingClientRect().bottom,scroll:grid.scrollTop,room:grid.scrollHeight-grid.clientHeight,parents:[e,e.querySelector(".exchange-body"),e.querySelector(".exchange-detail"),document.scrollingElement].map(x=>x.scrollTop)};
   });
   const before=await stats();assert(before.room>50);assert(before.bottom<=before.limit);
   const b=await d.locator(".exchange-stock").boundingBox(),x=b.x+b.width/2, y=b.y+b.height*.8;
   if(!touch){await page.mouse.move(x,y);await page.mouse.wheel(0,350);}
   else {const c=await ctx.newCDPSession(page);await c.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});for(let i=1;i<=8;i++)await c.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x,y:y-i*b.height*.07}]});await c.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});}
   await page.waitForFunction(()=>document.querySelector(".exchange-stock").scrollTop>8);
   await d.locator("header").hover();await page.mouse.wheel(0,500);await page.waitForTimeout(120);
   const after=await stats();assert.deepEqual([after.parents,after.top,after.bottom],[before.parents,before.top,before.bottom]);
   const description=d.locator(".exchange-description");
   assert.match(await description.innerText(),/от 50 до 150/);
   for(const id of ["coins","crystals"]) assert(await description.locator("img[data-resource="+id+"]").first().isVisible());
   assert((await stats()).bottom<=before.limit);
   console.log(width,height,"only stock grid scrolled",Math.round(after.scroll));await ctx.close();
  }
 }finally{await browser.close();await game.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
