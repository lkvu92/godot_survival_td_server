-- 377_strip_arc9_10_stage_level_prefix.sql
-- Strip hardcoded numeric level prefix ("71. ".."90. ") from Arc 9 & 10 stage display_name
-- so StageSelect uniformly formats all campaign stages as "Lv.{level}: {stage title}".
UPDATE game_stages
SET display_name = regexp_replace(display_name, '^[0-9]+\.\s*', ''),
    updated_at = now()
WHERE arc_id IN ('arc_thien_ma_xam_lan', 'arc_thien_ma_do_bo')
  AND display_name ~ '^[0-9]+\.\s*';
