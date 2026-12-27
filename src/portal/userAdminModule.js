// Pengguna: registered accounts (patients, drivers, partners, staff) for hq_admin.
//
// Every call goes through /api/admin/staff, which checks the role, applies the
// rules and writes the log (api/_lib/userAdmin.js). Names and phone numbers are
// typed by users at sign-up, so everything rendered here must be escaped.

import { getAuthHeaders } from '../services/supabaseClient.js';
import { deriveCustomerStatus } from '../services/bookingManagementService.js';
import { navigatePortal } from './portalNav.js';

const USERS_PER_PAGE = 20;
const BOOKINGS_PER_PAGE = 10;

const TYPES = {
  patient: 'Pengguna awam',
  driver: 'Pemandu',
  partner: 'Rakan ambulans',
  staff: 'Staf HQ'
};
const STATUS_TABS = [
  { id: 'all', label: 'Semua', match: () => true },
  { id: 'active', label: 'Aktif', match: (u) => !u.suspended && u.emailVerified },
  { id: 'unverified', label: 'Emel belum disahkan', match: (u) => !u.emailVerified },
  { id: 'suspended', label: 'Digantung', match: (u) => u.suspended }
];
const PAYMENT = {
  paid: ['Dibayar', 'green'],
  unpaid: ['Belum dibayar', 'amber'],
  pending: ['Menunggu bayaran', 'amber'],
  failed: ['Bayaran gagal', 'red'],
  cancelled: ['Bayaran dibatalkan', 'grey'],
  amount_mismatch: ['Jumlah tidak sepadan', 'red']
};
const HISTORY_LABELS = {
  AKAUN_KATA_LALUAN_RESET: 'Kata laluan ditetapkan semula',
  AKAUN_EMEL_DISAHKAN: 'Emel disahkan',
  AKAUN_PENGESAHAN_DIHANTAR: 'Emel pengesahan dihantar',
  AKAUN_DIGANTUNG: 'Akaun digantung',
  AKAUN_DIAKTIFKAN: 'Akaun diaktifkan semula'
};

const freshState = () => ({
  users: null,
  truncated: false,
  listError: '',
  q: '',
  type: 'all',
  tab: 'all',
  page: 1,
  userId: null,
  detail: null,
  detailError: '',
  bookingPage: 1,
  form: null, // 'reset' | 'verify' | 'suspend' | 'restore'
  busy: false,
  actionError: '',
  notice: '',
  secret: ''
});

let ctx = null; // { getUser, showToast }
let state = freshState();
let requestId = 0; // responses from an earlier request, user or session are dropped

const root = () => document.getElementById('userAdminRoot');
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => 'RM ' + (Number(n) || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pill = (label, tone) => `<span class="badge-status-pill ${tone}">${esc(label)}</span>`;

function fmtDate(iso, withTime = false) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('ms-MY', {
    day: 'numeric', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {})
  });
}

const verifiedPill = (u) => (u.emailVerified ? pill('Disahkan', 'green') : pill('Belum disahkan', 'amber'));
const statusPill = (u) => (u.suspended ? pill('Digantung', 'red') : pill('Aktif', 'green'));

async function callApi(operation, payload = {}) {
  const res = await fetch('/api/admin/staff', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await getAuthHeaders()) },
    body: JSON.stringify({ operation, payload })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    throw new Error(data.error || `Permintaan gagal (${res.status}). Cuba lagi.`);
  }
  return data;
}

function matchesFilters(u) {
  if (state.type !== 'all' && u.type !== state.type) return false;
  const q = state.q.trim().toLowerCase();
  if (!q) return true;
  const digits = q.replace(/\D/g, '');
  return u.fullName.toLowerCase().includes(q)
    || u.email.toLowerCase().includes(q)
    || (digits.length >= 3 && u.phone.replace(/\D/g, '').includes(digits));
}

