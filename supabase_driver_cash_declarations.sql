-- =========================================================================
-- AL-FARHAIN AMBULANCE MEDICAL SYSTEM (AFAMS)
-- MIGRATION: Driver cash declarations
-- File: supabase_driver_cash_declarations.sql
--
-- Run AFTER supabase_security_hardening.sql and supabase_cash_payments_schema.sql.
-- Safe to re-run.
--
-- When a patient pays the driver in cash, the driver states on the Serahan
-- screen how much they collected (or that the patient has not paid). That
-- statement is NOT a payment: the booking stays unpaid until HQ finance
-- counts the cash and issues a receipt with record_cash_payment().
--
-- Why a table and not the booking's audit_trail: patients may append to
-- audit_trail too, so an audit entry saying "driver collected RM 150" could be
-- forged. Rows here are written only by driver_declare_cash(), which checks
-- that the caller is the active driver of the ambulance on that booking.
--
-- Who can do what:
--   declare  : the active driver whose ambulance is assigned to the booking
--   read     : staff of the booking's branch; the driver who declared it
--   change   : nobody from the browser (one declaration per booking)
-- =========================================================================


CREATE TABLE IF NOT EXISTS public.driver_cash_declarations (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id      UUID NOT NULL REFERENCES public.ambulance_bookings(id) ON DELETE RESTRICT,
    invoice_number  TEXT NOT NULL,
    hub_id          TEXT,
    plate_number    TEXT NOT NULL,
    driver_user_id  UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    driver_name     TEXT,
    outcome         TEXT NOT NULL CHECK (outcome IN ('received', 'not_paid')),
    amount_rm       NUMERIC(10, 2) NOT NULL CHECK (amount_rm >= 0 AND amount_rm <= 99999),
    expected_rm     NUMERIC(10, 2),
    reason          TEXT,
    declared_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT driver_cash_received_has_amount CHECK (outcome <> 'received' OR amount_rm > 0),
    CONSTRAINT driver_cash_not_paid_has_reason CHECK (
        outcome <> 'not_paid' OR (amount_rm = 0 AND COALESCE(TRIM(reason), '') <> '')
    )
);

-- One declaration per booking: a mistake is settled by HQ, not overwritten by the driver.
CREATE UNIQUE INDEX IF NOT EXISTS driver_cash_declarations_booking_uidx
    ON public.driver_cash_declarations (booking_id);
CREATE INDEX IF NOT EXISTS driver_cash_declarations_declared_at_idx
    ON public.driver_cash_declarations (declared_at DESC);

ALTER TABLE public.driver_cash_declarations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS driver_cash_select_staff ON public.driver_cash_declarations;
CREATE POLICY driver_cash_select_staff ON public.driver_cash_declarations
    FOR SELECT TO authenticated USING (public.app_is_staff(hub_id));

DROP POLICY IF EXISTS driver_cash_select_self ON public.driver_cash_declarations;
CREATE POLICY driver_cash_select_self ON public.driver_cash_declarations
    FOR SELECT TO authenticated USING (driver_user_id = auth.uid());

REVOKE ALL ON public.driver_cash_declarations FROM anon, authenticated;
GRANT SELECT ON public.driver_cash_declarations TO authenticated;


