// =========================================================================
// AFAMS PORTAL - PARTNER SELF-SERVICE (Rakan Ambulans, stage 5)
//
// What a partner company sees after signing in at /portal. Data is read with the
// partner's own session (row level security limits it to their company; a driver
// only gets the trips assigned to them). Every change goes through
// /api/partner/manage, which checks the role and company again.
//
//   partner_admin   offers, active trips (assign + progress), fleet & drivers
//                   (register for HQ approval), earnings & statements, profile
//   partner_driver  only their own assigned trips and progress buttons
// =========================================================================

import { loadPartnerSelfData, partnerManage } from './partnerAdminService.js';

let session = null; // { role, companyId, companyName, name, email }
let data = { loaded: false, company: null, vehicles: [], drivers: [], offers: [], ledger: [], batches: [], adjustments: [], error: null };
let activeTab = null;
let rootEl = null;
let pollTimer = null;
let lastFingerprint = '';

const OPEN_STATES = ['Unassigned', 'Assigned', 'En Route', 'On Scene', 'In Transit'];
const NEXT_STEP = {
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
  'Completed Pending Review': 'Menunggu pengesahan HQ',
  'Verified Completed': 'Selesai disahkan',
  Cancelled: 'Dibatalkan oleh HQ'
};
const OFFER_LABEL = { Offered: 'Menunggu jawapan anda', Declined: 'Anda tolak', Expired: 'Tamat tempoh', Withdrawn: 'Ditarik balik HQ' };
const LEDGER_LABEL = {
  Unsettled: 'Belum dibayar', 'Pending Customer Payment': 'Menunggu bayaran pelanggan', 'In Settlement Batch': 'Dalam penyata',
  Settled: 'Selesai dibayar', Disputed: 'Dipertikaikan', Voided: 'Dibatalkan'
};
const BATCH_LABEL = { Reviewed: 'Menunggu pembayaran', Settled: 'Selesai dibayar', Cancelled: 'Dibatalkan' };

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rm = cents => `RM ${(Number(cents || 0) / 100).toFixed(2)}`;
const when = iso => (iso ? new Date(iso).toLocaleString('ms-MY', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const day = iso => (iso ? new Date(`${String(iso).slice(0, 10)}T00:00:00`).toLocaleDateString('ms-MY', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');

const TONES = {
  good: ['#ECFDF5', '#047857'], warn: ['#FEF3C7', '#B45309'], info: ['#EFF6FF', '#1D4ED8'], bad: ['#FEF2F2', '#B91C1C'], neutral: ['#F1F5F9', '#334155']
};
function badge(text, tone = 'neutral') {
  const [bg, fg] = TONES[tone];
  return `<span style="display:inline-flex;align-items:center;padding:3px 10px;border-radius:9999px;font-size:0.72rem;font-weight:800;background:${bg};color:${fg};">${esc(text)}</span>`;
}
const approvalTone = s => ({ Aktif: 'good', 'Menunggu Kelulusan': 'warn', 'Perlu Pembetulan': 'info', Ditolak: 'bad', Digantung: 'bad' }[s] || 'neutral');
const tripTone = s => ({ 'Verified Completed': 'good', 'Completed Pending Review': 'warn', Cancelled: 'bad' }[s] || 'info');

function expiryHtml(label, dateStr) {
  if (!dateStr) return `<span style="color:#B45309;font-weight:700;">${label}: belum diisi</span>`;
  const left = Math.floor((new Date(`${dateStr}T23:59:59`) - new Date()) / 86400000);
  if (left < 0) return `<span style="color:#B91C1C;font-weight:700;">${label}: ${day(dateStr)} (tamat)</span>`;
  if (left <= 30) return `<span style="color:#B45309;font-weight:700;">${label}: ${day(dateStr)} (${left} hari lagi)</span>`;
  return `<span>${label}: ${day(dateStr)}</span>`;
}

export const getPartnerSession = () => session;

export function setPartnerSession(next) {
  session = next;
  data = { loaded: false, company: null, vehicles: [], drivers: [], offers: [], ledger: [], batches: [], adjustments: [], error: null };
  activeTab = null;
  lastFingerprint = '';
  clearInterval(pollTimer);
  if (session) {
    pollTimer = setInterval(pollForChanges, 30000);
  }
}

export function clearPartnerSession() {
  setPartnerSession(null);
  if (rootEl) rootEl.innerHTML = '';
}

const isAdmin = () => session?.role === 'partner_admin';

async function reload() {
  if (!session) return;
  try {
    data = { ...(await loadPartnerSelfData(session.role, session.companyId)), loaded: true };
  } catch (err) {
    data = { ...data, loaded: true, error: err.message || 'Ralat rangkaian.' };
  }
  lastFingerprint = fingerprint();
  paint();
}

const fingerprint = () => JSON.stringify([data.offers, data.vehicles, data.drivers, data.ledger, data.batches].map(list => list.map(r => r.id + (r.updated_at || r.settlement_status || r.trip_status || r.status || r.approval_status || ''))));

/** Refresh in the background, but never wipe a form the partner is typing in. */
async function pollForChanges() {
  const view = document.getElementById('partnerPortalView');
  if (!session || !rootEl || document.visibilityState !== 'visible' || !view?.classList.contains('active')) return;
  if (rootEl.querySelector('details[open]') || rootEl.contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  try {
    const fresh = { ...(await loadPartnerSelfData(session.role, session.companyId)), loaded: true };
    data = fresh;
    const fp = fingerprint();
    if (fp !== lastFingerprint) { lastFingerprint = fp; paint(); }
  } catch { /* try again next tick */ }
}

export function renderPartnerSelfPortal(root) {
  rootEl = root;
  if (!session) {
    root.innerHTML = '';
    return;
  }
  if (!data.loaded) {
    root.innerHTML = '<div class="cp-notice" role="status">Memuatkan data syarikat anda...</div>';
    reload();
    return;
  }
  paint();
}

// ---------------------------------------------------------------- views

function offerBuckets() {
  const now = new Date();
  const incoming = data.offers.filter(o => o.offer_status === 'Offered' && new Date(o.expires_at) > now);
  const active = data.offers.filter(o => o.offer_status === 'Accepted' && [...OPEN_STATES, 'Completed Pending Review'].includes(o.trip_status));
  const past = data.offers.filter(o => !incoming.includes(o) && !active.includes(o));
  return { incoming, active, past };
}

function paint() {
  if (!rootEl || !session) return;
  const { incoming, active } = offerBuckets();
  const company = data.company;
  const title = company?.company_name || session.companyName || 'Syarikat rakan';

  const header = `
    <div style="background:#fff;border:1px solid #E2E8F0;border-left:4px solid #C61E2F;border-radius:14px;padding:16px 18px;margin-bottom:16px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
      <div>
        <div style="font-size:0.72rem;font-weight:800;color:#C61E2F;letter-spacing:0.04em;">PORTAL RAKAN AMBULANS</div>
        <h2 style="margin:4px 0 0 0;font-size:1.25rem;font-weight:900;color:#0F172A;">${esc(title)}</h2>
      </div>
      <div style="font-size:0.78rem;color:#475569;text-align:right;">${esc(session.name)}<br>${isAdmin() ? 'Pentadbir syarikat' : 'Pemandu'}</div>
    </div>
    ${data.error ? `<div class="cp-notice is-error" role="status" style="margin-bottom:16px;">${esc(data.error)}</div>` : ''}`;

  if (!isAdmin()) {
    rootEl.innerHTML = header + driverViewHtml();
    bind();
    return;
  }

  const tabs = [
    { id: 'tawaran', label: `Tawaran (${incoming.length})` },
    { id: 'aktif', label: `Tugasan aktif (${active.length})` },
    { id: 'armada', label: `Armada & pemandu (${data.vehicles.length}/${data.drivers.length})` },
    { id: 'pendapatan', label: 'Pendapatan' },
    { id: 'profil', label: 'Profil' }
  ];
  if (!activeTab || !tabs.some(t => t.id === activeTab)) activeTab = incoming.length ? 'tawaran' : active.length ? 'aktif' : 'tawaran';

  const owed = data.ledger.filter(l => ['Unsettled', 'In Settlement Batch'].includes(l.settlement_status)).reduce((s, l) => s + l.payable_to_partner_cents - l.receivable_from_partner_cents, 0);
  const paid = data.ledger.filter(l => l.settlement_status === 'Settled').reduce((s, l) => s + l.payable_to_partner_cents - l.receivable_from_partner_cents, 0);
  const kpi = (label, value, color = '#0F172A') => `<div style="background:#fff;border:1px solid #E2E8F0;border-radius:14px;padding:14px 16px;"><div style="font-size:0.7rem;font-weight:800;color:#64748B;text-transform:uppercase;">${label}</div><div style="font-size:1.45rem;font-weight:900;color:${color};margin-top:4px;">${value}</div></div>`;

  rootEl.innerHTML = `
    ${header}
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin-bottom:16px;">
      ${kpi('Tawaran menunggu jawapan', incoming.length, incoming.length ? '#B45309' : '#0F172A')}
      ${kpi('Tugasan aktif', active.length)}
      ${kpi('Belum dibayar kepada anda', rm(owed), '#047857')}
      ${kpi('Telah dibayar', rm(paid))}
    </div>
    <div class="settings-tabs-bar">
      ${tabs.map(t => `<button type="button" class="set-tab-btn psp-tab${activeTab === t.id ? ' active' : ''}" data-tab="${t.id}">${t.label}</button>`).join('')}
    </div>
    <div>${tabHtml()}</div>`;
  bind();
}

const section = (title, intro, body) => `
  <section style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px;margin-bottom:16px;">
    <h3 style="margin:0 0 4px 0;font-size:1rem;font-weight:800;color:#0F172A;">${title}</h3>
    ${intro ? `<p style="margin:0 0 12px 0;font-size:0.78rem;color:#64748B;">${intro}</p>` : ''}
    ${body}
  </section>`;
const empty = text => `<p style="margin:0;font-size:0.82rem;color:#64748B;">${text}</p>`;

function tabHtml() {
  const { incoming, active, past } = offerBuckets();
  switch (activeTab) {
    case 'tawaran':
      return section('Tawaran daripada HQ Al-Farhain',
        'Harga dan komisen dikunci oleh HQ dan tidak boleh diubah. Butiran pesakit hanya dipaparkan selepas anda menerima.',
        incoming.length ? `<div style="display:flex;flex-direction:column;gap:12px;">${incoming.map(o => offerCard(o, incomingActions(o))).join('')}</div>` : empty('Tiada tawaran baharu yang menunggu jawapan anda.'))
        + (past.length ? `<details style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:14px 18px;"><summary style="cursor:pointer;font-weight:800;font-size:0.9rem;">Sejarah (${past.length})</summary><div style="display:flex;flex-direction:column;gap:10px;margin-top:12px;">${past.map(o => offerCard(o, '')).join('')}</div></details>` : '');
    case 'aktif':
      return section('Tugasan aktif', 'Tetapkan ambulans dan pemandu, kemudian kemas kini setiap langkah perjalanan. HQ mengesahkan selepas trip selesai.',
        active.length ? `<div style="display:flex;flex-direction:column;gap:12px;">${active.map(o => offerCard(o, activeActions(o))).join('')}</div>` : empty('Tiada tugasan aktif.'));
    case 'armada':
      return fleetHtml();
    case 'pendapatan':
      return earningsHtml();
    case 'profil':
      return profileHtml();
    default:
      return '';
  }
}

function driverViewHtml() {
  const { active, past } = offerBuckets();
  return section('Tugasan saya', 'Hanya tugasan yang ditetapkan kepada anda dipaparkan. Kemas kini setiap langkah apabila anda bergerak.',
    active.length ? `<div style="display:flex;flex-direction:column;gap:12px;">${active.map(o => offerCard(o, activeActions(o), true)).join('')}</div>` : empty('Tiada tugasan ditetapkan kepada anda sekarang.'))
    + (past.length ? `<details style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:14px 18px;"><summary style="cursor:pointer;font-weight:800;font-size:0.9rem;">Tugasan lepas (${past.length})</summary><div style="display:flex;flex-direction:column;gap:10px;margin-top:12px;">${past.map(o => offerCard(o, '', true)).join('')}</div></details>` : '');
}

function offerCard(o, actions, hideMoney = false) {
  const accepted = o.offer_status === 'Accepted';
  const statusText = accepted ? (TRIP_LABEL[o.trip_status] || o.trip_status) : (OFFER_LABEL[o.offer_status] || o.offer_status);
  const tone = accepted ? tripTone(o.trip_status) : o.offer_status === 'Offered' ? 'warn' : 'bad';
  const lines = [];
  if (o.offer_status === 'Offered') lines.push(`Jawab sebelum: <b>${when(o.expires_at)}</b>`);
  if (o.patient_name) lines.push(`Pesakit: <b>${esc(o.patient_name)}</b>${o.patient_phone ? ` (${esc(o.patient_phone)})` : ''}`);
  if (o.assigned_plate) lines.push(`Ambulans: <span style="font-family:var(--font-mono);font-weight:700;">${esc(o.assigned_plate)}</span> · ${esc(o.assigned_driver_name || '')}`);
  if (o.handover_receiver_name) lines.push(`Diserahkan kepada ${esc(o.handover_receiver_name)}`);
  const why = o.decline_reason || o.withdrawn_reason || o.cancellation_reason;
  return `
    <article style="padding:14px;border:1px solid #E2E8F0;border-radius:12px;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
        <div>
          <div style="font-weight:800;font-size:0.92rem;color:#0F172A;">${esc(o.invoice_number)}</div>
          <div style="font-size:0.8rem;color:#475569;margin-top:3px;">${esc(o.origin_area || '')} &rarr; ${esc(o.destination_area || '')}${o.distance_km ? ` · ${Number(o.distance_km).toFixed(1)} km` : ''}${o.trip_type ? ` · ${esc(o.trip_type)}` : ''}</div>
        </div>
        ${badge(statusText, tone)}
      </div>
      ${hideMoney ? '' : `<div style="display:flex;gap:18px;flex-wrap:wrap;margin-top:10px;font-size:0.8rem;color:#334155;">
        <span>Harga <b>${rm(o.customer_invoice_cents)}</b></span>
        <span>Komisen AFAMS ${((o.commission_rate_bps || 0) / 100).toFixed(1)}% <b style="color:#C61E2F;">-${rm(o.commission_amount_cents)}</b></span>
        <span>Bahagian anda <b style="color:#047857;">${rm(o.partner_share_cents)}</b></span>
      </div>`}
      ${lines.length ? `<div style="font-size:0.8rem;color:#475569;margin-top:8px;line-height:1.6;">${lines.join('<br>')}</div>` : ''}
      ${why ? `<div style="margin-top:6px;font-size:0.76rem;color:#9A3412;">Sebab: ${esc(why)}</div>` : ''}
      ${actions ? `<div style="display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-top:12px;flex-wrap:wrap;">${actions}</div>` : ''}
    </article>`;
}

const actionBtn = (op, id, label, style, extra = '') =>
  `<button type="button" class="psp-action" data-op="${op}" data-offer-id="${esc(id)}" ${extra} style="padding:8px 14px;border-radius:8px;font-size:0.8rem;font-weight:800;cursor:pointer;${style}">${label}</button>`;
const GREEN = 'background:#059669;color:#fff;border:none;';
const BLUE = 'background:#EFF6FF;color:#1D4ED8;border:1px solid #BFDBFE;';
const RED = 'background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;';

const incomingActions = o => actionBtn('RESPOND_OFFER', o.id, 'Terima tawaran', GREEN, 'data-decision="Accept"') + actionBtn('RESPOND_OFFER', o.id, 'Tolak', RED, 'data-decision="Decline"');

function activeActions(o) {
  if (o.trip_status === 'Unassigned') {
    if (!isAdmin()) return '';
    const free = r => r.approval_status === 'Aktif' && r.availability_status === 'Tersedia';
    const vehicles = data.vehicles.filter(free);
    const drivers = data.drivers.filter(free);
    if (!vehicles.length || !drivers.length) {
      return `<span style="font-size:0.78rem;color:#B45309;font-weight:700;">${!vehicles.length ? 'Tiada ambulans Aktif yang tersedia.' : 'Tiada pemandu Aktif yang tersedia.'} Daftarkan di tab Armada &amp; pemandu atau hubungi HQ.</span>`;
    }
    return `
      <select class="form-select-element psp-vehicle" data-offer-id="${esc(o.id)}" aria-label="Ambulans" style="max-width:180px;">${vehicles.map(v => `<option value="${esc(v.id)}">${esc(v.plate_number)}</option>`).join('')}</select>
      <select class="form-select-element psp-driver" data-offer-id="${esc(o.id)}" aria-label="Pemandu" style="max-width:200px;">${drivers.map(d => `<option value="${esc(d.id)}">${esc(d.full_name)}</option>`).join('')}</select>
      ${actionBtn('ASSIGN_RESOURCES', o.id, 'Tetapkan', GREEN)}`;
  }
  const step = NEXT_STEP[o.trip_status];
  if (step) return actionBtn('UPDATE_PROGRESS', o.id, step.label, step.next === 'Completed Pending Review' ? GREEN : BLUE, `data-next="${step.next}"`);
  if (o.trip_status === 'Completed Pending Review') return '<span style="font-size:0.78rem;color:#64748B;">Menunggu pengesahan HQ. Komisen direkodkan selepas disahkan.</span>';
  return '';
}

function fleetHtml() {
  const field = (label, html) => `<label style="display:flex;flex-direction:column;gap:4px;font-size:0.74rem;font-weight:700;color:#334155;">${label}${html}</label>`;
  const input = (id, attrs = '') => `<input id="${id}" class="form-input-element" ${attrs}>`;
  const vehicleForm = `
    <details style="margin-bottom:14px;border:1px solid #E2E8F0;border-radius:12px;padding:10px 12px;">
      <summary style="cursor:pointer;font-weight:800;font-size:0.84rem;color:#0F172A;">Daftar kenderaan baharu</summary>
      <form id="pspVehicleForm" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px;">
        ${field('No. plat *', input('pspVehPlate', 'required placeholder="DDU 8892" autocomplete="off"'))}
        ${field('Model', input('pspVehModel', 'placeholder="Toyota Hiace High Roof"'))}
        <div style="grid-column:1/-1;">${field('Jenis', '<select id="pspVehType" class="form-select-element"><option>Type A - Patient Transport</option><option selected>Type B - Basic Life Support (BLS)</option><option>Type C - Advanced Life Support (ALS)</option></select>')}</div>
        ${field('Tamat insurans', input('pspVehInsurance', 'type="date"'))}
        ${field('Tamat cukai jalan', input('pspVehRoadtax', 'type="date"'))}
        <div style="grid-column:1/-1;">${field('Peralatan', input('pspVehEquipment', 'placeholder="Stretcher, oksigen, AED"'))}</div>
        <div style="grid-column:1/-1;"><button type="submit" class="btn-save-teal">Hantar untuk kelulusan HQ</button></div>
      </form>
    </details>`;
  const driverForm = `
    <details style="margin-bottom:14px;border:1px solid #E2E8F0;border-radius:12px;padding:10px 12px;">
      <summary style="cursor:pointer;font-weight:800;font-size:0.84rem;color:#0F172A;">Daftar pemandu baharu</summary>
      <form id="pspDriverForm" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px;">
        <div style="grid-column:1/-1;">${field('Nama penuh *', input('pspDrvName', 'required autocomplete="off"'))}</div>
        ${field('Emel *', input('pspDrvEmail', 'type="email" required autocomplete="off"'))}
        ${field('Telefon *', input('pspDrvPhone', 'type="tel" required'))}
        ${field('No. kad pengenalan', input('pspDrvIc', 'placeholder="900101-03-1111" inputmode="numeric"'))}
        ${field('No. lesen', input('pspDrvLicense'))}
        ${field('Tamat lesen', input('pspDrvLicenseExpiry', 'type="date"'))}
        ${field('Kelayakan klinikal', input('pspDrvQualification', 'placeholder="EMT / Pemandu Perubatan Terlatih"'))}
        <div style="grid-column:1/-1;"><button type="submit" class="btn-save-teal">Hantar untuk kelulusan HQ</button></div>
      </form>
    </details>`;
  const note = r => (r.rejection_reason && r.approval_status !== 'Aktif') ? `<div style="margin-top:6px;font-size:0.76rem;color:#9A3412;">Maklum balas HQ: ${esc(r.rejection_reason)}</div>` : '';
  const cards = (list, render, none) => (list.length ? `<div style="display:flex;flex-direction:column;gap:10px;">${list.map(render).join('')}</div>` : empty(none));

  return `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:16px;">
    ${section(`Armada (${data.vehicles.length})`, 'Hanya kenderaan Aktif boleh menerima tugasan. HQ menyemak insurans dan cukai jalan sebelum meluluskan.', vehicleForm + cards(data.vehicles, v => `
      <div style="padding:12px;border:1px solid #E2E8F0;border-radius:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div><span style="font-family:var(--font-mono);font-weight:800;background:#0F172A;color:#fff;padding:2px 8px;border-radius:6px;">${esc(v.plate_number)}</span> <span style="font-weight:700;font-size:0.84rem;margin-left:6px;">${esc(v.model || '')}</span></div>
          <div style="display:flex;gap:6px;">${badge(v.approval_status, approvalTone(v.approval_status))}${v.approval_status === 'Aktif' ? badge(v.availability_status, v.availability_status === 'Tersedia' ? 'good' : 'warn') : ''}</div>
        </div>
        <div style="font-size:0.78rem;color:#475569;margin-top:6px;line-height:1.5;">${esc(v.vehicle_type || '')}<br>${expiryHtml('Insurans', v.insurance_expiry)} · ${expiryHtml('Cukai jalan', v.roadtax_expiry)}</div>
        ${note(v)}
      </div>`, 'Belum ada kenderaan didaftarkan.'))}
    ${section(`Pemandu & krew (${data.drivers.length})`, 'Setiap pemandu mesti diluluskan HQ. Log masuk pemandu dipautkan oleh HQ selepas diluluskan.', driverForm + cards(data.drivers, d => `
      <div style="padding:12px;border:1px solid #E2E8F0;border-radius:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div style="font-weight:800;font-size:0.88rem;">${esc(d.full_name)}</div>
          <div style="display:flex;gap:6px;">${badge(d.approval_status, approvalTone(d.approval_status))}${d.approval_status === 'Aktif' ? badge(d.availability_status, d.availability_status === 'Tersedia' ? 'good' : 'warn') : ''}</div>
        </div>
        <div style="font-size:0.78rem;color:#475569;margin-top:6px;line-height:1.5;">${esc(d.phone || '')} · ${esc(d.email || '')}<br>Lesen: ${esc(d.license_no || 'belum diisi')} · ${expiryHtml('Tamat', d.license_expiry)}</div>
        ${note(d)}
      </div>`, 'Belum ada pemandu didaftarkan.'))}
  </div>`;
}

function earningsHtml() {
  const th = t => `<th style="padding:10px;font-weight:700;">${t}</th>`;
  const net = l => l.payable_to_partner_cents - l.receivable_from_partner_cents;
  const ledger = data.ledger.length ? `<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:0.8rem;">
    <thead><tr style="background:#F8FAFC;border-bottom:1.5px solid #E2E8F0;text-align:left;color:#475569;">${th('Invois')}${th('Harga')}${th('Komisen AFAMS')}${th('Bahagian anda')}${th('Kewajipan')}${th('Status')}</tr></thead>
    <tbody>${data.ledger.map(l => `<tr style="border-bottom:1px solid #F1F5F9;">
      <td style="padding:10px;"><div style="font-family:var(--font-mono);font-weight:800;">${esc(l.invoice_number)}</div><div style="font-size:0.7rem;color:#64748B;">${day(l.verified_at)}</div></td>
      <td style="padding:10px;">${rm(l.customer_invoice_cents)}</td>
      <td style="padding:10px;color:#C61E2F;font-weight:700;">${rm(l.commission_amount_cents)}</td>
      <td style="padding:10px;color:#047857;font-weight:800;">${rm(l.partner_share_cents)}</td>
      <td style="padding:10px;font-size:0.76rem;">${l.settlement_status === 'Pending Customer Payment' ? '—' : net(l) >= 0 ? `HQ bayar ${rm(net(l))}` : `Anda bayar HQ ${rm(-net(l))}`}</td>
      <td style="padding:10px;">${badge(LEDGER_LABEL[l.settlement_status] || l.settlement_status, l.settlement_status === 'Settled' ? 'good' : l.settlement_status === 'Voided' ? 'bad' : 'warn')}</td>
    </tr>`).join('')}</tbody></table></div>` : empty('Belum ada trip yang disahkan. Pendapatan muncul di sini selepas HQ mengesahkan trip selesai.');
  const batches = data.batches.length ? `<div style="display:flex;flex-direction:column;gap:10px;">${data.batches.map(b => `
    <div style="padding:12px;border:1px solid #E2E8F0;border-radius:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><b style="font-size:0.86rem;">${esc(b.batch_reference)}</b>${badge(BATCH_LABEL[b.status] || b.status, b.status === 'Settled' ? 'good' : b.status === 'Cancelled' ? 'bad' : 'warn')}</div>
      <div style="font-size:0.78rem;color:#475569;margin-top:6px;line-height:1.6;">${day(b.period_start)} hingga ${day(b.period_end)} · ${b.total_trips} trip<br>
        ${b.net_settlement_cents >= 0 ? 'HQ bayar anda' : 'Anda bayar HQ'}: <b style="color:${b.net_settlement_cents >= 0 ? '#047857' : '#B45309'};">${rm(Math.abs(b.net_settlement_cents))}</b>${b.total_adjustments_cents ? ` · pelarasan ${rm(b.total_adjustments_cents)}` : ''}
        ${b.payment_reference ? `<br>Rujukan bank: ${esc(b.payment_reference)}` : ''}</div>
    </div>`).join('')}</div>` : empty('Belum ada penyata penyelesaian.');
  const adjustments = data.adjustments.length ? `<div>${data.adjustments.slice(0, 10).map(a => `
    <div style="padding:8px 0;border-top:1px solid #F1F5F9;font-size:0.78rem;color:#475569;"><b style="color:#0F172A;">${esc(a.adjustment_reference)}</b>${a.invoice_number ? ` · ${esc(a.invoice_number)}` : ''} · ${esc(a.adjustment_type)}: ${rm(a.partner_share_adjustment_cents)}<br><span style="color:#64748B;">${esc(a.reason)}</span></div>`).join('')}</div>` : empty('Tiada pelarasan.');
  return section('Pendapatan setiap trip', 'Komisen hanya direkodkan selepas HQ mengesahkan trip. Trip yang bayaran pelanggannya belum lengkap belum boleh dibayar.', ledger)
    + `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:16px;">${section('Penyata penyelesaian', 'Pembayaran dibuat secara manual oleh HQ melalui bank.', batches)}${section('Pelarasan', '', adjustments)}</div>`;
}

function profileHtml() {
  const c = data.company;
  if (!c) return empty('Profil syarikat tidak dapat dimuatkan.');
  const row = (k, v) => `<div style="display:flex;gap:12px;padding:8px 0;border-top:1px solid #F1F5F9;font-size:0.84rem;"><span style="width:190px;color:#64748B;flex:none;">${k}</span><span style="font-weight:600;color:#0F172A;">${v || '—'}</span></div>`;
  return section('Profil syarikat', 'Untuk mengubah butiran, hubungi HQ Al-Farhain.',
    row('Nama syarikat', esc(c.company_name)) + row('Kod rakan', esc(c.company_code)) + row('No. SSM', esc(c.ssm_registration_no)) + row('Permit KKM', esc(c.kkm_permit_no))
    + row('Pengarah', esc(c.director_name)) + row('Emel', esc(c.company_email)) + row('Telefon', esc(c.contact_phone)) + row('Liputan negeri', esc(c.state_coverage))
    + row('Kadar komisen AFAMS', `${((c.default_commission_bps ?? 500) / 100).toFixed(1)}%`) + row('Kutipan tunai oleh rakan', c.cash_collection_allowed ? 'Dibenarkan' : 'Tidak dibenarkan')
    + row('Status', badge(c.approval_status, approvalTone(c.approval_status))));
}

// ---------------------------------------------------------------- actions

function bind() {
  rootEl.querySelectorAll('.psp-tab').forEach(btn => btn.addEventListener('click', () => { activeTab = btn.dataset.tab; paint(); }));
  rootEl.querySelectorAll('.psp-action').forEach(btn => btn.addEventListener('click', () => onAction(btn)));
  const val = id => (document.getElementById(id)?.value || '').trim();
  const bindForm = (formId, operation, build) => {
    const form = rootEl.querySelector(formId);
    if (!form) return;
    form.addEventListener('submit', async e => {
      e.preventDefault();
      await run(operation, build(), form.querySelector('button[type="submit"]'));
    });
  };
  bindForm('#pspVehicleForm', 'REGISTER_VEHICLE', () => ({
    plate_number: val('pspVehPlate'), model: val('pspVehModel'), vehicle_type: val('pspVehType'),
    insurance_expiry: val('pspVehInsurance'), roadtax_expiry: val('pspVehRoadtax'), equipment_list: val('pspVehEquipment')
  }));
  bindForm('#pspDriverForm', 'REGISTER_DRIVER', () => ({
    full_name: val('pspDrvName'), email: val('pspDrvEmail'), phone: val('pspDrvPhone'), ic_number: val('pspDrvIc'),
    license_no: val('pspDrvLicense'), license_expiry: val('pspDrvLicenseExpiry'), clinical_qualification: val('pspDrvQualification')
  }));
}

async function run(operation, payload, button) {
  if (button) button.disabled = true;
  try {
    const result = await partnerManage(operation, payload);
    if (result.message) alert(result.message);
  } catch (err) {
    alert(err.message);
  }
  await reload();
}

async function onAction(btn) {
  const offer = data.offers.find(o => o.id === btn.dataset.offerId);
  if (!offer) return;
  const op = btn.dataset.op;
  const payload = { offer_id: offer.id };

  if (op === 'RESPOND_OFFER') {
    payload.decision = btn.dataset.decision;
    if (payload.decision === 'Accept') {
      if (!window.confirm(`Terima ${offer.invoice_number}? Bahagian anda ${rm(offer.partner_share_cents)}. Anda akan menerima butiran pesakit dan perlu menetapkan ambulans.`)) return;
    } else {
      const reason = window.prompt('Sebab menolak tawaran ini (pilihan):', 'Tiada ambulans/krew berkelapangan');
      if (reason === null) return;
      payload.reason = reason.trim();
    }
  } else if (op === 'ASSIGN_RESOURCES') {
    payload.vehicle_id = rootEl.querySelector(`.psp-vehicle[data-offer-id="${CSS.escape(offer.id)}"]`)?.value || '';
    payload.driver_id = rootEl.querySelector(`.psp-driver[data-offer-id="${CSS.escape(offer.id)}"]`)?.value || '';
  } else if (op === 'UPDATE_PROGRESS') {
    payload.new_status = btn.dataset.next;
    if (payload.new_status === 'Completed Pending Review') {
      const receiver = window.prompt('Nama penerima pesakit di destinasi (contoh: SN Rohani, Wad Kecemasan):', '');
      if (receiver === null) return;
      const notes = window.prompt('Catatan penyerahan:', 'Pesakit diserahkan dalam keadaan stabil');
      if (notes === null) return;
      const evidence = { handover_receiver_name: receiver.trim(), completion_notes: notes.trim() };
      if (data.company?.cash_collection_allowed) {
        const cash = window.prompt(`Tunai dikutip daripada pelanggan (RM, maksimum ${rm(offer.customer_invoice_cents)}). Biarkan 0 jika tiada:`, '0');
        if (cash === null) return;
        evidence.cash_collected_rm = Number(cash) || 0;
      }
      payload.completion_evidence = evidence;
    } else if (!window.confirm(`Kemas kini ${offer.invoice_number} kepada "${TRIP_LABEL[payload.new_status]}"?`)) {
      return;
    }
  }
  await run(op, payload, btn);
}