function pager(kind, page, pages, total, noun) {
  if (pages < 2) return `<p class="um-count">${total} ${noun}</p>`;
  return `
    <nav class="um-pager" aria-label="Halaman ${noun}">
      <span class="um-count">${total} ${noun}, halaman ${page} daripada ${pages}</span>
      <button type="button" class="btn-cancel-flat" data-um-page="${kind}:${page - 1}" ${page <= 1 ? 'disabled' : ''}>Sebelumnya</button>
      <button type="button" class="btn-cancel-flat" data-um-page="${kind}:${page + 1}" ${page >= pages ? 'disabled' : ''}>Seterusnya</button>
    </nav>`;
}

function renderList() {
  root().innerHTML = `
    <div class="portal-card">
      <div class="um-toolbar">
        <div class="form-group-block um-search">
          <label class="form-item-label" for="umSearch">Cari pengguna</label>
          <input type="search" class="form-input-element" id="umSearch" value="${esc(state.q)}" placeholder="Nama, emel atau nombor telefon" autocomplete="off">
        </div>
        <div class="form-group-block um-type">
          <label class="form-item-label" for="umType">Jenis akaun</label>
          <select class="form-select-element" id="umType">
            <option value="all">Semua jenis</option>
            ${Object.entries(TYPES).map(([id, label]) => `<option value="${id}"${state.type === id ? ' selected' : ''}>${label}</option>`).join('')}
          </select>
        </div>
        <button type="button" class="btn-draft-action" data-um-refresh>Muat semula</button>
      </div>
      <div id="umResults" aria-live="polite"></div>
    </div>`;
  renderResults();
}

// Separate from the toolbar so typing in the search box never loses focus.
function renderResults() {
  const box = $('umResults');
  if (!box) return;
  if (state.listError) {
    box.innerHTML = `
      <div class="um-message" role="alert">
        <p class="um-error-text">Senarai pengguna tidak dapat dimuatkan: ${esc(state.listError)}</p>
        <button type="button" class="btn-draft-action" data-um-refresh>Cuba semula</button>
      </div>`;
    return;
  }
  if (!state.users) {
    box.innerHTML = '<p class="um-message">Memuatkan senarai pengguna...</p>';
    return;
  }
  if (!state.users.length) {
    box.innerHTML = '<p class="um-message">Belum ada pengguna berdaftar. Akaun muncul di sini selepas seseorang mendaftar dalam aplikasi pesakit.</p>';
    return;
  }

  const filtered = state.users.filter(matchesFilters);
  const tab = STATUS_TABS.find((t) => t.id === state.tab);
  const rows = filtered.filter(tab.match);
  const pages = Math.max(1, Math.ceil(rows.length / USERS_PER_PAGE));
  state.page = Math.min(state.page, pages);
  const visible = rows.slice((state.page - 1) * USERS_PER_PAGE, state.page * USERS_PER_PAGE);

  box.innerHTML = `
    <div class="booking-status-tabs-container" role="group" aria-label="Tapis mengikut status">
      ${STATUS_TABS.map((t) => `
        <button type="button" class="booking-status-tab-btn${t.id === state.tab ? ' active' : ''}" data-um-tab="${t.id}" aria-pressed="${t.id === state.tab}">
          <span>${t.label}</span><span class="tab-count-badge">${filtered.filter(t.match).length}</span>
        </button>`).join('')}
    </div>
    ${state.truncated ? '<p class="um-note">Hanya 20,000 akaun pertama dipaparkan.</p>' : ''}
    ${visible.length ? `
      <table class="amc-data-table um-table">
        <thead><tr>
          <th scope="col">Pengguna</th><th scope="col">Telefon</th><th scope="col">Jenis akaun</th>
          <th scope="col">Emel</th><th scope="col">Status</th><th scope="col" class="um-num">Tempahan</th>
          <th scope="col">Daftar</th><th scope="col"><span class="um-sr">Tindakan</span></th>
        </tr></thead>
        <tbody>${visible.map((u) => `
          <tr>
            <td class="um-cell-main"><span class="um-name">${esc(u.fullName || 'Tiada nama')}</span><span class="um-sub">${esc(u.email || 'Tiada emel')}</span></td>
            <td data-label="Telefon">${esc(u.phone || '-')}</td>
            <td data-label="Jenis akaun">${TYPES[u.type]}</td>
            <td data-label="Emel">${verifiedPill(u)}</td>
            <td data-label="Status">${statusPill(u)}</td>
            <td data-label="Tempahan" class="um-num">${u.bookingCount}</td>
            <td data-label="Daftar" class="um-nowrap">${fmtDate(u.createdAt)}</td>
            <td class="um-cell-action"><button type="button" class="btn-draft-action" data-um-open="${esc(u.id)}" aria-label="Urus akaun ${esc(u.fullName || u.email)}">Urus</button></td>
          </tr>`).join('')}
        </tbody>
      </table>
      ${pager('users', state.page, pages, rows.length, 'pengguna')}`
    : `<div class="um-message">
        <p>Tiada pengguna sepadan dengan carian atau tapisan ini.</p>
        <button type="button" class="btn-draft-action" data-um-clear>Kosongkan tapisan</button>
      </div>`}`;
}

