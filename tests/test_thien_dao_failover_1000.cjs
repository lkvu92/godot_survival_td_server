const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repoServerDir = path.resolve(__dirname, '..');
const sidecarSource = path.join(__dirname, 'fixtures', 'c308_failover_sidecar.cjs');
const suffix = `failover_${process.pid}`;
const network = `c308-fo-net-${process.pid}`;
const pg = `c308-fo-pg-${process.pid}`;
const nk1 = `c308-fo-nk1-${process.pid}`;
const nk2 = `c308-fo-nk2-${process.pid}`;
const sidecar = `c308-fo-sc-${process.pid}`;
const adminId = '00000000-0000-0000-0000-000000000308';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c308-fo-'));

const run = (...args) => execFileSync('docker', args, {
  encoding: 'utf8',
  timeout: 60000,
  stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

const sql = (statement) => run('exec', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-At', '-U', 'postgres', '-d', 'nakama', '-c', statement);

function captureStats(containers) {
  try {
    return run('stats', '--no-stream', '--format', '{{.Name}}\tCPU={{.CPUPerc}}\tMem={{.MemUsage}}\tNetIO={{.NetIO}}', ...containers);
  } catch (e) {
    return `stats_err: ${e.message}`;
  }
}

async function waitFile(filePath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const fatalLocal = path.join(dir, 'sidecar_fatal.json');
    if (fs.existsSync(fatalLocal)) {
      throw new Error(`Sidecar fatal: ${fs.readFileSync(fatalLocal, 'utf8')}`);
    }
    if (fs.existsSync(filePath)) {
      try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        // The sidecar may have created the file but not finished writing it.
      }
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timeout waiting for ${path.basename(filePath)}`);
}

async function main() {
  const report = { startedAt: new Date().toISOString() };
  try {
    fs.mkdirSync(path.join(dir, 'build'));
    fs.copyFileSync(path.join(repoServerDir, 'nakama/data/build/index.js'), path.join(dir, 'build/index.js'));
    const dsn = `postgres:local-smoke-only@${pg}:5432/nakama`;
    fs.writeFileSync(path.join(dir, 'local1.yml'),
      `name: c308_fo_1\ndata_dir: /nakama/data\ndatabase:\n  address: ["${dsn}"]\nruntime:\n  js_entrypoint: build/index.js\n`);
    fs.writeFileSync(path.join(dir, 'local2.yml'),
      `name: c308_fo_2\ndata_dir: /nakama/data\ndatabase:\n  address: ["${dsn}"]\nruntime:\n  js_entrypoint: build/index.js\n`);

    run('network', 'create', network);
    run('run', '-d', '--rm', '--name', pg, '--network', network,
      '-e', 'POSTGRES_PASSWORD=local-smoke-only', '-e', 'POSTGRES_DB=nakama', 'postgres:16-alpine');
    let databaseReady = false;
    for (let i = 0; i < 80; i++) {
      try {
        sql('SELECT 1');
        databaseReady = true;
        break;
      } catch (_) { await new Promise((r) => setTimeout(r, 250)); }
    }
    assert.ok(databaseReady, 'PostgreSQL did not accept a query before Nakama migration');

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
      '--runtime.env', 'THIEN_DAO_COMBAT_READY=false',
    ];
    run('run', '-d', '--name', nk1, '--network', network, '-p', '127.0.0.1::7350',
      '-v', `${dir}:/nakama/data:ro`, 'heroiclabs/nakama:3.24.2',
      '--config', '/nakama/data/local1.yml', ...commonArgs);
    for (let i = 0; i < 120; i++) {
      const l = run('logs', nk1);
      if (l.includes('Failed initializing runtime modules')) throw new Error(`nk1 init failed: ${l.slice(-2000)}`);
      if (l.includes('Startup done')) break;
      await new Promise((r) => setTimeout(r, 250));
    }

    sql('CREATE SCHEMA IF NOT EXISTS log_economy');
    const auditFile = path.join(repoServerDir, 'migrations/277_admin_audit_atomic.sql');
    run('cp', auditFile, `${pg}:/tmp/277_admin_audit_atomic.sql`);
    run('exec', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama', '-f', '/tmp/277_admin_audit_atomic.sql');
    for (const number of [308,309,310,311,312,313,314,315,316,317,318,319,320,321,322,323,324]) {
      const file = fs.readdirSync(path.join(repoServerDir, 'migrations')).find((n) => n.startsWith(`${number}_thien_dao_`) && n.endsWith('.sql'));
      run('cp', path.join(repoServerDir, 'migrations', file), `${pg}:/tmp/${file}`);
      run('exec', pg, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'nakama', '-f', `/tmp/${file}`);
    }
    sql("INSERT INTO game_servers(server_id,display_name,status) VALUES('s001','C308 failover fixture','open')");
    sql(`INSERT INTO thien_dao_boss_instances(server_id,generation,season_id,boss_id,status,hp,max_hp,config_version)
      VALUES('s001',1,'season_1','thien_dao_ha_gioi','active',900,1000,1)`);
    sql("UPDATE thien_dao_boss_instances SET hp_version=2 WHERE server_id='s001'");

    const port = Number(run('port', nk1, '7350/tcp').match(/:(\d+)$/)?.[1]);
    execFileSync('python', ['-B', path.join(repoServerDir, 'nakama/seed_all.py')], {
      encoding: 'utf8', timeout: 120000,
      env: { ...process.env, NAKAMA_URL: `http://127.0.0.1:${port}`, NAKAMA_SEED_URL: '', NAKAMA_HTTP_KEY: 'defaulthttpkey', NAKAMA_SEED_TIMEOUT: '90' },
    });

    // Boot warm standby nk2 AFTER migrations/seed (realistic standby node)
    run('run', '-d', '--name', nk2, '--network', network,
      '-v', `${dir}:/nakama/data:ro`, 'heroiclabs/nakama:3.24.2',
      '--config', '/nakama/data/local2.yml', ...commonArgs);
    let nk2Ready = false;
    for (let i = 0; i < 120; i++) {
      const l2 = run('logs', nk2);
      if (l2.includes('Failed initializing runtime modules')) throw new Error(`nk2 init failed: ${l2.slice(-2000)}`);
      if (l2.includes('Startup done')) { nk2Ready = true; break; }
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(nk2Ready, 'nk2 did not reach Startup done');

    // Create 1000 real accounts + seed ready characters
    const accounts = new Array(1000);
    const authHeader = 'Basic ' + Buffer.from('defaultkey:').toString('base64');
    for (let start = 0; start < 1000; start += 20) {
      await Promise.all(Array.from({ length: 20 }, async (_, k) => {
        const i = start + k;
        const resp = await fetch(`http://127.0.0.1:${port}/v2/account/authenticate/custom?create=true`, {
          method: 'POST',
          headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: `c308-fo-${process.pid}-${i}` }),
        });
        assert.equal(resp.status, 200);
        const token = (await resp.json()).token;
        const uid = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).uid;
        accounts[i] = { token, uid };
      }));
    }
    for (let offset = 0; offset < 1000; offset += 100) {
      const batch = accounts.slice(offset, offset + 100);
      sql(`INSERT INTO player_characters(account_id,server_id,generation,status) VALUES ${batch.map((a) => `('${a.uid}','s001',1,'ready')`).join(',')}`);
      sql(`INSERT INTO storage(user_id,collection,key,value,version) VALUES ${batch.map((a) => `('${a.uid}','player_profiles','s001:g1:main','{"level":99,"exp":56961983}'::jsonb,'fixture')`).join(',')}`);
    }
    fs.writeFileSync(path.join(dir, 'tokens.json'), JSON.stringify(accounts.map((a) => a.token)));

    // Start sidecar inside Docker network
    fs.copyFileSync(sidecarSource, path.join(dir, 'failover_sidecar.cjs'));
    run('run', '-d', '--name', sidecar, '--network', network, '-v', `${dir}:/load`,
      'node:22-alpine', 'node', '/load/failover_sidecar.cjs', '/load/tokens.json');
    await waitFile(path.join(dir, 'sidecar_boot.json'), 15000);

    let cmdSeq = 0;
    async function sendCmd(cmdObj, timeoutMs = 60000) {
      cmdSeq++;
      const seq = cmdSeq;
      fs.writeFileSync(path.join(dir, `cmd_${seq}.json`), JSON.stringify(cmdObj));
      return await waitFile(path.join(dir, `res_${seq}.json`), timeoutMs);
    }

    // ============ PHASE 1: Warm Standby (nk1 active 1000 conns, nk2 idle standby) ============
    cmdSeq++;
    const p1Seq = cmdSeq;
    fs.writeFileSync(path.join(dir, `cmd_${p1Seq}.json`), JSON.stringify({
      action: 'connect_and_subscribe', wsUrl: `ws://${nk1}:7350`, concurrency: 100, timeoutMs: 15000,
    }));
    await new Promise((r) => setTimeout(r, 350));
    const p1StormStats = captureStats([nk1, nk2, pg]);
    const p1Sub = await waitFile(path.join(dir, `res_${p1Seq}.json`), 60000);
    assert.equal(p1Sub.succeeded, 1000, `Phase 1 subscribe failed: ${JSON.stringify(p1Sub)}`);
    assert.equal(p1Sub.failed, 0);

    const p1Waves = [];
    for (let v = 2; v <= 6; v++) {
      cmdSeq++;
      const wSeq = cmdSeq;
      fs.writeFileSync(path.join(dir, `cmd_${wSeq}.json`), JSON.stringify({
        action: 'expect_wave', waveId: `warm_${v}`, expectedVersion: String(v), timeoutMs: 10000,
      }));
      await waitFile(path.join(dir, `armed_${wSeq}.json`), 5000);
      const t0 = Date.now();
      sql(`UPDATE thien_dao_boss_instances SET hp=${900 - v},hp_version=${v} WHERE server_id='s001'`);
      sql(`INSERT INTO log_economy.thien_dao_outbox(server_id,generation,season_id,hp_version,event_type,payload)
        VALUES('s001',1,'season_1',${v},'hp_changed',jsonb_build_object('hp',(900-${v})::text,'status','active'))`);
      const wRes = await waitFile(path.join(dir, `res_${wSeq}.json`), 10000);
      assert.equal(wRes.receivedCount, 1000, `nk2 stole or dropped packet v=${v}: ${JSON.stringify(wRes)}`);
      p1Waves.push({
        version: v,
        receivedCount: wRes.receivedCount,
        sqlInsertToLastMs: wRes.lastAtMs - t0,
        spreadMs: wRes.spreadMs,
      });
      const elapsed = Date.now() - t0;
      if (elapsed < 700) await new Promise((r) => setTimeout(r, 700 - elapsed));
    }
    report.phase1_warmStandby = { subscribe: p1Sub, stormStats: p1StormStats, waves: p1Waves };

    // ============ PHASE 2: nk1 Timeout Simulation (docker pause nk1 -> reconnect 1000 to nk2) ============
    run('pause', nk1);
    const failoverStartedAt = Date.now();
    cmdSeq++;
    const p2Seq = cmdSeq;
    fs.writeFileSync(path.join(dir, `cmd_${p2Seq}.json`), JSON.stringify({
      action: 'connect_and_subscribe', wsUrl: `ws://${nk2}:7350`, concurrency: 100, timeoutMs: 15000,
    }));
    await new Promise((r) => setTimeout(r, 350));
    const p2StormStats = captureStats([nk2, pg]);
    const p2Sub = await waitFile(path.join(dir, `res_${p2Seq}.json`), 60000);
    assert.equal(p2Sub.succeeded, 1000, `Phase 2 failover subscribe failed: ${JSON.stringify(p2Sub)}`);
    assert.equal(p2Sub.failed, 0);
    report.phase2_nk1TimeoutFailover = {
      totalFailoverReconnectMs: Date.now() - failoverStartedAt,
      subscribe: p2Sub,
      nk2StormStats: p2StormStats,
    };

    // ============ PHASE 3: Post-Failover Fanout & Burst on nk2 (nk1 still paused) ============
    cmdSeq++;
    const sSeq = cmdSeq;
    fs.writeFileSync(path.join(dir, `cmd_${sSeq}.json`), JSON.stringify({
      action: 'expect_wave', waveId: 'nk2_single_7', expectedVersion: '7', timeoutMs: 10000,
    }));
    await waitFile(path.join(dir, `armed_${sSeq}.json`), 5000);
    const tSingle = Date.now();
    sql("UPDATE thien_dao_boss_instances SET hp=893,hp_version=7 WHERE server_id='s001'");
    sql(`INSERT INTO log_economy.thien_dao_outbox(server_id,generation,season_id,hp_version,event_type,payload)
      VALUES('s001',1,'season_1',7,'hp_changed','{"hp":"893","status":"active"}'::jsonb)`);
    const nk2Single = await waitFile(path.join(dir, `res_${sSeq}.json`), 10000);
    assert.equal(nk2Single.receivedCount, 1000);

    cmdSeq++;
    const bSeq = cmdSeq;
    fs.writeFileSync(path.join(dir, `cmd_${bSeq}.json`), JSON.stringify({
      action: 'expect_wave', waveId: 'nk2_burst_1007', expectedVersion: '1007', timeoutMs: 15000,
    }));
    await waitFile(path.join(dir, `armed_${bSeq}.json`), 5000);
    const tBurst = Date.now();
    sql(`INSERT INTO log_economy.thien_dao_outbox(server_id,generation,season_id,hp_version,event_type,payload)
      SELECT 's001',1,'season_1',v,'hp_changed',jsonb_build_object('hp',(1000-v)::text,'status','active')
      FROM generate_series(8,1007) AS v`);
    let burstAckMs = null;
    for (let i = 0; i < 80; i++) {
      if (sql("SELECT last_sent_version FROM log_economy.thien_dao_stream_delivery WHERE server_id='s001'") === '1007'
        && sql("SELECT count(*) FROM log_economy.thien_dao_outbox WHERE server_id='s001' AND dispatched_at IS NULL") === '0') {
        burstAckMs = Date.now() - tBurst;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(burstAckMs !== null, 'nk2 did not ACK burst outbox');
    const nk2Burst = await waitFile(path.join(dir, `res_${bSeq}.json`), 15000);
    assert.equal(nk2Burst.receivedCount, 1000);
    assert.equal(nk2Burst.duplicates, 0);
    assert.equal(nk2Burst.unexpectedCount, 0);
    await new Promise((r) => setTimeout(r, 500));
    const postAudit = await sendCmd({ action: 'audit_extra' });
    assert.equal(postAudit.extraCount, 0);
    assert.equal(postAudit.closeCount, 0);

    report.phase3_nk2PostFailover = {
      single: {
        sqlInsertToFirstMs: nk2Single.firstAtMs - tSingle,
        sqlInsertToAll1000Ms: nk2Single.lastAtMs - tSingle,
        spreadMs: nk2Single.spreadMs,
        offsetStatsMs: nk2Single.offsetStatsMs,
      },
      burst1000: {
        outboxAckMs: burstAckMs,
        sqlInsertToFirstMs: nk2Burst.firstAtMs - tBurst,
        sqlInsertToAll1000Ms: nk2Burst.lastAtMs - tBurst,
        spreadMs: nk2Burst.spreadMs,
        offsetStatsMs: nk2Burst.offsetStatsMs,
        postAudit,
      },
      nk2SteadyStats: captureStats([nk2, pg]),
    };

    await sendCmd({ action: 'shutdown' });
    const outPath = path.join(repoServerDir, 'docs', 'reports', 'C308_FAILOVER_1000_RESULT.json');
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log('PASS FAILOVER TEST -> ' + outPath);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    try { run('unpause', nk1); } catch (_) {}
    for (const name of [sidecar, nk2, nk1, pg]) {
      try { run('rm', '-f', name); } catch (_) {}
    }
    try { run('network', 'rm', network); } catch (_) {}
    const resolved = path.resolve(dir);
    const tempRoot = path.resolve(os.tmpdir()) + path.sep;
    if (resolved.startsWith(tempRoot)) fs.rmSync(resolved, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
