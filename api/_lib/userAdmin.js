// Registered-user administration for the HQ portal (Pengguna screen).
//
// Served through POST /api/admin/staff, which has already verified that the
// caller is an active hq_admin. Lives in api/_lib so it is not its own function
// (the project is at Vercel's 12-function limit).
//
// Supabase Auth is the source of truth for accounts, so no extra SQL is needed.
// Staff accounts are read-only here: they are managed in Tetapan, where the
// primary/secondary admin rules apply. Allowing a reset here would let a
// secondary admin take over a primary admin's login.

import crypto from 'crypto';

export const USER_ADMIN_OPERATIONS = [
  'USER_LIST',
  'USER_DETAIL',
  'USER_RESET_PASSWORD',
  'USER_VERIFY_EMAIL',
  'USER_RESEND_VERIFICATION',
  'USER_SUSPEND',
  'USER_RESTORE'
];

const PAGE = 1000; // PostgREST and GoTrue both cap a page at 1000 rows
const MAX_PAGES = 20;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BAN_FOREVER = '876000h';
const AUDIT_ACTIONS = {
  reset: 'AKAUN_KATA_LALUAN_RESET',
  verify: 'AKAUN_EMEL_DISAHKAN',
  resend: 'AKAUN_PENGESAHAN_DIHANTAR',
  suspend: 'AKAUN_DIGANTUNG',
  restore: 'AKAUN_DIAKTIFKAN'
};
const BOOKING_COLUMNS = 'id, invoice_number, patient_user_id, patient_name, hub_name, origin_name, destination_name, trip_type, package_name, total_fare, amount_due, paid_amount, paid_at, payment_status, payment_method, booking_status, assignment_status, trip_status, status, plate_number, is_scheduled, scheduled_time, created_at';

export function generatePassword() {
  const charset = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 14; i++) out += charset[crypto.randomInt(charset.length)];
  return out;
}

const lower = (s) => String(s || '').trim().toLowerCase();
const toCents = (n) => Math.round(Number(n || 0) * 100);

function reply(res, status, body) {
  return res.status(status).json({ success: status < 400, ...body });
}
const fail = (res, status, code, error) => reply(res, status, { code, error });

async function fetchAll(buildQuery) {
  const rows = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await buildQuery().range(page * PAGE, (page + 1) * PAGE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

async function listAuthUsers(supabase) {
  const users = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: PAGE });
    if (error) throw error;
    const batch = data?.users || [];
    users.push(...batch);
    if (batch.length < PAGE) return { users, truncated: false };
  }
  return { users, truncated: true };
}

function providersOf(user) {
  const list = user.app_metadata?.providers || [user.app_metadata?.provider];
  return (list || []).filter(Boolean);
}

function accountTypeOf({ staff, driver, partner }) {
  if (staff) return 'staff';
  if (driver) return 'driver';
  if (partner) return 'partner';
  return 'patient';
}

function publicUser(user, links) {
  const meta = user.user_metadata || {};
  const bannedUntil = user.banned_until ? new Date(user.banned_until) : null;
  return {
    id: user.id,
    email: user.email || '',
    // Self-reported at sign-up: display only, never used for access decisions.
    fullName: String(meta.full_name || meta.name || '').trim(),
    phone: String(meta.phone || user.phone || '').trim(),
    type: accountTypeOf(links),
    providers: providersOf(user),
    emailVerified: Boolean(user.email_confirmed_at),
    emailVerifiedAt: user.email_confirmed_at || null,
    suspended: Boolean(bannedUntil && bannedUntil > new Date()),
    createdAt: user.created_at,
    lastSignInAt: user.last_sign_in_at || null
  };
}

// Any staff row counts, active or not: a deactivated admin is still managed in Tetapan.
async function loadLinks(supabase, userId) {
  const [staff, driver, partner] = await Promise.all([
    supabase.from('staff_roles').select('role, is_active').eq('user_id', userId).limit(1),
    supabase.from('ambulance_drivers').select('account_status').eq('user_id', userId).limit(1),
    supabase.from('partner_memberships').select('role, account_status').eq('user_id', userId).limit(1)
  ]);
  const error = staff.error || driver.error || partner.error;
  if (error) throw error;
  return { staff: staff.data?.[0], driver: driver.data?.[0], partner: partner.data?.[0] };
}

export function summarisePurchases(bookings) {
  let paidCents = 0;
  let outstandingCents = 0;
  for (const b of bookings) {
    const billed = b.amount_due ?? b.total_fare;
    if (b.payment_status === 'paid') paidCents += toCents(b.paid_amount ?? billed);
    // Payment opens only after HQ approves, so earlier requests owe nothing yet.
    else if (b.booking_status === 'approved') outstandingCents += toCents(billed);
  }
  return { count: bookings.length, paidTotal: paidCents / 100, outstandingTotal: outstandingCents / 100 };
}

