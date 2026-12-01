"""R4 atomic admin mutation/audit/receipt tests in a disposable PostgreSQL DB."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sys
import uuid
ROOT=Path(__file__).resolve().parents[1]
from initialize_empty_local_catalog import load_env
from local_migration_credentials import migration_environment


def main():
    import psycopg
    from psycopg import sql
    from psycopg.conninfo import make_conninfo
    env=migration_environment(load_env(ROOT/'nakama/.env.sv1.develop'),ROOT/'nakama/.env.sv1.develop')
    base=dict(host='127.0.0.1',port=env['POSTGRES_DIRECT_PORT'],user=env['POSTGRES_USER'],password=env['POSTGRES_PASSWORD'])
    admin=make_conninfo(**base,dbname=env['POSTGRES_DB']);name='c277_admin_'+uuid.uuid4().hex;dsn=make_conninfo(**base,dbname=name)
    report={'status':'FAIL','scope':'R4 real PostgreSQL isolated database; no shared player mutation','checks':[]}
    with psycopg.connect(admin,autocommit=True) as conn:conn.execute(sql.SQL('CREATE DATABASE {}').format(sql.Identifier(name)))
    try:
        with psycopg.connect(dsn,autocommit=True) as conn:
            conn.execute("""CREATE TABLE public.storage(collection varchar(128),key varchar(128),user_id uuid,value jsonb,version text,read int,write int,create_time timestamptz,update_time timestamptz,PRIMARY KEY(collection,key,user_id));
            CREATE TABLE public.account_link_state(user_id uuid PRIMARY KEY,status text);
            CREATE TABLE public.game_servers(server_id text PRIMARY KEY,generation int);
            CREATE TABLE public.player_characters(account_id uuid,server_id text,generation int,status text,PRIMARY KEY(account_id,server_id));
            CREATE TABLE public.admin_character_audit(id bigserial,actor_id uuid,user_id uuid,server_id text,generation int,action text,before_data jsonb,after_data jsonb,reason text,created_at timestamptz DEFAULT now());""")
            for filename in ['277_economy.sql','277_storage_bridge.sql','277_profile_commands.sql','277_admin_profile_audit.sql']:
                conn.execute((ROOT/'migrations'/filename).read_text())
            actor=uuid.uuid4();owners=[uuid.uuid4(),uuid.uuid4()]
            conn.execute("INSERT INTO public.game_servers VALUES('fixture',1)")
            for owner in owners:
                conn.execute("INSERT INTO public.account_link_state VALUES(%s,'active')",(owner,))
                conn.execute("INSERT INTO public.player_characters VALUES(%s,'fixture',1,'ready')",(owner,))
                for collection,key,value in [('player_profiles','main',{'resources':{'gold':10},'level':1,'exp':0,'stamina':20,'vip':0,'display_name':'fixture'}),
                    ('player_heroes','states',{'heroes':[]} ),('player_inventory','items',{'items':[]})]:
                    conn.execute('INSERT INTO public.storage VALUES(%s,%s,%s,%s::jsonb,\'initial\',0,0,now(),now())',(collection,'fixture:g1:'+key,owner,json.dumps(value)))
            conn.execute("SELECT log_economy.import_profile_resources(%s,'fixture:g1','fixture:g1:main','initial')",(owners[0],))
            conn.execute("SELECT log_economy.enable_projection_guard(%s,'fixture:g1')",(owners[0],))
        def call(owner,expected,patch,reason='support fixture'):
            with psycopg.connect(dsn,autocommit=True) as conn:
                return conn.execute("SELECT log_economy.admin_character_update(%s,%s,'fixture',1,%s,%s::jsonb,%s)",(actor,owner,expected,json.dumps(patch),reason)).fetchone()[0]
        with ThreadPoolExecutor(max_workers=12) as pool:
            replies=list(pool.map(lambda _:call(owners[0],'initial',{'vip':3,'display_name':'renamed'}),range(12)))
        assert all(r==replies[0] for r in replies)
        with psycopg.connect(dsn,autocommit=True) as conn:
            assert conn.execute('SELECT count(*) FROM public.admin_character_audit').fetchone()[0]==1
            assert conn.execute('SELECT count(*) FROM log_economy.admin_character_operation').fetchone()[0]==1
            version=conn.execute("SELECT version FROM public.storage WHERE user_id=%s AND collection='player_profiles'",(owners[0],)).fetchone()[0]
            conn.execute("CREATE FUNCTION public.fail_admin_audit() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.reason='fault fixture' THEN RAISE EXCEPTION 'AUDIT_FAULT'; END IF; RETURN NEW; END$$; CREATE TRIGGER fail_admin BEFORE INSERT ON public.admin_character_audit FOR EACH ROW EXECUTE FUNCTION public.fail_admin_audit();")
        report['checks'].append({'stage':'12_concurrent_replays_one_audit_and_receipt','status':'PASS'})
        for patch,reason,code in [({'vip':4},'fault fixture','AUDIT_FAULT'),({'stamina':21},'support fixture','ADMIN_FINANCIAL_CHANGE_FORBIDDEN')]:
            try:call(owners[0],version,patch,reason)
            except psycopg.Error as e:assert code in str(e)
            else:raise RuntimeError('ADMIN_FAULT_NOT_REJECTED')
        with psycopg.connect(dsn,autocommit=True) as conn:
            assert conn.execute("SELECT value->>'vip',version FROM public.storage WHERE user_id=%s AND collection='player_profiles'",(owners[0],)).fetchone()==('3',version)
            assert conn.execute('SELECT count(*) FROM log_economy.admin_character_operation').fetchone()[0]==1
            assert conn.execute("SELECT count(*) FROM log_economy.resource_operation WHERE source='storage_transition'").fetchone()[0]==1
            assert conn.execute('SELECT count(*) FROM public.admin_character_audit').fetchone()[0]==1
        report['checks'].append({'stage':'late_audit_failure_rolls_back_projection_operation_receipt','status':'PASS'})
        report['checks'].append({'stage':'imported_financial_edit_fails_closed','status':'PASS'})
        response=call(owners[1],'initial',{'level':2,'display_name':'legacy'})
        assert response['data']['profile']['level']==2
        assert call(owners[1],'initial',{'level':2,'display_name':'legacy'})==response
        report['checks'].append({'stage':'legacy_profile_identity_audit_atomic_and_replayed','status':'PASS'})
        report['status']='PASS'
    finally:
        with psycopg.connect(admin,autocommit=True) as conn:conn.execute(sql.SQL('DROP DATABASE {} WITH (FORCE)').format(sql.Identifier(name)))
        (ROOT/'docs/reports/C277_R4_ADMIN_AUDIT_DRILL_20261124.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(report))


if __name__=='__main__':
    try:main()
    except Exception:print('C277_R4_ADMIN_AUDIT_DRILL_FAILED',file=sys.stderr);raise SystemExit(1)
