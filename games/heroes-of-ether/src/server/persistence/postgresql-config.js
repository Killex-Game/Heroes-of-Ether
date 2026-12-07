"use strict";
const fs=require('node:fs'),path=require('node:path'),{parseEnv}=require('node:util');
const fail=()=>{throw Object.assign(Error('Invalid PostgreSQL configuration'),{code:'PG_CONFIG'});};
// PostgreSQL identifiers have a 63-byte limit. The permitted names here are ASCII.
function validSchema(name) {
 return typeof name === 'string' && name.length <= 63 && /^heroether(?:_test_[a-z0-9_]+)?$/.test(name);
}
function loadConfig(root){
 const file=path.join(root,'config/postgresql.local.json');if(!fs.existsSync(file))return null;
 const c=JSON.parse(fs.readFileSync(file,'utf8'));
 if (!c || typeof c !== 'object' || Array.isArray(c)) fail();
 if (c.enabled === false || c.enabled === undefined) return null;
 if (c.enabled !== true) fail();
 if(typeof c.credentialsFile !== 'string' || !path.isAbsolute(c.credentialsFile) ||
   typeof c.caFile !== 'string' || !path.isAbsolute(c.caFile) ||
   typeof c.host!=='string'||!c.host||!Number.isInteger(c.port)||c.port<1||c.port>65535||
   !/^[a-zA-Z0-9_-]{1,63}$/.test(c.database||'')||!validSchema(c.schema)||
   !/^[0-9a-f-]{36}$/.test(c.sourceId||''))fail();
 return {...c,backend:'postgresql',intervalMs:30000};
}
function connection(c){
 const e=parseEnv(fs.readFileSync(c.credentialsFile,'utf8'));if(!e.PGUSER||!e.PGPASSWORD)fail();
 return {host:c.host,port:c.port,database:c.database,user:e.PGUSER,password:e.PGPASSWORD,
   ssl:{ca:fs.readFileSync(c.caFile,'utf8'),rejectUnauthorized:true},max:2,idleTimeoutMillis:60000,
   connectionTimeoutMillis:10000,statement_timeout:20000,idle_in_transaction_session_timeout:30000,application_name:'HeroEther-persistence'};
}
// A strict allowlist prevents host names, connection strings or arbitrary driver messages entering logs.
const transportCodes = new Set(['ECONNREFUSED','ETIMEDOUT','ENOTFOUND','ECONNRESET','EPIPE',
 'EHOSTUNREACH','ENETUNREACH','EAI_AGAIN','08000','08001','08003','08006','08007','57P01','57P02','57P03']);
const diagnosticCodes = new Set([...transportCodes,'28P01','42501','57014','25P03','3D000','55P03','53300',
 '40001','40P01','CERT_HAS_EXPIRED','DEPTH_ZERO_SELF_SIGNED_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE',
 'ERR_TLS_CERT_ALTNAME_INVALID','UNABLE_TO_GET_ISSUER_CERT_LOCALLY']);
function driverErrorCode(error){
 for(const detail of [error,error?.cause]) if(diagnosticCodes.has(detail?.code))return detail.code;
 return null;
}
function safeError(error){
 const code=error?.code;if(typeof code==='string'&&/^(?:PG|DATABASE)_[A-Z_0-9]{1,45}$/.test(code))return code;
 if(code==='28P01')return 'PG_AUTH_FAILED';if(code==='42501')return 'PG_PERMISSION_DENIED';
 if(code==='57014')return 'PG_QUERY_TIMEOUT';if(code==='25P03')return 'PG_IDLE_TRANSACTION_TIMEOUT';if(code==='3D000')return 'PG_DATABASE_MISSING';
 if(transportCodes.has(code))return 'PG_CONNECTION_FAILED';
 // pg and pg-pool can report a closed socket without a SQLSTATE or OS code.
 if(!code&&['Connection terminated unexpectedly','Connection terminated','Connection terminated due to connection timeout',
   'Client has encountered a connection error and is not queryable'].includes(error?.message))return 'PG_CONNECTION_FAILED';
 return 'PG_OPERATION_FAILED';
}
module.exports={loadConfig,connection,safeError,driverErrorCode,validSchema};
