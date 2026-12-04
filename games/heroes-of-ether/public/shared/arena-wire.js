/* Compact state transport. The game receives the same complete player objects. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KillexArenaWire = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";
  const platform = typeof module === "object" && module.exports
    ? require("./platform-contract") : globalThis.KillexPlatform;
  const PROTOCOL = platform.stateProtocol(8);
  // Opt-in until the isolated load and compatibility gates are complete.
  const SCHEMA_PROTOCOL = platform.stateProtocol(9);
  const PLAYER_SCHEMA_PROTOCOL = platform.stateProtocol(10);
  const FOOD_MOTION_PROTOCOL = platform.stateProtocol(11);
  const PLAYER_REF_PROTOCOL = platform.stateProtocol(12);
  const EFFECT_TIMER_PROTOCOL = platform.stateProtocol(13);
  const GROUPED_MOTION_PROTOCOL = platform.stateProtocol(14);
  const ENTITY_ORDER_PROTOCOL = platform.stateProtocol(15);
  const PROJECTILE_AREA_PROTOCOL = platform.stateProtocol(16);
  const SPARSE_FRAME_PROTOCOL = platform.stateProtocol(17);
  const ROOM_HEADER_PROTOCOL = platform.stateProtocol(18);
  const EVENT_ROW_PROTOCOL = platform.stateProtocol(19);
  const PART_BIRTH_PROTOCOL = platform.stateProtocol(21);
  const INTEGER_MASS_PROTOCOL = platform.stateProtocol(22);
  // IDs are the zero-based indices within each presentation stream. Append only.
  const eventFields = {
    events: [["type", "victimId", "victimPartId", "victimX", "victimY", "tick"]],
    audioEvents: [["id", "type", "targetId", "x", "y"]],
    visualEvents: [
      ["type", "tick", "hold", "shot"],
      ["type", "tick", "hold", "targets", "shot"],
      ["type", "tick", "key", "x", "y"],
      ["type", "reason", "tick", "key", "x", "y"],
    ],
  };
  function packEventJson(kind, json) {
    // Work from the already captured JSON, including its omission of undefined
    // properties and any custom serializer. Never reread mutable event state.
    if (json[0] === "[") return "[-1," + json + "]";
    if (json[0] !== "{") return json;
    const row = JSON.parse(json), keys = Object.keys(row);
    const layouts = eventFields[kind];
    for (let id = 0; id < layouts.length; id++) {
      const fields = layouts[id];
      if (fields.length === keys.length && fields.every((key, i) => key === keys[i]))
        return JSON.stringify([id, ...fields.map(key => row[key])]);
    }
    return json;
  }
  function unpackEventBatch(kind, section) {
    if (Array.isArray(section)) return section;
    if (!Array.isArray(section?.r)) throw Error("Invalid arena event batch");
    const layouts = eventFields[kind];
    return section.r.map(row => {
      if (!Array.isArray(row)) return row;
      const id = row[0];
      if (id === -1 && row.length === 2 && Array.isArray(row[1])) return row[1];
      const fields = Number.isSafeInteger(id) && layouts[id];
      if (!fields || row.length !== fields.length + 1) throw Error("Invalid arena event row");
      const event = {};
      for (let i = 0; i < fields.length; i++) event[fields[i]] = row[i + 1];
      return event;
    });
  }
  const LIFE_PROFILE_PROTOCOL = "arena-life-profile-v1";
  const PRIVATE_STATE_PROTOCOL = platform.stateProtocol(7);
  const HUD_PROTOCOL = platform.stateProtocol(6);
  const MOTION_PROTOCOL = platform.stateProtocol(5);
  const PRESENTATION_PROTOCOL = platform.stateProtocol(4);
  const ENTITY_PROTOCOL = platform.stateProtocol(3);
  const LEGACY_PROTOCOL = platform.stateProtocol(2);
  // Versioned, append-only wire fields. Unknown extension fields retain their
  // names, so adding a game property never silently drops it from the stream.
  const playerKeys = Object.freeze(["x", "y", "radius", "mass", "parts", "viewRadius",
    "effects", "instantEffects", "mainPartId", "shieldMs", "turbo", "account", "pet",
    "spawnSerial", "departure", "unset"]);
  const effectIds = Object.freeze(["colorful_shield", "golden_shield", "clan_shield", "sphere",
    "speed", "cake", "poison", "mega_poison", "freeze", "lock", "stone", "web", "vortex",
    "meat", "donut", "candy", "fire", "fire_sword", "harpoon", "glove", "knuckles",
    "rocket", "warheads", "hook", "axe", "mine", "sponge", "ice_cream", "easter_egg", "awl"]);
  const effectCodes = new Map(effectIds.map((id, i) => [id, i]));
  function isTimedEffect(row) {
    return row && !Array.isArray(row) && typeof row.id === "string" && Number.isFinite(row.remainingMs) &&
      Object.keys(row).length === 2 && Object.hasOwn(row, "id") && Object.hasOwn(row, "remainingMs");
  }
  // Only use one elapsed time when it reconstructs every timer exactly.
  function effectTimerDelta(current, previous) {
    if (!Array.isArray(current) || !Array.isArray(previous) || !current.length || current.length !== previous.length) return;
    let elapsed;
    for (let i = 0; i < current.length; i++) {
      const next = current[i], prior = previous[i];
      if (!isTimedEffect(next) || !isTimedEffect(prior) || next.id !== prior.id) return;
      if (i === 0) elapsed = prior.remainingMs - next.remainingMs;
      if (!Number.isFinite(elapsed) || prior.remainingMs - elapsed !== next.remainingMs) return;
    }
    return elapsed;
  }
  function packEffects(rows) {
    if (!Array.isArray(rows) || rows.some(Array.isArray)) return [0, rows];
    return [1, rows.map(row => row && !Array.isArray(row) && Object.keys(row).length === 2 &&
      typeof row.id === "string" && Number.isFinite(row.remainingMs)
      ? [effectCodes.get(row.id) ?? row.id, row.remainingMs] : row)];
  }
  function unpackEffects(value, previous) {
    if (Number.isFinite(value)) {
      if (!Array.isArray(previous) || !previous.length) throw Error("Missing effect timer baseline");
      return previous.map(row => {
        if (!isTimedEffect(row) || !Number.isFinite(row.remainingMs - value)) throw Error("Invalid effect timer baseline");
        return { id: row.id, remainingMs: row.remainingMs - value };
      });
    }
    if (!Array.isArray(value) || value.length !== 2 || ![0, 1].includes(value[0])) throw Error("Invalid effect schema");
    if (value[0] === 0) return value[1];
    const rows = value[1];
    if (!Array.isArray(rows)) throw Error("Invalid effect list");
    return rows.map(row => {
      if (!Array.isArray(row)) return row;
      if (row.length !== 2 || !Number.isFinite(row[1])) throw Error("Invalid effect row");
      const id = typeof row[0] === "string" ? row[0] : Number.isInteger(row[0]) ? effectIds[row[0]] : undefined;
      if (id === undefined) throw Error("Unknown effect code");
      return { id, remainingMs: row[1] };
    });
  }
  function resolvePlayerId(value, previousIds) {
    if (typeof value !== "number") return value;
    if (!Number.isSafeInteger(value) || value < 0 || !previousIds || value >= previousIds.length)
      throw Error("Invalid player reference");
    return previousIds[value];
  }
  function unpackPlayerChange(row, previousIds, previousPlayers, decodeEffects = true) {
    if (!Array.isArray(row)) return row;
    const id = resolvePlayerId(row[0], previousIds), mask = row[1];
    if (typeof id !== "string" || !Number.isInteger(mask) || mask < 0 || mask >= 2 ** playerKeys.length)
      throw Error("Invalid player schema");
    let cursor = 2;
    const fields = {};
    for (let i = 0; i < playerKeys.length; i++) if (mask & (1 << i)) {
      if (cursor >= row.length) throw Error("Incomplete player schema");
      const key = playerKeys[i], value = row[cursor++];
      fields[key] = decodeEffects && (key === "effects" || key === "instantEffects")
        ? unpackEffects(value, typeof value === "number" ? previousPlayers?.get(id)?.[key] : undefined) : value;
    }
    const extra = cursor < row.length ? row[cursor++] : null;
    if (cursor !== row.length || extra !== null && (typeof extra !== "object" || Array.isArray(extra) ||
      Object.keys(extra).some(key => key === "id" || playerKeys.includes(key)))) throw Error("Invalid player extensions");
    return { ...extra, id, ...fields };
  }
  // Movement-only consumers and wire diagnostics need no effect history.
  function playerWireFields(row, previousIds) {
    return unpackPlayerChange(row, previousIds, null, false);
  }
  const foodKeys = ["value", "radius", "color", "artValue", "ejected", "birth"];
  function packFoodMetadata(meta) {
    if (!meta || Array.isArray(meta) || Object.keys(meta).some(key => !foodKeys.includes(key))) return meta;
    let mask = 0;
    const values = [];
    foodKeys.forEach((key, i) => {
      if (!Object.prototype.hasOwnProperty.call(meta, key)) return;
      mask |= 1 << i;
      let value = meta[key];
      if (key === "birth" && value && !Array.isArray(value) &&
          Object.keys(value).length === 3 && ["tick", "x", "y"].every(k => typeof value[k] === "number" && Number.isFinite(value[k]))) {
        mask |= 64;
        value = [value.tick, value.x, value.y];
      }
      values.push(value);
    });
    return [mask, ...values];
  }
  function unpackFoodMetadata(meta) {
    if (!Array.isArray(meta)) return meta;
    const mask = meta[0];
    if (!Number.isInteger(mask) || mask < 0 || mask > 127 || ((mask & 64) && !(mask & 32)))
      throw Error("Invalid food metadata mask");
    const result = {};let cursor = 1;
    foodKeys.forEach((key, i) => {
      if (!(mask & (1 << i))) return;
      if (cursor >= meta.length) throw Error("Incomplete food metadata");
      let value = meta[cursor++];
      if (key === "birth" && (mask & 64)) {
        if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite))
          throw Error("Invalid food birth");
        value = {tick:value[0], x:value[1], y:value[2]};
      }
      result[key] = value;
    });
    if (cursor !== meta.length) throw Error("Excess food metadata");
    return result;
  }
  const round = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : n);
  function packPlayer(player) {
    const value = { ...player };
    for (const key of ["x", "y", "radius", "viewRadius"])
      if (key in value) value[key] = round(value[key]);
    if (player.parts)
      value.parts = player.parts.map((p) => {
        const row = [
          p.id,
          round(p.x),
          round(p.y),
          p.mass,
          round(p.radius),
          p.mergeVersion || 0,
          round(p.mergeMs || 0),
          round(p.burnMs || 0),
        ];
        if (p.birth) row.push(p.birth);
        return row;
      });
    return value;
  }
  const partKeys = ["x", "y", "mass", "radius", "mergeVersion", "mergeMs", "burnMs", "birth"];
  function partDelta(next, previous) {
    const sameOrder =
      previous?.length === next.length && next.every((row, i) => row[0] === previous[i][0]);
    const rows = [];
    next.forEach((row, i) => {
      let mask = 0;
      const values = [];
      for (let k = 1; k <= partKeys.length; k++) {
        const value = row[k] ?? null;
        const old = sameOrder ? (previous[i][k] ?? null) : undefined;
        if (
          !sameOrder ||
          (value !== old && (k !== 8 || JSON.stringify(value) !== JSON.stringify(old)))
        ) {
          mask |= 1 << (k - 1);
          values.push(value);
        }
      }
      if (mask) rows.push([i, mask, ...values]);
    });
    return { ...(sameOrder ? {} : { ids: next.map((row) => row[0]) }), rows };
  }
  function unpackParts(delta, previous) {
    const parts = delta.ids ? delta.ids.map((id) => ({ id })) : previous.slice();
    for (const [index, mask, ...values] of delta.rows) {
      const part = { ...parts[index] };
      let cursor = 0;
      partKeys.forEach((key, k) => {
        if (!(mask & (1 << k))) return;
        const value = values[cursor++];
        if (value === null) delete part[key];
        else part[key] = value;
      });
      parts[index] = part;
    }
    return parts;
  }
  // A moving formation usually changes only position and the merge countdown.
  // One mask per part keeps its established order. Births and reorders use
  // the self-describing JSON format so a new baseline is always complete.
  const fieldUnits = [100, 100, 0, 100, 1, 100, 100];
  function base64Bytes(data) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(data);
    const raw = atob(data), bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }
  // Food positions on the wire already have one decimal place. A position
  // outside the compact range is an absolute origin for the next movement.
  function foodCoordinateBase(position) {
    const scaled = Math.round(position * 10);
    return scaled >= 0 && scaled <= 65535 ? scaled : 0;
  }
  function writeSigned(buffer, offset, value) {
    let bits = value < 0 ? -2 * value - 1 : 2 * value;
    while (bits >= 128) {
      buffer[offset++] = (bits % 128) + 128;
      bits = Math.floor(bits / 128);
    }
    buffer[offset++] = bits;
    return offset;
  }
  function readFoodMotion(data, food, upsert) {
    const bytes = base64Bytes(data);
    let offset = 0, numericId = 0;
    function readSigned() {
      let value = 0;
      for (let factor = 1; factor <= 128 ** 4 && offset < bytes.length; factor *= 128) {
        const byte = bytes[offset++];
        value += (byte & 127) * factor;
        if (byte < 128) return value % 2 ? -(value + 1) / 2 : value / 2;
      }
      throw Error("Invalid food movement");
    }
    while (offset < bytes.length) {
      numericId += readSigned();
      if (numericId < 0 || numericId > 0xffffffff) throw Error("Invalid food ID");
      const id = "e" + numericId.toString(36), old = food.get(id);
      if (!old) throw Error("Missing food baseline");
      const x = foodCoordinateBase(old.x) + readSigned(), y = foodCoordinateBase(old.y) + readSigned();
      if (x < 0 || x > 65535 || y < 0 || y > 65535) throw Error("Invalid food position");
      const moved = { ...old, x: x / 10, y: y / 10 };
      food.set(id, moved);
      upsert.push(moved);
    }
  }
  // The ordinary motion record stores one field mask and one merge countdown
  // per part. Split formations often repeat both, even when positions differ.
  function groupMotion(bytes, used, layout, commonMask, timerOffset, timerLength) {
    const count = layout.length / 3;
    let start = 0, exceptions = 0, timerCount = 0;
    for (let i = 0; i < layout.length; i += 3) {
      if (bytes[start] !== commonMask) exceptions++;
      if (layout[i + 2]) timerCount++;
      start += layout[i];
    }
    const bitBytes = exceptions ? Math.ceil(count / 8) : 0;
    const shareTimer = timerCount > 1 && timerLength > 0;
    const length = used - count + 1 + bitBytes + exceptions - (shareTimer ? (timerCount - 1) * timerLength : 0);
    if (1 + 4 * Math.ceil(length / 3) >= 4 * Math.ceil(used / 3)) return;
    const output = Buffer.allocUnsafe(length);
    output[0] = commonMask | (shareTimer ? 128 : 0);
    output.fill(0, 1, 1 + bitBytes);
    let offset = 1 + bitBytes;
    if (shareTimer) offset += bytes.copy(output, offset, timerOffset, timerOffset + timerLength);
    start = 0;
    for (let i = 0; i < count; i++) {
      const at = i * 3, end = start + layout[at], mask = bytes[start++];
      if (mask !== commonMask) {
        output[1 + (i >>> 3)] |= 1 << (i & 7);
        output[offset++] = mask;
      }
      if (shareTimer && layout[at + 2]) {
        const timer = start - 1 + layout[at + 1];
        offset += bytes.copy(output, offset, start, timer);
        start = timer + timerLength;
      }
      offset += bytes.copy(output, offset, start, end);
      start = end;
    }
    return (exceptions ? "!" : "~") + output.toString("base64");
  }
  function motionDelta(next, previous, ignoreBirth = false, group = false, integerMass = false) {
    if (!previous || previous.length !== next.length) return;
    const bytes = Buffer.allocUnsafe(next.length * 40);
    // Per part: record length, timer offset in record, timer length in bytes.
    const layout = group && next.length >= 2 ? new Uint8Array(next.length * 3) : null;
    let commonMask = 0, votes = 0, timerDelta, timerOffset, timerLength = 0;
    let offset = 0, changed = false, packedMass = false;
    for (let i = 0; i < next.length; i++) {
      const row = next[i], old = previous[i];
      if (row[0] !== old[0] || (!ignoreBirth && row[8] !== old[8] && JSON.stringify(row[8]) !== JSON.stringify(old[8]))) return;
      const maskAt = offset++;
      let mask = 0;
      for (let k = 0; k < fieldUnits.length; k++) {
        const value = row[k + 1], baseline = old[k + 1];
        if (value === baseline) continue;
        if (!Number.isFinite(value) || !Number.isFinite(baseline)) return;
        mask |= 1 << k;
        if (k === 2) {
          if (integerMass) {
            const delta = value - baseline;
            if (!Number.isSafeInteger(value) || !Number.isSafeInteger(baseline) || Math.abs(delta) > 0x3fffffff)
              return motionDelta(next, previous, ignoreBirth, group);
            offset = writeSigned(bytes, offset, delta);
            packedMass = true;
            continue;
          }
          bytes.writeDoubleLE(value, offset);
          offset += 8;
          continue;
        }
        const units = fieldUnits[k], scaled = Math.round(value * units);
        const delta = scaled - Math.round(baseline * units);
        if (scaled / units !== value || Math.abs(delta) > 0x3fffffff) return;
        const fieldStart = offset;
        let bits = delta < 0 ? -2 * delta - 1 : 2 * delta;
        while (bits >= 128) {
          bytes[offset++] = (bits & 127) | 128;
          bits >>>= 7;
        }
        bytes[offset++] = bits;
        if (layout && k === 5) {
          layout[i * 3 + 1] = fieldStart - maskAt;
          layout[i * 3 + 2] = offset - fieldStart;
          if (timerDelta === undefined) {
            timerDelta = delta;
            timerOffset = fieldStart;
            timerLength = offset - fieldStart;
          } else if (timerDelta !== delta) timerLength = 0;
        }
      }
      bytes[maskAt] = mask;
      if (layout) {
        layout[i * 3] = offset - maskAt;
        if (!votes) commonMask = mask;
        votes += mask === commonMask ? 1 : -1;
      }
      if (mask) changed = true;
    }
    if (!changed) return "";
    const data = (layout && groupMotion(bytes, offset, layout, commonMask, timerOffset, timerLength)) || bytes.toString("base64", 0, offset);
    return packedMass ? "$" + data : data;
  }
  // Splits, absorption and expiry of birth metadata must not force every
  // surviving part back to a full JSON baseline. Indices refer only to this
  // receiver's preceding formation, never to a room-global history.
  function formationDelta(next, previous, group = false, compact = false, integerMass = false) {
    const moving = motionDelta(next, previous, false, group, integerMass);
    if (moving !== undefined) return moving;
    const prior = new Map((previous || []).map((row, index) => [row[0], { row, index }]));
    const order = [], aligned = [], births = [];
    let reordered = !previous || previous.length !== next.length;
    for (let i = 0; i < next.length; i++) {
      const row = next[i], entry = prior.get(row[0]);
      if (!entry && typeof row[0] !== "string") return;
      order.push(entry ? entry.index : row[0]);
      aligned.push(entry ? entry.row : [row[0], 0, 0, 0, 0, 0, 0, 0]);
      reordered ||= !entry || entry.index !== i;
      const birth = row[8] ?? null, old = entry?.row[8] ?? null;
      if (birth !== old && JSON.stringify(birth) !== JSON.stringify(old)) births.push([i, birth]);
    }
    const data = motionDelta(next, aligned, true, group, integerMass);
    if (data === undefined) return;
    if (compact) return compactFormation(reordered ? order : null, data, births, next);
    return { ...(reordered ? { order } : {}), data, ...(births.length ? { births } : {}) };
  }
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  function packPartId(id) {
    if (id.length === 36 && uuidPattern.test(id)) {
      return "~" + Buffer.from(id.replace(/-/g, ""), "hex").toString("base64").slice(0, 22);
    }
    return id.startsWith("~") ? "~" + id : id;
  }
  function unpackPartId(id) {
    if (typeof id !== "string") throw Error("Invalid part ID");
    if (!id.startsWith("~")) return id;
    if (id.startsWith("~~")) return id.slice(1);
    if (id.length !== 23) throw Error("Invalid packed part ID");
    const bytes = base64Bytes(id.slice(1) + "==");
    if (bytes.length !== 16) throw Error("Invalid packed part ID");
    let hex = "";
    for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
  }
  function compactFormation(order, data, births, next) {
    const packet = { m: data };
    if (order) {
      let prefix = 0;
      while (prefix < order.length && order[prefix] === prefix) prefix++;
      if (prefix) packet.p = prefix;
      packet.o = order.slice(prefix).map(id => typeof id === "string" ? packPartId(id) : id);
    }
    if (births.length) {
      let indexes;
      packet.b = births.map(([index, birth]) => {
        if (birth === null) return [index];
        // Unknown layouts travel unchanged, including any extra birth metadata.
        if (!birth || Array.isArray(birth) || !Object.hasOwn(birth, "tick") || !Object.hasOwn(birth, "x") || !Object.hasOwn(birth, "y") ||
            !Number.isFinite(birth.tick) || !Number.isFinite(birth.x) || !Number.isFinite(birth.y)) return [index, birth];
        const count = Object.keys(birth).length;
        if (count === 3 && !Object.hasOwn(birth, "parentId")) return [index, birth.tick, birth.x, birth.y];
        if (count !== 4 || !Object.hasOwn(birth, "parentId") || typeof birth.parentId !== "string") return [index, birth];
        indexes ??= new Map(next.map((row, i) => [row[0], i]));
        return [index, birth.tick, birth.x, birth.y, indexes.get(birth.parentId) ?? packPartId(birth.parentId)];
      });
    }
    return packet;
  }
  function readCompactFormation(delta, previous) {
    let order;
    if (delta.o !== undefined) {
      const prefix = delta.p ?? 0;
      if (!Number.isSafeInteger(prefix) || prefix < 0 || prefix > previous.length || !Array.isArray(delta.o)) throw Error("Invalid part order");
      order = [];
      for (let i = 0; i < prefix; i++) order.push(i);
      for (const value of delta.o) {
        if (typeof value !== "number") order.push(unpackPartId(value));
        else if (Number.isSafeInteger(value) && value >= 0 && value < previous.length) order.push(value);
        else throw Error("Unknown part index");
      }
    }
    const parts = readFormation({ order, data: delta.m }, previous);
    for (const row of delta.b || []) {
      const [index, tick, x, y, parent] = row;
      if (!Number.isSafeInteger(index) || index < 0 || index >= parts.length) throw Error("Unknown birth index");
      const part = { ...parts[index] };
      if (row.length === 1) delete part.birth;
      else if (row.length === 2) part.birth = row[1];
      else if (row.length === 4 || row.length === 5) {
        part.birth = { tick, x, y };
        if (row.length === 5) {
          if (typeof parent === "number") {
            if (!Number.isSafeInteger(parent) || !parts[parent]) throw Error("Unknown parent index");
            part.birth.parentId = parts[parent].id;
          } else part.birth.parentId = unpackPartId(parent);
        }
      } else throw Error("Invalid packed birth");
      parts[index] = part;
    }
    return parts;
  }
  function readFormation(delta, previous) {
    const aligned = delta.order ? delta.order.map(value => typeof value === "number" ? previous[value] : {
      id: value, x: 0, y: 0, mass: 0, radius: 0, mergeVersion: 0, mergeMs: 0, burnMs: 0,
    }) : previous;
    const parts = delta.data ? readMotion(delta.data, aligned) : aligned.slice();
    for (const [index, birth] of delta.births || []) {
      parts[index] = { ...parts[index] };
      if (birth === null) delete parts[index].birth;
      else parts[index].birth = birth;
    }
    return parts;
  }
  function readMotion(data, previous) {
    const integerMass = data[0] === "$";
    if (integerMass) data = data.slice(1);
    const grouped = data[0] === "~" || data[0] === "!";
    const bytes = base64Bytes(grouped ? data.slice(1) : data);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 0;
    function signed() {
      let bits = 0;
      for (let shift = 0; shift <= 28 && offset < bytes.length; shift += 7) {
        const byte = bytes[offset++];
        bits |= (byte & 127) << shift;
        if (byte < 128) return (bits >>> 1) ^ -(bits & 1);
      }
      throw Error("Invalid part movement");
    }
    const mixed = data[0] === "!", header = grouped ? bytes[offset++] : 0;
    if (mixed) offset += Math.ceil(previous.length / 8);
    const mergeDelta = header & 128 ? signed() : undefined;
    const result = previous.map((old, i) => {
      const explicit = !grouped || (mixed && (bytes[1 + (i >>> 3)] & (1 << (i & 7))));
      const mask = explicit ? bytes[offset++] : header & 127;
      if (mask === undefined || mask > 127) throw Error("Invalid part mask");
      if (!mask) return old;
      const part = { ...old };
      for (let k = 0; k < fieldUnits.length; k++) {
        if (!(mask & (1 << k))) continue;
        const key = partKeys[k];
        if (k === 2) {
          if (integerMass) {
            const value = old[key] + signed();
            if (!Number.isSafeInteger(old[key]) || !Number.isSafeInteger(value)) throw Error("Invalid part mass");
            part[key] = value;
            continue;
          }
          part[key] = view.getFloat64(offset, true);
          offset += 8;
          continue;
        }
        const delta = k === 5 && mergeDelta !== undefined ? mergeDelta : signed();
        part[key] = (Math.round(old[key] * fieldUnits[k]) + delta) / fieldUnits[k];
      }
      return part;
    });
    if (offset !== bytes.length) throw Error("Invalid part movement length");
    return result;
  }
  function reorderEntities(items, spans) {
    const original = [...items.values()], ordered = new Map();
    if (!Array.isArray(spans) || spans.length % 2 || spans.length > original.length * 2)
      throw Error("Invalid entity order");
    let remaining = original.length;
    for (let i = 0; i < spans.length; i += 2) {
      const start = spans[i], count = spans[i + 1];
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count) || start < 0 ||
          count < 1 || count > original.length - start || count > remaining)
        throw Error("Invalid entity span");
      remaining -= count;
      for (let j = start; j < start + count; j++) {
        const row = original[j];
        ordered.set(row.id, row);
      }
    }
    // At most original.length positions were read. Full size proves that each
    // original ID occurred exactly once, including across overlapping spans.
    if (ordered.size !== original.length) throw Error("Incomplete entity order");
    return ordered;
  }
  const noChanges = Object.freeze([]);
  const emptyDelta = Object.freeze({ removed: noChanges, upsert: noChanges });
  class Decoder {
    constructor() {
      this.players = new Map();
      this.food = new Map();
      this.projectiles = new Map();
      this.hazards = new Map();
      this.self = null;
    }
    entities(kind, delta) {
      const items = this[kind];
      for (const id of delta.removed) items.delete(id);
      for (const change of delta.upsert) {
        const value = { ...items.get(change.id), ...change };
        for (const key of value.unset || []) delete value[key];
        delete value.unset;
        items.set(change.id, value);
      }
      // Preserve snapshot/render order when shots are added before held swords.
      if (delta.spans) this[kind] = reorderEntities(items, delta.spans);
      else if (delta.ids) this[kind] = new Map(delta.ids.map((id) => [id, items.get(id)]));
      const ordered = [...this[kind].values()];
      if (delta.areas) {
        let last = -1;
        for (const area of delta.areas) {
          const [index, radius, x, y] = area;
          if (!Number.isSafeInteger(index) || index <= last || index >= ordered.length ||
              !Number.isFinite(radius) || !(area.length === 2 ||
              (area.length === 4 && Number.isFinite(x) && Number.isFinite(y))))
            throw Error("Invalid projectile area");
          const updated = { ...ordered[index], areaRadius: radius };
          if (area.length === 4) { updated.x = x; updated.y = y; }
          this[kind].set(updated.id, updated);
          ordered[index] = updated;
          last = index;
        }
      }
      if (delta.moves) {
        const bytes = base64Bytes(delta.moves);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        for (let i = 0; i < bytes.length; i += 18) {
          const index = view.getUint16(i, true), old = ordered[index];
          const moved = { ...old, x: view.getFloat64(i + 2, true), y: view.getFloat64(i + 10, true) };
          this[kind].set(old.id, moved);
          ordered[index] = moved;
        }
      }
      return ordered;
    }
    decode(packet) {
      // q identifies a v17 frame. Empty sections still describe the current room.
      const sparse = Object.hasOwn(packet, "q");
      if (sparse) {
        const { q, h, c, ...full } = packet;
        if (full.events != null) full.events = unpackEventBatch("events", full.events);
        if (full.audioEvents != null) full.audioEvents = unpackEventBatch("audioEvents", full.audioEvents);
        if (full.visualEvents != null) full.visualEvents = unpackEventBatch("visualEvents", full.visualEvents);
        if (h !== undefined && c !== undefined) {
          if (h !== 0) this.roomHeader = h;
          else if (!this.roomHeader || full.stateReset) throw Error("Missing arena header");
          full.playerCount = c;
          const header = this.roomHeader;
          if (header.v !== undefined) full.serverVersion = header.v;
          if (header.b !== undefined) full.backgroundId = header.b;
          if (header.w !== undefined) full.world = { width: header.w, height: header.h };
        } else {
          if (h !== undefined) full.h = h;
          if (c !== undefined) full.c = c;
        }
        full.stateSequence = q;
        full.events ??= [];
        full.audioEvents ??= [];
        full.visualEvents ??= [];
        full.foodDelta ??= emptyDelta;
        full.projectilesDelta ??= emptyDelta;
        full.hazardsDelta ??= emptyDelta;
        packet = full;
      }
      if (packet.stateReset) {
        this.players.clear(); this.food.clear(); this.projectiles.clear(); this.hazards.clear();
        this.sortedPlayerIds = null;
        this.self = null;
      }
      if (!packet.playersDelta) return packet;
      const upsert = [];
      for (const id of packet.foodDelta?.removed || []) this.food.delete(id);
      for (const row of packet.foodDelta?.upsert || []) {
        const orb = { ...(row[3] ? unpackFoodMetadata(row[3]) : this.food.get(row[0])), id: row[0], x: row[1], y: row[2] };
        this.food.set(orb.id, orb);
        upsert.push(orb);
      }
      if (packet.foodDelta?.moves) {
        const moves = packet.foodDelta.moves;
        const bytes = base64Bytes(moves);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        for (let i = 0; i < bytes.length; i += 8) {
          const id = "e" + view.getUint32(i, true).toString(36);
          const orb = {
            ...this.food.get(id),
            id,
            x: view.getUint16(i + 4, true) / 10,
            y: view.getUint16(i + 6, true) / 10,
          };
          this.food.set(id, orb);
          upsert.push(orb);
        }
      }
      if (packet.foodDelta?.relativeMoves) readFoodMotion(packet.foodDelta.relativeMoves, this.food, upsert);
      // Ordinals describe the visible set before this packet, including departures.
      const previousIds = packet.playersDelta.refs ? (this.sortedPlayerIds ??= [...this.players.keys()].sort()) : null;
      for (const value of packet.playersDelta.removed) {
        const id = previousIds ? resolvePlayerId(value, previousIds) : value;
        this.players.delete(id);
        this.sortedPlayerIds = null;
      }
      for (const row of packet.playersDelta.upsert) {
        const change = unpackPlayerChange(row, previousIds, this.players);
        const prior = this.players.get(change.id);
        if (!prior) this.sortedPlayerIds = null;
        const value = { ...prior, ...change };
        for (const key of value.unset || []) delete value[key];
        delete value.unset;
        if (typeof change.parts === "string")
          value.parts = readMotion(change.parts, this.players.get(change.id).parts);
        else if (change.parts && typeof change.parts.m === "string")
          value.parts = readCompactFormation(change.parts, prior?.parts || []);
        else if (change.parts && typeof change.parts.data === "string")
          value.parts = readFormation(change.parts, this.players.get(change.id)?.parts || []);
        else if (change.parts && !Array.isArray(change.parts))
          value.parts = unpackParts(change.parts, this.players.get(change.id)?.parts || []);
        else if (change.parts)
          value.parts = change.parts.map((row) => ({
            id: row[0],
            x: row[1],
            y: row[2],
            mass: row[3],
            radius: row[4],
            mergeVersion: row[5],
            mergeMs: row[6],
            burnMs: row[7],
            ...(row[8] ? { birth: row[8] } : {}),
          }));
        this.players.set(change.id, value);
      }
      const state = sparse ? packet : { ...packet };
      state.players = this.withSelf(packet);
      if (packet.projectilesDelta) state.projectiles = this.entities("projectiles", packet.projectilesDelta);
      if (packet.hazardsDelta) state.hazards = this.entities("hazards", packet.hazardsDelta);
      if (packet.foodDelta) state.etherDelta = { removed: packet.foodDelta.removed, upsert };
      if (packet.stateReset) state.ether = [...this.food.values()];
      return state;
    }
  }
  // Overlay the owner's HUD without mutating the shared baseline or older
  // frames retained by interpolation. Opponents need only the public state.
  Decoder.prototype.withSelf = function (packet) {
    if (Object.hasOwn(packet, "selfDelta")) {
      const delta = packet.selfDelta;
      if (!delta) this.self = null;
      else {
        this.self = { ...(this.self?.id === delta.id ? this.self : {}), ...delta };
        for (const key of this.self.unset || []) delete this.self[key];
        delete this.self.unset;
      }
    }
    return [...this.players.values()].map(player =>
      player.id === this.self?.id ? { ...player, ...this.self } : player);
  };
  function mergeProfile(profile, patch) {
    if (!profile || !patch || profile.id !== patch.id || patch.revision < profile.revision)
      return profile;
    return {
      ...profile,
      ...patch,
      ...(patch.easter ? { easter: { ...profile.easter, ...patch.easter } } : {}),
      progress: { ...profile.progress, ...patch.progress },
    };
  }
  return { PROTOCOL, SCHEMA_PROTOCOL, PLAYER_SCHEMA_PROTOCOL, FOOD_MOTION_PROTOCOL, PLAYER_REF_PROTOCOL, EFFECT_TIMER_PROTOCOL, GROUPED_MOTION_PROTOCOL, ENTITY_ORDER_PROTOCOL, PROJECTILE_AREA_PROTOCOL, SPARSE_FRAME_PROTOCOL, ROOM_HEADER_PROTOCOL, EVENT_ROW_PROTOCOL, PART_BIRTH_PROTOCOL, INTEGER_MASS_PROTOCOL, LIFE_PROFILE_PROTOCOL, PRIVATE_STATE_PROTOCOL, HUD_PROTOCOL, MOTION_PROTOCOL, PRESENTATION_PROTOCOL, ENTITY_PROTOCOL, LEGACY_PROTOCOL, playerKeys, packEventJson, packEffects, effectTimerDelta, unpackEffects, unpackPlayerChange, playerWireFields, resolvePlayerId, packFoodMetadata, unpackFoodMetadata, packPlayer, partDelta, motionDelta, formationDelta, foodCoordinateBase, writeSigned, Decoder, mergeProfile };
});