function bookingRow(b) {
  const closed = ['cancelled', 'rejected'].includes(b.booking_status) && ['unpaid', 'pending'].includes(b.payment_status || 'unpaid');
  const [payLabel, payTone] = closed ? ['Tiada bayaran', 'grey'] : PAYMENT[b.payment_status || 'unpaid'] || [b.payment_status, 'grey'];
  const method = b.payment_method === 'cash' ? 'Tunai' : 'Dalam talian';
  const amount = b.payment_status === 'paid' ? (b.paid_amount ?? b.amount_due ?? b.total_fare) : (b.amount_due ?? b.total_fare);
  return `
    <tr>
      <td class="um-cell-main">
        <span class="um-name">${esc(b.invoice_number)}</span>
        <span class="um-sub">${fmtDate(b.created_at)}</span>
        ${b.matched_by === 'email' ? '<span class="um-sub">Dipadankan melalui emel</span>' : ''}
      </td>
      <td data-label="Perjalanan"><span class="um-route">${esc(b.origin_name)} ke ${esc(b.destination_name)}</span>
        <span class="um-sub">${esc(b.package_name || b.trip_type || '')}</span></td>
      <td data-label="Status tempahan">${esc(deriveCustomerStatus(b).label)}</td>
      <td data-label="Bayaran">${pill(payLabel, payTone)}
        ${b.payment_status === 'paid' ? `<span class="um-sub">${method}${b.receipt_number ? `, resit ${esc(b.receipt_number)}` : ''}</span>` : ''}</td>
      <td data-label="Jumlah" class="um-num um-nowrap">${money(amount)}</td>
    </tr>`;
}

function purchasesHtml(d) {
  const pages = Math.max(1, Math.ceil(d.bookings.length / BOOKINGS_PER_PAGE));
  const visible = d.bookings.slice((state.bookingPage - 1) * BOOKINGS_PER_PAGE, state.bookingPage * BOOKINGS_PER_PAGE);
  return `
    <section class="portal-card" aria-labelledby="umPurchasesTitle">
      <h3 class="card-heading" id="umPurchasesTitle">Sejarah pembelian</h3>
      ${d.bookings.length ? `
        <dl class="um-totals">
          <div class="um-total-main"><dt>Jumlah dibayar</dt><dd>${money(d.summary.paidTotal)}</dd></div>
          <div><dt>Belum dibayar</dt><dd>${money(d.summary.outstandingTotal)}</dd></div>
          <div><dt>Tempahan</dt><dd>${d.summary.count}</dd></div>
        </dl>
        <p class="um-note">Belum dibayar mengira tempahan yang telah diluluskan sahaja.</p>
        ${d.receiptsAvailable ? '' : '<p class="um-note">Nombor resit tunai tidak dapat dimuatkan.</p>'}
        <table class="amc-data-table um-table">
          <thead><tr>
            <th scope="col">Invois</th><th scope="col">Perjalanan</th><th scope="col">Status tempahan</th>
            <th scope="col">Bayaran</th><th scope="col" class="um-num">Jumlah</th>
          </tr></thead>
          <tbody>${visible.map(bookingRow).join('')}</tbody>
        </table>
        ${pager('bookings', state.bookingPage, pages, d.bookings.length, 'tempahan')}`
      : '<p class="um-message">Pengguna ini belum membuat sebarang tempahan.</p>'}
    </section>`;
}

