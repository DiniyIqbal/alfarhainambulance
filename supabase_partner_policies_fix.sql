-- =========================================================================
-- AL-FARHAIN AMBULANCE MEDICAL SYSTEM (AFAMS)
-- MIGRATION: Fix partner table access rules (security)
-- File: supabase_partner_policies_fix.sql
--
-- Run AFTER supabase_security_hardening.sql. Safe to re-run.
--
-- Problem: the five SELECT policies created by supabase_partner_ambulances_schema.sql
-- decide who is HQ staff or a partner member by comparing the login EMAIL with
-- staff_roles.email / partner_memberships.email. Email confirmation is off, so
-- anyone could register with an HQ staff member's address and read partner
-- companies, vehicles, drivers, trip offers and the commission ledger.
--
-- Fix: the same rule the rest of the system uses (see supabase_security_hardening.sql):
-- roles come only from a manually linked user_id, never from an email match.
--   * HQ staff      -> public.app_is_staff(...)
--   * partner users -> public.app_is_partner_member(...) (below), keyed on user_id
-- =========================================================================

-- TRUE when the caller is a linked member of the given partner company.
--   p_roles         : restrict to these partner roles (NULL = any)
--   p_allow_pending : also allow members whose account is not yet active
--                     (but never suspended accounts)
CREATE OR REPLACE FUNCTION public.app_is_partner_member(
    p_company_id UUID,
    p_roles TEXT[] DEFAULT NULL,
    p_allow_pending BOOLEAN DEFAULT FALSE
)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.partner_memberships pm
        WHERE auth.uid() IS NOT NULL
          AND pm.user_id = auth.uid()          -- manual link only; never matched by email
          AND pm.company_id = p_company_id
          AND (pm.account_status = 'Aktif' OR (p_allow_pending AND pm.account_status <> 'Digantung'))
          AND (p_roles IS NULL OR pm.role = ANY (p_roles))
    )
$$;

REVOKE ALL ON FUNCTION public.app_is_partner_member(UUID, TEXT[], BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.app_is_partner_member(UUID, TEXT[], BOOLEAN) TO authenticated;

-- 1. Companies: any active HQ staff, or members of that company (pending allowed, suspended not)
DROP POLICY IF EXISTS "HQ staff view partner companies" ON public.partner_companies;
DROP POLICY IF EXISTS partner_companies_select ON public.partner_companies;
CREATE POLICY partner_companies_select ON public.partner_companies
    FOR SELECT TO authenticated
    USING (public.app_is_staff() OR public.app_is_partner_member(id, NULL, TRUE));

-- 2. Vehicles: HQ staff, or active members of the owning company
DROP POLICY IF EXISTS "Company scoped vehicles" ON public.partner_vehicles;
DROP POLICY IF EXISTS partner_vehicles_select ON public.partner_vehicles;
CREATE POLICY partner_vehicles_select ON public.partner_vehicles
    FOR SELECT TO authenticated
    USING (public.app_is_staff() OR public.app_is_partner_member(company_id));

-- 3. Drivers (holds IC numbers and phone numbers)
DROP POLICY IF EXISTS "Company scoped drivers" ON public.partner_drivers;
DROP POLICY IF EXISTS partner_drivers_select ON public.partner_drivers;
CREATE POLICY partner_drivers_select ON public.partner_drivers
    FOR SELECT TO authenticated
    USING (public.app_is_staff() OR public.app_is_partner_member(company_id));

-- 4. Trip offers
DROP POLICY IF EXISTS "Company scoped trip offers" ON public.partner_trip_offers;
DROP POLICY IF EXISTS partner_trip_offers_select ON public.partner_trip_offers;
CREATE POLICY partner_trip_offers_select ON public.partner_trip_offers
    FOR SELECT TO authenticated
    USING (public.app_is_staff() OR public.app_is_partner_member(company_id));

-- 5. Commission ledger: HQ admin / HQ finance, or the company's partner admin
DROP POLICY IF EXISTS "Company scoped commission ledger" ON public.partner_commission_ledger;
DROP POLICY IF EXISTS partner_ledger_select ON public.partner_commission_ledger;
CREATE POLICY partner_ledger_select ON public.partner_commission_ledger
    FOR SELECT TO authenticated
    USING (
        public.app_is_staff(NULL, ARRAY['hq_admin', 'hq_finance'])
        OR public.app_is_partner_member(company_id, ARRAY['partner_admin'])
    );

-- Browsers never write partner tables directly; all changes go through the server.
REVOKE INSERT, UPDATE, DELETE ON
    public.partner_companies, public.partner_memberships, public.partner_invitations,
    public.partner_vehicles, public.partner_drivers, public.partner_trip_offers,
    public.partner_commission_ledger, public.partner_settlement_batches,
    public.partner_financial_adjustments, public.partner_audit_logs
FROM anon, authenticated;
