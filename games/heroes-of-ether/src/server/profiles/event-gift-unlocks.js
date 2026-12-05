"use strict";
const { createHash } = require("node:crypto");
const shopCatalogs = new WeakMap();
// Permanent event evidence is already saved with the profile. Receiving a gift
// grants no sending rights. These checks run only on catalog reads and gifts.
function unlocked(profile, gift) {
  if (!gift.eventId) return true;
  if (gift.eventId === "winter-bustle")
    return require("../../../public/shared/accessory-catalog").completedWinterRun(profile) !== null;
  if (gift.eventId === "black-friday")
    return Object.values(profile.blackFriday?.runs || {}).some(run => Number.isSafeInteger(run.finalAt));
  if (gift.eventId === "easter-hunt")
    return require("../events/easter-hunt/easter-hunt").albumPictures(profile).some(art => art.progress >= art.target);
  if (gift.eventId === "joker-and-magician")
    return require("../events/joker-and-magician/joker-rewards").albumPictures(profile).some(art => art.progress >= art.target);
  return false;
}
function catalog(profile) {
  return require("./gift-catalog").gifts.map(gift => gift.eventId ? { ...gift, unlocked: unlocked(profile, gift) } : gift);
}
function shopView(world, profile, knownVersion) {
  const shop = require("../shop/studio-items");
  const table = shop.state(world).gift;
  // Studio replaces this table on edits. Restoring a world supplies its own table.
  let shared = shopCatalogs.get(table);
  if (!shared) {
    const gifts = shop.giftsForShop(world, require("./gift-catalog").gifts);
    shared = { gifts, gated: gifts.filter(gift => gift.eventId),
      version: createHash("sha256").update(JSON.stringify(gifts)).digest("base64url") };
    shopCatalogs.set(table, shared);
  }
  const access = shared.gated.map(gift => unlocked(profile, gift));
  const catalogVersion = shared.version + "." + access.map(Number).join("");
  if (knownVersion === catalogVersion) return { catalogVersion };
  let index = 0;
  return { catalogVersion, catalog: shared.gifts.map(gift =>
    gift.eventId ? { ...gift, unlocked: access[index++] } : gift) };
}
module.exports = { unlocked, catalog, shopView };
