"use strict";
(() => {
  const rules = window.KillexWinterBustle;
  const numbers = new Intl.NumberFormat("ru-RU");
  const number = (n) => numbers.format(n || 0);
  function setText(element, value) {
    if (element.textContent !== value) element.textContent = value;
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
    const close = button("×", () => d.close(), "winter-close chest-modal-close");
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
  async function unwrapPresent(icons) {
    if (KillexMotionPreference.matches || document.hidden || !icons.length) return;
    const overlay = node("dialog", "winter-unwrapping");
    overlay.setAttribute("aria-label","Открытие новогоднего подарка");
    const stage = node("div","winter-gift-stage"), glow = node("div","winter-gift-glow");
    const box = image(rules.asset("tree-present")), lid = image(box.src);
    box.className = "winter-box-base"; lid.className = "winter-box-lid";
    stage.setAttribute("aria-hidden","true"); stage.append(glow,box,lid);
    const skip = button("К наградам",()=>overlay.close(),"winter-skip");
    overlay.append(stage,skip); document.body.append(overlay);
    const animations = [];
    const play = (el,frames,options) => {
      const motion = el.animate(frames,{fill:"both",easing:"ease-out",...options});
      animations.push(motion);
      return motion.finished.catch(()=>{});
    };
    const close = () => { if (overlay.open) overlay.close(); };
    const hidden = () => { if (document.hidden) close(); };
    document.addEventListener("visibilitychange",hidden);
    window.addEventListener("pagehide",close,{once:true});
    try {
      overlay.showModal();
      const done = new Promise(resolve=>overlay.addEventListener("close",resolve,{once:true}));
      play(box,[{transform:"scale(.8)"},{transform:"scale(1.05)",offset:.65},{transform:"scale(1)"}],{duration:280});
      play(lid,[{transform:"scale(.8)"},{transform:"scale(1.05)",offset:.65},{transform:"scale(1)"}],{duration:280});
      play(lid,[{transform:"none"},{transform:"translate(-12%,-47%) rotate(-12deg)",offset:.48},
        {transform:"translate(-63%,8%) rotate(-31deg)"}],{duration:620,delay:280});
      play(glow,[{opacity:0,transform:"scale(.4)"},{opacity:1,transform:"scale(1.15)",offset:.55},
        {opacity:.55,transform:"scale(1)"}],{duration:950,delay:290});
      const radius = Math.min(innerWidth*.36, innerHeight*.31, 220);
      const flights = icons.map((icon,i) => {
        const reward = image(icon.currentSrc || icon.src);
        reward.className = "winter-flying-reward";stage.append(reward);
        const ray = i % 2 ? icons.length - 1 - Math.floor(i / 2) : i / 2;
        const angle = (-158 + 136 * ray / Math.max(1, icons.length - 1)) * Math.PI / 180;
        const distance = radius * (i%2 ? .77 : 1);
        const x = Math.cos(angle)*distance, y = Math.sin(angle)*distance;
        return play(reward,[{opacity:0,transform:"translate(-50%,0) scale(.25)"},
          {opacity:1,offset:.21},
          {opacity:1,transform:`translate(calc(-50% + ${x}px),${y}px) scale(1)`,offset:.78},
          {opacity:.86,transform:`translate(calc(-50% + ${x*1.1}px),${y+12}px) scale(.98)`}],
          {duration:730,delay:470 + i * 58});
      });
      await Promise.race([done,Promise.all(flights)]);
    } finally {
      document.removeEventListener("visibilitychange",hidden);
      window.removeEventListener("pagehide",close);
      animations.forEach(a=>a.cancel()); close(); overlay.remove();
    }
  }

  function winterRanks(scene) {
    const aside = node("aside", "winter-rankings");
    aside.setAttribute("aria-label", "Суточные топы события");
    scene.append(aside);
    const time = new Intl.DateTimeFormat("ru-RU", {timeZone:"Europe/Moscow", hour:"2-digit", minute:"2-digit"});
    const rewards = {greatness:"величия", bucks:"Эфира", coins:"монет", crystals:"кристаллов", tickets:"билетов"};
    const boards = [["craft","Топ мастеров","Создано игрушек"],["arena","Топ арены","Получено жетонов"]].map(([id,title,metric]) => {
      const card = node("section","winter-card"), heading = node("h2","",title), body = node("div","winter-ranking-body");
      const date = node("small"), list = node("ol"), own = node("p"), prizes = node("details");
      const prizeRows = node("div"), pager = node("div","winter-ranking-pager"), label = node("span");
      let page = 1, pages = 1, nextRead = 0, flight, last = "";
      const prev = button("‹", () => load(page-1)), next = button("›", () => load(page+1));
      prev.setAttribute("aria-label","Предыдущая страница — " + title);
      next.setAttribute("aria-label","Следующая страница — " + title);
      list.setAttribute("aria-label",metric);
      pager.append(prev,label,next);
      prizes.append(node("summary","","Награды за места"),prizeRows);
      pager.hidden = prizes.hidden = true;
      body.append(date,list,own,pager,prizes); card.append(heading,body); aside.append(card);

      async function load(wanted) {
        if (flight || document.hidden) return;
        flight = new AbortController();
        const signal = flight.signal;
        prev.disabled = next.disabled = true;
        try {
          const query = new URLSearchParams({scope:"winterTops",eventBoard:id,playerPage:String(wanted)});
          const res = await fetch("/api/clans?" + query, {headers:{"X-Killex-Event-View":JokerTransition.view},signal});
          if (!res.ok) throw Error();
          const board = (await res.json()).eventRanking;
          if (!board || board.boardId !== id) throw Error();
          if (signal.aborted) return;
          const signature = JSON.stringify(board);
          if (last !== signature) {
            setText(date, "Итоги в " + time.format(board.endsAt) + " МСК");
            list.replaceChildren(...board.rows.map(row => {
              const entry = node("li");
              entry.append(node("small","",String(row.rank)), node("span","",row.name), node("strong","",number(row.score)));
              return entry;
            }));
            if (!board.rows.length) list.append(node("li","winter-rank-empty","Пока нет участников"));
            setText(own, board.mine ? "Твоё место: " + number(board.mine.rank) + ". " + metric + ": " + number(board.mine.score) : metric + ": 0");
            prizeRows.replaceChildren(...board.prizes.map(prize => node("p","",prize.from + "–" + prize.to + ": " +
              Object.entries(rewards).filter(([key])=>prize[key]).map(([key,unit])=>number(prize[key])+" "+unit).join(", "))));
            page = board.page; pages = board.pages;
            setText(label,page + " / " + board.pages);
            prizes.hidden = false;
            pager.hidden = board.pages <= 1;
            last = signature;
          }
          prev.disabled = page <= 1; next.disabled = page >= board.pages;
          nextRead = performance.now() + 30000;
        } catch {
          if (!signal.aborted) {
            if (!last) setText(own,"Не удалось загрузить топ.");
            nextRead = performance.now() + 15000;
            prev.disabled = page <= 1; next.disabled = page >= pages;
          }
        } finally { if (flight?.signal === signal) flight = null; }
      }
      return {refresh() { if (performance.now() >= nextRead) void load(page); },
        stop() { flight?.abort(); flight = null; nextRead = 0; }};
    });
    function stop() { boards.forEach(board=>board.stop()); }
    window.addEventListener("pagehide", stop, {once:true});
    return {stop, refresh() { boards.forEach(board=>board.refresh()); }};
  }

  window.KillexWinterWorkshop = function mount(command, message, showPresentReward) {
    const $ = (id) => document.getElementById(id),
      lobby = $("lobby"),
      originalBoard = lobby.querySelector(".event-board");
    const kit = originalBoard.querySelector(".event-loadout"),
      header = lobby.querySelector("header");
    document.body.dataset.winter = "true";
    window.KillexWinterDecor.setActive(true);
    document.title = "Новогодняя суета | Герои Эфира";
    originalBoard.hidden = true;
    lobby.querySelector(".event-title").hidden = true;
    header.querySelector(".ruby").src = rules.asset("snow-token");
    header.querySelector(".ruby").alt = "Снежные жетоны";
    header.querySelector("a").textContent = "‹ В обычное лобби";
    const heading = node("h1", "", "Новогодняя суета");
    header.querySelector("a").after(heading);
    const scene = node("div", "winter-room");
    scene.innerHTML =
      '<section class="winter-craft winter-card" aria-labelledby="winterShopTitle"><h2 id="winterShopTitle">Мастерская</h2><div class="winter-card-body"><p class="winter-balance">Природный эфир <strong id="winterNatural"></strong></p><h3>Ёлочные игрушки</h3><div class="winter-recipes" role="group" aria-label="Выбор игрушки"></div><p id="winterCost"></p><p id="winterHint"></p><button id="winterCraft" class="winter-primary" type="button"></button></div></section><section class="winter-tree" aria-labelledby="winterTreeTitle"><div class="winter-tree-picture"><img id="winterFir" alt=""><div class="winter-lights" aria-hidden="true"></div></div><h2 id="winterTreeTitle">Новогодняя ёлка</h2><span id="winterPhase"></span><button id="winterUpgrade" class="winter-primary" type="button">Улучшить ёлку</button></section><section class="winter-boss winter-card" aria-labelledby="winterBossTitle"><h2 id="winterBossTitle">Злая белка</h2><div class="winter-card-body"><img id="winterBossArt" alt=""><div class="winter-kit"></div><button type="button" id="winterMitten"><img alt=""><span></span></button></div></section>';
    lobby.append(scene);
    const left = node("div", "winter-left");
    scene.prepend(left);
    left.append(scene.querySelector(".winter-boss"), scene.querySelector(".winter-craft"));
    const rankings = winterRanks(scene);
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
    actions.append($("winterUpgrade"), present);
    scene.querySelector(".winter-tree").append(actions);
    const presentSheet = dialog("winterPresentDialog","Новогодний подарок");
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
    const upgrade = dialog("winterUpgradeDialog", "Улучшить ёлку");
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
    const recipeButtons = new Map();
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
    function updateWorkshop() {
      const stock = state.toys || {},
        stage = state.stage || 1;
      setText($("winterNatural"), number(state.natural));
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
      setText($("winterCost"), selected.name + " - " + price(selected));
      const balance =
        selected.cost === "boosters"
          ? (state.inventory || []).reduce((n, r) => n + (r.count - r.count % r.step) * (r.potion ? 10 : 1), 0)
          : selected.cost === "greatness"
            ? Math.max(0, state.greatness - state.greatnessFloor)
            : state[selected.cost] || 0;
      setText($("winterHint"), selected.cost === "greatness"
        ? "Доступно " + number(balance) + " величия." : sources[selected.cost]);
      const craft = $("winterCraft");
      setText(craft, selected.cost === "boosters" ? "Выбрать материалы" : "Создать игрушку");
      const locked = !state.active || pending;

      showPile(state.presentsEarned || 0);
      present.disabled = locked;
      setText(present.lastChild,"Подарки под ёлкой · " + number(state.presents));
      const cannotCraft = locked || balance < selected.amount;
      if (craft.disabled !== cannotCraft) craft.disabled = cannotCraft;
      const upgradeButton = $("winterUpgrade");
      if (upgradeButton.disabled !== locked) upgradeButton.disabled = locked;
      if (displayed !== stage) {
        displayed = stage;
        upgradeButton.hidden = stage === 5;
        setText($("winterPhase"), "Стадия " + stage + " из 5 - " + stageNames[stage - 1]);
        $("winterFir").src = rules.stages[stage - 1].image;
        $("winterFir").alt = stageNames[stage - 1];
        treeLights(scene.querySelector(".winter-lights"), stage);
      }
      const ms = Math.max(0, (state.mittenUntil || 0) - state.now);
      const mitten = $("winterMitten");
      const cannotBuyMitten = locked || ms > 0;
      if (mitten.disabled !== cannotBuyMitten) mitten.disabled = cannotBuyMitten;
      setText(mitten.lastChild, ms
        ? "Варежка ×3 - " + Math.ceil(ms / 60000) + " мин"
        : "Варежка ×3 - " + rules.mittenCost + " Эфира");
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
    function showPresent() {
      const body = presentSheet.body;
      const art = image(rules.asset("tree-present"));
      art.className = "winter-present-art";
      const balance = node("strong","","Под ёлкой: " + number(state.presents));
      const rate = node("p","","За каждые 10 созданных игрушек на этой стадии: " + state.stage +
        ". До следующей десятки: " + (10 - (state.presentProgress || 0)) + ".");
      const open = button("Открыть подарок", async () => {
        open.disabled = true;
        const result = await run("openPresent",{});
        if (!result?.presentPrize) {
          open.disabled = !state.active || state.stage < 2 || !state.presents;
          return;
        }
        if (!presentSheet.root.open) return;
        presentSheet.root.close();
        await showPresentReward(result.presentPrize, unwrapPresent);
      },"winter-primary");
      open.disabled = pending || !state.active || state.stage < 2 || !state.presents;
      body.replaceChildren(art,balance,rate);
      if (state.stage < 2) body.append(node("p","","Открытие доступно после первого улучшения ёлки."));
      body.append(open);
      presentSheet.root.showModal();
    }
    async function craft(rows = []) {
      const success = await run("craft", { toy: selected.id, selection: rows });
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
          if (next.stage === rules.stages.length) {
            const {regalia, accessories, gift} = rules.finale;
            const extra = [
              [regalia.image, "Регалия «" + regalia.name + "»"],
              ...accessories.map(id => {
                const item = window.KillexAccessories.item(id);
                return [item.icon, item.name + " - в гардероб"];
              }),
              [gift.icon, "Можно дарить «" + gift.name + "» за " + gift.price + " кристаллов"],
            ];
            for (const [icon, caption] of extra) {
              const figure = node("figure");
              figure.append(image(icon), node("figcaption", "", caption));
              prizes.append(figure);
            }
          }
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
        rankings.stop();
        for (const d of [bossSheet, craftSheet, upgrade, reward, ingredients, presentSheet])
          if (d.root.open) d.root.close();
      },
      render(s) {
        if (state && (state.runId !== s.runId || !s.active) && presentSheet.root.open) presentSheet.root.close();
        state = s;
        if (s.active && !s.room && !document.hidden) rankings.refresh();
        else rankings.stop();
        setText($("wallet"), number(s.snowTokens));
        updateWorkshop();
      },
    };
  };
})();
