/* Порядок модальных окон, закрытие и восстановление фокуса. */
"use strict";
(() => {
  const stack = [],
    raised = new WeakMap();
  let rootOpener;
  const remove = (dialog) => {
    const index = stack.indexOf(dialog);
    if (index !== -1) stack.splice(index, 1);
  };
  // Native dialogs provide the top layer, inert background and Escape handling.
  // A native close/show pair can also raise an already open window. Suppress only
  // that queued close event so its forms, requests and child windows stay intact.
  document.addEventListener(
    "close",
    (event) => {
      const dialog = event.target,
        pending = raised.get(dialog) || 0;
      if (pending) {
        raised.set(dialog, pending - 1);
        event.stopImmediatePropagation();
      } else if (!dialog.open) {
        remove(dialog);
        queueMicrotask(() => {
          if (!stack.some((item) => item.open) && rootOpener?.isConnected)
            rootOpener.focus({ preventScroll: true });
        });
      }
    },
    true,
  );
  window.KillexWindows = Object.freeze({
    notice(parent, title, message, icon) {
      if (!parent.open) return;
      const dialog = document.createElement("dialog");
      dialog.className = "transaction-notice";
      dialog.setAttribute("aria-label",title);
      const heading = document.createElement("h2"), text = document.createElement("p"), ok = document.createElement("button");
      heading.textContent = title;
      if (window.KillexResourceText) window.KillexResourceText.render(text, message);
      else text.textContent = message;
      ok.textContent = "Понятно"; ok.type = "button"; ok.className = "sf-button sf-primary";
      if (icon) { const art = document.createElement("img"); art.src = icon; art.alt = ""; dialog.append(art); }
      dialog.append(heading,text,ok); document.body.append(dialog);
      const dismiss = () => dialog.close();
      parent.addEventListener("close",dismiss);
      dialog.addEventListener("close",() => { parent.removeEventListener("close",dismiss); dialog.remove(); },{once:true});
      ok.onclick = dismiss;
      window.KillexWindows.open(dialog);
    },
    top() {
      return stack.findLast((dialog) => dialog.isConnected && dialog.open) || null;
    },
    open(dialog) {
      if(window.KillexMaintenance?.blocked || (window.JokerTransition?.active &&
          !window.JokerTransition.allowsLobbyDialog(dialog)))return false;
      if (window.KillexBoot?.active) {
        window.KillexBoot.defer(dialog, () => {
          if (dialog.isConnected) window.KillexWindows.open(dialog);
        });
        return false;
      }
      if (window.KillexLobbyGuide?.deferWindow(dialog)) return false;
      const required = document.querySelector('dialog[data-required="true"]');
      if (required && required !== dialog) {
        if (!required.open) window.KillexWindows.open(required);
        required.querySelector("input")?.focus({ preventScroll: true });
        return false;
      }
      for (const item of [...stack]) if (!item.isConnected || !item.open) remove(item);
      if (dialog.open && stack.at(-1) === dialog) return;
      if (!stack.length && !dialog.open) rootOpener = document.activeElement;
      const fresh = !dialog.open;
      if (fresh) dialog.dispatchEvent(new Event("killex:window-reset"));
      if (dialog.open) {
        raised.set(dialog, (raised.get(dialog) || 0) + 1);
        dialog.close(dialog.returnValue);
      }
      dialog.showModal();
      if (fresh) {
        for (const node of [dialog, ...dialog.querySelectorAll("*")]) {
          if (!node.scrollTop && !node.scrollLeft) continue;
          const behavior = node.style.scrollBehavior;
          node.style.scrollBehavior = "auto";
          node.scrollTop = node.scrollLeft = 0;
          node.style.scrollBehavior = behavior;
        }
      }
      remove(dialog);
      stack.push(dialog);
      // Earned achievements stay above ordinary lobby windows without closing
      // those windows or discarding their forms. Required onboarding wins above.
      const achievement = document.getElementById("achievementNotice");
      const chestReceipt=document.querySelector('#chestRewardDialog[open]:is([data-chest-theme="secret"],[data-chest-theme="joker"])');
      if (chestReceipt && dialog === achievement) window.KillexWindows.open(chestReceipt);
      else if (!chestReceipt && document.body.dataset.screen === "lobby" && achievement?.open && achievement !== dialog)
        window.KillexWindows.open(achievement);
    },
  });
})();
