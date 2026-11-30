"use strict";
window.JokerSlots = function (save, activate) {
  const el = id => document.getElementById(id);
  const bag = el("bag");
  let edited = null, loadout, locked, lastLobby = "", lastCombat = "";
  function span(name, text) {
    const s = document.createElement("span"); s.className = name; s.textContent = text; return s;
  }
  function button(slot, combat, enabled) {
    const b = document.createElement("button");
    b.className = "booster-slot" + (combat ? "" : " loadout-slot");
    b.type = "button"; b.dataset.key = slot.key; b.dataset.tier = slot.tier || "common";
    b.dataset.locked = String(slot.unlocked === false);
    b.disabled = !enabled;
    b.setAttribute("aria-label", [slot.key, slot.name || "Пустой слот",slot.count != null ? slot.count : "",
      slot.unlocked === false ? "Доступен с " + KillexLoadout.unlockLabel(slot.index) : ""].join(" ").trim());
    if (slot.icon) {
      const im = new Image(); im.src = slot.icon; im.alt = ""; b.append(im);
      b.append(span("booster-slot-count",slot.count));
    } else b.append(span("loadout-placeholder",slot.unlocked === false ? "" : combat ? "" : "+"));
    b.append(span("booster-slot-key",slot.key));
    if (slot.unlocked === false) b.append(span("loadout-lock",slot.key === "G" ? "12 ур." : "Premium"));
    if (slot.cooling) b.append(span("slot-time",slot.cooling));
    if (slot.active) b.setAttribute("aria-pressed","true");
    b.onclick = () => combat ? activate(slot.key) : open(slot.index);
    return b;
  }
  async function choose(id) {
    if (edited === null || locked) return;
    if (await save(edited,id)) bag.close();
  }
  function open(i) {
    if (locked || !loadout.slots[i]?.unlocked) return;
    edited=i; const slot=loadout.slots[i];
    el("bagTitle").textContent="Бустер в слот "+slot.key;
    const list=el("bagItems");list.replaceChildren();
    for(const item of loadout.items.filter(v=>v.count>0)){
      const b=document.createElement("button"),img=new Image();img.src=item.icon;img.alt="";
      b.disabled=!item.allowed;b.dataset.item=item.id;
      const where=loadout.slots.find(s=>s.id===item.id)?.key;
      b.append(img,span("item-name",item.name),span("item-stock","×"+item.count+(item.allowed?(where?", слот "+where:""):", с "+item.level+" ур.")));
      b.onclick=()=>choose(item.id);list.append(b);
    }
    if(!list.childElementCount)list.append(span("bag-empty","В инвентаре пока нет бустеров для этого боя."));
    el("unequip").hidden=!slot.id;
    if(!bag.open)bag.showModal();
  }
  bag.onclose=()=>{edited=null;};
  el("bagClose").onclick=()=>bag.close();
  el("unequip").onclick=()=>choose(null);
  function lobby(state){
    loadout=state.loadout;locked=!state.active||state.queued||!!state.room;
    if(locked&&bag.open)bag.close();
    const sig=JSON.stringify([loadout,locked]);if(sig===lastLobby)return;lastLobby=sig;
    el("equipment").replaceChildren(...loadout.slots.map((slot,index)=>{
      const item=loadout.items.find(v=>v.id===slot.id);
      return button({...slot,...item,index},false,slot.unlocked&&!locked);
    }));
    if(bag.open)open(edited);
  }
  function fight(slots,now,blocked){
    const rows=slots.map(s=>({...s,cooling:Math.max(0,Math.ceil(((s.readyAt||0)-now)/1000))}));
    const sig=JSON.stringify([rows,blocked]);if(sig===lastCombat)return;lastCombat=sig;
    el("weapons").replaceChildren(...rows.map(s=>button(s,true,!blocked&&s.unlocked!==false&&s.count>0&&!s.cooling)));
  }
  return {lobby,fight};
};
