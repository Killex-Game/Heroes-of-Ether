"use strict";
(async () => {
  if (!window.JokerTransition) return;
  const $=id=>document.getElementById(id),numbers=new Intl.NumberFormat("ru-RU"),num=n=>numbers.format(Math.round(n||0));
  const motionPreference=window.KillexMotionPreference || matchMedia("(prefers-reduced-motion: reduce)");
  const sleep=ms=>new Promise(r=>setTimeout(r,ms)), reduced=()=>motionPreference.matches;
  const bossEvent = new URLSearchParams(location.search).get("event") ?? "joker";
  const winter = bossEvent === "winter";
  const musicTracks = {
    lobby: bossEvent === "joker" ? "assets/events/joker/toccata-electropulse.mp3" : null,
    waiting: "assets/events/before-the-blizzard-ticks.mp3",
    battle: winter ? "assets/events/winter-bustle/neon-blizzard.mp3" : null,
  };
  const eventKey=winter?"winter-bustle":"joker", bossName=winter?"Злая белка":"Джокер";
  let firstState, lastPoll;
  let nextPollAt = 0, pollBackoffMs = 0;
  if (winter) {
    try { [firstState] = await Promise.all([api(), JokerTransition.prepareWinter()]); }
    catch(e){JokerTransition.failed(()=>location.reload(),e.message);return;}
  } else {
    for (const image of document.querySelectorAll("img[data-joker-src]")) image.src = image.dataset.jokerSrc;
  }
  const eventTitle=winter?"Новогодняя суета":"Джокер и Фокусник";
  const asset="assets/events/joker/", status=$("queue");
  const tokenArt=winter?KillexWinterBustle.asset("snow-token"):asset+"ruby.webp";
  const standings = window.KillexEventStandings;
  const workshop=winter?window.KillexWinterWorkshop(command,message,choosePurchasedChest):null;
  document.addEventListener("dragstart",event=>{
    if(event.target.closest?.("#lobby,#bag,#notice,#scratchLayer"))event.preventDefault();
  });
  const negative={stone:"Камень",freeze:"Заморозка",web:"Паутина",lock:"Замок",poison:"Яд"};
  const gifts={axe:"Секира",knuckles:"Кастет",mega_poison:"Мега яд",harpoon:"Гарпун",stone:"Камень",magician_card:"Карта фокусника"};
  let state=null,ws=null,battle=null,loading=false,sending=false,deckId=null,chosen=false,scratchCycle=0,shownWin=null,seenCast=0,retryAt=0,rev=0;
  let prefs={};try{prefs=JSON.parse(localStorage.getItem(KillexPlatform.storageKey(".preferences.v1")))||{};}catch{}
  let target=null,worldTransform=null,lastInput=0,hud=[],lastNow=0,turboSeq=0,musicMode="";
  const slots=JokerSlots((index,id)=>command("equip",{index,id}),send);
  const motion=new JokerMotion(),effectsAudio=new KillexAudio.Player({enabled:prefs.sound!==false,volume:(prefs.soundVolume??100)/100});
  let animation=0,lastPaint=0,feedSeq=0,lastPointer=null,feeding=false;
  const modalOpen=()=>!$("settingsMenu").hidden||!!document.querySelector("dialog[open]");
  const prefKey=KillexPlatform.storageKey(".preferences.v1");
  function savePrefs(patch){
    try{prefs={...JSON.parse(localStorage.getItem(prefKey)||"{}"),...patch};localStorage.setItem(prefKey,JSON.stringify(prefs));}
    catch{Object.assign(prefs,patch);}
  }
  function preferences(){
    for(const key of ["sound","music"]){
      const value=prefs[key]===false?0:prefs[key+"Volume"]??100;
      $(key+"Volume").value=value;$(key+"VolumeValue").textContent=value+"%";
      $(key+"Volume").setAttribute("aria-valuetext", value+"%");
    }
    $("massToggle").setAttribute("aria-checked",String(prefs.showMass!==false));
    $("boosterSizeToggle").setAttribute("aria-checked",String(!!prefs.largeBoosters));$("arena").dataset.large=String(!!prefs.largeBoosters);
    $("fullscreenToggle").setAttribute("aria-checked", String(!!document.fullscreenElement));
    $("fullscreenToggle").disabled=!document.fullscreenEnabled;
  }
  preferences();
  function setSettings(open,returnFocus=false){
    const gear=$("settingsButton");
    $("settingsMenu").hidden=!open;
    gear.setAttribute("aria-expanded",String(open));
    gear.setAttribute("aria-label",open?"Закрыть настройки":"Открыть настройки");
    if(open){feeding=false;stopSteering();preferences();$("closeSettings").focus({preventScroll:true});}
    else if(returnFocus)gear.focus({preventScroll:true});
  }
  $("settingsButton").onclick=()=>setSettings($("settingsMenu").hidden);
  $("closeSettings").onclick=()=>setSettings(false,true);
  document.addEventListener("pointerdown",e=>{if(!$("settingsMenu").hidden&&!e.target.closest(".settings-area"))setSettings(false);});
  document.addEventListener("keydown",e=>{if(e.key==="Escape"&&!$("settingsMenu").hidden&&!document.querySelector("dialog[open]")){e.preventDefault();setSettings(false,true);}});
  document.addEventListener("fullscreenchange",preferences);
  $("fullscreenToggle").onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}finally{preferences();}};
  for (const [id,key] of [["massToggle","showMass"],["boosterSizeToggle","largeBoosters"]]) {
    $(id).onclick=()=>{savePrefs({[key]:$(id).getAttribute("aria-checked")!=="true"});preferences();};
  }
  for(const key of ["sound","music"])$(key+"Volume").oninput=()=>{
    const value=Number($(key+"Volume").value);savePrefs({[key]:value>0,[key+"Volume"]:value});
    if(key==="music"){music(musicMode||"lobby");}
    else{effectsAudio.setEnabled(value>0);effectsAudio.setVolume(value/100);}
    preferences();
  };
  function combatStyle(active) {
    document.body.dataset.screen = active ? "arena" : "event";
    for (const link of document.querySelectorAll("link[data-combat-style]")) link.media = active ? "all" : "not all";
    window.KillexUITheme.apply(active ? state?.uiTheme : "default");
  }
  function music(mode) {
    const sceneChanged = mode !== musicMode;
    musicMode = mode;
    if (winter && sceneChanged && mode !== "lobby") parent.JokerTransition.setWinterArena?.(window, true);
    const player = $("music");
    const track = musicTracks[mode];
    if (!track) {
      if (player.hasAttribute("src")) {
        player.pause();
        player.removeAttribute("src");
        delete player.dataset.mode;
        player.load();
      }
      if (winter && sceneChanged && mode === "lobby") parent.JokerTransition.setWinterArena?.(window, false);
      return;
    }
    const volume = Math.max(0, Math.min(100, Number(prefs.musicVolume ?? 100))) / 100;
    player.volume = (mode === "waiting" || winter ? 0.38 : 0.6) * volume;
    if (KillexAudio.audioHidden(document) || prefs.music === false || !player.volume) {
      player.pause();
      return;
    }
    if (player.dataset.mode !== mode) {
      player.dataset.mode = mode;
      player.src = track;
    }
    if (player.paused) player.play().catch(() => {});
  }
  const resumeMusic = () => music(musicMode || "lobby");
  for (const event of ["pointerdown", "click", "keydown", "visibilitychange", "killex:platform-visibility"])
    document.addEventListener(event, resumeMusic, {capture: true});
  window.addEventListener("pageshow", resumeMusic);
  const clock=s=>String(Math.floor(s/60)).padStart(2,"0")+":"+String(s%60).padStart(2,"0");
  $("noticeClose").onclick=()=>$("notice").close();
  function message(title,copy,buttons,resourceOptions,kind=""){
    const dlg=$("notice");dlg.dataset.kind=kind;$("noticeTitle").textContent=title;
    window.KillexResourceText.render($("noticeText"),copy,resourceOptions);
    $("actions").replaceChildren();
    for(const [label,action] of buttons||[["Хорошо",null]]){
      const b=document.createElement("button");b.textContent=label;b.onclick=()=>{dlg.close();action?.()};$("actions").append(b);
    }
    if(!dlg.open)dlg.showModal();
  }
  function battleResult(title, result, prizes, buttons){
    const text = "Твой урон: "+num(result.damage)+". Место: "+result.rank+".\n"+prizes;
    message(title, text, buttons, {iconTitles:false});
  }
  async function api(body){
    const prior = lastPoll;
    const headers = {"X-Killex-Event-View": JokerTransition.view};
    if (body) headers["Content-Type"] = "application/json";
    else headers["X-Killex-Event-State"] = prior?.tag || "v1";
    const res = await fetch("/api/"+eventKey, {cache:"no-store", headers,
      ...(body ? {method:"POST",body:JSON.stringify(body)} : {signal:AbortSignal.timeout(15000)})});
    if (!body && res.status === 429) {
      const seconds = Number(res.headers.get("Retry-After"));
      const serverWait = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
      pollBackoffMs = Math.min(30000, Math.max(1800, pollBackoffMs * 2));
      nextPollAt = performance.now() + Math.max(serverWait, pollBackoffMs) + Math.random() * 900;
    }
    let data;
    try { data=await res.json(); }
    catch(error) {
      if(error instanceof TypeError)throw error;
      throw Error("Не удалось получить ответ от игры. Попробуй ещё раз.");
    }
    if(!res.ok) {
      const error=Error(data?.error||"Не удалось открыть событие.");
      error.commandRejected=res.status>=400 && res.status<500 && res.status!==408;
      throw error;
    }
    if (!body) {
      nextPollAt = pollBackoffMs = 0;
      const tag = res.headers.get("X-Killex-Event-State");
      if (data.unchanged === true) {
        if (!prior || tag !== prior.tag || !Number.isFinite(data.now)) {
          lastPoll = null;
          throw Error("Не удалось обновить состояние события.");
        }
        data = {...prior.state, now: data.now};
      }
      lastPoll = tag ? {tag, state:data} : null;
    }
    if(data.accessoryCatalogRevision)await window.KillexAccessories?.refresh(data.accessoryCatalogRevision);
    return data;
  }
  const pendingWinterCommands=new Map();
  async function command(action,args={},onError){
    if(sending){onError?.("Дождись завершения текущего действия.");return null;}
    sending=true;++rev;
    const keep= winter && ["craft","upgrade","mitten","openPresent","exchangeToys","buyWinterChest"].includes(action);
    const identity=JSON.stringify([state?.runId,action,args]);
    const requestId=keep && pendingWinterCommands.get(identity) || window.KillexRequestIds.create();
    if(keep)pendingWinterCommands.set(identity,requestId);
    const payload={action,runId:state?.runId,requestId,...args};
    try{
      let result;try{result=await api(payload);}catch(e){if(!(e instanceof TypeError))throw e;result=await api(payload);}
      if(keep)pendingWinterCommands.delete(identity);
      state=result;render();return result;
    }catch(e){
      if(keep && e.commandRejected)pendingWinterCommands.delete(identity);
      if(onError)onError(e.message);else message(eventTitle,e.message);
      return null;
    }finally{sending=false;++rev;}
  }
  async function refresh(){
    if(loading||sending||performance.now()<nextPollAt)return;loading=true;const before=rev;
    try{const latest=await api();if(rev!==before)return;state=latest;render();}
    catch(e){if(!state)status.textContent=e.message;else if(!battle)status.textContent="Восстанавливаем связь…";}
    finally{loading=false;}
  }
  let priorDamageRows = [], damageViewer = null;
  function updateDamageRanking(players) {
    const list = $("damage");
    if (damageViewer !== state.id) delete list.dataset.rows;
    let changed = list.dataset.rows === undefined || players.length !== priorDamageRows.length;
    damageViewer = state.id;
    for (let i = 0; i < players.length; i++) {
      const p = players[i], row = priorDamageRows[i];
      if (row && row.id === p.id && row.damage === p.damage && row.bot === p.bot &&
          row.name === p.name && row.level === p.level && row.clanPrefix === p.clanPrefix &&
          row.premium === p.account?.premium && row.vip === p.account?.vip) continue;
      // Only retain fields used to order and display this row.
      priorDamageRows[i] = {id:p.id, damage:p.damage, bot:p.bot, name:p.name, level:p.level,
        clanPrefix:p.clanPrefix, premium:p.account?.premium, vip:p.account?.vip};
      changed = true;
    }
    priorDamageRows.length = players.length;
    if (changed) {
      const ordered = players.slice().sort((a,b) => b.damage-a.damage || Number(a.bot)-Number(b.bot));
      ranking("damage", ordered);
    }
  }
  function ranking(id,rows){
    const list=$(id),key=JSON.stringify(rows.map(p=>[p.id,p.clanPrefix,p.level,p.name,p.score??p.damage,p.account?.premium,p.account?.vip]));if(list.dataset.rows===key)return;list.dataset.rows=key;
    if(id==="damage"){
      $("onlineCount").textContent=String(rows.length)+" / 15";
      KillexArenaHud.renderLeaders(list, rows, state.id, entry=>num(entry.damage));
      return;
    }
    list.replaceChildren();
    if(!rows.length){const empty=document.createElement("li");empty.className="empty";empty.textContent="Пока нет победителей";list.append(empty);return;}
    for (const [i,player] of rows.entries()) {
      list.append(standings.playerRow({...player,rank:i+1},{mine:state.id,tag:"li"}));
    }
  }
  const rankingTime = new Intl.DateTimeFormat("ru-RU",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
  const boostTerm=()=>state?.boostHours===1?"1 час":"3 часа";
  function render(){
    const s=state,ms=Math.max(0,s.boostUntil-s.now);
    slots.lobby(s);
    $("play").disabled=!s.active&&!s.room;$("play").textContent=s.queued?"Отменить поиск":s.room?"Вернуться в бой":winter?"В бой":"Играть";
    status.textContent=!s.active?"Событие завершено":s.joiningFight?"В бою "+s.count+" / 15":
      "Ждут начала "+s.count+" / 15"+(s.deadline?", до сбора "+clock(Math.max(0,Math.ceil((s.deadline-s.now)/1000))):", сбор до "+clock(s.waitSeconds ?? 60));
    if(s.room||s.queued)connect();
    if(!s.room && battle)exitArena();
    if(winter){
      workshop.render(s);
      const w=s.lastResult;
      if(w && !s.room && sessionStorage.getItem("winter-result")!==w.id){
        sessionStorage.setItem("winter-result",w.id);
        const prizes=[["снежных жетонов",w.tokens],["орехов",w.nuts],["снежков",w.snowballs],["новогодних подарков",w.presents]]
          .filter(([,count],index)=>index===0 || count>0).map(([name,count])=>"×"+num(count)+"\u00a0"+name).join("  ");
        battleResult(w.timedOut?"Время боя вышло":"Злая белка побеждена!", w, prizes);
      }
      if(!battle)music("lobby");
      return;
    }
    if (Number.isFinite(s.rankingEndsAt) && $("rankingPeriod").dataset.endsAt !== String(s.rankingEndsAt)) {
      $("rankingPeriod").dataset.endsAt = String(s.rankingEndsAt);
      window.KillexResourceText.render($("rankingPeriod"),"Драгоценные камни за день. Итоги "+rankingTime.format(s.rankingEndsAt)+".");
    }
    $("wallet").textContent=num(s.gems);$("wins").textContent=num(s.wins)+" / 100";$("bar").value=s.wins;
    $("boost").disabled=!s.active||ms>0;
    $("boostCaption").textContent=ms?"Ещё "+Math.ceil(ms/60000)+" мин":"На "+boostTerm();
    $("boostPrice").hidden=ms>0;
    $("chest").disabled=!(s.active||s.pendingChest);
    $("chestCaption").textContent=s.pendingChest?"Забрать":"Сундук";
    $("chestPrice").textContent=s.pendingChest?"Куплен":"50";
    $("chestPriceGem").hidden=!!s.pendingChest;
    if(s.pendingChest && promptedPurchase!==s.pendingChest && !s.room && !new URLSearchParams(location.search).has("chest") && !document.querySelector("dialog[open]"))chooseChest(s.pendingChest);$("scratch").disabled=!(s.packs||s.deck||s.lastPrize&&!s.lastPrize.seen);
    $("scratchCaption").textContent=s.deck?"Продолжить":s.lastPrize&&!s.lastPrize.seen?"Результат":"В запасе "+num(s.packs);
    standings.placePrizes($("dailyPrizes"),s.prizes);
    ranking("leaders",s.top);
    if(deckId && deckId !== s.deck && deckId !== s.lastPrize?.deck) {
      deck.close(); deckId=null; ++scratchCycle;
    }
    if(s.deck && deckId!==s.deck)showDeck(s.deck);
    else if(s.lastPrize&&!s.lastPrize.seen && !deckId && !s.deck)reopenResult(s.lastPrize);
    const result=s.lastResult || s.lastWin;
    if(result && result.id!==shownWin && !s.room && !deckId){
      shownWin=result.id;
      if(sessionStorage.getItem("joker-win")!==shownWin){
        sessionStorage.setItem("joker-win",shownWin);const w=result;
        const prize="×"+num(w.gems)+"\u00a0драгоценных камней  ×1\u00a0скретч-набор"+
          (w.damage===0 && w.gems===0 ? "\nДля получения драгоценных камней нужно нанести урон Джокеру." : "");
        battleResult(w.timedOut?"Время вышло. Джокер скрылся!":"Джокер пойман!", w, prize,
          [["Открыть набор",()=>command("scratch")],["В лобби события",null]]);
      }
    }
    if(!battle)music("lobby");
  }
  $("play").onclick=()=>{
    if (!state?.queued || state.room) effectsAudio.prepareArena({ boss: true });
    return state?.room ? connect() : command(state?.queued ? "leave" : "join");
  };
  $("boost").onclick=()=>{
    if (parent.JokerTransition?.offerEtherTopUp(window, state?.ether, 250)) return;
    message("Покупка множителя","Купить тройной множитель драгоценных камней на "+boostTerm()+" за 250 эфира?",
      [["Нет",null],["Да",()=>command("boost")]]);
  };
  const chests=new KillexChestUI({
    get eventView() { return winter ? JokerTransition.view : null; },
    get profile() { return winter ? {winterBustle:{chests:state?.chests || []}} : undefined; },
    purchasesBlocked: () => !!battle || !!state?.queued || !!state?.room,
    updateProfile(profile) {
      if (winter && state && profile.winterBustle) {
        state.chests = profile.winterBustle.chests;
        void refresh();
      }
    },
    status(text, error) { if (error) message(eventTitle,text); },
    render() { if (winter && state) workshop.render(state); },
    item:id=>state?.loadout.items.find(item=>item.id===id)||
    {name:gifts[id]||id,icon:id==="magician_card"?"assets/boosters/magician_card/icon.webp":"assets/boosters/"+id+"/icon.png"}});
  async function choosePurchasedChest(chest) {
    const destination = await KillexChestDestination.choose("Зимний сундук", {openNow:true});
    if (destination === "open") await chests.open(chest.id, {direct:true});
    else if (destination === "store" && !chest.stored)
      KillexChestDestination.showMessage("Сокровищница заполнена. Сундук ожидает свободного места.");
  }
  let promptedPurchase=null;
  function canBuyChest(){
    if(state?.active && state.gems>=50)return true;
    message("Джокер и Фокусник",state?.active?"Нужно 50 драгоценных камней.":"Событие сейчас закрыто.");
    return false;
  }
  async function openChest(action,args){
    if(!(await chests.askToOpen("joker")))return;
    const result=await command(action,args);
    if(result?.lastChest)chests.showSpecial("joker",result.lastChest,result.lastChest.requestId||args.chestId||"joker");
  }
  function chooseChest(id){
    promptedPurchase=id;
    message("Сундук беглецов","Куда отправить купленный сундук?",[
      ["В сокровищницу",async()=>{if(await command("claimPurchase",{mode:"store",chestId:id}))message("Сундук беглецов","Сундук помещён в сокровищницу.");}],
      ["Открыть сразу",async()=>{const s=await command("claimPurchase",{mode:"open",chestId:id});if(s?.lastChest)chests.showSpecial("joker",s.lastChest,s.lastChest.requestId||id);}]
    ]);
  }
  $("chest").onclick=async()=>{
    if(state?.pendingChest){chooseChest(state.pendingChest);return;}
    if(canBuyChest())await command("buyChest",{mode:"reserve"});
  };
  $("scratch").onclick=()=>{
    if(state?.deck)return showDeck(state.deck);
    if(state?.lastPrize&&!state.lastPrize.seen)return reopenResult(state.lastPrize);
    return command("scratch");
  };
  const deck=$("scratchLayer");
  deck.addEventListener("cancel",e=>e.preventDefault());
  const plural = new Intl.PluralRules("ru");
  function units(n, one, few, many) {
    return {one, few, many}[plural.select(n)] || many;
  }
  function prize(r){
    if(r.kind==="empty")return ["Пусто",null];
    if(r.kind==="gems")return [num(r.amount)+" "+units(r.amount,"драгоценный камень","драгоценных камня","драгоценных камней"),asset+"ruby.webp"];
    if(r.kind==="greatness")return [num(r.amount)+" "+units(r.amount,"очко величия","очка величия","очков величия"),KillexGreatnessUI.SOURCE];
    if(r.kind==="vip")return ["VIP на 1 час","assets/achievements/icons/vip.webp"];
    if(r.kind==="boosters"){
      const item=state?.loadout?.items?.find(item=>item.id===r.id);
      return [(r.name||item?.name||gifts[r.id]||"Бустер")+" ×"+r.amount,r.icon||item?.icon||"assets/boosters/"+r.id+"/icon.png"];
    }
    return [num(r.amount)+" "+({coins:units(r.amount,"монета","монеты","монет"),crystals:units(r.amount,"кристалл","кристалла","кристаллов"),bucks:"эфира"}[r.kind]),"assets/currencies/" + window.KillexProgressionArt.currencyKey(r.kind) + "/icon-64.webp"];
  }
  function card(i){
    const b=document.createElement("button");b.className="card";b.disabled=true;b.setAttribute("aria-label","Карта "+(i+1));
    const wrap=document.createElement("span"),front=document.createElement("span"),back=document.createElement("span");
    wrap.className="card-inner";front.className="face front";back.className="face back";wrap.append(back,front);b.append(wrap);
    b.onclick=async()=>{if(chosen||b.disabled||sending)return;chosen=true;
      const id=deckId;for(const c of $("deck").children)c.disabled=true;
      const s=await command("choose",{slot:i,deck:id});if(s?.lastPrize?.deck===id)await reveal(s.lastPrize);
      else {chosen=false;for(const c of $("deck").children)c.disabled=false;}
    };return b;
  }
  function setupDeck(id){
    deckId=id;chosen=false;scratchCycle++;$("done").hidden=true;$("scratchTitle").textContent="Выбери одну карту";
    $("deck").replaceChildren(...[0,1,2].map(card));if(!deck.open)deck.showModal();return scratchCycle;
  }
  async function showDeck(id){
    if(deck.open&&deckId===id)return;
    const cycle=setupDeck(id);$("scratchHint").textContent="Фокусник тасует карты…";
    const cards=[...$("deck").children];cards.forEach(b=>b.classList.add("dealing"));
    await sleep(reduced()?30:1450);if(cycle!==scratchCycle)return;
    cards.forEach(b=>{b.classList.remove("dealing");b.disabled=false});$("scratchHint").textContent="Нажми на одну из трёх карт.";cards[1].focus({preventScroll:true});
  }
  function showFace(i,r,selected){
    const card=$("deck").children[i],face=card.querySelector(".front"),[label,path]=prize(r);
    if(path){const img=document.createElement("img");img.src=window.KillexArtRevision.boosterIcon(path);img.alt="";face.append(img);}
    const title=document.createElement("b");title.textContent=path && Number.isFinite(r.amount) && r.kind!=="vip" ? "×"+num(r.amount) : label;face.append(title);card.classList.add("flip",selected?"chosen":"missed");
    card.setAttribute("aria-label",(selected?"Твоя карта: ":"Упущено: ")+label);card.disabled=true;
  }
  async function reveal(r,instant=false){
    const cycle=scratchCycle,selected=r.cards[r.slot];chosen=true;showFace(r.slot,selected,true);
    $("scratchTitle").textContent=r.kind==="empty"?"Пустая карта":"Твоя награда";
    window.KillexResourceText.render($("scratchHint"),selected.kind==="empty"?"В этой карте ничего нет.":selected.kind==="coins"?"Начислено "+prize(selected)[0]:selected.kind==="vip"?"VIP активирован на 1 час":"Получено: "+prize(selected)[0]);
    await sleep(instant||reduced()?0:1050);if(cycle!==scratchCycle)return;
    for(const i of [0,1,2].filter(i=>i!==r.slot)){showFace(i,r.cards[i],false);await sleep(instant||reduced()?0:200);}
    await sleep(instant||reduced()?0:470);if(cycle===scratchCycle){$("done").hidden=false;$("done").focus();}
  }
  function reopenResult(r){setupDeck(r.deck);reveal(r,true);}
  $("done").onclick=async()=>{const id=deckId;if(await command("dismiss",{deck:id})){deck.close();deckId=null;++scratchCycle;}};
  const emotes=new KillexEmoteView.Renderer();
  function sendEmote(index){
    const me=battle?.players.find(p=>p.id===state.id);
    if(me&&me.respawnAt<=lastNow&&!modalOpen()&&ws?.readyState===WebSocket.OPEN)
      ws.send(JSON.stringify({type:"emote",index,spawnSerial:me.spawnSerial}));
  }
  KillexEmoteHotkeys.setActivate(sendEmote);
  const chat=new KillexChat.ArenaChat(packet=>{
    if(ws?.readyState!==WebSocket.OPEN)return false;
    ws.send(JSON.stringify(packet));return true;
  },()=>{feeding=false;stopSteering();},{keepBattleDraft:true});
  let browserSample=null;
  function connect(){
    if(ws&&ws.readyState<=1||Date.now()<retryAt)return;
    prepareArenaArt();
    const protocols=["view."+JokerTransition.view,"joker-frame-v1"];
    if(typeof JokerWire.readUpdate==="function")protocols.push("joker-frame-v2");
    if(typeof JokerWire.sparseUpdate==="function")protocols.push("joker-frame-v3");
    if(typeof JokerWire.motionUpdate==="function")protocols.push("joker-frame-v4");
    if(JokerWire.foodOrderProtocol)protocols.push(JokerWire.foodOrderProtocol);
    if(JokerWire.etherMapProtocol)protocols.push(JokerWire.etherMapProtocol);
    if(JokerWire.finishReceiptProtocol)protocols.push(JokerWire.finishReceiptProtocol);
    if(JokerWire.rosterEditProtocol)protocols.push(JokerWire.rosterEditProtocol);
    if(window.KillexEmotes?.BATCH_PROTOCOL)protocols.push(window.KillexEmotes.BATCH_PROTOCOL);
    if (window.KillexPlatformSession) protocols.push(...window.KillexPlatformSession.socketProtocols());
    const routed=window.KillexPlatformSession?.gameSocketUrl?.("/ws/"+eventKey);
    const socket=new WebSocket(routed || (location.protocol==="https:"?"wss://":"ws://")+location.host+"/ws/"+eventKey,protocols);ws=socket;
    if(routed)socket.addEventListener("error",()=>window.KillexPlatformSession.useDomain(),{once:true});
    browserSample=window.KillexArenaSample?.start(socket,!!battle);
    const connectedProfile=state.id;
    chat.start(connectedProfile);
    socket.onopen=()=>{if(ws===socket)chat.connect();};
    const connectedRoom=state.room;
    let roster=null, rosterText=null, wireState=null, etherMap=[], previousMask=null, finished=false;
    socket.onmessage=e=>{
      if(ws!==socket){
        if(chat.draft)chat.confirmDraft(JSON.parse(e.data),connectedProfile);
        return;
      }
      const m=JSON.parse(e.data);if(m.type==="emoteBatch"&&Array.isArray(m.emotes)){const at=performance.now();for(const emote of m.emotes)emotes.receive(emote,at);return;}if(m.type==="emote"){emotes.receive(m,performance.now());return;}if(m.type?.startsWith("chat")){chat.receive(m);return;}
      if(m.type==="shieldHit"){
        if(battle?.id===connectedRoom && m.room===connectedRoom &&
           battle.players.some(p=>p.id===connectedProfile && p.life===m.life)) effectsAudio.play("shield");
        return;
      }
      if(m.finished){
        finished=true;
        if(typeof m.confirmRoom==="string" && m.confirmRoom===connectedRoom && socket.readyState===WebSocket.OPEN)
          socket.send(JSON.stringify({type:"bossFinishSeen",room:connectedRoom}));
        exitArena();refresh();return;
      }
      if(m.roster){roster=m.roster;rosterText=null;if(!m.keepWireState)wireState=null;return;}
      if(m.rosterEdit){
        if(!roster || !wireState){socket.close();return;}
        rosterText=JokerWire.applyRosterEdit(rosterText ?? JSON.stringify(roster),m.rosterEdit);
        try {roster=rosterText && JSON.parse(rosterText);} catch {roster=null;}
        if(!Array.isArray(roster))socket.close();
        return;
      }
      if(m.battleUpdate){
        wireState=JokerWire.readUpdate(m.battleUpdate,wireState);
        if(!wireState || !roster){socket.close();return;}
        m.battle=JokerWire.expand(wireState.frame,roster);
      }
      if(m.battleFrame)m.battle=JokerWire.expand(m.battleFrame,roster);
      if(m.etherMap || m.etherLayout){
        etherMap = m.etherMap || JokerWire.unpackEtherMap(m.etherLayout);
        for (let i = 0; i < etherMap.length; i++) etherMap[i].id = "joker-natural-" + i;
        previousMask=null;
        foodRenderer.sync([]);
        return;
      }
      if(m.effectIcons){effectArt.setCatalog(m.effectIcons,{preload:false});return;}
      if(m.hud){hud=m.hud;if(battle)slots.fight(hud,lastNow,battle.players.find(p=>p.id===state.id)?.respawnAt>lastNow);return;}
      if(m.error){if(!finished)warnInArena(m.error);return;}
      if(m.battle){if(!battle){workshop?.battle();seenCast=0;target=null;combatStyle(true);music(m.battle.forming ? "waiting" : "silent");$("lobby").hidden=true;$("arena").hidden=false;}
        const prior=battle?.players.find(p=>p.id===state.id),mine=m.battle.players.find(p=>p.id===state.id);
        if(prior&&mine){
          if(prior.life!==mine.life)effectsAudio.play("defeat");
          else if(mine.parts.length<prior.parts.length&&mine.mass>=prior.mass-1)effectsAudio.play("merge");
        }
        battle=m.battle;
        for(const player of battle.players)for(const cell of player.parts)cell.radius??=16+2.5*Math.sqrt(cell.mass);
        syncProjectiles(battle,performance.now());
        motion.accept(battle,m.now,performance.now());
        if (battle.etherMask !== previousMask) {
          previousMask=battle.etherMask;
          const mask=atob(previousMask||"");
          foodRenderer.sync(etherMap.filter((_,i)=>(mask.charCodeAt(i>>3)&(1<<(i%8)))!==0));
        }
        updateHud(battle,mine,m.now);browserSample?.state();if(!animation)animation=requestAnimationFrame(frame);}};
    socket.onclose=()=>{
      if(ws!==socket)return;
      ws=null;chat.disconnect();
      if(finished){
        retryAt=0;
        if(state?.room && state.room!==connectedRoom)connect();
        else if(state?.room===connectedRoom)refresh();
        return;
      }
      retryAt=Date.now()+500;
      refresh();
    };
  }
  let warningTimer;
  function warnInArena(text) {
    clearTimeout(warningTimer);
    const node=$("arenaWarning");
    node.textContent=text;
    node.hidden=false;
    warningTimer=setTimeout(()=>{node.hidden=true;node.textContent="";},3000);
  }
  function exitArena(){$("bossDirection").hidden=true;clearTimeout(warningTimer);$("arenaWarning").hidden=true;combatStyle(false);stopSteering();emotes.clear();chat.disconnect();chat.expand(false);cancelAnimationFrame(animation);animation=0;motion.reset();foodRenderer.sync([]);projectileRenderer.clear();lastPointer=null;feeding=false;setSettings(false);battle=null;target=null;hud=[];$("arena").hidden=true;$("omen").hidden=true;$("lobby").hidden=false;music("lobby");}
  $("leave").onclick=()=>message("Покинуть бой?","Если выйти до конца боя, ты потеряешь награду за бой.",
    [["Остаться",null],["Выйти",async()=>{if(await command("leave"))exitArena()}]],undefined,"leave");
  const canvas=$("field"),ctx=canvas.getContext("2d"),art={},portraits=new KillexArenaPortraits.Portraits(KillexIdentity);
  const terrain=winter?"winter-snow":"joker-wheat";
  let ground;
  const winterPortraits = {};
  function fitWinterPortrait(image, wounded) {
    const tile = document.createElement("canvas");
    const size = Math.max(image.naturalWidth, image.naturalHeight);
    tile.width = tile.height = size;
    const paint = tile.getContext("2d");
    paint.beginPath();
    paint.arc(size/2,size/2,size/2,0,Math.PI*2);
    paint.clip();
    const light = paint.createRadialGradient(size*.42, size*.33, 0, size*.5, size*.52, size*.60);
    light.addColorStop(0, "#e3eef1");
    light.addColorStop(.67, "#a5b8c6");
    light.addColorStop(1, "#65788b");
    paint.fillStyle = light;
    paint.fillRect(0, 0, size, size);
    const height = size * (wounded ? 1.00 : 1.02);
    const width = height * image.naturalWidth / image.naturalHeight;
    const center = size * (wounded ? .48 : .465);
    paint.drawImage(image, center - width/2, size * .09, width, height);
    return tile;
  }
  function prepareArenaArt() {
    if (ground) return;
    ground = new KillexArenaBackgrounds.Renderer([terrain]);
    ground.select(terrain);
    const images = {joker:winter?KillexWinterBustle.asset("boss-ready"):"assets/characters/joker/arena.webp",wounded:winter?KillexWinterBustle.asset("boss-weakened"):"assets/characters/joker/arena-wounded.webp",ruby:tokenArt,elixir:"assets/boosters/alchemy_strength/icon.webp",
      shell:"assets/events/ether-alchemy/v1/ingredient-shell.svg"};
    for (const [key, path] of Object.entries(images)) {
      const image=new Image();
      if (winter && (key === "joker" || key === "wounded")) {
        image.onload = () => { winterPortraits[key] = fitWinterPortrait(image, key === "wounded"); };
      }
      image.src=path;art[key]=image;
    }
  }
  const stamp=(id,x,y,r)=>{const a=art[id];if(a?.complete&&a.naturalWidth)ctx.drawImage(a,x-r,y-r,2*r,2*r);};
  function drawPickup(point,icon,visible){
    if(point.x+30<visible.left || point.x-30>visible.right ||
       point.y+30<visible.top || point.y-30>visible.bottom)return;
    orb(point.x,point.y,29,"#86536d66");stamp(icon,point.x,point.y,22);stamp("shell",point.x,point.y,30);
  }
  const gauge = $("power"), marks = [...gauge.querySelectorAll(".elixir-scale > span")];
  function showElixirs(stacks, limit = 5) {
    const count = Math.min(stacks,limit);
    if (gauge.dataset.count === String(count) && gauge.getAttribute("aria-valuemax") === String(limit)) return;
    gauge.setAttribute("aria-valuemax",limit);
    gauge.style.setProperty("--elixir-limit",limit);
    marks[5].hidden = limit < 6;
    const multiplier = Math.max(1, count);
    gauge.dataset.count = String(count);
    gauge.setAttribute("aria-valuenow", count);
    gauge.setAttribute("aria-valuetext", count + " из " + limit + ". Урон следующей атаки ×" + multiplier);
    gauge.style.setProperty("--elixir-fill", (100 * count / limit) + "%");
    $("elixirDamage").textContent = "Урон ×" + multiplier;
    marks.forEach((mark, i) => mark.classList.toggle("current", i + 1 === count));
  }
  const titleImages = new Map();
  function titleImage(id) {
    const src = window.KillexProgressionArt.rank(id, 128);
    if (!src) return null;
    if (!titleImages.has(src)) {
      const img = new Image();
      img.src = src;
      titleImages.set(src, img);
    }
    return titleImages.get(src);
  }
  const bodyArt=new KillexBodyArt.Renderer(),effectArt=new KillexEffects.Renderer();
  const projectileRenderer=new KillexProjectiles.Renderer();
  const knownIcons=new Set();
  function syncProjectiles(b,time){
    const rocket="assets/boosters/rocket/icon.png",shots=b.shots;
    for(const s of shots){
      if(!s.icon||knownIcons.has(s.boosterId))continue;
      knownIcons.add(s.boosterId);
      const item={id:s.boosterId,target:"direction",icon:s.icon};
      projectileRenderer.setCatalog(s.boosterId==="warheads" ? [{id:"rocket",target:"direction",icon:rocket},item] : [item]);
    }
    projectileRenderer.sync(shots,time);
  }
  let fieldBounds;
  function invalidateBounds(){fieldBounds=null;}
  function bounds(){
    if(!fieldBounds || !fieldBounds.width || !fieldBounds.height) fieldBounds=canvas.getBoundingClientRect();
    return fieldBounds;
  }
  new ResizeObserver(invalidateBounds).observe(canvas);
  window.addEventListener("resize",invalidateBounds);
  window.addEventListener("scroll",invalidateBounds,true);
  const directionMarker=$("bossDirection");
  function pointToBoss(b,w,h) {
    const small=w<700 || h<500;
    const point=!b.forming && !b.end && JokerMotion.bossDirection(b.bossParts,worldTransform,w,h,{
      side:small?38:48,top:small?95:100,bottom:small?98:108
    });
    if(directionMarker.hidden!==!point)directionMarker.hidden=!point;
    if(!point)return;
    directionMarker.style.transform="translate("+Math.round(point.x)+"px,"+Math.round(point.y)+"px) translate(-50%,-50%)";
    directionMarker.style.setProperty("--heading",point.angle+"rad");
    const sector=(Math.round(point.angle/(Math.PI/4))+8)%8;
    if(directionMarker.dataset.sector!==String(sector)) {
      directionMarker.dataset.sector=String(sector);
      directionMarker.setAttribute("aria-label",bossName+" "+["справа","справа внизу","внизу","слева внизу","слева","слева вверху","вверху","справа вверху"][sector]);
    }
  }
  const shields=new KillexShields.Renderer();
  const foodRenderer=new KillexArenaArt.FoodRenderer();
  function orb(x,y,r,color){ctx.fillStyle=color;ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);ctx.fill();}
  function frame(t){
    animation=0;if(!battle)return;
    browserSample?.raf(t);
    if(!document.hidden){
      if(lastPaint && t-lastPaint>500)motion.camera=null;
      slots.animate(motion.now+t-motion.time);
      motion.sample(t);draw(motion.now+Math.min(200,t-motion.time),Math.min(.06,(t-lastPaint)/1000),t);
      if(stickVector&&!modalOpen()&&t-lastInput>=80)steer();
      else if(lastPointer&&!modalOpen()&&t-lastInput>=80){aim(lastPointer);send();}
      if(feeding&&!modalOpen()&&t-lastFeed>=(battle.feedCooldownMs??200))feed();
      lastPaint=t;
    }
    animation=requestAnimationFrame(frame);
  }
  function draw(now,dt,frameTime){
    bodyArt.bodies.beginFrame();
    const {width:w,height:h}=bounds();
    if(!w||!h)return;
    const b=battle, actors=motion.presentation || b, dpr=Math.min(2,devicePixelRatio||1);
    if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);}
    const me=actors.players.find(p=>p.id===state.id);if(!me)return;
    const camera=motion.view(me,w,h,b,dt),scale=camera.scale;
    const x=w/2-camera.x*scale,y=h/2-camera.y*scale;worldTransform={x,y,scale};
    // Switch tracks on the same presentation frame that first shows the boss.
    const mode = b.end || actors.end ? "silent" : actors.forming ? "waiting"
      : actors.bossParts.length ? "battle" : "silent";
    if (mode !== musicMode) music(mode);
    pointToBoss(actors,w,h);
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);ctx.translate(x,y);ctx.scale(scale,scale);
    const visible={left:-x/scale,top:-y/scale,right:(w-x)/scale,bottom:(h-y)/scale,scale,spriteDensity:scale*dpr};
    ground.draw(ctx,b,visible);
    for(const f of b.food){
      if((f.x+12)*scale+x<0||(f.x-12)*scale+x>w||(f.y+12)*scale+y<0||(f.y-12)*scale+y>h)continue;
      if(!foodRenderer.draw(ctx,f,scale*dpr))orb(f.x,f.y,f.radius||6,"#f2bf54");
    }
    foodRenderer.drawVisible(ctx,visible);
    for(const e of b.elixirs)drawPickup(e,"elixir",visible);
    if(b.ruby)drawPickup(b.ruby,"ruby",visible);
    const portrait=b.hp<50000&&art.wounded.naturalWidth?"wounded":"joker";
    if(emotes.active.size)emotes.prune(frameTime);
    const layers=actors.drawLayers ||= actors.players.filter(p=>!(p.respawnAt>now)).flatMap(player=>player.parts.map(cell=>({player,cell,r:cell.radius})));
    if(!actors.layersSorted){
      if(!actors.forming)for(const boss of actors.bossParts)layers.push({boss,r:boss.r});
      layers.sort((a,b)=>a.r-b.r);actors.layersSorted=true;
    }
    for(const layer of layers){
      const body = layer.boss || layer.cell, margin = (layer.cell?.radius ?? layer.r) + 80/scale;
      if (body.x+margin < -x/scale || body.x-margin > (w-x)/scale ||
          body.y+margin < -y/scale || body.y-margin > (h-y)/scale) continue;
      if(layer.boss){
        const part=layer.boss;
        const fitted = winterPortraits[portrait];
        if(fitted)ctx.drawImage(fitted,part.x-part.r,part.y-part.r,2*part.r,2*part.r);
        else {
          orb(part.x,part.y,part.r,winter ? "#9caebb" : "#6a293b");
          ctx.save();ctx.clip();ctx.imageSmoothingQuality="high";
          stamp(portrait,part.x,part.y,part.r);
          ctx.restore();
        }
        if(b.bossShield)shields.draw(ctx,{effects:[{id:b.bossShield,remainingMs:1}]},{x:part.x,y:part.y,radius:part.r});
        if(b.bossControls?.length){
          ctx.save();ctx.setTransform(dpr,0,0,dpr,0,0);
          effectArt.draw(ctx,b.bossControls,{x:x+part.x*scale,y:y+part.y*scale+part.r*scale*.4,radius:part.r,scale,density:dpr});
          ctx.restore();
        }
        continue;
      }
      const p=layer.player,c=layer.cell,radius=c.radius;
      const skin=portraits.get(p.skinId,radius*2*scale*dpr);
      bodyArt.body(ctx,{x:c.x,y:c.y,radius,scale,density:dpr,skin,skinId:p.skinId,
        color:p.id===me.id?"#a9c7d0":p.bot?"#736281":"#b788a7",drawSkin:KillexIdentity.drawSkin});
      if(p.shield){
        const body={x:c.x,y:c.y,radius};
        if(p.shield==="sphere")KillexShields.drawSphere(ctx,body);
        else shields.draw(ctx,{effects:[{id:p.shield,remainingMs:1}]},body);
      }
      const labelX=x+c.x*scale,labelY=bodyArt.labelY(y+c.y*scale,radius,scale);
      ctx.save();ctx.setTransform(dpr,0,0,dpr,0,0);ctx.textAlign="center";ctx.textBaseline="middle";
      const nameSize=bodyArt.name(ctx,p,c,labelX,labelY,scale,w,dpr,titleImage);
      const ids=p.effects || [];
      if(ids.length)effectArt.draw(ctx,ids,{x:labelX,y:labelY+nameSize*.5+4,radius,scale,density:dpr});
      if(p.id===me.id && prefs.showMass!==false){
        bodyArt.mass(ctx,num(c.mass),c,labelX,labelY,scale,dpr,nameSize,KillexEffects.layout(ids.length,radius,scale).height);
      }
      ctx.restore();
      if(emotes.active.size)emotes.draw(ctx,p,c,scale,frameTime,visible);
    }

    for(const r of b.ropes){ctx.strokeStyle="#d6ac70";ctx.lineWidth=4;ctx.beginPath();ctx.moveTo(r.x,r.y);ctx.lineTo(r.tx,r.ty);ctx.stroke();}
    if(b.rays && !b.rays.armed){
      const l=b.rays, count=l.count ?? 8;
      ctx.save();ctx.beginPath();ctx.setLineDash([12,10]);ctx.strokeStyle="#ffb4a5";ctx.lineWidth=2;
      for(let i=0;i<count;i++){
        const a=l.angle+i*2*Math.PI/count, dx=Math.cos(a),dy=Math.sin(a),x=l.x+l.r*dx,y=l.y+l.r*dy;
        ctx.moveTo(x,y);ctx.lineTo(x+dx*l.reach,y+dy*l.reach);
      }
      ctx.stroke();ctx.restore();
    }
    projectileRenderer.draw(ctx,{shots:projectileRenderer.motion.values(performance.now()),now:performance.now(),scale,left:-x/scale,top:-y/scale,right:(w-x)/scale,bottom:(h-y)/scale,reducedMotion:reduced()});
  }
  function hudText(id,value){
    const node=$(id);
    if(node.textContent!==value)node.textContent=value;
  }
  function hudHidden(id,hidden){
    const node=$(id);
    if(node.hidden!==hidden)node.hidden=hidden;
  }
  function updateHud(b,me,now){
    if(!me)return;
    const split=$("split"),disabled=me.respawnAt>now || me.parts.length>=8 || !me.parts.some(c=>c.mass>=(b.minSplitMass??4)) || me.effects.includes("web");
    if(split.disabled!==disabled)split.disabled=disabled;
    hudText("healthLabel",b.forming?"До начала боя":bossName);
    const maxHp=b.maxHp ?? 480000;
    hudText("hp",b.forming?clock(Math.max(0,Math.ceil((b.deadline-now)/1000))):num(b.hp)+" / "+num(maxHp));
    const countdownHidden=!!b.forming || !b.fightEndsAt;
    hudHidden("fightCountdown",countdownHidden);
    if (!countdownHidden) hudText("fightCountdown","До конца боя "+clock(Math.max(0,Math.ceil((b.fightEndsAt-now)/1000))));
    hudHidden("bossBar",!!b.forming);
    if($("bossBar").max!==maxHp)$("bossBar").max=maxHp;
    if($("bossBar").value!==b.hp)$("bossBar").value=b.hp;
    showElixirs(me.stacks,me.stackLimit);
    hudText("effects",me.respawnAt>now?"Возвращение через "+Math.ceil((me.respawnAt-now)/1000)+" с.":me.effects.map(id=>{
      const name=negative[id] || state.loadout.items.find(i=>i.id===id)?.name;
      const until=me.negativeUntil?.[id];
      return name && until>now ? name+" "+Math.ceil((until-now)/1000)+" с" : name;
    }).filter(Boolean).join(", "));
    const gems=$("fieldGems"), count=String(me.fieldGems||0);
    if(gems.dataset.count!==count){
      const icon=new Image();icon.src=tokenArt;icon.alt=winter?"Снежные жетоны":"Камни";
      gems.replaceChildren(icon," "+count+"/3");gems.dataset.count=count;
    }
    hudHidden("omen",!(b.castNumber>0 && now<b.castAt-30000+3300));
    if(seenCast!==b.castNumber)seenCast=b.castNumber;
    updateDamageRanking(b.players);
    KillexEmoteHotkeys.update(me.account);
    lastNow=now;slots.fight(hud,now,me.respawnAt>now);
  }
  function send(key){if(!ws||ws.readyState!==1||!battle)return;const p=target||battle.boss;
    const msg={x:p.x,y:p.y};
    if(key){
      const slot=hud.find(s=>s.key===key),me=battle.players.find(v=>v.id===state.id);
      if(!me||me.respawnAt>lastNow||!slot?.count||slot.unlocked===false||slot.readyAt>lastNow)return;
      Object.assign(msg,{key,item:slot.id,requestId:window.KillexRequestIds.create(),room:battle.id,life:me.life});
      if(key==="T"){msg.sequence=Math.max(turboSeq+1,(slot.sequence||0)+1);turboSeq=msg.sequence;msg.active=!slot.active;}
    }
    ws.send(JSON.stringify(msg));lastInput=performance.now();}
  let splitSeq=0;
  function split(){
    if(!battle || !ws || ws.readyState!==1 || $("split").disabled || $("notice").open)return;
    const me=battle.players.find(p=>p.id===state.id);if(!me)return;
    const point=target||battle.boss;splitSeq=Math.max(splitSeq,me.splitSequence ?? 0)+1;
    ws.send(JSON.stringify({key:"Space",x:point.x,y:point.y,life:me.life,sequence:splitSeq,room:battle.id}));
  }
  const splitButton=$("split");
  splitButton.onpointerdown=e=>{
    if(e.button!==0)return;
    e.preventDefault();
    split();
  };
  splitButton.onclick=e=>{if(e.detail===0)split();};
  splitButton.onkeydown=e=>{if(e.code==="Space" || e.key==="Enter")e.stopPropagation();};
  let lastFeed=-Infinity;
  function feed(){
    if(!battle || ws?.readyState!==1 || modalOpen())return;
    const p=battle.players.find(p=>p.id===state.id);if(!p||p.respawnAt>lastNow)return;
    const point=target||battle.boss;feedSeq=Math.max(feedSeq,p.feedSequence||0)+1;lastFeed=performance.now();
    ws.send(JSON.stringify({key:"W",room:battle.id,life:p.life,sequence:feedSeq,x:point.x,y:point.y}));
  }
  $("feed").onpointerdown=e=>{e.currentTarget.setPointerCapture(e.pointerId);feeding=true;feed();};
  $("feed").onlostpointercapture=()=>{feeding=false;};
  window.addEventListener("keyup",e=>{if(e.code==="KeyW")feeding=false;});
  window.addEventListener("blur",()=>{feeding=false;stopSteering();});
  const joystick=$("joystick"),thumb=$("stick");
  let stickId=null,stickVector=null;
  function stopSteering(){
    const id=stickId;stickId=null;stickVector=null;lastPointer=null;
    thumb.style.transform="";
    if(id!==null&&joystick.hasPointerCapture(id))joystick.releasePointerCapture(id);
    const me=battle?.players.find(p=>p.id===state.id);
    if(me&&ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:"stop",room:battle.id,life:me.life}));
  }
  function steer(){
    const me=battle?.players.find(p=>p.id===state.id);
    if(!me||!stickVector||ws?.readyState!==WebSocket.OPEN)return;
    if(Math.hypot(stickVector.x,stickVector.y)<0.1){
      ws.send(JSON.stringify({type:"stop",room:battle.id,life:me.life}));
    }else{
      target={x:Math.min(battle.width,Math.max(0,me.x+stickVector.x*220)),y:Math.min(battle.height,Math.max(0,me.y+stickVector.y*220))};
      ws.send(JSON.stringify({...target,keepDirection:true,room:battle.id,life:me.life}));
    }
    lastInput=performance.now();
  }
  joystick.onpointerdown=e=>{
    if(!battle||modalOpen()||stickId!==null)return;
    e.preventDefault();stickId=e.pointerId;lastPointer=null;joystick.setPointerCapture(stickId);
    stickVector=KillexTouchControls.readStick(joystick,thumb,e);steer();
  };
  joystick.onpointermove=e=>{if(e.pointerId===stickId)stickVector=KillexTouchControls.readStick(joystick,thumb,e);};
  for(const name of ["pointerup","pointercancel","lostpointercapture"])
    joystick.addEventListener(name,e=>{if(e.pointerId===stickId)stopSteering();});
  document.addEventListener("visibilitychange",()=>{if(document.hidden)stopSteering();});
  function aim(e){if(!worldTransform)return;const rect=bounds();const me=battle?.players.find(p=>p.id===state.id);if(me&&motion.camera)target=KillexArenaView.movementTarget(me,{x:e.clientX-rect.left,y:e.clientY-rect.top},motion.camera,rect.width,rect.height,battle);}
  canvas.onpointermove=e=>{lastPointer={clientX:e.clientX,clientY:e.clientY};aim(e);if(performance.now()-lastInput>100)send();};
  canvas.onpointerdown=e=>{lastPointer={clientX:e.clientX,clientY:e.clientY};aim(e);send();};
  KillexControls.setArenaSplit(split);
  window.addEventListener("keydown",e=>{if(!battle||modalOpen()||e.repeat||e.ctrlKey||e.metaKey||e.altKey)return;
    if(chat.root.contains(e.target)||e.target.closest?.("input,textarea,select,[contenteditable=true]"))return;
    const emote=KillexEmotes.key(e);if(emote){e.preventDefault();sendEmote(emote);return;}
    if(e.code==="Enter"||e.code==="NumpadEnter"){
      if(e.target.closest?.('button,a[href],summary,[role="button"],[role="tab"],[role="switch"]'))return;
      e.preventDefault();chat.expand(true);chat.panel.input.focus();return;
    }
    if(e.code==="KeyW"){e.preventDefault();feeding=true;feed();return;}
    const s=hud.find(v=>"Key"+v.key===e.code);if(s){e.preventDefault();send(s.key);}});
  async function start(){
    try{
      state=firstState || await api();
      firstState=null;
      render();
      const duo=!winter && document.querySelector(".portraits .duo");
      if(duo)await Promise.race([duo.decode().catch(()=>{}),sleep(1800)]);
    }catch(e){JokerTransition.failed(start,e.message);return;}
    JokerTransition.close();
    const chestId=new URLSearchParams(location.search).get("chest");
    if(!winter && chestId)openChest("openChest",{chestId});
    setInterval(()=>{if(!document.hidden && (!battle||!ws||ws.readyState!==1))return refresh();},1800);
  }
  start();
})();
