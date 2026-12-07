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
  const actionInput = 'input[type="submit"],input[type="button"],input[type="reset"],input[type="image"]';
  const actionControl = 'button,a[href],summary,[role="button"],[role="tab"],[role="menuitem"],' + actionInput;
  const valueControl = 'textarea,select,input,[role="switch"],[role="checkbox"],[role="radio"],' +
    '[role="menuitemcheckbox"],[role="menuitemradio"],[role="combobox"],[role="listbox"],[role="option"]';
  const gameWindow = 'dialog[open],[role="dialog"]:not([hidden]),[role="alertdialog"]:not([hidden]),' +
    '[aria-modal="true"]:not([hidden])';
  let arenaSplit;
  function setArenaSplit(handler) { arenaSplit = handler; }
  function spaceEditsValue(target) {
    if (target?.isContentEditable) return true;
    const field = target?.closest?.(valueControl);
    return !!field && !field.matches(actionInput);
  }
  function guardGameSpace(view) {
    // An unsupported pseudo-class invalidates the entire selector in older browsers.
    const supports = selector => view.CSS?.supports?.('selector(' + selector + ')') === true;
    const popovers = supports(':popover-open');
    const windows = popovers ? gameWindow + ',[popover]:popover-open' : gameWindow;
    const hidden = '[hidden],dialog:not([open])' + (popovers ? ',[popover]:not(:popover-open)' : '');
    const frameSelector = supports(':modal') ? 'dialog:modal' : 'dialog[open]';
    function hasWindow(doc, host) {
      const frameDialog = host?.closest(frameSelector);
      for (const element of doc.querySelectorAll(windows)) {
        if (element.closest(hidden)) continue;
        const openPopover = popovers && element.matches(':popover-open');
        if (openPopover && !element.matches(gameWindow) &&
            (element.matches('[role="tooltip"],[role="status"]') ||
             !(element.matches('[role="menu"],.effi-tour-layer') || element.querySelector('button,input,select,textarea,[role="button"]')))) continue;
        if (host && element.contains(host)) continue;
        // Earlier lobby dialogs can stay open beneath the active event iframe.
        if (frameDialog && doc.activeElement === host && !frameDialog.contains(element) && !openPopover) continue;
        return true;
      }
      return false;
    }
    let swallowed = false;
    function route(event) {
      if (event.code !== "Space" && event.key !== " " && event.key !== "Spacebar" && event.keyCode !== 32) return;
      const down = event.type === "keydown";
      const held = swallowed && (!down || event.repeat);
      if (!down || !event.repeat) swallowed = false;
      const target = event.composedPath?.()[0] || event.target;
      let split = false;
      if (!held) {
        if (event.isComposing || event.keyCode === 229 || spaceEditsValue(target)) return;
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
