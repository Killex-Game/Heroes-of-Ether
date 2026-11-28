"use strict";
const fs = require("node:fs");
const path = require("node:path");
const {createGameServer} = require("../../../src/server/game-server");
const {ProfileStore} = require("../../../src/server/profiles/profile-store");
const {sessionCookie} = require("../../../public/shared/platform-contract");
const dataDir = process.argv[2];
if (!dataDir) throw Error("Specify an isolated preview data directory");
fs.mkdirSync(dataDir,{recursive:true});
const game = createGameServer({profiles:new ProfileStore({filePath:path.join(dataDir,"profiles.json")}),testBots:{enabled:false}});
const server = game.httpServer;
const publicRoot = path.resolve(__dirname,"../../../public");
const routes = new Map([["/welcome/sky.webp","image/webp"],["/welcome/stars.js","text/javascript"],["/welcome/welcome.css","text/css"],["/welcome/welcome.js","text/javascript"]]);
const page = fs.readFileSync(path.join(publicRoot,"index.html"),"utf8").replace("</head>",
  '<link rel="stylesheet" href="/welcome/welcome.css"><script defer src="/welcome/stars.js"></script><script defer src="/welcome/welcome.js"></script></head>');
const localCookie = "killex_welcome_preview_session";
function isolate(req) {
  const cookie=(req.headers.cookie || "").split(";").map(s=>s.trim()).find(s=>s.startsWith(localCookie+"="));
  req.headers.cookie = cookie ? sessionCookie + cookie.slice(localCookie.length) : "";
}
server.prependListener("upgrade",isolate);
const original=server.listeners("request");server.removeAllListeners("request");
server.on("request",(req,res)=>{
  isolate(req);
  const set = res.setHeader;
  res.setHeader = function(name,value) {
    if(name.toLowerCase()==="set-cookie"){
      const rename=s=>s.startsWith(sessionCookie+"=")?localCookie+s.slice(sessionCookie.length):s;
      value=Array.isArray(value)?value.map(rename):rename(value);
    }
    return set.call(this,name,value);
  };
  const pathname=req.url.split("?")[0];
  if(req.method==="GET" && (pathname==="/" || pathname==="/index.html" || routes.has(pathname))){
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Content-Type",routes.get(pathname) || "text/html; charset=utf-8");
    return res.end(routes.has(pathname)?fs.readFileSync(path.join(__dirname,path.basename(pathname))):page);
  }
  for(const listener of original) listener.call(server,req,res);
});
server.listen(Number(process.env.KILLEX_WELCOME_PORT || 3105),"127.0.0.1",()=>console.log("Welcome preview on",server.address().port));