const FORMS = {
  reset: {
    operation: 'USER_RESET_PASSWORD',
    text: 'Kata laluan sekarang akan berhenti berfungsi. Kata laluan sementara dipaparkan sekali sahaja untuk anda berikan kepada pengguna.',
    submit: 'Jana kata laluan sementara'
  },
  verify: {
    operation: 'USER_VERIFY_EMAIL',
    text: 'Sahkan hanya selepas anda pasti emel ini milik pengguna, contohnya selepas menghubungi mereka. Tindakan ini tidak boleh dibatalkan di sini.',
    submit: 'Sahkan emel ini'
  },
  suspend: {
    operation: 'USER_SUSPEND',
    text: 'Pengguna tidak boleh log masuk lagi. Sesi yang sedang terbuka tamat apabila tokennya luput, biasanya dalam masa 1 jam. Tempahan sedia ada tidak dibatalkan.',
    submit: 'Gantung akaun'
  },
  restore: {
    operation: 'USER_RESTORE',
    text: 'Pengguna boleh log masuk semula dengan kata laluan sedia ada.',
    submit: 'Aktifkan semula'
  }
};

function formHtml(name) {
  if (state.form !== name) return '';
  const f = FORMS[name];
  return `
    <form class="um-form" data-um-form="${name}" novalidate>
      <p class="um-form-text" id="umFormText">${f.text}</p>
      ${name === 'suspend' ? `
        <div class="form-group-block">
          <label class="form-item-label" for="umReason">Sebab penggantungan</label>
          <textarea class="form-input-element" id="umReason" rows="3" maxlength="300" required></textarea>
        </div>` : ''}
      <p class="pic-form-error" role="alert" ${state.actionError ? '' : 'hidden'}>${esc(state.actionError)}</p>
      <div class="um-form-actions">
        <button type="button" class="btn-cancel-flat" data-um-cancel>Batal</button>
        <button type="submit" class="btn-save-teal" aria-describedby="umFormText">${f.submit}</button>
      </div>
    </form>`;
}

function actionButton(name, label) {
  return `<button type="button" class="btn-draft-action" data-um-form-open="${name}" aria-expanded="${state.form === name}">${label}</button>`;
}

function controlsHtml(u) {
  if (u.type === 'staff') {
    return `
      <p class="um-form-text">Akaun staf HQ diurus di Tetapan, dalam tab Pengguna &amp; Peranan.</p>
      <button type="button" class="btn-draft-action" data-um-goto="tetapanView">Buka Tetapan</button>`;
  }
  const hasPassword = u.providers.includes('email');
  const linkedRole = u.type === 'driver' || u.type === 'partner';
  return `
    <div class="um-control">
      <div class="um-control-head"><h4>Pengesahan emel</h4>${verifiedPill(u)}</div>
      ${u.emailVerified
        ? `<p class="um-sub">Disahkan pada ${fmtDate(u.emailVerifiedAt, true)}</p>`
        : `<p class="um-sub">Pengguna mungkin tidak dapat log masuk sehingga emel disahkan.</p>
           <div class="um-control-actions">
             <button type="button" class="btn-draft-action" data-um-resend>Hantar semula emel</button>
             ${actionButton('verify', 'Sahkan manual')}
           </div>${formHtml('verify')}`}
    </div>
    <div class="um-control">
      <div class="um-control-head"><h4>Kata laluan</h4></div>
      ${hasPassword
        ? `<div class="um-control-actions">${actionButton('reset', 'Tetapkan semula')}</div>${formHtml('reset')}`
        : '<p class="um-sub">Pengguna log masuk dengan Google, jadi tiada kata laluan untuk ditetapkan di sini.</p>'}
    </div>
    <div class="um-control">
      <div class="um-control-head"><h4>Status akaun</h4>${statusPill(u)}</div>
      ${u.suspended
        ? `<div class="um-control-actions">${actionButton('restore', 'Aktifkan semula')}</div>${formHtml('restore')}`
        : linkedRole
          ? `<p class="um-sub">Status kerja: ${esc(u.roleStatus || '-')}. Penggantungan diurus di Krew &amp; Rakan.</p>
             <div class="um-control-actions"><button type="button" class="btn-draft-action" data-um-goto="${u.type === 'driver' ? 'pemanduView' : 'rakanAmbulansView'}">Buka ${u.type === 'driver' ? 'Pemandu' : 'Rakan ambulans'}</button></div>`
          : `<div class="um-control-actions">${actionButton('suspend', 'Gantung akaun')}</div>${formHtml('suspend')}`}
    </div>`;
}

