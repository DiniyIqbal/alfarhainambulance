// Supabase Client & Database Services for Al-Farhain AMC Ambulance System
import { createClient } from '@supabase/supabase-js';

// Default / Stored Credentials
let clientInstance = null;

const META_ENV = (typeof import.meta !== 'undefined' && import.meta.env) ? import.meta.env : {};

/**
 * Demo mode: 1-click demo accounts, local mock users and the in-app Supabase
 * config override. Enabled ONLY on the local dev server, or when a build
 * explicitly sets VITE_ENABLE_DEMO=true (e.g. a sales demo deployment that
 * is NOT connected to the production database).
 * Real data is protected by RLS regardless of this flag.
 */
export const DEMO_MODE = Boolean(META_ENV.DEV) || META_ENV.VITE_ENABLE_DEMO === 'true';

const OPERATIONAL_CACHE_KEYS = [
  'amc_all_bookings',
  'amc_local_bookings',
  'amc_active_invoice',
  'amc_notifications',
  'amc_last_sync_event',
  'amc_partner_trip_offers_v1',
  'amc_partner_commission_ledger_v1',
  'amc_partner_settlement_batches_v1',
  'amc_partner_financial_adjustments_v1',
  'amc_partner_audit_logs_v1'
];

/**
 * Clears all local booking, trip, notification, and partner trip caches
 * while preserving user accounts, passwords, avatars, auth sessions, and settings.
 */
export function clearOperationalLocalCaches() {
  if (typeof localStorage === 'undefined') return;
  try {
    OPERATIONAL_CACHE_KEYS.forEach((key) => localStorage.removeItem(key));
  } catch (e) {
    console.warn('Notice clearing operational caches:', e);
  }
}

// One-time clean slate wipe for manual testing (runs once per browser, preserves all user accounts)
const CLEAN_SLATE_MARKER = 'amc_clean_slate_2026_11_30';
if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
  try {
    if (!localStorage.getItem(CLEAN_SLATE_MARKER)) {
      clearOperationalLocalCaches();
      localStorage.setItem(CLEAN_SLATE_MARKER, new Date().toISOString());
    }
  } catch (_) {}
}

export function getStoredSupabaseConfig() {
  const procEnv = (typeof process !== 'undefined' && process.env) ? process.env : {};

  const envUrl = META_ENV.VITE_SUPABASE_URL || procEnv.VITE_SUPABASE_URL || '';
  const envKey = META_ENV.VITE_SUPABASE_ANON_KEY || META_ENV.VITE_SUPABASE_PUBLISHABLE_KEY ||
                 procEnv.VITE_SUPABASE_ANON_KEY || procEnv.VITE_SUPABASE_PUBLISHABLE_KEY || '';

  // The localStorage override lets anyone point the app at another backend;
  // only honour it in demo/dev builds.
  let localUrl = '';
  let localKey = '';
  if (DEMO_MODE && typeof localStorage !== 'undefined') {
    localUrl = localStorage.getItem('amc_supabase_url') || '';
    localKey = localStorage.getItem('amc_supabase_anon_key') || '';
  }

  const url = localUrl || envUrl;
  const anonKey = localKey || envKey;

  return { url: url.trim(), anonKey: anonKey.trim() };
}

export function isSupabaseConfigured() {
  const { url, anonKey } = getStoredSupabaseConfig();
  return Boolean(url && anonKey && url.startsWith('http') && !url.includes('your-project-id'));
}

export function getSupabaseClient() {
  if (clientInstance) return clientInstance;

  const { url, anonKey } = getStoredSupabaseConfig();
  if (!url || !anonKey || !url.startsWith('http')) {
    return null;
  }

  try {
    clientInstance = createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true
      }
    });

    if (clientInstance.auth && typeof clientInstance.auth.onAuthStateChange === 'function') {
      clientInstance.auth.onAuthStateChange((event, session) => {
        try {
          const token = session?.access_token || '';
          if (clientInstance?.realtime && typeof clientInstance.realtime.setAuth === 'function') {
            clientInstance.realtime.setAuth(token);
          }
          if (['SIGNED_IN', 'TOKEN_REFRESHED', 'INITIAL_SESSION', 'SIGNED_OUT'].includes(event)) {
            queueMicrotask(() => {
              if (typeof realtimeHub !== 'undefined' && realtimeHub.listeners.size > 0) {
                realtimeHub.reconnectAttempts = 0;
                teardownRealtimeHubChannel();
                ensureRealtimeHubChannel();
              }
            });
          }
          if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
            window.dispatchEvent(new CustomEvent('amc-auth-state-changed', {
              detail: { event, user: session?.user || null }
            }));
          }
        } catch (e) {
          console.warn('Auth state listener notice:', e?.message || e);
        }
      });
    }

    return clientInstance;
  } catch (err) {
    console.error('Failed to initialize Supabase client:', err);
    return null;
  }
}

export async function refreshRealtimeAuth() {
  const supabase = getSupabaseClient();
  if (!supabase) return false;
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token || '';
    if (supabase.realtime && typeof supabase.realtime.setAuth === 'function') {
      supabase.realtime.setAuth(token);
    }
    if (realtimeHub.listeners.size > 0) {
      realtimeHub.reconnectAttempts = 0;
      teardownRealtimeHubChannel();
      ensureRealtimeHubChannel();
    }
    return Boolean(token);
  } catch (e) {
    console.warn('Notice refreshing realtime auth:', e?.message || e);
    return false;
  }
}

export function saveSupabaseConfig(url, anonKey) {
  if (!DEMO_MODE) {
    console.warn('Supabase configuration override is disabled in production builds.');
    return getSupabaseClient();
  }
  localStorage.setItem('amc_supabase_url', url.trim());
  localStorage.setItem('amc_supabase_anon_key', anonKey.trim());
  clientInstance = null; // Reset instance to recreate with new credentials
  return getSupabaseClient();
}

export async function testSupabaseConnection(url, anonKey) {
  try {
    const tempClient = createClient(url.trim(), anonKey.trim());
    // Try pinging the database or fetching 1 row
    const { data, error } = await tempClient
      .from('ambulance_bookings')
      .select('id')
      .limit(1);

    if (error) {
      // Table might not exist yet, but if auth is valid, status won't be 401
      if (error.code === 'PGRST116' || error.message?.includes('does not exist')) {
        return {
          success: true,
          tableExists: false,
          message: 'Sambungan ke Supabase berjaya! Sila jalankan fail supabase_schema.sql di SQL Editor untuk mencipta jadual.'
        };
      }
      return { success: false, message: error.message || 'Ralat pengesahan kunci Supabase.' };
    }

    return {
      success: true,
      tableExists: true,
      message: 'Sambungan ke Supabase & jadual ambulance_bookings aktif!'
    };
  } catch (err) {
    return { success: false, message: err.message || 'Tidak dapat menghubungi pelayan Supabase.' };
  }
}

/* =========================================================================
   Database CRUD & Realtime Subscriptions
   ========================================================================= */

// Helper to broadcast sync messages across browser tabs & app contexts
let syncBroadcastChannel = null;
function getSyncBroadcastChannel() {
  if (typeof BroadcastChannel !== 'undefined' && !syncBroadcastChannel) {
    try {
      syncBroadcastChannel = new BroadcastChannel('amc_sync_channel');
    } catch (e) {
      console.warn('BroadcastChannel not supported:', e);
    }
  }
  return syncBroadcastChannel;
}

export function broadcastSyncEvent(type, data) {
  const payload = { type, data, timestamp: Date.now() };
  try {
    const bc = getSyncBroadcastChannel();
    if (bc) bc.postMessage(payload);
  } catch (e) {}

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('amc_last_sync_event', JSON.stringify(payload));
    }
  } catch (e) {}

  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('amc-sync-event', { detail: payload }));
    }
  } catch (e) {}
}

/* -------------------------------------------------------------------------
   Guest booking access tokens
   A guest (not signed in) cannot read bookings through RLS. When a guest
   creates a booking, a random token is stored with it and kept in this
   browser only; get_guest_booking(invoice, token) returns that one booking.
   ------------------------------------------------------------------------- */
const GUEST_TOKEN_KEY = 'amc_guest_booking_tokens';

function randomUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function readGuestTokens() {
  try {
    return JSON.parse(localStorage.getItem(GUEST_TOKEN_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

export function getGuestBookingToken(invoiceNumber) {
  if (!invoiceNumber || typeof localStorage === 'undefined') return null;
  return readGuestTokens()[invoiceNumber] || null;
}

/** Returns the existing token for this invoice, or creates and stores one. */
export function ensureGuestBookingToken(invoiceNumber) {
  if (!invoiceNumber || typeof localStorage === 'undefined') return null;
  const tokens = readGuestTokens();
  if (!tokens[invoiceNumber]) {
    tokens[invoiceNumber] = randomUuid();
    // keep the 20 most recent
    const trimmed = Object.fromEntries(Object.entries(tokens).slice(-20));
    try {
      localStorage.setItem(GUEST_TOKEN_KEY, JSON.stringify(trimmed));
    } catch (e) {}
    return trimmed[invoiceNumber] || tokens[invoiceNumber];
  }
  return tokens[invoiceNumber];
}

/** Keeps only real table columns (snake_case) and drops undefined values. */
export function toBookingRow(record) {
  return Object.fromEntries(
    Object.entries(record || {}).filter(([k, v]) => v !== undefined && !/[A-Z]/.test(k))
  );
}

/** Authorization header for /api/* calls (empty object when signed out). */
export async function getAuthHeaders() {
  const supabase = getSupabaseClient();
  if (!supabase) return {};
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

export function saveLocalBookingCache(bookingRecord, { force = false } = {}) {
  if (!bookingRecord || typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem('amc_all_bookings');
    const list = raw ? JSON.parse(raw) : [];
    const inv = bookingRecord.invoice_number || bookingRecord.invoiceNumber;
    const recId = bookingRecord.id;
    const idx = list.findIndex(b => {
      const bInv = b.invoice_number || b.invoiceNumber;
      if (inv && bInv) return bInv === inv;
      if (recId && b.id) return b.id === recId;
      return false;
    });
    if (idx >= 0) {
      if (!force) {
        const existing = list[idx] || {};
        const existingVer = Number(existing.version || 0);
        const incomingVer = Number(bookingRecord.version || 0);
        const existingTs = existing.updated_at ? new Date(existing.updated_at).getTime() : 0;
        const incomingTs = bookingRecord.updated_at ? new Date(bookingRecord.updated_at).getTime() : 0;
        if (existingVer > incomingVer && existingTs > incomingTs) {
          return;
        }
      }
      const merged = { ...list[idx], ...bookingRecord };
      if (bookingRecord._offlinePending === true) {
        merged._offlinePending = true;
      } else if (force || bookingRecord._offlinePending === false) {
        delete merged._offlinePending;
      }
      list[idx] = merged;
    } else {
      const toStore = { ...bookingRecord };
      if (bookingRecord._offlinePending !== true && (force || bookingRecord._offlinePending === false)) {
        delete toStore._offlinePending;
      }
      list.unshift(toStore);
    }
    localStorage.setItem('amc_all_bookings', JSON.stringify(list.slice(0, 100)));
  } catch (e) {
    console.warn('Failed to update local booking cache:', e);
  }
}

export function removeLocalBookingFromCache(recordOrKey) {
  if (!recordOrKey || typeof localStorage === 'undefined') return;
  try {
    const inv = typeof recordOrKey === 'string'
      ? recordOrKey
      : (recordOrKey.invoice_number || recordOrKey.invoiceNumber);
    const id = typeof recordOrKey === 'object' ? recordOrKey.id : null;
    if (!inv && !id) return;
    const raw = localStorage.getItem('amc_all_bookings');
    const list = raw ? JSON.parse(raw) : [];
    const filtered = list.filter(b => {
      const bInv = b.invoice_number || b.invoiceNumber;
      if (inv && bInv && bInv === inv) return false;
      if (id && b.id && b.id === id) return false;
      return true;
    });
    localStorage.setItem('amc_all_bookings', JSON.stringify(filtered));
  } catch (e) {
    console.warn('Failed to remove local booking cache entry:', e);
  }
}

export function reconcileLocalBookingCache(remoteRows) {
  if (typeof localStorage === 'undefined' || !Array.isArray(remoteRows)) return;
  try {
    const raw = localStorage.getItem('amc_all_bookings');
    const existingList = raw ? JSON.parse(raw) : [];
    const byKey = new Map();

    remoteRows.forEach(row => {
      const key = row.invoice_number || row.invoiceNumber || row.id;
      if (!key) return;
      const cleanRow = { ...row };
      delete cleanRow._offlinePending;
      byKey.set(key, cleanRow);
    });

    // Preserve only unsynced offline bookings that do not yet exist remotely
    if (Array.isArray(existingList)) {
      existingList.forEach(item => {
        if (item && item._offlinePending === true) {
          const key = item.invoice_number || item.invoiceNumber || item.id;
          if (key && !byKey.has(key)) {
            byKey.set(key, item);
          }
        }
      });
    }

    const combined = Array.from(byKey.values())
      .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())
      .slice(0, 100);
    localStorage.setItem('amc_all_bookings', JSON.stringify(combined));
  } catch (e) {
    console.warn('Failed to reconcile local booking cache:', e);
  }
}

// Insert a new ambulance booking to Supabase and broadcast
export async function insertBookingToSupabase(bookingData) {
  const newRecord = {
    invoice_number: bookingData.invoiceNumber || bookingData.invoice_number || `AMC-${Date.now().toString().slice(-4)}`,
    hub_id: bookingData.hubId || bookingData.hub_id || 'kok_lanas',
    hub_name: bookingData.hubName || bookingData.hub_name || 'HQ Pusat Rawatan Al-Farhain (Kok Lanas)',
    origin_name: bookingData.originName || bookingData.origin_name || bookingData.pickup_address || bookingData.pickupName || 'Kota Bharu',
    destination_name: bookingData.destinationName || bookingData.destination_name || bookingData.dropoff_address || 'HRPZ II',
    distance_km: Number(bookingData.distanceKm || bookingData.distance_km || 26.3),
    trip_type: bookingData.tripType || bookingData.trip_type || 'Kecemasan standard (RM250)',
    base_fare: Number(bookingData.baseFare || bookingData.base_fare || 250.00),
    extra_km_cost: Number(bookingData.extraKmCost || bookingData.extra_km_cost || 0.00),
    assistance_package: bookingData.assistancePackage || bookingData.assistance_package || 'Tiada Staf Tambahan',
    assistance_cost: Number(bookingData.assistanceCost || bookingData.assistance_cost || 0.00),
    equipment_items: bookingData.equipmentItems || bookingData.equipment_items || '',
    equipment_cost: Number(bookingData.equipmentCost || bookingData.equipment_cost || 0.00),
    misc_fee: Number(bookingData.miscFee || bookingData.misc_fee || 0.00),
    total_fare: Number(bookingData.totalFare || bookingData.total_fare || 250.00),
    is_diesel_surge: Boolean(bookingData.isDieselSurge || bookingData.is_diesel_surge),
    // Assignment is done by HQ; patients never pick a vehicle/driver.
    plate_number: bookingData.plateNumber || bookingData.plate_number || '',
    driver_name: bookingData.driverName || bookingData.driver_name || '',
    contact_phone: bookingData.contactPhone || bookingData.contact_phone || '013-914 7606',
    patient_name: bookingData.patientName || bookingData.patient_name || 'Pesakit AMC',
    patient_phone: bookingData.patientPhone || bookingData.patient_phone || '013-914 7606',
    patient_email: bookingData.patientEmail || bookingData.patient_email || '',
    payment_status: bookingData.paymentStatus || bookingData.payment_status || 'unpaid',
    payment_method: bookingData.paymentMethod || bookingData.payment_method || 'cash',
    status: bookingData.status || 'Dispatched',
    created_at: bookingData.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  // Always update local cache & broadcast immediately for offline/cross-tab speed
  saveLocalBookingCache(newRecord);
  broadcastSyncEvent('INSERT_BOOKING', newRecord);

  const supabase = getSupabaseClient();
  if (!supabase) {
    console.info('Supabase not configured. Saved locally and broadcasted to tabs/app.');
    return { success: true, offline: true, data: newRecord };
  }

  try {
    // Attempt full insert including patient_email & payment_status
    let insertObj = {
      invoice_number: newRecord.invoice_number,
      hub_id: newRecord.hub_id,
      hub_name: newRecord.hub_name,
      origin_name: newRecord.origin_name,
      destination_name: newRecord.destination_name,
      distance_km: newRecord.distance_km,
      trip_type: newRecord.trip_type,
      base_fare: newRecord.base_fare,
      extra_km_cost: newRecord.extra_km_cost,
      assistance_package: newRecord.assistance_package,
      assistance_cost: newRecord.assistance_cost,
      equipment_items: newRecord.equipment_items,
      equipment_cost: newRecord.equipment_cost,
      misc_fee: newRecord.misc_fee,
      total_fare: newRecord.total_fare,
      is_diesel_surge: newRecord.is_diesel_surge,
      plate_number: newRecord.plate_number,
      driver_name: newRecord.driver_name,
      contact_phone: newRecord.contact_phone,
      patient_name: newRecord.patient_name,
      patient_phone: newRecord.patient_phone,
      patient_email: newRecord.patient_email,
      payment_status: newRecord.payment_status,
      payment_method: newRecord.payment_method,
      status: newRecord.status,
      // lets a guest track this booking via get_guest_booking()
      guest_access_token: bookingData.guest_access_token || ensureGuestBookingToken(newRecord.invoice_number)
    };

    // No .select(): guests have no SELECT permission (RLS), and the server-side
    // trigger decides ownership/status anyway.
    const { error } = await supabase
      .from('ambulance_bookings')
      .insert([insertObj]);

    if (error) {
      // 23505 = invoice already stored (e.g. by createPatientBooking): not an error.
      if (error.code === '23505') {
        return { success: true, data: newRecord };
      }
      console.error('Supabase insert failed (saved locally only):', error.message);
      return { success: true, offlineFallback: true, error: error.message, data: newRecord };
    }

    return { success: true, data: newRecord };
  } catch (err) {
    console.warn('Supabase insert exception (saved locally):', err.message);
    return { success: true, offlineFallback: true, data: newRecord };
  }
}

// Fetch recent bookings from Supabase
export async function fetchBookingsFromSupabase(limit = 20) {
  const supabase = getSupabaseClient();
  if (!supabase) {
    try {
      const raw = localStorage.getItem('amc_all_bookings');
      return raw ? JSON.parse(raw).slice(0, limit) : null;
    } catch {
      return null;
    }
  }

  try {
    if (!DEMO_MODE && supabase.auth && typeof supabase.auth.getSession === 'function') {
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData?.session) {
        return [];
      }
    }

    const { data, error } = await supabase
      .from('ambulance_bookings')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      console.warn('Supabase fetch bookings error:', error);
      const raw = localStorage.getItem('amc_all_bookings');
      return raw ? JSON.parse(raw).slice(0, limit) : null;
    }

    // Reconcile remote records authoritatively into local cache
    if (Array.isArray(data)) {
      reconcileLocalBookingCache(data);
    }

    return data;
  } catch (err) {
    console.warn('Supabase fetch exception:', err);
    return null;
  }
}

// Fetch patient's actual ambulance bookings (synced with Supabase + Local Cache)
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * With { throwOnError: true } a failed lookup of the signed-in patient's own
 * bookings throws, so the caller can tell "could not load" from "no bookings".
 * Failed guest-token lookups are still skipped: a stale token is not an outage.
 */
export async function fetchPatientBookingsFromSupabase(user, { throwOnError = false } = {}) {
  const supabase = getSupabaseClient();

  if (supabase) {
    const results = [];

    // 1. Signed-in patient: only rows they own (RLS enforces this too).
    if (user && UUID_PATTERN.test(user.id || '')) {
      let failure = null;
      try {
        const { data, error } = await supabase
          .from('ambulance_bookings')
          .select('*')
          .eq('patient_user_id', user.id)
          .order('created_at', { ascending: false })
          .limit(50);
        if (error) failure = error;
        else if (Array.isArray(data)) results.push(...data);
      } catch (e) {
        failure = e;
      }
      if (failure) {
        console.warn('Fetch own bookings notice:', failure.message);
        if (throwOnError) throw failure;
      }
    }

    // 2. Bookings made as a guest from this browser (token-based).
    const tokens = readGuestTokens();
    const seen = new Set(results.map((b) => b.invoice_number));
    for (const [invoice, token] of Object.entries(tokens)) {
      if (seen.has(invoice)) continue;
      try {
        const { data } = await supabase.rpc('get_guest_booking', { p_invoice: invoice, p_token: token });
        if (data) results.push(data);
      } catch (e) {}
    }

    results.forEach((row) => saveLocalBookingCache(row, { force: true }));
    return results;
  }

  // ---- Offline / demo mode: filter the local cache ----
  if (!user) return [];
  const email = (user.email || '').toLowerCase().trim();
  const phone = (user.user_metadata?.phone || '').replace(/[^0-9]/g, '');
  const name = (user.user_metadata?.name || user.user_metadata?.full_name || '').toLowerCase().trim();

  // Read all records from local cache
  let all = [];
  try {
    const raw = localStorage.getItem('amc_all_bookings');
    all = raw ? JSON.parse(raw) : [];
  } catch {
    all = [];
  }

  const activeInv = localStorage.getItem('amc_active_invoice');

  return all.filter(b => {
    const bEmail = (b.patient_email || b.patientEmail || '').toLowerCase().trim();
    const bPhone = (b.patient_phone || b.patientPhone || '').replace(/[^0-9]/g, '');
    const bName = (b.patient_name || b.patientName || '').toLowerCase().trim();
    const inv = b.invoice_number || b.invoiceNumber;

    if (activeInv && inv === activeInv) return true;
    if (email && bEmail && bEmail === email) return true;
    if (phone && bPhone && phone.length >= 7 && (phone.includes(bPhone) || bPhone.includes(phone))) return true;
    if (name && bName && (name.includes(bName) || bName.includes(name))) return true;

    return false;
  });
}

// Helper: derive canonical trip_status from legacy/Malay driver status strings
function mapDriverStatusToTripStatus(statusStr) {
  const s = (statusStr || '').toLowerCase().trim();
  if (!s) return null;
  if (s === 'selesai' || s === 'completed' || s === 'arrived') return 'completed';
  if (s.includes('hospital') || s.includes('destinasi') || s === 'in transit' || s === 'en_route_destination') return 'en_route_destination';
  if (s.includes('di lokasi') || s.includes('tiba di pengambilan') || s === 'on scene' || s === 'arrived_pickup') return 'arrived_pickup';
  if (s.includes('menuju') || s === 'dispatched' || s === 'en route' || s === 'en_route_pickup') return 'en_route_pickup';
  if (s === 'diterima' || s === 'accepted' || s === 'not_started') return 'not_started';
  return null;
}

// Update booking status (e.g. En Route, On Scene, In Transit, Arrived)
// extraData.audit: extra fields for this step's audit_trail entry (not a booking column).
export async function updateBookingStatusInSupabase(invoiceNumber, newStatus, { audit: auditExtra = null, ...extraData } = {}) {
  const mappedTripStatus = extraData.trip_status || mapDriverStatusToTripStatus(newStatus);
  const nowIso = new Date().toISOString();

  // Merge with existing cached record if available so full booking state is preserved across portals
  let existingRecord = {};
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem('amc_all_bookings');
      const list = raw ? JSON.parse(raw) : [];
      const found = list.find(b => (b.invoice_number || b.invoiceNumber) === invoiceNumber);
      if (found) existingRecord = found;
    }
  } catch (e) {}

  const nextVersion = Number(existingRecord.version || 1) + 1;
  const updatePayload = {
    ...existingRecord,
    invoice_number: invoiceNumber,
    invoiceNumber: invoiceNumber,
    status: newStatus,
    ...(mappedTripStatus ? { trip_status: mappedTripStatus, tripStatus: mappedTripStatus } : {}),
    ...(mappedTripStatus === 'completed' ? { completed_at: nowIso } : {}),
    booking_status: existingRecord.booking_status || 'approved',
    assignment_status: existingRecord.assignment_status || 'assigned',
    version: nextVersion,
    updated_at: nowIso,
    ...extraData
  };

  // Always update local cache & broadcast immediately
  saveLocalBookingCache(updatePayload);
  broadcastSyncEvent('UPDATE_BOOKING', updatePayload);

  const supabase = getSupabaseClient();
  if (!supabase) return { success: true, offline: true, data: updatePayload };

  try {
    const fieldsToUpdate = {
      status: newStatus,
      version: nextVersion,
      updated_at: updatePayload.updated_at
    };
    if (mappedTripStatus) fieldsToUpdate.trip_status = mappedTripStatus;
    if (mappedTripStatus === 'completed') fieldsToUpdate.completed_at = nowIso;
    if (extraData.payment_status) fieldsToUpdate.payment_status = extraData.payment_status;

    // audit_trail is append-only for browser roles, so read the stored trail
    // first and send it back with one extra entry. If the read fails, skip it.
    try {
      const { data: cur } = await supabase
        .from('ambulance_bookings')
        .select('audit_trail')
        .eq('invoice_number', invoiceNumber)
        .maybeSingle();
      if (cur && Array.isArray(cur.audit_trail)) {
        fieldsToUpdate.audit_trail = [
          ...cur.audit_trail,
          { ...(auditExtra || {}), at: nowIso, by: 'driver', action: 'driver_status', status: newStatus, trip_status: mappedTripStatus || null }
        ];
      }
    } catch (e) { /* audit is best effort */ }

    let { data, error } = await supabase
      .from('ambulance_bookings')
      .update(fieldsToUpdate)
      .eq('invoice_number', invoiceNumber)
      .select();

    if (error && (
      error.message.includes('audit_trail') ||
      error.message.includes('payment_status') ||
      error.message.includes('trip_status') ||
      error.message.includes('completed_at') ||
      error.message.includes('version')
    )) {
      const retry = await supabase
        .from('ambulance_bookings')
        .update({ status: newStatus, updated_at: updatePayload.updated_at })
        .eq('invoice_number', invoiceNumber)
        .select();
      data = retry.data;
      error = retry.error;
    }

    if (error) return { success: false, error: error.message };
    // RLS silently blocks an update on a booking that is not this driver's:
    // no error, zero rows. That is a failure, not a success.
    if (!Array.isArray(data) || data.length === 0) {
      return { success: false, error: 'Kemas kini tidak diterima oleh pelayan.' };
    }
    const finalRow = data[0];
    saveLocalBookingCache(finalRow, { force: true });
    return { success: true, data: finalRow };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// Driver -> HQ note (decline / issue report). Appends to the booking's
// audit_trail, which a driver is allowed to extend but never rewrite.
export async function appendDriverAuditNote(invoiceNumber, entry = {}) {
  const nowIso = new Date().toISOString();
  const record = { at: nowIso, by: 'driver', ...entry };
  const supabase = getSupabaseClient();
  if (!supabase) return { success: true, offline: true };
  try {
    const { data: cur, error: readErr } = await supabase
      .from('ambulance_bookings')
      .select('audit_trail')
      .eq('invoice_number', invoiceNumber)
      .maybeSingle();
    if (readErr) return { success: false, error: readErr.message };
    if (!cur) return { success: false, error: 'Tempahan tidak ditemui.' };
    const trail = Array.isArray(cur.audit_trail) ? cur.audit_trail : [];
    const { data, error } = await supabase
      .from('ambulance_bookings')
      .update({ audit_trail: [...trail, record], updated_at: nowIso })
      .eq('invoice_number', invoiceNumber)
      .select('invoice_number');
    if (error) return { success: false, error: error.message };
    if (!Array.isArray(data) || data.length === 0) {
      return { success: false, error: 'Tidak dibenarkan atau tempahan tidak lagi ditugaskan kepada anda.' };
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// Driver's cash statement for a booking, written by driver_declare_cash()
// (supabase_driver_cash_declarations.sql). It does not mark the booking paid.
// Returns { success, row } or { success: false, error, code }.
export async function declareDriverCash(invoiceNumber, { outcome, amountRm = 0, reason = null, channel = null, reference = null } = {}) {
  const supabase = getSupabaseClient();
  if (!supabase) return { success: true, offline: true, row: null };
  try {
    const params = {
      p_invoice: invoiceNumber,
      p_outcome: outcome,
      p_amount: outcome === 'not_paid' ? 0 : amountRm,
      p_reason: reason || null
    };
    // Only QR / e-wallet sends these, so cash keeps working on a server that
    // has not run supabase_driver_noncash_payments.sql yet.
    if (outcome === 'paid_noncash') {
      params.p_channel = channel;
      params.p_reference = reference;
    }
    const { data, error } = await supabase.rpc('driver_declare_cash', params);
    if (error) {
      const missing = error.code === 'PGRST202' || error.code === '42883'
        || (/driver_declare_cash/.test(error.message || '') && /not find|does not exist/i.test(error.message || ''));
      return { success: false, error: missing ? 'Fungsi kutipan tunai belum dipasang di pelayan. Hubungi HQ.' : error.message, code: missing ? 'missing' : error.code };
    }
    return { success: true, row: data || null };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// The caller's own declaration for a booking, or null (none yet, offline, or table not installed).
export async function fetchDriverCashDeclaration(invoiceNumber) {
  const supabase = getSupabaseClient();
  if (!supabase || !invoiceNumber) return null;
  try {
    const { data, error } = await supabase
      .from('driver_cash_declarations')
      .select('*')
      .eq('invoice_number', invoiceNumber)
      .maybeSingle();
    if (error || !data) return null;
    return data;
  } catch (e) {
    return null;
  }
}

// Fetch active mission for a driver
export async function fetchActiveMissionForDriver(plateNumber = 'VPQ 7606') {
  // RLS limits a driver to bookings whose plate_number is their assigned
  // ambulance, so no client-side plate filter is needed (or trusted).
  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('ambulance_bookings')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(50);

      if (!error) {
        // Filter terminal states client-side: a SQL .neq() drops NULL-status
        // rows and cannot see booking_status / trip_status.
        const open = (data || []).slice().reverse().filter(b => {
          const st = String(b.status || '').toLowerCase();
          const bk = String(b.booking_status || '').toLowerCase();
          const tr = String(b.trip_status || '').toLowerCase();
          return !['selesai', 'completed', 'cancelled', 'ditolak', 'dibatalkan', 'rejected'].includes(st)
            && !['cancelled', 'rejected'].includes(bk)
            && tr !== 'completed';
        });
        // A trip already under way wins; otherwise the oldest waiting job.
        const inProgress = open.find(b => {
          const tr = String(b.trip_status || '').toLowerCase();
          return tr && tr !== 'not_started';
        });
        return inProgress || open[0] || null; // authoritative: null = nothing assigned
      }
    } catch (e) {
      console.warn('Notice fetching driver mission from Supabase:', e);
    }
    if (!DEMO_MODE) return null;
  }

  // Fallback (offline / demo only): check localStorage
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem('amc_all_bookings');
      if (raw) {
        const all = JSON.parse(raw);
        const normPlate = (plateNumber || '').toUpperCase().trim();
        // Prefer an active assigned mission matching this driver's ambulance plate
        const assignedToPlate = all.find(b => {
          const bPlate = (b.plate_number || b.plateNumber || '').toUpperCase().trim();
          const bSt = (b.status || '').toLowerCase();
          const tSt = (b.trip_status || '').toLowerCase();
          const bkSt = (b.booking_status || '').toLowerCase();
          const isTerminal = ['selesai', 'completed', 'cancelled', 'ditolak', 'dibatalkan', 'rejected'].includes(bSt) ||
            ['completed'].includes(tSt) ||
            ['rejected', 'cancelled'].includes(bkSt);
          return !isTerminal && bPlate && (!normPlate || bPlate === normPlate);
        });
        if (assignedToPlate) return assignedToPlate;

        const anyActiveAssigned = all.find(b => {
          const bPlate = (b.plate_number || b.plateNumber || '').trim();
          const bSt = (b.status || '').toLowerCase();
          const tSt = (b.trip_status || '').toLowerCase();
          const bkSt = (b.booking_status || '').toLowerCase();
          const isTerminal = ['selesai', 'completed', 'cancelled', 'ditolak', 'dibatalkan', 'rejected'].includes(bSt) ||
            ['completed'].includes(tSt) ||
            ['rejected', 'cancelled'].includes(bkSt);
          return !isTerminal && Boolean(bPlate);
        });
        if (anyActiveAssigned) return anyActiveAssigned;
      }
    }
  } catch (e) {}

  return null;
}

// Shared Multiplexed Realtime Hub (prevents channel collisions across same-page subscribers)
const realtimeHub = {
  channel: null,
  client: null,
  listeners: new Set(),
  status: 'IDLE',
  reconnectTimer: null,
  reconnectAttempts: 0,
  onlineBound: false
};

function notifyHubStatus(payload) {
  realtimeHub.listeners.forEach((listener) => {
    if (typeof listener.onStatusChange === 'function') {
      try {
        listener.onStatusChange(payload);
      } catch (e) {}
    }
  });
}

function teardownRealtimeHubChannel() {
  if (realtimeHub.reconnectTimer) {
    clearTimeout(realtimeHub.reconnectTimer);
    realtimeHub.reconnectTimer = null;
  }
  const ch = realtimeHub.channel;
  const cl = realtimeHub.client;
  realtimeHub.channel = null;
  realtimeHub.client = null;
  realtimeHub.status = 'IDLE';
  if (ch) {
    try {
      if (cl && typeof cl.removeChannel === 'function') {
        cl.removeChannel(ch);
      } else if (typeof ch.unsubscribe === 'function') {
        ch.unsubscribe();
      }
    } catch (e) {}
  }
}

function ensureRealtimeHubChannel() {
  if (realtimeHub.listeners.size === 0) return null;
  const supabase = getSupabaseClient();
  if (!supabase) return null;

  if (realtimeHub.channel && realtimeHub.client === supabase) {
    return realtimeHub.channel;
  }

  if (realtimeHub.channel && realtimeHub.client !== supabase) {
    teardownRealtimeHubChannel();
  }

  if (!realtimeHub.onlineBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    realtimeHub.onlineBound = true;
    window.addEventListener('online', () => {
      if (realtimeHub.listeners.size > 0 && realtimeHub.status !== 'SUBSCRIBED') {
        realtimeHub.reconnectAttempts = 0;
        teardownRealtimeHubChannel();
        ensureRealtimeHubChannel();
      }
    });
  }

  try {
    realtimeHub.client = supabase;
    realtimeHub.status = 'CONNECTING';
    const channel = supabase
      .channel('ambulance-bookings-hub')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'ambulance_bookings' },
        (payload) => {
          const row = payload?.new;
          if (!row) return;
          saveLocalBookingCache(row, { force: true });
          realtimeHub.listeners.forEach((l) => {
            try { l.onNewBooking?.(row); } catch (e) {}
          });
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'ambulance_bookings' },
        (payload) => {
          const row = payload?.new;
          if (!row) return;
          saveLocalBookingCache(row, { force: true });
          realtimeHub.listeners.forEach((l) => {
            try { l.onUpdateBooking?.(row); } catch (e) {}
          });
        }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'ambulance_bookings' },
        (payload) => {
          const oldRow = payload?.old;
          if (!oldRow) return;
          removeLocalBookingFromCache(oldRow);
          realtimeHub.listeners.forEach((l) => {
            try { l.onDeleteBooking?.(oldRow); } catch (e) {}
          });
        }
      )
      .subscribe((status) => {
        if (realtimeHub.channel !== channel) return;
        if (status === 'SUBSCRIBED') {
          realtimeHub.status = 'SUBSCRIBED';
          realtimeHub.reconnectAttempts = 0;
          if (realtimeHub.reconnectTimer) {
            clearTimeout(realtimeHub.reconnectTimer);
            realtimeHub.reconnectTimer = null;
          }
          notifyHubStatus({ connected: true, mode: 'supabase_realtime', status });
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          realtimeHub.status = status;
          notifyHubStatus({ connected: false, mode: 'reconnecting', status });
          if (realtimeHub.listeners.size > 0 && !realtimeHub.reconnectTimer) {
            const delay = Math.min(30000, 2000 * (2 ** realtimeHub.reconnectAttempts));
            realtimeHub.reconnectAttempts += 1;
            realtimeHub.reconnectTimer = setTimeout(() => {
              realtimeHub.reconnectTimer = null;
              teardownRealtimeHubChannel();
              ensureRealtimeHubChannel();
            }, delay);
          }
        }
      });

    realtimeHub.channel = channel;
    return channel;
  } catch (err) {
    console.warn('Failed to subscribe to realtime Supabase hub:', err);
    return null;
  }
}

// Unified Realtime + Broadcast Channel Subscription
export function subscribeToUnifiedSync({ onNewBooking, onUpdateBooking, onDeleteBooking, onStatusChange } = {}) {
  const processedEvents = new Map();

  function handleEvent(eventType, data) {
    if (!data) return;
    const inv = data.invoice_number || data.invoiceNumber || data.id || 'unknown';
    const st = data.status || '';
    const tSt = data.trip_status || data.tripStatus || '';
    const bSt = data.booking_status || data.bookingStatus || '';
    const aSt = data.assignment_status || data.assignmentStatus || '';
    const pSt = data.payment_status || data.paymentStatus || '';
    const plate = data.plate_number || data.plateNumber || '';
    const drv = data.driver_name || data.driverName || '';
    const payReq = Boolean(data.payment_requested);
    const cancelReq = Boolean(data.cancellation_requested);
    const reschedReq = Boolean(data.reschedule_requested);
    const schedTime = data.scheduled_time || data.scheduledTime || '';
    const ver = data.version || '';
    const upd = data.updated_at || '';
    const key = `${eventType}_${inv}_${st}_${tSt}_${bSt}_${aSt}_${pSt}_${plate}_${drv}_${payReq}_${cancelReq}_${reschedReq}_${schedTime}_${ver}_${upd}`;
    const now = Date.now();
    if (processedEvents.has(key) && (now - processedEvents.get(key) < 1200)) {
      return; // deduplicate identical state within 1.2s
    }
    processedEvents.set(key, now);
    if (processedEvents.size > 80) {
      for (const [k, t] of processedEvents) {
        if (now - t > 10000) processedEvents.delete(k);
      }
    }

    if (eventType === 'INSERT' && onNewBooking) {
      onNewBooking(data);
    } else if (eventType === 'UPDATE' && onUpdateBooking) {
      onUpdateBooking(data);
    } else if (eventType === 'DELETE' && onDeleteBooking) {
      onDeleteBooking(data);
    }
  }

  // 1. Supabase Realtime via Shared Multiplexed Hub
  let supabaseSub = null;
  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      supabaseSub = subscribeToRealtimeBookings(
        (newRow) => handleEvent('INSERT', newRow),
        (updatedRow) => handleEvent('UPDATE', updatedRow),
        {
          onDeleteBooking: (oldRow) => handleEvent('DELETE', oldRow),
          onStatusChange
        }
      );
      if (realtimeHub.status === 'SUBSCRIBED' && onStatusChange) {
        onStatusChange({ connected: true, mode: 'supabase_realtime', status: 'SUBSCRIBED' });
      }
    } catch (e) {
      console.warn('Realtime subscription notice:', e);
      if (onStatusChange) onStatusChange({ connected: true, mode: 'broadcast_channel' });
    }
  } else {
    if (onStatusChange) onStatusChange({ connected: true, mode: 'broadcast_channel' });
  }

  // 2. BroadcastChannel (cross-tab)
  let bc = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      bc = new BroadcastChannel('amc_sync_channel');
      bc.onmessage = (msg) => {
        if (msg.data?.type === 'INSERT_BOOKING') {
          handleEvent('INSERT', msg.data.data);
        } else if (msg.data?.type === 'UPDATE_BOOKING') {
          handleEvent('UPDATE', msg.data.data);
        } else if (msg.data?.type === 'DELETE_BOOKING') {
          handleEvent('DELETE', msg.data.data);
        }
      };
    } catch (e) {}
  }

  // 3. Storage event fallback for cross-tab in all browsers
  const storageHandler = (e) => {
    if (e.key === 'amc_last_sync_event' && e.newValue) {
      try {
        const payload = JSON.parse(e.newValue);
        if (payload?.type === 'INSERT_BOOKING') {
          handleEvent('INSERT', payload.data);
        } else if (payload?.type === 'UPDATE_BOOKING') {
          handleEvent('UPDATE', payload.data);
        } else if (payload?.type === 'DELETE_BOOKING') {
          handleEvent('DELETE', payload.data);
        }
      } catch (err) {}
    }
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', storageHandler);
  }

  // 4. Same-tab CustomEvent listener (guarantees intra-window sync across modules)
  const customEventHandler = (e) => {
    const payload = e.detail;
    if (payload?.type === 'INSERT_BOOKING') {
      handleEvent('INSERT', payload.data);
    } else if (payload?.type === 'UPDATE_BOOKING') {
      handleEvent('UPDATE', payload.data);
    } else if (payload?.type === 'DELETE_BOOKING') {
      handleEvent('DELETE', payload.data);
    }
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('amc-sync-event', customEventHandler);
  }

  return () => {
    if (supabaseSub && typeof supabaseSub.unsubscribe === 'function') {
      supabaseSub.unsubscribe();
    }
    if (bc && typeof bc.close === 'function') {
      bc.close();
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', storageHandler);
      window.removeEventListener('amc-sync-event', customEventHandler);
    }
  };
}

