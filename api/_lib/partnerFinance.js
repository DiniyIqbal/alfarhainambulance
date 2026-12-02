// =========================================================================
// AFAMS - PARTNER VERIFICATION, COMMISSION LEDGER & SETTLEMENTS
// (Rakan Ambulans, stage 4)
//
// Used by /api/partner/manage whenever Supabase is configured. HQ admin and HQ
// finance only:
//   VERIFY_COMPLETION          'Completed Pending Review' -> 'Verified Completed'
//                              and one commission ledger row (accrues only here)
//   RECHECK_PAYMENT            re-reads the booking's payment after the fact and
//                              releases a ledger row that was waiting for the customer
//   CREATE_ADJUSTMENT          refund / charge / dispute / cash reconciliation
//   CREATE_SETTLEMENT_BATCH    bundles a company's settleable ledger rows + open adjustments
//   COMPLETE_SETTLEMENT_BATCH  records the bank reference and marks everything Settled
//   CANCEL_SETTLEMENT_BATCH    undoes a batch that has not been paid yet
//
// Rules:
//   * money comes only from the offer snapshot and the booking's recorded payment;
//     the browser never sends an amount for a ledger row
//   * who collected the money is read from the booking (CHIP / cash module) and from
//     the partner's recorded cash, never typed in by the approver
//   * one ledger row per offer (unique key); a second verify is refused
//   * a ledger row is settleable only after the customer's payment is verified
//   * HQ collected   -> partner share is payable to the partner
//     partner collected cash -> HQ's commission is receivable from the partner
//   * a batch claims rows with guarded updates, so a row is never in two batches
// Lives in api/_lib so it is not its own function (12-function limit).
// =========================================================================

export const PARTNER_FINANCE_OPERATIONS = new Set([
  'VERIFY_COMPLETION', 'RECHECK_PAYMENT', 'CREATE_ADJUSTMENT',
  'CREATE_SETTLEMENT_BATCH', 'COMPLETE_SETTLEMENT_BATCH', 'CANCEL_SETTLEMENT_BATCH'
]);

const FINANCE_ROLES = ['hq_admin', 'hq_finance'];
const ADJUSTMENT_TYPES = ['Cancellation Charge', 'Partial Refund', 'Full Refund', 'Dispute Credit', 'Dispute Debit', 'Cash Reconciliation'];
const MAX_ADJUSTMENT_CENTS = 10_000_000; // RM 100,000: a typo guard, not a business limit

const fail = (res, status, error, code) => res.status(status).json({ success: false, error, code });
const rm = (c) => `RM ${(Number(c || 0) / 100).toFixed(2)}`;
const whole = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : NaN);
const who = (actor) => actor.name || actor.email || 'Sistem';

async function audit(admin, actor, row, action, reason, details = {}) {
  const { error } = await admin.from('partner_audit_logs').insert({
    actor_name: who(actor),
    actor_role: actor.role || 'system',
    company_id: row.company_id || null,
    company_name: row.company_name || null,
    invoice_number: row.invoice_number || null,
    action,
    reason,
    details
  });
  if (error) console.warn('[partner finance audit] insert failed:', error.message);
}

async function noteOnBooking(admin, bookingId, entry) {
  if (!bookingId) return;
  const { data: b } = await admin.from('ambulance_bookings').select('audit_trail').eq('id', bookingId).maybeSingle();
  const trail = Array.isArray(b?.audit_trail) ? b.audit_trail : [];
  await admin.from('ambulance_bookings')
    .update({ audit_trail: [...trail, { ...entry, timestamp: new Date().toISOString() }], updated_at: new Date().toISOString() })
    .eq('id', bookingId);
}

