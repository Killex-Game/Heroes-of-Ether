/* Эмоции арены: только временное отображение, без игровых эффектов. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KillexEmotes = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";
  const DURATION_MS = 3000, COOLDOWN_MS = 5000, BATCH_PROTOCOL = "arena-emotes-batch-v1";
  const items = Object.freeze([
    [1, "drakosha", "Сердитый Дракоша"], [6, "leva", "Дурачащийся Лёва"],
    [2, "zaya", "Смеющаяся Зая"], [4, "leva", "Плачущий Лёва"],
    [5, "manya", "Влюблённая Маня"], [7, "drakosha", "Крутой Дракоша"],
    [3, "manya", "Голодная Маня"], [8, "manya", "Мир"],
    [9, "manya", "Маня извиняется"],
  ].map(([asset, pet, name], i) => Object.freeze({ id: i + 1, pet, name,
    image: `assets/chat/emotes/basic-v1/${asset}.webp`,
    premiumImage: `assets/chat/emotes/pets-v1/${asset}.webp${[1, 2, 4, 6, 7].includes(asset) ? "?art=20261124-lobby-pets" : ""}` })));
  const valid = id => Number.isInteger(id) && id >= 1 && id <= items.length;
  function key(event) {
    if (!event || event.defaultPrevented || event.repeat || event.isComposing ||
        event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return null;
    const match = /^(?:Digit|Numpad)([1-9])$/.exec(event.code || "");
    if (!match || (event.code.startsWith("Numpad") && event.key !== match[1])) return null;
    return Number(match[1]);
  }
  return { items, valid, key, DURATION_MS, COOLDOWN_MS, BATCH_PROTOCOL };
});