// Realtime subscription for live bookings (multiplexed over a single shared hub)
export function subscribeToRealtimeBookings(onNewBooking, onUpdateBooking, options = {}) {
  const supabase = getSupabaseClient();
  if (!supabase) return null;

  const listener = {
    onNewBooking,
    onUpdateBooking,
    onDeleteBooking: options?.onDeleteBooking || null,
    onStatusChange: options?.onStatusChange || null
  };

  realtimeHub.listeners.add(listener);
  ensureRealtimeHubChannel();

  return {
    unsubscribe() {
      realtimeHub.listeners.delete(listener);
      if (realtimeHub.listeners.size === 0) {
        teardownRealtimeHubChannel();
      }
    }
  };
}

/**
 * Shared Live-Sync Heartbeat:
 * Reconciles missed Realtime events when a tab resumes visibility, regains focus,
 * reconnects online, or stays open (low-overhead polling while visible only).
 */
export function createLiveSyncHeartbeat({ onRefresh, intervalMs = 15000, minGapMs = 2500 } = {}) {
  let inFlight = false;
  let lastRunAt = 0;
  let stopped = false;
  let intervalId = null;

  async function trigger(reason = 'manual', { force = false } = {}) {
    if (stopped || typeof onRefresh !== 'function') return false;
    if (inFlight) return false;
    if (!force && typeof navigator !== 'undefined' && navigator.onLine === false) return false;

    const now = Date.now();
    if (!force && (now - lastRunAt < minGapMs)) return false;

    inFlight = true;
    lastRunAt = now;
    try {
      await onRefresh(reason);
      return true;
    } catch (e) {
      console.warn(`[LiveSyncHeartbeat:${reason}] refresh error:`, e?.message || e);
      return false;
    } finally {
      inFlight = false;
    }
  }

  const onVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      trigger('visibility');
    }
  };
  const onFocus = () => trigger('focus');
  const onOnline = () => trigger('online', { force: true });

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibility);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
  }

  if (intervalMs > 0 && typeof setInterval === 'function') {
    intervalId = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        trigger('interval');
      }
    }, intervalMs);
  }

  return {
    trigger,
    stop() {
      stopped = true;
      if (intervalId) {
        clearInterval(intervalId);
        intervalId = null;
      }
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('focus', onFocus);
        window.removeEventListener('online', onOnline);
      }
    }
  };
}

