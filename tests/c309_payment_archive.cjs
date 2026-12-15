const assert=require('node:assert/strict');

// Only accepts resources provisioned by the native payment fixture.
module.exports=function paymentArchive(docker,pg,network){
  assert.match(pg,/^c271-pg-\d+-\d+$/);
  const image='ttl-postgres-backrest:16.15-1';
  const volume=pg+'-archive';
  const mount=['-v',volume+':/archive'];
  const args=['--config=/archive/test.conf','--stanza=ttl'];
  const tool=(...opts)=>docker(['exec','-u','postgres',pg,'pgbackrest',...args,...opts],{timeout:90000});
  let label;
  return {
    volume,
    init(){
      docker(['run','--rm',...mount,'--entrypoint','sh',image,'-ec',`
        mkdir /archive/repo
        chown postgres:postgres /archive/repo
        cat > /archive/test.conf <<'EOF'
[global]
repo1-path=/archive/repo
repo1-retention-full=2
log-level-file=off
archive-timeout=30
start-fast=y
[ttl]
pg1-path=/var/lib/postgresql/data
EOF`]);
    },
    source:[...mount,image,'-c','archive_mode=on','-c','archive_command=test ! -f /tmp/c309_hold && pgbackrest '+args.join(' ')+' archive-push %p'],
    prepare(){tool('stanza-create');},
    backup(){
      tool('check');
      tool('--type=full','backup');
      const info=JSON.parse(tool('--output=json','info'))[0];
      assert.equal(info.backup.length,1);
      label=info.backup[0].label;
      assert.match(label,/^\d{8}-\d{6}F$/);
    },
    archive(sql){
      const wal=sql("SELECT pg_walfile_name(pg_create_restore_point('c309_paid'))");
      assert.match(wal,/^[A-F0-9]{24}$/);
      sql('SELECT pg_switch_wal()');
      tool('check');
      tool('archive-get',wal,'/tmp/proof.wal');
      assert.equal(docker(['exec',pg,'stat','-c','%s','/tmp/proof.wal']),'16777216');
      sql('CREATE TABLE after_target(i int)');
      sql('SELECT pg_switch_wal()');
      tool('check');
    },
    hold(){
      docker(['exec',pg,'touch','/tmp/c309_hold']);
    },
    restore(gap=false){
      const target=gap?'--type=default':'--type=name --target=c309_paid --target-action=promote';
      assert(label);
      docker(['run','-d','--name',pg,'--network',network,'--tmpfs','/var/lib/postgresql/data',
        '-v',volume+':/archive:ro','--entrypoint','sh',image,'-ec',`
          chown postgres:postgres "$PGDATA"
          chmod 700 "$PGDATA"
          gosu postgres pgbackrest ${args.join(' ')} --set=${label} ${target} restore
          exec docker-entrypoint.sh postgres -c archive_mode=off`]);
    }
  };
};
