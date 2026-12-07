"use strict";
(() => {
  const colors = new Map();
  const fmt = new Intl.NumberFormat("ru-RU");

  function iconGlow(icon) {
    const src = icon.src;
    if (!colors.has(src)) {
      colors.set(src, sampleGlow(icon).catch(()=>{colors.delete(src);}));
    }
    return colors.get(src);
  }
  async function sampleGlow(icon) {
    // One tiny read per distinct icon. Weight opaque midtones so the white
    // highlight and the transparent outline do not tint every reward grey.
    await icon.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    const ctx = canvas.getContext("2d", {willReadFrequently:true});
    ctx.drawImage(icon,0,0,16,16);
    const pixels = ctx.getImageData(0,0,16,16).data, bins = new Map();
    for (let i=0; i<pixels.length; i+=4) {
      const [r,g,b,a] = pixels.subarray(i,i+4);
      if (a<100 || Math.max(r,g,b)<35) continue;
      const spread = Math.max(r,g,b)-Math.min(r,g,b);
      const key = (r>>6)*16+(g>>6)*4+(b>>6);
      const bin = bins.get(key) || {w:0,r:0,g:0,b:0};
      const w = a * (.25+spread/150);
      bin.w+=w; bin.r+=r*w; bin.g+=g*w; bin.b+=b*w; bins.set(key,bin);
    }
    const tone = [...bins.values()].sort((a,b)=>b.w-a.w)[0];
    if (!tone) return;
    const channels = [tone.r,tone.g,tone.b].map(n=>n/tone.w);
    const gain = 240/Math.max(1,...channels);
    return channels.map(n=>Math.round(n*gain)).join(" ");
  }

  function contents(prize, catalog, rules) {
    const rows = Object.entries(prize.items).map(([id,count])=>{
      const item = catalog.get(id);
      return {name:item?.name || id, src:item?.icon || "assets/boosters/"+id+"/icon.png", count};
    });
    const extras = [
      ["coins","Монеты","assets/currencies/coins/icon-128.webp"],
      ["crystals","Кристаллы","assets/currencies/crystals/icon-128.webp"],
      ["bucks","Эфир","assets/currencies/ether/icon-128.webp"],
      ["greatness","Величие",window.KillexGreatnessUI.SOURCE],
      ["tickets","Билеты рулетки","assets/roulette/ticket-v2.webp?art=20261123-interface-art"],
      ["snowTokens","Снежные жетоны",rules.asset("snow-token")],
      ["winterGifts","Ёлочная игрушка «Подарок»",rules.asset("toy-3")],
      ["fridayTokens","Жетоны Мани","assets/events/black-friday/token-v2.webp?art=20261123-interface-art"]
    ];
    for (const [key,name,src] of extras) if (prize[key]) rows.push({name,src,count:prize[key]});
    return rows;
  }

  function showPresent(prizes,inventory,rules) {
    if (!Array.isArray(prizes)) prizes = [prizes];
    const catalog = new Map(inventory.map(item=>[item.id,item]));
    const overlay = document.createElement("dialog");
    overlay.className = "winter-unwrapping";
    overlay.setAttribute("aria-labelledby","winterPresentRewards");
    overlay.dataset.quantity = String(prizes.length);
    overlay.innerHTML = '<h2 id="winterPresentRewards">Твои награды</h2><div class="winter-gift-stages" aria-hidden="true"></div><div class="winter-reward-rows"></div><button class="winter-collect" type="button" disabled>Получить</button>';
    const claim = overlay.querySelector("button"), stages = overlay.querySelector(".winter-gift-stages"),
      rows = overlay.querySelector(".winter-reward-rows");
    const gifts = prizes.map((prize,index)=>{
      const stage = document.createElement("div"), list = document.createElement("ul");
      stage.className = "winter-gift-stage";
      stage.innerHTML = '<div class="winter-gift-glow"></div><img class="winter-box-base" alt=""><img class="winter-box-lid" alt="">';
      const base = stage.querySelector(".winter-box-base"), lid = stage.querySelector(".winter-box-lid");
      base.src = rules.asset("tree-present-base");
      lid.src = rules.asset("tree-present-lid");
      stages.append(stage);
      list.className = "winter-reward-line";
      list.setAttribute("aria-label",prizes.length === 1 ? "Награды подарка" : "Награды подарка " + (index + 1));
      list.tabIndex = 0;
      rows.append(list);
      const tiles = contents(prize,catalog,rules).map(({name,src,count})=>{
        const tile = document.createElement("li"), icon = new Image(), value=document.createElement("strong");
        tile.title = name; icon.src = window.KillexArtRevision?.boosterIcon?.(src) ?? src; icon.alt = name; icon.draggable=false;
        value.textContent = "×" + fmt.format(count);
        tile.append(icon,value); list.append(tile);
        iconGlow(icon).then(color=>{ if(color) tile.style.setProperty("--reward-color",color); });
        return tile;
      });
      list.style.setProperty("--reward-types",String(tiles.length));
      return {stage,base,lid,list,tiles};
    });
    document.body.append(overlay);
    const active = new Set();
    let finished = false;
    function play(el,frames,options) {
      const motion=el.animate(frames,{fill:"both",easing:"ease-out",...options});
      active.add(motion);
      return motion.finished.catch(()=>{}).finally(()=>{motion.cancel();active.delete(motion);});
    }
    function finish() {
      if (finished) return;
      finished = true;
      active.forEach(motion=>motion.cancel());
      overlay.dataset.ready = "true";
      stages.hidden = true;
      claim.disabled=false;
      claim.focus({preventScroll:true});
    }
    const hidden = () => { if(document.hidden) finish(); };
    const dispose = () => {
      finish();
      window.removeEventListener("pagehide",dispose);
      document.removeEventListener("visibilitychange",hidden);
      overlay.remove();
    };
    claim.onclick=()=>overlay.close();
    overlay.addEventListener("cancel",e=>{ if(!finished){ e.preventDefault(); finish(); } });
    overlay.addEventListener("close",dispose,{once:true});
    window.addEventListener("pagehide",dispose,{once:true});
    document.addEventListener("visibilitychange",hidden);
    overlay.showModal();

    async function revealGift({stage,base,lid,list,tiles}) {
      await play(stage,[{opacity:0,transform:"scale(.52)"},{opacity:1,transform:"scale(1.09)",offset:.72},{transform:"scale(1)"}],{duration:280});
      if (finished) return;
      const origin=base.getBoundingClientRect();
      const x0=origin.left+origin.width*.5,y0=origin.top+origin.height*.43;
      void play(lid,[
        {opacity:1,transform:"none"},
        {opacity:1,transform:"translateY(2%) rotate(2deg)",offset:.12},
        {opacity:1,transform:"translate(-9%,-38%) rotate(-13deg)",offset:.55},
        {opacity:0,transform:"translate(-29%,-51%) rotate(-25deg)"}
      ],{duration:590});
      void play(stage.querySelector(".winter-gift-glow"),[{opacity:0},{opacity:1,offset:.46},{opacity:0}],{duration:680});
      void play(base,[{opacity:1},{opacity:1,offset:.49},{opacity:0}],{duration:530});
      stage.dataset.opened="true";
      const step = tiles.length>1 ? tiles[1].offsetLeft-tiles[0].offsetLeft : tiles[0].offsetWidth;
      const perPage=Math.max(1,Math.floor((list.clientWidth+4)/Math.max(1,step)));
      for(let start=0; start<tiles.length && !finished; start+=perPage) {
        const group=tiles.slice(start,start+perPage);
        if(list.scrollWidth>list.clientWidth) list.scrollLeft = start*step;
        await Promise.all(group.map(async (tile,i)=>{
          const icon=tile.querySelector("img"), target=icon.getBoundingClientRect();
          const fly=icon.cloneNode(false); fly.alt=""; fly.className="winter-flying-reward";
          fly.style.width=target.width+"px"; fly.style.height=target.height+"px";
          fly.style.left=target.left+"px"; fly.style.top=target.top+"px";
          overlay.append(fly);
          const dx=x0-target.left-target.width/2, dy=y0-target.top-target.height/2;
          try{
            await play(fly,[{opacity:0,transform:`translate(${dx}px,${dy}px) scale(.23)`},
              {opacity:1,offset:.17},
              {transform:`translate(${dx*.45}px,${dy*.45-Math.min(95,innerHeight*.15)}px) scale(1.12)`,offset:.55},
              {opacity:1,transform:"translate(0,0) scale(1)"}],{duration:490,delay:i*55+50});
            tile.dataset.landed="true";
            if(!finished) void play(tile,[{filter:"brightness(1.7)"},{filter:"brightness(1)"}],{duration:260});
          }finally{fly.remove();}
        }));
      }
    }
    if (window.KillexMotionPreference.matches || document.hidden) finish();
    else Promise.all(gifts.map(revealGift)).then(finish,finish);
  }
  window.KillexWinterPresent = Object.freeze({showPresent});
})();
