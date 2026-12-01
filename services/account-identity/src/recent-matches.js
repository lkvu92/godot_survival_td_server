import {createClient} from '@redis/client';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function recentMatchReader(url) {
  return recentReader(url, false);
}

export function recentActivityReader(url) {
  return recentReader(url, true);
}

function activityRow(row) {
  const {event_id, ts, type} = row;
  if (typeof event_id !== 'string' || !/^[0-9a-f]{64}$/.test(event_id)
      || typeof ts !== 'string' || !Number.isFinite(Date.parse(ts))) return null;
  if (type === 'asset' && typeof row.asset_type === 'string' && typeof row.asset_id === 'string'
      && typeof row.delta === 'string' && /^-?[1-9][0-9]*$/.test(row.delta)) {
    return {event_id, ts, type, asset_type: row.asset_type, asset_id: row.asset_id, delta: row.delta};
  }
  if (type === 'payment' && typeof row.product_id === 'string' && row.result === 'fulfilled') {
    return {event_id, ts, type, product_id: row.product_id, result: row.result};
  }
  return null;
}

function recentReader(url, activity) {
  return async owner => {
    const unavailable = {status: 'unavailable', rows: null};
    if (!url || typeof owner !== 'string' || !uuid.test(owner)) return unavailable;
    let redis;
    try {
      const parsed = new URL(url);
      if (!['redis:', 'rediss:'].includes(parsed.protocol) || !parsed.hostname || parsed.search || parsed.hash) {
        return unavailable;
      }
      redis = createClient({
        url, disableClientInfo: true, disableOfflineQueue: true,
        socket: {connectTimeout: 500, reconnectStrategy: false},
      });
      redis.on('error', () => {});
      await redis.connect();
      const commands = redis.withCommandOptions({abortSignal: AbortSignal.timeout(500)});
      const prefix = activity ? 'log:{activity}:recent-v1:' : 'log:{match}:recent-v2:';
      const encoded = await commands.get(prefix + owner);
      if (activity && encoded === null) return unavailable;
      const rows = encoded === null ? [] : JSON.parse(encoded);
      if (!Array.isArray(rows) || rows.length > 30) return unavailable;
      const remaining = 30 - rows.length;
      if (!activity && remaining) {
        const legacy = await commands.lRange('log:{match}:recent:' + owner, 0, remaining - 1);
        rows.push(...legacy.map(value => JSON.parse(value)));
      }
      const unique = new Map();
      for (const row of rows) {
        if (activity) {
          const safe = activityRow(row);
          if (!safe) return unavailable;
          if (!unique.has(safe.event_id)) unique.set(safe.event_id, safe);
          continue;
        }
        const {event_id, ts, type, result} = row;
        if (typeof event_id !== 'string' || !uuid.test(event_id) || !Number.isSafeInteger(ts)
            || ts < 0 || type !== 'match' || !['victory', 'defeat'].includes(result)) return unavailable;
        if (!unique.has(event_id)) unique.set(event_id, {event_id, ts, type, result});
      }
      return {status: 'available', rows: [...unique.values()].sort(
        (a, b) => (activity ? Date.parse(b.ts) - Date.parse(a.ts) : b.ts - a.ts)
          || b.event_id.localeCompare(a.event_id)
      )};
    } catch {
      return unavailable;
    } finally {
      if (redis?.isOpen) redis.destroy();
    }
  };
}
