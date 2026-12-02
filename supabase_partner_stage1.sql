-- =========================================================================
-- AL-FARHAIN AMBULANCE MEDICAL SYSTEM (AFAMS)
-- MIGRATION: Rakan Ambulans stage 1 (companies & onboarding) - HQ read access
-- File: supabase_partner_stage1.sql
--
-- Run AFTER supabase_partner_policies_fix.sql (needs app_is_partner_member).
-- Safe to re-run.
--
-- The HQ portal now reads partner companies, invitations and memberships
-- straight from the database. Companies are already readable by HQ staff
-- (supabase_partner_policies_fix.sql); this adds the other two, plus the
-- partner audit log. All writes stay server-side (/api/partner/manage with
-- the service role); browsers can only read.
-- =========================================================================

-- Invitations: HQ admins only, and never the code hash
DROP POLICY IF EXISTS partner_invitations_select_hq ON public.partner_invitations;
CREATE POLICY partner_invitations_select_hq ON public.partner_invitations
    FOR SELECT TO authenticated
    USING (public.app_is_staff(NULL, ARRAY['hq_admin']));

REVOKE SELECT ON public.partner_invitations FROM anon, authenticated;
GRANT SELECT (id, masked_code, invitation_type, company_id, company_name, ssm_registration_no,
              recipient_name, recipient_email, recipient_phone, state_coverage,
              default_commission_bps, status, delivery_status, failed_attempts, expires_at,
              consumed_at, revoked_at, revoked_reason, created_by_name, created_at, updated_at)
    ON public.partner_invitations TO authenticated;

-- Memberships: any active HQ staff, or the member themself (linked by user_id)
DROP POLICY IF EXISTS partner_memberships_select ON public.partner_memberships;
CREATE POLICY partner_memberships_select ON public.partner_memberships
    FOR SELECT TO authenticated
    USING (public.app_is_staff() OR (user_id IS NOT NULL AND user_id = auth.uid()));

-- Partner audit log: HQ admin and HQ finance
DROP POLICY IF EXISTS partner_audit_select_hq ON public.partner_audit_logs;
CREATE POLICY partner_audit_select_hq ON public.partner_audit_logs
    FOR SELECT TO authenticated
    USING (public.app_is_staff(NULL, ARRAY['hq_admin', 'hq_finance']));

GRANT SELECT ON public.partner_companies, public.partner_memberships, public.partner_audit_logs TO authenticated;
