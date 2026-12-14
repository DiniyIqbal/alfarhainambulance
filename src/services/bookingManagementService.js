// =========================================================================
// AL-FARHAIN AMBULANCE MEDICAL SYSTEM (AFAMS)
// BOOKING MANAGEMENT SERVICE (Single Source of Truth)
// Handles multi-stage lifecycle, resource conflict checking, concurrency,
// customer-facing status mapping, idempotency, and in-app notifications.
// =========================================================================

import {
  getSupabaseClient,
  getAuthHeaders,
  saveLocalBookingCache,
  removeLocalBookingFromCache,
  broadcastSyncEvent,
  ensureGuestBookingToken,
  toBookingRow
} from './supabaseClient.js';

import {
  SERVICE_PACKAGES,
  getServicePackageById
} from '../data/pricingData.js';

import { calculateTransportFare } from './pricingService.js';

/**
 * Valid Customer-facing Status Mapping
 * Logically separates approval, resource assignment, and trip progress.
 */
export const CUSTOMER_STATUS = {
  MENUNGGU_KELULUSAN: {
    code: 'menunggu_kelulusan',
    label: 'Menunggu kelulusan',
    badgeClass: 'badge-amber',
    badgeBg: '#FEF3C7',
    badgeColor: '#92400E',
    icon: '⏳',
    stepIndex: 1,
    description: 'Permohonan tempahan anda telah dihantar dan sedang disemak oleh pegawai operasi HQ.'
  },
  DILULUSKAN_MENUNGGU_AGIHAN: {
    code: 'menunggu_agihan',
    label: 'Diluluskan / Menunggu agihan',
    badgeClass: 'badge-blue',
    badgeBg: '#DBEAFE',
    badgeColor: '#1E40AF',
    icon: '✓',
    stepIndex: 2,
    description: 'Tempahan disahkan. HQ sedang mengagihkan ambulans dan krew perubatan.'
  },
  DITUGASKAN: {
    code: 'ditugaskan',
    label: 'Ditugaskan',
    badgeClass: 'badge-blue',
    badgeBg: '#DBEAFE',
    badgeColor: '#1E40AF',
    icon: '🚐',
    stepIndex: 2,
    description: 'Ambulans dan pemandu telah ditetapkan. Pemandu akan bergerak ke lokasi pengambilan.'
  },
  DIJADUALKAN: {
    code: 'dijadualkan',
    label: 'Dijadualkan',
    badgeClass: 'badge-purple',
    badgeBg: '#EDE9FE',
    badgeColor: '#5B21B6',
    icon: '📅',
    stepIndex: 2,
    description: 'Tempahan dijadualkan mengikut tarikh dan masa yang telah dipersetujui.'
  },
  MENUJU_PENGAMBILAN: {
    code: 'menuju_pengambilan',
    label: 'Menuju pengambilan',
    badgeClass: 'badge-teal',
    badgeBg: '#CCFBF1',
    badgeColor: '#115E59',
    icon: '🚑',
    stepIndex: 3,
    description: 'Ambulans sedang dalam perjalanan ke lokasi pengambilan pesakit.'
  },
  TIBA_DI_PENGAMBILAN: {
    code: 'tiba_pengambilan',
    label: 'Tiba di pengambilan',
    badgeClass: 'badge-cyan',
    badgeBg: '#E0F2FE',
    badgeColor: '#075985',
    icon: '📍',
    stepIndex: 3,
    description: 'Ambulans telah tiba di lokasi. Krew sedang menstabilkan pesakit.'
  },
  MENUJU_DESTINASI: {
    code: 'menuju_destinasi',
    label: 'Menuju destinasi',
    badgeClass: 'badge-indigo',
    badgeBg: '#E0E7FF',
    badgeColor: '#3730A3',
    icon: '🏥',
    stepIndex: 4,
    description: 'Ambulans sedang membawa pesakit menuju ke fasiliti perubatan.'
  },
  SELESAI: {
    code: 'selesai',
    label: 'Selesai',
    badgeClass: 'badge-emerald',
    badgeBg: '#D1FAE5',
    badgeColor: '#065F46',
    icon: '🏁',
    stepIndex: 5,
    description: 'Perjalanan telah selesai dan pesakit diserahkan dengan selamat.'
  },
  DITOLAK: {
    code: 'ditolak',
    label: 'Ditolak',
    badgeClass: 'badge-rose',
    badgeBg: '#FFE4E6',
    badgeColor: '#9F1239',
    icon: '✕',
    stepIndex: 0,
    description: 'Permohonan tidak dapat dipenuhi atas sebab operasi atau liputan.'
  },
  DIBATALKAN: {
    code: 'dibatalkan',
    label: 'Dibatalkan',
    badgeClass: 'badge-slate',
    badgeBg: '#F1F5F9',
    badgeColor: '#475569',
    icon: '🚫',
    stepIndex: 0,
    description: 'Tempahan ini telah dibatalkan.'
  }
};

/**
 * Derives the single unified customer-facing status object from internal state fields.
 * @param {Object} booking
 * @returns {Object} CUSTOMER_STATUS entry
 */
export function deriveCustomerStatus(booking) {
  if (!booking) return CUSTOMER_STATUS.MENUNGGU_KELULUSAN;

  const bStatus = (booking.booking_status || booking.bookingStatus || '').toLowerCase().trim();
  const aStatus = (booking.assignment_status || booking.assignmentStatus || '').toLowerCase().trim();
  const rawTrip = (booking.trip_status || booking.tripStatus || '').toLowerCase().trim();
  const rawLegacy = (booking.status || '').toLowerCase().trim();
  const tStatus = (rawTrip && rawTrip !== 'not_started') ? rawTrip : (rawLegacy || rawTrip);
  const isSched = Boolean(booking.is_scheduled || booking.isScheduled);

  // 1. Rejected or Cancelled Terminal States
  if (bStatus === 'rejected' || tStatus === 'rejected' || tStatus === 'ditolak' || rawLegacy === 'ditolak') {
    return CUSTOMER_STATUS.DITOLAK;
  }
  if (bStatus === 'cancelled' || tStatus === 'cancelled' || tStatus === 'dibatalkan' || rawLegacy === 'dibatalkan') {
    return CUSTOMER_STATUS.DIBATALKAN;
  }

  // 2. Pending Admin Review
  if (bStatus === 'pending_approval' || bStatus === 'menunggu kelulusan' || (!bStatus && tStatus === 'pending')) {
    return CUSTOMER_STATUS.MENUNGGU_KELULUSAN;
  }

  // 3. Approved States
  if (bStatus === 'approved' || bStatus === 'diluluskan' || !bStatus) {
    // 3a. Trip actively en route or completed
    if (tStatus === 'completed' || tStatus === 'selesai' || tStatus === 'arrived' || rawLegacy === 'selesai') {
      return CUSTOMER_STATUS.SELESAI;
    }
    if (
      tStatus === 'en_route_destination' ||
      tStatus === 'in transit' ||
      tStatus === 'menuju destinasi' ||
      tStatus === 'menuju hospital' ||
      tStatus === 'tiba di hospital'
    ) {
      return CUSTOMER_STATUS.MENUJU_DESTINASI;
    }
    if (
      tStatus === 'arrived_pickup' ||
      tStatus === 'on scene' ||
      tStatus === 'tiba di pengambilan' ||
      tStatus === 'di lokasi' ||
      tStatus === 'di lokasi pengambilan'
    ) {
      return CUSTOMER_STATUS.TIBA_DI_PENGAMBILAN;
    }
    if (
      tStatus === 'en_route_pickup' ||
      // "Dispatched" is the legacy label set at assignment; the trip has not started yet.
      tStatus === 'menuju pengambilan' ||
      tStatus === 'menuju lokasi'
    ) {
      return CUSTOMER_STATUS.MENUJU_PENGAMBILAN;
    }

    // 3b. Before trip starts: Assigned vs Awaiting Assignment vs Scheduled
    if (aStatus === 'unassigned' || (!booking.plate_number && !booking.plateNumber)) {
      return CUSTOMER_STATUS.DILULUSKAN_MENUNGGU_AGIHAN;
    }

    if (isSched) {
      return CUSTOMER_STATUS.DIJADUALKAN;
    }

    // A vehicle is on the booking and the trip has not started.
    return CUSTOMER_STATUS.DITUGASKAN;
  }

  return CUSTOMER_STATUS.MENUNGGU_KELULUSAN;
}

/**
 * Generates or checks an Idempotency Key for booking submission to prevent duplicates.
 */
export function generateIdempotencyKey({ email, hubId, pickupCoords, scheduledTime }) {
  const coordKey = Array.isArray(pickupCoords)
    ? `${pickupCoords[0].toFixed(4)}_${pickupCoords[1].toFixed(4)}`
    : 'coords';
  const timeKey = scheduledTime
    ? new Date(scheduledTime).toISOString().slice(0, 16)
    : `asap_${Math.floor(Date.now() / 120000)}`;
  const cleanEmail = (email || 'demo').toLowerCase().trim();
  return `idemp_${cleanEmail}_${hubId}_${coordKey}_${timeKey}`;
}

/**
 * Checks for resource assignment conflicts.
 * Evaluates active mission state & scheduled intervals with a 30-minute turnaround buffer.
 */
