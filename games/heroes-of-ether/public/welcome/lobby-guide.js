"use strict";
(() => {
  const {steps, make, primer} = window.KillexGuideContent;
  const $ = (selector) => document.querySelector(selector);
  const preview = document.documentElement.hasAttribute("data-welcome-preview") &&
    new URLSearchParams(location.search).get("preview") === "stars";
  const deferred = new Set();
  const last = steps.length - 1;
  let phase = "loading", playerId, demo = false, index = 0, latestRevision = -1;
  let layer, ring, arrow, card, back, next, title, speech, pager, primerDialog;
  let pendingFinish = false, finishId, frame = 0, focusTarget, resizeWatch;

  const inProfile = () => index >= 1 && index <= 3;
  const profileWindow = () => $("#playerProfileDialog");
  const holding = () => ["naming", "replay", "tour", "leaving"].includes(phase);
  function key() { return window.KillexPlatform.storageKey(".effiTour.v1." + playerId + (demo ? ".preview" : "")); }
  function readStep() {
    try {
      const raw = localStorage.getItem(key());
      return raw === null ? 0 : Math.min(last + 1, Math.max(0, Number.parseInt(raw, 10) || 0));
    } catch { return 0; }
  }
  function saveStep(done = false) {
    try { if (done) localStorage.removeItem(key()); else localStorage.setItem(key(), String(index)); } catch {}
  }
  function deferWindow(dialog) {
    if (!holding() || dialog.id === "personalDialog" && phase === "naming" ||
        dialog.id === "playerProfileDialog" && phase === "tour" && (index === 0 || inProfile())) return false;
    if (dialog.isConnected) deferred.add(dialog);
    return true;
  }
  function deliver() {
    if (phase !== "idle" || document.hidden || document.body.dataset.screen !== "lobby" ||
        window.KillexBoot?.active || window.KillexMaintenance?.blocked || $("dialog[open]")) return;
    for (const dialog of deferred) {
      deferred.delete(dialog);
      if (dialog.isConnected) { window.KillexWindows.open(dialog); break; }
    }
  }
  function start() {
    phase = "tour";
    index = readStep();
    queueMicrotask(render);
  }
  window.KillexLobbyGuide = {
    get holding() { return holding(); },
    get waitingForReplay() { return phase === "replay"; },
    startReplay() { if (phase === "replay") start(); },
    deferWindow, positionCard,
  };
  document.addEventListener("killex:profile", ({detail: p}) => {
    if (!p?.id) return;
    if (playerId !== p.id) {
      cleanup();
      playerId = p.id; latestRevision = -1; phase = "loading"; demo = false; finishId = null;
      deferred.clear();
    }
    if (Number.isFinite(p.revision)) {
      if (p.revision < latestRevision) return;
      latestRevision = p.revision;
    }
    if (phase !== "loading" && phase !== "naming") return;
    if (p.personal?.introPending) { phase = "naming"; return; }
    if (p.personal?.guidePending || phase === "naming") { start(); return; }
    if (preview) {
      demo = true;
      if (readStep() > 0) start(); else phase = "replay";
    } else {
      demo = true;
      let replaying = false;
      try { replaying = localStorage.getItem(key()) !== null; } catch {}
      if (replaying) start(); else phase = "idle";
    }
  });
  document.addEventListener("DOMContentLoaded", () => {
    const gear = $("#settingsButton");
    const help = make("button", "", "?");
    help.type = "button"; help.id = "repeatLobbyGuide";
    help.title = "Повторить обучение с Эффи";
    help.setAttribute("aria-label", help.title);
    gear.before(help);
    help.addEventListener("click", () => {
      if (phase !== "idle" || !playerId || document.body.dataset.screen !== "lobby" || $("dialog[open]")) return;
      if (gear.getAttribute("aria-expanded") === "true") gear.click();
      const owner = playerId;
      const dialog = make("dialog", "transaction-notice effi-replay-confirm");
      const heading = make("h2", "", "Пройти обучение с Эффи заново?");
      heading.id = "effiReplayHeading";
      dialog.setAttribute("aria-labelledby", heading.id);
      const actions = make("form");
      actions.method = "dialog";
      const cancel = make("button", "sf-button sf-tertiary", "Отмена");
      cancel.value = "cancel";
      cancel.autofocus = true;
      const confirm = make("button", "sf-button sf-primary", "Пройти заново");
      confirm.value = "replay";
      actions.append(cancel, confirm); dialog.append(heading, actions);
      document.body.append(dialog);
      dialog.addEventListener("close", () => {
        dialog.remove();
        if (dialog.returnValue !== "replay" || phase !== "idle" || playerId !== owner ||
            document.body.dataset.screen !== "lobby") return;
        demo = true;
        index = 0;
        saveStep();
        start();
      }, {once:true});
      dialog.showModal();
    });
  });
  function build() {
    if (layer) return;
    layer = make("div", "effi-tour-layer");
    if (typeof layer.showPopover === "function") layer.setAttribute("popover", "manual");
    else layer.classList.add("effi-tour-fallback");
    ring = make("div", "effi-tour-ring");
    arrow = make("div", "effi-tour-arrow");
    card = make("section", "effi-tour-card");
    card.setAttribute("aria-label", "Подсказка Эффи");
    const art = make("img", "effi-portrait");
    art.src = "/assets/characters/effi/guide.webp"; art.alt = "Эффи";
    const words = make("div", "effi-tour-words");
    words.setAttribute("aria-live", "polite");
    title = make("h2"); speech = make("p"); words.append(title, speech);
    const actions = make("div", "effi-tour-actions");
    pager = make("small"); back = make("button", "sf-button sf-tertiary", "Назад");
    next = make("button", "sf-button sf-primary", "Дальше");
    back.type = next.type = "button";
    back.onclick = () => go(index - 1);
    next.onclick = () => go(index + 1);
    actions.append(pager, back, next); card.append(art, words, actions);
    layer.append(ring, arrow, card);
    resizeWatch = new ResizeObserver(schedulePosition);
    resizeWatch.observe(card);
  }
  function cleanup() {
    resizeWatch?.disconnect(); resizeWatch = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0; focusTarget = null;
    layer?.remove(); layer = null;
    if (primerDialog) { primerDialog.close(); primerDialog.remove(); primerDialog = null; }
  }
  function go(n) {
    if (phase !== "tour" || n < 0 || n > last + 1) return;
    const wasMini = inProfile();
    index = n; saveStep();
    if (wasMini && !inProfile()) profileWindow()?.close();
    render();
  }
  function anchor() {
    const [selector] = steps[index];
    return (inProfile() ? profileWindow() : document)?.querySelector(selector);
  }
  function render() {
    if (phase !== "tour" || window.KillexBoot?.active || window.KillexMaintenance?.blocked ||
        $("#personalDialog[open], #welcomeReplay[open]") || document.body.dataset.screen !== "lobby") return;
    if (index > last) { openPrimer(); return; }
    if (inProfile() && !profileWindow()?.open) {
      $("#openSelfProfile")?.click();
      return;
    }
    const target = anchor();
    if (!target) return;
    const [, heading, message, action] = steps[index];
    build();
    const host = inProfile() ? profileWindow() : document.body;
    if (layer.parentNode !== host) host.append(layer);
    if (layer.hasAttribute("popover") && !layer.matches(":popover-open")) layer.showPopover();
    layer.dataset.step = String(index);
    card.classList.toggle("effi-currency-card", target.matches(".lobby-balances"));
    title.textContent = heading; speech.textContent = message;
    pager.textContent = (index + 1) + " / " + steps.length;
    back.hidden = index === 0;
    next.hidden = !!action;
    target.scrollIntoView({block:"nearest", inline:"nearest", behavior:"instant"});
    if (focusTarget) resizeWatch.unobserve(focusTarget);
    focusTarget = target;
    resizeWatch.observe(target);
    (action ? $(action) : next)?.focus({preventScroll:true});
    position();
  }
  function schedulePosition() {
    if (!frame && layer?.isConnected) frame = requestAnimationFrame(() => { frame = 0; position(); });
  }
  function position() {
    if (!layer?.isConnected || phase !== "tour" || index > last) return;
    const target = anchor();
    if (!target) return;
    positionCard(target, card, ring, arrow, steps[index][3] ? $(steps[index][3]) : target);
  }
  function positionCard(target, card, ring, arrow, pointed = target) {
    const doc = target.ownerDocument;
    const clamp = (v, low, high) => Math.max(low, Math.min(v, high));
    const w = doc.documentElement.clientWidth, h = doc.defaultView.innerHeight, pad = 8;
    const raw = target.getBoundingClientRect();
    const x = clamp(raw.left - 4, 2, w - 3), y = clamp(raw.top - 4, 2, h - 3);
    const right = clamp(raw.right + 4, x + 1, w - 2), bottom = clamp(raw.bottom + 4, y + 1, h - 2);
    Object.assign(ring.style, {left:x+"px", top:y+"px", width:(right-x)+"px", height:(bottom-y)+"px"});
    const a = pointed.getBoundingClientRect();
    const cx = clamp((a.left+a.right)/2, x, right), cy = clamp((a.top+a.bottom)/2, y, bottom);
    const cw = card.offsetWidth, ch = card.offsetHeight, gap = 30;
    const candidates = [
      [right+gap, cy-ch/2], [x-gap-cw, cy-ch/2], [cx-cw/2, bottom+gap], [cx-cw/2, y-gap-ch],
    ];
    let best, min = Infinity;
    for (const [px, py] of candidates) {
      const left = clamp(px,pad,w-cw-pad), top = clamp(py,pad,h-ch-pad);
      const overlap = Math.max(0, Math.min(left+cw,right)-Math.max(left,x)) *
        Math.max(0,Math.min(top+ch,bottom)-Math.max(top,y));
      const cost = overlap*1000 + Math.hypot(px-left,py-top);
      if (cost < min) { best = [left,top]; min = cost; }
    }
    const [left,top] = best;
    Object.assign(card.style,{left:left+"px",top:top+"px"});
    const ex = clamp(cx,left,left+cw), ey = clamp(cy,top,top+ch);
    const ax = ex < a.left ? a.left : ex > a.right ? a.right : clamp(ex,a.left,a.right);
    const ay = ey < a.top ? a.top : ey > a.bottom ? a.bottom : clamp(ey,a.top,a.bottom);
    const angle = Math.atan2(ay-ey,ax-ex);
    Object.assign(arrow.style,{left:(ax-4*Math.cos(angle))+"px",top:(ay-4*Math.sin(angle))+"px",
      transform:"rotate("+angle+"rad)"});
  }
  function openPrimer() {
    if (primerDialog) return;
    cleanup();
    primerDialog = make("dialog", "effi-primer");
    primerDialog.id = "effiArenaPrimer";
    primerDialog.setAttribute("aria-labelledby","effiPrimerTitle");
    const header = make("header"), portrait = make("img", "effi-portrait");
    portrait.src = "/assets/characters/effi/guide.webp"; portrait.alt = "Эффи";
    const heading = make("h2", "", "Твой первый выход на арену");
    heading.id = "effiPrimerTitle"; header.append(portrait, heading);
    const footer = make("footer"), status = make("p", "effi-primer-status");
    status.setAttribute("role","alert");
    const lobby = make("button", "sf-button sf-tertiary", "Остаться в лобби");
    const play = make("button", "sf-button sf-primary", "На арену");
    lobby.type = play.type = "button";
    const finish = async (enter) => {
      if (pendingFinish) return;
      pendingFinish = true; lobby.disabled = play.disabled = true; status.textContent = "";
      try {
        if (!demo) {
          finishId ||= window.KillexRequestIds.create();
          const res = await fetch("/api/profile/lobby-guide/finish", {method:"POST", headers:{"Content-Type":"application/json"},
            body:JSON.stringify({requestId:finishId}), signal:AbortSignal.timeout(10000)});
          if (!res.ok) throw Error();
        }
        phase = enter ? "leaving" : "idle";
        saveStep(true); cleanup();
        if (enter) {
          $("#joinForm").requestSubmit($("#playButton"));
          // Joining can be cancelled before the arena itself is shown.
          if (!window.KillexArenaTransition?.active) phase = "idle";
        }
        deliver();
      } catch {
        status.textContent = "Не удалось сохранить обучение. Попробуй ещё раз.";
        lobby.disabled = play.disabled = false;
      } finally { pendingFinish = false; }
    };
    lobby.onclick = () => finish(false); play.onclick = () => finish(true);
    footer.append(lobby, play); primerDialog.append(header, primer(), status, footer);
    document.body.append(primerDialog);
    primerDialog.addEventListener("cancel", e => e.preventDefault());
    primerDialog.showModal(); play.focus({preventScroll:true});
  }
  function intercept(e) {
    if (phase !== "tour" || window.KillexMaintenance?.blocked || primerDialog ||
        $("#personalDialog[open], #welcomeReplay[open]")) return;
    if (layer?.contains(e.target)) return;
    if ((index === 0 || inProfile()) && e.target.closest("#openSelfProfile, #playerProfileDialog .personal-close")) return;
    if (index === last && e.target.closest("#playButton")) return;
    if (index === last && e.type === "submit" && e.target.id === "joinForm") {
      e.preventDefault(); e.stopImmediatePropagation(); go(last+1); return;
    }
    e.preventDefault(); e.stopImmediatePropagation();
  }
  document.addEventListener("click", intercept, true);
  document.addEventListener("submit", intercept, true);
  document.addEventListener("keydown", e => {
    if (phase !== "tour" || primerDialog || !layer?.isConnected || window.KillexMaintenance?.blocked) return;
    if (e.key === "Tab") {
      const controls = [steps[index][3] && $(steps[index][3]), back, next].filter(el => el && !el.hidden);
      const current = controls.indexOf(document.activeElement);
      e.preventDefault(); controls[(current+(e.shiftKey?-1:1)+controls.length)%controls.length]?.focus({preventScroll:true});
    } else if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  document.addEventListener("killex:profile-scene", () => {
    if (phase !== "tour" || !profileWindow()?.open) return;
    if (index === 0) go(1); else if (inProfile()) render();
  });
  document.addEventListener("close", e => {
    if (phase === "leaving" && e.target.matches(".arena-transition")) phase = "idle";
    if (phase === "tour" && inProfile() && e.target === profileWindow() && !e.target.open) go(0);
    if (phase === "tour" && (e.target.id === "personalDialog" || e.target.id === "welcomeReplay")) queueMicrotask(render);
    queueMicrotask(deliver);
  }, true);
  document.addEventListener("killex:boot-ready", () => {
    if (phase === "tour") queueMicrotask(render);
    new MutationObserver(() => {
      if (phase === "leaving" && document.body.dataset.screen !== "lobby") phase = "idle";
      deliver();
    }).observe(document.body,{attributes:true,attributeFilter:["data-screen"]});
  });
  document.addEventListener("visibilitychange", deliver);
  window.addEventListener("resize", schedulePosition);
  document.addEventListener("scroll", schedulePosition, true);
})();
