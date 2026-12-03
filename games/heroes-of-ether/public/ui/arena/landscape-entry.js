"use strict";
(() => {
  let visit = null;
  const touchDevice = () => navigator.maxTouchPoints > 0 && matchMedia("(pointer: coarse)").matches;
  let gestureRequest = null;
  let preferredAtLaunch = false;
  function preferLandscape(fromGesture) {
    if (!touchDevice() || !screen.orientation?.lock || document.visibilityState === "hidden") return;
    if (gestureRequest) return gestureRequest;
    const request = async () => {
      try {
        if (fromGesture && !document.fullscreenElement && document.fullscreenEnabled &&
            !matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches) {
          try { await document.documentElement.requestFullscreen(); } catch {}
        }
        await screen.orientation.lock("landscape");
        return true;
      } catch {
        // Embedded browsers may reserve orientation and fullscreen for the host.
      }
    };
    if (!fromGesture) return request();
    gestureRequest = request().finally(() => { gestureRequest = null; });
    return gestureRequest;
  }
  if (touchDevice()) {
    const firstTap = event => {
      if (!event.isTrusted || event.target.closest?.("input, textarea, select, [contenteditable]")) return;
      document.removeEventListener("click", firstTap, true);
      if (preferredAtLaunch || event.target.closest?.("#fullscreenToggle")) return;
      void preferLandscape(true);
    };
    document.addEventListener("click", firstTap, true);
    Promise.resolve(preferLandscape(false)).then(locked => { preferredAtLaunch = locked === true; });
  }
  function stop() {
    const current = visit;
    visit = null;
    if (!current) return;
    current.abort.abort();
    current.dialog?.close();
    current.dialog?.remove();
  }
  async function begin() {
    if (!touchDevice()) return true;
    stop();
    const current = visit = {abort:new AbortController()};
    const landscape = matchMedia("(orientation: landscape)");
    void preferLandscape(true);
    if (landscape.matches) return true;
    const dialog = current.dialog = document.createElement("dialog");
    dialog.className = "arena-rotate-dialog";
    const heading = document.createElement("h2"), cancel = document.createElement("button");
    heading.textContent = "Поверни телефон горизонтально";
    heading.id = "arenaRotateTitle";
    dialog.setAttribute("aria-labelledby", heading.id);
    cancel.type = "button"; cancel.className = "sf-button"; cancel.textContent = "В лобби";
    dialog.append(heading, cancel); document.body.append(dialog);
    dialog.showModal();
    return new Promise(resolve => {
      const finish = ok => { dialog.close(); dialog.remove(); current.dialog = null; resolve(ok); };
      const check = () => { if (landscape.matches && current === visit) finish(true); };
      cancel.onclick = () => finish(false);
      dialog.oncancel = event => { event.preventDefault(); finish(false); };
      const signal = current.abort.signal;
      signal.addEventListener("abort", () => finish(false), {once:true});
      landscape.addEventListener("change",check,{signal}); check();
    });
  }
  window.KillexArenaLandscape = {begin, stop};
})();
