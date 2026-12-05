"use strict";
(() => {
  const el=(tag,cls,text)=>{const n=document.createElement(tag);n.className=cls||'';if(text!==undefined)n.textContent=text;return n;};
  const fmt=n=>Number(n).toLocaleString('ru-RU');
  const date=at=>new Date(at).toLocaleString('ru-RU');
  let profile, box;
  const acknowledged=new Set();
  function winterDialog(notice,accept,close,status) {
    const dialog = el('dialog','chest-modal winter-settlement-notice');
    dialog.id = 'winterSettlementNotice';
    const title = el('h2','', 'Торт ×' + fmt(notice.cakes));
    title.id = 'winterSettlementTitle';
    dialog.setAttribute('aria-labelledby','winterSettlementEvent ' + title.id);
    const heading = el('header','chest-reward-heading');
    const art = el('img','chest-reward-art');
    art.src = window.KillexArtRevision.url('assets/boosters/cake/icons/128.webp');
    art.alt = '';
    const copy = el('div');
    const event = el('p','chest-rank','Итоги «Новогодней суеты»');
    event.id = 'winterSettlementEvent';
    copy.append(event,title);
    heading.append(art,copy);
    const rows = el('dl','winter-settlement-counts');
    for (const [label,amount,rate] of [
      ['Оставшиеся игрушки',notice.toys,1],
      ['Неоткрытые подарки',notice.presents,10]
    ]) {
      const row = el('div');
      row.append(el('dt','',label),el('dd','',fmt(amount) + ' × ' + rate + ' = ' + fmt(amount * rate)));
      rows.append(row);
    }
    const footer = el('footer','chest-reward-footer');
    accept.className = 'chest-claim';
    close.className = 'chest-modal-close';
    status.className = 'winter-settlement-error';
    footer.append(accept,status);
    dialog.dataset.winterNotice = notice.id;
    dialog.append(close,heading,rows,footer);
    return dialog;
  }
  function show(){
    if(box || !profile || document.hidden || document.body.dataset.screen!=='lobby' || window.KillexBoot?.active || window.JokerTransition?.active || window.KillexMaintenance?.blocked || document.querySelector('dialog[open],dialog[data-required="true"]'))return;
    const adjustment=profile.administrativeNotices?.find(n=>!acknowledged.has(n.id));
    const gift = !adjustment && profile.gameGiftNotices?.find(n=>!acknowledged.has(n.id));
    const winter = !adjustment && !gift && profile.winterSettlementNotices?.find(n=>n.cakes>0 && !acknowledged.has(n.id));
    const n = adjustment || gift || winter;
    if (!n) return;
    const ownerId = profile.id;
    const close = el('button','personal-close','×');
    const accept = el('button','sf-button sf-primary',winter?'Хорошо':gift?'Спасибо!':'Понятно');
    const status = el('p','social-status');
    close.type = accept.type = 'button';
    close.setAttribute('aria-label','Закрыть');
    status.setAttribute('role','status');
    let dialog;
    if (winter) dialog = winterDialog(n,accept,close,status);
    else {
      dialog = el('dialog','social-dialog admin-adjustment-dialog');
      const header=el('header','personal-heading'),title=el('h2','',gift?(n.title||'Подарок от игры'):'Изменение профиля'),body=el('div','social-content');
      title.id='admin-adjustment-title';dialog.setAttribute('aria-labelledby',title.id);
      header.append(title,close);
      if(gift){
        body.append(el('p','admin-adjustment-reason',n.message));
        const list=el('ul','game-gift-rewards');
        for(const reward of n.rewards){const row=el('li','');if(reward.icon){const icon=el('img','');icon.src=reward.icon;icon.alt='';icon.width=icon.height=48;row.append(icon);}row.append(el('span','',reward.name+' × '+fmt(reward.amount)));list.append(row);}
        body.append(list,accept);
      }else{
        const change=n.action==='account' ? n.days ? n.item+': добавлено '+fmt(n.days)+' дн.' : n.item+': статус отключён' : n.item+': '+(n.amount>0?'добавлено ':'списано ')+fmt(Math.abs(n.amount));
        body.append(el('h3','',change),el('p','', 'Модератор: '+n.actorName),el('p','admin-adjustment-reason','Причина: '+n.reason));
        body.append(el('p','',n.action==='account' ? (n.after ? 'Действует до: '+date(n.after) : 'Прежний срок: '+(n.before?date(n.before):'-')) : 'Было: '+fmt(n.before)+' → Стало: '+fmt(n.after)),accept);
      }
      dialog.append(header,body,status);
    }
    document.body.append(dialog);box=dialog;
    const requestId=window.KillexRequestIds.create();let busy=false;
    async function read(){
      if(busy)return;busy=true;accept.disabled=close.disabled=true;status.textContent='';
      try{
        const url = winter ? '/api/profile/winter-settlement/read' : gift ? '/api/profile/game-gifts/read' : '/api/profile/admin-notices/read';
        const payload = winter ? {runId:n.runId,noticeId:n.id,requestId} : {id:n.id,requestId};
        const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)});
        if (winter && response.status===409 && profile.id===ownerId) {
          const fresh = await fetch('/api/profile',{cache:'no-store',signal:AbortSignal.timeout(10000)});
          if (!fresh.ok) throw Error();
          const latest = (await fresh.json()).profile;
          if (profile.id!==ownerId) return;
          document.dispatchEvent(new CustomEvent('killex:profile',{detail:latest}));
          if (!latest.winterSettlementNotices?.some(row=>row.id===n.id)) return;
        }
        const result=await response.json();if(!response.ok)throw Error(result.error||'Не удалось подтвердить прочтение.');
        if(profile.id===ownerId){acknowledged.add(n.id);document.dispatchEvent(new CustomEvent('killex:profile',{detail:result.profile}));}
        dialog.close();
      }catch(e){status.textContent=winter?'Не удалось сохранить подтверждение. Нажми ещё раз.':e.message+' Повтори ещё раз.';}finally{busy=false;accept.disabled=close.disabled=false;}
    }
    close.onclick=accept.onclick=read;dialog.addEventListener('cancel',e=>{e.preventDefault();read();});
    dialog.addEventListener('close',()=>{dialog.remove();box=null;queueMicrotask(show);},{once:true});window.KillexWindows.open(dialog);
  }
  document.addEventListener('killex:profile',e=>{
    const next=e.detail;if(!next?.id)return;
    if(profile?.id!==next.id){acknowledged.clear();box?.close();}
    if(profile?.id===next.id && next.revision<profile.revision)return;
    profile=next;
    const winterId=box?.dataset.winterNotice;
    if (winterId && Array.isArray(next.winterSettlementNotices) && !next.winterSettlementNotices.some(n=>n.id===winterId)) box.close();
    show();
  });
  document.addEventListener('close',()=>queueMicrotask(show),true);
  document.addEventListener('killex:event-view',show);
  document.addEventListener('visibilitychange',show);document.addEventListener('killex:boot-ready',show);
  new MutationObserver(show).observe(document.getElementById('lobby'),{attributes:true,attributeFilter:['hidden']});
})();
