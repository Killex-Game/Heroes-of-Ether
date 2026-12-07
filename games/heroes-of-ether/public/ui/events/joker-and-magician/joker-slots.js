"use strict";
window.JokerSlots = function (save, activate) {
  const el = id => document.getElementById(id);
  const bag = el("bag");
  const iconUrl = item => ["rocket","warheads","snowball"].includes(item.id) ? KillexArtRevision.url(item.icon) : KillexArtRevision.boosterIcon(item.icon);
  let edited = null, loadout, locked, lastLobby = "", lastRows, lastBlocked;
  function span(name, text) {
    const s = document.createElement("span"); s.className = name; s.textContent = text; return s;
  }
  function button(slot, combat, enabled) {
    const b = document.createElement("button");
    b.className = "booster-slot" + (combat ? "" : " loadout-slot");
    b.type = "button"; b.dataset.key = slot.key; b.dataset.tier = slot.tier || "common";
    b.dataset.locked = String(slot.unlocked === false);
    b.disabled = !enabled;
    const lockLabel=slot.key==="T"?"VIP":slot.key==="G"?"12 ур.":"Premium";
    b.setAttribute("aria-label", [slot.key, slot.name || "Пустой слот",slot.count != null ? slot.count : "",
      slot.unlocked === false ? "Доступен с " + lockLabel : ""].join(" ").trim());
    if (slot.icon) {
      const im = new Image(); im.src = iconUrl(slot); im.alt = ""; b.append(im);
      if (slot.unlocked !== false) {
        const count = span("booster-slot-count", slot.count);
        b.append(count);
        if (count.textContent.length > 5) b.style.setProperty("--stock-digits", count.textContent.length);
      }
    } else b.append(span("loadout-placeholder",slot.unlocked === false ? "" : combat ? "" : "+"));
    b.append(span("booster-slot-key",slot.key));
    if (slot.unlocked === false) b.append(span("loadout-lock",lockLabel));
    if (combat && slot.readyAt > 0 && slot.cooldownMs > 0) {
      const overlay=span("booster-slot-cooldown","");
      overlay.append(span("booster-cooldown-seconds",""));
      b.append(overlay);
    }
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
      const b=document.createElement("button"),img=new Image();img.src=iconUrl(item);img.alt="";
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
  let timers=[];
  function animate(now) {
    for (const {slot,button,overlay,enabled} of timers) {
      const ms=Math.max(0,slot.readyAt-now);
      const cooling=ms>0;
      if(overlay.hidden===cooling)overlay.hidden=!cooling;
      if(button.disabled!==(!enabled || cooling))button.disabled=!enabled || cooling;
      if(button.dataset.cooldown!==String(cooling))button.dataset.cooldown=String(cooling);
      if (!ms) continue;
      const angle=Math.round(360*Math.min(1,ms/slot.cooldownMs));
      if(overlay.sweep!==angle){overlay.sweep=angle;overlay.style.setProperty("--cooldown-sweep",angle+"deg");}
      const text=String(Math.ceil(ms/1000));
      if(overlay.firstChild.textContent!==text)overlay.firstChild.textContent=text;
    }
  }
  function fight(rows,now,blocked){
      // A received HUD packet owns a fresh array. Movement frames reuse it.
      if(rows===lastRows && blocked===lastBlocked)return;
      lastRows=rows;lastBlocked=blocked;timers=[];
    const buttons=rows.map(slot=>{
      const enabled=!blocked && slot.unlocked!==false && slot.count>0;
      const node=button(slot,true,enabled);
      const overlay=node.querySelector(".booster-slot-cooldown");
      if(overlay)timers.push({slot,button:node,overlay,enabled});
      return node;
    });
    el("weapons").replaceChildren(...buttons);
    animate(now);
  }
  return {lobby,fight,animate};
};
