// =========================================================================
// AFAMS HQ PORTAL - PIC (person in charge) accounts for this portal
//
// Tetapan > Pengguna & Peranan. Lists, adds and updates the staff_roles
// accounts that can sign in to the HQ portal. Every call goes through
// /api/admin/staff, which accepts only an active hq_admin and enforces the
// rules (one role per login, at least one active primary admin, no self
// demotion, secondary admins cannot touch hq_admin rows) and writes the audit
// log. This file only presents the results.
// =========================================================================

import { getAuthHeaders } from '../services/supabaseClient.js';

// hq_admin_secondary is a UI key only: the API stores role hq_admin + adminLevel secondary.
const ROLES = [
  { id: 'hq_admin', label: 'Pentadbir HQ (Utama)', hint: 'Akses penuh semua cawangan. Boleh menambah dan mengurus semua PIC, termasuk Pentadbir HQ lain.', admin: true },
  { id: 'hq_admin_secondary', label: 'Pentadbir HQ (Kedua)', hint: 'Akses penuh semua cawangan dan boleh mengurus PIC, tetapi tidak boleh menambah atau mengubah Pentadbir HQ.', admin: true },
  { id: 'branch_manager', label: 'Pengurus Cawangan', hint: 'Terhad kepada satu cawangan.' },
  { id: 'dispatcher', label: 'Pegawai Dispatch', hint: 'Operasi tempahan dan agihan ambulans.' },
  { id: 'hq_finance', label: 'Pegawai Kewangan HQ', hint: 'Invois, bayaran tunai dan diskaun.' }
];
// Must match BRANCHES in api/admin/staff.js.
const BRANCHES = [
  { id: 'all', label: 'Semua cawangan' },
  { id: 'kok_lanas', label: 'Kok Lanas HQ' },
  { id: 'raub', label: 'Cawangan Raub' },
  { id: 'jeli', label: 'Cawangan Jeli' },
  { id: 'gua_musang', label: 'Cawangan Gua Musang' }
];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const roleKeyOf = (s) => (s.role === 'hq_admin' && s.adminLevel === 'secondary' ? 'hq_admin_secondary' : s.role);
const splitRoleKey = (key) => (key === 'hq_admin_secondary'
  ? { role: 'hq_admin', adminLevel: 'secondary' }
  : { role: key, adminLevel: key === 'hq_admin' ? 'primary' : null });
const roleLabel = (id) => ROLES.find((r) => r.id === id)?.label || id || '-';
const branchLabel = (id) => BRANCHES.find((b) => b.id === id)?.label || id || '-';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let ctx = null; // { getUser, showToast }
let staff = [];
let canManageAdmins = false; // from the server: true only for a primary admin
let editingId = null;
let loading = false;
let bound = false;

async function callStaffApi(operation, payload = {}) {
  const res = await fetch('/api/admin/staff', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await getAuthHeaders()) },
    body: JSON.stringify({ operation, payload })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    throw new Error(data.error || `Permintaan gagal (${res.status}). Sila cuba lagi.`);
  }
  return data;
}

function isAdmin() {
  return ctx?.getUser()?.roleKey === 'hq_admin';
}

const assignableRoles = () => (canManageAdmins ? ROLES : ROLES.filter((r) => !r.admin));

function fillSelect(select, items, value) {
  select.innerHTML = items.map((i) => `<option value="${esc(i.id)}">${esc(i.label)}</option>`).join('');
  if (value != null) select.value = value;
}

// A branch manager runs exactly one branch, so "Semua cawangan" is not offered.
function syncBranchForRole(roleSelect, branchSelect) {
  const isBranchManager = roleSelect.value === 'branch_manager';
  const allOpt = branchSelect.querySelector('option[value="all"]');
  if (allOpt) allOpt.disabled = isBranchManager;
  if (isBranchManager && branchSelect.value === 'all') branchSelect.value = 'kok_lanas';
}

