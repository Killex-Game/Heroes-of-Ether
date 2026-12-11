"use strict";
(() => {
  const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
  const date=at=>new Date(at).toLocaleString('ru-RU');
  class FeedbackPanel {
    constructor({api,selectPlayer}) {
      this.api=api;this.selectPlayer=selectPlayer;this.page=1;this.serial=0;this.active=false;this.deadlineTimer=null;
      const root=document.getElementById('feedbackPanel'),bar=node('div',undefined,'section-title');bar.append(node('h2','Отзывы'));
      this.filter=node('select');this.filter.setAttribute('aria-label','Статус отзывов');
      for(const [value,label] of [['all','Все статусы'],['complaints','Открытые жалобы по сроку'],['new','Новое'],['processed','Обработано']]){const o=node('option',label);o.value=value;this.filter.append(o);}
      const refresh=node('button','Обновить');refresh.type='button';refresh.onclick=()=>this.load();this.filter.onchange=()=>{this.page=1;this.load();};bar.append(this.filter,refresh);
      this.message=node('p');this.message.setAttribute('role','status');this.rows=node('div',undefined,'feedback-list');this.detail=node('section',undefined,'card feedback-detail');this.detail.hidden=true;
      const pager=node('div',undefined,'pager');this.previous=node('button','←');this.next=node('button','→');this.counter=node('span');this.previous.setAttribute('aria-label','Предыдущая страница отзывов');this.next.setAttribute('aria-label','Следующая страница отзывов');
      this.previous.onclick=()=>{this.page--;this.load();};this.next.onclick=()=>{this.page++;this.load();};pager.append(this.previous,this.counter,this.next);root.append(bar,this.message,this.rows,pager,this.detail);
    }
    ready(){this.active=true;}
    lock(){this.active=false;this.serial++;clearTimeout(this.deadlineTimer);this.rows.replaceChildren();this.detail.replaceChildren();this.detail.hidden=true;this.message.textContent='';}
    async load(){
      if(!this.active)return;const serial=++this.serial;this.message.textContent='';
      try{const data=await this.api('feedback?status='+this.filter.value+'&page='+this.page);if(!this.active||serial!==this.serial)return;
        this.page=data.page;clearTimeout(this.deadlineTimer);this.rows.replaceChildren();this.counter.textContent=data.page+' / '+data.pages;this.previous.disabled=data.page<=1;this.next.disabled=data.page>=data.pages;
        if(!data.items.length)this.rows.append(node('p','Отзывов пока нет.','muted'));
        for(const ticket of data.items){const b=node('button',undefined,'feedback-row');b.type='button';b.dataset.status=ticket.status;b.dataset.dueAt=ticket.dueAt;b.dataset.complaint=String(['gift','content'].includes(ticket.kind));
          b.append(node('strong','№ '+ticket.number+' - '+(ticket.kind==='gift'?'Жалоба на подарок, ':ticket.kind==='content'?'Жалоба на контент, ':'')+ticket.playerName),node('span',ticket.status==='new'?'Новое':'Обработано','feedback-status'),node('span','Создано: '+date(ticket.createdAt)),node('span','Обработать до: '+date(ticket.dueAt)));
          b.onclick=()=>this.open(ticket.number);this.rows.append(b);
        }
        const receivedAt=performance.now();
        const update=()=>{if(!this.active)return;const now=data.serverNow+performance.now()-receivedAt;let next=Infinity;
          for(const row of this.rows.querySelectorAll('.feedback-row')){const due=Number(row.dataset.dueAt),overdue=row.dataset.status==='new'&&due<=now;row.dataset.overdue=String(overdue);
            if(row.dataset.complaint==='true' && row.dataset.status==='new' && !overdue && due-now<=24*3600000 && !row.querySelector('.feedback-urgent'))
              row.append(node('span','До окончания срока меньше суток','feedback-urgent'));
            if(overdue)row.querySelector('.feedback-urgent')?.remove();
            if(row.dataset.complaint==='true' && row.dataset.status==='new' && due-now>24*3600000)next=Math.min(next,due-now-24*3600000);
            if(overdue&&!row.querySelector('.feedback-overdue'))row.append(node('span','Срок обработки истёк','feedback-overdue'));
            if(row.dataset.status==='new'&&due>now)next=Math.min(next,due-now);
          }
          if(Number.isFinite(next))this.deadlineTimer=setTimeout(update,Math.min(2147483647,Math.ceil(next)+1));
        };update();
      }catch(e){if(this.active&&serial===this.serial)this.message.textContent=e.message;}
    }
    async open(number){
      const serial=++this.serial;this.message.textContent='';
      try{const t=await this.api('feedback?number='+number);if(!this.active||serial!==this.serial)return;this.paint(t);}
      catch(e){if(this.active&&serial===this.serial)this.message.textContent=e.message;}
    }
    paint(t){
      const box=this.detail;box.replaceChildren();box.hidden=false;
      const heading=node('div',undefined,'section-title'),close=node('button','Закрыть');close.type='button';close.onclick=()=>{this.serial++;box.hidden=true;};const complaint=!!t.gift||t.kind==='content';heading.append(node('h3',(complaint?'Жалоба № ':'Отзыв № ')+t.number),close);
      const metadata=node('div',undefined,'feedback-metadata');for(const value of ['Заявитель: '+t.playerName,'ID игрока: '+t.playerId,'Создано: '+date(t.createdAt),'Обработать до: '+date(t.dueAt)])metadata.append(node('p',value));
      const text=node('p',t.text,'feedback-text'),form=node('form',undefined,'feedback-status-form'),label=node('label','Статус'),select=node('select'),save=node('button','Сохранить','primary'),notice=node('p');notice.setAttribute('role','status');
      const options=complaint ? [['new','На проверке'],['removed',t.gift?'Удалить текст подарка и закрыть':'Подтверждаю удаление материала'],['dismissed','Нарушения нет']] : [['new','Новое'],['processed','Обработано']];
      if(complaint && t.status==='processed' && !t.resolution)options.push(['processed','Обработано ранее']);
      for(const [value,name] of options){const o=node('option',name);o.value=value;select.append(o);}
      select.value=t.resolution||t.status;label.append(select);save.type='submit';form.append(label,save);
      let request=null;
      form.onsubmit=async event=>{event.preventDefault();if(save.disabled)return;const resolution=complaint && ['removed','dismissed'].includes(select.value)?select.value:undefined;
        const status=resolution?'processed':select.value;
        if(!request||request.status!==status||request.resolution!==resolution)request={number:t.number,version:t.version,status,resolution,requestId:window.KillexRequestIds.create()};
        save.disabled=true;select.disabled=true;const serial=this.serial;
        try{const result=await this.api('feedback',request);if(!this.active||serial!==this.serial)return;this.paint(result);this.load();}
        catch(e){if(this.active&&serial===this.serial)notice.textContent=e.message;}
        finally{save.disabled=false;select.disabled=false;}
      };
      box.append(heading,metadata);
      if(t.gift){
        const g=t.gift;
        const image=node('img');image.src='/'+g.icon;image.alt='';image.width=image.height=56;
        box.append(image,node('h4',g.name),node('p',g.description),node('p','Отправлен '+date(g.at)));
        if(g.anonymous)box.append(node('p','Анонимный подарок'));
        for(const [role,name,id] of [['Отправитель',g.senderName,g.senderId],['Получатель',g.recipientName,g.recipientId]]){
          const line=node('p'),button=node('button',name);button.type='button';button.onclick=()=>this.selectPlayer(id);
          line.append(document.createTextNode(role+': '),button,document.createTextNode(' ('+id+')'));box.append(line);
        }
        if(g.price!==undefined)box.append(node('p','Списано: '+g.price+' '+({coins:'монет',crystals:'кристаллов',bucks:'эфира'}[g.currency]||'')));
        if(g.receiptId)box.append(node('p','ID отправки: '+g.receiptId));
        if(g.transactionId)box.append(node('p','ID транзакции: '+g.transactionId));
        box.append(node('strong','Текст у получателя'),node('blockquote',g.message||'Без сообщения','feedback-text'));
        if(g.originalMessage!==undefined && g.originalMessage!==g.message)
          box.append(node('strong','Исходный текст отправителя'),node('blockquote',g.originalMessage,'feedback-text'));
        box.append(node('strong','Причина жалобы'));
      }
      if(complaint && !t.gift && t.status==='new')box.append(node('p','При нарушении удали материал в месте публикации и подтверди удаление до указанного срока.'));
      box.append(text);if(t.handledAt)box.append(node('p','Обработал: '+t.handledBy+' - '+date(t.handledAt),'muted'));box.append(form,notice);
    }
  }
  window.KillexFeedbackPanel=FeedbackPanel;
})();
