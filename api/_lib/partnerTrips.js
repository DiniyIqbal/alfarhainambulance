// =========================================================================
// AFAMS - PARTNER TRIP OFFERS ON THE DATABASE (Rakan Ambulans, stage 3)
//
// Used by /api/partner/manage whenever Supabase is configured:
//   CREATE_OFFER      HQ offers an approved booking to an approved partner company
//   WITHDRAW_OFFER    HQ pulls back an offer that has not been answered
//   RESPOND_OFFER     accept / decline  (partner admin, or HQ recording it for the partner)
//   ASSIGN_RESOURCES  partner vehicle + driver for an accepted trip (same actors)
//   UPDATE_PROGRESS   En Route -> On Scene -> In Transit -> Completed Pending Review
//                     (partner admin, the assigned partner driver, or HQ for them)
//   CANCEL_TRIP       HQ cancels an accepted trip; the booking goes back to HQ to reassign
//
// Rules:
//   * prices and the 5% commission are computed HERE from the booking row; the
//     browser never sends a price
//   * one active offer per booking (also enforced by a unique index)
//   * no patient name/phone on an offer until it is accepted
//   * a vehicle/driver can only be on one trip at a time (guarded updates)
//   * every step updates the booking, so dispatch and the patient app see it
//   * completion stops at 'Completed Pending Review'; HQ verification and the
//     commission ledger are stage 4
// Lives in api/_lib so it is not its own function (12-function limit).
// =========================================================================

import { calculatePartnerCommissionSnapshot } from '../../src/services/partnerAmbulanceService.js';
import { canAccessBranch } from './security.js';

export const PARTNER_TRIP_OPERATIONS = new Set([
  'CREATE_OFFER', 'WITHDRAW_OFFER', 'RESPOND_OFFER', 'ASSIGN_RESOURCES', 'UPDATE_PROGRESS', 'CANCEL_TRIP'
]);

const HQ_TRIP_ROLES = ['hq_admin', 'dispatcher'];
const ROLES = {
  CREATE_OFFER: HQ_TRIP_ROLES,
  WITHDRAW_OFFER: HQ_TRIP_ROLES,
  CANCEL_TRIP: HQ_TRIP_ROLES,
  RESPOND_OFFER: [...HQ_TRIP_ROLES, 'partner_admin'],
  ASSIGN_RESOURCES: [...HQ_TRIP_ROLES, 'partner_admin'],
  UPDATE_PROGRESS: [...HQ_TRIP_ROLES, 'partner_admin', 'partner_driver']
};

const PROGRESS_ORDER = ['Assigned', 'En Route', 'On Scene', 'In Transit', 'Completed Pending Review'];
// partner trip status -> booking trip_status / customer label
const BOOKING_PROGRESS = {
  'En Route': { trip_status: 'en_route_pickup', status: 'Menuju pengambilan' },
  'On Scene': { trip_status: 'arrived_pickup', status: 'Tiba di pengambilan' },
  'In Transit': { trip_status: 'en_route_destination', status: 'Menuju destinasi' },
  'Completed Pending Review': { trip_status: 'completed', status: 'Selesai' }
};

const OFFER_COLUMNS = 'id, booking_id, invoice_number, company_id, company_name, offer_status, trip_status, expires_at, assigned_vehicle_id, assigned_driver_id, assigned_plate, assigned_driver_name, customer_invoice_cents, partner_share_cents';

function fail(res, status, error, code) {
  return res.status(status).json({ success: false, error, code });
}
const cents = (rm) => Math.max(0, Math.round((Number(rm) || 0) * 100));
const isStaff = (actor) => HQ_TRIP_ROLES.includes(actor.role);

async function audit(admin, actor, offer, action, reason, details = {}) {
  const onBehalf = isStaff(actor) && ['TERIMA', 'TOLAK', 'TETAPKAN', 'KEMASKINI'].some((k) => action.startsWith(k));
  const { error } = await admin.from('partner_audit_logs').insert({
    actor_name: actor.name || actor.email || 'Sistem',
    actor_role: actor.role || 'system',
    company_id: offer.company_id,
    company_name: offer.company_name,
    invoice_number: offer.invoice_number,
    action,
    reason: onBehalf ? `${reason} (direkod oleh HQ bagi pihak rakan)` : reason,
    details
  });
  if (error) console.warn('[partner trips audit] insert failed:', error.message);
}

