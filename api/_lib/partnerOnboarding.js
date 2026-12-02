// =========================================================================
// AFAMS - PARTNER ONBOARDING ON THE DATABASE (Rakan Ambulans, stage 1)
//
// Used by /api/partner/manage whenever Supabase is configured. Replaces the
// browser-storage logic in partnerAmbulanceService.js for:
//   CREATE_INVITATION      HQ invites a partner company (creates the company as 'Dijemput')
//   REGENERATE_INVITATION  HQ cancels an active code and issues a new one
//   REVOKE_INVITATION      HQ cancels an active code
//   REVIEW_COMPANY         HQ approves / asks for correction / rejects / suspends / reactivates
//   REDEEM_INVITATION      the invited partner confirms the code (public, code-protected)
//
// Rules carried over from the service, made server-side:
//   * only hq_admin manages partners; the acting user comes from the verified login
//   * codes are random (crypto), shown once, and stored only as a SHA-256 hash
//   * redemption never approves anything: the company goes to 'Menunggu Kelulusan'
//   * redemption does NOT create a login. Partner access is granted only by an
//     administrator linking partner_memberships.user_id by hand (project rule).
//   * every change is written to partner_audit_logs
// This file lives in api/_lib so it is not deployed as its own function
// (the project is at Vercel's 12-function limit).
// =========================================================================

import crypto from 'crypto';

export const PARTNER_ONBOARDING_OPERATIONS = new Set([
  'CREATE_INVITATION',
  'REGENERATE_INVITATION',
  'REVOKE_INVITATION',
  'REVIEW_COMPANY',
  'REDEEM_INVITATION',
  // stage 2: partner vehicles & drivers (registered by HQ on the partner's behalf)
  'REGISTER_VEHICLE',
  'REGISTER_DRIVER',
  'REVIEW_RESOURCE'
]);

const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O/1/I/L
const MAX_FAILED_ATTEMPTS = 5;

/** Company status changes HQ may make, and the states each one may start from. */
const REVIEW_TRANSITIONS = {
  'Luluskan': ['Menunggu Kelulusan', 'Perlu Pembetulan'],
  'Minta Pembetulan': ['Menunggu Kelulusan'],
  'Tolak': ['Menunggu Kelulusan', 'Perlu Pembetulan'],
  'Gantung': ['Aktif'],
  'Aktifkan Semula': ['Digantung']
};
const REASON_REQUIRED = ['Minta Pembetulan', 'Tolak', 'Gantung'];

function randomChars(n) {
  let out = '';
  for (let i = 0; i < n; i++) out += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return out;
}
export function generatePartnerCode() {
  return `RKN-${randomChars(10)}`;
}
export function hashPartnerCode(code) {
  return crypto.createHash('sha256').update(String(code).trim().toUpperCase()).digest('hex');
}
function maskCode(code) {
  return `${String(code).slice(0, 6)}****`;
}

function fail(res, status, error, code) {
  return res.status(status).json({ success: false, error, code });
}

async function audit(admin, actor, { companyId = null, companyName = null, action, reason = '', details = {} }) {
  const { error } = await admin.from('partner_audit_logs').insert({
    actor_name: actor?.name || actor?.email || 'Sistem',
    actor_role: actor?.role || 'system',
    company_id: companyId,
    company_name: companyName,
    action,
    reason,
    details
  });
  if (error) console.warn('[partner audit] insert failed:', error.message);
}

/**
 * @returns {Promise<boolean>} true when the operation was handled (a response was sent)
 */
export async function handlePartnerOnboarding(operation, { req, res, admin, actor, payload = {} }) {
  if (operation === 'REDEEM_INVITATION') return redeemInvitation(res, admin, payload);

  // A company's own admin may register its vehicles and drivers (always its own company;
  // HQ still has to approve each one before it can take a trip)
  if ((operation === 'REGISTER_VEHICLE' || operation === 'REGISTER_DRIVER') && actor?.role === 'partner_admin') {
    if (!actor.companyId) return fail(res, 403, 'Akaun anda belum dipautkan kepada syarikat.', 'FORBIDDEN');
    const own = { ...payload, company_id: actor.companyId };
    return operation === 'REGISTER_VEHICLE' ? registerVehicle(res, admin, actor, own) : registerDriver(res, admin, actor, own);
  }

  // Everything else is HQ-only
  if (!actor || actor.role !== 'hq_admin') {
    return fail(res, 403, 'Hanya Pentadbir HQ boleh mengurus syarikat rakan ambulans.', 'FORBIDDEN');
  }
  if (operation === 'CREATE_INVITATION') return createInvitation(req, res, admin, actor, payload);
  if (operation === 'REGENERATE_INVITATION' || operation === 'REVOKE_INVITATION') {
    return changeInvitation(req, res, admin, actor, operation, payload);
  }
  if (operation === 'REVIEW_COMPANY') return reviewCompany(res, admin, actor, payload);
  if (operation === 'REGISTER_VEHICLE') return registerVehicle(res, admin, actor, payload);
  if (operation === 'REGISTER_DRIVER') return registerDriver(res, admin, actor, payload);
  if (operation === 'REVIEW_RESOURCE') return reviewResource(res, admin, actor, payload);
  return fail(res, 400, `Operasi "${operation}" tidak sah.`, 'INVALID_OPERATION');
}

