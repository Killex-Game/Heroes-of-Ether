"use strict";
(() => {
  const greeting = "О, друг, ты очнулся, ты держишь путь в мир Эфира, я твой проводник, давай определимся с тем как будут звать нашего будущего героя!";
  const node = (tag,cls,text) => {const el=document.createElement(tag);el.className=cls;if(text)el.textContent=text;return el;};
  let stop = () => {};
  function decorate(dialog) {
    const scene=node("div","welcome-cosmos"), stars=node("canvas","welcome-stars");
    stars.setAttribute("aria-hidden","true");scene.append(stars);
    const meeting=node("div","welcome-meeting"), spirit=node("img","welcome-effi"),bubble=node("div","welcome-speech");
    spirit.src="/assets/guide/effi-v1.webp";spirit.alt="";spirit.draggable=false;
    const name=node("strong","","Эффи"), speech=node("p",""), accessible=node("span","welcome-reader",greeting);
    speech.setAttribute("aria-hidden","true");bubble.append(name,speech,accessible);meeting.append(spirit,bubble);
    dialog.prepend(scene,meeting);
    const field=dialog.querySelector("#profileNickname"), label=dialog.querySelector("label"), save=dialog.querySelector('[type="submit"]'), heading=dialog.querySelector("h2");
    const oldLabel=label.textContent,oldTitle=heading.textContent,oldSave=save.textContent;
    label.textContent="Имя героя";heading.textContent="Как тебя зовут?";save.textContent="Войти в мир Эфира";
    field.value="";field.placeholder="Введи свой ник";field.focus({preventScroll:true});
    const reduced=matchMedia("(prefers-reduced-motion: reduce)").matches;
    let timer=0;const begin=performance.now();
    function type(){const n=reduced?greeting.length:Math.floor((performance.now()-begin)/34);speech.textContent=greeting.slice(0,n);if(n<greeting.length)timer=requestAnimationFrame(type);}
    type();const endStars=window.drawWelcomeStars(stars,reduced);
    stop=()=>{cancelAnimationFrame(timer);endStars();scene.remove();meeting.remove();label.textContent=oldLabel;heading.textContent=oldTitle;save.textContent=oldSave;field.removeAttribute("placeholder");delete dialog.dataset.cosmos;stop=()=>{};};
  }
  function watch(dialog){
    const sync=()=>{if(dialog.open && dialog.dataset.required==="true"){if(!dialog.dataset.cosmos){dialog.dataset.cosmos="true";decorate(dialog);}}else if(dialog.dataset.cosmos)stop();};
    new MutationObserver(sync).observe(dialog,{attributes:true,attributeFilter:["open","data-required"]});sync();
  }
  const existing=document.getElementById("personalDialog");if(existing)return watch(existing);
  const observer=new MutationObserver(()=>{const dialog=document.getElementById("personalDialog");if(dialog){observer.disconnect();watch(dialog);}});
  observer.observe(document.body,{childList:true});
})();
