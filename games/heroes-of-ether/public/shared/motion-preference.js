"use strict";
(() => {
  if (typeof window.matchMedia !== "function") {
    window.KillexMotionPreference = Object.freeze({ matches: false });
    return;
  }
  const query = window.matchMedia("(prefers-reduced-motion: reduce)");
  // Reading a live MediaQueryList during painting can force style and layout.
  // The browser sends changes when the user changes the system preference.
  let matches = query.matches;
  const update = event => { matches = event.matches; };
  if (query.addEventListener) query.addEventListener("change", update);
  else if (query.addListener) query.addListener(update);
  else {
    window.KillexMotionPreference = query;
    return;
  }
  window.KillexMotionPreference = Object.freeze({ get matches() { return matches; } });
})();
