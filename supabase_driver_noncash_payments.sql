-- =========================================================================
-- AL-FARHAIN AMBULANCE MEDICAL SYSTEM (AFAMS)
-- MIGRATION: Online transfer / QR / e-wallet payments reported by drivers
-- File: supabase_driver_noncash_payments.sql
--
-- Run AFTER supabase_driver_cash_declarations.sql. Safe to re-run.
--
-- On the Serahan screen a driver can now say the patient paid by online
-- transfer, QR or e-wallet, with the transaction reference. Like a cash
-- declaration, that does NOT mark the booking paid: the driver cannot see the
-- clinic's account. HQ finance checks the bank / e-wallet statement and calls
-- confirm_noncash_payment(), which marks the booking paid.
--
-- Who can do what:
--   report  : the active driver of the ambulance on the booking (driver_declare_cash)
--   confirm : hq_admin, hq_finance, branch_manager (own branch), as for cash receipts
-- =========================================================================


-- -------------------------------------------------------------------------
-- 1. New columns and rules on driver_cash_declarations
-- -------------------------------------------------------------------------
ALTER TABLE public.driver_cash_declarations
    ADD COLUMN IF NOT EXISTS pay_channel       TEXT,
    ADD COLUMN IF NOT EXISTS reference         TEXT,
    ADD COLUMN IF NOT EXISTS confirmed_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS confirmed_by_name TEXT,
    ADD COLUMN IF NOT EXISTS confirmed_at      TIMESTAMPTZ;

ALTER TABLE public.driver_cash_declarations DROP CONSTRAINT IF EXISTS driver_cash_declarations_outcome_check;
ALTER TABLE public.driver_cash_declarations DROP CONSTRAINT IF EXISTS driver_cash_outcome_check;
ALTER TABLE public.driver_cash_declarations ADD CONSTRAINT driver_cash_outcome_check
    CHECK (outcome IN ('received', 'not_paid', 'paid_noncash'));

ALTER TABLE public.driver_cash_declarations DROP CONSTRAINT IF EXISTS driver_cash_channel_check;
ALTER TABLE public.driver_cash_declarations ADD CONSTRAINT driver_cash_channel_check
    CHECK (pay_channel IS NULL OR pay_channel IN ('bank_transfer', 'qr', 'ewallet'));

ALTER TABLE public.driver_cash_declarations DROP CONSTRAINT IF EXISTS driver_cash_noncash_has_details;
ALTER TABLE public.driver_cash_declarations ADD CONSTRAINT driver_cash_noncash_has_details CHECK (
    outcome <> 'paid_noncash'
    OR (pay_channel IS NOT NULL AND COALESCE(TRIM(reference), '') <> '' AND amount_rm > 0)
);

-- The same transaction reference cannot be used for two bookings
-- (stops one payment screenshot being shown for several trips).
CREATE UNIQUE INDEX IF NOT EXISTS driver_cash_noncash_reference_uidx
    ON public.driver_cash_declarations (pay_channel, UPPER(TRIM(reference)))
    WHERE outcome = 'paid_noncash';


-- -------------------------------------------------------------------------
-- 2. driver_declare_cash, now with channel + reference
-- -------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.driver_declare_cash(TEXT, TEXT, NUMERIC, TEXT);

