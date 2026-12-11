"use strict";
(() => {
  const node=(tag,cls,text)=>{const n=document.createElement(tag);n.className=cls||'';if(text)n.textContent=text;return n;};
  const trigger=document.getElementById('writeFeedback'),dialog=node('dialog','social-dialog player-feedback-dialog');
  dialog.id='playerFeedbackDialog';dialog.setAttribute('aria-labelledby','playerFeedbackTitle');
  const header=node('header','personal-heading'),title=node('h2','','Написать отзыв'),close=node('button','personal-close','×');
  title.id='playerFeedbackTitle';close.type='button';close.setAttribute('aria-label','Закрыть отзыв');close.onclick=()=>dialog.close();header.append(title,close);
  const form=node('form','player-feedback-form'),label=node('label','','Твой отзыв'),text=node('textarea'),count=node('span','feedback-count','0 / 1000'),message=node('p','feedback-message'),send=node('button','sf-button sf-primary','Отправить');
  // Native maxlength counts UTF-16 units; the visible/server limit counts Unicode characters.
  const LIMIT=1000;
  text.id='playerFeedbackText';text.rows=8;text.maxLength=LIMIT*2;text.required=true;text.placeholder='Расскажи, что произошло, или поделись предложением';
  label.htmlFor=text.id;count.id='playerFeedbackCount';text.setAttribute('aria-describedby',count.id);message.setAttribute('role','status');send.type='submit';
  const kindLabel=node('label','','Вид обращения'),kind=node('select');
  for(const [value,title] of [['feedback','Отзыв или предложение'],['content','Жалоба на контент']]){
    const option=node('option','',title);option.value=value;kind.append(option);
  }
  kindLabel.append(kind);
  form.append(kindLabel,label,text,count,message,send);dialog.append(header,form);document.body.append(dialog);
  const giftBox=node('section','gift-report-details');
  giftBox.hidden=true;form.prepend(giftBox);
  let pending=null,busy=false,selectedGift=null;
  const prefix=(value,limit)=>{let end=0,n=0;for(const character of value){if(n++>=limit)break;end+=character.length;}return value.slice(0,end);};
  const enforce=()=>{const value=prefix(text.value,LIMIT);if(value!==text.value){const start=text.selectionStart,end=text.selectionEnd,direction=text.selectionDirection;text.value=value;text.setSelectionRange(Math.min(start,value.length),Math.min(end,value.length),direction);}};
  const refresh=()=>{enforce();const length=Array.from(text.value).length;count.textContent=length+' / '+LIMIT;send.disabled=busy||!text.value.trim();};
  const insertLimited=value=>{
    const start=text.selectionStart,end=text.selectionEnd;
    const available=LIMIT-Array.from(text.value.slice(0,start)).length-Array.from(text.value.slice(end)).length;
    const accepted=prefix(value,Math.max(0,available));
    if(accepted===value)return false;
    text.setRangeText(accepted,start,end,'end');text.dispatchEvent(new Event('input',{bubbles:true}));return true;
  };
  text.addEventListener('beforeinput',event=>{
    if(!event.cancelable||!event.inputType.startsWith('insert'))return;
    if(busy||text.readOnly){event.preventDefault();return;}
    const value=event.data??event.dataTransfer?.getData('text/plain')??(['insertLineBreak','insertParagraph'].includes(event.inputType)?'\n':null);
    if(typeof value==='string'&&insertLimited(value.replace(/\r\n?/g,'\n')))event.preventDefault();
  });
  text.addEventListener('paste',event=>{
    if(busy||text.readOnly){event.preventDefault();return;}
    if(event.clipboardData&&insertLimited(event.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n')))event.preventDefault();
  });
  text.addEventListener('input',()=>{message.textContent='';refresh();});refresh();
  function open(player,info,received){
    if(busy)return;
    const ref=received ? {recipientId:player.id,id:info.id,ordinal:received.reportOrdinal} : null;
    if(JSON.stringify(ref)!==JSON.stringify(selectedGift)){pending=null;text.value='';message.textContent='';}
    selectedGift=ref;kindLabel.hidden=!!ref;
    title.textContent=ref?'Жалоба на подарок':'Написать отзыв';
    label.textContent=ref?'Причина жалобы':'Твой отзыв';
    text.placeholder=ref?'Опиши, какое правило нарушено':'Расскажи, что произошло, или поделись предложением';
    giftBox.replaceChildren();giftBox.hidden=!ref;
    if(ref){
      const img=node('img');img.alt='';img.src=window.KillexArtRevision.url(info.icon);
      const details=node('div');
      details.append(node('strong','',info.name),node('p','',info.description),
        node('p','',received.anonymous?'Отправитель скрыт':'Отправитель: '+received.fromName),
        node('p','','Получатель: '+player.name),node('time','',new Date(received.at).toLocaleString('ru-RU')),
        node('blockquote','',received.message||'Без сообщения'));
      giftBox.append(img,details);
    }
    if (!ref) kind.onchange();
    refresh();window.KillexWindows.open(dialog);if(dialog.open)text.focus();
  }
  kind.onchange=()=>{
    label.textContent=kind.value==='content'?'На какой материал ты жалуешься?':'Твой отзыв';
    text.placeholder=kind.value==='content'?'Укажи, где опубликован материал и какое правило нарушено':'Расскажи, что произошло, или поделись предложением';
  };
  window.KillexGiftReport={open};
  trigger?.addEventListener('click',()=>{document.getElementById('closeSettings')?.click();open();});
  form.addEventListener('submit',async event=>{
    event.preventDefault();refresh();if(busy||send.disabled)return;
    const value=text.value.replace(/\r\n?/g,'\n').trim();
    const content=!!selectedGift||kind.value==='content';
    if(!pending||pending.text!==value||!!(pending.kind||pending.gift)!==content)pending={text:value,...(content&&!selectedGift&&{kind:'content'}),requestId:window.KillexRequestIds.create(),...(selectedGift && {gift:selectedGift})};
    busy=true;kind.disabled=true;refresh();text.readOnly=true;message.textContent='';
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),12000);
    try{
      const response=await fetch('/api/feedback',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(pending),signal:controller.signal});
      const result=await response.json();if(!response.ok)throw Error(result.error||'Не удалось отправить отзыв.');
      pending=null;text.value='';message.textContent=content?'Жалоба № '+result.number+' принята. Проверим материал и при нарушении удалим его в течение 48 часов с момента жалобы.':'Спасибо! Отзыв № '+result.number+' отправлен. Срок обработки - 72 часа.';
    }catch(error){message.textContent=error.name==='AbortError'?'Ответ задержался. Повтори отправку - дубликат не появится.':error.message;}
    finally{clearTimeout(timeout);busy=false;kind.disabled=false;text.readOnly=false;refresh();}
  });
})();
