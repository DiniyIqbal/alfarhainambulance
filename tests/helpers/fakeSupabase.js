// In-memory stand-in for the Supabase service-role client. It supports only the
// calls made by api/_lib/userAdmin.js.

export function createFakeSupabase({ users, tables, failTables = [], resendError = null }) {
  const calls = { updates: [], resends: [] };

  function from(name) {
    const filters = [];
    const orders = [];
    let range = null;
    let max = Infinity;
    const run = () => {
      if (failTables.includes(name)) return { data: null, error: new Error(`${name} unavailable`) };
      let rows = (tables[name] || []).filter((row) => filters.every((f) => f(row)));
      for (const { col, asc } of orders.slice().reverse()) {
        rows = rows.slice().sort((a, b) => String(a[col]).localeCompare(String(b[col])) * (asc ? 1 : -1));
      }
      if (range) rows = rows.slice(range[0], range[1] + 1);
      return { data: rows.slice(0, Math.min(max, 1000)).map((r) => ({ ...r })), error: null };
    };
    const query = {
      select: () => query,
      eq: (col, v) => (filters.push((r) => r[col] === v), query),
      is: (col, v) => (filters.push((r) => (r[col] ?? null) === v), query),
      not: (col, _op, v) => (filters.push((r) => (r[col] ?? null) !== v), query),
      in: (col, list) => (filters.push((r) => list.includes(r[col])), query),
      order: (col, o = {}) => (orders.push({ col, asc: o.ascending !== false }), query),
      range: (a, b) => ((range = [a, b]), query),
      limit: (n) => ((max = n), query),
      insert: async (row) => {
        if (failTables.includes(name)) return { error: new Error(`${name} unavailable`) };
        (tables[name] ||= []).push({ id: `row-${tables[name].length + 1}`, created_at: new Date().toISOString(), ...row });
        return { error: null };
      },
      then: (ok, bad) => Promise.resolve().then(run).then(ok, bad)
    };
    return query;
  }

  const auth = {
    resend: async (args) => {
      calls.resends.push(args);
      return { error: resendError };
    },
    admin: {
      listUsers: async ({ page, perPage }) => ({ data: { users: users.slice((page - 1) * perPage, page * perPage) }, error: null }),
      getUserById: async (id) => {
        const user = users.find((u) => u.id === id);
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { status: 404, message: 'User not found' } };
      },
      updateUserById: async (id, attrs) => {
        calls.updates.push({ id, attrs });
        const user = users.find((u) => u.id === id);
        if (attrs.email_confirm) user.email_confirmed_at = new Date().toISOString();
        if (attrs.ban_duration) {
          user.banned_until = attrs.ban_duration === 'none' ? undefined : new Date(Date.now() + 3.15e12).toISOString();
        }
        return { data: { user }, error: null };
      }
    }
  };

  return { from, auth, calls };
}

export function createFakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; }
  };
}

const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const IDS = { patient: uid(1), unverified: uid(2), google: uid(3), driver: uid(4), staff: uid(5), exStaff: uid(6), partner: uid(7), actor: uid(99) };

export function sampleData() {
  const account = (id, email, name, extra = {}) => ({
    id, email,
    user_metadata: { full_name: name, phone: '0100000000' },
    app_metadata: { providers: ['email'] },
    email_confirmed_at: '2026-12-01T00:00:00Z',
    created_at: '2026-12-01T00:00:00Z',
    last_sign_in_at: '2026-12-20T00:00:00Z',
    ...extra
  });
  const booking = (n, extra) => ({
    id: uid(1000 + n), invoice_number: `TEST-${n}`, patient_user_id: IDS.patient, patient_email: 'patient@test.invalid',
    origin_name: 'Lokasi A', destination_name: 'Lokasi B', package_name: 'Pakej Ujian', total_fare: 250, amount_due: null,
    paid_amount: null, payment_status: 'unpaid', payment_method: 'cash', booking_status: 'approved', trip_status: 'not_started',
    created_at: `2026-12-${String(n).padStart(2, '0')}T02:00:00Z`, ...extra
  });
  return {
    users: [
      account(IDS.patient, 'patient@test.invalid', 'Pesakit Ujian'),
      account(IDS.unverified, 'unverified@test.invalid', '<img src=x onerror="window.__xss=1">', { email_confirmed_at: null, last_sign_in_at: null }),
      account(IDS.google, 'google@test.invalid', 'Pengguna Google', { app_metadata: { providers: ['google'] } }),
      account(IDS.driver, 'driver@test.invalid', 'Pemandu Ujian'),
      account(IDS.staff, 'staff@test.invalid', 'Staf Ujian'),
      account(IDS.exStaff, 'exstaff@test.invalid', 'Bekas Staf'),
      account(IDS.partner, 'partner@test.invalid', 'Rakan Ujian')
    ],
    tables: {
      staff_roles: [
        { id: 's1', user_id: IDS.staff, role: 'hq_admin', is_active: true },
        { id: 's2', user_id: IDS.exStaff, role: 'dispatcher', is_active: false }
      ],
      ambulance_drivers: [{ id: 'd1', user_id: IDS.driver, account_status: 'Aktif' }],
      partner_memberships: [{ id: 'p1', user_id: IDS.partner, role: 'partner_admin', account_status: 'Aktif' }],
      ambulance_bookings: [
        booking(1, { payment_status: 'paid', paid_amount: 200.1, amount_due: 200.1 }),
        booking(2, { payment_status: 'paid', payment_method: 'online', total_fare: 100.2 }),
        booking(3, { amount_due: 180 }),
        booking(4, { booking_status: 'pending_approval' }),
        booking(5, { booking_status: 'cancelled' }),
        booking(6, { patient_user_id: null }),
        booking(7, { patient_user_id: IDS.google, patient_email: 'patient@test.invalid' })
      ],
      cash_payments: [{ id: 'c1', booking_id: uid(1001), receipt_number: 'RESIT-1', status: 'received' }],
      driver_audit_logs: []
    }
  };
}
