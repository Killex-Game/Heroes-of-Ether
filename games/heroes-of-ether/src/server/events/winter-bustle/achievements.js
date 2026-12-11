"use strict";
const { DEFAULT_REWARDS } = require("../../progression/achievement-stages");
const catalog = require("../../../../public/shared/winter-bustle");

// Each record uses an actual confirmed workshop, chest or battle action in this launch.
const entries = [];
function add(key, name, unit, description, thresholds, image, rewards = DEFAULT_REWARDS) {
  entries.push({id:"winter_" + key, key, name, unit, description, thresholds,
    category:"event", available:true, fixedReward:true, exception:false, cumulative:false,
    rewards:rewards.slice(0,thresholds.length), image});
}
const makers = {
  ball:["Стеклодув", [5,10,15,30,50]],
  snowman:["Снежный скульптор", [5,10,15,30,50]],
  gift:["Подарки к празднику", [5,10,15,20,30]],
  berry:["Ягодных дел мастер", [5,10,15,20,30]],
  cane:["Карамельщик", [1,5,10,15,20]],
  snowflake:["Ледяные узоры", [1,2,5,10,15]],
  star:["Звездочёт", [1,2,3,4,5]],
};
for (const toy of catalog.recipes) {
  const [name,thresholds] = makers[toy.id];
  add("make_"+toy.id,name,"игрушек","Создавать в мастерской игрушку «"+toy.name+"».",thresholds,toy.image);
}
const stageNames = ["Первые украшения","Праздничные краски","Нарядные ветви","Главная ёлка"];
for (const s of catalog.stages.slice(1)) {
  add("stage_"+s.stage,stageNames[s.stage-2],"улучшение","Украсить ёлку до стадии "+s.stage+".",[1],s.albumImage,[catalog.stageAchievementGreatness]);
}
for (const [key,name,unit,description,thresholds,image] of [
  ["craft","Мастер игрушек","игрушек","Создавать любые игрушки в мастерской.",[5,15,30,60,120],"toy-1"],
  ["natural","Природное сияние","эфира","Расходовать природный эфир на игрушки.",[1000,5000,10000,25000,50000],"toy-4"],
  ["boosters","Снежная смесь","очков","Использовать бустеры и зелья для создания снеговиков.",[1000,3000,5000,10000,20000],"toy-2"],
  ["gifts","Что в сундуке?","подарков","Получать игрушки-подарки за открытие сундуков.",[5,10,15,30,50],"toy-3"],
  ["battles","Беличьи тропы","боёв","Завершать бои со Злой белкой, нанеся ей урон.",[1,3,6,10,20],"boss-ready"],
  ["wins","Победитель белки","побед","Побеждать Злую белку, нанеся ей урон.",[1,3,6,10,20],"boss-weakened"],
  ["podium","На пьедестале","побед","Побеждать Злую белку в тройке лучших по урону.",[1,2,4,8,15],"boss-ready"],
  ["tokens","Снежный кошель","жетонов","Получать снежные жетоны за бои со Злой белкой.",[100,300,600,1200,2500],"snow-token"],
  ["picks","Следы на снегу","подборов","Подбирать жетоны на арене Злой белки и завершать бой с уроном.",[3,10,30,50,100],"snow-token"],
  ["nuts","Ореховый запас","орехов","Получать Орехи за победы над Злой белкой.",[100,300,600,1200,2500],"boss-ready"],
  ["snowballs","Время снежков","снежков","Получать Снежки за победы над Злой белкой.",[100,300,600,1200,2500],"snowball"],
  ["mittens","Тёплые ладони","варежек","Приобретать варежки в событии.",[1,1,1,1,1],"mitten"],
  ["spouse_gifts","Подарки друг для друга","обмен","Во время «Новогодней суеты» подарите друг другу по подарку, состоя в браке.",[1],"toy-3"],
  ["spouse_levels","Вдвоём на вершину","заход","Во время «Новогодней суеты» заработайте по уровню с супругом или супругой за один совместный заход в комнату обычной арены.",[1],"toy-7"],
]) add(key,name,unit,description,thresholds,catalog.asset(image));
const byKey = new Map(entries.map(def => [def.key,def]));
// Only pre-update runs need a baseline. Raw counters still represent actual actions.
const previousThresholds = new Map([
  ...catalog.recipes.map(toy => ["make_"+toy.id, [1,3,6,10,20]]),
  ["natural", [100,500,1000,2000,5000]], ["boosters", [100,300,600,1000,2000]],
  ["gifts", [1,3,6,10,20]], ["picks", [1,3,6,10,20]], ["mittens", [1,1,2,3,5]],
  ...["tokens","nuts","snowballs"].map(key => [key, [10,30,60,120,250]]),
]);
const removedKeys = new Set(catalog.recipes.map(toy => "hang_"+toy.id));
const version = 2;

