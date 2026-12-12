"use strict";
(() => {
  const rules = window.KillexWinterBustle;
  const numbers = new Intl.NumberFormat("ru-RU");
  const number = (n) => numbers.format(n || 0);
  function setText(element, value) {
    if (element.textContent !== value) element.textContent = value;
  }
  const resourceLabels = new WeakMap();
  function setResourceLabel(element, value) {
    if (resourceLabels.get(element) !== value) {
      window.KillexResourceText.render(element, value);
      resourceLabels.set(element, value);
    }
  }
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
    crystals: "кристаллов",
    snowTokens: "снежных жетонов",
    greatness: "величия",
  };
  const sources = {
    boosters: "1 бустер - 1 очко. 1 зелье - 10 очков.",
    coins: "Можно найти на обычной арене или получить при открытии сундука.",
    snowTokens: "Снежные жетоны можно получить в бою со Злой белкой.",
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
  const price = (recipe, currency = recipe.cost) => recipe.amount + " " + costs[currency];
  function dialog(id, title) {
    const d = node("dialog", "winter-sheet"),
      head = node("header"),
      heading = node("h2", "", title);
    d.id = id;
    heading.id = id + "Title";
    d.setAttribute("aria-labelledby", heading.id);
    const close = button("×", () => d.close(), "winter-close chest-modal-close");
    close.setAttribute("aria-label", "Закрыть");
    head.append(heading, close);
    const body = node("div", "winter-sheet-body");
    d.append(head, body);
    document.body.append(d);
    return { root: d, body };
  }
  function stagePrizes(stage) {
    const grid = node("div","winter-prizes"), standings = window.KillexEventStandings;
    function add(icon, name, hint, amount) {
      const tile = button("", event => window.KillexBoosterTooltip?.show(event.currentTarget),"winter-prize-icon");
      tile.setAttribute("aria-label",name);
      tile.dataset.boosterHintName = name;
      tile.dataset.boosterHint = hint;
      tile.dataset.tooltipScrollable = "true";
      tile.append(image(icon));
      if (amount) tile.append(amount);
      grid.append(tile);
      return tile;
    }
    add(rules.asset("winter-chest"),"Зимний сундук","За улучшение ёлки ты получаешь три зимних сундука.",node("small","","×3"));
    add(stage.albumImage,"Картина для Альбома","Картина с этой стадией ёлки добавится в твой Альбом.");
    if (stage.stage === rules.stages.length) {
      const {regalia,accessories,gift} = rules.finale;
      add(regalia.image,regalia.name,"Регалия за полностью украшенную ёлку.");
      const catalog = window.KillexAccessories;
      for (const id of accessories) {
        const item = catalog.item(id);
        const abilities = catalog.abilityList(item);
        const details = [item.bonusLabel,item.editorDescription ?? item.description];
        if (abilities.length) details.push("За вход на арену по клавише E: " +
          abilities.map(a => "×" + a.count + "\u00a0" + a.name).join(", "));
        add(item.icon,item.name,["Навсегда в гардероб.",...details.filter(Boolean)].join(" ")).dataset.accessorySlot = item.slot;
      }
      add(gift.icon,gift.name,"После улучшения ёлки можно дарить «" + gift.name +
        "». Каждая отправка стоит " + gift.price + " кристаллов.",standings.value(gift.currency,gift.price));
      add(standings.icons.greatness[1],"Главная ёлка","За достижение «Главная ёлка» начисляется " +
        rules.stageAchievementGreatness + " величия.",node("small","","+" + number(rules.stageAchievementGreatness))).dataset.reward = "greatness";
    }
    return grid;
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
  function winterRanks(scene) {
    const aside = node("aside", "winter-rankings event-standings");
    aside.setAttribute("aria-label", "Суточные топы события");
    scene.append(aside);
    const time = new Intl.DateTimeFormat("ru-RU", {hour:"2-digit", minute:"2-digit"});
    const summary = node("div","event-rank-summary");
    const prizeRows = node("div","event-ranking-prizes"), prizeTitle = node("h2","","Награды за места");
    summary.append(prizeTitle,prizeRows); aside.append(summary);
    const card = node("section","winter-card"), tabs = node("div","winter-ranking-tabs");
    tabs.setAttribute("role","tablist"); tabs.setAttribute("aria-label","Суточные топы");
    card.append(tabs); aside.append(card);
    let active = 0, visible = true;
    // The server sends ten places at a time. Short screens show each block in two steps.
    const shortBoard = matchMedia("(max-height:519px), (max-width:539px) and (max-height:719px)");
    const boards = [["craft","Топ мастеров","Создано игрушек"],["arena","Топ арены","Получено жетонов"]].map(([id,title,metric], index) => {
      const body = node("div","winter-ranking-body");
      const tab = button(title, () => select(index));
      tab.id = "winter-tab-" + id; body.id = "winter-board-" + id;
      tab.setAttribute("role","tab"); tab.setAttribute("aria-controls",body.id);
      body.setAttribute("role","tabpanel"); body.setAttribute("aria-labelledby",tab.id);
      tab.addEventListener("keydown",event => {
        let target;
        if (event.key === "Home") target = 0;
        else if (event.key === "End") target = boards.length-1;
        else if (event.key === "ArrowRight" || event.key === "ArrowLeft") target = 1-index;
        else return;
        event.preventDefault(); select(target); boards[target].tab.focus();
      });
      const date = node("small"), list = node("ol","standings-table"), own = node("p","clan-my-rank");
      const pager = node("div","winter-ranking-pager"), label = node("span");
      let page = 1, pages = 1, total = 0, offset = 0, nextRead = 0, flight, last = "";
      const prev = button("‹", () => turn(-1)), next = button("›", () => turn(1));
      prev.setAttribute("aria-label","Предыдущая страница — " + title);
      next.setAttribute("aria-label","Следующая страница — " + title);
      list.setAttribute("aria-label",metric);
      pager.append(prev,label,next);
      setText(label,"1 / 1");
      prev.disabled = next.disabled = true;
      tab.tabIndex = index ? -1 : 0;
      tab.setAttribute("aria-selected",String(index === active));
      body.hidden = index !== active;
      tabs.append(tab);
      body.append(date,list,own,pager); card.append(body);

      function paginate() {
        const size = shortBoard.matches ? 5 : 10;
        if (offset >= list.children.length || size === 10) offset = 0;
        const current = 1 + ((page-1)*10 + offset) / size;
        const count = Math.max(1, Math.ceil(Math.min(total, pages*10) / size));
        body.style.setProperty("--rank-count", size);
        Array.from(list.children).forEach((row, i) => { row.hidden = i < offset || i >= offset + size; });
        setText(label, current + " / " + count);
        prev.disabled = Boolean(flight) || current <= 1;
        next.disabled = Boolean(flight) || current >= count;
      }
      shortBoard.addEventListener("change", paginate);
      paginate();
      function turn(direction) {
        if (shortBoard.matches && (direction > 0 ? !offset && list.children.length > 5 : offset)) {
          offset = direction > 0 ? 5 : 0;
          paginate();
        } else {
          void load(page + direction, direction < 0 && shortBoard.matches ? 5 : 0);
        }
      }
      async function load(wanted, start = offset) {
        if (flight || document.hidden || !visible || active !== index) return;
        flight = new AbortController();
        const signal = flight.signal;
        prev.disabled = next.disabled = true;
        try {
          const query = new URLSearchParams({scope:"winterTops",eventBoard:id,playerPage:String(wanted)});
          const res = await fetch("/api/clans?" + query, {headers:{"X-Killex-Event-View":JokerTransition.view},signal});
          if (!res.ok) throw Error();
          const {eventRanking:board,profile} = await res.json();
          if (!board || board.boardId !== id) throw Error();
          if (signal.aborted) return;
          const signature = JSON.stringify(board);
          if (last !== signature) {
            setText(date, "Итоги в " + time.format(board.endsAt));
            list.replaceChildren(...board.rows.map(row => window.KillexEventStandings.playerRow(row,{
              mine:profile?.id, avatar:parent.KillexPlayerProfile?.avatar, tag:"li",
            })));
            if (!board.rows.length) list.append(node("li","winter-rank-empty","Пока нет участников"));
            setText(own, board.mine ? "Твоё место: " + number(board.mine.rank) + ". " + metric + ": " + number(board.mine.score) : metric + ": 0");
            window.KillexEventStandings.placePrizes(prizeRows,board.prizes);
            page = board.page; pages = board.pages; total = board.total;
            last = signature;
          }
          offset = start;
          nextRead = performance.now() + 30000;
        } catch {
          if (!signal.aborted) {
            if (!last) setText(own,"Не удалось загрузить топ.");
            nextRead = performance.now() + 15000;
          }
        } finally { if (flight?.signal === signal) { flight = null; paginate(); } }
      }
      return {tab,body,refresh() { if (performance.now() >= nextRead) void load(page); },
        cancel() {
          flight?.abort(); flight = null;
          paginate();
        },
        stop() { this.cancel(); nextRead = 0; }};
    });
    function select(index) {
      if (active === index) return;
      const previous = boards[active], next = boards[index];
      previous.cancel(); previous.body.hidden = true; previous.tab.tabIndex = -1;
      previous.tab.setAttribute("aria-selected","false");
      active = index; next.body.hidden = false; next.tab.tabIndex = 0;
      next.tab.setAttribute("aria-selected","true"); next.refresh();
    }
    function stop() { visible = false; boards.forEach(board=>board.stop()); }
    window.addEventListener("pagehide", stop, {once:true});
    return {stop, refresh() { visible = true; boards[active].refresh(); }};
  }

  window.KillexWinterWorkshop = function mount(command, message, choosePurchasedChest) {
    const $ = (id) => document.getElementById(id),
      lobby = $("lobby"),
      originalBoard = lobby.querySelector(".event-board");
    const kit = originalBoard.querySelector(".event-loadout"),
      header = lobby.querySelector("header");
    document.body.dataset.winter = "true";
    window.KillexWinterDecor.setActive(true);
    originalBoard.hidden = true;
    lobby.querySelector(".event-title").hidden = true;
    header.querySelector(".ruby").src = rules.asset("snow-token");
    header.querySelector(".ruby").alt = "Снежные жетоны";
    header.querySelector("a").textContent = "‹ В обычное лобби";
    const heading = node("h1", "", "Новогодняя суета");
    header.querySelector("a").after(heading);
    const scene = node("div", "winter-room");
    scene.innerHTML =
      '<section class="winter-craft winter-card" aria-labelledby="winterShopTitle"><h2 id="winterShopTitle">Мастерская</h2><div class="winter-card-body"><p class="winter-balance"><strong id="winterNatural"></strong></p><h3>Ёлочные игрушки</h3><div class="winter-recipes" role="group" aria-label="Выбор игрушки"></div><p id="winterCost"></p><p id="winterHint"></p><button id="winterCraft" class="winter-primary" type="button"></button></div></section><section class="winter-tree" aria-labelledby="winterTreeTitle"><div class="winter-tree-picture"><img id="winterFir" alt=""><div class="winter-lights" aria-hidden="true"></div></div><h2 id="winterTreeTitle">Новогодняя ёлка</h2><span id="winterPhase"></span><button id="winterUpgrade" class="winter-primary" type="button">Улучшить ёлку</button></section><section class="winter-boss winter-card" aria-labelledby="winterBossTitle"><h2 id="winterBossTitle">Злая белка</h2><div class="winter-card-body"><img id="winterBossArt" alt=""><div class="winter-kit"></div><button type="button" id="winterMitten"><img alt=""><span></span></button></div></section>';
    lobby.append(scene);
    const left = node("div", "winter-left");
    scene.prepend(left);
    left.append(scene.querySelector(".winter-boss"), scene.querySelector(".winter-craft"));
    const rankings = winterRanks(scene);
    const giftRate = node("span","winter-gift-rate");
    const rateQuantity = node("strong");
    const presentLimit = rules.fullPresentLimit;
    const fullCount = node("strong");
    const limitBadge = button("", event => window.KillexBoosterTooltip.show(event.currentTarget), "winter-gift-limit");
    limitBadge.dataset.boosterHintName = "Подарки под ёлкой";
    limitBadge.dataset.boosterHint = "Первые " + presentLimit + " открытых подарков за событие дают обычные награды. Каждый следующий подарок даёт только 10 бустеров «Торт».";
    limitBadge.append(image(rules.asset("tree-present")), fullCount);
    giftRate.setAttribute("role","img");
    giftRate.append("10 игрушек → ",rateQuantity,image(rules.asset("tree-present")));
    const giftBadges = node("div","winter-gift-badges");
    const wallet = $("wallet").parentElement;
    wallet.classList.add("winter-token-wallet");
    giftBadges.append(limitBadge,giftRate,wallet);
    scene.prepend(giftBadges);
    const pile = node("div","winter-gift-pile");
    pile.setAttribute("aria-hidden","true");
    scene.querySelector(".winter-tree-picture").append(pile);
    function showPile(earned) {
      const tier = earned >= 100 ? 4 : earned >= 50 ? 3 : earned >= 5 ? 2 : earned >= 1 ? 1 : 0;
      if (pile.dataset.tier !== String(tier)) pile.dataset.tier = String(tier);
    }
    const present = button("", () => showPresent(), "winter-present-button");
    present.setAttribute("aria-haspopup","dialog");
    present.append(image(rules.asset("tree-present")),node("span"));
    const actions = node("div","winter-tree-actions");
    const exchangeToys = button("", () => showTrade(), "winter-exchange-button");
    exchangeToys.id = "winterExchangeToys";
    exchangeToys.hidden = true;
    exchangeToys.append(image("assets/currencies/ether/icon-128.webp"), "Обмен игрушек");
    exchangeToys.setAttribute("aria-haspopup","dialog");
    actions.append($("winterUpgrade"), exchangeToys, present);
    scene.querySelector(".winter-tree").append(actions);
    const finalPrizes = node("section","winter-finale-strip");
    finalPrizes.setAttribute("aria-labelledby","winterFinalTitle");
    const finalTitle = node("h2","","Призы за украшенную ёлочку");
    finalTitle.id = "winterFinalTitle";
    finalPrizes.append(finalTitle,stagePrizes(rules.stages.at(-1)));
    left.prepend(finalPrizes);
    let accessoryRevision = window.KillexAccessories.revision;
    const presentSheet = dialog("winterPresentDialog","Новогодний подарок");
    let refreshPresent;
    presentSheet.root.addEventListener("close", () => { if (!presentSheet.root.open) refreshPresent = null; });
    scene.querySelector(".winter-kit").append(kit);
    const bossActions = node("div","winter-boss-actions");
    kit.insertBefore(bossActions,$("queue"));
    bossActions.append($("play"),$("winterMitten"));
    $("winterBossArt").src = rules.asset("boss-ready");
    const mitten = $("winterMitten");
    const mittenEffect = "На 1 час утраивает снежные жетоны за бой со Злой белкой. За победу также утраивает орехи, снежки и новогодние подарки.";
    mitten.firstElementChild.src = rules.asset("mitten");
    mitten.firstElementChild.alt = "Варежка";
    mitten.dataset.boosterHintName = "Зимняя варежка";
    mitten.dataset.boosterHint = mittenEffect;
    $("field").setAttribute("aria-label", "Арена Злой белки");
    $("bossDirection").setAttribute("aria-label", "Направление к Злой белке");
    $("bossDirection").querySelector("img").src = rules.asset("boss-ready");
    $("omen").querySelector("img").src = rules.asset("boss-ready");
    $("omen").querySelector("img").alt = "";
    $("omen").querySelector("b").textContent = "Атака Злой белки";
    $("fieldGems").setAttribute("aria-label", "Снежные жетоны за бой");
    const upgrade = dialog("winterUpgradeDialog", "Улучшить ёлку");
    const reward = dialog("winterRewardDialog", "Ёлка украшена!"),
      ingredients = dialog("winterIngredients", "Материалы для снеговика");
    const trade = dialog("winterTrade", "Обмен игрушек");
    let refreshTrade;
    trade.root.addEventListener("close", () => { if (!trade.root.open) refreshTrade = null; });
    const compact = matchMedia("(max-width:759px), (max-height:719px), (max-width:950px) and (max-height:929px)");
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
      pending = false, chestError = "";
    const cane = rules.recipes.find(recipe => recipe.id === "cane");
    const paymentActions = node("div", "winter-payment");
    paymentActions.setAttribute("role", "group");
    paymentActions.setAttribute("aria-label", "Создать леденец");
    const caneButtons = new Map();
    for (const currency of cane.currencies) {
      const cost = price(cane, currency);
      const buy = button("", () => {
        if (buy.getAttribute("aria-disabled") !== "true" && selected === cane) return craft([], currency);
      }, "winter-primary");
      const caption = "Создать за " + cost;
      window.KillexResourceText.append(buy, caption);
      buy.setAttribute("aria-label", caption);
      buy.dataset.tooltipScrollable = "true";
      buy.dataset.boosterHintName = cane.name;
      buy.dataset.boosterHint = [cost, sources[currency]].filter(Boolean).join(" ");
      paymentActions.append(buy);
      caneButtons.set(currency, buy);
    }
    $("winterCraft").after(paymentActions);
    const recipeButtons = new Map();
    const recipeGrid = craftBody.querySelector(".winter-recipes");
    for (const recipe of rules.recipes) {
      const b = button("", () => {
        chestError = "";
        selected = recipe;
        updateWorkshop();
      });
      b.dataset.toy = recipe.id;
      b.dataset.boosterHintName = recipe.name;
      const prices = recipe.currencies?.map(currency => price(recipe,currency)).join(" или ") || price(recipe);
      b.dataset.boosterHint = [prices, sources[recipe.cost]].filter(Boolean).join(" ");
      b.title = b.dataset.boosterHint;
      b.append(image(recipe.image), node("span", "", recipe.name), node("small"));
      recipeGrid.append(b);
      recipeButtons.set(recipe.id, b);
    }
    let purchaseBaseline;
    const buyChest = button("", () => {
      if (!state?.active || pending) return;
      if (state.snowTokens < rules.winterChestPrice) {
        window.KillexBoosterTooltip?.show(buyChest);
        return;
      }
      chestError = "";
      const runId = state.runId;
      message("Купить зимний сундук?", "Цена: " + rules.winterChestPrice + " снежных жетонов", [
        ["Отмена", null],
        ["Купить", async () => {
          if (pending || !state?.active || state.runId !== runId) return;
          // Keep the same baseline if the purchase must be retried after a lost response.
          purchaseBaseline ||= new Set(state.chests.map(chest => chest.id));
          const result = await run("buyWinterChest", {}, text => { chestError = text; });
          if (!result || !purchaseBaseline || state.runId !== runId) return;
          const added = result.chests.filter(chest => chest.runId === runId && !chest.stage && !purchaseBaseline.has(chest.id));
          purchaseBaseline = null;
          if (added.length === 1) await choosePurchasedChest(added[0]);
          else message("Зимний сундук","Купленные сундуки доступны в Сокровищнице.");
        }],
      ]);
    }, "winter-buy-chest");
    buyChest.id = "winterBuyChest";
    buyChest.setAttribute("aria-haspopup","dialog");
    buyChest.dataset.boosterHintName = "Зимний сундук";
    buyChest.dataset.tooltipScrollable = "true";
    buyChest.setAttribute("aria-label", "Зимний сундук за " + rules.winterChestPrice + " снежных жетонов");
    const chestPrice = node("small", "", String(rules.winterChestPrice));
    chestPrice.append(image(rules.asset("snow-token"), "снежных жетонов"));
    buyChest.append(image(rules.asset("winter-chest")), node("span", "", "Зимний сундук"), chestPrice);
    recipeGrid.append(buyChest);
    function updateWorkshop() {
      const stock = state.toys || {},
        stage = state.stage || 1;
      setResourceLabel($("winterNatural"), number(state.natural) + " природного эфира");
      for (const r of rules.recipes) {
        const qty = stock[r.id] || 0,
          b = recipeButtons.get(r.id);
        const pressed = String(r === selected);
        if (b.getAttribute("aria-pressed") !== pressed) b.setAttribute("aria-pressed", pressed);
        const label = r.name + ", в запасе " + qty;
        if (b.getAttribute("aria-label") !== label) {
          b.setAttribute("aria-label", label);
          setText(b.lastChild, "×" + number(qty));
        }
      }
      const craftingCane = selected === cane;
      setResourceLabel($("winterCost"), craftingCane ? selected.name : selected.name + " - " + price(selected));
      paymentActions.hidden = !craftingCane;
      const balance =
        selected.cost === "boosters"
          ? (state.inventory || []).reduce((n, r) => n + (r.count - r.count % r.step) * (r.potion ? 10 : 1), 0)
          : selected.cost === "greatness"
            ? Math.max(0, state.greatness - state.greatnessFloor)
            : state[selected.cost] || 0;
      const hint = $("winterHint");
      const hintRole = chestError ? "alert" : "note";
      if (hint.getAttribute("role") !== hintRole) hint.setAttribute("role", hintRole);
      setResourceLabel(hint, chestError || (selected.cost === "greatness"
        ? "Доступно " + number(balance) + " величия" : sources[selected.cost] || ""));
      const craft = $("winterCraft");
      setText(craft, selected.cost === "boosters" ? "Выбрать материалы" : "Создать игрушку");
      craft.hidden = craftingCane;
      const locked = !state.active || pending;
      if (craftingCane) {
        for (const [currency, buy] of caneButtons) {
          const unavailable = String(locked || (state[currency] || 0) < cane.amount);
          if (buy.getAttribute("aria-disabled") !== unavailable) buy.setAttribute("aria-disabled", unavailable);
        }
      }
      if (buyChest.hidden !== !state.active) buyChest.hidden = !state.active;
      if (buyChest.disabled !== locked) buyChest.disabled = locked;
      const canAffordChest = state.snowTokens >= rules.winterChestPrice;
      const chestDisabled = String(locked || !canAffordChest);
      if (buyChest.getAttribute("aria-disabled") !== chestDisabled) buyChest.setAttribute("aria-disabled", chestDisabled);
      const chestHint = (canAffordChest ? "" : "Нужно ") + rules.winterChestPrice + " снежных жетонов";
      if (buyChest.dataset.boosterHint !== chestHint) buyChest.dataset.boosterHint = chestHint;
      exchangeToys.hidden = !state.active || stage !== rules.stages.length;
      exchangeToys.disabled = locked;
      if (trade.root.open) refreshTrade?.();

      const opened = state.fullPresentsOpened || 0;
      const label = "Открыто подарков с обычными наградами: " + opened + " из " + presentLimit;
      if (limitBadge.getAttribute("aria-label") !== label) {
        setText(fullCount, opened + "/" + presentLimit);
        limitBadge.setAttribute("aria-label", label);
      }
      showPile(state.presentsEarned || 0);
      present.disabled = locked;
      if (presentSheet.root.open) refreshPresent?.();
      setText(present.lastChild, "Подарки под ёлкой " + number(state.presents));
      const cannotCraft = locked || balance < selected.amount;
      if (craft.disabled !== cannotCraft) craft.disabled = cannotCraft;
      const upgradeButton = $("winterUpgrade");
      if (upgradeButton.disabled !== locked) upgradeButton.disabled = locked;
      if (displayed !== stage) {
        displayed = stage;
        setText(rateQuantity, String(stage));
        const unit = stage === 1 ? "подарок" : stage === 5 ? "подарков" : "подарка";
        giftRate.setAttribute("aria-label", "За 10 созданных игрушек: " + stage + " " + unit + " под ёлкой");
        upgradeButton.hidden = stage === 5;
        setText($("winterPhase"), "Стадия " + stage + " из 5 - " + stageNames[stage - 1]);
        $("winterFir").src = rules.stages[stage - 1].image;
        $("winterFir").alt = stageNames[stage - 1];
        treeLights(scene.querySelector(".winter-lights"), stage);
      }
      const ms = Math.max(0, (state.mittenUntil || 0) - state.now);
      const cannotBuyMitten = locked || ms > 0;
      if (mitten.getAttribute("aria-disabled") !== String(cannotBuyMitten))
        mitten.setAttribute("aria-disabled", String(cannotBuyMitten));
      setResourceLabel(mitten.lastChild, ms
        ? "×3 - " + Math.ceil(ms / 60000) + " мин"
        : "×3 - " + rules.mittenCost + " Эфира");
    }
    async function run(action, args, onError) {
      if (pending) return;
      pending = true;
      updateWorkshop();
      try {
        if (action === "buyWinterChest") {
          const runId = state.runId;
          try { await JokerTransition.prepareChestDestination(); }
          catch { onError("Не удалось загрузить окно сундука. Попробуй ещё раз."); return; }
          if (!state?.active || state.runId !== runId) return;
        }
        return await command(action, args, onError);
      } finally {
        pending = false;
        updateWorkshop();
      }
    }
    function showTrade() {
      if (!state?.active || pending || state.stage !== rules.stages.length) return;
      const card = node("div","winter-trade-price");
      card.append(image("assets/currencies/ether/icon-128.webp"));
      const cost = node("strong");
      setResourceLabel(cost, rules.toyExchangeCost + " игрушек за " + rules.toyExchangeYield + " личный Эфир");
      card.append(cost);
      const remaining = node("small","winter-trade-remaining");
      card.append(remaining);
      const fields = [];
      const list = node("div","winter-trade-toys");
      for (const toy of rules.recipes) {
        const label = node("label");
        const name = node("span","",toy.name);
        const stock = node("small");
        const input = node("input");
        input.type = "number"; input.inputMode = "numeric"; input.min = "0"; input.step = "1";
        input.placeholder = "0";
        input.setAttribute("aria-label",toy.name);
        input.oninput = () => refreshTrade?.();
        name.append(stock);
        label.append(image(toy.image), name, input);
        fields.push({toy, input, stock});
        list.append(label);
      }
      const total = node("output");
      const error = node("p","winter-trade-error");
      error.setAttribute("role","alert");
      const confirm = button("Обменять", async () => {
        if (confirm.disabled) return;
        const selection = fields.filter(row => row.input.valueAsNumber > 0)
          .map(({toy,input}) => ({id:toy.id, quantity:input.valueAsNumber}));
        setResourceLabel(error,"");
        const result = await run("exchangeToys", {selection}, text => setResourceLabel(error,text));
        if (result && trade.root.open && trade.body.contains(confirm)) trade.root.close();
      },"winter-primary");
      const footer = node("div","winter-trade-footer");
      footer.append(total,confirm);
      trade.body.replaceChildren(card,list,error,footer);
      refreshTrade = () => {
        let sum = 0, valid = true;
        const exchangesLeft = Math.max(0, rules.toyExchangeLimit - (state.toyExchangesUsed || 0));
        setText(remaining, "Обменов осталось: " + exchangesLeft + " из " + rules.toyExchangeLimit);
        for (const {toy,input,stock} of fields) {
          const available = state.toys?.[toy.id] || 0;
          setText(stock,"В запасе: " + number(available));
          const max = String(Math.min(available,rules.toyExchangeCost));
          if (input.max !== max) input.max = max;
          const qty = input.valueAsNumber || 0;
          valid &&= input.validity.valid && Number.isSafeInteger(qty) && qty >= 0 && qty <= available;
          sum += qty;
          input.disabled = pending || !exchangesLeft || (!available && !qty);
        }
        setText(total, "Выбрано: " + number(sum) + " / " + rules.toyExchangeCost);
        const ready = exchangesLeft > 0 && valid && sum === rules.toyExchangeCost && state.stage === rules.stages.length;
        confirm.disabled = pending || !state.active || !ready;
      };
      refreshTrade();
      trade.root.showModal();
    }
    function showPresent() {
      const body = presentSheet.body;
      const art = node("div", "winter-present-art");
      art.setAttribute("aria-hidden", "true");
      for (const part of ["base", "lid"]) {
        const layer = image(rules.asset("tree-present-" + part));
        layer.className = "winter-box-" + part;
        art.append(layer);
      }
      const balance = node("strong");
      let opening = false;
      async function openPresents(quantity, control) {
        if (state.stage < 2) {
          window.KillexBoosterTooltip?.show(control);
          return;
        }
        if (opening || pending || !state.active || state.presents < quantity) return;
        opening = true;
        refreshPresent();
        try {
          const reveal = await JokerTransition.preparePresent();
          if (!presentSheet.root.open || !open.isConnected || !state.active) return;
          const result = await run("openPresent",quantity === 1 ? {} : {quantity});
          const prizes = quantity === 1 && result?.presentPrize ? [result.presentPrize] : result?.presentPrizes;
          if (!prizes || prizes.length !== quantity) return;
          if (presentSheet.root.open) presentSheet.root.close();
          reveal.showPresent(prizes, result.loadout?.items || [], rules);
        } catch {
          message("Новогодний подарок", "Не удалось открыть подарок. Попробуй ещё раз.");
        } finally {
          opening = false;
          if (open.isConnected && presentSheet.root.open) refreshPresent();
        }
      }
      const actions = node("div","winter-present-actions");
      const open = button("Открыть подарок", () => openPresents(1,open),"winter-primary");
      const three = button("Открыть 3 подарка", () => openPresents(3,three),"winter-primary");
      actions.append(open,three);
      refreshPresent = () => {
        setText(balance, "Под ёлкой: " + number(state.presents));
        const firstStage = state.stage < 2;
        for (const [control, quantity] of [[open,1],[three,3]]) {
          const disabled = opening || pending || !state.active || (!firstStage && state.presents < quantity);
          if (control.disabled !== disabled) control.disabled = disabled;
          if (firstStage && !control.hasAttribute("aria-disabled")) {
            control.setAttribute("aria-disabled", "true");
            control.dataset.boosterHintName = control.textContent;
            control.dataset.boosterHint = "Сначала улучши ёлку до 2-й стадии.";
            control.dataset.tooltipScrollable = "true";
          } else if (!firstStage && control.hasAttribute("aria-disabled")) {
            control.removeAttribute("aria-disabled");
            delete control.dataset.boosterHintName;
            delete control.dataset.boosterHint;
            delete control.dataset.tooltipScrollable;
            if (control.getAttribute("aria-describedby") === "boosterTooltip") window.KillexBoosterTooltip?.show(null);
          }
        }
      };
      refreshPresent();
      body.replaceChildren(art,balance,actions);
      presentSheet.root.showModal();
    }
    async function craft(rows = [], currency) {
      const args = { toy: selected.id, selection: rows };
      if (currency) args.currency = currency;
      if (selected.id === "gift") args.quotedAmount = selected.amount;
      const success = await run("craft", args);
      if (success && ingredients.root.open) ingredients.root.close();
    }
    function materials() {
      const unit = selected.amount;
      ingredients.body.replaceChildren(
        node("p", "", unit + " очков за снеговика. Бустер даёт 1 очко, зелье - 10."),
      );
      const list = node("div", "winter-materials"),
        total = node("output"),
        confirm = button("Создать снеговика", async () => {
          if (confirm.disabled) return;
          const rows = controls.filter(({input}) => input.valueAsNumber > 0)
            .map(({row,input}) => ({id:row.id, count:input.valueAsNumber}));
          const done = craft(rows);
          update();
          try { await done; } finally { update(); }
        }, "winter-primary");
      list.tabIndex = 0;
      list.setAttribute("role", "region");
      list.setAttribute("aria-label", "Бустеры и зелья");
      const footer = node("footer", "winter-material-footer");
      total.setAttribute("aria-label", "Выбрано очков");
      footer.append(total, confirm);
      const controls = [];
      function update() {
        let sum = 0, valid = true;
        for (const {row, input, minus, plus} of controls) {
          const qty = input.valueAsNumber || 0;
          if (!input.validity.valid || !Number.isSafeInteger(qty)) valid = false;
          sum += qty * (row.potion ? 10 : 1);
          minus.disabled = pending || qty <= 0;
          plus.disabled = pending || qty + row.step > row.count;
        }
        const quantity = Math.floor(sum / unit);
        const complete = valid && Number.isSafeInteger(sum) && quantity > 0 && sum % unit === 0;
        setText(total, valid ? number(sum) + " / " + number(Math.max(1,Math.ceil(sum / unit)) * unit) : "");
        setText(confirm, complete && quantity > 1 ? "Создать ×" + number(quantity) : "Создать снеговика");
        confirm.disabled = !complete || pending;
      }
      for (const row of state.inventory) {
        const line = node("div", "winter-material");
        const input = node("input");
        input.type = "number";
        input.inputMode = "numeric";
        input.min = "0";
        input.max = String(row.count - row.count % row.step);
        input.step = String(row.step);
        input.value = "0";
        input.setAttribute("aria-label", "Количество: " + row.name);
        input.oninput = update;
        const minus = button("−", () => { input.stepDown(); update(); }),
          plus = button("+", () => { input.stepUp(); update(); });
        minus.setAttribute("aria-label", "Убрать " + row.name);
        plus.setAttribute("aria-label", "Добавить " + row.name);
        line.append(
          image(row.icon),
          node("span", "", row.name + " ×" + number(row.count)),
          minus,
          input,
          plus,
        );
        controls.push({row, input, minus, plus});
        list.append(line);
      }
      ingredients.body.append(list, footer);
      update();
      ingredients.root.showModal();
    }
    $("winterCraft").onclick = () => (selected.cost === "boosters" ? materials() : craft());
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
          const result = await run("upgrade", { stage: next.stage, quotedRecipe: JSON.stringify(next.requires) });
          if (!result) {
            b.disabled = false;
            return;
          }
          upgrade.root.close();
          reward.body.replaceChildren();
          setText($("winterRewardDialogTitle"), next.stage === rules.stages.length ? finalTitle.textContent : "Ёлка украшена!");
          const prizes = stagePrizes(next);
          reward.body.append(
            node("p", "", "Стадия " + next.stage + " - " + stageNames[next.stage - 1]),
            prizes,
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
    mitten.onclick = () => {
      if (mitten.getAttribute("aria-disabled") === "true") {
        window.KillexBoosterTooltip?.show(mitten);
        return;
      }
      if (parent.JokerTransition?.offerEtherTopUp(window, state.ether, rules.mittenCost)) return;
      message(
        "Зимняя варежка",
        mittenEffect + " Купить за " +
          rules.mittenCost +
          " Эфира?",
        [
          ["Отмена", null],
          ["Купить", () => run("mitten", {})],
        ],
      );
    };
    const tour = window.KillexWinterTour(header, command);
    return {
      battle() {
        tour.pause();
        rankings.stop();
        for (const d of [bossSheet, craftSheet, upgrade, reward, ingredients, presentSheet, trade])
          if (d.root.open) d.root.close();
      },
      render(s) {
        if (state && (state.runId !== s.runId || !s.active)) {
          purchaseBaseline = null;
          if (presentSheet.root.open) presentSheet.root.close();
          if (trade.root.open) trade.root.close();
        }
        state = s;
        if (accessoryRevision !== window.KillexAccessories.revision) {
          finalPrizes.lastElementChild.replaceWith(stagePrizes(rules.stages.at(-1)));
          accessoryRevision = window.KillexAccessories.revision;
        }
        if (s.active && !s.room && !document.hidden) rankings.refresh();
        else rankings.stop();
        setText($("wallet"), number(s.snowTokens));
        updateWorkshop();
        tour.update(s);
      },
    };
  };
})();
