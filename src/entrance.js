// =========================================================================
// ENTRANCE (patient app): ambulance intro -> emergency popup -> login screen.
// Shown once per browser session (until the popup is dismissed).
// Never runs on the staff portal.
// =========================================================================
import './entrance.css';

const PHONE_DISPLAY = '013-914 7606';
const PHONE_TEL = 'tel:0139147606';
const WA_URL = 'https://wa.me/60139147606?text=Salam%20HQ%20Al-Farhain,%20saya%20memerlukan%20bantuan%20ambulans.';
const LOGO_SRC = '/al-farhain-emblem.png';
const TAGLINE = 'Bantuan perubatan kecemasan 24 jam, pantas dan dipercayai.';
const DRIVE_MS = 3300; // how long the ambulance drives
const HOLD_MS = 700;   // pause before the intro fades out
const KEY = 'afe-dismissed';

// Ambulance, top-down, facing up, centred on (0,0)
const AMBULANCE =
  '<g transform="scale(1.3)">' +
    '<ellipse cx="2" cy="4" rx="19" ry="36" fill="#0f172a" opacity=".12"/>' +
    '<circle class="afi-glow-r" cx="-8" cy="-9" r="40" fill="url(#afi-gr)" opacity="0"/>' +
    '<circle class="afi-glow-b" cx="8" cy="-9" r="40" fill="url(#afi-gb)" opacity="0"/>' +
    '<rect x="-18" y="-24" width="5" height="13" rx="2" fill="#334155"/><rect x="13" y="-24" width="5" height="13" rx="2" fill="#334155"/>' +
    '<rect x="-18" y="13" width="5" height="13" rx="2" fill="#334155"/><rect x="13" y="13" width="5" height="13" rx="2" fill="#334155"/>' +
    '<rect x="-15" y="-31" width="30" height="62" rx="7" fill="#fff" stroke="#cbd5e1" stroke-width="1.2"/>' +
    '<path d="M -15 -22 Q -15 -31 -8 -31 L 8 -31 Q 15 -31 15 -22 L 15 -17 L -15 -17 Z" fill="#eef2f6"/>' +
    '<rect x="-11" y="-25" width="22" height="7" rx="2.5" fill="#475569"/>' +
    '<rect x="-15" y="-4" width="3" height="32" fill="#c61e2f"/><rect x="12" y="-4" width="3" height="32" fill="#c61e2f"/>' +
    '<rect x="-2.5" y="8" width="5" height="16" rx="1" fill="#c61e2f"/><rect x="-8" y="13.5" width="16" height="5" rx="1" fill="#c61e2f"/>' +
    '<rect class="afi-red" x="-11" y="-12" width="11" height="5" rx="2" fill="#e11d48"/>' +
    '<rect class="afi-blue" x="0" y="-12" width="11" height="5" rx="2" fill="#2563eb"/>' +
  '</g>';

// Straight, a diagonal bend, straight, then back up
const PATH_D = 'M 0 760 L 0 400 C 0 310 50 275 118 208 L 196 130 C 258 68 292 36 292 -40 L 292 -170';

let popup = null;
let lastFocus = null;
let introEl = null;
let raf = 0;
let introDone = null;
let endTimer = 0;

const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function dismissedThisSession() {
  try { return Boolean(sessionStorage.getItem(KEY)); } catch (_) { return false; }
}

/* ---------------- Popup ---------------- */
function onKey(e) { if (e.key === 'Escape') closePopup(true); }

function closePopup(remember) {
  if (!popup) return;
  const el = popup;
  popup = null;
  if (remember) { try { sessionStorage.setItem(KEY, '1'); } catch (_) {} }
  document.removeEventListener('keydown', onKey);
  el.classList.add('afe-out');
  setTimeout(() => {
    el.remove();
    document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }, 220);
}