/** Append one entry to the booking's audit trail and apply field changes (service role). */
async function updateBooking(admin, bookingId, fields, entry) {
  if (!bookingId) return;
  const { data: b } = await admin.from('ambulance_bookings').select('audit_trail').eq('id', bookingId).maybeSingle();
  const trail = Array.isArray(b?.audit_trail) ? b.audit_trail : [];
  const { error } = await admin
    .from('ambulance_bookings')
    .update({ ...fields, audit_trail: [...trail, { ...entry, timestamp: new Date().toISOString() }], updated_at: new Date().toISOString() })
    .eq('id', bookingId);
  if (error) console.warn('[partner trips] booking sync failed:', error.message);
}

async function loadOffer(admin, offerId) {
  if (!offerId) return null;
  const { data, error } = await admin.from('partner_trip_offers').select(OFFER_COLUMNS).eq('id', offerId).maybeSingle();
  if (error) throw error;
  return data;
}

/** Partners only touch their own company's trips; staff stay within their branch. */
async function checkScope(admin, actor, offer) {
  if (actor.role === 'partner_admin' || actor.role === 'partner_driver') {
    if (!actor.companyId || actor.companyId !== offer.company_id) return 'Akses ditolak: tugasan ini bukan milik syarikat anda.';
    if (actor.role === 'partner_driver') {
      if (!offer.assigned_driver_id) return 'Tugasan ini belum ditetapkan kepada anda.';
      const { data: d } = await admin.from('partner_drivers').select('email').eq('id', offer.assigned_driver_id).maybeSingle();
      if (!d || String(d.email).toLowerCase() !== String(actor.email).toLowerCase()) return 'Akses ditolak: tugasan ini bukan untuk anda.';
    }
    return null;
  }
  if (offer.booking_id) {
    const { data: b } = await admin.from('ambulance_bookings').select('hub_id').eq('id', offer.booking_id).maybeSingle();
    if (b && !canAccessBranch(actor, b.hub_id)) return `Akses ditolak: tempahan ini di luar cawangan anda (${actor.branchId}).`;
  }
  return null;
}

export async function handlePartnerTrips(operation, { res, admin, actor, payload = {} }) {
  if (!actor || !ROLES[operation] || !ROLES[operation].includes(actor.role)) {
    return fail(res, 403, 'Anda tidak dibenarkan melakukan tindakan ini.', 'FORBIDDEN');
  }
  if (operation === 'CREATE_OFFER') return createOffer(res, admin, actor, payload);

  const offer = await loadOffer(admin, String(payload.offer_id || payload.offerId || ''));
  if (!offer) return fail(res, 404, 'Tawaran tugasan tidak ditemui.', 'OFFER_NOT_FOUND');
  const scopeError = await checkScope(admin, actor, offer);
  if (scopeError) return fail(res, 403, scopeError, 'OUT_OF_SCOPE');

  if (operation === 'WITHDRAW_OFFER') return withdrawOffer(res, admin, actor, offer, payload);
  if (operation === 'RESPOND_OFFER') return respondOffer(res, admin, actor, offer, payload);
  if (operation === 'ASSIGN_RESOURCES') return assignResources(res, admin, actor, offer, payload);
  if (operation === 'UPDATE_PROGRESS') return updateProgress(res, admin, actor, offer, payload);
  if (operation === 'CANCEL_TRIP') return cancelTrip(res, admin, actor, offer, payload);
  return fail(res, 400, `Operasi "${operation}" tidak sah.`, 'INVALID_OPERATION');
}

