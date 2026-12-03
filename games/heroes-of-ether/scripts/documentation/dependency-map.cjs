"use strict";
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
const {execFileSync} = require("node:child_process");
const {builtinModules} = require("node:module");
const root = path.resolve(__dirname, "../../../..");
const game = "games/heroes-of-ether/";
const pub = game + "public/";
const dest = "docs/architecture/dependencies/";
const posix = path.posix;
const git = (...args) => execFileSync("git", args, {cwd:root, maxBuffer:96*1024*1024, encoding:"utf8"});
const sha = b => crypto.createHash("sha256").update(b).digest("hex");
const strip = p => p.replaceAll("\\","/");
const globEscape = v => v.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,"\\$&");
const builtins = new Set(builtinModules.map(x=>x.replace(/^node:/,"")));
const sources = [...new Set(git("ls-files","--cached","--others","--exclude-standard","-z").split("\0").filter(Boolean))].sort();
const excluded=[], nodes=[], edges=[], byPath=new Map(), unresolved=[], links=new Map();
const textTypes=/\.(?:c?js|mjs|json|html?|svg|css|md|txt|ps1|sh|py|ya?ml|service|conf|ini|toml|sql|xml|code-workspace)$/i;
const picture=/\.(?:svg|png|webp|jpe?g|gif|woff2?|mp3|wav|webm|opus|ogg)$/i;
function owner(p){
 const key=p.slice(game.length);
 if(!p.startsWith(game))return p.split("/")[0]||"repository";
 return key.match(/^(?:public\/(?:assets|ui|styles\/components)|src\/server|scripts|config|docs)\/([^/.]+)/)?.[1]||key.split("/")[0];
}
function environ(p){
 const key=p.slice(game.length);
 if(key.startsWith("public/shared/"))return "shared";
 if(p.startsWith(pub))return "client";
 if(key.startsWith("src/")||key.startsWith("config/")||/^(server|admin-control)\.js$/.test(key))return "server";
 if(key.startsWith("tests/"))return "tests";
 return "build";
}
function add(p,type,environment,system,bytes){
 if(byPath.has(p))return byPath.get(p);
 const id=nodes.length;
 nodes.push({id,path:p,type,environment,owner:system,...(bytes?{sha256:sha(bytes)}:{})});
 byPath.set(p,id);return id;
}
function edge(from,to,type,line,status="confirmed"){
 const k=from+"|"+to+"|"+type; if(links.has(k))return;
 links.set(k,edges.length);edges.push({from,to,type,line,status});
}
const content=new Map();
for(const p of sources){
 const filename=path.join(root,p);
 let reason;
 if(p.startsWith(dest)||p==="docs/architecture/project-structure.md")reason="generated graph or its own documentation";
 if(/(?:^|\/)(node_modules|\.cache|dist|coverage|artifacts|deliveries)(?:\/|$)/.test(p))reason="generated output, external dependencies or delivery";
 if(/(?:^|\/)(?:\.env(?!.*example)|[^/]*\.(?:key|pem|pfx|wal|sqlite|dump))$/i.test(p))reason="private runtime data";
 if(!fs.existsSync(filename))reason="removed from working tree";
 if(reason){excluded.push({path:p,reason});continue;}
 const bytes=fs.readFileSync(filename);
 const environment=environ(p),type=picture.test(p)?"asset":environment==="tests"?"test":/\.(md|txt)$/i.test(p)?"documentation":/\.(?:json|ya?ml|conf|service|ini)$/i.test(p)?"configuration":p.includes("/scripts/")||!p.startsWith(game)&&p.startsWith("operations/")?"tool":"source";
 const id=add(p,type,environment,owner(p),bytes);
 if(textTypes.test(p))content.set(id,bytes.toString("utf8"));
}
const original=nodes.length;
const artifactNodes=nodes.filter(n=>n.path.startsWith(pub+"assets/"));
const assets=artifactNodes.map(n=>n.path.slice(pub.length)),known=new Set(assets);
const fileSet=new Set(byPath.keys());
const extensionCandidates=["",".js",".cjs",".json","/index.js"];
function findFile(file,candidates){
 for(const candidate of candidates){
   const normal=posix.normalize(candidate);
   for(const suffix of extensionCandidates)if(fileSet.has(normal+suffix))return byPath.get(normal+suffix);
 }
}
function external(name,type){return add(type+":"+name,"external","external",type);}
function channel(name,type){return add(type+":"+name,"contract","shared",type);}
const seenUnknown=new Set();
function uncertain(from,type,expression,line,candidates=[]){
 const safe=expression.replace(/[?#].*$/,"").slice(0,240);
 const key=[from,type,safe].join("|"); if(seenUnknown.has(key))return;
 seenUnknown.add(key);unresolved.push({from,type,expression:safe,line,candidates,status:candidates.length?"inferred":"unresolved"});
}
function scan(id,text){
 const file=nodes[id].path,dir=posix.dirname(file);
 const offsets=[0];for(let i=0;i<text.length;i++)if(text.charCodeAt(i)===10)offsets.push(i+1);
 function row(i){let lo=0,hi=offsets.length;while(lo+1<hi){const m=(lo+hi)>>1;if(offsets[m]<=i)lo=m;else hi=m;}return lo+1;}
 const dev=nodes[id].environment==="build"||nodes[id].environment==="tests";
 // A CommonJS specifier is relative to the requiring module. HTML paths are relative to the document.
 for(const m of text.matchAll(/\b(require(?:\.resolve)?\s*\(|import\s*\(|(?:import|export)\s+[^;\n]*?\s+from\s+|import\s*)\s*["'\x60]([^"'\x60\n]+)["'\x60]/g)){
  const spec=m[2];if(spec.includes("$")){uncertain(id,"import",spec,row(m.index));continue;}
  if(spec.startsWith(".")){const target=findFile(file,[posix.join(dir,spec)]);if(target!==undefined)edge(id,target,"import",row(m.index));else uncertain(id,"import",spec,row(m.index));}
  else if(/^(?:node:|@?[\w-]+(?:\/[\w.-]+)*)$/.test(spec)||builtins.has(spec.replace(/^node:/,"")))edge(id,external(spec,"module"),"import",row(m.index));
 }
 for(const m of text.matchAll(/(?:src|href)\s*=\s*["']([^"'\s<>]+)|url\(\s*["']?([^)'"\s]+)|(?:["'\x60])((?:\/?assets\/|public\/|src\/server\/|tests\/|scripts\/|config\/|docs\/|\.{1,2}\/)[^"'\x60\n<> ]{1,220})/g)){
  let ref=m[1]||m[2]||m[3];if(/^(?:https?:|data:|#|\/\/)/.test(ref))continue;
  ref=strip(ref.split(/[?#]/)[0]);if(!ref)continue;
  const clean=ref.replace(/^\/+/,""), l=row(m.index);
  const isAsset=/^(?:public\/)?assets\//.test(clean);
  const isDir=/\/$/.test(ref);
  if(ref.includes("$")||ref.includes("*")||isDir&&isAsset){
   let pattern=clean.replace(/^public\//,"").replace(/\$\{[^}]*\}/g,"*");
   if(isDir)pattern+="*";
   const prefix=pattern.split("*")[0];
   const candidates=prefix.startsWith("assets/")?assets.filter(p=>p.startsWith(prefix)&&new RegExp("^"+pattern.split("*").map(globEscape).join(".*")+"$").test(p)).map(p=>byPath.get(pub+p)):[];
   uncertain(id,"dynamic-resource",ref,l,candidates);continue;
  }
  const opts=[posix.join(dir,ref),pub+clean,game+clean,clean];
  const target=findFile(file,opts);
  if(target!==undefined){edge(id,target,isAsset||picture.test(ref)?"resource":file.endsWith(".html")?"page-entry":dev?"build-reference":"file-reference",l);}
  else if(isAsset&&/\.[a-z0-9]{2,5}$/i.test(clean))uncertain(id,"resource",ref,l);
 }
 for(const m of text.matchAll(/(?:require|import)\s*\(\s*([^'"\x60\s][^\n);]{0,150})|\b(?:readdirSync|readdir|globSync|glob|importScripts|register|new\s+Worker)\s*\(([^\n);]{1,140})/g))uncertain(id,"loader",m[1]||m[2],row(m.index));
 for(const m of text.matchAll(/["'\x60](\/api\/[a-zA-Z0-9_./:-]+)(?:[^"'\x60\n]{0,120})["'\x60]/g)){
  const api=m[1].replace(/\/$/,"");edge(id,channel(api,"api"),nodes[id].environment==="server"?"route-reference":"http-request",row(m.index));
 }
 for(const m of text.matchAll(/(?:\b(?:type|op|kind)\s*[:=]\s*|\bcase\s+|\.type\s*===?\s*)["']([A-Za-z][A-Za-z0-9_.:/-]{1,84})["']/g)){
  if(!/(?:socket|WebSocket|\.send\b|onMessage|message\.type|packet\.type)/.test(text))break;
  edge(id,channel(m[1],"message"),/case|===/.test(m[0])?"message-handler":"message-reference",row(m.index),"inferred");
 }
 for(const m of text.matchAll(/\b(?:localStorage|sessionStorage)\.(?:getItem|setItem|removeItem)\(\s*["']([\w./:-]+)["']/g))edge(id,channel(m[1],"browser-storage"),"storage",row(m.index));
 for(const m of text.matchAll(/\b(?:FROM|JOIN|INSERT\s+INTO|UPDATE)\s+([a-z_][a-z_0-9]{2,75})/g))if(/(?:\bSELECT\b|\.query\()/.test(text))edge(id,channel(m[1],"sql-table"),"storage",row(m.index),"inferred");
 for(const m of text.matchAll(/https?:\/\/[a-zA-Z0-9.-]+(?::\d+)?/g)){
  try{const host=new URL(m[0]).hostname;if(!/^(localhost|127\.|0\.0\.|www\.w3\.org$)/.test(host))edge(id,external(host,"host"),"external-reference",row(m.index),"inferred");}catch{}
 }
 if(file.endsWith("package.json")){try{const pkg=JSON.parse(text);
 for(const key of ["dependencies","devDependencies"])for(const name of Object.keys(pkg[key]||{}))edge(id,external(name,"module"),key,1);
 }catch{}}
}
for(const [id,text] of content)scan(id,text);
for(const n of artifactNodes)n.usedBy=[];
for(const e of edges){if(nodes[e.to].usedBy)nodes[e.to].usedBy.push(e.from);}
for(const d of unresolved)for(const target of d.candidates){const node=nodes[target];(node.possibleConsumers||=[]).push(d.from);}
function unique(list){return [...new Set(list)].sort((a,b)=>a-b);}
for(const n of artifactNodes){n.usedBy=unique(n.usedBy);if(n.possibleConsumers)n.possibleConsumers=unique(n.possibleConsumers);}
const fileData=nodes.slice(0,original).map(n=>n.path+"\0"+n.sha256).join("\n");
const out=process.argv[2];if(!out||!["before","current"].includes(out))throw Error("Specify before or current");
const target=path.join(root,dest,out+".json");if(out==="before"&&fs.existsSync(target))throw Error("Immutable baseline already exists");
const graph={schema:1,direction:"A uses B",source:{head:git("rev-parse","HEAD").trim(),fileDigest:sha(fileData),trackedAndUntracked:true,
 dirty:git("status","--porcelain","-z","--untracked-files=all").split("\0").filter(Boolean).filter(p=>!p.includes(dest))},nodes,edges,uncertain:unresolved,excluded};
fs.mkdirSync(path.dirname(target),{recursive:true});
if(process.argv.includes("--check")){
  if(out!=="current"||!fs.existsSync(target))throw Error("A checked-in current snapshot is required");
  const stored=JSON.parse(fs.readFileSync(target,"utf8"));
  // Committing this generated snapshot changes HEAD even when all authored bytes stay identical.
  for(const key of ["schema","direction","nodes","edges","uncertain"]){
    if(JSON.stringify(stored[key])!==JSON.stringify(graph[key]))throw Error("Current dependency map differs: "+key);
  }
  if(stored.source.fileDigest!==graph.source.fileDigest)throw Error("Current authored file digest has changed");
}else fs.writeFileSync(target,JSON.stringify(graph)+"\n");
console.log(JSON.stringify({snapshot:out,files:original,nodes:nodes.length,edges:edges.length,unresolved:unresolved.length,bytes:fs.statSync(target).size,excluded:excluded.length,digest:graph.source.fileDigest}));
