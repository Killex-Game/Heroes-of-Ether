"use strict";
(() => {
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (label, action) => {
    const b = el("button","sf-button",label); b.type = "button"; b.onclick = action; return b;
  };
  const picture = src => { const img = el("img"); img.src = window.KillexArtRevision.url(src); img.alt = ""; return img; };
  const units = {coins:"монет", crystals:"кристаллов"};
  class BoosterExchange {
    constructor(updateProfile) {
      this.updateProfile = updateProfile;
      this.selected = new Map(); this.visit = 0;
      const dialog = this.dialog = el("dialog","booster-dialog exchange-dialog");
      dialog.id = "boosterExchangeDialog"; dialog.setAttribute("aria-labelledby","exchangeTitle");
      const head = el("header","booster-heading"), title = el("h2","","Обменник");
      title.id = "exchangeTitle";
      const close = button("×", () => dialog.close()); close.className = "booster-close";
      close.setAttribute("aria-label","Закрыть обменник"); head.append(title,close);
      this.body = el("div","exchange-body"); this.status = el("p","exchange-status");
      this.status.setAttribute("role","status");
      this.countdown = el("div","exchange-countdown");
      this.remaining = el("time"); this.remaining.setAttribute("aria-live","off");
      this.countdown.append(picture("assets/exchange/portrait-v1/time.webp"), this.remaining);
      this.countdown.hidden = true;
      dialog.append(head,this.countdown,this.body,this.status); document.body.append(dialog);
      document.getElementById("boosterExchangeButton").onclick = () => this.open();
      dialog.onclose = () => { ++this.visit; clearTimeout(this.timer); };
      document.addEventListener("visibilitychange", () => {
        clearTimeout(this.timer);
        if (!document.hidden && dialog.open && this.data) this.tick();
      });
    }
    tick() {
      clearTimeout(this.timer);
      if (!this.dialog.open || document.hidden || !this.data) return;
      const ms = this.deadline - performance.now();
      const secs = Math.max(0, Math.ceil(ms / 1000));
      const fields = [Math.floor(secs / 3600), Math.floor(secs / 60) % 60, secs % 60];
      this.remaining.textContent = "До смены предложений " + fields.map(n => String(n).padStart(2,"0")).join(":");
      this.remaining.dateTime = "PT" + secs + "S";
      this.countdown.hidden = false;
      if (secs === 0) { if (!this.busy && !this.loading) this.load(); return; }
      this.timer = setTimeout(() => this.tick(), Math.max(30, ms - (secs - 1) * 1000 + 5));
    }
    async open() {
      this.active = null; this.selected.clear(); this.status.textContent = "";
      window.KillexWindows.open(this.dialog); await this.load();
    }
    async load() {
      const visit = ++this.visit; this.loading = true;
      clearTimeout(this.timer);
      try {
        const res = await fetch("/api/exchange",{cache:"no-store",signal:AbortSignal.timeout(10000)});
        const data = await res.json();
        if (visit !== this.visit || !this.dialog.open) return;
        if (!res.ok) throw Error(data.error || "Не удалось загрузить обменник.");
        if (data.day !== this.data?.day) { this.active = null; this.selected.clear(); }
        if (data.playerId !== this.data?.playerId) {
          this.pending = null;
          this.storageKey = window.KillexPlatform.storageKey(":exchange:") + data.playerId;
          try { this.pending = JSON.parse(sessionStorage.getItem(this.storageKey)); } catch {}
        }
        if (this.pending) this.active = this.pending.offerId;
        this.data = data;
        this.deadline = performance.now() + Math.max(0, data.until - data.serverTime);
        this.tick();
        this.render();
      } catch (error) {
        if (visit !== this.visit || !this.dialog.open) return;
        this.body.replaceChildren(button("Обновить",()=>this.load()));
        this.status.textContent = error.message; this.countdown.hidden = true;
      } finally { if (visit === this.visit) this.loading = false; }
    }
    render() {
      const data = this.data;
      if (!data) return;
      const offers = el("div","exchange-offers");
      for (const item of data.offers) {
        const tile = button("", () => {
          if (this.busy || this.pending) return;
          this.active = item.id; this.selected.clear(); this.status.textContent = ""; this.render();
        });
        tile.className = "sf-tab exchange-offer";
        tile.setAttribute("aria-pressed",String(this.active === item.id));
        const price = item.cost.amount + " " + (units[item.cost.currency] || "бустеров");
        const art = el("span","exchange-offer-art");
        const rewards = item.artwork || [{icon:item.icon,count:1}];
        for (const reward of rewards) {
          const part = el("span","exchange-item-art");
          part.append(picture(reward.icon));
          if (reward.count > 1) part.append(el("span","exchange-item-count","×"+reward.count));
          art.append(part);
        }
        tile.append(art,el("strong","",item.name),el("small","",price));
        offers.append(tile);
      }
      const item = data.offers.find(o => o.id === this.active) || data.offers[0];
      if (!this.active) offers.firstChild.setAttribute("aria-pressed","true");
      const details = el("section","exchange-detail");
      details.append(el("h3","",item.name),el("p","exchange-description",item.description));
      if (item.chances) {
        const list = el("details"), title = el("summary","","Шансы выпадения"); list.append(title);
        for (const prize of item.chances) list.append(el("div","exchange-chance",prize.chance+"% · "+prize.label));
        details.append(list);
      }
      const amount = item.cost.amount, currency = item.cost.currency;
      const cost = el("p","exchange-cost");
      const confirm = button("Обменять",()=>this.trade(item));
      const refresh = () => {
        const n = [...this.selected.values()].reduce((sum,count)=>sum+count,0);
        const claimed = item.reward?.chest && data.chestDay === data.day;
        cost.textContent = currency ? "Цена "+amount+" "+units[currency]+" · Баланс "+data.wallet[currency].toLocaleString("ru-RU") :
          "Выбрано "+n+" из "+amount+" бустеров";
        confirm.disabled = !!(this.busy || claimed || (currency ? data.wallet[currency] < amount : n !== amount));
        if (claimed) confirm.textContent = "Сундук на сегодня получен";
      };
      if (!currency) {
        details.append(el("p","exchange-help","Добавляй или убирай по 10 штук. Можно сочетать разные виды."));
        const grid = el("div","exchange-stock");
        if (!data.inventory.length) grid.append(el("p","","Для выбора нужно хотя бы 10 бустеров одного вида."));
        for (const stock of data.inventory) {
          const row = el("div","exchange-stock-row");
          const label = el("span","",stock.name), remaining = el("small","","В запасе "+stock.count.toLocaleString("ru-RU"));
          const name = el("div"); name.append(label,remaining);
          const change = delta => {
            if (this.busy || this.pending) return;
            const n = (this.selected.get(stock.id)||0)+delta;
            const total = [...this.selected.values()].reduce((a,b)=>a+b,0)+delta;
            if (n<0 || n>stock.count || total>amount) return;
            if (n) this.selected.set(stock.id,n); else this.selected.delete(stock.id);
            update();
            for (const plus of grid.querySelectorAll("[data-add]"))
              plus.disabled = total >= amount || (this.selected.get(plus.dataset.add)||0)+10 > Number(plus.dataset.stock);
            refresh();
          };
          const minus = button("−",()=>change(-10)), count = el("output"), plus = button("+",()=>change(10));
          minus.setAttribute("aria-label","Убрать 10 · "+stock.name);
          plus.setAttribute("aria-label","Добавить 10 · "+stock.name);
          plus.dataset.add = stock.id; plus.dataset.stock = stock.count;
          const update = () => { const n=this.selected.get(stock.id)||0; count.value=String(n); minus.disabled=n===0; plus.disabled=n+10>stock.count; };
          update(); row.append(picture(stock.icon),name,minus,count,plus); grid.append(row);
        }
        details.append(grid);
      }
      if (item.reward?.chest) details.append(el("small","exchange-help","Один раз в день. Можно сохранить сундук или открыть сразу."));
      details.append(cost,confirm);
      if (this.pending) {
        confirm.textContent = "Повторить запрос"; confirm.onclick = () => this.trade(item); confirm.disabled = this.busy;
      } else refresh();
      this.body.replaceChildren(offers,details);
    }
    async trade(item) {
      if (this.busy) return;
      let destination;
      if (!this.pending && (item.id === "secret" || item.reward?.chest)) {
        destination = await window.KillexChestDestination.choose(item.name, {secret:item.id === "secret", full:this.data.full});
        if (!destination || !this.dialog.open || this.busy) return;
      }
      this.busy = true;
      const input = this.pending ||= {...(destination && {destination}), requestId:window.KillexRequestIds.create(), day:this.data.day, offerId:item.id,
        items:[...this.selected].map(([id,count])=>({id,count}))};
      try { sessionStorage.setItem(this.storageKey,JSON.stringify(input)); } catch {}
      this.render(); this.status.textContent = "";
      try {
        const res = await fetch("/api/exchange",{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify(input),signal:AbortSignal.timeout(12000)});
        const result = await res.json();
        if (!res.ok) {
          if (res.status < 500) this.pending = null;
          throw Error(result.error || "Ответ задерживается. Повтори запрос.");
        }
        this.pending = null;
        this.updateProfile(result.profile);
        this.selected.clear();
        this.status.textContent = "Получено: "+result.rewardText;
      } catch (error) {
        this.status.textContent = this.pending ? "Ответ задерживается. Повтори запрос, чтобы узнать результат." : error.message;
      } finally {
        if (!this.pending) { try { sessionStorage.removeItem(this.storageKey); } catch {} }
        this.busy = false;
        if (this.dialog.open) await this.load();
      }
    }
  }
  window.KillexBoosterExchange = BoosterExchange;
})();
