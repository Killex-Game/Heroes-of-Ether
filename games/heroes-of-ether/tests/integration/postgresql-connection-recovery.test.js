'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { PostgreSQLState } = require('../../src/server/persistence/postgresql-state');
const { pack } = require('../../src/server/persistence/state-snapshot');

// Close only this fixture's own TLS socket. The database runs the real
// transaction. An independent reader sees whether COMMIT reached the server.
function interruptCommits(pool, when, count, inspect) {
  let interrupted = 0;
  function onAcquire(client) {
    if (++interrupted === count) pool.off('acquire', onAcquire);
    const query = client.query.bind(client);
    client.query = async function (sql, ...args) {
      if (sql !== 'COMMIT') return query(sql, ...args);
      const result = when === 'after' ? await query(sql, ...args) : undefined;
      const ended = new Promise(resolve => client.once('end', resolve));
      client.connection.stream.destroy();
      await ended;
      await inspect();
      // Before COMMIT the driver rejects a query on the closed connection.
      // After COMMIT the adapter must also notice the out-of-band client error.
      return when === 'after' ? result : query(sql, ...args);
    };
  }
  pool.on('acquire', onAcquire);
  return () => pool.off('acquire', onAcquire);
}

test('PostgreSQL reconciles disconnected commits against the locked manifest', {
  skip: !process.env.HEROETHER_PG_TEST_CONFIG,
}, async t => {
  const config = { ...JSON.parse(fs.readFileSync(process.env.HEROETHER_PG_TEST_CONFIG, 'utf8')),
    schema: 'heroether_test_' + randomUUID().replaceAll('-', '') };
  const writer = new PostgreSQLState(config), reader = new PostgreSQLState(config);
  const world = (revision, coins, receipts, cosmetic = 'initial') => ({
    version: 14, _journalRevision: revision, profiles: { a: { wallet: { coins }, receipts, cosmetic } }, clans: {},
  });
  const first = world(1, 100, []), second = world(2, 93, ['p1']), third = world(3, 91, ['p1', 'p2']);
  let stopInterrupting = () => {};
  try {
    await writer.initialize(pack(first));
    const phases = [];
    await writer.acquire(pack(first), phase => phases.push(phase));
    assert.deepEqual(phases, ['remote_read', 'remote_verify', 'local_verify', 'writer_claim']);
    let retries = 0;
    writer.onRetry = error => {
      assert.equal(error.code, 'PG_CONNECTION_FAILED');
      assert(error.cause instanceof Error);
      retries++;
      throw new Error('unavailable test telemetry');
    };

    for (const [when, expectedRemote, next] of [['before', first, second], ['after', third, third]]) {
      await t.test('socket closed ' + when + ' COMMIT', async () => {
        let inspections = 0;
        const generation = writer.manifestValue.generation;
        stopInterrupting = interruptCommits(writer.pool, when, 1, async () => {
          assert.deepEqual((await reader.read()).world, expectedRemote);
          inspections++;
        });
        const snapshot = pack(next);
        writer.prepare(snapshot);
        const result = await writer.sync(snapshot);
        assert.equal(inspections, 1);
        assert.equal(retries, when === 'before' ? 1 : 2);
        assert.equal(result.generation, generation + 1);
        assert.deepEqual((await reader.read()).world, next);
      });
    }

    await t.test('bounded retry retains the pending revision before applying a newer prepared delta', async () => {
      const fourth = world(4, 89, ['p1', 'p2', 'p3'], 'temporary');
      const fifth = world(5, 89, ['p1', 'p2', 'p3'], 'initial');
      let inspections = 0;
      const generation = writer.manifestValue.generation;
      stopInterrupting = interruptCommits(writer.pool, 'after', 2, async () => {
        const saved = await reader.read();
        assert.deepEqual(saved.world, fourth);
        assert.equal(saved.manifest.generation, generation + 1);
        inspections++;
      });
      await assert.rejects(writer.sync(pack(fourth)), { code: 'PG_CONNECTION_FAILED' });
      assert.equal(inspections, 2);
      assert.equal(retries, 3);
      const next = pack(fifth);
      writer.prepare(next);
      const saved = await writer.sync(next);
      assert.equal(saved.generation, generation + 2);
      assert.deepEqual((await reader.read()).world, fifth);
    });
    await t.test('same document digest with different formats settles the earlier commit first', async () => {
      const nextWorld = world(6, 90, ['p1', 'p2', 'p3']);
      const modern = pack(nextWorld), legacy = pack(nextWorld, {}, { documentFormat: 0 });
      assert.equal(modern.digest, legacy.digest);
      const generation = writer.manifestValue.generation;
      stopInterrupting = interruptCommits(writer.pool, 'after', 2, async () => {
        assert.equal((await reader.read()).manifest.documentFormat, modern.documentFormat);
      });
      await assert.rejects(writer.sync(modern), { code: 'PG_CONNECTION_FAILED' });
      writer.prepare(legacy);
      assert.equal((await writer.sync(legacy)).generation, generation + 2);
      const restored = await reader.read();
      assert.equal(restored.manifest.documentFormat, legacy.documentFormat);
      assert.deepEqual(restored.world, nextWorld);
    });
    await t.test('changed digest at the original generation never authorizes an overwrite', async () => {
      await reader.pool.query(`UPDATE ${reader.table}.metadata SET document=jsonb_set(document,'{digest}',to_jsonb($1::text)) WHERE id='state'`, ['0'.repeat(64)]);
      await assert.rejects(writer.sync(pack(world(7, 90, ['p1', 'p2', 'p3']))), { code: 'PG_CONCURRENT_WRITE' });
    });
  } finally {
    stopInterrupting();
    try { await writer.close(); }
    finally {
      assert.match(config.schema, /^heroether_test_[a-f0-9]{32}$/);
      try { await reader.pool.query(`DROP SCHEMA IF EXISTS ${reader.table} CASCADE`); }
      finally { await reader.close(); }
    }
  }
});
