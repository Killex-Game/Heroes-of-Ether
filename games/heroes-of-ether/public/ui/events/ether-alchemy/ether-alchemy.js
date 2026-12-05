"use strict";
(() => {
  const R = window.KillexAlchemyRules;
  const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls || ""; if (text !== undefined) n.textContent = text; return n; };
  const img = (src, cls = "") => { const n = el("img", cls); n.loading = "lazy"; n.src = window.KillexArtRevision.url(src); n.alt = ""; n.draggable = false; return n; };
  const button = (text, action, cls = "sf-button") => { const n = el("button", cls, text); n.type = "button"; n.onclick = action; return n; };
  const number = n => Number(n || 0).toLocaleString("ru-RU");
  class AlchemyUI {
    constructor(owner) {
      this.owner = owner; this.requests = new Map(); this.animations = new Set(); this.flights = new Set(); this.busy = false;
      this.motionFrame = 0; this.motionChecked = false; this.motionLimited = false; this.animationRevision = 0; this.visit = 0;
      this.reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
      this.reducedMotion.addEventListener("change", () => { this.motion(); if (this.reducedMotion.matches) this.cancelAnimations(); });
      this.trigger = document.getElementById("alchemyButton"); this.trigger.onclick = () => this.open();
      this.generatorUI = new window.KillexEtherGenerator(owner);
      this.trigger.setAttribute("aria-haspopup", "dialog"); this.trigger.setAttribute("aria-controls", "alchemyDialog");
      this.dialog = el("dialog", "alchemy-lab"); this.dialog.id = "alchemyDialog"; this.dialog.dataset.layout = "fullscreen";
      this.dialog.setAttribute("aria-labelledby", "alchemyTitle");
      const header = el("header", "alchemy-heading"); this.title = el("h1", "", "Эфирная алхимия"); this.title.id = "alchemyTitle";
      const close = button("×", () => this.dialog.close(), "booster-close"); close.setAttribute("aria-label", "Вернуться в лобби");
      header.append(this.title, close);
      const stage = el("main", "alchemy-stage"); this.stage = stage; this.header = header;
      this.shelf = el("section", "alchemy-shelf"); this.shelf.setAttribute("aria-label", "Шкаф зелий");
      this.potions = new Map();
      for (const [index, p] of R.potions.entries()) {
        const b = button("", () => this.showRecipes(p.id), "alchemy-potion"); b.dataset.potion = p.id; b.title = p.name;
        b.style.setProperty("--column", index % 4); b.style.setProperty("--shelf-bottom", ["29%", "46.4%", "63.6%", "82.6%"][Math.floor(index / 4)]);
        b.append(img(p.image), el("span", "alchemy-potion-count", ""));
        this.shelf.append(b); this.potions.set(p.id, b);
      }
      const center = el("section", "alchemy-center");
      this.generator = el("div", "alchemy-cauldron"); this.generator.append(img(R.asset("cauldron-clear")));
      const steam = el("span", "alchemy-steam"); steam.setAttribute("aria-hidden", "true");
      for (let i = 0; i < 3; i++) steam.append(el("i"));
      const bubbles = el("span", "alchemy-bubbles"); bubbles.setAttribute("aria-hidden", "true");
      for (let i = 0; i < 5; i++) bubbles.append(el("i"));
      this.generator.append(steam, bubbles);
      this.glow = el("span", "alchemy-generator-glow"); this.generator.append(this.glow);
      center.append(this.generator);
      const right = el("section", "alchemy-right");
      this.book = button("", () => this.showRecipes(), "alchemy-book"); this.book.id = "alchemyBook";
      this.book.append(img(R.asset("book-flat")), el("span", "", "Сборник рецептов"));
      this.ingredients = el("div", "alchemy-ingredients"); this.ingredientCounts = new Map();
      for (const item of R.ingredients) {
        const cell = el("div", "alchemy-ingredient-cell"), count = el("strong", "", "0"); cell.title = item.name;
        cell.append(window.KillexAlchemyArt.element(item.id), count); this.ingredients.append(cell); this.ingredientCounts.set(item.id, count);
      }
      right.append(this.book, el("h2", "", "Ингредиенты"), this.ingredients);
      stage.append(this.shelf, center, right);
      this.notice = el("p", "alchemy-notice"); this.notice.setAttribute("role", "status");
      this.recipePanel = el("section", "alchemy-recipe-overlay"); this.recipePanel.hidden = true;
      this.recipePanel.setAttribute("aria-label", "Сборник рецептов");
      const recipeHead = el("header", "alchemy-recipe-header");
      recipeHead.append(button("‹", () => this.turn(-1), "sf-button"), el("h2", "", "Сборник рецептов"), button("›", () => this.turn(1), "sf-button"), button("Закрыть", () => this.closeRecipes(), "sf-button sf-tertiary"));
      this.recipeStrip = el("div", "alchemy-recipes"); this.recipeStrip.tabIndex = 0; this.recipeCards = new Map();
      for (const p of R.potions) {
        const card = el("article", "alchemy-recipe"); card.dataset.potion = p.id;
        const content = el("div", "alchemy-recipe-content"), items = el("div", "alchemy-recipe-items");
        this.renderCosts(items,p.ingredients);
        const brew = button("Сварить × " + p.yield, () => this.act("brew", p.id)); brew.dataset.action = "brew";
        const equip = button("В слот Z", () => this.act("equip", p.id), "sf-button sf-tertiary"); equip.dataset.action = "equip";
        content.append(el("h3", "", p.name), img(p.image, "alchemy-recipe-potion"), el("p", "alchemy-effect", p.effect), items, brew, equip);
        card.append(content); this.recipeStrip.append(card); this.recipeCards.set(p.id, card);
      }
      this.recipeStrip.addEventListener("wheel", event => {
        if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || !event.deltaY || event.ctrlKey) return;
        const copy = event.target.closest(".alchemy-recipe-content");
        if (copy && (event.deltaY > 0 ? copy.scrollTop + copy.clientHeight < copy.scrollHeight - 1 : copy.scrollTop > 1)) return;
        event.preventDefault();
        const now = performance.now();
        if (now >= (this.nextTurnAt || 0)) this.turn(Math.sign(event.deltaY));
        this.nextTurnAt = now + 160;
      }, { passive: false });
      this.recipeStrip.addEventListener("keydown", event => {
        if (["ArrowLeft", "ArrowRight", "PageUp", "PageDown"].includes(event.key)) {
          event.preventDefault(); this.turn(["ArrowLeft", "PageUp"].includes(event.key) ? -1 : 1);
        }
      });
      this.recipeFrame = el("div", "alchemy-recipe-frame");
      this.recipeFrame.append(this.recipeStrip);
      this.recipePanel.append(recipeHead, this.recipeFrame);
      this.result = el("section", "alchemy-result"); this.result.hidden = true; this.result.setAttribute("role", "status");
      this.dialog.append(header, stage, this.notice, this.recipePanel, this.result); document.body.append(this.dialog);
      this.dialog.addEventListener("cancel", event => {
        if (!this.result.hidden) { event.preventDefault(); this.closeResult(); }
        else if (!this.recipePanel.hidden) { event.preventDefault(); this.closeRecipes(); }
      });
      this.dialog.addEventListener("keydown", event => {
        if (event.key !== "Escape" || (this.result.hidden && this.recipePanel.hidden)) return;
        event.preventDefault(); event.stopPropagation();
        if (!this.result.hidden) this.closeResult(); else this.closeRecipes();
      });
      this.dialog.addEventListener("close", () => { this.visit++; this.cancelAnimations(); this.closeRecipes(); this.result.hidden = true; this.overlay(); this.motion(); });
      document.addEventListener("visibilitychange", () => { this.motion(); if (document.hidden) this.cancelAnimations(); });
      document.addEventListener("killex:profile", () => this.sync());
      document.addEventListener("killex:alchemy-open", event => { this.open(); if (this.dialog.open && R.get(event.detail)) this.showRecipes(event.detail); });
      new MutationObserver(() => { if (!owner.isLobby()) this.dialog.close(); this.motion(); })
        .observe(document.body, { attributes: true, attributeFilter: ["data-screen"] });
      window.addEventListener("pagehide", () => { this.stopMotionSample(); this.cancelAnimations(); }); this.sync();
    }
    state() { return this.owner.getProfile()?.alchemy; }
    renderCosts(items,costs) {
      items.replaceChildren(...costs.map(cost => {
        const ingredient = R.ingredient(cost.id), row = el("div","alchemy-recipe-cost");
        row.dataset.ingredient = cost.id;
        const icon = img(ingredient.image,"alchemy-recipe-ingredient"); icon.width = icon.height = 34;
        icon.alt = row.title = ingredient.name;
        row.append(icon,el("strong","","× " + cost.count));
        return row;
      }));
    }
    recipe(id) { return this.recipes?.get(id) || R.get(id); }
    async loadRecipes(message = "") {
      const visit = this.visit, serial = this.recipeSerial = (this.recipeSerial || 0) + 1;
      this.recipesReady = false; this.notice.textContent = message || "Загрузка рецептов…"; this.sync();
      try {
        const response = await fetch("/api/alchemy/recipes",{cache:"no-store",signal:AbortSignal.timeout(8000)});
        if (!response.ok && response.status !== 404) throw Error("Не удалось загрузить рецепты. Открой книгу ещё раз.");
        const data = response.ok ? await response.json() : null;
        if (visit !== this.visit || serial !== this.recipeSerial) return;
        // A newer client can also open an older server's unmodified recipe book.
        if (this.recipeRevision !== (data?.revision ?? null)) {
          const previous = this.recipes;
          this.recipes = data ? new Map(data.recipes.map(p => [p.id,p])) : null;
          this.recipeRevision = data?.revision ?? null;
          for (const [id,card] of this.recipeCards)
            if ((previous?.get(id)?.revision ?? 0) !== (this.recipe(id).revision ?? 0))
              this.renderCosts(card.querySelector(".alchemy-recipe-items"),this.recipe(id).ingredients);
        }
        this.recipesReady = true; this.notice.textContent = message;
      } catch {
        if (visit !== this.visit || serial !== this.recipeSerial) return;
        this.notice.textContent = "Не удалось загрузить рецепты. Открой книгу ещё раз.";
      }
      this.sync();
    }
    brewKey(id) {
      return JSON.stringify([this.owner.getProfile()?.id,"brew",id,this.state()?.runId]);
    }
    active() { const s = this.state(); return !!s?.active && s.endsAt > (window.KillexAppearance?.now?.() ?? Date.now()); }
    sync() {
      const active = this.active(); this.trigger.hidden = !active;
      if (!this.dialog.open) return;
      const s = this.state(); if (!s) return;
      this.title.textContent = "Эфирная алхимия";
      for (const [id, node] of this.ingredientCounts) node.textContent = number(s.ingredients[id]);
      for (const [id, b] of this.potions) {
        const learned = s.learned.includes(id);
        const stock = s.potions[id] || 0;
        b.dataset.learned = String(learned);
        b.toggleAttribute("data-stocked", stock > 0);
        b.lastElementChild.textContent = stock ? number(stock) : "";
        const amount = learned || stock ? ", в запасе " + number(stock) : "";
        b.setAttribute("aria-label", R.get(id).name + amount + (learned ? "" : ", рецепт не изучен"));
      }
      for (const [id, card] of this.recipeCards) {
        const p = this.recipe(id), enough = p.ingredients.every(i => (s.ingredients[i.id] || 0) >= i.count);
        const retry = this.requests.has(this.brewKey(id));
        const brew = card.querySelector('[data-action="brew"]'); brew.disabled = this.busy || !active || (!retry && (!this.recipesReady || !enough));
        brew.textContent = !active ? "Варка доступна во время события" : retry && !this.busy ? "Повторить запрос" : "Сварить × " + p.yield;
        const queue = R.equipped(s), index = queue.indexOf(id);
        const equip = card.querySelector('[data-action="equip"]'); equip.disabled = this.busy || !s.potions[id] || (index < 0 && queue.length >= R.MAX_ACTIVE);
        equip.textContent = index >= 0 ? `Z: ${index + 1}, Убрать` : "В очередь Z";
        for (const row of card.querySelectorAll(".alchemy-recipe-cost")) {
          const cost = p.ingredients.find(i => i.id === row.dataset.ingredient);
          row.dataset.enough = String((s.ingredients[cost.id] || 0) >= cost.count);
        }
      }
    }
    open() {
      if (!this.owner.isLobby()) return;
      this.visit++;
      this.notice.textContent = ""; this.result.hidden = true; this.overlay();
      window.KillexWindows.open(this.dialog); this.sync(); this.motion(); this.owner.loadProfile();
    }
    showRecipes(id) {
      if (this.busy) return;
      this.result.hidden = true; this.recipePanel.hidden = false; this.loadRecipes();
      this.overlay();
      const card = this.recipeCards.get(id || this.state()?.equipped) || this.recipeCards.values().next().value;
      this.nextTurnAt = 0;
      this.recipeStrip.scrollTo({ left: card.offsetLeft, behavior: "instant" });
      this.recipeStrip.focus({ preventScroll: true });
    }
    overlay() { this.stage.inert = this.header.inert = !this.recipePanel.hidden || !this.result.hidden; this.motion(); }
    closeRecipes() { this.recipePanel.hidden = true; this.overlay(); if (this.dialog.open) this.book.focus({ preventScroll: true }); }
    closeResult() { this.result.hidden = true; this.overlay(); this.book.focus({ preventScroll: true }); }
    turn(direction) {
      const width = this.recipeStrip.clientWidth;
      const page = Math.round(this.recipeStrip.scrollLeft / width) + direction;
      this.recipeStrip.scrollTo({left: page * width, behavior: this.reducedMotion.matches ? "instant" : "smooth"});
    }
    motion() {
      const visible = this.dialog.open && this.recipePanel.hidden && this.result.hidden && !document.hidden && this.owner.isLobby();
      this.dialog.dataset.animate = String(visible && !this.motionLimited && !this.reducedMotion.matches);
      if (!visible || this.reducedMotion.matches) { this.stopMotionSample(); return; }
      if (this.motionChecked || this.motionFrame) return;
      // One bounded sample per visit/session quality decision, never an idle loop.
      // Ignore initial image decoding; only sustained slow frames disable decoration.
      let first, previous; const intervals = [];
      const sample = at => {
        if (first === undefined) first = at;
        if (at - first > 500 && previous !== undefined) intervals.push(at - previous);
        previous = at;
        if (at - first < 2500) { this.motionFrame = requestAnimationFrame(sample); return; }
        this.motionFrame = 0; this.motionChecked = true;
        this.motionLimited = intervals.length > 0 && intervals.filter(ms => ms > 50).length / intervals.length > .75;
        if (this.motionLimited) this.cancelAnimations();
        this.dialog.dataset.motionLimited = String(this.motionLimited); this.motion();
      };
      this.motionFrame = requestAnimationFrame(sample);
    }
    stopMotionSample() { if (this.motionFrame) cancelAnimationFrame(this.motionFrame); this.motionFrame = 0; }
    cancelAnimations() { this.animationRevision++; for (const a of this.animations) a.cancel(); this.animations.clear(); for (const n of this.flights) n.remove(); this.flights.clear(); }
    play(node, frames, options) {
      const a = node.animate(frames, options); this.animations.add(a);
      return a.finished.catch(() => {}).finally(() => { a.cancel(); this.animations.delete(a); });
    }
    async animate(origins) {
      const revision = this.animationRevision;
      const visible = () => revision === this.animationRevision && this.dialog.open && !document.hidden && this.owner.isLobby() && !this.reducedMotion.matches && !this.motionLimited;
      if (!visible()) return;
      const target = this.generator.getBoundingClientRect(), root = this.dialog.getBoundingClientRect();
      const promises = origins.map(({ id, rect }, i) => {
        const node = img(R.ingredient(id).image, "alchemy-flight");
        Object.assign(node.style, { left: rect.left - root.left + this.dialog.scrollLeft - this.dialog.clientLeft + "px", top: rect.top - root.top + this.dialog.scrollTop - this.dialog.clientTop + "px", width: rect.width + "px", height: rect.height + "px" });
        this.dialog.append(node); this.flights.add(node);
        return this.play(node, [{ transform: "translate(0,0) scale(1)", opacity: 1 },
          { transform: `translate(${target.left + target.width / 2 - rect.left - rect.width / 2}px, ${target.top + target.height * .4 - rect.top - rect.height / 2}px) scale(.25)`, opacity: .15 }], { duration: 850, delay: i * 65, easing: "cubic-bezier(.45,0,.2,1)", fill: "forwards" });
      });
      await Promise.all(promises);
      for (const n of this.flights) n.remove(); this.flights.clear();
      if (!visible()) return;
      await Promise.all([
        this.play(this.generator, [{transform:"scale(1)"},{transform:"scale(1.025)",offset:.5},{transform:"scale(1)"}], {duration:900,easing:"ease-in-out"}),
        this.play(this.glow, [{opacity:0},{opacity:.4,offset:.5},{opacity:0}], {duration:900,easing:"ease-in-out"}),
      ]);
    }
    async act(action, potionId) {
      if (this.busy || !this.owner.isLobby()) return;
      const data = { action, ...(potionId && { potionId }), ...(action === "brew" && { runId: this.state()?.runId }) };
      if (action === "equip") {
        const queue = R.equipped(this.state());
        data.potionIds = queue.includes(potionId) ? queue.filter(id => id !== potionId) : [...queue, potionId];
        delete data.potionId;
      }
      const key = action === "brew" ? this.brewKey(potionId) : JSON.stringify([this.owner.getProfile()?.id,data]);
      let pending = this.requests.get(key);
      if (!pending) {
        if (action === "brew" && !this.recipesReady) return;
        const recipe = action === "brew" && this.recipes?.get(potionId);
        if (recipe) data.brewQuote = {revision:recipe.revision,yield:recipe.yield};
        pending = {...data,requestId:window.KillexRequestIds.create()};
        this.requests.set(key,pending);
      }
      const visit = this.visit;
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 12000);
      const card = this.recipeCards.get(potionId);
      const origins = action === "brew" ? [...card.querySelectorAll(".alchemy-recipe-cost")].map(row => ({ id: row.dataset.ingredient, rect: row.firstElementChild.getBoundingClientRect() })) : [];
      this.busy = true; this.notice.textContent = ""; this.sync();
      try {
        const response = await fetch("/api/alchemy/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pending), signal: controller.signal });
        const result = await response.json();
        if (!response.ok) {
          if (response.status < 500) this.requests.delete(key);
          if (action === "brew" && response.status === 409 && this.visit === visit) this.loadRecipes(result.error);
          throw Error(result.error || "Действие сейчас недоступно.");
        }
        this.requests.delete(key); this.owner.updateProfile(result.profile);
        if (action !== "equip" && this.dialog.open && visit === this.visit) { this.closeRecipes(); await this.animate(origins); }
        if (action !== "equip" && this.dialog.open && visit === this.visit) {
          this.result.replaceChildren(); const reward = action === "brew" ? R.get(potionId) : null;
          const prizeImage = img(reward?.image || "assets/currencies/ether/arena-drop.webp?art=20261123-interface-art");
          prizeImage.alt = prizeImage.title = reward?.name || "Концентрированный эфир";
          this.result.append(el("h2", "", "Получено"), prizeImage,
            el("strong", "", "× " + (result.brew?.yield ?? reward?.yield ?? 10)), button("Продолжить", () => this.closeResult()));
          this.result.hidden = false; this.overlay(); this.result.querySelector("button").focus({ preventScroll: true });
        }
      } catch (e) {
        const text = e.name === "AbortError" ? "Ответ задерживается. Повтори действие с тем же номером." : e.message;
        this.notice.textContent = text;
      }
      finally { clearTimeout(timeout); this.busy = false; this.sync(); }
    }
  }
  window.KillexAlchemyUI = AlchemyUI;
})();
