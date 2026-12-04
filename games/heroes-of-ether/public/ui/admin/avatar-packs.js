"use strict";
(() => {
  const node = (tag, text) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const button = (label, action) => {
    const control = node("button",label);
    control.type = "button";
    control.onclick = action;
    return control;
  };
  const field = (label, input) => {
    const wrap = node("label",label);
    wrap.append(input);
    return wrap;
  };
  const option = (value,label) => Object.assign(node("option",label),{value});
  const currency = {coins:"Монеты",crystals:"Кристаллы",bucks:"Эфир"};
  async function portraitData(file) {
    if (!file || !["image/png","image/jpeg","image/webp"].includes(file.type)) throw Error("Выбери файл PNG, JPEG или WebP.");
    const image = await createImageBitmap(file);
    try {
      const edge = Math.min(image.width,image.height);
      const canvas = node("canvas");
      canvas.width = canvas.height = Math.min(edge,512);
      const context = canvas.getContext("2d");
      context.imageSmoothingQuality = "high";
      context.drawImage(image,(image.width-edge)/2,(image.height-edge)/2,edge,edge,0,0,canvas.width,canvas.height);
      return canvas.toDataURL("image/png");
    } finally { image.close(); }
  }
  class AvatarPacks {
    constructor({api}) {
      this.api=api;
      this.root=document.getElementById("avatarPacksPanel");
      this.turn=0;
    }
    lock() {
      this.turn++;
      this.root.replaceChildren();
      this.state=null;
      this.editing=null;
      this.busy=false;
    }
    async load() {
      if (this.busy || this.editing) return;
      const turn=++this.turn;
      try {
        const state=await this.api("avatar-packs");
        if (turn === this.turn) { this.state=state; this.list(); }
      } catch (e) {
        if (turn === this.turn) this.root.replaceChildren(node("p",e.message),button("Обновить",()=>this.load()));
      }
    }
    list() {
      this.editing=null;
      this.root.replaceChildren(node("h2","Наборы аватарок"),button("Создать набор",()=>this.edit(null)));
      const group=(title,items) => {
        if (!items.length) return;
        this.root.append(node("h3",title));
        for (const item of items) {
          const row=node("div"); row.className="avatar-pack-row";
          const listed=item.listed;
          row.append(node("strong",item.name),node("span",listed ? "В магазине" : "Скрыт"));
          row.append(button("Изменить",()=>this.edit(item)));
          row.append(button(listed?"Снять с витрины":"В магазин",()=>this.save({action:"visibility",id:item.id,listed:!listed})));
          this.root.append(row);
        }
      };
      group("Наборы события",this.state.packs);
      group("Постоянные наборы",this.state.builtins);
      this.notice=node("p"); this.notice.setAttribute("role","status"); this.root.append(this.notice);
    }
    async save(change) {
      if (this.busy) return;
      const turn=this.turn;
      this.busy=true;
      this.root.inert=true;
      try {
        const state=await this.api("avatar-packs",{...change,revision:this.state.revision});
        if(turn===this.turn){ this.state=state; this.list(); this.notice.textContent="Сохранено."; }
      } catch(e) {
        if(turn===this.turn) {
          this.notice.textContent=e.message;
          if(e.status===409) this.notice.append(" ",button("Обновить список",()=>{this.editing=null;this.load();}));
        }
      } finally { this.busy=false; this.root.inert=false; }
    }
    edit(pack) {
      // A list refresh that was already in flight must not close this editor.
      this.turn++;
      const draft={id:pack?.id || "pack-"+window.KillexRequestIds.create(),members:[...(pack?.members || [])]};
      this.editing=draft;
      const form=node("form"); form.className="avatar-pack-form";
      const name=node("input"), price=node("input"), unit=node("select");
      name.required=true; name.maxLength=64; name.value=pack?.name || "";
      price.type="number"; price.required=true; price.min="1"; price.max="1000000000"; price.value=pack?.price || "";
      for (const [id,label] of Object.entries(currency)) unit.append(option(id,label));
      unit.value=pack?.currency || "crystals";
      form.append(field("Название набора",name),field("Цена",price),field("Валюта",unit));
      const library=new Map(this.state.portraits.map(s=>[s.id,s]));
      const pick=node("select"), cards=node("div"), preview=node("img");
      cards.className="avatar-pack-members"; preview.width=preview.height=60; preview.alt="";
      for (const s of library.values()) pick.append(option(s.id,s.name));
      pick.onchange=()=>{preview.src=library.get(pick.value).image;}; pick.onchange();
      const redraw=()=>{
        cards.replaceChildren();
        for (const m of draft.members) {
          const card=node("div"), img=node("img");
          img.src=library.get(m.id).image; img.alt=""; img.width=img.height=58;
          card.append(img,node("span",m.name),button("Убрать",()=>{draft.members=draft.members.filter(v=>v.id!==m.id); redraw();}));
          cards.append(card);
        }
      };
      this.notice=node("p"); this.notice.setAttribute("role","status");
      const push=m=>{
        if(draft.members.some(v=>v.id===m.id)) {this.notice.textContent="Этот портрет уже добавлен.";return;}
        if(draft.members.length>=12){this.notice.textContent="В наборе уже 12 аватарок.";return;}
        draft.members.push({id:m.id,name:m.name}); redraw(); this.notice.textContent="";
      };
      const file=node("input"), title=node("input"); file.type="file"; file.accept="image/png,image/jpeg,image/webp"; title.maxLength=64;
      const upload=button("Добавить файл",async()=>{
        if(this.busy)return;
        if (!title.value.trim()) {this.notice.textContent="Укажи название портрета.";title.focus();return;}
        if (draft.members.length>=12){this.notice.textContent="В наборе уже 12 аватарок.";return;}
        const portraitName=title.value.trim(), turn=this.turn;
        this.busy=true; form.inert=true;
        try {
          const image=await portraitData(file.files[0]);
          const result=await this.api("news/banner",{image});
          if(turn!==this.turn || this.editing!==draft)return;
          const match=/^\/news-media\/([a-f0-9]{64})\.png$/.exec(result.image);
          if(!match) throw Error("Не удалось загрузить портрет.");
          const m={id:"portrait-"+match[1],name:portraitName,image:result.image};
          library.set(m.id,m); push(m); file.value=""; title.value="";
        } catch(e){if(turn===this.turn)this.notice.textContent=e.message;}
        finally{this.busy=false;form.inert=false;}
      });
      const selector=node("div");selector.className="avatar-pack-picker";
      selector.append(preview,field("Аватарка из каталога",pick),button("Добавить из каталога",()=>push(library.get(pick.value))));
      const fileRow=node("div"); fileRow.className="avatar-pack-picker";
      fileRow.append(field("Название портрета",title),field("Файл портрета",file),upload);
      const submit=node("button","Сохранить набор"); submit.type="submit";
      form.onsubmit=e=>{
        e.preventDefault();
        if(!draft.members.length){this.notice.textContent="Добавь хотя бы одну аватарку.";return;}
        this.save({...draft, action:"save",name:name.value,price:price.valueAsNumber,currency:unit.value});
      };
      form.append(selector,fileRow,cards,this.notice,submit,button("К списку",()=>this.list()));
      this.root.replaceChildren(node("h2",pack?"Изменить набор":"Новый набор аватарок"),form);
      redraw();name.focus();
    }
  }
  window.KillexAvatarPacks=AvatarPacks;
})();
