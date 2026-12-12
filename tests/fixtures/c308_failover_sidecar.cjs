const fs = require('node:fs');

const [tokensPath] = process.argv.slice(2);
const tokens = JSON.parse(fs.readFileSync(tokensPath, 'utf8'));
let sockets = new Array(tokens.length).fill(null);
let alive = new Array(tokens.length).fill(false);
let connGen = 0;
let closeEvents = [];
let extraPackets = [];
let activeWave = null;

function stats(arr) {
  if (!arr.length) return { count: 0 };
  const s = [...arr].sort((a, b) => a - b);
  const pick = (p) => s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))];
  const sum = s.reduce((a, b) => a + b, 0);
  return {
    count: s.length,
    min: Number(s[0].toFixed(2)),
    p50: Number(pick(0.5).toFixed(2)),
    p95: Number(pick(0.95).toFixed(2)),
    p99: Number(pick(0.99).toFixed(2)),
    max: Number(s[s.length - 1].toFixed(2)),
    avg: Number((sum / s.length).toFixed(2)),
  };
}

function dropAllSockets() {
  connGen++;
  for (const s of sockets) {
    try { s?.close(); } catch (_) {}
  }
  sockets = new Array(tokens.length).fill(null);
  alive = new Array(tokens.length).fill(false);
  closeEvents = [];
  extraPackets = [];
  activeWave = null;
}

function attachSocketListener(index, gen, socket, onSubReply) {
  socket.addEventListener('close', (ev) => {
    if (gen !== connGen) return;
    alive[index] = false;
    closeEvents.push({ index, code: ev.code, reason: ev.reason, t: Date.now() });
  });
  socket.addEventListener('message', (event) => {
    if (gen !== connGen) return;
    const packet = JSON.parse(String(event.data));
    if (packet.cid === 'sub') {
      onSubReply(packet);
      return;
    }
    if (!packet.stream_data) return;
    const now = Date.now();
    const payload = JSON.parse(packet.stream_data.data);
    const v = String(payload.hp_version || '');
    if (activeWave && v === activeWave.expectedVersion) {
      if (activeWave.received.has(index)) {
        activeWave.duplicates++;
      } else {
        activeWave.received.set(index, now);
        if (activeWave.received.size === activeWave.targetCount) {
          activeWave.onComplete();
        }
      }
    } else if (activeWave) {
      activeWave.unexpected.push({ index, hp_version: v, t: now });
    } else {
      extraPackets.push({ index, hp_version: v, t: now });
    }
  });
}

async function connectOne(wsUrl, index, gen, token, timeoutMs) {
  const hsStart = performance.now();
  const socket = new WebSocket(`${wsUrl}/ws?lang=en&status=false&token=${token}`);
  sockets[index] = socket;

  let subResolve, subReject;
  const subPromise = new Promise((resolve, reject) => {
    subResolve = resolve;
    subReject = reject;
  });

  attachSocketListener(index, gen, socket, (packet) => {
    const resp = JSON.parse(packet.rpc?.payload || '{}');
    if (resp.success === true) subResolve();
    else subReject(new Error(`subscribe_failed: ${packet.rpc?.payload || 'empty'}`));
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ws_open_timeout')), timeoutMs);
    socket.addEventListener('open', () => { clearTimeout(timer); alive[index] = true; resolve(); }, { once: true });
    socket.addEventListener('error', (ev) => {
      clearTimeout(timer);
      reject(new Error(`ws_open_error: ${ev.error?.message || ev.message || 'unknown'}`));
    }, { once: true });
  });
  const hsMs = performance.now() - hsStart;

  const subStart = performance.now();
  const subTimer = setTimeout(() => subReject(new Error('rpc_subscribe_timeout')), timeoutMs);
  socket.send(JSON.stringify({
    cid: 'sub',
    rpc: {
      id: 'thien_dao_subscribe',
      payload: JSON.stringify({ server_id: 's001', generation: 1, app_version: '1.0.0', config_version: 1 }),
    },
  }));
  try {
    await subPromise;
  } finally {
    clearTimeout(subTimer);
  }
  const subMs = performance.now() - subStart;
  return { hsMs, subMs };
}

