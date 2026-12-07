"use strict";
const {Pool}=require('pg'),{randomUUID}=require('node:crypto');
const {gunzipSync}=require('node:zlib');
const {isDeepStrictEqual}=require('node:util');
const {unpack,hashParsed}=require('./state-snapshot');
const {connection,validSchema,safeError}=require('./postgresql-config');
const {gzipDocumentValue}=require('./snapshot-builder');
const fail=code=>{throw Object.assign(Error(code),{code});};
function compatible(remote,local,sourceId){
 if(!remote||remote.version!==1||remote.sourceId!==sourceId)fail('PG_SOURCE_MISMATCH');
 if(local.revision<remote.revision)fail('PG_CLOUD_AHEAD');
 if(local.revision===remote.revision&&local.worldHash!==remote.worldHash)fail('PG_DIVERGED');
 if(local.chatRevision<(remote.chatRevision||0))fail('PG_CHAT_CLOUD_AHEAD');
 if(remote.chatHash&&local.chatRevision===remote.chatRevision&&local.chatHash!==remote.chatHash)fail('PG_CHAT_DIVERGED');
}
function encode(doc){return {_id:doc._id,value:gzipDocumentValue(doc),hash:doc.hash,chunked:!!doc.chunked};}
function parseRow(row){
 if(typeof row.id!=='string'||!Buffer.isBuffer(row.value)||!/^[a-f0-9]{64}$/.test(row.hash))fail('PG_CORRUPT_DOCUMENT');
 let value;try{value=JSON.parse(gunzipSync(row.value,{maxOutputLength:32*1024*1024}).toString('utf8'));}catch{fail('PG_CORRUPT_DOCUMENT');}
 return {_id:row.id,value,hash:row.hash,...(row.chunked?{chunked:true}:{})};
}
function decode(row){
 const doc=parseRow(row);
 if(hashParsed(doc.value)!==doc.hash)fail('PG_CHECKSUM_FAILED');
 return doc;
}
function differences(previous,next){
 const writes=[],deletes=[];
 for(const [id,doc]of next.docs){const old=previous?.docs.get(id);if(old?.hash!==doc.hash||!!old.chunked!==!!doc.chunked)writes.push(encode(doc));}
 for(const id of previous?.docs.keys()||[])if(!next.docs.has(id))deletes.push(id);
 return {writes,deletes,payloadBytes:writes.reduce((n,d)=>n+d.value.length,0)};
}
function compact(snapshot){
 return {...snapshot,docs:new Map([...snapshot.docs].map(([id,doc])=>[id,{_id:id,hash:doc.hash,chunked:!!doc.chunked}]))};
}
function sameSnapshot(a,b){
 return a.digest===b.digest&&a.revision===b.revision&&a.worldHash===b.worldHash&&
  a.chatRevision===b.chatRevision&&a.chatHash===b.chatHash&&a.documentFormat===b.documentFormat&&a.chatFormat===b.chatFormat;
}
function notify(observer,value){
 try{observer?.(value);}catch{/* Optional diagnostics must not affect a verified save. */}
}
class PostgreSQLState{
 constructor(config,{pool}={}){
  if(!validSchema(config.schema))fail('PG_CONFIG');
  this.config=config;this.writer=config.writerId||randomUUID();this.pool=pool||new Pool(connection(config));
  this.pool.on?.('error',()=>{});
  this.table='"'+config.schema+'"';this.metrics=require('./database-metrics').observeDatabase();
  this.client={connect:()=>this.pool.query('SELECT 1'),close:()=>this.pool.end()};
 }
 async transaction(fn,{readOnly=false}={}){
  const c=await this.pool.connect();let broken=false,connectionError=null;
  // pg-pool removes its idle listener while a client is checked out. A
  // socket closure can reject the query AND separately emit a client error.
  const disconnected=error=>{connectionError=error;broken=true;};
  c.on?.('error',disconnected);
  try{
   await c.query(readOnly?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY':'BEGIN');
   await c.query("SET LOCAL statement_timeout='20s'");await c.query("SET LOCAL lock_timeout='5s'");
   await c.query("SET LOCAL idle_in_transaction_session_timeout='30s'");
   const result=await fn(c);await c.query('COMMIT');
   if(connectionError)throw connectionError;
   return result;
  }catch(error){
   const connectionFailure=safeError(error)==='PG_CONNECTION_FAILED';
   if(connectionFailure)broken=true;
   if(!broken)try{await c.query('ROLLBACK');}catch{broken=true;}
   if(connectionError&&(error===connectionError||connectionFailure))
    throw Object.assign(new Error('PostgreSQL connection closed',{cause:connectionError}),{code:'PG_CONNECTION_FAILED'});
   throw error;
  }finally{c.release(broken);c.off?.('error',disconnected);}
 }
 async manifest(c,lock=false){
  return (await c.query(`SELECT document FROM ${this.table}.metadata WHERE id='state'${lock?' FOR UPDATE':''}`)).rows[0]?.document;
 }
 async read(onPhase){
  return this.metrics.run('read',async()=>{
   notify(onPhase,'remote_read');
   const {manifest,documents}=await this.transaction(async c=>{
    const manifest=await this.manifest(c);if(!manifest)fail('PG_NOT_INITIALIZED');
    const documents=[];let after='';
    for(;;){const rows=(await c.query(`SELECT id,value,hash,chunked FROM ${this.table}.state WHERE id>$1 ORDER BY id LIMIT 64`,[after])).rows;if(!rows.length)break;
     documents.push(...rows);after=rows.at(-1).id;}
    return {manifest,documents};
   },{readOnly:true});
   // The repeatable-read transaction ends as soon as its compressed rows are
   // copied. Release each buffer as it is decoded. The shared restore path
   // verifies each physical row once, then verifies the logical world and chat.
   notify(onPhase,'remote_verify');
   for(let i=0;i<documents.length;i++)documents[i]=parseRow(documents[i]);
   return unpack(documents,manifest,'PG_CHECKSUM_FAILED',hashParsed);
  });
 }
 async put(c,docs){
  const maxBytes=1024*1024;
  for(let start=0;start<docs.length;){
   let end=start,bytes=0;
   while(end<docs.length && end-start<32){
    const size=docs[end].value.length;
    if(end>start && bytes+size>maxBytes)break;
    bytes+=size;end++;
   }
   const batch=docs.slice(start,end),values=[];
   start=end;
   const tuples=batch.map((d,index)=>{values.push(d._id,d.value,d.hash,d.chunked);return '('+[1,2,3,4].map(n=>'$'+(index*4+n)).join(',')+')';});
   await c.query(`INSERT INTO ${this.table}.state(id,value,hash,chunked) VALUES ${tuples.join(',')} ON CONFLICT(id) DO UPDATE SET value=EXCLUDED.value,hash=EXCLUDED.hash,chunked=EXCLUDED.chunked`,values);
  }
 }
 async initialize(snapshot){
  // A migration creates a new schema atomically and never overwrites one.
  const docs=[...snapshot.docs.values()].map(encode);
  const manifest={_id:'state',version:1,sourceId:this.config.sourceId,generation:1,revision:snapshot.revision,
   documentFormat:snapshot.documentFormat,chatFormat:snapshot.chatFormat,chatRevision:snapshot.chatRevision,
   chatHash:snapshot.chatHash,digest:snapshot.digest,worldHash:snapshot.worldHash,updatedAt:new Date().toISOString()};
  await this.transaction(async c=>{
   const exists=(await c.query('SELECT 1 FROM pg_namespace WHERE nspname=$1',[this.config.schema])).rows.length;
   if(exists)fail('PG_SCHEMA_NOT_EMPTY');
   await c.query(`CREATE SCHEMA ${this.table}`);
   await c.query(`CREATE TABLE ${this.table}.state(id text PRIMARY KEY,value bytea NOT NULL,hash text NOT NULL CHECK(hash ~ '^[a-f0-9]{64}$'),chunked boolean NOT NULL)`);
   await c.query(`CREATE TABLE ${this.table}.metadata(id text PRIMARY KEY CHECK(id='state'),document jsonb NOT NULL)`);
   await this.put(c,docs);
   await c.query(`INSERT INTO ${this.table}.metadata(id,document) VALUES('state',$1::jsonb)`,[JSON.stringify(manifest)]);
  });
  const verified=await this.read();if(verified.snapshot.digest!==snapshot.digest)fail('PG_CHECKSUM_FAILED');return verified;
 }
 async verifiedIndex(onPhase){
  const {manifest,snapshot}=await this.read(onPhase);
  return {manifest,snapshot:compact(snapshot)};
 }
 async acquire(local,onPhase){
  const remote=await this.verifiedIndex(onPhase);
  // The worker can defer reading the local world until the verified cloud
  // world and decoded documents are eligible for collection.
  notify(onPhase,'local_verify');
  compatible(remote.manifest,typeof local==='function'?local():local,this.config.sourceId);
  notify(onPhase,'writer_claim');
  const acquired=await this.transaction(async c=>{
   const current=await this.manifest(c,true);if(!isDeepStrictEqual(current,remote.manifest))fail('PG_CONCURRENT_WRITE');
   const now=Number((await c.query('SELECT extract(epoch from clock_timestamp())*1000 AS now')).rows[0].now);
   if(current.writer&&current.writer!==this.writer&&Date.parse(current.leaseUntil)>=now)fail('PG_WRITER_BUSY');
   const value={...current,writer:this.writer,leaseUntil:new Date(now+120000).toISOString()};
   await c.query(`UPDATE ${this.table}.metadata SET document=$1::jsonb WHERE id='state'`,[JSON.stringify(value)]);return value;
  });
  this.previous=remote.snapshot;this.manifestValue=acquired;return {revision:acquired.revision,generation:acquired.generation};
 }
 prepare(next){compatible(this.manifestValue,next,this.config.sourceId);this.prepared={previous:this.previous,next,...differences(this.previous,next)};}
 async sync(next){
  const save=async()=>{
   if(this.pending&&!sameSnapshot(this.pending,next))await this.writeSnapshot(this.pending);
   return this.writeSnapshot(next);
  };
  try{return await save();}catch(error){
   if(safeError(error)!=='PG_CONNECTION_FAILED')throw error;
   notify(this.onRetry,error);
   // One retry per sync command, even when draining an older
   // pending snapshot. Each transaction rechecks the locked manifest first.
   return save();
  }
 }
 async writeSnapshot(next){
  compatible(this.manifestValue,next,this.config.sourceId);this.pending=next;
  const batch=this.prepared?.previous===this.previous&&this.prepared.next===next?this.prepared:differences(this.previous,next);this.prepared=null;
  const base=this.manifestValue;
  const updated=await this.metrics.run('write',()=>this.transaction(async c=>{
   const current=await this.manifest(c,true);
   if(current?.sourceId!==this.config.sourceId||current.writer!==this.writer)fail('PG_WRITER_LOST');
   // Lost COMMIT acknowledgements must not replay a saved revision.
   if(current.generation===base.generation+1&&current.version===base.version&&sameSnapshot(current,next))return current;
   if(!isDeepStrictEqual(current,base))fail('PG_CONCURRENT_WRITE');
   await this.put(c,batch.writes);
   if(batch.deletes.length)await c.query(`DELETE FROM ${this.table}.state WHERE id=ANY($1::text[])`,[batch.deletes]);
   const now=Number((await c.query('SELECT extract(epoch from clock_timestamp())*1000 AS now')).rows[0].now);
   const value={...base,generation:base.generation+1,revision:next.revision,documentFormat:next.documentFormat,
    chatFormat:next.chatFormat,chatRevision:next.chatRevision,chatHash:next.chatHash,digest:next.digest,
    worldHash:next.worldHash,updatedAt:new Date(now).toISOString(),writer:this.writer,leaseUntil:new Date(now+120000).toISOString()};
   await c.query(`UPDATE ${this.table}.metadata SET document=$1::jsonb WHERE id='state'`,[JSON.stringify(value)]);return value;
  }));
  this.previous=compact(next);this.manifestValue=updated;this.pending=null;
  return {revision:next.revision,generation:updated.generation,changedDocuments:batch.writes.length+batch.deletes.length,payloadBytes:batch.payloadBytes,syncedAt:Date.now()};
 }
 async close(){
  try{if(this.manifestValue)await this.transaction(async c=>{
   const current=await this.manifest(c,true);if(current?.writer!==this.writer)return;
   delete current.writer;delete current.leaseUntil;
   await c.query(`UPDATE ${this.table}.metadata SET document=$1::jsonb WHERE id='state'`,[JSON.stringify(current)]);
  });}finally{await this.pool.end();}
 }
}
module.exports={PostgreSQLState,encode,decode,differences,compatible};