/* =========================================================================
   Authentication Services (Supabase Auth & Session Management)
   ========================================================================= */

const REGISTERED_USERS_KEY = 'amc_registered_users';

// Older builds saved passwords in plain text on the device. Remove any that remain.
function scrubStoredPasswords() {
  if (typeof localStorage === 'undefined') return;
  try {
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith('amc_pass_')) localStorage.removeItem(key);
    }
    const raw = localStorage.getItem(REGISTERED_USERS_KEY);
    if (!raw) return;
    const map = JSON.parse(raw);
    let changed = false;
    Object.values(map || {}).forEach((entry) => {
      if (entry && typeof entry === 'object' && 'password' in entry) {
        delete entry.password;
        changed = true;
      }
    });
    if (changed) localStorage.setItem(REGISTERED_USERS_KEY, JSON.stringify(map));
  } catch (_) {
    try { localStorage.removeItem(REGISTERED_USERS_KEY); } catch (__) { /* storage blocked */ }
  }
}

scrubStoredPasswords();

// Keeps the signup profile (role, branch, plate) on this device. Never stores the password.
function saveLocalRegisteredAccount(email, userObj) {
  if (typeof localStorage === 'undefined' || !email) return;
  try {
    const cleanEmail = email.trim().toLowerCase();
    const raw = localStorage.getItem(REGISTERED_USERS_KEY);
    const map = raw ? JSON.parse(raw) : {};
    map[cleanEmail] = {
      email: cleanEmail,
      user: userObj,
      updated_at: new Date().toISOString()
    };
    localStorage.setItem(REGISTERED_USERS_KEY, JSON.stringify(map));
  } catch (e) {
    console.warn('Notice saving local registered account:', e);
  }
}

