"use strict";
// Each event supplies its own life counters; the result dialog consumes one common format.
const alchemy = require("../../../public/shared/alchemy-rules");
const winterGift = require("../../../public/shared/winter-bustle").recipes.find(toy => toy.id === "gift");
const sources = [
  (p, lifeId) => {
    const session = p.progress?.session;
    if (session?.id !== lifeId || !session.winterGifts) return [];
    return Object.entries(session.winterGifts).map(([runId, count]) => ({
      runId, eventId: "winter-bustle", itemId: winterGift.id, name: winterGift.name, image: winterGift.image, count,
    }));
  },
  (p, lifeId) =>
    Object.entries(p.easter?.runs || {})
      .filter(([, s]) => s.life?.id === lifeId)
      .flatMap(([runId, s]) =>
        require("../../../public/shared/easter-rules").eggs.map((egg, i) => ({
          runId,
          eventId: "easter-hunt",
          itemId: egg.id,
          name: egg.name,
          image: egg.image,
          count: s.life.eggs[i],
        })),
      ),
  (p, lifeId) => {
    const session = p.progress?.session;
    if (session?.id !== lifeId || !session.alchemyRun) return [];
    const runs = [...(session.alchemyPreviousRuns || []), [session.alchemyRun, session.alchemyIngredients]];
    return alchemy.ingredients.flatMap(({ id, name, image }) =>
      runs.filter(([, counts]) => counts[id] > 0).map(([runId, counts]) => ({
        runId, eventId: alchemy.manifest.id, itemId: id, name, image, count: counts[id],
      })),
    );
  },
];
const forLife = (p, lifeId) => sources.flatMap((source) => source(p, lifeId));
function validate(items) {
  if (items === undefined) return;
  if (
    !Array.isArray(items) ||
    items.some(
      (item) =>
        !item ||
        ![item.runId, item.eventId, item.itemId, item.name, item.image].every(
          (s) => typeof s === "string" && s.length > 0 && s.length < 300,
        ) ||
        !item.image.startsWith("assets/") ||
        !Number.isSafeInteger(item.count) ||
        item.count < 0,
    )
  )
    throw Error("Повреждены итоги сбора событийных предметов.");
}
module.exports = { forLife, validate };
