"use strict";
(() => {
  const launch = location.search;
  const dialog = document.getElementById("personalDialog");
  const form = dialog.querySelector("form");
  const name = document.getElementById("profileNickname");
  const save = form.querySelector("[type=submit]");
  const status = form.querySelector("[role=status]");
  const documents = window.KillexDocuments.createChecklist(refresh);
  let busy = false;
  function refresh() {
    save.disabled = busy || !documents.complete() || !name.value.trim();
  }
  documents.show("initial");
  status.before(documents.list);
  name.addEventListener("input", refresh);
  dialog.addEventListener("cancel", event => event.preventDefault());
  dialog.showModal();
  // Dismiss the platform splash without requesting a user card, photo or session.
  window.vkBridge?.send("VKWebAppInit", {}).catch(() => {
    status.textContent = "Не удалось связаться с площадкой. Открой игру заново.";
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || !documents.complete() || !name.value.trim()) return;
    busy = true;
    refresh();
    name.readOnly = true;
    const buttons = documents.list.querySelectorAll("button");
    buttons.forEach(button => button.disabled = true);
    status.textContent = "Сохраняем имя героя…";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await window.KillexRegister({
        name: name.value.trim(), acceptedDocuments: window.KillexDocuments.versions,
      }, controller.signal);
      const data = await response.json();
      if (!response.ok || !/^[a-f0-9]{64}$/.test(data.ticket || "")) {
        status.textContent = data.error || "Не удалось сохранить имя героя. Попробуй ещё раз.";
        return;
      }
      try {
        sessionStorage.setItem("heroether.social-session.v1", JSON.stringify({
          ticket: data.ticket, network: data.network, expiresAt: data.expiresAt,
        }));
        location.replace("/?social_launch=1");
      } catch {
        // Storage can be disabled in an iframe. The saved account now has a name.
        location.replace("/" + launch);
      }
    } catch {
      status.textContent = "Связь прервалась. Проверь подключение и попробуй ещё раз.";
    } finally {
      clearTimeout(timer);
      busy = false;
      name.readOnly = false;
      buttons.forEach(button => button.disabled = false);
      refresh();
    }
  });
})();
