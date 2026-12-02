"use strict";
const tables = require("../profiles/immutable-table-delta");
const compare = (a,b) => b.score-a.score || b.secondary-a.secondary || a.id.localeCompare(b.id);
function position(rows,row) {
  let low=0, high=rows.length;
  while(low<high) {
    const mid=low+Math.floor((high-low)/2);
    if(compare(rows[mid],row)<0) low=mid+1;
    else high=mid;
  }
  return low;
}
function rank(rows,row) {
  if(!row)return 0;
  const i=position(rows,row);
  return rows[i]?.id===row.id ? i+1 : 0;
}
// Hold only sortable columns and lookup keys. Identity, online status and
// search names come from the current profile table when a page is requested.
class PlayerRankingIndex {
  constructor(limit=3){this.boards=new Map();this.limit=limit;}
  read(board,table,project,committed) {
    // In-memory stores can expose rows for direct editing. Only the journal
    // commits copy-on-write profile replacements with reliable provenance.
    const tracked=committed && tables.isTracked(table), cached=tracked && this.boards.get(board);
    const previous=cached?.table?.deref();
    const changes=previous ? tables.changedKeys(previous,table) : null;
    let rows;
    if(changes===null){
      rows=[];
      for(const key of Object.keys(table)){
        const row=project(table[key],key);
        if(row)rows.push(row);
      }
      rows.sort(compare);
    }else{
      rows=cached.rows;
      const edits=[];
      for(const key of changes){
        const old=previous[key] && project(previous[key],key);
        const next=table[key] && project(table[key],key);
        if(old && next && old.id===next.id && old.score===next.score && old.secondary===next.secondary)continue;
        if(old || next)edits.push({old,next});
      }
      if(edits.length>12){
        const replaced=new Set(edits.filter(e=>e.old).map(e=>e.old.key));
        rows=rows.filter(row=>!replaced.has(row.key));
        for(const {next} of edits)if(next)rows.push(next);
        rows.sort(compare);
      }else{
        // A session rotation can move the same player to a new table key.
        // Remove all old keys before a new row with the same rank is inserted.
        for(const {old} of edits)if(old)rows.splice(position(rows,old),1);
        for(const {next} of edits)if(next)rows.splice(position(rows,next),0,next);
      }
    }
    if(tracked){
      this.boards.delete(board);
      this.boards.set(board,{table:new WeakRef(table),rows});
      if(this.boards.size>this.limit)this.boards.delete(this.boards.keys().next().value);
    }
    return rows;
  }
}
module.exports={PlayerRankingIndex,rank};