function showPopup(force) {
  if (popup) return;
  if (!force && dismissedThisSession()) return;
  lastFocus = document.activeElement;
  popup = document.createElement('div');
  popup.className = 'afe-overlay';
  popup.innerHTML =
    '<div class="afe-card" role="dialog" aria-modal="true" aria-labelledby="afe-title" aria-describedby="afe-text">' +
      '<div class="afe-head">' +
        '<div class="afe-brand"><span class="lg"><img src="' + LOGO_SRC + '" alt=""></span>AL-FARHAIN</div>' +
        '<button type="button" class="afe-close" aria-label="Tutup. Ini bukan kecemasan">&times;</button>' +
      '</div>' +
      '<h2 class="afe-title" id="afe-title">EMERGENCY</h2>' +
      '<p class="afe-sub" id="afe-text">Ambulance service</p>' +
      '<div class="afe-live"><i></i>Available 24 hours</div>' +
      '<div class="afe-actions">' +
        '<a class="afe-btn wa" href="' + WA_URL + '" target="_blank" rel="noopener">' +
          '<span class="afe-badge"><svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<path d="M3 21l1.65-3.8a9 9 0 1 1 3.4 2.9L3 21"/>' +
          '<path d="M9 10a.5.5 0 0 0 1 0V9a.5.5 0 0 0-1 0v1a5 5 0 0 0 5 5h1a.5.5 0 0 0 0-1h-1a.5.5 0 0 0 0 1"/></svg></span>' +
          'Whatsapp</a>' +
        '<a class="afe-btn call" href="' + PHONE_TEL + '" aria-label="Emergency, hubungi ' + PHONE_DISPLAY + '">' +
          '<span class="afe-icon" aria-hidden="true">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M5 4h4l2 5l-2.5 1.5a11 11 0 0 0 5 5l1.5 -2.5l5 2v4a2 2 0 0 1 -2 2a16 16 0 0 1 -15 -15a2 2 0 0 1 2 -2"/></svg>' +
          '</span>Emergency</a>' +
      '</div>' +
    '</div>';
  document.body.appendChild(popup);
  document.body.style.overflow = 'hidden';
  popup.querySelector('.afe-close').addEventListener('click', () => closePopup(true));
  popup.addEventListener('click', (e) => { if (e.target === popup) closePopup(true); });
  popup.querySelectorAll('.afe-btn').forEach((btn) => {
    btn.addEventListener('pointerdown', (e) => {
      const r = btn.getBoundingClientRect();
      const d = Math.max(r.width, r.height) / 2;
      const s = document.createElement('span');
      s.className = 'afe-rip';
      s.style.cssText = 'width:' + d + 'px;height:' + d + 'px;left:' + (e.clientX - r.left - d / 2) + 'px;top:' + (e.clientY - r.top - d / 2) + 'px';
      btn.appendChild(s);
      setTimeout(() => s.remove(), 620);
    });
  });
  document.addEventListener('keydown', onKey);
  popup.querySelector('.afe-btn.call').focus({ preventScroll: true });
}

/* ---------------- Intro ---------------- */
function buildWorld() {
  let g = '';
  for (let i = -8; i <= 8; i++) { const x = i * 96; g += '<path d="M ' + x + ' -900 L ' + x + ' 1200"/>'; }
  for (let i = -9; i <= 12; i++) { const y = i * 96; g += '<path d="M -900 ' + y + ' L 1200 ' + y + '"/>'; }
  let blocks = '';
  let seed = 7;
  const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  for (let i = 0; i < 60; i++) {
    const bx = (Math.floor(rnd() * 16) - 8) * 96 + 14;
    const by = (Math.floor(rnd() * 20) - 9) * 96 + 14;
    blocks += '<rect class="afi-block" x="' + bx + '" y="' + by + '" width="68" height="68" rx="10"/>';
  }
  return blocks + '<g class="afi-grid">' + g + '</g>' +
    '<g class="afi-grid" opacity=".6" transform="rotate(34 150 150)">' + g + '</g>';
}

function finishIntro() {
  if (!introEl) return;
  cancelAnimationFrame(raf);
  clearTimeout(endTimer);
  const el = introEl;
  introEl = null;
  el.classList.add('afi-out');
  // let the login card ease up behind the fading intro
  const card = document.querySelector('#authScreenUserLogin .auth-card-sheet');
  if (card) { card.classList.remove('afi-rise'); void card.offsetWidth; card.classList.add('afi-rise'); }
  const cb = introDone;
  introDone = null;
  setTimeout(() => { if (cb) cb(); }, 220); // popup appears while the intro fades
  setTimeout(() => {
    el.remove();
    if (!popup) document.body.style.overflow = '';
  }, 700);
}

