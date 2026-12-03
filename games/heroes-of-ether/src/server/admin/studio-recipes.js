"use strict";
const {createHash,randomUUID} = require("node:crypto");
const {BoosterError} = require("../boosters/booster-catalog");
const rules = require("../../../public/shared/alchemy-rules");
const recipes = require("../events/ether-alchemy/alchemy-recipes");
const fail = (text,status = 400) => { throw new BoosterError(text,status); };

function view(store) {
  const state = recipes.view(store.data);
  return {...state,limits:recipes.limits,ingredients:rules.ingredients.map(({id,name}) => ({id,name})),
    recipes:state.recipes.map(p => ({...p,name:rules.get(p.id).name}))};
}
function apply(store,access,actor,input) {
  if (!access.isOwner(actor)) fail("Рецепты может изменять только владелец.",403);
  if (!input || Object.keys(input).some(k => !["id","revision","yield","ingredients","reason","requestId"].includes(k)) ||
      !recipes.base.has(input.id) || !Number.isSafeInteger(input.revision) || input.revision < 0 ||
      typeof input.reason !== "string" || input.reason.trim().length < 3 || input.reason.length > 500 ||
      typeof input.requestId !== "string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(input.requestId))
    fail("Выбери рецепт, укажи версию, номер операции и причину от 3 до 500 символов.");
  const command = recipes.normalize(input.yield,input.ingredients), id = input.id, reason = input.reason.trim();
  const signature = createHash("sha256").update(JSON.stringify(["studioRecipes",actor.id,id,input.revision,command,reason])).digest("hex");
  const admin = store.data.administration ?? {version:1,receipts:{},audit:[]};
  const receipt = admin.receipts[input.requestId];
  if (receipt) {
    if (receipt.signature !== signature || receipt.actorId !== actor.id) fail("Номер операции уже использован.",409);
    return {...view(store),replay:true,eventId:receipt.eventId};
  }
  const before = recipes.current(store.data,id), saved = admin.studioRecipes ?? {version:1,revision:0,items:{}};
  if (saved.revision !== input.revision || !Number.isSafeInteger(saved.revision+1)) fail("Рецепты уже изменились. Обнови раздел.",409);
  if (JSON.stringify(recipes.normalize(before.yield,before.ingredients)) === JSON.stringify(command)) fail("Этот рецепт уже действует.");
  const revision = saved.revision + 1, after = {id,revision,...command};
  const event = {id:randomUUID(),at:store.now(),actorId:actor.id,actorName:actor.name || actor.login,action:"studioRecipes",
    targetId:"alchemy:"+id,targetName:rules.get(id).name,label:"Изменение рецепта алхимии",reason,before,after};
  store.save({...store.data,administration:{...admin,studioRecipes:{version:1,revision,items:{...saved.items,[id]:after}},
    receipts:{...admin.receipts,[input.requestId]:{actorId:actor.id,signature,eventId:event.id}},audit:[...admin.audit,event]}},event.at);
  return {...view(store),replay:false,eventId:event.id};
}
module.exports = {view,apply};
