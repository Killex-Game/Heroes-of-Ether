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
  const units = {coins:"монет", crystals:"кристаллов", bucks:"эфира"};
  class BoosterExchange {
    constructor(updateProfile,chests) {
      this.updateProfile = updateProfile;
      this.chests = chests;
      this.selected = new Map(); this.visit = 0;
      const dialog = this.dialog = el("dialog","booster-dialog exchange-dialog");
      dialog.id = "boosterExchangeDialog"; dialog.setAttribute("aria-labelledby","exchangeTitle");
      const head = el("header","booster-heading"), title = el("h2","","Обменник");
      title.id = "exchangeTitle";
      const close = button("×", () => dialog.close()); close.className = "booster-close";
      close.setAttribute("aria-label","Закрыть обменник"); head.append(title,close);
      this.body = el("div","exchange-body");
      this.countdown = el("div","exchange-countdown");
      this.remaining = el("time"); this.remaining.setAttribute("aria-live","off");
      this.countdown.append(picture("assets/shop/exchange/portrait-v1/time.webp"), this.remaining);
      this.countdown.hidden = true;
      dialog.append(head,this.countdown,this.body); document.body.append(dialog);
      document.getElementById("boosterExchangeButton").onclick = () => this.open();
      dialog.onclose = () => { ++this.visit; clearTimeout(this.timer); };
      document.addEventListener("killex:profile", ({detail: profile}) => {
        if (!dialog.open || !this.data || profile?.id !== this.data.playerId) return;
        if (Object.keys(units).some(k => profile.wallet[k] !== this.data.wallet[k])) {
          this.data.wallet = {...profile.wallet};
          this.render();
        }
      });
      document.addEventListener("visibilitychange", () => {
        clearTimeout(this.timer);
        if (!document.hidden && dialog.open && !this.loading && !this.busy) this.load();
      });
      window.addEventListener("focus", () => {
        if (!document.hidden && dialog.open && !this.loading && !this.busy) this.load();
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
      this.active = null; this.selected.clear();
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
        if (this.active && !this.pending && this.data?.offers.find(o => o.id === this.active)?.offerRevision !==
            data.offers.find(o => o.id === this.active)?.offerRevision) this.selected.clear();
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
        window.KillexWindows.notice(this.dialog,"Обменник",error.message); this.countdown.hidden = true;
      } finally { if (visit === this.visit) this.loading = false; }
    }
    render() {
      const data = this.data;
      if (!data) return;
      const previousScroll = this.body.querySelector(".exchange-offers")?.scrollTop || 0;
      const offers = el("div","exchange-offers");
      const picker = el("select","exchange-offer-picker");
      picker.setAttribute("aria-label","Предложение обменника");
      picker.disabled = !!(this.pending || this.busy);
      for (const item of data.offers) {
        const tile = button("", () => {
          if (this.busy || this.pending) return;
          this.active = item.id; this.selected.clear(); this.render();
        });
        tile.className = "sf-tab exchange-offer";
        tile.setAttribute("aria-pressed",String(this.active === item.id));
        const price = item.cost.variable ? item.cost.amount + (item.cost.amount === 1 ? " зелье" : " зелья") + " за " + Object.values(item.reward)[0] + " " + units[Object.keys(item.reward)[0]] : item.cost.potions ? "1 зелье" : item.cost.amount + " " + (units[item.cost.currency] || "бустеров");
        const art = el("span","exchange-offer-art");
        const rewards = item.artwork || [{icon:item.icon,count:1}];
        const hints = rewards.filter(reward => reward.hint).map(reward => reward.hint);
        if (hints.length) window.KillexBoosterTooltip.attach(tile,hints.length === 1 ? hints[0] : {
          name:item.name, usage:hints.map(hint => hint.name + " - " + hint.usage).join("\n")
        });
        for (const reward of rewards) {
          const part = el("span","exchange-item-art");
          part.append(picture(reward.icon));
          if (reward.hint && rewards.length > 1) {
            window.KillexBoosterTooltip.attach(part,reward.hint);
            part.removeAttribute("tabindex");
          }
          if (reward.count > 1) part.append(el("span","exchange-item-count","×"+reward.count));
          art.append(part);
        }
        tile.append(art,el("strong","",item.name),window.KillexResourceText.render(el("small"),price));
        offers.append(tile);
        picker.add(new Option(item.name + " - " + price,item.id));
      }
      const item = data.offers.find(o => o.id === this.active) || data.offers[0];
      if (!data.offers.some(o => o.id === this.active)) offers.firstChild.setAttribute("aria-pressed","true");
      picker.value = item.id;
      picker.onchange = () => { this.active = picker.value; this.selected.clear(); this.render(); this.body.querySelector("select").focus(); };
      const details = el("section","exchange-detail");
      details.append(el("h3","",item.name),window.KillexResourceText.render(el("p","exchange-description"),item.description));
      const amount = item.cost.amount, currency = item.cost.currency, variable = item.cost.variable;
      const cost = el("p","exchange-cost");
      const confirm = button("Обменять", () => {
        if (!window.KillexDonationUI.offerIfShort(this.data.wallet, currency, amount)) this.trade(item);
      });
      const inventory = data.inventory.filter(stock => !item.cost.potions || stock.potion);
      const worth = stock => stock.potion && !item.cost.potions ? 10 : 1;
      const selectedTotal = () => inventory.reduce((sum,stock) => sum + (this.selected.get(stock.id) || 0) * worth(stock), 0);
      const refresh = () => {
        const n = selectedTotal();
        const currencyReward = variable ? Object.keys(item.reward)[0] : null;
        const claimed = item.reward?.chest && data.chestDay === data.day;
        window.KillexResourceText.render(cost, currency ? "Цена "+amount+" "+units[currency]+" - Баланс "+data.wallet[currency].toLocaleString("ru-RU") :
          variable ? "Выбрано зелий: "+n.toLocaleString("ru-RU")+" - К получению: "+(Math.floor(n/amount)*item.reward[currencyReward]).toLocaleString("ru-RU")+" "+units[currencyReward] :
          "Выбрано "+n+" из "+amount+(item.cost.potions ? " зелья" : " бустеров"));
        confirm.disabled = !!(this.busy || claimed || (!currency && (variable ? n < amount || n % amount !== 0 : n !== amount)));
        if (claimed) confirm.textContent = "Сундук на сегодня получен";
      };
      if (!currency) {
        details.append(el("p","exchange-help",variable ? (amount === 1 ? "Можно выбрать несколько зелий одного или разных видов." : "Выбирай зелья одного или разных видов группами по 3.") : item.cost.potions ? "Выбери одно зелье." : "Бустеры по 10 штук, зелья по одному. Одно зелье заменяет 10 бустеров."));
        const grid = el("div","exchange-stock");
        grid.tabIndex = 0;
        grid.setAttribute("role","region");
        grid.setAttribute("aria-label","Бустеры и зелья для обмена");
        if (!inventory.length) grid.append(el("p","",item.cost.potions ? "В запасе нет зелий." : "Нужно одно зелье или десять одинаковых бустеров."));
        for (const stock of inventory) {
          const step = stock.step || 10;
          const row = el("div","exchange-stock-row");
          const label = el("span","",stock.name), remaining = el("small","","В запасе "+stock.count.toLocaleString("ru-RU"));
          const name = el("div"); name.append(label,remaining);
          const change = delta => {
            if (this.busy || this.pending) return;
            const n = (this.selected.get(stock.id)||0)+delta;
            const total = selectedTotal() + delta * worth(stock);
            if (n<0 || n>stock.count || (!variable && total>amount)) return;
            if (n) this.selected.set(stock.id,n); else this.selected.delete(stock.id);
            update();
            for (const plus of grid.querySelectorAll("[data-add]"))
              plus.disabled = (!variable && total + Number(plus.dataset.value) > amount) || (this.selected.get(plus.dataset.add)||0)+Number(plus.dataset.step) > Number(plus.dataset.stock);
            refresh();
          };
          const minus = button("−",()=>change(-step)), count = el("output"), plus = button("+",()=>change(step));
          minus.setAttribute("aria-label","Убрать "+step+" - "+stock.name);
          plus.setAttribute("aria-label","Добавить "+step+" - "+stock.name);
          plus.dataset.value = step * worth(stock); plus.dataset.step = step; plus.dataset.add = stock.id; plus.dataset.stock = stock.count;
          const update = () => { const n=this.selected.get(stock.id)||0; count.value=String(n); minus.disabled=n===0; plus.disabled=n+step>stock.count || (!variable && selectedTotal() + step * worth(stock) > amount); };
          const icon = picture(stock.icon);
          if (stock.usage) {
            window.KillexBoosterTooltip.attach(icon,stock);
            window.KillexBoosterTooltip.attach(name,stock);
            name.removeAttribute("tabindex");
          }
          update(); row.append(icon,name,minus,count,plus); grid.append(row);
        }
        details.append(grid);
      }
      if (item.reward?.chest) details.append(el("small","exchange-help","Один раз в день. Можно сохранить сундук или открыть сразу."));
      details.append(cost,confirm);
      if (this.pending) {
        confirm.textContent = "Повторить запрос"; confirm.onclick = () => this.trade(item); confirm.disabled = this.busy;
      } else refresh();
      this.body.replaceChildren(offers,picker,details);
      offers.scrollTop = previousScroll;
    }
    async trade(item) {
      if (this.busy) return;
      let destination;
      if (!this.pending && (item.id === "secret" || item.reward?.chest)) {
        destination = await window.KillexChestDestination.choose(item.name, {secret:item.id === "secret", full:this.data.full});
        if (!destination || !this.dialog.open || this.busy) return;
      }
      this.busy = true;
      const input = this.pending ||= {...(destination && {destination}), requestId:window.KillexRequestIds.create(), day:this.data.day, offerId:item.id, offerRevision:item.offerRevision,
        items:[...this.selected].map(([id,count])=>({id,count}))};
      try { sessionStorage.setItem(this.storageKey,JSON.stringify(input)); } catch {}
      this.render();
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
        const openedSecret = input.offerId === "secret" && input.destination === "open";
        if(openedSecret){
          const {coins,crystals,greatness,vipHours,...items}=result.reward;
          this.chests.showSpecial("secret",result.chestReward || {coins,crystals,greatness,vipMs:(vipHours||0)*3600000,items},input.requestId);
        }else window.KillexWindows.notice(this.dialog,"Обмен завершён",result.rewardText);
      } catch (error) {
        if (!window.KillexChestDestination.showIfFull(error.message))
          window.KillexWindows.notice(this.dialog,"Обмен не завершён",this.pending ? "Ответ задерживается. Повтори запрос, чтобы узнать результат." : error.message);
      } finally {
        if (!this.pending) { try { sessionStorage.removeItem(this.storageKey); } catch {} }
        this.busy = false;
        if (this.dialog.open) await this.load();
      }
    }
  }
  window.KillexBoosterExchange = BoosterExchange;
})();
