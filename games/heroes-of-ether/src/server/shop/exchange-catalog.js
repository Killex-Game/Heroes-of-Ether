"use strict";
const {currencyKey: currencyArtKey} = require("../../../public/shared/progression-asset-paths");
const { BOOSTERS } = require("../boosters/booster-catalog");
const { CHESTS, DAY } = require("../../../public/shared/clan-competition-rules");

// Monday through Sunday. Each day has two currency offers, two bundles and one chest.
const week = [
  [
    ["magician_card",50,"coins",1000],
    ["ice_shield",250,"crystals",500],
    ["Зимний дозор",300,{"ice_shield":50,"rose":50}],
    ["Точный бросок",700,{"harpoon":150,"stone":300}],
    ["low",500,{}],
  ],
  [
    ["nut",100,"coins",500],
    ["laser",200,"crystals",500],
    ["Быстрый старт",300,{"candy":300,"coins":100}],
    ["Ледокол",700,{"ice_shield":200,"axe":300}],
    ["medium",750,{}],
  ],
  [
    ["rose",50,"coins",500],
    ["magician_card",50,"crystals",500],
    ["Паучья сеть",300,{"web":150,"hook":150}],
    ["Под прикрытием",700,{"golden_shield":150,"sponge":150}],
    ["low",600,{"nut":100}],
  ],
  [
    ["laser",100,"coins",750],
    ["rose",200,"crystals",500],
    ["Манёвр",300,{"glove":100,"speed":100}],
    ["Грозовой залп",700,{"warheads":50,"rocket":200}],
    ["medium",800,{"magician_card":10}],
  ],
  [
    ["ice_shield",100,"coins",800],
    ["nut",500,"crystals",500],
    ["Тихая охота",300,{"mine":50,"lock":200}],
    ["Алый клинок",700,{"fire_sword":150,"rose":150}],
    ["high",1000,{}],
  ],
  [
    ["easter_egg",250,"coins",1000],
    ["laser",250,"crystals",500],
    ["Сладкий запас",300,{"ice_cream":250,"donut":250}],
    ["Ловкость рук",700,{"magician_card":100,"knuckles":300}],
    ["low",600,{"rose":50}],
  ],
  [
    ["rose",50,"coins",500],
    ["ice_shield",250,"crystals",500],
    ["Крепкий орех",300,{"nut":150,"colorful_shield":150}],
    ["На острие",700,{"awl":50,"axe":50,"laser":50}],
    ["medium",800,{"ice_shield":30}],
  ],
];
const labels = {coins:"монет", crystals:"кристаллов", greatness:"величия", vipHours:"ч VIP"};
const currencyArt = id => "assets/menu-icons/128/currency_" + currencyArtKey(id) + ".webp";
const chestArt = tier => "assets/inventory/chests/prism-unified-v4/128/clan-" + tier + ".webp";
function describe(reward) {
  return Object.entries(reward).map(([id, n]) =>
    id === "secretChest" ? "Секретный сундук" : id === "chest" ? CHESTS[n].name : labels[id] ? n + " " + labels[id] : BOOSTERS.get(id).name + " ×" + n
  ).join(", ");
}
function offerList(index, catalog = BOOSTERS) {
  return week[index].map((row, slot) => {
    let name, cost, reward, icon;
    if (slot < 2) {
      const [id, count, currency, amount] = row;
      name = BOOSTERS.get(id).name;
      cost = {currency, amount}; reward = {[id]:count}; icon = BOOSTERS.get(id).icon;
    } else if (slot < 4) {
      [name] = row; cost = {amount:row[1]}; reward = row[2]; icon = BOOSTERS.get(Object.keys(reward)[0]).icon;
    } else {
      name = CHESTS[row[0]].name;
      cost = {amount:row[1]}; reward = {chest:row[0], ...row[2]}; icon = chestArt(row[0]);
    }
    const artwork = Object.entries(reward).map(([id, count]) => ({
      ...(BOOSTERS.has(id) && {hint:{name:catalog.get(id).name, usage:catalog.get(id).usage}}),
      icon: id === "chest" ? chestArt(count) : labels[id] ? currencyArt(id) : BOOSTERS.get(id).icon,
      count: id === "chest" ? 1 : count,
    }));
    return {id:"v2-"+index+"-"+slot,name,cost,reward,icon,artwork,description:describe(reward)};
  });
}
const secret = {id:"secret", name:"Секретный сундук", cost:{amount:1000},icon:"assets/shop/exchange/portrait-v1/secret.webp?art=20261128-secret",
  description:"В каждом сундуке от 50 до 150 монет и от 15 до 50 кристаллов. Ещё три награды выбираются из списка: до 200 монет, до 80 кристаллов, до 10 величия, до 50 редких бустеров или до 30 ивентовых бустеров. Дополнительно можно получить VIP на 1 час."};
const potionCoins = { id:"potion-coins", name:"Зелья на монеты", cost:{potions:true,amount:1,variable:true},
  reward:{coins:100}, icon:"assets/menu-icons/128/currency_coins.webp", description:"За каждое выбранное зелье ты получишь 100 монет." };
const potionCrystals = { id:"potion-crystals", name:"Зелья на кристаллы", cost:{potions:true,amount:3,variable:true},
  reward:{crystals:50}, icon:currencyArt("crystals"), description:"За каждые 3 выбранных зелья ты получишь 50 кристаллов." };
function rotation(now, catalog = BOOSTERS) {
  const moscow = now + 3 * 3600000, dayNumber = Math.floor(moscow / DAY);
  const weekday = (new Date(moscow).getUTCDay()+6)%7;
  return {day:new Date(moscow).toISOString().slice(0,10), until:(dayNumber+1)*DAY-3*3600000,
    offers:[...offerList(weekday, catalog),secret,potionCoins,potionCrystals]};
}
module.exports = { rotation, offerList, describe };
