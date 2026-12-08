"use strict";
const WebSocket=require('ws'), wire=require('../../../public/shared/arena-wire');
const {createHistogram}=require('node:perf_hooks');
// Keep timing memory bounded over a long run. Store microseconds and publish milliseconds.
function record(hist, ms) { hist.record(Math.max(1,Math.round(ms*1000))); }
function summary(hist) {
  const n=hist.count;
  return {n,p50:n?hist.percentile(50)/1000:0,p95:n?hist.percentile(95)/1000:0,
    p99:n?hist.percentile(99)/1000:0,max:n?hist.max/1000:0};
}
let clients=[],cpu,started,bytes=0,packets=0,intervals=createHistogram(),failures=0,decodeMs=createHistogram();
const decode = process.env.ROOM_BENCH_DECODE === '1';
const protocol = process.env.ROOM_BENCH_PROTOCOL || wire.PROTOCOL;
const inputProjection = process.env.ROOM_BENCH_INPUT_PROJECTION === '1' && protocol === wire.PROTOCOL;
const inputs=process.env.ROOM_BENCH_INPUTS==='socket'?new (require('./peer-inputs.cjs').PeerInputs)({inputProjection}):null;
let statePackets = 0, sampleStart, sampleEnd;
const stateCounts = new Map();
const lastState = new Map(), frameIntervals = createHistogram();
const sustainedIntervals = createHistogram(), firstFrame = createHistogram();
function sampleGap(ws, at) {
  const previous = lastState.get(ws);
  const gap = at - (previous ?? sampleStart);
  record(frameIntervals, gap);
  if (previous !== undefined && previous >= sampleStart + 5000) record(sustainedIntervals, gap);
}
let connectedAtEnd;
process.on('disconnect',()=>process.exit());
process.on('message',async m=>{
  if(m.type==='connect'){
    await Promise.all(m.urls.map(target=>new Promise((resolve,reject)=>{
      const url=typeof target==='string'?target:target.url;
      const protocols=typeof target==='string'?protocol:[protocol,'ticket.'+target.ticket];
      const tls = url.startsWith('wss:') ? require('./remote-node.cjs').identity() : {};
      const headers=target.session ? {Cookie:'sferorumiya_session='+target.session} : undefined;
        const ws=new WebSocket(url,protocols,{...tls,headers,perMessageDeflate:false});clients.push(ws);
      stateCounts.set(ws, 0);
      ws.on('error',reject);ws.once('open',()=>ws.protocol === protocol ? resolve() : reject(Error('Unexpected room protocol')));let last;const client=inputs?.add(ws);
      const decoder=decode&&(!inputs||inputs.inputProjection)?new wire.Decoder():null;
      ws.on('message',raw=>{bytes+=raw.length;packets++;const at=performance.now();
        if(last)record(intervals,at-last);last=at;
        try{const begin=performance.now(),p=JSON.parse(raw);
          const sequence = p.type === "state" ? p.stateSequence ?? p.q : undefined;
          if (p.type === "state") {
            statePackets++;
            if (sampleStart !== undefined && sampleEnd === undefined) {
              stateCounts.set(ws, stateCounts.get(ws) + 1);
              if (!lastState.has(ws)) record(firstFrame, at - sampleStart);
              sampleGap(ws, at);
              lastState.set(ws,at);
            }
          }
          inputs?.receive(client,p,at);
          if(decoder && p.type === "state") decoder.decode(p);
          if(decoder||inputs)record(decodeMs,performance.now()-begin);
          if(sequence)ws.send(JSON.stringify({type:'stateAck',sequence}));}
        catch(error){if(failures++<2)process.stderr.write('Peer decode failed: '+error.message+'\n');}
      });
    })));
    cpu=process.cpuUsage();started=performance.now();process.send({type:'ready'});
  }else if(m.type==='startInputs'){sampleStart=performance.now(); inputs?.start();
  }else if(m.type==='stopInputs'){
    sampleEnd=performance.now();
    connectedAtEnd=clients.filter(ws=>ws.readyState===WebSocket.OPEN).length;
    for(const ws of clients)sampleGap(ws,sampleEnd);
    inputs?.stop();process.send({type:'inputsStopped'});
  }else if(m.type==='stop'){
    const used=process.cpuUsage(cpu);for(const ws of clients)ws.terminate();
    const seconds = (sampleEnd - sampleStart) / 1000;
    const minimumHz = seconds > 0 && stateCounts.size ? Math.min(...stateCounts.values()) / seconds : null;
    process.send({type:'report',report:{clients:clients.length,connectedAtEnd,frameIntervalMs:summary(frameIntervals),sustainedIntervalMs:summary(sustainedIntervals),firstFrameMs:summary(firstFrame),protocol,statePackets,minimumHz,packets,bytes,failures,
      elapsed:performance.now()-started,cpuMs:(used.user+used.system)/1000,rss:process.memoryUsage().rss,
      inputs:inputs?.report(),intervalMs:summary(intervals),fullDecoder:decode||!!inputs&&!inputs.inputProjection,decodeMs:summary(decodeMs)}});process.disconnect();
  }
});
