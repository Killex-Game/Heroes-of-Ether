"use strict";
(() => {
  const key = "killex.active-game-tab.v1";
  const id = window.KillexRequestIds.create();
  const started = performance.timeOrigin;
  let channel;
  let leaving = false;

  function disconnect() {
    if (leaving) return;
    leaving = true;
    channel?.close();
    // Unloading the game runs the existing arena disconnect and event lease cleanup.
    location.replace(window.KillexPlatformSession ? "/game-paused.html?social_launch=1" : "/game-paused.html");
  }

  function currentOwner() {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  function checkOwner() {
    const owner = currentOwner();
    if (owner && owner !== id) disconnect();
  }

  function listen() {
    if (channel || typeof BroadcastChannel !== "function") return;
    try { channel = new BroadcastChannel(key); } catch { return; }
    channel.onmessage = ({ data }) => {
      if (!data || data.id === id || leaving) return;
      const owner = currentOwner();
      if (owner) {
        if (owner !== id) disconnect();
        return;
      }
      // Without shared storage, an older document yields even after a delayed delivery.
      if (data.started > started || (data.started === started && data.id > id)) disconnect();
      else if (data.claim) channel.postMessage({ id, started });
    };
  }

  addEventListener("storage", event => {
    if (event.key === key) checkOwner();
  });
  listen();
  try { localStorage.setItem(key, id); } catch { /* BroadcastChannel also works without storage. */ }
  channel?.postMessage({ id, started, claim: true });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) checkOwner();
  });
  addEventListener("pagehide", () => {
    channel?.close();
    channel = null;
  });
  addEventListener("pageshow", event => {
    if (!event.persisted) return;
    checkOwner();
    if (!leaving) {
      listen();
      channel?.postMessage({ id, started, claim: true });
    }
  });
})();