// -------------------------------------------------------------------------
// CREATE_OFFER
// -------------------------------------------------------------------------
async function createOffer(res, admin, actor, p) {
  const invoice = String(p.invoice_number || '').trim();
  const companyId = String(p.company_id || '');
  const hours = Math.max(0.25, Math.min(48, Number(p.expires_hours) || 2));
  if (!invoice || !companyId) return fail(res, 400, 'Tempahan dan syarikat rakan diperlukan.', 'VALIDATION_FAILED');

  const { data: booking, error: bErr } = await admin
    .from('ambulance_bookings')
    .select('id, invoice_number, hub_id, booking_status, assignment_status, trip_status, plate_number, provider_type, origin_name, destination_name, distance_km, trip_type, assistance_package, equipment_items, scheduled_time, base_fare, extra_km_cost, assistance_cost, equipment_cost, misc_fee, total_fare')
    .eq('invoice_number', invoice)
    .maybeSingle();
  if (bErr) throw bErr;
  if (!booking) return fail(res, 404, 'Tempahan tidak ditemui.', 'BOOKING_NOT_FOUND');
  if (!canAccessBranch(actor, booking.hub_id)) return fail(res, 403, `Akses ditolak: tempahan ini di luar cawangan anda (${actor.branchId}).`, 'OUT_OF_SCOPE');
  if (booking.booking_status !== 'approved') return fail(res, 409, 'Hanya tempahan yang telah diluluskan boleh ditawarkan kepada rakan.', 'BOOKING_NOT_APPROVED');
  if (booking.assignment_status === 'assigned' || String(booking.plate_number || '').trim()) {
    return fail(res, 409, 'Tempahan ini sudah mempunyai ambulans.', 'BOOKING_ALREADY_ASSIGNED');
  }
  if (['completed', 'cancelled'].includes(String(booking.trip_status || '').toLowerCase())) {
    return fail(res, 409, 'Tempahan ini sudah selesai atau dibatalkan.', 'BOOKING_CLOSED');
  }

  const { data: comp, error: cErr } = await admin
    .from('partner_companies')
    .select('id, company_name, approval_status, default_commission_bps, commissionable_items')
    .eq('id', companyId)
    .maybeSingle();
  if (cErr) throw cErr;
  if (!comp) return fail(res, 404, 'Syarikat rakan tidak ditemui.', 'COMPANY_NOT_FOUND');
  if (comp.approval_status !== 'Aktif') return fail(res, 409, `Syarikat "${comp.company_name}" berstatus "${comp.approval_status}". Hanya rakan Aktif boleh menerima tawaran.`, 'COMPANY_NOT_ACTIVE');

  // Price from the booking row. If the stored line items do not add up to the
  // total, charge the total as one commissionable base fare rather than guess.
  const items = {
    base_fare: cents(booking.base_fare),
    extra_km: cents(booking.extra_km_cost),
    staff: cents(booking.assistance_cost),
    equipment: cents(booking.equipment_cost),
    extras: cents(booking.misc_fee)
  };
  const totalCents = cents(booking.total_fare);
  const itemSum = Object.values(items).reduce((a, b) => a + b, 0);
  const lineItemsCents = Math.abs(itemSum - totalCents) <= 1 && itemSum > 0 ? items : { base_fare: totalCents };
  if (totalCents <= 0) return fail(res, 409, 'Tempahan ini tiada jumlah tambang yang sah.', 'NO_PRICE');

  const flags = { base_fare: true, extra_km: true, staff: true, equipment: true, extras: false, ...(comp.commissionable_items || {}) };
  const snap = calculatePartnerCommissionSnapshot({ lineItemsCents, commissionableFlags: flags, commissionRateBps: comp.default_commission_bps ?? 500 });

  const { data: offer, error: oErr } = await admin
    .from('partner_trip_offers')
    .insert({
      booking_id: booking.id,
      invoice_number: booking.invoice_number,
      company_id: comp.id,
      company_name: comp.company_name,
      offer_status: 'Offered',
      trip_status: 'Unassigned',
      customer_invoice_cents: snap.customer_invoice_cents,
      eligible_commission_base_cents: snap.eligible_commission_base_cents,
      commission_rate_bps: snap.commission_rate_bps,
      commission_amount_cents: snap.commission_amount_cents,
      partner_share_cents: snap.partner_share_cents,
      commissionable_breakdown: snap.commissionable_breakdown,
      origin_area: booking.origin_name || '-',
      destination_area: booking.destination_name || '-',
      distance_km: Number(booking.distance_km) || 0,
      trip_type: booking.trip_type || 'Perjalanan ambulans',
      required_crew: booking.assistance_package || null,
      required_equipment: booking.equipment_items || null,
      scheduled_time: booking.scheduled_time || new Date().toISOString(),
      offered_by_name: actor.name || actor.email,
      offered_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + hours * 3600 * 1000).toISOString()
      // patient_name / patient_phone stay empty until the offer is accepted
    })
    .select('id, invoice_number, company_name, customer_invoice_cents, commission_amount_cents, partner_share_cents, expires_at')
    .single();
  if (oErr) {
    if (/duplicate|unique/i.test(oErr.message || '')) return fail(res, 409, `Tempahan ${invoice} sudah mempunyai tawaran aktif.`, 'ACTIVE_OFFER_EXISTS');
    throw oErr;
  }

  await audit(admin, actor, { ...offer, company_id: comp.id }, 'HANTAR_TAWARAN_TUGASAN_RAKAN',
    `Tawaran kepada ${comp.company_name}: jumlah RM ${(snap.customer_invoice_cents / 100).toFixed(2)}, komisen RM ${(snap.commission_amount_cents / 100).toFixed(2)}, bahagian rakan RM ${(snap.partner_share_cents / 100).toFixed(2)}.`,
    { offer_id: offer.id });
  await updateBooking(admin, booking.id, {}, { action: 'PARTNER_OFFER_SENT', actor: actor.name || actor.email, notes: `Ditawarkan kepada ${comp.company_name}` });

  return res.status(201).json({ success: true, offer, message: `Tawaran dihantar kepada ${comp.company_name}.` });
}

