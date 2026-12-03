"use strict";
(() => {
  const rules = window.KillexWinterBustle;
  const number = (n) => (n || 0).toLocaleString("ru-RU");
  const stageNames = [
    "Заснеженная ёлка",
    "Первые шары",
    "Нарядные ветви",
    "Гирлянда",
    "Золотая звезда",
  ];
  const costs = {
    natural: "природного эфира",
    boosters: "очков бустеров и зелий",
    coins: "монет",
    snowTokens: "снежных жетонов",
    greatness: "величия",
  };
  const sources = {
    natural: "Эфир берётся из генератора.",
    boosters: "1 бустер - 1 очко. 1 зелье - 10 очков.",
    coins: "Во время события подарок также выдают по одному при открытии сундука.",
    snowTokens: "Жетоны можно получить в бою со Злой белкой.",
  };
  const bulbs = [
    [433, 454],
    [493, 465],
    [403, 559],
    [465, 597],
    [549, 633],
    [618, 666],
    [677, 700],
    [718, 730],
    [342, 822],
    [575, 825],
    [677, 819],
    [287, 837],
    [301, 858],
    [340, 885],
    [417, 929],
    [513, 949],
    [515, 968],
    [649, 1009],
    [722, 1029],
    [802, 1003],
    [820, 974],
    [341, 1120],
    [180, 1241],
    [265, 1246],
    [335, 1280],
    [405, 1314],
    [501, 1340],
    [641, 1352],
    [701, 1340],
    [786, 1328],
  ];
  const node = (tag, cls, copy) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (copy !== undefined) n.textContent = copy;
    return n;
  };
  const image = (url, alt = "") => {
    const n = new Image();
    n.src = url;
    n.alt = alt;
    return n;
  };
  const button = (caption, fn, cls) => {
    const b = node("button", cls, caption);
    b.type = "button";
    b.onclick = fn;
    return b;
  };
  const price = (recipe) => recipe.amount + " " + costs[recipe.cost];
  function dialog(id, title) {
    const d = node("dialog", "winter-sheet"),
      head = node("header"),
      heading = node("h2", "", title);
    d.id = id;
    heading.id = id + "Title";
    d.setAttribute("aria-labelledby", heading.id);
    const close = button("×", () => d.close(), "winter-close");
    close.setAttribute("aria-label", "Закрыть");
    head.append(heading, close);
    const body = node("div", "winter-sheet-body");
    d.append(head, body);
    document.body.append(d);
    return { root: d, body };
  }
  function treeLights(holder, stage) {
    holder.replaceChildren();
    if (stage < 4) return;
    function light(x, y, index, star) {
      const span = node("i", star ? "star" : "");
      span.style.left = (x / 1024) * 100 + "%";
      span.style.top = (y / 1536) * 100 + "%";
      span.style.animationDelay = -0.3 * index + "s";
      holder.append(span);
    }
    bulbs.forEach(([x, y], i) => light(x, y, i, false));
    if (stage === 5) light(512, 181, 1, true);
  }
  window.KillexWinterWorkshop = function mount(command, message) {
    const $ = (id) => document.getElementById(id),
      lobby = $("lobby"),
      originalBoard = lobby.querySelector(".event-board");
    const kit = originalBoard.querySelector(".event-loadout"),
      header = lobby.querySelector("header");
    document.body.dataset.winter = "true";
    window.KillexWinterDecor.setActive(true);
    document.title = "Зимняя суета | Герои Эфира";
    originalBoard.hidden = true;
    lobby.querySelector(".event-title").hidden = true;
    header.querySelector(".ruby").src = rules.asset("snow-token");
    header.querySelector(".ruby").alt = "Снежные жетоны";
    header.querySelector("a").textContent = "‹ В обычное лобби";
    const heading = node("h1", "", "Зимняя суета");
    header.querySelector("a").after(heading);
    const scene = node("div", "winter-room");
    scene.innerHTML =
      '<section class="winter-craft winter-card" aria-labelledby="winterShopTitle"><h2 id="winterShopTitle">Мастерская</h2><div class="winter-card-body"><p class="winter-balance">Природный эфир <strong id="winterNatural"></strong></p><h3>Ёлочные игрушки</h3><div class="winter-recipes" role="group" aria-label="Выбор игрушки"></div><p id="winterCost"></p><p id="winterHint"></p><button id="winterCraft" class="winter-primary" type="button"></button><span id="winterStatus" role="status"></span></div></section><section class="winter-tree" aria-labelledby="winterTreeTitle"><div class="winter-tree-picture"><img id="winterFir" alt=""><div class="winter-lights" aria-hidden="true"></div></div><h2 id="winterTreeTitle">Новогодняя ёлка</h2><span id="winterPhase"></span><button id="winterUpgrade" class="winter-primary" type="button">Улучшить ёлку</button><button id="winterStages" class="winter-link" type="button">Все стадии</button></section><section class="winter-boss winter-card" aria-labelledby="winterBossTitle"><h2 id="winterBossTitle">Злая белка</h2><div class="winter-card-body"><img id="winterBossArt" alt=""><div class="winter-kit"></div><button type="button" id="winterMitten"><img alt=""><span></span></button></div></section>';
    lobby.append(scene);
    scene.querySelector(".winter-kit").append(kit);
    $("winterBossArt").src = rules.asset("boss-ready");
    $("winterMitten").firstElementChild.src = rules.asset("mitten");
    $("field").setAttribute("aria-label", "Арена Злой белки");
    $("bossDirection").setAttribute("aria-label", "Направление к Злой белке");
    $("bossDirection").querySelector("img").src = rules.asset("boss-ready");
    $("omen").querySelector("img").src = rules.asset("boss-ready");
    $("omen").querySelector("img").alt = "";
    $("omen").querySelector("b").textContent = "Атака Злой белки";
    $("fieldGems").setAttribute("aria-label", "Снежные жетоны за бой");
    const stages = dialog("winterStagesDialog", "Стадии убранства"),
      upgrade = dialog("winterUpgradeDialog", "Улучшить ёлку");
    const reward = dialog("winterRewardDialog", "Ёлка украшена!"),
      ingredients = dialog("winterIngredients", "Материалы для снеговика");
    const compact = matchMedia("(max-width:575px)");
    const craftPane = scene.querySelector(".winter-craft"),
      bossPane = scene.querySelector(".winter-boss");
    const craftBody = craftPane.querySelector(".winter-card-body"),
      bossBody = bossPane.querySelector(".winter-card-body");
    const craftSheet = dialog("winterCraftSheet", "Мастерская"),
      bossSheet = dialog("winterBossSheet", "Злая белка");
    function portal(pane, title, picture, sheet, caption) {
      const open = button("", () => sheet.root.showModal(), "winter-portal");
      open.setAttribute("aria-haspopup", "dialog");
      open.setAttribute("aria-controls", sheet.root.id);
      open.append(image(picture), node("strong", "", title), node("span", "", caption));
      pane.append(open);
      return open;
    }
    const craftPortal = portal(
      craftPane,
      "Мастерская",
      rules.asset("toy-3"),
      craftSheet,
      "Создать игрушку",
    );
    const bossPortal = portal(
      bossPane,
      "Злая белка",
      rules.asset("boss-ready"),
      bossSheet,
      "К бою",
    );
    function arrange() {
      if (compact.matches) {
        craftSheet.body.append(craftBody);
        bossSheet.body.append(bossBody);
      } else {
        for (const modal of [craftSheet, bossSheet]) if (modal.root.open) modal.root.close();
        craftPane.append(craftBody);
        bossPane.append(bossBody);
      }
      craftPortal.hidden = bossPortal.hidden = !compact.matches;
    }
    compact.addEventListener("change", arrange);
    arrange();
    let state,
      selected = rules.recipes[0],
      displayed = 0,
      pending = false;
    const selection = new Map(),
      recipeButtons = new Map();
    const points = () =>
      Array.from(selection).reduce(
        (sum, [id, count]) =>
          sum + count * (state.inventory.find((row) => row.id === id)?.potion ? 10 : 1),
        0,
      );
    for (const recipe of rules.recipes) {
      const b = button("", () => {
        selected = recipe;
        updateWorkshop();
      });
      b.dataset.toy = recipe.id;
      b.dataset.boosterHintName = recipe.name;
      b.dataset.boosterHint = [price(recipe) + ".", sources[recipe.cost]].filter(Boolean).join(" ");
      b.title = b.dataset.boosterHint;
      b.append(image(recipe.image), node("span", "", recipe.name), node("small"));
      craftBody.querySelector(".winter-recipes").append(b);
      recipeButtons.set(recipe.id, b);
    }
    function stageGallery() {
      stages.body.replaceChildren();
      const grid = node("div", "winter-stage-grid");
      for (const stage of rules.stages) {
        const fig = node("figure");
        fig.append(
          image(stage.image),
          node("figcaption", "", stage.stage + ". " + stageNames[stage.stage - 1]),
        );
        if (stage.stage === state.stage) fig.append(node("small", "", "Текущая стадия"));
        grid.append(fig);
      }
      stages.body.append(grid);
      stages.root.showModal();
    }
    function updateWorkshop() {
      const stock = state.toys || {},
        stage = state.stage || 1;
      $("winterNatural").textContent = number(state.natural);
      for (const r of rules.recipes) {
        const qty = stock[r.id] || 0,
          b = recipeButtons.get(r.id);
        b.setAttribute("aria-pressed", String(r === selected));
        b.lastChild.textContent = "×" + number(qty);
        b.setAttribute("aria-label", r.name + ", в запасе " + qty);
      }
      $("winterCost").textContent = selected.name + " - " + price(selected);
      const balance =
        selected.cost === "boosters"
          ? (state.inventory || []).reduce((n, r) => n + r.count * (r.potion ? 10 : 1), 0)
          : selected.cost === "greatness"
            ? Math.max(0, state.greatness - state.greatnessFloor)
            : state[selected.cost] || 0;
      $("winterHint").textContent = selected.cost === "greatness"
        ? "Доступно " + number(balance) + " величия." : sources[selected.cost];
      const craft = $("winterCraft");
      craft.textContent = selected.cost === "boosters" ? "Выбрать материалы" : "Создать игрушку";
      craft.disabled = pending || !state.active || balance < selected.amount;
      const locked = !state.active || pending;
      $("winterUpgrade").hidden = stage === 5;
      $("winterUpgrade").disabled = locked;
      $("winterPhase").textContent = "Стадия " + stage + " из 5 - " + stageNames[stage - 1];
      if (displayed !== stage) {
        displayed = stage;
        $("winterFir").src = rules.stages[stage - 1].image;
        $("winterFir").alt = stageNames[stage - 1];
        treeLights(scene.querySelector(".winter-lights"), stage);
      }
      const ms = Math.max(0, (state.mittenUntil || 0) - state.now);
      const mitten = $("winterMitten");
      mitten.disabled = pending || !state.active || ms > 0;
      mitten.lastChild.textContent = ms
        ? "Варежка ×3 - " + Math.ceil(ms / 60000) + " мин"
        : "Варежка ×3 - " + rules.mittenCost + " Эфира";
    }
    async function run(action, args) {
      if (pending) return;
      pending = true;
      updateWorkshop();
      try {
        return await command(action, args);
      } finally {
        pending = false;
        updateWorkshop();
      }
    }
    async function craft() {
      const toy = selected;
      const rows =
        toy.cost === "boosters" ? Array.from(selection, ([id, count]) => ({ id, count })) : [];
      const success = await run("craft", { toy: toy.id, selection: rows });
      if (success) {
        if (ingredients.root.open) ingredients.root.close();
        $("winterStatus").textContent =
          "Создано: " + toy.name + ". В запасе " + number(success.toys[toy.id]) + ".";
      }
    }
    function materials() {
      selection.clear();
      ingredients.body.replaceChildren(
        node("p", "", "Набери 100 очков. Бустер даёт 1 очко, зелье - 10."),
      );
      const list = node("div", "winter-materials"),
        total = node("output"),
        confirm = button("Создать снеговика", craft, "winter-primary");
      list.tabIndex = 0;
      list.setAttribute("role", "region");
      list.setAttribute("aria-label", "Бустеры и зелья");
      const footer = node("footer", "winter-material-footer");
      total.setAttribute("aria-label", "Выбрано очков");
      footer.append(total, confirm);
      const controls = [];
      function update() {
        const sum = points();
        total.textContent = sum + " / 100";
        confirm.disabled = sum !== 100 || pending;
        for (const [r, minus, n, plus] of controls) {
          const qty = selection.get(r.id) || 0;
          minus.disabled = qty === 0;
          n.textContent = String(qty);
          plus.disabled = qty + r.step > r.count || sum + r.step * (r.potion ? 10 : 1) > 100;
        }
      }
      for (const row of state.inventory) {
        const line = node("div", "winter-material");
        const change = (delta) => {
          const n = (selection.get(row.id) || 0) + delta;
          if (n) selection.set(row.id, n);
          else selection.delete(row.id);
          update();
        };
        const minus = button("−", () => change(-row.step)),
          plus = button("+", () => change(row.step)),
          count = node("output");
        minus.setAttribute("aria-label", "Убрать " + row.name);
        plus.setAttribute("aria-label", "Добавить " + row.name);
        line.append(
          image(row.icon),
          node("span", "", row.name + " ×" + number(row.count)),
          minus,
          count,
          plus,
        );
        controls.push([row, minus, count, plus]);
        list.append(line);
      }
      ingredients.body.append(list, footer);
      update();
      ingredients.root.showModal();
    }
    $("winterCraft").onclick = () => (selected.cost === "boosters" ? materials() : craft());
    $("winterStages").onclick = stageGallery;
    $("winterUpgrade").onclick = () => {
      const next = rules.stages[state.stage];
      if (!next) return;
      upgrade.body.replaceChildren(node("p", "", "Для стадии " + next.stage + " нужны игрушки"));
      const list = node("ul", "winter-required");
      for (const [id, cost] of Object.entries(next.requires)) {
        const toy = rules.recipes.find((r) => r.id === id),
          n = state.toys[id] || 0,
          li = node("li");
        li.append(
          image(toy.image),
          node("span", "", toy.name),
          node("strong", "", n + " / " + cost),
        );
        li.dataset.enough = String(n >= cost);
        list.append(li);
      }
      const b = button(
        "Улучшить ёлку",
        async () => {
          b.disabled = true;
          const result = await run("upgrade", { stage: next.stage });
          if (!result) {
            b.disabled = false;
            return;
          }
          upgrade.root.close();
          reward.body.replaceChildren();
          const prizes = node("div", "winter-prizes");
          const chests = node("figure");
          chests.append(
            image(rules.asset("winter-chest")),
            node("figcaption", "", "Зимний сундук ×3"),
          );
          const picture = node("figure");
          picture.append(image(next.albumImage), node("figcaption", "", "Картина для Альбома"));
          prizes.append(chests, picture);
          reward.body.append(
            node("p", "", "Стадия " + next.stage + " - " + stageNames[next.stage - 1]),
            prizes,
            node("p", "", "Сундуки отправлены в Сокровищницу. Картина сохранена в Альбоме."),
            button("Готово", () => reward.root.close(), "winter-primary"),
          );
          reward.root.showModal();
        },
        "winter-primary",
      );
      b.disabled = Object.entries(next.requires).some(([id, n]) => (state.toys[id] || 0) < n);
      upgrade.body.append(list, b);
      upgrade.root.showModal();
    };
    $("winterMitten").onclick = () => {
      if (parent.JokerTransition?.offerEtherTopUp(window, state.ether, rules.mittenCost)) return;
      message(
        "Зимняя варежка",
        "На 1 час утраивает снежные жетоны, орехи и снежки за бой. Купить за " +
          rules.mittenCost +
          " Эфира?",
        [
          ["Отмена", null],
          ["Купить", () => run("mitten", {})],
        ],
      );
    };
    return {
      battle() {
        for (const d of [bossSheet, craftSheet, stages, upgrade, reward, ingredients])
          if (d.root.open) d.root.close();
      },
      render(s) {
        state = s;
        $("wallet").textContent = number(s.snowTokens);
        updateWorkshop();
      },
    };
  };
})();
