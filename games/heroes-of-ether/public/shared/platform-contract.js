/* Stable identifiers retained for existing sessions, preferences and network clients. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KillexPlatform = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";
  const legacy = "sferorumiya";
  return Object.freeze({
    project: "Killex",
    game: "Герои Эфира",
    sessionCookie: legacy + "_session",
    ownerCookie: legacy + "_owner",
    launchNetwork(search = globalThis.location?.search || "") {
      const verified = globalThis.KillexPlatformSession?.network?.();
      if (verified === "ok" || verified === "vk") return verified;
      const params = new URLSearchParams(search);
      if (params.get("vk_client") === "ok") return "ok";
      return params.has("vk_app_id") ? "vk" : null;
    },
    storageKey: (suffix) => legacy + suffix,
    stateProtocol: (version) => legacy + "-state-v" + version,
  });
});
