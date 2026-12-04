-- Arc 8's 20-wave snapshot can exceed 256 KiB before pack/roadmap triggers
-- deduplicate it. Raise only transient admission checks; the stored snapshot
-- column retains its 256 KiB constraint and pack catalog retains its 1 MiB cap.
BEGIN;
DO $migration$
DECLARE routine REGPROCEDURE; definition TEXT;
BEGIN
 FOREACH routine IN ARRAY ARRAY[
  'log_economy.start_session(uuid,text,text,text,jsonb,text,integer)'::regprocedure,
  'log_economy.match_roadmap_storage_guard()'::regprocedure
 ] LOOP
  definition := pg_get_functiondef(routine);
  IF length(definition)-length(replace(definition,'262144','')) = 6 THEN
   EXECUTE replace(definition,'262144','524288');
  ELSIF length(definition)-length(replace(definition,'524288','')) <> 6 THEN
   RAISE EXCEPTION 'Unexpected snapshot guard definition: %', routine;
  END IF;
 END LOOP;
END $migration$;
COMMIT;