export async function handlePartnerFinance(operation, { res, admin, actor, payload = {} }) {
  if (!actor || !FINANCE_ROLES.includes(actor.role)) {
    return fail(res, 403, 'Hanya Pentadbir HQ atau Kewangan HQ boleh melakukan tindakan ini.', 'FORBIDDEN');
  }
  switch (operation) {
    case 'VERIFY_COMPLETION': return verifyCompletion(res, admin, actor, payload);
    case 'RECHECK_PAYMENT': return recheckPayment(res, admin, actor, payload);
    case 'CREATE_ADJUSTMENT': return createAdjustment(res, admin, actor, payload);
    case 'CREATE_SETTLEMENT_BATCH': return createBatch(res, admin, actor, payload);
    case 'COMPLETE_SETTLEMENT_BATCH': return completeBatch(res, admin, actor, payload);
    case 'CANCEL_SETTLEMENT_BATCH': return cancelBatch(res, admin, actor, payload);
    default: return fail(res, 400, `Operasi "${operation}" tidak sah.`, 'INVALID_OPERATION');
  }
}

/**
 * Works out who collected the customer's money and how much, from records only.
 * HQ-collected: the booking is 'paid' (CHIP or the cash module).
 * Partner-collected: the partner recorded cash at completion covering the invoice.
 */
function paymentPosition(offer, booking) {
  const invoice = offer.customer_invoice_cents;
  const paidCents = booking?.payment_status === 'paid' ? Math.round(Number(booking.paid_amount ?? booking.total_fare ?? 0) * 100) : 0;
  if (paidCents > 0) {
    return { channel: booking.chip_purchase_id ? 'chip_online_hq' : 'cash_collected_hq', collected: paidCents, verified: paidCents >= invoice };
  }
  const partnerCash = offer.cash_collected_by_partner_cents || 0;
  if (partnerCash >= invoice && invoice > 0) return { channel: 'cash_collected_partner', collected: partnerCash, verified: true };
  return { channel: 'uncollected', collected: 0, verified: false };
}

/** Which side owes the other for one ledger row. */
function settlementAmounts(channel, verified, offer) {
  if (!verified) return { payable: 0, receivable: 0, status: 'Pending Customer Payment' };
  if (channel === 'cash_collected_partner') return { payable: 0, receivable: offer.commission_amount_cents, status: 'Unsettled' };
  return { payable: offer.partner_share_cents, receivable: 0, status: 'Unsettled' };
}

