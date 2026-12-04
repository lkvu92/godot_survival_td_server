const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { literal } = require('./enemy_catalog_db.cjs');
const names = ['Ngoại Môn Ma Uyên', 'Huyết Nham Cổ Đạo', 'Hắc Phong Tuyệt Cốc', 'Ma Kỳ Tiền Tuyến', 'Ngân Kích Ma Điện',
    'Vực Tro Bất Tận', 'Ma Giáp Trấn Quan', 'U Minh Hồn Trì', 'Thiên Ma Cấm Địa', 'Vương Tọa Ma Uyên'];
const enemies = { ma_linh_ha: 'Ma Linh Hạ', ma_linh_trung: 'Ma Linh Trung', ma_linh_thuong: 'Ma Linh Thượng',
    ma_thong_linh: 'Ma Thống Lĩnh', ma_tuong: 'Ma Tướng', ma_quan: 'Ma Quân', ma_vuong: 'Ma Vương' };
const file = path.resolve(__dirname, '../data/c287_ma_uyen_authoring.json');
const source = JSON.parse(fs.readFileSync(file, 'utf8'));
source.arc.display_name = 'Ma Uyên';
source.arc.description = 'Vượt Hắc Môn, phá ma trận và tiến vào vương tọa dưới đáy vực.';
for (const [id, name] of Object.entries(enemies)) source.species[id].display_name = name;
for (const [index, stage] of source.stages.entries()) {
    stage.display_name = names[index];
    stage.description = 'Ma Uyên';
    for (const wave of stage.waves) wave.display_name = 'Đợt ' + wave.wave_index;
}
fs.writeFileSync(file, JSON.stringify(source, null, 2) + '\n', 'utf8');
if (!process.argv.includes('--apply')) process.exit(0);
const container = 'ttl-data-dev-postgres-1';
const target = JSON.parse(execFileSync('docker', ['inspect', container], { encoding: 'utf8' }))[0];
if (!target.State.Running || !target.NetworkSettings.Ports['5432/tcp'].some(port => port.HostIp === '127.0.0.1' && port.HostPort === '15433')) {
    throw Error('Expected loopback develop database');
}
const values = rows => Object.entries(rows).map(([id, name]) => '(' + literal(id) + ',' + literal(name) + ')').join(',');
const query = `BEGIN;
SET LOCAL lock_timeout='8s';
SELECT revision FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
CREATE TEMP TABLE c287_names(id text PRIMARY KEY,name text NOT NULL) ON COMMIT DROP;
INSERT INTO c287_names VALUES ${values(enemies)};
UPDATE game_arcs SET display_name=${literal(source.arc.display_name)}, description=${literal(source.arc.description)} WHERE id='arc_ma_uyen';
UPDATE game_stages s SET display_name=v.name,description='Ma Uyên' FROM (VALUES ${values(Object.fromEntries(source.stages.map(s => [s.id, s.display_name])))}) v(id,name)
WHERE s.id=v.id AND s.arc_id='arc_ma_uyen';
UPDATE game_stage_waves SET display_name='Đợt ' || (wave_index+1) WHERE stage_id IN (SELECT id FROM game_stages WHERE arc_id='arc_ma_uyen');
SELECT enemy_catalog_batch(
 (SELECT jsonb_agg(jsonb_build_object('table',t.kind,'id',t.id,'data',jsonb_set(t.data,'{display_name}',to_jsonb(n.name)),
 'active',t.active,'expected_revision',t.revision::text,'operation','save'))
 FROM (SELECT 'enemy_catalog' kind,id,data,active,revision FROM enemy_catalog UNION ALL
 SELECT 'enemy_visual_sets',id,data,active,revision FROM enemy_visual_sets) t JOIN c287_names n USING(id)),
 (SELECT revision FROM enemy_catalog_state WHERE id=1),'operator:local-c287-labels');
UPDATE enemy_catalog_state SET metadata=jsonb_set(metadata,'{waves}',
 (SELECT jsonb_agg(CASE WHEN w->>'stage_id' LIKE 'stage_8_%' THEN jsonb_set(w,'{display_name}',to_jsonb('Đợt ' || ((w->>'wave_index')::int+1))) ELSE w END)
 FROM jsonb_array_elements(metadata->'waves') w)) WHERE id=1;
SELECT enemy_catalog_publish(jsonb_set(r.snapshot,'{enemies}',
 (SELECT jsonb_agg(CASE WHEN n.id IS NULL THEN e ELSE jsonb_set(e,'{display_name}',to_jsonb(n.name)) END)
 FROM jsonb_array_elements(r.snapshot->'enemies') e LEFT JOIN c287_names n ON n.id=e->>'id')),
 s.revision,'operator:local-c287-labels','Repair Arc 8 Vietnamese labels')
 FROM enemy_catalog_state s JOIN enemy_catalog_releases r ON r.version=s.active_release WHERE s.id=1;
COMMIT;`;
console.log(execFileSync('docker', ['exec', '-i', container, 'sh', '-c',
    'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], { input: query, encoding: 'utf8' }).trim());
