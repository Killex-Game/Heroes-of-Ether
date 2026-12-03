"use strict";
const fs = require("node:fs");

// A sealed WAL is immutable. For an active WAL, replay only commits that
// were complete at open. Never decode a partial UTF-8 character separately.
function readJournalLines(file, onLine, rejectIncomplete) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    if (!size) return 0;
    const block = Buffer.allocUnsafe(Math.min(size, 256 * 1024));
    function readAt(start, length) {
      for (let filled = 0; filled < length;) {
        const n = fs.readSync(fd, block, filled, length - filled, start + filled);
        if (!n) throw Error("Profile journal shortened during replay");
        filled += n;
      }
      return block.subarray(0, length);
    }

    // Validate a sealed tail before applying any entries. A torn active
    // append can span many blocks, so locate its boundary without retaining it.
    let end = size, loadedAt, bytes;
    while (end > 0) {
      loadedAt = Math.max(0, end - block.length);
      bytes = readAt(loadedAt, end - loadedAt);
      const newline = bytes.lastIndexOf(10);
      if (newline !== bytes.length - 1 && rejectIncomplete) rejectIncomplete();
      if (newline >= 0) { end = loadedAt + newline + 1; break; }
      end = loadedAt;
    }

    const firstChunk = loadedAt === 0 ? bytes : null;
    if (firstChunk && end <= firstChunk.length) {
      for (const line of firstChunk.toString("utf8", 0, end).split("\n")) {
        if (line) onLine(line);
      }
      return end;
    }
    let fragments = [];
    for (let pos = 0; pos < end;) {
      const length = Math.min(block.length, end - pos);
      const chunk = readAt(pos, length);
      let start = 0;
      for (let nl = chunk.indexOf(10); nl >= 0; nl = chunk.indexOf(10, start)) {
        if (fragments.length) {
          fragments.push(chunk.subarray(start, nl));
          onLine(Buffer.concat(fragments).toString("utf8"));
          fragments = [];
        } else if (nl > start) {
          onLine(chunk.toString("utf8", start, nl));
        }
        start = nl + 1;
      }
      if (start < length) fragments.push(Buffer.from(chunk.subarray(start)));
      pos += length;
    }
    return end;
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { readJournalLines };