// -------------------------------------------------------------------------
// VERIFY_COMPLETION
// -------------------------------------------------------------------------
async function verifyCompletion(res, admin, actor, p) {
  const offerId = String(p.offer_id || p.offerId || '');
  const { data: offer, error } = await admin.from('partner_trip_offers').select('*').eq('id', offerId).maybeSingle();
  if (error) throw error;
  if (!offer) return fail(res, 404, 'Rekod tugasan rakan tidak ditemui.', 'OFFER_NOT_FOUND');
  if (offer.offer_status !== 'Accepted' || offer.trip_status !== 'Completed Pending Review') {
    return fail(res, 409, `Hanya tugasan berstatus "Completed Pending Review" boleh disahkan (status semasa: ${offer.trip_status}).`, 'INVALID_TRANSITION');
  }
  const { data: dupe } = await admin.from('partner_commission_ledger').select('id').eq('offer_id', offer.id).maybeSingle();
  if (dupe) return fail(res, 409, `Komisen bagi invois ${offer.invoice_number} telah direkodkan.`, 'DUPLICATE_LEDGER');

  const { data: booking } = offer.booking_id
    ? await admin.from('ambulance_bookings').select('id, payment_status, paid_amount, total_fare, chip_purchase_id').eq('id', offer.booking_id).maybeSingle()
    : { data: null };
  const pos = paymentPosition(offer, booking);
  const money = settlementAmounts(pos.channel, pos.verified, offer);
  const notes = String(p.verification_notes || p.verificationNotes || '').trim();

  // Claim the offer first; only one request can move it to Verified Completed
  const nowIso = new Date().toISOString();
  const { data: claimed, error: cErr } = await admin.from('partner_trip_offers')
    .update({ trip_status: 'Verified Completed', verified_by_hq_name: who(actor), verified_at: nowIso, updated_at: nowIso })
    .eq('id', offer.id).eq('trip_status', 'Completed Pending Review').select('id');
  if (cErr) throw cErr;
  if (!claimed || !claimed.length) return fail(res, 409, 'Tugasan ini baru sahaja berubah. Sila muat semula.', 'CONFLICT');

  const ledgerRow = {
    offer_id: offer.id,
    invoice_number: offer.invoice_number,
    company_id: offer.company_id,
    company_name: offer.company_name,
    customer_invoice_cents: offer.customer_invoice_cents,
    eligible_base_cents: offer.eligible_commission_base_cents,
    commission_rate_bps: offer.commission_rate_bps,
    commission_amount_cents: offer.commission_amount_cents,
    partner_share_cents: offer.partner_share_cents,
    gateway_fee_cents: 0,
    amount_collected_cents: pos.collected,
    collection_channel: pos.channel,
    customer_payment_verified: pos.verified,
    payable_to_partner_cents: money.payable,
    receivable_from_partner_cents: money.receivable,
    settlement_status: money.status,
    verified_by_name: who(actor),
    verified_at: nowIso
  };
  const { data: ledger, error: lErr } = await admin.from('partner_commission_ledger').insert(ledgerRow).select('id').single();
  if (lErr || !ledger) {
    // put the trip back so HQ can try again
    await admin.from('partner_trip_offers')
      .update({ trip_status: 'Completed Pending Review', verified_by_hq_name: null, verified_at: null, updated_at: new Date().toISOString() })
      .eq('id', offer.id).eq('trip_status', 'Verified Completed');
    if (lErr?.code === '23505') return fail(res, 409, `Komisen bagi invois ${offer.invoice_number} telah direkodkan.`, 'DUPLICATE_LEDGER');
    throw lErr || new Error('ledger insert failed');
  }

  await audit(admin, actor, offer, 'SAHKAN_SELESAI_DAN_REKOD_KOMISEN',
    notes || `Komisen ${rm(offer.commission_amount_cents)} (${(offer.commission_rate_bps || 0) / 100}%) direkodkan. Saluran bayaran: ${pos.channel}.`,
    { ledger_id: ledger.id, channel: pos.channel, collected_cents: pos.collected });
  await noteOnBooking(admin, offer.booking_id, { action: 'PARTNER_TRIP_VERIFIED', actor: who(actor), notes: `Selesai disahkan HQ. Komisen ${rm(offer.commission_amount_cents)}.` });

  const waiting = money.status === 'Pending Customer Payment';
  return res.status(200).json({
    success: true,
    ledger_id: ledger.id,
    message: waiting
      ? `Trip disahkan. Komisen direkodkan tetapi menunggu bayaran pelanggan disahkan (${pos.channel === 'uncollected' ? 'belum ada bayaran' : 'bayaran tidak mencukupi'}).`
      : `Trip disahkan. Komisen ${rm(offer.commission_amount_cents)} direkodkan.`
  });
}