function playIntro(done) {
  if (introEl) return;
  if (dismissedThisSession()) { if (done) done(); return; }
  if (reduce) { if (done) done(); return; }
  introDone = done || null;
  introEl = document.createElement('div');
  introEl.className = 'afi-overlay';
  introEl.setAttribute('role', 'img');
  introEl.setAttribute('aria-label', 'Al-Farhain Ambulance');

  let chars = '';
  let n = 0;
  'Al-Farhain'.split('').forEach((ch) => {
    const acc = n >= 6 ? ' acc' : '';
    chars += '<span class="c' + acc + '" style="--i:' + n + '">' + (ch === '-' ? '&#8209;' : ch) + '</span>';
    n++;
  });

  introEl.innerHTML =
    '<div class="afi-map"><svg viewBox="-180 -320 360 640" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' +
      '<defs><radialGradient id="afi-gr"><stop offset="0" stop-color="#e11d48" stop-opacity=".55"/><stop offset="1" stop-color="#e11d48" stop-opacity="0"/></radialGradient>' +
      '<radialGradient id="afi-gb"><stop offset="0" stop-color="#2563eb" stop-opacity=".55"/><stop offset="1" stop-color="#2563eb" stop-opacity="0"/></radialGradient></defs>' +
      '<g id="afi-world" class="afi-world">' + buildWorld() +
        '<path class="afi-edge" d="' + PATH_D + '"/><path class="afi-road" d="' + PATH_D + '"/><path class="afi-line" d="' + PATH_D + '"/>' +
        '<g class="afi-pin" transform="translate(292 -190)"><circle r="14" fill="#1fa39a" opacity=".18"/><circle r="8" fill="#1fa39a"/>' +
          '<rect x="-1.6" y="-4.5" width="3.2" height="9" fill="#fff"/><rect x="-4.5" y="-1.6" width="9" height="3.2" fill="#fff"/></g>' +
      '</g>' +
      '<g id="afi-amb" transform="translate(0 -70)">' + AMBULANCE + '</g>' +
    '</svg></div>' +
    '<div class="afi-brand">' +
      '<div class="afi-logo"><img src="' + LOGO_SRC + '" alt=""></div>' +
      '<h1 class="afi-word" aria-label="Al-Farhain">' + chars + '</h1>' +
      '<p class="afi-sub">AMBULANCE</p>' +
      '<p class="afi-tag">' + TAGLINE + '</p>' +
    '</div>' +
    '<button type="button" class="afi-skip">Langkau</button>';
  document.body.appendChild(introEl);
  document.body.style.overflow = 'hidden';
  introEl.querySelector('.afi-skip').addEventListener('click', finishIntro);

  const pathEl = introEl.querySelector('.afi-road');
  const world = introEl.querySelector('#afi-world');
  const total = pathEl.getTotalLength();
  const start = performance.now();
  let last = start;
  let camAng = null;

  function frame(now) {
    if (!introEl) return;
    const dt = Math.min(50, now - last);
    last = now;
    const t = Math.min(1, (now - start) / DRIVE_MS);
    const e = 1 - Math.pow(1 - t, 2.4); // fast at first, easing to a stop
    const L = e * total;
    const p = pathEl.getPointAtLength(L);
    const a0 = pathEl.getPointAtLength(Math.max(0, L - 24));
    const a1 = pathEl.getPointAtLength(Math.min(total, L + 40));
    const target = Math.atan2(a1.y - a0.y, a1.x - a0.x) * 180 / Math.PI;
    if (camAng === null) camAng = target;
    const diff = ((target - camAng + 540) % 360) - 180; // shortest turn
    camAng += diff * (1 - Math.exp(-dt / 140));         // camera rotates smoothly
    world.setAttribute('transform',
      'translate(0 -70) rotate(' + (-90 - camAng).toFixed(2) + ') translate(' + (-p.x).toFixed(2) + ' ' + (-p.y).toFixed(2) + ')');
    if (t < 1) raf = requestAnimationFrame(frame);
    else endTimer = setTimeout(finishIntro, HOLD_MS);
  }
  raf = requestAnimationFrame(frame);
}

/* ---------------- Start ---------------- */
if (!location.pathname.startsWith('/portal')) {
  // Font used by the popup (falls back to the system font when offline)
  if (!document.getElementById('afe-font')) {
    const lk = document.createElement('link');
    lk.id = 'afe-font';
    lk.rel = 'stylesheet';
    lk.href = 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@600;700;800&display=swap';
    document.head.appendChild(lk);
  }
  window.showEmergencyPopup = showPopup;
  window.playEmergencyIntro = () => playIntro(() => showPopup(false));
  // Someone arriving from a password reset link goes straight to the form.
  // supabaseClient.js sets the flag; main.js, which imports it, loads first.
  let choosingPassword = false;
  try { choosingPassword = Boolean(sessionStorage.getItem('amc_password_recovery')); } catch (_) {}
  // Drivers' entry (/pemandu) goes straight to the login: the intro and the
  // patient emergency popup only slow a driver down.
  const driverEntry = /^\/pemandu\/?$/.test(location.pathname);
  if (!choosingPassword && !driverEntry) window.playEmergencyIntro();
}
