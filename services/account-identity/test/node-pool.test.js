import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {createService} from '../src/server.js';

test('C274 rejects unsafe identity pool limits before opening a database connection', async () => {
  for (const value of ['0', '-1', '1.5', '33', 'Infinity', 'not-a-number']) {
    await assert.rejects(createService({ACCOUNT_IDENTITY_PGPOOL_MAX:value}), /Invalid ACCOUNT_IDENTITY_PGPOOL_MAX/);
  }
});

test('C274 absorbs idle pg.Pool client disconnect errors with keepAlive enabled and no credential leak', async t => {
  t.mock.method(pg.Pool.prototype, 'query', async () => ({
    rows: [{links: 'account_link_state', archives: 'account_retention_archives'}],
  }));
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));

  const app = await createService({
    ACCOUNT_IDENTITY_SECRET: 'a'.repeat(64),
    ACCOUNT_IDENTITY_OUTBOX_KEY: 'b'.repeat(64),
    ACCOUNT_RETENTION_KEY: 'c'.repeat(64),
    ACCOUNT_RETENTION_KEY_ID: 'key-v1',
    PGHOST: '127.0.0.1',
    PGPORT: '15433',
    PGDATABASE: 'nakama',
    PGUSER: 'ttl_game_runtime',
    PGPASSWORD: 'super-secret-db-password',
    NAKAMA_HTTP_KEY: 'test-http-key',
    SMTP_USER: 'test@example.com',
    SMTP_PASSWORD: 'test-smtp-password',
    SMTP_FROM: 'test@example.com',
    ACCOUNT_IDENTITY_PUBLIC_URL: 'https://gateway.lkvustudio.com',
    DB_SCHEMA_BOOTSTRAP_ENABLED: 'false',
  }, {transport: {}});
  t.after(() => app.pool.end());

  assert.equal(app.pool.options.keepAlive, true);
  assert.equal(app.pool.options.keepAliveInitialDelayMillis, 10000);
  assert.equal(app.pool.listenerCount('error'), 1);

  assert.doesNotThrow(() => {
    app.pool.emit('error', Object.assign(new Error('Connection terminated unexpectedly super-secret-db-password'), {code: 'ECONNRESET'}));
  });
  assert.deepEqual(warnings, ['account-identity: idle database client disconnected']);
});
