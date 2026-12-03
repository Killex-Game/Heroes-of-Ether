"use strict";

const game = "games/heroes-of-ether/";
const publicDir = game + "public/";
const load = name => require("../../" + name);

function catalogueDependencies(paths) {
  const samples = [], groups = [];
  function group(name, source, enumerate) {
    const seen = new Map();
    let requests = 0;
    const generatedSvg = [];
    function verify(key, url) {
      if (typeof url === "string" && url.startsWith("data:image/svg+xml;charset=utf-8,")) {
        if (!/^<svg[\s>]/.test(decodeURIComponent(url.slice(url.indexOf(",")+1)))) throw Error("Invalid generated SVG " + key);
        generatedSvg.push(String(key));
        requests++;
        return;
      }
      if (typeof url !== "string" || !url.startsWith("assets/")) throw Error(name + " has an invalid asset for " + key);
      const file = publicDir + url.split(/[?#]/, 1)[0];
      if (!paths.has(file)) throw Error(name + ": missing case-sensitive asset " + key + " -> " + file);
      requests++;
      if (!seen.has(file)) seen.set(file, []);
      seen.get(file).push(String(key));
    }
    enumerate(verify);
    for (const [to, keys] of seen) samples.push({from:game + source,to,keys:keys.sort()});
    groups.push({name,source:game + source,lookups:requests,uniqueTargets:seen.size,generatedSvg});
  }
  group("Booster catalogue", "src/server/boosters/booster-catalog.js", check => {
    for (const item of load("src/server/boosters/booster-catalog").BOOSTERS.values()) check(item.id,item.icon);
  });
  group("Booster size variants", "public/shared/progression-asset-paths.js", check => {
    const art=load("public/shared/progression-asset-paths");
    for(const {id} of load("src/server/boosters/booster-catalog").BOOSTERS.values())for(const size of [64,128,256,512]){
      const url=art.booster(id,size);
      if(url)check(id+"@"+size,url);
    }
  });
  group("Profile portrait variants","public/shared/player-identity.js",check=>{
    for(const skin of load("public/shared/player-identity").allSkins){
      for(const [size,url] of Object.entries(skin.variants||{}))check(skin.id+"@"+size,url);
      if (skin.arena)check(skin.id+"@arena",skin.arena);
    }
  });
  group("Clan crests","public/shared/clan-crest-rules.js",check=>{
    const art=load("public/shared/clan-crest-rules");
    for (const id of ["astral","grove"])check("default:"+id,art.defaultSource(id));
    for (const {id} of art.frames)check("frame:"+id,art.frameSource(id));
    for (const {id} of art.symbols)for(const size of [128,512])check(id+"@"+size,art.symbolSource(id,size));
  });
  group("Event ingredients and potions","public/shared/alchemy-rules.js",check=>{
    const rules=load("public/shared/alchemy-rules");
    for(const {id,image} of [...rules.ingredients,...rules.potions])check(id,image);
  });
  group("Easter pickups","public/shared/easter-rules.js",check=>{
    for(const {id,image} of load("public/shared/easter-rules").eggs)check(id,image);
  });
  group("Accessories","public/shared/accessory-catalog.js",check=>{
    for(const {id,icon} of load("public/shared/accessory-catalog").items)check(id,icon);
  });
  group("Ordinary and pet emotes","public/shared/arena-emotes.js",check=>{
    for(const emote of load("public/shared/arena-emotes").items){
      check(emote.id+"@ordinary",emote.image);
      check(emote.id+"@pet",emote.premiumImage);
    }
  });
  group("Pet portraits by level","public/shared/pet-rules.js",check=>{
    const pets=load("public/shared/pet-rules");
    for(const {id} of pets.pets)for(let level=0;level<=pets.thresholds.length;level++){
      check(id+"@"+level,pets.imageFor(id,level));
    }
  });
  group("League and title profile frames","public/shared/league-appearance.js",check=>{
    const frames=load("public/shared/league-appearance");
    for(const {id} of frames.rankFrames)check(id,frames.titleProfileFrame(id).source);
    for(const {id} of frames.themes)check(id,frames.leagueProfileFrame(id).source);
  });
  group("Menu themes","public/shared/lobby-menu-art.js",check=>{
    const menu=load("public/shared/lobby-menu-art");
    for(const theme of menu.themes)for(const id of Object.values(menu.buttons))check(theme+"/"+id,menu.source(theme,id));
  });
  group("Virtual currency products","public/shared/virtual-product-catalog.js",check=>{
    const products=load("public/shared/virtual-product-catalog");
    for(const [id,category] of Object.entries(products.currencies))for(const item of category.packages){
      const sku=id+":"+item.id;
      check(sku,products.get(sku).icon);
    }
  });
  return {groups,samples};
}
module.exports = { catalogueDependencies };