// -------------------------------------------------------------------------
// WITHDRAW_OFFER
// -------------------------------------------------------------------------
async function withdrawOffer(res, admin, actor, offer, p) {
  if (offer.offer_status !== 'Offered') return fail(res, 409, `Hanya tawaran yang belum dijawab boleh ditarik balik (status: ${offer.offer_status}).`, 'INVALID_TRANSITION');
  const reason = String(p.reason || '').trim() || 'Ditarik balik oleh HQ';
  const { data, error } = await admin.from('partner_trip_offers')
    .update({ offer_status: 'Withdrawn', withdrawn_reason: reason, updated_at: new Date().toISOString() })
    .eq('id', offer.id).eq('offer_status', 'Offered').select('id');
  if (error) throw error;
  if (!data || !data.length) return fail(res, 409, 'Tawaran ini baru sahaja dijawab. Sila muat semula.', 'CONFLICT');
  await audit(admin, actor, offer, 'TARIK_BALIK_TAWARAN', reason);
  await updateBooking(admin, offer.booking_id, {}, { action: 'PARTNER_OFFER_WITHDRAWN', actor: actor.name || actor.email, reason });
  return res.status(200).json({ success: true, message: 'Tawaran ditarik balik.' });
}

// -------------------------------------------------------------------------
// RESPOND_OFFER (Accept | Decline)
// -------------------------------------------------------------------------
async function respondOffer(res, admin, actor, offer, p) {
  const decision = String(p.decision || '');
  if (!['Accept', 'Decline'].includes(decision)) return fail(res, 400, 'Keputusan mestilah "Accept" atau "Decline".', 'INVALID_DECISION');
  if (p.attemptedPriceModification !== undefined && p.attemptedPriceModification !== null) {
    return fail(res, 400, 'Harga dan kadar komisen tidak boleh diubah oleh rakan. Minta tawaran baharu daripada HQ.', 'PRICE_LOCKED');
  }
  if (offer.offer_status !== 'Offered') return fail(res, 409, `Tawaran ini sudah berstatus "${offer.offer_status}".`, 'INVALID_TRANSITION');

  const nowIso = new Date().toISOString();
  if (new Date(offer.expires_at) <= new Date()) {
    await admin.from('partner_trip_offers').update({ offer_status: 'Expired', updated_at: nowIso }).eq('id', offer.id).eq('offer_status', 'Offered');
    return fail(res, 410, 'Tawaran ini telah tamat tempoh.', 'OFFER_EXPIRED');
  }

  if (decision === 'Decline') {
    const reason = String(p.reason || p.declineReason || '').trim() || 'Tiada ambulans/krew berkelapangan';
    const { data, error } = await admin.from('partner_trip_offers')
      .update({ offer_status: 'Declined', decline_reason: reason, responded_at: nowIso, updated_at: nowIso })
      .eq('id', offer.id).eq('offer_status', 'Offered').select('id');
    if (error) throw error;
    if (!data || !data.length) return fail(res, 409, 'Tawaran ini baru sahaja berubah. Sila muat semula.', 'CONFLICT');
    await audit(admin, actor, offer, 'TOLAK_TAWARAN_TUGASAN', reason);
    await updateBooking(admin, offer.booking_id, {}, { action: 'PARTNER_OFFER_DECLINED', actor: offer.company_name, reason });
    return res.status(200).json({ success: true, message: `${offer.company_name} menolak tawaran ini.` });
  }

  // Accept: patient details are released to the partner only now
  const { data: booking } = await admin.from('ambulance_bookings').select('patient_name, patient_phone, patient_notes').eq('id', offer.booking_id).maybeSingle();
  const { data, error } = await admin.from('partner_trip_offers')
    .update({
      offer_status: 'Accepted',
      responded_at: nowIso,
      patient_name: booking?.patient_name || null,
      patient_phone: booking?.patient_phone || null,
      patient_notes: booking?.patient_notes || null,
      updated_at: nowIso
    })
    .eq('id', offer.id).eq('offer_status', 'Offered').select('id');
  if (error) throw error;
  if (!data || !data.length) return fail(res, 409, 'Tawaran ini baru sahaja berubah. Sila muat semula.', 'CONFLICT');
  await audit(admin, actor, offer, 'TERIMA_TAWARAN_TUGASAN', `Tawaran diterima pada terma tetap (bahagian rakan RM ${((offer.partner_share_cents || 0) / 100).toFixed(2)}).`);
  await updateBooking(admin, offer.booking_id,
    { provider_type: 'partner', partner_company_id: offer.company_id, partner_company_name: offer.company_name, partner_offer_id: offer.id, assigned_provider_name: offer.company_name },
    { action: 'PARTNER_OFFER_ACCEPTED', actor: offer.company_name, notes: 'Rakan menerima tugasan; menunggu penetapan ambulans' });
  return res.status(200).json({ success: true, message: `${offer.company_name} menerima tawaran ini.` });
}

