"use strict";
(() => {
  const steps = [
    ["#winterTreeTitle", "Добро пожаловать к ёлочке!", "И снова я! У нас выросла такая замечательная ёлочка, её нужно украсить к Новому году! Давай покажу, где взять первые игрушки"],
    [".winter-recipes", "Мастерская", "Выбери игрушку. Под рецептом увидишь цену и кнопку создания. Для первого украшения понадобятся шары, снеговики, подарки и снежинки"],
    ["#winterUpgrade", "Улучшаем ёлочку", "Нажми «Улучшить ёлку», чтобы посмотреть набор для следующей стадии. Когда соберёшь всё, игрушки пойдут на украшение. За каждую новую стадию ты получишь три зимних сундука и картину для Альбома"],
    [".winter-finale-strip", "Призы за украшенную ёлочку", "На пятой стадии тебя ждут регалия «Красная огненная коза 2027», бабочка «Снежный узор» и «Шапка полярника». Ещё ты сможешь дарить друзьям «Ёлочку из льда»"],
    [".winter-present-button", "Подарки под ёлкой", "Каждые 10 игрушек, созданных в мастерской, приносят подарки. На первой стадии получишь один, на второй два, и так до пяти. Они копятся с самого начала. Открывать их можно со второй стадии"],
    [".winter-gift-limit", "Первые 500 подарков", "Счётчик показывает, сколько подарков с полным набором призов ты открыл за событие. После первых 500 каждый следующий подарок можно открыть и получить 10 бустеров «Торт»"],
    ["#winterBossTitle", "Арена Злой белки", "Выбери бустеры и нажми «В бой». Нанеси белке урон. Если команда победит, ты получишь ещё и орехи, снежки и новогодний подарок"],
    [".winter-token-wallet", "Снежные жетоны", "Подбирай жетоны на поле и наноси урон белке. Здесь виден твой запас. В мастерской жетоны можно потратить на леденцы, снежинки и зимние сундуки. Варежка утраивает жетоны за бой"],
    [".winter-ranking-tabs", "Два суточных топа", "В «Топе мастеров» считаются созданные игрушки, в «Топе арены» - заработанные на арене жетоны, даже если ты их потратишь. Призы за места показаны над списком. Если захочешь пройтись со мной ещё раз, нажми «?»"],
  ];
  function element(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  }
  window.KillexWinterTour = function mount(header, command) {
    const help = element("button", "winter-guide-help", "?");
    help.type = "button";
    help.title = "Повторить экскурсию с Эффи";
    help.setAttribute("aria-label", help.title);
    header.append(help);
    let state, dialog, card, ring, arrow, title, copy, pager, back, next, status, anchor;
    let owner, index = 0, dismissed = false, complete = false, saving = false, frame = 0, watch;
    function key() { return KillexPlatform.storageKey(".winterEffi.v1." + state.id); }
    function storeStep(value) {
      try {
        if (value === null) localStorage.removeItem(key());
        else localStorage.setItem(key(), String(value));
      } catch {}
    }
    function position() {
      if (dialog?.open && anchor) parent.KillexLobbyGuide.positionCard(anchor, card, ring, arrow);
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; selectAnchor(currentStep()[0]); position(); });
    }
    function close() {
      if (!dialog) return;
      watch.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
      cancelAnimationFrame(frame); frame = 0;
      if (dialog.open) dialog.close();
      dialog.remove(); dialog = null; anchor = null;
    }
    function currentStep() {
      return index === 2 && state.stage === 5
        ? ["#winterPhase", "Ёлочка украшена", "Ты уже собрал все пять нарядов. Оставшиеся игрушки можно обменять на Эфир внизу под ёлочкой"]
        : steps[index];
    }
    function selectAnchor(selector) {
      let target = document.querySelector(selector);
      if (!target.getClientRects().length) {
        const portal = index === 1 ? ".winter-craft" : index === 6 ? ".winter-boss" : null;
        if (portal) target = document.querySelector(portal + " .winter-portal");
      }
      if (target !== anchor) {
        anchor = target;
        watch.disconnect(); watch.observe(anchor); watch.observe(card);
      }
    }
    function draw() {
      const step = currentStep();
      selectAnchor(step[0]);
      title.textContent = step[1];
      copy.textContent = step[2];
      pager.textContent = (index + 1) + " / " + steps.length;
      back.hidden = index === 0;
      next.textContent = index === steps.length - 1 ? "Завершить" : "Дальше";
      status.hidden = true;
      if (!complete) storeStep(index);
      anchor.scrollIntoView({block:"nearest", inline:"nearest", behavior:"instant"});
      next.focus({preventScroll:true});
      position();
    }
    async function advance() {
      if (saving || !dialog) return;
      if (index < steps.length - 1) { index++; draw(); return; }
      if (!complete) {
        const active = dialog;
        saving = true; next.disabled = back.disabled = true;
        try {
          const result = await command("finishGuide", {}, message => {
            if (dialog === active) { status.textContent = message; status.hidden = false; }
          });
          if (dialog !== active || !result?.guideComplete) return;
          complete = true;
        } finally {
          saving = false;
          if (dialog === active) next.disabled = back.disabled = false;
        }
      }
      storeStep(null); dismissed = true; close(); help.focus({preventScroll:true});
    }
    function show(replay) {
      if (dialog || !state?.active || !state.id || state.room || state.queued || document.hidden ||
          document.querySelector("dialog[open]") || document.getElementById("lobby").hidden) return;
      index = 0;
      if (!replay) {
        try {
          const saved = Number(localStorage.getItem(key()));
          if (Number.isInteger(saved) && saved >= 0 && saved < steps.length) index = saved;
        } catch {}
      }
      dialog = element("dialog", "effi-tour-layer winter-effi");
      dialog.setAttribute("aria-labelledby","winterEffiTitle");
      ring = element("div","effi-tour-ring"); arrow = element("div","effi-tour-arrow");
      card = element("section","effi-tour-card");
      const art = element("img","effi-portrait");
      art.src = "assets/characters/effi/winter-guide.webp?art=20261206-effi-sprite"; art.width = art.height = 256; art.alt = "Новогодняя Эффи";
      const words = element("div","effi-tour-words"); words.setAttribute("aria-live","polite");
      title = element("h2"); title.id = "winterEffiTitle"; copy = element("p");
      status = element("p","winter-guide-error"); status.setAttribute("role","alert"); status.hidden = true;
      words.append(title,copy,status);
      const actions = element("div","effi-tour-actions");
      pager = element("small"); back = element("button","sf-button sf-tertiary","Назад");
      next = element("button","sf-button sf-primary","Дальше");
      const pause = element("button","winter-close chest-modal-close","×");
      pause.setAttribute("aria-label","Отложить экскурсию");
      back.type = next.type = pause.type = "button";
      pause.onclick = () => { if (!saving) { dismissed = true; close(); help.focus({preventScroll:true}); } };
      dialog.addEventListener("cancel", event => { event.preventDefault(); pause.click(); });
      back.onclick = () => { if (index && !saving) { index--; draw(); } };
      next.onclick = advance;
      actions.append(pager,back,next); card.append(art,words,actions,pause); dialog.append(ring,arrow,card);
      document.body.append(dialog);
      watch = new ResizeObserver(schedule);
      window.addEventListener("resize", schedule); document.addEventListener("scroll", schedule, true);
      dialog.showModal(); draw();
    }
    help.onclick = () => show(true);
    function maybeStart() {
      if (!dismissed && !complete && state?.guideComplete === false) show(false);
    }
    document.addEventListener("close", () => queueMicrotask(maybeStart), true);
    document.addEventListener("visibilitychange", maybeStart);
    window.addEventListener("pagehide", close);
    return {
      pause: close,
      update(s) {
        if (owner !== s.id) { close(); dismissed = false; complete = false; owner = s.id; }
        state = s; complete ||= s.guideComplete === true;
        help.hidden = !s.active || !!s.room || !!s.queued;
        if (help.hidden) { close(); return; }
        if (!dialog && !dismissed && !complete) queueMicrotask(maybeStart);
      },
    };
  };
})();
