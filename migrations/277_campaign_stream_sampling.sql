-- Enable sampled Campaign Stream on already-migrated databases; observations remain in PostgreSQL.
CREATE OR REPLACE FUNCTION log_economy.campaign_shadow_stream_envelope(match UUID)
RETURNS JSONB LANGUAGE SQL STABLE SECURITY DEFINER SET search_path=pg_catalog,log_economy AS $$
 SELECT jsonb_build_object('event_id',md5(o.event_id)::uuid,'type','match','schema_version',1,
  'user_id',s.user_id,'match_id',s.match_id,'operation_id',NULL,
  'ts',floor(extract(epoch FROM s.settled_at)*1000),
  'payload',jsonb_build_object(
   'mode',s.mode,'duration_ms',floor(extract(epoch FROM (s.settled_at-s.started_at))*1000),
   'result',CASE WHEN s.submitted_report->'won'='true'::jsonb THEN 'victory' ELSE 'defeat' END,
   'verdict',o.observed_verdict,'enforcement','shadow',
   'rule_version',o.rule_version,'report_hash',o.report_hash)
  || CASE WHEN o.client_build IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('build_version',o.client_build) END
  || CASE WHEN o.observed_verdict='flagged' THEN jsonb_build_object(
   'reason_codes',o.reason_codes,'wave_summary','[]'::jsonb,'detail_complete',false) ELSE '{}'::jsonb END)
 FROM log_economy.campaign_wave_observation o JOIN log_economy.match_session s USING(match_id)
 WHERE s.match_id=match AND s.status='settled' AND s.mode='campaign'
  AND s.report_hash=o.report_hash AND s.rule_version=o.rule_version
  AND o.observed_verdict IN ('accepted','flagged') AND o.enforcement_decision='accepted' AND s.verdict='accepted'
  AND (o.observed_verdict='flagged' OR log_economy.campaign_wave_sample(
       s.match_id, COALESCE(o.wave_sample_percent, 1)))
  AND jsonb_typeof(s.submitted_report->'won')='boolean'
  AND o.rule_version ~ '^[A-Za-z0-9_:.-]{1,64}$'
  AND s.settled_at>=s.started_at AND s.settled_at-s.started_at<=interval '7 days';
$$;
REVOKE ALL ON FUNCTION log_economy.campaign_shadow_stream_envelope(UUID) FROM PUBLIC;