function setStatus(html) {
  const el = document.getElementById('picListStatus');
  if (el) el.innerHTML = html;
}

function renderList() {
  const list = document.getElementById('picList');
  if (!list) return;
  if (!staff.length) {
    list.innerHTML = '';
    return;
  }
  const me = (ctx.getUser()?.email || '').toLowerCase();
  const sorted = staff.slice().sort((a, b) =>
    (b.isActive - a.isActive) || ROLES.findIndex((r) => r.id === roleKeyOf(a)) - ROLES.findIndex((r) => r.id === roleKeyOf(b))
    || String(a.fullName).localeCompare(String(b.fullName)));

  list.innerHTML = sorted.map((s) => {
    const self = s.email?.toLowerCase() === me;
    const editable = canManageAdmins || s.role !== 'hq_admin' || self;
    const action = editable
      ? `<button type="button" class="btn-draft-action pic-manage-btn" data-pic-edit="${esc(s.id)}" aria-expanded="${editingId === s.id}">${editingId === s.id ? 'Tutup' : 'Urus'}</button>`
      : '<span class="pic-locked">Diurus oleh Pentadbir Utama</span>';
    let state = '<span class="pic-state is-on">Aktif</span>';
    if (!s.isActive) state = '<span class="pic-state is-off">Tidak aktif</span>';
    else if (!s.linked) state = '<span class="pic-state is-warn" title="Rekod ini belum dipautkan kepada akaun log masuk">Belum boleh log masuk</span>';
    return `
      <div class="pic-row${s.isActive ? '' : ' is-inactive'}" data-pic-id="${esc(s.id)}">
        <div class="pic-who">
          <span class="pic-name">${esc(s.fullName)}${self ? ' <span class="pic-self">(anda)</span>' : ''}</span>
          <span class="pic-email">${esc(s.email)}</span>
        </div>
        <div class="pic-meta">
          <span class="pic-role">${esc(roleLabel(roleKeyOf(s)))}</span>
          <span class="pic-branch">${esc(branchLabel(s.branchId))}</span>
        </div>
        ${state}
        ${action}
        ${editable && editingId === s.id ? editorHtml(s, self) : ''}
      </div>`;
  }).join('');

  list.querySelectorAll('[data-pic-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingId = editingId === btn.dataset.picEdit ? null : btn.dataset.picEdit;
      renderList();
      if (editingId) document.getElementById('picEditName')?.focus();
    });
  });
  if (editingId) bindEditor();
}

function editorHtml(s, self) {
  return `
    <form class="pic-editor" id="picEditForm" novalidate>
      <div class="pic-form-grid">
        <div class="form-group-block">
          <label class="form-item-label" for="picEditName">Nama penuh</label>
          <input type="text" class="form-input-element" id="picEditName" value="${esc(s.fullName)}">
        </div>
        <div class="form-group-block">
          <label class="form-item-label" for="picEditRole">Peranan</label>
          <select class="form-select-element" id="picEditRole" ${self ? 'disabled' : ''}></select>
        </div>
        <div class="form-group-block">
          <label class="form-item-label" for="picEditBranch">Cawangan</label>
          <select class="form-select-element" id="picEditBranch"></select>
        </div>
        <div class="form-group-block">
          <span class="form-item-label">Akses log masuk</span>
          <label class="pic-toggle">
            <input type="checkbox" id="picEditActive" ${s.isActive ? 'checked' : ''} ${self ? 'disabled' : ''}>
            <span>Aktif (boleh log masuk)</span>
          </label>
        </div>
      </div>
      ${self ? '<p class="pic-hint">Anda tidak boleh menukar peranan atau menyahaktifkan akaun sendiri. Minta Pentadbir HQ (Utama) yang lain.</p>' : ''}
      <p class="pic-form-error" id="picEditError" role="alert" hidden></p>
      <div class="pic-form-actions">
        <button type="button" class="btn-cancel-flat" id="btnPicEditCancel">Batal</button>
        <button type="submit" class="btn-save-teal" id="btnPicEditSave">Simpan</button>
      </div>
    </form>`;
}

