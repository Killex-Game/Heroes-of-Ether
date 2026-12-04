"use strict";
const giftEffects = require("../profiles/gift-effects");

function publicRankingIdentity(store, profile, at) {
  const {skinId,appearance,account} = store.arenaAppearance(profile);
  const giftAppearance = giftEffects.appearance(profile,at);
  return {
    name:profile.name, level:profile.level, online:!!store.isOnline?.(profile.id),
    clanPrefix:store.data.clans[profile.clanId]?.prefix || "", skinId,
    appearance:{avatarFrame:appearance.avatarFrame},
    account:{vip:account.vip, premium:account.premium},
    ...(giftAppearance && {giftAppearance}),
  };
}
module.exports = {publicRankingIdentity};