// -------------------------------------------------------------------------
// RECHECK_PAYMENT: a ledger row waiting for the customer's payment
// -------------------------------------------------------------------------
async function recheckPayment(res, admin, actor, p) {
  const ledgerId = String(p.ledger_id || p.ledgerId || '');
  const { data: row, error } = await admin.from('partner_commission_ledger').select('*').eq('id', ledgerId).maybeSingle();
  if (error) throw error;
  if (!row) return fail(res, 404, 'Rekod lejar tidak ditemui.', 'LEDGER_NOT_FOUND');
  if (row.settlement_status !== 'Pending Customer Payment') return fail(res, 409, `Rekod ini berstatus "${row.settlement_status}", tiada bayaran untuk disemak.`, 'INVALID_TRANSITION');

  const { data: offer } = await admin.from('partner_trip_offers').select('*').eq('id', row.offer_id).maybeSingle();
  if (!offer) return fail(res, 404, 'Rekod tugasan rakan tidak ditemui.', 'OFFER_NOT_FOUND');
  const { data: booking } = offer.booking_id
    ? await admin.from('ambulance_bookings').select('id, payment_status, paid_amount, total_fare, chip_purchase_id').eq('id', offer.booking_id).maybeSingle()
    : { data: null };
  const pos = paymentPosition(offer, booking);
  if (!pos.verified) return fail(res, 409, 'Bayaran pelanggan masih belum direkodkan penuh bagi tempahan ini. Rekod bayaran dahulu di Kewangan.', 'PAYMENT_NOT_FOUND');
  const money = settlementAmounts(pos.channel, true, offer);

  const { data, error: uErr } = await admin.from('partner_commission_ledger')
    .update({
      collection_channel: pos.channel,
      amount_collected_cents: pos.collected,
      customer_payment_verified: true,
      payable_to_partner_cents: money.payable,
      receivable_from_partner_cents: money.receivable,
      settlement_status: 'Unsettled',
      updated_at: new Date().toISOString()
    })
    .eq('id', row.id).eq('settlement_status', 'Pending Customer Payment').select('id');
  if (uErr) throw uErr;
  if (!data || !data.length) return fail(res, 409, 'Rekod ini baru sahaja berubah. Sila muat semula.', 'CONFLICT');
  await audit(admin, actor, row, 'SAHKAN_BAYARAN_PELANGGAN', `Bayaran pelanggan ${rm(pos.collected)} disahkan melalui ${pos.channel}.`, { ledger_id: row.id });
  return res.status(200).json({ success: true, message: 'Bayaran pelanggan disahkan. Komisen kini boleh dimasukkan ke dalam penyata penyelesaian.' });
}

// -------------------------------------------------------------------------
// CREATE_ADJUSTMENT
// -------------------------------------------------------------------------
async function createAdjustment(res, admin, actor, p) {
  const reason = String(p.reason || '').trim();
  if (reason.length < 5) return fail(res, 400, 'Sebab pelarasan wajib diisi (minimum 5 aksara) untuk rekod audit.', 'REASON_REQUIRED');
  const type = String(p.adjustment_type || p.adjustmentType || '');
  if (!ADJUSTMENT_TYPES.includes(type)) return fail(res, 400, `Jenis pelarasan "${type}" tidak sah.`, 'INVALID_TYPE');

  const refund = whole(p.customer_refund_cents ?? 0);
  const commission = whole(p.commission_adjustment_cents ?? 0);
  const share = whole(p.partner_share_adjustment_cents ?? 0);
  if ([refund, commission, share].some(Number.isNaN)) return fail(res, 400, 'Jumlah pelarasan tidak sah.', 'INVALID_AMOUNT');
  if (refund < 0) return fail(res, 400, 'Bayaran balik pelanggan tidak boleh negatif.', 'INVALID_AMOUNT');
  if ([refund, commission, share].some((v) => Math.abs(v) > MAX_ADJUSTMENT_CENTS)) return fail(res, 400, 'Jumlah pelarasan terlalu besar. Semak semula angka yang dimasukkan.', 'AMOUNT_TOO_LARGE');
  if (refund === 0 && commission === 0 && share === 0) return fail(res, 400, 'Sekurang-kurangnya satu jumlah pelarasan mesti diisi.', 'INVALID_AMOUNT');

  const { data: comp, error } = await admin.from('partner_companies').select('id, company_name').eq('id', String(p.company_id || p.companyId || '')).maybeSingle();
  if (error) throw error;
  if (!comp) return fail(res, 404, 'Syarikat rakan tidak ditemui.', 'COMPANY_NOT_FOUND');

  const invoice = String(p.invoice_number || p.invoiceNumber || '').trim() || null;
  let ledgerId = null;
  if (invoice) {
    const { data: led } = await admin.from('partner_commission_ledger').select('id, company_id').eq('invoice_number', invoice).maybeSingle();
    if (!led || led.company_id !== comp.id) return fail(res, 409, `Invois ${invoice} tiada dalam lejar komisen syarikat ini. Sahkan trip itu dahulu.`, 'LEDGER_NOT_FOUND');
    ledgerId = led.id;
  }

  const ref = `ADJ-${new Date().toISOString().slice(0, 7).replace('-', '')}-${Math.floor(1000 + Math.random() * 9000)}`;
  const { data: adj, error: aErr } = await admin.from('partner_financial_adjustments').insert({
    adjustment_reference: ref,
    company_id: comp.id,
    company_name: comp.company_name,
    invoice_number: invoice,
    ledger_id: ledgerId,
    adjustment_type: type,
    customer_refund_cents: refund,
    commission_adjustment_cents: commission,
    partner_share_adjustment_cents: share,
    reason,
    status: 'Approved',
    approved_by_name: who(actor)
  }).select('id, adjustment_reference').single();
  if (aErr) {
    if (aErr.code === '23505') return fail(res, 409, 'Rujukan pelarasan bertindih. Sila cuba sekali lagi.', 'REFERENCE_CONFLICT');
    throw aErr;
  }
  await audit(admin, actor, { company_id: comp.id, company_name: comp.company_name, invoice_number: invoice },
    `PELARASAN_KEWANGAN_${type.toUpperCase().replace(/\s+/g, '_')}`,
    `${reason} (Pelarasan bahagian rakan: ${rm(share)})`, { adjustment_id: adj.id, reference: adj.adjustment_reference });
  return res.status(201).json({ success: true, adjustment_reference: adj.adjustment_reference, message: `Pelarasan ${adj.adjustment_reference} direkodkan dan akan dimasukkan ke penyata seterusnya.` });
}