async function runConnectPool(wsUrl, concurrency, timeoutMs) {
  dropAllSockets();
  const gen = connGen;
  const hsLat = [];
  const subLat = [];
  const errors = [];
  let cursor = 0;
  const started = performance.now();

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= tokens.length) return;
      try {
        const res = await connectOne(wsUrl, idx, gen, tokens[idx], timeoutMs);
        hsLat.push(res.hsMs);
        subLat.push(res.subMs);
      } catch (err) {
        errors.push({ index: idx, message: String(err.message || err) });
        try { sockets[idx]?.close(); } catch (_) {}
        sockets[idx] = null;
        alive[idx] = false;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return {
    wsUrl,
    attempted: tokens.length,
    succeeded: hsLat.length,
    failed: errors.length,
    elapsedMs: Number((performance.now() - started).toFixed(1)),
    handshakeMs: stats(hsLat),
    subscribeRpcMs: stats(subLat),
    errorSamples: errors.slice(0, 10),
  };
}

async function handleCommand(cmd) {
  if (cmd.action === 'connect_and_subscribe') {
    return await runConnectPool(cmd.wsUrl, cmd.concurrency || 100, cmd.timeoutMs || 15000);
  }
  if (cmd.action === 'expect_wave') {
    const targetCount = alive.filter(Boolean).length;
    return await new Promise((resolve) => {
      let settled = false;
      const done = (timedOut) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const times = Array.from(activeWave.received.values()).sort((a, b) => a - b);
        const firstAtMs = times.length ? times[0] : null;
        const lastAtMs = times.length ? times[times.length - 1] : null;
        const offsets = firstAtMs !== null ? times.map((t) => t - firstAtMs) : [];
        const result = {
          waveId: cmd.waveId,
          expectedVersion: cmd.expectedVersion,
          targetCount,
          receivedCount: times.length,
          timedOut,
          firstAtMs,
          lastAtMs,
          spreadMs: firstAtMs !== null ? lastAtMs - firstAtMs : null,
          offsetStatsMs: stats(offsets),
          duplicates: activeWave.duplicates,
          unexpectedCount: activeWave.unexpected.length,
          unexpectedSamples: activeWave.unexpected.slice(0, 5),
          aliveCount: alive.filter(Boolean).length,
          closeCount: closeEvents.length,
        };
        activeWave = null;
        resolve(result);
      };
      const timer = setTimeout(() => done(true), cmd.timeoutMs || 15000);
      activeWave = {
        expectedVersion: String(cmd.expectedVersion),
        targetCount,
        received: new Map(),
        duplicates: 0,
        unexpected: [],
        onComplete: () => done(false),
      };
      fs.writeFileSync(`/load/armed_${cmd.seq}.json`, JSON.stringify({ armedAt: Date.now(), targetCount }));
    });
  }
  if (cmd.action === 'audit_extra') {
    const snap = {
      extraCount: extraPackets.length,
      extraSamples: extraPackets.slice(0, 10),
      aliveCount: alive.filter(Boolean).length,
      closeCount: closeEvents.length,
    };
    extraPackets = [];
    return snap;
  }
  if (cmd.action === 'shutdown') {
    dropAllSockets();
    return { closed: true };
  }
  throw new Error(`Unknown action: ${cmd.action}`);
}

(async () => {
  fs.writeFileSync('/load/sidecar_boot.json', JSON.stringify({ ready: true, tokens: tokens.length }));
  let seq = 1;
  while (true) {
    const cmdPath = `/load/cmd_${seq}.json`;
    if (fs.existsSync(cmdPath)) {
      const cmd = JSON.parse(fs.readFileSync(cmdPath, 'utf8'));
      cmd.seq = seq;
      const res = await handleCommand(cmd);
      fs.writeFileSync(`/load/res_${seq}.json`, JSON.stringify(res));
      if (cmd.action === 'shutdown') break;
      seq++;
    } else {
      await new Promise((r) => setTimeout(r, 25));
    }
  }
})().catch((err) => {
  fs.writeFileSync('/load/sidecar_fatal.json', JSON.stringify({ error: String(err.stack || err) }));
  process.exitCode = 1;
});
