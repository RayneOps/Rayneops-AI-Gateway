-- Phase 2: make audit_events append-only.
--
-- Two layers:
--   1. A trigger rejects UPDATE, DELETE and TRUNCATE for every role, including the owner.
--      Removing the trigger requires the owner to deliberately drop it, which leaves a trace in migration history.
--   2. The application role keeps only INSERT and SELECT on this table.
--
-- The role-specific REVOKE is guarded so the migration still runs on a database where rayneops_app
-- does not exist (for example a restored backup taken before the role was created).

CREATE OR REPLACE FUNCTION rayneops_reject_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only: % is not permitted', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS audit_events_no_update_delete ON "audit_events";--> statement-breakpoint
CREATE TRIGGER audit_events_no_update_delete
  BEFORE UPDATE OR DELETE ON "audit_events"
  FOR EACH ROW EXECUTE FUNCTION rayneops_reject_audit_mutation();--> statement-breakpoint

DROP TRIGGER IF EXISTS audit_events_no_truncate ON "audit_events";--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON "audit_events"
  FOR EACH STATEMENT EXECUTE FUNCTION rayneops_reject_audit_mutation();--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rayneops_app') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON "audit_events" FROM rayneops_app;
    GRANT SELECT, INSERT ON "audit_events" TO rayneops_app;
  END IF;
END
$$;
