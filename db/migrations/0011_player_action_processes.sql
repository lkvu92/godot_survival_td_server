BEGIN;
CREATE TABLE IF NOT EXISTS public.player_action_processes (
 id uuid PRIMARY KEY,
 user_id uuid NOT NULL,
 target_server_id text NOT NULL,
 target_generation integer NOT NULL,
 area_type text NOT NULL CHECK (area_type <> ''),
 process_type text NOT NULL,
 target_id text NOT NULL,
 request_id text NOT NULL,
 ref_log_id text NOT NULL UNIQUE,
 new_value jsonb NOT NULL,
 metadata jsonb NOT NULL,
 status text NOT NULL CHECK (status IN ('pending','confirmed','cancelled')),
 created_at timestamptz NOT NULL DEFAULT now(),
 resolved_at timestamptz,
 CHECK ((status='pending') = (resolved_at IS NULL)),
 UNIQUE(user_id,target_server_id,target_generation,request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS player_action_pending_target ON public.player_action_processes
 (user_id,target_server_id,target_generation,process_type,target_id) WHERE status='pending';

-- Keep the existing economy writer, optimistic versions and receipts in the same transaction.
CREATE OR REPLACE FUNCTION log_economy.commit_player_action(
 owner_id uuid, scope_key text, origin text, req text, cmd jsonb, ver text,
 profile_data jsonb, response jsonb, extras jsonb, proc jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,log_economy,pg_temp AS $$
DECLARE
 sid text := regexp_replace(scope_key, ':g[0-9]+$', '');
 gen integer := coalesce(substring(scope_key from ':g([0-9]+)$')::integer,0);
 prior jsonb;
BEGIN
 IF origin IS DISTINCT FROM 'talisman_action' OR proc->>'process_type' IS DISTINCT FROM 'talent_reroll'
 THEN RAISE EXCEPTION 'INVALID_PROFILE_COMMAND'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text||scope_key||'player_action',0));
 prior := log_economy.profile_command_result(owner_id,scope_key,origin,req,cmd);
 IF prior IS NOT NULL THEN RETURN prior || '{"duplicate":true}'::jsonb; END IF;
 IF cmd->>'action'='reroll_talent_batch' AND proc->>'status'='pending' THEN
   INSERT INTO public.player_action_processes(id,user_id,target_server_id,target_generation,
    area_type,process_type,target_id,request_id,ref_log_id,new_value,metadata,status)
   VALUES ((proc->>'id')::uuid,owner_id,sid,gen,proc->>'area_type',proc->>'process_type',
    proc->>'target_id',req,log_economy.profile_command_key(owner_id,scope_key,origin,req),
    proc->'new_value',proc->'metadata','pending');
 ELSIF cmd->>'action'='resolve_talent' AND cmd->>'decision' IN ('confirmed','cancelled')
    AND cmd->>'process_id'=proc->>'id' THEN
   UPDATE public.player_action_processes SET status=cmd->>'decision',resolved_at=now()
    WHERE id=(proc->>'id')::uuid AND user_id=owner_id AND target_server_id=sid AND target_generation=gen
    AND status='pending' AND process_type=proc->>'process_type' AND new_value=proc->'new_value';
   IF NOT FOUND THEN RAISE EXCEPTION 'OPERATION_CONFLICT'; END IF;
 ELSE RAISE EXCEPTION 'INVALID_PROFILE_COMMAND';
 END IF;
 RETURN log_economy.commit_profile_operation(owner_id,scope_key,origin,req,cmd,ver,profile_data,response,extras);
END $$;
REVOKE ALL ON FUNCTION log_economy.commit_player_action(uuid,text,text,text,jsonb,text,jsonb,jsonb,jsonb,jsonb) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='ttl_game_runtime') THEN
   GRANT SELECT ON public.player_action_processes TO ttl_game_runtime;
   GRANT EXECUTE ON FUNCTION log_economy.commit_player_action(uuid,text,text,text,jsonb,text,jsonb,jsonb,jsonb,jsonb) TO ttl_game_runtime;
 END IF;
END $$;
COMMIT;
