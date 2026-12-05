"use strict";
// Only reviewed, installed content can be selected by an uploaded manifest.
// Future event achievements, cosmetics and reward rules belong to versioned packs.
// Uploading JSON never loads JavaScript or changes reward catalogs.
const packs = Object.freeze({
  "winter-bustle-v1": Object.freeze({
    id: "winter-bustle-v1", title: "Новогодняя суета",
    achievements: [...require("./winter-bustle/achievements").definitions, ...require("./lucky-week/lucky-week").achievements],
    linkedEvents: ["lucky-week"],
    hats: [], bows: [], rewards: ["snowball", "nut"],
  }),
  "joker-v1": Object.freeze({id:"joker-v1",title:"Джокер и Фокусник",achievements:require("./joker-and-magician/joker-achievements").definitions,hats:[],bows:[],rewards:["magician_card"]}),
  "ether-alchemy-v1": Object.freeze({
    id: "ether-alchemy-v1", title: "Эфирная алхимия", achievements: require("./ether-alchemy/alchemy-achievements").definitions,
    hats: [], bows: [], rewards: require("../../../public/shared/alchemy-rules").potions.map(p => p.boosterId),
  }),
  "black-friday-v1": Object.freeze({
    id: "black-friday-v1", title: "Чёрная пятница",
    achievements: [...require("./black-friday/black-friday").achievements,...require("./lucky-week/lucky-week").achievements],
    linkedEvents: ["lucky-week"], hats: [], bows: [], rewards: [],
  }),
  "easter-hunt-v1": Object.freeze({
    id: "easter-hunt-v1",
    title: "Пасхальная охота",
    achievements: [
      ...require("./easter-hunt/easter-hunt").achievements,
      ...require("./lucky-week/lucky-week").achievements,
    ],
    linkedEvents: ["lucky-week"],
    hats: ["rabbit_ears"],
    bows: [],
    rewards: ["easter_egg", "golden_egg"],
  }),
  "lucky-week-v1": Object.freeze({
    id: "lucky-week-v1",
    title: "Удачная неделя",
    achievements: require("./lucky-week/lucky-week").achievements,
    hats: [],
    bows: [],
    rewards: [],
  }),
  "core-v1": Object.freeze({
    id: "core-v1",
    title: "Рулетка и Lite",
    achievements: [],
    hats: [],
    bows: [],
    rewards: [],
  }),
});
module.exports = { packs };