// -------------------------------------------------------------------------
// ASSIGN_RESOURCES
// -------------------------------------------------------------------------
async function assignResources(res, admin, actor, offer, p) {
  if (offer.offer_status !== 'Accepted') return fail(res, 409, 'Tawaran mesti diterima dahulu.', 'NOT_ACCEPTED');
  if (offer.trip_status !== 'Unassigned') return fail(res, 409, `Tugasan ini sudah berstatus "${offer.trip_status}".`, 'INVALID_TRANSITION');

  const vehicleId = String(p.vehicle_id || p.vehicleId || '');
  const driverId = String(p.driver_id || p.driverId || '');
  const [{ data: veh, error: vErr }, { data: drv, error: dErr }] = await Promise.all([
    admin.from('partner_vehicles').select('id, company_id, plate_number, approval_status, availability_status').eq('id', vehicleId).maybeSingle(),
    admin.from('partner_drivers').select('id, company_id, full_name, phone, approval_status, availability_status').eq('id', driverId).maybeSingle()
  ]);
  if (vErr || dErr) throw (vErr || dErr);
  if (!veh || veh.company_id !== offer.company_id) return fail(res, 404, 'Ambulans tidak ditemui dalam armada syarikat ini.', 'VEHICLE_NOT_FOUND');
  if (!drv || drv.company_id !== offer.company_id) return fail(res, 404, 'Pemandu tidak ditemui dalam krew syarikat ini.', 'DRIVER_NOT_FOUND');
  if (veh.approval_status !== 'Aktif') return fail(res, 409, `Ambulans ${veh.plate_number} belum diluluskan oleh HQ.`, 'VEHICLE_NOT_APPROVED');
  if (drv.approval_status !== 'Aktif') return fail(res, 409, `Pemandu ${drv.full_name} belum diluluskan oleh HQ.`, 'DRIVER_NOT_APPROVED');

  const nowIso = new Date().toISOString();
  // Lock both resources; only succeed if they were still free
  const { data: lockedV, error: lvErr } = await admin.from('partner_vehicles')
    .update({ availability_status: 'Dalam Tugasan', updated_at: nowIso }).eq('id', veh.id).eq('availability_status', 'Tersedia').select('id');
  if (lvErr) throw lvErr;
  if (!lockedV || !lockedV.length) return fail(res, 409, `Ambulans ${veh.plate_number} sedang tidak tersedia.`, 'VEHICLE_BUSY');
  const { data: lockedD, error: ldErr } = await admin.from('partner_drivers')
    .update({ availability_status: 'Dalam Tugasan', updated_at: nowIso }).eq('id', drv.id).eq('availability_status', 'Tersedia').select('id');
  if (ldErr || !lockedD || !lockedD.length) {
    await admin.from('partner_vehicles').update({ availability_status: 'Tersedia', updated_at: nowIso }).eq('id', veh.id);
    if (ldErr) throw ldErr;
    return fail(res, 409, `Pemandu ${drv.full_name} sedang dalam tugasan lain.`, 'DRIVER_BUSY');
  }

  const { data: upd, error: uErr } = await admin.from('partner_trip_offers')
    .update({ trip_status: 'Assigned', assigned_vehicle_id: veh.id, assigned_plate: veh.plate_number, assigned_driver_id: drv.id, assigned_driver_name: drv.full_name, assigned_driver_phone: drv.phone, updated_at: nowIso })
    .eq('id', offer.id).eq('trip_status', 'Unassigned').select('id');
  if (uErr || !upd || !upd.length) {
    await admin.from('partner_vehicles').update({ availability_status: 'Tersedia', updated_at: nowIso }).eq('id', veh.id);
    await admin.from('partner_drivers').update({ availability_status: 'Tersedia', updated_at: nowIso }).eq('id', drv.id);
    if (uErr) throw uErr;
    return fail(res, 409, 'Tugasan ini baru sahaja berubah. Sila muat semula.', 'CONFLICT');
  }

  await audit(admin, actor, offer, 'TETAPKAN_AMBULANS_DAN_PEMANDU_RAKAN', `Ambulans ${veh.plate_number} dan pemandu ${drv.full_name} ditetapkan.`, { vehicle_id: veh.id, driver_id: drv.id });
  await updateBooking(admin, offer.booking_id,
    { plate_number: veh.plate_number, driver_name: `${drv.full_name} (${offer.company_name})`, assignment_status: 'assigned', assigned_at: nowIso, status: 'Ambulans ditetapkan' },
    { action: 'PARTNER_RESOURCES_ASSIGNED', actor: offer.company_name, notes: `${veh.plate_number} / ${drv.full_name}` });
  return res.status(200).json({ success: true, message: `${veh.plate_number} dan ${drv.full_name} ditetapkan.` });
}

