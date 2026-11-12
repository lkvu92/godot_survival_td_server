import test from 'node:test';
import assert from 'node:assert/strict';
import {createService} from '../src/server.js';

test('C274 rejects unsafe identity pool limits before opening a database connection', async () => {
  for (const value of ['0', '-1', '1.5', '33', 'Infinity', 'not-a-number']) {
    await assert.rejects(createService({ACCOUNT_IDENTITY_PGPOOL_MAX:value}), /Invalid ACCOUNT_IDENTITY_PGPOOL_MAX/);
  }
});