function activationLink(req, code, email) {
  const origin = (process.env.APP_BASE_URL || (req.headers.host ? `https://${req.headers.host}` : 'https://alfarhainambulance.vercel.app')).replace(/\/+$/, '');
  return `${origin}/?act=${encodeURIComponent(code)}&email=${encodeURIComponent(email)}`;
}

// -------------------------------------------------------------------------
// CREATE_INVITATION
// -------------------------------------------------------------------------
async function createInvitation(req, res, admin, actor, p) {
  const companyName = String(p.company_name || '').trim();
  const ssm = String(p.ssm_registration_no || '').trim().toUpperCase();
  const name = String(p.recipient_name || '').trim();
  const email = String(p.recipient_email || '').trim().toLowerCase();
  const phone = String(p.recipient_phone || '').trim();
  const stateCoverage = String(p.state_coverage || '').trim() || 'Kelantan';
  const bps = Math.round(Number(p.default_commission_bps ?? 500));
  const hours = Math.max(1, Math.min(168, parseInt(p.expires_hours, 10) || 48));

  if (!companyName || !ssm || !name || !phone || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return fail(res, 400, 'Sila lengkapkan nama syarikat, no. SSM, nama penerima, emel yang sah dan nombor telefon.', 'VALIDATION_FAILED');
  }
  if (!Number.isFinite(bps) || bps < 0 || bps > 5000) {
    return fail(res, 400, 'Kadar komisen mestilah antara 0% dan 50%.', 'INVALID_COMMISSION');
  }

  const nowIso = new Date().toISOString();
  const { data: activeInv, error: dupErr } = await admin
    .from('partner_invitations')
    .select('id, masked_code')
    .eq('recipient_email', email)
    .eq('status', 'Dihantar')
    .gt('expires_at', nowIso)
    .limit(1);
  if (dupErr) throw dupErr;
  if (activeInv && activeInv.length) {
    return fail(res, 409, `Masih ada jemputan aktif (${activeInv[0].masked_code}) untuk ${email}. Batalkan atau jana semula kod itu.`, 'DUPLICATE_ACTIVE_INVITATION');
  }

  // Same company already on file? (separate .eq() lookups: no user text inside filter strings)
  const [{ data: byEmail, error: e1 }, { data: bySsm, error: e2 }] = await Promise.all([
    admin.from('partner_companies').select('id, approval_status, company_name').eq('company_email', email).limit(1),
    admin.from('partner_companies').select('id, approval_status, company_name').eq('ssm_registration_no', ssm).limit(1)
  ]);
  if (e1 || e2) throw (e1 || e2);
  const existing = (byEmail && byEmail[0]) || (bySsm && bySsm[0]) || null;

  let companyId;
  if (existing) {
    if (existing.approval_status !== 'Dijemput') {
      return fail(res, 409, `Syarikat ini sudah berdaftar (${existing.company_name}, status: ${existing.approval_status}).`, 'COMPANY_EXISTS');
    }
    companyId = existing.id; // invited before but never redeemed: re-invite the same record
  } else {
    let inserted = null;
    for (let attempt = 0; attempt < 3 && !inserted; attempt++) {
      const { data, error } = await admin
        .from('partner_companies')
        .insert({
          company_code: `RKN-${randomChars(6)}`,
          company_name: companyName,
          ssm_registration_no: ssm,
          company_email: email,
          contact_phone: phone,
          director_name: name,
          state_coverage: stateCoverage,
          default_commission_bps: bps,
          cash_collection_allowed: false,
          approval_status: 'Dijemput'
        })
        .select('id')
        .single();
      if (!error) inserted = data;
      else if (!/company_code/i.test(error.message || '')) {
        if (/duplicate|unique/i.test(error.message || '')) {
          return fail(res, 409, 'Emel atau no. SSM ini sudah digunakan oleh syarikat lain.', 'COMPANY_EXISTS');
        }
        throw error;
      }
    }
    if (!inserted) throw new Error('Tidak dapat menjana kod syarikat yang unik.');
    companyId = inserted.id;
  }

  const plainCode = generatePartnerCode();
  const { data: inv, error: invErr } = await admin
    .from('partner_invitations')
    .insert({
      code_hash: hashPartnerCode(plainCode),
      masked_code: maskCode(plainCode),
      invitation_type: 'partner_admin',
      company_id: companyId,
      company_name: companyName,
      ssm_registration_no: ssm,
      recipient_name: name,
      recipient_email: email,
      recipient_phone: phone,
      state_coverage: stateCoverage,
      default_commission_bps: bps,
      status: 'Dihantar',
      delivery_status: 'Manual',
      internal_notes: String(p.internal_notes || '').trim() || null,
      expires_at: new Date(Date.now() + hours * 3600 * 1000).toISOString(),
      created_by_name: actor.name || actor.email
    })
    .select('id, masked_code, recipient_email, expires_at')
    .single();
  if (invErr) throw invErr;

  await audit(admin, actor, {
    companyId, companyName,
    action: 'CIPTA_JEMPUTAN_RAKAN',
    reason: `Jemputan partner_admin kepada ${email} (${inv.masked_code})`,
    details: { invitation_id: inv.id, expires_hours: hours }
  });

  return res.status(201).json({
    success: true,
    invitation: inv,
    shareableCodeOnce: plainCode, // shown once; only the hash is stored
    activationLink: activationLink(req, plainCode, email)
  });
}

