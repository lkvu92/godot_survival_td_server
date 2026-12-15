import {isIP} from 'node:net';
import {randomUUID} from 'node:crypto';

function canonical(value) {
  if (typeof value !== 'string' || value.includes('%') || !isIP(value)) return '';
  if (isIP(value) === 4) return value;
  const normalized = new URL('http://[' + value + ']/').hostname.slice(1,-1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(normalized);
  if (!mapped) return normalized;
  const hi = parseInt(mapped[1],16), lo = parseInt(mapped[2],16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
}

// Only enable for a dedicated last hop which replaces X-Real-IP on every request.
export function identityIngress(env) {
  const mode = env.IDENTITY_IP_MODE || 'peer';
  const peers = new Set((env.IDENTITY_PROXY_PEERS || '').split(',').map(v=>v.trim()).filter(Boolean).map(canonical));
  if (!['peer','observe','trusted'].includes(mode) || peers.has('') || (mode !== 'peer' && !peers.size))
    throw new Error('Invalid IDENTITY_IP_MODE or IDENTITY_PROXY_PEERS');
  return req => {
    const peer = req.socket.remoteAddress || 'unknown';
    if (mode === 'peer' || !peers.has(canonical(peer))) return {ip:peer, source:'peer'};
    const values = req.headersDistinct?.['x-real-ip'] ?? [req.headers['x-real-ip']];
    const client = values.length === 1 ? canonical(values[0]) : '';
    if (!client) return {ip:peer, source:'fallback'};
    if (mode === 'observe') return {ip:peer, source:client === canonical(peer) ? 'same' : 'distinct'};
    return {ip:client, source:'trusted'};
  };
}

export function observeIngress(req,res,path,source,emit=console.info) {
  const id = randomUUID();
  const started = performance.now();
  const route = path.startsWith('/account/internal/') ? 'internal' :
    path === '/healthz' ? 'health' : path.startsWith('/account/') ? 'account' : 'other';
  res.setHeader('X-Request-ID',id);
  res.once('close', () => emit(JSON.stringify({event:'identity_ingress',id,route,source,
    utc:new Date().toISOString(),status:res.writableFinished ? res.statusCode : 499,
    ms:Math.round(performance.now()-started)})));
}
