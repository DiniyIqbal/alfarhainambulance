// =========================================================================
// AFAMS HQ PORTAL - DRIVER ADMIN DATA (Pemandu screen)
//
// Reads drivers, invitations and the driver audit log straight from Supabase
// with the signed-in staff member's session, so row level security decides
// what each branch sees. Every change goes through the server endpoints
// (/api/driver/approve, /api/driver/invite), which check the role and branch
// again and write the audit log. Nothing here writes to the browser cache.
// =========================================================================

import { getSupabaseClient, getAuthHeaders, DEMO_MODE } from '../services/supabaseClient.js';

const INVITATION_COLUMNS =
  'id, masked_code, full_name, email, phone, branch_id, assigned_plate, status, delivery_status, expires_at, consumed_at, revoked_at, created_by_name, created_at';
const AUDIT_COLUMNS = 'id, actor_name, actor_role, target_email, branch_id, action, reason, created_at';

/**
 * @returns {Promise<{source: 'database'|'demo'|'offline', drivers: any[], invitations: any[], auditLogs: any[], error: string|null}>}
 *   source 'demo' only happens on the local dev server with no database configured.
 */
export async function loadDriverAdminData() {
  const sb = getSupabaseClient();
  if (!sb) {
    return {
      source: DEMO_MODE ? 'demo' : 'offline',
      drivers: [],
      invitations: [],
      auditLogs: [],
      error: DEMO_MODE ? null : 'Pangkalan data belum dikonfigurasi.'
    };
  }

  const [drv, inv, aud] = await Promise.all([
    sb.from('ambulance_drivers').select('*').order('created_at', { ascending: false }),
    sb.from('driver_invitations').select(INVITATION_COLUMNS).order('created_at', { ascending: false }).limit(200),
    sb.from('driver_audit_logs').select(AUDIT_COLUMNS).order('created_at', { ascending: false }).limit(200)
  ]);

  const problems = [
    drv.error && `pemandu (${drv.error.message})`,
    inv.error && `jemputan (${inv.error.message})`,
    aud.error && `log aktiviti (${aud.error.message})`
  ].filter(Boolean);

  return {
    source: 'database',
    drivers: drv.data || [],
    invitations: inv.data || [],
    auditLogs: aud.data || [],
    error: problems.length ? `Tidak dapat memuatkan ${problems.join(', ')}.` : null
  };
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await getAuthHeaders()) },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    throw new Error(data.error || `Permintaan gagal (${res.status}). Sila cuba lagi.`);
  }
  return data;
}

/** LULUSKAN | MINTA_PEMBETULAN | TOLAK | GANTUNG | AKTIFKAN_SEMULA */
export function reviewDriver({ driverId, driverEmail, action, reason = '', assignedPlate = null, branchId = null }) {
  return postJson('/api/driver/approve', { driverId, driverEmail, action, reason, assignedPlate, branchId });
}

export function createDriverInvitation(payload) {
  return postJson('/api/driver/invite', payload);
}

/** REGENERATE | REVOKE */
export function actOnDriverInvitation(invitationId, invitationAction) {
  return postJson('/api/driver/invite', { invitationId, invitationAction });
}
