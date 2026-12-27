// Registered-user administration (api/_lib/userAdmin.js) against an in-memory client.

import assert from 'assert';
import { handleUserAdmin, summarisePurchases } from '../api/_lib/userAdmin.js';
import staffHandler from '../api/admin/staff.js';
import { createFakeSupabase, createFakeRes, sampleData, IDS } from './helpers/fakeSupabase.js';

const actor = { id: IDS.actor, name: 'Admin Ujian', role: 'hq_admin' };

function setup(options = {}) {
  const data = sampleData();
  const supabase = createFakeSupabase({ ...data, ...options });
  const call = async (operation, payload, as = actor) => {
    const res = createFakeRes();
    await handleUserAdmin({ operation, payload, actor: as, supabase, res });
    return { status: res.statusCode, ...res.body };
  };
  return { data, supabase, call };
}

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}:`, err.message);
    process.exitCode = 1;
  }
}

const quietErrors = async (fn) => {
  const original = console.error;
  console.error = () => {};
  try { return await fn(); } finally { console.error = original; }
};

await test('list returns every account with its type, state and booking count', async () => {
  const { call } = setup();
  const r = await call('USER_LIST');
  const byId = Object.fromEntries(r.users.map((u) => [u.id, u]));
  assert.equal(r.users.length, 7);
  assert.deepEqual(
    [IDS.patient, IDS.driver, IDS.staff, IDS.exStaff, IDS.partner].map((id) => byId[id].type),
    ['patient', 'driver', 'staff', 'staff', 'partner']
  );
  assert.equal(byId[IDS.patient].bookingCount, 6);
  assert.equal(byId[IDS.google].bookingCount, 1);
  assert.equal(byId[IDS.unverified].emailVerified, false);
});

await test('list reads past the 1000-row page limit', async () => {
  const { data, call } = setup();
  for (let i = 0; i < 1500; i++) {
    data.tables.ambulance_bookings.push({ id: `z${i}`, patient_user_id: IDS.driver });
    data.users.push({ id: `extra-${i}`, email: `u${i}@test.invalid`, created_at: '2026-01-01T00:00:00Z' });
  }
  const r = await call('USER_LIST');
  assert.equal(r.users.length, 1507);
  assert.equal(r.users.find((u) => u.id === IDS.driver).bookingCount, 1500);
  assert.equal(r.truncated, false);
});

await test('detail totals, receipts and email matches', async () => {
  const { call } = setup();
  const r = await call('USER_DETAIL', { id: IDS.patient });
  assert.deepEqual(r.summary, { count: 6, paidTotal: 300.3, outstandingTotal: 430 });
  assert.deepEqual(r.bookings.map((b) => b.invoice_number), ['TEST-6', 'TEST-5', 'TEST-4', 'TEST-3', 'TEST-2', 'TEST-1']);
  assert.equal(r.bookings[0].matched_by, 'email');
  assert.equal(r.bookings[5].receipt_number, 'RESIT-1');
});

await test('missing cash and log tables degrade instead of failing', async () => {
  const { call } = setup({ failTables: ['cash_payments', 'driver_audit_logs'] });
  const r = await quietErrors(() => call('USER_DETAIL', { id: IDS.patient }));
  assert.equal(r.status, 200);
  assert.equal(r.receiptsAvailable, false);
  assert.equal(r.historyAvailable, false);
});

await test('password reset returns a new password once and never logs it', async () => {
  const { call, supabase, data } = setup();
  const r = await call('USER_RESET_PASSWORD', { id: IDS.patient });
  assert.equal(r.temporaryPassword.length, 14);
  assert.deepEqual(supabase.calls.updates, [{ id: IDS.patient, attrs: { password: r.temporaryPassword } }]);
  assert.equal(data.tables.driver_audit_logs[0].action, 'AKAUN_KATA_LALUAN_RESET');
  assert.ok(!JSON.stringify(data.tables.driver_audit_logs).includes(r.temporaryPassword));
});

await test('Google-only accounts have no password to reset', async () => {
  const { call, supabase } = setup();
  assert.equal((await call('USER_RESET_PASSWORD', { id: IDS.google })).code, 'NO_PASSWORD_ACCOUNT');
  assert.equal(supabase.calls.updates.length, 0);
});

await test('staff, former staff and the caller cannot be changed here', async () => {
  const { call, supabase } = setup();
  for (const op of ['USER_RESET_PASSWORD', 'USER_VERIFY_EMAIL', 'USER_RESEND_VERIFICATION', 'USER_SUSPEND', 'USER_RESTORE']) {
    for (const id of [IDS.staff, IDS.exStaff]) {
      assert.equal((await call(op, { id, reason: 'sebab ujian' })).code, 'STAFF_ACCOUNT', op);
    }
  }
  assert.equal((await call('USER_SUSPEND', { id: IDS.patient, reason: 'sebab ujian' }, { ...actor, id: IDS.patient })).code, 'STAFF_ACCOUNT');
  assert.equal(supabase.calls.updates.length + supabase.calls.resends.length, 0);
});

await test('actions stop when the staff lookup fails', async () => {
  const { call, supabase } = setup({ failTables: ['staff_roles'] });
  await assert.rejects(() => call('USER_RESET_PASSWORD', { id: IDS.staff }));
  assert.equal(supabase.calls.updates.length, 0);
});

await test('suspend needs a reason, then restore lifts it', async () => {
  const { call, data } = setup();
  assert.equal((await call('USER_SUSPEND', { id: IDS.patient, reason: ' x ' })).status, 400);
  assert.equal((await call('USER_RESTORE', { id: IDS.patient })).code, 'NOT_SUSPENDED');
  assert.equal((await call('USER_SUSPEND', { id: IDS.patient, reason: 'Tempahan palsu' })).status, 200);
  assert.equal((await call('USER_SUSPEND', { id: IDS.patient, reason: 'Tempahan palsu' })).code, 'ALREADY_SUSPENDED');
  const detail = await call('USER_DETAIL', { id: IDS.patient });
  assert.equal(detail.user.suspended, true);
  assert.equal(detail.history[0].reason, 'Tempahan palsu');
  assert.equal((await call('USER_RESTORE', { id: IDS.patient })).status, 200);
  assert.equal((await call('USER_DETAIL', { id: IDS.patient })).user.suspended, false);
  assert.equal(data.tables.driver_audit_logs.length, 2);
});

await test('driver and partner suspension stays in Krew & Rakan', async () => {
  const { call } = setup();
  for (const id of [IDS.driver, IDS.partner]) {
    assert.equal((await call('USER_SUSPEND', { id, reason: 'sebab ujian' })).code, 'MANAGED_ELSEWHERE');
  }
  assert.equal((await call('USER_RESET_PASSWORD', { id: IDS.driver })).status, 200);
});

await test('email verification: resend, manual, and already verified', async () => {
  const { call, supabase } = setup();
  assert.equal((await call('USER_RESEND_VERIFICATION', { id: IDS.unverified })).status, 200);
  assert.deepEqual(supabase.calls.resends, [{ type: 'signup', email: 'unverified@test.invalid' }]);
  assert.equal((await call('USER_VERIFY_EMAIL', { id: IDS.unverified })).status, 200);
  assert.equal((await call('USER_VERIFY_EMAIL', { id: IDS.unverified })).code, 'ALREADY_VERIFIED');
});

await test('a rate-limited resend is reported, not logged as sent', async () => {
  const { call, data } = setup({ resendError: { status: 429, message: 'rate limit' } });
  const r = await quietErrors(() => call('USER_RESEND_VERIFICATION', { id: IDS.unverified }));
  assert.equal(r.code, 'RATE_LIMITED');
  assert.equal(data.tables.driver_audit_logs.length, 0);
});

await test('an action that could not be logged says so', async () => {
  const { call } = setup({ failTables: ['driver_audit_logs'] });
  const r = await quietErrors(() => call('USER_RESET_PASSWORD', { id: IDS.patient }));
  assert.equal(r.status, 200);
  assert.equal(r.logged, false);
});

await test('bad and unknown ids are refused', async () => {
  const { call } = setup();
  assert.equal((await call('USER_DETAIL', { id: 'x' })).status, 400);
  assert.equal((await call('USER_DETAIL', { id: '00000000-0000-4000-8000-000000000555' })).status, 404);
});

await test('summary of no bookings is zero', () => {
  assert.deepEqual(summarisePurchases([]), { count: 0, paidTotal: 0, outstandingTotal: 0 });
});

await test('the endpoint refuses callers without a session', async () => {
  const saved = { ...process.env };
  process.env.SUPABASE_URL = 'http://127.0.0.1:9';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
  const res = { ...createFakeRes(), setHeader() {}, end() {} };
  await staffHandler({ method: 'POST', headers: {}, body: { operation: 'USER_LIST' } }, res);
  process.env = saved;
  assert.equal(res.statusCode, 401);
});

console.log(`${passed} passed`);
