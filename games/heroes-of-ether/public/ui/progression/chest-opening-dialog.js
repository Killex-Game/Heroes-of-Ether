/* Подтверждение открытия сундука и показ полученных наград. */
"use strict";
(() => {
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const number = (n) => n.toLocaleString("ru-RU");
  const dayForms = new Intl.PluralRules("ru");
  const special = {
    secret: {chestName:"Секретный сундук", sourceName:"Обменник", theme:"secret", icon:"assets/shop/exchange/portrait-v1/secret.webp?art=20261128-secret"},
    joker: {chestName:"Сундук беглецов", sourceName:"Джокер и Фокусник", theme:"joker", icon:"assets/events/joker/chest.webp"}
  };
  class ChestUI {
    constructor(owner) {
      this.owner = owner;
      this.root = el("section", "chests-section");
      this.root.id = "chestsSection";
      this.root.hidden = true;
      this.busy = false;
      this.requests = {};
      this.confirm = this.makeDialog("chestConfirmDialog", "Подтверждение открытия");
      this.confirmText = el("h2");
      this.confirmText.id = "chestConfirmTitle";
      this.confirm.setAttribute("aria-labelledby", this.confirmText.id);
      this.confirmIcon = el("img", "chest-confirm-art");
      this.confirmIcon.alt = "";
      const actions = el("div", "chest-modal-actions"),
        yes = el("button", "sf-button", "Да"),
        no = el("button", "sf-button sf-tertiary", "Нет");
      yes.onclick = () => this.confirmChoice ? this.confirm.close("yes") : this.confirmOpening();
      no.onclick = () => this.confirm.close();
      actions.append(no, yes);
      this.confirm.append(this.confirmIcon, this.confirmText, actions, this.confirm.message);
      document.addEventListener("killex:receive-chest", event => this.receive(event.detail));
      document.addEventListener("killex:profile", ({ detail }) => {
        if (!this.selectedBattleClan || detail.clanId === this.selectedBattleClan) return;
        this.selectedBattleClan = null;
        if (this.confirm.open) this.confirm.close();
        if (this.reward.open && !this.receivedReward) this.reward.close();
      });
      this.yes = yes;
      this.no = no;
      this.reward = this.makeDialog("chestRewardDialog", "Награда сундука");
      this.rewardIcon = el("img", "chest-reward-art");
      this.rewardIcon.alt = "";
      this.rewardTitle = el("h2");
      this.rewardTitle.id = "chestRewardTitle";
      this.reward.setAttribute("aria-labelledby", this.rewardTitle.id);
      this.rewardGrid = el("div", "chest-reward-grid");
      this.claim = el("button", "chest-claim", "Отлично");
      this.claim.onclick = () =>
        this.receivedReward ? this.reward.close() : this.perform("open", this.pendingReward()?.id);
      this.reward.addEventListener("close", () => {
        this.receivedReward = null;
      });
      const head = el("header", "chest-reward-heading"),
        copy = el("div"),
        foot = el("footer", "chest-reward-footer");
      this.rewardRank = el("p", "chest-rank");
      copy.append(this.rewardRank, this.rewardTitle);
      head.append(this.rewardIcon, copy);
      foot.append(this.claim, this.reward.message);
      this.reward.append(head, this.rewardGrid, foot);
    }
    makeDialog(id, label) {
      const d = el("dialog", "chest-modal");
      d.id = id;
      d.setAttribute("aria-label", label);
      const close = el("button", "chest-modal-close", "×");
      close.type = "button";
      close.setAttribute("aria-label", "Закрыть");
      close.onclick = () => {
        if (!this.busy) d.close();
      };
      const message = el("p", "chest-modal-message");
      message.setAttribute("role", "status");
      d.append(close, message);
      d.message = message;
      d.addEventListener("cancel", (e) => {
        if (this.busy) e.preventDefault();
      });
      document.body.append(d);
      return d;
    }
    render() {
      const o = this.owner,
        honors = o.profile?.honors;
      if (!honors) {
        this.root.replaceChildren(el("p", "", ""));
        return;
      }
      const key = JSON.stringify([honors, o.catalog, this.busy, o.purchasesBlocked()]);
      if (key === this.renderKey) return;
      this.renderKey = key;
      const grid = el("div", "chest-grid");
      for (const t of honors.tiers) {
        const card = el("article", "clan-panel chest-card");
        card.dataset.chestId = t.id;
        card.dataset.state = t.state;
        const head = el("div", "chest-heading"),
          icon = el("img", "chest-art");
        icon.src = window.KillexProgressionArt.chest(t.id, 256);
        icon.alt = "";
        icon.width = icon.height = 96;
        head.append(icon, el("h3", "", t.chestName));
        card.append(head);
        const state =
          t.state === "opened"
            ? "Открыт - награды получены"
            : t.state === "closed"
              ? "Получен за титул"
              : "";
        if (state) card.append(el("p", "chest-state", state));
        const contents = [
          number(t.boosters) + " бустеров",
          number(t.coins) + " монет",
          number(t.crystals) + " кристаллов",
          number(t.bucks) + " эфира",
        ];
        if (t.rarityShares)
          contents.push(
            ...Object.entries(t.rarityShares).map(
              ([tier, percent]) =>
                (o.catalog?.tiers?.[tier]?.name || tier) + ": " + Number(percent.toFixed(2)) + "%",
            ),
          );
        else if (t.items)
          contents.push(
            ...Object.entries(t.items).map(
              ([id, count]) => o.item(id).name + " × " + number(count),
            ),
          );
        else if (t.contents) contents.push(t.contents);
        for (const [kind, days] of Object.entries(t.accountDays || {}))
          contents.push(
            (kind === "vip" ? "VIP" : "Premium") +
              ": " +
              days +
              " " +
              (days % 10 === 1 && days % 100 !== 11
                ? "день"
                : days % 10 >= 2 && days % 10 <= 4 && (days % 100 < 12 || days % 100 > 14)
                  ? "дня"
                  : "дней"),
          );
        if (t.tickets) contents.push("Билеты рулетки: " + number(t.tickets));
        window.KillexBoosterTooltip.attach(head, {
          name: t.chestName,
          usage: contents.join("\n"),
        });
        head.setAttribute("aria-label", t.chestName + ": состав награды");
        if (t.reason)
          card.append(
            el("p", "chest-reason", `Пока закрыт. ${t.reason} Награда будет храниться без срока.`),
          );
        const action = el(
          "button",
          "sf-button",
          honors.pending?.id === t.id
            ? "Забрать награду"
            : t.state === "opened"
              ? "Награды получены"
              : t.state === "unearned"
                ? "Нужен титул"
                : t.reason
                  ? "Пока закрыт"
                  : "Открыть сундук",
        );
        action.type = "button";
        window.KillexControls.state(
          action,
          this.busy || o.purchasesBlocked() || t.state !== "closed" || !!t.reason,
          o.purchasesBlocked() || t.state !== "closed" || !!t.reason,
        );
        action.addEventListener("click", () => this.open(t.id));
        card.append(action);
        grid.append(card);
      }
      this.root.replaceChildren(grid);
    }
    title(id) {
      const winter = this.owner.profile?.winterBustle?.chests?.find(c => c.id === id);
      if (winter) return {...winter,source:"winter",chestName:"Зимний сундук",name:"Новогодняя суета",
        icon:"assets/events/winter-bustle/winter-chest.webp"};
      const friday = this.owner.profile?.fridayChests?.find((c) => c.id === id);
      if (friday)
        return {
          ...friday,
          source: "friday",
          chestName: "Сундук Чёрной пятницы",
          name: "Чёрная пятница",
          icon: "assets/events/black-friday/chest.webp?art=20261123-interface-art",
        };
      const easter = this.owner.profile?.easter?.chests.find((c) => c.id === id);
      if (easter)
        return {
          id,
          source: "easter",
          chestName: "Пасхальный сундук",
          name: "Пасхальная охота",
          icon: "assets/events/easter-hunt/chest.webp?art=20261123-interface-art",
          reward: easter.reward,
        };
      const quest = this.owner.profile?.quests?.pending.find((r) => r.id === id);
      if (quest)
        return {
          id,
          source: "quest",
          chestName: quest.chest.name,
          art: quest.chest.art,
          icon: window.KillexProgressionArt.questChest(quest.chest.art),
          name: quest.title,
          reward: quest,
        };
      if (id?.startsWith("clan-")) {
        const chest = this.owner.profile?.clanChests?.items.find((c) => c.id === id);
        return chest
          ? { ...chest, icon: chest.icon || window.KillexProgressionArt.clanChest(chest.tier) }
          : undefined;
      }
      return this.owner.profile?.honors?.tiers.find((t) => t.id === id);
    }
    pendingReward() {
      const chest = this.title(this.selected);
      if (["winter","friday","easter","quest"].includes(chest?.source)) return chest.reward;
      return this.selected?.startsWith("clan-")
        ? this.title(this.selected)?.reward
        : this.owner.profile?.honors?.pending;
    }
    async receive(id) {
      if (this.busy || this.owner.purchasesBlocked()) return;
      const chest = this.title(id);
      if (!chest) return;
      const treasury = this.owner.profile.clanChests;
      const destination = await window.KillexChestDestination.choose(chest.chestName || chest.name, {
        full:treasury.totalStored >= treasury.capacity, secret:chest.tier === "secret",
        battleClanId:chest.battleClaim ? chest.sourceClanId : null
      });
      if (destination === "open") {
        return this.open(id, { direct: true });
      } else if (destination === "store") {
        const key = "store:" + id;
        const requestId = this.requests[key] ||= window.KillexRequestIds.create();
        this.busy = true;
        try {
          const response = await fetch("/api/clan-chests/action", {method:"POST", headers:{"Content-Type":"application/json"},
            body:JSON.stringify({action:"store", chestId:id, requestId}), signal:AbortSignal.timeout(10000)});
          const data = await response.json();
          if (!response.ok) throw Error(data.error);
          delete this.requests[key];
          this.owner.updateProfile(data.profile);
        } catch (error) {
          if (!window.KillexChestDestination.showIfFull(error.message)) this.owner.status(error.message, true);
        } finally { this.busy = false; }
      }
    }
    open(id, { direct = false } = {}) {
      if (this.busy || this.owner.purchasesBlocked()) return;
      this.selected = id;
      const title = this.title(id);
      if (!title) return;
      this.selectedBattleClan = title.battleClaim ? title.sourceClanId : null;
      if (direct) return this.confirmOpening();
      this.displayConfirmation(title, id);
    }
    displayConfirmation(title, id) {
      this.confirm.dataset.chestTheme = title.theme || (title.tier === "secret" ? "secret" : title.art || id);
      this.confirmIcon.src = window.KillexArtRevision.url(title.icon || window.KillexProgressionArt.chest(title.art || id, 256));
      this.confirmText.textContent = `Вы уверены что хотите открыть «${title.chestName}»?`;
      this.confirm.message.textContent = "";
      window.KillexWindows.open(this.confirm);
      this.no.focus();
    }
    askToOpen(kind) {
      if(this.busy || this.confirm.open || this.confirmChoice)return Promise.resolve(false);
      this.selectedBattleClan=null;
      this.confirm.returnValue="";
      this.confirmChoice=true;
      return new Promise(resolve=>{
        const closed=()=>{
          this.confirmChoice=false;
          resolve(this.confirm.returnValue==="yes");
        };
        this.confirm.addEventListener("close",closed,{once:true});
        this.displayConfirmation(special[kind],kind);
        if(!this.confirm.open){
          this.confirm.removeEventListener("close",closed);this.confirmChoice=false;resolve(false);
        }
      });
    }
    showSpecial(kind,reward,requestId) {
      const offer=special[kind];
      this.showReceived({...reward,requestId},{...offer,receiptTitle:`Открыв «${offer.chestName}», вы нашли:`});
    }
    async openFugitive(id) {
      if (!(await this.askToOpen("joker"))) return;
      const key="joker:"+id,requestId=this.requests[key] ||= window.KillexRequestIds.create();
      try {
        const res=await fetch("/api/joker",{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({action:"openChest",chestId:id,requestId}),signal:AbortSignal.timeout(12000)});
        const result=await res.json();if(!res.ok)throw Error(result.error);
        delete this.requests[key];
        this.showSpecial("joker",result.lastChest,requestId);
        await this.owner.load(true);
      } catch(error){this.owner.status(error.message,true);}
    }
    confirmOpening() {
      if (this.busy || this.owner.purchasesBlocked()) return;
      const title = this.title(this.selected),
        pending = this.pendingReward();
      if (!title) return;
      // Reopening already sealed loot must not reroll it or send another preparation.
      if (
        pending?.id === this.selected &&
        (title.source !== "quest" || pending.prepared) &&
        (title.source !== "easter" || pending.fragmentId !== undefined)
      ) {
        this.confirm.close();
        this.showReward();
      } else return this.perform("prepare", this.selected);
    }
    addSecretSlots(slots,add) {
      for (const slot of slots) {
        if (slot.coins || slot.crystals) {
          const id = slot.coins ? "coins" : "crystals";
          add(slot.coins ? "Монеты" : "Кристаллы","assets/currencies/" + window.KillexProgressionArt.currencyKey(id) + "/icon-128.webp",slot[id]);
        } else if (slot.greatness) add("Величие",window.KillexGreatnessUI.SOURCE,slot.greatness);
        else if (slot.vipHours) add("VIP на 1 час","assets/accounts/vip.png");
        else {
          const items = Object.entries(slot).map(([id,count]) => ({item:this.owner.item(id),count}));
          const label = items.map(({item,count}) => items.length === 1 ? item.name : item.name+" ×"+count).join(", ");
          add(label,items[0].item.icon,items.reduce((total,row) => total+row.count,0));
        }
      }
    }
    showReceived(reward, offer) {
      return this.showReward({ ...reward, id: reward.requestId, items: reward.items || {} }, offer);
    }
    showReward(received = null, offer = null) {
      const r = received || this.pendingReward();
      if (!r) return;
      this.receivedReward = received;
      const title = received
        ? { source: "friday", name: offer.sourceName || "Лавка Мани", icon: offer.icon }
        : this.title(r.id);
      this.reward.dataset.chestTheme = offer?.theme || (title.tier==="secret" ? "secret" : title.art || r.id);
      this.reward.dataset.state = "opened";
      this.rewardRank.textContent = ["easter", "friday", "winter"].includes(title.source)
        ? title.name
        : title.source === "quest"
          ? `За задание «${title.name}»`
          : r.id.startsWith("clan-")
            ? (title.tier === "secret" ? "Обменник" : "Награда клановой битвы")
            : `${title.name} - награда титула`;
      this.rewardTitle.textContent = received
        ? offer.receiptTitle || "Полученные бустеры"
        : `Открыв «${title.chestName}», вы нашли:`;
      this.rewardIcon.src = window.KillexArtRevision.url(title.icon || window.KillexProgressionArt.chest(title.art || r.id, 256));
      // A fresh opening (including the same prepared chest) starts on page one.
      this.rewardOpenSequence = (this.rewardOpenSequence || 0) + 1;
      this.rewardGrid.dataset.collectionKey = `${r.id}:${this.rewardOpenSequence}`;
      this.rewardGrid.replaceChildren();
      const add = (name, src, count) => {
        const cell = el("div", "chest-reward-item"),
          img = el("img");
        img.src = window.KillexArtRevision.url(src);
        img.alt = name;
        cell.append(img);
        if (count !== undefined) {
          cell.title = `${name}: ${number(count)}`;
          cell.append(el("strong", "", number(count)));
        }
        if (name !== "Величие") cell.append(el("small", "", name));
        this.rewardGrid.append(cell);
        return cell;
      };
      if (r.slots) this.addSecretSlots(r.slots,add);
      for (const [id, count] of Object.entries(r.slots ? {} : r.items)) {
        const item = this.owner.item(id);
        add(item.name, item.icon, count);
      }
      for (const [id, name] of [
        ["coins", "Монеты"],
        ["crystals", "Кристаллы"],
        ["bucks", "Эфир"],
      ])
        if (!r.slots && r[id]) add(name, `assets/currencies/${window.KillexProgressionArt.currencyKey(id)}/icon-128.webp?art=20261123-interface-art`, r[id]);
      for (const [kind, days] of Object.entries(r.accountDays || {})) {
        const name = { vip: "VIP", premium: "Premium", lite: "Lite" }[kind];
        if (!name || !Number.isSafeInteger(days) || days <= 0) continue;
        const day = { one: "день", few: "дня", many: "дней", other: "дня" }[dayForms.select(days)];
        const cell = add(
          `${name} на ${number(days)} ${day}`,
          `assets/accounts/${kind}.${kind === "lite" ? "svg" : "png"}`,
        );
        cell.classList.add("chest-account-reward");
        cell.firstElementChild.alt = "";
      }
      if (!r.slots && r.greatness) add("Величие", window.KillexGreatnessUI.SOURCE, r.greatness);
      if (r.snowTokens) add("Снежные жетоны", "assets/events/winter-bustle/snow-token.webp", r.snowTokens);
      if (r.winterGifts) add("Ёлочная игрушка «Подарок»", "assets/events/winter-bustle/toy-3.webp", r.winterGifts);
      if (r.scratchPacks) add("Скретч-набор", "assets/boosters/magician_card/icon.webp", r.scratchPacks);
      if (!r.slots && r.vipMs) add("VIP на 1 час", "assets/accounts/vip.png?art=20261123-interface-art");
      if (r.tickets) add("Билеты рулетки", "assets/roulette/ticket-v2.webp?art=20261123-interface-art", r.tickets);
      if (r.fridayTokens)
        add("Жетоны Мани", "assets/events/black-friday/token-v2.webp?art=20261123-interface-art", r.fridayTokens);
      if (r.fragment) {
        const rules = window.KillexEaster,
          collection =
            rules.collections[Math.floor(r.fragment.index / rules.fragmentsPerCollection)],
          i = r.fragment.index % rules.fragmentsPerCollection,
          name = r.fragment.duplicate ? "Повторный фрагмент" : "Новый фрагмент",
          cell = el("div", "chest-reward-item"),
          piece = el("div", "easter-fragment chest-fragment-art");
        piece.dataset.found = "true";
        piece.style.backgroundImage = `url("${collection.image}")`;
        piece.setAttribute("role", "img");
        piece.setAttribute("aria-label", name);
        piece.style.backgroundPosition = `${(i % 3) * 50}% ${(Math.floor(i / 3) * 100) / 3}%`;
        cell.append(piece, el("small", "", name));
        this.rewardGrid.append(cell);
      }
      const reveal = () => {
        this.reward.message.textContent = "";
        window.KillexWindows.open(this.reward);
        this.rewardGrid.scrollTop = 0;
        this.claim.focus({ preventScroll: true });
      };
      if (offer?.beforeReveal) {
        const icons = Array.from(this.rewardGrid.querySelectorAll(".chest-reward-item > img"));
        return Promise.resolve().then(() => offer.beforeReveal(icons)).then(reveal, reveal);
      }
      reveal();
    }
    async perform(action, id) {
      if (this.busy || !id || this.owner.purchasesBlocked()) return;
      const dialog = action === "prepare" ? this.confirm : this.reward,
        key = action + ":" + id;
      this.requests[key] ||= { chestId: id, requestId: window.KillexRequestIds.create() };
      const quest = this.title(id)?.source === "quest";
      const friday = this.title(id)?.source === "friday";
      this.busy = true;
      window.KillexControls.state(
        this.yes,
        window.KillexControls.state(
          this.no,
          window.KillexControls.state(this.claim, true, false),
          false,
        ),
        false,
      );
      this.render();
      dialog.message.textContent = "";
      try {
        const response = await fetch(
          friday
            ? "/api/black-friday/action"
            : this.title(id)?.source === "easter"
              ? "/api/easter/action"
              : quest
                ? "/api/quests/action"
                : id.startsWith("clan-")
                  ? "/api/clan-chests/action"
                  : "/api/chests/" + action,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              friday
                ? {
                    action,
                    id,
                    runId: this.title(id).runId,
                    day: Math.floor(
                      ((window.KillexAppearance?.now?.() ?? Date.now()) + 10800000) / 86400000,
                    ),
                    requestId: this.requests[key].requestId,
                  }
                : quest
                  ? {
                      requestId: this.requests[key].requestId,
                      questId: id,
                      action: action === "prepare" ? "prepare" : "claim",
                    }
                  : { ...this.requests[key], action },
            ),
            signal: AbortSignal.timeout(8000),
          },
        );
        const result = await response.json();
        if (!response.ok) {
          if (result.code === "ARENA_ACTIVE") this.owner.serverInArena = true;
          throw Error(result.error || "Не удалось открыть сундук.");
        }
        this.owner.updateProfile(result.profile);
        delete this.requests[key];
        dialog.close();
        if (action === "prepare" && this.pendingReward()) this.showReward();
        else this.owner.status("Награда получена! Предметы добавлены в инвентарь.");
      } catch (error) {
        const message = error.message + " Можно повторить запрос.";
        if (dialog.open) dialog.message.textContent = message;
        else window.KillexChestDestination.showMessage(message);
      } finally {
        this.busy = false;
        window.KillexControls.state(
          this.yes,
          window.KillexControls.state(this.no, window.KillexControls.state(this.claim, false)),
        );
        this.owner.render();
      }
    }
  }
  window.KillexChestUI = ChestUI;
})();
