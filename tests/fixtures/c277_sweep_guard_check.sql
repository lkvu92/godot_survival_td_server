DO $test$
DECLARE
 owner_id uuid:=gen_random_uuid();
 occurrence text:=(extract(epoch FROM (date_trunc('day',statement_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh'))*1000)::bigint::text;
 evt text:='daily_assigned_stage_v1_'||occurrence;
 prior jsonb:='{"event_id":"daily_assigned_stage","version":1,"processed_receipts":["assigned_stage:s:legend"],"progress":{"assigned_stage_three":0}}'::jsonb||jsonb_build_object('occurrence_id',occurrence);
 meta jsonb:=jsonb_build_object('collection','player_event_progress','key',evt,'expected_version','v','value',jsonb_set(prior,'{progress,assigned_stage_three}','3'));
 cmd jsonb:='{"session_id":"a","completed_rounds":6}';
 invalid jsonb;
BEGIN
 INSERT INTO storage(collection,key,user_id,value,version) VALUES
 ('player_profiles','main',owner_id,'{"sweep":{"session_id":"a","completed_rounds":0,"total_rounds":6,"status":"running","stage_id":"s","level_id":"legend"}}','p'),
 ('player_event_progress',evt,owner_id,prior,'v');
 FOREACH invalid IN ARRAY ARRAY[cmd||'{"session_id":"b"}',cmd||'{"completed_rounds":1}',cmd||'{"completed_rounds":7}'] LOOP
   BEGIN
     PERFORM log_economy.write_profile_metadata(owner_id,'main',meta,'sweep_transition',invalid);
     RAISE EXCEPTION 'invalid progress accepted';
   EXCEPTION WHEN raise_exception THEN
     IF SQLERRM <> 'INVALID_SWEEP_DAILY_PROGRESS' THEN RAISE; END IF;
   END;
 END LOOP;
 PERFORM log_economy.write_profile_metadata(owner_id,'main',meta,'sweep_transition',cmd);
 IF NOT EXISTS(SELECT FROM storage WHERE key=evt AND value=meta->'value') THEN RAISE EXCEPTION 'progress missing'; END IF;
END
$test$;
