"use strict";
const rewards = require("../profiles/promo-codes");
const appearance = require("../profiles/league-appearance");
const accessoryAccess = require("../profiles/accessory-access");
const accounts = require("../accounts/account-benefits");
const identity = require("../../../public/shared/player-identity");

const groups = { accessory: "Выдачи аксессуаров", skin: "Выдачи портретов", theme: "Выдачи оформления", frame: "Выдачи рамок" };
const baseSkins = new Set(identity.skins.map(x => x.id));
const catalog = rewards.catalog.filter(r => Object.hasOwn(groups, r.kind) && !(r.kind === "skin" && baseSkins.has(r.id)));
function fields(p, store, at, add) {
  const purchasedSkins = new Set((p.avatarPackPurchases || []).flatMap(pack => pack.members.map(m => m.id)));
  const list = [...catalog, ...identity.ownerGiftSkins.filter(s => p.grantedSkins?.includes(s.id)).map(s => ({ ...s, kind: "skin" }))];
  for (const { kind, id, name } of list) {
    const key = kind === "skin" ? "grantedSkins" : kind === "accessory" ? "grantedAccessories" : null;
    const granted = key ? p[key]?.includes(id) : Object.hasOwn(p.appearance?.granted || {}, id);
    if (kind === "skin" && purchasedSkins.has(id)) continue;
    add("grant." + kind + "." + id, groups[kind], name, Number(!!granted), n => {
      if (n === 1) rewards.grant(p, [{kind, id, amount: 1}], at);
      else if (key) p[key] = (p[key] || []).filter(item => item !== id);
      else if (p.appearance?.granted) {
        delete p.appearance.granted[id];
        Object.assign(p.appearance, appearance.selected(p, store.data.clans, at, store.unlockLeagueBackgrounds, store.unlockLeagueFrames));
      }
      if (kind === "skin" && p.skinId === id && !identity.skinAllowed(id, accounts.benefits(p, at), appearance.skinSets(p), p.purchasedSkinCollections, p.grantedSkins))
        p.skinId = "moon-dragon";
      if (kind === "accessory" && !accessoryAccess.isOwned(p, id))
        p.outfit = accessoryAccess.outfit(p);
      rewards.validateProfile(p);
      appearance.validate(p);
    }, {max: 1, format: "grant"});
  }
}
module.exports = { fields };
