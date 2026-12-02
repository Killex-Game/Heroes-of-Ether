"use strict";
(() => {
  const child = document.body.hasAttribute("data-joker-entry");
  let host;
  if (child) {
    try { if (parent !== window && parent.JokerTransition?.ownsFrame(window)) host = parent.JokerTransition; } catch {}
    if (!host) {
      const target = new URL("./", location.href);
      target.searchParams.set("event","joker");
      const chest = new URLSearchParams(location.search).get("chest");
      if (chest) target.searchParams.set("chest",chest);
      location.replace(target);
      return;
    }
  }

  const view = crypto.randomUUID();
  const signalKey = "killex.joker.view-change";
  let layer, frame, loading, blocker, opener, entering = false, leaving = false, leaseTimer, busyTimer;
  const active = () => !!(entering || layer?.open || blocker?.open);
  function changed() {
    document.dispatchEvent(new Event("killex:event-view"));
    window.KillexActivity?.sync();
  }
  function signal() {
    try { localStorage.setItem(signalKey, crypto.randomUUID()); } catch {}
  }
  async function lease(action, keepalive = false) {
    const res = await fetch("/api/joker/lobby", {method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({action,view}), keepalive, signal:AbortSignal.timeout(8000)});
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error || "Не удалось открыть событие."), {code:data.code});
  }
  function show() {
    if (!loading) {
      loading = document.createElement("dialog");
      loading.className = "joker-transition";
      loading.dataset.layout = "fullscreen";
      loading.setAttribute("aria-label","Переход в лобби события");
      loading.innerHTML = '<div class="joker-loading-center"><div class="joker-loading-cards" aria-hidden="true"><i></i><i></i><i></i></div><h2>Джокер и Фокусник</h2><p role="status"></p><div class="joker-loading-actions" hidden><a href="./">В лобби</a><button type="button">Попробовать снова</button></div></div>';
      loading.addEventListener("cancel",e=>e.preventDefault());
      document.body.append(loading);
      loading.querySelector("a").onclick = e => { e.preventDefault(); host ? host.leave() : leave(); };
    }
    loading.querySelector("p").textContent = "Открываем лобби события…";
    loading.querySelector(".joker-loading-actions").hidden = true;
    if (!loading.open) loading.showModal();
    return loading;
  }
  function close() { if (loading?.open) loading.close(); }
  function failed(retry, error) {
    const dialog = show(), actions = dialog.querySelector(".joker-loading-actions");
    dialog.querySelector("p").textContent = error || "Не удалось загрузить лобби события.";
    actions.hidden = false;
    actions.querySelector("button").onclick = () => { close(); retry(); };
  }
  function block(busy) {
    if (child || entering || layer?.open || window.KillexBoot?.active) return;
    if (!busy) {
      clearInterval(busyTimer);
      if (blocker?.open) { blocker.close(); changed(); document.dispatchEvent(new Event("killex:events-changed")); }
      return;
    }
    if (!blocker) {
      blocker = document.createElement("dialog");
      blocker.className = "transaction-notice";
      blocker.setAttribute("aria-label","Событие открыто в другой вкладке");
      const text = document.createElement("p");
      text.textContent = "Событие открыто в другой вкладке. Вернись из него в лобби, чтобы играть здесь.";
      blocker.append(text);
      blocker.oncancel = e => e.preventDefault();
      document.body.append(blocker);
    }
    if (!blocker.open) { blocker.showModal(); changed(); busyTimer = setInterval(checkBusy,5000); }
  }
  let busyGeneration = 0;
  async function checkBusy() {
    const generation = ++busyGeneration;
    if (child || entering || layer?.open || document.hidden) return;
    try {
      const res = await fetch("/api/joker/lobby",{cache:"no-store",signal:AbortSignal.timeout(6000)});
      if (res.ok) { const data = await res.json(); if (generation === busyGeneration) block(data.busy); }
    } catch {}
  }
  async function leave() {
    if (leaving) return;
    leaving = true;
    clearInterval(leaseTimer);
    const owned = !!frame;
    frame?.remove(); frame = null;
    if (owned) {
      try { await lease("leave",true); } catch {}
    }
    layer?.remove(); layer = null;
    close(); entering = false; leaving = false;
    changed(); signal();
    if (owned) document.dispatchEvent(new Event("killex:events-changed"));
    if (opener?.isConnected) opener.focus({preventScroll:true});
  }
  let renewing = false;
  async function renew() {
    if (renewing || leaving || !layer?.open) return;
    renewing = true;
    try { await lease("enter"); }
    catch (e) {
      if (e.code === "EVENT_LOBBY_BUSY") { await leave(); block(true); }
    } finally { renewing = false; }
  }
  async function enter(chest) {
    if (child || active() || leaving || document.body.dataset.screen === "arena") return;
    entering = true; opener = document.activeElement; changed(); show();
    try { await lease("enter"); }
    catch (e) {
      entering = false; close(); changed();
      if (e.code === "EVENT_LOBBY_BUSY") block(true); else failed(()=>enter(chest),e.message);
      return;
    }
    layer = document.createElement("dialog");
    layer.className = "joker-event-layer";
    layer.dataset.layout = "fullscreen";
    layer.setAttribute("aria-label","Джокер и Фокусник");
    layer.oncancel = e => e.preventDefault();
    frame = document.createElement("iframe");
    frame.setAttribute("aria-label","Джокер и Фокусник"); frame.allow = "autoplay; fullscreen";
    const target = new URL("joker.html",location.href);
    if (chest) target.searchParams.set("chest",chest);
    frame.src = target.href;
    layer.append(frame); document.body.append(layer);
    close(); layer.showModal(); frame.focus();
    entering = false; signal(); changed();
    leaseTimer = setInterval(renew,15000);
  }
  let openingCurrencyShop = false;
  function offerEtherTopUp(source, balance, price) {
    if (!layer?.open || frame?.contentWindow !== source) return false;
    openingCurrencyShop = true;
    try { return window.KillexDonationUI.offerIfShort({bucks:balance}, "bucks", price); }
    finally { openingCurrencyShop = false; }
  }
  function allowsPurchaseDialog(dialog) {
    if (!layer?.open) return false;
    if (dialog.id === "donationDialog") return openingCurrencyShop;
    return (dialog.id === "mockPaymentDialog" || dialog.id === "chestRewardDialog") &&
      !!document.getElementById("donationDialog")?.open;
  }
  window.JokerTransition = {enter,show,close,failed,leave,block,checkBusy,offerEtherTopUp,allowsPurchaseDialog,
    currencyShopView:()=>layer?.open && document.getElementById("donationDialog")?.open ? view : null,
    get active(){return active();}, get view(){return host ? host.view : view;},
    ownsFrame:win=>!!frame && frame.contentWindow===win};
  if (child) {
    document.addEventListener("click",e=>{
      if (e.target.closest('a[href="./"]')) { e.preventDefault(); host.leave(); }
    });
    show(); return;
  }
  addEventListener("storage",e=>{if(e.key===signalKey)checkBusy();});
  addEventListener("pagehide",()=>{ if (frame) { clearInterval(leaseTimer); lease("leave",true).catch(()=>{}); } });
  addEventListener("pageshow",e=>{ if (e.persisted && frame) { clearInterval(leaseTimer); leaseTimer=setInterval(renew,15000); renew(); } else if(e.persisted)checkBusy(); });
  document.addEventListener("visibilitychange",()=>{if (!document.hidden) frame ? renew() : checkBusy();});
  document.addEventListener("killex:boot-ready",()=>{
    const url=new URL(location.href);
    if (url.searchParams.get("event")!=="joker") { checkBusy(); return; }
    const chest=url.searchParams.get("chest");
    url.searchParams.delete("event"); url.searchParams.delete("chest"); history.replaceState(history.state,"",url);
    setTimeout(()=>{ if (document.querySelector('dialog[data-required="true"][open],dialog[data-cosmos="true"][open]') || window.KillexLobbyGuide?.holding) return; enter(chest); },0);
  });
})();
