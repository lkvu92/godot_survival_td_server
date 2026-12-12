-- C308: preserve bounded original combat evidence atomically with its receipt.
BEGIN;

ALTER TABLE log_economy.thien_dao_damage_receipt
  ADD COLUMN IF NOT EXISTS report JSONB;
ALTER TABLE log_economy.thien_dao_damage_receipt
  DROP CONSTRAINT IF EXISTS thien_dao_damage_receipt_report_shape;
ALTER TABLE log_economy.thien_dao_damage_receipt
  ADD CONSTRAINT thien_dao_damage_receipt_report_shape
  CHECK (report IS NULL OR (jsonb_typeof(report)='object' AND octet_length(report::text)<=262144));

CREATE OR REPLACE FUNCTION public.thien_dao_commit_with_evidence(
  p_fight_id UUID,p_character_id UUID,p_report JSONB,p_verdict TEXT,
  p_validated_damage BIGINT,p_reason_codes TEXT[]
) RETURNS JSONB LANGUAGE plpgsql AS $evidence$
DECLARE
  v_result JSONB;
  v_hash TEXT;
BEGIN
  v_result:=public.thien_dao_commit_verified(p_fight_id,p_character_id,p_report,
    p_verdict,p_validated_damage,p_reason_codes);
  v_hash:=encode(sha256(convert_to(p_report::text,'UTF8')),'hex');
  UPDATE log_economy.thien_dao_damage_receipt
    SET report=p_report
    WHERE fight_id=p_fight_id AND sequence=1 AND report_hash=v_hash
      AND (report IS NULL OR report=p_report);
  IF NOT FOUND THEN RAISE EXCEPTION 'BOSS_EVIDENCE_CONFLICT'; END IF;
  RETURN v_result;
END;
$evidence$;

COMMIT;
