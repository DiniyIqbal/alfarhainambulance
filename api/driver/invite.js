// =========================================================================
// AL-FARHAIN AMBULANCE MEDICAL SYSTEM (AFAMS)
// SERVERLESS ENDPOINT: POST /api/driver/invite
// Strictly server-side: Generates cryptographic activation codes, computes SHA-256 hashes,
// prevents duplicate active invitations, and audits staff actions.
// Caller must be HQ admin / branch manager (verified JWT).
// =========================================================================

import crypto from 'crypto';
import { applyCors, requireAuth, getSupabaseAdmin, isDevServer, canAccessBranch, HQ_ADMIN_ROLES } from '../_lib/security.js';

function generateSecureCode() {
  // Alphanumeric characters excluding visually ambiguous letters (0, O, 1, I, L)
  // 10 symbols from a 31-char alphabet (~8e14 combinations), unbiased via crypto.randomInt.
  const charset = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  let randomPart = '';
  for (let i = 0; i < 10; i++) {
    randomPart += charset[crypto.randomInt(charset.length)];
  }
  return `AMC-${randomPart}`;
}

function hashToken(code) {
  return crypto.createHash('sha256').update(code.trim().toUpperCase()).digest('hex');
}

function maskCode(code) {
  if (!code || code.length < 6) return 'AMC-******';
  return `${code.slice(0, 6)}****`;
}

