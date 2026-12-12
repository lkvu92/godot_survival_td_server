const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const suffix = process.pid;
const network = `c308-split-net-${suffix}`;
const pg = `c308-split-pg-${suffix}`;
const nk1 = `c308-split-nk1-${suffix}`;
const nk2 = `c308-split-nk2-${suffix}`;
const sidecar = `c308-split-http-${suffix}`;
const adminId = '00000000-0000-0000-0000-000000000308';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c308-split-'));

const run = (...args) => execFileSync('docker', args, {
  encoding: 'utf8',
  timeout: 60000,
  stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

const sql = (statement) => run('exec', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-At', '-U', 'postgres', '-d', 'nakama', '-c', statement);

function quote(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function authCustom(port, id, create = true) {
  const response = await fetch(`http://127.0.0.1:${port}/v2/account/authenticate/custom?create=${create ? 'true' : 'false'}`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from('defaultkey:').toString('base64'),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ id }),
  });
  assert.equal(response.status, 200, `auth ${id} failed: HTTP ${response.status}`);
  const token = (await response.json()).token;
  const uid = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).uid;
  return { token, uid };
}

async function rpcHttp(port, token, id, payload) {
  const response = await fetch(`http://127.0.0.1:${port}/v2/rpc/${id}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(JSON.stringify(payload)),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `RPC ${id} HTTP ${response.status}: ${text}`);
  return JSON.parse(JSON.parse(text).payload || '{}');
}

async function connectAndSubscribe(port, token, label) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?lang=en&status=false&token=${token}`);
  const packets = [];
  let closed = false;
  let closeInfo = null;
  socket.addEventListener('message', (event) => packets.push(JSON.parse(String(event.data))));
  socket.addEventListener('close', (ev) => {
    closed = true;
    closeInfo = { code: ev.code, reason: ev.reason };
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} WS open timeout`)), 5000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`${label} WS open error`)); }, { once: true });
  });
  socket.send(JSON.stringify({
    cid: 'sub',
    rpc: {
      id: 'thien_dao_subscribe',
      payload: JSON.stringify({ server_id: 's001', generation: 1, app_version: '1.0.0', config_version: 1 }),
    },
  }));
  let reply = null;
  for (let i = 0; i < 40 && !reply; i++) {
    reply = packets.find((p) => p.cid === 'sub');
    if (!reply) await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(reply, `${label} subscribe timeout`);
  const parsed = JSON.parse(reply.rpc.payload);
  assert.equal(parsed.success, true, `${label} subscribe failed: ${reply.rpc.payload}`);
  return {
    socket,
    packets,
    isClosed: () => closed,
    closeInfo: () => closeInfo,
    streamUpdates: () => packets.filter((p) => p.stream_data).map((p) => JSON.parse(p.stream_data.data)),
  };
}

async function waitForLogs(container, expected, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const logs = run('logs', container);
    if (logs.includes('Failed initializing runtime modules')) {
      throw new Error(`${container} failed runtime init:\n${logs.slice(-2500)}`);
    }
    if (logs.includes(expected)) return logs;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${container} did not log "${expected}" in ${timeoutMs}ms`);
}

