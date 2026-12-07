/* Пути к изображениям достижений, лиг, титулов и сундуков. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KillexProgressionArt = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";
  const achievements = Object.freeze({
    career: "career",
    king: "tsar",
    eaten: "big_eater",
    maximum: "maximum",
    boosters: "on_target",
    ...Object.fromEntries(
      [
        "league_conqueror",
        "league_fighter",
        "victory_march",
        "cup_keeper",
        "champion_dynasty",
        "strong_love",
        "loving",
        "always_together",
        "valuable",
        "marriage",
        "gamer",
        "jumper",
        "regular",
        "fan",
        "wealthy",
        "spendthrift",
        "miner",
        "spendthrift_i",
        "banker",
        "spendthrift_ii",
        "top",
        "generous",
        "needed",
        "sociable",
        "for_clan",
        "investment",
        "not_stingy",
        "resident",
      ].map((id) => [id, id]),
    ),
  });
  const temporary = new Set(["vip", "premium"]);
  const ranks = Object.freeze({
    novice: "novice",
    experienced: "experienced",
    expert: "expert",
    master: "master",
    sage: "sage",
    pro: "pro",
    prince: "prince",
    king: "king",
    emperor: "emperor",
    boss: "boss_of_bosses",
  });
  const leagues = Object.freeze({
    bronze: "bronze",
    silver: "silver",
    gold: "gold",
    platinum: "platinum",
    diamond: "diamond",
    champions: "champions",
  });
  const groupDirectories = { achievements: "achievements/legacy", leagues: "clans/leagues/badges", league_medals: "clans/leagues/medals", rank_trophies: "profile/titles/trophies" };
  const url = (group, key, size) => {
    if (typeof key !== "string") return null;
    if (group === "achievements" && size === 256) return `assets/achievements/icons/${key}.webp?art=20261123-interface-art`;
    return `assets/${groupDirectories[group]}/${[64, 128, 256].includes(size) ? size : 128}/${key}.webp?art=20261123-interface-art`;
  };
  // Opaque bounds of the current 256px rank artwork, shared by lobby and shelf.
  const rankBounds = Object.freeze(Object.fromEntries(Object.entries({
    novice: [116, 140], experienced: [180, 110], expert: [176, 125],
    sage: [172, 119], master: [170, 117], pro: [169, 128],
    prince: [198, 157], king: [194, 174], emperor: [202, 181], boss: [208, 186],
  }).map(([id, bounds]) => [id, Object.freeze(bounds)])));
  return Object.freeze({
    currencyKey: key => key === "bucks" ? "ether" : key,
    rankBounds: (id) => rankBounds[id] || null,
    achievement: (id, size = 128) =>
      id === "lucky_attempt" ? "assets/menu/default/256/roulette.webp" :
      id === "lucky_lite" ? "assets/accounts/lite.svg" :
      id === "friday_status" ? "assets/accounts/vip.png" :
      id.startsWith("joker_") ? `assets/achievements/icons/${id}.webp` :
      id.startsWith("alchemy_potion_") ? `assets/events/ether-alchemy/v1/potion-${id.slice(15)}.webp?art=20261123-interface-art` :
      id === "alchemy_brews" ? "assets/events/ether-alchemy/v1/cauldron-v1.webp?art=20261123-interface-art" :
      id === "alchemy_ingredients" ? "assets/events/ether-alchemy/v1/book.webp?art=20261123-interface-art" :
      id.startsWith("alchemy_marriage_") ? `assets/achievements/icons/${id.endsWith("levels") ? "loving" : "always_together"}.webp?art=20261123-interface-art` :
      id.startsWith("clan_quest_") ? `assets/achievements/clan-quests/${[64,128,256,512].includes(size)?size:128}/${id}.webp?art=20261124-clan-art` :
      [
        "exchange_deals", "exchange_secrets", "fashionista",
        "career",
        "king",
        "eaten",
        "maximum",
        "boosters",
        "wealthy",
        "spendthrift",
        "miner",
        "spendthrift_i",
        "banker",
        "spendthrift_ii",
        "top",
        "generous",
        "needed",
        "sociable",
        "for_clan",
        "investment",
        "not_stingy",
        "resident",
        "easter_trail",
        "easter_colors",
        "easter_hunter",
        "easter_adventure",
        "easter_find",
        "easter_collection",
        "easter_extra",
        "lucky_gold_mine",
        "lucky_arsenal",
        "lucky_marriage_games",
        "pet_nursery",
        "pet_master",
        "pet_trainer",
        "pet_feeder",
        "pet_exclusive",
        "pet_level_zaya",
        "pet_level_leva",
        "pet_level_drakosha",
        "pet_level_manya",
      ].includes(id)
        ? `assets/achievements/icons/${id}.webp?art=${id.startsWith("easter_") ? "20261122b" : "20261122c"}`
        : ["vip", "premium"].includes(id)
          ? `assets/accounts/${id}.png?art=20261123-interface-art`
          : temporary.has(id)
            ? `assets/achievements/${id}.svg?art=20261123-interface-art`
            : url("achievements", achievements[id], size),
    rank: (id, size = 128) =>
      ranks[id]
        ? `assets/profile/titles/medals/${[64, 128, 256, 512].includes(size) ? size : 128}/${{ king: "emperor", emperor: "king" }[id] || id}.webp?art=20261123-interface-art`
        : null,
    chest: (id, size = 128) =>
      ["pro", "prince", "king", "emperor"].includes(id)
        ? `assets/inventory/chests/prism-unified-v4/${[64, 128, 256, 512, 1024].includes(size) ? size : 128}/${id}.webp?art=20261123-interface-art`
        : (size === 512 || size === 1024) && ranks[id]
          ? `assets/inventory/chests/titles/${ranks[id]}/${size}.webp?art=20261125-chest-resolution`
          : ranks[id] ? `assets/inventory/chests/titles/${ranks[id]}/${[64,128,256].includes(size)?size:128}.webp?art=20261123-interface-art` : null,
    questChest: (art) =>
      `assets/inventory/chests/prism-unified-v4/256/quest-${art === "expert" ? "large" : art === "experienced" ? "medium" : "small"}.webp?art=20261123-interface-art`,
    clanChest: (tier) =>
      ["low", "medium", "high"].includes(tier)
        ? `assets/inventory/chests/prism-unified-v4/256/clan-${tier}.webp?art=20261123-interface-art`
        : null,
    booster: (id, size = 256) =>
      ["hook","sphere","speed"].includes(id) ? `assets/boosters/${id}/icon.png?art=20261207-booster-icons` :
      id === "fire_sword" ? `assets/boosters/fire_sword/icons/${[64,128,256,512].includes(size) ? size : 256}.webp` :
      id === "warheads" ? `assets/boosters/warheads/icons/${[64,128,256,512].includes(size)?size:256}.webp?art=20261204-rocket-art` :
      ["fire","cake","vortex","awl","clan_shield"].includes(id)
        ? `assets/boosters/${id}/icons/${[64,128,256,512].includes(size)?size:256}.webp?art=20261124-clan-art`
        : id === "rocket"
        ? "assets/boosters/rocket/icon.png?art=20261204-rocket-art"
        : null,
    league: (id, size = 128) => url("leagues", leagues[id], size),
    leagueMedal: (id, size = 128) => url("league_medals", leagues[id], size),
  });
});