// -------------------------------------------------------------------------
// CREATE_SETTLEMENT_BATCH
// -------------------------------------------------------------------------
async function createBatch(res, admin, actor, p) {
  const { data: comp, error } = await admin.from('partner_companies').select('id, company_name').eq('id', String(p.company_id || p.companyId || '')).maybeSingle();
  if (error) throw error;
  if (!comp) return fail(res, 404, 'Syarikat rakan tidak ditemui.', 'COMPANY_NOT_FOUND');

  const { data: items, error: iErr } = await admin.from('partner_commission_ledger').select('*')
    .eq('company_id', comp.id).eq('settlement_status', 'Unsettled').eq('customer_payment_verified', true);
  if (iErr) throw iErr;
  const { data: adjs, error: jErr } = await admin.from('partner_financial_adjustments').select('*')
    .eq('company_id', comp.id).eq('status', 'Approved');
  if (jErr) throw jErr;
  const ledgerItems = (items || []).filter((l) => !l.settlement_batch_id);
  const adjItems = (adjs || []).filter((a) => !a.settlement_batch_id);
  if (!ledgerItems.length && !adjItems.length) {
    return fail(res, 409, 'Tiada komisen yang telah disahkan bayarannya atau pelarasan terbuka untuk dimasukkan ke dalam penyata.', 'NOTHING_TO_SETTLE');
  }

  const sum = (list, key) => list.reduce((acc, x) => acc + (Number(x[key]) || 0), 0);
  const totalPayable = sum(ledgerItems, 'payable_to_partner_cents');
  const totalReceivable = sum(ledgerItems, 'receivable_from_partner_cents');
  const totalAdjustments = sum(adjItems, 'partner_share_adjustment_cents');
  const today = new Date().toISOString().slice(0, 10);
  const validDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
  const periodStart = validDate(p.period_start) || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const periodEnd = validDate(p.period_end) || today;
  if (periodStart > periodEnd) return fail(res, 400, 'Tarikh mula tempoh mesti sebelum tarikh akhir.', 'INVALID_PERIOD');

  const ref = `STL-${today.slice(0, 7).replace('-', '')}-${Math.floor(1000 + Math.random() * 9000)}`;
  const { data: batch, error: bErr } = await admin.from('partner_settlement_batches').insert({
    batch_reference: ref,
    company_id: comp.id,
    company_name: comp.company_name,
    period_start: periodStart,
    period_end: periodEnd,
    total_trips: ledgerItems.length,
    total_gross_cents: sum(ledgerItems, 'customer_invoice_cents'),
    total_commission_cents: sum(ledgerItems, 'commission_amount_cents') + sum(adjItems, 'commission_adjustment_cents'),
    total_payable_to_partner_cents: totalPayable,
    total_receivable_from_partner_cents: totalReceivable,
    total_adjustments_cents: totalAdjustments,
    net_settlement_cents: totalPayable - totalReceivable + totalAdjustments,
    status: 'Reviewed',
    notes: String(p.notes || '').trim() || null,
    created_by_name: who(actor),
    reviewed_by_name: who(actor)
  }).select('id, batch_reference, net_settlement_cents').single();
  if (bErr) {
    if (bErr.code === '23505') return fail(res, 409, 'Rujukan penyata bertindih. Sila cuba sekali lagi.', 'REFERENCE_CONFLICT');
    throw bErr;
  }

  // Claim the rows; only rows still free are taken. If anything slipped away, undo.
  const nowIso = new Date().toISOString();
  const claimedLedger = [];
  for (const l of ledgerItems) {
    const { data } = await admin.from('partner_commission_ledger')
      .update({ settlement_batch_id: batch.id, settlement_status: 'In Settlement Batch', updated_at: nowIso })
      .eq('id', l.id).eq('settlement_status', 'Unsettled').select('id');
    if (data && data.length) claimedLedger.push(l.id);
  }
  const claimedAdj = [];
  for (const a of adjItems) {
    const { data } = await admin.from('partner_financial_adjustments')
      .update({ settlement_batch_id: batch.id, status: 'Applied' })
      .eq('id', a.id).eq('status', 'Approved').select('id');
    if (data && data.length) claimedAdj.push(a.id);
  }
  if (claimedLedger.length !== ledgerItems.length || claimedAdj.length !== adjItems.length) {
    await releaseBatch(admin, batch.id);
    await admin.from('partner_settlement_batches').update({ status: 'Cancelled', notes: 'Dibatalkan automatik: rekod berubah semasa penyata dijana.', updated_at: nowIso }).eq('id', batch.id);
    return fail(res, 409, 'Sebahagian rekod baru sahaja berubah. Penyata dibatalkan; sila cuba lagi.', 'CONFLICT');
  }

  await audit(admin, actor, { company_id: comp.id, company_name: comp.company_name }, 'JANA_PENYATA_PENYELESAIAN',
    `Penyata ${batch.batch_reference} dijana untuk ${ledgerItems.length} trip dan ${adjItems.length} pelarasan. Nilai bersih: ${rm(batch.net_settlement_cents)}.`, { batch_id: batch.id });
  return res.status(201).json({ success: true, batch_id: batch.id, batch_reference: batch.batch_reference, message: `Penyata ${batch.batch_reference} dijana. Nilai bersih ${rm(batch.net_settlement_cents)}.` });
}

