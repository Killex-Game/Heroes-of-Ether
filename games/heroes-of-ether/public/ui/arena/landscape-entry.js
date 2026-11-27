"use strict";
(() => {
  let visit = null;
  function stop() {
    const current = visit;
    visit = null;
    if (!current) return;
    current.abort.abort();
    current.dialog?.close();
    current.dialog?.remove();
    if (current.locked) { try { screen.orientation.unlock(); } catch {} }
    if (current.fullscreen && document.fullscreenElement === document.documentElement)
      document.exitFullscreen().catch(() => {});
  }
  async function begin() {
    if (!navigator.maxTouchPoints || !matchMedia("(pointer: coarse)").matches) return true;
    stop();
    const current = visit = {abort:new AbortController()};
    const landscape = matchMedia("(orientation: landscape)");
    const lock = async () => {
      if (!screen.orientation?.lock) return;
      try {
        if (!document.fullscreenElement && document.fullscreenEnabled) {
          try {
            await document.documentElement.requestFullscreen();
            current.fullscreen = true;
          } catch {}
        }
        if (current !== visit) {
          if (!visit && current.fullscreen && document.fullscreenElement) await document.exitFullscreen();
          return;
        }
        await screen.orientation.lock("landscape");
        current.locked = true;
        if (!visit) screen.orientation.unlock();
      } catch {}
    };
    void lock();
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
