"use strict";
const {serialize, deserialize} = require("node:v8");
const {deflateRawSync, inflateRawSync} = require("node:zlib");
const {capture, restore} = require("./arena-image");

// Only the private, authenticated simulation channel carries these images.
// Never accept them from browser messages. Keep one committed image per room.
const maxBytes = 4 * 1024 * 1024;
function encodeRoom(room, at, arena = room.arena, casts = room.casts?.metrics.applied || 0) {
  const bytes = serialize({version: 1, roomId: room.id, epoch: room.epoch, sequence: room.seq,
    at, tick: room.tickNo, casts, progressSecond: room.progressSecond,
    state: capture(arena)});
  if (bytes.length > maxBytes) throw Error("Room checkpoint exceeds the relay budget");
  return deflateRawSync(bytes, {level: 1}).toString("base64");
}
function decodeRoom(value, cursor, appliedCount, roomId) {
  if (typeof value !== "string" || !value.length || value.length > Math.ceil(maxBytes / 3) * 4)
    throw Error("Invalid room checkpoint size");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length > maxBytes) throw Error("Room checkpoint exceeds the relay budget");
  const data = deserialize(inflateRawSync(bytes, {maxOutputLength: maxBytes}));
  if (data.version !== 1 || data.roomId !== roomId || data.epoch !== cursor.epoch ||
      data.sequence !== cursor.sequence || data.casts !== appliedCount ||
      !Number.isFinite(data.at) || data.at < 0 || !Number.isSafeInteger(data.tick) || data.tick < 1)
    throw Error("Room image differs from committed gameplay");
  return {at: data.at, room: {id: roomId, progressSecond: data.progressSecond,
    arena: restore(data.state, Math.random, Math.random)}};
}
module.exports = {encodeRoom, decodeRoom};