async function loadPurchases(supabase, user) {
  const email = lower(user.email);
  const [linked, byEmail] = await Promise.all([
    fetchAll(() => supabase.from('ambulance_bookings').select(BOOKING_COLUMNS)
      .eq('patient_user_id', user.id)
      .order('created_at', { ascending: false }).order('id')),
    email
      ? fetchAll(() => supabase.from('ambulance_bookings').select(BOOKING_COLUMNS)
        .is('patient_user_id', null).eq('patient_email', email)
        .order('created_at', { ascending: false }).order('id'))
      : []
  ]);
  const bookings = [
    ...linked.map((b) => ({ ...b, matched_by: 'account' })),
    ...byEmail.map((b) => ({ ...b, matched_by: 'email' }))
  ].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

  const receipts = new Map();
  let receiptsAvailable = true;
  for (let i = 0; i < bookings.length && receiptsAvailable; i += 100) {
    const { data, error } = await supabase.from('cash_payments')
      .select('booking_id, receipt_number')
      .eq('status', 'received')
      .in('booking_id', bookings.slice(i, i + 100).map((b) => b.id));
    if (error) {
      console.error('[admin/users] cash receipts unavailable:', error.message);
      receiptsAvailable = false;
    }
    (data || []).forEach((r) => receipts.set(r.booking_id, r.receipt_number));
  }
  return {
    receiptsAvailable,
    bookings: bookings.map((b) => ({ ...b, receipt_number: receipts.get(b.id) || null }))
  };
}

/** Returns false when the action happened but could not be written to the log. */
async function audit(supabase, actor, action, user, reason) {
  try {
    const { error } = await supabase.from('driver_audit_logs').insert({
      actor_id: actor.id,
      actor_name: actor.name || 'Pentadbir HQ',
      actor_role: actor.role,
      target_email: lower(user.email) || user.id,
      branch_id: null,
      action,
      reason,
      details: { user_id: user.id }
    });
    if (error) throw error;
    return true;
  } catch (err) {
    console.error('[admin/users] audit failed:', err.message);
    return false;
  }
}

async function listUsers(supabase, res) {
  const [{ users, truncated }, staff, drivers, partners, bookings] = await Promise.all([
    listAuthUsers(supabase),
    fetchAll(() => supabase.from('staff_roles').select('user_id').not('user_id', 'is', null).order('id')),
    fetchAll(() => supabase.from('ambulance_drivers').select('user_id').not('user_id', 'is', null).order('id')),
    fetchAll(() => supabase.from('partner_memberships').select('user_id').not('user_id', 'is', null).order('id')),
    fetchAll(() => supabase.from('ambulance_bookings').select('patient_user_id, patient_email').order('id'))
  ]);
  const ids = (rows) => new Set(rows.map((r) => r.user_id));
  const [staffIds, driverIds, partnerIds] = [ids(staff), ids(drivers), ids(partners)];

  const byAccount = new Map();
  const byEmail = new Map();
  for (const b of bookings) {
    const [map, key] = b.patient_user_id ? [byAccount, b.patient_user_id] : [byEmail, b.patient_email];
    if (key) map.set(key, (map.get(key) || 0) + 1);
  }

  return reply(res, 200, {
    truncated,
    users: users.map((u) => ({
      ...publicUser(u, { staff: staffIds.has(u.id), driver: driverIds.has(u.id), partner: partnerIds.has(u.id) }),
      bookingCount: (byAccount.get(u.id) || 0) + (byEmail.get(lower(u.email)) || 0)
    }))
  });
}

async function userDetail(supabase, res, user, links) {
  const [purchases, history] = await Promise.all([
    loadPurchases(supabase, user),
    supabase.from('driver_audit_logs')
      .select('id, action, actor_name, reason, created_at')
      .eq('target_email', lower(user.email) || user.id)
      .in('action', Object.values(AUDIT_ACTIONS))
      .order('created_at', { ascending: false })
      .limit(20)
  ]);
  if (history.error) console.error('[admin/users] account history unavailable:', history.error.message);
  return reply(res, 200, {
    user: {
      ...publicUser(user, links),
      roleStatus: links.driver?.account_status || links.partner?.account_status || null
    },
    ...purchases,
    summary: summarisePurchases(purchases.bookings),
    history: history.data || [],
    historyAvailable: !history.error
  });
}

