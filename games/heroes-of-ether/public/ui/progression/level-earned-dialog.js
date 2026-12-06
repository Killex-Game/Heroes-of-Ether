/* Очередь наград за уровень открывается после возвращения в лобби. */
"use strict";
(() => {
  const el = (tag, cls = "", text = "") => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  };
  function button(label, cls, action) {
    const node = el("button", cls, label);
    node.type = "button";
    if (action) node.addEventListener("click", action);
    return node;
  }
  function modal(id, cls, title) {
    const dialog = el("dialog", cls), header = el("header", "clan-heading");
    dialog.id = id;
    const heading = el("h2", "", title);
    heading.id = id + "Heading";
    dialog.setAttribute("aria-labelledby", heading.id);
    const close = button("×", "booster-close", () => dialog.close());
    close.setAttribute("aria-label", "Закрыть");
    header.append(heading, close);
    dialog.append(header);
    document.body.append(dialog);
    window.KillexUITheme?.inherit(dialog, document.body);
    return dialog;
  }
  async function openPreview(notice, parent) {
    if (document.getElementById("levelShareDialog")) return;
    const preview = modal("levelShareDialog", "title-share-dialog", "Поделиться уровнем");
    const caption = "Мой новый уровень в «Героях Эфира» - " + notice.level.toLocaleString("ru-RU") + "!";
    const picture = el("div", "title-share-picture"), img = el("img");
    img.alt = caption;
    const status = el("p", "title-earned-status");
    status.setAttribute("role", "status");
    const actions = el("div", "title-earned-actions");
    const share = button("Поделиться", "sf-button sf-secondary");
    actions.append(share, button("Отлично", "sf-button sf-primary", () => preview.close()));
    preview.append(picture, el("p", "title-share-copy", caption), status, actions);
    let url;
    const dismiss = () => preview.close();
    parent.addEventListener("close", dismiss);
    preview.addEventListener("close", () => {
      parent.removeEventListener("close", dismiss);
      if (url) URL.revokeObjectURL(url);
      preview.remove();
    }, {once:true});
    window.KillexWindows.open(preview);
    try {
      await import("./level-share.js?v=20261206-portrait-frame");
      const blob = await window.KillexLevelBanner(notice.level, notice.skinId);
      if (!preview.isConnected) return;
      url = URL.createObjectURL(blob);
      img.src = url;
      picture.append(img);
    } catch {
      if (preview.isConnected) status.textContent = "Не удалось загрузить баннер. Закрой предпросмотр и попробуй ещё раз";
    }
  }
  const pending = new Map();
  let owner, seen = 0, active = null;
  const storageKey = () => window.KillexPlatform.storageKey(".level-reward.v1.") + owner;
  function savePending() {
    try {
      if (pending.size) sessionStorage.setItem(storageKey(), JSON.stringify([...pending.values()]));
      else sessionStorage.removeItem(storageKey());
    } catch {}
  }
  function rewards(host, receipt) {
    const rows = [
      [receipt.coins, "Монеты", "assets/currencies/coins/icon-128.webp"],
      [receipt.crystals, "Кристаллы", "assets/currencies/crystals/icon-128.webp"],
      [receipt.tickets, "Билеты рулетки", "assets/roulette/ticket-v2.webp"],
      [receipt.fridayTokens, "Жетоны Лавки Мани", "assets/events/black-friday/token-v2.webp"],
    ];
    host.replaceChildren();
    for (const [amount, name, src] of rows) {
      if (!(amount > 0)) continue;
      const item = el("div", "title-earned-prize"), icon = el("img");
      icon.src = src;
      icon.alt = name;
      item.title = name;
      item.append(icon, el("strong", "", "+" + amount.toLocaleString("ru-RU")));
      host.append(item);
    }
  }
  function showNext() {
    if (!pending.size || active || document.hidden || document.body.dataset.screen !== "lobby" ||
        window.KillexBoot?.active || window.KillexMaintenance?.blocked || window.JokerTransition?.active ||
        document.querySelector('dialog[open], dialog[data-required="true"]')) return;
    const notice = pending.values().next().value;
    const title = "Уровень " + notice.level.toLocaleString("ru-RU") + " достигнут!";
    const dialog = modal("levelEarnedDialog", "title-earned-dialog level-earned-dialog", title);
    const grid = el("div", "level-earned-rewards"), actions = el("div", "title-earned-actions");
    active = {dialog, grid, level:notice.level};
    rewards(grid, notice.reward);
    actions.append(button("Поделиться", "sf-button sf-secondary", () => openPreview(notice, dialog)),
      button("Отлично", "sf-button sf-primary", () => dialog.close()));
    dialog.append(grid, actions);
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (active?.dialog !== dialog) return;
      active = null;
      seen = Math.max(seen, notice.level);
      try { localStorage.setItem(storageKey(), String(seen)); } catch {}
      pending.delete(notice.level);
      savePending();
      if (!pending.size) screen.disconnect();
      queueMicrotask(showNext);
    }, {once:true});
    window.KillexWindows.open(dialog);
  }
  const screen = new MutationObserver(showNext);
  // The loading dialog is removed without a native close event.
  for (const event of ["killex:boot-ready", "killex:availability-restored", "killex:event-view", "visibilitychange"])
    document.addEventListener(event, () => { if (pending.size) queueMicrotask(showNext); });
  document.addEventListener("close", () => { if (pending.size) queueMicrotask(showNext); }, true);
  window.KillexLevelNoticeUI = {
    update(profile, previous) {
      if (owner !== profile.id) {
        owner = profile.id;
        const old = active;
        active = null;
        old?.dialog.close();
        old?.dialog.remove();
        pending.clear();
        screen.disconnect();
        seen = 0;
        try { seen = Number(localStorage.getItem(storageKey())) || 0; } catch {}
        seen = Math.min(seen, profile.level);
        try {
          const saved = JSON.parse(sessionStorage.getItem(storageKey()) || "[]");
          for (const entry of saved) {
            if (Number.isSafeInteger(entry?.level) && entry.level > seen && entry.level <= profile.level && entry.reward)
              pending.set(entry.level, entry);
          }
        } catch {}
      }
      if (previous?.id === owner && profile.level < previous.level) {
        for (const level of pending.keys()) if (level > profile.level) pending.delete(level);
        if (active?.level > profile.level) {
          const stale = active;
          active = null;
          stale.dialog.close();
        }
        seen = Math.min(seen, profile.level);
        try { localStorage.setItem(storageKey(), String(seen)); } catch {}
        savePending();
      }
      const life = profile.progress.lastLife;
      const receipt = life?.levelReward;
      const increased = previous?.id === owner && profile.level > previous.level;
      const known = pending.get(profile.level);
      const sameLife = known && known.lifeId === life?.id;
      // The live server confirms the final level in the profile and coins/crystals in lastLife.
      // A repeated profile may enrich the same receipt with event tokens.
      const reward = receipt?.levels && (receipt.attainedLevel || sameLife ||
        (increased && previous.progress?.lastLife?.id !== life.id)) ? receipt : null;
      const level = reward?.attainedLevel ?? ((reward || increased) ? profile.level : null);
      if (Number.isSafeInteger(level) && level > seen && level <= profile.level) {
        const entry = pending.get(level);
        const balanceDelta = profile.roulette?.tickets - previous?.roulette?.tickets;
        const tickets = reward?.tickets ?? entry?.reward.tickets ??
          (reward && Number.isFinite(balanceDelta) ? Math.min(reward.levels, Math.max(0, balanceDelta)) : 0);
        const confirmed = {coins:reward?.coins || 0, crystals:reward?.crystals || 0, tickets, fridayTokens:reward?.fridayTokens || 0};
        if (!entry || Object.keys(confirmed).some(key => entry.reward[key] !== confirmed[key])) {
          pending.set(level, {level, lifeId:life?.id, skinId:profile.skinId, reward:confirmed});
          savePending();
          if (active?.level === level) rewards(active.grid, confirmed);
        }
      }
      if (pending.size && !active) {
        screen.observe(document.body, {attributes:true, attributeFilter:["data-screen"]});
        queueMicrotask(showNext);
      }
    },
  };
})();
