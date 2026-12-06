"use strict";
(() => {
  const dialog = document.createElement("dialog");
  dialog.className = "chest-destination";
  dialog.setAttribute("aria-labelledby", "chestDestinationTitle");
  const title = document.createElement("h2");
  title.id = "chestDestinationTitle";
  const actions = document.createElement("div");
  actions.className = "chest-modal-actions";
  const status = document.createElement("div");
  status.className = "chest-capacity-toast";
  status.popover = "manual";
  document.body.append(status);
  let timeout;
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
  dialog.append(close, title, actions);
  document.body.append(dialog);
  const fullMessage = "Сокровищница заполнена, сундук не влазит!";
  function showMessage(message) {
    status.textContent = message;
    if (status.matches(":popover-open")) status.hidePopover();
    status.showPopover();
    clearTimeout(timeout);
    timeout = setTimeout(() => status.hidePopover(), 4000);
  }
  function showFull() { showMessage(fullMessage); }
  function choose(name, { secret = false, openNow = secret, full = false, battleClanId = null } = {}) {
    if (dialog.open) return Promise.resolve("");
    title.textContent = name;
    dialog.returnValue = "";
    open.textContent = openNow ? "Открыть сразу" : "Получить сразу";
    store.onclick = () => {
      if (full) { showFull(); return; }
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
  function showIfFull(message) {
    if (message !== fullMessage) return false;
    showFull();
    return true;
  }
  window.KillexChestDestination = { choose, fullMessage, showFull, showIfFull, showMessage };
})();

