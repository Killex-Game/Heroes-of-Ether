"use strict";
(() => {
  const dialog = document.createElement("dialog");
  dialog.className = "chest-destination";
  dialog.setAttribute("aria-labelledby", "chestDestinationTitle");
  const title = document.createElement("h2");
  title.id = "chestDestinationTitle";
  const actions = document.createElement("div");
  actions.className = "chest-modal-actions";
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const makeButton = (text, value) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "sf-button"; b.textContent = text;
    b.onclick = () => dialog.close(value);
    return b;
  };
  const store = makeButton("В сокровищницу", "store"), open = makeButton("Получить сразу", "open");
  const close = makeButton("×", "");
  close.className = "chest-modal-close"; close.setAttribute("aria-label", "Закрыть");
  actions.append(store, open);
  dialog.append(close, title, actions, status);
  document.body.append(dialog);
  const fullMessage = "Сокровищница заполнена, сундук не влазит!";
  function choose(name, { secret = false, full = false, battleClanId = null } = {}) {
    if (dialog.open) return Promise.resolve("");
    title.textContent = name;
    status.textContent = ""; dialog.returnValue = "";
    open.textContent = secret ? "Открыть сразу" : "Получить сразу";
    store.onclick = () => {
      if (full) { status.textContent = fullMessage; return; }
      dialog.close("store");
    };
    return new Promise(resolve => {
      const membershipChanged = ({ detail }) => {
        if (dialog.open && detail.clanId !== battleClanId) dialog.close("");
      };
      if (battleClanId) document.addEventListener("killex:profile", membershipChanged);
      dialog.addEventListener("close", () => {
        document.removeEventListener("killex:profile", membershipChanged);
        resolve(dialog.returnValue);
      }, { once:true });
      window.KillexWindows.open(dialog);
      (full ? open : store).focus();
    });
  }
  window.KillexChestDestination = { choose, fullMessage };
})();

