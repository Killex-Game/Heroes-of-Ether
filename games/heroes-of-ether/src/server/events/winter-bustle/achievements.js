"use strict";
const { DEFAULT_REWARDS } = require("../../progression/achievement-stages");
const catalog = require("../../../../public/shared/winter-bustle");

// Each record uses an actual confirmed workshop, chest or battle action in this launch.
const entries = [];
function add(key, name, unit, description, thresholds, image) {
  entries.push({id:"winter_" + key, key, name, unit, description, thresholds,
    category:"event", available:true, fixedReward:true, exception:false, cumulative:false,
    rewards:DEFAULT_REWARDS.slice(0,thresholds.length), image});
}
const makers = ["Стеклодув","Снежный скульптор","Подарки к празднику","Ягодных дел мастер","Карамельщик","Ледяные узоры","Звездочёт"];
const decorators = ["Хоровод шаров","Стражи из снега","Под ветвями","Рябиновые бусы","Сладкая гирлянда","Снежное кружево","Звёздная крона"];
for (const [i,toy] of catalog.recipes.entries()) {
  add("make_"+toy.id,makers[i],"игрушек","Создавать в мастерской игрушку «"+toy.name+"».", [1,3,6,10,20],toy.image);
  add("hang_"+toy.id,decorators[i],"игрушек","Украшать ёлку игрушкой «"+toy.name+"».", toy.id==="star" ? [1,1,2,3,3] : [1,2,3,4,5],toy.image);
}
const stageNames = ["Первые украшения","Праздничные краски","Нарядные ветви","Главная ёлка"];
for (const s of catalog.stages.slice(1)) {
  add("stage_"+s.stage,stageNames[s.stage-2],"улучшение","Украсить ёлку до стадии "+s.stage+".",[1],s.albumImage);
}
for (const [key,name,unit,description,thresholds,image] of [
  ["craft","Мастер игрушек","игрушек","Создавать любые игрушки в мастерской.",[5,15,30,60,120],"toy-1"],
  ["natural","Природное сияние","эфира","Расходовать природный эфир на игрушки.",[100,500,1000,2000,5000],"toy-4"],
  ["boosters","Снежная смесь","очков","Использовать бустеры и зелья для создания снеговиков.",[100,300,600,1000,2000],"toy-2"],
  ["gifts","Что в сундуке?","подарков","Получать игрушки-подарки за открытие сундуков.",[1,3,6,10,20],"toy-3"],
  ["battles","Беличьи тропы","боёв","Завершать бои со Злой белкой, нанеся ей урон.",[1,3,6,10,20],"boss-ready"],
  ["wins","Победитель белки","побед","Побеждать Злую белку, нанеся ей урон.",[1,3,6,10,20],"boss-weakened"],
  ["podium","На пьедестале","побед","Побеждать Злую белку в тройке лучших по урону.",[1,2,4,8,15],"boss-ready"],
  ["tokens","Снежный кошель","жетонов","Получать снежные жетоны за бои со Злой белкой.",[10,30,60,120,250],"snow-token"],
  ["picks","Следы на снегу","подборов","Подбирать жетоны на арене Злой белки и завершать бой с уроном.",[1,3,6,10,20],"snow-token"],
  ["nuts","Ореховый запас","орехов","Получать Орехи за победы над Злой белкой.",[10,30,60,120,250],"boss-ready"],
  ["snowballs","Время снежков","снежков","Получать Снежки за победы над Злой белкой.",[10,30,60,120,250],"snowball"],
  ["mittens","Тёплые ладони","варежек","Приобретать варежки в событии.",[1,1,2,3,5],"mitten"],
]) add(key,name,unit,description,thresholds,catalog.asset(image));
const byKey = new Map(entries.map(def => [def.key,def]));
function degree(total, thresholds) {
  let claimed = 0;
  while (claimed < thresholds.length && total >= thresholds[claimed]) total -= thresholds[claimed++];
  return {claimed,value:claimed === thresholds.length ? thresholds.at(-1) : total};
}
function record(p, state, changes) {
  let reward = 0;
  for (const [key,delta] of Object.entries(changes)) {
    if (!delta) continue;
    const def = byKey.get(key), before = state.stats[key] || 0;
    if (!def || !Number.isSafeInteger(delta) || delta < 0 || !Number.isSafeInteger(before+delta))
      throw Error("Некорректный прогресс зимнего события.");
    const first = degree(before,def.thresholds).claimed, last = degree(before+delta,def.thresholds).claimed;
    for (let i=first; i<last; i++) reward += def.rewards[i];
    state.stats[key] = before+delta;
  }
  if (!Number.isSafeInteger((p.greatness || 0)+reward)) throw Error("Переполнен баланс величия.");
  p.greatness = (p.greatness || 0)+reward;
}
function view(p, run) {
  if (!run) return [];
  const stats = p.winterBustle?.runs?.[run.id]?.stats || {};
  return entries.map(def => ({...def,eventRunId:run.id,...degree(stats[def.key] || 0,def.thresholds)}));
}
module.exports = {definitions:entries,record,view};
