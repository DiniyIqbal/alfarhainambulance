// =========================================================================
// AL-FARHAIN MEDICAL CENTER (AMC) - RAKAN AMBULANS PORTAL UI MODULE
// Renders & controls:
//   1. HQ Admin "Rakan Ambulans" Module (5 tabs)
//   2. Partner Administrator Portal (6 company-scoped tabs)
// =========================================================================

import { navigatePortal } from './portalNav.js';
import { loadPartnerHqData, partnerManage } from './partnerAdminService.js';
import { getPartnerSession, renderPartnerSelfPortal } from './partnerSelfPortal.js';
import {
  formatRmFromCents,
  rmToCents,
  getPartnerCompanies,
  getPartnerInvitations,
  getPartnerVehicles,
  getPartnerDrivers,
  getPartnerTripOffers,
  getPartnerCommissionLedger,
  getPartnerSettlementBatches,
  getPartnerFinancialAdjustments,
  getPartnerAuditLogs,
  createPartnerInvitation,
  redeemPartnerInvitation,
  reviewPartnerCompany,
  reviewPartnerResource,
  createPartnerTripOffer,
  respondToPartnerTripOffer,
  withdrawPartnerTripOffer,
  assignPartnerResourcesToTrip,
  updatePartnerTripProgress,
  verifyPartnerTripCompletion,
  createFinancialAdjustment,
  createSettlementBatch,
  completeSettlementBatch,
  getPartnerPortalScopedData
} from '../services/partnerAmbulanceService.js';

const hqActor = {
  email: 'abedi@alfarhain.my',
  name: 'Abe Di (Pentadbir HQ)',
  role: 'hq_admin'
};

let activeHqTab = 'syarikat';
let activePartnerTab = 'dashboard';
let companySearchQuery = '';
let companyStatusFilter = 'all';

// Stage 1 data (partner companies & invitations) comes from the database.
// 'demo' only happens on the local dev server without a database, where the
// browser-storage sample service is still used.
let hqData = { source: 'loading', companies: [], invitations: [], vehicles: [], drivers: [], offers: [], candidateBookings: [], ledger: [], batches: [], adjustments: [], auditLogs: [], error: null };
let lastIssuedCode = null; // { code, email, link } shown once after an invitation is created
const isLiveData = () => hqData.source !== 'demo';
const hqCompanies = () => (hqData.source === 'demo' ? getPartnerCompanies() : hqData.companies);
const hqInvitations = () => (hqData.source === 'demo' ? getPartnerInvitations() : hqData.invitations);
const REVIEWABLE = ['Menunggu Kelulusan', 'Perlu Pembetulan'];

/** Loads partner companies and invitations, then re-renders the HQ and partner views. */
export async function refreshPartnerHqData() {
  try {
    hqData = await loadPartnerHqData();
  } catch (err) {
    hqData = { source: 'database', companies: [], invitations: [], vehicles: [], drivers: [], offers: [], candidateBookings: [], ledger: [], batches: [], adjustments: [], auditLogs: [], error: err.message || 'Ralat rangkaian.' };
  }
  renderHqRakanAmbulansView();
  renderPartnerPortalView();
}

function noticeHtml(text, isError = false) {
  return `<div class="cp-notice${isError ? ' is-error' : ''}" role="status" style="margin-bottom:16px;">${escapeHtml(text)}</div>`;
}

/** Buttons follow the server's allowed status changes. */
function companyActionButtons(c) {
  const btn = (action, label, style) =>
    `<button type="button" class="btn-hq-comp-action" data-comp-id="${escapeHtml(c.id)}" data-action="${action}" style="padding:5px 10px;border-radius:7px;font-size:0.73rem;font-weight:700;cursor:pointer;${style}">${label}</button>`;
  const ok = 'background:#059669;color:#fff;border:none;';
  const warn = 'background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;';
  switch (c.approval_status) {
    case 'Menunggu Kelulusan':
    case 'Perlu Pembetulan':
      return btn('Luluskan', 'Luluskan', ok);
    case 'Aktif':
      return btn('Gantung', 'Gantung', warn);
    case 'Digantung':
      return btn('Aktifkan Semula', 'Aktifkan semula', ok);
    case 'Dijemput':
      return '<span style="font-size:0.72rem;color:#64748B;">Menunggu jemputan ditebus</span>';
    default:
      return '';
  }
}

function issuedCodeAlertHtml() {
  if (!lastIssuedCode) return '';
  return `<div id="partnerGeneratedCodeAlert" role="status" style="margin-top:12px;padding:12px;background:#ECFDF5;border:1.5px solid #10B981;border-radius:10px;font-size:0.8rem;color:#065F46;">
      <b>Kod jemputan (dipaparkan sekali sahaja):</b><br>
      <code style="display:inline-block;margin:6px 0;font-size:1rem;font-weight:900;background:#fff;padding:4px 8px;border-radius:6px;">${escapeHtml(lastIssuedCode.code)}</code><br>
      <span style="font-size:0.74rem;">Kongsikan kepada ${escapeHtml(lastIssuedCode.email)}.${lastIssuedCode.link ? ` Pautan: <span style="word-break:break-all;">${escapeHtml(lastIssuedCode.link)}</span>.` : ''} Selepas ini hanya hash kod disimpan.</span>
    </div>`;
}
let currentPartnerActor = {
  email: 'admin.medicare@gmail.com',
  name: 'En. Wan Kamarul Ariffin',
  role: 'partner_admin'
};

function escapeHtml(str = '') {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Colour follows `status`; `label` (optional) replaces the visible text. */
function statusBadgeHtml(status = '', label = null) {
  const s = String(status);
  let bg = '#F1F5F9';
  let color = '#334155';
  if (['Aktif', 'Accepted', 'Verified Completed', 'Settled', 'Diterima', 'Tersedia'].includes(s)) {
    bg = '#ECFDF5';
    color = '#047857';
  } else if (['Menunggu Kelulusan', 'Offered', 'Completed Pending Review', 'Unsettled', 'Pending Customer Payment', 'Reviewed', 'Dihantar', 'Dalam Tugasan'].includes(s)) {
    bg = '#FEF3C7';
    color = '#B45309';
  } else if (['Perlu Pembetulan', 'Assigned', 'En Route', 'On Scene', 'In Transit', 'In Settlement Batch'].includes(s)) {
    bg = '#EFF6FF';
    color = '#1D4ED8';
  } else if (['Ditolak', 'Digantung', 'Declined', 'Withdrawn', 'Expired', 'Cancelled', 'Dibatalkan'].includes(s)) {
    bg = '#FEF2F2';
    color = '#B91C1C';
  }
  return `<span style="display:inline-flex;align-items:center;padding:3px 10px;border-radius:9999px;font-size:0.72rem;font-weight:800;background:${bg};color:${color};">${escapeHtml(label ?? s)}</span>`;
}

export function initPartnerPortalModule() {
  refreshPartnerHqData();

  // Check URL query parameter ?mode=partner
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('mode') === 'partner') {
      setTimeout(() => navigatePortal('partnerPortalView'), 150);
    }
  } catch (e) {}
}

export function updateSidebarPartnerBadge() {
  const badge = document.getElementById('badgePendingPartners');
  if (!badge) return;
  const pendingComps = hqCompanies().filter(c => c.approval_status === 'Menunggu Kelulusan').length
    + (isLiveData() ? [...hqData.vehicles, ...hqData.drivers].filter(r => r.approval_status === 'Menunggu Kelulusan').length : 0);
  const pendingReviews = (isLiveData() ? hqData.offers : getPartnerTripOffers()).filter(o => o.trip_status === 'Completed Pending Review').length;
  const total = pendingComps + pendingReviews;
  badge.textContent = String(total);
  badge.style.display = total > 0 ? 'inline-flex' : 'none';
}

/* =========================================================================
   HQ ADMIN MODULE: RAKAN AMBULANS (5 TABS)
   ========================================================================= */

export function renderHqRakanAmbulansView() {
  const root = document.getElementById('rakanAmbulansDynamicRoot');
  if (!root) return;

  updateSidebarPartnerBadge();

  const companies = hqCompanies();
  // The commission ledger is a later stage: no sample figures on live data
  const offers = isLiveData() ? hqData.offers : getPartnerTripOffers();
  const runningTrips = isLiveData()
    ? offers.filter(o => o.offer_status === 'Offered' || (o.offer_status === 'Accepted' && LIVE_TRIP_STATES.includes(o.trip_status))).length
    : offers.length;
  const ledger = isLiveData() ? hqData.ledger : getPartnerCommissionLedger();

  const activeCompsCount = companies.filter(c => c.approval_status === 'Aktif').length;
  const pendingCompsCount = companies.filter(c => c.approval_status === 'Menunggu Kelulusan').length;
  const countedLedger = ledger.filter(l => l.settlement_status !== 'Voided');
  const totalCommissionCents = countedLedger.reduce((acc, l) => acc + l.commission_amount_cents, 0);
  // Still to be paid to partners: payable rows not yet settled, less what partners owe HQ
  const totalPayableCents = ledger
    .filter(l => ['Unsettled', 'In Settlement Batch'].includes(l.settlement_status))
    .reduce((acc, l) => acc + l.payable_to_partner_cents - l.receivable_from_partner_cents, 0);

  root.innerHTML = `
    <!-- Top KPI Strip -->
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:14px;margin-bottom:18px;">
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:14px;padding:16px;box-shadow:0 1px 3px rgba(0,0,0,0.03);">
        <div style="font-size:0.72rem;font-weight:800;color:#64748B;text-transform:uppercase;">Syarikat Rakan Diluluskan</div>
        <div style="font-size:1.65rem;font-weight:900;color:#0F172A;margin-top:4px;">${activeCompsCount} <span style="font-size:0.8rem;color:#B45309;font-weight:700;">(${pendingCompsCount} Menunggu)</span></div>
        <div style="font-size:0.74rem;color:#047857;margin-top:2px;">✓ Kadar Komisen Lalai: 5.0%</div>
      </div>
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:14px;padding:16px;box-shadow:0 1px 3px rgba(0,0,0,0.03);">
        <div style="font-size:0.72rem;font-weight:800;color:#64748B;text-transform:uppercase;">Tawaran &amp; Tugasan Rakan</div>
        <div style="font-size:1.65rem;font-weight:900;color:#0F172A;margin-top:4px;">${runningTrips} ${isLiveData() ? 'aktif' : 'Trip'}</div>
        <div style="font-size:0.74rem;color:#1D4ED8;margin-top:2px;">${isLiveData() ? 'Tawaran terbuka dan trip sedang berjalan' : '⚡ Dikawal sepenuhnya oleh HQ'}</div>
      </div>
      <div style="background:#fff;border:1px solid #FFE4E6;border-radius:14px;padding:16px;box-shadow:0 1px 3px rgba(198,30,47,0.05);">
        <div style="font-size:0.72rem;font-weight:800;color:#9F1239;text-transform:uppercase;">Hasil Komisen Al-Farhain (5%)</div>
        <div style="font-size:1.65rem;font-weight:900;color:#C61E2F;margin-top:4px;">${formatRmFromCents(totalCommissionCents)}</div>
        <div style="font-size:0.74rem;color:#64748B;margin-top:2px;">Hasil komisen (bukan untung bersih)</div>
      </div>
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:14px;padding:16px;box-shadow:0 1px 3px rgba(0,0,0,0.03);">
        <div style="font-size:0.72rem;font-weight:800;color:#64748B;text-transform:uppercase;">Baki Belum Selesai Kepada Rakan</div>
        <div style="font-size:1.65rem;font-weight:900;color:#047857;margin-top:4px;">${formatRmFromCents(totalPayableCents)}</div>
        <div style="font-size:0.74rem;color:#64748B;margin-top:2px;">Penyelesaian disemak manual oleh Kewangan</div>
      </div>
    </div>

    ${hqData.error ? noticeHtml(hqData.error, true) : ''}

    <!-- Sub-navigation tabs (shared tab style) -->
    <div class="settings-tabs-bar">
      ${[
        { id: 'syarikat', label: 'Syarikat Rakan' },
        { id: 'jemputan', label: `Jemputan & Kelulusan (${pendingCompsCount})` },
        { id: 'armada', label: 'Armada & Pemandu' },
        { id: 'tugasan', label: 'Tugasan Rakan' },
        { id: 'komisen', label: 'Komisen & Penyelesaian (5%)' }
      ]
        .map(t => `<button type="button" class="set-tab-btn rakan-hq-tab-btn${activeHqTab === t.id ? ' active' : ''}" data-rakan-tab="${t.id}">${t.label}</button>`)
        .join('')}
    </div>

    <!-- Active Sub-Tab Body -->
    <div id="rakanHqTabBody">
      ${renderActiveHqTabHtml()}
    </div>
  `;

  // Bind tab buttons
  root.querySelectorAll('.rakan-hq-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      activeHqTab = btn.dataset.rakanTab;
      lastIssuedCode = null;
      renderHqRakanAmbulansView();
    });
  });

  bindActiveHqTabEvents(root);
}

function renderActiveHqTabHtml() {
  if (activeHqTab === 'syarikat') return renderHqTabSyarikat();
  if (activeHqTab === 'jemputan') return renderHqTabJemputan();
  if (activeHqTab === 'armada') return renderHqTabArmada();
  if (activeHqTab === 'tugasan') return renderHqTabTugasan();
  if (activeHqTab === 'komisen') return renderHqTabKomisen();
  return '';
}

