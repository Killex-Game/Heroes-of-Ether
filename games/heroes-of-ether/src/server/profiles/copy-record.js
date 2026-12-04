"use strict";
const { keysForCopy } = require("./immutable-table-delta");
// Persisted JSON names are data, including names also used by Object.prototype.
function setField(record, name, value) {
  if (name === "__proto__") {
    Object.defineProperty(record, name, { value, writable: true, enumerable: true, configurable: true });
  } else record[name] = value;
}
function assignFields(record, fields) {
  if (Object.hasOwn(fields, "__proto__")) {
    for (const [name, value] of Object.entries(fields)) setField(record, name, value);
  } else Object.assign(record, fields);
}
// Preserve object-spread semantics without V8's costly generic CopyDataProperties
// path on large dictionary-mode profile tables. Values remain shared; callers
// still replace individual immutable rows rather than mutate earlier snapshots.
function copyRecord(source) {
  const keys = keysForCopy(source);
  // Large profile tables are dictionary records. Populate them without a
  // prototype first, then restore the public spread-compatible prototype.
  // Small records keep the old path, which measured faster for 35 entries.
  const large = keys.length >= 128;
  const next = large ? Object.create(null) : {};
  for (const key of keys) setField(next, key, source[key]);
  for (const key of Object.getOwnPropertySymbols(source))
    if (Object.prototype.propertyIsEnumerable.call(source, key)) next[key] = source[key];
  return large ? Object.setPrototypeOf(next, Object.prototype) : next;
}
module.exports = { copyRecord, setField, assignFields };
