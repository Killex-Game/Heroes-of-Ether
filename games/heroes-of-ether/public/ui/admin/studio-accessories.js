"use strict";
(() => {
  const node = (tag,text) => { const el=document.createElement(tag); if (text !== undefined) el.textContent=text; return el; };
  const button = text => { const el=node("button",text); el.type="button"; return el; };
  const label = (text,input) => { const field=node("label",text); input.setAttribute("aria-label",text); field.append(input); return field; };
  const select = (name,options,value) => {
    const el=node("select"); el.name=name;
    for (const [id,title] of options) el.add(new Option(title,id));
    el.value=String(value); return el;
  };
  const number = (name,value,min,max) => {
    const el=node("input"); Object.assign(el,{name,type:"number",min,max,step:1,value,required:true}); return el;
  };
  window.KillexStudioAccessories = function ({api,root}) {
    let generation=0, category="hat", selected=null, creating=false, pending=null;
    function lock() { generation++; pending=null; selected=null; creating=false; root.replaceChildren(); }
    async function show() {
      const visit=++generation; root.textContent="Загрузка аксессуаров…";
      try { const state=await api("studio-accessories"); if (visit===generation) render(state); }
      catch (error) { if (visit===generation) { const retry=button("Повторить"); retry.onclick=show; root.replaceChildren(node("p",error.message),retry); } }
    }
    function render(state,notice="") {
      const top=node("div"); top.className="section-title";
      const reload=button("Обновить"); reload.onclick=show;
      top.append(node("h2","Шапки и бабочки"),reload);
      const types=select("slot",[["hat","Шапки"],["bow","Бабочки"]],category);
      types.onchange=()=>{category=types.value; selected=null; creating=false; render(state);};
      const items=state.items.filter(i=>i.slot===category);
      const current=items.find(i=>i.id===selected) || items[0];
      const chooser=select("accessory",items.map(i=>[i.id,i.name]),current.id);
      chooser.onchange=()=>{selected=chooser.value; creating=false; render(state);};
      const create=button(creating ? "Вернуться к списку" : "Создать аксессуар");
      create.onclick=()=>{creating=!creating; render(state);};
      const controls=node("div"); controls.className="form-grid";
      controls.append(label("Вид",types),label("Аксессуар",chooser),create);
      const item=creating ? {name:"",description:"",artId:current.artId,onSale:false,price:1,currency:"crystals",titleDegree:0,bonus:{},abilities:[]} : current;
      const form=node("form"), grid=node("div"); grid.className="form-grid";
      const artOptions=state.art.filter(i=>i.slot===category), art=select("artId",artOptions.map(i=>[i.id,i.name]),item.artId);
      const image=node("img"); image.width=82; image.height=68; image.style.objectFit="contain"; image.alt="";
      const preview=()=>{image.src="/"+artOptions.find(i=>i.id===art.value).icon;}; art.onchange=preview; preview();
      const name=node("input"); Object.assign(name,{name:"name",value:item.name,required:true,maxLength:80});
      const description=node("textarea"); Object.assign(description,{name:"description",value:item.description,maxLength:650});
      const sale=node("input"); sale.type="checkbox"; sale.name="onSale"; sale.checked=item.onSale;
      const price=number("price",item.price,item.onSale?1:0,100000000);
      sale.onchange=()=>{price.min=sale.checked?1:0;};
      const currency=select("currency",[["coins","Монеты"],["crystals","Кристаллы"]],item.currency);
      const title=select("titleDegree",[[0,"Не требуется"],...state.titles.map(t=>[t.degree,t.name])],item.titleDegree);
      grid.append(label("Название",name),label("Изображение",art),image,label("Описание",description),
        label("Продавать в магазине",sale),label("Цена",price),label("Валюта",currency),label("Открывается за титул",title));
      form.append(grid);
      if (item.source) form.append(node("p","Источник в игре - "+item.source));
      const bonuses=node("details"), values=node("div"); values.className="form-grid"; bonuses.append(node("summary","Бонусы аксессуара"),values);
      const fields=state.stats.map(stat=>{
        const input=number(stat.id,item.bonus[stat.id] || 0,0,stat.max);
        values.append(label(stat.label,input)); return [stat.id,input];
      });
      const abilities=node("div"); abilities.className="form-grid";
      const add=button("Добавить бустер"), rows=[];
      function appendAbility(value) {
        const line=node("div"), choices=state.boosters.map(b=>[b.id,b.name]);
        const choice=select("boosterId",choices,value?.boosterId || choices[0][0]);
        const count=number("count",value?.count || 1,1,99), remove=button("Убрать");
        const row={choice,count}; rows.push(row);
        line.append(label("Бустер",choice),label("Заряды за жизнь",count),remove); abilities.append(line);
        remove.onclick=()=>{line.remove(); rows.splice(rows.indexOf(row),1); add.disabled=false;};
        add.disabled=rows.length>=8;
      }
      item.abilities.forEach(appendAbility); add.onclick=()=>appendAbility();
      const reason=node("input"); Object.assign(reason,{name:"reason",required:true,minLength:3,maxLength:500});
      const save=node("button",creating?"Создать":"Сохранить"); save.type="submit"; save.className="primary";
      const status=node("p",notice); status.setAttribute("role","status");
      form.append(bonuses,node("h3","Бустеры на клавише E"),abilities,add,label("Причина изменения",reason),save,status);
      root.replaceChildren(top,controls,form);
      form.onsubmit=async e=>{
        e.preventDefault(); if (save.disabled || !form.reportValidity()) return;
        const bonus=Object.fromEntries(fields.filter(([,el])=>el.valueAsNumber>0).map(([key,el])=>[key,el.valueAsNumber]));
        const value={name:name.value,artId:art.value,description:description.value,onSale:sale.checked,price:price.valueAsNumber,
          currency:currency.value,titleDegree:Number(title.value),bonus,abilities:rows.map(r=>({boosterId:r.choice.value,count:r.count.valueAsNumber}))};
        const body={revision:state.revision,id:creating?null:current.id,value,reason:reason.value.trim()}, key=JSON.stringify(body);
        if (pending?.key!==key) pending={key,requestId:window.KillexRequestIds.create()};
        const visit=generation, controls=[...root.querySelectorAll("button,input,textarea,select")];
        controls.forEach(c=>c.disabled=true);
        try {
          const next=await api("studio-accessories",{...body,requestId:pending.requestId});
          if (visit!==generation) return;
          pending=null; creating=false; selected=next.id; render(next,"Сохранено. Магазин и гардероб обновятся при загрузке профиля. Новые заряды выдаются за следующий вход на арену.");
        } catch (error) { if (visit===generation) status.textContent=error.message; }
        finally { controls.forEach(c=>c.disabled=false); add.disabled=rows.length>=8; }
      };
    }
    return {show,lock};
  };
})();
