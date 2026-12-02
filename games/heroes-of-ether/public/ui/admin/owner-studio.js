"use strict";
(() => {
  const byId = id => document.getElementById(id);
  const node = (tag, text) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  class OwnerStudio {
    constructor({ api, navigate, grants }) {
      this.api = api;
      this.navigate = navigate;
      this.version = 0;
      this.session = 0;
      this.noticeRequest = 0;
      this.roots = Object.fromEntries(["Players", "Catalog", "Mechanics", "Physics", "Boosters", "Accessories", "Recipes", "Rooms", "Editors"]
        .map(name => [name.toLowerCase(), byId("studio" + name)]));
      this.components = {
        players: new window.KillexStudioPlayers({ api, root: this.roots.players }),
        catalog: new window.KillexStudioCatalog({ api, root: this.roots.catalog }),
        mechanics: new window.KillexStudioMechanics({ api, root: this.roots.mechanics }),
        physics: new window.KillexStudioMechanics({ api, root: this.roots.physics, panel:"physics" }),
        boosters: new window.KillexStudioMechanics({ api, root: this.roots.boosters, panel:"boosters" }),
        accessories: new window.KillexStudioAccessories({ api, root: this.roots.accessories }),
        recipes: new window.KillexStudioRecipes({ api, root: this.roots.recipes }),
      };
      this.active = "players";
      for (const button of document.querySelectorAll("[data-studio]"))
        button.onclick = () => { this.active = button.dataset.studio; this.show(); };
      byId("studioGameGrants").onclick = grants;
      byId("studioRestartOpen").onclick = () => this.go("rooms");
      document.addEventListener("visibilitychange", () => {
        if (this.authorized && !document.hidden) this.checkNotice();
      });
    }
    ready() {
      if (this.authorized) return;
      this.authorized = true;
      this.checkNotice();
      this.timer = setInterval(() => {
        if (this.authorized && !document.hidden) this.checkNotice();
      }, 60000);
    }
    lock() {
      this.authorized = false;
      this.session++;
      this.version++;
      this.noticeRequest++;
      clearInterval(this.timer);
      for (const panel of Object.values(this.components)) panel.lock();
      this.roots.rooms.replaceChildren();
      byId("studioRestartNotice").hidden = true;
      byId("studioRestartText").textContent = "";
      this.active = "players";
      this.playerId = null;
    }
    go(section, id) {
      if (!this.authorized || !Object.hasOwn(this.roots, section)) return;
      this.active = section;
      this.playerId = id;
      this.navigate("studio");
    }
    show() {
      if (!this.authorized) return;
      const key = this.active;
      for (const [name, root] of Object.entries(this.roots)) root.hidden = name !== key;
      for (const b of document.querySelectorAll("[data-studio]"))
        b.setAttribute("aria-pressed", String(b.dataset.studio === key));
      const version = ++this.version;
      if (key === "rooms") {
        this.roots.rooms.replaceChildren(node("p", "Загружаем правила обычных арен…"));
        this.loadRooms(version);
      } else if (this.components[key]) {
        this.components[key].show(this.playerId);
      }
      this.playerId = null;
    }
    notice(value) {
      const banner = byId("studioRestartNotice");
      banner.hidden = !value.restartRequired && !value.needsCorrection;
      banner.querySelector("strong").textContent = value.needsCorrection ? "Проверь сохранённые правила арен" : "Требуется перезапуск игры";
      const message = value.needsCorrection ? "Измени пределы с учётом новой конфигурации сервера или верни настройки сервера." : value.restartRequired ? value.fields.filter(([key]) => value.pending.includes(key))
        .map(([key, name]) => name + " (" + value.active[key] + " → " + value.desired[key] + ")").join(", ") : "";
      if (byId("studioRestartText").textContent !== message) byId("studioRestartText").textContent = message;
    }
    async checkNotice() {
      const request = ++this.noticeRequest;
      try {
        const value = await this.api("studio-rooms");
        if (this.authorized && request === this.noticeRequest) this.notice(value);
      } catch { /* Keep a pending restart visible while the game is unavailable. */ }
    }
    async loadRooms(version) {
      let data;
      try { data = await this.api("studio-rooms"); }
      catch (error) {
        if (version === this.version && this.authorized) this.roots.rooms.replaceChildren(node("p", error.message));
        return;
      }
      if (version !== this.version || !this.authorized) return;
      this.notice(data);
      const root = this.roots.rooms;
      root.replaceChildren(node("h3", "Правила обычных арен"), node("p",
        "Действующий сервер использует значения из колонки «В игре». Сохранённые настройки вступят в силу при следующем запуске."));
      const form = node("form"), grid = node("div"), fields = new Map(), session = this.session;
      grid.className = "studio-config-grid";
      grid.append(node("strong", "Правило"), node("strong", "В игре"), node("strong", "После запуска"));
      for (const [key, title, min, max] of data.fields) {
        const label = node("label", title), input = node("input");
        input.type = "number"; input.required = true; input.min = min; input.max = max; input.step = 1;
        input.value = data.desired[key]; input.id = "studio-room-" + key;
        label.htmlFor = input.id; fields.set(key, input);
        grid.append(label, node("span", String(data.active[key])), input);
      }
      const why = node("label", "Причина правки"), reason = node("input");
      reason.required = true; reason.minLength = 3; reason.maxLength = 500; why.append(reason);
      const status = node("p"); status.setAttribute("role", "status");
      const save = node("button", "Сохранить"), reset = node("button", "Вернуть настройки сервера"), actions = node("div");
      save.type = "submit"; save.className = "primary"; reset.type = "button"; reset.disabled = !data.customized;
      actions.className = "studio-actions"; actions.append(reset, save);
      let busy = false, pending, fingerprint;
      const submit = async action => {
        if (busy || !reason.reportValidity() || action === "save" && !form.reportValidity()) return;
        const body = { action, reason: reason.value.trim(), revision: data.revision };
        if (action === "save") body.values = Object.fromEntries([...fields].map(([k, input]) => [k, input.valueAsNumber]));
        const signature = JSON.stringify(body);
        if (signature !== fingerprint) { pending = window.KillexRequestIds.create(); fingerprint = signature; }
        busy = true;
        save.disabled = reset.disabled = true;
        try {
          const next = await this.api("studio-rooms", { ...body, requestId: pending });
          if (!this.authorized || this.session !== session) return;
          this.noticeRequest++; this.notice(next);
          if (version !== this.version) return;
          data = next; pending = fingerprint = null;
          for (const [key, input] of fields) input.value = next.desired[key];
          reason.value = "";
          status.textContent = next.restartRequired ? "Сохранено. Требуется плановый перезапуск игры." : "Сохранено. В игре уже действуют эти значения.";
        } catch (error) { status.textContent = error.message; }
        finally { busy = false; save.disabled = false; reset.disabled = !data.customized; }
      };
      form.onsubmit = event => { event.preventDefault(); submit("save"); };
      reset.onclick = () => submit("reset");
      form.append(grid, why, actions, status); root.append(form);
    }
  }
  window.KillexOwnerStudio = OwnerStudio;
})();
