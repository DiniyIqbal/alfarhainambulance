-- =========================================================================
-- AL-FARHAIN AMBULANCE MEDICAL SYSTEM (AFAMS)
-- MIGRATION: Live ambulance location (driver phone GPS -> HQ)
-- File: supabase_driver_live_location.sql
--
-- Run AFTER supabase_security_hardening.sql (it uses app_driver_plate() and
-- app_is_staff()). Safe to re-run.
--
-- One row per ambulance holding its latest GPS fix. The driver app writes it
-- every ~15 s while a trip is under way and deletes it when the trip ends.
-- It lives outside ambulance_bookings on purpose: a write every 15 s on the
-- bookings table would fire a realtime UPDATE to every open portal, patient
-- and driver screen.
--
-- Who can do what:
--   * driver : insert / update / delete / read the row for its own plate only
--   * staff  : read rows for the branches they manage (HQ-wide staff: all)
--   * anon   : nothing
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.ambulance_live_locations (
    plate_number    TEXT PRIMARY KEY,
    invoice_number  TEXT,
    hub_id          TEXT,
    trip_status     TEXT,
    lat             DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lng             DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
    accuracy_m      REAL CHECK (accuracy_m IS NULL OR accuracy_m >= 0),
    heading_deg     REAL,
    speed_kmh       REAL,
    recorded_at     TIMESTAMP WITH TIME ZONE NOT NULL,
    driver_user_id  UUID,
    updated_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_live_locations_invoice ON public.ambulance_live_locations(invoice_number);

-- Browser writes cannot choose the branch, the user, or the server time, and
-- can only link a booking that is really assigned to their own plate.
CREATE OR REPLACE FUNCTION public.guard_ambulance_live_location_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_hub TEXT;
BEGIN
    IF current_user NOT IN ('anon', 'authenticated') THEN
        RETURN NEW;
    END IF;

    NEW.driver_user_id := auth.uid();
    NEW.updated_at     := NOW();
    -- A phone with a wrong clock must not post fixes from the future.
    IF NEW.recorded_at IS NULL OR NEW.recorded_at > NOW() + INTERVAL '1 minute' THEN
        NEW.recorded_at := NOW();
    END IF;

    v_hub := NULL;
    IF NEW.invoice_number IS NOT NULL THEN
        SELECT b.hub_id INTO v_hub
          FROM public.ambulance_bookings b
         WHERE b.invoice_number = NEW.invoice_number
           AND b.plate_number = NEW.plate_number
         LIMIT 1;
        IF NOT FOUND THEN
            NEW.invoice_number := NULL;
        END IF;
    END IF;

    IF v_hub IS NULL THEN
        SELECT d.hub_id INTO v_hub
          FROM public.ambulance_drivers d
         WHERE d.user_id = auth.uid()
         LIMIT 1;
    END IF;
    NEW.hub_id := v_hub;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_ambulance_live_location_write ON public.ambulance_live_locations;
CREATE TRIGGER trg_guard_ambulance_live_location_write
    BEFORE INSERT OR UPDATE ON public.ambulance_live_locations
    FOR EACH ROW EXECUTE FUNCTION public.guard_ambulance_live_location_write();

ALTER TABLE public.ambulance_live_locations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS live_loc_select_staff ON public.ambulance_live_locations;
DROP POLICY IF EXISTS live_loc_select_driver ON public.ambulance_live_locations;
DROP POLICY IF EXISTS live_loc_insert_driver ON public.ambulance_live_locations;
DROP POLICY IF EXISTS live_loc_update_driver ON public.ambulance_live_locations;
DROP POLICY IF EXISTS live_loc_delete_driver ON public.ambulance_live_locations;

CREATE POLICY live_loc_select_staff ON public.ambulance_live_locations
    FOR SELECT TO authenticated
    USING (public.app_is_staff(COALESCE(hub_id, 'all')));

CREATE POLICY live_loc_select_driver ON public.ambulance_live_locations
    FOR SELECT TO authenticated
    USING (plate_number = public.app_driver_plate());

CREATE POLICY live_loc_insert_driver ON public.ambulance_live_locations
    FOR INSERT TO authenticated
    WITH CHECK (plate_number = public.app_driver_plate());

CREATE POLICY live_loc_update_driver ON public.ambulance_live_locations
    FOR UPDATE TO authenticated
    USING (plate_number = public.app_driver_plate())
    WITH CHECK (plate_number = public.app_driver_plate());

CREATE POLICY live_loc_delete_driver ON public.ambulance_live_locations
    FOR DELETE TO authenticated
    USING (plate_number = public.app_driver_plate());

REVOKE ALL ON public.ambulance_live_locations FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ambulance_live_locations TO authenticated;

-- Realtime, so the HQ booking drawer moves without polling.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'ambulance_live_locations'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.ambulance_live_locations;
  END IF;
END $$;