async function main() {
  const socketsToClose = [];
  try {
    fs.mkdirSync(path.join(dir, 'build'));
    fs.copyFileSync(path.resolve(__dirname, '../nakama/data/build/index.js'), path.join(dir, 'build', 'index.js'));
    const dsn = `postgres:local-smoke-only@${pg}:5432/nakama`;
    fs.writeFileSync(path.join(dir, 'local1.yml'),
      `name: c308_split_1\ndata_dir: /nakama/data\ndatabase:\n  address: ["${dsn}"]\nruntime:\n  js_entrypoint: build/index.js\n`);
    fs.writeFileSync(path.join(dir, 'local2.yml'),
      `name: c308_split_2\ndata_dir: /nakama/data\ndatabase:\n  address: ["${dsn}"]\nruntime:\n  js_entrypoint: build/index.js\n`);

    run('network', 'create', network);
    run('run', '-d', '--rm', '--name', pg, '--network', network,
      '-e', 'POSTGRES_PASSWORD=local-smoke-only', '-e', 'POSTGRES_DB=nakama', 'postgres:16-alpine');
    let pgReady = false;
    for (let i = 0; i < 40; i++) {
      try { run('exec', pg, 'pg_isready', '-U', 'postgres', '-d', 'nakama'); pgReady = true; break; }
      catch (_) { await new Promise((r) => setTimeout(r, 250)); }
    }
    assert.ok(pgReady, 'Postgres did not start');

    run('run', '--rm', '--network', network, '--entrypoint', '/nakama/nakama',
      '-v', `${dir}:/nakama/data:ro`, 'heroiclabs/nakama:3.24.2',
      'migrate', 'up', '--config', '/nakama/data/local1.yml');

    sql(`INSERT INTO users(id,username,custom_id) VALUES('${adminId}','c308_admin','c308-admin-${suffix}')`);

    const commonArgs = [
      '--socket.max_request_size_bytes', '8388608',
      '--runtime.path', '/nakama/data',
      '--runtime.env', 'DB_SCHEMA_BOOTSTRAP_ENABLED=true',
      '--runtime.env', 'MULTI_SERVER_ENABLED=true',
      '--runtime.env', `CONFIG_ADMIN_USER_ID=${adminId}`,
      '--runtime.env', 'THIEN_DAO_REALTIME_ENABLED=true',
      '--runtime.env', 'THIEN_DAO_COMBAT_READY=true',
    ];
    run('run', '-d', '--name', nk1, '--network', network, '-p', '127.0.0.1::7350',
      '-v', `${dir}:/nakama/data:ro`, 'heroiclabs/nakama:3.24.2',
      '--config', '/nakama/data/local1.yml', ...commonArgs);
    await waitForLogs(nk1, 'C308 boss stream dispatch unavailable');

    sql("ALTER SYSTEM SET log_lock_waits='on'");
    sql("ALTER SYSTEM SET deadlock_timeout='200ms'");
    sql('SELECT pg_reload_conf()');
    sql('CREATE SCHEMA IF NOT EXISTS log_economy');
    const auditFile = path.resolve(__dirname, '../migrations/277_admin_audit_atomic.sql');
    run('cp', auditFile, `${pg}:/tmp/277_admin_audit_atomic.sql`);
    run('exec', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama', '-f', '/tmp/277_admin_audit_atomic.sql');
    for (const number of [308,309,310,311,312,313,314,315,316,317,318,319,320,321,322,323,324,325,326,327,328,329,330,331,332,333]) {
      const file = fs.readdirSync(path.resolve(__dirname, '../migrations'))
        .find((name) => name.startsWith(`${number}_thien_dao_`) && name.endsWith('.sql'));
      assert.ok(file, `Migration ${number} missing`);
      run('cp', path.resolve(__dirname, '../migrations', file), `${pg}:/tmp/${file}`);
      run('exec', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama', '-f', `/tmp/${file}`);
    }
    sql("INSERT INTO game_servers(server_id,display_name,status) VALUES('s001','C308 split failback fixture','open')");
    sql(`INSERT INTO thien_dao_boss_instances(server_id,generation,season_id,boss_id,status,hp,max_hp,regen_hp_per_second,config_version)
      VALUES('s001',1,'season_1','thien_dao_ha_gioi','active',100000000,100000000,0,1)`);
    sql("UPDATE thien_dao_boss_instances SET hp_version=2 WHERE server_id='s001'");

    const port1 = Number(run('port', nk1, '7350/tcp').match(/:(\d+)$/)?.[1]);
    assert.ok(port1 > 0);
    execFileSync('python', ['-B', path.resolve(__dirname, '../nakama/seed_all.py')], {
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, NAKAMA_URL: `http://127.0.0.1:${port1}`, NAKAMA_SEED_URL: '', NAKAMA_HTTP_KEY: 'defaulthttpkey', NAKAMA_SEED_TIMEOUT: '90' },
    });

    run('run', '-d', '--name', nk2, '--network', network, '-p', '127.0.0.1::7350',
      '-v', `${dir}:/nakama/data:ro`, 'heroiclabs/nakama:3.24.2',
      '--config', '/nakama/data/local2.yml', ...commonArgs);
    await waitForLogs(nk2, 'Startup done');
    const port2 = Number(run('port', nk2, '7350/tcp').match(/:(\d+)$/)?.[1]);
    assert.ok(port2 > 0);

    // Seed 302 accounts (300 fighters + 2 WS subscribers)
    const accounts = [];
    for (let start = 0; start < 302; start += 25) {
      const batch = await Promise.all(
        Array.from({ length: Math.min(25, 302 - start) }, (_, k) =>
          authCustom(port1, `c308-split-${suffix}-${start + k}`, true).then((acc) => ({
            ...acc,
            customId: `c308-split-${suffix}-${start + k}`,
          }))
        )
      );
      accounts.push(...batch);
    }
    const hero = '{"heroes":[{"hero_id":"hero_1","owned":true,"level":99,"current_attribute":{"hp":10000,"atk":1000,"def":100}}]}';
    const inventory = '{"items":[{"item_id":"talisman_1","instance_id":"c308-fixture-talisman","is_equipped":true,"quantity":1,"level":5,"durability":100,"current_stats":{"atk":12}}]}';
    for (let offset = 0; offset < accounts.length; offset += 100) {
      const batch = accounts.slice(offset, offset + 100);
      const rows = (collection, key, value) => batch.map(({ uid }) =>
        `(${quote(uid)},${quote(collection)},${quote(key)},${quote(value)}::jsonb,'fixture')`).join(',');
      sql(`INSERT INTO player_characters(account_id,server_id,generation,status) VALUES ${batch.map(({ uid }) =>
        `(${quote(uid)},'s001',1,'ready')`).join(',')}`);
      sql(`INSERT INTO storage(user_id,collection,key,value,version) VALUES ${rows('player_profiles', 's001:g1:main', '{"level":99,"exp":56961983}')}`);
      sql(`INSERT INTO storage(user_id,collection,key,value,version) VALUES ${rows('player_heroes', 's001:g1:states', hero)}`);
      sql(`INSERT INTO storage(user_id,collection,key,value,version) VALUES ${rows('player_inventory', 's001:g1:items', inventory)}`);
    }

    const fighters = accounts.slice(0, 300);
    const sub1Acc = accounts[300];
    const sub2Acc = accounts[301];

    // ============ PHASE 1: Failover (pause nk1) -> warmup finish on nk2 -> restart nk1 (no historical replay) ============
    const sub1 = await connectAndSubscribe(port1, sub1Acc.token, 'sub1_nk1');
    socketsToClose.push(sub1.socket);

    run('pause', nk1);
    const sub2Auth = await authCustom(port2, sub2Acc.customId, false);
    const sub2 = await connectAndSubscribe(port2, sub2Auth.token, 'sub2_nk2');
    socketsToClose.push(sub2.socket);

    // Warmup real thien_dao_start + finish on nk2 (produces frozen arena_build AND hp_version=3)
    const warmupStart = await rpcHttp(port2, sub2Auth.token, 'thien_dao_start', {
      server_id: 's001', generation: 1, app_version: '1.0.0', config_version: 1,
      hero_id: 'hero_1', request_id: `split_warmup_${suffix}`,
    });
    assert.equal(warmupStart.success, true, JSON.stringify(warmupStart));
    await new Promise((r) => setTimeout(r, 1100));
    const warmupReport = {
      schema_version: 4, result: 'loss', elapsed_ms: 1000, claimed_damage: 10,
      player_hp_end: 0, boss_hp_end: Number(warmupStart.snapshot.boss_attributes.hp) - 10,
      basic_attacks: 1, damage_buckets: [[0, 1, 0, 10]], hero_casts: [], talisman_casts: [],
    };
    const warmupFinish = await rpcHttp(port2, sub2Auth.token, 'thien_dao_finish', {
      server_id: 's001', generation: 1, app_version: '1.0.0', config_version: 1,
      fight_id: warmupStart.fight_id, sequence: 1, request_id: warmupStart.fight_id, report: warmupReport,
    });
    assert.equal(warmupFinish.success, true);
    assert.equal(warmupFinish.verdict, 'accepted');
    assert.equal(warmupFinish.hp_version, '3');

    for (let i = 0; i < 30 && !sub2.streamUpdates().some((u) => u.hp_version === '3'); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(sub2.streamUpdates().some((u) => u.hp_version === '3'), 'sub2 on nk2 missed warmup hp_version=3');

    // Unpause & restart nk1 so nk1 boots AFTER hp_version=3 is already ACKed (tests Bug #1 bootstrap baseline!)
    run('unpause', nk1);
    run('restart', nk1);
    const port1After = Number(run('port', nk1, '7350/tcp').match(/:(\d+)$/)?.[1]);
    await waitForLogs(nk1, 'Startup done');
    // Wait 1.2s so nk1 worker runs its initial bootstrap sweep before sub3 connects
    await new Promise((r) => setTimeout(r, 1200));

    const sub1ReAuth = await authCustom(port1After, sub1Acc.customId, false);
    const sub3 = await connectAndSubscribe(port1After, sub1ReAuth.token, 'sub3_nk1_recovered');
    socketsToClose.push(sub3.socket);
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(sub3.streamUpdates().length, 0, `Bug #1 failed: restarted nk1 replayed historical HP to sub3: ${JSON.stringify(sub3.streamUpdates())}`);
    console.log('PASS Phase 1: failover + nk1 restart bootstrap baseline (0 spurious historical replay)');

    // ============ PHASE 2: Split 2-node concurrent finish_300 (150 on nk1 + 150 on nk2) ============
    const build = `(SELECT snapshot->'arena_build' FROM log_economy.thien_dao_fight
      WHERE fight_id=${quote(warmupStart.fight_id)}::uuid)`;
    assert.equal(sql(`SELECT jsonb_typeof(${build})`), 'object');

    // Refresh fighter tokens (150 via nk1, 150 via nk2) and admit 300 fights
    for (let offset = 0; offset < fighters.length; offset += 50) {
      await Promise.all(fighters.slice(offset, offset + 50).map(async (acc, k) => {
        const idx = offset + k;
        const p = idx < 150 ? port1After : port2;
        acc.token = (await authCustom(p, acc.customId, false)).token;
      }));
    }
    const fights = [];
    for (let offset = 0; offset < fighters.length; offset += 100) {
      const batch = fighters.slice(offset, offset + 100);
      const tuples = batch.map(({ uid }, i) => `(${quote(uid)}::uuid,${offset + i})`).join(',');
      const res = sql(`SELECT a.uid,(public.thien_dao_admit_fight_built(a.uid,'s001',1,
        'season_1','hero_1','split300_'||a.i,3,56961983,${build}))->>'fight_id'
        FROM (VALUES ${tuples}) a(uid,i) ORDER BY a.i`);
      const rows = res.split('\n').filter(Boolean).map((l) => l.split('|'));
      assert.equal(rows.length, batch.length);
      for (let i = 0; i < rows.length; i++) {
        fights.push({ acc: batch[i], fightId: rows[i][1], targetNode: (offset + i) < 150 ? nk1 : nk2 });
      }
    }

    const report = {
      schema_version: 4, result: 'loss', elapsed_ms: 1000, claimed_damage: 10,
      player_hp_end: 0, boss_hp_end: Number(warmupStart.snapshot.boss_attributes.hp) - 10,
      basic_attacks: 1, damage_buckets: [[0, 1, 0, 10]], hero_casts: [], talisman_casts: [],
    };
    const sidecarRequests = fights.map((f) => ({
      url: `http://${f.targetNode}:7350/v2/rpc/thien_dao_finish`,
      token: f.acc.token,
      payload: {
        server_id: 's001', generation: 1, app_version: '1.0.0', config_version: 1,
        fight_id: f.fightId, sequence: 1, request_id: f.fightId, report,
      },
    }));
    fs.writeFileSync(path.join(dir, 'split_requests.json'), JSON.stringify(sidecarRequests));
    fs.writeFileSync(path.join(dir, 'split_sidecar.cjs'), `
      const fs=require('node:fs');
      const reqs=JSON.parse(fs.readFileSync('/load/split_requests.json','utf8'));
      const t0=performance.now();
      (async()=>{
        const responses=await Promise.all(reqs.map(async({url,token,payload})=>{
          const t=performance.now();
          try{
            const r=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
              body:JSON.stringify(JSON.stringify(payload))});
            const body=await r.json();
            return {ms:performance.now()-t,http:r.status,result:JSON.parse(body.payload||'{}')};
          }catch(e){return {ms:performance.now()-t,http:0,error:String(e)};}
        }));
        fs.writeFileSync('/load/split_responses.tmp',JSON.stringify({elapsed_ms:performance.now()-t0,responses}));
        fs.renameSync('/load/split_responses.tmp','/load/split_responses.json');
      })().catch((e)=>{fs.writeFileSync('/load/split_err.json',JSON.stringify({error:String(e)}));process.exitCode=1;});
    `);
    run('run', '-d', '--rm', '--name', sidecar, '--network', network, '-v', `${dir}:/load`,
      'node:22-alpine', 'node', '/load/split_sidecar.cjs');

    let splitOut = null;
    for (let i = 0; i < 120; i++) {
      if (fs.existsSync(path.join(dir, 'split_err.json'))) {
        throw new Error(`Split sidecar error: ${fs.readFileSync(path.join(dir, 'split_err.json'), 'utf8')}`);
      }
      if (fs.existsSync(path.join(dir, 'split_responses.json'))) {
        splitOut = JSON.parse(fs.readFileSync(path.join(dir, 'split_responses.json'), 'utf8'));
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(splitOut, 'Split 300 finish sidecar timeout');
    const errors = splitOut.responses.filter((r) => r.http !== 200 || r.result?.success !== true || r.result?.verdict !== 'accepted');
    assert.equal(errors.length, 0, `Split finish_300 errors: ${JSON.stringify(errors.slice(0, 5))}`);
    const dbApplied = Number(sql(`SELECT COALESCE(sum(r.applied_global_damage),0)
      FROM log_economy.thien_dao_damage_receipt r
      JOIN log_economy.thien_dao_fight f ON f.fight_id=r.fight_id
      WHERE f.request_id ~ '^split300_[0-9]+$'`));
    assert.equal(dbApplied, 3000);
    assert.equal(sql("SELECT hp||':'||hp_version FROM thien_dao_boss_instances WHERE server_id='s001'"), '99996990:303');

    const pgLogs = run('logs', '--tail', '200', pg);
    assert.ok(!pgLogs.includes('deadlock detected'), `Postgres deadlock detected in split 2-node run:\n${pgLogs.slice(-2000)}`);

    for (let i = 0; i < 40; i++) {
      const ok1 = sub3.streamUpdates().some((u) => u.hp_version === '303');
      const ok2 = sub2.streamUpdates().some((u) => u.hp_version === '303');
      if (ok1 && ok2) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(sub3.streamUpdates().some((u) => u.hp_version === '303'), 'sub3 on nk1 missed hp_version=303');
    assert.ok(sub2.streamUpdates().some((u) => u.hp_version === '303'), 'sub2 on nk2 missed hp_version=303');
    const times = splitOut.responses.map((r) => r.ms).sort((a, b) => a - b);
    console.log(`PASS Phase 2: split 2-node finish_300 300/300 accepted, 0 deadlocks, p50=${Math.round(times[149])}ms p95=${Math.round(times[284])}ms, both nk1 & nk2 received hp_version=303`);

    // ============ PHASE 3: Cross-node stale WS eviction (Bug #2) ============
    // Re-login sub2's account on nk1 -> bumps player_login_sessions.generation -> nk2 must evict sub2 from stream (and disconnect if supported)
    await authCustom(port1After, sub2Acc.customId, false);
    for (let i = 0; i < 45 && !sub2.isClosed(); i++) {
      await new Promise((r) => setTimeout(r, 150));
    }
    // Emit hp_version=304 after eviction window (up to ~6.7s) to verify sub2 on nk2 no longer receives stream_data even if WS stayed open
    await new Promise((r) => setTimeout(r, 3500));
    sql("UPDATE thien_dao_boss_instances SET hp=99996980,hp_version=304 WHERE server_id='s001'");
    sql(`INSERT INTO log_economy.thien_dao_outbox(server_id,generation,season_id,hp_version,event_type,payload)
      VALUES('s001',1,'season_1',304,'hp_changed','{"hp":"99996980","status":"active"}'::jsonb)`);
    for (let i = 0; i < 30 && !sub3.streamUpdates().some((u) => u.hp_version === '304'); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(sub3.streamUpdates().some((u) => u.hp_version === '304'), 'sub3 on nk1 missed hp_version=304');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(sub2.streamUpdates().some((u) => u.hp_version === '304'), false,
      'Bug #2 failed: stale sub2 on nk2 still received hp_version=304 after re-login on nk1');
    console.log(`PASS Phase 3: cross-node stale WS eviction on nk2 (closed=${sub2.isClosed()}, missed_304_after_evict=true)`);
  } finally {
    for (const s of socketsToClose) try { s.close(); } catch (_) {}
    try { run('unpause', nk1); } catch (_) {}
    for (const name of [sidecar, nk2, nk1, pg]) try { run('rm', '-f', name); } catch (_) {}
    try { run('network', 'rm', network); } catch (_) {}
    const resolved = path.resolve(dir);
    const tempRoot = path.resolve(os.tmpdir()) + path.sep;
    if (resolved.startsWith(tempRoot)) fs.rmSync(resolved, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