CREATE OR REPLACE FUNCTION public.driver_declare_cash(
    p_invoice   TEXT,
    p_outcome   TEXT,
    p_amount    NUMERIC DEFAULT 0,
    p_reason    TEXT DEFAULT NULL,
    p_channel   TEXT DEFAULT NULL,
    p_reference TEXT DEFAULT NULL
)
RETURNS public.driver_cash_declarations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_plate     TEXT;
    v_name      TEXT;
    v_booking   public.ambulance_bookings%ROWTYPE;
    v_expected  NUMERIC(10, 2);
    v_amount    NUMERIC(10, 2);
    v_reason    TEXT := NULLIF(TRIM(COALESCE(p_reason, '')), '');
    v_channel   TEXT := NULLIF(TRIM(COALESCE(p_channel, '')), '');
    v_reference TEXT := NULLIF(TRIM(COALESCE(p_reference, '')), '');
    v_row       public.driver_cash_declarations%ROWTYPE;
    v_note      TEXT;
    v_label     TEXT;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sila log masuk.' USING ERRCODE = '42501';
    END IF;

    v_plate := public.app_driver_plate();
    IF v_plate IS NULL THEN
        RAISE EXCEPTION 'Hanya pemandu aktif boleh merekod bayaran.' USING ERRCODE = '42501';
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
        RAISE EXCEPTION 'Tempahan ini sudah dibayar. Jangan kutip bayaran.' USING ERRCODE = '22023';
    END IF;
    IF COALESCE(v_booking.payment_method, 'cash') <> 'cash' THEN
        RAISE EXCEPTION 'Tempahan ini menggunakan bayaran dalam talian melalui aplikasi. Jangan kutip bayaran.' USING ERRCODE = '22023';
    END IF;

    IF p_outcome NOT IN ('received', 'not_paid', 'paid_noncash') THEN
        RAISE EXCEPTION 'Status bayaran tidak sah.' USING ERRCODE = '22023';
    END IF;

    v_expected := COALESCE(v_booking.amount_due, v_booking.total_fare);

    IF p_outcome = 'not_paid' THEN
        IF v_reason IS NULL THEN
            RAISE EXCEPTION 'Nyatakan sebab bayaran belum dikutip.' USING ERRCODE = '22023';
        END IF;
        v_amount := 0;
        v_channel := NULL;
        v_reference := NULL;
    ELSE
        v_amount := ROUND(COALESCE(p_amount, 0), 2);
        IF v_amount <= 0 OR v_amount > 99999 THEN
            RAISE EXCEPTION 'Jumlah bayaran tidak sah.' USING ERRCODE = '22023';
        END IF;
        IF v_expected IS NOT NULL AND v_amount <> v_expected AND v_reason IS NULL THEN
            RAISE EXCEPTION 'Jumlah berbeza daripada RM %. Nyatakan sebabnya.', v_expected USING ERRCODE = '22023';
        END IF;
        IF p_outcome = 'paid_noncash' THEN
            IF v_channel IS NULL OR v_channel NOT IN ('bank_transfer', 'qr', 'ewallet') THEN
                RAISE EXCEPTION 'Pilih kaedah bayaran.' USING ERRCODE = '22023';
            END IF;
            IF v_reference IS NULL OR length(v_reference) < 4 OR length(v_reference) > 60 THEN
                RAISE EXCEPTION 'Masukkan nombor rujukan transaksi (4 hingga 60 aksara).' USING ERRCODE = '22023';
            END IF;
        ELSE
            v_channel := NULL;
            v_reference := NULL;
        END IF;
    END IF;

    SELECT d.name INTO v_name FROM public.ambulance_drivers d
     WHERE d.user_id = auth.uid() LIMIT 1;
    v_name := COALESCE(NULLIF(v_name, ''), NULLIF(v_booking.driver_name, ''), 'Pemandu ' || v_plate);

    BEGIN
        INSERT INTO public.driver_cash_declarations (
            booking_id, invoice_number, hub_id, plate_number, driver_user_id, driver_name,
            outcome, amount_rm, expected_rm, reason, pay_channel, reference
        ) VALUES (
            v_booking.id, v_booking.invoice_number, v_booking.hub_id, v_plate, auth.uid(), v_name,
            p_outcome, v_amount, v_expected, v_reason, v_channel, v_reference
        )
        RETURNING * INTO v_row;
    EXCEPTION WHEN unique_violation THEN
        IF p_outcome = 'paid_noncash' AND EXISTS (
            SELECT 1 FROM public.driver_cash_declarations
             WHERE outcome = 'paid_noncash' AND pay_channel = v_channel
               AND UPPER(TRIM(reference)) = UPPER(v_reference) AND booking_id <> v_booking.id
        ) THEN
            RAISE EXCEPTION 'Nombor rujukan ini sudah digunakan untuk tempahan lain.' USING ERRCODE = '23505';
        END IF;
        RAISE EXCEPTION 'Bayaran untuk tempahan ini sudah direkod.' USING ERRCODE = '23505';
    END;

    v_label := CASE v_channel WHEN 'bank_transfer' THEN 'pindahan online'
                              WHEN 'qr' THEN 'QR'
                              WHEN 'ewallet' THEN 'e-wallet' END;
    v_note := CASE p_outcome
        WHEN 'received' THEN 'Pemandu melaporkan tunai diterima RM ' || v_amount
        WHEN 'paid_noncash' THEN 'Pemandu melaporkan bayaran ' || v_label || ' RM ' || v_amount || ', rujukan ' || v_reference
        ELSE 'Pemandu melaporkan bayaran belum dikutip'
    END
    || CASE WHEN v_expected IS NOT NULL THEN ' (perlu RM ' || v_expected || ')' ELSE '' END
    || CASE WHEN v_reason IS NOT NULL THEN '. Sebab: ' || v_reason ELSE '' END
    || CASE WHEN p_outcome = 'paid_noncash' THEN '. Menunggu semakan penyata HQ.' ELSE '. Menunggu resit HQ.' END;

    -- Runs as the function owner, so the booking guard treats this as a trusted write.
    UPDATE public.ambulance_bookings SET
        updated_at  = now(),
        audit_trail = COALESCE(audit_trail, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
            'action',      'driver_cash_declared',
            'by',          'driver',
            'at',          now(),
            'timestamp',   now(),
            'actor',       v_name,
            'outcome',     p_outcome,
            'amount_rm',   v_amount,
            'pay_channel', v_channel,
            'notes',       v_note
        ))
    WHERE id = v_booking.id;

    RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_declare_cash(TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_declare_cash(TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT) TO authenticated;


-- -------------------------------------------------------------------------
-- 3. confirm_noncash_payment: HQ checked the statement, mark the booking paid
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_noncash_payment(p_declaration_id UUID, p_notes TEXT DEFAULT NULL)
RETURNS public.driver_cash_declarations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_decl    public.driver_cash_declarations%ROWTYPE;
    v_booking public.ambulance_bookings%ROWTYPE;
    v_staff   public.staff_roles%ROWTYPE;
    v_actor   TEXT;
    v_label   TEXT;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sila log masuk.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_decl FROM public.driver_cash_declarations WHERE id = p_declaration_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Laporan bayaran tidak dijumpai.' USING ERRCODE = 'P0002';
    END IF;
    IF v_decl.outcome <> 'paid_noncash' THEN
        RAISE EXCEPTION 'Hanya bayaran online, QR atau e-wallet disahkan di sini. Tunai direkod dengan resit.' USING ERRCODE = '22023';
    END IF;
    IF v_decl.confirmed_at IS NOT NULL THEN
        RAISE EXCEPTION 'Bayaran ini sudah disahkan.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_booking FROM public.ambulance_bookings WHERE id = v_decl.booking_id FOR UPDATE;
    IF NOT public.app_is_staff(v_booking.hub_id, ARRAY['hq_admin', 'hq_finance', 'branch_manager']) THEN
        RAISE EXCEPTION 'Anda tidak dibenarkan mengesahkan bayaran untuk tempahan ini.' USING ERRCODE = '42501';
    END IF;
    IF COALESCE(v_booking.booking_status, '') = 'cancelled' THEN
        RAISE EXCEPTION 'Tempahan ini telah dibatalkan.' USING ERRCODE = '22023';
    END IF;
    IF COALESCE(v_booking.payment_status, 'unpaid') = 'paid' THEN
        RAISE EXCEPTION 'Tempahan ini sudah dibayar.' USING ERRCODE = '23505';
    END IF;
    IF COALESCE(v_booking.payment_method, 'cash') <> 'cash' THEN
        RAISE EXCEPTION 'Tempahan ini menggunakan bayaran dalam talian melalui aplikasi.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_staff FROM public.staff_roles
     WHERE user_id = auth.uid() AND is_active = TRUE LIMIT 1;
    v_actor := COALESCE(NULLIF(v_staff.full_name, ''), v_staff.email, auth.uid()::TEXT);
    v_label := CASE v_decl.pay_channel WHEN 'bank_transfer' THEN 'pindahan online'
                                       WHEN 'qr' THEN 'QR'
                                       WHEN 'ewallet' THEN 'e-wallet' END;

    UPDATE public.driver_cash_declarations SET
        confirmed_by      = auth.uid(),
        confirmed_by_name = v_actor,
        confirmed_at      = now()
    WHERE id = v_decl.id
    RETURNING * INTO v_decl;

    -- Runs as the function owner, so the booking guard treats this as a trusted write.
    UPDATE public.ambulance_bookings SET
        payment_status = 'paid',
        payment_method = v_decl.pay_channel,
        paid_amount    = v_decl.amount_rm,
        paid_at        = now(),
        updated_at     = now(),
        audit_trail    = COALESCE(audit_trail, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
            'action',    'NONCASH_PAYMENT_CONFIRMED',
            'actor',     v_actor,
            'timestamp', now(),
            'notes',     'Bayaran ' || v_label || ' RM ' || v_decl.amount_rm || ' (rujukan ' || v_decl.reference
                         || ') disahkan dengan penyata'
                         || CASE WHEN NULLIF(TRIM(COALESCE(p_notes, '')), '') IS NOT NULL
                                 THEN '. ' || TRIM(p_notes) ELSE '' END
        ))
    WHERE id = v_booking.id;

    RETURN v_decl;
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_noncash_payment(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_noncash_payment(UUID, TEXT) TO authenticated;
