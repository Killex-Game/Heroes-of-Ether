"use strict";
(() => {
  const greeting = "О, друг, ты очнулся, ты держишь путь в мир Эфира, я твой проводник, давай определимся с тем как будут звать нашего будущего героя!";
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  };

  function decorate(dialog) {
    dialog.dataset.cosmos = "true";
    document.dispatchEvent(new Event("killex:cosmos-visibility"));
    const scene = element("div", "welcome-cosmos");
    scene.setAttribute("aria-hidden", "true");
    const field = element("canvas", "welcome-stars");
    scene.append(field);
    const stopStars = window.drawWelcomeStars(field);

    const encounter = element("div", "welcome-encounter");
    const spirit = element("img", "welcome-effi");
    spirit.src = "/assets/characters/effi/guide.webp";
    spirit.alt = "";
    spirit.draggable = false;
    const panel = element("section", "welcome-panel");
    const bubble = element("div", "welcome-speech");
    const words = element("div", "welcome-words");
    // The complete copy reserves exactly its line breaks while the visible copy types.
    const transcript = element("p", "welcome-transcript", greeting);
    const typed = element("p", "welcome-typed");
    typed.setAttribute("aria-hidden", "true");
    words.append(transcript, typed);
    bubble.append(element("strong", "welcome-speaker", "Эффи"), words);

    const heading = dialog.querySelector(".personal-heading");
    const form = dialog.querySelector(".personal-form");
    const title = heading.querySelector("h2");
    const input = form.querySelector("input");
    const save = form.querySelector("[type=submit]");
    const originals = [title.textContent, input.placeholder, save.textContent];
    title.textContent = "Как тебя зовут?";
    input.placeholder = "Имя героя";
    input.value = "";
    save.textContent = "Войти в мир Эфира";
    panel.append(bubble, heading, form);
    encounter.append(spirit, panel);
    dialog.append(scene, encounter);

    let timer = 0;
    let count = 0;
    const start = performance.now();
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    function type() {
      count = motion.matches ? greeting.length : Math.min(greeting.length, Math.floor((performance.now() - start) / 32));
      typed.textContent = greeting.slice(0, count);
      if (count < greeting.length) timer = setTimeout(type, 32);
    }
    type();
    // Touch keyboards should open only when the player taps the field.
    if (matchMedia("(pointer: fine)").matches) input.focus({preventScroll:true});
    return () => {
      clearTimeout(timer);
      stopStars();
      dialog.append(heading, form);
      scene.remove();
      encounter.remove();
      [title.textContent, input.placeholder, save.textContent] = originals;
      delete dialog.dataset.cosmos;
      document.dispatchEvent(new Event("killex:cosmos-visibility"));
    };
  }

  window.KillexFirstVisit = {decorate};
  function watch(dialog) {
    let cleanup;
    const sync = () => {
      if (dialog.open && dialog.dataset.required === "true") {
        if (!cleanup) cleanup = decorate(dialog);
      } else if (cleanup) {
        cleanup();
        cleanup = null;
      }
    };
    new MutationObserver(sync).observe(dialog, {attributes:true, attributeFilter:["open", "data-required"]});
    sync();
  }
  const existing = document.getElementById("personalDialog");
  if (existing) return watch(existing);
  const observer = new MutationObserver(() => {
    const dialog = document.getElementById("personalDialog");
    if (dialog) { observer.disconnect(); watch(dialog); }
  });
  observer.observe(document.body, {childList:true});
})();
