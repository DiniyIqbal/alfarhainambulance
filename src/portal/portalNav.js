// =========================================================================
// AFAMS HQ PORTAL - NAVIGATION (single source of truth)
//
// Every sidebar item, every section tab, every pending-count badge and every
// "go to this screen" call comes from PORTAL_NAV below. To add, rename or move
// a screen, edit this list only. Do not add nav buttons to portal.html.
//
// A "hub" is one sidebar item. A hub with more than one view shows those views
// as tabs in the top bar. Each view is an existing <section class="portal-view-
// section" id="..."> in portal.html, so the screens themselves are unchanged.
// =========================================================================

const ICONS = {
  home: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><polyline points="9 22 9 12 15 12 15 22"></polyline>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line>',
  map: '<polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"></polygon><line x1="8" y1="2" x2="8" y2="18"></line><line x1="16" y1="6" x2="16" y2="22"></line>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path>',
  userCheck: '<path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><polyline points="17 11 19 13 23 9"></polyline>',
  briefcase: '<rect x="2" y="7" width="20" height="14" rx="2" ry="2"></rect><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"></path>',
  chart: '<line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line>',
  box: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line>',
  gear: '<circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path>'
};

/**
 * `badge` names an element in #legacyNavBadges. The feature modules keep writing
 * their pending counts there; this file only reads them.
 */
export const PORTAL_NAV = [
  {
    id: 'papan-pemuka',
    label: 'Papan Pemuka',
    icon: ICONS.home,
    views: [{ id: 'dashboardView', label: 'Papan Pemuka' }]
  },
  {
    id: 'tempahan',
    label: 'Tempahan',
    icon: ICONS.calendar,
    views: [
      { id: 'pengurusanTempahanView', label: 'Senarai', badge: 'badgePendingBookings' },
      { id: 'dispatchView', label: 'Dispatch & Kiraan' }
    ]
  },
  {
    id: 'armada',
    label: 'Armada & Peta',
    icon: ICONS.map,
    views: [
      { id: 'petaFleetView', label: 'Peta langsung' },
      { id: 'cawanganView', label: 'Cawangan' }
    ]
  },
  {
    id: 'krew',
    label: 'Krew & Rakan',
    icon: ICONS.users,
    views: [
      { id: 'pemanduView', label: 'Pemandu', badge: 'badgePendingDrivers' },
      { id: 'rakanAmbulansView', label: 'Rakan ambulans', badge: 'badgePendingPartners' }
    ]
  },
  {
    id: 'pengguna',
    label: 'Pengguna',
    icon: ICONS.userCheck,
    views: [{ id: 'penggunaView', label: 'Pengguna' }]
  },
  {
    id: 'portal-rakan',
    label: 'Portal Rakan (B2B)',
    icon: ICONS.briefcase,
    views: [{ id: 'partnerPortalView', label: 'Portal Rakan (B2B)' }]
  },
  {
    id: 'kewangan',
    label: 'Kewangan',
    icon: ICONS.chart,
    views: [
      { id: 'hasilInvoisView', label: 'Hasil & invois' },
      { id: 'bayaranTunaiView', label: 'Bayaran tunai & diskaun' }
    ]
  },
  {
    id: 'katalog',
    label: 'Katalog',
    icon: ICONS.box,
    views: [
      { id: 'perkhidmatanServisView', label: 'Pakej & servis' },
      { id: 'katalogArmadaView', label: 'Alatan & armada' }
    ]
  },
  {
    id: 'tetapan',
    label: 'Tetapan',
    icon: ICONS.gear,
    views: [{ id: 'tetapanView', label: 'Tetapan' }]
  }
];

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function findHubForView(viewId) {
  return PORTAL_NAV.find((hub) => hub.views.some((v) => v.id === viewId)) || null;
}

/** Any module can call this instead of clicking a sidebar button. */
export function navigatePortal(viewId) {
  document.dispatchEvent(new CustomEvent('portal:navigate', { detail: { view: viewId } }));
}

function hubBadgeIds(hub) {
  return hub.views.map((v) => v.badge).filter(Boolean);
}

function readCount(id) {
  const el = document.getElementById(id);
  if (!el || el.style.display === 'none') return 0;
  return parseInt(el.textContent, 10) || 0;
}

function pill(count) {
  return `<span class="nav-badge-pill" ${count > 0 ? '' : 'hidden'}>${count > 0 ? count : ''}</span>`;
}

export function renderPortalNav(container, onSelectHub) {
  container.innerHTML = PORTAL_NAV.map((hub) => `
    <button type="button" class="nav-item-btn" data-hub="${esc(hub.id)}">
      <span class="nav-item-icon"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${hub.icon}</svg></span>
      <span class="nav-item-label">${esc(hub.label)}</span>
      ${hubBadgeIds(hub).length ? pill(0) : ''}
    </button>`).join('');

  container.querySelectorAll('.nav-item-btn').forEach((btn) => {
    btn.addEventListener('click', () => onSelectHub(btn.dataset.hub));
  });
}

export function setActiveHub(container, hubId) {
  container.querySelectorAll('.nav-item-btn').forEach((btn) => {
    const on = btn.dataset.hub === hubId;
    btn.classList.toggle('active', on);
    if (on) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
}

/** Tabs for the views of the active hub. Hidden when the hub has a single view. */
export function renderSubnav(container, hub, activeViewId, onSelectView) {
  if (!hub || hub.views.length < 2) {
    container.innerHTML = '';
    container.hidden = true;
    return;
  }
  container.hidden = false;
  container.innerHTML = hub.views.map((v) => `
    <button type="button" class="topbar-subnav-btn" data-view="${esc(v.id)}"${v.id === activeViewId ? ' aria-current="page"' : ''}>
      <span>${esc(v.label)}</span>${v.badge ? pill(0) : ''}
    </button>`).join('');
  container.querySelectorAll('.topbar-subnav-btn').forEach((btn) => {
    btn.addEventListener('click', () => onSelectView(btn.dataset.view));
  });
}

/** Copies the pending counts the modules write into the visible pills. */
export function syncNavBadges(navContainer, subnavContainer) {
  navContainer.querySelectorAll('.nav-item-btn').forEach((btn) => {
    const hub = PORTAL_NAV.find((h) => h.id === btn.dataset.hub);
    const pillEl = btn.querySelector('.nav-badge-pill');
    if (!hub || !pillEl) return;
    const total = hubBadgeIds(hub).reduce((sum, id) => sum + readCount(id), 0);
    pillEl.textContent = total > 0 ? String(total) : '';
    pillEl.hidden = total === 0;
  });

  const activeHubBtn = navContainer.querySelector('.nav-item-btn.active');
  const hub = activeHubBtn ? PORTAL_NAV.find((h) => h.id === activeHubBtn.dataset.hub) : null;
  if (!hub) return;
  subnavContainer.querySelectorAll('.topbar-subnav-btn').forEach((btn) => {
    const view = hub.views.find((v) => v.id === btn.dataset.view);
    const pillEl = btn.querySelector('.nav-badge-pill');
    if (!view || !view.badge || !pillEl) return;
    const n = readCount(view.badge);
    pillEl.textContent = n > 0 ? String(n) : '';
    pillEl.hidden = n === 0;
  });
}