// -------------------------------------------------------------------------
// REGENERATE_INVITATION / REVOKE_INVITATION
// -------------------------------------------------------------------------
async function changeInvitation(req, res, admin, actor, operation, p) {
  const invitationId = String(p.invitation_id || p.invitationId || '');
  if (!invitationId) return fail(res, 400, 'ID jemputan diperlukan.', 'MISSING_INVITATION');

  const { data: inv, error } = await admin
    .from('partner_invitations')
    .select('id, invitation_type, company_id, company_name, ssm_registration_no, recipient_name, recipient_email, recipient_phone, state_coverage, default_commission_bps, status, internal_notes')
    .eq('id', invitationId)
    .maybeSingle();
  if (error) throw error;
  if (!inv) return fail(res, 404, 'Jemputan tidak ditemui.', 'INVITATION_NOT_FOUND');
  if (inv.status !== 'Dihantar') {
    return fail(res, 409, 'Hanya jemputan yang masih aktif (Dihantar) boleh dijana semula atau dibatalkan.', 'INVITATION_NOT_ACTIVE');
  }

  const regenerate = operation === 'REGENERATE_INVITATION';
  const nowIso = new Date().toISOString();
  const { error: revokeErr } = await admin
    .from('partner_invitations')
    .update({
      status: 'Dibatalkan',
      revoked_at: nowIso,
      revoked_reason: regenerate ? 'Digantikan oleh kod baharu' : 'Dibatalkan oleh Pentadbir HQ',
      updated_at: nowIso
    })
    .eq('id', inv.id)
    .eq('status', 'Dihantar');
  if (revokeErr) throw revokeErr;

  if (!regenerate) {
    await audit(admin, actor, { companyId: inv.company_id, companyName: inv.company_name, action: 'BATAL_JEMPUTAN_RAKAN', reason: `Jemputan kepada ${inv.recipient_email} dibatalkan.`, details: { invitation_id: inv.id } });
    return res.status(200).json({ success: true, message: 'Jemputan telah dibatalkan.' });
  }

  const plainCode = generatePartnerCode();
  const { data: fresh, error: insErr } = await admin
    .from('partner_invitations')
    .insert({
      code_hash: hashPartnerCode(plainCode),
      masked_code: maskCode(plainCode),
      invitation_type: inv.invitation_type,
      company_id: inv.company_id,
      company_name: inv.company_name,
      ssm_registration_no: inv.ssm_registration_no,
      recipient_name: inv.recipient_name,
      recipient_email: inv.recipient_email,
      recipient_phone: inv.recipient_phone,
      state_coverage: inv.state_coverage,
      default_commission_bps: inv.default_commission_bps,
      status: 'Dihantar',
      delivery_status: 'Manual',
      internal_notes: inv.internal_notes,
      expires_at: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
      created_by_name: actor.name || actor.email
    })
    .select('id, masked_code, recipient_email, expires_at')
    .single();
  if (insErr) throw insErr;

  await audit(admin, actor, { companyId: inv.company_id, companyName: inv.company_name, action: 'JANA_SEMULA_JEMPUTAN_RAKAN', reason: `Kod baharu untuk ${inv.recipient_email}; kod lama dibatalkan.`, details: { old_invitation_id: inv.id, invitation_id: fresh.id } });

  return res.status(201).json({
    success: true,
    message: 'Kod jemputan baharu berjaya dijana.',
    invitation: fresh,
    shareableCodeOnce: plainCode,
    activationLink: activationLink(req, plainCode, inv.recipient_email)
  });
}

