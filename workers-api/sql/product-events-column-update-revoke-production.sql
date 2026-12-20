-- Production SQL phase 2 for product_events lifecycle (telemetry track).
-- Apply ONLY after the Worker that calls delete_product_events_for_user is
-- deployed and a withdrawal has been observed working end-to-end.
-- The pre-telemetry Worker anonymizes product_events through
--   UPDATE product_events SET user_id = NULL, anonymous_id = NULL WHERE ...
-- inside the withdrawal transaction, so it needs this column grant. The new
-- Worker deletes rows via the SECURITY DEFINER function instead, making the
-- grant obsolete — remove it so the writer is purely append-only.
-- Rollback: if the Worker must be rolled back to a version that still issues
-- the anonymize UPDATE, restore the grant first:
--   GRANT UPDATE (user_id, anonymous_id) ON TABLE public.product_events TO renote_prod_workers_writer;

BEGIN;

DO $$
BEGIN
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    REVOKE UPDATE (user_id, anonymous_id) ON TABLE public.product_events FROM renote_prod_workers_writer;
  END IF;
END $$;

-- Verification: the writer must not hold UPDATE/DELETE on product_events.
DO $$
BEGIN
  IF to_regrole('renote_prod_workers_writer') IS NOT NULL THEN
    IF has_table_privilege('renote_prod_workers_writer', 'public.product_events', 'DELETE')
       OR has_table_privilege('renote_prod_workers_writer', 'public.product_events', 'UPDATE') THEN
      RAISE EXCEPTION 'worker writer unexpectedly has table-level UPDATE/DELETE on product_events';
    END IF;
  END IF;
END $$;

COMMIT;
