"use strict";

// A v4 motion row holds an optional centre, cell tuples, then an optional
// status patch. Coordinates and cell dimensions are already rounded to tenths.
function appendUnsigned(bytes, value) {
  while (value >= 128) {
    bytes.push((value & 127) | 128);
    value >>>= 7;
  }
  bytes.push(value);
}

function appendDifference(bytes, value, previous = 0) {
  const scaled = Math.round(value * 10), base = Math.round(previous * 10);
  if (scaled / 10 !== value || base / 10 !== previous ||
      Math.abs(scaled) > 100000000 || Math.abs(base) > 100000000) return false;
  const difference = scaled - base;
  appendUnsigned(bytes, difference < 0 ? -2 * difference - 1 : 2 * difference);
  return true;
}

function packPlayerMotion(update, previousParts) {
  const rows = update.players;
  if (rows.length < 2) return update;
  const bytes = [], statuses = [];
  appendUnsigned(bytes,rows.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], centered = Array.isArray(row[0]), index = centered ? 0 : 2;
    const parts = row[index], old = previousParts[i] || [];
    appendUnsigned(bytes, parts.length * 2 + (centered ? 0 : 1));
    if (!centered && (!appendDifference(bytes, row[0], old[0]?.[0]) ||
                      !appendDifference(bytes, row[1], old[0]?.[1]))) return update;
    for (let j = 0; j < parts.length; j++) {
      const change = parts[j];
      if (change === 0) {
        bytes.push(0);
        continue;
      }
      if (change.length !== 2 && change.length !== 4) return update;
      bytes.push(change.length / 2);
      for (let k = 0; k < change.length; k++) {
        if (!appendDifference(bytes, change[k], old[j]?.[k])) return update;
      }
    }
    if (row.length > index + 1) statuses.push(i, row[index + 1]);
  }
  const { players, ...fields } = update;
  fields.bodies = Buffer.from(bytes).toString("base64");
  if (statuses.length) fields.bodyStatuses = statuses;
  return fields;
}

module.exports = { packPlayerMotion };
