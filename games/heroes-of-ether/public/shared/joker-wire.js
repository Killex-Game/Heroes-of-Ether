/* The roster and cell identifiers change less often than simulation coordinates. */
(function(root,factory){
  if(typeof module==="object" && module.exports)module.exports=factory();
  else root.JokerWire=factory();
})(globalThis,()=>{
  "use strict";
  const position=n=>Math.round(n*10)/10;
  const etherMapProtocol = "boss-ether-map-v1";
  const foodOrderProtocol = "boss-food-order-v1";
  const playerMotionProtocol = "boss-player-motion-v1";
  const foodMotionProtocol = "boss-food-motion-v1";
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
  const rosterEditProtocol = "joker-roster-edit-v1";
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
  function changedTuple(tuple, old) {
    if (!old || old.length!==tuple.length) return tuple;
    for (let i=2;i<tuple.length;i++) if (tuple[i]!==old[i]) return tuple;
    return tuple[0]===old[0] && tuple[1]===old[1] ? 0 : [tuple[0],tuple[1]];
  }
  function changedFood(current, previous) {
    const length = current.length;
    // A different length must be sent, even an empty array after truncation.
    let changes = length === previous.length ? undefined : new Array(length);
    for (let i=0; i<length; i++) {
      const change = changedTuple(current[i], previous[i]);
      if (!changes) {
        if (change === 0) continue;
        changes = new Array(length);
        changes.fill(0, 0, i);
      }
      changes[i] = change;
    }
    return changes;
  }
  // Positive integers copy a run from the previous frame, [index] seeks in it.
  // Coordinate pairs move its next point. A complete tuple supplies a new point.
  function foodOperations(current, previous, order, oldOrder) {
    let cursor = 0, unchanged = 0, indexes;
    const ops = [];
    for (let i = 0; i < current.length; i++) {
      const ref = order[i];
      let index = cursor;
      if (oldOrder[cursor] !== ref) {
        if (!indexes) {
          indexes = new Map();
          for (let j = 0; j < oldOrder.length; j++) indexes.set(oldOrder[j], j);
        }
        index = indexes.get(ref);
      }
      const change = changedTuple(current[i], previous[index]);
      if (change === 0 && cursor === index) {
        unchanged++;
        cursor++;
        continue;
      }
      if (unchanged) {
        ops.push(unchanged);
        unchanged = 0;
      }
      if (index !== undefined && cursor !== index && (change === 0 || change.length === 2)) {
        ops.push([index]);
        cursor = index;
      }
      if (change === 0) unchanged++;
      else ops.push(change);
      cursor++;
    }
    if (!ops.length && current.length === previous.length && unchanged === current.length) return;
    if (unchanged) ops.push(unchanged);
    return ops;
  }
  function restoreFood(ops, previous, encoded) {
    if (!Array.isArray(ops)) return null;
    const stream = encoded === undefined ? null : motionBytes(encoded);
    if (encoded !== undefined && !stream) return null;
    const food = [];
    let cursor = 0;
    for (const op of ops) {
      if (stream && Number.isSafeInteger(op) && op < 0) {
        const end = cursor - op;
        if (end > previous.length || end - cursor > (stream.bytes.length - stream.offset) / 2) return null;
        while (cursor < end) {
          const old = previous[cursor++];
          const x = motionCoordinate(stream, old[0]), y = motionCoordinate(stream, old[1]);
          if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
          food.push([x,y,...old.slice(2)]);
        }
      } else if (Number.isSafeInteger(op) && op > 0) {
        if (cursor + op > previous.length) return null;
        for (let i = 0; i < op; i++) food.push(previous[cursor++]);
      } else if (Array.isArray(op) && op.length === 1) {
        cursor = op[0];
        if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor >= previous.length) return null;
      } else {
        if (!Array.isArray(op) || op.length < 2) return null;
        const point = restoreTuple(op, previous[cursor++]);
        if (!point) return null;
        food.push(point);
      }
    }
    return stream && stream.offset !== stream.bytes.length ? null : food;
  }
  function motionUpdate(update, base, order, oldOrder) {
    const players=update.players.map((row,i)=>{
      const [x,y,parts]=row, old=base.parts[i];
      const cells=new Array(parts.length);
      for (let j=0;j<parts.length;j++) cells[j]=changedTuple(parts[j],old?.[j]);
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
    if (order && oldOrder && order.length === update.food.length && oldOrder.length === base.food.length) {
      return {...update,players,shots,food:undefined,foodOps:foodOperations(update.food,base.food,order,oldOrder),motion:1};
    }
    return {...update,players,shots,food:changedFood(update.food,base.food),motion:1};
  }
  function restoreTuple(tuple,old) {
    if(tuple===0)return old;
    if(!Array.isArray(tuple))return null;
    return tuple.length===2 ? old && [tuple[0],tuple[1],...old.slice(2)] : tuple;
  }
  function motionBytes(text) {
    if (typeof text !== "string") return null;
    try { return {bytes:atob(text),offset:0}; } catch { return null; }
  }
  function motionUnsigned(stream) {
    let result = 0, scale = 1;
    while (stream.offset < stream.bytes.length && scale <= 268435456) {
      const byte = stream.bytes.charCodeAt(stream.offset++);
      result += (byte & 127) * scale;
      if (byte < 128) return result;
      scale *= 128;
    }
    return NaN;
  }
  function motionCoordinate(stream, base = 0) {
    const value = motionUnsigned(stream);
    const delta = value % 2 ? -(value + 1) / 2 : value / 2;
    return (Math.round(base * 10) + delta) / 10;
  }
  function readPlayerMotion(update, previous) {
    const stream = motionBytes(update.bodies);
    if (!previous || !stream) return null;
    const statuses = update.bodyStatuses ?? [];
    if (!Array.isArray(statuses) || statuses.length % 2 !== 0) return null;
    let status = 0;
    const playerCount = motionUnsigned(stream);
    if (!Number.isSafeInteger(playerCount) || playerCount < 2 || playerCount > stream.bytes.length - stream.offset) return null;
    const rows = [];
    while (rows.length < playerCount) {
      const i = rows.length, header = motionUnsigned(stream), count = Math.floor(header / 2);
      const centered = header % 2 === 0, old = previous.players[i]?.parts || [];
      if (!Number.isSafeInteger(count) || count > stream.bytes.length - stream.offset || (centered && count !== 1)) return null;
      const row = centered ? [] : [motionCoordinate(stream,old[0]?.[0]), motionCoordinate(stream,old[0]?.[1])];
      if (!centered && (!Number.isFinite(row[0]) || !Number.isFinite(row[1]))) return null;
      const cells = [];
      for (let j = 0; j < count; j++) {
        const tag = stream.bytes.charCodeAt(stream.offset++);
        if (tag === 0) { cells.push(0); continue; }
        if (tag !== 1 && tag !== 2) return null;
        const cell = [];
        for (let k = 0; k < tag * 2; k++) {
          const number = motionCoordinate(stream,old[j]?.[k]);
          if (!Number.isFinite(number)) return null;
          cell.push(number);
        }
        cells.push(cell);
      }
      row.push(cells);
      if (statuses[status] === i) {
        row.push(statuses[status + 1]);
        status += 2;
      }
      rows.push(row);
    }
    return stream.offset === stream.bytes.length && status === statuses.length ? rows : null;
  }

  function restoreMotion(update,previous) {
    if(!previous)return null;
    const rows = update.bodies === undefined ? update.players : readPlayerMotion(update,previous);
    if (!Array.isArray(rows)) return null;
    const players=[];
    for(const [i,row] of rows.entries()){
      const centered=Array.isArray(row[0]), at=centered?0:2, old=previous.players[i]?.parts;
      const parts=row[at].map((cell,j)=>restoreTuple(cell,old?.[j]));
      if(parts.some(cell=>!cell)||(centered&&parts.length!==1))return null;
      players.push([centered?parts[0][0]:row[0],centered?parts[0][1]:row[1],parts,...row.slice(at+1)]);
    }
    const shots=[];
    for(const [ref,...shot] of update.shots){
      const id=typeof ref==="number"?previous.shots[ref]?.id:Array.isArray(ref)?ref[0]:ref;
      if(id==null)return null;
      shots.push([id,...shot]);
    }
    const {motion,foodOps,foodDeltas,bodies,bodyStatuses,...fields}=update;
    if (foodDeltas!==undefined && foodOps===undefined) return null;
    const food=foodOps!==undefined ? restoreFood(foodOps,previous.food,foodDeltas) :
      update.food===undefined?previous.food:update.food.map((item,i)=>restoreTuple(item,previous.food[i]));
    if(!food || food.some(item=>!item))return null;
    return {...fields,players,shots,food};
  }
  function readUpdate(update, previous) {
    if(update.motion===1){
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
  return {pack,expand,updates,sparseUpdate,motionBase,motionUpdate,readUpdate,etherMapProtocol,unpackEtherMap,foodOrderProtocol,
    rosterEditProtocol,rosterEdit,applyRosterEdit,playerMotionProtocol,foodMotionProtocol};
});
