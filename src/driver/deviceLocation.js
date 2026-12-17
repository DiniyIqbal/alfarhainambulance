// Driver phone GPS: permission check, one-off fix for the trip start, a
// continuous watch during the trip, throttled sending to HQ, and a screen
// wake lock (a browser stops GPS updates once the screen locks).

const FRESH_FIX_MS = 30000;
export const WEAK_ACCURACY_M = 100;

export function distanceMeters(a, b) {
  if (!a || !b) return Infinity;
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function toFix(pos) {
  const c = pos.coords;
  return {
    lat: c.latitude,
    lng: c.longitude,
    accuracy: Number.isFinite(c.accuracy) ? c.accuracy : null,
    heading: Number.isFinite(c.heading) ? c.heading : null,
    speedMps: Number.isFinite(c.speed) ? c.speed : null,
    at: pos.timestamp || Date.now()
  };
}

function errorCode(err) {
  if (!err) return 'unavailable';
  if (err.code === 1) return 'denied';
  if (err.code === 3) return 'timeout';
  return 'unavailable';
}

/**
 * @param {object} opts
 * @param {(meta:object, fix:object) => Promise<{success:boolean, offline?:boolean}>} opts.onPublish
 * @param {(meta:object) => Promise<any>} [opts.onClear]
 */
export function createDeviceLocationTracker({ onPublish, onClear, publishEveryMs = 15000, publishOnMoveM = 75 } = {}) {
  const geo = typeof navigator !== 'undefined' ? navigator.geolocation : null;
  const support = !geo ? 'unsupported' : (window.isSecureContext === false ? 'insecure' : 'ok');

  const state = {
    support,
    permission: 'unknown', // unknown | prompt | granted | denied
    locating: false,
    watching: false,
    fix: null,
    error: null, // denied | unavailable | timeout | null
    sharing: false,
    share: { status: 'idle', lastSentAt: 0, lastError: '' }, // idle | sending | ok | error | offline
    wakeLock: 'off' // off | held | unsupported
  };

  const listeners = new Set();
  let watchId = null;
  let meta = null;
  let lastPublished = null;
  let inFlight = false;
  let resendTimer = null;
  let moveTimer = null;
  let wakeLockSentinel = null;

  const emit = () => listeners.forEach((fn) => { try { fn(state); } catch (e) { console.warn(e); } });

  async function refreshPermission() {
    if (support !== 'ok') return state.permission;
    try {
      if (navigator.permissions?.query) {
        const status = await navigator.permissions.query({ name: 'geolocation' });
        state.permission = status.state;
        if (!status._afamsBound) {
          status._afamsBound = true;
          status.addEventListener?.('change', () => {
            state.permission = status.state;
            if (status.state !== 'denied' && state.error === 'denied') state.error = null;
            emit();
          });
        }
      }
    } catch (e) { /* Safari before 16 has no geolocation permission query */ }
    emit();
    return state.permission;
  }

  function acceptFix(fix) {
    state.fix = fix;
    state.error = null;
    state.permission = 'granted';
    maybePublish(false);
    emit();
  }

  function getFix({ timeoutMs = 15000 } = {}) {
    if (support !== 'ok') return Promise.reject(new Error(support));
    if (state.fix && Date.now() - state.fix.at < FRESH_FIX_MS && !state.error) {
      return Promise.resolve(state.fix);
    }
    state.locating = true;
    emit();
    return new Promise((resolve, reject) => {
      geo.getCurrentPosition(
        (pos) => {
          state.locating = false;
          const fix = toFix(pos);
          acceptFix(fix);
          resolve(fix);
        },
        (err) => {
          state.locating = false;
          state.error = errorCode(err);
          if (state.error === 'denied') state.permission = 'denied';
          emit();
          reject(new Error(state.error));
        },
        { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 10000 }
      );
    });
  }

  function startWatch() {
    if (support !== 'ok' || watchId != null) return;
    state.watching = true;
    watchId = geo.watchPosition(
      (pos) => acceptFix(toFix(pos)),
      (err) => {
        state.error = errorCode(err);
        if (state.error === 'denied') {
          state.permission = 'denied';
          stopWatch();
        }
        emit();
      },
      { enableHighAccuracy: true, timeout: 30000, maximumAge: 5000 }
    );
    emit();
  }

  function stopWatch() {
    if (watchId == null && !state.watching) return;
    if (watchId != null && geo) geo.clearWatch(watchId);
    watchId = null;
    state.watching = false;
    emit();
  }

  async function publish(force) {
    if (!state.sharing || !meta || !state.fix || inFlight || typeof onPublish !== 'function') return;
    const now = Date.now();
    const since = now - state.share.lastSentAt;
    if (!force) {
      const moved = distanceMeters(lastPublished, state.fix);
      const farEnough = moved >= publishOnMoveM;
      const due = since >= publishEveryMs || (farEnough && since >= 5000);
      if (!due) {
        // A real move inside the 5 s gap goes out when the gap ends, not at the next 15 s tick.
        if (farEnough && !moveTimer) {
          moveTimer = setTimeout(() => { moveTimer = null; publish(false); }, 5000 - since);
        }
        return;
      }
    }
    clearTimeout(moveTimer);
    moveTimer = null;
    inFlight = true;
    state.share.status = 'sending';
    emit();
    const fix = state.fix;
    let res;
    try {
      res = await onPublish({ ...meta }, fix);
    } catch (err) {
      res = { success: false, error: err.message };
    }
    inFlight = false;
    if (!state.sharing) return;
    if (res?.success) {
      lastPublished = fix;
      state.share = { status: 'ok', lastSentAt: Date.now(), lastError: '' };
    } else {
      state.share = { ...state.share, status: res?.offline ? 'offline' : 'error', lastError: res?.error || '' };
    }
    emit();
  }

  function maybePublish(force) { publish(force); }

  async function acquireWakeLock() {
    if (!('wakeLock' in navigator)) {
      state.wakeLock = 'unsupported';
      emit();
      return;
    }
    if (wakeLockSentinel || document.visibilityState !== 'visible') return;
    try {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      state.wakeLock = 'held';
      wakeLockSentinel.addEventListener('release', () => {
        wakeLockSentinel = null;
        state.wakeLock = 'off';
        emit();
      });
    } catch (e) {
      state.wakeLock = 'off';
    }
    emit();
  }

  async function releaseWakeLock() {
    const s = wakeLockSentinel;
    wakeLockSentinel = null;
    try { await s?.release(); } catch (e) { /* already released */ }
    state.wakeLock = state.wakeLock === 'unsupported' ? 'unsupported' : 'off';
  }

  function startSharing(nextMeta) {
    const changed = !meta || meta.plate !== nextMeta.plate || meta.invoice !== nextMeta.invoice || meta.tripStatus !== nextMeta.tripStatus;
    meta = { ...nextMeta };
    if (state.sharing) {
      if (changed) maybePublish(true);
      return;
    }
    state.sharing = true;
    state.share = { status: 'idle', lastSentAt: 0, lastError: '' };
    lastPublished = null;
    startWatch();
    acquireWakeLock();
    // watchPosition stays quiet while the phone is parked, so resend the last
    // fix on a timer: HQ then knows the phone is still reporting.
    clearInterval(resendTimer);
    resendTimer = setInterval(() => maybePublish(false), publishEveryMs);
    maybePublish(true);
    emit();
  }

  function stopSharing() {
    if (!state.sharing) return Promise.resolve();
    const lastMeta = meta;
    state.sharing = false;
    meta = null;
    clearInterval(resendTimer);
    resendTimer = null;
    clearTimeout(moveTimer);
    moveTimer = null;
    stopWatch();
    releaseWakeLock();
    state.share = { status: 'idle', lastSentAt: 0, lastError: '' };
    const cleared = lastMeta && typeof onClear === 'function'
      ? Promise.resolve(onClear(lastMeta)).catch(() => {})
      : Promise.resolve();
    emit();
    return cleared;
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !state.sharing) return;
    acquireWakeLock();
    if (watchId == null && state.permission !== 'denied') startWatch();
    maybePublish(true);
  });
  window.addEventListener('online', () => { if (state.sharing) maybePublish(true); });

  return {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      fn(state);
      return () => listeners.delete(fn);
    },
    refreshPermission,
    getFix,
    startWatch,
    stopWatch,
    startSharing,
    stopSharing,
    retryShare: () => maybePublish(true),
    hasFreshFix: () => Boolean(state.fix && Date.now() - state.fix.at < FRESH_FIX_MS && !state.error)
  };
}
