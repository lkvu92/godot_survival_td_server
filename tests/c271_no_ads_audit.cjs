// Run via node tests/test_c271_refund_matrix.cjs --audit-no-ads (isolated DB only).
const assert = require('node:assert/strict');
const D = 86400, P = 36500 * D;
const pack = (days, start, product = 'remove_ads_' + days + 'd') => [product, days*D, start*D];
const perm = start => pack(36500, start, 'remove_ads_permanent');
const base = [pack(30,0), perm(5)];
const fixtures = [
  ['A01',base,12*D,[1]], ['A02',base,35*D,[1]],
  ['A03',[pack(1,0),perm(.25)],7*3600,[1]],
  ['A04',[pack(7,0),pack(30,3),perm(5)],12*D,[2]],
  ['A05',[pack(7,0),pack(30,20),perm(25)],30*D,[2]],
  ['A06',base,12*D,[1],true], ['A07a',base,12*D,[0]],
  ['A07b',base,12*D,[0,1]], ['A08',[perm(0)],2*D,[0,0]],
  ['A09',[pack(3,0,'first_topup_pack'),perm(1)],2*D,[1]],
  ['A10',base,12*D,[1]],
  ...[-1,0,1].map(t=>['A11_'+t,base,30*D+t,[1]]),
  ['A12_replay',base,12*D,[1,1]],
  ['gap_after_expiry',[pack(7,0),perm(20)],22*D,[1]]
];
module.exports = async ({sql,makeUser,seedChar,createOrderAndGrant}) => {
  const rows=[];
  for (const [id,grants,age,revokes,financial=false] of fixtures) {
    const {uid}=await makeUser('na'+id);
    seedChar(uid);
    const orders=grants.map(([productId],i)=>createOrderAndGrant({uid,orderId:id+'-'+i,productId,gems:0}));
    const end = keep => grants.reduce((e,[,len,start],i)=>keep(i)?Math.max(start,e)+len:e,0);
    const init=end(()=>true)-age;
    const expected=financial?[]:revokes;
    const routes=financial?['C','O']:['L','C','LC','CL','OL','LO','O'];
    const statements=routes.map(route=>{
      const removed = route==='O'?[]:expected;
      const permanent=grants.some(([,len],i)=>len===P&&!removed.includes(i));
      const seconds=permanent?0:Math.max(0,end(i=>!removed.includes(i))-age);
      const ops=revokes.flatMap(i=>Array.from(route,kind=>{
        const o=orders[i];
        if(kind==='L')return "PERFORM void_store_purchase('"+o.tokenHash+"');";
        const params=JSON.stringify({source:'rtdn_void',environment:'production',purchase_order_id:o.orderId,token_hash:o.tokenHash,google_order_id:o.gpa,financial_only_no_revoke:financial});
        return "PERFORM c271_apply_order_revocation('"+params+"'::jsonb);";
      }));
      return `BEGIN;
        UPDATE refund_policy_versions SET policy=policy||'{"mode":"observe"}'::jsonb WHERE ${route.includes('O')};
        ${orders.map((o,i)=>`UPDATE monetization_purchases SET granted_seconds=${grants[i][1]}, consumed_at=now()+(${grants[i][2]-age})*interval '1 second',status='consumed' WHERE purchase_order_id='${o.orderId}';`).join('\n')}
        INSERT INTO player_monetization_entitlements(user_id,target_server_id,target_generation,no_ads_expires_at,source,last_product_id)
          VALUES ('${uid}','s001',1,now()+(${init})*interval '1 second','google_play','remove_ads_permanent'),
                 ('${uid}','s002',1,now()+interval '8 days','google_play','remove_ads_7d'),
                 ('${uid}','s001',2,now()+interval '2 days','google_play','remove_ads_1d');
        DO $$ BEGIN ${ops.join('\n')} END $$;
        SELECT json_build_object('id','${id}','route','${route}','expected',${seconds},'wantPermanent',${permanent},
          'permanent',EXISTS(SELECT 1 FROM monetization_purchases WHERE user_id='${uid}' AND product_id='remove_ads_permanent' AND status<>'voided' AND target_server_id='s001' AND target_generation=1),
          'scopeOk',count(*) FILTER(WHERE (target_server_id='s002' AND no_ads_expires_at=now()+interval '8 days') OR (target_generation=2 AND no_ads_expires_at=now()+interval '2 days'))=2,
          'expiry',max(extract(epoch FROM no_ads_expires_at-now())::bigint) FILTER(WHERE target_server_id='s001' AND target_generation=1))
          FROM player_monetization_entitlements WHERE user_id='${uid}';
        ROLLBACK;`;
    }).join('\n');
    let out;
    try {out=sql(statements);} catch(e){throw Error(id+' '+e.stderr);}
    const lines=out.split('\n').map(x=>JSON.parse(x));
    assert.equal(lines.length,routes.length);
    for(const r of lines){
      assert.notEqual(r.expiry,null);
      r.actual=r.permanent?0:Math.max(0,r.expiry);
      r.ok=r.scopeOk && r.permanent===r.wantPermanent && r.actual===r.expected;
      rows.push(r);
    }
  }
  console.log(JSON.stringify({total:rows.length,failures:rows.filter(r=>!r.ok),rows},null,2));
  if(rows.some(r=>!r.ok))process.exitCode=1;
};
