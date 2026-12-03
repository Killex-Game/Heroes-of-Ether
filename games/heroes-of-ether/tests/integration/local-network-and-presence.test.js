/* Несколько клиентов, единое серверное хранилище и присутствие в лобби/арене. */
"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { once } = require("node:events"),
  path = require("node:path");
const WebSocket = require("ws");
const { temporary } = require("../temp");
const { ProfileStore } = require("../../src/server/profiles/profile-store");
const { createGameServer } = require("../../src/server/game-server");
const { Arena } = require("../../src/server/arena/arena-simulation");
const { localNetworkUrls } = require("../../src/server/runtime/local-network-addresses");
test("Список адресов LAN исключает loopback и недоступные link-local адреса", () => {
  const nic = (address, internal = false) => ({ address, internal, family: "IPv4" });
  assert.deepEqual(
    localNetworkUrls(3000, {
      loopback: [nic("127.0.0.1", true)],
      lan: [nic("192.168.0.2")],
      other: [nic("169.254.1.2"), nic("192.168.0.2")],
    }),
    ["http://192.168.0.2:3000/"],
  );
});
test("Два профиля и WebSocket-клиента играют вместе, данные на сервере, статус сети истекает", async (t) => {
  let clock = Date.now();
  const filePath = path.join(temporary(t, "lan-profiles"), "profiles.json"),
    profiles = new ProfileStore({ filePath, now: () => clock });
  const app = createGameServer({
    profiles,
    arena: new Arena({ etherCount: 0 }),
    autoTick: false,
    wallNow: () => clock,
  });
  app.httpServer.listen(0, "0.0.0.0");
  await once(app.httpServer, "listening");
  t.after(() => app.close());
  const url = `http://127.0.0.1:${app.httpServer.address().port}`;
  const register = async () => {
    const response = await fetch(url + "/api/profile"),
      data = await response.json();
    assert.equal(response.status, 200);
    return { profile: data.profile, cookie: response.headers.get("set-cookie").split(";")[0] };
  };
  const [a, b] = await Promise.all([register(), register()]);
  assert.notEqual(a.profile.id, b.profile.id);
  assert.deepEqual(app.performanceStatus().online,{arena:0,lobby:2,total:2});
  assert.equal(profiles.publicPlayer(a.profile.id).online, true);
  clock += 60001;
  assert.equal(profiles.publicPlayer(a.profile.id).online, false);
  assert.deepEqual(app.performanceStatus().online,{arena:0,lobby:0,total:0});
  assert.equal((await fetch(url + "/api/joker", { headers: { Cookie: a.cookie } })).status, 200);
  assert.equal(profiles.onlineLocation(a.profile.id),"Лобби Джокера и Фокусника");
  assert.deepEqual(app.performanceStatus().online,{arena:0,lobby:1,total:1});
  assert.equal((await fetch(url + "/api/presence", { headers: { Cookie: a.cookie } })).status, 200);
  assert.equal(profiles.onlineLocation(a.profile.id), null);
  assert.equal(profiles.publicPlayer(a.profile.id).online, true);
  assert.equal((await fetch(url + "/api/presence")).status, 401);
  const connect = async (user) => {
    const ws = new WebSocket(url.replace("http:", "ws:"), {
      headers: { Cookie: user.cookie, Origin: url },
    });
    const welcome = new Promise((resolve, reject) => {
      ws.once("error", reject);
      ws.on("message", (raw) => {
        const m = JSON.parse(raw);
        if (m.type === "welcome") resolve(m);
      });
    });
    const data = await welcome;
    return { ws, id: data.id };
  };
  const [ca, cb] = await Promise.all([connect(a), connect(b)]);
  assert.equal(app.arena.players.size, 2);
  assert.deepEqual(app.performanceStatus().online,{arena:2,lobby:0,total:2});
  assert.notEqual(ca.id, cb.id);
  clock += 60001;
  assert.equal(profiles.publicPlayer(a.profile.id).online, true);
  assert.equal(profiles.publicPlayer(b.profile.id).online, true);
  const closedOnServer = [...app.wss.clients].map((ws) => once(ws, "close"));
  const closedOnClients = [once(ca.ws, "close"), once(cb.ws, "close")];
  ca.ws.close();
  cb.ws.close();
  await Promise.all([...closedOnServer, ...closedOnClients]);
  assert.equal(profiles.publicPlayer(a.profile.id).online, false);
  await app.close();
  const reloaded = new ProfileStore({ filePath });
  assert.ok(reloaded.byId(a.profile.id));
  assert.ok(reloaded.byId(b.profile.id));
  assert.equal(reloaded.byId(a.profile.id).progress.session, null);
  assert.equal(reloaded.publicPlayer(a.profile.id).online, false);
});

test("Ожидание и бой с Джокером учитываются как арена в админке и онлайне", async t => {
  const {EventManager}=require("../../src/server/events/event-manager");
  const {manifest}=require("../../src/server/events/joker-and-magician/joker-rewards");
  const {randomUUID}=require("node:crypto");
  let now=Math.floor(Date.now()/60000)*60000;
  const events=new EventManager({now:()=>now});
  for(const [action,params] of [["upload",{manifest}],["start",{eventId:manifest.id}]])
    events.apply("fixture",action,{...params,requestId:randomUUID(),revision:events.data.revision});
  const profiles=new ProfileStore({persist:false,now:()=>now});
  const app=createGameServer({profiles,events,autoTick:false,wallNow:()=>now,testBots:{enabled:false}});
  app.httpServer.listen(0,"127.0.0.1");
  await once(app.httpServer,"listening");
  t.after(()=>app.close());
  const url="http://127.0.0.1:"+app.httpServer.address().port;
  const visit=await fetch(url+"/api/profile");
  const {profile}=await visit.json();
  const cookie=visit.headers.get("set-cookie").split(";")[0];
  const state=async action=>{
    const res=await fetch(url+"/api/joker",{method:action?"POST":"GET",
      headers:{cookie,"Content-Type":"application/json"},body:action?JSON.stringify({action}):undefined});
    const data=await res.json();
    assert.equal(res.status,200,JSON.stringify(data));
    return data;
  };
  const inArena=()=>app.owner.summary(profiles.byId(profile.id)).inArena;
  assert(!inArena());
  const waiting=await state("join");assert(waiting.queued && waiting.room);
  assert(inArena());assert.deepEqual(app.performanceStatus().online,{arena:1,lobby:0,total:1});
  const ws=new WebSocket(url.replace("http:","ws:")+"/ws/joker",{headers:{Cookie:cookie,Origin:url}});
  await once(ws,"open");
  t.after(()=>ws.terminate());
  now=waiting.deadline;app.tick();
  const active=await state();
  assert.equal(active.room,waiting.room);assert(!active.queued);
  assert(inArena());assert.deepEqual(app.performanceStatus().online,{arena:1,lobby:0,total:1});
  await state("leave");assert(!inArena());
  await fetch(url+"/api/presence",{headers:{cookie}});
  assert.deepEqual(app.performanceStatus().online,{arena:0,lobby:1,total:1});
});