-- -------------------------------------------------------------------------
-- driver_declare_cash: the only way a declaration gets written
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_declare_cash(
    p_invoice  TEXT,
    p_outcome  TEXT,
    p_amount   NUMERIC DEFAULT 0,
    p_reason   TEXT DEFAULT NULL
)
RETURNS public.driver_cash_declarations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_plate    TEXT;
    v_name     TEXT;
    v_booking  public.ambulance_bookings%ROWTYPE;
    v_expected NUMERIC(10, 2);
    v_amount   NUMERIC(10, 2);
    v_reason   TEXT := NULLIF(TRIM(COALESCE(p_reason, '')), '');
    v_row      public.driver_cash_declarations%ROWTYPE;
    v_note     TEXT;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sila log masuk.' USING ERRCODE = '42501';
    END IF;

    v_plate := public.app_driver_plate();
    IF v_plate IS NULL THEN
        RAISE EXCEPTION 'Hanya pemandu aktif boleh merekod kutipan tunai.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_booking FROM public.ambulance_bookings
     WHERE invoice_number = p_invoice FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Tempahan tidak dijumpai.' USING ERRCODE = 'P0002';
    END IF;
    IF COALESCE(v_booking.plate_number, '') <> v_plate THEN
        RAISE EXCEPTION 'Tempahan ini tidak ditugaskan kepada ambulans anda.' USING ERRCODE = '42501';
    END IF;
    IF COALESCE(v_booking.booking_status, '') = 'cancelled' THEN
        RAISE EXCEPTION 'Tempahan ini telah dibatalkan.' USING ERRCODE = '22023';
    END IF;
    IF COALESCE(v_booking.payment_status, 'unpaid') = 'paid' THEN
        RAISE EXCEPTION 'Tempahan ini sudah dibayar. Jangan kutip tunai.' USING ERRCODE = '22023';
    END IF;
    IF COALESCE(v_booking.payment_method, 'cash') <> 'cash' THEN
        RAISE EXCEPTION 'Tempahan ini menggunakan bayaran dalam talian. Jangan kutip tunai.' USING ERRCODE = '22023';
    END IF;

    IF p_outcome NOT IN ('received', 'not_paid') THEN
        RAISE EXCEPTION 'Status kutipan tidak sah.' USING ERRCODE = '22023';
    END IF;

    v_expected := COALESCE(v_booking.amount_due, v_booking.total_fare);

    IF p_outcome = 'not_paid' THEN
        IF v_reason IS NULL THEN
            RAISE EXCEPTION 'Nyatakan sebab bayaran belum dikutip.' USING ERRCODE = '22023';
        END IF;
        v_amount := 0;
    ELSE
        v_amount := ROUND(COALESCE(p_amount, 0), 2);
        IF v_amount <= 0 OR v_amount > 99999 THEN
            RAISE EXCEPTION 'Jumlah tunai tidak sah.' USING ERRCODE = '22023';
        END IF;
        IF v_expected IS NOT NULL AND v_amount <> v_expected AND v_reason IS NULL THEN
            RAISE EXCEPTION 'Jumlah berbeza daripada RM %. Nyatakan sebabnya.', v_expected USING ERRCODE = '22023';
        END IF;
    END IF;

    SELECT d.name INTO v_name FROM public.ambulance_drivers d
     WHERE d.user_id = auth.uid() LIMIT 1;
    v_name := COALESCE(NULLIF(v_name, ''), NULLIF(v_booking.driver_name, ''), 'Pemandu ' || v_plate);

    BEGIN
        INSERT INTO public.driver_cash_declarations (
            booking_id, invoice_number, hub_id, plate_number, driver_user_id, driver_name,
            outcome, amount_rm, expected_rm, reason
        ) VALUES (
            v_booking.id, v_booking.invoice_number, v_booking.hub_id, v_plate, auth.uid(), v_name,
            p_outcome, v_amount, v_expected, v_reason
        )
        RETURNING * INTO v_row;
    EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'Kutipan untuk tempahan ini sudah direkod.' USING ERRCODE = '23505';
    END;

    v_note := CASE WHEN p_outcome = 'received'
        THEN 'Pemandu melaporkan tunai diterima RM ' || v_amount
        ELSE 'Pemandu melaporkan tunai belum dikutip'
    END
    || CASE WHEN v_expected IS NOT NULL THEN ' (perlu RM ' || v_expected || ')' ELSE '' END
    || CASE WHEN v_reason IS NOT NULL THEN '. Sebab: ' || v_reason ELSE '' END
    || '. Menunggu resit HQ.';

    -- Runs as the function owner, so the booking guard treats this as a trusted write.
    UPDATE public.ambulance_bookings SET
        updated_at  = now(),
        audit_trail = COALESCE(audit_trail, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
            'action',    'driver_cash_declared',
            'by',        'driver',
            'at',        now(),
            'timestamp', now(),
            'actor',     v_name,
            'outcome',   p_outcome,
            'amount_rm', v_amount,
            'notes',     v_note
        ))
    WHERE id = v_booking.id;

    RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_declare_cash(TEXT, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_declare_cash(TEXT, TEXT, NUMERIC, TEXT) TO authenticated;
