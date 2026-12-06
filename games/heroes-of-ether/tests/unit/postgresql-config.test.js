"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {randomUUID} = require("node:crypto");
const {loadConfig, connection, safeError} = require("../../src/server/persistence/postgresql-config");
const {PostgreSQLState} = require("../../src/server/persistence/postgresql-state");

test("local database configuration preserves TLS and rejects ambiguous settings before opening a pool", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"killex-pg-config-"));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,"config"));
  const write = value => fs.writeFileSync(path.join(root,"config/postgresql.local.json"),JSON.stringify(value));
  const read = () => loadConfig(root);
  assert.equal(read(),null);
  for (const disabled of [{},{enabled:false}]) { write(disabled); assert.equal(read(),null); }
  const config = {enabled:true,host:"localhost",port:5432,database:"heroes",
    schema:"heroether",sourceId:randomUUID(),credentialsFile:path.join(root,"fixture.env"),caFile:path.join(root,"fixture.ca")};
  write(config);
  assert.deepEqual(read(),{...config,backend:"postgresql",intervalMs:30000});
  for (const value of [null,[],{...config,enabled:"false"},{...config,credentialsFile:12},
    {...config,caFile:"relative"},{...config,host:""},{...config,port:65536},{...config,database:""},
    {...config,sourceId:"unknown"}]) {
    write(value);
    assert.throws(read,{code:"PG_CONFIG"});
  }
  const longest = "heroether_test_" + "a".repeat(48);
  assert.equal(longest.length,63);
  for (const schema of [config.schema,longest]) {
    write({...config,schema});
    assert.equal(read().schema,schema);
    assert.equal(new PostgreSQLState(read(),{pool:{}}).config.schema,schema);
  }
  for (const schema of [longest+"a",longest+"b",["heroether"],"heroether_test_","other","old_heroether"]) {
    write({...config,schema});
    assert.throws(read,{code:"PG_CONFIG"});
    assert.throws(()=>new PostgreSQLState({...config,schema},{pool:{}}),{code:"PG_CONFIG"});
  }
  fs.writeFileSync(config.credentialsFile,"PGUSER=fixture\n");
  assert.throws(()=>connection(config),{code:"PG_CONFIG"});
  fs.appendFileSync(config.credentialsFile,"PGPASSWORD=unused-test-value\n");
  fs.writeFileSync(config.caFile,"test-only CA");
  const opts = connection(config);
  assert.deepEqual(opts.ssl,{ca:"test-only CA",rejectUnauthorized:true});
  assert.equal(opts.user,"fixture");
  assert.equal(opts.max,2);
  assert(opts.connectionTimeoutMillis > 0 && opts.statement_timeout > 0);
});

test("diagnostics expose stable categories for operational failures", () => {
  for (const [code,expected] of Object.entries({PG_WRITER_LOST:"PG_WRITER_LOST",DATABASE_BUSY:"DATABASE_BUSY",
    "28P01":"PG_AUTH_FAILED","42501":"PG_PERMISSION_DENIED","57014":"PG_QUERY_TIMEOUT",
    "25P03":"PG_IDLE_TRANSACTION_TIMEOUT","3D000":"PG_DATABASE_MISSING",ECONNRESET:"PG_CONNECTION_FAILED",
    UNKNOWN:"PG_OPERATION_FAILED"}))
    assert.equal(safeError({code,message:"private fixture detail"}),expected);
  assert.equal(safeError(Error("Connection terminated unexpectedly")),"PG_CONNECTION_FAILED");
  assert.equal(safeError(null),"PG_OPERATION_FAILED");
});
