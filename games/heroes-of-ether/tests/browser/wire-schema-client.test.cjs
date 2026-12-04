"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict"),{once}=require("node:events");
const engines=require("playwright-core"),{createGameServer}=require("../../src/server/game-server");
const {Arena, radiusForMass}=require("../../src/server/arena/arena-simulation");
const output=process.env.WIRE_BROWSER_OUTPUT||path.resolve(__dirname,"../artifacts/wire-schema");fs.mkdirSync(output,{recursive:true});
(async()=>{const report=[];
for(const engine of ["chromium","firefox","webkit"]){
 const browser=await engines[engine].launch({headless:true,...(engine==="chromium"?{channel:"chrome"}:{})});
 try{
 for(const mobile of [false,true]){
  const arena=new Arena();
  arena.chooseSpawn=()=>({x:arena.world.width/2,y:arena.world.height/2});
  const app=createGameServer({arena,testBots:{enabled:false}});
  try {
  app.httpServer.listen(0,"127.0.0.1");await once(app.httpServer,"listening");const url="http://127.0.0.1:"+app.httpServer.address().port;
  const auth=app.profiles.open(),p=app.profiles.find(auth.token);p.name="Проверка сети";p.personal={nameSet:true,introPending:false,guidePending:false,gender:"male",vkUrl:""};
  p.loginReward={date:require("../../src/server/accounts/account-benefits").loginRewardDay(Date.now()),day:1};
  p.account=require("../../src/server/accounts/account-benefits").fresh();p.account.vipUntil=p.account.premiumUntil=Date.now()+86400000;
  const context=await browser.newContext({viewport:mobile?{width:844,height:390}:{width:1336,height:768},hasTouch:mobile,...(engine!=="firefox"?{isMobile:mobile}:{})});
  await context.addCookies([{name:"sferorumiya_session",value:auth.token,url}]);
  await context.addInitScript(()=>{const Native=WebSocket;window.__wire={states:0,rows:0,protocol:null,errors:[]};window.WebSocket=class extends Native{constructor(...args){super(...args);this.addEventListener("open",()=>window.__wire.protocol=this.protocol);this.addEventListener("message",event=>{try{const p=JSON.parse(event.data);if(p.type==="state"){window.__wire.states++;window.__wire.rows+=(p.playersDelta?.upsert||[]).filter(Array.isArray).length;}}catch(e){window.__wire.errors.push(e.message);}});}};});
  const page=await context.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));await page.goto(url);await page.waitForFunction(()=>!window.KillexBoot?.active&&!document.querySelector("#playButton").disabled);
  const close=page.getByRole("button",{name:"Закрыть новости",exact:true});if(await close.isVisible())await close.click();
  await page.locator("#playButton").click();await page.waitForFunction(()=>document.body.dataset.screen==="arena"&&window.__wire.states>=30);
  await page.evaluate(() => {
    const { Decoder, playerWireFields } = window.KillexArenaWire;
    const decode = Decoder.prototype.decode;
    window.__wire.timerPackets = 0;
    window.__wire.groupedPackets = 0;
    window.__wire.orderedPackets = 0;
    Decoder.prototype.decode = function(packet) {
      const ids = packet.playersDelta?.refs ? [...this.players.keys()].sort() : null;
      const result = decode.call(this, packet);
      if (packet.audioEvents?.r && result.audioEvents.some(event => event.id === "v19-contact" && event.type === "shield" && event.x === 12.5))
        window.__wire.eventRows = true;
      if (result.players?.some(player => player.parts?.some(part => part.mass === 3199))) window.__wire.baselineMass = true;
      const shots = result.projectiles || [];
      if (shots.some(shot => shot.boosterId === "vortex") && shots.some(shot => shot.boosterId === "mine"))
        window.__wire.initialShots = true;
      if (packet.projectilesDelta?.areas?.some(([index, radius]) => shots[index]?.areaRadius === radius))
        window.__wire.areaPackets = (window.__wire.areaPackets || 0) + 1;
      if (packet.projectilesDelta?.spans && shots.filter(shot => shot.boosterId === "vortex").length >= 2 &&
          shots.at(-1)?.boosterId === "mine") window.__wire.orderedPackets++;
      for (const row of packet.playersDelta?.upsert || []) {
        const fields = playerWireFields(row, ids), player = this.players.get(fields.id);
        const parts = typeof fields.parts === "string" ? fields.parts : (fields.parts?.m ?? fields.parts?.data);
        if (fields.parts?.b && player.parts.some(part => part.birth?.parentId)) window.__wire.partBirths = true;
        if (parts?.[0] === "$" && player.parts.some(part => part.mass === 3207)) window.__wire.integerMass = true;
        const marker = parts?.[parts[0] === "$" ? 1 : 0];
        if (["~","!"].includes(marker) && player.parts.length >= 2 && player.parts.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)))
          window.__wire.groupedPackets++;
        if (typeof fields.effects === "number" && player.effects?.some(e => e.id === "speed" && e.remainingMs > 0))
          window.__wire.timerPackets++;
      }
      return result;
    };
  });
  const room = [...app.rooms.values()].find(room => [...room.arena.players.values()].some(player => player.profileId === p.id));
  const actor = [...room.arena.players.values()].find(player => player.profileId === p.id);
  assert(actor, "The client joined an arena with its own profile");
  assert.equal(room.arena,arena);
  assert.equal(arena.players.size,1);
  const snapshot = arena.snapshot.bind(arena);
  let observedMass = 3199;
  arena.snapshot = (...args) => {
    const frame = snapshot(...args);
    const self = frame.players.find(row => row.id === actor.id);
    self.parts[0].mass = observedMass;
    frame.audioEvents.push({id:"v19-contact",type:"shield",targetId:actor.id,x:12.5,y:actor.y});
    return frame;
  };
  await page.waitForFunction(() => window.__wire.eventRows && window.__wire.baselineMass);
  observedMass = 3207;
  await page.waitForFunction(() => window.__wire.integerMass);
  arena.snapshot = snapshot;
  // Keep the launch area clear so a random thorn cannot consume the mine before it is observed.
  const hazards=room.arena.hazards;
  hazards.items=hazards.items.filter(h=>Math.hypot(h.x-actor.x,h.y-actor.y)>1100);
  hazards.nextAt=Infinity;
  actor.effects.speed = performance.now() + 30000;
  actor.mass = 4000;
  actor.radius = radiusForMass(actor.mass);
  actor.protectedUntil = 0;
  actor.stopped = true;
  actor.moveDirection = null;
  actor.targetX = actor.x;
  actor.targetY = actor.y;
  const aim = {aimX: actor.x + 250, aimY: actor.y};
  for (const id of ["vortex","mine"])
    room.arena.combat.prepare(actor, room.arena.boosters.get(id), aim, performance.now())();
  await page.waitForFunction(() => window.__wire.initialShots);
  for (let i = 0; i < 3; i++) await page.keyboard.press("Space");
  await page.keyboard.press("Space");await page.keyboard.press("KeyW");await page.waitForFunction(()=>window.__wire.states>=50);
  await page.waitForFunction(() => window.__wire.timerPackets >= 3 && window.__wire.groupedPackets >= 3 && window.__wire.orderedPackets > 0 && window.__wire.areaPackets > 0 && window.__wire.partBirths);
  const wire=await page.evaluate(()=>window.__wire);assert.equal(wire.protocol,require("../../public/shared/arena-wire").INTEGER_MASS_PROTOCOL);assert(wire.rows>0);assert.deepEqual(wire.errors,[]);assert.deepEqual(errors,[]);
  await page.screenshot({path:output+"/"+engine+"-"+(mobile?"mobile":"desktop")+".png"});report.push({engine,mobile,...wire,pageErrors:errors});await context.close();
  } finally {await app.close();}
 }
 }finally{await browser.close();}
}
fs.writeFileSync(output+"/report.json",JSON.stringify(report,null,2));console.log(JSON.stringify(report));
})().catch(e=>{console.error(e);process.exitCode=1;});
