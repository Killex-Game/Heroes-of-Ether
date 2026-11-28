"use strict";
// The background nebula breathes slowly. Each point in the star catalogue
// twinkles with its own phase and period, with no timers when the scene is gone.
window.drawWelcomeStars = (canvas,reduced) => {
  const ctx=canvas.getContext("2d");if(!ctx)return ()=>{};
  let seed=7318;const random=()=>((seed=16807*seed%2147483647)/2147483647);
  const stars=Array.from({length:340},(_,i)=>({x:random(),y:random(),radius:.45+random()**3*1.75,phase:random()*6.28,period:2.2+random()*5,warm:i%7===0}));
  let id=0,w=0,h=0,closed=false;
  function size(){const b=canvas.getBoundingClientRect();w=b.width;h=b.height;const scale=Math.min(2,devicePixelRatio);canvas.width=Math.ceil(w*scale);canvas.height=Math.ceil(h*scale);ctx.setTransform(scale,0,0,scale,0,0);}
  function frame(time){
    if(closed)return;
    ctx.clearRect(0,0,w,h);
    for(const s of stars){
      const glow=.56+.43*Math.sin(s.phase+time*.001*2*Math.PI/s.period),x=s.x*w,y=s.y*h;
      ctx.globalAlpha=glow;ctx.fillStyle=s.warm?"#ffe0a3":"#dceeff";
      ctx.beginPath();ctx.arc(x,y,s.radius*(.85+.2*glow),0,Math.PI*2);ctx.fill();
      if(s.radius>1.7){ctx.globalAlpha=glow*.53;ctx.fillRect(x-s.radius*2.8,y-.4,s.radius*5.6,.8);ctx.fillRect(x-.4,y-s.radius*2.8,.8,s.radius*5.6);}
    }
    if(!reduced && !document.hidden)id=requestAnimationFrame(frame);
  }
  const restart=()=>{cancelAnimationFrame(id);size();frame(performance.now());};
  const observer=new ResizeObserver(restart);observer.observe(canvas);document.addEventListener("visibilitychange",restart);restart();
  return ()=>{closed=true;cancelAnimationFrame(id);observer.disconnect();document.removeEventListener("visibilitychange",restart);};
};
