"use strict";
const {createHash,randomUUID} = require("node:crypto");
const catalog = require("../../../public/shared/accessory-catalog");
const {BoosterError,BOOSTERS} = require("../boosters/booster-catalog");
const empty = {version:1,revision:0,items:{}};
const stats = {
  xp:100, speed:100, positive:100, negativeReduction:90, attack:100, completeKillXp:100,
  spawnMass:10000, halfMinuteMass:2000, generatorFactor:10, fireBlock:100, boosterCritical:100,
  shieldResistance:100, minuteMass:4000, potionFactor:10, potionStrengthFactor:10, shieldSpeed:8, feedSpeed:8, lightSpeed:8,
  decayReduction:90, foodRadius:100, food:100, massXp:100, killXp:100, petTime:100, freezeReduction:90
};
const statNames = {
  xp:"Опыт (%)",speed:"Скорость движения (%)",positive:"Позитивные бустеры (%)",
  negativeReduction:"Ослабление негативных бустеров (%)",attack:"Сила атаки (%)",completeKillXp:"Опыт за полное поглощение (%)",
  spawnMass:"Масса при появлении",halfMinuteMass:"Масса каждые 30 секунд",minuteMass:"Масса каждую минуту",
  generatorFactor:"Множитель Эфирного генератора",fireBlock:"Шанс отразить огонь (%)",boosterCritical:"Шанс двойной силы бустера (%)",
  shieldResistance:"Шанс сохранить щит (%)",potionFactor:"Множитель силы и длительности зелий",potionStrengthFactor:"Множитель силы зелий",shieldSpeed:"Ускорение после снятия щита (%)",
  feedSpeed:"Ускорение после кормления (%)",lightSpeed:"Ускорение при массе меньше 5 000 (%)",decayReduction:"Замедление потери массы (%)",
  foodRadius:"Радиус подбора природного эфира (%)",food:"Масса от природного эфира (%)",
  massXp:"Опыт за удержание массы (%)",killXp:"Опыт за поглощение (%)",petTime:"Время питомца (%)",freezeReduction:"Сокращение заморозки (%)"
};
const plain = o => !!o && typeof o === "object" && !Array.isArray(o);
const integer = (n,min,max) => Number.isSafeInteger(n) && n >= min && n <= max;
const fail = (message,status = 400) => { throw new BoosterError(message,status); };
const keys = (o,allowed) => plain(o) && Object.keys(o).every(k => allowed.includes(k));
const str = (s,min,max) => typeof s === "string" && s.trim().length >= min && s.length <= max;
const customId = /^studio_(hat|bow)_[a-f0-9]{32}$/;
function publicView(world) { return world?.administration?.studioAccessories || empty; }
function summary(i) {
  return {id:i.id,artId:i.artId || i.id,slot:i.slot,icon:i.icon,name:i.name,
    description:i.editorDescription ?? (i.description?.startsWith("За вход на арену по клавише E:") ? "" : i.description || ""),
    onSale:i.onSale ?? !!i.price,price:i.price || 0,currency:i.currency || "crystals",titleDegree:i.titleDegree || 0,
    source:i.eventId === "winter-bustle" ? "Новогодняя суета - за пятую стадию ёлки" : i.eventReward ? "Награда события" : i.previewOnly ? "Тестовый гардероб" : i.titleDegree ? "Титул" : "",
    bonus:i.bonus || {},abilities:catalog.abilityList(i).map(a => ({boosterId:a.boosterId,count:a.count}))};
}
function view(store) {
  const saved = publicView(store.data);
  return {revision:saved.revision,items:catalog.resolve(saved).items.map(summary),
    art:catalog.base.items.map(i => ({id:i.id,slot:i.slot,name:i.name,icon:i.icon})),
    stats:Object.entries(stats).map(([id,max]) => ({id,max,label:statNames[id]})),
    boosters:[...BOOSTERS.values()].map(({id,name}) => ({id,name})),titles:catalog.titleSets.map(({name,degree})=>({name,degree}))};
}
function normalize(value,original) {
  if (!keys(value,["artId","name","description","price","currency","onSale","titleDegree","bonus","abilities"]) ||
      !str(value.name,1,80) || !str(value.description,0,650) || !catalog.base.item(value.artId) ||
      (original && original.slot !== catalog.base.item(value.artId).slot) ||
      typeof value.onSale !== "boolean" || !integer(value.price,value.onSale ? 1 : 0,100000000) ||
      !["coins","crystals"].includes(value.currency) || !integer(value.titleDegree,0,catalog.titleSets.length) ||
      !keys(value.bonus,Object.keys(stats)) || !Array.isArray(value.abilities) || value.abilities.length > 8)
    fail("Проверь изображение, название, условия продажи, бонусы и способности аксессуара.");
  const bonus = {};
  for (const [key,limit] of Object.entries(stats)) if (Object.hasOwn(value.bonus,key)) {
    if (!integer(value.bonus[key],0,limit)) fail("Бонус вне допустимого диапазона.");
    if (value.bonus[key]) bonus[key] = value.bonus[key];
  }
  const used = new Set();
  const abilities = value.abilities.map(a => {
    if (!keys(a,["boosterId","count"]) || !BOOSTERS.has(a.boosterId) || used.has(a.boosterId) || !integer(a.count,1,99))
      fail("Проверь бустер и количество зарядов для клавиши E.");
    used.add(a.boosterId);
    const {id,name,icon} = BOOSTERS.get(a.boosterId);
    return {boosterId:id,count:a.count,name,icon};
  });
  return {artId:value.artId,name:value.name.trim(),description:value.description.trim(),onSale:value.onSale,
    price:value.price,currency:value.currency,titleDegree:value.titleDegree,bonus,abilities};
}
function validate(saved) {
  if (saved === undefined) return;
  if (!keys(saved,["version","revision","items"]) || saved.version !== 1 ||
      !integer(saved.revision,1,Number.MAX_SAFE_INTEGER) || !plain(saved.items) || Object.keys(saved.items).length > 512)
    fail("Повреждён каталог аксессуаров.");
  for (const [id,row] of Object.entries(saved.items)) {
    if (!plain(row) || row.id !== id || !integer(row.revision,1,saved.revision) || (!catalog.base.item(id) && !customId.test(id)) ||
        (customId.test(id) && !id.startsWith("studio_"+catalog.base.item(row.artId)?.slot+"_")) || !Array.isArray(row.abilities))
      fail("Повреждён аксессуар.");
    const {id:ignored,revision,...v} = row;
    normalize({...v,abilities:v.abilities.map(a => ({boosterId:a?.boosterId,count:a?.count}))},catalog.base.item(id));
    if (v.abilities.some(a => !keys(a,["boosterId","count","name","icon"]) || !str(a.name,1,100) ||
        !/^assets\/[a-zA-Z0-9_./-]+\.(?:png|webp|svg)(?:\?[\w=&.-]+)?$/.test(a.icon) || a.icon.includes("..")))
      fail("Повреждена способность аксессуара.");
  }
}
function apply(store,access,actor,input) {
  if (!access.isOwner(actor)) fail("Аксессуары может изменять только владелец.",403);
  if (!keys(input,["id","revision","value","reason","requestId"]) || !str(input.reason,3,500) ||
      !integer(input.revision,0,Number.MAX_SAFE_INTEGER-1) || typeof input.requestId !== "string" ||
      !/^[a-zA-Z0-9_-]{16,80}$/.test(input.requestId)) fail("Укажи версию, номер операции и причину изменения.");
  const world = store.data, saved = publicView(world), current = catalog.resolve(saved).item(input.id);
  if (input.id !== null && !current) fail("Аксессуар не найден.",404);
  const value = normalize(input.value,current), reason = input.reason.trim(), revision = saved.revision+1;
  const signature = createHash("sha256").update(JSON.stringify(["studioAccessories",actor.id,input.id,input.revision,value,reason])).digest("hex");
  const admin = world.administration ?? {version:1,receipts:{},audit:[]}, receipt = admin.receipts[input.requestId];
  if (receipt) {
    if (receipt.signature !== signature || receipt.actorId !== actor.id) fail("Номер операции уже использован.",409);
    return {...view(store),replay:true,eventId:receipt.eventId,id:admin.audit.find(e=>e.id===receipt.eventId)?.after?.id};
  }
  if (input.revision !== saved.revision) fail("Каталог изменился. Обнови раздел.",409);
  if (!Object.hasOwn(saved.items,input.id) && Object.keys(saved.items).length >= 512) fail("Достигнут предел аксессуаров.",409);
  const id = current?.id || "studio_"+catalog.base.item(value.artId).slot+"_"+randomUUID().replaceAll("-","");
  const after = {id,revision,...value};
  const event = {id:randomUUID(),at:store.now(),actorId:actor.id,actorName:actor.name || actor.login,action:"studioAccessories",
    targetId:"accessory:"+id,targetName:value.name,label:"Редактирование аксессуара",reason,before:current ? summary(current) : null,after};
  store.save({...world,administration:{...admin,studioAccessories:{version:1,revision,items:{...saved.items,[id]:after}},
    receipts:{...admin.receipts,[input.requestId]:{actorId:actor.id,signature,eventId:event.id}},audit:[...admin.audit,event]}},event.at);
  return {...view(store),id,replay:false,eventId:event.id};
}
module.exports = {apply,view,validate,publicView};
