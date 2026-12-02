// =========================================================================
// AFAMS HQ PORTAL - PARTNER DATA (Rakan Ambulans, stage 1)
//
// Reads partner companies and invitations straight from Supabase with the
// signed-in staff member's session (row level security decides what is
// visible). Every change goes through /api/partner/manage, which checks the
// role again and writes the partner audit log.
// =========================================================================

import { getSupabaseClient, getAuthHeaders, DEMO_MODE } from '../services/supabaseClient.js';

// Bank details are deliberately not loaded for the directory.
const COMPANY_COLUMNS =
  'id, company_code, company_name, ssm_registration_no, company_email, contact_phone, director_name, state_coverage, default_commission_bps, cash_collection_allowed, kkm_permit_no, approval_status, correction_notes, rejection_reason, suspension_reason, approved_by_name, approved_at, created_at';
const VEHICLE_COLUMNS =
  'id, company_id, plate_number, vehicle_type, model, equipment_list, insurance_expiry, roadtax_expiry, approval_status, availability_status, rejection_reason, approved_by_name, approved_at, created_at';
const DRIVER_COLUMNS =
  'id, company_id, full_name, email, phone, ic_number, license_no, license_expiry, clinical_qualification, approval_status, availability_status, rejection_reason, approved_by_name, approved_at, created_at';
const INVITATION_COLUMNS =
  'id, masked_code, invitation_type, company_id, company_name, recipient_name, recipient_email, recipient_phone, status, failed_attempts, expires_at, consumed_at, revoked_at, created_by_name, created_at';
const OFFER_COLUMNS =
  'id, booking_id, invoice_number, company_id, company_name, offer_status, trip_status, customer_invoice_cents, commission_rate_bps, commission_amount_cents, partner_share_cents, origin_area, destination_area, distance_km, trip_type, patient_name, patient_phone, assigned_vehicle_id, assigned_plate, assigned_driver_id, assigned_driver_name, handover_receiver_name, completion_notes, cash_collected_by_partner_cents, completion_submitted_at, offered_by_name, offered_at, expires_at, responded_at, decline_reason, withdrawn_reason, cancellation_reason, updated_at';
const LEDGER_COLUMNS =
  'id, offer_id, invoice_number, company_id, company_name, customer_invoice_cents, eligible_base_cents, commission_rate_bps, commission_amount_cents, partner_share_cents, amount_collected_cents, collection_channel, customer_payment_verified, payable_to_partner_cents, receivable_from_partner_cents, settlement_status, settlement_batch_id, verified_by_name, verified_at, settled_at';
const BATCH_COLUMNS =
  'id, batch_reference, company_id, company_name, period_start, period_end, total_trips, total_gross_cents, total_commission_cents, total_payable_to_partner_cents, total_receivable_from_partner_cents, total_adjustments_cents, net_settlement_cents, status, payment_reference, notes, created_by_name, settled_by_name, settled_at, created_at';
const ADJUSTMENT_COLUMNS =
  'id, adjustment_reference, company_id, company_name, invoice_number, adjustment_type, customer_refund_cents, commission_adjustment_cents, partner_share_adjustment_cents, reason, status, settlement_batch_id, approved_by_name, created_at';
const AUDIT_COLUMNS = 'id, actor_name, actor_role, company_name, invoice_number, action, reason, created_at';
// Bookings HQ could hand to a partner: approved, no ambulance yet.
const CANDIDATE_BOOKING_COLUMNS =
  'id, invoice_number, hub_id, hub_name, origin_name, destination_name, distance_km, trip_type, total_fare, booking_status, assignment_status, trip_status, plate_number, created_at';

/**
 * @returns {Promise<{source: 'database'|'demo'|'offline', companies: any[], invitations: any[], error: string|null}>}
 *   'demo' only happens on the local dev server with no database configured.
 */
