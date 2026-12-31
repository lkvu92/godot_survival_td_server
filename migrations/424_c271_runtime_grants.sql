-- C271 after 422/423. Run as the schema owner. Isolated tests may use only the owner.
DO $grants$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'ttl_game_runtime') THEN
        GRANT SELECT, INSERT ON public.refund_events, public.gem_ledger,
            public.refund_audit_outbox TO ttl_game_runtime;
        GRANT SELECT, INSERT, UPDATE ON public.refund_policy_versions,
            public.refund_sync_checkpoints, public.refund_review_cases,
            public.wallet_state, public.gem_lots, public.refund_cases,
            public.debt_allocations, public.refund_appeals,
            public.order_terms_acceptances TO ttl_game_runtime;
        GRANT USAGE ON SEQUENCE public.refund_events_event_id_seq,
            public.gem_lots_lot_id_seq, public.debt_allocations_allocation_id_seq,
            public.refund_audit_outbox_audit_id_seq TO ttl_game_runtime;
    END IF;
END
$grants$;
