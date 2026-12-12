/* Shared settings markup and standings for every arena. */
"use strict";
(() => {
  const panel = document.createElement("template");
  panel.innerHTML = `<div class="settings-area" id="settingsArea">
      <section
        id="settingsMenu"
        role="dialog"
        aria-modal="false"
        aria-labelledby="settingsTitle"
        hidden
      >
        <div class="settings-heading">
          <h2 id="settingsTitle">Настройки игры</h2>
          <button id="closeSettings" type="button" aria-label="Закрыть настройки">×</button>
        </div>
        <div class="setting-row setting-audio-row">
          <label for="musicVolume" class="setting-title">Музыка</label>
          <div class="setting-volume">
            <input id="musicVolume" type="range" min="0" max="100" step="1" value="100" aria-valuetext="100%">
            <output id="musicVolumeValue" for="musicVolume">100%</output>
          </div>
        </div>
        <div class="setting-row setting-audio-row">
          <label for="soundVolume" class="setting-title">Звуки</label>
          <div class="setting-volume">
            <input id="soundVolume" type="range" min="0" max="100" step="1" value="100" aria-valuetext="100%">
            <output id="soundVolumeValue" for="soundVolume">100%</output>
          </div>
        </div>
        <div class="setting-row">
          <div>
            <span id="massLabel" class="setting-title">Показывать массу</span
            ><span class="setting-sub">Числа внутри шаров. Плашка массы видна всегда.</span>
          </div>
          <button
            id="massToggle"
            class="switch"
            type="button"
            role="switch"
            aria-checked="true"
            aria-labelledby="massLabel"
          ></button>
        </div>
        <div class="setting-row">
          <div>
            <span id="boosterSizeLabel" class="setting-title">Увеличенные бустеры</span>
            <span class="setting-sub">Размер плашек бустеров на арене</span>
          </div>
          <button id="boosterSizeToggle" class="switch" type="button" role="switch"
            aria-checked="false" aria-labelledby="boosterSizeLabel"></button>
        </div>
        <div class="setting-row">
          <div>
            <span id="fullscreenLabel" class="setting-title">Полноэкранный режим</span
            ><span id="fullscreenHelp" class="setting-sub">Выключи, чтобы вернуться в окно</span>
          </div>
          <button
            id="fullscreenToggle"
            class="switch"
            type="button"
            role="switch"
            aria-checked="false"
            aria-labelledby="fullscreenLabel"
            aria-describedby="fullscreenHelp"
          ></button>
        </div>
        <div class="setting-row settings-feedback-row"><button id="writeFeedback" type="button" class="sf-button sf-tertiary">Техническая поддержка</button></div>
        <nav class="settings-documents" aria-label="Правовые документы">
          <a data-document="privacy" role="link" aria-disabled="true">Политика конфиденциальности<small>Готовится</small></a>
          <a data-document="agreement" role="link" aria-disabled="true">Пользовательское соглашение<small>Готовится</small></a>
        </nav>
        <p class="future-chat">Чат арены можно свернуть кнопкой над сообщениями.</p>
        <p id="settingsFeedback" role="status" aria-live="polite"></p>
      </section>
      <button
        id="settingsButton"
        type="button"
        aria-label="Открыть настройки"
        aria-expanded="false"
        aria-controls="settingsMenu"
      >
        ⚙
      </button>
    </div>`;
  if (window.KillexDocuments?.openDocument) {
    for (const link of panel.content.querySelectorAll(".settings-documents a")) {
      const key = link.dataset.document;
      link.href = key === "privacy" ? "/policy" : "/terms";
      link.removeAttribute("aria-disabled");
      link.querySelector("small").remove();
      link.setAttribute("aria-haspopup", "dialog");
      link.addEventListener("click", event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        window.KillexDocuments.openDocument(key);
      });
    }
  }
  document.currentScript.replaceWith(panel.content);
  function renderLeaders(container, list, myId, score) {
    if (!list.length) {
      if (!container.firstElementChild?.classList.contains("standings-empty")) {
        const empty = document.createElement("small");
        empty.className = "standings-empty";
        empty.textContent = "Пока нет участников";
        container.replaceChildren(empty);
      }
      return;
    }
    while (container.children.length > list.length) container.lastElementChild.remove();
    list.forEach((entry, i) => {
      let row = container.children[i];
      if (!row || !row.classList.contains("leader-row")) {
        const previous = row;
        row = document.createElement("div");
        row.className = "leader-row";
        const rank = document.createElement("span");
        rank.className = "leader-rank";
        rank.textContent = String(i + 1);
        const mass = document.createElement("span");
        mass.className = "leader-mass";
        row.append(rank, document.createElement("span"), mass);
        if (previous) previous.replaceWith(row);
        else container.append(row);
      }
      row.classList.toggle("leader-self", entry.id === myId);
      const name = row.children[1], mass = row.children[2];
      const status =
        "leader-name" +
        (entry.account?.premium ? " name-premium" : entry.account?.vip ? " name-vip" : "");
      if (name.className !== status) name.className = status;
      const label = window.KillexIdentity.label(entry), value = String(score(entry));
      if (name.getAttribute("aria-label") !== label) {
        name.textContent = label;
        name.setAttribute("aria-label", label);
      }
      if (mass.textContent !== value) mass.textContent = value;
    });
  }
  window.KillexArenaHud = { renderLeaders };
})();