/**
 * @param {{ operation: string, payload: object, actor: object, supabase: object, res: object }} args
 */
export async function handleUserAdmin({ operation, payload = {}, actor, supabase, res }) {
  if (operation === 'USER_LIST') return listUsers(supabase, res);

  if (!UUID_RE.test(String(payload.id || ''))) return fail(res, 400, 'VALIDATION_FAILED', 'ID pengguna tidak sah.');
  const { data: found, error: findErr } = await supabase.auth.admin.getUserById(payload.id);
  const user = found?.user;
  if (findErr && findErr.status !== 404) throw findErr;
  if (!user) return fail(res, 404, 'NOT_FOUND', 'Akaun pengguna tidak ditemui. Muat semula senarai.');
  const links = await loadLinks(supabase, user.id);

  if (operation === 'USER_DETAIL') return userDetail(supabase, res, user, links);

  if (links.staff || user.id === actor.id) {
    return fail(res, 403, 'STAFF_ACCOUNT', 'Akaun staf HQ diurus di Tetapan > Pengguna & Peranan.');
  }

  const done = async (action, reason, body) => {
    const logged = await audit(supabase, actor, action, user, reason);
    return reply(res, 200, { ...body, logged });
  };
  const update = async (attributes) => {
    const { error } = await supabase.auth.admin.updateUserById(user.id, attributes);
    if (error) throw error;
  };

  if (operation === 'USER_RESET_PASSWORD') {
    if (!providersOf(user).includes('email')) {
      return fail(res, 409, 'NO_PASSWORD_ACCOUNT', 'Akaun ini log masuk dengan Google dan tidak mempunyai kata laluan di sini.');
    }
    const password = generatePassword();
    await update({ password });
    return done(AUDIT_ACTIONS.reset, 'Kata laluan sementara dijana', {
      message: 'Kata laluan sementara telah ditetapkan.',
      temporaryPassword: password
    });
  }

  if (operation === 'USER_VERIFY_EMAIL' || operation === 'USER_RESEND_VERIFICATION') {
    if (user.email_confirmed_at) return fail(res, 409, 'ALREADY_VERIFIED', 'Emel pengguna ini sudah disahkan.');
    if (!user.email) return fail(res, 409, 'NO_EMAIL', 'Akaun ini tidak mempunyai emel.');

    if (operation === 'USER_VERIFY_EMAIL') {
      await update({ email_confirm: true });
      return done(AUDIT_ACTIONS.verify, 'Disahkan secara manual oleh pentadbir', { message: 'Emel pengguna telah disahkan.' });
    }
    const { error } = await supabase.auth.resend({ type: 'signup', email: user.email });
    if (error) {
      console.error('[admin/users] resend failed:', error.message);
      return error.status === 429
        ? fail(res, 429, 'RATE_LIMITED', 'Emel pengesahan baru sahaja dihantar. Tunggu beberapa minit sebelum menghantar lagi.')
        : fail(res, 502, 'EMAIL_FAILED', 'Emel pengesahan tidak dapat dihantar. Semak tetapan emel Supabase atau sahkan secara manual.');
    }
    return done(AUDIT_ACTIONS.resend, 'Emel pengesahan dihantar semula', { message: 'Emel pengesahan telah dihantar semula.' });
  }

  if (operation === 'USER_SUSPEND' || operation === 'USER_RESTORE') {
    const suspended = publicUser(user, links).suspended;
    if (operation === 'USER_RESTORE') {
      if (!suspended) return fail(res, 409, 'NOT_SUSPENDED', 'Akaun ini tidak digantung.');
      await update({ ban_duration: 'none' });
      return done(AUDIT_ACTIONS.restore, 'Akses log masuk dipulihkan', { message: 'Akaun pengguna diaktifkan semula.' });
    }
    if (links.driver || links.partner) {
      return fail(res, 409, 'MANAGED_ELSEWHERE', 'Status pemandu dan rakan ambulans diurus di Krew & Rakan.');
    }
    if (suspended) return fail(res, 409, 'ALREADY_SUSPENDED', 'Akaun ini sudah digantung.');
    const reason = String(payload.reason || '').trim().slice(0, 300);
    if (reason.length < 5) return fail(res, 400, 'VALIDATION_FAILED', 'Nyatakan sebab penggantungan (sekurang-kurangnya 5 aksara).');
    await update({ ban_duration: BAN_FOREVER });
    return done(AUDIT_ACTIONS.suspend, reason, { message: 'Akaun pengguna digantung.' });
  }

  return fail(res, 400, 'INVALID_OPERATION', 'Operasi tidak sah.');
}
