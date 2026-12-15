const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve('../nakama/data/build/index.js'), 'utf8'),ctx);
const timeout = new Error('query_wait_timeout private-details');
const unrelated = new Error('other failure');
function check(flag, gate, catalog, expected, status, failure) {
    const reads = [], metrics = [];
    const nk = {
        uuidv4: ()=>'trace', leaderboardRecordWrite(){},
        sqlQuery(q) {
            const phase = q.includes('account_archive_restore_gate') ? 'gate' :
                q.includes('stamp_calc') ? 'catalog' : 'unexpected';
            reads.push(phase);
            const value = phase==='gate' ? gate : catalog;
            if (value instanceof Error) throw value;
            return phase==='gate' ? [{state:value}] : [];
        }
    };
    const logger={info:s=>metrics.push(JSON.parse(s)),error(){},warn(){}};
    const invoke=()=>ctx.linkedRpc_award_stage_progression({
        userId:'actor',env:{RPC_INGRESS_METRICS:'true',C309_SETTLEMENT_PREFLIGHT:flag}
    },logger,nk,'{}');
    if (failure) {
        assert.throws(invoke,e=>failure===503 ?
            e.code===14 && e.message==='Service temporarily unavailable' : e===failure);
    } else {
        assert.equal(JSON.parse(invoke()).reason,'ARCHIVE_RESTORE_BLOCKED');
    }
    assert.deepEqual(reads,expected);
    assert.deepEqual(metrics.map(m=>m.status),[status]);
    assert.doesNotMatch(JSON.stringify(metrics),/private-details/);
}
check('true',timeout,null,['gate'],503,503);
check('true','ready',timeout,['gate','catalog'],503,503);
check('true','blocked',null,['gate'],503);
check('true',unrelated,null,['gate'],500,unrelated);
check(undefined,'blocked',timeout,['catalog','gate'],503);
check('false',timeout,null,['catalog','gate'],500,timeout);
console.log('PASS C309 settlement preflight 6/6');
