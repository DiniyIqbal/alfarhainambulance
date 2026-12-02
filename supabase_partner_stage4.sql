-- =========================================================================
-- AL-FARHAIN MEDICAL SYSTEM (AFAMS)
-- MIGRATION: Rakan stage 4 (commission ledger, adjustments, settlements)
-- File: supabase_partner_stage4.sql
--
-- Run AFTER supabase_partner_policies_fix.sql and supabase_partner_stage1.sql.
-- Safe to re-run.
--
-- The tables already exist (supabase_partner_ambulances_schema.sql). They have
-- row level security on but no read rule for settlement batches or financial
-- adjustments, so the HQ portal could not list them. This adds read-only access
-- for HQ admin / HQ finance (and a company's own partner admin). Nothing can be
-- written from a browser; every change goes through /api/partner/manage.
-- =========================================================================

DROP POLICY IF EXISTS partner_settlement_batches_select ON public.partner_settlement_batches;
CREATE POLICY partner_settlement_batches_select ON public.partner_settlement_batches
    FOR SELECT TO authenticated
    USING (
        public.app_is_staff(NULL, ARRAY['hq_admin', 'hq_finance'])
        OR public.app_is_partner_member(company_id, ARRAY['partner_admin'])
    );

DROP POLICY IF EXISTS partner_financial_adjustments_select ON public.partner_financial_adjustments;
CREATE POLICY partner_financial_adjustments_select ON public.partner_financial_adjustments
    FOR SELECT TO authenticated
    USING (
        public.app_is_staff(NULL, ARRAY['hq_admin', 'hq_finance'])
        OR public.app_is_partner_member(company_id, ARRAY['partner_admin'])
    );

-- Writes stay server-only (already revoked in supabase_partner_policies_fix.sql; repeated for safety)
REVOKE INSERT, UPDATE, DELETE ON
    public.partner_commission_ledger, public.partner_settlement_batches, public.partner_financial_adjustments
FROM anon, authenticated;
