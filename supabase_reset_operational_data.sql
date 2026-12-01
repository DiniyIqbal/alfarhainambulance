-- =========================================================================
-- AL-FARHAIN AMBULANCE MEDICAL SYSTEM (AFAMS)
-- RESET OPERATIONAL DATA ONLY (BOOKINGS, TRIPS, PAYMENTS, NOTIFICATIONS)
--
-- SAFE TO RUN IN SUPABASE DASHBOARD -> SQL EDITOR
-- PRESERVES:
--   * auth.users (all registered login accounts)
--   * public.profiles (all user profiles)
--   * public.staff_roles (all admin / staff role assignments)
--   * public.ambulance_fleet & public.ambulance_drivers (fleet & crew)
--   * public.service_packages, service_equipment, service_staff_roles,
--     equipment_catalogue, payment_discounts (catalogues & pricing)
--   * public.partner_companies, partner_memberships, partner_vehicles,
--     partner_drivers (partner registry)
-- =========================================================================

BEGIN;

DO $$
DECLARE
  tbl TEXT;
  operational_tables TEXT[] := ARRAY[
    'public.booking_notifications',
    'public.cash_payments',
    'public.partner_financial_adjustments',
    'public.partner_commission_ledger',
    'public.partner_settlement_batches',
    'public.partner_trip_offers',
    'public.partner_audit_logs',
    'public.driver_audit_logs',
    'public.ambulance_bookings'
  ];
BEGIN
  FOREACH tbl IN ARRAY operational_tables LOOP
    IF to_regclass(tbl) IS NOT NULL THEN
      EXECUTE format('TRUNCATE TABLE %s RESTART IDENTITY CASCADE;', tbl);
      RAISE NOTICE 'Cleared table: %', tbl;
    ELSE
      RAISE NOTICE 'Skipped (not present): %', tbl;
    END IF;
  END LOOP;
END $$;

-- Reset any fleet units back to 'Bersedia' (available) if ambulance_fleet exists
DO $$
BEGIN
  IF to_regclass('public.ambulance_fleet') IS NOT NULL THEN
    UPDATE public.ambulance_fleet SET status = 'Bersedia' WHERE status IS DISTINCT FROM 'Bersedia';
  END IF;
END $$;

-- Reset discount usage counters if payment_discounts exists
DO $$
BEGIN
  IF to_regclass('public.payment_discounts') IS NOT NULL THEN
    UPDATE public.payment_discounts SET used_count = 0 WHERE used_count <> 0;
  END IF;
END $$;

COMMIT;