function findLocalRegisteredAccount(email) {
  if (typeof localStorage === 'undefined' || !email) return null;
  try {
    const cleanEmail = email.trim().toLowerCase();
    const raw = localStorage.getItem(REGISTERED_USERS_KEY);
    if (!raw) return null;
    const entry = JSON.parse(raw)[cleanEmail];
    return entry ? entry.user : null;
  } catch (_) {
    return null;
  }
}

export async function signUpUser(email, password, metadata = {}) {
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail || !password) {
    return { success: false, error: 'Sila lengkapkan e-mel dan kata laluan.' };
  }

  // Allow 'patient', 'driver', or 'partner_driver' at signup; never allow self-assigning 'hq_admin'
  const requestedRole = metadata?.role;
  const safeRole = ['driver', 'partner_driver'].includes(requestedRole) ? requestedRole : 'patient';
  const safeMeta = {
    ...metadata,
    role: safeRole,
    role_label: metadata?.role_label || (safeRole === 'driver' ? 'Pemandu EMT Bertugas' : 'Pengguna Awam / Waris Pesakit'),
    account_status: metadata?.account_status || 'Aktif'
  };

  const localUser = {
    id: 'user_' + Date.now(),
    email: cleanEmail,
    user_metadata: safeMeta,
    app_access: {
      role: safeRole,
      app_role: safeRole.includes('driver') ? 'driver' : 'patient',
      full_name: safeMeta.full_name || safeMeta.name || cleanEmail.split('@')[0],
      branch_id: safeMeta.branch || 'kok_lanas',
      ambulance_plate: safeMeta.ambulance_plate || '',
      account_status: safeMeta.account_status
    }
  };

  saveLocalRegisteredAccount(cleanEmail, localUser);
  saveStoredUserProfile(localUser);

  const supabase = getSupabaseClient();
  if (!supabase) {
    return { success: true, user: localUser, isLocal: true };
  }

  try {
    const { data, error } = await supabase.auth.signUp({
      email: cleanEmail,
      password,
      options: {
        data: safeMeta
      }
    });

    if (error) {
      // If user already exists in Supabase Auth or rate-limited, still allow local registration fallback in dev/demo
      if (DEMO_MODE) {
        return { success: true, user: localUser, isLocal: true };
      }
      return { success: false, error: error.message };
    }

    const finalUser = data?.user
      ? {
          ...data.user,
          user_metadata: { ...safeMeta, ...(data.user.user_metadata || {}) },
          app_access: localUser.app_access
        }
      : localUser;

    saveLocalRegisteredAccount(cleanEmail, finalUser);
    saveStoredUserProfile(finalUser);
    return { success: true, user: finalUser, data };
  } catch (err) {
    if (DEMO_MODE) {
      return { success: true, user: localUser, isLocal: true };
    }
    return { success: false, error: err.message };
  }
}

