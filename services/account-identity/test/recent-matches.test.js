import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {createClient} from '@redis/client';
import {createService} from '../src/server.js';

const redisURL = process.env.C277_TEST_RECENT_REDIS_URL;

test('recent matches authorize through Nakama and read only the session owner', {skip: !redisURL}, async t => {
  const owner = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  const nakama = http.createServer((req, res) => {
    const valid = req.url === '/v2/rpc/account_identity_status' && req.headers.authorization === 'Bearer valid';
    res.writeHead(valid ? 200 : 401, {'Content-Type': 'application/json'});
    res.end(JSON.stringify(valid ? {payload: JSON.stringify({success: true, user_id: owner})} : {}));
  }).listen(0, '127.0.0.1');
  await once(nakama, 'listening');
  t.after(() => nakama.close());

  const redis = createClient({url: redisURL});
  await redis.connect();
  t.after(() => redis.destroy());
  const key = 'log:{match}:recent-v2:' + owner;
  const activityKey = 'log:{activity}:recent-v1:' + owner;
  await redis.sendCommand(['ACL', 'SETUSER', 'activity-fixture', 'reset', 'on', '>fixture',
    '~log:{activity}:recent-v1:*', '+get']);
  const activityURL = new URL(redisURL);
  activityURL.username = 'activity-fixture';
  activityURL.password = 'fixture';
  const older = {event_id: owner, ts: 1, type: 'match', result: 'defeat'};
  const latest = {event_id: other, ts: 2, type: 'match', result: 'victory'};
  await redis.set(key, JSON.stringify([{...older, reason: 'internal'}, latest, latest]), {expiration: {type: 'EX', value: 60}});

  const db = {
    async query(sql) {
      if (sql.includes('SELECT state FROM account_archive_restore_gate')) return {rows: [{state: 'ready'}]};
      if (sql.includes('RETURNING count')) return {rows: [{count: 1}]};
      return {rows: []};
    },
    release() {},
  };
  const app = await createService({
    ACCOUNT_IDENTITY_SECRET: 'a'.repeat(64), ACCOUNT_IDENTITY_OUTBOX_KEY: 'b'.repeat(64),
    PGHOST: 'unused', PGDATABASE: 'unused', PGUSER: 'unused', PGPASSWORD: 'unused',
    NAKAMA_HTTP_KEY: 'test', NAKAMA_URL: 'http://127.0.0.1:' + nakama.address().port,
    SMTP_USER: 'test@gmail.com', SMTP_PASSWORD: 'test', SMTP_FROM: 'test@gmail.com',
    ACCOUNT_IDENTITY_PUBLIC_URL: 'https://identity.example', PORT: '0',
    C277_RECENT_MATCH_REDIS_URL: redisURL,
    C277_RECENT_ACTIVITY_READER_REDIS_URL: activityURL.href,
  }, {pool: {...db, async connect() {return db;}, async end() {}}, transport: {}});
  await app.start();
  t.after(() => app.close());
  const post = (token, body = {}, path = 'recent-matches') => fetch('http://127.0.0.1:' + app.server.address().port + '/account/' + path, {
    method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
    body: JSON.stringify(body),
  });
  assert.equal((await post('invalid')).status, 401);
  assert.equal((await post('valid', {user_id: other})).status, 400);
  assert.deepEqual(await (await post('valid')).json(), {success: true, status: 'available', rows: [latest, older]});
  await redis.set(key, 'invalid');
  assert.deepEqual(await (await post('valid')).json(), {success: true, status: 'unavailable', rows: null});

  const recentActivity = (token = 'valid', body = {}) => post(token, body, 'recent-activity');
  assert.equal((await recentActivity('invalid')).status, 401);
  assert.equal((await recentActivity('valid', {user_id: other})).status, 400);
  await redis.set('log:{activity}:recent-v1:' + other, '[]');
  assert.deepEqual(await (await recentActivity()).json(), {success: true, status: 'unavailable', rows: null});
  await redis.set(activityKey, '[]');
  assert.deepEqual(await (await recentActivity()).json(), {success: true, status: 'available', rows: []});
  const asset = {event_id: 'a'.repeat(64), ts: '2026-11-20T00:00:00+00:00', type: 'asset',
    asset_id: 'gold', asset_type: 'currency', delta: '-9007199254740991'};
  const payment = {event_id: 'b'.repeat(64), ts: '2026-11-20T00:00:01+00:00', type: 'payment',
    product_id: 'sku', result: 'fulfilled'};
  await redis.set(activityKey, JSON.stringify([{...asset, reason: 'internal'}, {...payment, token: 'secret'}, asset]));
  assert.deepEqual(await (await recentActivity()).json(), {success: true, status: 'available', rows: [payment, asset]});
  await redis.set(activityKey, JSON.stringify(Array(31).fill(asset)));
  assert.deepEqual(await (await recentActivity()).json(), {success: true, status: 'unavailable', rows: null});
});
