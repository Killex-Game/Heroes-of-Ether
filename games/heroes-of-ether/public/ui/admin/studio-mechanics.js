"use strict";
(() => {
  const node = (tag, text) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const groups = [
    ["generator", "Эфирный генератор", "Курс действует сразу. При следующем обмене игрок подтверждает показанные условия."],
    ["joker", "Арена Джокера", "Изменения действуют со следующей созданной комнаты. Игроки, вошедшие в уже открытую комнату, играют по её правилам."],
    ["damage", "Урон по Джокеру", "Базовый урон бустеров и питомцев действует со следующей созданной комнаты. Эликсиры усиливают его в бою. Ноль отключает урон по Джокеру для выбранного предмета."],
  ];
  window.KillexStudioMechanics = function ({api, root}) {
    let generation = 0, pending = null;
    function lock() {
      generation++;
      pending = null;
      root.replaceChildren();
    }
    async function show() {
      const visit = ++generation;
      root.textContent = "Загрузка игровых механик…";
      try {
        const state = await api("studio-mechanics");
        if (visit === generation) render(state);
      } catch (error) {
        if (visit !== generation) return;
        const reload = node("button", "Повторить");
        reload.type = "button"; reload.onclick = show;
        root.replaceChildren(node("p", error.message), reload);
      }
    }
    function render(state, message = "") {
      const head = node("div"), reload = node("button", "Обновить");
      head.className = "section-title"; reload.type = "button"; reload.onclick = show;
      head.append(node("h2", "Игровые механики"), reload);
      const form = node("form"), inputs = new Map();
      for (const [id, name, timing] of groups) {
        const section = node("fieldset"), grid = node("div");
        grid.className = "form-grid";
        section.append(node("legend", name), node("p", timing), grid);
        for (const f of state.fields.filter(f => f.group === id)) {
          const label = node("label", f.label + ", " + f.unit);
          const input = node("input");
          Object.assign(input, {type:"number", name:f.id, step:"1", min:String(f.min), max:String(f.max),
            value:String(state.values[f.id]), required:true});
          inputs.set(f.id, input);
          label.append(input, node("small", f.min.toLocaleString("ru-RU") + " - " + f.max.toLocaleString("ru-RU")));
          grid.append(label);
        }
        form.append(section);
      }
      const reasonLabel = node("label", "Причина изменения"), reason = node("input");
      Object.assign(reason, {name:"reason", required:true, minLength:3, maxLength:500});
      reasonLabel.append(reason);
      const save = node("button", "Сохранить механики"), status = node("p", message);
      save.type = "submit"; save.className = "primary";
      status.setAttribute("role", "status");
      form.append(reasonLabel, save, status);
      form.onsubmit = async event => {
        event.preventDefault();
        if (save.disabled || !form.reportValidity()) return;
        const changes = {};
        for (const [id,input] of inputs) {
          if (input.valueAsNumber !== state.values[id]) changes[id] = input.valueAsNumber;
        }
        if (!Object.keys(changes).length) { status.textContent = "Измени хотя бы одно значение."; return; }
        const body = {revision:state.revision, reason:reason.value.trim(), changes};
        const key = JSON.stringify(body);
        if (pending?.key !== key) pending = {key, requestId:window.KillexRequestIds.create()};
        const visit = generation;
        const controls = [...form.elements,reload];
        controls.forEach(control => { control.disabled = true; });
        status.textContent = "Сохранение…";
        try {
          const next = await api("studio-mechanics", {...body,requestId:pending.requestId});
          if (visit !== generation) return;
          pending = null;
          render(next, "Настройки сохранены. Версия " + next.revision + ".");
        } catch (error) {
          if (visit === generation) status.textContent = error.message;
        } finally { controls.forEach(control => { control.disabled = false; }); }
      };
      root.replaceChildren(head, form);
    }
    return {show, lock};
  };
})();
