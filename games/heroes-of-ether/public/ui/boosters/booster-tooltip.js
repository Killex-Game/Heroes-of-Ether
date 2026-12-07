/* Подсказка с описанием бустера при наведении и фокусе. */
"use strict";
(() => {
  // One shared tooltip, including cards rebuilt after a purchase or a tab change.
  const tip = document.createElement("aside");
  tip.id = "boosterTooltip";
  tip.className = "booster-tooltip";
  tip.setAttribute("role", "tooltip");
  if (tip.showPopover) tip.setAttribute("popover", "manual");
  else tip.hidden = true;
  document.body.append(tip);
  let anchor = null;
  let nativeTitle = null;
  let hideTimer;
  let countdownTimer;
  const actions = new WeakMap();
  const gifts = new WeakMap();
  const onArena = () => document.body.dataset.screen === "arena";
  const observer = new MutationObserver(() => {
    if (anchor && !anchor.isConnected) hide();
  });
  function hide() {
    clearTimeout(hideTimer);
    clearInterval(countdownTimer);
    countdownTimer = null;
    observer.disconnect();
    if (anchor) {
      anchor.removeAttribute("aria-describedby");
      if (nativeTitle !== null && !anchor.hasAttribute("title"))
        anchor.setAttribute("title", nativeTitle);
    }
    nativeTitle = null;
    anchor = null;
    if (!tip.hidePopover) tip.hidden = true;
    else if (tip.matches(":popover-open")) tip.hidePopover();
  }
  function setDescription(paragraph, description) {
    // Render key references in catalog copy with the same keycap as the wardrobe.
    const keys = description.matchAll(/(клавиш[а-яё]*\s+)(E)\b/giu);
    let offset = 0;
    for (const match of keys) {
      window.KillexResourceText.append(paragraph, description.slice(offset, match.index) + match[1]);
      const key = document.createElement("kbd");
      key.className = "description-key";
      key.textContent = match[2].toUpperCase();
      paragraph.append(key);
      offset = match.index + match[0].length;
    }
    window.KillexResourceText.append(paragraph, description.slice(offset));
  }
  function show(node) {
    clearTimeout(hideTimer);
    if (window.JokerTransition?.active) { hide(); return; }
    if (node === anchor) return;
    hide();
    if (onArena()) {
      // Do not leave a second, native browser tooltip after suppressing ours.
      if (node?.hasAttribute("title")) {
        node.setAttribute("aria-label", node.getAttribute("title"));
        node.removeAttribute("title");
      }
      return;
    }
    if (!node || (!node.dataset.boosterHint && !node.getAttribute("title"))) return;
    anchor = node;
    tip.classList.toggle("scrollable-history", node.dataset.tooltipScrollable === "true");
    // A scrollable history must belong to the modal's non-inert subtree.
    const host =
      node.dataset.tooltipScrollable === "true"
        ? node.closest("dialog[open]") || document.body
        : document.body;
    if (tip.parentElement !== host) host.append(tip);
    const name = document.createElement("strong"),
      text = document.createElement("p");
    if (node.dataset.boosterHint) {
      name.textContent = node.dataset.boosterHintName;
      setDescription(text, node.dataset.boosterHint);
      tip.replaceChildren(name, text);
      const until = Number(node.dataset.tooltipUntil);
      if (Number.isFinite(until) && until > 0) {
        const clock = document.createElement("p");
        clock.className = "tooltip-effect-countdown";
        const update = () => {
          const seconds = Math.max(0, Math.ceil((Number(node.dataset.tooltipUntil) - Date.now()) / 1000));
          clock.textContent = "Осталось: " + [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
            .map(n => String(n).padStart(2, "0")).join(":");
        };
        update();tip.insertBefore(clock, text);
        // Only the single visible tooltip owns a timer, never every gift card.
        countdownTimer = setInterval(update, 1000);
      }
      if (node.dataset.tooltipRecipe) {
        try {
          const recipe = JSON.parse(node.dataset.tooltipRecipe),
            row = document.createElement("p");
          row.className = "tooltip-item-recipe";
          for (const item of recipe) {
            const group = document.createElement("span"),
              icon = document.createElement("img");
            icon.src = window.KillexArtRevision.url(item.image);
            icon.alt = item.name;
            icon.width = 24;
            icon.height = 28;
            group.append(document.createTextNode(String(item.count) + " "), icon);
            row.append(group);
          }
          const result = document.createElement("span");
          result.className = "tooltip-recipe-result";
          result.textContent = "= 1 сундук";
          row.append(result);
          tip.append(row);
        } catch (_) {}
      }
    } else {
      const title = node.getAttribute("title");
      const icon = node.matches("img") ? node : node.querySelector("img[alt]");
      if (icon?.alt && title?.startsWith(icon.alt + ": ") && /^\d[\d\s]*$/u.test(title.slice(icon.alt.length + 2)))
        text.textContent = icon.alt;
      else if (icon?.alt === title || window.KillexResourceText?.isResourceName?.(title)) text.textContent = title;
      else setDescription(text, title);
      tip.replaceChildren(text);
    }
    const gift = gifts.get(node);
    tip.classList.toggle("gift-tooltip",!!gift);
    if (gift) {
      if (gift.message) {
        const note=document.createElement("blockquote");note.textContent=gift.message;tip.append(note);
      }
      if (gift.expiresAt) {
        const expiry=document.createElement("small");
        expiry.textContent="Виден до "+new Date(gift.expiresAt).toLocaleString("ru-RU");tip.append(expiry);
      }
    }
    const action = actions.get(node);
    tip.setAttribute("role",action ? "group" : "tooltip");
    if(action){
      const button=document.createElement("button");
      button.type="button";button.className="sf-button sf-secondary gift-report-button";button.textContent=action.label;
      button.onclick=()=>{hide();action.run();};
      tip.append(button);
    }
    nativeTitle = node.getAttribute("title");
    node.removeAttribute("title");
    window.KillexUITheme.inherit(tip, node);
    node.setAttribute("aria-describedby", tip.id);
    if (tip.showPopover) tip.showPopover();
    else {
      // Keep the tooltip above its trigger even inside a native modal dialog.
      (node.closest('dialog[open]') || document.body).append(tip);
      tip.hidden = false;
    }
    const box = node.getBoundingClientRect(),
      w = tip.offsetWidth,
      h = tip.offsetHeight;
    tip.style.left =
      Math.max(10, Math.min(innerWidth - w - 10, box.x + (box.width - w) / 2)) + "px";
    const below = box.bottom + 8;
    tip.style.top =
      Math.max(
        10,
        Math.min(innerHeight - h - 10, below + h <= innerHeight - 10 ? below : box.top - h - 8),
      ) + "px";
    observer.observe(document.body, { childList: true, subtree: true });
  }
  const find = (node) =>
    node instanceof Element
      ? anchor?.contains(node)
        ? node.closest("[data-booster-hint]") || anchor
        : (node.closest(".game-resource-icon")?.closest("[data-booster-hint]") || node.closest("[data-booster-hint],[title]"))
      : null;
  document.addEventListener("pointerover", (e) => {
    if (tip.classList.contains("scrollable-history")) {
      if (tip.contains(e.target)) {
        clearTimeout(hideTimer);
        return;
      }
      if (anchor && !find(e.target)) return;
    }
    if (e.pointerType !== "touch") {
      const node = find(e.target);
      if (!node && anchor?.contains(document.activeElement)) return;
      show(node);
    }
  });
  document.addEventListener("pointerout", (e) => {
    if (tip.classList.contains("scrollable-history") && tip.contains(e.relatedTarget)) return;
    // Keyboard focus owns the tooltip even if scrolling moves the pointer away.
    // focusout still closes it when the player moves to another control.
    if (anchor?.contains(document.activeElement)) return;
    if (anchor && !anchor.contains(e.relatedTarget)) {
      if (tip.classList.contains("scrollable-history")) {
        clearTimeout(hideTimer);
        hideTimer = setTimeout(hide, 200);
      } else hide();
    }
  });
  document.addEventListener("focusin", (e) => { if(!tip.contains(e.target))show(find(e.target)); });
  document.addEventListener("focusout", (e) => {
    if (anchor && !anchor.contains(e.relatedTarget) && !tip.contains(e.relatedTarget)) hide();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && anchor) {
      hide();
      e.preventDefault();
    }
  });
  for (const event of ["dragstart", "close"]) document.addEventListener(event, hide, true);
  document.addEventListener(
    "scroll",
    (event) => {
      if (!tip.contains(event.target)) hide();
    },
    true,
  );
  document.addEventListener("killex:event-view",hide);
  window.addEventListener("resize", hide);
  document.addEventListener("visibilitychange", () => { if (document.hidden) hide(); });
  new MutationObserver(() => {
    if (!onArena()) return;
    hide();
    for (const node of document.querySelectorAll("#arena [title]")) {
      node.setAttribute("aria-label", node.getAttribute("title"));
      node.removeAttribute("title");
    }
  }).observe(document.body, { attributes: true, attributeFilter: ["data-screen"] });
  document.addEventListener("keydown",event=>{
    if(event.key==="Tab" && !event.shiftKey && event.target===anchor && actions.has(anchor)){
      const button=tip.querySelector("button");if(button){event.preventDefault();button.focus();}
    }
  });
  window.KillexBoosterTooltip = {
    show,
    attach(node, item) {
      if(item.gift)gifts.set(node,item.gift);else gifts.delete(node);
      if(item.action)actions.set(node,item.action);
      else actions.delete(node);
      if (item.until) node.dataset.tooltipUntil = String(item.until);
      else delete node.dataset.tooltipUntil;
      if (item.recipe) node.dataset.tooltipRecipe = JSON.stringify(item.recipe);
      node.dataset.boosterHintName = item.name;
      node.dataset.boosterHint = item.usage || item.effect || "";
      if (item.scrollable) node.dataset.tooltipScrollable = "true";
      if (!node.matches("button,a,input")) node.tabIndex = 0;
      if(anchor===node){hide();show(node);}
    },
  };
})();
