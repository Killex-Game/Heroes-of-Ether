'use strict';
// Physics owns mutable positions (vortex also moves natural food). The network
// owns immutable value snapshots; a retained snapshot must not move next tick.
const natural=new WeakMap();
// A frozen wrapper can still contain getters or mutable child objects.
function immutableRecord(value, keys = Object.keys(value)) {
  // Array JSON also reads non-enumerable indices. Only records use this path.
  return Object.isFrozen(value) && !Array.isArray(value) && keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    const item = descriptor.value;
    return 'value' in descriptor && (item === null ||
      (typeof item !== 'object' && typeof item !== 'function'));
  });
}
function createNatural(row){natural.set(row,null);return row;}
function snapshotNatural(row){
  const previous=natural.get(row);
  if(previous===undefined)return structuredClone(row);
  if(previous && Object.is(previous.x,row.x) && Object.is(previous.y,row.y) &&
      Object.is(previous.id,row.id) && Object.is(previous.value,row.value) &&
      Object.is(previous.radius,row.radius) && Object.is(previous.color,row.color) && previous.artValue===row.artValue)return previous;
  const snapshot=Object.freeze({id:row.id,x:row.x,y:row.y,value:row.value,radius:row.radius,color:row.color,...(row.artValue!==undefined?{artValue:row.artValue}:{})});
  natural.set(row,snapshot);return snapshot;
}
module.exports={createNatural,snapshotNatural,immutableRecord};
