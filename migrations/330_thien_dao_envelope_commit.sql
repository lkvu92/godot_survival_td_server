BEGIN;

ALTER FUNCTION public.thien_dao_commit_with_evidence(UUID,UUID,JSONB,TEXT,BIGINT,TEXT[])
  RENAME TO thien_dao_commit_with_evidence_v329;

CREATE FUNCTION public.thien_dao_commit_with_evidence(
  p_fight_id UUID,p_character_id UUID,p_report JSONB,p_verdict TEXT,
  p_validated_damage BIGINT,p_reason_codes TEXT[]
) RETURNS JSONB LANGUAGE plpgsql AS $commit$
DECLARE
  v_fight log_economy.thien_dao_fight%ROWTYPE;
  v_skill_id TEXT;
  v_ledger JSONB;
  v_reported JSONB;
BEGIN
  -- Match the existing commit lock order. A concurrent cast locks the same
  -- fight row, so its ledger entry is either visible here or is rejected after
  -- this receipt settles the fight.
  PERFORM 1 FROM public.game_servers s JOIN log_economy.thien_dao_fight f
    ON f.server_id=s.server_id AND f.generation=s.generation
    WHERE f.fight_id=p_fight_id AND f.character_id=p_character_id FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOSS_FIGHT_NOT_FOUND'; END IF;
  SELECT * INTO v_fight FROM log_economy.thien_dao_fight
    WHERE fight_id=p_fight_id AND character_id=p_character_id FOR UPDATE;
  IF p_report->>'result'<>'abandon' THEN
    SELECT value->'attributes'->>'skill_id' INTO v_skill_id
      FROM jsonb_array_elements(COALESCE(v_fight.snapshot->'item_definitions','[]'::jsonb))
      WHERE value->>'category'='talisman' LIMIT 1;
    IF v_skill_id IS NOT NULL THEN
      SELECT COALESCE(jsonb_agg(skill_id ORDER BY cast_seq),'[]'::jsonb) INTO v_ledger
        FROM log_economy.thien_dao_talisman_cast WHERE fight_id=p_fight_id;
      IF p_report->>'schema_version'='4' THEN
        SELECT COALESCE(jsonb_agg(value->>1 ORDER BY ordinality),'[]'::jsonb) INTO v_reported
          FROM jsonb_array_elements(COALESCE(p_report->'talisman_casts','[]'::jsonb)) WITH ORDINALITY entry(value,ordinality)
          WHERE jsonb_typeof(value)='array' AND value->>1=v_skill_id
            AND (value->>0)::integer=ordinality;
      ELSE
        SELECT COALESCE(jsonb_agg(value->>4 ORDER BY ordinality),'[]'::jsonb) INTO v_reported
          FROM jsonb_array_elements(COALESCE(p_report->'input_trace','[]'::jsonb)) WITH ORDINALITY entry(value,ordinality)
          WHERE jsonb_typeof(value)='array' AND value->>0='1' AND value->>4=v_skill_id;
      END IF;
      IF v_ledger IS DISTINCT FROM v_reported THEN
        RAISE EXCEPTION 'BOSS_TALISMAN_LEDGER_CONFLICT';
      END IF;
    END IF;
  END IF;
  IF p_report->>'schema_version'='4' THEN
    RETURN public.thien_dao_commit_with_evidence_v320(p_fight_id,p_character_id,p_report,
      p_verdict,p_validated_damage,p_reason_codes);
  END IF;
  RETURN public.thien_dao_commit_with_evidence_v329(p_fight_id,p_character_id,p_report,
    p_verdict,p_validated_damage,p_reason_codes);
END;
$commit$;

COMMIT;