export default async function handler(req, res) {
  if (applyCors(req, res, 'POST, OPTIONS')) return;

  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'Kaedah HTTP tidak dibenarkan. Sila gunakan POST.',
      code: 'METHOD_NOT_ALLOWED'
    });
  }

  const ctx = await requireAuth(req, res, { roles: HQ_ADMIN_ROLES });
  if (!ctx) return;
  const actor = ctx.actor; // from verified JWT + staff_roles, never from the body

  // Regenerate / revoke an existing invitation (kept in this file: the project is at
  // Vercel's 12-function limit, so it cannot get its own endpoint).
  if (req.body && req.body.invitationAction) {
    return handleInvitationAction(req, res, ctx, actor);
  }

  try {
    const {
      fullName,
      email,
      phone,
      branchId = 'kok_lanas',
      validHours = 48,
      internalNotes = '',
      assignedPlate = null
    } = req.body || {};

    if (!canAccessBranch(actor, branchId)) {
      return res.status(403).json({
        success: false,
        error: `Akses ditolak: Anda hanya boleh menjemput pemandu bagi cawangan ${actor.branchId}.`,
        code: 'CROSS_BRANCH_FORBIDDEN'
      });
    }

    // 1. Validation
    if (!fullName || !email || !phone) {
      return res.status(400).json({
        success: false,
        error: 'Sila lengkapkan nama penuh, emel rasmi, dan nombor telefon.',
        code: 'VALIDATION_FAILED'
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone.trim();
    const cleanName = fullName.trim();
    const expiryHours = Math.max(1, Math.min(168, parseInt(validHours, 10) || 48)); // 1 hour to 7 days, default 48h
    const expiresAt = new Date(Date.now() + expiryHours * 60 * 60 * 1000).toISOString();

    const plainCode = generateSecureCode();
    const codeHash = hashToken(plainCode);
    const maskedCode = maskCode(plainCode);

    // Build base URL for activation link (APP_BASE_URL avoids Host-header spoofing)
    const origin = (process.env.APP_BASE_URL || (req.headers.host ? `https://${req.headers.host}` : 'https://alfarhainambulance.vercel.app')).replace(/\/+$/, '');
    const activationLink = `${origin}/?act=${encodeURIComponent(plainCode)}&email=${encodeURIComponent(cleanEmail)}`;

    const supabase = getSupabaseAdmin();

    if (supabase) {
      // 2. Check for active duplicate invitations
      const { data: existingActive } = await supabase
        .from('driver_invitations')
        .select('id, status, expires_at')
        .eq('email', cleanEmail)
        .eq('status', 'Dihantar')
        .gt('expires_at', new Date().toISOString())
        .maybeSingle();

      if (existingActive) {
        return res.status(409).json({
          success: false,
          error: `Terdapat jemputan aktif sedia ada untuk emel ${cleanEmail}. Sila guna butang 'Jana Semula' sekiranya ingin menggantikan kod lama.`,
          code: 'DUPLICATE_ACTIVE_INVITATION'
        });
      }

      // Invalidate any previously expired or pending invitations for this email when creating a fresh one
      await supabase
        .from('driver_invitations')
        .update({ status: 'Dibatalkan', revoked_at: new Date().toISOString(), revoked_reason: 'Digantikan oleh jemputan baharu' })
        .eq('email', cleanEmail)
        .eq('status', 'Dihantar');

      // 3. Insert new invitation with hash only
      const { data: inserted, error: insertErr } = await supabase
        .from('driver_invitations')
        .insert({
          code_hash: codeHash,
          masked_code: maskedCode,
          full_name: cleanName,
          email: cleanEmail,
          phone: cleanPhone,
          branch_id: branchId,
          assigned_plate: assignedPlate || null,
          status: 'Dihantar',
          delivery_status: 'Manual', // default until email provider configured
          internal_notes: internalNotes || null,
          expires_at: expiresAt,
          created_by: ctx.isDevFallback ? null : actor.id,
          created_by_name: actor.name || 'Pentadbir HQ'
        })
        .select('id, masked_code, full_name, email, phone, branch_id, assigned_plate, status, delivery_status, expires_at, created_at')
        .single();

      if (insertErr) {
        throw new Error(insertErr.message);
      }

      // 4. Log Audit Event
      await supabase.from('driver_audit_logs').insert({
        actor_id: ctx.isDevFallback ? null : actor.id,
        actor_name: actor.name || 'Pentadbir HQ',
        actor_role: actor.role || 'hq_admin',
        target_email: cleanEmail,
        branch_id: branchId,
        action: 'JEMPUTAN_DICIPTA',
        reason: 'Jemputan onboarding pemandu baharu dikeluarkan.',
        details: {
          invitation_id: inserted.id,
          masked_code: maskedCode,
          branch_id: branchId,
          assigned_plate: assignedPlate || 'Tiada',
          valid_hours: expiryHours
        }
      });

      return res.status(201).json({
        success: true,
        message: 'Jemputan pemandu berjaya dicipta.',
        invitation: inserted,
        plainCode, // Returned ONLY on initial creation for manual sharing
        activationLink,
        deliveryStatus: 'Manual'
      });
    }

    // In-memory fallback (local dev server only)
    if (!isDevServer()) {
      return res.status(503).json({ success: false, error: 'Pelayan belum dikonfigurasi.', code: 'SERVER_NOT_CONFIGURED' });
    }
    return res.status(201).json({
      success: true,
      message: 'Jemputan pemandu berjaya dicipta (Mod Pangkalan Data Tempatan).',
      invitation: {
        id: 'inv-' + Date.now(),
        masked_code: maskedCode,
        full_name: cleanName,
        email: cleanEmail,
        phone: cleanPhone,
        branch_id: branchId,
        assigned_plate: assignedPlate || null,
        status: 'Dihantar',
        delivery_status: 'Manual',
        expires_at: expiresAt,
        created_at: new Date().toISOString()
      },
      plainCode,
      activationLink,
      deliveryStatus: 'Manual'
    });

  } catch (err) {
    console.error('Error in /api/driver/invite:', err);
    return res.status(500).json({
      success: false,
      error: 'Ralat pelayan semasa menjana jemputan pemandu.',
      code: 'SERVER_ERROR'
    });
  }
}

function buildActivationLink(req, code, email) {
  const origin = (process.env.APP_BASE_URL || (req.headers.host ? `https://${req.headers.host}` : 'https://alfarhainambulance.vercel.app')).replace(/\/+$/, '');
  return `${origin}/?act=${encodeURIComponent(code)}&email=${encodeURIComponent(email)}`;
}

/**
 * POST /api/driver/invite with { invitationAction, invitationId }
 *   REGENERATE: cancels an active invitation and issues a new code with the same details.
 *   REVOKE:     cancels an active invitation.
 * Only invitations still in status 'Dihantar' can be changed, and only within the
 * caller's branch. Both actions are written to driver_audit_logs.
 */
async function handleInvitationAction(req, res, ctx, actor) {
  const action = String(req.body.invitationAction || '').toUpperCase();
  const invitationId = String(req.body.invitationId || '');
  if (!['REGENERATE', 'REVOKE'].includes(action) || !invitationId) {
    return res.status(400).json({ success: false, error: 'Tindakan jemputan tidak sah.', code: 'INVALID_INVITATION_ACTION' });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    if (!isDevServer()) {
      return res.status(503).json({ success: false, error: 'Pelayan belum dikonfigurasi.', code: 'SERVER_NOT_CONFIGURED' });
    }
    // Local dev server without a database: nothing is stored.
    if (action === 'REVOKE') {
      return res.status(200).json({ success: true, message: 'Jemputan dibatalkan (Mod Tempatan, tidak disimpan).' });
    }
    const devCode = generateSecureCode();
    return res.status(200).json({
      success: true,
      message: 'Kod baharu dijana (Mod Tempatan, tidak disimpan).',
      plainCode: devCode,
      activationLink: buildActivationLink(req, devCode, 'dev@localhost')
    });
  }

  try {
    const { data: inv, error: findErr } = await supabase
      .from('driver_invitations')
      .select('id, full_name, email, phone, branch_id, assigned_plate, status, internal_notes')
      .eq('id', invitationId)
      .maybeSingle();
    if (findErr) throw findErr;
    if (!inv) {
      return res.status(404).json({ success: false, error: 'Jemputan tidak ditemui.', code: 'INVITATION_NOT_FOUND' });
    }
    if (!canAccessBranch(actor, inv.branch_id)) {
      return res.status(403).json({
        success: false,
        error: `Akses ditolak: Anda hanya boleh mengurus jemputan bagi cawangan ${actor.branchId}.`,
        code: 'CROSS_BRANCH_FORBIDDEN'
      });
    }
    if (inv.status !== 'Dihantar') {
      return res.status(409).json({
        success: false,
        error: 'Hanya jemputan yang masih aktif (Dihantar) boleh dijana semula atau dibatalkan.',
        code: 'INVITATION_NOT_ACTIVE'
      });
    }

    const nowIso = new Date().toISOString();
    const { error: revokeErr } = await supabase
      .from('driver_invitations')
      .update({
        status: 'Dibatalkan',
        revoked_at: nowIso,
        revoked_reason: action === 'REGENERATE' ? 'Digantikan oleh kod baharu' : 'Dibatalkan oleh pentadbir',
        updated_at: nowIso
      })
      .eq('id', inv.id)
      .eq('status', 'Dihantar');
    if (revokeErr) throw revokeErr;

    const auditBase = {
      actor_id: ctx.isDevFallback ? null : actor.id,
      actor_name: actor.name || 'Pentadbir HQ',
      actor_role: actor.role || 'hq_admin',
      target_email: inv.email,
      branch_id: inv.branch_id
    };

    if (action === 'REVOKE') {
      await supabase.from('driver_audit_logs').insert({
        ...auditBase,
        action: 'JEMPUTAN_DIBATALKAN',
        reason: 'Jemputan dibatalkan oleh pentadbir.',
        details: { invitation_id: inv.id }
      });
      return res.status(200).json({ success: true, message: 'Jemputan telah dibatalkan.' });
    }

    const plainCode = generateSecureCode();
    const { data: inserted, error: insertErr } = await supabase
      .from('driver_invitations')
      .insert({
        code_hash: hashToken(plainCode),
        masked_code: maskCode(plainCode),
        full_name: inv.full_name,
        email: inv.email,
        phone: inv.phone,
        branch_id: inv.branch_id,
        assigned_plate: inv.assigned_plate || null,
        status: 'Dihantar',
        delivery_status: 'Manual',
        internal_notes: inv.internal_notes || null,
        expires_at: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
        created_by: ctx.isDevFallback ? null : actor.id,
        created_by_name: actor.name || 'Pentadbir HQ'
      })
      .select('id, masked_code, expires_at')
      .single();
    if (insertErr) throw insertErr;

    await supabase.from('driver_audit_logs').insert({
      ...auditBase,
      action: 'JEMPUTAN_DIJANA_SEMULA',
      reason: 'Kod jemputan baharu dijana; kod lama dibatalkan.',
      details: { old_invitation_id: inv.id, invitation_id: inserted.id, masked_code: inserted.masked_code }
    });

    return res.status(201).json({
      success: true,
      message: 'Kod jemputan baharu berjaya dijana.',
      invitation: inserted,
      plainCode, // shown once for manual sharing, never stored in plain text
      activationLink: buildActivationLink(req, plainCode, inv.email)
    });
  } catch (err) {
    console.error('Error in /api/driver/invite (invitation action):', err);
    return res.status(500).json({ success: false, error: 'Ralat pelayan semasa mengemas kini jemputan.', code: 'SERVER_ERROR' });
  }
}

