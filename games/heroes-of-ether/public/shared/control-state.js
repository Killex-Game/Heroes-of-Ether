/* A pending request blocks duplicate actions without looking like a game-rule lock. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else {
    root.KillexControls = api;
    if (root.document?.currentScript?.hasAttribute("data-game-input")) api.guardGameSpace(root);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";
  function state(control, disabled, unavailable = disabled) {
    const blocked = !!disabled;
    const pending = blocked && !unavailable;
    if (control.disabled !== blocked) control.disabled = blocked;
    if (control.hasAttribute("data-pending") !== pending)
      control.toggleAttribute("data-pending", pending);
    if (pending) {
      if (control.getAttribute("aria-busy") !== "true") control.setAttribute("aria-busy", "true");
    } else if (control.hasAttribute("aria-busy")) control.removeAttribute("aria-busy");
    return blocked;
  }
  const actionInput = 'input:is([type="submit"],[type="button"],[type="reset"],[type="image"])';
  const actionControl = 'button,a[href],summary,[role="button"],[role="tab"],[role="menuitem"],' + actionInput;
  const valueControl = 'textarea,select,input,[role="switch"],[role="checkbox"],[role="radio"],' +
    '[role="menuitemcheckbox"],[role="menuitemradio"],[role="combobox"],[role="listbox"],[role="option"]';
  const gameWindow = 'dialog[open],[role="dialog"]:not([hidden]),[role="alertdialog"]:not([hidden]),' +
    '[aria-modal="true"]:not([hidden]),[popover]:popover-open:not([role="tooltip"],[role="status"])' +
    ':is([role="menu"],.effi-tour-layer,:has(button,input,select,textarea,[role="button"]))';
  let arenaSplit;
  function setArenaSplit(handler) { arenaSplit = handler; }
  function spaceEditsValue(target) {
    if (target?.isContentEditable) return true;
    const field = target?.closest?.(valueControl);
    return !!field && !field.matches(actionInput);
  }
  function hasWindow(doc, host) {
    const frameDialog = host?.closest("dialog:modal");
    for (const element of doc.querySelectorAll(gameWindow)) {
      if (host && element.contains(host)) continue;
      // Earlier lobby dialogs can stay open beneath the active event iframe.
      if (frameDialog && doc.activeElement === host && !frameDialog.contains(element) && !element.matches(":popover-open")) continue;
      if (!element.closest('[hidden],dialog:not([open]),[popover]:not(:popover-open)')) return true;
    }
    return false;
  }
  function guardGameSpace(view) {
    let swallowed = false;
    function route(event) {
      if (event.code !== "Space" && event.key !== " " && event.key !== "Spacebar") return;
      const down = event.type === "keydown";
      const held = swallowed && (!down || event.repeat);
      if (!down || !event.repeat) swallowed = false;
      const target = event.composedPath()[0];
      let split = false;
      if (!held) {
        if (event.isComposing || spaceEditsValue(target)) return;
        const inArena = arenaSplit && view.document.body?.dataset.screen === "arena";
        if (inArena || !target?.closest?.(actionControl)) {
          const frame = view.frameElement;
          if (!hasWindow(view.document) && !(frame && hasWindow(frame.ownerDocument, frame))) {
            if (!inArena) return;
            split = down && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey;
          }
        }
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      swallowed = down;
      if (split) arenaSplit();
    }
    view.addEventListener("keydown", route, true);
    view.addEventListener("keyup", route, true);
  }
  return { state, guardGameSpace, setArenaSplit };
});
