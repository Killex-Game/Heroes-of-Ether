/* The roster and cell identifiers change less often than simulation coordinates. */
(function(root,factory){
  if(typeof module==="object" && module.exports)module.exports=factory();
  else root.JokerWire=factory();
})(globalThis,()=>{
  "use strict";
  const position=n=>Math.round(n*10)/10;
  const rosterEditProtocol = "joker-roster-edit-v1";
  const etherMapProtocol = "boss-ether-map-v1";
  function unpackEtherMap({styles, points}) {
    const bytes = atob(points);
    if (bytes.length % 5 !== 0) throw new Error("Incomplete boss ether map");
    const orbs = [];
    for (let i = 0; i < bytes.length; i += 5) {
      const x = bytes.charCodeAt(i) | (bytes.charCodeAt(i + 1) << 8);
      const y = bytes.charCodeAt(i + 2) | (bytes.charCodeAt(i + 3) << 8);
      const [radius, value, color] = styles[bytes.charCodeAt(i + 4)];
      orbs.push({x, y, radius, value, color});
    }
    return orbs;
  }
  // Offsets count UTF-16 code units on both ends of the WebSocket.
  function rosterEdit(before, after) {
    const limit = Math.min(before.length, after.length);
    let prefix = 0, suffix = 0;
    while (prefix < limit && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix++;
    while (suffix < limit - prefix &&
      before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)) suffix++;
    return [prefix, suffix, after.slice(prefix, after.length - suffix)];
  }
  function applyRosterEdit(before, edit) {
    if (typeof before !== "string" || !Array.isArray(edit) || edit.length !== 3) return null;
    const [prefix, suffix, insert] = edit;
    if (!Number.isSafeInteger(prefix) || !Number.isSafeInteger(suffix) || prefix < 0 || suffix < 0 ||
      prefix + suffix > before.length || typeof insert !== "string") return null;
    return before.slice(0, prefix) + insert + before.slice(before.length - suffix);
  }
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
  // Food and body tuples are newly allocated numeric presentations. Retaining
  // just these tuples and the shot order never retains the mutable simulation.
  function motionBase(frame) {
    return {parts:frame.players.map(p=>p.parts), food:frame.food,
      shotOrdinals:new Map(frame.shots.map((shot,index)=>[shot.id,index]))};
  }
  // The published body coordinates are in tenths. Pack two short movements
  // into one JSON integer only when both absolute positions round-trip exactly.
  function coordinateStep(value, before) {
    const next = Math.round(value * 10), prev = Math.round(before * 10);
    const step = next - prev;
    if (step < -256 || step > 255 || next / 10 !== value || prev / 10 !== before ||
        !Number.isSafeInteger(next) || !Number.isSafeInteger(prev)) return -1;
    return step < 0 ? -2 * step - 1 : 2 * step;
  }
  function changedTuple(tuple, old, compactSteps = false) {
    if (!old || old.length!==tuple.length) return tuple;
    for (let i=2;i<tuple.length;i++) if (tuple[i]!==old[i]) return tuple;
    if (tuple[0]===old[0] && tuple[1]===old[1]) return 0;
    if (compactSteps) {
      const x = coordinateStep(tuple[0], old[0]), y = coordinateStep(tuple[1], old[1]);
      if (x >= 0 && y >= 0) return 1 + x * 512 + y;
    }
    return [tuple[0],tuple[1]];
  }
  function changedFood(current, previous, compactSteps) {
    const length = current.length;
    // A different length must be sent, even an empty array after truncation.
    let changes = length === previous.length ? undefined : new Array(length);
    for (let i=0; i<length; i++) {
      const change = changedTuple(current[i], previous[i], compactSteps);
      if (!changes) {
        if (change === 0) continue;
        changes = new Array(length);
        changes.fill(0, 0, i);
      }
      changes[i] = change;
    }
    return changes;
  }
  function motionUpdate(update, base, compactSteps = false, compactFood = false) {
    const players=update.players.map((row,i)=>{
      const [x,y,parts]=row, old=base.parts[i];
      const cells=new Array(parts.length);
      for (let j=0;j<parts.length;j++) cells[j]=changedTuple(parts[j],old?.[j],compactSteps);
      const result=parts.length===1 && parts[0][0]===x && parts[0][1]===y ? [cells] : [x,y,cells];
      for (let field=3;field<row.length;field++) result.push(row[field]);
      return result;
    });
    // Number is a previous ordinal. A new numeric ID is escaped explicitly.
    const shots=update.shots.map(row=>{
      const id=row[0], ref=base.shotOrdinals.get(id);
      const result=row.slice();
      result[0]=ref ?? (typeof id==="number" ? [id] : id);
      return result;
    });
    return {...update,players,shots,food:changedFood(update.food,base.food,compactFood),motion:compactSteps?2:1};
  }
  function restoreTuple(tuple,old,compactSteps = false) {
    if(tuple===0)return old;
    if(compactSteps && Number.isInteger(tuple) && tuple > 0 && tuple <= 512*512) {
      if(!old) return null;
      const value = tuple-1, x = value >>> 9, y = value & 511;
      const dx = (x >>> 1) ^ -(x & 1), dy = (y >>> 1) ^ -(y & 1);
      return [(Math.round(old[0]*10)+dx)/10,(Math.round(old[1]*10)+dy)/10,...old.slice(2)];
    }
    if(!Array.isArray(tuple))return null;
    return tuple.length===2 ? old && [tuple[0],tuple[1],...old.slice(2)] : tuple;
  }
  // Parts of a split player often take similar steps. Predict from the
  // preceding part in this row only, so a full frame always resets the stream.
  const zigzag = n => n < 0 ? -2*n-1 : 2*n;
  const unzigzag = n => (n >>> 1) ^ -(n & 1);
  function relativeBodyUpdate(update, base, compactFood = false) {
    const frame = motionUpdate(update, base, true, compactFood);
    frame.motion = compactFood ? 4 : 3;
    for (const row of frame.players) {
      const cells = row[Array.isArray(row[0]) ? 0 : 2];
      let lastX = 0, lastY = 0;
      for (let i=0; i<cells.length; i++) {
        const step = cells[i];
        if (typeof step !== "number" || step === 0) {
          lastX = lastY = 0;
          continue;
        }
        const x = unzigzag((step-1) >>> 9), y = unzigzag((step-1) & 511);
        const a = zigzag(x-lastX), b = zigzag(y-lastY);
        // Consecutive square shells give nearby residuals short JSON integers.
        cells[i] = 1 + (a >= b ? a*a+a+b : b*b+a);
        lastX = x;
        lastY = y;
      }
    }
    return frame;
  }
  function restoreRelativeParts(cells, previous) {
    let dx = 0, dy = 0;
    const parts = [];
    for (let i=0; i<cells.length; i++) {
      const code = cells[i], old = previous?.[i];
      if (code === 0 || Array.isArray(code)) {
        dx = dy = 0;
        const part = restoreTuple(code, old);
        if (!part) return null;
        parts.push(part);
        continue;
      }
      if (!old || !Number.isInteger(code) || code < 1 || code > 1023*1023) return null;
      if (code !== 1) {
        const value = code-1, side = Math.floor(Math.sqrt(value)), edge = value-side*side;
        dx += unzigzag(edge >= side ? side : edge);
        dy += unzigzag(edge >= side ? edge-side : side);
      }
      if (dx < -256 || dx > 255 || dy < -256 || dy > 255) return null;
      parts.push([(Math.round(old[0]*10)+dx)/10,(Math.round(old[1]*10)+dy)/10,...old.slice(2)]);
    }
    return parts;
  }
  function restoreMotion(update,previous) {
    if(!previous)return null;
    const players=[];
    for(const [i,row] of update.players.entries()){
      const centered=Array.isArray(row[0]), at=centered?0:2, old=previous.players[i]?.parts;
      const parts=update.motion>=3 ? restoreRelativeParts(row[at],old) :
        row[at].map((cell,j)=>restoreTuple(cell,old?.[j],update.motion===2));
      if(!parts || parts.some(cell=>!cell)||(centered&&parts.length!==1))return null;
      players.push([centered?parts[0][0]:row[0],centered?parts[0][1]:row[1],parts,...row.slice(at+1)]);
    }
    const shots=[];
    for(const [ref,...shot] of update.shots){
      const id=typeof ref==="number"?previous.shots[ref]?.id:Array.isArray(ref)?ref[0]:ref;
      if(id==null)return null;
      shots.push([id,...shot]);
    }
    const food=update.food===undefined?previous.food:update.food.map((item,i)=>restoreTuple(item,previous.food[i],update.motion===4));
    if(food.some(item=>!item))return null;
    const {motion,...fields}=update;
    return {...fields,players,shots,food};
  }
  function readUpdate(update, previous) {
    if(update.motion===1 || update.motion===2 || update.motion===3 || update.motion===4){
      update=restoreMotion(update,previous?.frame);
      if(!update)return null;
    }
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
  return {pack,expand,updates,sparseUpdate,motionBase,motionUpdate,relativeBodyUpdate,readUpdate,
    bodyStepProtocol:"joker-frame-v5",relativeBodyProtocol:"joker-frame-v6",foodStepProtocol:"joker-frame-v7",
    rosterEditProtocol,rosterEdit,applyRosterEdit,etherMapProtocol,unpackEtherMap};
});
