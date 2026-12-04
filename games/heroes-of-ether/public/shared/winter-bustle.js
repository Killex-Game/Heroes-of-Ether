(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KillexWinterBustle = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";
  const asset = name => "assets/events/winter-bustle/" + name + ".webp" +
    (name === "winter-chest" ? "?art=20261204-winter-chest" :
      ["snow-token","mitten","snowball"].includes(name) ? "?art=20261203-rims" : "");
  const recipes = [
    ["ball", "Ёлочный шар", "natural", 100],
    ["snowman", "Снеговик", "boosters", 100],
    ["gift", "Подарок", "coins", 50],
    ["berry", "Кисть ягод", "natural", 100],
    ["cane", "Леденец", "snowTokens", 50],
    ["snowflake", "Снежинка", "snowTokens", 100],
    ["star", "Звезда", "greatness", 5],
  ].map(([id,name,cost,amount], i) => ({id,name,cost,amount,image:asset("toy-" + (i + 1))}));
  const stages = [
    {},
    {ball:10, snowman:10, gift:10},
    {ball:20, snowman:20, gift:10, berry:20},
    {ball:30, snowman:20, gift:20, berry:20, cane:20, snowflake:5},
    {ball:50, snowman:45, gift:40, berry:35, cane:30, snowflake:20, star:10},
  ].map((requires, i) => ({stage:i+1,requires,image:asset("fir-"+(i+1)),albumImage:i ? asset("album-"+(i+1)) : null}));
  return {asset,recipes,stages,mittenCost:250,mittenDuration:3600000,mittenFactor:3};
});
