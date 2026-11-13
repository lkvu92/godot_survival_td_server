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

  console.log('--- TEST 1: admin_talisman_list ---');
  const rList = await fetch('http://127.0.0.1:7350/v2/rpc/admin_talisman_list', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: '"{}"'
  });
  console.log('Status:', rList.status);
  const dataList = await rList.json();
  const payloadList = JSON.parse(dataList.payload);
  console.log('Success:', payloadList.success, 'Total talismans:', payloadList.data?.length);
  if (payloadList.data?.length > 0) {
    const first = payloadList.data[0];
    console.log('First talisman:', first.id, first.display_name, 'levels count:', first.levels?.length);
  }

  console.log('\n--- TEST 2: admin_talisman_get ---');
  const rGet = await fetch('http://127.0.0.1:7350/v2/rpc/admin_talisman_get', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(JSON.stringify({ id: 1 }))
  });
  const dataGet = await rGet.json();
  const payloadGet = JSON.parse(dataGet.payload);
  console.log('Get ID 1:', payloadGet.success, payloadGet.data?.display_name, 'level 2 cost:', payloadGet.data?.levels?.[1]?.gold_cost);

  console.log('\n--- TEST 3: admin_talisman_material_list ---');
  const rMat = await fetch('http://127.0.0.1:7350/v2/rpc/admin_talisman_material_list', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(JSON.stringify({ limit: 5 }))
  });
  const dataMat = await rMat.json();
  const payloadMat = JSON.parse(dataMat.payload);
  console.log('Materials:', payloadMat.success, payloadMat.data?.items?.length, 'items');
}

test().catch(console.error);