export async function loadPartnerHqData() {
  const sb = getSupabaseClient();
  if (!sb) {
    return {
      source: DEMO_MODE ? 'demo' : 'offline',
      companies: [],
      invitations: [],
      vehicles: [],
      drivers: [],
      offers: [],
      candidateBookings: [],
      ledger: [],
      batches: [],
      adjustments: [],
      auditLogs: [],
      error: DEMO_MODE ? null : 'Pangkalan data belum dikonfigurasi.'
    };
  }

  const [comp, inv, veh, drv, off, bk, led, bat, adj, aud] = await Promise.all([
    sb.from('partner_companies').select(COMPANY_COLUMNS).order('created_at', { ascending: false }),
    sb.from('partner_invitations').select(INVITATION_COLUMNS).order('created_at', { ascending: false }).limit(200),
    sb.from('partner_vehicles').select(VEHICLE_COLUMNS).order('created_at', { ascending: false }),
    sb.from('partner_drivers').select(DRIVER_COLUMNS).order('created_at', { ascending: false }),
    sb.from('partner_trip_offers').select(OFFER_COLUMNS).order('offered_at', { ascending: false }).limit(200),
    sb.from('ambulance_bookings').select(CANDIDATE_BOOKING_COLUMNS).eq('booking_status', 'approved').order('created_at', { ascending: false }).limit(200),
    sb.from('partner_commission_ledger').select(LEDGER_COLUMNS).order('verified_at', { ascending: false }).limit(500),
    sb.from('partner_settlement_batches').select(BATCH_COLUMNS).order('created_at', { ascending: false }).limit(100),
    sb.from('partner_financial_adjustments').select(ADJUSTMENT_COLUMNS).order('created_at', { ascending: false }).limit(200),
    sb.from('partner_audit_logs').select(AUDIT_COLUMNS).order('created_at', { ascending: false }).limit(30)
  ]);
  const problems = [
    comp.error && `syarikat rakan (${comp.error.message})`,
    inv.error && `jemputan (${inv.error.message})`,
    veh.error && `kenderaan rakan (${veh.error.message})`,
    drv.error && `pemandu rakan (${drv.error.message})`,
    off.error && `tawaran tugasan (${off.error.message})`,
    bk.error && `tempahan (${bk.error.message})`,
    led.error && `lejar komisen (${led.error.message})`,
    bat.error && `penyata penyelesaian (${bat.error.message})`,
    adj.error && `pelarasan (${adj.error.message})`,
    aud.error && `log audit rakan (${aud.error.message})`
  ].filter(Boolean);
  const candidateBookings = (bk.data || []).filter(b =>
    !String(b.plate_number || '').trim() && !['completed', 'cancelled'].includes(b.trip_status));

  return {
    source: 'database',
    companies: comp.data || [],
    invitations: inv.data || [],
    vehicles: veh.data || [],
    drivers: drv.data || [],
    offers: off.data || [],
    candidateBookings,
    ledger: led.data || [],
    batches: bat.data || [],
    adjustments: adj.data || [],
    auditLogs: aud.data || [],
    error: problems.length ? `Tidak dapat memuatkan ${problems.join(', ')}.` : null
  };
}

/**
 * What a signed-in PARTNER sees. The browser reads with the partner's own session, so row
 * level security (supabase_partner_stage5.sql) is what limits it to their company:
 * a partner_admin gets the whole company, a partner_driver only the trips assigned to them.
 * @returns {Promise<{company: object|null, vehicles: any[], drivers: any[], offers: any[], ledger: any[], batches: any[], adjustments: any[], error: string|null}>}
 */
export async function loadPartnerSelfData(role, companyId) {
  const empty = { company: null, vehicles: [], drivers: [], offers: [], ledger: [], batches: [], adjustments: [], error: null };
  const sb = getSupabaseClient();
  if (!sb) return { ...empty, error: 'Pangkalan data belum dikonfigurasi.' };

  const offersQ = sb.from('partner_trip_offers').select(OFFER_COLUMNS).eq('company_id', companyId).order('offered_at', { ascending: false }).limit(200);
  if (role !== 'partner_admin') {
    const off = await offersQ;
    return { ...empty, offers: off.data || [], error: off.error ? `Tidak dapat memuatkan tugasan (${off.error.message}).` : null };
  }

  const [comp, veh, drv, off, led, bat, adj] = await Promise.all([
    sb.from('partner_companies').select(COMPANY_COLUMNS).eq('id', companyId).maybeSingle(),
    sb.from('partner_vehicles').select(VEHICLE_COLUMNS).eq('company_id', companyId).order('created_at', { ascending: false }),
    sb.from('partner_drivers').select(DRIVER_COLUMNS).eq('company_id', companyId).order('created_at', { ascending: false }),
    offersQ,
    sb.from('partner_commission_ledger').select(LEDGER_COLUMNS).eq('company_id', companyId).order('verified_at', { ascending: false }).limit(300),
    sb.from('partner_settlement_batches').select(BATCH_COLUMNS).eq('company_id', companyId).order('created_at', { ascending: false }).limit(60),
    sb.from('partner_financial_adjustments').select(ADJUSTMENT_COLUMNS).eq('company_id', companyId).order('created_at', { ascending: false }).limit(100)
  ]);
  const problems = [
    comp.error && 'syarikat', veh.error && 'kenderaan', drv.error && 'pemandu', off.error && 'tugasan',
    led.error && 'pendapatan', bat.error && 'penyata', adj.error && 'pelarasan'
  ].filter(Boolean);
  return {
    company: comp.data || null,
    vehicles: veh.data || [],
    drivers: drv.data || [],
    offers: off.data || [],
    ledger: led.data || [],
    batches: bat.data || [],
    adjustments: adj.data || [],
    error: problems.length ? `Tidak dapat memuatkan: ${problems.join(', ')}.` : null
  };
}

/** POST /api/partner/manage { operation, payload }. Throws with the server's message on failure. */
export async function partnerManage(operation, payload = {}) {
  const res = await fetch('/api/partner/manage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await getAuthHeaders()) },
    body: JSON.stringify({ operation, payload })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    throw new Error(data.error || `Permintaan gagal (${res.status}). Sila cuba lagi.`);
  }
  return data;
}
