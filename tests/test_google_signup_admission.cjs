const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({ beforeSingleLogin: (_ctx, _logger, _nk, req) => req });
vm.runInContext(fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/account_identity.js'), 'utf8'), context);
const hooks = fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/account_link.js'), 'utf8');
vm.runInContext(hooks.slice(hooks.indexOf('function gameRate('), hooks.indexOf('function beforeDeviceRate(')), context);
const before = vm.runInContext('identityBeforeGoogle', context);
const ctx = { env: { ACCOUNT_IDENTITY_ENABLED: 'true' } };

for (const [decision,code] of [['limit',8],['unavailable',14]]) {
    const nk={httpRequest(url){
        assert.ok(url.endsWith('/game-rate'));
        return {code:200,body:JSON.stringify({decision,retry_after:3})};
    }};
    assert.throws(()=>before({env:{...ctx.env,GAME_RATE_MODE:'enforce'}},{},nk,{account:{}}),e=>e.code===code);
}

function signIn({ linked = false, email = 'Owner@Gmail.com', owners = [false], reserve = true, create = false }) {
    const calls = [];
    const nk = {
        uuidv4: () => 'reservation-owner',
        httpRequest: () => ({ code: 200, body: JSON.stringify({ success: true, subject: 'google-sub', authoritative_email: email }) }),
        sqlQuery(query, args) {
            if (query.includes('WHERE google_id=')) return linked ? [{}] : [];
            if (query.includes('lower(email)')) {
                assert.deepEqual(Array.from(args), ['owner@gmail.com']);
                const owner = owners.shift();
                return owner ? [owner === true ? {} : owner] : [];
            }
            assert.match(query, /ON CONFLICT\(email\)/);
            calls.push('reserve');
            return reserve ? [{}] : [];
        },
        sqlExec() { calls.push('release'); },
    };
    const call = () => before(ctx, {}, nk, { create, account: { token: 'verified-by-provider', vars: { c232_signup_owner: 'forged' } } });
    return { call, calls };
}

assert.equal(signIn({ linked: true, email: '' }).call().account.vars.c232_signup_owner, '');
assert.throws(signIn({ owners: [true], create: true }).call, { message: 'GOOGLE_LINK_REQUIRED' });
assert.throws(signIn({ owners: [true] }).call, { message: 'GOOGLE_LINK_REQUIRED' });
assert.throws(signIn({ owners: [{ linked: true }] }).call, { message: 'GOOGLE_LINK_CONFLICT' });
assert.throws(signIn({ owners: [{ unavailable: true }] }).call, { message: 'GOOGLE_ACCOUNT_UNAVAILABLE' });
assert.throws(signIn({ email: '', create: true }).call, { message: 'GOOGLE_VERIFIED_EMAIL_REQUIRED' });
assert.throws(signIn({}).call, { message: 'GOOGLE_SIGNUP_REQUIRED' });
assert.throws(signIn({ reserve: false, create: true }).call, { message: 'IDENTITY_SIGNUP_IN_PROGRESS' });
const concurrent = signIn({ owners: [false, true], create: true });
assert.throws(concurrent.call, { message: 'GOOGLE_LINK_REQUIRED' });
assert.deepEqual(concurrent.calls, ['reserve', 'release']);
assert.equal(signIn({ create: true }).call().account.vars.c232_signup_owner, 'reservation-owner');
console.log('PASS Google account admission: subject precedence, email collision, signup intent and reservation');