function bindEditor() {
  const s = staff.find((x) => x.id === editingId);
  const form = document.getElementById('picEditForm');
  if (!s || !form) return;
  const roleSel = document.getElementById('picEditRole');
  const branchSel = document.getElementById('picEditBranch');
  // The own-role select is disabled, so it may show a role the viewer cannot assign.
  const self = s.email?.toLowerCase() === (ctx.getUser()?.email || '').toLowerCase();
  fillSelect(roleSel, self ? ROLES : assignableRoles(), roleKeyOf(s));
  fillSelect(branchSel, BRANCHES, s.branchId);
  syncBranchForRole(roleSel, branchSel);
  roleSel.addEventListener('change', () => syncBranchForRole(roleSel, branchSel));

  document.getElementById('btnPicEditCancel')?.addEventListener('click', () => {
    editingId = null;
    renderList();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('picEditError');
    const saveBtn = document.getElementById('btnPicEditSave');
    const fullName = document.getElementById('picEditName').value.trim();
    const isActive = document.getElementById('picEditActive').checked;
    if (fullName.length < 2) return showError(errEl, 'Nama penuh diperlukan.');
    if (s.isActive && !isActive && !window.confirm(`Nyahaktifkan ${s.fullName}? Mereka akan dilog keluar serta-merta dan tidak boleh log masuk lagi.`)) return;

    saveBtn.disabled = true;
    saveBtn.textContent = 'Menyimpan...';
    try {
      const res = await callStaffApi('UPDATE', {
        id: s.id,
        fullName,
        ...splitRoleKey(roleSel.value),
        branchId: branchSel.value,
        isActive
      });
      editingId = null;
      ctx.showToast(res.message || 'PIC dikemas kini.');
      await loadStaff();
    } catch (err) {
      showError(errEl, err.message);
      saveBtn.disabled = false;
      saveBtn.textContent = 'Simpan';
    }
  });
}

function showError(el, msg) {
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
}

async function loadStaff() {
  if (loading) return;
  loading = true;
  if (!staff.length) setStatus('<p class="pic-muted">Memuatkan senarai PIC...</p>');
  try {
    const res = await callStaffApi('LIST');
    staff = Array.isArray(res.staff) ? res.staff : [];
    canManageAdmins = res.viewer?.canManageAdmins === true;
    setStatus(staff.length ? '' : '<p class="pic-muted">Belum ada PIC. Tekan <b>+ Tambah PIC</b> untuk mencipta akaun pertama.</p>');
  } catch (err) {
    staff = [];
    canManageAdmins = false;
    setStatus(`<p class="pic-error">Senarai PIC tidak dapat dimuatkan: ${esc(err.message)}</p>
      <button type="button" class="btn-draft-action" id="btnPicRetry">Cuba semula</button>`);
    document.getElementById('btnPicRetry')?.addEventListener('click', loadStaff);
  } finally {
    loading = false;
    renderList();
  }
}

function openAddForm(open) {
  const form = document.getElementById('picAddForm');
  const addBtn = document.getElementById('btnPicAdd');
  if (!form) return;
  form.hidden = !open;
  if (addBtn) addBtn.setAttribute('aria-expanded', String(open));
  if (open) {
    form.reset();
    const roleSel = document.getElementById('picAddRole');
    const branchSel = document.getElementById('picAddBranch');
    fillSelect(roleSel, assignableRoles(), 'dispatcher');
    fillSelect(branchSel, BRANCHES, 'all');
    syncBranchForRole(roleSel, branchSel);
    updateRoleHint();
    document.getElementById('picAddError').hidden = true;
    document.getElementById('picAddName').focus();
  }
}

