-- =========================================================================
-- AL-FARHAIN MEDICAL SYSTEM (AFAMS)
-- MIGRATION: Rakan stage 5 (partner self-service portal)
-- File: supabase_partner_stage5.sql
--
-- Run AFTER supabase_partner_policies_fix.sql, supabase_partner_stage1.sql and
-- supabase_partner_stage4.sql. Safe to re-run.
--
-- Partners now sign in to the same /portal page and see only their own company.
-- Their browser reads straight from these tables, so row level security must
-- say exactly who sees what:
--
--   partner_admin   the company row, its vehicles, drivers, trips, ledger,
--                   statements and adjustments
--   partner_driver  ONLY the trips assigned to them (no colleagues' IC numbers,
--                   no company bank details, no money)
--
-- Nothing is written from a browser; every change goes through /api/partner/manage.
-- =========================================================================

-- The partner_drivers.id rows that belong to the signed-in partner driver.
-- SECURITY DEFINER so a driver can be matched to their own row without being
-- allowed to read the partner_drivers table itself.
CREATE OR REPLACE FUNCTION public.app_my_partner_driver_ids()
RETURNS SETOF UUID
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
    SELECT pd.id
    FROM public.partner_drivers pd
    JOIN public.partner_memberships pm ON pm.id = pd.membership_id
    WHERE auth.uid() IS NOT NULL
      AND pm.user_id = auth.uid()          -- manual link only; never matched by email
      AND pm.role = 'partner_driver'
      AND pm.account_status = 'Aktif'
$$;

REVOKE ALL ON FUNCTION public.app_my_partner_driver_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.app_my_partner_driver_ids() TO authenticated;

-- Company row (holds bank details): HQ staff or the company's partner admin
DROP POLICY IF EXISTS partner_companies_select ON public.partner_companies;
CREATE POLICY partner_companies_select ON public.partner_companies
    FOR SELECT TO authenticated
    USING (public.app_is_staff() OR public.app_is_partner_member(id, ARRAY['partner_admin'], TRUE));

-- Vehicles and drivers (IC numbers, licences): HQ staff or the company's partner admin
DROP POLICY IF EXISTS partner_vehicles_select ON public.partner_vehicles;
CREATE POLICY partner_vehicles_select ON public.partner_vehicles
    FOR SELECT TO authenticated
    USING (public.app_is_staff() OR public.app_is_partner_member(company_id, ARRAY['partner_admin']));

DROP POLICY IF EXISTS partner_drivers_select ON public.partner_drivers;
CREATE POLICY partner_drivers_select ON public.partner_drivers
    FOR SELECT TO authenticated
    USING (public.app_is_staff() OR public.app_is_partner_member(company_id, ARRAY['partner_admin']));

-- Trips: HQ staff, the company's partner admin, or the partner driver the trip is assigned to
DROP POLICY IF EXISTS partner_trip_offers_select ON public.partner_trip_offers;
CREATE POLICY partner_trip_offers_select ON public.partner_trip_offers
    FOR SELECT TO authenticated
    USING (
        public.app_is_staff()
        OR public.app_is_partner_member(company_id, ARRAY['partner_admin'])
        OR (
            public.app_is_partner_member(company_id, ARRAY['partner_driver'])
            AND assigned_driver_id IN (SELECT public.app_my_partner_driver_ids())
        )
    );

-- =========================================================================
-- HOW HQ GIVES A PARTNER A LOGIN (manual, on purpose; never matched by email)
--
--  1. The partner company redeems its invitation code (creates the company and
--     its partner_admin membership; no login yet). HQ approves the company.
--  2. Supabase dashboard > Authentication > Users > Add user: the admin's
--     email + a temporary password (tick "Auto Confirm User").
--  3. Link that login to the membership (replace the two values):
--
--       UPDATE public.partner_memberships
--          SET user_id = (SELECT id FROM auth.users WHERE email = 'admin@their-company.my'),
--              updated_at = NOW()
--        WHERE email = 'admin@their-company.my' AND user_id IS NULL;
--
--  4. Tell them to sign in at /portal and change the password.
--
--  Partner drivers: same steps 2-3 with the driver's own email, after HQ has
--  approved the driver (the membership turns Aktif together with the driver).
-- =========================================================================
