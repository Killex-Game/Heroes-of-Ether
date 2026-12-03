"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { catalogueDependencies } = require("./catalogue-dependencies.cjs");
const root = path.resolve(__dirname, "../../../..");
const directory = path.join(root, "docs/architecture/dependencies");
const load = name => JSON.parse(fs.readFileSync(path.join(directory, name), "utf8"));
const before = load("before.json"), current = load("current.json"), table = load("moves.json");
const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
if (digest(fs.readFileSync(path.join(directory,"before.json"))) !== table.baseSnapshotSha256) throw Error("Baseline checksum mismatch");
const moves = new Map(table.moves.map(row=>[row.from,row.to]));
const retired = new Map(table.moves.filter(row=>row.retiredVariant).map(row=>[row.from,row.retiredVariant]));
const targets = new Set(moves.values());
const normalize = name => moves.get(name) || name;
const oldFiles = new Map(before.nodes.filter(n=>n.sha256).map(n=>[n.path,n]));
const files = new Map(current.nodes.filter(n=>n.sha256).map(n=>[n.path,n]));
const aliases = require("../../src/server/http/legacy-art-paths.json");
const redirects = require("../../src/server/http/legacy-ui-paths.json");
const developmentMaterials = require("../../docs/artwork/development-materials.json");
const game = "games/heroes-of-ether/", pub = game+"public/";
const sourceCache = new Map();
function source(name) {
  if (!sourceCache.has(name)) sourceCache.set(name, fs.readFileSync(path.join(root,name),"utf8"));
  return sourceCache.get(name);
}
function mappings() {
  const missingFiles=[],hashMismatch=[];
  for(const old of oldFiles.keys()) if(!files.has(normalize(old))) missingFiles.push(old);
  for(const row of table.moves){
    if((oldFiles.get(row.from)?.sha256??null)!==row.beforeSha256 || files.get(row.to)?.sha256!==row.afterSha256)
      hashMismatch.push(row.from);
    if(row.publicCompatibility){
      const advertised=row.publicCompatibility==="redirect"?redirects:aliases;
      if(pub+advertised["/"+row.from.slice(pub.length)]?.slice(1)!==row.to) throw Error("Unexpected public alias "+row.from);
    }
  }
  for(const [from,to] of Object.entries({...aliases,...redirects})){
    if(to in aliases||to in redirects||!files.has(pub+to.slice(1)))throw Error("Missing or chained target "+from);
  }
  return {missingFiles,hashMismatch,publicAliases:Object.keys(aliases).length,publicRedirects:Object.keys(redirects).length};
}
function verifyDevelopmentMaterials() {
  return developmentMaterials.map(record=>{
    const from=game+record.formerPath;
    const to=game+(record.canonical||record.memberManifest||record.rebuild);
    if(files.has(from)||!files.has(to)||oldFiles.get(from)?.sha256!==record.sha256)throw Error("Development material disposition differs "+from);
    if(record.canonical&&files.get(to).sha256!==record.sha256)throw Error("Canonical reference differs "+to);
    if(record.memberManifest){
      const members=JSON.parse(source(to));
      if(members.length!==record.members||new Set(members.map(x=>x.file)).size!==members.length||
        members.some(x=>!Number.isSafeInteger(x.bytes)||x.bytes<1||!/^[a-f0-9]{64}$/.test(x.sha256))||
        !files.has(game+record.verify))throw Error("Artwork restore metadata differs "+from);
    }
    if(record.rebuild&&(!files.has(game+record.preview)||!source(to).includes("--zip-only")))throw Error("Missing audio reproduction material");
    return {from,to,disposition:record.disposition,bytes:record.bytes,sha256:record.sha256};
  });
}
function edgeKey(a,b,type,status) {return JSON.stringify([a,b,type,status]);}
function edges(graph,rename){
  const index=new Map();
  graph.edges.forEach((e,id)=>{
    let a=graph.nodes[e.from].path,b=graph.nodes[e.to].path;
    if(rename){a=normalize(a);b=normalize(b);}
    const key=edgeKey(a,b,e.type,e.status);
    if(!index.has(key))index.set(key,[]);
    index.get(key).push(id);
  });
  return index;
}
function evidence(graph,id) {
  const e=graph.edges[id];
  return {index:id,from:graph.nodes[e.from].path,to:graph.nodes[e.to].path,type:e.type,line:e.line,status:e.status};
}
const oldIndex=edges(before,true),newIndex=edges(current,false);
function publicAlias(old){if(!old.startsWith(pub))return null;const u="/"+old.slice(pub.length);return aliases[u]||redirects[u];}
function hasLiteral(text,target){
  if(text.includes(target))return true;
  return target.startsWith(pub)&&text.includes(target.slice(pub.length)) ||
    target.startsWith(game)&&text.includes(target.slice(game.length));
}
function removal(item) {
  const from=normalize(item.from),to=normalize(item.to),oldTarget=item.to;
  if(!files.has(from)||!files.has(to))return {reason:"unexplained"};
  const text=source(from),beforeUrl=publicAlias(oldTarget);
  const generated=developmentMaterials.find(row=>row.preview&&game+row.preview===from&&game+row.formerPath===oldTarget);
  if(generated&&game+generated.rebuild===to&&text.includes('href="'+path.posix.basename(oldTarget)+'"')&&
    source(to).includes("default=root/'"+path.posix.basename(oldTarget)+"'"))
    return {reason:"generated-preview-download",proof:generated.rebuild};
  if(beforeUrl && pub+beforeUrl.slice(1)===to && hasLiteral(text,oldTarget))
    return {reason:"archived-public-spelling",proof:beforeUrl};
  const intermediate=retired.get(oldTarget);
  if(intermediate && publicAlias(intermediate.file) && pub+publicAlias(intermediate.file).slice(1)===to && hasLiteral(text,intermediate.file))
    return {reason:"retired-variant-spelling",proof:intermediate.file};
  if(hasLiteral(text,to))return {reason:"canonical-literal-present",proof:to};
  if((from==="docs/current-release.json"||from==="AGENTS.md"||from.includes("/docs/")||from.includes("/design/"))&&
    hasLiteral(text,oldTarget))return {reason:"historical-filesystem-record",proof:oldTarget};
  const retained=[...new Set(["resource","file-reference","build-reference","import","page-entry"])].find(t=>newIndex.has(edgeKey(from,to,t,item.status)));
  if(retained)return {reason:"same-target-different-edge-type",proof:retained};
  return {reason:"unexplained"};
}
const compatibilityFiles=new Set([game+"src/server/http/legacy-art-paths.json",game+"src/server/http/legacy-ui-paths.json"]);
function addition(item){
  const {from,to}=item;
  if(compatibilityFiles.has(from)&&files.has(to))return {reason:"legacy-routing-target",proof:to};
  if(from.endsWith("src/server/http/static-file-server.js")&&compatibilityFiles.has(to))return {reason:"static-routing-registry",proof:to};
  if(from.startsWith(game+"scripts/documentation/"))return {reason:"architecture-verification",proof:from};
  if(from.endsWith("/build-static-alias-maps.cjs"))return {reason:"nginx-alias-generation",proof:from};
  if(from.includes("/tests/"))return {reason:"regression-coverage",proof:from+":"+item.line};
  if(files.has(from)&&files.has(to)&&hasLiteral(source(from),to))
    return {reason:"canonical-literal-present",proof:to};
  if(from.startsWith(game+"scripts/")&&to.startsWith("module:"))return {reason:"authoring-tool-dependency",proof:from+":"+item.line};
  if(files.has(from)&&files.has(to)){
    let relative=path.posix.relative(path.posix.dirname(from),to);
    if(!relative.startsWith("."))relative="./"+relative;
    if(source(from).includes(relative))return {reason:to.endsWith("/write-palette-svg.cjs")?"shared-theme-generator":"resolved-relative-path",proof:relative};
  }
  return {reason:"unexplained"};
}
const retained=[],removed=[],added=[];
const countBy=(rows,key)=>rows.reduce((counts,item)=>{const name=typeof key==="function"?key(item):item[key];counts[name]=(counts[name]||0)+1;return counts;},{});
for(const [key,oldIds]of oldIndex){
  if(newIndex.has(key)){retained.push({before:oldIds,current:newIndex.get(key)});continue;}
  for(const id of oldIds){const row=evidence(before,id);removed.push({...row,afterFrom:normalize(row.from),afterTo:normalize(row.to),...removal(row)});}
}
for(const [key,ids]of newIndex)if(!oldIndex.has(key))for(const id of ids){const row=evidence(current,id);added.push({...row,...addition(row)});}
function cycles(graph,rename){
  const arcs=new Map();
  for(const edge of graph.edges){const src=graph.nodes[edge.from],dst=graph.nodes[edge.to];
    if(edge.type!=="import"||!src.sha256||!dst.sha256)continue;
    const a=rename?normalize(src.path):src.path,b=rename?normalize(dst.path):dst.path;
    if(!arcs.has(a))arcs.set(a,new Set());arcs.get(a).add(b);
  }
  let serial=0;const discovery=new Map(),low=new Map(),active=[],activeSet=new Set(),results=[];
  function visit(v){
    discovery.set(v,serial);low.set(v,serial++);active.push(v);activeSet.add(v);
    for(const next of arcs.get(v)||[]){
      if(!discovery.has(next)){visit(next);low.set(v,Math.min(low.get(v),low.get(next)));}
      else if(activeSet.has(next))low.set(v,Math.min(low.get(v),discovery.get(next)));
    }
    if(low.get(v)!==discovery.get(v))return;
    const component=[];let node;
    do{node=active.pop();activeSet.delete(node);component.push(node);}while(node!==v);
    if(component.length>1||arcs.get(v)?.has(v))results.push(component.sort());
  }
  for(const name of arcs.keys())if(!discovery.has(name))visit(name);
  return results.sort((a,b)=>a[0].localeCompare(b[0],"en"));
}
function boundary(graph,rename){
  const violations=[];
  for(const e of graph.edges){
    const a=graph.nodes[e.from],b=graph.nodes[e.to];
    if(!a.sha256||!b.sha256||!["client","shared"].includes(a.environment)||b.environment!=="server")continue;
    violations.push({from:rename?normalize(a.path):a.path,to:rename?normalize(b.path):b.path,type:e.type});
  }
  return violations;
}
function comparison(oldList,newList){const old=new Set(oldList.map(x=>JSON.stringify(x))),now=new Set(newList.map(x=>JSON.stringify(x)));return {
  before:oldList,after:newList,new:newList.filter(v=>!old.has(JSON.stringify(v))),gone:oldList.filter(v=>!now.has(JSON.stringify(v)))};}
