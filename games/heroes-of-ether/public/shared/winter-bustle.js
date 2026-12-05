(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KillexWinterBustle = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";
  const asset = name => "assets/events/winter-bustle/" + name + ".webp" +
    (name === "winter-chest" ? "?art=20261204-winter-chest" :
      name === "tree-present" ? "?art=20261205-pastel" :
      name === "snow-token" ? "?art=20261205-snow-token" :
      ["mitten","snowball"].includes(name) ? "?art=20261203-rims" : "");
  const recipes = [
    ["ball", "Ёлочный шар", "natural", 100],
    ["snowman", "Снеговик", "boosters", 100],
    ["gift", "Подарок", "coins", 500],
    ["berry", "Кисть ягод", "natural", 100],
    ["cane", "Леденец", "snowTokens", 50, ["snowTokens","crystals"]],
    ["snowflake", "Снежинка", "snowTokens", 100],
    ["star", "Звезда", "greatness", 5],
  ].map(([id,name,cost,amount,currencies], i) => ({id,name,cost,amount,currencies,image:asset("toy-" + (i + 1))}));
  const stages = [
    {},
    {ball:10, snowman:10, gift:10, snowflake:5},
    {ball:30, snowman:30, gift:30, berry:20, snowflake:10},
    {ball:40, snowman:40, gift:50, berry:40, cane:20, snowflake:15},
    {ball:50, snowman:50, gift:100, berry:75, cane:30, snowflake:30, star:10},
  ].map((requires, i) => ({stage:i+1,requires,image:asset("fir-"+(i+1)),albumImage:i ? asset("album-"+(i+1)) : null}));
  const finale = {
    regalia: {id:"fire-goat-2027", name:"Красная огненная коза 2027", image:asset("fire-goat-2027")},
    gift: {id:"ice_fir", name:"Ёлочка из льда", icon:"assets/profile/gifts/event-v1/ice-fir.webp",
      price:100, currency:"crystals", eventId:"winter-bustle",
      unlockHint:"Укрась ёлку до пятой стадии в «Новогодней суете», чтобы дарить ледяную ёлочку."},
    accessories: ["snow_pattern","polar_hat"],
  };
  return {asset,recipes,stages,finale,toyExchangeCost:100,toyExchangeLimit:100,toyExchangeYield:1,winterChestPrice:50,
    cakesPerPresent:10,fullPresentLimit:500,stageAchievementGreatness:250,mittenCost:250,mittenDuration:3600000,mittenFactor:3};
});