/** Frees every ledger row and adjustment that a batch had claimed. */
async function releaseBatch(admin, batchId) {
  const nowIso = new Date().toISOString();
  await admin.from('partner_commission_ledger')
    .update({ settlement_batch_id: null, settlement_status: 'Unsettled', settled_at: null, updated_at: nowIso })
    .eq('settlement_batch_id', batchId).eq('settlement_status', 'In Settlement Batch');
  await admin.from('partner_financial_adjustments').update({ settlement_batch_id: null, status: 'Approved' }).eq('settlement_batch_id', batchId).eq('status', 'Applied');
}

// -------------------------------------------------------------------------
// COMPLETE_SETTLEMENT_BATCH / CANCEL_SETTLEMENT_BATCH
// -------------------------------------------------------------------------
async function loadBatch(admin, p) {
  const { data, error } = await admin.from('partner_settlement_batches').select('*').eq('id', String(p.batch_id || p.batchId || '')).maybeSingle();
  if (error) throw error;
  return data;
}

async function completeBatch(res, admin, actor, p) {
  const reference = String(p.payment_reference || p.paymentReference || '').trim();
  if (reference.length < 3) return fail(res, 400, 'Sila masukkan nombor rujukan transaksi bank atau resit penyelesaian.', 'REFERENCE_REQUIRED');
  const batch = await loadBatch(admin, p);
  if (!batch) return fail(res, 404, 'Penyata penyelesaian tidak ditemui.', 'BATCH_NOT_FOUND');
  if (batch.status === 'Settled') return fail(res, 409, `Penyata ${batch.batch_reference} telah diselesaikan (rujukan: ${batch.payment_reference}).`, 'ALREADY_SETTLED');
  if (batch.status !== 'Reviewed') return fail(res, 409, `Penyata berstatus "${batch.status}" tidak boleh diselesaikan.`, 'INVALID_TRANSITION');

  const nowIso = new Date().toISOString();
  const { data, error } = await admin.from('partner_settlement_batches')
    .update({ status: 'Settled', payment_reference: reference, settled_by_name: who(actor), settled_at: nowIso, updated_at: nowIso, ...(p.notes ? { notes: String(p.notes).trim() } : {}) })
    .eq('id', batch.id).eq('status', 'Reviewed').select('id');
  if (error) throw error;
  if (!data || !data.length) return fail(res, 409, 'Penyata ini baru sahaja berubah. Sila muat semula.', 'CONFLICT');
  await admin.from('partner_commission_ledger')
    .update({ settlement_status: 'Settled', settled_at: nowIso, updated_at: nowIso })
    .eq('settlement_batch_id', batch.id).eq('settlement_status', 'In Settlement Batch');
  await audit(admin, actor, batch, 'SELESAIKAN_PEMBAYARAN_PENYATA', `Penyata ${batch.batch_reference} selesai. Rujukan bank/resit: ${reference}. Nilai bersih ${rm(batch.net_settlement_cents)}.`, { batch_id: batch.id });
  return res.status(200).json({ success: true, message: `Penyata ${batch.batch_reference} ditandakan selesai.` });
}

