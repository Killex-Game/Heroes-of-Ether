/* Публичная страница не создаёт профиль и не отмечает посетителя как игрока. */
(function () {
  "use strict";
  let viewer;
  function displayPage() {
    const link = Array.from(document.querySelectorAll(".site-footer a")).find(a => a.hash === location.hash);
    if (viewer?.open) viewer.close();
    if (!link) return;
    const modal = window.KillexDocuments.openDocument(link.dataset.document || link.hash.slice(1));
    viewer = modal;
    modal.addEventListener("close", () => {
      if (viewer === modal && location.hash === link.hash)
        history.replaceState(null, "", location.pathname + location.search);
    }, { once: true });
  }
  window.addEventListener("hashchange", displayPage);
  displayPage();

  const online = document.getElementById("online");
  let timer, pending;
  async function updateOnline() {
    clearTimeout(timer);
    pending?.abort();
    if (document.hidden) return;
    const request = new AbortController();
    pending = request;
    const timeout = setTimeout(() => request.abort(), 8000);
    let delay = 30000;
    try {
      const response = await fetch("/api/online", { credentials: "omit", cache: "no-store", signal: request.signal });
      if (!response.ok) throw new Error();
      const { total } = await response.json();
      if (!Number.isSafeInteger(total) || total < 0) throw new Error();
      if (pending === request) {
        online.textContent = total.toLocaleString("ru-RU");
        online.parentElement.setAttribute("data-ready", "");
      }
    } catch {
      if (pending === request) {
        online.textContent = "-";
        online.parentElement.removeAttribute("data-ready");
      }
      delay = 60000;
    } finally {
      clearTimeout(timeout);
      if (pending === request && !document.hidden) timer = setTimeout(updateOnline, delay);
    }
  }
  document.addEventListener("visibilitychange", updateOnline);
  updateOnline();
})();
