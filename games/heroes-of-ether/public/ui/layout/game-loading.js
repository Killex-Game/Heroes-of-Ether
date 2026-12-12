/* The lobby needs the runtime, an authenticated profile and the parsed interface. Artwork loads independently. */
(() => {
  "use strict";
  const root = document.getElementById("gameLoading"), status = document.getElementById("gameLoadingStatus"),
    progress = document.getElementById("gameLoadingProgress"), retry = document.getElementById("gameLoadingRetry");
  const deferred = new Map();
  let active = true, runtime = false, loaded = false, profile = false,
    fatal = false, failed = false, watchdog, reloadProfile;
  // The initial dialog is already open. The boot stylesheet hides the rest of the page
  // and KillexWindows defers other dialogs until the profile is ready.
  root.addEventListener("cancel", e => e.preventDefault());
  function fail(message, mustReload = false) {
    if (!active) return;
    fatal ||= mustReload;
    failed = true;
    status.textContent = message;
    retry.hidden = false;
    if(mustReload){window.KillexStartupFailure=true;document.dispatchEvent(new CustomEvent('killex:startup-failed'));}
  }
  function update() {
    progress.value = Number(runtime) + Number(profile) + Number(loaded);
    [...root.querySelectorAll(".boot-steps span")].forEach((node, i) => node.classList.toggle("is-ready", [runtime, profile, loaded][i]));
    if (!failed) status.textContent = "";
  }
  function complete() {
    update();
    if (!active || fatal || window.KillexMaintenance?.blocked || !runtime || !profile || !loaded) return;
    active = false;
    clearTimeout(watchdog);
    root.remove();
    document.documentElement.classList.remove("game-booting");
    document.dispatchEvent(new CustomEvent("killex:boot-ready"));
    for (const open of deferred.values()) open();
    deferred.clear();
  }
  function armWatchdog() {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      if (active && !fatal) fail("Не удалось открыть игру. Попробуй ещё раз.");
    }, 25000);
  }
  retry.onclick = () => {
    // A failed platform handshake is shared by every API call in this page.
    // Retry the launch itself, not another profile request with the same rejection.
    if (fatal || window.KillexPlatformSession?.loginFailure?.() || !reloadProfile || !runtime || !loaded) {
      location.reload(); return;
    }
    failed = false; retry.hidden = true; armWatchdog(); update(); reloadProfile();
  };
  window.addEventListener("error", e => {
    if (!active) return;
    if (e.target instanceof HTMLScriptElement || (e.target instanceof HTMLLinkElement && e.target.rel === "stylesheet") || (!runtime && e instanceof ErrorEvent))
      fail("Не удалось запустить игру. Попробуй загрузить её снова.", true);
  }, true);
  function interfaceReady() { loaded = true; complete(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", interfaceReady, {once:true});
  else queueMicrotask(interfaceReady);
  document.addEventListener("killex:availability-restored", () => {
    if (!active) return;
    if (runtime && !profile) reloadProfile?.();
    complete();
  });
  armWatchdog();
  window.KillexBoot = Object.freeze({
    get active() { return active; },
    defer(dialog, open) { deferred.set(dialog, open); },
    runtimeReady() { runtime = true; complete(); },
    setRetry(action) { reloadProfile = action; },
    profileReady(value) {
      if (!active) return;
      if (!value?.id || !value.wallet || !Number.isFinite(value.revision)) { fail("Не удалось получить данные героя."); return; }
      profile = true; if (!fatal) { failed = false; retry.hidden = true; } complete();
    },
    profileFailed() {
      if (!active || profile || fatal) return;
      clearTimeout(watchdog);
      const reason = window.KillexPlatformSession?.loginFailure?.();
      if (reason === "expired") {
        fail("Сеанс завершён. Закрой игру и открой её заново из приложения.");
        retry.hidden = true;
      } else if (reason === "rejected") {
        fail("Не удалось подтвердить вход. Закрой игру и открой её заново из приложения.");
      } else if (reason === "unavailable") {
        fail("Не удалось связаться с площадкой. Проверь соединение и попробуй снова.");
      } else {
        fail("Не удалось получить данные героя. Проверь соединение и попробуй снова.");
      }
    },

  });
})();
