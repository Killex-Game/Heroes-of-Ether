"use strict";
(() => {
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const btn = (label, action, disabled = false) => {
    const b = el("button", label);
    b.type = "button"; b.onclick = action; b.disabled = disabled;
    return b;
  };
  const fmt = n => typeof n === "number" ? n.toLocaleString("ru-RU") : String(n ?? "");
  const date = n => n ? new Date(n).toLocaleString("ru-RU") : "Нет";
  const shown = (v, field) => field.options ? field.options[v] : field.format === "date" ? date(v) : field.format === "grant" ? (v ? "Выдано" : "Нет выдачи") : fmt(v);
  function localInput(t) {
    if (!t) return "";
    const d = new Date(t), two = n => String(n).padStart(2, "0");
    return String(d.getFullYear()).padStart(4, "0") + "-" + two(d.getMonth()+1) + "-" + two(d.getDate()) +
      "T" + two(d.getHours()) + ":" + two(d.getMinutes()) + ":" + two(d.getSeconds()) + "." + String(d.getMilliseconds()).padStart(3, "0");
  }
  const opt = (value, text) => { const o = el("option", text); o.value = value; return o; };
  const label = (text, input) => {
    const l = el("label", text);
    input.setAttribute("aria-label", text);
    l.append(input);
    return l;
  };
  const textBox = (type, name) => { const i = el("input"); i.type = type; i.name = name; return i; };
  const query = params => new URLSearchParams(params).toString();
  class KillexStudioPlayers {
    constructor({ api, root }) { this.api = api; this.root = root; this.lock(); }
    lock() {
      this.epoch = (this.epoch || 0) + 1;
      this.searchSeq = this.playerSeq = this.logSeq = 0;
      this.target = this.data = this.pending = null;
      this.page = 1; this.q = ""; this.group = ""; this.field = ""; this.tab = "Параметры"; this.logPage = 1;
      this.ready = this.saving = false;
      this.root.replaceChildren();
    }
    async show(id) {
      if (!this.ready) {
        this.ready = true;
        this.root.classList.add("studio-players");
        const form = el("form", undefined, "studio-player-search");
        this.search = textBox("search", "q"); this.search.maxLength = 64; this.search.value = this.q;
        this.search.placeholder = "Ник или ID";
        const submit = el("button", "Найти"); submit.type = "submit";
        form.append(label("Поиск игрока", this.search), submit);
        form.onsubmit = event => { event.preventDefault(); this.q = this.search.value.trim(); this.page = 1; this.list(); };
        const layout = el("div", undefined, "studio-player-layout"), directory = el("div", undefined, "studio-player-directory");
        this.results = el("div"); this.card = el("section", "Выбери игрока из списка.");
        this.card.className = "studio-player-card";
        directory.append(form, this.results); layout.append(directory, this.card); this.root.append(layout);
        await Promise.all([this.list(), id ? this.choose(id) : Promise.resolve()]);
        return;
      }
      if (id && (id !== this.target || !this.data)) await this.choose(id);
    }
    async list() {
      const epoch = this.epoch, seq = ++this.searchSeq;
      this.results.textContent = "Поиск игроков…";
      try {
        const data = await this.api("players?" + query({q: this.q, page: this.page}));
        if (epoch !== this.epoch || seq !== this.searchSeq) return;
        this.page = data.page;
        const rows = el("div", undefined, "studio-player-list");
        for (const p of data.players) {
          const b = btn("", () => this.choose(p.id));
          b.dataset.player = p.id;
          b.setAttribute("aria-pressed", String(p.id === this.target));
          b.append(el("strong", p.name), el("small", (p.inArena ? "Арена" : p.online ? "В сети" : "Не в сети") + " - ур. " + fmt(p.level)));
          rows.append(b);
        }
        if (!data.players.length) rows.append(el("p", "Игроков по этому запросу нет."));
        this.results.replaceChildren(el("p", "Игроков - " + fmt(data.total), "muted"), rows,
          this.pager(data, page => { this.page = page; this.list(); }));
      } catch (e) { if (epoch === this.epoch && seq === this.searchSeq) this.results.replaceChildren(el("p", e.message), btn("Повторить поиск", () => this.list())); }
    }
    pager(data, change) {
      const nav = el("div", undefined, "studio-player-pager");
      nav.append(btn("Назад", () => change(data.page - 1), data.page <= 1),
        el("span", data.page + " / " + data.pages), btn("Далее", () => change(data.page + 1), data.page >= data.pages));
      return nav;
    }
    async choose(id, message = "") {
      const epoch = this.epoch, seq = ++this.playerSeq;
      this.logSeq++;
      if (id !== this.target) {
        this.group = this.field = ""; this.tab = "Параметры"; this.logPage = 1;
      }
      this.pending = this.data = null; this.saving = false; this.target = id;
      for (const b of this.results.querySelectorAll("[data-player]")) b.setAttribute("aria-pressed", String(b.dataset.player === id));
      this.card.textContent = "Загрузка карточки…";
      try {
        const p = await this.api("studio-player?" + query({id}));
        if (epoch !== this.epoch || seq !== this.playerSeq) return;
        this.data = p;
        this.render(message);
      } catch (e) { if (epoch === this.epoch && seq === this.playerSeq) this.card.replaceChildren(el("p", e.message), btn("Обновить карточку", () => this.choose(id))); }
    }
    render(message = "") {
      const p = this.data;
      const heading = el("div", undefined, "studio-player-heading"), title = el("div");
      const status = p.inArena ? (p.onlineLocation || "На арене") : p.online ? (p.onlineLocation || "В сети") : "Не в сети";
      title.append(el("h3", p.name), el("small", p.id), el("p", [status, "Ур. " + fmt(p.level), p.clan, p.ban && "Заблокирован"].filter(Boolean).join(" - ")));
      heading.append(title, btn("Обновить", () => this.choose(p.id)));
      const tabs = el("nav", undefined, "studio-player-tabs");
      for (const name of ["Параметры", "Профиль и достижения", "Транзакции", "Журнал правок", "Обращения"]) {
        const b = btn(name, () => {
          if (this.saving) return;
          this.tab = name; this.logPage = 1; this.logSeq++; this.pending = null; this.render();
        });
        b.setAttribute("aria-pressed", String(this.tab === name)); tabs.append(b);
      }
      this.status = el("p", message, "studio-player-status"); this.status.setAttribute("role", "status");
      this.pane = el("div", undefined, "studio-player-pane");
      const balances = el("dl", undefined, "studio-player-balances");
      for (const id of ["wallet.coins", "wallet.crystals", "wallet.bucks", "natural", "greatness", "tickets"]) {
        const field = p.fields.find(f => f.id === id);
        const item = el("div");
        item.append(el("dt", field.label), el("dd", fmt(field.value))); balances.append(item);
      }
      this.card.replaceChildren(heading, balances, tabs, this.status, this.pane);
      if (this.tab === "Параметры") this.editor();
      else if (this.tab === "Профиль и достижения") this.facts();
      else if (this.tab === "Обращения") this.feedback();
      else this.history();
    }
    facts() {
      const groups = Map.groupBy(this.data.facts, item => item.group);
      for (const [name, items] of groups) {
        const block = el("details"); block.open = name === "Профиль";
        const dl = el("dl", undefined, "studio-player-facts");
        for (const item of items) dl.append(el("dt", item.label + (item.at ? " - " + date(item.at) : "")), el("dd", shown(item.value, item)));
        block.append(el("summary", name + " (" + items.length + ")"), dl); this.pane.append(block);
      }
    }
    options() {
      const p = this.data;
      const fields = [...p.fields, {id: "rename", label: "Ник", group: "Профиль и доступ", value: p.name, type: "text"}];
      if (p.ban) fields.push({id: "unban", label: "Снять блокировку", group: "Профиль и доступ", value: p.ban.reason, type: "action"});
      else if (!p.isOwner) fields.push({id: "ban", label: "Заблокировать", group: "Профиль и доступ", value: "Без блокировки", type: "ban"});
      for (const skin of p.ownerGiftSkins.filter(s => !s.owned))
        fields.push({id: "avatarGift." + skin.id, label: skin.name, group: "Подарочные аватары", value: "Нет", type: "action"});
      return fields;
    }
    editor() {
      const p = this.data, fields = this.options(), groups = [...new Set(fields.map(x => x.group))];
      const group = el("select"); group.append(...groups.map(s => opt(s, s)));
      if (groups.includes(this.group)) group.value = this.group;
      this.group = group.value;
      const rows = fields.filter(x => x.group === this.group);
      const key = el("select"); key.append(...rows.map(s => opt(s.id, s.label)));
      if (rows.some(s => s.id === this.field)) key.value = this.field;
      const field = rows.find(s => s.id === key.value);
      this.field = field.id;
      const update = () => { this.pending = null; this.status.textContent = ""; this.pane.replaceChildren(); this.editor(); };
      group.onchange = () => { this.group = group.value; this.field = ""; update(); };
      key.onchange = () => { this.field = key.value; update(); };
      const form = el("form", undefined, "studio-player-editor");
      form.append(label("Раздел", group), label("Параметр", key));
      const old = el("p", "Сейчас - " + shown(field.value, field), "studio-player-current");
      const input = field.format === "grant" || field.options ? el("select") : textBox(field.type === "text" ? "text" : field.format === "date" ? "datetime-local" : "number", "value");
      if (field.format === "grant") { input.name = "value"; input.append(opt("0", "Снять выдачу"), opt("1", "Выдать")); }
      if (field.options) { input.name = "value"; input.append(...field.options.map((text, i) => opt(i, text))); }
      if (field.type === "text") { input.maxLength = 16; input.value = field.value; }
      else if (field.format === "date") { input.step = "0.001"; input.value = localInput(field.value); }
      else { input.step = "1"; input.min = field.type === "ban" ? 1 : field.min || 0; input.max = field.type === "ban" ? 525600 : field.max ?? Number.MAX_SAFE_INTEGER; input.value = field.type === "ban" ? "60" : field.value; }
      input.required = field.format !== "date" && field.type !== "ban" && field.type !== "action";
      const reason = el("textarea"); reason.name = "reason"; reason.minLength = 3; reason.maxLength = 500; reason.required = true; reason.rows = 2;
      const submit = el("button", "Проверить правку"); submit.type = "submit";
      const blocked = (p.inArena || p.pendingArena) && !["ban","unban"].includes(field.id);
      submit.disabled = !!blocked;
      form.append(old);
      if (field.type !== "action") form.append(label(field.type === "ban" ? "Срок в минутах (пусто - бессрочно)" :
        field.format === "date" ? "Новый срок (пусто - отключить)" : "Новое значение", input));
      form.append(label("Причина изменения", reason), submit);
      if (blocked) form.append(el("p", "Правка доступна после выхода с арены и сохранения боя."));
      const review = el("div", undefined, "studio-player-review"); form.append(review);
      form.onsubmit = e => {
        e.preventDefault();
        const body = { requestId: window.KillexRequestIds.create(), targetId: p.id, revision: p.revision, reason: reason.value.trim() };
        if (body.reason.length < 3) { this.status.textContent = "Укажи причину от трёх символов."; return; }
        let next;
        if (field.id === "ban" || field.id === "unban") {
          body.action = field.id; body.moderationRevision = p.moderationRevision;
          if (body.action === "ban") body.minutes = input.value ? Number(input.value) : null;
          next = body.action === "unban" ? "Без блокировки" : body.minutes ? body.minutes + " мин." : "Бессрочно";
        } else if (field.id === "rename") { body.action = "rename"; next = body.name = input.value.trim(); }
        else if (field.id.startsWith("avatarGift.")) { body.action = "avatarGift"; body.skinId = field.id.slice("avatarGift.".length); next = "Выдан"; }
        else {
          body.action = "studioSet"; body.field = field.id;
          body.value = field.format === "date" ? (input.value ? new Date(input.value).getTime() : 0) : Number(input.value);
          if (!Number.isSafeInteger(body.value) || body.value < 0) { this.status.textContent = "Проверь новое значение."; return; }
          next = shown(body.value, field);
        }
        this.pending = body;
        for (const control of [input, reason, group, key, submit]) control.disabled = true;
        const confirm = btn("Подтвердить", async () => {
          if (this.pending !== body || this.saving) return;
          const epoch = this.epoch, seq = this.playerSeq;
          this.saving = true; confirm.disabled = cancel.disabled = true; this.status.textContent = "Сохранение…";
          try {
            const result = await this.api("action", body);
            if (this.epoch !== epoch || this.playerSeq !== seq) return;
            await this.choose(p.id, (result.duplicate ? "Правка уже сохранена." : "Правка сохранена.") + " Запись - " + result.eventId);
          } catch (err) {
            if (this.epoch !== epoch || this.playerSeq !== seq) return;
            this.saving = false; this.status.textContent = err.message;
            if (err.status >= 400 && err.status < 500) {
              this.pending = null; review.replaceChildren(btn("Обновить карточку", () => this.choose(p.id)));
            } else {
              confirm.disabled = cancel.disabled = false; confirm.textContent = "Проверить и повторить";
            }
          }
        });
        const cancel = btn("Отменить", () => { this.pending = null; update(); });
        review.replaceChildren(el("strong", p.name + " - " + field.label), el("p", shown(field.value, field) + " → " + next),
          el("p", body.reason), confirm, cancel);
        confirm.focus();
      };
      const overview = el("details"), dl = el("dl", undefined, "studio-player-facts");
      overview.append(el("summary", "Все значения раздела"), dl);
      for (const item of rows) dl.append(el("dt", item.label), el("dd", shown(item.value, item)));
      this.pane.append(form, overview);
    }
    async feedback() {
      const epoch = this.epoch, seq = ++this.logSeq;
      this.pane.textContent = "Загрузка обращений…";
      try {
        const list = await this.api("feedback?" + query({playerId: this.data.id, page: this.logPage}));
        if (epoch !== this.epoch || seq !== this.logSeq) return;
        if (list.playerId !== this.data.id) throw Error("Служба отзывов ещё не поддерживает выбор игрока.");
        this.pane.replaceChildren();
        for (const row of list.items) {
          const article = el("article", undefined, "audit-entry");
          article.append(el("strong", "№ " + row.number + " - " + (row.status === "new" ? "Новое" : "Обработано")),
            el("p", date(row.createdAt)), el("p", row.text));
          this.pane.append(article);
        }
        if (!list.items.length) this.pane.append(el("p", "У игрока пока нет обращений."));
        this.pane.append(this.pager(list, page => { this.logPage = page; this.feedback(); }));
      } catch (e) { if (epoch === this.epoch && seq === this.logSeq) this.pane.replaceChildren(el("p", e.message), btn("Повторить", () => this.feedback())); }
    }
    async history() {
      const p = this.data, epoch = this.epoch, seq = ++this.logSeq, isAudit = this.tab === "Журнал правок";
      const args = {targetId: p.id, page: this.logPage}; if (isAudit) args.source = "actions";
      this.pane.textContent = "Загрузка записей…";
      try {
        const data = await this.api((isAudit ? "audit?" : "transactions?") + query(args));
        if (this.epoch !== epoch || this.logSeq !== seq) return;
        this.pane.replaceChildren();
        const words = {coins: "Монеты", crystals: "Кристаллы", bucks: "Эфир", vipUntil: "VIP до", premiumUntil: "Premium до"};
        for (const row of data.entries) {
          const article = el("article", undefined, "audit-entry");
          article.append(el("strong", row.label), el("p", date(row.at) + (row.actorName ? " - " + row.actorName : "")));
          if (row.reason || row.detail) article.append(el("p", row.reason || row.detail));
          if (row.action === "rename") article.append(el("p", row.before + " → " + row.after));
          if (row.before && row.after && typeof row.after === "object") for (const [k, v] of Object.entries(row.after)) {
            const old = row.before[k];
            if (typeof v !== "number" || old === v || typeof old !== "number") continue;
            const disp = k.endsWith("Until") ? date : fmt;
            article.append(el("p", (words[k] || p.fields.find(f => f.id === k || f.id === "inventory." + k)?.label || k) + " - " + disp(old) + " → " + disp(v)));
          }
          article.append(el("small", row.id)); this.pane.append(article);
        }
        if (!data.entries.length) this.pane.append(el("p", "Записей пока нет."));
        this.pane.append(this.pager(data, page => { this.logPage = page; this.history(); }));
      } catch (e) { if (this.epoch === epoch && this.logSeq === seq) this.pane.replaceChildren(el("p", e.message), btn("Повторить", () => this.history())); }
    }
  }
  window.KillexStudioPlayers = KillexStudioPlayers;
})();