function uncertainGraph(){
  const index=new Map();before.uncertain.forEach((row,i)=>index.set(edgeKey(normalize(before.nodes[row.from].path),row.expression,row.type,""),i));
  const unchanged=[],changed=[],introduced=[],earlier=new Set(index.values());
  current.uncertain.forEach((row,i)=>{
    const from=current.nodes[row.from].path,old=index.get(edgeKey(from,row.expression,row.type,""));
    if(old===undefined){const oldUrl="/"+row.expression.replace(/^\/?(?:public\/)?/,"");
      const alias=aliases[oldUrl]||redirects[oldUrl];
      introduced.push({current:i,review:alias&&files.has(pub+alias.slice(1))?"legacy-url-resolves":"inspect-expression"});return;}
    earlier.delete(old);
    const prior=new Set(before.uncertain[old].candidates.map(id=>normalize(before.nodes[id].path)));
    const now=new Set(row.candidates.map(id=>current.nodes[id].path));
    const lost=[...prior].filter(x=>!now.has(x)),gained=[...now].filter(x=>!prior.has(x));
    if(lost.length||gained.length)changed.push({before:old,current:i,lost,gained});else unchanged.push([old,i]);
  });
  return {unchanged,changed,removed:[...earlier].sort((a,b)=>a-b),introduced};
}
const netTypes=new Set(["http-request","route-reference","message-handler","message-reference","storage","external-reference"]);
const wireSet=(graph,fromTypes)=>Object.fromEntries([...fromTypes].map(type=>[type,graph.edges.filter(e=>e.type===type).length]));
const catalogue=catalogueDependencies(new Set(files.keys()));
function resolvedWorkerEntries() {
  const result=[];
  current.uncertain.forEach((row, index)=>{
    if(row.type!=="loader")return;
    const match=row.expression.match(/^path\.join\(__dirname,\s*["']([^"']+)["']/);
    if(!match)return;
    const from=current.nodes[row.from].path;
    const line=source(from).split(/\r?\n/)[row.line-1];
    if(!/new\s+Worker\s*\(/.test(line))return;
    const to=path.posix.join(path.posix.dirname(from),match[1]);
    // Archived benchmark code is copied over the arena workers for a private replay.
    const archivedDir=game+"scripts/benchmarks/experimental-packed-parts/";
    if(from===archivedDir+"state-workers.experimental.js"&&match[1]==="state-worker.js"){
      const stagedSource=archivedDir+"state-worker.experimental.js", activeEntry=game+"src/server/arena/"+match[1];
      if(!files.has(stagedSource)||!files.has(activeEntry)||!files.has(archivedDir+"README.md"))throw Error("Missing benchmark staging inputs");
      result.push({index,from,to:stagedSource,line:row.line,stagedAs:activeEntry,instructions:archivedDir+"README.md"});
      return;
    }
    if(!files.has(to))throw Error("Missing worker entry "+from+":"+row.line+" -> "+to);
    result.push({index,from,to,line:row.line});
  });
  return result;
}
function contractsByName(graph){
  const result={};
  graph.edges.forEach((edge,index)=>{
    const node=graph.nodes[edge.to];
    if(node.type==="contract" && netTypes.has(edge.type)){
      const entry=result[node.path]||={};
      (entry[edge.type]||=[]).push(index);
    }
  });
  return result;
}
const report={schema:1,direction:current.direction,baselineDigest:before.source.fileDigest,currentDigest:current.source.fileDigest,
  mappedNodes:mappings(),nodeChanges:{added:[...files.keys()].filter(p=>!oldFiles.has(p)&&!targets.has(p)),unmappedRemoved:[...oldFiles.keys()].filter(p=>!files.has(normalize(p)))},
  edges:{indexMeaning:"indices into the edges arrays of before.json and current.json; normalize both endpoints with moves.json; type and status are part of the key",retained,removed,added,removalReasons:countBy(removed,"reason"),additionReasons:countBy(added,"reason")},
  importsScc:comparison(cycles(before,true),cycles(current,false)),
  boundaries:comparison(boundary(before,true),boundary(current,false)),
  contracts:{before:wireSet(before,netTypes),current:wireSet(current,netTypes),beforeByName:contractsByName(before),currentByName:contractsByName(current),removed:removed.filter(e=>netTypes.has(e.type)),added:added.filter(e=>netTypes.has(e.type))},
  developmentMaterials:verifyDevelopmentMaterials(),
  dynamic:{staticUncertainty:uncertainGraph(),catalogue,resolvedWorkers:resolvedWorkerEntries()}};
const text=JSON.stringify(report)+"\n",out=path.join(directory,"comparison.json");
if(process.argv.includes("--check")){if(!fs.existsSync(out)||fs.readFileSync(out,"utf8")!==text)throw Error("Comparison is stale; regenerate it");}
else fs.writeFileSync(out,text);
const review=removed.concat(added).filter(row=>row.reason==="unexplained");
console.log(JSON.stringify({files:files.size,mapped:table.moves.length,retained:retained.length,removed:removed.length,added:added.length,missing:report.mappedNodes.missingFiles.length,staleHashes:report.mappedNodes.hashMismatch.length,unexplained:review.length,cycles:report.importsScc.after.length,newCycles:report.importsScc.new.length,newBoundaries:report.boundaries.new.length,contractChanges:report.contracts.added.length+report.contracts.removed.length}));
if(review.length||report.mappedNodes.hashMismatch.length||report.mappedNodes.missingFiles.length||report.importsScc.new.length||report.boundaries.new.length)process.exitCode=1;