function renderHqTabSyarikat() {
  const all = hqCompanies();
  const filtered = all.filter(c => {
    const matchStatus = companyStatusFilter === 'all' || c.approval_status === companyStatusFilter;
    const q = companySearchQuery.toLowerCase().trim();
    const matchQuery =
      !q ||
      c.company_name.toLowerCase().includes(q) ||
      c.ssm_registration_no.toLowerCase().includes(q) ||
      c.state_coverage.toLowerCase().includes(q);
    return matchStatus && matchQuery;
  });

  return `
    <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:16px;">
        <div>
          <h3 style="margin:0;font-size:1.05rem;font-weight:800;color:#0F172A;">Direktori Syarikat Rakan Ambulans Luar</h3>
          <p style="margin:2px 0 0 0;font-size:0.78rem;color:#64748B;">Senarai syarikat rakan berdaftar, liputan negeri, terma komisen dan status kelulusan HQ</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <input type="text" id="inputSearchPartnerComp" value="${escapeHtml(companySearchQuery)}" placeholder="Cari nama syarikat / SSM / negeri..."
            style="padding:8px 12px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;min-width:220px;">
          <select id="selectFilterPartnerStatus" style="padding:8px 12px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;">
            <option value="all" ${companyStatusFilter === 'all' ? 'selected' : ''}>Semua Status</option>
            <option value="Aktif" ${companyStatusFilter === 'Aktif' ? 'selected' : ''}>Aktif</option>
            <option value="Menunggu Kelulusan" ${companyStatusFilter === 'Menunggu Kelulusan' ? 'selected' : ''}>Menunggu Kelulusan</option>
            <option value="Perlu Pembetulan" ${companyStatusFilter === 'Perlu Pembetulan' ? 'selected' : ''}>Perlu Pembetulan</option>
            <option value="Dijemput" ${companyStatusFilter === 'Dijemput' ? 'selected' : ''}>Dijemput</option>
            <option value="Digantung" ${companyStatusFilter === 'Digantung' ? 'selected' : ''}>Digantung</option>
            <option value="Ditolak" ${companyStatusFilter === 'Ditolak' ? 'selected' : ''}>Ditolak</option>
          </select>
        </div>
      </div>

      <div style="overflow-x:auto;">
        ${all.length === 0 ? noticeHtml(isLiveData() ? 'Belum ada syarikat rakan. Jemput syarikat pertama di tab Jemputan & Kelulusan.' : 'Tiada syarikat.') : ''}
        <table style="width:100%;border-collapse:collapse;font-size:0.82rem;">
          <thead>
            <tr style="background:#F8FAFC;border-bottom:1.5px solid #E2E8F0;text-align:left;color:#475569;">
              <th style="padding:11px 12px;">Kod &amp; Nama Syarikat</th>
              <th style="padding:11px 12px;">No. SSM &amp; Permit KKM</th>
              <th style="padding:11px 12px;">Liputan &amp; Hubungan</th>
              <th style="padding:11px 12px;">Terma Komisen</th>
              <th style="padding:11px 12px;">Status HQ</th>
              <th style="padding:11px 12px;text-align:right;">Tindakan Kawalan</th>
            </tr>
          </thead>
          <tbody>
            ${filtered
              .map(
                c => `
              <tr style="border-bottom:1px solid #F1F5F9;">
                <td style="padding:12px;">
                  <div style="font-weight:800;color:#0F172A;">${escapeHtml(c.company_name)}</div>
                  <div style="font-size:0.72rem;color:#64748B;">Kod: <b>${escapeHtml(c.company_code)}</b> · Pengarah: ${escapeHtml(c.director_name)}</div>
                </td>
                <td style="padding:12px;">
                  <div style="font-family:monospace;font-weight:700;color:#1E293B;">${escapeHtml(c.ssm_registration_no)}</div>
                  <div style="font-size:0.72rem;color:#047857;">${escapeHtml(c.kkm_permit_no || 'Permit KKM belum diisi')}</div>
                </td>
                <td style="padding:12px;">
                  <div style="font-weight:700;color:#334155;">📍 ${escapeHtml(c.state_coverage)}</div>
                  <div style="font-size:0.72rem;color:#64748B;">${escapeHtml(c.company_email)} · ${escapeHtml(c.contact_phone)}</div>
                </td>
                <td style="padding:12px;">
                  <div style="font-weight:800;color:#C61E2F;">${(c.default_commission_bps / 100).toFixed(1)}% Komisen AFAMS</div>
                  <div style="font-size:0.7rem;color:#64748B;">Kutipan Tunai Rakan: <b>${c.cash_collection_allowed ? 'Dibenarkan' : 'Tidak'}</b></div>
                </td>
                <td style="padding:12px;">
                  ${statusBadgeHtml(c.approval_status)}
                  ${c.approved_by_name ? `<div style="font-size:0.68rem;color:#64748B;margin-top:3px;">Oleh: ${escapeHtml(c.approved_by_name)}</div>` : ''}
                </td>
                <td style="padding:12px;text-align:right;">
                  <div style="display:inline-flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
                    ${companyActionButtons(c)}
                    ${isLiveData() ? '' : `<button type="button" class="btn-open-partner-portal-as" data-comp-email="${escapeHtml(c.company_email)}" style="padding:5px 10px;border-radius:7px;background:#F1F5F9;color:#0F172A;border:1px solid #CBD5E1;font-size:0.73rem;font-weight:700;cursor:pointer;">
                      👁️ Pratonton Portal Rakan
                    </button>`}
                  </div>
                </td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderHqTabJemputan() {
  const invitations = hqInvitations();
  const pendingComps = hqCompanies().filter(c => REVIEWABLE.includes(c.approval_status));

  return `
    <div style="display:grid;grid-template-columns:1fr 1.3fr;gap:18px;">
      <!-- Create Partner Invitation Form -->
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 4px 0;font-size:1rem;font-weight:800;color:#0F172A;">➕ Jemput Syarikat Rakan Ambulans Baharu</h3>
        <p style="margin:0 0 14px 0;font-size:0.75rem;color:#64748B;">Menjana Kod Jemputan satu-kali-guna (SHA-256). Jemputan tidak memberi kelulusan automatik.</p>

        <form id="formCreatePartnerInvite" style="display:flex;flex-direction:column;gap:10px;">
          <div>
            <label style="font-size:0.72rem;font-weight:800;color:#334155;">NAMA SYARIKAT RAKAN AMBULANS *</label>
            <input type="text" id="invCompName" required placeholder="Cth: MedicOne Ambulance Sdn. Bhd." style="width:100%;padding:8px 10px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;margin-top:3px;">
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <div>
              <label style="font-size:0.72rem;font-weight:800;color:#334155;">NO. PENDAFTARAN SSM *</label>
              <input type="text" id="invCompSsm" required placeholder="202301018899" style="width:100%;padding:8px 10px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;margin-top:3px;">
            </div>
            <div>
              <label style="font-size:0.72rem;font-weight:800;color:#334155;">KAWASAN LIPUTAN NEGERI *</label>
              <input type="text" id="invCompState" required value="Kelantan &amp; Terengganu" style="width:100%;padding:8px 10px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;margin-top:3px;">
            </div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <div>
              <label style="font-size:0.72rem;font-weight:800;color:#334155;">NAMA PENGARAH / PENTADBIR *</label>
              <input type="text" id="invRecipName" required placeholder="En. Ahmad Faizal" style="width:100%;padding:8px 10px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;margin-top:3px;">
            </div>
            <div>
              <label style="font-size:0.72rem;font-weight:800;color:#334155;">NO. TELEFON RASMI *</label>
              <input type="text" id="invRecipPhone" required placeholder="019-988 1122" style="width:100%;padding:8px 10px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;margin-top:3px;">
            </div>
          </div>
          <div style="display:grid;grid-template-columns:1.3fr 0.7fr;gap:10px;">
            <div>
              <label style="font-size:0.72rem;font-weight:800;color:#334155;">EMEL RASMI PENTADBIR RAKAN *</label>
              <input type="email" id="invRecipEmail" required placeholder="admin@medicone.my" style="width:100%;padding:8px 10px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;margin-top:3px;">
            </div>
            <div>
              <label style="font-size:0.72rem;font-weight:800;color:#334155;">KOMISEN AFAMS (%)</label>
              <input type="number" id="invCompCommPct" value="5" min="0" max="50" step="0.5" style="width:100%;padding:8px 10px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;margin-top:3px;">
            </div>
          </div>
          <button type="submit" style="margin-top:6px;padding:10px 14px;background:#C61E2F;color:#fff;border:none;border-radius:10px;font-weight:800;font-size:0.82rem;cursor:pointer;">
            🔐 Jana Kod Jemputan Rakan Ambulans
          </button>
        </form>

        ${issuedCodeAlertHtml()}
      </div>

      <!-- Pending Approvals & Sent Invitations -->
      <div style="display:flex;flex-direction:column;gap:14px;">
        <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
          <h3 style="margin:0 0 10px 0;font-size:0.98rem;font-weight:800;color:#0F172A;">⏳ Senarai Menunggu Semakan &amp; Kelulusan HQ (${pendingComps.length})</h3>
          ${
            pendingComps.length === 0
              ? `<div style="padding:14px;background:#F8FAFC;border-radius:10px;font-size:0.8rem;color:#64748B;">Tiada syarikat rakan yang menunggu kelulusan buat masa ini.</div>`
              : pendingComps
                  .map(
                    c => `
                <div style="padding:12px;border:1px solid #E2E8F0;border-radius:12px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:10px;">
                  <div>
                    <div style="font-weight:800;color:#0F172A;">${escapeHtml(c.company_name)} ${statusBadgeHtml(c.approval_status)}</div>
                    <div style="font-size:0.74rem;color:#64748B;margin-top:2px;">SSM: ${escapeHtml(c.ssm_registration_no)} · Emel: ${escapeHtml(c.company_email)}</div>
                  </div>
                  <div style="display:flex;gap:6px;">
                    <button type="button" class="btn-hq-comp-action" data-comp-id="${c.id}" data-action="Luluskan" style="padding:6px 10px;background:#059669;color:#fff;border:none;border-radius:8px;font-size:0.74rem;font-weight:700;cursor:pointer;">Luluskan</button>
                    ${c.approval_status === 'Menunggu Kelulusan' ? `<button type="button" class="btn-hq-comp-action" data-comp-id="${c.id}" data-action="Minta Pembetulan" style="padding:6px 10px;background:#EFF6FF;color:#1D4ED8;border:1px solid #BFDBFE;border-radius:8px;font-size:0.74rem;font-weight:700;cursor:pointer;">Minta Pembetulan</button>` : ''}
                    <button type="button" class="btn-hq-comp-action" data-comp-id="${c.id}" data-action="Tolak" style="padding:6px 10px;background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;border-radius:8px;font-size:0.74rem;font-weight:700;cursor:pointer;">Tolak</button>
                  </div>
                </div>
              `
                  )
                  .join('')
          }
        </div>

        <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
          <h3 style="margin:0 0 10px 0;font-size:0.95rem;font-weight:800;color:#0F172A;">🔑 Rekod Kod Jemputan Rakan (Kod Bertopeng)</h3>
          <div style="overflow-x:auto;">
            <table style="width:100%;border-collapse:collapse;font-size:0.78rem;">
              <thead>
                <tr style="background:#F8FAFC;border-bottom:1px solid #E2E8F0;text-align:left;">
                  <th style="padding:8px;">Kod Bertopeng</th>
                  <th style="padding:8px;">Syarikat &amp; Penerima</th>
                  <th style="padding:8px;">Status</th>
                  <th style="padding:8px;">Tamat Tempoh</th>
                  <th style="padding:8px;">Tindakan</th>
                </tr>
              </thead>
              <tbody>
                ${invitations.length === 0 ? '<tr><td colspan="5" style="padding:12px;color:#64748B;">Belum ada jemputan.</td></tr>' : ''}
                ${invitations
                  .map(
                    inv => `
                  <tr style="border-bottom:1px solid #F1F5F9;">
                    <td style="padding:8px;font-family:monospace;font-weight:800;">${escapeHtml(inv.masked_code)}</td>
                    <td style="padding:8px;">
                      <div style="font-weight:700;">${escapeHtml(inv.company_name)}</div>
                      <div style="font-size:0.7rem;color:#64748B;">${escapeHtml(inv.recipient_email)}</div>
                    </td>
                    <td style="padding:8px;">${statusBadgeHtml(inv.status)}</td>
                    <td style="padding:8px;font-size:0.72rem;color:#64748B;">${new Date(inv.expires_at).toLocaleDateString('ms-MY')}</td>
                    <td style="padding:8px;">${isLiveData() && inv.status === 'Dihantar' ? `<div style="display:flex;gap:6px;flex-wrap:wrap;"><button type="button" class="btn-hq-inv-action" data-inv-id="${escapeHtml(inv.id)}" data-op="REGENERATE_INVITATION" style="padding:4px 8px;border-radius:7px;background:#F1F5F9;color:#0F172A;border:1px solid #CBD5E1;font-size:0.72rem;font-weight:700;cursor:pointer;">Jana semula</button><button type="button" class="btn-hq-inv-action" data-inv-id="${escapeHtml(inv.id)}" data-op="REVOKE_INVITATION" style="padding:4px 8px;border-radius:7px;background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;font-size:0.72rem;font-weight:700;cursor:pointer;">Batalkan</button></div>` : ''}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;
}

/* ---- Stage 2: partner vehicles & drivers on the database ---- */
const REGISTRABLE_COMPANY_STATUSES = ['Menunggu Kelulusan', 'Perlu Pembetulan', 'Aktif'];

function companyNameOf(id) {
  const comp = hqData.companies.find(x => x.id === id);
  return comp ? comp.company_name : '\u2014';
}

/** "Insurans: 12 Mei 2027", amber within 30 days, red once expired. */
function expiryHtml(label, dateStr) {
  if (!dateStr) return `<span style="color:#B45309;font-weight:700;">${label}: belum diisi</span>`;
  const shown = new Date(`${dateStr}T00:00:00`).toLocaleDateString('ms-MY', { day: '2-digit', month: 'short', year: 'numeric' });
  const days = Math.floor((new Date(`${dateStr}T23:59:59`) - new Date()) / 86400000);
  if (days < 0) return `<span style="color:#B91C1C;font-weight:700;">${label}: ${shown} (tamat)</span>`;
  if (days <= 30) return `<span style="color:#B45309;font-weight:700;">${label}: ${shown} (${days} hari lagi)</span>`;
  return `<span>${label}: ${shown}</span>`;
}

/** Buttons follow the server's allowed status changes. */
function resourceActionButtons(type, row) {
  const btn = (action, label, style) =>
    `<button type="button" class="btn-hq-res-action" data-res-type="${type}" data-res-id="${escapeHtml(row.id)}" data-action="${action}" style="padding:4px 10px;border-radius:7px;font-size:0.72rem;font-weight:700;cursor:pointer;${style}">${label}</button>`;
  const ok = 'background:#059669;color:#fff;border:none;';
  const soft = 'background:#EFF6FF;color:#1D4ED8;border:1px solid #BFDBFE;';
  const warn = 'background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;';
  switch (row.approval_status) {
    case 'Menunggu Kelulusan':
      return btn('Luluskan', 'Luluskan', ok) + btn('Minta Pembetulan', 'Minta pembetulan', soft) + btn('Tolak', 'Tolak', warn);
    case 'Perlu Pembetulan':
      return btn('Luluskan', 'Luluskan', ok) + btn('Tolak', 'Tolak', warn);
    case 'Aktif':
      return btn('Gantung', 'Gantung', warn);
    case 'Digantung':
      return btn('Aktifkan Semula', 'Aktifkan semula', ok);
    default:
      return '';
  }
}

function renderHqTabArmadaLive() {
  const vehicles = hqData.vehicles;
  const drivers = hqData.drivers;
  const eligible = hqData.companies.filter(x => REGISTRABLE_COMPANY_STATUSES.includes(x.approval_status));
  const companyOptions = eligible.length
    ? eligible.map(x => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.company_name)} (${escapeHtml(x.approval_status)})</option>`).join('')
    : '';
  const field = (label, html) => `<label style="display:flex;flex-direction:column;gap:4px;font-size:0.74rem;font-weight:700;color:#334155;">${label}${html}</label>`;
  const input = (id, attrs = '') => `<input id="${id}" class="form-input-element" ${attrs}>`;
  const companySelect = id => `<select id="${id}" class="form-select-element" required><option value="">Pilih syarikat</option>${companyOptions}</select>`;
  const noCompany = '<p style="margin:0;font-size:0.8rem;color:#64748B;">Belum ada syarikat rakan yang boleh menerima pendaftaran. Jemput dan semak syarikat dahulu.</p>';
  const reasonLine = r => (r.rejection_reason && r.approval_status !== 'Aktif')
    ? `<div style="margin-top:6px;font-size:0.74rem;color:#9A3412;">Sebab: ${escapeHtml(r.rejection_reason)}</div>`
    : '';

  return `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:18px;">
      <section style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 4px 0;font-size:1rem;font-weight:800;color:#0F172A;">Armada rakan (${vehicles.length})</h3>
        <p style="margin:0 0 12px 0;font-size:0.78rem;color:#64748B;">Hanya kenderaan Aktif boleh menerima tugasan. Insurans dan cukai jalan mesti sah sebelum diluluskan.</p>
        <details style="margin-bottom:14px;border:1px solid #E2E8F0;border-radius:12px;padding:10px 12px;">
          <summary style="cursor:pointer;font-weight:800;font-size:0.84rem;color:#0F172A;">Daftar kenderaan</summary>
          ${eligible.length ? `
          <form id="formRegisterPartnerVehicle" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px;">
            <div style="grid-column:1/-1;">${field('Syarikat *', companySelect('regVehCompany'))}</div>
            ${field('No. plat *', input('regVehPlate', 'required placeholder="DDU 8892" autocomplete="off"'))}
            ${field('Model', input('regVehModel', 'placeholder="Toyota Hiace High Roof"'))}
            <div style="grid-column:1/-1;">${field('Jenis', `<select id="regVehType" class="form-select-element"><option>Type A - Patient Transport</option><option selected>Type B - Basic Life Support (BLS)</option><option>Type C - Advanced Life Support (ALS)</option></select>`)}</div>
            ${field('Tamat insurans', input('regVehInsurance', 'type="date"'))}
            ${field('Tamat cukai jalan', input('regVehRoadtax', 'type="date"'))}
            <div style="grid-column:1/-1;">${field('Peralatan', input('regVehEquipment', 'placeholder="Stretcher, oksigen, AED"'))}</div>
            <div style="grid-column:1/-1;"><button type="submit" class="btn-save-teal">Daftar kenderaan</button></div>
          </form>` : noCompany}
        </details>
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${vehicles.length ? '' : '<p style="margin:0;font-size:0.8rem;color:#64748B;">Belum ada kenderaan rakan didaftarkan.</p>'}
          ${vehicles.map(v => `
            <div style="padding:12px;border:1px solid #E2E8F0;border-radius:12px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <div><span style="font-family:var(--font-mono);font-weight:800;background:#0F172A;color:#fff;padding:2px 8px;border-radius:6px;">${escapeHtml(v.plate_number)}</span>
                  <span style="font-weight:700;font-size:0.84rem;color:#0F172A;margin-left:6px;">${escapeHtml(v.model || '')}</span></div>
                <div>${statusBadgeHtml(v.approval_status)}</div>
              </div>
              <div style="font-size:0.78rem;color:#475569;margin-top:6px;line-height:1.5;">
                <b>${escapeHtml(companyNameOf(v.company_id))}</b> · ${escapeHtml(v.vehicle_type || '')}<br>
                ${expiryHtml('Insurans', v.insurance_expiry)} · ${expiryHtml('Cukai jalan', v.roadtax_expiry)}
                ${v.equipment_list ? `<br>Peralatan: ${escapeHtml(v.equipment_list)}` : ''}
              </div>
              ${reasonLine(v)}
              <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:8px;flex-wrap:wrap;">${resourceActionButtons('vehicle', v)}</div>
            </div>`).join('')}
        </div>
      </section>

      <section style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 4px 0;font-size:1rem;font-weight:800;color:#0F172A;">Pemandu &amp; krew rakan (${drivers.length})</h3>
        <p style="margin:0 0 12px 0;font-size:0.78rem;color:#64748B;">No. KP, no. lesen dan lesen yang masih sah diperlukan sebelum diluluskan. Log masuk aplikasi pemandu dipautkan secara manual oleh HQ.</p>
        <details style="margin-bottom:14px;border:1px solid #E2E8F0;border-radius:12px;padding:10px 12px;">
          <summary style="cursor:pointer;font-weight:800;font-size:0.84rem;color:#0F172A;">Daftar pemandu</summary>
          ${eligible.length ? `
          <form id="formRegisterPartnerDriver" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px;">
            <div style="grid-column:1/-1;">${field('Syarikat *', companySelect('regDrvCompany'))}</div>
            <div style="grid-column:1/-1;">${field('Nama penuh *', input('regDrvName', 'required autocomplete="off"'))}</div>
            ${field('Emel *', input('regDrvEmail', 'type="email" required autocomplete="off"'))}
            ${field('Telefon *', input('regDrvPhone', 'type="tel" required'))}
            ${field('No. kad pengenalan', input('regDrvIc', 'placeholder="900101-03-1111" inputmode="numeric"'))}
            ${field('No. lesen', input('regDrvLicense'))}
            ${field('Tamat lesen', input('regDrvLicenseExpiry', 'type="date"'))}
            ${field('Kelayakan klinikal', input('regDrvQualification', 'placeholder="EMT / Pemandu Perubatan Terlatih"'))}
            <div style="grid-column:1/-1;"><button type="submit" class="btn-save-teal">Daftar pemandu</button></div>
          </form>` : noCompany}
        </details>
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${drivers.length ? '' : '<p style="margin:0;font-size:0.8rem;color:#64748B;">Belum ada pemandu rakan didaftarkan.</p>'}
          ${drivers.map(d => `
            <div style="padding:12px;border:1px solid #E2E8F0;border-radius:12px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <div style="font-weight:800;font-size:0.88rem;color:#0F172A;">${escapeHtml(d.full_name)}</div>
                <div>${statusBadgeHtml(d.approval_status)}</div>
              </div>
              <div style="font-size:0.78rem;color:#475569;margin-top:6px;line-height:1.5;">
                <b>${escapeHtml(companyNameOf(d.company_id))}</b> · ${escapeHtml(d.phone || '')} · ${escapeHtml(d.email || '')}<br>
                KP: ${escapeHtml(d.ic_number || 'belum diisi')} · Lesen: ${escapeHtml(d.license_no || 'belum diisi')} · ${expiryHtml('Tamat lesen', d.license_expiry)}<br>
                Kelayakan: ${escapeHtml(d.clinical_qualification || '\u2014')}
              </div>
              ${reasonLine(d)}
              <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:8px;flex-wrap:wrap;">${resourceActionButtons('driver', d)}</div>
            </div>`).join('')}
        </div>
      </section>
    </div>`;
}

function renderHqTabArmada() {
  if (isLiveData()) return renderHqTabArmadaLive();
  const vehicles = getPartnerVehicles();
  const drivers = getPartnerDrivers();

  return `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:18px;">
      <!-- Partner Vehicles -->
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 4px 0;font-size:1rem;font-weight:800;color:#0F172A;">🚑 Kelulusan Armada Rakan Ambulans (${vehicles.length})</h3>
        <p style="margin:0 0 12px 0;font-size:0.75rem;color:#64748B;">Hanya ambulans berstatus Aktif &amp; Tersedia boleh ditugaskan untuk misi pesakit</p>
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${vehicles
            .map(
              v => `
            <div style="padding:12px;border:1px solid #E2E8F0;border-radius:12px;background:#F8FAFC;">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <div>
                  <span style="font-family:monospace;font-weight:900;font-size:0.9rem;background:#0F172A;color:#fff;padding:2px 8px;border-radius:6px;">${escapeHtml(v.plate_number)}</span>
                  <span style="font-weight:800;font-size:0.84rem;color:#0F172A;margin-left:6px;">${escapeHtml(v.model)}</span>
                </div>
                <div style="display:flex;gap:6px;">
                  ${statusBadgeHtml(v.approval_status)}
                  ${statusBadgeHtml(v.availability_status)}
                </div>
              </div>
              <div style="font-size:0.74rem;color:#475569;margin-top:6px;">
                🏢 <b>${escapeHtml(v.company_name)}</b> · ${escapeHtml(v.vehicle_type)}<br>
                🩺 Alatan: ${escapeHtml(v.equipment_list)}
              </div>
              <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:8px;">
                ${
                  v.approval_status !== 'Aktif'
                    ? `<button type="button" class="btn-hq-res-action" data-res-type="vehicle" data-res-id="${v.id}" data-action="Luluskan" style="padding:4px 10px;background:#059669;color:#fff;border:none;border-radius:6px;font-size:0.72rem;font-weight:700;cursor:pointer;">✓ Luluskan Unit</button>`
                    : ''
                }
                ${
                  v.approval_status !== 'Ditolak'
                    ? `<button type="button" class="btn-hq-res-action" data-res-type="vehicle" data-res-id="${v.id}" data-action="Tolak" style="padding:4px 10px;background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;border-radius:6px;font-size:0.72rem;font-weight:700;cursor:pointer;">Tolak</button>`
                    : ''
                }
              </div>
            </div>
          `
            )
            .join('')}
        </div>
      </div>

      <!-- Partner Drivers -->
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 4px 0;font-size:1rem;font-weight:800;color:#0F172A;">👨‍⚕️ Kelulusan Pemandu &amp; Krew Rakan (${drivers.length})</h3>
        <p style="margin:0 0 12px 0;font-size:0.75rem;color:#64748B;">Semakan lesen memandu, kelayakan klinikal EMT/MA dan status ketersediaan</p>
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${drivers
            .map(
              d => `
            <div style="padding:12px;border:1px solid #E2E8F0;border-radius:12px;background:#F8FAFC;">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <div style="font-weight:800;font-size:0.86rem;color:#0F172A;">${escapeHtml(d.full_name)}</div>
                <div style="display:flex;gap:6px;">
                  ${statusBadgeHtml(d.approval_status)}
                  ${statusBadgeHtml(d.availability_status)}
                </div>
              </div>
              <div style="font-size:0.74rem;color:#475569;margin-top:6px;">
                🏢 <b>${escapeHtml(d.company_name)}</b> · 📞 ${escapeHtml(d.phone)}<br>
                🎓 Kelayakan: <b>${escapeHtml(d.clinical_qualification)}</b> · Emel: ${escapeHtml(d.email)}
              </div>
              <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:8px;">
                ${
                  d.approval_status !== 'Aktif'
                    ? `<button type="button" class="btn-hq-res-action" data-res-type="driver" data-res-id="${d.id}" data-action="Luluskan" style="padding:4px 10px;background:#059669;color:#fff;border:none;border-radius:6px;font-size:0.72rem;font-weight:700;cursor:pointer;">✓ Luluskan Pemandu</button>`
                    : ''
                }
                ${
                  d.approval_status !== 'Ditolak'
                    ? `<button type="button" class="btn-hq-res-action" data-res-type="driver" data-res-id="${d.id}" data-action="Tolak" style="padding:4px 10px;background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;border-radius:6px;font-size:0.72rem;font-weight:700;cursor:pointer;">Tolak</button>`
                    : ''
                }
              </div>
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    </div>
  `;
}

/* ---- Stage 3: partner trip offers on the database ---- */
const LIVE_TRIP_STATES = ['Unassigned', 'Assigned', 'En Route', 'On Scene', 'In Transit'];
const NEXT_TRIP_STEP = {
  Assigned: { next: 'En Route', label: 'Dalam perjalanan' },
  'En Route': { next: 'On Scene', label: 'Tiba di lokasi' },
  'On Scene': { next: 'In Transit', label: 'Bawa pesakit' },
  'In Transit': { next: 'Completed Pending Review', label: 'Selesai trip' }
};
const TRIP_LABEL = {
  Unassigned: 'Menunggu ambulans',
  Assigned: 'Ambulans ditetapkan',
  'En Route': 'Dalam perjalanan',
  'On Scene': 'Di lokasi',
  'In Transit': 'Membawa pesakit',
  'Completed Pending Review': 'Selesai, menunggu semakan HQ',
  'Verified Completed': 'Disahkan selesai',
  Cancelled: 'Dibatalkan'
};
const OFFER_LABEL = { Offered: 'Menunggu jawapan', Declined: 'Ditolak', Expired: 'Tamat tempoh', Withdrawn: 'Ditarik balik' };
const rm = cents => `RM ${(Number(cents || 0) / 100).toFixed(2)}`;
const shortTime = iso => (iso ? new Date(iso).toLocaleString('ms-MY', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');

function tripButton(op, offerId, label, style, extra = '') {
  return `<button type="button" class="btn-hq-trip-action" data-op="${op}" data-offer-id="${escapeHtml(offerId)}" ${extra} style="padding:5px 10px;border-radius:7px;font-size:0.73rem;font-weight:700;cursor:pointer;${style}">${label}</button>`;
}

function liveOfferActionsHtml(o) {
  const ok = 'background:#059669;color:#fff;border:none;';
  const soft = 'background:#EFF6FF;color:#1D4ED8;border:1px solid #BFDBFE;';
  const warn = 'background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;';
  const plain = 'background:#fff;color:#334155;border:1px solid #CBD5E1;';

  if (o.offer_status === 'Offered') {
    if (new Date(o.expires_at) <= new Date()) {
      return `<span style="font-size:0.74rem;color:#B91C1C;font-weight:700;">Tamat tempoh. Tarik balik dan hantar tawaran baharu jika perlu.</span>${tripButton('WITHDRAW_OFFER', o.id, 'Tarik balik', plain)}`;
    }
    return tripButton('RESPOND_OFFER', o.id, 'Rekod terima', ok, 'data-decision="Accept"')
      + tripButton('RESPOND_OFFER', o.id, 'Rekod tolak', warn, 'data-decision="Decline"')
      + tripButton('WITHDRAW_OFFER', o.id, 'Tarik balik', plain);
  }
  if (o.offer_status !== 'Accepted') return '';

  const cancel = tripButton('CANCEL_TRIP', o.id, 'Batalkan trip', warn);
  if (o.trip_status === 'Unassigned') {
    const free = r => r.company_id === o.company_id && r.approval_status === 'Aktif' && r.availability_status === 'Tersedia';
    const vehicles = hqData.vehicles.filter(free);
    const drivers = hqData.drivers.filter(free);
    if (!vehicles.length || !drivers.length) {
      return `<span style="font-size:0.74rem;color:#B45309;font-weight:700;">${!vehicles.length ? 'Tiada ambulans Aktif yang tersedia' : 'Tiada pemandu Aktif yang tersedia'} bagi syarikat ini.</span>${cancel}`;
    }
    return `
      <select class="form-select-element trip-assign-vehicle" data-offer-id="${escapeHtml(o.id)}" aria-label="Ambulans rakan" style="max-width:170px;padding:5px 8px;font-size:0.76rem;">
        ${vehicles.map(v => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.plate_number)}</option>`).join('')}
      </select>
      <select class="form-select-element trip-assign-driver" data-offer-id="${escapeHtml(o.id)}" aria-label="Pemandu rakan" style="max-width:190px;padding:5px 8px;font-size:0.76rem;">
        ${drivers.map(d => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.full_name)}</option>`).join('')}
      </select>
      ${tripButton('ASSIGN_RESOURCES', o.id, 'Tetapkan', ok)}${cancel}`;
  }
  const step = NEXT_TRIP_STEP[o.trip_status];
  if (step) return tripButton('UPDATE_PROGRESS', o.id, step.label, step.next === 'Completed Pending Review' ? ok : soft, `data-next="${step.next}"`) + cancel;
  if (o.trip_status === 'Completed Pending Review') {
    return '<span style="font-size:0.74rem;color:#64748B;">Semak bukti serahan, kemudian sahkan untuk merekod komisen.</span>'
      + tripButton('VERIFY_COMPLETION', o.id, 'Sahkan selesai &amp; rekod komisen', ok);
  }
  return '';
}

function liveOfferCardHtml(o) {
  const isOpen = o.offer_status === 'Offered';
  const statusText = o.offer_status === 'Accepted' ? (TRIP_LABEL[o.trip_status] || o.trip_status) : (OFFER_LABEL[o.offer_status] || o.offer_status);
  const badgeKey = o.offer_status === 'Accepted' ? o.trip_status : o.offer_status;
  const reason = o.decline_reason || o.withdrawn_reason || o.cancellation_reason;
  const details = [];
  if (isOpen) details.push(`Tamat: ${shortTime(o.expires_at)}`);
  if (o.patient_name) details.push(`Pesakit: ${escapeHtml(o.patient_name)}${o.patient_phone ? ` (${escapeHtml(o.patient_phone)})` : ''}`);
  if (o.assigned_plate) details.push(`Ambulans: <span style="font-family:var(--font-mono);font-weight:700;">${escapeHtml(o.assigned_plate)}</span> · ${escapeHtml(o.assigned_driver_name || '')}`);
  if (o.handover_receiver_name) details.push(`Diserahkan kepada ${escapeHtml(o.handover_receiver_name)}${o.cash_collected_by_partner_cents ? ` · Tunai dikutip ${rm(o.cash_collected_by_partner_cents)}` : ''}`);

  return `
    <article style="padding:14px;border:1px solid #E2E8F0;border-radius:12px;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
        <div>
          <div style="font-weight:800;font-size:0.9rem;color:#0F172A;">${escapeHtml(o.invoice_number)} <span style="font-weight:600;color:#475569;">· ${escapeHtml(o.company_name)}</span></div>
          <div style="font-size:0.78rem;color:#475569;margin-top:3px;">${escapeHtml(o.origin_area || '')} &rarr; ${escapeHtml(o.destination_area || '')}${o.distance_km ? ` · ${Number(o.distance_km).toFixed(1)} km` : ''}${o.trip_type ? ` · ${escapeHtml(o.trip_type)}` : ''}</div>
        </div>
        ${statusBadgeHtml(badgeKey, statusText)}
      </div>
      <div style="display:flex;gap:18px;flex-wrap:wrap;margin-top:10px;font-size:0.78rem;color:#334155;">
        <span>Invois <b>${rm(o.customer_invoice_cents)}</b></span>
        <span>Komisen ${((o.commission_rate_bps || 0) / 100).toFixed(1)}% <b style="color:#C61E2F;">${rm(o.commission_amount_cents)}</b></span>
        <span>Bahagian rakan <b style="color:#047857;">${rm(o.partner_share_cents)}</b></span>
      </div>
      ${details.length ? `<div style="font-size:0.78rem;color:#475569;margin-top:8px;line-height:1.6;">${details.join('<br>')}</div>` : ''}
      ${reason ? `<div style="margin-top:6px;font-size:0.76rem;color:#9A3412;">Sebab: ${escapeHtml(reason)}</div>` : ''}
      <div style="display:flex;justify-content:flex-end;align-items:center;gap:6px;margin-top:10px;flex-wrap:wrap;">${liveOfferActionsHtml(o)}</div>
    </article>`;
}

function renderHqTabTugasanLive() {
  const offers = hqData.offers;
  const activeCompanies = hqData.companies.filter(c => c.approval_status === 'Aktif');
  const busyInvoices = new Set(offers
    .filter(o => o.offer_status === 'Offered' || (o.offer_status === 'Accepted' && o.trip_status !== 'Cancelled'))
    .map(o => o.invoice_number));
  const bookings = hqData.candidateBookings.filter(b => !busyInvoices.has(b.invoice_number));
  const field = (label, html) => `<label style="display:flex;flex-direction:column;gap:4px;font-size:0.74rem;font-weight:700;color:#334155;">${label}${html}</label>`;

  const current = offers.filter(o => o.offer_status === 'Offered' || (o.offer_status === 'Accepted' && [...LIVE_TRIP_STATES, 'Completed Pending Review'].includes(o.trip_status)));
  const done = offers.filter(o => !current.includes(o));

  let form;
  if (!activeCompanies.length) {
    form = '<p style="margin:0;font-size:0.8rem;color:#64748B;">Belum ada syarikat rakan berstatus Aktif. Luluskan syarikat di tab Jemputan &amp; Kelulusan dahulu.</p>';
  } else if (!bookings.length) {
    form = '<p style="margin:0;font-size:0.8rem;color:#64748B;">Tiada tempahan diluluskan yang masih menunggu ambulans.</p>';
  } else {
    form = `
      <form id="formLiveCreatePartnerOffer" style="display:grid;grid-template-columns:2fr 1.4fr 0.8fr auto;gap:10px;align-items:end;">
        ${field('Tempahan diluluskan *', `<select id="liveOfferInvoice" class="form-select-element" required>${bookings.map(b => `<option value="${escapeHtml(b.invoice_number)}">${escapeHtml(b.invoice_number)} · ${escapeHtml(b.origin_name || '')} &rarr; ${escapeHtml(b.destination_name || '')} · RM ${Number(b.total_fare || 0).toFixed(2)}</option>`).join('')}</select>`)}
        ${field('Syarikat rakan *', `<select id="liveOfferCompany" class="form-select-element" required>${activeCompanies.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.company_name)} (${((c.default_commission_bps ?? 500) / 100).toFixed(1)}%)</option>`).join('')}</select>`)}
        ${field('Tempoh jawapan', `<select id="liveOfferHours" class="form-select-element"><option value="0.5">30 minit</option><option value="1">1 jam</option><option value="2" selected>2 jam</option><option value="6">6 jam</option><option value="24">24 jam</option></select>`)}
        <button type="submit" class="btn-save-teal" style="white-space:nowrap;">Hantar tawaran</button>
      </form>`;
  }

  return `
    <div style="display:flex;flex-direction:column;gap:18px;">
      <section style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 4px 0;font-size:1rem;font-weight:800;color:#0F172A;">Tawarkan tempahan kepada rakan</h3>
        <p style="margin:0 0 14px 0;font-size:0.78rem;color:#64748B;">Harga diambil terus daripada tempahan dan dikunci oleh pelayan. Butiran pesakit hanya dikongsi selepas rakan menerima. Satu tempahan hanya boleh ada satu tawaran aktif.</p>
        ${form}
      </section>

      <section style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 4px 0;font-size:1rem;font-weight:800;color:#0F172A;">Tawaran &amp; trip berjalan (${current.length})</h3>
        <p style="margin:0 0 12px 0;font-size:0.78rem;color:#64748B;">Rakan belum mempunyai log masuk sendiri, jadi HQ merekod jawapan dan kemas kini bagi pihak mereka. Setiap tindakan dicatat dalam log audit rakan.</p>
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${current.length ? current.map(liveOfferCardHtml).join('') : '<p style="margin:0;font-size:0.8rem;color:#64748B;">Tiada tawaran terbuka atau trip yang sedang berjalan.</p>'}
        </div>
      </section>

      ${done.length ? `
      <details style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:14px 18px;">
        <summary style="cursor:pointer;font-weight:800;font-size:0.9rem;color:#0F172A;">Sejarah tawaran (${done.length})</summary>
        <div style="display:flex;flex-direction:column;gap:10px;margin-top:12px;">${done.map(liveOfferCardHtml).join('')}</div>
      </details>` : ''}
    </div>`;
}

function renderHqTabTugasan() {
  if (isLiveData()) return renderHqTabTugasanLive();
  const activeCompanies = getPartnerCompanies().filter(c => c.approval_status === 'Aktif');
  const offers = getPartnerTripOffers();

  return `
    <div style="display:flex;flex-direction:column;gap:18px;">
      <!-- Create New Partner Trip Offer -->
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 4px 0;font-size:1rem;font-weight:800;color:#0F172A;">📤 Tawarkan Tugasan Tempahan Kepada Syarikat Rakan Diluluskan</h3>
        <p style="margin:0 0 14px 0;font-size:0.76rem;color:#64748B;">Pilih syarikat rakan berstatus Aktif. Sistem akan mengunci snapshot harga pelanggan, komisen 5% Al-Farhain dan 95% bahagian rakan.</p>

        <form id="formCreatePartnerOffer" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:10px;align-items:end;">
          <div>
            <label style="font-size:0.7rem;font-weight:800;color:#334155;">NO. INVOIS TEMPAHAN *</label>
            <input type="text" id="offerInvNo" required value="AMC-RKN-${Math.floor(5100 + Math.random() * 800)}" style="width:100%;padding:8px 10px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;margin-top:3px;font-family:monospace;font-weight:700;">
          </div>
          <div>
            <label style="font-size:0.7rem;font-weight:800;color:#334155;">SYARIKAT RAKAN DILULUSKAN *</label>
            <select id="offerCompanyId" required style="width:100%;padding:8px 10px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;margin-top:3px;">
              ${activeCompanies.map(c => `<option value="${c.id}">${escapeHtml(c.company_name)} (Komisen ${(c.default_commission_bps / 100).toFixed(0)}%)</option>`).join('')}
            </select>
          </div>
          <div>
            <label style="font-size:0.7rem;font-weight:800;color:#334155;">LOKASI PENGAMBILAN *</label>
            <input type="text" id="offerOrigin" required value="Kuala Krai, Kelantan" style="width:100%;padding:8px 10px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;margin-top:3px;">
          </div>
          <div>
            <label style="font-size:0.7rem;font-weight:800;color:#334155;">DESTINASI HOSPITAL *</label>
            <input type="text" id="offerDest" required value="HRPZ II Kota Bharu" style="width:100%;padding:8px 10px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;margin-top:3px;">
          </div>
          <div>
            <label style="font-size:0.7rem;font-weight:800;color:#334155;">JUMLAH LAYAK KOMISEN (RM) *</label>
            <input type="number" id="offerEligibleRm" required value="500" min="50" step="10" style="width:100%;padding:8px 10px;border:1px solid #CBD5E1;border-radius:8px;font-size:0.8rem;margin-top:3px;font-weight:800;">
          </div>
          <div>
            <button type="submit" style="width:100%;padding:9px 14px;background:#C61E2F;color:#fff;border:none;border-radius:8px;font-weight:800;font-size:0.8rem;cursor:pointer;">
              🚀 Hantar Tawaran Tugasan
            </button>
          </div>
        </form>
      </div>

      <!-- Active & Historical Partner Trip Offers Table -->
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 12px 0;font-size:1rem;font-weight:800;color:#0F172A;">📋 Penjejakan Tawaran, Tugasan Lapangan &amp; Pengesahan Bukti Selesai</h3>
        <div style="overflow-x:auto;">
          <table style="width:100%;border-collapse:collapse;font-size:0.8rem;">
            <thead>
              <tr style="background:#F8FAFC;border-bottom:1.5px solid #E2E8F0;text-align:left;color:#475569;">
                <th style="padding:10px;">No. Invois &amp; Syarikat</th>
                <th style="padding:10px;">Laluan &amp; Keperluan</th>
                <th style="padding:10px;">Snapshot Kewangan (5%)</th>
                <th style="padding:10px;">Status Tawaran &amp; Trip</th>
                <th style="padding:10px;">Ambulans / Bukti Selesai</th>
                <th style="padding:10px;text-align:right;">Tindakan HQ</th>
              </tr>
            </thead>
            <tbody>
              ${offers
                .map(
                  o => `
                <tr style="border-bottom:1px solid #F1F5F9;">
                  <td style="padding:10px;">
                    <div style="font-family:monospace;font-weight:900;color:#0F172A;">${escapeHtml(o.invoice_number)}</div>
                    <div style="font-size:0.73rem;font-weight:700;color:#334155;">${escapeHtml(o.company_name)}</div>
                  </td>
                  <td style="padding:10px;">
                    <div style="font-weight:700;color:#1E293B;">${escapeHtml(o.origin_area)} &rarr; ${escapeHtml(o.destination_area)}</div>
                    <div style="font-size:0.71rem;color:#64748B;">${o.distance_km} km · ${escapeHtml(o.required_crew)}</div>
                  </td>
                  <td style="padding:10px;">
                    <div>Invois: <b>${formatRmFromCents(o.customer_invoice_cents)}</b></div>
                    <div style="color:#C61E2F;font-weight:800;font-size:0.74rem;">Komisen (${o.commission_rate_bps / 100}%): ${formatRmFromCents(o.commission_amount_cents)}</div>
                    <div style="color:#047857;font-weight:800;font-size:0.74rem;">Bahagian Rakan: ${formatRmFromCents(o.partner_share_cents)}</div>
                  </td>
                  <td style="padding:10px;">
                    <div style="margin-bottom:4px;">Tawaran: ${statusBadgeHtml(o.offer_status)}</div>
                    <div>Operasi: ${statusBadgeHtml(o.trip_status)}</div>
                  </td>
                  <td style="padding:10px;font-size:0.73rem;">
                    ${
                      o.assigned_plate
                        ? `<div>🚑 <b>${escapeHtml(o.assigned_plate)}</b> · ${escapeHtml(o.assigned_driver_name)}</div>`
                        : `<div style="color:#94A3B8;">Belum ditetapkan ambulans</div>`
                    }
                    ${
                      o.handover_receiver_name
                        ? `<div style="color:#047857;margin-top:3px;">✓ Diserah kpd: <b>${escapeHtml(o.handover_receiver_name)}</b></div>`
                        : ''
                    }
                  </td>
                  <td style="padding:10px;text-align:right;">
                    ${
                      o.offer_status === 'Offered'
                        ? `<button type="button" class="btn-hq-withdraw-offer" data-offer-id="${o.id}" style="padding:5px 10px;background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;border-radius:6px;font-size:0.72rem;font-weight:700;cursor:pointer;">Tarik Balik</button>`
                        : ''
                    }
                    ${
                      o.offer_status === 'Accepted' && o.trip_status !== 'Verified Completed' && o.trip_status !== 'Cancelled'
                        ? `<button type="button" class="btn-hq-verify-completion" data-offer-id="${o.id}" style="padding:6px 10px;background:#059669;color:#fff;border:none;border-radius:6px;font-size:0.72rem;font-weight:800;cursor:pointer;">✓ Sahkan Selesai &amp; Akru Komisen</button>`
                        : ''
                    }
                    ${
                      o.trip_status === 'Verified Completed'
                        ? `<span style="font-size:0.72rem;font-weight:800;color:#047857;">✓ Komisen Diakru</span>`
                        : ''
                    }
                  </td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

/* ---- Stage 4: commission ledger, adjustments and settlements on the database ---- */
const CHANNEL_LABEL = {
  chip_online_hq: 'CHIP (HQ)',
  cash_collected_hq: 'Tunai (kaunter HQ)',
  cash_collected_partner: 'Tunai (dikutip rakan)',
  uncollected: 'Belum dikutip'
};
const LEDGER_LABEL = {
  Unsettled: 'Belum diselesaikan',
  'Pending Customer Payment': 'Menunggu bayaran pelanggan',
  'In Settlement Batch': 'Dalam penyata',
  Settled: 'Selesai dibayar',
  Disputed: 'Dipertikaikan',
  Voided: 'Dibatalkan'
};
const BATCH_LABEL = { Reviewed: 'Menunggu pembayaran', Settled: 'Selesai dibayar', Cancelled: 'Dibatalkan', Draft: 'Draf' };
const ADJUSTMENT_TYPES_LIVE = [
  ['Dispute Credit', 'Kredit pertikaian (tambah kepada rakan)'],
  ['Dispute Debit', 'Debit pertikaian (tolak daripada rakan)'],
  ['Partial Refund', 'Pulangan sebahagian kepada pelanggan'],
  ['Full Refund', 'Pulangan penuh kepada pelanggan'],
  ['Cancellation Charge', 'Caj pembatalan'],
  ['Cash Reconciliation', 'Penyesuaian tunai']
];

function netObligationHtml(l) {
  if (l.settlement_status === 'Pending Customer Payment') return '—';
  if (l.payable_to_partner_cents > 0) return `<span style="color:#047857;font-weight:800;">HQ bayar rakan ${rm(l.payable_to_partner_cents)}</span>`;
  if (l.receivable_from_partner_cents > 0) return `<span style="color:#B45309;font-weight:800;">Tuntut daripada rakan ${rm(l.receivable_from_partner_cents)}</span>`;
  return '—';
}

function renderHqTabKomisenLive() {
  const { ledger, batches, adjustments, auditLogs, companies } = hqData;
  const th = text => `<th style="padding:10px;font-weight:700;">${text}</th>`;
  const field = (label, html) => `<label style="display:flex;flex-direction:column;gap:4px;font-size:0.74rem;font-weight:700;color:#334155;">${label}${html}</label>`;
  const card = (title, intro, body) => `
    <section style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
      <h3 style="margin:0 0 4px 0;font-size:1rem;font-weight:800;color:#0F172A;">${title}</h3>
      ${intro ? `<p style="margin:0 0 12px 0;font-size:0.78rem;color:#64748B;">${intro}</p>` : ''}
      ${body}
    </section>`;

  // What each company could put into a new statement right now
  const ready = companies.map(c => {
    const rows = ledger.filter(l => l.company_id === c.id && l.settlement_status === 'Unsettled' && l.customer_payment_verified && !l.settlement_batch_id);
    const adjs = adjustments.filter(a => a.company_id === c.id && a.status === 'Approved' && !a.settlement_batch_id);
    const net = rows.reduce((s, l) => s + l.payable_to_partner_cents - l.receivable_from_partner_cents, 0)
      + adjs.reduce((s, a) => s + a.partner_share_adjustment_cents, 0);
    return { company: c, rows: rows.length, adjs: adjs.length, net };
  }).filter(x => x.rows || x.adjs);

  const ledgerTable = ledger.length ? `
    <div style="overflow-x:auto;">
      <table style="width:100%;border-collapse:collapse;font-size:0.79rem;">
        <thead><tr style="background:#F8FAFC;border-bottom:1.5px solid #E2E8F0;text-align:left;color:#475569;">
          ${th('Invois &amp; syarikat')}${th('Invois pelanggan')}${th('Komisen AFAMS')}${th('Bahagian rakan')}${th('Dikutip oleh')}${th('Kewajipan')}${th('Status')}${th('')}
        </tr></thead>
        <tbody>
          ${ledger.map(l => `
          <tr style="border-bottom:1px solid #F1F5F9;">
            <td style="padding:10px;"><div style="font-family:var(--font-mono);font-weight:800;">${escapeHtml(l.invoice_number)}</div><div style="font-size:0.7rem;color:#64748B;">${escapeHtml(l.company_name)}</div></td>
            <td style="padding:10px;font-weight:700;">${rm(l.customer_invoice_cents)}</td>
            <td style="padding:10px;font-weight:800;color:#C61E2F;">${rm(l.commission_amount_cents)} <span style="font-weight:600;color:#64748B;">(${(l.commission_rate_bps / 100).toFixed(1)}%)</span></td>
            <td style="padding:10px;font-weight:800;color:#047857;">${rm(l.partner_share_cents)}</td>
            <td style="padding:10px;font-size:0.74rem;">${escapeHtml(CHANNEL_LABEL[l.collection_channel] || l.collection_channel)}</td>
            <td style="padding:10px;font-size:0.76rem;">${netObligationHtml(l)}</td>
            <td style="padding:10px;">${statusBadgeHtml(l.settlement_status, LEDGER_LABEL[l.settlement_status])}</td>
            <td style="padding:10px;text-align:right;">${l.settlement_status === 'Pending Customer Payment'
              ? `<button type="button" class="btn-live-ledger-recheck" data-ledger-id="${escapeHtml(l.id)}" style="padding:5px 10px;border-radius:7px;font-size:0.72rem;font-weight:700;cursor:pointer;background:#EFF6FF;color:#1D4ED8;border:1px solid #BFDBFE;">Semak bayaran</button>` : ''}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>` : '<p style="margin:0;font-size:0.8rem;color:#64748B;">Belum ada komisen direkodkan. Komisen hanya direkodkan apabila HQ mengesahkan trip rakan selesai (tab Tugasan Rakan).</p>';

  const batchForm = ready.length ? `
    <form id="formLiveBatch" style="display:grid;grid-template-columns:2fr 1.4fr auto;gap:10px;align-items:end;margin-bottom:14px;">
      ${field('Syarikat rakan', `<select id="liveBatchCompany" class="form-select-element">${ready.map(x => `<option value="${escapeHtml(x.company.id)}">${escapeHtml(x.company.company_name)}: ${x.rows} trip, ${x.adjs} pelarasan, bersih ${rm(x.net)}</option>`).join('')}</select>`)}
      ${field('Catatan', '<input id="liveBatchNotes" class="form-input-element" placeholder="Cth: Disember 2026">')}
      <button type="submit" class="btn-save-teal" style="white-space:nowrap;">Jana penyata</button>
    </form>` : '<p style="margin:0 0 14px 0;font-size:0.78rem;color:#64748B;">Tiada komisen yang telah disahkan bayarannya atau pelarasan terbuka untuk dimasukkan ke penyata.</p>';

  const batchList = batches.length ? batches.map(b => {
    const net = b.net_settlement_cents;
    const direction = net > 0 ? 'HQ bayar rakan' : net < 0 ? 'Rakan bayar HQ' : 'Seimbang';
    return `
      <div style="padding:12px;border:1px solid #E2E8F0;border-radius:12px;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;">
          <div style="font-weight:800;color:#0F172A;font-size:0.86rem;">${escapeHtml(b.batch_reference)} <span style="font-weight:600;color:#475569;">· ${escapeHtml(b.company_name)}</span></div>
          ${statusBadgeHtml(b.status === 'Reviewed' ? 'Menunggu Kelulusan' : b.status === 'Settled' ? 'Aktif' : 'Dibatalkan', BATCH_LABEL[b.status] || b.status)}
        </div>
        <div style="font-size:0.76rem;color:#475569;margin-top:6px;line-height:1.6;">
          ${escapeHtml(b.period_start)} hingga ${escapeHtml(b.period_end)} · ${b.total_trips} trip · Komisen ${rm(b.total_commission_cents)}<br>
          ${direction}: <b style="color:${net >= 0 ? '#047857' : '#B45309'};">${rm(Math.abs(net))}</b>
          ${b.total_adjustments_cents ? ` · Pelarasan ${rm(b.total_adjustments_cents)}` : ''}
          ${b.payment_reference ? `<br>Rujukan bank: ${escapeHtml(b.payment_reference)}` : ''}
          ${b.status === 'Cancelled' && b.notes ? `<br>Sebab batal: ${escapeHtml(b.notes)}` : ''}
        </div>
        ${b.status === 'Reviewed' ? `<div style="display:flex;justify-content:flex-end;gap:6px;margin-top:8px;">
          <button type="button" class="btn-live-batch-action" data-op="CANCEL_SETTLEMENT_BATCH" data-batch-id="${escapeHtml(b.id)}" style="padding:5px 10px;border-radius:7px;font-size:0.73rem;font-weight:700;cursor:pointer;background:#fff;color:#334155;border:1px solid #CBD5E1;">Batal penyata</button>
          <button type="button" class="btn-live-batch-action" data-op="COMPLETE_SETTLEMENT_BATCH" data-batch-id="${escapeHtml(b.id)}" style="padding:5px 10px;border-radius:7px;font-size:0.73rem;font-weight:700;cursor:pointer;background:#059669;color:#fff;border:none;">Tandakan dibayar</button>
        </div>` : ''}
      </div>`;
  }).join('') : '<p style="margin:0;font-size:0.8rem;color:#64748B;">Belum ada penyata penyelesaian.</p>';

  const adjustmentForm = companies.length ? `
    <form id="formLiveAdjustment" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
      ${field('Syarikat *', `<select id="liveAdjCompany" class="form-select-element" required>${companies.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.company_name)}</option>`).join('')}</select>`)}
      ${field('Jenis *', `<select id="liveAdjType" class="form-select-element">${ADJUSTMENT_TYPES_LIVE.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>`)}
      ${field('No. invois (pilihan)', '<input id="liveAdjInvoice" class="form-input-element" placeholder="Mesti ada dalam lejar" autocomplete="off">')}
      ${field('Pelarasan bahagian rakan (RM) *', '<input id="liveAdjShare" class="form-input-element" type="number" step="0.01" placeholder="Negatif untuk tolak, cth -20" required>')}
      ${field('Pulangan kepada pelanggan (RM)', '<input id="liveAdjRefund" class="form-input-element" type="number" step="0.01" min="0" placeholder="0.00">')}
      ${field('Pelarasan komisen AFAMS (RM)', '<input id="liveAdjCommission" class="form-input-element" type="number" step="0.01" placeholder="0.00">')}
      <div style="grid-column:1/-1;">${field('Sebab rasmi *', '<input id="liveAdjReason" class="form-input-element" required minlength="5" placeholder="Wajib, untuk jejak audit">')}</div>
      <div style="grid-column:1/-1;"><button type="submit" class="btn-save-teal">Simpan pelarasan</button></div>
    </form>` : '<p style="margin:0;font-size:0.8rem;color:#64748B;">Belum ada syarikat rakan.</p>';

  const adjList = adjustments.slice(0, 6).map(a => `
    <div style="padding:8px 0;border-top:1px solid #F1F5F9;font-size:0.76rem;color:#475569;">
      <b style="color:#0F172A;">${escapeHtml(a.adjustment_reference)}</b> · ${escapeHtml(a.company_name)}${a.invoice_number ? ` · ${escapeHtml(a.invoice_number)}` : ''}<br>
      ${escapeHtml(a.adjustment_type)}: bahagian rakan ${rm(a.partner_share_adjustment_cents)} · ${a.status === 'Applied' ? 'dalam penyata' : 'menunggu penyata'}<br>
      <span style="color:#64748B;">${escapeHtml(a.reason)}</span>
    </div>`).join('');

  return `
    <div style="display:flex;flex-direction:column;gap:18px;">
      ${card('Lejar komisen', 'Komisen dikira daripada harga yang dikunci pada tawaran. Siapa yang mengutip wang pelanggan dibaca daripada rekod bayaran tempahan, bukan ditaip. Trip yang bayarannya belum lengkap tidak boleh masuk penyata.', ledgerTable)}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:18px;">
        ${card('Penyata penyelesaian', 'Jana penyata bagi satu syarikat, bayar secara manual melalui bank, kemudian tandakan dibayar dengan rujukan transaksi.', batchForm + `<div style="display:flex;flex-direction:column;gap:10px;">${batchList}</div>`)}
        ${card('Pelarasan kewangan', 'Pulangan, caj pembatalan dan pertikaian. Pelarasan yang diluluskan dimasukkan ke penyata seterusnya bagi syarikat itu.', adjustmentForm + (adjList ? `<div style="margin-top:12px;">${adjList}</div>` : ''))}
      </div>
      ${card('Log audit rakan &amp; kewangan', '', auditLogs.length ? `
        <div style="max-height:260px;overflow-y:auto;">
          <table style="width:100%;border-collapse:collapse;font-size:0.76rem;">
            <thead><tr style="background:#F8FAFC;border-bottom:1px solid #E2E8F0;text-align:left;">
              <th style="padding:7px;">Masa</th><th style="padding:7px;">Pelaku</th><th style="padding:7px;">Syarikat / invois</th><th style="padding:7px;">Tindakan</th><th style="padding:7px;">Catatan</th>
            </tr></thead>
            <tbody>${auditLogs.map(log => `
              <tr style="border-bottom:1px solid #F1F5F9;">
                <td style="padding:7px;color:#64748B;white-space:nowrap;">${shortTime(log.created_at)}</td>
                <td style="padding:7px;font-weight:700;">${escapeHtml(log.actor_name)} <span style="color:#64748B;font-weight:500;">(${escapeHtml(log.actor_role)})</span></td>
                <td style="padding:7px;">${escapeHtml(log.company_name || '-')}${log.invoice_number ? ` [${escapeHtml(log.invoice_number)}]` : ''}</td>
                <td style="padding:7px;font-family:var(--font-mono);font-weight:700;color:#C61E2F;">${escapeHtml(log.action)}</td>
                <td style="padding:7px;color:#334155;">${escapeHtml(log.reason || '')}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>` : '<p style="margin:0;font-size:0.8rem;color:#64748B;">Belum ada rekod audit.</p>')}
    </div>`;
}

function renderHqTabKomisen() {
  if (isLiveData()) return renderHqTabKomisenLive();
  const ledger = getPartnerCommissionLedger();
  const batches = getPartnerSettlementBatches();
  const adjustments = getPartnerFinancialAdjustments();
  const auditLogs = getPartnerAuditLogs();
  const companies = getPartnerCompanies();

  return `
    <div style="display:flex;flex-direction:column;gap:18px;">
      <!-- 1. Commission Ledger Table -->
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
          <div>
            <h3 style="margin:0;font-size:1rem;font-weight:800;color:#0F172A;">💰 Lejar Komisen 5% &amp; Obligasi Penyelesaian Rakan Ambulans</h3>
            <p style="margin:2px 0 0 0;font-size:0.75rem;color:#64748B;">Komisen hanya diakru selepas pengesahan selesai. Membezakan kutipan dalam talian CHIP HQ vs Tunai Rakan.</p>
          </div>
          <div style="display:flex;gap:8px;">
            <button type="button" id="btnGenerateSettlementBatchHq" style="padding:8px 14px;background:#0F172A;color:#fff;border:none;border-radius:8px;font-size:0.78rem;font-weight:800;cursor:pointer;">
              📄 Jana Penyata Penyelesaian (MediCare)
            </button>
          </div>
        </div>

        <div style="overflow-x:auto;">
          <table style="width:100%;border-collapse:collapse;font-size:0.79rem;">
            <thead>
              <tr style="background:#F8FAFC;border-bottom:1.5px solid #E2E8F0;text-align:left;color:#475569;">
                <th style="padding:10px;">Invois &amp; Syarikat</th>
                <th style="padding:10px;">Invois Pelanggan</th>
                <th style="padding:10px;">Asas Layak</th>
                <th style="padding:10px;">Komisen AFAMS (5%)</th>
                <th style="padding:10px;">Bahagian Rakan (95%)</th>
                <th style="padding:10px;">Saluran Kutipan</th>
                <th style="padding:10px;">Obligasi Bersih</th>
                <th style="padding:10px;">Status Penyelesaian</th>
              </tr>
            </thead>
            <tbody>
              ${ledger
                .map(
                  l => `
                <tr style="border-bottom:1px solid #F1F5F9;">
                  <td style="padding:10px;">
                    <div style="font-family:monospace;font-weight:800;">${escapeHtml(l.invoice_number)}</div>
                    <div style="font-size:0.7rem;color:#64748B;">${escapeHtml(l.company_name)}</div>
                  </td>
                  <td style="padding:10px;font-weight:700;">${formatRmFromCents(l.customer_invoice_cents)}</td>
                  <td style="padding:10px;">${formatRmFromCents(l.eligible_base_cents)}</td>
                  <td style="padding:10px;font-weight:800;color:#C61E2F;">${formatRmFromCents(l.commission_amount_cents)} (${(l.commission_rate_bps / 100).toFixed(0)}%)</td>
                  <td style="padding:10px;font-weight:800;color:#047857;">${formatRmFromCents(l.partner_share_cents)}</td>
                  <td style="padding:10px;font-size:0.73rem;font-weight:700;">${escapeHtml(l.collection_channel)}</td>
                  <td style="padding:10px;font-size:0.74rem;">
                    ${
                      l.payable_to_partner_cents > 0
                        ? `<span style="color:#047857;font-weight:800;">HQ Bayar Rakan: ${formatRmFromCents(l.payable_to_partner_cents)}</span>`
                        : l.receivable_from_partner_cents > 0
                        ? `<span style="color:#B45309;font-weight:800;">Tuntut Dari Rakan: ${formatRmFromCents(l.receivable_from_partner_cents)}</span>`
                        : `<span style="color:#64748B;">Menunggu Kutipan</span>`
                    }
                  </td>
                  <td style="padding:10px;">${statusBadgeHtml(l.settlement_status)}</td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <!-- 2. Settlement Batches & Financial Adjustments -->
      <div style="display:grid;grid-template-columns:1.2fr 1fr;gap:18px;">
        <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
          <h3 style="margin:0 0 10px 0;font-size:0.95rem;font-weight:800;color:#0F172A;">📑 Penyata Penyelesaian Manual (Settlement Batches)</h3>
          ${
            batches.length === 0
              ? `<div style="padding:12px;background:#F8FAFC;border-radius:10px;font-size:0.78rem;color:#64748B;">Belum ada penyata penyelesaian dijana. Klik "Jana Penyata Penyelesaian" di atas untuk mengumpulkan trip yang belum selesai.</div>`
              : batches
                  .map(
                    b => `
                <div style="padding:12px;border:1px solid #E2E8F0;border-radius:12px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;">
                  <div>
                    <div style="font-weight:800;color:#0F172A;">${escapeHtml(b.batch_reference)} · ${escapeHtml(b.company_name)} ${statusBadgeHtml(b.status)}</div>
                    <div style="font-size:0.74rem;color:#475569;margin-top:3px;">
                      Trip: ${b.total_trips} · Komisen 5%: <b>${formatRmFromCents(b.total_commission_cents)}</b> · Penyelesaian Bersih: <b style="color:#047857;">${formatRmFromCents(b.net_settlement_cents)}</b>
                    </div>
                    ${b.payment_reference ? `<div style="font-size:0.7rem;color:#047857;">Rujukan Bank: ${escapeHtml(b.payment_reference)}</div>` : ''}
                  </div>
                  ${
                    b.status !== 'Settled'
                      ? `<button type="button" class="btn-complete-settlement-batch" data-batch-id="${b.id}" style="padding:6px 12px;background:#059669;color:#fff;border:none;border-radius:8px;font-size:0.74rem;font-weight:800;cursor:pointer;">✓ Tandakan Selesai Dibayar</button>`
                      : ''
                  }
                </div>
              `
                  )
                  .join('')
          }
        </div>

        <!-- Add Financial Adjustment Form -->
        <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
          <h3 style="margin:0 0 8px 0;font-size:0.95rem;font-weight:800;color:#0F172A;">⚖️ Rekod Pelarasan Kewangan / Pulangan Wang</h3>
          <form id="formCreateAdjustment" style="display:flex;flex-direction:column;gap:8px;">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <select id="adjCompanyId" style="padding:7px;border:1px solid #CBD5E1;border-radius:7px;font-size:0.78rem;">
                ${companies.map(c => `<option value="${c.id}">${escapeHtml(c.company_name)}</option>`).join('')}
              </select>
              <select id="adjType" style="padding:7px;border:1px solid #CBD5E1;border-radius:7px;font-size:0.78rem;">
                <option value="Dispute Credit">Dispute Credit (+Rakan)</option>
                <option value="Dispute Debit">Dispute Debit (-Rakan)</option>
                <option value="Partial Refund">Pulangan Sebahagian</option>
                <option value="Cancellation Charge">Caj Pembatalan</option>
              </select>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <input type="text" id="adjInvNo" placeholder="No. Invois (Cth: AMC-RKN-5001)" style="padding:7px;border:1px solid #CBD5E1;border-radius:7px;font-size:0.78rem;">
              <input type="number" id="adjPartnerShareRm" required placeholder="Nilai Pelarasan RM (Cth: 25)" step="1" style="padding:7px;border:1px solid #CBD5E1;border-radius:7px;font-size:0.78rem;">
            </div>
            <input type="text" id="adjReason" required placeholder="Sebab rasmi pelarasan (Wajib untuk jejak audit)" style="padding:7px;border:1px solid #CBD5E1;border-radius:7px;font-size:0.78rem;">
            <button type="submit" style="padding:8px;background:#334155;color:#fff;border:none;border-radius:8px;font-size:0.78rem;font-weight:800;cursor:pointer;">
              + Simpan Pelarasan Berkelulusan
            </button>
          </form>
          ${
            adjustments.length > 0
              ? `<div style="margin-top:10px;font-size:0.73rem;color:#475569;">Pelarasan Terkini: ${adjustments
                  .slice(0, 2)
                  .map(a => `<b>${escapeHtml(a.adjustment_reference)}</b> (${escapeHtml(a.adjustment_type)}: ${formatRmFromCents(a.partner_share_adjustment_cents)})`)
                  .join(', ')}</div>`
              : ''
          }
        </div>
      </div>

      <!-- 3. Audit History -->
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 10px 0;font-size:0.95rem;font-weight:800;color:#0F172A;">🛡️ Log Audit Rakan Ambulans &amp; Kewangan</h3>
        <div style="max-height:220px;overflow-y:auto;">
          <table style="width:100%;border-collapse:collapse;font-size:0.76rem;">
            <thead>
              <tr style="background:#F8FAFC;border-bottom:1px solid #E2E8F0;text-align:left;">
                <th style="padding:7px;">Masa</th>
                <th style="padding:7px;">Pelaku &amp; Peranan</th>
                <th style="padding:7px;">Syarikat / Invois</th>
                <th style="padding:7px;">Tindakan</th>
                <th style="padding:7px;">Catatan / Sebab</th>
              </tr>
            </thead>
            <tbody>
              ${auditLogs
                .slice(0, 15)
                .map(
                  log => `
                <tr style="border-bottom:1px solid #F1F5F9;">
                  <td style="padding:7px;color:#64748B;">${new Date(log.created_at).toLocaleString('ms-MY')}</td>
                  <td style="padding:7px;font-weight:700;">${escapeHtml(log.actor_name)} (${escapeHtml(log.actor_role)})</td>
                  <td style="padding:7px;">${escapeHtml(log.company_name || '-')} ${log.invoice_number ? `[${escapeHtml(log.invoice_number)}]` : ''}</td>
                  <td style="padding:7px;font-family:monospace;font-weight:800;color:#C61E2F;">${escapeHtml(log.action)}</td>
                  <td style="padding:7px;color:#334155;">${escapeHtml(log.reason)}</td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function bindActiveHqTabEvents(root) {
  // Search & filter on Syarikat tab
  const searchIn = root.querySelector('#inputSearchPartnerComp');
  if (searchIn) {
    searchIn.addEventListener('input', e => {
      companySearchQuery = e.target.value;
      renderHqRakanAmbulansView();
    });
  }

  const statusSel = root.querySelector('#selectFilterPartnerStatus');
  if (statusSel) {
    statusSel.addEventListener('change', e => {
      companyStatusFilter = e.target.value;
      renderHqRakanAmbulansView();
    });
  }

  // Company review buttons (approve / correction / reject / suspend / reactivate)
  root.querySelectorAll('.btn-hq-comp-action').forEach(btn => {
    btn.addEventListener('click', async () => {
      const compId = btn.dataset.compId;
      const action = btn.dataset.action;
      let reason = '';
      if (['Minta Pembetulan', 'Tolak', 'Gantung'].includes(action)) {
        reason = window.prompt(`Sila nyatakan sebab rasmi untuk tindakan "${action}" (minimum 5 aksara):`, '');
        if (reason === null) return;
        if (reason.trim().length < 5) {
          alert('Sebab rasmi wajib diisi (minimum 5 aksara).');
          return;
        }
      } else if (!window.confirm(`Sahkan tindakan "${action}" bagi syarikat ini?`)) {
        return;
      }

      if (isLiveData()) {
        btn.disabled = true;
        try {
          await partnerManage('REVIEW_COMPANY', { companyId: compId, action, reason: reason.trim() });
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
          return;
        }
        await refreshPartnerHqData();
        return;
      }

      const res = reviewPartnerCompany(hqActor, { companyId: compId, action, reason });
      if (!res.success) {
        alert(res.error);
        return;
      }
      renderHqRakanAmbulansView();
      renderPartnerPortalView();
    });
  });

  // Regenerate / revoke an active invitation (live data only)
  root.querySelectorAll('.btn-hq-inv-action').forEach(btn => {
    btn.addEventListener('click', async () => {
      const op = btn.dataset.op;
      const question = op === 'REVOKE_INVITATION'
        ? 'Batalkan jemputan ini? Kod tidak lagi boleh digunakan.'
        : 'Jana kod baharu? Kod lama akan dibatalkan serta-merta.';
      if (!window.confirm(question)) return;
      btn.disabled = true;
      try {
        const data = await partnerManage(op, { invitation_id: btn.dataset.invId });
        if (data.shareableCodeOnce) {
          lastIssuedCode = { code: data.shareableCodeOnce, email: data.invitation?.recipient_email || '', link: data.activationLink || '' };
        }
      } catch (err) {
        alert(err.message);
        btn.disabled = false;
        return;
      }
      await refreshPartnerHqData();
    });
  });

  // Preview Partner Portal for a company
  root.querySelectorAll('.btn-open-partner-portal-as').forEach(btn => {
    btn.addEventListener('click', () => {
      const email = btn.dataset.compEmail;
      currentPartnerActor = { email, name: email.split('@')[0], role: 'partner_admin' };
      renderPartnerPortalView();
      navigatePortal('partnerPortalView');
    });
  });

  // Create Partner Invitation Form
  const formInv = root.querySelector('#formCreatePartnerInvite');
  if (formInv) {
    formInv.addEventListener('submit', async e => {
      e.preventDefault();
      const commPct = Number(document.getElementById('invCompCommPct')?.value || 5);
      const payload = {
        invitation_type: 'partner_admin',
        company_name: document.getElementById('invCompName')?.value,
        ssm_registration_no: document.getElementById('invCompSsm')?.value,
        state_coverage: document.getElementById('invCompState')?.value,
        recipient_name: document.getElementById('invRecipName')?.value,
        recipient_phone: document.getElementById('invRecipPhone')?.value,
        recipient_email: document.getElementById('invRecipEmail')?.value,
        default_commission_bps: Math.round(commPct * 100)
      };

      if (isLiveData()) {
        const submitBtn = formInv.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;
        try {
          const data = await partnerManage('CREATE_INVITATION', payload);
          lastIssuedCode = { code: data.shareableCodeOnce, email: data.invitation?.recipient_email || payload.recipient_email, link: data.activationLink || '' };
        } catch (err) {
          alert(err.message);
          if (submitBtn) submitBtn.disabled = false;
          return;
        }
        await refreshPartnerHqData();
        return;
      }

      const res = createPartnerInvitation(hqActor, payload);
      if (!res.success) {
        alert(res.error);
        return;
      }
      lastIssuedCode = { code: res.shareableCodeOnce, email: res.invitation.recipient_email, link: '' };
      renderHqRakanAmbulansView();
    });
  }

  // Approve/Reject Vehicle or Driver
  root.querySelectorAll('.btn-hq-res-action').forEach(btn => {
    btn.addEventListener('click', async () => {
      const resourceType = btn.dataset.resType;
      const resourceId = btn.dataset.resId;
      const action = btn.dataset.action;

      if (isLiveData()) {
        let reason = '';
        if (['Minta Pembetulan', 'Tolak', 'Gantung'].includes(action)) {
          reason = window.prompt(`Sila nyatakan sebab rasmi untuk tindakan "${action}" (minimum 5 aksara):`, '');
          if (reason === null) return;
          if (reason.trim().length < 5) {
            alert('Sebab rasmi wajib diisi (minimum 5 aksara).');
            return;
          }
        } else if (!window.confirm(`Sahkan tindakan "${action}"?`)) {
          return;
        }
        btn.disabled = true;
        try {
          await partnerManage('REVIEW_RESOURCE', { resourceType, resourceId, action, reason: reason.trim() });
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
          return;
        }
        await refreshPartnerHqData();
        return;
      }

      let reason = 'Diluluskan oleh HQ';
      if (action === 'Tolak') {
        reason = window.prompt('Sila nyatakan sebab penolakan:', '') || '';
        if (!reason.trim()) return;
      }
      const res = reviewPartnerResource(hqActor, { resourceType, resourceId, action, reason });
      if (!res.success) {
        alert(res.error);
        return;
      }
      renderHqRakanAmbulansView();
      renderPartnerPortalView();
    });
  });

  // Register a partner vehicle / driver (live data only)
  const val = id => (document.getElementById(id)?.value || '').trim();
  const bindRegister = (formId, operation, buildPayload) => {
    const form = root.querySelector(formId);
    if (!form) return;
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const submit = form.querySelector('button[type="submit"]');
      if (submit) submit.disabled = true;
      try {
        const data = await partnerManage(operation, buildPayload());
        if (data.message) alert(data.message);
      } catch (err) {
        alert(err.message);
        if (submit) submit.disabled = false;
        return;
      }
      await refreshPartnerHqData();
    });
  };
  bindRegister('#formRegisterPartnerVehicle', 'REGISTER_VEHICLE', () => ({
    company_id: val('regVehCompany'),
    plate_number: val('regVehPlate'),
    model: val('regVehModel'),
    vehicle_type: val('regVehType'),
    insurance_expiry: val('regVehInsurance'),
    roadtax_expiry: val('regVehRoadtax'),
    equipment_list: val('regVehEquipment')
  }));
  bindRegister('#formRegisterPartnerDriver', 'REGISTER_DRIVER', () => ({
    company_id: val('regDrvCompany'),
    full_name: val('regDrvName'),
    email: val('regDrvEmail'),
    phone: val('regDrvPhone'),
    ic_number: val('regDrvIc'),
    license_no: val('regDrvLicense'),
    license_expiry: val('regDrvLicenseExpiry'),
    clinical_qualification: val('regDrvQualification')
  }));

  // Live: offer an approved booking to an Aktif partner company
  const formLiveOffer = root.querySelector('#formLiveCreatePartnerOffer');
  if (formLiveOffer) {
    formLiveOffer.addEventListener('submit', async e => {
      e.preventDefault();
      const submit = formLiveOffer.querySelector('button[type="submit"]');
      if (submit) submit.disabled = true;
      try {
        await partnerManage('CREATE_OFFER', {
          invoice_number: val('liveOfferInvoice'),
          company_id: val('liveOfferCompany'),
          expires_hours: Number(val('liveOfferHours')) || 2
        });
      } catch (err) {
        alert(err.message);
        if (submit) submit.disabled = false;
        return;
      }
      await refreshPartnerHqData();
    });
  }

  // Live: offer and trip actions (HQ records partner answers on their behalf)
  root.querySelectorAll('.btn-hq-trip-action').forEach(btn => {
    btn.addEventListener('click', async () => {
      const op = btn.dataset.op;
      const offerId = btn.dataset.offerId;
      const offer = hqData.offers.find(o => o.id === offerId);
      if (!offer) return;
      const askReason = (question, fallback = '') => {
        const answer = window.prompt(question, fallback);
        if (answer === null) return null;
        if (answer.trim().length < 5) {
          alert('Sebab wajib diisi (minimum 5 aksara).');
          return null;
        }
        return answer.trim();
      };
      const payload = { offer_id: offerId };

      if (op === 'RESPOND_OFFER') {
        payload.decision = btn.dataset.decision;
        if (payload.decision === 'Decline') {
          const reason = askReason(`Sebab ${offer.company_name} menolak tawaran ini:`, 'Tiada ambulans/krew berkelapangan');
          if (reason === null) return;
          payload.reason = reason;
        } else if (!window.confirm(`Rekod bahawa ${offer.company_name} MENERIMA ${offer.invoice_number} pada ${rm(offer.partner_share_cents)} (bahagian rakan)? Butiran pesakit akan dikongsi dengan rakan.`)) {
          return;
        }
      } else if (op === 'WITHDRAW_OFFER') {
        const reason = window.prompt('Sebab tawaran ditarik balik (pilihan):', '');
        if (reason === null) return;
        payload.reason = reason.trim();
      } else if (op === 'CANCEL_TRIP') {
        const reason = askReason(`Sebab membatalkan trip ${offer.invoice_number} dengan ${offer.company_name}? Tempahan akan kembali kepada HQ untuk diagihkan semula.`);
        if (reason === null) return;
        payload.reason = reason;
      } else if (op === 'VERIFY_COMPLETION') {
        const bookingNote = offer.handover_receiver_name ? `Diserahkan kepada ${offer.handover_receiver_name}. ` : '';
        if (!window.confirm(`${bookingNote}Sahkan ${offer.invoice_number} selesai? Komisen ${rm(offer.commission_amount_cents)} akan direkodkan. Tindakan ini tidak boleh dibuat dua kali.`)) return;
      } else if (op === 'ASSIGN_RESOURCES') {
        payload.vehicle_id = root.querySelector(`.trip-assign-vehicle[data-offer-id="${CSS.escape(offerId)}"]`)?.value || '';
        payload.driver_id = root.querySelector(`.trip-assign-driver[data-offer-id="${CSS.escape(offerId)}"]`)?.value || '';
      } else if (op === 'UPDATE_PROGRESS') {
        payload.new_status = btn.dataset.next;
        if (payload.new_status === 'Completed Pending Review') {
          const receiver = window.prompt('Nama penerima pesakit di destinasi (contoh: SN Rohani, Wad Kecemasan):', '');
          if (receiver === null) return;
          const notes = window.prompt('Catatan penyerahan:', 'Pesakit diserahkan dalam keadaan stabil');
          if (notes === null) return;
          const evidence = { handover_receiver_name: receiver.trim(), completion_notes: notes.trim() };
          const company = hqData.companies.find(c => c.id === offer.company_id);
          if (company?.cash_collection_allowed) {
            const cash = window.prompt(`Tunai dikutip oleh rakan daripada pelanggan (RM, maksimum ${rm(offer.customer_invoice_cents)}). Biarkan 0 jika tiada:`, '0');
            if (cash === null) return;
            evidence.cash_collected_rm = Number(cash) || 0;
          }
          payload.completion_evidence = evidence;
        } else if (!window.confirm(`Kemas kini ${offer.invoice_number} kepada "${TRIP_LABEL[payload.new_status]}"?`)) {
          return;
        }
      }

      btn.disabled = true;
      try {
        await partnerManage(op, payload);
      } catch (err) {
        alert(err.message);
        btn.disabled = false;
        await refreshPartnerHqData();
        return;
      }
      await refreshPartnerHqData();
    });
  });

  // Live: commission ledger, settlement statements and adjustments
  const runFinance = async (op, payload, button) => {
    if (button) button.disabled = true;
    try {
      const data = await partnerManage(op, payload);
      if (data.message) alert(data.message);
    } catch (err) {
      alert(err.message);
      if (button) button.disabled = false;
      await refreshPartnerHqData();
      return;
    }
    await refreshPartnerHqData();
  };
  root.querySelectorAll('.btn-live-ledger-recheck').forEach(btn => {
    btn.addEventListener('click', () => runFinance('RECHECK_PAYMENT', { ledger_id: btn.dataset.ledgerId }, btn));
  });
  const formLiveBatch = root.querySelector('#formLiveBatch');
  if (formLiveBatch) {
    formLiveBatch.addEventListener('submit', e => {
      e.preventDefault();
      runFinance('CREATE_SETTLEMENT_BATCH', { company_id: val('liveBatchCompany'), notes: val('liveBatchNotes') }, formLiveBatch.querySelector('button[type="submit"]'));
    });
  }
  root.querySelectorAll('.btn-live-batch-action').forEach(btn => {
    btn.addEventListener('click', () => {
      const batch = hqData.batches.find(b => b.id === btn.dataset.batchId);
      if (!batch) return;
      if (btn.dataset.op === 'COMPLETE_SETTLEMENT_BATCH') {
        const ref = window.prompt(`Rujukan transaksi bank / resit untuk ${batch.batch_reference} (bersih ${rm(Math.abs(batch.net_settlement_cents))}):`, '');
        if (ref === null) return;
        if (ref.trim().length < 3) { alert('Sila masukkan rujukan transaksi yang sah.'); return; }
        runFinance('COMPLETE_SETTLEMENT_BATCH', { batch_id: batch.id, payment_reference: ref.trim() }, btn);
      } else {
        const reason = window.prompt(`Sebab membatalkan ${batch.batch_reference}? Semua item dikembalikan untuk penyata baharu.`, '');
        if (reason === null) return;
        if (reason.trim().length < 5) { alert('Sebab wajib diisi (minimum 5 aksara).'); return; }
        runFinance('CANCEL_SETTLEMENT_BATCH', { batch_id: batch.id, reason: reason.trim() }, btn);
      }
    });
  });
  const formLiveAdj = root.querySelector('#formLiveAdjustment');
  if (formLiveAdj) {
    const toCents = id => Math.round((Number(val(id)) || 0) * 100);
    formLiveAdj.addEventListener('submit', e => {
      e.preventDefault();
      runFinance('CREATE_ADJUSTMENT', {
        company_id: val('liveAdjCompany'),
        adjustment_type: val('liveAdjType'),
        invoice_number: val('liveAdjInvoice'),
        partner_share_adjustment_cents: toCents('liveAdjShare'),
        customer_refund_cents: toCents('liveAdjRefund'),
        commission_adjustment_cents: toCents('liveAdjCommission'),
        reason: val('liveAdjReason')
      }, formLiveAdj.querySelector('button[type="submit"]'));
    });
  }

  // Create Partner Trip Offer (local demo only)
  const formOffer = root.querySelector('#formCreatePartnerOffer');
  if (formOffer) {
    formOffer.addEventListener('submit', e => {
      e.preventDefault();
      const eligibleRm = Number(document.getElementById('offerEligibleRm')?.value || 500);
      const res = createPartnerTripOffer(hqActor, {
        companyId: document.getElementById('offerCompanyId')?.value,
        booking: {
          invoice_number: document.getElementById('offerInvNo')?.value,
          origin_name: document.getElementById('offerOrigin')?.value,
          destination_name: document.getElementById('offerDest')?.value,
          distance_km: 26.5,
          base_fare: eligibleRm
        }
      });
      if (!res.success) {
        alert(res.error);
        return;
      }
      renderHqRakanAmbulansView();
      renderPartnerPortalView();
    });
  }

  // Withdraw Offer
  root.querySelectorAll('.btn-hq-withdraw-offer').forEach(btn => {
    btn.addEventListener('click', () => {
      const offerId = btn.dataset.offerId;
      const res = withdrawPartnerTripOffer(hqActor, { offerId, reason: 'Ditarik balik oleh pegawai dispatch HQ' });
      if (!res.success) {
        alert(res.error);
        return;
      }
      renderHqRakanAmbulansView();
      renderPartnerPortalView();
    });
  });

  // Verify Trip Completion & Accrue 5% Commission
  root.querySelectorAll('.btn-hq-verify-completion').forEach(btn => {
    btn.addEventListener('click', () => {
      const offerId = btn.dataset.offerId;
      const channel =
        window.prompt(
          'Pilih saluran kutipan bayaran pelanggan:\n1. chip_online_hq (Bayaran Online CHIP ke HQ)\n2. cash_collected_hq (Tunai diterima HQ)\n3. cash_collected_partner (Tunai dikutip oleh Rakan)',
          'chip_online_hq'
        ) || 'chip_online_hq';
      const res = verifyPartnerTripCompletion(hqActor, {
        offerId,
        collectionChannel: channel.trim()
      });
      if (!res.success) {
        alert(res.error);
        return;
      }
      alert(
        `✅ Pengesahan Selesai Berjaya!\nKomisen 5% AFAMS: ${formatRmFromCents(
          res.ledgerEntry.commission_amount_cents
        )}\nBahagian Rakan (95%): ${formatRmFromCents(res.ledgerEntry.partner_share_cents)}`
      );
      renderHqRakanAmbulansView();
      renderPartnerPortalView();
    });
  });

  // Generate Settlement Batch
  const btnGenBatch = root.querySelector('#btnGenerateSettlementBatchHq');
  if (btnGenBatch) {
    btnGenBatch.addEventListener('click', () => {
      const res = createSettlementBatch(hqActor, {
        companyId: 'comp-medicare-kb',
        notes: 'Penyata Penyelesaian Disemak HQ'
      });
      if (!res.success) {
        alert(res.error);
        return;
      }
      renderHqRakanAmbulansView();
      renderPartnerPortalView();
    });
  }

  // Complete Settlement Batch
  root.querySelectorAll('.btn-complete-settlement-batch').forEach(btn => {
    btn.addEventListener('click', () => {
      const batchId = btn.dataset.batchId;
      const ref = window.prompt('Masukkan No. Rujukan Transaksi Bank / Resit Penyelesaian:', `MBB-FT-${Date.now().toString().slice(-6)}`);
      if (!ref) return;
      const res = completeSettlementBatch(hqActor, { batchId, paymentReference: ref });
      if (!res.success) {
        alert(res.error);
        return;
      }
      renderHqRakanAmbulansView();
      renderPartnerPortalView();
    });
  });

  // Create Financial Adjustment
  const formAdj = root.querySelector('#formCreateAdjustment');
  if (formAdj) {
    formAdj.addEventListener('submit', e => {
      e.preventDefault();
      const adjType = document.getElementById('adjType')?.value;
      const rmVal = Number(document.getElementById('adjPartnerShareRm')?.value || 0);
      const signedCents = adjType === 'Dispute Debit' || adjType === 'Partial Refund' ? -Math.abs(rmToCents(rmVal)) : rmToCents(rmVal);
      const res = createFinancialAdjustment(hqActor, {
        companyId: document.getElementById('adjCompanyId')?.value,
        invoiceNumber: document.getElementById('adjInvNo')?.value || null,
        adjustmentType: adjType,
        partnerShareAdjustmentCents: signedCents,
        reason: document.getElementById('adjReason')?.value
      });
      if (!res.success) {
        alert(res.error);
        return;
      }
      renderHqRakanAmbulansView();
      renderPartnerPortalView();
    });
  }
}

/* =========================================================================
   PARTNER ADMINISTRATOR PORTAL (COMPANY-SCOPED 6 TABS)
   ========================================================================= */

export function renderPartnerPortalView() {
  const root = document.getElementById('partnerPortalDynamicRoot');
  if (!root) return;

  // A partner who signed in sees their own company, loaded with their own session
  if (getPartnerSession()) {
    renderPartnerSelfPortal(root);
    return;
  }

  if (isLiveData()) {
    root.innerHTML = noticeHtml('Portal Rakan dilihat oleh rakan sendiri selepas mereka log masuk di /portal. HQ mengurus syarikat, tawaran dan komisen di Krew & Rakan › Rakan ambulans.');
    return;
  }

  const scoped = getPartnerPortalScopedData(currentPartnerActor);
  if (!scoped.success) {
    root.innerHTML = `
      <div style="background:#FEF2F2;border:1.5px solid #EF4444;border-radius:16px;padding:24px;color:#991B1B;">
        <h3 style="margin:0 0 8px 0;font-weight:800;">🔒 Akses Portal Rakan Ambulans Disekat</h3>
        <p style="margin:0;font-size:0.86rem;">${escapeHtml(scoped.error)}</p>
        <div style="margin-top:14px;">
          <button type="button" id="btnResetPartnerActorDefault" style="padding:8px 14px;background:#C61E2F;color:#fff;border:none;border-radius:8px;font-weight:700;cursor:pointer;">
            Log Masuk Semula Sebagai Pentadbir MediCare (Aktif)
          </button>
        </div>
      </div>
    `;
    const resetBtn = root.querySelector('#btnResetPartnerActorDefault');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        currentPartnerActor = { email: 'admin.medicare@gmail.com', name: 'En. Wan Kamarul Ariffin', role: 'partner_admin' };
        renderPartnerPortalView();
      });
    }
    return;
  }

  const { company, vehicles, drivers, offers, ledger, batches } = scoped;
  const pendingOffers = offers.filter(o => o.offer_status === 'Offered');
  const activeTrips = offers.filter(o => o.offer_status === 'Accepted' && o.trip_status !== 'Verified Completed' && o.trip_status !== 'Cancelled');
  const totalShareCents = ledger.reduce((acc, l) => acc + l.partner_share_cents, 0);

  root.innerHTML = `
    <!-- Company Identity Banner -->
    <div style="background:linear-gradient(135deg,#0F172A 0%,#1E293B 100%);color:#fff;border-radius:16px;padding:18px 20px;margin-bottom:18px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;">
      <div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span style="background:#C61E2F;color:#fff;font-size:0.7rem;font-weight:900;padding:3px 9px;border-radius:9999px;">PORTAL RAKAN AMBULANS RASMI</span>
          <span style="font-size:0.76rem;color:#94A3B8;">Kod: ${escapeHtml(company.company_code)} · SSM: ${escapeHtml(company.ssm_registration_no)}</span>
        </div>
        <h2 style="margin:6px 0 2px 0;font-size:1.3rem;font-weight:900;">${escapeHtml(company.company_name)}</h2>
        <div style="font-size:0.78rem;color:#CBD5E1;">📍 Liputan: ${escapeHtml(company.state_coverage)} · Kadar Komisen AFAMS: <b>${(company.default_commission_bps / 100).toFixed(1)}%</b> (Bahagian Rakan: <b>${(100 - company.default_commission_bps / 100).toFixed(1)}%</b>)</div>
      </div>
      <div style="text-align:right;">
        <div style="font-size:0.72rem;color:#94A3B8;">Pentadbir Bertugas (Skop Syarikat Sendiri Sahaja)</div>
        <div style="font-weight:800;font-size:0.88rem;">👤 ${escapeHtml(currentPartnerActor.email)}</div>
      </div>
    </div>

    <!-- Sub-navigation tabs (shared tab style) -->
    <div class="settings-tabs-bar">
      ${[
        { id: 'dashboard', label: 'Dashboard' },
        { id: 'tawaran', label: `Tawaran Tugasan (${pendingOffers.length})` },
        { id: 'aktif', label: `Tugasan Aktif (${activeTrips.length})` },
        { id: 'armada', label: `Armada & Pemandu (${vehicles.length}/${drivers.length})` },
        { id: 'pendapatan', label: 'Pendapatan & Penyelesaian' },
        { id: 'profil', label: 'Profil Syarikat' }
      ]
        .map(t => `<button type="button" class="set-tab-btn partner-portal-tab-btn${activePartnerTab === t.id ? ' active' : ''}" data-ptab="${t.id}">${t.label}</button>`)
        .join('')}
    </div>

    <!-- Active Partner Tab Content -->
    <div>
      ${renderActivePartnerTabHtml({ company, vehicles, drivers, offers, ledger, batches, totalShareCents })}
    </div>
  `;

  root.querySelectorAll('.partner-portal-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      activePartnerTab = btn.dataset.ptab;
      renderPartnerPortalView();
    });
  });

  bindPartnerPortalEvents(root, { company, vehicles, drivers });
}

function renderActivePartnerTabHtml({ company, vehicles, drivers, offers, ledger, batches, totalShareCents }) {
  if (activePartnerTab === 'dashboard') {
    return `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;margin-bottom:18px;">
        <div style="background:#fff;border:1px solid #E2E8F0;border-radius:14px;padding:16px;">
          <div style="font-size:0.72rem;font-weight:800;color:#64748B;">TAWARAN MENUNGGU TINDAKAN</div>
          <div style="font-size:1.6rem;font-weight:900;color:#B45309;margin-top:4px;">${offers.filter(o => o.offer_status === 'Offered').length}</div>
        </div>
        <div style="background:#fff;border:1px solid #E2E8F0;border-radius:14px;padding:16px;">
          <div style="font-size:0.72rem;font-weight:800;color:#64748B;">AMBULANS &amp; PEMANDU AKTIF</div>
          <div style="font-size:1.6rem;font-weight:900;color:#0F172A;margin-top:4px;">${vehicles.filter(v => v.approval_status === 'Aktif').length} Unit / ${drivers.filter(d => d.approval_status === 'Aktif').length} Krew</div>
        </div>
        <div style="background:#fff;border:1px solid #E2E8F0;border-radius:14px;padding:16px;">
          <div style="font-size:0.72rem;font-weight:800;color:#64748B;">PENDAPATAN BERSIH RAKAN (95%)</div>
          <div style="font-size:1.6rem;font-weight:900;color:#047857;margin-top:4px;">${formatRmFromCents(totalShareCents)}</div>
        </div>
      </div>
    `;
  }

  if (activePartnerTab === 'tawaran') {
    const incoming = offers.filter(o => o.offer_status === 'Offered');
    return `
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 4px 0;font-size:1rem;font-weight:800;color:#0F172A;">🔔 Tawaran Tugasan Daripada HQ Al-Farhain</h3>
        <p style="margin:0 0 14px 0;font-size:0.75rem;color:#64748B;">Maklumat peribadi pesakit dirahsiakan sehingga tawaran diterima. Harga &amp; komisen 5% adalah tetap mengikut terma tawaran.</p>
        ${
          incoming.length === 0
            ? `<div style="padding:18px;background:#F8FAFC;border-radius:12px;font-size:0.82rem;color:#64748B;">Tiada tawaran baharu yang menunggu keputusan anda.</div>`
            : incoming
                .map(
                  o => `
              <div style="padding:16px;border:1.5px solid #FDE68A;background:#FFFBEB;border-radius:14px;margin-bottom:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                  <span style="font-family:monospace;font-weight:900;font-size:0.9rem;color:#0F172A;">${escapeHtml(o.invoice_number)}</span>
                  ${statusBadgeHtml(o.offer_status)}
                </div>
                <div style="font-weight:800;font-size:0.92rem;color:#0F172A;">📍 Kawasan Laluan: ${escapeHtml(o.origin_area)} &rarr; ${escapeHtml(o.destination_area)} (${o.distance_km} km)</div>
                <div style="font-size:0.78rem;color:#475569;margin-top:4px;">
                  👨‍⚕️ Keperluan Krew: <b>${escapeHtml(o.required_crew)}</b> · 🩹 Alatan: <b>${escapeHtml(o.required_equipment)}</b><br>
                  🔒 Data Pesakit: <i>${escapeHtml(o.patient_name)} (${escapeHtml(o.patient_phone)})</i>
                </div>
                <div style="display:flex;flex-wrap:wrap;gap:14px;margin-top:10px;padding:10px;background:#fff;border-radius:10px;border:1px solid #FDE68A;font-size:0.8rem;">
                  <div>Harga Dipersetujui: <b>${formatRmFromCents(o.customer_invoice_cents)}</b></div>
                  <div style="color:#C61E2F;">Komisen AFAMS (${o.commission_rate_bps / 100}%): <b>-${formatRmFromCents(o.commission_amount_cents)}</b></div>
                  <div style="color:#047857;font-weight:900;">Bahagian Syarikat Anda (95%): ${formatRmFromCents(o.partner_share_cents)}</div>
                </div>
                <div style="display:flex;gap:10px;margin-top:12px;">
                  <button type="button" class="btn-partner-respond-offer" data-offer-id="${o.id}" data-decision="Accept" style="padding:8px 16px;background:#059669;color:#fff;border:none;border-radius:8px;font-weight:800;font-size:0.8rem;cursor:pointer;">
                    ✓ Terima Tawaran Tugasan
                  </button>
                  <button type="button" class="btn-partner-respond-offer" data-offer-id="${o.id}" data-decision="Decline" style="padding:8px 16px;background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;border-radius:8px;font-weight:800;font-size:0.8rem;cursor:pointer;">
                    ✕ Tolak Tawaran
                  </button>
                </div>
              </div>
            `
                )
                .join('')
        }
      </div>
    `;
  }

  if (activePartnerTab === 'aktif') {
    const accepted = offers.filter(o => o.offer_status === 'Accepted');
    const availVehicles = vehicles.filter(v => v.approval_status === 'Aktif' && v.availability_status === 'Tersedia');
    const availDrivers = drivers.filter(d => d.approval_status === 'Aktif' && d.availability_status === 'Tersedia');

    return `
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 12px 0;font-size:1rem;font-weight:800;color:#0F172A;">🚑 Pengurusan Tugasan Diterima &amp; Penetapan Ambulans/Pemandu</h3>
        ${accepted
          .map(
            o => `
          <div style="padding:14px;border:1px solid #E2E8F0;border-radius:12px;margin-bottom:12px;background:#F8FAFC;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <div>
                <span style="font-family:monospace;font-weight:900;">${escapeHtml(o.invoice_number)}</span> ·
                <b>${escapeHtml(o.origin_area)} &rarr; ${escapeHtml(o.destination_area)}</b>
              </div>
              ${statusBadgeHtml(o.trip_status)}
            </div>
            <div style="font-size:0.78rem;color:#1E293B;margin-top:6px;">
              👤 Pesakit (Dibuka selepas terima): <b>${escapeHtml(o.patient_name)}</b> · 📞 <b>${escapeHtml(o.patient_phone)}</b><br>
              💰 Bahagian Rakan: <b style="color:#047857;">${formatRmFromCents(o.partner_share_cents)}</b>
            </div>

            ${
              !o.assigned_vehicle_id
                ? `
              <div style="margin-top:10px;padding:10px;background:#fff;border:1px dashed #CBD5E1;border-radius:10px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                <select id="selVeh_${o.id}" style="padding:6px 10px;border:1px solid #CBD5E1;border-radius:6px;font-size:0.78rem;">
                  ${availVehicles.map(v => `<option value="${v.id}">${escapeHtml(v.plate_number)} (${escapeHtml(v.model)})</option>`).join('')}
                </select>
                <select id="selDrv_${o.id}" style="padding:6px 10px;border:1px solid #CBD5E1;border-radius:6px;font-size:0.78rem;">
                  ${availDrivers.map(d => `<option value="${d.id}">${escapeHtml(d.full_name)} (${escapeHtml(d.clinical_qualification)})</option>`).join('')}
                </select>
                <button type="button" class="btn-partner-assign-res" data-offer-id="${o.id}" style="padding:6px 12px;background:#C61E2F;color:#fff;border:none;border-radius:6px;font-size:0.76rem;font-weight:800;cursor:pointer;">
                  Tetapkan Ambulans &amp; Pemandu
                </button>
              </div>
            `
                : `
              <div style="margin-top:8px;font-size:0.78rem;color:#047857;font-weight:700;">
                🚑 Unit Ditetapkan: ${escapeHtml(o.assigned_plate)} · Pemandu: ${escapeHtml(o.assigned_driver_name)} (${escapeHtml(o.assigned_driver_phone)})
              </div>
              ${
                o.trip_status !== 'Completed Pending Review' && o.trip_status !== 'Verified Completed'
                  ? `
                <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="btn-partner-prog" data-offer-id="${o.id}" data-status="En Route" style="padding:5px 10px;background:#1D4ED8;color:#fff;border:none;border-radius:6px;font-size:0.72rem;font-weight:700;cursor:pointer;">1. Menuju Lokasi</button>
                  <button type="button" class="btn-partner-prog" data-offer-id="${o.id}" data-status="On Scene" style="padding:5px 10px;background:#1D4ED8;color:#fff;border:none;border-radius:6px;font-size:0.72rem;font-weight:700;cursor:pointer;">2. Tiba di Lokasi</button>
                  <button type="button" class="btn-partner-prog" data-offer-id="${o.id}" data-status="In Transit" style="padding:5px 10px;background:#1D4ED8;color:#fff;border:none;border-radius:6px;font-size:0.72rem;font-weight:700;cursor:pointer;">3. Dalam Perjalanan Hospital</button>
                  <button type="button" class="btn-partner-prog" data-offer-id="${o.id}" data-status="Completed Pending Review" style="padding:5px 10px;background:#059669;color:#fff;border:none;border-radius:6px;font-size:0.72rem;font-weight:700;cursor:pointer;">4. Hantar Bukti Selesai</button>
                </div>
              `
                  : ''
              }
            `
            }
          </div>
        `
          )
          .join('')}
      </div>
    `;
  }

  if (activePartnerTab === 'armada') {
    return `
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 10px 0;font-size:1rem;font-weight:800;color:#0F172A;">🚐 Senarai Armada &amp; Pemandu Syarikat Anda</h3>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;">
          <div>
            <h4 style="margin:0 0 8px 0;font-size:0.86rem;font-weight:800;">Kenderaan Ambulans (${vehicles.length})</h4>
            ${vehicles
              .map(
                v => `
              <div style="padding:10px;border:1px solid #E2E8F0;border-radius:10px;margin-bottom:8px;font-size:0.78rem;">
                <b>${escapeHtml(v.plate_number)}</b> · ${escapeHtml(v.model)} ${statusBadgeHtml(v.approval_status)} ${statusBadgeHtml(v.availability_status)}
              </div>
            `
              )
              .join('')}
          </div>
          <div>
            <h4 style="margin:0 0 8px 0;font-size:0.86rem;font-weight:800;">Pemandu &amp; Krew (${drivers.length})</h4>
            ${drivers
              .map(
                d => `
              <div style="padding:10px;border:1px solid #E2E8F0;border-radius:10px;margin-bottom:8px;font-size:0.78rem;">
                <b>${escapeHtml(d.full_name)}</b> · ${escapeHtml(d.clinical_qualification)} ${statusBadgeHtml(d.approval_status)} ${statusBadgeHtml(d.availability_status)}
              </div>
            `
              )
              .join('')}
          </div>
        </div>
      </div>
    `;
  }

  if (activePartnerTab === 'pendapatan') {
    return `
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;">
        <h3 style="margin:0 0 10px 0;font-size:1rem;font-weight:800;color:#0F172A;">💳 Penyata Pendapatan &amp; Penyelesaian Syarikat</h3>
        <table style="width:100%;border-collapse:collapse;font-size:0.8rem;">
          <thead>
            <tr style="background:#F8FAFC;border-bottom:1px solid #E2E8F0;text-align:left;">
              <th style="padding:8px;">Invois</th>
              <th style="padding:8px;">Jumlah Trip</th>
              <th style="padding:8px;">Komisen AFAMS (5%)</th>
              <th style="padding:8px;">Bahagian Syarikat (95%)</th>
              <th style="padding:8px;">Status</th>
            </tr>
          </thead>
          <tbody>
            ${ledger
              .map(
                l => `
              <tr style="border-bottom:1px solid #F1F5F9;">
                <td style="padding:8px;font-family:monospace;font-weight:800;">${escapeHtml(l.invoice_number)}</td>
                <td style="padding:8px;">${formatRmFromCents(l.customer_invoice_cents)}</td>
                <td style="padding:8px;color:#C61E2F;">-${formatRmFromCents(l.commission_amount_cents)}</td>
                <td style="padding:8px;font-weight:800;color:#047857;">${formatRmFromCents(l.partner_share_cents)}</td>
                <td style="padding:8px;">${statusBadgeHtml(l.settlement_status)}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  // Profil Syarikat
  return `
    <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;font-size:0.82rem;line-height:1.6;">
      <h3 style="margin:0 0 10px 0;font-size:1rem;font-weight:800;color:#0F172A;">🏢 Profil Rasmi Syarikat Rakan</h3>
      <div><b>Nama Syarikat:</b> ${escapeHtml(company.company_name)}</div>
      <div><b>No. Pendaftaran SSM:</b> ${escapeHtml(company.ssm_registration_no)}</div>
      <div><b>No. Permit KKM:</b> ${escapeHtml(company.kkm_permit_no)}</div>
      <div><b>Alamat Berdaftar:</b> ${escapeHtml(company.address)}</div>
      <div><b>Akaun Bank Penyelesaian:</b> ${escapeHtml(company.bank_name)} · ${escapeHtml(company.bank_account_no)} (${escapeHtml(company.bank_account_holder)})</div>
      <div><b>Status Kelulusan HQ:</b> ${statusBadgeHtml(company.approval_status)}</div>
    </div>
  `;
}

function bindPartnerPortalEvents(root) {
  // Accept / Decline Offer
  root.querySelectorAll('.btn-partner-respond-offer').forEach(btn => {
    btn.addEventListener('click', () => {
      const offerId = btn.dataset.offerId;
      const decision = btn.dataset.decision;
      let declineReason = '';
      if (decision === 'Decline') {
        declineReason = window.prompt('Sila nyatakan sebab menolak tawaran:', 'Semua unit ambulans sedang dalam tugasan') || '';
      }
      const res = respondToPartnerTripOffer(currentPartnerActor, { offerId, decision, declineReason });
      if (!res.success) {
        alert(res.error);
        return;
      }
      if (decision === 'Accept') activePartnerTab = 'aktif';
      renderPartnerPortalView();
      renderHqRakanAmbulansView();
    });
  });

  // Assign Vehicle & Driver
  root.querySelectorAll('.btn-partner-assign-res').forEach(btn => {
    btn.addEventListener('click', () => {
      const offerId = btn.dataset.offerId;
      const vehicleId = document.getElementById(`selVeh_${offerId}`)?.value;
      const driverId = document.getElementById(`selDrv_${offerId}`)?.value;
      const res = assignPartnerResourcesToTrip(currentPartnerActor, { offerId, vehicleId, driverId });
      if (!res.success) {
        alert(res.error);
        return;
      }
      renderPartnerPortalView();
      renderHqRakanAmbulansView();
    });
  });

  // Update Operational Trip Progress
  root.querySelectorAll('.btn-partner-prog').forEach(btn => {
    btn.addEventListener('click', () => {
      const offerId = btn.dataset.offerId;
      const newStatus = btn.dataset.status;
      let completionEvidence = {};
      if (newStatus === 'Completed Pending Review') {
        const receiver = window.prompt('Nama kakitangan hospital yang menerima pesakit:', 'SN Siti Hajar (Kecemasan HUSM)');
        if (!receiver) return;
        const notes = window.prompt('Catatan serahan pesakit:', 'Pesakit diserahkan dalam keadaan stabil bersama rekod vital.');
        completionEvidence = {
          handover_receiver_name: receiver,
          completion_notes: notes || 'Serahan selesai',
          completion_odometer_km: 25.0
        };
      }
      const res = updatePartnerTripProgress(currentPartnerActor, { offerId, newStatus, completionEvidence });
      if (!res.success) {
        alert(res.error);
        return;
      }
      renderPartnerPortalView();
      renderHqRakanAmbulansView();
    });
  });
}