function secretHtml() {
  if (!state.secret) return '';
  return `
    <div class="pic-secret" role="status">
      <p class="pic-secret-title">Kata laluan sementara</p>
      <p class="pic-secret-text">Dipaparkan sekali sahaja. Berikan kepada pengguna secara peribadi dan minta mereka menukarnya di Profil selepas log masuk.</p>
      <div class="pic-secret-row">
        <code class="pic-secret-code">${esc(state.secret)}</code>
        <button type="button" class="btn-draft-action" data-um-copy>Salin</button>
        <button type="button" class="btn-cancel-flat" data-um-hide-secret>Tutup</button>
      </div>
    </div>`;
}

function renderDetail() {
  const back = '<button type="button" class="btn-cancel-flat um-back" data-um-back>Kembali ke senarai</button>';
  const d = state.detail;
  if (!d) {
    root().innerHTML = `${back}
      <div class="portal-card" aria-live="polite">${state.detailError
        ? `<div class="um-message" role="alert">
             <p class="um-error-text">Akaun tidak dapat dimuatkan: ${esc(state.detailError)}</p>
             <button type="button" class="btn-draft-action" data-um-retry-detail>Cuba semula</button>
           </div>`
        : '<p class="um-message">Memuatkan akaun dan sejarah pembelian...</p>'}</div>`;
    return;
  }
  const u = d.user;
  const signIn = u.providers.map((p) => ({ email: 'Emel dan kata laluan', google: 'Google' }[p] || p)).join(', ');
  root().innerHTML = `
    ${back}
    <div class="um-identity">
      <h3 class="um-identity-name" tabindex="-1" id="umDetailName">${esc(u.fullName || 'Tiada nama')}</h3>
      <p class="um-identity-email">${esc(u.email || 'Tiada emel')}</p>
    </div>
    ${secretHtml()}
    ${state.notice ? `<p class="um-notice" role="status">${esc(state.notice)}</p>` : ''}
    <div class="um-detail-grid">
      <div class="um-stack">
        ${purchasesHtml(d)}
        <section class="portal-card" aria-labelledby="umHistoryTitle">
          <h3 class="card-heading" id="umHistoryTitle">Rekod tindakan pentadbir</h3>
          ${!d.historyAvailable
            ? '<p class="um-message um-error-text">Rekod tindakan tidak dapat dimuatkan. Buka semula akaun ini untuk mencuba lagi.</p>'
            : d.history.length
              ? `<ul class="um-history">${d.history.map((h) => `
                  <li><span class="um-name">${esc(HISTORY_LABELS[h.action] || h.action)}</span>
                    <span class="um-sub">${esc(h.actor_name)}, ${fmtDate(h.created_at, true)}</span>
                    ${h.reason ? `<span class="um-route">${esc(h.reason)}</span>` : ''}</li>`).join('')}</ul>`
              : '<p class="um-message">Belum ada tindakan pentadbir pada akaun ini.</p>'}
        </section>
      </div>
      <div class="um-stack">
        <section class="portal-card" aria-labelledby="umControlsTitle">
          <h3 class="card-heading" id="umControlsTitle">Akses akaun</h3>
          ${controlsHtml(u)}
        </section>
        <section class="portal-card" aria-labelledby="umFactsTitle">
          <h3 class="card-heading" id="umFactsTitle">Maklumat akaun</h3>
          <dl class="um-facts">
            <div><dt>Telefon</dt><dd>${esc(u.phone || '-')}</dd></div>
            <div><dt>Jenis akaun</dt><dd>${TYPES[u.type]}</dd></div>
            <div><dt>Cara log masuk</dt><dd>${esc(signIn || '-')}</dd></div>
            <div><dt>Tarikh daftar</dt><dd>${fmtDate(u.createdAt, true)}</dd></div>
            <div><dt>Log masuk terakhir</dt><dd>${u.lastSignInAt ? fmtDate(u.lastSignInAt, true) : 'Belum pernah'}</dd></div>
          </dl>
        </section>
      </div>
    </div>`;
}

