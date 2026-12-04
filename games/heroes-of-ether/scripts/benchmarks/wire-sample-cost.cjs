'use strict';
// Offline, synthetic packets only. Values are counted separately from object
// keys/punctuation; nested details must not be added again to the total.
const fs = require('node:fs'), path = require('node:path');
const { playerWireFields } = require('../../public/shared/arena-wire');
const bytes = value => Buffer.byteLength(JSON.stringify(value));

function fieldsOnWire(row) {
  if (!Array.isArray(row) || typeof row[0] === 'string') return playerWireFields(row);
  // Ordinals address a previous roster. Its names and ordering are unnecessary
  // for attribution. Charge the ordinal that the sender actually transmitted.
  const id = row[0];
  if (!Number.isSafeInteger(id) || id < 0) throw Error('Invalid player reference');
  const fields = playerWireFields(['', ...row.slice(1)]);
  fields.id = id;
  return fields;
}

function partFormat(parts) {
  if (typeof parts === 'string')
    return parts.startsWith('~') || parts.startsWith('!') ? 'groupedMotion' : 'motion';
  if (Array.isArray(parts)) return 'full';
  return Object.hasOwn(parts, 'data') ? 'formation' : 'fieldDeltas';
}

class PacketCost {
  packets = 0;
  packetBytes = 0;
  valueBytes = 0;
  playerUpdates = 0;
  foodMetadataRows = 0;
  schemaMaskBytes = 0;
  fields = new Map();
  playerFields = new Map();
  foodFields = new Map();
  partFormats = new Map();
  formationFields = new Map();

  add(packet, wireBytes) {
    if (!packet || packet.type !== 'state') throw Error('Expected a synthetic state packet');
    this.packets++;
    this.packetBytes += wireBytes ?? bytes(packet);
    for (const [key, value] of Object.entries(packet))
      this.valueBytes += countValue(this.fields, key, value);
    for (const row of packet.playersDelta?.upsert || []) {
      this.playerUpdates++;
      if (Array.isArray(row)) this.schemaMaskBytes += bytes(row[1]);
      for (const [key, value] of Object.entries(fieldsOnWire(row))) {
        const size = countValue(this.playerFields, key, value);
        if (key !== 'parts' || value == null) continue;
        const format = partFormat(value);
        this.partFormats.set(format, (this.partFormats.get(format) || 0) + size);
        if (format === 'formation')
          for (const [field, section] of Object.entries(value)) countValue(this.formationFields, field, section);
      }
    }
    for (const [key, value] of Object.entries(packet.foodDelta || {}))
      countValue(this.foodFields, key, value);
    for (const row of packet.foodDelta?.upsert || []) if (row[3]) this.foodMetadataRows++;
  }

  report() {
    return {
      packets:this.packets, packetBytes:this.packetBytes, valueBytes:this.valueBytes,
      keyAndSyntaxBytes:this.packetBytes - this.valueBytes, fields:Object.fromEntries(this.fields),
      playerFields:Object.fromEntries(this.playerFields), foodFields:Object.fromEntries(this.foodFields),
      playerUpdates:this.playerUpdates, foodMetadataRows:this.foodMetadataRows, schemaMaskBytes:this.schemaMaskBytes,
      partFormats:Object.fromEntries(this.partFormats), formationFields:Object.fromEntries(this.formationFields),
    };
  }
}

function countValue(totals, key, value) {
  const size = bytes(value);
  totals.set(key, (totals.get(key) || 0) + size);
  return size;
}

function analyze(packets) {
  const cost = new PacketCost();
  for (const packet of packets) cost.add(packet);
  return cost.report();
}

function main(directory) {
  if (!directory) throw Error('Usage: node scripts/benchmarks/wire-sample-cost.cjs SYNTHETIC_WIRE_DIRECTORY');
  const reports = fs.readdirSync(directory).filter(name => name.endsWith('.ndjson')).sort().map(name => {
    const source = fs.readFileSync(path.join(directory,name),'utf8');
    const packets = source.split(/\r?\n/).filter(line=>line.trim()).map(JSON.parse);
    return {file:name,...analyze(packets)};
  });
  if (!reports.length) throw Error('No captured packets');
  return {scope:'Bounded offline samples, not all traffic, latency or maximum CCU',
    byteUnit:'UTF-8, serialized JSON; excludes WebSocket/TLS/IP overhead',reports};
}
if (require.main === module) console.log(JSON.stringify(main(process.argv[2]),null,2));
module.exports = {analyze, main, fieldsOnWire, partFormat, PacketCost};