// -------------------------------------------------------------------------
// REVIEW_COMPANY
// -------------------------------------------------------------------------
async function reviewCompany(res, admin, actor, p) {
  const companyId = String(p.companyId || p.company_id || '');
  const action = String(p.action || '');
  const reason = String(p.reason || '').trim();
  if (!companyId || !REVIEW_TRANSITIONS[action]) {
    return fail(res, 400, `Tindakan "${action}" tidak dikenali.`, 'INVALID_ACTION');
  }
  if (REASON_REQUIRED.includes(action) && reason.length < 5) {
    return fail(res, 400, `Sila nyatakan sebab rasmi (minimum 5 aksara) bagi tindakan "${action}".`, 'REASON_REQUIRED');
  }

  const { data: comp, error } = await admin
    .from('partner_companies')
    .select('id, company_name, company_email, approval_status, default_commission_bps')
    .eq('id', companyId)
    .maybeSingle();
  if (error) throw error;
  if (!comp) return fail(res, 404, 'Syarikat rakan ambulans tidak ditemui.', 'COMPANY_NOT_FOUND');

  if (actor.email && comp.company_email && actor.email.toLowerCase() === comp.company_email.toLowerCase()) {
    return fail(res, 403, 'Pentadbir tidak dibenarkan meluluskan akaun syarikat sendiri.', 'SELF_APPROVAL_BLOCKED');
  }
  if (!REVIEW_TRANSITIONS[action].includes(comp.approval_status)) {
    return fail(res, 409, `Tindakan "${action}" tidak boleh dibuat semasa status syarikat ialah "${comp.approval_status}".`, 'INVALID_TRANSITION');
  }

  const nowIso = new Date().toISOString();
  const update = { updated_at: nowIso };
  let membershipStatus = null;
  let membershipRoles = null;

  if (action === 'Luluskan' || action === 'Aktifkan Semula') {
    update.approval_status = 'Aktif';
    update.approved_by = actor.id || null;
    update.approved_by_name = actor.name || actor.email;
    update.approved_at = nowIso;
    update.correction_notes = null;
    update.rejection_reason = null;
    update.suspension_reason = null;
    update.suspended_at = null;
    if (p.commissionBps !== undefined && p.commissionBps !== null && p.commissionBps !== '') {
      const bps = Math.round(Number(p.commissionBps));
      if (!Number.isFinite(bps) || bps < 0 || bps > 5000) return fail(res, 400, 'Kadar komisen mestilah antara 0% dan 50%.', 'INVALID_COMMISSION');
      update.default_commission_bps = bps;
    }
    if (p.cashCollectionAllowed !== undefined) update.cash_collection_allowed = Boolean(p.cashCollectionAllowed);
    membershipStatus = 'Aktif';
    membershipRoles = ['partner_admin'];
  } else if (action === 'Minta Pembetulan') {
    update.approval_status = 'Perlu Pembetulan';
    update.correction_notes = reason;
  } else if (action === 'Tolak') {
    update.approval_status = 'Ditolak';
    update.rejection_reason = reason;
    membershipStatus = 'Ditolak';
  } else if (action === 'Gantung') {
    update.approval_status = 'Digantung';
    update.suspension_reason = reason;
    update.suspended_at = nowIso;
    membershipStatus = 'Digantung';
  }

  const { data: updated, error: upErr } = await admin
    .from('partner_companies')
    .update(update)
    .eq('id', comp.id)
    .eq('approval_status', comp.approval_status) // nobody changed it in between
    .select('id, company_name, approval_status, default_commission_bps, cash_collection_allowed, approved_by_name, approved_at')
    .maybeSingle();
  if (upErr) throw upErr;
  if (!updated) return fail(res, 409, 'Status syarikat telah berubah. Sila muat semula dan cuba lagi.', 'CONFLICT');

  if (membershipStatus) {
    let q = admin.from('partner_memberships').update({ account_status: membershipStatus, updated_at: nowIso }).eq('company_id', comp.id);
    if (membershipRoles) q = q.in('role', membershipRoles);
    const { error: memErr } = await q;
    if (memErr) console.warn('[partner review] membership update failed:', memErr.message);
  }

  await audit(admin, actor, {
    companyId: comp.id,
    companyName: comp.company_name,
    action: `SEMAKAN_SYARIKAT_${action.toUpperCase().replace(/\s+/g, '_')}`,
    reason: reason || 'Diluluskan oleh Pentadbir HQ',
    details: { previous_status: comp.approval_status, new_status: update.approval_status }
  });

  return res.status(200).json({ success: true, company: updated, message: `Status syarikat kini "${updated.approval_status}".` });
}

