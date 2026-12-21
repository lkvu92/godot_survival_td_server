-- Run after the catalog cutover and before serving traffic, as the deployment owner.
-- No parameters from clients and no additional runtime grant.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
WITH roadmap AS (
 SELECT jsonb_build_object('version',1,
   'arcs',(SELECT jsonb_agg(a ORDER BY sort_order,id) FROM
           (SELECT id,level_min,sort_order FROM public.game_arcs) a),
   'stages',(SELECT jsonb_agg(s ORDER BY arc_id,sort_order,id) FROM
           (SELECT id,arc_id,sort_order FROM public.game_stages) s),
   'levels',(SELECT jsonb_agg(l ORDER BY stage_id,sort_order,level_id) FROM
           (SELECT stage_id,level_id,sort_order FROM public.game_stage_levels) l)) AS document
)
SELECT log_economy.register_roadmap_catalog(document) AS roadmap_sha256 FROM roadmap;
COMMIT;
