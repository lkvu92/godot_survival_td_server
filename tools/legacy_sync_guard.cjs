// C119/C225 guard: Legacy JSON->DB sync/install tools are retired from overwriting an initialized database.
// Read-only modes (--check, --verify, or no --apply when supported) remain available; mutating runs are blocked once game_seed_initialization exists.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

function assertLegacySyncAllowed(toolName, options = {}) {
  const args = process.argv.slice(2);
  const readOnlyFlags = options.readOnlyFlags || ['--check', '--verify'];
  const requiresApply = options.requiresApply === true;
  const isReadOnly = args.some(arg => readOnlyFlags.includes(arg)) || (requiresApply && !args.includes('--apply'));
  if (isReadOnly) return;

  const pgContainer = options.pgContainer || 'survival_td_local-postgres-1';
  let state = '';
  try {
    const info = JSON.parse(execFileSync('docker', ['inspect', pgContainer], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }))[0];
    const env = Object.fromEntries((info.Config.Env || []).map(entry => {
      const idx = entry.indexOf('=');
      return [entry.slice(0, idx), entry.slice(idx + 1)];
    }));
    const user = env.POSTGRES_USER || 'postgres';
    const db = env.POSTGRES_DB || 'nakama';
    state = execFileSync(
      'docker',
      ['exec', '-i', pgContainer, 'psql', '-XAtq', '-U', user, '-d', db, '-v', 'ON_ERROR_STOP=1'],
      {
        input: "SELECT CASE WHEN to_regclass('game_seed_initialization') IS NULL THEN '' ELSE COALESCE((SELECT state FROM game_seed_initialization WHERE id='initial_data' LIMIT 1), '') END;",
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe']
      }
    ).trim();
  } catch (_) {
    // If container inspection fails, let the script's own preflight report the error or block by default.
  }

  if (state === 'initialized' || state === 'adopted_existing') {
    console.error(JSON.stringify({
      status: 'BLOCKED_LEGACY_SYNC_TOOL',
      tool: toolName,
      seed_state: state,
      message: `Legacy JSON->DB sync tool '${toolName}' is locked because database seed state is '${state}'. Use Admin/Portal APIs or an explicit state-checked migration instead.`
    }));
    process.exit(1);
  }
}

module.exports = { assertLegacySyncAllowed };

