"use strict";
(() => {
  if (new URLSearchParams(location.search).get("preview") !== "stars") return;
  function replay(dialog) {
    const demo = dialog.cloneNode(true);
    demo.id = "welcomeReplay";
    demo.removeAttribute("open");
    for (const node of demo.querySelectorAll("[id]")) node.id = "replay-" + node.id;
    for (const node of demo.querySelectorAll("[for]")) node.htmlFor = "replay-" + node.htmlFor;
    demo.setAttribute("aria-labelledby", "replay-personalTitle");
    demo.querySelector("input").disabled = false;
    demo.querySelector("[type=submit]").disabled = false;
    demo.querySelector(".personal-status").textContent = "";
    demo.querySelector("form").onsubmit = (event) => {
      event.preventDefault();
      demo.close();
    };
    document.body.append(demo);
    const cleanup = window.KillexFirstVisit.decorate(demo);
    demo.addEventListener("cancel", event => event.preventDefault());
    demo.addEventListener("close", () => { cleanup(); demo.remove(); window.KillexLobbyGuide.startReplay(); }, {once:true});
    demo.showModal();
  }

  function afterBoot() {
    const dialog = document.getElementById("personalDialog");
    if (window.KillexLobbyGuide.waitingForReplay && dialog && !dialog.open && dialog.dataset.required === "false") replay(dialog);
  }
  if (document.documentElement.classList.contains("game-booting")) {
    document.addEventListener("killex:boot-ready", () => queueMicrotask(afterBoot), {once:true});
  } else {
    afterBoot();
  }
})();
