-- Update only EM-4. Preserve pending edits to unrelated skills and immutable historical releases.
DO $core$
DECLARE
  st enemy_catalog_state%ROWTYPE;
  body jsonb;
  skill jsonb;
  levels jsonb;
BEGIN
  SELECT * INTO STRICT st FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
  SELECT data INTO STRICT skill FROM enemy_skill_catalog WHERE id='thien_ma_em_4' FOR UPDATE;
  IF skill#>'{levels,0,payload,params,break_vulnerability_bonus}' IS NOT NULL THEN RETURN; END IF;
  SELECT snapshot INTO STRICT body FROM enemy_catalog_releases WHERE version=st.active_release;
  IF skill IS DISTINCT FROM body#>'{framework,skill_atlas,thien_ma_em_4}'
    OR body->'framework' IS DISTINCT FROM (SELECT value->'enemy_framework' FROM game_config WHERE key='progression')
    THEN RAISE EXCEPTION 'EM-4 draft or framework differs from release'; END IF;
  SELECT jsonb_agg(jsonb_set(l,'{payload,params}', ((l#>'{payload,params}') - 'resilience') ||
    jsonb_build_object('break_vulnerability_bonus',0.3,'break_vulnerability_seconds',4.5,
    'break_stagger_seconds',1.3,'break_hp_fraction',0.04,'break_hp_floor',0.06,
    'expire_heal_fraction',0,'expire_nova_radius',235,'expire_nova_atk_multiplier',1.2,
    'expire_next_skill_bonus',0.3,'expire_next_skill_seconds',5,
    'expire_pushback_px', CASE WHEN (l->>'level')::int>=4 THEN 220 ELSE 180 END)) ORDER BY n)
    INTO levels FROM jsonb_array_elements(skill->'levels') WITH ORDINALITY AS x(l,n);
  skill := jsonb_set(skill,'{levels}',levels);
  UPDATE enemy_skill_catalog SET data=skill,revision=revision+1,updated_at=now() WHERE id='thien_ma_em_4';
  PERFORM enemy_catalog_publish(jsonb_set(body,'{framework,skill_atlas,thien_ma_em_4}',skill),
    st.revision,'migration_429','EM-4 phase shield and shockwave');
END $core$;