async function releaseResources(admin, offer) {
  const nowIso = new Date().toISOString();
  if (offer.assigned_vehicle_id) await admin.from('partner_vehicles').update({ availability_status: 'Tersedia', updated_at: nowIso }).eq('id', offer.assigned_vehicle_id).eq('availability_status', 'Dalam Tugasan');
  if (offer.assigned_driver_id) await admin.from('partner_drivers').update({ availability_status: 'Tersedia', updated_at: nowIso }).eq('id', offer.assigned_driver_id).eq('availability_status', 'Dalam Tugasan');
}

// -------------------------------------------------------------------------
// UPDATE_PROGRESS (one step forward at a time)
// -------------------------------------------------------------------------
async function updateProgress(res, admin, actor, offer, p) {
  const next = String(p.new_status || p.newStatus || '');
  const at = PROGRESS_ORDER.indexOf(offer.trip_status);
  if (offer.offer_status !== 'Accepted' || at < 0) return fail(res, 409, 'Tugasan ini belum ditetapkan ambulans.', 'NOT_ASSIGNED');
  if (PROGRESS_ORDER[at + 1] !== next) {
    return fail(res, 409, `Status seterusnya bagi tugasan ini ialah "${PROGRESS_ORDER[at + 1] || '-'}".`, 'INVALID_TRANSITION');
  }

  const nowIso = new Date().toISOString();
  const update = { trip_status: next, updated_at: nowIso };
  if (next === 'Completed Pending Review') {
    const ev = p.completion_evidence || p.completionEvidence || {};
    const receiver = String(ev.handover_receiver_name || '').trim();
    const notes = String(ev.completion_notes || '').trim();
    if (!receiver || !notes) return fail(res, 400, 'Sila isi nama penerima pesakit di destinasi dan catatan serahan.', 'EVIDENCE_REQUIRED');
    const cashCents = cents(ev.cash_collected_rm);
    if (cashCents > 0) {
      const { data: comp } = await admin.from('partner_companies').select('cash_collection_allowed').eq('id', offer.company_id).maybeSingle();
      if (!comp || !comp.cash_collection_allowed) return fail(res, 409, 'Syarikat ini tidak dibenarkan oleh HQ untuk mengutip bayaran tunai.', 'CASH_NOT_ALLOWED');
      if (cashCents > (offer.customer_invoice_cents || 0)) return fail(res, 400, 'Tunai yang dikutip melebihi jumlah invois.', 'CASH_TOO_HIGH');
    }
    Object.assign(update, {
      handover_receiver_name: receiver,
      completion_notes: notes,
      completion_odometer_km: ev.completion_odometer_km ? Number(ev.completion_odometer_km) : null,
      cash_collected_by_partner_cents: cashCents,
      completion_submitted_at: nowIso
    });
  }

  const { data, error } = await admin.from('partner_trip_offers').update(update).eq('id', offer.id).eq('trip_status', offer.trip_status).select('id');
  if (error) throw error;
  if (!data || !data.length) return fail(res, 409, 'Status tugasan baru sahaja berubah. Sila muat semula.', 'CONFLICT');
  if (next === 'Completed Pending Review') await releaseResources(admin, offer);

  await audit(admin, actor, offer, `KEMASKINI_STATUS_TUGASAN_${next.toUpperCase().replace(/\s+/g, '_')}`, update.completion_notes || `Status kini ${next}`);
  const b = BOOKING_PROGRESS[next];
  await updateBooking(admin, offer.booking_id,
    { trip_status: b.trip_status, status: b.status, ...(next === 'Completed Pending Review' ? { completed_at: nowIso } : {}) },
    { action: `PARTNER_TRIP_${next.toUpperCase().replace(/\s+/g, '_')}`, actor: offer.company_name, notes: b.status });
  return res.status(200).json({ success: true, message: `Status tugasan kini "${next}".` });
}

