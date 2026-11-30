/* The roster and cell identifiers change less often than simulation coordinates. */
(function(root,factory){
  if(typeof module==="object" && module.exports)module.exports=factory();
  else root.JokerWire=factory();
})(globalThis,()=>{
  "use strict";
  const position=n=>Math.round(n*10)/10;
  function pack(battle) {
    const {players,food,...frame}=battle;
    const roster=[];
    frame.players=players.map(player=>{
      const {id,name,level,clanPrefix,title,skinId,portrait,account,bot,outfit,parts,...movement}=player;
      roster.push({id,name,level,clanPrefix,title,skinId,portrait,account,bot,outfit,cellIds:parts.map(c=>c.id)});
      movement.x=position(movement.x);movement.y=position(movement.y);
      movement.parts=parts.map(c=>[position(c.x),position(c.y),position(c.mass),position(c.radius)]);
      return movement;
    });
    frame.food=food.map(f=>[position(f.x),position(f.y),f.radius,f.color,f.value,f.artValue,f.amount]);
    return {roster:JSON.stringify(roster),frame};
  }
  function expand(frame,roster) {
    if(!roster || roster.length!==frame.players.length)return null;
    const players=frame.players.map((movement,i)=>{
      const {cellIds,...identity}=roster[i];
      return {...identity,...movement,parts:movement.parts.map(([x,y,mass,radius],j)=>({id:cellIds[j],x,y,mass,radius}))};
    });
    return {...frame,players,food:frame.food.map(([x,y,radius,color,value,artValue,amount])=>({x,y,radius,color,value,artValue,amount}))};
  }
  return {pack,expand};
});