// -------------------------------------------------------------------------
// REDEEM_INVITATION (public; protected by the one-time code + matching email)
// -------------------------------------------------------------------------
async function redeemInvitation(res, admin, p) {
  const code = String(p.plainCode || '').trim().toUpperCase();
  const email = String(p.email || '').trim().toLowerCase();
  const phone = String(p.phone || '').trim();
  if (!code || !email) return fail(res, 400, 'Sila masukkan Kod Jemputan dan emel yang didaftarkan.', 'MISSING_FIELDS');

  const { data: inv, error } = await admin
    .from('partner_invitations')
    .select('id, invitation_type, company_id, company_name, recipient_name, recipient_email, recipient_phone, status, expires_at, failed_attempts')
    .eq('code_hash', hashPartnerCode(code))
    .maybeSingle();
  if (error) throw error;
  if (!inv) return fail(res, 404, 'Kod jemputan tidak sah atau tidak wujud.', 'INVALID_CODE');

  if ((inv.failed_attempts || 0) >= MAX_FAILED_ATTEMPTS) {
    return fail(res, 410, 'Jemputan ini telah dikunci kerana terlalu banyak percubaan gagal. Sila hubungi HQ.', 'INVITATION_LOCKED');
  }
  if (inv.status === 'Diterima') return fail(res, 410, 'Kod jemputan ini telah pun digunakan.', 'INVITATION_ALREADY_USED');
  if (inv.status === 'Dibatalkan') return fail(res, 410, 'Jemputan ini telah dibatalkan oleh HQ.', 'INVITATION_REVOKED');

  const nowIso = new Date().toISOString();
  if (inv.status === 'Tamat Tempoh' || new Date(inv.expires_at) <= new Date()) {
    if (inv.status !== 'Tamat Tempoh') {
      await admin.from('partner_invitations').update({ status: 'Tamat Tempoh', updated_at: nowIso }).eq('id', inv.id).eq('status', 'Dihantar');
    }
    return fail(res, 410, 'Kod jemputan ini telah tamat tempoh. Sila minta kod baharu daripada HQ.', 'INVITATION_EXPIRED');
  }

  if (String(inv.recipient_email).toLowerCase() !== email) {
    const attempts = (inv.failed_attempts || 0) + 1;
    const lock = attempts >= MAX_FAILED_ATTEMPTS;
    await admin.from('partner_invitations').update({
      failed_attempts: attempts,
      ...(lock ? { status: 'Dibatalkan', revoked_at: nowIso, revoked_reason: 'Dikunci: terlalu banyak percubaan gagal' } : {}),
      updated_at: nowIso
    }).eq('id', inv.id);
    return fail(res, 403, 'Emel yang dimasukkan tidak sepadan dengan emel jemputan rasmi.', 'EMAIL_MISMATCH');
  }

  // Consume exactly once
  const { data: consumed, error: consumeErr } = await admin
    .from('partner_invitations')
    .update({ status: 'Diterima', consumed_at: nowIso, updated_at: nowIso })
    .eq('id', inv.id)
    .eq('status', 'Dihantar')
    .select('id');
  if (consumeErr) throw consumeErr;
  if (!consumed || !consumed.length) return fail(res, 409, 'Kod jemputan ini baru sahaja digunakan.', 'INVITATION_ALREADY_USED');

  if (inv.invitation_type === 'partner_admin' && inv.company_id) {
    const { error: compErr } = await admin
      .from('partner_companies')
      .update({ approval_status: 'Menunggu Kelulusan', updated_at: nowIso })
      .eq('id', inv.company_id)
      .in('approval_status', ['Dijemput', 'Profil Belum Lengkap']);
    if (compErr) throw compErr;
  }

  // Membership row (email is unique). No login is created and user_id stays empty:
  // an administrator links the account by hand after approval.
  const { data: mem, error: memFindErr } = await admin
    .from('partner_memberships')
    .select('id, company_id')
    .eq('email', email)
    .maybeSingle();
  if (memFindErr) throw memFindErr;
  if (mem && mem.company_id !== inv.company_id) {
    return fail(res, 409, 'Emel ini sudah berdaftar dengan syarikat rakan lain. Sila hubungi HQ.', 'MEMBERSHIP_CONFLICT');
  }
  const memberFields = {
    company_id: inv.company_id,
    email,
    full_name: inv.recipient_name,
    phone: phone || inv.recipient_phone,
    role: inv.invitation_type,
    account_status: 'Menunggu Kelulusan',
    updated_at: nowIso
  };
  const memWrite = mem
    ? await admin.from('partner_memberships').update(memberFields).eq('id', mem.id)
    : await admin.from('partner_memberships').insert(memberFields);
  if (memWrite.error) throw memWrite.error;

  await audit(admin, { name: inv.recipient_name, role: inv.invitation_type }, {
    companyId: inv.company_id,
    companyName: inv.company_name,
    action: 'TEBUS_JEMPUTAN_RAKAN',
    reason: 'Jemputan disahkan; syarikat kini Menunggu Kelulusan HQ.',
    details: { invitation_id: inv.id }
  });

  return res.status(200).json({
    success: true,
    company_name: inv.company_name,
    account_status: 'Menunggu Kelulusan',
    message: `Jemputan disahkan untuk ${inv.company_name}. Profil syarikat kini Menunggu Kelulusan HQ. HQ akan menghubungi anda untuk akaun log masuk selepas kelulusan.`
  });
}