export function checkResourceConflicts({
  vehiclePlate,
  driverId,
  driverName,
  scheduledTime = null,
  durationMin = 60,
  excludeBookingId = null,
  allBookings = []
}) {
  const bufferMs = 30 * 60 * 1000; // 30-minute operational buffer
  const targetStartTime = scheduledTime ? new Date(scheduledTime).getTime() : Date.now();
  const targetEndTime = targetStartTime + (durationMin * 60 * 1000) + bufferMs;

  for (const b of allBookings) {
    const bId = b.id || b.invoice_number || b.invoiceNumber;
    if (excludeBookingId && bId === excludeBookingId) continue;

    const bCustStatus = deriveCustomerStatus(b);
    if (bCustStatus.code === 'selesai' || bCustStatus.code === 'ditolak' || bCustStatus.code === 'dibatalkan') {
      continue;
    }

    const bPlate = b.plate_number || b.plateNumber;
    const bDriver = b.driver_name || b.driverName;
    const bDriverId = b.assigned_driver_id || b.assignedDriverId;

    const vehicleMatches = vehiclePlate && bPlate && vehiclePlate.toUpperCase().trim() === bPlate.toUpperCase().trim();
    const driverMatches = (driverId && bDriverId && driverId === bDriverId) ||
      (driverName && bDriver && driverName.toLowerCase().trim() === bDriver.toLowerCase().trim());

    if (!vehicleMatches && !driverMatches) continue;

    // If booking is currently active on the road, it's an immediate conflict
    const isActiveTrip = ['menuju_pengambilan', 'tiba_pengambilan', 'menuju_destinasi'].includes(bCustStatus.code);
    if (isActiveTrip) {
      if (vehicleMatches) {
        return {
          hasConflict: true,
          conflictingBooking: b,
          reason: `Ambulans ${vehiclePlate} sedang dalam perjalanan bagi tugasan aktif (${b.invoice_number || b.invoiceNumber}).`
        };
      }
      if (driverMatches) {
        return {
          hasConflict: true,
          conflictingBooking: b,
          reason: `Pemandu ${driverName || bDriver} sedang mengendalikan tugasan aktif (${b.invoice_number || b.invoiceNumber}).`
        };
      }
    }

    // Check scheduled overlapping time window
    const bTime = b.scheduled_time || b.scheduledTime || b.created_at;
    const bStart = bTime ? new Date(bTime).getTime() : Date.now();
    const bDuration = Number(b.duration_min || b.durationMin || 60);
    const bEnd = bStart + (bDuration * 60 * 1000) + bufferMs;

    // Overlap condition: (targetStartTime < bEnd) && (targetEndTime > (bStart - bufferMs))
    if (targetStartTime < bEnd && targetEndTime > (bStart - bufferMs)) {
      const entity = vehicleMatches ? `Ambulans ${vehiclePlate}` : `Pemandu ${driverName || bDriver}`;
      return {
        hasConflict: true,
        conflictingBooking: b,
        reason: `${entity} mempunyai pertindihan jadual dengan tugasan ${b.invoice_number || b.invoiceNumber} (${new Date(bStart).toLocaleTimeString('ms-MY', { hour: '2-digit', minute: '2-digit' })}). Sila benarkan penimbal 30 minit.`
      };
    }
  }

  return { hasConflict: false, reason: null };
}

const GUARANTEED_BASE_BOOKING_COLS = [
  'invoice_number', 'hub_id', 'hub_name', 'origin_name', 'destination_name',
  'distance_km', 'trip_type', 'base_fare', 'extra_km_cost',
  'assistance_package', 'assistance_cost', 'equipment_items', 'equipment_cost',
  'misc_fee', 'total_fare', 'is_diesel_surge', 'plate_number', 'driver_name',
  'contact_phone', 'patient_name', 'patient_phone', 'patient_email',
  'payment_status', 'payment_method', 'status'
];

/**
 * Resiliently inserts an ambulance booking row into Supabase:
 * - Strips missing columns if the remote DB lags behind newer optional columns (PGRST204 / 42703)
 * - Regenerates idempotency_key automatically if a 23505 unique index conflict occurs on it
 * - Falls back once to base core columns if repeated schema mismatches occur
 */
