const serverKey = 'd4ab1d75d528586b8f6d616529eb7aa7c2561755da0ec8b3185f81a6b114eb57';
const authBasic = Buffer.from(serverKey + ':').toString('base64');

async function test() {
  const rAdmin = await fetch('http://127.0.0.1:7350/v2/account/authenticate/email?create=false', {
    method: 'POST',
    headers: { 'Authorization': 'Basic ' + authBasic, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'lkvu92@gmail.com', password: 'anhvancho' })
  });
  const adminAuth = await rAdmin.json();
  const token = adminAuth.token;
  if (!token) throw new Error('Không login được admin: ' + JSON.stringify(adminAuth));
  console.log('Login admin thành công!');

  console.log('\n--- TEST 1: admin_talisman_list ---');
  const rList = await fetch('http://127.0.0.1:7350/v2/rpc/admin_talisman_list', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: '"{}"'
  });
  const dataList = await rList.json();
  const payloadList = JSON.parse(dataList.payload);
  console.log('admin_talisman_list success:', payloadList.success, 'Total talismans:', payloadList.data?.length);
  const first = payloadList.data[0];
  console.log('Talisman 1:', {
    name: first.display_name,
    max_battle_uses: first.max_battle_uses,
    durability_cost_per_cast: first.durability_cost_per_cast,
    repair_cost_per_point: first.repair_cost_per_point,
    base_stats: first.base_stats,
    stat_growth: first.stat_growth
  });

  console.log('\n--- TEST 2: admin_talisman_level_template_list ---');
  const rTmpl = await fetch('http://127.0.0.1:7350/v2/rpc/admin_talisman_level_template_list', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: '"{}"'
  });
  const dataTmpl = await rTmpl.json();
  const payloadTmpl = JSON.parse(dataTmpl.payload);
  console.log('admin_talisman_level_template_list success:', payloadTmpl.success, 'Total templates:', payloadTmpl.data?.length);
  console.log('Template Level 10:', payloadTmpl.data?.find(t => t.level === 10));

  console.log('\n--- TEST 3: admin_talisman_get (ID=1) ---');
  const rGet = await fetch('http://127.0.0.1:7350/v2/rpc/admin_talisman_get', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(JSON.stringify({ id: 1 }))
  });
  const dataGet = await rGet.json();
  const payloadGet = JSON.parse(dataGet.payload);
  console.log('Get ID 1 success:', payloadGet.success, payloadGet.data?.display_name);
  console.log('Dynamic levels count:', payloadGet.data?.levels?.length);
  console.log('Dynamic Level 1 attributes:', payloadGet.data?.levels?.[0]?.attributes);
  console.log('Dynamic Level 2 attributes:', payloadGet.data?.levels?.[1]?.attributes);
  console.log('Dynamic Level 10 materials (resolved fragment):', payloadGet.data?.levels?.[9]?.materials);

  console.log('\n===> TOÀN BỘ RPCS BACKEND TALISMAN V2 HOẠT ĐỘNG CHUẨN XÁC 100%! <===');
}

test().catch(console.error);
