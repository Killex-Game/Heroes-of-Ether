/* Единое отображение значка и числового значения величия. */
"use strict";
(() => {
  // One source for the value symbol; it can be replaced without editing every screen.
  const SOURCE = "assets/menu/classic/128/achievements.webp?art=20261123-interface-art";
  // Long names precede their shorter forms so ordinary ether and the arena resource stay distinct.
  const resources = [
    ["natural", "Природный эфир", "assets/currencies/ether/arena-drop.webp", /природн(?:ый|ого|ому|ым|ом)\s+эфир(?:а|у|ом|е)?/iu],
    ["treePresent", "Новогодний подарок", "assets/events/winter-bustle/tree-present.webp?art=20261205-pastel", /новогодн(?:ий|его|ему|ие|их|им|ими|ем)\s+(?:подарок|подарков|подаркам|подарками|подарках|подарком|подарка|подарку|подарке|подарки)/iu],
    ["snowTokens", "Снежные жетоны", "assets/events/winter-bustle/snow-token.webp?art=20261205-snow-token", /снежн(?:ые|ых|ыми|ым|ый|ого|ому|ом)\s+жетон(?:ами|ов|ам|ах|ом|а|у|е|ы)?/iu],
    ["manyaTokens", "Жетоны Мани", "assets/events/black-friday/token-v2.webp?art=20261123-interface-art", /жетон(?:ами|ов|ам|ах|ом|а|у|е|ы)?\s+Мани/iu],
    ["gems", "Драгоценные камни", "assets/events/joker/ruby.webp", /драгоценн(?:ые|ых|ыми|ым|ый|ого|ому|ом)\s+(?:камень|камн(?:ей|ями|ям|ях|ем|ю|я|е|и))/iu],
    ["tickets", "Билеты рулетки", "assets/roulette/ticket-v2.webp?art=20261123-interface-art", /билет(?:ами|ов|ам|ах|ом|а|у|е|ы)?\s+(?:рулетки|в рулетку|на рулетку)/iu],
    ["coins", "Монеты", "assets/currencies/coins/icon-64.webp", /(?:монетк(?:ами|ам|ах|ой|и|а|у|е)|монеток|монет(?:ами|ам|ах|ой|ою|а|ы|у|е)?)/iu],
    ["crystals", "Кристаллы", "assets/currencies/crystals/icon-64.webp", /кристалл(?:ами|ам|ах|ов|ом|а|у|ы|е)?/iu],
    ["bucks", "Эфир", "assets/currencies/ether/icon-64.webp", /(?:личн(?:ый|ого|ому|ым|ом)\s+)?эфир(?:ом|а|у|е)?/iu],
    ["greatness", "Величие", SOURCE, /величи(?:ем|[еяюи])/iu],
    ["nuts", "Орех", "assets/boosters/nut/icon.webp", /орех(?:ами|ам|ах|ов|ом|а|у|е|и)?/iu],
    ["snowballs", "Снежок", "assets/events/winter-bustle/snowball.webp?art=20261203-rims", /(?:снежок|снежк(?:ами|ам|ах|ов|ом|а|у|е|и))/iu],
    ["cake", "Торт", "assets/boosters/cake/icons/64.webp", /торт(?:ами|ам|ах|ов|ом|а|у|е|ы)?/iu],
    ["freeze", "Заморозка", "assets/boosters/freeze/icon.png", /заморозк(?:а|и|у|е|ой)/iu],
    ["iceShield", "Ледяной щит", "assets/boosters/ice_shield/icon.webp", /ледян(?:ой|ого|ому|ым|ом)\s+щит(?:ом|а|у|е)?/iu],
    ["mitten", "Варежка", "assets/events/winter-bustle/mitten.webp?art=20261203-rims", /варежк(?:а|и|у|е|ой)/iu],
  ];
  const words = new RegExp("(?<![\\p{L}\\p{N}_])(?:" +
    resources.map(([, , , word]) => "(" + word.source + ")").join("|") +
    ")(?![\\p{L}\\p{N}_])", "giu");
  function appendResources(node, value) {
    const source = String(value);
    let at = 0;
    for (const match of source.matchAll(words)) {
      if (/геро(?:и|ев|ям|ями|ях)\s+$/iu.test(source.slice(0, match.index)) && /^эфира$/iu.test(match[0])) continue;
      const [id, label, url] = resources[match.slice(1).findIndex(group => group !== undefined)];
      const img = document.createElement("img");
      img.src = url;
      img.alt = match[0];
      img.title = label;
      img.className = "game-resource-icon" + (id === "greatness" ? " greatness-icon" : "");
      img.dataset.resource = id;
      img.width = img.height = 18;
      node.append(source.slice(at, match.index), img);
      at = match.index + match[0].length;
    }
    node.append(source.slice(at));
  }
  function render(node, value) {
    const fragment = document.createDocumentFragment();
    appendResources(fragment, value);
    node.replaceChildren(fragment);
    return node;
  }
  window.KillexResourceText = {render, append:appendResources};
  function icon(size = 20, label = "") {
    const image = document.createElement("img");
    image.className = "greatness-icon";
    image.src = SOURCE;
    image.alt = label;
    image.width = image.height = size;
    image.title = "Величие";
    return image;
  }
  function value(text) {
    const node = document.createElement("span");
    node.className = "greatness-value";
    node.append(document.createTextNode(String(text)), icon(20, "величия"));
    return node;
  }
  function text(value) {
    const fragment = document.createDocumentFragment();
    appendResources(fragment, value);
    return fragment;
  }
  function label(node) {
    node.replaceChildren(text(node.textContent));
    return node;
  }
  window.KillexGreatnessUI = { SOURCE, icon, value, text, label };
})();
