"use strict";
// Bright pixels in the painted sky shimmer too. Local coordinates keep the core
// and rays of a single star together as the viewport changes orientation.
function paintWelcomeSky(layer) {
  const sky=document.createElement("canvas");
  sky.className="welcome-stars"; sky.setAttribute("aria-hidden","true");
  layer.before(sky);
  const gl=sky.getContext("webgl",{alpha:false,antialias:false,depth:false,stencil:false});
  if(!gl){sky.remove();return null;}
  const program=gl.createProgram(), shaders=[];
  const compile=(type,source)=>{
    const shader=gl.createShader(type);shaders.push(shader);gl.shaderSource(shader,source);gl.compileShader(shader);
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))return false;
    gl.attachShader(program,shader);return true;
  };
  const vert="attribute vec2 a;varying vec2 uv;void main(){uv=(a+1.)*.5;gl_Position=vec4(a,0.,1.);}";
  const frag=`precision mediump float;
    varying vec2 uv; uniform sampler2D image; uniform vec2 cover; uniform float t;
    void main(){
      vec2 p=(uv-.5)*cover+.5;
      vec3 col=texture2D(image,p).rgb;
      float value=max(col.r,max(col.g,col.b));
      float phase=18.*sin(p.x*29.+p.y*17.)+6.*sin(p.y*39.-p.x*14.);
      float pulse=.9+.19*sin(t*1.13+phase)+.12*sin(t*.81-phase);
      gl_FragColor=vec4(col*mix(1.,pulse,smoothstep(.02,.68,value)),1.);
    }`;
  let ready=false,closed=false,buffer,texture;
  function close(){closed=true;sky.remove();gl.deleteTexture(texture||null);gl.deleteBuffer(buffer||null);gl.deleteProgram(program);for(const sh of shaders)gl.deleteShader(sh);gl.getExtension("WEBGL_lose_context")?.loseContext();}
  if(!compile(gl.VERTEX_SHADER,vert)||!compile(gl.FRAGMENT_SHADER,frag)){close();return null;}
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS)){close();return null;}
  gl.useProgram(program);
  buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
  const pos=gl.getAttribLocation(program,"a");gl.enableVertexAttribArray(pos);gl.vertexAttribPointer(pos,2,gl.FLOAT,false,0,0);
  const t=gl.getUniformLocation(program,"t"),cover=gl.getUniformLocation(program,"cover");
  const art=new Image();sky.hidden=true;
  art.onload=()=>{
    if(closed || gl.isContextLost())return;
    texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,art);
    for(const edge of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,edge,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    ready=true;draw(performance.now(),layer.clientWidth,layer.clientHeight);
  };
  art.src="/welcome/sky.webp";
  let last=-1000;
  function draw(time,w,h){
    if(!ready || closed || !w || !h || time-last<40)return;
    last=time;const width=Math.round(w),height=Math.round(h);
    if(width!==sky.width||height!==sky.height){sky.width=width;sky.height=height;}
    const zoom=Math.max(w/art.width,h/art.height);
    gl.viewport(0,0,width,height);gl.uniform2f(cover,w/(art.width*zoom),h/(art.height*zoom));gl.uniform1f(t,(time%600000)*.001);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);sky.hidden=false;
  }
  sky.addEventListener("webglcontextlost",()=>{sky.hidden=true;ready=false;});
  return {draw,close};
}
window.drawWelcomeStars = (canvas,reduced) => {
  const ctx=canvas.getContext("2d");if(!ctx)return ()=>{};
  const background=reduced?null:paintWelcomeSky(canvas);
  let seed=7318;const random=()=>((seed=16807*seed%2147483647)/2147483647);
  const stars=Array.from({length:340},(_,i)=>({x:random(),y:random(),radius:.45+random()**3*1.75,phase:random()*6.28,period:2.2+random()*5,warm:i%7===0}));
  let id=0,w=0,h=0,closed=false;
  function size(){const b=canvas.getBoundingClientRect();w=b.width;h=b.height;const scale=Math.min(2,devicePixelRatio);canvas.width=Math.ceil(w*scale);canvas.height=Math.ceil(h*scale);ctx.setTransform(scale,0,0,scale,0,0);}
  function frame(time){
    if(closed)return;
    background?.draw(time,w,h);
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
  return ()=>{closed=true;background?.close();cancelAnimationFrame(id);observer.disconnect();document.removeEventListener("visibilitychange",restart);};
};
