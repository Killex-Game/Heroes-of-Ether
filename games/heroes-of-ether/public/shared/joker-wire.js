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
  // Retain only serialized comparison keys on the server. Several simulation
  // objects are mutated in place between ticks.
  function updates(frame, previous) {
    const { players, hp, boss, bossParts, shots, rays, ropes, food, ...context } = frame;
    const moving = { hp, boss, bossParts, rays, ropes, food };
    const contextKey = JSON.stringify(context);
    const playerKeys = [];
    const fullPlayers = [], changedPlayers = [];
    for (const [index, player] of players.entries()) {
      const { x, y, parts, ...status } = player;
      const key = JSON.stringify(status);
      playerKeys.push(key);
      const row = [x, y, parts, status];
      fullPlayers.push(row);
      changedPlayers.push(key === previous?.playerKeys[index] ? [x, y, parts] : row);
    }
    const shotKeys = new Map(), fullShots = [], changedShots = [];
    for (const { id, x, y, ...properties } of shots) {
      const key = JSON.stringify(properties);
      shotKeys.set(id, key);
      const row = [id, x, y, properties];
      fullShots.push(row);
      changedShots.push(key === previous?.shotKeys.get(id) ? [id, x, y] : row);
    }
    return {
      keys: { contextKey, playerKeys, shotKeys },
      full: { ...moving, context, players: fullPlayers, shots: fullShots },
      delta: { ...moving, context: contextKey === previous?.contextKey ? undefined : context, players: changedPlayers, shots: changedShots },
    };
  }

  // A changing mass or ether mask used to resend the whole status or room
  // context. Use the previous frame's immutable JSON keys: room objects can
  // mutate in place. A tuple is unambiguous because full records are objects.
  function fieldPatch(current, previousKey) {
    if (!previousKey) return current;
    const previous = JSON.parse(previousKey), changed = {}, removed = [];
    for (const [key, value] of Object.entries(current)) {
      if (value === undefined || value === previous[key]) continue;
      if (value && typeof value === "object" && JSON.stringify(value) === JSON.stringify(previous[key])) continue;
      changed[key] = value;
    }
    for (const key of Object.keys(previous)) if (current[key] === undefined) removed.push(key);
    return removed.length ? [changed, removed] : [changed];
  }
  function sparseUpdate(delta, previousKeys) {
    return { ...delta,
      context: delta.context && fieldPatch(delta.context, previousKeys.contextKey),
      players: delta.players.map((row, index) => row.length === 3 ? row :
        [row[0], row[1], row[2], fieldPatch(row[3], previousKeys.playerKeys[index])]),
    };
  }
  function readFields(value, previous) {
    if (!Array.isArray(value)) return value ?? previous;
    if (!previous) return null;
    const next = { ...previous, ...value[0] };
    for (const key of value[1] || []) delete next[key];
    return next;
  }
  function readUpdate(update, previous) {
    const { context: roomContext, players: rows, shots: shotRows, ...moving } = update;
    const context = readFields(roomContext, previous?.context);
    if (!context) return null;
    const statuses = rows.map((row, index) => readFields(row[3], previous?.statuses[index]));
    if (statuses.some(status => !status)) return null;
    const players = rows.map(([x, y, parts], index) => ({ ...statuses[index], x, y, parts }));
    const shots = [], shotProperties = new Map();
    for (const [id, x, y, properties = previous?.shotProperties.get(id)] of shotRows) {
      if (!properties) return null;
      shotProperties.set(id, properties);
      shots.push({ ...properties, id, x, y });
    }
    return { context, statuses, shotProperties, frame: { ...context, ...moving, players, shots } };
  }
  return {pack,expand,updates,sparseUpdate,readUpdate};
});