function updateRoleHint() {
  const hint = document.getElementById('picAddRoleHint');
  const role = ROLES.find((r) => r.id === document.getElementById('picAddRole')?.value);
  if (hint) hint.textContent = role?.hint || '';
}

function bindAddForm() {
  const roleSel = document.getElementById('picAddRole');
  const branchSel = document.getElementById('picAddBranch');
  document.getElementById('btnPicAdd')?.addEventListener('click', () => {
    const form = document.getElementById('picAddForm');
    openAddForm(form?.hidden);
  });
  document.getElementById('btnPicAddCancel')?.addEventListener('click', () => openAddForm(false));
  roleSel?.addEventListener('change', () => {
    syncBranchForRole(roleSel, branchSel);
    updateRoleHint();
  });

  document.getElementById('picAddForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('picAddError');
    const submitBtn = document.getElementById('btnPicAddSubmit');
    errEl.hidden = true;
    const fullName = document.getElementById('picAddName').value.trim();
    const email = document.getElementById('picAddEmail').value.trim().toLowerCase();
    const password = document.getElementById('picAddPassword').value;
    if (fullName.length < 2) return showError(errEl, 'Nama penuh diperlukan.');
    if (!EMAIL_RE.test(email)) return showError(errEl, 'Emel tidak sah.');
    if (password && password.length < 10) return showError(errEl, 'Kata laluan mestilah sekurang-kurangnya 10 aksara, atau kosongkan untuk dijana.');

    submitBtn.disabled = true;
    submitBtn.textContent = 'Mencipta...';
    try {
      const res = await callStaffApi('CREATE', {
        fullName,
        email,
        ...splitRoleKey(roleSel.value),
        branchId: branchSel.value,
        ...(password ? { password } : {})
      });
      openAddForm(false);
      showSecret(fullName, res.temporaryPassword, res.message);
      await loadStaff();
    } catch (err) {
      showError(errEl, err.message);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Cipta akaun PIC';
    }
  });

  document.getElementById('btnPicCopySecret')?.addEventListener('click', async () => {
    const code = document.getElementById('picSecretCode')?.textContent || '';
    try {
      await navigator.clipboard.writeText(code);
      ctx.showToast('Kata laluan disalin.');
    } catch (e) {
      ctx.showToast('Salin tidak dibenarkan oleh pelayar. Pilih teks dan salin secara manual.');
    }
  });
  document.getElementById('btnPicHideSecret')?.addEventListener('click', () => showSecret(null));
}

function showSecret(name, password, message) {
  const box = document.getElementById('picSecretBox');
  const code = document.getElementById('picSecretCode');
  if (!box || !code) return;
  if (!name || !password) {
    box.hidden = true;
    code.textContent = '';
    if (name) ctx.showToast(message || 'Akaun PIC disimpan.');
    return;
  }
  document.getElementById('picSecretTitle').textContent = `Akaun ${name} dicipta`;
  code.textContent = password;
  box.hidden = false;
}

/** Called each time Tetapan > Pengguna & Peranan opens. */
export function showStaffAdminPanel() {
  if (!ctx) return;
  const addBtn = document.getElementById('btnPicAdd');
  if (!isAdmin()) {
    if (addBtn) addBtn.hidden = true;
    document.getElementById('picAddForm')?.setAttribute('hidden', '');
    staff = [];
    renderList();
    setStatus('<p class="pic-muted">Hanya Pentadbir HQ boleh melihat, menambah atau mengubah PIC portal. Hubungi Pentadbir HQ jika perlu menambah pegawai.</p>');
    return;
  }
  if (addBtn) addBtn.hidden = false;
  loadStaff();
}

/**
 * @param {{ getUser: () => ({roleKey?:string, email?:string}|null), showToast: (msg:string) => void }} options
 */
export function initStaffAdminModule(options) {
  ctx = options;
  if (bound) return;
  bound = true;
  bindAddForm();
}