const render = () => (state.userId ? renderDetail() : renderList());

async function loadUsers() {
  const id = ++requestId;
  state.users = null;
  state.listError = '';
  render();
  try {
    const res = await callApi('USER_LIST');
    if (id !== requestId) return;
    state.users = (res.users || []).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    state.truncated = res.truncated === true;
  } catch (err) {
    if (id !== requestId) return;
    state.listError = err.message;
  }
  renderResults();
}

async function loadDetail() {
  const id = ++requestId;
  state.detailError = '';
  try {
    const res = await callApi('USER_DETAIL', { id: state.userId });
    if (id !== requestId) return;
    state.detail = res;
    if (state.users) {
      state.users = state.users.map((u) => (u.id === res.user.id ? { ...u, ...res.user, bookingCount: res.summary.count } : u));
    }
  } catch (err) {
    if (id !== requestId) return;
    state.detail = null;
    state.detailError = err.message;
  }
  renderDetail();
}

async function openUser(userId) {
  Object.assign(state, { userId, detail: null, detailError: '', bookingPage: 1, form: null, actionError: '', notice: '', secret: '' });
  renderDetail();
  root().querySelector('[data-um-back]')?.focus();
  await loadDetail();
}

function backToList() {
  const openedId = state.userId;
  requestId += 1;
  Object.assign(state, { userId: null, detail: null, form: null, secret: '', notice: '' });
  if (!state.users) return loadUsers();
  renderList();
  root().querySelector(`[data-um-open="${CSS.escape(openedId)}"]`)?.focus();
}

async function runAction(operation, payload, button) {
  if (state.busy) return;
  const userId = state.userId;
  const label = button.textContent;
  state.busy = true;
  button.disabled = true;
  button.textContent = 'Memproses...';
  try {
    const res = await callApi(operation, { id: userId, ...payload });
    if (state.userId !== userId) return;
    state.form = null;
    state.actionError = '';
    state.secret = res.temporaryPassword || '';
    state.notice = res.message + (res.logged === false ? ' Amaran: tindakan ini gagal direkodkan dalam log.' : '');
    await loadDetail();
    $('umDetailName')?.focus();
  } catch (err) {
    if (state.userId !== userId) return;
    const errorBox = button.closest('form')?.querySelector('.pic-form-error');
    if (errorBox) {
      errorBox.textContent = err.message;
      errorBox.hidden = false;
    } else {
      state.notice = err.message;
      renderDetail();
    }
  } finally {
    state.busy = false;
    if (button.isConnected) {
      button.disabled = false;
      button.textContent = label;
    }
  }
}

function toggleForm(name) {
  state.form = state.form === name ? null : name;
  state.actionError = '';
  renderDetail();
  const target = state.form
    ? root().querySelector('.um-form textarea, .um-form [type="submit"]')
    : root().querySelector(`[data-um-form-open="${name}"]`);
  target?.focus();
}

