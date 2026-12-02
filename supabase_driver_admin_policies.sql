-- =========================================================================
-- AL-FARHAIN AMBULANCE MEDICAL SYSTEM (AFAMS)
-- MIGRATION: Driver admin read access for the HQ portal (Pemandu screen)
-- File: supabase_driver_admin_policies.sql
--
-- Run AFTER supabase_security_hardening.sql. Safe to re-run.
--
-- Why: driver_audit_logs has row level security enabled but no SELECT policy,
-- so the portal could not read it and showed locally invented log entries.
-- This lets HQ admins and branch managers read the log for the branches they
-- manage. Writing stays server-only (the /api/driver/* endpoints use the
-- service role), so the log cannot be edited or deleted from a browser.
--
-- Branch scope: a log row with no branch is visible to HQ-wide staff only
-- (staff_roles.branch_id = 'all'); a branch row is visible to that branch's
-- managers and to HQ-wide staff.
-- =========================================================================

ALTER TABLE public.driver_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS driver_audit_select_staff ON public.driver_audit_logs;
CREATE POLICY driver_audit_select_staff ON public.driver_audit_logs
    FOR SELECT TO authenticated
    USING (public.app_is_staff(COALESCE(branch_id, 'all'), ARRAY['hq_admin', 'branch_manager']));

REVOKE INSERT, UPDATE, DELETE ON public.driver_audit_logs FROM anon, authenticated;
GRANT SELECT ON public.driver_audit_logs TO authenticated;

-- Invitations: the portal reads display columns only. The code hash never
-- needs to leave the server, so browsers lose access to that column.
REVOKE SELECT ON public.driver_invitations FROM anon, authenticated;
GRANT SELECT (id, masked_code, full_name, email, phone, branch_id, assigned_plate,
              status, delivery_status, internal_notes, expires_at, consumed_at,
              revoked_at, revoked_reason, created_by_name, created_at, updated_at)
    ON public.driver_invitations TO authenticated;
