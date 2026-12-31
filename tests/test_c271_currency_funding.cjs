// Compile the actual reporting view over synthetic rows only. No persistent objects.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync}=require('node:child_process');
const migration=fs.readFileSync(path.join(__dirname,'../migrations/423_c271_currency_funding.sql'),'utf8');
const query=migration.match(/WITH entries AS[\s\S]*?(?=;\s*COMMIT;)/)[0];
const output=execFileSync('docker',['exec','-i',process.env.C271_PG_CONTAINER||'ttl-data-dev-postgres-1','psql','-X','-U','nakama','-qAt','-v','ON_ERROR_STOP=1'],{encoding:'utf8',input:`
BEGIN READ ONLY;
WITH ledger(ledger_id,scope,delta,balance_after,source) AS (
  VALUES (1,'s001:g1',100,100,'mail_claim'),(2,'s001:g1',-60,40,'spend'),
         (3,'s001:g1',50,90,'event_claim'),(4,'s001:g1',-10,80,'spend'),
         (5,'s002:g1',30,30,'opening'),(6,'s002:g1',20,50,'mail_claim'),
         (7,'s002:g1',-35,15,'spend'),(8,'s001:g2',10,90,'event_claim'),
         (9,'s003:g1',20,20,'mail_claim')
), l0 AS (
  SELECT *,1 AS user_id,'gold' AS asset_id,'currency' AS asset_type,ledger_id AS operation_id,1 AS op_date,'m_'||ledger_id AS ref_id FROM ledger
), deliveries AS (
  SELECT 1 AS user_id,'player_mail_deliveries' AS collection,scope||':'||ref_id AS key,
         '{"source_type":"purchase","source_id":"purchase:verified"}'::jsonb AS value FROM l0 WHERE source='mail_claim'
), orders AS (
  SELECT '1' AS user_id,server AS target_server_id,1 AS target_generation,'fulfilled' AS status,'verified' AS purchase_token_hash
  FROM (VALUES ('s001'),('s002')) a(server)
), balances AS (
  SELECT DISTINCT ON(scope) user_id,scope,asset_type,asset_id,balance_after AS balance FROM l0 ORDER BY scope,ledger_id DESC
), result AS (
  ${query.replaceAll('log_economy.v_resource_ledger_decoded','l0').replaceAll('log_economy.v_resource_operation_decoded','l0')
    .replaceAll('log_economy.resource_balance','balances').replaceAll('public.storage','deliveries').replaceAll('public.monetization_purchase_orders','orders')}
)
SELECT scope,paid_balance,free_balance,unclassified_balance,ledger_continuous FROM result ORDER BY scope;
ROLLBACK;
`});
assert.deepEqual(output.trim().split(/\r?\n/),[
  's001:g1|40|40|0|t','s001:g2|0|0|90|f','s002:g1|15|0|0|t','s003:g1|0|0|20|t'
]);
console.log('PASS C271 funding: credit order, free-first, legacy, gap, cross-scope receipt');