// =========================================================================
// DEMONSTRATION DUMMY GMAIL ACCOUNTS (FOR MULTI-ROLE TESTING & DEMO)
// =========================================================================
export const DEMO_GMAIL_ACCOUNTS = {
  'pesakit.demo@gmail.com': {
    email: 'pesakit.demo@gmail.com',
    full_name: 'Nik Farhan (Waris Pesakit)',
    phone: '012-345 6789',
    role: 'patient',
    role_label: 'Pengguna Awam / Waris Pesakit',
    branch: 'kok_lanas',
    account_status: 'Aktif'
  },
  'pemandu.demo@gmail.com': {
    email: 'pemandu.demo@gmail.com',
    full_name: 'Abe Di (Pemandu Bertugas EMT)',
    phone: '013-914 7606',
    role: 'driver',
    role_label: 'Pemandu EMT Bertugas',
    ambulance_plate: 'VPQ 7606',
    branch: 'kok_lanas',
    account_status: 'Aktif'
  },
  'pemandu.pending@gmail.com': {
    email: 'pemandu.pending@gmail.com',
    full_name: 'Mohd Faizul bin Che Man',
    phone: '017-889 4432',
    role: 'driver',
    role_label: 'Pemandu EMT (Menunggu Kelulusan)',
    ambulance_plate: 'VPP 9901',
    branch: 'jeli',
    account_status: 'Menunggu Kelulusan'
  },
  'pemandu.pembetulan@gmail.com': {
    email: 'pemandu.pembetulan@gmail.com',
    full_name: 'Wan Kamarudin bin Wan Ismail',
    phone: '019-912 3345',
    role: 'driver',
    role_label: 'Pemandu EMT (Perlu Pembetulan)',
    ambulance_plate: '',
    branch: 'gua_musang',
    account_status: 'Perlu Pembetulan',
    correction_notes: 'Sila muat naik semula lesen GDL yang sah dan terkini.'
  },
  'admin.hq.alfarhain@gmail.com': {
    email: 'admin.hq.alfarhain@gmail.com',
    full_name: 'Abe Di (Pegawai Operasi HQ)',
    phone: '013-914 7606',
    role: 'hq_admin',
    role_label: 'Pentadbir Utama HQ',
    branch: 'all',
    account_status: 'Aktif'
  },
  'pengurus.raub@gmail.com': {
    email: 'pengurus.raub@gmail.com',
    full_name: 'Abe Din Estimos Sukrosa',
    phone: '013-914 7606',
    role: 'branch_manager',
    role_label: 'Pengurus Cawangan Raub',
    branch: 'raub',
    account_status: 'Aktif'
  },
  'admin.medicare@gmail.com': {
    email: 'admin.medicare@gmail.com',
    full_name: 'En. Wan Kamarul Ariffin',
    phone: '019-988 4412',
    role: 'partner_admin',
    role_label: 'Pentadbir Rakan Ambulans (MediCare)',
    company_id: 'comp-medicare-kb',
    company_name: 'MediCare Ambulance Services Sdn. Bhd.',
    branch: 'kelantan',
    account_status: 'Aktif'
  },
  'pemandu.medicare@gmail.com': {
    email: 'pemandu.medicare@gmail.com',
    full_name: 'Mohd Hafizuddin bin Razak',
    phone: '014-821 9033',
    role: 'partner_driver',
    role_label: 'Pemandu Rakan Ambulans (MediCare)',
    company_id: 'comp-medicare-kb',
    company_name: 'MediCare Ambulance Services Sdn. Bhd.',
    ambulance_plate: 'DDU 8892',
    branch: 'kelantan',
    account_status: 'Aktif'
  }
};

