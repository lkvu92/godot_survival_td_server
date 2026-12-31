BEGIN;
SET LOCAL search_path=c379,pg_catalog,public;
CREATE OR REPLACE FUNCTION command(who uuid,req uuid,verb text,args jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,c379,public SET timezone='UTC' AS $$
DECLARE
 c cases; a snapshots; p plans; prev events; original cases; rights text[]; cur jsonb; summary jsonb;
 why text:=btrim(args->>'reason'); fp text:=digest_json(jsonb_build_array(verb,args));
 answer jsonb; ev bigint; err text; b bigint; h text; is_forced boolean;
 full_admin boolean:=false;
BEGIN
 IF who IS NULL OR req IS NULL OR verb IS NULL OR coalesce(length(why),0) NOT BETWEEN 3 AND 1000 THEN RAISE EXCEPTION 'INVALID_REQUEST'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(who::text||req,379));
 SELECT * INTO prev FROM events WHERE actor=who AND request_id=req;
 IF FOUND THEN
  IF fp<>prev.payload_hash THEN RAISE EXCEPTION 'REQUEST_REUSED'; END IF;
  RETURN prev.detail;
 END IF;
 SELECT permissions INTO rights FROM staff WHERE actor=who FOR SHARE;
 rights:=coalesce(rights,'{}');
 full_admin:=coalesce(args->>'system_admin'='true',false)
   AND rights @> ARRAY['read','force','preview','approve','apply','reject','cancel'];
 IF verb IN ('OPEN','UNDO') THEN
  IF verb='UNDO' THEN
   SELECT * INTO STRICT original FROM cases WHERE id=(args->>'parent')::uuid FOR UPDATE;
   IF original.status<>'VERIFIED' OR NOT verify_history(original.id) OR original.parent IS NOT NULL THEN RAISE EXCEPTION 'UNDO_INELIGIBLE'; END IF;
   SELECT * INTO STRICT a FROM snapshots WHERE id=original.backup;
  ELSE
   SELECT * INTO STRICT a FROM snapshots WHERE owner_id=(args->>'owner')::uuid AND scope=args->>'scope'
    AND kind=args->>'kind' AND kind<>'PRE_APPLY' AND ref=args->>'order';
  END IF;
  PERFORM 1 FROM snapshots WHERE id=a.id FOR SHARE;
  IF EXISTS(select from retired_anchors where snap=a.id) THEN RAISE EXCEPTION 'ANCHOR_EXPIRED'; END IF;
  is_forced:=full_admin OR who<>a.owner_id;
  IF is_forced AND NOT ('force'=ANY(rights)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF coalesce(length(btrim(args->>'ticket')),0) NOT BETWEEN 3 AND 128 THEN RAISE EXCEPTION 'TICKET_REQUIRED'; END IF;
  IF NOT EXISTS(select from support_tickets t where t.id::text=args->>'ticket' and t.owner_id=a.owner_id and t.server_id||':g'||t.generation=a.scope and t.closed_at is null and t.status<>'closed' for update) THEN RAISE EXCEPTION 'INVALID_TICKET'; END IF;
  INSERT INTO cases(ticket,snap,initiator,reason,forced,parent) VALUES(args->>'ticket',a.id,who,why,is_forced,original.id) RETURNING * INTO c;
 ELSE
  SELECT * INTO STRICT c FROM cases WHERE id=(args->>'case_id')::uuid FOR UPDATE;
  IF NOT verify_history(c.id) THEN RAISE EXCEPTION 'AUDIT_INCOMPLETE'; END IF;
  SELECT * INTO STRICT a FROM snapshots WHERE id=c.snap;
  IF c.parent IS NOT NULL THEN SELECT * INTO STRICT original FROM cases WHERE id=c.parent FOR UPDATE; END IF;
  IF (verb IN ('CONFIRM','WITHDRAW') AND (who<>a.owner_id OR c.forced))
   OR (verb NOT IN ('CONFIRM','WITHDRAW') AND NOT (lower(verb)=ANY(rights)))
   OR verb NOT IN ('CONFIRM','WITHDRAW','PREVIEW','APPROVE','REJECT','APPLY','CANCEL') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  BEGIN
   IF c.status IN ('VERIFIED','UNDONE','WITHDRAWN','REJECTED','CANCELLED') THEN RAISE EXCEPTION 'TERMINAL'; END IF;
   IF verb IN ('WITHDRAW','REJECT','CANCEL') THEN
    c.status:=CASE verb WHEN 'WITHDRAW' THEN 'WITHDRAWN' WHEN 'REJECT' THEN 'REJECTED' ELSE 'CANCELLED' END;
   ELSE
    IF EXISTS(select from retired_anchors where snap=a.id) THEN RAISE EXCEPTION 'ANCHOR_EXPIRED'; END IF;
    IF a.schema_version<>1 THEN RAISE EXCEPTION 'UNSUPPORTED_SNAPSHOT'; END IF;
    IF a.seal IS NULL OR a.seal IS DISTINCT FROM snapshot_seal(a) THEN RAISE EXCEPTION 'SNAPSHOT_CORRUPT'; END IF;
    IF verb='APPLY' AND EXISTS(select from events where subject=c.id and action='APPLY' and detail->>'status'='VERIFIED' and not detail?'error')
    THEN RAISE EXCEPTION 'TERMINAL'; END IF;
    IF NOT EXISTS(select from support_tickets t where t.id::text=c.ticket and t.owner_id=a.owner_id and t.server_id||':g'||t.generation=a.scope and t.closed_at is null and t.status<>'closed' for update) THEN RAISE EXCEPTION 'TICKET_CLOSED'; END IF;
    -- Take the same row lock as withActiveAccount before examining any mutable state.
    IF NOT EXISTS(select from account_link_state where user_id=a.owner_id AND status='active' AND merged_into IS NULL FOR UPDATE)
       OR EXISTS(select from account_identity_deletions where user_id=a.owner_id and status<>'cancelled')
       OR EXISTS(select from account_link_archives where loser_id=a.owner_id)
    THEN RAISE EXCEPTION 'OWNER_UNAVAILABLE'; END IF;
    IF verb='APPLY' AND EXISTS(select from account_link_state where user_id=a.owner_id and active_requests<>0)
    THEN RAISE EXCEPTION 'ACCOUNT_BUSY'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(a.owner_id::text||a.scope,379));
    PERFORM 1 FROM storage WHERE user_id=a.owner_id and starts_with(key,a.scope||':') ORDER BY collection,key FOR UPDATE;
    PERFORM 1 FROM monetization_purchase_orders WHERE user_id=a.owner_id::text AND target_server_id||':g'||target_generation=a.scope FOR UPDATE;
    PERFORM 1 FROM wallet_state WHERE user_id=a.owner_id::text AND target_server_id||':g'||target_generation=a.scope FOR UPDATE;
    PERFORM 1 FROM gem_lots WHERE user_id=a.owner_id::text AND target_server_id||':g'||target_generation=a.scope ORDER BY lot_id FOR UPDATE;
    cur:=state_of(a.owner_id,a.scope);
    IF c.parent IS NOT NULL AND (original.status<>'VERIFIED' OR original.result_hash<>digest_json(cur)) THEN RAISE EXCEPTION 'UNDO_CONFLICT'; END IF;
    a.body:=paid_target(a.owner_id,a.scope,cur,a.body);
    PERFORM check_state(a.owner_id,a.scope,cur,a.body);
    summary:=jsonb_build_object('requires_relogin',true,'snapshot_hash',a.seal,'schema_version',a.schema_version,'scope',a.scope,'kind',a.kind,'ref',a.ref,'captured',a.captured,
     'preserved_orders',cur->'orders',
     'excluded_orders',array(select key from jsonb_each(cur->'orders') where cancelled_unclaimed(a.owner_id,a.scope,key) order by key),
     'changes',delta(cur,a.body),
     'evidence_hash',evidence(a.owner_id,a.scope),'before_hash',digest_json(cur),'target_hash',digest_json(a.body||jsonb_build_object('orders',cur->'orders','mail',cur->'mail')),
     'fields',array(select key from jsonb_each(cur->'profile') where value is distinct from a.body->'profile'->key order by key),
     'gear_changes',gear_changes(cur,a.body),'inventory_changed',cur->'items'<>a.body->'items','heroes_changed',cur->'heroes'<>a.body->'heroes');
    h:=digest_json(jsonb_build_array(c.id,a.id,cur,a.body,summary,(select version from support_tickets where id::text=c.ticket)));
    IF verb='PREVIEW' THEN
     INSERT INTO plans(subject,author,digest,summary) VALUES(c.id,who,h,summary) RETURNING * INTO p;
     c.plan:=p.id;
     c.status:=CASE WHEN c.forced THEN 'WAITING_APPROVAL' ELSE 'WAITING_PLAYER' END;
    ELSE
     SELECT * INTO STRICT p FROM plans WHERE id=c.plan AND subject=c.id;
     IF p.id::text IS DISTINCT FROM args->>'plan_id' OR p.digest IS DISTINCT FROM args->>'digest' THEN RAISE EXCEPTION 'PLAN_REQUIRED'; END IF;
     IF p.expires<=clock_timestamp() OR p.digest<>h THEN RAISE EXCEPTION 'STALE_PLAN'; END IF;
     IF verb='CONFIRM' AND c.status='WAITING_PLAYER' THEN c.status:='WAITING_APPROVAL';
     ELSIF verb='APPROVE' AND c.status='WAITING_APPROVAL' AND (full_admin OR who NOT IN (p.author,c.initiator,a.owner_id)) THEN c.status:='APPROVED';
     ELSIF verb='APPLY' AND c.status='APPROVED' AND (full_admin OR (who<>a.owner_id AND NOT EXISTS(
      select from events where subject=c.id and actor=who and action='APPROVE' and detail->>'plan_id'=p.id::text and not detail?'error'))) THEN
      IF NOT EXISTS(select from events e join staff reviewer on reviewer.actor=e.actor where e.subject=c.id
       and e.action='APPROVE' and e.detail->>'plan_id'=p.id::text and e.detail->>'digest'=p.digest
       and not e.detail?'error' and 'approve'=ANY(reviewer.permissions) FOR SHARE OF reviewer)
       OR (c.forced AND NOT EXISTS(select from staff where actor=c.initiator and 'force'=ANY(permissions) for share))
       THEN RAISE EXCEPTION 'AUTHORITY_REVOKED'; END IF;
      INSERT INTO snapshots(owner_id,scope,kind,ref,body) VALUES(a.owner_id,a.scope,'PRE_APPLY',c.id::text,cur) RETURNING id INTO b;
      PERFORM restore_state(a.owner_id,a.scope,a.body,c.id);
      -- Never restore a session from a snapshot. Invalidate both nodes' existing login generation atomically.
      UPDATE account_link_state SET c379_epoch=c.id WHERE user_id=a.owner_id AND active_requests=0 AND status='active';
      IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_BUSY'; END IF;
      UPDATE player_login_sessions SET generation=gen_random_uuid()::text,updated_at=clock_timestamp(),
        build_challenge=NULL,challenge_until=NULL,verified_build=NULL,verified_until=NULL WHERE user_id=a.owner_id;
      c.backup:=b; c.status:='VERIFIED'; c.result_hash:=digest_json(state_of(a.owner_id,a.scope));
      IF evidence(a.owner_id,a.scope) IS DISTINCT FROM p.summary->>'evidence_hash' THEN RAISE EXCEPTION 'PAYMENT_CHANGED'; END IF;
      IF c.result_hash IS DISTINCT FROM p.summary->>'target_hash' THEN RAISE EXCEPTION 'VERIFY_FAILED'; END IF;
      IF c.parent IS NOT NULL THEN
       IF NOT verify_history(c.parent) THEN RAISE EXCEPTION 'AUDIT_INCOMPLETE'; END IF;
       UPDATE cases SET status='UNDONE' WHERE id=c.parent;
       INSERT INTO events(subject,actor,action,request_id,payload_hash,reason,detail)
       VALUES(c.parent,who,'UNDONE',gen_random_uuid(),fp,why,jsonb_build_object('status','UNDONE','undo_case',c.id,'via_request',req))
       RETURNING seq INTO ev;
       INSERT INTO outbox(event_id) VALUES(ev);
       PERFORM publish_notice(ev);
      END IF;
     ELSE RAISE EXCEPTION 'DECISION_DENIED'; END IF;
    END IF;
   END IF;
   UPDATE cases SET status=c.status,plan=c.plan,backup=c.backup,result_hash=c.result_hash WHERE id=c.id;
  EXCEPTION WHEN OTHERS THEN
   err:=CASE WHEN SQLSTATE='P0001' AND SQLERRM ~ '^[A-Z_]{1,64}$' THEN SQLERRM ELSE 'FAILED_NO_CHANGE_'||SQLSTATE END;
   SELECT * INTO STRICT c FROM cases WHERE id=c.id;
   IF err='STALE_PLAN' THEN UPDATE cases SET status='IN_REVIEW',plan=null WHERE id=c.id RETURNING * INTO c; END IF;
  END;
 END IF;
 answer:=jsonb_strip_nulls(jsonb_build_object('system_admin',full_admin,'case_id',c.id,'status',c.status,'plan_id',c.plan,'error',err,
 'parent',c.parent,'backup',c.backup::text,'result_hash',c.result_hash,'digest',CASE WHEN err IS NULL THEN p.digest END,'summary',CASE WHEN err IS NULL THEN p.summary END));
 INSERT INTO events(subject,actor,action,request_id,payload_hash,reason,detail) VALUES(c.id,who,verb,req,fp,why,answer) RETURNING seq INTO ev;
 INSERT INTO outbox(event_id) VALUES(ev);
 PERFORM publish_notice(ev);
 RETURN answer;
END $$;
COMMIT;
