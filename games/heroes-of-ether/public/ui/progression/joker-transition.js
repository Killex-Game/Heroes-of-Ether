"use strict";
(()=>{
  let screen;
  function show(){
    if(!screen){
      screen=document.createElement("dialog");
      screen.className="joker-transition";
      screen.setAttribute("aria-label","Переход в лобби события");
      screen.innerHTML='<div class="joker-loading-center"><div class="joker-loading-cards" aria-hidden="true"><i></i><i></i><i></i></div><h2>Джокер и Фокусник</h2><p role="status">Открываем лобби события…</p><div class="joker-loading-actions" hidden><a href="./">В лобби</a><button type="button">Попробовать снова</button></div></div>';
      screen.addEventListener("cancel",e=>e.preventDefault());
      document.body.append(screen);
    }
    if(!screen.open)screen.showModal();
    return screen;
  }
  function close(){if(screen?.open)screen.close();}
  function enter(){
    if(screen?.open)return;
    show();
    const go=()=>location.assign("joker.html");
    if(document.hidden)go();else requestAnimationFrame(()=>requestAnimationFrame(go));
  }
  function failed(retry){
    const dialog=show(),buttons=dialog.querySelector(".joker-loading-actions"),message=dialog.querySelector("p");
    message.textContent="Не удалось загрузить лобби события.";
    buttons.hidden=false;
    buttons.querySelector("button").onclick=()=>{
      buttons.hidden=true;message.textContent="Открываем лобби события…";retry();
    };
  }
  window.addEventListener("pageshow",e=>{if(e.persisted && !document.body.hasAttribute("data-joker-entry"))close();});
  window.JokerTransition={enter,show,close,failed};
  if(document.body.hasAttribute("data-joker-entry"))show();
})();
