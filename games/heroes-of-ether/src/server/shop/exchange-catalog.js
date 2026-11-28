"use strict";
const { BOOSTERS } = require("../boosters/booster-catalog");
const { CHESTS, DAY } = require("../../../public/shared/clan-competition-rules");

// Monday through Sunday. Each day has two currency offers, two bundles and one chest.
const week = [
  [
    ["magician_card",1,"coins",100],
    ["ice_shield",2,"crystals",20],
    ["Зимний дозор",40,{"freeze":5,"sphere":3}],
    ["Точный бросок",70,{"harpoon":4,"stone":3}],
    ["low",80,{}],
  ],
  [
    ["nut",2,"coins",150],
    ["laser",2,"crystals",24],
    ["Быстрый старт",30,{"speed":5,"candy":4}],
    ["Ледокол",80,{"ice_shield":2,"axe":3}],
    ["medium",100,{}],
  ],
  [
    ["rose",1,"coins",110],
    ["magician_card",3,"crystals",27],
    ["Паучья сеть",40,{"web":6,"hook":4}],
    ["Под прикрытием",70,{"golden_shield":3,"sponge":4}],
    ["low",90,{"nut":1}],
  ],
  [
    ["laser",1,"coins",160],
    ["rose",3,"crystals",21],
    ["Манёвр",50,{"glove":6,"speed":4}],
    ["Грозовой залп",90,{"warheads":3,"rocket":8}],
    ["medium",100,{"magician_card":1}],
  ],
  [
    ["ice_shield",1,"coins",130],
    ["nut",5,"crystals",20],
    ["Тихая охота",50,{"mine":6,"lock":4}],
    ["Алый клинок",90,{"fire_sword":4,"rose":2}],
    ["high",100,{}],
  ],
  [
    ["magician_card",2,"coins",190],
    ["laser",3,"crystals",33],
    ["Сладкий запас",40,{"ice_cream":5,"donut":5}],
    ["Ловкость рук",80,{"magician_card":3,"knuckles":3}],
    ["low",80,{"rose":2}],
  ],
  [
    ["rose",2,"coins",200],
    ["ice_shield",3,"crystals",27],
    ["Крепкий орех",50,{"nut":3,"colorful_shield":5}],
    ["На острие",100,{"awl":4,"axe":4,"laser":1}],
    ["medium",100,{"ice_shield":1}],
  ],
];
const secretPrizes = [
  [25,{"coins":450}],
  [22,{"crystals":80}],
  [20,{"greatness":75}],
  [16,{"axe":12,"golden_shield":12,"mega_poison":12}],
  [16,{"laser":8,"magician_card":8,"ice_shield":8}],
  [1,{"vipHours":1}],
];
const labels = {coins:"монет", crystals:"кристаллов", greatness:"величия", vipHours:"ч VIP"};
const chestArt = tier => "assets/chests/prism-unified-v4/128/clan-" + tier + ".webp";
function describe(reward) {
  return Object.entries(reward).map(([id, n]) =>
    id === "secretChest" ? "Секретный сундук" : id === "chest" ? CHESTS[n].name : labels[id] ? n + " " + labels[id] : BOOSTERS.get(id).name + " ×" + n
  ).join(", ");
}
function offerList(index) {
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
      icon: id === "chest" ? chestArt(count) : BOOSTERS.get(id).icon,
      count: id === "chest" ? 1 : count,
    }));
    return {id:index+"-"+slot,name,cost,reward,icon,artwork,description:describe(reward)};
  });
}
const secret = {id:"secret", name:"Секретный сундук", cost:{amount:1000},icon:"assets/exchange/portrait-v1/secret.webp?art=20261128-secret",
  description:"Один случайный приз", chances:secretPrizes.map(([chance,reward]) => ({chance,label:describe(reward)}))};
const potionCoins = { id:"potion-coins", name:"Зелья на монеты", cost:{potions:true,amount:1,variable:true},
  reward:{coins:100}, icon:"assets/menu-icons/128/currency_coins.webp", description:"За каждое выбранное зелье ты получишь 100 монет." };
function rotation(now) {
  const moscow = now + 3 * 3600000, dayNumber = Math.floor(moscow / DAY);
  const weekday = (new Date(moscow).getUTCDay()+6)%7;
  return {day:new Date(moscow).toISOString().slice(0,10), until:(dayNumber+1)*DAY-3*3600000,
    offers:[...offerList(weekday),secret,potionCoins]};
}
module.exports = { rotation, offerList, secretPrizes, describe };