// -------------------------------------------------------------------------
// CANCEL_TRIP (HQ): the booking returns to HQ for reassignment
// -------------------------------------------------------------------------
async function cancelTrip(res, admin, actor, offer, p) {
  const reason = String(p.reason || '').trim();
  if (reason.length < 5) return fail(res, 400, 'Sila nyatakan sebab pembatalan (minimum 5 aksara).', 'REASON_REQUIRED');
  if (offer.offer_status !== 'Accepted' || ['Completed Pending Review', 'Verified Completed', 'Cancelled'].includes(offer.trip_status)) {
    return fail(res, 409, `Tugasan berstatus "${offer.trip_status}" tidak boleh dibatalkan.`, 'INVALID_TRANSITION');
  }
  const nowIso = new Date().toISOString();
  const { data, error } = await admin.from('partner_trip_offers')
    .update({ trip_status: 'Cancelled', cancellation_reason: reason, updated_at: nowIso })
    .eq('id', offer.id).eq('trip_status', offer.trip_status).select('id');
  if (error) throw error;
  if (!data || !data.length) return fail(res, 409, 'Status tugasan baru sahaja berubah. Sila muat semula.', 'CONFLICT');
  await releaseResources(admin, offer);
  await audit(admin, actor, offer, 'BATAL_TUGASAN_RAKAN', reason);
  await updateBooking(admin, offer.booking_id,
    { provider_type: 'internal', partner_company_id: null, partner_company_name: null, partner_offer_id: null, assigned_provider_name: null, plate_number: '', driver_name: '', assignment_status: 'unassigned', trip_status: 'not_started', status: 'Diluluskan / Menunggu agihan' },
    { action: 'PARTNER_TRIP_CANCELLED', actor: actor.name || actor.email, reason });
  return res.status(200).json({ success: true, message: 'Tugasan rakan dibatalkan. Tempahan kembali kepada HQ untuk agihan semula.' });
}