// =========================================================================
// STAGE 2: PARTNER VEHICLES & DRIVERS
// HQ registers them on the partner's behalf (partners have no self-service
// login yet), then reviews them. Only an approved ('Aktif') vehicle or driver
// of an approved company may be given trips (stage 3).
// =========================================================================
const RESOURCE_TRANSITIONS = REVIEW_TRANSITIONS; // same status machine as companies
const REGISTRABLE_COMPANY_STATUSES = ['Menunggu Kelulusan', 'Perlu Pembetulan', 'Aktif'];
const PLATE_RE = /^[A-Z]{1,3} ?\d{1,4}( ?[A-Z]{1,2})?$/;
const IC_RE = /^\d{6}-?\d{2}-?\d{4}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const normPlate = (v) => String(v || '').toUpperCase().replace(/\s+/g, ' ').trim();
const normIc = (v) => {
  const digits = String(v || '').replace(/\D/g, '');
  return digits.length === 12 ? `${digits.slice(0, 6)}-${digits.slice(6, 8)}-${digits.slice(8)}` : String(v || '').trim();
};
const cleanDate = (v) => (v && DATE_RE.test(String(v)) ? String(v) : null);
// A document is valid through the whole of its expiry day.
const notExpired = (d) => Boolean(d) && new Date(`${d}T23:59:59Z`) >= new Date();