export async function signInUser(email, password) {
  const cleanEmail = (email || '').trim().toLowerCase();

  // 1. Direct Demo Account Match (demo/dev builds ONLY - no password check)
  if (DEMO_MODE && DEMO_GMAIL_ACCOUNTS[cleanEmail]) {
    const demo = DEMO_GMAIL_ACCOUNTS[cleanEmail];
    const mockUser = {
      id: 'demo_' + cleanEmail.replace(/[^a-zA-Z0-9]/g, '_'),
      email: demo.email,
      user_metadata: {
        full_name: demo.full_name,
        role: demo.role,
        role_label: demo.role_label,
        phone: demo.phone,
        branch: demo.branch,
        ambulance_plate: demo.ambulance_plate || '',
        company_id: demo.company_id || null,
        company_name: demo.company_name || null,
        account_status: demo.account_status,
        correction_notes: demo.correction_notes || ''
      }
    };
    mockUser.app_access = {
      role: demo.role,
      app_role: demo.role === 'hq_admin' || demo.role === 'branch_manager' ? 'hq'
        : (demo.role === 'partner_admin' ? 'partner' : (demo.role.includes('driver') ? 'driver' : 'patient')),
      full_name: demo.full_name,
      branch_id: demo.branch,
      ambulance_plate: demo.ambulance_plate || '',
      company_id: demo.company_id || null,
      account_status: demo.account_status
    };
    saveStoredUserProfile(mockUser);
    return { success: true, user: mockUser, isDemo: true };
  }

  const supabase = getSupabaseClient();
  if (!supabase) {
    if (!DEMO_MODE) {
      return { success: false, error: 'Perkhidmatan log masuk tidak tersedia. Sila cuba sebentar lagi.' };
    }
    // Demo builds without Supabase do not check passwords.
    const regUser = findLocalRegisteredAccount(cleanEmail);
    if (regUser) {
      saveStoredUserProfile(regUser);
      return { success: true, user: regUser, isLocal: true };
    }
    const mockUser = {
      id: 'local_user',
      email: cleanEmail,
      user_metadata: {
        full_name: cleanEmail.split('@')[0],
        role: cleanEmail.includes('driver') || cleanEmail.includes('pemandu') ? 'driver' : 'patient'
      }
    };
    saveStoredUserProfile(mockUser);
    return { success: true, user: mockUser, isLocal: true };
  }

  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: cleanEmail,
      password
    });

    if (error) {
      const byCode = {
        user_banned: 'Akaun ini digantung. Hubungi HQ Al-Farhain di 013-914 7606 untuk bantuan.',
        email_not_confirmed: 'Emel anda belum disahkan. Buka pautan dalam emel pengesahan, atau hubungi HQ di 013-914 7606.'
      };
      return { success: false, error: byCode[error.code] || error.message };
    }

    const user = data?.user ? await attachAccess(data.user) : null;
    if (user) {
      saveStoredUserProfile(user);
    }
    return { success: true, user, session: data.session };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

const PASSWORD_CHANGE_ERRORS = {
  UNAVAILABLE: 'Perkhidmatan akaun tidak tersedia. Sila cuba sebentar lagi.',
  NO_SESSION: 'Sesi anda telah tamat. Sila log masuk semula, kemudian tukar kata laluan.',
  NO_PASSWORD_ACCOUNT: 'Akaun ini log masuk dengan Google. Tukar kata laluan melalui akaun Google anda.',
  WRONG_CURRENT: 'Kata laluan semasa tidak betul.',
  SAME_PASSWORD: 'Kata laluan baharu mesti berbeza daripada kata laluan semasa.',
  WEAK_PASSWORD: 'Kata laluan baharu terlalu lemah. Gunakan gabungan huruf, nombor dan simbol.',
  REAUTH_NEEDED: 'Atas sebab keselamatan, sila log keluar dan log masuk semula sebelum menukar kata laluan.',
  RATE_LIMITED: 'Terlalu banyak cubaan. Sila tunggu beberapa minit dan cuba lagi.',
  LINK_EXPIRED: 'Pautan ini telah tamat tempoh. Tekan Batal, kemudian minta pautan baharu melalui Lupa kata laluan.',
  FAILED: 'Kata laluan tidak dapat dikemas kini. Semak sambungan internet anda dan cuba lagi.'
};
const PASSWORD_UPDATE_CODES = {
  same_password: 'SAME_PASSWORD',
  weak_password: 'WEAK_PASSWORD',
  reauthentication_needed: 'REAUTH_NEEDED',
  over_request_rate_limit: 'RATE_LIMITED'
};

function passwordChangeFailure(code) {
  return { success: false, code, error: PASSWORD_CHANGE_ERRORS[code] };
}

const RECOVERY_KEY = 'amc_password_recovery';
let recoveryLinkExpired = false;

// Runs on import: supabase-js clears the link's hash once the client starts.
// The flag survives a reload, so refreshing cannot skip choosing a new password.
(function readRecoveryLink() {
  if (typeof window === 'undefined' || !window.location?.hash) return;
  const params = new URLSearchParams(window.location.hash.slice(1));
  try {
    if (params.get('type') === 'recovery' && params.has('access_token')) {
      sessionStorage.setItem(RECOVERY_KEY, '1');
    } else if (params.get('error_code') === 'otp_expired') {
      recoveryLinkExpired = true;
      sessionStorage.removeItem(RECOVERY_KEY);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  } catch (err) {
    console.warn('Recovery link could not be read:', err.message);
  }
})();

/** 'active' after opening a valid reset link, 'expired' after a used or old one. */
export function getPasswordRecoveryState() {
  if (recoveryLinkExpired) return 'expired';
  try { return sessionStorage.getItem(RECOVERY_KEY) ? 'active' : null; } catch { return null; }
}

export function clearPasswordRecovery() {
  recoveryLinkExpired = false;
  try { sessionStorage.removeItem(RECOVERY_KEY); } catch { /* storage blocked */ }
}

/** Emails a reset link. Success does not reveal whether the email is registered. */
export async function requestPasswordReset(email) {
  const supabase = getSupabaseClient();
  if (!supabase?.auth) return passwordChangeFailure('UNAVAILABLE');
  try {
    // Same address as the Google sign-in redirect, so it is already allowed in Supabase.
    const { error } = await supabase.auth.resetPasswordForEmail(String(email || '').trim().toLowerCase(), {
      redirectTo: window.location.origin + '/index.html'
    });
    if (!error) return { success: true };
    console.warn('Password reset request failed:', error.message);
    if (error.status === 429) return passwordChangeFailure('RATE_LIMITED');
  } catch (err) {
    console.warn('Password reset request error:', err?.message || err);
  }
  return { success: false, code: 'EMAIL_FAILED', error: 'Pautan tidak dapat dihantar. Semak sambungan internet anda dan cuba lagi, atau hubungi HQ di 013-914 7606.' };
}

/** Sets the new password for a session opened from a reset link. */
export async function completePasswordReset(newPassword) {
  const supabase = getSupabaseClient();
  if (!supabase?.auth) return passwordChangeFailure('UNAVAILABLE');
  if (getPasswordRecoveryState() !== 'active') return passwordChangeFailure('LINK_EXPIRED');
  try {
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      console.warn('Password reset failed:', error.message);
      if (error.name === 'AuthSessionMissingError' || error.code === 'session_not_found' || error.status === 401) {
        return passwordChangeFailure('LINK_EXPIRED');
      }
      return passwordChangeFailure(PASSWORD_UPDATE_CODES[error.code] || 'FAILED');
    }
  } catch (err) {
    console.warn('Password reset error:', err?.message || err);
    return passwordChangeFailure('FAILED');
  }
  clearPasswordRecovery();
  // Whoever knew the old password should not stay signed in elsewhere.
  try { await supabase.auth.signOut({ scope: 'others' }); } catch (err) { console.warn('Other sessions not ended:', err?.message || err); }
  return { success: true };
}