async function copySecret() {
  try {
    await navigator.clipboard.writeText(state.secret);
    ctx.showToast('Kata laluan disalin.');
  } catch {
    ctx.showToast('Pelayar tidak membenarkan salinan. Pilih teks dan salin secara manual.');
  }
}

function onClick(e) {
  const btn = e.target.closest('button');
  if (!btn || btn.disabled) return;
  const d = btn.dataset;
  if (d.umOpen) openUser(d.umOpen);
  else if ('umBack' in d) backToList();
  else if ('umRefresh' in d) loadUsers();
  else if ('umRetryDetail' in d) openUser(state.userId);
  else if (d.umTab) {
    state.tab = d.umTab;
    state.page = 1;
    renderResults();
    root().querySelector(`[data-um-tab="${d.umTab}"]`)?.focus();
  } else if (d.umPage) {
    const [kind, page] = d.umPage.split(':');
    if (kind === 'users') {
      state.page = Number(page);
      renderResults();
      root().querySelector('[data-um-open]')?.focus();
    } else {
      state.bookingPage = Number(page);
      renderDetail();
      root().querySelector('.um-pager button:not(:disabled)')?.focus();
    }
  } else if ('umClear' in d) {
    Object.assign(state, { q: '', type: 'all', tab: 'all', page: 1 });
    renderList();
    $('umSearch')?.focus();
  } else if (d.umFormOpen) toggleForm(d.umFormOpen);
  else if ('umCancel' in d) toggleForm(state.form);
  else if ('umResend' in d) runAction('USER_RESEND_VERIFICATION', {}, btn);
  else if ('umCopy' in d) copySecret();
  else if ('umHideSecret' in d) {
    state.secret = '';
    renderDetail();
    $('umDetailName')?.focus();
  } else if (d.umGoto) navigatePortal(d.umGoto);
}

function onSubmit(e) {
  const form = e.target.closest('[data-um-form]');
  if (!form) return;
  e.preventDefault();
  const name = form.dataset.umForm;
  const reason = $('umReason')?.value.trim();
  if (name === 'suspend' && reason.length < 5) {
    const errorBox = form.querySelector('.pic-form-error');
    errorBox.textContent = 'Nyatakan sebab penggantungan (sekurang-kurangnya 5 aksara).';
    errorBox.hidden = false;
    $('umReason').focus();
    return;
  }
  runAction(FORMS[name].operation, name === 'suspend' ? { reason } : {}, form.querySelector('[type="submit"]'));
}

function onFilter(e) {
  if (e.target.id === 'umSearch') state.q = e.target.value;
  else if (e.target.id === 'umType') state.type = e.target.value;
  else return;
  state.page = 1;
  renderResults();
}

/** Drops loaded accounts and any visible password, e.g. when the session ends. */
export function clearUserAdminView() {
  requestId += 1;
  state = freshState();
  if (root()) root().innerHTML = '';
}

/** Called each time the Pengguna screen opens. */
export function showUserAdminView() {
  if (!ctx || !root()) return;
  clearUserAdminView();
  const roleKey = ctx.getUser()?.roleKey;
  if (roleKey && roleKey !== 'hq_admin') {
    root().innerHTML = '<div class="portal-card"><p class="um-message">Hanya Pentadbir HQ boleh melihat dan mengurus akaun pengguna. Hubungi Pentadbir HQ jika pengguna memerlukan bantuan akaun.</p></div>';
    return;
  }
  loadUsers();
}

/**
 * @param {{ getUser: () => ({roleKey?: string}|null), showToast: (msg: string) => void }} options
 */
export function initUserAdminModule(options) {
  const el = root();
  if (ctx || !el) return;
  ctx = options;
  el.addEventListener('click', onClick);
  el.addEventListener('submit', onSubmit);
  el.addEventListener('input', onFilter);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.form && !state.busy) toggleForm(state.form);
  });
}
