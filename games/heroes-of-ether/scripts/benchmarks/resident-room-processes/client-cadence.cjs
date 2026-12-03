'use strict';
const {summary} = require('./room-fixture.cjs');

function cadence(times, start, end) {
  const duration=end-start;
  const gaps=[], windows=Array.from({length:Math.floor(duration/60000)},()=>({frames:0,gaps:[]}));
  let previous=start;
  function recordGap(at) {
    const elapsed=at-previous;
    gaps.push(elapsed);
    // A stall spanning two minutes is visible in both, at its actual length.
    const first=Math.floor((previous-start)/60000);
    const last=Math.min(windows.length-1,Math.ceil((at-start)/60000)-1);
    for(let i=first;i<=last;i++) windows[i].gaps.push(elapsed);
    previous=at;
  }
  for(const at of times){
    recordGap(at);
    const window=windows[Math.floor((at-start)/60000)];
    if(window) window.frames++;
  }
  recordGap(end);
  return {frames:times.length,hz:times.length*1000/duration,gapMs:summary(gaps),
    minutes:windows.map(w=>({hz:w.frames/60,gapMs:summary(w.gaps)}))};
}
module.exports={cadence};
