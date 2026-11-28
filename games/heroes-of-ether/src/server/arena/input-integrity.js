"use strict";
const commands = new Set(["move", "stop", "split", "feed", "setTurbo", "useBooster", "usePetBooster", "useAccessoryBooster"]);
// These are exclusively server-owned fields, never sent by any supported
// client command. Timing, repeated clicks and cooldown rejections are NOT proof.
const serverFields = new Set(["mass", "radius", "speed", "vx", "vy", "velocity", "position",
  "parts", "effects", "effectStrengths", "protectedUntil", "shieldReadyAt", "shieldCooldowns",
  "boosterReadyAt", "boosterItemReadyAt", "boosterCooldownMs", "boosterCooldowns"]);
function inspect(message) {
  if (!message || typeof message !== "object" || Array.isArray(message) || !commands.has(message.type)) return null;
  let fields;
  for (const key in message) if (Object.hasOwn(message, key) && serverFields.has(key)) (fields ||= []).push(key);
  // Store bounded field names only; raw packets may contain personal data.
  return fields ? { kind: "server-state-in-command", command: message.type, fields: fields.sort() } : null;
}
function validate(record) {
  const e = record.integrityEvidence;
  if (!e || e.kind !== "server-state-in-command" || !commands.has(e.command) || !Array.isArray(e.fields) ||
      !e.fields.length || e.fields.length > serverFields.size || new Set(e.fields).size !== e.fields.length ||
      e.fields.some(k => !serverFields.has(k)) || record.version !== 1 || !/^[a-f0-9-]{36}$/.test(record.id || "") ||
      !Number.isSafeInteger(record.createdAt) || record.createdAt < 0 || record.features !== null || record.modelReady !== false ||
      record.modelScore !== null || !Array.isArray(record.windows) || record.windows.length || !["new","confirmed","dismissed"].includes(record.status) ||
      (record.status !== "new" && (!Number.isSafeInteger(record.reviewedAt) || record.reviewedAt < record.createdAt || typeof record.reviewedBy !== "string" || typeof record.reviewReason !== "string" || record.reviewReason.length>500)))
    throw Error("Повреждена отметка Kill о команде арены.");
}
module.exports = { inspect, validate };
