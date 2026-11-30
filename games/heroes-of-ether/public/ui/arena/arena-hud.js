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
  document.currentScript.replaceWith(panel.content);
  function renderLeaders(container, list, myId, score) {
    const fragment = document.createDocumentFragment();
    list.forEach((entry, i) => {
      const row = document.createElement("div");
      row.className = "leader-row" + (entry.id === myId ? " leader-self" : "");
      const name = document.createElement("span");
      name.className =
        "leader-name" +
        (entry.account?.premium ? " name-premium" : entry.account?.vip ? " name-vip" : "");
      name.textContent = window.KillexIdentity.label(entry);
      name.setAttribute("aria-label", name.textContent);
      const rank = document.createElement("span");
      rank.className = "leader-rank";
      rank.textContent = String(i + 1);
      const mass = document.createElement("span");
      mass.className = "leader-mass";
      mass.textContent = score(entry);
      row.append(rank, name, mass);
      fragment.append(row);
    });
    container.replaceChildren(fragment);
  }
  window.KillexArenaHud = { renderLeaders };
})();