// Confirms the current password with Supabase before setting the new one.
export async function changeUserPassword(currentPassword, newPassword) {
  const supabase = getSupabaseClient();
  if (!supabase?.auth) return passwordChangeFailure('UNAVAILABLE');

  try {
    const { data: userData, error: userError } = await supabase.auth.getUser();
    const user = userData?.user;
    if (userError || !user?.email) return passwordChangeFailure('NO_SESSION');

    const providers = user.app_metadata?.providers || [user.app_metadata?.provider].filter(Boolean);
    if (!providers.includes('email')) return passwordChangeFailure('NO_PASSWORD_ACCOUNT');

    const { error: verifyError } = await supabase.auth.signInWithPassword({
      email: user.email,
      password: currentPassword
    });
    if (verifyError) {
      if (verifyError.code === 'over_request_rate_limit' || verifyError.status === 429) {
        return passwordChangeFailure('RATE_LIMITED');
      }
      if (verifyError.code === 'invalid_credentials' || /invalid login credentials/i.test(verifyError.message || '')) {
        return passwordChangeFailure('WRONG_CURRENT');
      }
      console.warn('Password check failed:', verifyError.message);
      return passwordChangeFailure('FAILED');
    }

    const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
    if (updateError) {
      console.warn('Password update failed:', updateError.message);
      return passwordChangeFailure(PASSWORD_UPDATE_CODES[updateError.code] || 'FAILED');
    }

    return { success: true };
  } catch (err) {
    console.warn('Password change error:', err?.message || err);
    return passwordChangeFailure('FAILED');
  }
}

export async function signInWithGoogleOAuth(roleHint = 'patient') {
  const supabase = getSupabaseClient();
  const targetPage = roleHint === 'driver' ? '/driver.html' : '/index.html';
  const redirectTo = window.location.origin + targetPage;

  if (!supabase) {
    // Local / Offline demo user simulation
    const mockEmail = roleHint === 'driver' ? 'diniy-driver@gmail.com' : 'pesakit@gmail.com';
    const mockUser = {
      id: 'local_google_' + Date.now(),
      email: mockEmail,
      user_metadata: {
        full_name: roleHint === 'driver' ? 'Abe Di (Pemandu EMT)' : 'Pesakit Al-Farhain',
        role: roleHint,
        ambulance_plate: 'VPQ 7606',
        branch: 'Kok Lanas HQ'
      }
    };
    saveStoredUserProfile(mockUser);
    return { success: true, user: mockUser, isLocal: true, redirect: targetPage };
  }

  try {
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo
      }
    });

    if (error) {
      return { success: false, error: error.message };
    }
    return { success: true, data };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function signOutUser() {
  const supabase = getSupabaseClient();
  try {
    if (supabase) {
      await supabase.auth.signOut();
    }
  } catch (err) {
    console.warn('Sign out error:', err);
  }
  localStorage.removeItem('amc_auth_user');
  // Patient data cached on this device belongs to the signed-out user.
  localStorage.removeItem('amc_all_bookings');
  localStorage.removeItem('amc_local_bookings');
  localStorage.removeItem('amc_notifications');
  localStorage.removeItem('amc_active_invoice');
  localStorage.removeItem('amc_last_sync_event');
  return { success: true };
}

/**
 * Server-resolved role for the signed-in user (RPC get_my_access).
 * Shape: { role, app_role, full_name, branch_id, ambulance_plate, company_id, account_status }
 */
export async function fetchMyAccess() {
  const supabase = getSupabaseClient();
  if (!supabase) return null;
  try {
    const { data, error } = await supabase.rpc('get_my_access');
    if (error) {
      console.warn('get_my_access failed:', error.message);
      return null;
    }
    return data || null;
  } catch (err) {
    console.warn('get_my_access exception:', err.message);
    return null;
  }
}

async function attachAccess(user) {
  if (!user) return user;
  const access = await fetchMyAccess();
  const metaRole = user.user_metadata?.role;
  const localReg = findLocalRegisteredAccount(user.email);
  const effectiveRole = (access && access.role && access.role !== 'patient')
    ? access.role
    : (['driver', 'partner_driver'].includes(metaRole)
        ? metaRole
        : (localReg?.app_access?.role || access?.role || 'patient'));

  return {
    ...user,
    user_metadata: { ...(localReg?.user_metadata || {}), ...(user.user_metadata || {}) },
    app_access: {
      ...(localReg?.app_access || {}),
      ...(access || {}),
      role: effectiveRole,
      app_role: effectiveRole.includes('driver') ? 'driver' : (access?.app_role || 'patient')
    }
  };
}

export async function getCurrentAuthUser() {
  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const withAccess = await attachAccess(user);
        saveStoredUserProfile(withAccess);
        return withAccess;
      }
    } catch (err) {
      console.warn('Get current user error:', err);
    }
    // A real backend is configured: a cached profile is NOT a session.
    if (!DEMO_MODE) {
      localStorage.removeItem('amc_auth_user');
      return null;
    }
  }
  return getStoredUserProfile();
}

export function getStoredUserProfile() {
  try {
    const raw = localStorage.getItem('amc_auth_user');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveStoredUserProfile(user) {
  try {
    localStorage.setItem('amc_auth_user', JSON.stringify(user));
  } catch (e) {
    console.warn('Failed to save auth profile to local storage:', e);
  }
}

/**
 * Determine the UI role ('hq' | 'driver' | 'partner_admin' | 'partner_driver' | 'patient').
 *
 * Production: ONLY the server-resolved `access` (from get_my_access) counts.
 * user_metadata is editable by the user themself, so it is never trusted.
 * Demo/offline builds fall back to the old metadata/email heuristics.
 *
 * This only drives routing/UI. Data access is enforced by RLS and the APIs.
 */
export function resolveUserRole(email = '', userMetadata = {}, access = null) {
  if (access && access.role) {
    if (['hq_admin', 'branch_manager', 'dispatcher', 'hq_finance'].includes(access.role)) return 'hq';
    if (access.role === 'partner_admin' || access.role === 'partner_driver') return access.role;
    if (access.role === 'driver') return 'driver';
    if (['driver', 'partner_driver'].includes(userMetadata?.role)) return userMetadata.role;
    return 'patient';
  }

  if (['driver', 'partner_driver'].includes(userMetadata?.role)) {
    return userMetadata.role;
  }

  if (!DEMO_MODE && isSupabaseConfigured()) {
    return 'patient';
  }

  // ---- Demo / offline heuristics ----
  if (userMetadata?.role) {
    if (['hq_admin', 'branch_manager', 'dispatcher', 'hq_finance'].includes(userMetadata.role)) return 'hq';
    return userMetadata.role;
  }
  const clean = (email || '').toLowerCase().trim();
  if (clean.includes('-driver@') || clean.includes('.driver@') || clean.includes('_driver@') || clean.includes('driver')) {
    return 'driver';
  }
  if (clean.includes('hq@') || clean.includes('admin@') || clean.includes('dispatcher')) {
    return 'hq';
  }
  return 'patient';
}

export function getRoleDestination(role) {
  if (role === 'driver') return '/driver.html';
  if (role === 'hq') return '/portal.html';
  return '/index.html';
}

export function redirectBasedOnRole(user, options = {}) {
  if (!user) return;
  const role = resolveUserRole(user.email, user.user_metadata, user.app_access);
  const currentPath = window.location.pathname;

  if (role === 'driver' && !currentPath.includes('driver.html')) {
    window.location.href = '/driver.html';
  } else if (role === 'hq' && !currentPath.includes('portal.html')) {
    window.location.href = '/portal.html';
  } else if (role === 'patient' && (currentPath.includes('driver.html') || currentPath.includes('portal.html'))) {
    if (!options.allowAdminBypass) {
      window.location.href = '/index.html';
    }
  }
}

/**
 * Removes 1-click demo login buttons from the page in production builds.
 * Safe to call on any page; no-op in demo/dev builds.
 */
export function hideDemoLoginUi(root = (typeof document !== 'undefined' ? document : null)) {
  if (DEMO_MODE || !root) return;
  root.querySelectorAll(
    '.auth-demo-picker-card, .btn-demo-quick-mobile, .btn-demo-quick-auth-mobile, .btn-demo-quick-auth, [data-demo-only]'
  ).forEach((el) => el.remove());
}
