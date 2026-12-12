"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { once } = require("node:events");
const { createGateway } = require("../../deployment/domain-entry/regional/launch.cjs");
const { verify } = require("../../src/server/platform/launch.js");
const app = {vkAppId:"123",okAppId:"789",appSecret:"fixture-only"};
function sign(extra = {}) {
  const values = {vk_ts: Math.floor(Date.now()/1000),vk_user_id:"456",vk_app_id:"123",...extra};
  const query = Object.keys(values).sort().map(k=>k+"="+values[k]).join("&");
  return query + "&sign=" + createHmac("sha256",app.appSecret).update(query).digest("base64url");
}
test("Regional launch admits only current signed VK and OK users and never retries a write", async t => {
  const calls = [];
  let unavailable = false;
  const gateway = createGateway(app, async (body, address) => {
    const identity = verify(JSON.parse(body).launch,app);
    calls.push([address,identity.network]);
    if (unavailable) throw Error("offline");
    return {status:200,body:JSON.stringify({network:identity.network})};
  });
  gateway.listen(0,"127.0.0.1");
  await once(gateway,"listening");
  t.after(()=>gateway.close());
  const post = (launch, opts={}) => fetch("http://127.0.0.1:"+gateway.address().port+"/api/platform/session",{
    method:"POST",body:JSON.stringify({launch}),headers:{
      "Content-Type":"application/json","X-Real-IP":"192.0.2.7",Origin:"https://heroesether.ru",...opts
    }
  });
  for (const bad of [sign({vk_ts:1}),sign({vk_client:"ok"}),sign({vk_app_id:333}),sign()+"a",null])
    assert.equal((await post(bad)).status,401);
  assert.equal((await post(sign(),{Origin:"https://example.test"})).status,403);
  assert.equal((await post("j".repeat(13000))).status,413);
  assert.equal(calls.length,0);
  assert.equal((await (await post(sign())).json()).network,"vk");
  assert.equal((await (await post(sign({vk_client:"ok",vk_ok_app_id:789,vk_ok_user_id:987}))).json()).network,"ok");
  assert.equal((await (await post(sign({vk_client:"ok",vk_ts:Date.now(),vk_ok_app_id:789,vk_ok_user_id:987}))).json()).network,"ok");
  assert.deepEqual(calls,[["192.0.2.7","vk"],["192.0.2.7","ok"],["192.0.2.7","ok"]]);
  unavailable = true;
  assert.equal((await post(sign())).status,503);
  assert.equal(calls.length,4);
});

const vm = require("node:vm");
const source = require("node:fs").readFileSync(require.resolve("../../public/shared/social-platform.js"),"utf8");
async function browser({node="ru",preferred="nl",blocked=false,offline=false,registration=false}={}) {
  const calls = [];
  const probes = [];
  const page = {URL, URLSearchParams, Request, Headers, AbortController, setTimeout, clearTimeout,
    location:new URL("https://heroesether.ru/?vk_client=ok&sign=fixture"),
    sessionStorage:{setItem(){}},history:{replaceState(){}},vkBridge:{send:async()=>({})},
    document:{documentElement:{dataset:registration ? {registration:"true"} : {}},createElement:()=>({}),head:{appendChild:s=>s.onload()}},
    fetch:async (url,options)=>{
      const address=new URL(url,page.location.href);
      if(address.pathname==="/_play/route"){
        probes.push(address.href);
        if(address.origin!==page.location.origin && blocked)throw Error("blocked");
        return Response.json({node:address.origin===page.location.origin?node:preferred,preferred});
      }
      calls.push({url:address.href,method:options?.method,options});
      if(address.pathname.endsWith("/api/platform/session"))
        return Response.json({ticket:"a".repeat(64),network:"ok",expiresAt:Date.now()+60000});
      if(offline && address.origin!==page.location.origin)throw Error("unavailable");
      return Response.json({});
    }};
  page.window=page;
  vm.runInNewContext(source,page);
  if (registration) return {page,calls,probes};
  await page.KillexPlatformSession.ready;
  return {page,calls};
}
test("Wrong DNS entry switches the login, game APIs and all arena sockets to a pinned region",async()=>{
  for (const [node,preferred,host] of [["ru","nl","170.168.91.254"],["nl","ru","195.208.123.221"]]) {
    const {page,calls}=await browser({node,preferred});
    assert.equal(calls[0].url,"https://"+host+"/_play/api/platform/session");
    await page.fetch("/api/profile");
    assert.equal(calls[1].url,"https://"+host+"/_play/api/profile");
    assert.equal(calls[1].options.credentials,"omit");
    assert.equal(calls[1].options.headers.get("Authorization"),"Bearer "+"a".repeat(64));
    for (const path of ["/ws/arena-1","/ws/winter-bustle","/ws/joker"])
      assert.equal(page.KillexPlatformSession.gameSocketUrl(path),"wss://"+host+"/_play"+path);
    assert.equal(page.KillexPlatformSession.gameSocketUrl("//other.test"),null);
    await page.fetch("/api/admin/auth/status");
    assert.equal(calls[2].url,"https://heroesether.ru/api/admin/auth/status");
    assert.equal(calls[2].options,undefined);
  }
});
test("Registration defers routing until submit, posts once and keeps consent versions",async()=>{
  const registration={name:"Арден",acceptedDocuments:require("../../public/shared/entry-documents").versions};
  for(const [settings,route] of [
    [{node:"ru",preferred:"nl"},"https://170.168.91.254/_play"],
    [{node:"nl",preferred:"ru"},"https://195.208.123.221/_play"],
    [{blocked:true},"https://heroesether.ru"],
  ]){
    const {page,calls,probes}=await browser({...settings,registration:true});
    assert.deepEqual(probes,[]);
    assert.deepEqual(calls,[]);
    assert.equal(page.KillexPlatformSession,undefined);
    await page.KillexRegister(registration,new AbortController().signal);
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,route+"/api/platform/session");
    assert.equal(calls[0].method,"POST");
    assert.equal(calls[0].options.credentials,"omit");
    assert.equal(calls[0].options.redirect,"error");
    assert.equal(calls[0].options.referrerPolicy,"no-referrer");
    assert.deepEqual(JSON.parse(calls[0].options.body),{launch:page.location.search,registration});
  }
});
test("Unreachable IP or unknown route preserves the domain. No duplicate mutations",async()=>{
  for(const settings of [{blocked:true},{node:"nl"},{preferred:"example.test"}]){
    const {calls}=await browser(settings);
    assert.equal(calls[0].url,"https://heroesether.ru/api/platform/session");
  }
  const {page,calls}=await browser({offline:true});
  await assert.rejects(page.fetch("/api/shop/buy",{method:"POST"}));
  assert.equal(calls.length,2);
  await page.fetch("/api/profile");
  assert.equal(calls.at(-1).url,"https://heroesether.ru/api/profile");
  const other=await browser({offline:true});
  await other.page.fetch("/api/profile");
  assert.equal(other.calls.length,3);
  assert.equal(other.calls.at(-1).url,"https://heroesether.ru/api/profile");
});