function degree(total, thresholds, claimed = 0) {
  while (claimed < thresholds.length && total >= thresholds[claimed]) total -= thresholds[claimed++];
  return {claimed,value:claimed === thresholds.length ? thresholds.at(-1) : total};
}
function progress(def, total, baseline) {
  if (!baseline) return degree(total,def.thresholds);
  const old = degree(baseline,previousThresholds.get(def.key));
  if (old.claimed === def.thresholds.length) return {claimed:old.claimed,value:def.thresholds.at(-1)};
  if (total === baseline) return {claimed:old.claimed,value:Math.min(old.value,def.thresholds[old.claimed])};
  return degree(total-baseline+old.value,def.thresholds,old.claimed);
}
function migrate(state) {
  if (state.achievementVersion === version) return;
  const baseline = Object.entries(state.stats).filter(([key,n]) => n > 0 && previousThresholds.has(key));
  if (baseline.length) state.achievementBaseline = Object.fromEntries(baseline);
  state.achievementVersion = version;
}
function validStats(state) {
  const count = n => Number.isSafeInteger(n) && n >= 0;
  if (state.achievementVersion !== undefined && state.achievementVersion !== version) return false;
  if (Object.entries(state.stats).some(([key,n]) => !count(n) || (!byKey.has(key) && !removedKeys.has(key)))) return false;
  const base = state.achievementBaseline;
  if (base === undefined) return true;
  return state.achievementVersion === version && base !== null && typeof base === "object" && !Array.isArray(base) &&
    Object.entries(base).every(([key,n]) => previousThresholds.has(key) && count(n) && n > 0 && n <= (state.stats[key] || 0));
}
function record(p, state, changes) {
  migrate(state);
  let reward = 0;
  for (const [key,delta] of Object.entries(changes)) {
    if (!delta) continue;
    const def = byKey.get(key), before = state.stats[key] || 0;
    if (!def || !Number.isSafeInteger(delta) || delta < 0 || !Number.isSafeInteger(before+delta))
      throw Error("Некорректный прогресс зимнего события.");
    const baseline = state.achievementBaseline?.[key];
    const first = progress(def,before,baseline).claimed, last = progress(def,before+delta,baseline).claimed;
    for (let i=first; i<last; i++) reward += def.rewards[i];
    state.stats[key] = before+delta;
  }
  if (!Number.isSafeInteger((p.greatness || 0)+reward)) throw Error("Переполнен баланс величия.");
  p.greatness = (p.greatness || 0)+reward;
}
function view(p, run) {
  if (!run) return [];
  const state = p.winterBustle?.runs?.[run.id];
  return entries.map(def => {
    const total = state?.stats[def.key] || 0;
    const baseline = state?.achievementVersion === version ? state.achievementBaseline?.[def.key] :
      previousThresholds.has(def.key) ? total : 0;
    return {...def,eventRunId:run.id,...progress(def,total,baseline)};
  });
}
module.exports = {definitions:entries,record,view,validStats,version};
