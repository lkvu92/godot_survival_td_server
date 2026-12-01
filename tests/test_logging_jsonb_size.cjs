// Integration proof for the compiler's PostgreSQL jsonb::text storage bound.
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),crypto=require('crypto');
const {spawnSync}=require('child_process'),root=path.resolve(__dirname,'..');
const index=process.argv.indexOf('--postgres-container'),container=process.argv[index+1];
assert(index>=0&&/^ttl-c277-[a-z0-9-]+$/.test(container),'explicit task-owned Postgres container required');
const runtime=fs.readFileSync(path.join(root,'nakama/data/modules/build/progression_rpc.js'),'utf8');
const context=vm.createContext({});vm.runInContext(runtime,context);
const size=vm.runInContext('economyCampaignJsonbSize',context);
const values=[{},[],{a:1,b:[2,3]},'Tiếng Việt 😀',1e21,1e-7,-1.23e-7,1e100,5e-324,
 {value:'x'.repeat(262131)},{value:'x'.repeat(262132)}];
// Exercise both exponent signs, negative values and mantissa precision.
for(let exponent=-323;exponent<=308;exponent++)for(const mantissa of [1,-1.23456789012345]){
 const number=mantissa*Math.pow(10,exponent);if(Number.isFinite(number))values.push({number,nested:[number,'a,b:c']});
}
const rows=values.map((value,i)=>`(${i},'${JSON.stringify(value).replace(/'/g,"''")}'::jsonb,${size(value)})`);
const sql=`SELECT id,octet_length(value::text),bound FROM (VALUES ${rows.join(',')}) AS cases(id,value,bound) ORDER BY id;`;
const result=spawnSync('docker',['exec','-i',container,'psql','-U','postgres','-d','postgres','-X','-A','-t','-F','|','-v','ON_ERROR_STOP=1'],
 {input:sql,encoding:'utf8',maxBuffer:4*1024*1024});
assert.equal(result.status,0,result.stderr);
const actual=result.stdout.trim().split(/\r?\n/).map(row=>row.split('|').map(Number));
assert.equal(actual.length,values.length);
for(const [id,bytes,bound] of actual)assert(bytes<=bound,`underestimated case ${id}: ${bytes} > ${bound}`);
assert.equal(actual[9][1],262144);assert.equal(actual[10][1],262145);
const report={status:'PASS',scope:'isolated PostgreSQL 16 jsonb text size bound; no production mutation',cases:values.length,
 artifact_sha256:Object.fromEntries(['nakama/data/modules/progression_rpc.ts','nakama/data/modules/build/progression_rpc.js',
 'tests/test_logging_jsonb_size.cjs'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex')]))};
const output=process.argv.indexOf('--output');if(output>=0)fs.writeFileSync(path.resolve(process.argv[output+1]),JSON.stringify(report,null,2)+'\n');
console.log(`PASS PostgreSQL JSONB size bound: ${values.length} cases`);
