// =========================================================================
// AL-FARHAIN AMBULANCE MEDICAL SYSTEM (AFAMS)
// END-TO-END 3-PORTAL SYNCHRONIZATION VERIFICATION SUITE
// Verifies Patient Portal <-> Web Admin Portal <-> Driver Portal Live Sync
// =========================================================================

import assert from 'assert';

// Mock browser environment (localStorage, window events, BroadcastChannel)
const storageMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => storageMap.set(k, String(v)),
  removeItem: (k) => storageMap.delete(k),
  clear: () => storageMap.clear()
};

const windowListeners = new Map();
globalThis.window = {
  addEventListener: (type, fn) => {
    if (!windowListeners.has(type)) windowListeners.set(type, new Set());
    windowListeners.get(type).add(fn);
  },
  removeEventListener: (type, fn) => {
    windowListeners.get(type)?.delete(fn);
  },
  dispatchEvent: (evt) => {
    const fns = windowListeners.get(evt.type);
    if (fns) fns.forEach((fn) => fn(evt));
  }
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type, opts = {}) {
    this.type = type;
    this.detail = opts.detail;
  }
};

const bcInstances = new Set();
globalThis.BroadcastChannel = class MockBroadcastChannel {
  constructor(name) {
    this.name = name;
    this.onmessage = null;
    bcInstances.add(this);
  }
  postMessage(data) {
    for (const inst of bcInstances) {
      if (inst !== this && inst.name === this.name && typeof inst.onmessage === 'function') {
        inst.onmessage({ data });
      }
    }
  }
  close() {
    bcInstances.delete(this);
  }
};

import {
  createPatientBooking,
  insertBookingRowWithFallback,
  flushOfflinePendingBookings,
  generateIdempotencyKey,
  approveBookingRequest,
  requestBookingPayment,
  assignBookingResources,
  markBookingCashPaid,
  approveRescheduleRequest,
  approveCancellationRequest,
  deleteBookingRecord,
  deriveCustomerStatus,
  calculateAdminDashboardKpis,
  customerRequestReschedule,
  customerCancelOrRequestBooking
} from '../src/services/bookingManagementService.js';

import {
  subscribeToUnifiedSync,
  updateBookingStatusInSupabase,
  fetchActiveMissionForDriver,
  fetchPatientBookingsFromSupabase,
  saveLocalBookingCache,
  reconcileLocalBookingCache,
  createLiveSyncHeartbeat,
  signUpUser,
  signInUser,
  resolveUserRole,
  toBookingRow
} from '../src/services/supabaseClient.js';