async function cancelBatch(res, admin, actor, p) {
  const reason = String(p.reason || '').trim();
  if (reason.length < 5) return fail(res, 400, 'Sila nyatakan sebab membatalkan penyata (minimum 5 aksara).', 'REASON_REQUIRED');
  const batch = await loadBatch(admin, p);
  if (!batch) return fail(res, 404, 'Penyata penyelesaian tidak ditemui.', 'BATCH_NOT_FOUND');
  if (batch.status !== 'Reviewed') return fail(res, 409, `Hanya penyata yang belum dibayar boleh dibatalkan (status: ${batch.status}).`, 'INVALID_TRANSITION');
  const nowIso = new Date().toISOString();
  const { data, error } = await admin.from('partner_settlement_batches')
    .update({ status: 'Cancelled', notes: reason, updated_at: nowIso })
    .eq('id', batch.id).eq('status', 'Reviewed').select('id');
  if (error) throw error;
  if (!data || !data.length) return fail(res, 409, 'Penyata ini baru sahaja berubah. Sila muat semula.', 'CONFLICT');
  await releaseBatch(admin, batch.id);
  await audit(admin, actor, batch, 'BATAL_PENYATA_PENYELESAIAN', `Penyata ${batch.batch_reference} dibatalkan: ${reason}`, { batch_id: batch.id });
  return res.status(200).json({ success: true, message: `Penyata ${batch.batch_reference} dibatalkan. Semua item dikembalikan untuk penyata baharu.` });
}