export async function insertBookingRowWithFallback(supabase, bookingRow) {
  if (!supabase) return { ok: false, error: { message: 'Supabase client unavailable' } };

  const payload = Object.fromEntries(
    Object.entries(bookingRow || {}).filter(([k, v]) => v !== undefined && !k.startsWith('_'))
  );

  let attempts = 0;
  let lastError = null;
  let sawSchemaMismatch = false;

  while (attempts < 12) {
    attempts += 1;
    try {
      const { error } = await supabase
        .from('ambulance_bookings')
        .insert([payload]);

      if (!error) {
        return { ok: true, strippedSchema: sawSchemaMismatch };
      }

      lastError = error;
      const errMsg = String(error.message || '');
      const errCombined = `${errMsg} ${error.details || ''}`.toLowerCase();

      if (error.code === '23505') {
        if (errCombined.includes('idempotency')) {
          payload.idempotency_key = `${payload.idempotency_key || 'idemp'}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
          continue;
        }
        return { ok: true, alreadyExists: true };
      }

      const missingColMatch =
        errMsg.match(/Could not find the ['"]?([a-zA-Z0-9_]+)['"]? column/i) ||
        errMsg.match(/column ["']?([a-zA-Z0-9_]+)["']? (?:of relation|does not exist)/i);

      if (missingColMatch && missingColMatch[1] && (missingColMatch[1] in payload)) {
        const missingCol = missingColMatch[1];
        console.warn(`[BookingInsert] Stripping missing remote column '${missingCol}' and retrying.`);
        delete payload[missingCol];
        sawSchemaMismatch = true;
        continue;
      }

      if (error.code === 'PGRST204' || error.code === '42703') {
        sawSchemaMismatch = true;
      }

      break;
    } catch (err) {
      lastError = err;
      break;
    }
  }

  if (sawSchemaMismatch) {
    const minimalPayload = {};
    for (const col of GUARANTEED_BASE_BOOKING_COLS) {
      if (payload[col] !== undefined) minimalPayload[col] = payload[col];
    }
    try {
      const { error: minErr } = await supabase
        .from('ambulance_bookings')
        .insert([minimalPayload]);

      if (!minErr || (minErr.code === '23505' && !`${minErr.message || ''} ${minErr.details || ''}`.toLowerCase().includes('idempotency'))) {
        return { ok: true, minimalFallback: true };
      }
      lastError = minErr;
    } catch (minEx) {
      lastError = minEx;
    }
  }

  return { ok: false, error: lastError };
}

let offlineFlushInFlight = false;

/**
 * Retries uploading any bookings previously queued with _offlinePending = true.
 */
export async function flushOfflinePendingBookings() {
  if (offlineFlushInFlight || typeof localStorage === 'undefined') return { syncedCount: 0 };
  const supabase = getSupabaseClient();
  if (!supabase) return { syncedCount: 0 };

  offlineFlushInFlight = true;
  let syncedCount = 0;
  try {
    const raw = localStorage.getItem('amc_all_bookings');
    const list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list) || list.length === 0) return { syncedCount: 0 };

    const pending = list.filter(b => b && b._offlinePending === true);
    for (const item of pending) {
      const res = await insertBookingRowWithFallback(supabase, toBookingRow(item));
      if (res.ok) {
        const cleaned = { ...item };
        delete cleaned._offlinePending;
        saveLocalBookingCache(cleaned, { force: true });
        broadcastSyncEvent('INSERT_BOOKING', cleaned);
        syncedCount += 1;
      }
    }
  } catch (e) {
    console.warn('Notice flushing pending offline bookings:', e?.message || e);
  } finally {
    offlineFlushInFlight = false;
  }
  return { syncedCount };
}

function emitNewBookingNotifications(booking) {
  createInAppNotification({
    bookingId: booking.id,
    bookingRef: booking.invoice_number,
    recipientEmail: 'admin@alfarhain.my',
    recipientRole: 'admin',
    title: 'Tempahan Baharu Diterima',
    message: `Tempahan ${booking.invoice_number} oleh ${booking.patient_name} (${booking.package_name}) sedia untuk semakan kelulusan.`,
    notificationType: 'BOOKING_SUBMITTED'
  });

  if (booking.patient_email) {
    createInAppNotification({
      bookingId: booking.id,
      bookingRef: booking.invoice_number,
      recipientEmail: booking.patient_email,
      recipientRole: 'customer',
      title: 'Permohonan Tempahan Dihantar',
      message: `Permohonan tempahan ${booking.invoice_number} sedang disemak oleh HQ. Kami akan memaklumkan status kelulusan anda sebentar lagi.`,
      notificationType: 'BOOKING_SUBMITTED'
    });
  }
}

/**
 * Validates and Prepares a New Booking Payload.
 * Idempotently creates or returns existing booking, saving immutable snapshots.
 */
export async function createPatientBooking(bookingInput, allBookings = []) {
  const errors = [];

  // Fallback to locally cached bookings if caller did not supply full list
  if (!allBookings || allBookings.length === 0) {
    try {
      if (typeof localStorage !== 'undefined') {
        const rawAll = localStorage.getItem('amc_all_bookings') || localStorage.getItem('amc_local_bookings') || '[]';
        const cached = JSON.parse(rawAll);
        if (Array.isArray(cached) && cached.length > 0) {
          allBookings = cached;
        }
      }
    } catch (_) {}
  }

  if (!bookingInput.originName && !bookingInput.pickupName && !bookingInput.pickupAddress) {
    errors.push('Lokasi pengambilan pesakit adalah wajib.');
  }
  if (!bookingInput.destinationName) {
    errors.push('Pusat perubatan tujuan (destinasi) adalah wajib.');
  }
  if (!bookingInput.pickupCoords) {
    errors.push('Sila sahkan titik koordinat lokasi pengambilan pada peta.');
  }
  if (!bookingInput.patientName || !bookingInput.patientPhone) {
    errors.push('Nama dan nombor telefon pesakit / waris adalah wajib.');
  }

  const isScheduledBooking = Boolean(bookingInput.isScheduled || bookingInput.is_scheduled);
  const scheduledTimeValue = bookingInput.scheduledTime || bookingInput.scheduled_time;

  if (isScheduledBooking && scheduledTimeValue) {
    const schedDate = new Date(scheduledTimeValue);
    if (isNaN(schedDate.getTime())) {
      errors.push('Format tarikh dan masa jadual tidak sah.');
    } else if (schedDate.getTime() < Date.now() - (5 * 60 * 1000)) {
      errors.push('Masa jadual perjalanan tidak boleh pada waktu lampau.');
    }
  }

  if (errors.length > 0) {
    return { success: false, error: errors.join(' ') };
  }

  // Idempotency Check
  const key = bookingInput.idempotencyKey || generateIdempotencyKey({
    email: bookingInput.patientEmail,
    hubId: bookingInput.hubId,
    pickupCoords: bookingInput.pickupCoords,
    scheduledTime: scheduledTimeValue
  });

  const existing = (allBookings || []).find(b => {
    if (!(b.idempotency_key === key || b.idempotencyKey === key)) return false;
    const code = deriveCustomerStatus(b).code;
    return !['selesai', 'ditolak', 'dibatalkan'].includes(code);
  });
  if (existing) {
    return {
      success: true,
      isDuplicate: true,
      data: existing,
      message: 'Tempahan sedia ada ditemui (perlindungan idempotensi).'
    };
  }

  // Build immutable snapshots
  const pkg = bookingInput.packageSnapshot || getServicePackageById(bookingInput.packageId) || SERVICE_PACKAGES[0];
  const packageSnapshot = {
    id: pkg.id,
    code: pkg.code || pkg.id,
    version: pkg.version || 1,
    name: pkg.name,
    baseFare: Number(pkg.baseFare || pkg.base_price || 250.00),
    exampleCases: pkg.exampleCases || pkg.example_cases || '',
    includedEquipment: [...(pkg.includedEquipment || [])],
    includedStaff: [...(pkg.includedStaff || [])]
  };

  const isEventStandby = Boolean(bookingInput.isEventStandby || bookingInput.is_event_standby);
  const standbyHours = Number(bookingInput.standbyHours || bookingInput.standby_hours || 4);
  const standbyEventName = bookingInput.standbyEventName || bookingInput.standby_event_name || '';

  const baseFareValue = bookingInput.baseFare !== undefined
    ? Number(bookingInput.baseFare)
    : Number(packageSnapshot.baseFare);

  const totalFareValue = bookingInput.totalFare !== undefined
    ? Number(bookingInput.totalFare)
    : baseFareValue;

  const pricingSnapshot = {
    distanceKm: Number(bookingInput.distanceKm || (isEventStandby ? 0 : 25.0)),
    baseFare: baseFareValue,
    extraKmCost: Number(bookingInput.extraKmCost || 0.00),
    assistanceCost: Number(bookingInput.assistanceCost || 0.00),
    equipmentCost: Number(bookingInput.equipmentCost || 0.00),
    miscFee: 0.00,
    totalFare: totalFareValue,
    calculatedAt: new Date().toISOString()
  };

  const patientCondition = {
    mobility: bookingInput.patientMobility || '',
    chronicDiseases: Array.isArray(bookingInput.chronicDiseases) ? bookingInput.chronicDiseases.filter(Boolean) : [],
    specificDisease: String(bookingInput.specificDisease || '').trim()
  };

  const clinicalNoteParts = [];
  if (patientCondition.mobility) clinicalNoteParts.push(`Mobiliti: ${patientCondition.mobility}`);
  if (patientCondition.chronicDiseases.length > 0) clinicalNoteParts.push(`Penyakit Kronik: ${patientCondition.chronicDiseases.join(', ')}`);
  if (patientCondition.specificDisease) clinicalNoteParts.push(`Penyakit / Keadaan Khusus: ${patientCondition.specificDisease}`);
  const computedPatientNotes = bookingInput.patientNotes || clinicalNoteParts.join(' | ');

  const routeSnapshot = {
    originName: bookingInput.originName || bookingInput.pickupName,
    pickupAddress: bookingInput.pickupAddress || bookingInput.originName,
    pickupCategory: bookingInput.pickupCategory || 'Rumah / Kediaman',
    pickupCoords: bookingInput.pickupCoords,
    pickupConfirmedCoords: bookingInput.pickupConfirmedCoords || bookingInput.pickupCoords,
    pickupInstructions: bookingInput.pickupInstructions || '',
    destinationName: bookingInput.destinationName,
    destinationAddress: bookingInput.destinationAddress || bookingInput.destinationName,
    destinationCoords: bookingInput.destinationCoords || null,
    stop4Type: bookingInput.stop4Type || null,
    stop4Name: bookingInput.stop4Name || null,
    stop4Address: bookingInput.stop4Address || null,
    stop4Coords: bookingInput.stop4Coords || null,
    totalDistanceKm: Number(pricingSnapshot.distanceKm),
    patientCondition
  };

  const invoiceNumber = bookingInput.invoiceNumber || `AMC-${Date.now().toString().slice(-4)}`;

  const tripTypeDerived = bookingInput.tripType || (isEventStandby
    ? `Ambulance Standby (Event - ${standbyHours} Jam)`
    : packageSnapshot.name);

  const newBooking = {
    id: bookingInput.id || undefined,
    invoice_number: invoiceNumber,
    // Secret that lets this browser track the booking without an account.
    guest_access_token: bookingInput.guestAccessToken || ensureGuestBookingToken(invoiceNumber) || undefined,
    invoiceNumber: invoiceNumber,
    hub_id: bookingInput.hubId || 'kok_lanas',
    hub_name: bookingInput.hubName || 'HQ Pusat Rawatan Al-Farhain',
    origin_name: routeSnapshot.originName,
    originName: routeSnapshot.originName,
    destination_name: routeSnapshot.destinationName,
    destinationName: routeSnapshot.destinationName,
    distance_km: pricingSnapshot.distanceKm,
    distanceKm: pricingSnapshot.distanceKm,
    trip_type: tripTypeDerived,
    tripType: tripTypeDerived,
    base_fare: pricingSnapshot.baseFare,
    baseFare: pricingSnapshot.baseFare,
    extra_km_cost: pricingSnapshot.extraKmCost,
    extraKmCost: pricingSnapshot.extraKmCost,
    assistance_package: packageSnapshot.includedStaff.join(', ') || 'Pemandu Sahaja',
    assistance_cost: pricingSnapshot.assistanceCost,
    equipment_items: packageSnapshot.includedEquipment.join(', ') || 'Tiada Tambahan',
    equipment_cost: pricingSnapshot.equipmentCost,
    misc_fee: pricingSnapshot.miscFee,
    total_fare: pricingSnapshot.totalFare,
    totalFare: pricingSnapshot.totalFare,
    is_diesel_surge: false,

    // Event standby metadata
    is_event_standby: isEventStandby,
    isEventStandby: isEventStandby,
    standby_hours: standbyHours,
    standbyHours: standbyHours,
    standby_event_name: standbyEventName,
    standbyEventName: standbyEventName,

    // Initial Decoupled State: unassigned & pending approval
    booking_status: 'pending_approval',
    assignment_status: 'unassigned',
    trip_status: 'not_started',
    status: 'Menunggu kelulusan', // backward compatibility

    // Resources intentionally left blank until admin assignment
    plate_number: '',
    driver_name: '',
    assigned_provider_id: null,
    assigned_provider_name: 'Al-Farhain AMC',
    assigned_vehicle_id: null,
    assigned_driver_id: null,
    assigned_crew: [],

    is_scheduled: isScheduledBooking,
    isScheduled: isScheduledBooking,
    scheduled_time: scheduledTimeValue ? new Date(scheduledTimeValue).toISOString() : null,
    scheduledTime: scheduledTimeValue ? new Date(scheduledTimeValue).toISOString() : null,

    patient_name: bookingInput.patientName,
    patientName: bookingInput.patientName,
    patient_phone: bookingInput.patientPhone,
    patientPhone: bookingInput.patientPhone,
    patient_email: bookingInput.patientEmail || '',
    patientEmail: bookingInput.patientEmail || '',
    patientMobility: patientCondition.mobility,
    chronicDiseases: patientCondition.chronicDiseases,
    specificDisease: patientCondition.specificDisease,
    patient_notes: computedPatientNotes,

    pickup_category: routeSnapshot.pickupCategory,
    pickup_instructions: routeSnapshot.pickupInstructions,
    pickup_coordinates: routeSnapshot.pickupCoords,
    pickup_confirmed_coords: routeSnapshot.pickupConfirmedCoords,
    destination_coordinates: routeSnapshot.destinationCoords,

    stop4_type: routeSnapshot.stop4Type,
    stop4_name: routeSnapshot.stop4Name,
    stop4_address: routeSnapshot.stop4Address,
    stop4_coordinates: routeSnapshot.stop4Coords,

    package_id: packageSnapshot.id,
    package_code: packageSnapshot.code,
    package_name: packageSnapshot.name,
    package_snapshot: packageSnapshot,
    pricing_snapshot: pricingSnapshot,
    route_snapshot: routeSnapshot,

    payment_status: bookingInput.paymentStatus || 'unpaid',
    payment_method: bookingInput.paymentMethod || 'cash',
    idempotency_key: key,

    version: 1,
    audit_trail: [
      {
        action: 'SUBMITTED',
        actor: bookingInput.patientName || 'Pelanggan',
        actorEmail: bookingInput.patientEmail || '',
        timestamp: new Date().toISOString(),
        notes: 'Permohonan tempahan baharu dihantar melalui aplikasi mudah alih.'
      }
    ],

    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  // Push to Supabase when configured; fall back to local/offline mode only when no backend is configured.
  const supabase = getSupabaseClient();
  if (supabase) {
    const insertRes = await insertBookingRowWithFallback(supabase, toBookingRow(newBooking));
    if (insertRes.ok) {
      const cleanSynced = { ...newBooking };
      delete cleanSynced._offlinePending;
      saveLocalBookingCache(cleanSynced, { force: true });
      broadcastSyncEvent('INSERT_BOOKING', cleanSynced);
      emitNewBookingNotifications(cleanSynced);
      return { success: true, data: cleanSynced };
    }

    const errDetail = insertRes.error?.message || 'Ralat pelayan';
    console.error('Supabase booking insert failed (queued for retry):', errDetail);
    saveLocalBookingCache({ ...newBooking, _offlinePending: true }, { force: true });
    return {
      success: false,
      remoteFailed: true,
      error: `Gagal menghantar tempahan ke pelayan HQ. Sila semak sambungan internet dan cuba lagi. (${errDetail})`,
      data: newBooking
    };
  }

  saveLocalBookingCache(newBooking);
  broadcastSyncEvent('INSERT_BOOKING', newBooking);
  emitNewBookingNotifications(newBooking);
  return { success: true, offline: true, data: newBooking };
}

/**
 * Persists a partial booking update to Supabase with automatic fallback
 * if audit_trail append-only guard or optional columns fail, and updates local cache.
 */
async function syncBookingUpdateToSupabase(invoiceNumber, updateFields, fallbackFields = null) {
  const supabase = getSupabaseClient();
  if (!supabase || !invoiceNumber) {
    return { synced: false, offline: !supabase, remoteRow: null };
  }

  try {
    const { data, error } = await supabase
      .from('ambulance_bookings')
      .update(updateFields)
      .eq('invoice_number', invoiceNumber)
      .select();

    if (!error) {
      const remoteRow = Array.isArray(data) && data[0] ? data[0] : null;
      if (remoteRow) saveLocalBookingCache(remoteRow, { force: true });
      return { synced: true, remoteRow };
    }

    console.warn(`[BookingSync] Supabase update failed for ${invoiceNumber}:`, error.message);

    // Retry without audit_trail / optional columns when guard trigger (42501) or schema mismatch occurs
    let retryPayload = fallbackFields ? { ...fallbackFields } : { ...updateFields };
    if (!fallbackFields && 'audit_trail' in retryPayload) {
      delete retryPayload.audit_trail;
    }

    if (Object.keys(retryPayload).length > 0) {
      const { data: retryData, error: retryErr } = await supabase
        .from('ambulance_bookings')
        .update(retryPayload)
        .eq('invoice_number', invoiceNumber)
        .select();

      if (!retryErr) {
        const remoteRow = Array.isArray(retryData) && retryData[0] ? retryData[0] : null;
        if (remoteRow) saveLocalBookingCache(remoteRow, { force: true });
        return { synced: true, retried: true, remoteRow };
      }
      console.warn(`[BookingSync] Fallback update also failed for ${invoiceNumber}:`, retryErr.message);
      return { synced: false, error: retryErr.message, remoteRow: null };
    }

    return { synced: false, error: error.message, remoteRow: null };
  } catch (err) {
    console.warn(`[BookingSync] Exception syncing update for ${invoiceNumber}:`, err.message);
    return { synced: false, error: err.message, remoteRow: null };
  }
}

/**
 * Admin: Approve Booking Request
 * Accepts the booking request (does NOT mean payment received or driver travelling).
 * Uses optimistic concurrency check.
 */
export async function approveBookingRequest({
  booking,
  adminUser = { name: 'Pegawai Operasi HQ', email: 'pengurus@alfarhain.my' },
  expectedVersion = null
}) {
  if (!booking) return { success: false, error: 'Tempahan tidak ditemui.' };

  const currentVersion = Number(booking.version || 1);
  if (expectedVersion !== null && currentVersion !== Number(expectedVersion)) {
    return {
      success: false,
      error: 'Konflik kemas kini: Rekod ini telah diubah suai oleh pentadbir lain. Sila muat semula halaman.'
    };
  }

  const updatedBooking = {
    ...booking,
    booking_status: 'approved',
    assignment_status: booking.plate_number ? 'assigned' : 'unassigned',
    status: 'Diluluskan / Menunggu agihan',
    approved_by: adminUser.name || 'Pegawai Operasi HQ',
    approved_at: new Date().toISOString(),
    version: currentVersion + 1,
    audit_trail: [
      ...(booking.audit_trail || []),
      {
        action: 'APPROVED',
        actor: adminUser.name,
        actorEmail: adminUser.email,
        timestamp: new Date().toISOString(),
        notes: 'Permohonan tempahan diluluskan oleh HQ. Sedia untuk agihan sumber.'
      }
    ],
    updated_at: new Date().toISOString()
  };

  saveLocalBookingCache(updatedBooking);
  broadcastSyncEvent('UPDATE_BOOKING', updatedBooking);

  createInAppNotification({
    bookingId: updatedBooking.id,
    bookingRef: updatedBooking.invoice_number,
    recipientEmail: updatedBooking.patient_email,
    recipientRole: 'customer',
    title: 'Tempahan Diluluskan',
    message: `Tempahan ${updatedBooking.invoice_number} telah disahkan oleh HQ. Skuad ambulans sedang diagihkan. Anda boleh membayar dalam talian di Profil > Rekod Perkhidmatan, atau bayar tunai semasa ambulans tiba.`,
    notificationType: 'BOOKING_APPROVED'
  });

  const syncRes = await syncBookingUpdateToSupabase(
    updatedBooking.invoice_number,
    {
      booking_status: updatedBooking.booking_status,
      assignment_status: updatedBooking.assignment_status,
      status: updatedBooking.status,
      approved_by: updatedBooking.approved_by,
      approved_at: updatedBooking.approved_at,
      version: updatedBooking.version,
      audit_trail: updatedBooking.audit_trail,
      updated_at: updatedBooking.updated_at
    },
    {
      booking_status: updatedBooking.booking_status,
      assignment_status: updatedBooking.assignment_status,
      status: updatedBooking.status,
      approved_by: updatedBooking.approved_by,
      approved_at: updatedBooking.approved_at,
      version: updatedBooking.version,
      updated_at: updatedBooking.updated_at
    }
  );

  return { success: true, data: updatedBooking, remoteSynced: syncRes.synced };
}

/**
 * Admin: Request Payment from Customer (Post-Approval)
 * Marks payment_requested = true, logs audit trail, broadcasts sync event,
 * and sends an in-app notification so the patient sees the payment prompt immediately.
 */
export async function requestBookingPayment({
  booking,
  adminUser = { name: 'Pegawai Operasi HQ', email: 'pengurus@alfarhain.my' }
}) {
  if (!booking) return { success: false, error: 'Tempahan tidak ditemui.' };

  const custStatus = deriveCustomerStatus(booking);
  if (custStatus.code === 'menunggu_kelulusan') {
    return {
      success: false,
      error: 'Sila luluskan tempahan ini terlebih dahulu sebelum meminta bayaran daripada pelanggan.'
    };
  }
  if (['ditolak', 'dibatalkan'].includes(custStatus.code)) {
    return {
      success: false,
      error: 'Tempahan yang ditolak atau dibatalkan tidak boleh diminta bayaran.'
    };
  }
  if ((booking.payment_status || booking.paymentStatus || 'unpaid').toLowerCase() === 'paid') {
    return {
      success: false,
      error: 'Tempahan ini telah pun dibayar.'
    };
  }

  const nowIso = new Date().toISOString();
  const currentVersion = Number(booking.version || 1);
  const amount = Number(booking.total_fare || booking.totalFare || 250.00);
  const inv = booking.invoice_number || booking.invoiceNumber;

  const updatedBooking = {
    ...booking,
    payment_requested: true,
    payment_requested_at: nowIso,
    version: currentVersion + 1,
    audit_trail: [
      ...(booking.audit_trail || []),
      {
        action: 'PAYMENT_REQUESTED',
        actor: adminUser.name || 'Pegawai Operasi HQ',
        actorEmail: adminUser.email || '',
        timestamp: nowIso,
        amount,
        notes: `Notis permintaan bayaran (RM${amount.toFixed(2)}) dihantar kepada pelanggan.`
      }
    ],
    updated_at: nowIso
  };

  saveLocalBookingCache(updatedBooking);
  broadcastSyncEvent('UPDATE_BOOKING', updatedBooking);

  createInAppNotification({
    bookingId: updatedBooking.id,
    bookingRef: inv,
    recipientEmail: updatedBooking.patient_email,
    recipientRole: 'customer',
    title: 'Permintaan Pembayaran Tempahan',
    message: `Tempahan ${inv} (RM${amount.toFixed(2)}) telah diluluskan oleh HQ. Sila klik "Bayar" di Profil > Rekod Perkhidmatan untuk membuat pembayaran dalam talian (FPX / DuitNow / Kad).`,
    notificationType: 'PAYMENT_REQUESTED'
  });

  const syncRes = await syncBookingUpdateToSupabase(
    inv,
    {
      payment_requested: true,
      payment_requested_at: nowIso,
      version: updatedBooking.version,
      audit_trail: updatedBooking.audit_trail,
      updated_at: updatedBooking.updated_at
    },
    {
      version: updatedBooking.version,
      audit_trail: updatedBooking.audit_trail,
      updated_at: updatedBooking.updated_at
    }
  );

  return { success: true, data: updatedBooking, remoteSynced: syncRes.synced };
}

/**
 * Admin: Reject Booking Request
 * Requires rejection reason, confirms action, records admin actor and timestamp.
 */
export async function rejectBookingRequest({
  booking,
  reason,
  adminUser = { name: 'Pegawai Operasi HQ', email: 'pengurus@alfarhain.my' },
  expectedVersion = null
}) {
  if (!booking) return { success: false, error: 'Tempahan tidak ditemui.' };
  if (!reason || !reason.trim()) {
    return { success: false, error: 'Sebab penolakan tempahan adalah wajib diisi.' };
  }

  const currentVersion = Number(booking.version || 1);
  if (expectedVersion !== null && currentVersion !== Number(expectedVersion)) {
    return {
      success: false,
      error: 'Konflik kemas kini: Rekod ini telah diubah suai oleh pentadbir lain. Sila muat semula halaman.'
    };
  }

  const updatedBooking = {
    ...booking,
    booking_status: 'rejected',
    trip_status: 'not_started',
    status: 'Ditolak',
    rejection_reason: reason.trim(),
    rejected_by: adminUser.name || 'Pegawai Operasi HQ',
    rejected_at: new Date().toISOString(),
    version: currentVersion + 1,
    audit_trail: [
      ...(booking.audit_trail || []),
      {
        action: 'REJECTED',
        actor: adminUser.name,
        actorEmail: adminUser.email,
        timestamp: new Date().toISOString(),
        reason: reason.trim()
      }
    ],
    updated_at: new Date().toISOString()
  };

  saveLocalBookingCache(updatedBooking);
  broadcastSyncEvent('UPDATE_BOOKING', updatedBooking);

  createInAppNotification({
    bookingId: updatedBooking.id,
    bookingRef: updatedBooking.invoice_number,
    recipientEmail: updatedBooking.patient_email,
    recipientRole: 'customer',
    title: 'Permohonan Tempahan Tidak Dapat Dipenuhi',
    message: `Permohonan tempahan ${updatedBooking.invoice_number} tidak dapat dipenuhi: ${reason.trim()}`,
    notificationType: 'BOOKING_REJECTED'
  });

  const syncRes = await syncBookingUpdateToSupabase(
    updatedBooking.invoice_number,
    {
      booking_status: updatedBooking.booking_status,
      status: updatedBooking.status,
      rejection_reason: updatedBooking.rejection_reason,
      rejected_by: updatedBooking.rejected_by,
      rejected_at: updatedBooking.rejected_at,
      version: updatedBooking.version,
      audit_trail: updatedBooking.audit_trail,
      updated_at: updatedBooking.updated_at
    },
    {
      booking_status: updatedBooking.booking_status,
      status: updatedBooking.status,
      rejection_reason: updatedBooking.rejection_reason,
      rejected_by: updatedBooking.rejected_by,
      rejected_at: updatedBooking.rejected_at,
      version: updatedBooking.version,
      updated_at: updatedBooking.updated_at
    }
  );

  return { success: true, data: updatedBooking, remoteSynced: syncRes.synced };
}

/**
 * Admin: Assign or Reassign Resources (Ambulance, Driver, Crew, Provider)
 * Performs conflict checking, atomic assignment, and updates driver task list.
 */
export async function assignBookingResources({
  booking,
  provider = { id: null, name: 'Al-Farhain AMC' },
  vehicle,
  driver,
  crew = [],
  reassignmentReason = '',
  adminUser = { name: 'Pegawai Operasi HQ', email: 'pengurus@alfarhain.my' },
  allBookings = []
}) {
  if (!booking) return { success: false, error: 'Tempahan tidak ditemui.' };
  if (!vehicle || !vehicle.plateNumber) {
    return { success: false, error: 'Sila pilih ambulans yang sah dan aktif.' };
  }
  if (!driver || !driver.name) {
    return { success: false, error: 'Sila pilih pemandu bertugas.' };
  }

  // Conflict Check
  const conflict = checkResourceConflicts({
    vehiclePlate: vehicle.plateNumber,
    driverId: driver.id || null,
    driverName: driver.name,
    scheduledTime: booking.scheduled_time || booking.scheduledTime,
    durationMin: 60,
    excludeBookingId: booking.id || booking.invoice_number,
    allBookings
  });

  if (conflict.hasConflict) {
    return { success: false, error: conflict.reason };
  }

  const isReassignment = Boolean(booking.plate_number && booking.plate_number !== vehicle.plateNumber);
  const oldResources = isReassignment ? {
    plate: booking.plate_number,
    driver: booking.driver_name,
    provider: booking.assigned_provider_name
  } : null;

  const currentVersion = Number(booking.version || 1);

  const updatedBooking = {
    ...booking,
    booking_status: 'approved',
    assignment_status: 'assigned',
    assigned_provider_id: provider.id || null,
    assigned_provider_name: provider.name || 'Al-Farhain AMC',
    assigned_vehicle_id: vehicle.id || null,
    plate_number: vehicle.plateNumber,
    assigned_driver_id: driver.id || null,
    driver_name: driver.name,
    contact_phone: driver.phone || booking.contact_phone || '013-914 7606',
    assigned_crew: Array.isArray(crew) ? crew : [],
    status: 'Dispatched',
    assigned_by: adminUser.name,
    assigned_at: new Date().toISOString(),
    version: currentVersion + 1,
    audit_trail: [
      ...(booking.audit_trail || []),
      {
        action: isReassignment ? 'REASSIGNED' : 'ASSIGNED',
        actor: adminUser.name,
        actorEmail: adminUser.email,
        timestamp: new Date().toISOString(),
        oldResources,
        newResources: { plate: vehicle.plateNumber, driver: driver.name, provider: provider.name },
        reason: reassignmentReason || 'Agihan sumber oleh pusat operasi HQ.'
      }
    ],
    updated_at: new Date().toISOString()
  };

  saveLocalBookingCache(updatedBooking);
  broadcastSyncEvent('UPDATE_BOOKING', updatedBooking);

  // Notify assigned driver
  createInAppNotification({
    bookingId: updatedBooking.id,
    bookingRef: updatedBooking.invoice_number,
    recipientEmail: driver.email || driver.phone || 'driver@alfarhain.my',
    recipientRole: 'driver',
    title: 'Tugasan Baharu Diagihkan',
    message: `Anda ditugaskan bagi tempahan ${updatedBooking.invoice_number} (${updatedBooking.origin_name} → ${updatedBooking.destination_name}). Kenderaan: ${vehicle.plateNumber}.`,
    notificationType: 'TASK_ASSIGNED'
  });

  // Notify customer
  createInAppNotification({
    bookingId: updatedBooking.id,
    bookingRef: updatedBooking.invoice_number,
    recipientEmail: updatedBooking.patient_email,
    recipientRole: 'customer',
    title: 'Ambulans & Krew Diagihkan',
    message: `Ambulans ${vehicle.plateNumber} bersama ${driver.name} telah diagihkan untuk tempahan anda.`,
    notificationType: 'RESOURCES_ASSIGNED'
  });

  const assignFields = {
    booking_status: updatedBooking.booking_status,
    assignment_status: updatedBooking.assignment_status,
    assigned_provider_id: updatedBooking.assigned_provider_id,
    assigned_provider_name: updatedBooking.assigned_provider_name,
    assigned_vehicle_id: updatedBooking.assigned_vehicle_id,
    plate_number: updatedBooking.plate_number,
    assigned_driver_id: updatedBooking.assigned_driver_id,
    driver_name: updatedBooking.driver_name,
    contact_phone: updatedBooking.contact_phone,
    assigned_crew: updatedBooking.assigned_crew,
    status: updatedBooking.status,
    assigned_by: updatedBooking.assigned_by,
    assigned_at: updatedBooking.assigned_at,
    version: updatedBooking.version,
    audit_trail: updatedBooking.audit_trail,
    updated_at: updatedBooking.updated_at
  };
  const assignFallback = { ...assignFields };
  delete assignFallback.audit_trail;

  const syncRes = await syncBookingUpdateToSupabase(updatedBooking.invoice_number, assignFields, assignFallback);

  return { success: true, data: updatedBooking, remoteSynced: syncRes.synced };
}

/**
 * Driver / Admin: Update Trip Progress
 * Enforces valid transition pipeline:
 * not_started -> en_route_pickup -> arrived_pickup -> en_route_destination -> completed.
 * Respects return-trip workflow before completing.
 */
export async function updateTripProgress({
  booking,
  nextTripStatus,
  actor = { name: 'Pemandu Bertugas', role: 'driver' },
  notes = '',
  hasReturnTrip = false,
  returnCompleted = false
}) {
  if (!booking) return { success: false, error: 'Tempahan tidak ditemui.' };

  const validSequence = {
    not_started: ['en_route_pickup'],
    en_route_pickup: ['arrived_pickup'],
    arrived_pickup: ['en_route_destination'],
    en_route_destination: ['completed']
  };

  const currentStatus = (booking.trip_status || 'not_started').toLowerCase();
  const allowed = validSequence[currentStatus] || [];

  if (!allowed.includes(nextTripStatus) && nextTripStatus !== currentStatus) {
    return {
      success: false,
      error: `Peralihan status tidak sah: Tidak boleh beralih dari '${currentStatus}' terus ke '${nextTripStatus}'.`
    };
  }

  // Multi-destination check: Cannot mark completed at first destination if return trip pending
  if (nextTripStatus === 'completed' && hasReturnTrip && !returnCompleted) {
    return {
      success: false,
      error: 'Tugasan ini mempunyai pusingan hantar pulang (dua hala). Sila lengkapkan perjalanan pulang sebelum menandakan selesai.'
    };
  }

  const legacyStatusMap = {
    en_route_pickup: 'Menuju lokasi',
    arrived_pickup: 'Di lokasi',
    en_route_destination: 'Menuju hospital',
    completed: 'Selesai'
  };

  const currentVersion = Number(booking.version || 1);
  const updatedBooking = {
    ...booking,
    trip_status: nextTripStatus,
    status: legacyStatusMap[nextTripStatus] || nextTripStatus,
    completed_at: nextTripStatus === 'completed' ? new Date().toISOString() : booking.completed_at,
    version: currentVersion + 1,
    audit_trail: [
      ...(booking.audit_trail || []),
      {
        action: `TRIP_${nextTripStatus.toUpperCase()}`,
        actor: actor.name,
        actorRole: actor.role,
        timestamp: new Date().toISOString(),
        notes: notes || `Status perjalanan dikemas kini kepada ${nextTripStatus}.`
      }
    ],
    updated_at: new Date().toISOString()
  };

  saveLocalBookingCache(updatedBooking);
  broadcastSyncEvent('UPDATE_BOOKING', updatedBooking);

  if (nextTripStatus === 'en_route_pickup') {
    createInAppNotification({
      bookingId: updatedBooking.id,
      bookingRef: updatedBooking.invoice_number,
      recipientEmail: updatedBooking.patient_email,
      recipientRole: 'customer',
      title: 'Ambulans Sedang Menuju Ke Lokasi',
      message: `Ambulans ${updatedBooking.plate_number} telah bertolak dan sedang menuju ke lokasi pengambilan anda.`,
      notificationType: 'AMBULANCE_EN_ROUTE'
    });
  } else if (nextTripStatus === 'completed') {
    createInAppNotification({
      bookingId: updatedBooking.id,
      bookingRef: updatedBooking.invoice_number,
      recipientEmail: updatedBooking.patient_email,
      recipientRole: 'customer',
      title: 'Perjalanan Selesai',
      message: `Tugasan ambulans bagi rujukan ${updatedBooking.invoice_number} telah selesai dengan selamat. Terima kasih kerana menggunakan Al-Farhain AMC.`,
      notificationType: 'TRIP_COMPLETED'
    });
  }

  const syncRes = await syncBookingUpdateToSupabase(
    updatedBooking.invoice_number,
    {
      trip_status: updatedBooking.trip_status,
      status: updatedBooking.status,
      completed_at: updatedBooking.completed_at,
      version: updatedBooking.version,
      audit_trail: updatedBooking.audit_trail,
      updated_at: updatedBooking.updated_at
    },
    {
      trip_status: updatedBooking.trip_status,
      status: updatedBooking.status,
      completed_at: updatedBooking.completed_at,
      version: updatedBooking.version,
      updated_at: updatedBooking.updated_at
    }
  );

  return { success: true, data: updatedBooking, remoteSynced: syncRes.synced };
}

/**
 * Customer Cancellation
 * - Pending booking: direct cancellation.
 * - Approved booking: creates cancellation request for admin review.
 */
export async function customerCancelOrRequestBooking({
  booking,
  reason,
  customerEmail
}) {
  if (!booking) return { success: false, error: 'Tempahan tidak ditemui.' };
  if (!reason || !reason.trim()) {
    return { success: false, error: 'Sila nyatakan sebab pembatalan.' };
  }

  const isPending = (booking.booking_status || '').toLowerCase() === 'pending_approval';
  const currentVersion = Number(booking.version || 1);

  if (isPending) {
    // Direct cancel
    const updated = {
      ...booking,
      booking_status: 'cancelled',
      status: 'Dibatalkan',
      cancellation_reason: reason.trim(),
      version: currentVersion + 1,
      audit_trail: [
        ...(booking.audit_trail || []),
        {
          action: 'CANCELLED_BY_CUSTOMER',
          actor: customerEmail || booking.patient_name || 'Pelanggan',
          timestamp: new Date().toISOString(),
          reason: reason.trim()
        }
      ],
      updated_at: new Date().toISOString()
    };

    saveLocalBookingCache(updated);
    broadcastSyncEvent('UPDATE_BOOKING', updated);

    createInAppNotification({
      bookingId: updated.id,
      bookingRef: updated.invoice_number,
      recipientEmail: 'admin@alfarhain.my',
      recipientRole: 'admin',
      title: 'Tempahan Dibatalkan oleh Pelanggan',
      message: `Tempahan ${updated.invoice_number} telah dibatalkan oleh pemohon: ${reason.trim()}`,
      notificationType: 'BOOKING_CANCELLED'
    });

    const syncRes = await syncBookingUpdateToSupabase(
      updated.invoice_number,
      {
        booking_status: updated.booking_status,
        status: updated.status,
        cancellation_reason: updated.cancellation_reason,
        version: updated.version,
        audit_trail: updated.audit_trail,
        updated_at: updated.updated_at
      },
      {
        booking_status: updated.booking_status,
        status: updated.status,
        cancellation_reason: updated.cancellation_reason,
        version: updated.version,
        updated_at: updated.updated_at
      }
    );

    return { success: true, directCancelled: true, data: updated, remoteSynced: syncRes.synced };
  } else {
    // Approved booking: request review from admin desk
    const updated = {
      ...booking,
      cancellation_requested: true,
      cancellation_request_reason: reason.trim(),
      cancellation_request_at: new Date().toISOString(),
      version: currentVersion + 1,
      audit_trail: [
        ...(booking.audit_trail || []),
        {
          action: 'CANCELLATION_REQUESTED',
          actor: customerEmail || booking.patient_name || 'Pelanggan',
          timestamp: new Date().toISOString(),
          reason: reason.trim()
        }
      ],
      updated_at: new Date().toISOString()
    };

    saveLocalBookingCache(updated);
    broadcastSyncEvent('UPDATE_BOOKING', updated);

    createInAppNotification({
      bookingId: updated.id,
      bookingRef: updated.invoice_number,
      recipientEmail: 'admin@alfarhain.my',
      recipientRole: 'admin',
      title: 'Permohonan Pembatalan Perlu Semakan',
      message: `Pelanggan memohon pembatalan tempahan disahkan ${updated.invoice_number}. Sebab: ${reason.trim()}`,
      notificationType: 'CANCELLATION_REQUESTED'
    });

    const syncRes = await syncBookingUpdateToSupabase(
      updated.invoice_number,
      {
        cancellation_requested: true,
        cancellation_request_reason: updated.cancellation_request_reason,
        cancellation_request_at: updated.cancellation_request_at,
        version: updated.version,
        audit_trail: updated.audit_trail,
        updated_at: updated.updated_at
      },
      {
        cancellation_requested: true,
        cancellation_request_reason: updated.cancellation_request_reason,
        cancellation_request_at: updated.cancellation_request_at,
        version: updated.version,
        updated_at: updated.updated_at
      }
    );

    return {
      success: true,
      directCancelled: false,
      message: 'Permohonan pembatalan anda telah dihantar ke HQ untuk semakan pengesahan.',
      data: updated,
      remoteSynced: syncRes.synced
    };
  }
}

/**
 * Customer Rescheduling Request
 */
export async function customerRequestReschedule({
  booking,
  newTime,
  newScheduledTime,
  reason,
  customerEmail
}) {
  const targetTime = newTime || newScheduledTime;
  if (!booking) return { success: false, error: 'Tempahan tidak ditemui.' };
  if (!targetTime) return { success: false, error: 'Sila pilih masa baharu.' };

  const currentVersion = Number(booking.version || 1);
  const updated = {
    ...booking,
    reschedule_requested: true,
    reschedule_request_time: new Date(targetTime).toISOString(),
    reschedule_request_at: new Date().toISOString(),
    version: currentVersion + 1,
    audit_trail: [
      ...(booking.audit_trail || []),
      {
        action: 'RESCHEDULE_REQUESTED',
        actor: customerEmail || booking.patient_name || 'Pelanggan',
        timestamp: new Date().toISOString(),
        newTime: new Date(targetTime).toISOString(),
        reason: reason || 'Permohonan jadual semula oleh pelanggan.'
      }
    ],
    updated_at: new Date().toISOString()
  };

  saveLocalBookingCache(updated);
  broadcastSyncEvent('UPDATE_BOOKING', updated);

  createInAppNotification({
    bookingId: updated.id,
    bookingRef: updated.invoice_number,
    recipientEmail: 'admin@alfarhain.my',
    recipientRole: 'admin',
    title: 'Permohonan Jadual Semula',
    message: `Tempahan ${updated.invoice_number} memohon anjakan masa ke ${new Date(targetTime).toLocaleString('ms-MY')}.`,
    notificationType: 'RESCHEDULE_REQUESTED'
  });

  const syncRes = await syncBookingUpdateToSupabase(
    updated.invoice_number,
    {
      reschedule_requested: true,
      reschedule_request_time: updated.reschedule_request_time,
      reschedule_request_at: updated.reschedule_request_at,
      version: updated.version,
      audit_trail: updated.audit_trail,
      updated_at: updated.updated_at
    },
    {
      reschedule_requested: true,
      reschedule_request_time: updated.reschedule_request_time,
      reschedule_request_at: updated.reschedule_request_at,
      version: updated.version,
      updated_at: updated.updated_at
    }
  );

  return {
    success: true,
    message: 'Permohonan anjakan masa telah dihantar ke pegawai operasi HQ.',
    data: updated,
    remoteSynced: syncRes.synced
  };
}

/**
 * Admin: Mark Cash Booking Paid and Persist Remotely
 * Note: Does NOT send paid_amount or paid_at to Supabase because v_staff_locked
 * trigger protects those settlement columns from client-side writes.
 */
export async function markBookingCashPaid({
  booking,
  adminUser = { name: 'Pegawai Operasi HQ', email: 'pengurus@alfarhain.my' }
}) {
  if (!booking) return { success: false, error: 'Tempahan tidak ditemui.' };
  if ((booking.payment_status || booking.paymentStatus || '').toLowerCase() === 'paid') {
    return { success: false, error: 'Tempahan ini telah pun ditandakan dibayar.' };
  }

  const nowIso = new Date().toISOString();
  const inv = booking.invoice_number || booking.invoiceNumber;
  const amount = Number(booking.total_fare || booking.totalFare || 250.00);
  const currentVersion = Number(booking.version || 1);

  const updated = {
    ...booking,
    payment_status: 'paid',
    payment_method: 'cash',
    paid_amount: amount,
    version: currentVersion + 1,
    updated_at: nowIso,
    audit_trail: [
      ...(booking.audit_trail || []),
      {
        action: 'PAYMENT_RECEIVED_CASH',
        actor: adminUser.name || 'Pegawai Operasi HQ',
        actorEmail: adminUser.email || '',
        timestamp: nowIso,
        amount,
        notes: 'Bayaran tunai disahkan diterima oleh HQ.'
      }
    ]
  };

  saveLocalBookingCache(updated);
  broadcastSyncEvent('UPDATE_BOOKING', updated);

  createInAppNotification({
    bookingId: updated.id,
    bookingRef: inv,
    recipientEmail: updated.patient_email,
    recipientRole: 'customer',
    title: 'Bayaran Tunai Disahkan',
    message: `Bayaran tunai RM${amount.toFixed(2)} bagi tempahan ${inv} telah disahkan oleh HQ.`,
    notificationType: 'PAYMENT_RECEIVED_CASH'
  });

  const syncRes = await syncBookingUpdateToSupabase(
    inv,
    {
      payment_status: 'paid',
      payment_method: 'cash',
      version: updated.version,
      audit_trail: updated.audit_trail,
      updated_at: updated.updated_at
    },
    {
      payment_status: 'paid',
      payment_method: 'cash',
      version: updated.version,
      updated_at: updated.updated_at
    }
  );

  return { success: true, data: updated, remoteSynced: syncRes.synced };
}

/**
 * Admin: Approve Customer Reschedule Request and Persist Remotely
 */
export async function approveRescheduleRequest({
  booking,
  adminUser = { name: 'Pegawai Operasi HQ', email: 'pengurus@alfarhain.my' }
}) {
  if (!booking) return { success: false, error: 'Tempahan tidak ditemui.' };

  const newScheduledTime = booking.reschedule_request_time || booking.scheduled_time;
  if (!newScheduledTime) {
    return { success: false, error: 'Tiada masa anjakan baharu untuk diluluskan.' };
  }

  const nowIso = new Date().toISOString();
  const inv = booking.invoice_number || booking.invoiceNumber;
  const currentVersion = Number(booking.version || 1);

  const updated = {
    ...booking,
    is_scheduled: true,
    scheduled_time: newScheduledTime,
    scheduledTime: newScheduledTime,
    reschedule_requested: false,
    version: currentVersion + 1,
    updated_at: nowIso,
    audit_trail: [
      ...(booking.audit_trail || []),
      {
        action: 'RESCHEDULE_APPROVED',
        actor: adminUser.name || 'Pegawai Operasi HQ',
        actorEmail: adminUser.email || '',
        timestamp: nowIso,
        newScheduledTime
      }
    ]
  };

  saveLocalBookingCache(updated);
  broadcastSyncEvent('UPDATE_BOOKING', updated);

  createInAppNotification({
    bookingId: updated.id,
    bookingRef: inv,
    recipientEmail: updated.patient_email,
    recipientRole: 'customer',
    title: 'Anjakan Masa Diluluskan',
    message: `Permohonan anjakan masa bagi tempahan ${inv} ke ${new Date(newScheduledTime).toLocaleString('ms-MY')} telah diluluskan.`,
    notificationType: 'RESCHEDULE_APPROVED'
  });

  const syncRes = await syncBookingUpdateToSupabase(
    inv,
    {
      scheduled_time: updated.scheduled_time,
      is_scheduled: true,
      reschedule_requested: false,
      version: updated.version,
      audit_trail: updated.audit_trail,
      updated_at: updated.updated_at
    },
    {
      scheduled_time: updated.scheduled_time,
      is_scheduled: true,
      reschedule_requested: false,
      version: updated.version,
      updated_at: updated.updated_at
    }
  );

  return { success: true, data: updated, remoteSynced: syncRes.synced };
}

/**
 * Admin: Approve Customer Cancellation Request and Persist Remotely
 */
export async function approveCancellationRequest({
  booking,
  adminUser = { name: 'Pegawai Operasi HQ', email: 'pengurus@alfarhain.my' }
}) {
  if (!booking) return { success: false, error: 'Tempahan tidak ditemui.' };

  const nowIso = new Date().toISOString();
  const inv = booking.invoice_number || booking.invoiceNumber;
  const currentVersion = Number(booking.version || 1);
  const cancelReason = `Dibatalkan atas permohonan pelanggan: ${booking.cancellation_request_reason || ''}`.trim();

  const updated = {
    ...booking,
    booking_status: 'cancelled',
    trip_status: 'not_started',
    status: 'Dibatalkan',
    cancellation_requested: false,
    cancellation_reason: cancelReason,
    version: currentVersion + 1,
    updated_at: nowIso,
    audit_trail: [
      ...(booking.audit_trail || []),
      {
        action: 'CANCELLATION_APPROVED',
        actor: adminUser.name || 'Pegawai Operasi HQ',
        actorEmail: adminUser.email || '',
        timestamp: nowIso,
        reason: cancelReason
      }
    ]
  };

  saveLocalBookingCache(updated);
  broadcastSyncEvent('UPDATE_BOOKING', updated);

  createInAppNotification({
    bookingId: updated.id,
    bookingRef: inv,
    recipientEmail: updated.patient_email,
    recipientRole: 'customer',
    title: 'Permohonan Pembatalan Diluluskan',
    message: `Tempahan ${inv} telah dibatalkan mengikut permohonan anda.`,
    notificationType: 'BOOKING_CANCELLED'
  });

  const syncRes = await syncBookingUpdateToSupabase(
    inv,
    {
      booking_status: 'cancelled',
      status: 'Dibatalkan',
      cancellation_requested: false,
      cancellation_reason: cancelReason,
      version: updated.version,
      audit_trail: updated.audit_trail,
      updated_at: updated.updated_at
    },
    {
      booking_status: 'cancelled',
      status: 'Dibatalkan',
      cancellation_requested: false,
      cancellation_reason: cancelReason,
      version: updated.version,
      updated_at: updated.updated_at
    }
  );

  return { success: true, data: updated, remoteSynced: syncRes.synced };
}

/**
 * Admin: Permanently Delete a Booking Record
 * Deletes from Supabase via authenticated /api/booking/manage (service_role) when backend
 * is active, removes from local cache, and broadcasts DELETE_BOOKING across portals.
 */
export async function deleteBookingRecord({ booking, adminUser = null } = {}) {
  if (!booking) return { success: false, error: 'Tempahan tidak ditemui.' };

  const inv = String(booking.invoice_number || booking.invoiceNumber || '').trim();
  const bookingId = booking.id || null;
  if (!inv && !bookingId) {
    return { success: false, error: 'Rujukan tempahan tidak sah untuk dipadamkan.' };
  }

  let remoteSynced = false;
  const supabase = getSupabaseClient();

  if (supabase) {
    let apiUnavailable = false;
    try {
      const headers = {
        'Content-Type': 'application/json',
        ...(await getAuthHeaders())
      };
      const resp = await fetch('/api/booking/manage', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'DELETE_BOOKING',
          payload: {
            invoiceNumber: inv || undefined,
            id: bookingId || undefined,
            adminEmail: adminUser?.email || undefined,
            booking: {
              id: bookingId,
              invoice_number: inv,
              hub_id: booking.hub_id || booking.hubId || null
            }
          }
        })
      });

      const json = await resp.json().catch(() => null);
      if (resp.ok && json?.success) {
        remoteSynced = !json.offline;
      } else if (resp.status === 401 || resp.status === 403) {
        return {
          success: false,
          error: json?.error || 'Anda tidak mempunyai kebenaran untuk memadam tempahan ini.'
        };
      } else if (resp.status === 404 || resp.status >= 500) {
        apiUnavailable = true;
      } else {
        return {
          success: false,
          error: json?.error || 'Gagal memadam tempahan daripada pelayan.'
        };
      }
    } catch (_) {
      apiUnavailable = true;
    }

    if (!remoteSynced && apiUnavailable) {
      try {
        let delQuery = supabase.from('ambulance_bookings').delete();
        delQuery = bookingId ? delQuery.eq('id', bookingId) : delQuery.eq('invoice_number', inv);
        const { data: delRows, error: delErr } = await delQuery.select('id');
        if (!delErr && Array.isArray(delRows) && delRows.length > 0) {
          remoteSynced = true;
        } else if (!booking._offlinePending) {
          return {
            success: false,
            error: delErr?.message || 'Gagal memadam tempahan daripada pelayan. Sila semak sambungan & log masuk pentadbir.'
          };
        }
      } catch (err) {
        if (!booking._offlinePending) {
          return {
            success: false,
            error: err?.message || 'Gagal menghubungi pelayan untuk memadam tempahan.'
          };
        }
      }
    }
  }

  removeLocalBookingFromCache(booking);
  broadcastSyncEvent('DELETE_BOOKING', {
    id: bookingId,
    invoice_number: inv || undefined,
    invoiceNumber: inv || undefined
  });

  return {
    success: true,
    remoteSynced,
    data: { id: bookingId, invoice_number: inv || null }
  };
}

/**
 * Calculates Admin Dashboard KPI Counts strictly within authorized branch/company scope.
 */
export function calculateAdminDashboardKpis(bookings = [], branchFilter = 'all') {
  let list = Array.isArray(bookings) ? bookings : [];

  if (branchFilter && branchFilter !== 'all') {
    list = list.filter(b => (b.hub_id || b.hubId || '').toLowerCase() === branchFilter.toLowerCase());
  }

  let pendingApproval = 0;
  let approved = 0;
  let ongoing = 0;
  let completedToday = 0;

  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  list.forEach(b => {
    const custStatus = deriveCustomerStatus(b);

    if (custStatus.code === 'menunggu_kelulusan') {
      pendingApproval++;
    } else if (['menunggu_agihan', 'ditugaskan', 'dijadualkan'].includes(custStatus.code)) {
      approved++;
    } else if (['menuju_pengambilan', 'tiba_pengambilan', 'menuju_destinasi'].includes(custStatus.code)) {
      ongoing++;
    } else if (custStatus.code === 'selesai') {
      const compDateStr = b.completed_at || b.updated_at || b.created_at || '';
      if (compDateStr.startsWith(todayStr)) {
        completedToday++;
      }
    }
  });

  return {
    pendingApproval,
    approved,
    ongoing,
    completedToday,
    totalRecords: list.length
  };
}

/**
 * Filter and paginate bookings for Admin / Customer views.
 */
export function filterBookingsList(bookings = [], {
  tab = 'all', // 'aktif' | 'sejarah' | 'all'
  search = '',
  branch = 'all',
  bookingStatus = 'all',
  paymentStatus = 'all',
  provider = 'all',
  startDate = null,
  endDate = null,
  sortBy = 'date_desc' // 'date_desc' | 'date_asc' | 'schedule_asc'
} = {}) {
  let filtered = [...bookings];

  // 1. Tab Filter
  if (tab === 'menunggu_kelulusan') {
    filtered = filtered.filter(b => deriveCustomerStatus(b).code === 'menunggu_kelulusan');
  } else if (tab === 'menunggu_agihan') {
    filtered = filtered.filter(b => deriveCustomerStatus(b).code === 'menunggu_agihan');
  } else if (tab === 'sedang_misi') {
    filtered = filtered.filter(b => {
      const s = deriveCustomerStatus(b).code;
      return ['menuju_pengambilan', 'tiba_pengambilan', 'menuju_destinasi'].includes(s);
    });
  } else if (tab === 'aktif') {
    filtered = filtered.filter(b => {
      const s = deriveCustomerStatus(b).code;
      return ['menunggu_kelulusan', 'menunggu_agihan', 'ditugaskan', 'dijadualkan', 'menuju_pengambilan', 'tiba_pengambilan', 'menuju_destinasi'].includes(s);
    });
  } else if (tab === 'selesai') {
    filtered = filtered.filter(b => deriveCustomerStatus(b).code === 'selesai');
  } else if (tab === 'batal_tolak') {
    filtered = filtered.filter(b => {
      const s = deriveCustomerStatus(b).code;
      return ['ditolak', 'dibatalkan'].includes(s);
    });
  } else if (tab === 'sejarah') {
    filtered = filtered.filter(b => {
      const s = deriveCustomerStatus(b).code;
      return ['selesai', 'ditolak', 'dibatalkan'].includes(s);
    });
  }

  // 2. Search Query (Reference, Patient Name, Phone, Locations)
  if (search && search.trim()) {
    const q = search.toLowerCase().trim();
    filtered = filtered.filter(b => {
      const ref = (b.invoice_number || b.invoiceNumber || '').toLowerCase();
      const patient = (b.patient_name || b.patientName || '').toLowerCase();
      const phone = (b.patient_phone || b.patientPhone || '').toLowerCase();
      const origin = (b.origin_name || b.originName || '').toLowerCase();
      const dest = (b.destination_name || b.destinationName || '').toLowerCase();
      const plate = (b.plate_number || b.plateNumber || '').toLowerCase();
      return ref.includes(q) || patient.includes(q) || phone.includes(q) || origin.includes(q) || dest.includes(q) || plate.includes(q);
    });
  }

  // 3. Branch Filter
  if (branch && branch !== 'all') {
    filtered = filtered.filter(b => (b.hub_id || b.hubId || '').toLowerCase() === branch.toLowerCase());
  }

  // 4. Status Filter
  if (bookingStatus && bookingStatus !== 'all') {
    filtered = filtered.filter(b => {
      const s = deriveCustomerStatus(b).code;
      return s === bookingStatus.toLowerCase();
    });
  }

  // 5. Payment Status Filter
  if (paymentStatus && paymentStatus !== 'all') {
    filtered = filtered.filter(b => (b.payment_status || b.paymentStatus || 'unpaid').toLowerCase() === paymentStatus.toLowerCase());
  }

  // 6. Provider Filter
  if (provider && provider !== 'all') {
    filtered = filtered.filter(b => {
      const p = (b.assigned_provider_name || b.assignedProviderName || 'al-farhain').toLowerCase();
      return p.includes(provider.toLowerCase());
    });
  }

  // 7. Date Range Filter
  if (startDate) {
    const startMs = new Date(startDate).getTime();
    filtered = filtered.filter(b => new Date(b.created_at || b.scheduled_time).getTime() >= startMs);
  }
  if (endDate) {
    const endMs = new Date(endDate).getTime();
    filtered = filtered.filter(b => new Date(b.created_at || b.scheduled_time).getTime() <= endMs);
  }

  // 8. Sorting
  filtered.sort((a, b) => {
    if (sortBy === 'schedule_asc') {
      const timeA = new Date(a.scheduled_time || a.created_at).getTime();
      const timeB = new Date(b.scheduled_time || b.created_at).getTime();
      return timeA - timeB;
    }
    const timeA = new Date(a.created_at || 0).getTime();
    const timeB = new Date(b.created_at || 0).getTime();
    return timeB - timeA;
  });

  return filtered;
}

/**
 * In-App Notifications Service
 */
export function createInAppNotification({
  bookingId = null,
  bookingRef = '',
  recipientEmail,
  recipientRole = 'customer',
  title,
  message,
  notificationType = 'GENERAL'
}) {
  const notif = {
    id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }),
    // booking_id is a UUID foreign key; a human reference (AMC-...) would be rejected.
    booking_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(bookingId || '')) ? bookingId : null,
    booking_ref: bookingRef || '-',
    recipient_email: (recipientEmail || 'all').toLowerCase().trim(),
    recipient_role: recipientRole,
    title,
    message,
    notification_type: notificationType,
    is_read: false,
    created_at: new Date().toISOString()
  };

  try {
    const raw = localStorage.getItem('amc_notifications');
    const list = raw ? JSON.parse(raw) : [];
    list.unshift(notif);
    localStorage.setItem('amc_notifications', JSON.stringify(list.slice(0, 100)));
  } catch (e) {}

  const supabase = getSupabaseClient();
  if (supabase) {
    supabase.from('booking_notifications').insert([notif]).then(() => {}).catch(() => {});
  }

  return notif;
}

export function getInAppNotifications({ email = '', role = 'customer' } = {}) {
  try {
    const raw = localStorage.getItem('amc_notifications');
    const list = raw ? JSON.parse(raw) : [];
    const cleanEmail = email.toLowerCase().trim();

    return list.filter(n => {
      if (role === 'admin' && n.recipient_role === 'admin') return true;
      if (n.recipient_email === 'all') return true;
      if (cleanEmail && n.recipient_email === cleanEmail) return true;
      return false;
    });
  } catch {
    return [];
  }
}

export function markNotificationAsRead(notifId) {
  try {
    const raw = localStorage.getItem('amc_notifications');
    if (!raw) return;
    const list = JSON.parse(raw);
    const item = list.find(n => n.id === notifId);
    if (item) item.is_read = true;
    localStorage.setItem('amc_notifications', JSON.stringify(list));
  } catch (e) {}
}

