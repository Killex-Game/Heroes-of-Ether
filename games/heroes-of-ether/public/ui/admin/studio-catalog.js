"use strict";
(() => {
  const labels = {exchange:"Обменник", booster:"Магазин бустеров", gift:"Подарки"};
  const currencies = {coins:"Монеты", crystals:"Кристаллы", bucks:"Эфир", boosters:"Бустеры"};
  const days = ["Понедельник","Вторник","Среда","Четверг","Пятница","Суббота","Воскресенье"];
  const node = (tag, text, cls) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (cls) element.className = cls;
    return element;
  };
  const button = (text, click) => {
    const b = node("button", text);
    b.type = "button"; b.onclick = click;
    return b;
  };
  function select(options, value) {
    const el = node("select");
    for (const [key, title] of options) el.add(new Option(title, key));
    el.value = value;
    return el;
  }
  function field(parent, title, el) {
    const label = node("label", title);
    el.setAttribute("aria-label",title);
    label.append(el); parent.append(label);
    return el;
  }
  function number(value, max) {
    const el = node("input"); el.type = "number"; el.required = true;
    el.min = 1; el.max = max; el.step = 1; el.value = value;
    return el;
  }
  function textInput(value, max) {
    const el = node("input"); el.type = "text"; el.value = value; el.maxLength = max;
    el.required = true;
    return el;
  }
  class StudioCatalog {
    constructor({api, root}) {
      this.api = api; this.root = root; this.generation = 0;
      this.domain = "exchange"; this.search = "";
    }
    lock() {
      this.generation++; this.data = null; this.selected = null; this.pending = null;
      this.busy = this.dirty = false; this.search = ""; this.root.replaceChildren();
    }
    async show(force = false) {
      if (this.busy || (!force && this.data)) return;
      if (this.dirty && !window.confirm("Отменить изменения и загрузить каталог?")) return;
      const generation = ++this.generation;
      this.busy = true;
      try {
        const data = await this.api("studio-catalog");
        if (this.generation !== generation) return;
        this.data = data; this.dirty = false; this.pending = null; this.draw();
      } catch (error) {
        if (this.generation !== generation) return;
        if (this.status?.isConnected) this.status.textContent = error.message;
        else this.root.replaceChildren(node("p",error.message),button("Повторить", () => this.show(true)));
      } finally { if (this.generation === generation) this.busy = false; }
    }
    discard() {
      return !this.busy && (!this.dirty || window.confirm("Отменить несохранённые изменения?"));
    }
    draw() {
      this.root.replaceChildren();
      const head = node("div",undefined,"friday-heading");
      head.append(node("h3","Каталог игры"),button("Обновить каталог",() => this.show(true)));
      const bar = node("div",undefined,"friday-fields");
      const domain = field(bar,"Раздел",select(Object.entries(labels),this.domain));
      domain.onchange = () => {
        if (!this.discard()) { domain.value = this.domain; return; }
        this.domain = domain.value; this.search = ""; this.selected = null; this.dirty = false; this.draw();
      };
      const search = node("input"); search.type = "search"; search.value = this.search;
      field(bar,"Найти по названию или ID",search);
      this.status = node("p",undefined,"friday-message"); this.status.setAttribute("role","status");
      this.root.append(head,bar,this.status);
      const layout = node("div",undefined,"friday-columns");
      const list = node("section",undefined,"friday-editor"), area = node("section",undefined,"friday-editor");
      layout.append(list,area); this.root.append(layout);
      const rows = this.data.groups[this.domain];
      const choose = id => {
        if (!this.discard()) return;
        this.selected = id; this.dirty = false; this.pending = null;
        renderList(); this.editor(area,rows.find(item => item.id === id));
      };
      const renderList = () => {
        list.replaceChildren();
        const matches = rows.filter(row => (row.name + " " + row.id).toLocaleLowerCase("ru").includes(this.search.trim().toLocaleLowerCase("ru")));
        if (this.domain !== "booster") list.append(button(this.domain === "gift" ? "Создать подарок" : "Создать предложение",() => choose("new")));
        const picker = node("select"); picker.size = Math.min(12,Math.max(3,matches.length));
        picker.setAttribute("aria-label","Товары раздела");
        for (const row of matches) picker.add(new Option(row.name + (row.hidden ? " - снято" : ""),row.id));
        picker.value = this.selected || "";
        picker.onchange = () => { const id = picker.value; picker.value = this.selected || ""; choose(id); };
        if (matches.length) list.append(picker);
        else list.append(node("p","Совпадений нет."));
      };
      search.oninput = () => { this.search = search.value; renderList(); };
      if (this.selected !== "new" && !rows.some(row => row.id === this.selected)) this.selected = rows[0]?.id || null;
      renderList(); this.editor(area,rows.find(item => item.id === this.selected));
    }
    editor(area, item) {
      area.replaceChildren();
      const domain = this.domain, isNew = !item && this.selected === "new";
      if (!item && !isNew) return;
      area.append(node("h4",isNew ? (domain === "gift" ? "Новый декоративный подарок" : "Новое предложение") : item.name));
      if (item) area.append(node("p",item.id + " - " + (item.hidden ? "Снято с продажи" : "В продаже"),"muted identifier"));
      const form = node("form",undefined,"friday-form"); area.append(form);
      const newGift = domain === "gift" && isNew;
      const name = domain === "exchange" || newGift ? field(form,"Название",textInput(item?.name || "",80)) : null;
      let icon, description;
      if (newGift || (domain === "gift" && item.custom)) {
        const art = this.data.giftIcons;
        const preview = node("img"); preview.width = preview.height = 64; preview.alt = "";
        if (isNew) {
          description = field(form,"Описание подарка",textInput("Декоративный подарок.",240));
          icon = field(form,"Иконка",select(art.map(g => [g.id,g.name]),art[0].id));
          icon.onchange = () => { preview.src = "/" + art.find(g => g.id === icon.value).icon; };
          icon.onchange();
          form.append(node("p","Название, описание и рисунок сохранятся в истории подарков.","muted"));
        } else {
          preview.src = "/" + art.find(g => g.id === item.iconId).icon;
          form.append(node("p",item.description));
        }
        form.append(preview);
      }
      const pricing = node("div",undefined,"friday-fields"); form.append(pricing);
      const currency = field(pricing,"Валюта",select(Object.entries(currencies).filter(([id]) => id !== "boosters" || domain === "exchange"),item?.currency || "coins"));
      const price = field(pricing,domain === "booster" ? "Цена за 10 шт." : "Цена",number(item?.price ?? 10,1000000));
      const purchaseLevel = domain === "booster" ? field(form,"Уровень покупки",number(item.purchaseLevel,1000)) : null;
      let weekday, list;
      if (domain === "exchange") {
        weekday = field(form,"Когда показывать",select([[-1,"Каждый день"],...days.map((day,i) => [i,day])],item?.weekday ?? -1));
        form.append(node("h4","Состав предложения"));
        list = node("div",undefined,"friday-rewards"); form.append(list);
        const options = this.data.rewards.map(r => [r.id,r.name]);
        const add = (id, amount) => {
          const row = node("div",undefined,"friday-reward"), reward = select(options,id), count = number(amount,1000000);
          reward.setAttribute("aria-label","Награда"); count.setAttribute("aria-label","Количество награды");
          row.append(reward,count,button("Убрать",() => { row.remove(); this.dirty = true; update(); }));
          list.append(row);
        };
        for (const r of item?.rewards || [{id:"freeze",amount:10}]) add(r.id,r.amount);
        const append = button("Добавить награду",() => {
          const used = new Set([...list.querySelectorAll("select")].map(s => s.value));
          const next = options.find(([id]) => !used.has(id));
          if (next) { add(next[0],1); this.dirty = true; update(); }
        });
        const update = () => {
          append.disabled = list.children.length >= 8;
          for (const remove of list.querySelectorAll("button")) remove.disabled = list.children.length <= 1;
        };
        form.append(append); update();
      }
      const reason = field(form,"Причина для журнала",textInput("",500)); reason.minLength = 3;
      const controls = node("div",undefined,"friday-fields");
      const save = node("button",isNew ? "Опубликовать" : "Сохранить изменения"); save.type = "submit";
      controls.append(save); form.append(controls);
      const action = (kind, values) => {
        if (!reason.reportValidity()) return;
        this.save({action:kind, domain, ...(item && {id:item.id}), ...(values && {values}), reason:reason.value});
      };
      form.oninput = form.onchange = () => { this.dirty = true; };
      form.onsubmit = event => {
        event.preventDefault();
        const values = {price:Number(price.value), currency:currency.value};
        if (domain === "booster") values.purchaseLevel = Number(purchaseLevel.value);
        if (newGift) Object.assign(values,{name:name.value,iconId:icon.value,description:description.value});
        if (domain === "exchange") Object.assign(values,{name:name.value, weekday:Number(weekday.value),
          rewards:[...list.children].map(row => ({id:row.querySelector("select").value, amount:Number(row.querySelector("input").value)}))});
        action(isNew ? "create" : "edit", values);
      };
      if (item) controls.append(button(item.hidden ? "Вернуть в продажу" : "Снять с продажи",() => action(item.hidden ? "restore" : "hide")));
      if (domain === "exchange" && item?.custom) controls.append(button("Удалить предложение",() => {
        if (reason.reportValidity() && window.confirm("Удалить предложение «" + item.name + "»?")) action("delete");
      }));
    }
    async save(command) {
      if (this.busy) return;
      const generation = this.generation, body = {...command, revision:this.data.revision}, signature = JSON.stringify(body);
      if (this.pending?.signature !== signature) this.pending = {signature, requestId:window.KillexRequestIds.create()};
      const controls = [...this.root.querySelectorAll("button,input,select")].map(el => [el,el.disabled]);
      controls.forEach(([el]) => { el.disabled = true; });
      this.status.textContent = "Сохранение…"; this.busy = true;
      try {
        const data = await this.api("studio-catalog",{...body, requestId:this.pending.requestId});
        if (generation !== this.generation) return;
        this.data = data; this.pending = null; this.dirty = false;
        this.selected = command.action === "delete" ? null : data.itemId;
        if (command.action === "create") this.search = "";
        this.draw(); this.status.textContent = "Сохранено. Изменения действуют в игре.";
      } catch (error) { if (generation === this.generation) this.status.textContent = error.message; }
      finally {
        if (generation === this.generation) this.busy = false;
        controls.forEach(([el,disabled]) => { el.disabled = disabled; });
      }
    }
  }
  window.KillexStudioCatalog = StudioCatalog;
})();