async function loadCompany(admin, companyId) {
  if (!companyId) return null;
  const { data, error } = await admin
    .from('partner_companies')
    .select('id, company_name, approval_status')
    .eq('id', companyId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// -------------------------------------------------------------------------
// REGISTER_VEHICLE
// -------------------------------------------------------------------------
async function registerVehicle(res, admin, actor, p) {
  const company = await loadCompany(admin, String(p.company_id || ''));
  if (!company) return fail(res, 404, 'Syarikat rakan tidak ditemui.', 'COMPANY_NOT_FOUND');
  if (!REGISTRABLE_COMPANY_STATUSES.includes(company.approval_status)) {
    return fail(res, 409, `Kenderaan tidak boleh didaftarkan bagi syarikat berstatus "${company.approval_status}".`, 'COMPANY_NOT_ELIGIBLE');
  }

  const plate = normPlate(p.plate_number);
  if (!PLATE_RE.test(plate)) return fail(res, 400, 'No. plat tidak sah (contoh: DDU 8892).', 'INVALID_PLATE');
  const insurance = cleanDate(p.insurance_expiry);
  const roadtax = cleanDate(p.roadtax_expiry);
  if ((p.insurance_expiry && !insurance) || (p.roadtax_expiry && !roadtax)) {
    return fail(res, 400, 'Tarikh tamat insurans / cukai jalan tidak sah.', 'INVALID_DATE');
  }

  // A partner may not register one of Al-Farhain's own ambulances
  const { data: own, error: ownErr } = await admin.from('ambulance_fleet').select('plate_number').eq('plate_number', plate).limit(1);
  if (ownErr) throw ownErr;
  if (own && own.length) return fail(res, 409, `No. plat ${plate} ialah ambulans Al-Farhain sendiri.`, 'PLATE_IS_INTERNAL');

  const { data: vehicle, error } = await admin
    .from('partner_vehicles')
    .insert({
      company_id: company.id,
      plate_number: plate,
      vehicle_type: String(p.vehicle_type || '').trim() || 'Type B - Basic Life Support (BLS)',
      model: String(p.model || '').trim() || 'Toyota Hiace High Roof',
      equipment_list: String(p.equipment_list || '').trim() || null,
      insurance_expiry: insurance,
      roadtax_expiry: roadtax,
      approval_status: 'Menunggu Kelulusan',
      availability_status: 'Tersedia'
    })
    .select('id, plate_number, approval_status')
    .single();
  if (error) {
    if (/duplicate|unique/i.test(error.message || '')) return fail(res, 409, `No. plat ${plate} sudah didaftarkan.`, 'PLATE_EXISTS');
    throw error;
  }

  await audit(admin, actor, { companyId: company.id, companyName: company.company_name, action: 'DAFTAR_KENDERAAN_RAKAN', reason: `Kenderaan ${plate} didaftarkan oleh ${actor.role === 'hq_admin' ? 'HQ' : 'rakan'}.`, details: { vehicle_id: vehicle.id } });
  return res.status(201).json({ success: true, vehicle, message: `Kenderaan ${plate} didaftarkan dan menunggu semakan.` });
}

// -------------------------------------------------------------------------
// REGISTER_DRIVER (also creates the partner_driver membership row; its login
// is linked by hand later, like every other account)
// -------------------------------------------------------------------------
async function registerDriver(res, admin, actor, p) {
  const company = await loadCompany(admin, String(p.company_id || ''));
  if (!company) return fail(res, 404, 'Syarikat rakan tidak ditemui.', 'COMPANY_NOT_FOUND');
  if (!REGISTRABLE_COMPANY_STATUSES.includes(company.approval_status)) {
    return fail(res, 409, `Pemandu tidak boleh didaftarkan bagi syarikat berstatus "${company.approval_status}".`, 'COMPANY_NOT_ELIGIBLE');
  }

  const fullName = String(p.full_name || '').trim();
  const email = String(p.email || '').trim().toLowerCase();
  const phone = String(p.phone || '').trim();
  const ic = normIc(p.ic_number);
  const licenseNo = String(p.license_no || '').trim().toUpperCase();
  const licenseExpiry = cleanDate(p.license_expiry);
  if (!fullName || !phone || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return fail(res, 400, 'Sila lengkapkan nama penuh, emel yang sah dan nombor telefon pemandu.', 'VALIDATION_FAILED');
  }
  if (p.ic_number && !IC_RE.test(ic)) return fail(res, 400, 'No. kad pengenalan tidak sah (12 digit).', 'INVALID_IC');
  if (p.license_expiry && !licenseExpiry) return fail(res, 400, 'Tarikh tamat lesen tidak sah.', 'INVALID_DATE');

  const [{ data: memHit, error: e1 }, { data: drvHit, error: e2 }, { data: ownHit, error: e3 }] = await Promise.all([
    admin.from('partner_memberships').select('id').eq('email', email).limit(1),
    admin.from('partner_drivers').select('id').eq('email', email).limit(1),
    admin.from('ambulance_drivers').select('id').eq('email', email).limit(1)
  ]);
  if (e1 || e2 || e3) throw (e1 || e2 || e3);
  if ((memHit && memHit.length) || (drvHit && drvHit.length) || (ownHit && ownHit.length)) {
    return fail(res, 409, `Emel ${email} sudah digunakan oleh akaun lain.`, 'EMAIL_IN_USE');
  }

  const nowIso = new Date().toISOString();
  const { data: mem, error: memErr } = await admin
    .from('partner_memberships')
    .insert({ company_id: company.id, email, full_name: fullName, phone, role: 'partner_driver', account_status: 'Menunggu Kelulusan', updated_at: nowIso })
    .select('id')
    .single();
  if (memErr) {
    if (/duplicate|unique/i.test(memErr.message || '')) return fail(res, 409, `Emel ${email} sudah digunakan oleh akaun lain.`, 'EMAIL_IN_USE');
    throw memErr;
  }

  const { data: driver, error: drvErr } = await admin
    .from('partner_drivers')
    .insert({
      company_id: company.id,
      membership_id: mem.id,
      full_name: fullName,
      email,
      phone,
      ic_number: p.ic_number ? ic : null,
      license_no: licenseNo || null,
      license_expiry: licenseExpiry,
      clinical_qualification: String(p.clinical_qualification || '').trim() || 'Pemandu Perubatan Terlatih / EMT',
      approval_status: 'Menunggu Kelulusan',
      availability_status: 'Tersedia'
    })
    .select('id, full_name, approval_status')
    .single();
  if (drvErr) {
    await admin.from('partner_memberships').delete().eq('id', mem.id); // keep the two tables in step
    if (/duplicate|unique/i.test(drvErr.message || '')) return fail(res, 409, `Emel ${email} sudah digunakan oleh akaun lain.`, 'EMAIL_IN_USE');
    throw drvErr;
  }

  await audit(admin, actor, { companyId: company.id, companyName: company.company_name, action: 'DAFTAR_PEMANDU_RAKAN', reason: `Pemandu ${fullName} didaftarkan oleh ${actor.role === 'hq_admin' ? 'HQ' : 'rakan'}.`, details: { driver_id: driver.id, membership_id: mem.id } });
  return res.status(201).json({ success: true, driver, message: `Pemandu ${fullName} didaftarkan dan menunggu semakan.` });
}

// -------------------------------------------------------------------------
// REVIEW_RESOURCE (vehicle | driver)
// -------------------------------------------------------------------------
async function reviewResource(res, admin, actor, p) {
  const type = p.resourceType === 'vehicle' ? 'vehicle' : p.resourceType === 'driver' ? 'driver' : null;
  const id = String(p.resourceId || '');
  const action = String(p.action || '');
  const reason = String(p.reason || '').trim();
  if (!type || !id || !RESOURCE_TRANSITIONS[action]) return fail(res, 400, `Tindakan "${action}" tidak dikenali.`, 'INVALID_ACTION');
  if (REASON_REQUIRED.includes(action) && reason.length < 5) {
    return fail(res, 400, `Sila nyatakan sebab rasmi (minimum 5 aksara) bagi tindakan "${action}".`, 'REASON_REQUIRED');
  }

  const table = type === 'vehicle' ? 'partner_vehicles' : 'partner_drivers';
  const columns = type === 'vehicle'
    ? 'id, company_id, plate_number, approval_status, insurance_expiry, roadtax_expiry'
    : 'id, company_id, membership_id, full_name, approval_status, ic_number, license_no, license_expiry';
  const { data: row, error } = await admin.from(table).select(columns).eq('id', id).maybeSingle();
  if (error) throw error;
  if (!row) return fail(res, 404, type === 'vehicle' ? 'Kenderaan rakan tidak ditemui.' : 'Pemandu rakan tidak ditemui.', 'RESOURCE_NOT_FOUND');
  if (!RESOURCE_TRANSITIONS[action].includes(row.approval_status)) {
    return fail(res, 409, `Tindakan "${action}" tidak boleh dibuat semasa status ialah "${row.approval_status}".`, 'INVALID_TRANSITION');
  }

  const company = await loadCompany(admin, row.company_id);
  const label = type === 'vehicle' ? row.plate_number : row.full_name;
  const activating = action === 'Luluskan' || action === 'Aktifkan Semula';
  if (activating) {
    if (!company || company.approval_status !== 'Aktif') {
      return fail(res, 409, 'Syarikat rakan mesti diluluskan (Aktif) dahulu.', 'COMPANY_NOT_ACTIVE');
    }
    if (type === 'vehicle' && !(notExpired(row.insurance_expiry) && notExpired(row.roadtax_expiry))) {
      return fail(res, 409, 'Insurans dan cukai jalan mesti diisi dan masih sah sebelum kenderaan diluluskan.', 'DOCUMENTS_INVALID');
    }
    if (type === 'driver' && !(row.ic_number && row.license_no && notExpired(row.license_expiry))) {
      return fail(res, 409, 'No. kad pengenalan, no. lesen dan tarikh tamat lesen yang masih sah diperlukan sebelum pemandu diluluskan.', 'DOCUMENTS_INVALID');
    }
  }

  const nowIso = new Date().toISOString();
  const newStatus = { 'Luluskan': 'Aktif', 'Aktifkan Semula': 'Aktif', 'Minta Pembetulan': 'Perlu Pembetulan', 'Tolak': 'Ditolak', 'Gantung': 'Digantung' }[action];
  const update = { approval_status: newStatus, updated_at: nowIso };
  if (activating) {
    update.approved_by_name = actor.name || actor.email;
    update.approved_at = nowIso;
    update.rejection_reason = null;
  } else {
    update.rejection_reason = reason; // one column records the latest reason for correction / rejection / suspension
  }

  const { data: updated, error: upErr } = await admin
    .from(table)
    .update(update)
    .eq('id', row.id)
    .eq('approval_status', row.approval_status)
    .select('id, approval_status')
    .maybeSingle();
  if (upErr) throw upErr;
  if (!updated) return fail(res, 409, 'Status telah berubah. Sila muat semula dan cuba lagi.', 'CONFLICT');

  if (type === 'driver' && row.membership_id) {
    const { error: memErr } = await admin.from('partner_memberships').update({ account_status: newStatus, updated_at: nowIso }).eq('id', row.membership_id);
    if (memErr) console.warn('[partner review] driver membership update failed:', memErr.message);
  }

  await audit(admin, actor, {
    companyId: row.company_id,
    companyName: company ? company.company_name : null,
    action: `SEMAKAN_${type === 'vehicle' ? 'KENDERAAN' : 'PEMANDU'}_${action.toUpperCase().replace(/\s+/g, '_')}`,
    reason: reason || `${label} diluluskan oleh Pentadbir HQ`,
    details: { resource_type: type, resource_id: row.id, previous_status: row.approval_status, new_status: newStatus }
  });

  return res.status(200).json({ success: true, resource: updated, message: `${label}: status kini "${newStatus}".` });
}
