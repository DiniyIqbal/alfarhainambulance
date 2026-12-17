// HQ booking drawer: where the assigned ambulance is right now, from the
// driver phone's GPS (table ambulance_live_locations). Realtime updates with
// a 20 s poll as backup; the age line re-renders every 10 s.

import {
  fetchLiveLocation,
  subscribeToLiveLocation
} from '../services/liveLocationService.js';

const LIVE_MS = 60 * 1000;
const STALE_MS = 3 * 60 * 1000;

let current = null; // { plate, invoice, slot, row, status, error, unsubscribe, poll, tick }

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function ago(iso) {
  const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `${sec} saat lalu`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} minit lalu`;
  return `${Math.round(min / 60)} jam lalu`;
}

function badge(text, bg, fg) {
  return `<span style="background:${bg};color:${fg};font-weight:800;font-size:0.68rem;padding:2px 8px;border-radius:999px;white-space:nowrap;">${esc(text)}</span>`;
}

function render() {
  if (!current?.slot || !current.slot.isConnected) return;
  const { row, status, error, invoice } = current;

  let badgeHtml = '';
  let body = '';

  if (status === 'loading') {
    body = '<p style="margin:0;color:#475569;">Memuatkan lokasi terkini...</p>';
  } else if (status === 'offline') {
    body = '<p style="margin:0;color:#475569;">Lokasi langsung hanya tersedia apabila portal disambung ke pangkalan data.</p>';
  } else if (status === 'error') {
    body = `<p style="margin:0;color:#991B1B;">Lokasi tidak dapat dimuatkan (${esc(error)}). Pastikan <b>supabase_driver_live_location.sql</b> telah dijalankan.</p>`;
  } else if (!row) {
    badgeHtml = badge('Tiada', '#F1F5F9', '#475569');
    body = '<p style="margin:0;color:#475569;">Pemandu belum berkongsi lokasi. Lokasi dihantar sebaik pemandu menekan <b>Mula perjalanan</b> dalam apl pemandu.</p>';
  } else {
    const age = Date.now() - new Date(row.updated_at).getTime();
    if (age <= LIVE_MS) badgeHtml = badge('Langsung', '#DCFCE7', '#166534');
    else if (age <= STALE_MS) badgeHtml = badge('Lewat', '#FEF3C7', '#92400E');
    else badgeHtml = badge('Terputus', '#FEE2E2', '#991B1B');

    const lat = Number(row.lat);
    const lng = Number(row.lng);
    const details = [`Dikemas kini ${ago(row.updated_at)}`];
    if (row.accuracy_m != null) details.push(`ketepatan ±${Math.round(row.accuracy_m)} m`);
    if (row.speed_kmh != null && row.speed_kmh >= 1) details.push(`${Math.round(row.speed_kmh)} km/j`);
    const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

    body = `
      <p style="margin:0;color:#0F172A;font-weight:700;">${esc(details.join(' · '))}</p>
      <p style="margin:2px 0 0;color:#475569;font-variant-numeric:tabular-nums;">${lat.toFixed(5)}, ${lng.toFixed(5)}</p>
      ${age > STALE_MS ? '<p style="margin:6px 0 0;color:#991B1B;">Tiada kemas kini lebih 3 minit. Telefon pemandu mungkin terkunci, apl ditutup atau tiada liputan.</p>' : ''}
      ${row.invoice_number && row.invoice_number !== invoice ? `<p style="margin:6px 0 0;color:#92400E;">Ambulans ini sedang berkongsi lokasi untuk tugasan ${esc(row.invoice_number)}.</p>` : ''}
      <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:6px;margin-top:8px;min-height:36px;padding:6px 12px;border:1px solid #CBD5E1;border-radius:8px;background:#fff;color:#0F172A;font-weight:800;text-decoration:none;">
        <span aria-hidden="true">🗺️</span> <span>Buka lokasi di Google Maps</span>
      </a>`;
  }

  current.slot.innerHTML = `
    <div style="margin-top:12px;padding:10px 12px;border:1px solid #E2E8F0;border-radius:10px;background:#F8FAFC;font-size:0.76rem;line-height:1.45;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
        <strong style="color:#0F172A;font-size:0.8rem;"><span aria-hidden="true">📡</span> Lokasi ambulans (GPS pemandu)</strong>
        ${badgeHtml}
      </div>
      ${body}
    </div>`;
}

async function load() {
  if (!current) return;
  const plate = current.plate;
  const res = await fetchLiveLocation(plate);
  if (!current || current.plate !== plate) return;
  if (res.offline) current.status = 'offline';
  else if (!res.success) {
    current.status = 'error';
    current.error = res.error || 'ralat tidak diketahui';
  } else {
    current.status = 'ready';
    current.row = res.data;
  }
  render();
}

export function mountLiveLocationPanel(slot, plate, invoice) {
  if (!slot || !plate) {
    unmountLiveLocationPanel();
    return;
  }
  // The drawer re-renders on every booking change: keep the subscription and
  // just paint into the new slot.
  if (current && current.plate === plate) {
    current.slot = slot;
    current.invoice = invoice;
    render();
    return;
  }

  unmountLiveLocationPanel();
  current = { plate, invoice, slot, row: null, status: 'loading', error: '' };
  render();
  load();
  current.unsubscribe = subscribeToLiveLocation(plate, (row) => {
    if (!current || current.plate !== plate) return;
    current.row = row;
    current.status = 'ready';
    render();
  });
  current.poll = setInterval(load, 20000);
  current.tick = setInterval(render, 10000);
}

export function unmountLiveLocationPanel() {
  if (!current) return;
  current.unsubscribe?.();
  clearInterval(current.poll);
  clearInterval(current.tick);
  current = null;
}
