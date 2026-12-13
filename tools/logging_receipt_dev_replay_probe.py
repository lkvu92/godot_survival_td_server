"""Rollback-only local dev drill for expired/conflicting receipt replay."""
import argparse
import json
from pathlib import Path
import sys
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
from initialize_empty_local_catalog import load_env
from local_migration_credentials import migration_environment


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', action='store_true', required=True)
    parser.add_argument('--owner-id', required=True, help='Synthetic dev account owned by this probe')
    args = parser.parse_args()
    import psycopg
    from psycopg.conninfo import make_conninfo
    env_path = ROOT / 'nakama' / '.env.sv1.develop'
    env = migration_environment(load_env(env_path), env_path)
    dsn = make_conninfo(host='127.0.0.1',port=env['POSTGRES_DIRECT_PORT'],
                        dbname=env['POSTGRES_DB'],user=env['POSTGRES_USER'],
                        password=env['POSTGRES_PASSWORD'])
    owner = uuid.UUID(args.owner_id)
    request = 'receipt-dev-probe-'+uuid.uuid4().hex
    command = {'probe':request}
    results = {}
    with psycopg.connect(dsn,connect_timeout=5) as conn:
        try:
            custom_id = conn.execute("SELECT custom_id FROM public.users WHERE id=%s::uuid",
                                     (owner,)).fetchone()
            if not custom_id or not str(custom_id[0]).startswith('c277_vuser_27713_'):
                raise RuntimeError('SYNTHETIC_OWNER_REQUIRED')
            scope,key = conn.execute("SELECT scope,storage_key FROM log_economy.resource_profile_scope "
                                     "WHERE user_id=%s::uuid LIMIT 1",(owner,)).fetchone()
            profile_value,version = conn.execute("SELECT value,version FROM public.storage "
                                                 "WHERE user_id=%s::uuid AND collection='player_profiles' "
                                                 "AND key=%s",(owner,key)).fetchone()
            conn.execute("SELECT log_economy.commit_profile_operation(%s::uuid,%s,"
                         "'receipt_dev_probe',%s,%s::jsonb,%s,%s::jsonb,"
                         "'{\"success\":true}'::jsonb,'[]'::jsonb)",
                         (owner,scope,request,json.dumps(command),version,json.dumps(profile_value)))
            op = conn.execute("SELECT log_economy.profile_command_key(%s::uuid,%s,"
                              "'receipt_dev_probe',%s)",(owner,scope,request)).fetchone()[0]
            conn.execute("UPDATE log_economy.profile_command_receipt "
                         "SET created_at=clock_timestamp()-interval '10 days' "
                         "WHERE operation_id=%s",(op,))
            result = conn.execute("SELECT log_economy.prune_profile_command_receipts("
                                  "clock_timestamp()-interval '7 days',1000)").fetchone()[0]
            if result.get('status')!='PASS' or result.get('deleted_count',0)<1:
                raise RuntimeError('PRUNE_DID_NOT_DELETE_PROBE')
            if conn.execute("SELECT count(*) FROM log_economy.profile_command_receipt "
                            "WHERE operation_id=%s",(op,)).fetchone()[0]!=0:
                raise RuntimeError('PROBE_RECEIPT_REMAINS')
            for label,payload,expected in (
                ('same',command,'OPERATION_RECEIPT_EXPIRED'),
                ('conflict',{'probe':'different'},'OPERATION_CONFLICT')):
                try:
                    with conn.transaction():
                        conn.execute("SELECT log_economy.profile_command_result(%s::uuid,%s,"
                                     "'receipt_dev_probe',%s,%s::jsonb)",
                                     (owner,scope,request,json.dumps(payload)))
                except psycopg.errors.RaiseException as error:
                    if expected not in str(error):
                        raise RuntimeError(label+'_WRONG_CODE') from None
                    results[label]=expected
                else:
                    raise RuntimeError(label+'_REPLAY_ACCEPTED')
            if conn.execute("SELECT count(*) FROM log_economy.resource_operation "
                            "WHERE operation_id=%s",(op,)).fetchone()[0]!=1:
                raise RuntimeError('OPERATION_TOMBSTONE_MISSING')
        finally:
            conn.rollback()
    with psycopg.connect(dsn,connect_timeout=5) as verify:
        remaining = verify.execute("SELECT count(*) FROM log_economy.resource_operation "
                                   "WHERE operation_id=%s",(op,)).fetchone()[0]
        if remaining:
            raise RuntimeError('PROBE_ROLLBACK_FAILED')
    print(json.dumps({'status':'PASS','same_request':results['same'],
                      'changed_request':results['conflict'],
                      'operation_count_before_rollback':1,'persistent_test_rows':remaining}))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(json.dumps({'status':'FAILED','code':str(error) if str(error).isupper()
                          else 'RECEIPT_DEV_REPLAY_PROBE_FAILED',
                          'error_type':type(error).__name__,
                          'sqlstate':getattr(error,'sqlstate',None)}))
        raise SystemExit(1)
