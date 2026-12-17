// Live ambulance position: the driver phone writes its latest GPS fix to
// ambulance_live_locations (see supabase_driver_live_location.sql) and the
// HQ portal reads it. One row per plate; the server fills in branch, user
// and server time, and RLS limits a driver to its own plate.

import { getSupabaseClient, getGuestBookingToken } from './supabaseClient.js';

const TABLE = 'ambulance_live_locations';

// Booking coordinates arrive as [lat, lng], {lat, lng} or a JSON string of either.
export function parseCoords(value) {
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch (e) { return null; }
  }
  let lat;
  let lng;
  if (Array.isArray(v) && v.length >= 2) {
    [lat, lng] = v.map(Number);
  } else if (v && typeof v === 'object') {
    lat = Number(v.lat ?? v.latitude);
    lng = Number(v.lng ?? v.lon ?? v.longitude);
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return [lat, lng];
}

/**
 * Patient / guest: the ambulance position for their own booking while it is on
 * the road (RPC get_booking_live_location). data is null when the trip is not
 * active or the caller does not own the booking.
 */
export async function fetchPatientLiveLocation(invoice) {
  const supabase = getSupabaseClient();
  if (!supabase) return { success: false, offline: true, data: null };
  try {
    const { data, error } = await supabase.rpc('get_booking_live_location', {
      p_invoice: invoice,
      p_token: getGuestBookingToken(invoice)
    });
    if (error) return { success: false, error: error.message, data: null };
    return { success: true, data: data || null };
  } catch (err) {
    return { success: false, error: err.message, data: null };
  }
}

function round(value, digits) {
  if (value == null || !Number.isFinite(value)) return null;
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/**
 * @param {{plate:string, invoice?:string, tripStatus?:string}} meta
 * @param {{lat:number, lng:number, accuracy?:number, heading?:number, speedMps?:number, at:number}} fix
 */
export async function publishLiveLocation(meta, fix) {
  const supabase = getSupabaseClient();
  if (!supabase) return { success: false, offline: true };
  if (!meta?.plate || !fix) return { success: false, error: 'Tiada plat atau lokasi.' };

  const row = {
    plate_number: meta.plate,
    invoice_number: meta.invoice || null,
    trip_status: meta.tripStatus || null,
    lat: round(fix.lat, 6),
    lng: round(fix.lng, 6),
    accuracy_m: round(fix.accuracy, 1),
    heading_deg: round(fix.heading, 0),
    speed_kmh: fix.speedMps == null ? null : round(fix.speedMps * 3.6, 1),
    recorded_at: new Date(fix.at).toISOString()
  };

  try {
    const { error } = await supabase.from(TABLE).upsert(row, { onConflict: 'plate_number' });
    if (error) return { success: false, error: error.message };
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function clearLiveLocation(plate) {
  const supabase = getSupabaseClient();
  if (!supabase || !plate) return { success: false, offline: !supabase };
  try {
    const { error } = await supabase.from(TABLE).delete().eq('plate_number', plate);
    return error ? { success: false, error: error.message } : { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function fetchLiveLocation(plate) {
  const supabase = getSupabaseClient();
  if (!supabase) return { success: false, offline: true, data: null };
  try {
    const { data, error } = await supabase.from(TABLE).select('*').eq('plate_number', plate).maybeSingle();
    if (error) return { success: false, error: error.message, data: null };
    return { success: true, data: data || null };
  } catch (err) {
    return { success: false, error: err.message, data: null };
  }
}

/**
 * Calls onChange(row | null) whenever the plate's row is written or removed.
 * Returns an unsubscribe function. Returns a no-op when Supabase is not set up.
 */
export function subscribeToLiveLocation(plate, onChange) {
  const supabase = getSupabaseClient();
  if (!supabase || !plate) return () => {};
  const channel = supabase
    .channel(`live-location-${plate.replace(/[^A-Za-z0-9]/g, '')}-${Date.now()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: TABLE }, (payload) => {
      const row = payload.new && Object.keys(payload.new).length ? payload.new : null;
      const oldRow = payload.old || {};
      const rowPlate = row?.plate_number || oldRow.plate_number;
      // DELETE payloads only carry the primary key, which is the plate.
      if (rowPlate && rowPlate !== plate) return;
      onChange(payload.eventType === 'DELETE' ? null : row);
    })
    .subscribe();
  return () => {
    try { supabase.removeChannel(channel); } catch (e) { /* already closed */ }
  };
}