async function runSuite() {
  console.log('\n=============================================================');
  console.log('🔄 RUNNING 3-PORTAL SYNCHRONIZATION VERIFICATION SUITE');
  console.log('   (Patient Portal <-> Web Admin Portal <-> Driver Portal)');
  console.log('=============================================================\n');

  let passed = 0;
  let failed = 0;

  async function test(title, fn) {
    try {
      await fn();
      console.log(`  ✓ ${title}`);
      passed++;
    } catch (err) {
      console.error(`  ✗ ${title}`);
      console.error(`    ${err.message}`);
      failed++;
    }
  }

  // Simulated Live State in the 3 Portals
  let adminBookings = [];
  let patientBookings = [];
  let driverActiveMission = null;

  // Subscribe Admin Portal, Patient Portal, and Driver Portal to Unified Sync
  const unsubAdmin = subscribeToUnifiedSync({
    onNewBooking: (b) => {
      adminBookings.unshift(b);
    },
    onUpdateBooking: (b) => {
      const idx = adminBookings.findIndex(x => x.invoice_number === b.invoice_number);
      if (idx >= 0) adminBookings[idx] = { ...adminBookings[idx], ...b };
      else adminBookings.unshift(b);
    }
  });

  const unsubPatient = subscribeToUnifiedSync({
    onNewBooking: (b) => {
      patientBookings.unshift(b);
    },
    onUpdateBooking: (b) => {
      const idx = patientBookings.findIndex(x => x.invoice_number === b.invoice_number);
      if (idx >= 0) patientBookings[idx] = { ...patientBookings[idx], ...b };
      else patientBookings.unshift(b);
    }
  });

  const unsubDriver = subscribeToUnifiedSync({
    onNewBooking: (b) => {
      if (b.assignment_status === 'assigned' || b.plate_number) {
        driverActiveMission = b;
      }
    },
    onUpdateBooking: (b) => {
      if (b.assignment_status === 'assigned' || b.plate_number === 'VPQ 7606' || (driverActiveMission && driverActiveMission.invoice_number === b.invoice_number)) {
        driverActiveMission = { ...(driverActiveMission || {}), ...b };
      }
    }
  });

  let sharedInvoice = '';

  await test('1. Patient -> Admin Sync: Patient submits booking, Admin Portal receives it immediately', async () => {
    localStorage.clear();
    const res = await createPatientBooking({
      invoiceNumber: 'AMC-SYNC-9001',
      hubId: 'kok_lanas',
      originName: 'Bandar Kota Bharu',
      destinationName: 'Hospital Raja Perempuan Zainab II',
      pickupCoords: [6.1254, 102.2381],
      distanceKm: 26.5,
      packageId: 'pkg_kecemasan_standard',
      patientName: 'Encik Razak bin Ali',
      patientPhone: '013-9147606',
      patientEmail: 'razak@alfarhain.my'
    });

    assert.strictEqual(res.success, true);
    sharedInvoice = res.data.invoice_number;

    // Admin Portal immediately received it via Unified Sync
    const inAdmin = adminBookings.find(b => b.invoice_number === sharedInvoice);
    assert.ok(inAdmin, 'Admin Portal did not receive new booking event');
    assert.strictEqual(deriveCustomerStatus(inAdmin).code, 'menunggu_kelulusan');

    // Driver Portal should NOT treat an unapproved, unassigned booking as its active mission yet
    assert.strictEqual(driverActiveMission, null);
  });

  await test('2. Admin -> Patient Sync: Admin approves booking, Patient Portal updates to Menunggu Agihan', async () => {
    const target = adminBookings.find(b => b.invoice_number === sharedInvoice);
    const res = await approveBookingRequest({
      booking: target,
      adminUser: { name: 'Pegawai Operasi HQ', email: 'pengurus@alfarhain.my' }
    });

    assert.strictEqual(res.success, true);

    const inPatient = patientBookings.find(b => b.invoice_number === sharedInvoice);
    assert.ok(inPatient, 'Patient Portal did not receive approval update');
    assert.strictEqual(inPatient.booking_status, 'approved');
    assert.strictEqual(deriveCustomerStatus(inPatient).code, 'menunggu_agihan');
  });

  await test('3. Admin -> Driver & Patient Sync: Admin assigns VPQ 7606 & Abe Di, both Driver & Patient sync immediately', async () => {
    const target = adminBookings.find(b => b.invoice_number === sharedInvoice);
    const res = await assignBookingResources({
      booking: target,
      provider: { id: null, name: 'Al-Farhain AMC' },
      vehicle: { plateNumber: 'VPQ 7606' },
      driver: { name: 'Abe Di / Syalihan', phone: '013-914 7606' },
      crew: ['Clinic Assistant (CA)'],
      adminUser: { name: 'Pegawai Operasi HQ', email: 'pengurus@alfarhain.my' },
      allBookings: adminBookings
    });

    assert.strictEqual(res.success, true);

    // Driver Portal received the newly assigned mission via live sync AND fetchActiveMissionForDriver
    assert.ok(driverActiveMission, 'Driver Portal did not receive assigned mission via live sync');
    assert.strictEqual(driverActiveMission.invoice_number, sharedInvoice);
    assert.strictEqual(driverActiveMission.plate_number, 'VPQ 7606');

    const fetchedForDriver = await fetchActiveMissionForDriver('VPQ 7606');
    assert.ok(fetchedForDriver, 'fetchActiveMissionForDriver failed to locate assigned mission');
    assert.strictEqual(fetchedForDriver.invoice_number, sharedInvoice);

    // Patient Portal received ambulance plate and driver name
    const inPatient = patientBookings.find(b => b.invoice_number === sharedInvoice);
    assert.strictEqual(inPatient.plate_number, 'VPQ 7606');
    assert.strictEqual(inPatient.driver_name, 'Abe Di / Syalihan');
  });

  await test('4. Driver -> Patient & Admin Sync: Driver progresses through all trip stages (Menuju Lokasi -> Di Lokasi -> Menuju Hospital -> Selesai)', async () => {
    // Step A: Driver starts trip to pickup ("Menuju Lokasi")
    await updateBookingStatusInSupabase(sharedInvoice, 'Menuju Lokasi');
    let inPatient = patientBookings.find(b => b.invoice_number === sharedInvoice);
    let inAdmin = adminBookings.find(b => b.invoice_number === sharedInvoice);
    assert.strictEqual(inPatient.trip_status, 'en_route_pickup');
    assert.strictEqual(deriveCustomerStatus(inPatient).code, 'menuju_pengambilan');
    assert.strictEqual(deriveCustomerStatus(inAdmin).code, 'menuju_pengambilan');

    // Step B: Driver arrives at pickup ("Di Lokasi Pengambilan")
    await updateBookingStatusInSupabase(sharedInvoice, 'Di Lokasi Pengambilan');
    inPatient = patientBookings.find(b => b.invoice_number === sharedInvoice);
    inAdmin = adminBookings.find(b => b.invoice_number === sharedInvoice);
    assert.strictEqual(inPatient.trip_status, 'arrived_pickup');
    assert.strictEqual(deriveCustomerStatus(inPatient).code, 'tiba_pengambilan');
    assert.strictEqual(deriveCustomerStatus(inAdmin).code, 'tiba_pengambilan');

    // Step C: Driver departs for hospital ("Menuju Hospital")
    await updateBookingStatusInSupabase(sharedInvoice, 'Menuju Hospital');
    inPatient = patientBookings.find(b => b.invoice_number === sharedInvoice);
    inAdmin = adminBookings.find(b => b.invoice_number === sharedInvoice);
    assert.strictEqual(inPatient.trip_status, 'en_route_destination');
    assert.strictEqual(deriveCustomerStatus(inPatient).code, 'menuju_destinasi');
    assert.strictEqual(deriveCustomerStatus(inAdmin).code, 'menuju_destinasi');

    // Admin KPI reflects 1 ongoing mission
    const kpisDuring = calculateAdminDashboardKpis(adminBookings, 'all');
    assert.strictEqual(kpisDuring.ongoing, 1);

    // Step D: Driver completes handover ("Selesai")
    await updateBookingStatusInSupabase(sharedInvoice, 'Selesai');
    inPatient = patientBookings.find(b => b.invoice_number === sharedInvoice);
    inAdmin = adminBookings.find(b => b.invoice_number === sharedInvoice);
    assert.strictEqual(inPatient.trip_status, 'completed');
    assert.strictEqual(deriveCustomerStatus(inPatient).code, 'selesai');
    assert.strictEqual(deriveCustomerStatus(inAdmin).code, 'selesai');

    // Admin KPI reflects 0 ongoing and 1 completedToday
    const kpisAfter = calculateAdminDashboardKpis(adminBookings, 'all');
    assert.strictEqual(kpisAfter.ongoing, 0);
    assert.strictEqual(kpisAfter.completedToday, 1);
  });

  await test('5. Patient -> Admin Sync: Patient requests reschedule on an approved booking, Admin Portal receives alert flag', async () => {
    const resCreate = await createPatientBooking({
      invoiceNumber: 'AMC-SYNC-9002',
      hubId: 'kok_lanas',
      originName: 'Kubang Kerian',
      destinationName: 'HUSM',
      pickupCoords: [6.0984, 102.2781],
      distanceKm: 15.0,
      packageId: 'pkg_bukan_kecemasan',
      patientName: 'Puan Siti',
      patientPhone: '019-9887766',
      patientEmail: 'siti@alfarhain.my',
      isScheduled: true,
      scheduledTime: new Date(Date.now() + 3600 * 1000).toISOString()
    });
    assert.strictEqual(resCreate.success, true);

    const approved = await approveBookingRequest({ booking: resCreate.data });
    assert.strictEqual(approved.success, true);

    const newTime = new Date(Date.now() + 7200 * 1000).toISOString();
    const resched = await customerRequestReschedule({
      booking: approved.data,
      newScheduledTime: newTime,
      customerEmail: 'siti@alfarhain.my'
    });
    assert.strictEqual(resched.success, true);

    const inAdmin = adminBookings.find(b => b.invoice_number === 'AMC-SYNC-9002');
    assert.strictEqual(inAdmin.reschedule_requested, true);

    // Also verify fetchPatientBookingsFromSupabase returns Puan Siti's booking from cache
    const patientFetched = await fetchPatientBookingsFromSupabase({ email: 'siti@alfarhain.my' });
    assert.ok(patientFetched.some(b => b.invoice_number === 'AMC-SYNC-9002'));
  });

  await test('6. Pay-After-Admin-Approval Sync: Blocks payment request before approval, unlocks & syncs after approval', async () => {
    const resCreate = await createPatientBooking({
      invoiceNumber: 'AMC-SYNC-9003',
      hubId: 'kok_lanas',
      originName: 'Pasir Puteh',
      destinationName: 'HRPZ II',
      pickupCoords: [5.8362, 102.4079],
      distanceKm: 32.0,
      packageId: 'pkg_kecemasan_standard',
      patientName: 'Encik Razak',
      patientPhone: '013-5556677',
      patientEmail: 'razak@alfarhain.my'
    });
    assert.strictEqual(resCreate.success, true);

    // Before approval: requesting payment must be blocked
    const blockedReq = await requestBookingPayment({ booking: resCreate.data });
    assert.strictEqual(blockedReq.success, false);

    // Admin approves booking
    const approved = await approveBookingRequest({ booking: resCreate.data });
    assert.strictEqual(approved.success, true);

    // After approval: Admin requests payment -> syncs payment_requested to Patient Portal
    const payReq = await requestBookingPayment({ booking: approved.data });
    assert.strictEqual(payReq.success, true);
    assert.strictEqual(payReq.data.payment_requested, true);
    assert.ok(payReq.data.audit_trail.some(a => a.action === 'PAYMENT_REQUESTED'));

    const inPatient = patientBookings.find(b => b.invoice_number === 'AMC-SYNC-9003');
    assert.ok(inPatient, 'Patient Portal did not receive payment request sync');
    assert.strictEqual(inPatient.payment_requested, true);
  });

  await test('7. Driver Account Signup & SignIn: Registers new driver account, preserves driver role & profile on login', async () => {
    const signUpRes = await signUpUser('pemandu.baru@alfarhain.my', 'PassDriver123!', {
      full_name: 'Amirul Hakim bin Zainal',
      phone: '014-7788990',
      ic_number: '950412-03-5119',
      role: 'driver',
      role_label: 'Pemandu EMT Bertugas',
      branch: 'raub',
      ambulance_plate: 'DFG 7606'
    });
    assert.strictEqual(signUpRes.success, true);
    assert.ok(signUpRes.user);
    assert.strictEqual(
      resolveUserRole(signUpRes.user.email, signUpRes.user.user_metadata, signUpRes.user.app_access),
      'driver'
    );

    const signInRes = await signInUser('pemandu.baru@alfarhain.my', 'PassDriver123!');
    assert.strictEqual(signInRes.success, true);
    assert.strictEqual(signInRes.user.user_metadata.full_name, 'Amirul Hakim bin Zainal');
    assert.strictEqual(signInRes.user.user_metadata.ambulance_plate, 'DFG 7606');
    assert.strictEqual(
      resolveUserRole(signInRes.user.email, signInRes.user.user_metadata, signInRes.user.app_access),
      'driver'
    );
  });

  await test('8. Mobility Chronic & Specific Disease Persistence: Persists in route_snapshot, patient_notes, and syncs to Admin & Patient portals', async () => {
    const resCreate = await createPatientBooking({
      invoiceNumber: 'AMC-SYNC-9004',
      hubId: 'kok_lanas',
      originName: 'Tumpat, Kelantan',
      destinationName: 'HRPZ II',
      pickupCoords: [6.1978, 102.1691],
      distanceKm: 22.0,
      packageId: 'pkg_kecemasan_standard',
      patientName: 'Haji Ismail',
      patientPhone: '013-7778899',
      patientEmail: 'ismail@alfarhain.my',
      patientMobility: 'Stretcher',
      chronicDiseases: ['Strok / Lumpuh', 'Darah Tinggi (Hipertensi)'],
      specificDisease: 'Perlu oksigen 3L/min'
    });

    assert.strictEqual(resCreate.success, true);
    assert.deepStrictEqual(resCreate.data.route_snapshot.patientCondition, {
      mobility: 'Stretcher',
      chronicDiseases: ['Strok / Lumpuh', 'Darah Tinggi (Hipertensi)'],
      specificDisease: 'Perlu oksigen 3L/min'
    });
    assert.ok(resCreate.data.patient_notes.includes('Mobiliti: Stretcher'));
    assert.ok(resCreate.data.patient_notes.includes('Strok / Lumpuh'));
    assert.ok(resCreate.data.patient_notes.includes('Perlu oksigen 3L/min'));

    // toBookingRow strips camelCase keys and retains route_snapshot JSONB + patient_notes TEXT
    const sqlRow = toBookingRow(resCreate.data);
    assert.strictEqual(sqlRow.patientMobility, undefined);
    assert.strictEqual(sqlRow.chronicDiseases, undefined);
    assert.strictEqual(sqlRow.specificDisease, undefined);
    assert.deepStrictEqual(sqlRow.route_snapshot.patientCondition, resCreate.data.route_snapshot.patientCondition);

    // Verify synced to Admin Portal
    const inAdmin = adminBookings.find(b => b.invoice_number === 'AMC-SYNC-9004');
    assert.ok(inAdmin, 'Admin Portal did not receive clinical mobility booking');
    assert.strictEqual(inAdmin.route_snapshot.patientCondition.mobility, 'Stretcher');

    // Verify synced to Patient Portal
    const patientFetched = await fetchPatientBookingsFromSupabase({ email: 'ismail@alfarhain.my' });
    const inPatient = patientFetched.find(b => b.invoice_number === 'AMC-SYNC-9004');
    assert.ok(inPatient, 'Patient Portal did not receive clinical mobility booking');
    assert.strictEqual(inPatient.route_snapshot.patientCondition.specificDisease, 'Perlu oksigen 3L/min');
  });

  await test('9. Rapid Sequential Updates: Approve -> Payment Req -> Assign -> Cash Paid -> Reschedule Approved sync without dedup drops', async () => {
    const resCreate = await createPatientBooking({
      invoiceNumber: 'AMC-SYNC-9005',
      hubId: 'kok_lanas',
      originName: 'Bachok',
      destinationName: 'HUSM',
      pickupCoords: [6.0662, 102.3982],
      distanceKm: 18.0,
      packageId: 'pkg_bukan_kecemasan',
      patientName: 'Encik Yusof',
      patientPhone: '013-9112233',
      patientEmail: 'yusof@alfarhain.my'
    });
    assert.strictEqual(resCreate.success, true);

    const step1 = await approveBookingRequest({ booking: resCreate.data });
    const step2 = await requestBookingPayment({ booking: step1.data });
    const step3 = await assignBookingResources({
      booking: step2.data,
      vehicle: { plateNumber: 'DFG 7606' },
      driver: { name: 'Abe Din Estimos', phone: '013-914 7606' },
      allBookings: adminBookings
    });
    const step4 = await markBookingCashPaid({ booking: step3.data });
    const reqResched = await customerRequestReschedule({
      booking: step4.data,
      newScheduledTime: new Date(Date.now() + 3 * 3600 * 1000).toISOString(),
      customerEmail: 'yusof@alfarhain.my'
    });
    const step5 = await approveRescheduleRequest({ booking: reqResched.data });

    assert.strictEqual(step5.success, true);
    const inPatient = patientBookings.find(b => b.invoice_number === 'AMC-SYNC-9005');
    assert.ok(inPatient, 'Patient Portal did not receive final synced state');
    assert.strictEqual(inPatient.booking_status, 'approved');
    assert.strictEqual(inPatient.payment_status, 'paid');
    assert.strictEqual(inPatient.payment_method, 'cash');
    assert.strictEqual(inPatient.plate_number, 'DFG 7606');
    assert.strictEqual(inPatient.reschedule_requested, false);
    assert.strictEqual(inPatient.is_scheduled, true);
  });

  await test('10. Version-Safe Cache & Authoritative Reconciliation: Blocks stale overwrites, removes ghosts, preserves _offlinePending', async () => {
    saveLocalBookingCache({
      invoice_number: 'AMC-CACHE-1',
      status: 'Selesai',
      version: 4,
      updated_at: '2026-12-06T10:10:00.000Z'
    }, { force: true });

    // Attempt stale write with lower version and older timestamp
    saveLocalBookingCache({
      invoice_number: 'AMC-CACHE-1',
      status: 'Menuju Lokasi',
      version: 2,
      updated_at: '2026-12-06T10:01:00.000Z'
    });

    // Offline pending booking must survive reconcileLocalBookingCache
    saveLocalBookingCache({
      invoice_number: 'AMC-OFFLINE-1',
      status: 'Menunggu kelulusan',
      _offlinePending: true,
      created_at: '2026-12-06T10:05:00.000Z'
    }, { force: true });

    const before = JSON.parse(localStorage.getItem('amc_all_bookings'));
    const cache1 = before.find(b => b.invoice_number === 'AMC-CACHE-1');
    assert.strictEqual(cache1.status, 'Selesai');
    assert.strictEqual(cache1.version, 4);

    // Ghost record not in remote rows should be removed during reconciliation, while _offlinePending stays
    reconcileLocalBookingCache([
      {
        invoice_number: 'AMC-REMOTE-1',
        status: 'Diluluskan / Menunggu agihan',
        version: 2,
        created_at: '2026-12-06T10:08:00.000Z'
      }
    ]);

    const after = JSON.parse(localStorage.getItem('amc_all_bookings'));
    assert.ok(after.some(b => b.invoice_number === 'AMC-REMOTE-1'), 'Remote row missing after reconcile');
    assert.ok(after.some(b => b.invoice_number === 'AMC-OFFLINE-1'), 'Offline pending row lost during reconcile');
    assert.ok(!after.some(b => b.invoice_number === 'AMC-CACHE-1'), 'Deleted/ghost record survived reconcile');
  });

  await test('11. Cancellation Request -> Admin Approve Cancellation Syncs Across Portals', async () => {
    const resCreate = await createPatientBooking({
      invoiceNumber: 'AMC-SYNC-9006',
      hubId: 'raub',
      originName: 'Raub',
      destinationName: 'Hospital Raub',
      pickupCoords: [3.7915, 101.8590],
      distanceKm: 10.0,
      packageId: 'pkg_bukan_kecemasan',
      patientName: 'Encik Lim',
      patientPhone: '012-3344556',
      patientEmail: 'lim@alfarhain.my'
    });
    const approved = await approveBookingRequest({ booking: resCreate.data });
    const reqCancel = await customerCancelOrRequestBooking({
      booking: approved.data,
      reason: 'Pesakit dimasukkan ke hospital lain',
      customerEmail: 'lim@alfarhain.my'
    });
    assert.strictEqual(reqCancel.success, true);
    assert.strictEqual(reqCancel.data.cancellation_requested, true);

    const adminApprovedCancel = await approveCancellationRequest({ booking: reqCancel.data });
    assert.strictEqual(adminApprovedCancel.success, true);

    const inPatient = patientBookings.find(b => b.invoice_number === 'AMC-SYNC-9006');
    assert.strictEqual(inPatient.booking_status, 'cancelled');
    assert.strictEqual(inPatient.cancellation_requested, false);
    assert.strictEqual(deriveCustomerStatus(inPatient).code, 'dibatalkan');
  });

  await test('12. Same-Page Multi-Subscriber & LiveSyncHeartbeat Mutex Concurrency Guard', async () => {
    let sub1Hits = 0;
    let sub2Hits = 0;
    const u1 = subscribeToUnifiedSync({
      onUpdateBooking: (b) => { if (b.invoice_number === 'AMC-MULTI-1') sub1Hits++; }
    });
    const u2 = subscribeToUnifiedSync({
      onUpdateBooking: (b) => { if (b.invoice_number === 'AMC-MULTI-1') sub2Hits++; }
    });

    await updateBookingStatusInSupabase('AMC-MULTI-1', 'Di Lokasi Pengambilan');
    assert.strictEqual(sub1Hits, 1, 'First subscriber did not receive event');
    assert.strictEqual(sub2Hits, 1, 'Second same-page subscriber did not receive event');

    u1();
    u2();

    // Heartbeat mutex: concurrent trigger calls while an async refresh is inFlight must skip overlapping run
    let runs = 0;
    let resolvePending;
    const hb = createLiveSyncHeartbeat({
      intervalMs: 0,
      minGapMs: 0,
      onRefresh: () => new Promise((resolve) => {
        runs++;
        resolvePending = resolve;
      })
    });

    const p1 = hb.trigger('test1');
    const p2 = hb.trigger('test2'); // blocked by inFlight mutex
    assert.strictEqual(await p2, false);
    resolvePending();
    assert.strictEqual(await p1, true);
    assert.strictEqual(runs, 1);

    hb.stop();
    assert.strictEqual(await hb.trigger('after-stop', { force: true }), false);
  });

  await test('13. Scoped ASAP Idempotency: Deduplicates rapid double-tap while allowing fresh booking after terminal state', async () => {
    const baseInput = {
      hubId: 'kok_lanas',
      originName: 'Kok Lanas',
      destinationName: 'HRPZ II',
      pickupCoords: [5.9176, 102.2446],
      distanceKm: 26.0,
      packageId: 'pkg_kecemasan_standard',
      patientName: 'Puan Aminah',
      patientPhone: '013-9110000',
      patientEmail: 'aminah@alfarhain.my'
    };

    const key = generateIdempotencyKey({
      email: baseInput.patientEmail,
      hubId: baseInput.hubId,
      pickupCoords: baseInput.pickupCoords
    });
    assert.ok(key.includes('_asap_'), 'ASAP idempotency key should be bucketed rather than permanent static asap');

    const first = await createPatientBooking({ ...baseInput, invoiceNumber: 'AMC-IDEMP-1' }, []);
    assert.strictEqual(first.success, true);

    // Same bucket while active -> deduplicated
    const dup = await createPatientBooking({ ...baseInput, invoiceNumber: 'AMC-IDEMP-2' }, [first.data]);
    assert.strictEqual(dup.isDuplicate, true);
    assert.strictEqual(dup.data.invoice_number, 'AMC-IDEMP-1');

    // Previous booking cancelled/terminal -> fresh booking allowed immediately
    const cancelledPrev = { ...first.data, booking_status: 'cancelled', status: 'Dibatalkan' };
    const freshAfterCancel = await createPatientBooking({ ...baseInput, invoiceNumber: 'AMC-IDEMP-3' }, [cancelledPrev]);
    assert.strictEqual(freshAfterCancel.success, true);
    assert.notStrictEqual(freshAfterCancel.isDuplicate, true);
    assert.strictEqual(freshAfterCancel.data.invoice_number, 'AMC-IDEMP-3');
  });

  await test('14. Resilient Schema-Mismatch & Idempotency Insert Fallback: Strips missing columns & regenerates key', async () => {
    const sentPayloads = [];
    const mockSupabase = {
      from: () => ({
        insert: async (rows) => {
          const row = { ...rows[0] };
          sentPayloads.push(row);
          if ('pickup_category' in row) {
            return { error: { code: 'PGRST204', message: "Could not find the 'pickup_category' column of 'ambulance_bookings' in the schema cache" } };
          }
          if (sentPayloads.length === 2) {
            return { error: { code: '23505', message: 'duplicate key value violates unique constraint "idx_ambulance_bookings_idempotency"', details: 'Key (idempotency_key)=(...) already exists.' } };
          }
          return { error: null };
        }
      })
    };

    const res = await insertBookingRowWithFallback(mockSupabase, {
      invoice_number: 'AMC-FALLBACK-1',
      hub_id: 'kok_lanas',
      origin_name: 'Kota Bharu',
      destination_name: 'HRPZ II',
      pickup_category: 'Rumah / Kediaman',
      idempotency_key: 'idemp_fixed_key'
    });

    assert.strictEqual(res.ok, true);
    assert.strictEqual(sentPayloads.length, 3);
    assert.strictEqual('pickup_category' in sentPayloads[2], false, 'Missing column should be stripped');
    assert.notStrictEqual(sentPayloads[2].idempotency_key, 'idemp_fixed_key', 'Colliding idempotency_key should be regenerated');

    const failingSupabase = {
      from: () => ({
        insert: async () => ({ error: { code: '42501', message: 'new row violates row-level security policy' } })
      })
    };
    const failRes = await insertBookingRowWithFallback(failingSupabase, { invoice_number: 'AMC-FAIL-1' });
    assert.strictEqual(failRes.ok, false);
    assert.strictEqual(failRes.error.code, '42501');
  });

  await test('15. Offline Flush Helper Preserves Clean Queue Semantics', async () => {
    // No Supabase client in Node unit test -> graceful no-op returning 0 synced
    const res = await flushOfflinePendingBookings();
    assert.strictEqual(res.syncedCount, 0);
  });

  await test('16. Admin Delete Booking: Removes booking from cache & broadcasts DELETE_BOOKING across portals', async () => {
    const resCreate = await createPatientBooking({
      invoiceNumber: 'AMC-DEL-9007',
      hubId: 'kok_lanas',
      originName: 'Ketereh',
      destinationName: 'HRPZ II',
      pickupCoords: [5.9598, 102.2489],
      distanceKm: 20.0,
      packageId: 'pkg_bukan_kecemasan',
      patientName: 'Encik Zulkifli',
      patientPhone: '013-8889900',
      patientEmail: 'zulkifli@alfarhain.my'
    });
    assert.strictEqual(resCreate.success, true);

    let deletedSeen = null;
    const unsubDel = subscribeToUnifiedSync({
      onDeleteBooking: (b) => { deletedSeen = b; }
    });

    const delRes = await deleteBookingRecord({
      booking: resCreate.data,
      adminUser: { name: 'Pegawai Operasi HQ', email: 'pengurus@alfarhain.my' }
    });
    assert.strictEqual(delRes.success, true);
    assert.ok(deletedSeen, 'onDeleteBooking subscriber did not receive DELETE_BOOKING event');
    assert.strictEqual(deletedSeen.invoice_number, 'AMC-DEL-9007');

    const cached = JSON.parse(localStorage.getItem('amc_all_bookings') || '[]');
    assert.strictEqual(cached.some(b => b.invoice_number === 'AMC-DEL-9007'), false, 'Deleted booking still present in local cache');
    unsubDel();
  });

  unsubAdmin();
  unsubPatient();
  unsubDriver();

  console.log('\n-------------------------------------------------------------');
  console.log(`Results: ${passed} passed, ${failed} failed`);
  console.log('-------------------------------------------------------------\n');

  if (failed > 0) process.exit(1);
}

runSuite();
