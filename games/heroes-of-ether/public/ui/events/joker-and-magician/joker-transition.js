"use strict";
(() => {
  const child = document.body.hasAttribute("data-joker-entry");
  let winter = new URLSearchParams(location.search).get("event")==="winter";
  const title = () => winter ? "Новогодняя суета" : "Джокер и Фокусник";
  const lobbyEndpoint = isWinter => isWinter ? "/api/winter-bustle/lobby" : "/api/joker/lobby";
  const resources = new Map();
  function load(tag, url) {
    if (!resources.has(url)) {
      const node = document.createElement(tag);
      if (tag === "link") { node.rel = "stylesheet"; node.href = url; }
      else { node.async = false; node.src = url; }
      const ready = new Promise((resolve, reject) => {
        node.onload = resolve;
        node.onerror = () => {
          resources.delete(url);
          node.remove();
          reject(Error("Не удалось загрузить новогоднее лобби."));
        };
        document.head.append(node);
      });
      resources.set(url, ready);
    }
    return resources.get(url);
  }
  let preparation;
  function prepareWinter() {
    if(preparation)return preparation;
    const tasks=[load("link","ui/events/winter-bustle/winter.css?v=20261208-mobile-return"),
      load("script","ui/events/winter-bustle/decor.js?v=20261208-effi-welcome")];
    if(child)tasks.push(load("script","shared/winter-bustle.js?v=20261205-winter-layout-presents"),
      load("link","welcome/guide.css?v=20261206-effi-sprite"),
      load("script","ui/events/winter-bustle/effi-tour.js?v=20261208-mobile-return"),
      load("script","ui/events/winter-bustle/workshop.js?v=20261207-tab-name"));
    if(child) load("script","ui/boosters/booster-tooltip.js?v=20261207-popover-fallback").catch(()=>{});
    preparation=Promise.all(tasks).catch(error=>{preparation=null;throw error;});
    return preparation;
  }
  let host;
  if (child) {
    try { if (parent !== window && parent.JokerTransition?.ownsFrame(window)) host = parent.JokerTransition; } catch {}
    if (!host) {
      const target = new URL("./", location.href);
      target.searchParams.set("event",winter ? "winter" : "joker");
      const chest = new URLSearchParams(location.search).get("chest");
      if (chest) target.searchParams.set("chest",chest);
      location.replace(target);
      return;
    }
  }

  const view = window.KillexRequestIds.create();
  const hostLoader = child && winter && typeof host?.frameReady === "function";
  const signalKey = "killex.joker.view-change";
  let layer, frame, loading, blocker, opener, entering = false, leaving = false, leaseTimer, busyTimer, frameTimer;
  let winterArena = false;
  let lastLeaseAt = -Infinity;
  const active = () => !!(entering || layer?.open || blocker?.open);
  function changed() {
    document.dispatchEvent(new Event("killex:event-view"));
    window.KillexActivity?.sync();
  }
  function signal() {
    try { localStorage.setItem(signalKey, window.KillexRequestIds.create()); } catch {}
  }
  // Only a browser that previously acquired this exact view can release it.
  const leaseKey = "killex.event-view.owner.v1";
  function savedLease() {
    try { return JSON.parse(localStorage.getItem(leaseKey)); } catch { return null; }
  }
  function forgetLease(id) {
    try { if (savedLease()?.view === id) localStorage.removeItem(leaseKey); } catch {}
  }
  async function lease(action, keepalive = false, target = {view, winter}) {
    const startedAt = performance.now();
    const res = await fetch(lobbyEndpoint(target.winter), {method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({action,view:target.view}), keepalive, signal:AbortSignal.timeout(8000)});
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error || "Не удалось открыть событие."), {code:data.code});
    if (action === "enter") {
      lastLeaseAt = startedAt;
      try { localStorage.setItem(leaseKey, JSON.stringify(target)); } catch {}
    } else forgetLease(target.view);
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
    loading.classList.toggle("winter-entry",winter);
    const picture = loading.querySelector(".joker-loading-cards");
    if (picture.dataset.event !== (winter ? "winter" : "joker")) {
      picture.dataset.event = winter ? "winter" : "joker";
      picture.innerHTML = winter
        ? '<svg viewBox="0 0 120 150" aria-hidden="true"><path class="winter-tree-stroke" pathLength="1" d="M60 139v-14C21 133 1 124 25 112S111 88 91 82 23 96 30 83 94 58 80 52 37 64 42 54 76 36 69 33 52 39 55 33L61 26"/><path fill="#f3b83b" stroke="#e39b30" stroke-linejoin="round" d="m61 6 3.2 7 7.5 1-5.6 5.3 1.5 7.5-6.6-3.8-6.6 3.8 1.5-7.5-5.6-5.3 7.5-1z"/></svg>'
        : '<i></i><i></i><i></i>';
    }
    loading.querySelector("h2").textContent = title();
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
    actions.querySelector("button").onclick = () => { if (!winter) close(); retry(); };
  }
  let dismissedBusy = false;
  function dismissBlocker() {
    dismissedBusy = true;
    clearInterval(busyTimer);
    if (blocker?.open) { blocker.close(); changed(); }
  }
  function block(busy, requested = false) {
    if (child || entering || layer?.open || window.KillexBoot?.active) return;
    if (!busy) {
      dismissedBusy = false;
      clearInterval(busyTimer);
      if (blocker?.open) { blocker.close(); changed(); document.dispatchEvent(new Event("killex:events-changed")); }
      return;
    }
    if (dismissedBusy && !requested) return;
    if (requested) dismissedBusy = false;
    if (!blocker) {
      blocker = document.createElement("dialog");
      blocker.className = "transaction-notice";
      blocker.setAttribute("aria-label","Событие открыто в другой вкладке");
      const text = document.createElement("p");
      const actions = document.createElement("div");
      actions.className = "event-busy-actions";
      const resume = document.createElement("button"), dismiss = document.createElement("button");
      resume.type = dismiss.type = "button";
      resume.className = "sf-button sf-primary";
      dismiss.className = "sf-button";
      resume.textContent = "Играть здесь";
      dismiss.textContent = "Закрыть";
      dismiss.onclick = dismissBlocker;
      blocker.oncancel = e => { e.preventDefault(); dismissBlocker(); };
      resume.onclick = async () => {
        const owner = savedLease();
        if (!owner?.view) { await checkBusy(); return; }
        resume.disabled = true;
        try {
          await lease("leave", false, owner);
          signal();
          await checkBusy(true);
        } catch { text.textContent = "Связь прервалась. Попробуй ещё раз или закрой окно"; }
        finally { resume.disabled = false; }
      };
      actions.append(resume, dismiss);
      blocker.append(text, actions);
      document.body.append(blocker);
    }
    blocker.querySelector("p").textContent = savedLease()?.view
      ? "Событие ещё открыто. Можно вернуться в обычное лобби на этом устройстве"
      : "Событие открыто в другой вкладке или на другом устройстве. Для участия здесь выйди из него там";
    blocker.querySelector(".sf-primary").hidden = !savedLease()?.view;
    if (!blocker.open) { blocker.showModal(); changed(); busyTimer = setInterval(checkBusy,5000); }
  }
  let busyGeneration = 0;
  async function checkBusy(reportFailure = false) {
    const generation = ++busyGeneration;
    if (child || entering || layer?.open || document.hidden) return;
    try {
      const res = await fetch("/api/joker/lobby",{cache:"no-store",signal:AbortSignal.timeout(6000)});
      if (!res.ok) throw Error();
      const data = await res.json();
      if (generation === busyGeneration) block(data.busy);
    } catch (error) {
      if (reportFailure === true) throw error;
    }
  }
  async function leave() {
    if (leaving) return;
    leaving = true;
    clearInterval(leaseTimer);
    clearTimeout(frameTimer);
    const owned = !!frame;
    if (frame) closeWinterTops(frame.contentWindow);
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
  async function renew(force = false) {
    if (renewing || leaving || !layer?.open) return;
    // Two normal 15 s ticks between renewals; retry on the next tick after a failure.
    // The lobby presence expires at 60 s, the one-tab lease at 90 s.
    if (!force && performance.now() - lastLeaseAt < 24000) return;
    renewing = true;
    try { await lease("enter"); }
    catch (e) {
      if (e.code === "EVENT_LOBBY_BUSY") { await leave(); block(true); }
    } finally { renewing = false; }
  }
  function openLayer() {
    layer = document.createElement("dialog");
    layer.className = "joker-event-layer";
    layer.dataset.layout = "fullscreen";
    layer.setAttribute("aria-label",title());
    layer.oncancel = e => e.preventDefault();
    document.body.append(layer);
    layer.showModal();
  }
  function frameReady(source) {
    if (!frame || frame.contentWindow !== source || leaving) return;
    clearTimeout(frameTimer);
    close();
    if (winter) document.dispatchEvent(new CustomEvent("killex:winter-frame-ready", {detail:source.document}));
    frame.focus();
  }
  function setWinterArena(source, active) {
    if (!winter || !frame || frame.contentWindow !== source || leaving || winterArena === active) return;
    winterArena = active;
    changed();
  }
  async function enter(chest, winterEntry = false) {
    if (child || active() || leaving || document.body.dataset.screen === "arena") return;
    winter = winterEntry;
    winterArena = false;
    entering = true; opener = document.activeElement; changed();
    if (winter) { close(); openLayer(); }
    show();
    try { await lease("enter"); }
    catch (e) {
      layer?.remove(); layer = null;
      entering = false; close(); changed();
      if (e.code === "EVENT_LOBBY_BUSY") block(true, true); else failed(()=>enter(chest,winterEntry),e.message);
      return;
    }
    if (!winter) { close(); openLayer(); }
    frame = document.createElement("iframe");
    frame.setAttribute("aria-label",title()); frame.allow = "autoplay; fullscreen";
    const target = new URL("joker.html",location.href);
    target.searchParams.set("embedded","1");
    target.searchParams.set("v","20261208-mobile-return");
    if (winter) {
      target.searchParams.set("event","winter");
      frameTimer = setTimeout(() => failed(async () => { await leave(); enter(chest,true); },
        "Не удалось открыть зимнее лобби. Проверь соединение и попробуй снова."), 25000);
    }
    if (chest) target.searchParams.set("chest",chest);
    frame.src = target.href;
    layer.append(frame);
    if (!winter) frame.focus();
    entering = false; signal(); changed();
    leaseTimer = setInterval(renew,15000);
  }
  let openingCurrencyShop = false;
  function offerEtherTopUp(source, balance, price) {
    if (!layer?.open || frame?.contentWindow !== source) return false;
    openingCurrencyShop = true;
    try { return window.KillexDonationUI?.offerIfShort({bucks:balance}, "bucks", price) || false; }
    finally { openingCurrencyShop = false; }
  }
  let openingWinterTops = false;
  function openWinterTops(source) {
    if (!winter || !layer?.open || frame?.contentWindow !== source) return;
    openingWinterTops = true;
    try { document.dispatchEvent(new CustomEvent("killex:open-event-top", {detail:{winter:true}})); }
    finally { openingWinterTops = false; }
  }
  function closeWinterTops(source) {
    if (winter && frame?.contentWindow === source) document.getElementById("topsDialog")?.close();
  }
  function allowsLobbyDialog(dialog) {
    if (!layer?.open) return false;
    if (dialog.id === "topsDialog") return openingWinterTops;
    if (dialog.id === "donationDialog") return openingCurrencyShop;
    return dialog.id === "chestRewardDialog" &&
      !!document.getElementById("donationDialog")?.open;
  }
  function prepareChestDestination() {
    return Promise.all([
      load("link","styles/components/booster-exchange.css?v=20261206-winter-chest"),
      load("script","ui/progression/chest-destination.js?v=20261206-winter-chest")
    ]);
  }
  async function preparePresent() {
    await load("script","ui/events/winter-bustle/present-opening.js?v=20261207-booster-icons");
    return window.KillexWinterPresent;
  }
  window.JokerTransition = {enter,prepareWinter,preparePresent,prepareChestDestination,enterWinter:()=>enter(null,true),show,frameReady,
    close:hostLoader ? ()=>host.frameReady(window) : close,
    failed:hostLoader ? (retry,error)=>host.frameFailed(window,retry,error) : failed,
    frameFailed(source,retry,error){
      if (!frame || frame.contentWindow !== source) return;
      clearTimeout(frameTimer);
      failed(()=>{show();retry();},error);
    },
    leave,block,checkBusy,offerEtherTopUp,allowsLobbyDialog,openWinterTops,closeWinterTops,
    currencyShopView:()=>layer?.open && document.getElementById("donationDialog")?.open ? view : null,
    setWinterArena,
    get winterLobby(){return winter && !winterArena && (entering || !!layer?.open);},
    get active(){return active();}, get view(){return host ? host.view : view;},
    ownsFrame:win=>!!frame && frame.contentWindow===win};
  if (child) {
    document.addEventListener("click",e=>{
      if (e.target.closest('a[href="./"]')) { e.preventDefault(); host.leave(); }
    });
    document.body.dataset.eventKind = winter ? "winter" : "joker";
    if (winter) {
      document.body.dataset.winter = "true";
      prepareWinter().catch(()=>{}); // start() handles load failures and retries.
    }
    if (!hostLoader) show();
    return;
  }
  addEventListener("storage",e=>{if(e.key===signalKey)checkBusy();});
  addEventListener("pagehide",()=>{ if (frame) { clearInterval(leaseTimer); lease("leave",true).catch(()=>{}); } });
  addEventListener("pageshow",e=>{ if (e.persisted && frame) { clearInterval(leaseTimer); leaseTimer=setInterval(renew,15000); renew(true); } else if(e.persisted)checkBusy(); });
  document.addEventListener("visibilitychange",()=>{if (!document.hidden) frame ? renew(true) : checkBusy();});
  document.addEventListener("killex:boot-ready",()=>{
    const url=new URL(location.href);
    const winterEntry=url.searchParams.get("event")==="winter";
    if (!winterEntry && url.searchParams.get("event")!=="joker") { checkBusy(); return; }
    const chest=url.searchParams.get("chest");
    url.searchParams.delete("event"); url.searchParams.delete("chest"); history.replaceState(history.state,"",url);
    setTimeout(()=>{ if (document.querySelector('dialog[data-required="true"][open],dialog[data-cosmos="true"][open]') || window.KillexLobbyGuide?.holding) return; enter(chest,winterEntry); },0);
  });
})();
