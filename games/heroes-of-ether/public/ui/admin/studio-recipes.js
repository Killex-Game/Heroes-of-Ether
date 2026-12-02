"use strict";
(() => {
  const node = (tag,text) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  };
  window.KillexStudioRecipes = function ({api,root}) {
    let generation = 0, pending, selected;
    function lock() { generation++; pending = null; selected = null; root.replaceChildren(); }
    async function show() {
      const visit = ++generation;
      root.textContent = "Загрузка рецептов…";
      try {
        const state = await api("studio-recipes");
        if (generation === visit) render(state);
      } catch (error) {
        if (generation !== visit) return;
        const again = node("button","Повторить"); again.onclick = show;
        root.replaceChildren(node("p",error.message),again);
      }
    }
    function render(state,notice = "") {
      const title = node("div"), reload = node("button","Обновить");
      title.className = "section-title"; reload.type = "button"; reload.onclick = show;
      title.append(node("h2","Рецепты алхимии"),reload);
      const select = node("select"), chooser = node("label","Зелье");
      select.name = "potion"; chooser.append(select);
      for (const p of state.recipes) select.add(new Option(p.name,p.id));
      select.value = selected ?? state.recipes[0].id;
      select.onchange = () => { selected = select.value; render(state); };
      const recipe = state.recipes.find(p => p.id === select.value), form = node("form"), grid = node("div");
      grid.className = "form-grid";
      const numeric = (name,label,min,max,value) => {
        const field = node("label",label), input = node("input");
        Object.assign(input,{name,type:"number",min:String(min),max:String(max),step:"1",value:String(value),required:true});
        field.append(input); grid.append(field); return input;
      };
      const count = numeric("yield","Зелий за варку",1,state.limits.maxYield,recipe.yield);
      const costs = state.ingredients.map(i => [i.id,numeric(i.id,i.name,0,state.limits.maxIngredient,
        recipe.ingredients.find(row => row.id === i.id)?.count ?? 0)]);
      const reason = node("input"), label = node("label","Причина изменения");
      Object.assign(reason,{name:"reason",required:true,minLength:3,maxLength:500}); label.append(reason);
      const save = node("button","Сохранить рецепт"), status = node("p",notice);
      save.className = "primary"; save.type = "submit"; status.setAttribute("role","status");
      form.append(grid,label,save,status);
      root.replaceChildren(title,chooser,node("p","Ноль убирает ингредиент из рецепта. Новый состав и выход действуют со следующей варки."),form);
      form.onsubmit = async event => {
        event.preventDefault();
        if (save.disabled || !form.reportValidity()) return;
        const ingredients = costs.filter(([,n]) => n.valueAsNumber > 0).map(([id,n]) => ({id,count:n.valueAsNumber}));
        if (!ingredients.length) { status.textContent = "Укажи хотя бы один ингредиент."; return; }
        const body = {id:recipe.id,revision:state.revision,yield:count.valueAsNumber,ingredients,reason:reason.value.trim()};
        const signature = JSON.stringify(body);
        if (signature !== pending?.signature) pending = {signature,requestId:window.KillexRequestIds.create()};
        const visit = generation, controls = [...form.elements,select,reload];
        controls.forEach(e => { e.disabled = true; }); status.textContent = "Сохранение…";
        try {
          const next = await api("studio-recipes",{...body,requestId:pending.requestId});
          if (visit !== generation) return;
          pending = null; render(next,"Рецепт сохранён. Новые условия действуют в игре.");
        } catch (error) { if (generation === visit) status.textContent = error.message; }
        finally { controls.forEach(e => { e.disabled = false; }); }
      };
    }
    return {show,lock};
  };
})();
