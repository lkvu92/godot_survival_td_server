'use strict';
// Same SQL as db_lifecycle. Never apply unrelated pending migrations on dev.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { nk, sandbox } = require('./apply_hero8_local.cjs').buildVmRuntime();
const name = '0014_c378_shield_priority.sql';
const sql = fs.readFileSync(path.join(__dirname,'../db/migrations',name),'utf8');
const digest = crypto.createHash('sha256').update(sql).digest('hex');
const applied = nk.sqlQuery('SELECT sha256 FROM public.schema_migrations_v1 WHERE filename=$1',[name]);
if (applied.length) assert.equal(applied[0].sha256,digest,'C378 migration checksum mismatch');
const apply = process.argv.includes('--apply');
const check = `
DO $verify$
BEGIN
  IF (SELECT count(*) FROM public.game_skills s, jsonb_array_elements(s.levels) l
      WHERE s.id LIKE 'hero_%' AND l->>'pierce_policy' IN ('normal','unblockable')) <> 150 THEN
    RAISE EXCEPTION 'C378 requires all 150 tiers';
  END IF;
END $verify$;`;
if (!applied.length) {
  const record = `INSERT INTO public.schema_migrations_v1(filename,sha256) VALUES ('${name}','${digest}');`;
  assert(sql.trimEnd().endsWith('COMMIT;'));
  nk.sqlExec(sql.trimEnd().slice(0,-7)+check+(apply?record+'COMMIT;':'ROLLBACK;'));
}
console.log(name, applied.length?'already applied':apply?'applied':'dry run passed');
if(apply && (!applied.length || process.argv.includes('--republish'))) {
  const result=JSON.parse(sandbox.publishValidatedConfig('operator:c378',nk,'{}'));
  console.log(result);
  assert.equal(result.status,'ok');
  assert(result.release_id);
  assert.equal(sandbox.getActiveContentReleaseId(nk),result.release_id);
}
