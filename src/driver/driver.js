// =====================================================================
// AL-FARHAIN AMC AMBULANCE - DRIVER MISSION STATE MACHINE & ENGINE
// Matching UI/UX Screens 02 through 08
// =====================================================================

import {
  getCurrentAuthUser,
  resolveUserRole,
  signOutUser,
  getSupabaseClient,
  updateBookingStatusInSupabase,
  appendDriverAuditNote,
  fetchActiveMissionForDriver,
  subscribeToUnifiedSync,
  createLiveSyncHeartbeat,
  declareDriverCash,
  fetchDriverCashDeclaration,
  DEMO_MODE
} from '../services/supabaseClient.js';
import { createInAppNotification } from '../services/bookingManagementService.js';
import { playSuccessChime, playClickSound, playEmergencyAlertSiren as playAlertSound } from '../utils/soundFx.js';
import { createGoogleAmcMap } from '../services/googleMapsService.js';
import {
  getPartnerState,
  updatePartnerTripProgress
} from '../services/partnerAmbulanceService.js';
import { createDeviceLocationTracker, WEAK_ACCURACY_M } from './deviceLocation.js';
import { publishLiveLocation, clearLiveLocation, parseCoords } from '../services/liveLocationService.js';
import { haversineKm, estimateDurationMin, fetchRoadRoute } from '../services/routingService.js';
import { loadGoogleMaps } from '../services/googleMapsService.js';

// Map centre when neither the phone nor the booking gives a position.
const HQ_COORDS = [5.8234, 102.2471];

// Steps during which the phone's position is sent to HQ, with the trip_status
// stored next to each fix.
const LIVE_TRIP_STEPS = {
  4: 'en_route_pickup',
  5: 'arrived_pickup',
  6: 'en_route_destination',
  7: 'arrived_destination'
};

const locationTracker = createDeviceLocationTracker({
  onPublish: (meta, fix) => publishLiveLocation(meta, fix),
  onClear: (meta) => clearLiveLocation(meta.plate)
});

// Application State
const state = {
  currentStep: 2, // 2: Tugasan Baharu, 3: Pra-perjalanan, 4: Ke Pengambilan, 5: Di Lokasi, 6: Ke Hospital, 7: Serahan, 8: Rekod
  activeTab: 'utama', // 'utama' | 'tugasan' | 'rekod' | 'profil'
  isPartnerDriver: false,
  partnerCompanyId: 'pcomp_medicare_kb',
  partnerCompanyName: 'MediCare Ambulance Services Sdn. Bhd.',
  partnerOfferId: null,
  partnerCashAuthorized: true,
  activeMission: {
    code: 'TIADA TUGASAN',
    patientName: 'Tiada pesakit buat masa ini',
    mobility: '-',
    pickupLocation: 'Menunggu agihan tugasan daripada HQ',
    destLocation: '-',
    ambulancePlate: 'VPQ 7606',
    branch: 'Kok Lanas HQ',
    driverName: 'Abe Di / Syalihan',
    crewName: 'Krew Bertugas',
    recordedDistance: 0,
    // When and where each stage happened: { start, pickup, dest, done }, each { at, lat, lng, place }.
    tripLog: {},
    paymentMethod: null,
    paymentStatus: null,
    amountDue: null,
    paidAmount: null,
    cashDeclared: null, // { outcome, amountRm } once sent to HQ
    status: 'Sedia menerima tugasan'
  },
  checklist: {
    vehicle: false,
    stretcher: false,
    equipment: false,
    crew: false
  },
  readinessChecklist: {
    cleaning: false,
    equipment: false,
    crew: false
  },
  mapInstances: {
    mapCanvas04: null,
    mapCanvas06: null
  },
  // Road route for the leg on screen, used to turn the GPS fix into ETA/distance.
  legRoute: null, // { key, startStraightKm, roadKm, roadMin, isRealRoad, geometry, at }
  mapHasDriverFix: false
};

document.addEventListener('DOMContentLoaded', async () => {
  if (!(await enforceDriverRole())) return;
  initNavigationTabs();
  initStepActions();
  initChecklists();
  initCashForm();
  initModals();
  initFieldActions();
  initDeviceLocationUi();
  initNetworkStatus();
  updateMissionUI();
  renderActiveView();
  await initDriverRealtimeSync();
});

// =====================================================================
// 1. AUTH & ROLE GATEKEEPER (INTERNAL & PARTNER DRIVER)
// =====================================================================
function applyDriverModeUI(isPartner, user = null) {
  state.isPartnerDriver = Boolean(isPartner);

  const meta = user?.user_metadata || {};
  const access = user?.app_access || {};
  const actualEmail = user?.email || (isPartner ? 'pemandu.medicare@gmail.com' : 'pemandu.demo@gmail.com');
  const actualName = meta.full_name || meta.name || access.full_name || (isPartner ? 'Mohd Hafizuddin bin Razak' : 'Abe Di / Syalihan');
  const actualPlate = meta.ambulance_plate || access.ambulance_plate || (isPartner ? 'DDU 8892' : 'VPQ 7606');
  const rawBranch = meta.branch || access.branch_id || 'kok_lanas';
  const branchLabel = rawBranch === 'raub' ? 'Cawangan Raub' : (rawBranch === 'jeli' ? 'Cawangan Jeli' : (rawBranch === 'machang' ? 'Cawangan Machang' : 'Kok Lanas HQ'));

  const driverEmailEl = document.getElementById('driverEmailBadge');
  const driverNameEl = document.getElementById('driverProfileName');
  const roleLabelEl = document.getElementById('driverRoleLabel');
  const plateEl = document.getElementById('driverAssignedPlateText');
  const vehicleTypeEl = document.getElementById('driverAssignedVehicleType');
  const hubTextEl = document.getElementById('driverAssignedHubText');
  const companyTagEl = document.getElementById('driverAssignedCompanyTag');
  const partnerBanner = document.getElementById('partnerDriverCompanyBanner');
  const cashCard = document.getElementById('partnerCashCollectionCard');
  const cashInput = document.getElementById('partnerCashCollectedInput');
  const btnToggleMode = document.getElementById('btnTogglePartnerDriverMode');

  if (state.isPartnerDriver) {
    const pState = getPartnerState();
    const assignedOffer = (pState.trip_offers || []).find(o => o.partner_company_id === 'pcomp_medicare_kb') || pState.trip_offers?.[0] || null;
    state.partnerOfferId = assignedOffer?.id || null;
    state.partnerCashAuthorized = assignedOffer ? (assignedOffer.collection_channel === 'cash_collected_partner' || true) : true;

    state.activeMission = {
      ...state.activeMission,
      code: assignedOffer?.invoice_number || 'TIADA TUGASAN',
      patientName: assignedOffer?.patient_name || 'Tiada pesakit buat masa ini',
      mobility: assignedOffer ? 'Katil + Oksigen' : '-',
      pickupLocation: assignedOffer?.pickup_full_address || 'Menunggu tawaran tugasan daripada HQ',
      destLocation: assignedOffer?.dropoff_full_address || '-',
      ambulancePlate: assignedOffer?.assigned_plate || 'DDU 8892',
      branch: 'MediCare Ambulance (Kota Bharu)',
      driverName: 'Mohd Hafizuddin bin Razak',
      crewName: 'Krew Rakan MediCare'
    };

    if (driverEmailEl) driverEmailEl.textContent = actualEmail;
    if (driverNameEl) driverNameEl.textContent = actualName;
    if (roleLabelEl) roleLabelEl.textContent = 'Pemandu Rakan Ambulans Diluluskan HQ';
    if (plateEl) plateEl.textContent = state.activeMission.ambulancePlate || actualPlate;
    if (vehicleTypeEl) vehicleTypeEl.textContent = 'Ambulans Kelas B (ALS)';
    if (hubTextEl) hubTextEl.textContent = 'MediCare Ambulance Services Sdn. Bhd.';
    if (companyTagEl) companyTagEl.textContent = 'Rakan Ambulans Rasmi AFAMS';
    if (partnerBanner) partnerBanner.style.display = 'block';
    if (cashCard) cashCard.style.display = state.partnerCashAuthorized ? 'block' : 'none';
    if (cashInput && assignedOffer?.agreed_price_cents) {
      cashInput.value = (assignedOffer.agreed_price_cents / 100).toFixed(2);
    } else if (cashInput) {
      cashInput.value = '0.00';
    }
    if (btnToggleMode) btnToggleMode.textContent = 'Tukar ke Pemandu Dalaman ›';
  } else {
    state.activeMission = {
      ...state.activeMission,
      code: 'TIADA TUGASAN',
      patientName: 'Tiada pesakit buat masa ini',
      mobility: '-',
      pickupLocation: 'Menunggu agihan tugasan daripada HQ',
      destLocation: '-',
      ambulancePlate: actualPlate,
      branch: branchLabel,
      driverName: actualName,
      status: 'Sedia menerima tugasan'
    };

    if (driverEmailEl) driverEmailEl.textContent = actualEmail;
    if (driverNameEl) driverNameEl.textContent = actualName;
    if (roleLabelEl) roleLabelEl.textContent = 'Pemandu EMT Bertugas (Armada Dalaman)';
    if (plateEl) plateEl.textContent = actualPlate;
    if (vehicleTypeEl) vehicleTypeEl.textContent = 'Toyota Hiace High-Roof';
    if (hubTextEl) hubTextEl.textContent = branchLabel;
    if (companyTagEl) companyTagEl.textContent = 'Poliklinik Al-Farhain';
    if (partnerBanner) partnerBanner.style.display = 'none';
    if (cashCard) cashCard.style.display = 'none';
    if (btnToggleMode) btnToggleMode.textContent = 'Tukar ke Pemandu Rakan ›';
  }

  updateMissionUI();
}

async function enforceDriverRole() {
  const user = await getCurrentAuthUser();
  const role = user ? resolveUserRole(user.email, user.user_metadata, user.app_access) : null;

  // Production: only server-verified drivers (or HQ staff previewing) may stay.
  if (!DEMO_MODE && !['driver', 'partner_driver', 'hq'].includes(role)) {
    window.location.replace('/pemandu');
    return false;
  }

  // Partner drivers work through the HQ portal's server-backed partner view;
  // this screen's partner mode only runs on local demo data.
  if (!DEMO_MODE && role === 'partner_driver') {
    window.location.replace('/portal.html');
    return false;
  }

  if (user) {
    const isPartner = role === 'partner_driver' || (DEMO_MODE && (user.email || '').toLowerCase().includes('medicare'));
    applyDriverModeUI(isPartner, user);
  } else {
    applyDriverModeUI(false, null);
  }
  return true;
}

// =====================================================================
// 2. BOTTOM NAVIGATION TABS
// =====================================================================
function initNavigationTabs() {
  const dockItems = document.querySelectorAll('.driver-dock-item');
  dockItems.forEach((btn) => {
    btn.addEventListener('click', () => {
      playClickSound();
      const tab = btn.dataset.tab;
      dockItems.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.activeTab = tab;
      renderActiveView();
    });
  });

  // Back button in top header
  const backBtn = document.getElementById('driverHeaderBackBtn');
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      playClickSound();
      if (state.activeTab === 'tugasan' && state.currentStep > 2) {
        state.currentStep--;
        renderActiveView();
      } else {
        switchTab('utama');
      }
    });
  }
}

export function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll('.driver-dock-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  renderActiveView();
}

// =====================================================================
// 3. STEP ACTIONS & MISSION LIFECYCLE
// =====================================================================
async function syncDriverStepStatus(statusLabel, audit = null) {
  try {
    const res = await updateBookingStatusInSupabase(state.activeMission.code, statusLabel, audit ? { audit } : {});
    if (res && res.success === false) {
      showDriverToast('Status tidak sampai ke HQ. Memuat semula tugasan daripada pelayan...');
      await reloadMissionFromServer();
    }
  } catch (err) {
    console.warn('Driver status sync error:', err);
    showDriverToast('Sambungan terganggu. Status belum dihantar ke HQ.');
    await reloadMissionFromServer();
  }
}

// Re-read the mission from the database so a rejected write cannot leave the
// driver on a step that HQ and the patient never saw.
async function reloadMissionFromServer() {
  try {
    const fresh = await fetchActiveMissionForDriver(state.activeMission.ambulancePlate);
    if (fresh) applyBookingToDriverState(fresh, false);
    else clearMission();
  } catch (e) { /* keep the current view */ }
}

function clearMission() {
  state.activeMission = {
    ...state.activeMission,
    code: 'TIADA TUGASAN',
    status: 'Menunggu penerimaan',
    tripStatus: '',
    pickupCoords: null,
    destCoords: null
  };
  state.currentStep = 2;
  updateMissionUI();
  renderActiveView();
}

function initStepActions() {
  // Screen 02: Terima Tugasan -> Move to Screen 03
  const btnAcceptMission = document.getElementById('btnAcceptMission');
  if (btnAcceptMission) {
    btnAcceptMission.addEventListener('click', async () => {
      playSuccessChime();
      state.activeMission.status = 'Diterima';
      state.currentStep = 3;
      renderActiveView();
      await syncDriverStepStatus('Diterima');
    });
  }

  // Screen 02: Tolak Tugasan -> Open Modal
  const btnDeclineMission = document.getElementById('btnDeclineMission');
  if (btnDeclineMission) {
    btnDeclineMission.addEventListener('click', () => {
      playClickSound();
      openModal('modalDeclineReason');
    });
  }

  // Screen 03: Sahkan & Mula Perjalanan -> Move to Screen 04
  // (gated by the 4/4 checklist, then a GPS fix from this phone)
  const btnStartPickupTrip = document.getElementById('btnStartPickupTrip');
  if (btnStartPickupTrip) {
    btnStartPickupTrip.addEventListener('click', () => startPickupTripFlow());
  }

  document.getElementById('btnGpsRetry')?.addEventListener('click', () => {
    playClickSound();
    closeModal('modalGpsRequired');
    startPickupTripFlow();
  });
  document.getElementById('btnGpsStartWithout')?.addEventListener('click', () => {
    playClickSound();
    closeModal('modalGpsRequired');
    beginPickupTrip({ withoutGps: true, reason: pendingGpsFailure });
  });

  // Screen 04: Saya Sudah Tiba -> Move to Screen 05
  const btnArrivedPickup = document.getElementById('btnArrivedPickup');
  if (btnArrivedPickup) {
    btnArrivedPickup.addEventListener('click', async () => {
      playSuccessChime();
      const pos = freshFixForAudit();
      markTripPoint('pickup', pos);
      state.activeMission.status = 'Di Lokasi Pengambilan';
      state.currentStep = 5;
      renderActiveView();
      await syncDriverStepStatus('Di Lokasi Pengambilan', pos);
    });
  }

  // Screen 05: Mulakan Perjalanan ke Hospital -> Move to Screen 06
  const btnStartHospitalTrip = document.getElementById('btnStartHospitalTrip');
  if (btnStartHospitalTrip) {
    btnStartHospitalTrip.addEventListener('click', async () => {
      playSuccessChime();
      state.activeMission.status = 'Menuju Hospital';
      state.currentStep = 6;
      renderActiveView();
      await syncDriverStepStatus('Menuju Hospital');
    });
  }

  // Screen 06: Tiba di Hospital -> Move to Screen 07
  const btnArrivedHospital = document.getElementById('btnArrivedHospital');
  if (btnArrivedHospital) {
    btnArrivedHospital.addEventListener('click', async () => {
      playSuccessChime();
      const pos = freshFixForAudit();
      markTripPoint('dest', pos);
      state.activeMission.status = 'Tiba di Hospital';
      state.currentStep = 7;
      renderActiveView();
      await syncDriverStepStatus('Tiba di Hospital', pos);
    });
  }

  // Screen 07: Sahkan Tamat Tugasan -> Move to Screen 08.
  // A cash trip cannot close until the driver's cash record has reached HQ.
  const btnConfirmHandover = document.getElementById('btnConfirmHandover');
  let handoverInFlight = false;
  if (btnConfirmHandover) {
    btnConfirmHandover.addEventListener('click', async () => {
      if (handoverInFlight) return;
      const m = state.activeMission;
      const cash = readCashDeclaration();
      if (!cash.ok) {
        playAlertSound();
        showDriverToast(`⚠️ ${cash.error}`);
        cash.focusEl?.focus();
        return;
      }

      handoverInFlight = true;
      btnConfirmHandover.disabled = true;
      try {
        const receiverName = document.getElementById('handoverReceiverInput')?.value?.trim() || 'Unit Kecemasan Hospital';
        const notes = document.getElementById('handoverNotesInput')?.value?.trim() || 'Diserahkan dengan selamat';

        if (cash.entry && !isNoMission(m)) {
          const sent = await sendCashDeclaration(m.code, cash);
          if (!sent) return;
          m.cashDeclared = { outcome: cash.entry.outcome, amountRm: cash.entry.amount_rm, channel: cash.entry.channel || null };
        }

        playSuccessChime();
        const pos = freshFixForAudit();
        markTripPoint('done', pos);
        m.status = 'Selesai';
        state.currentStep = 8;

        if (state.isPartnerDriver && state.partnerOfferId) {
          const cashVal = state.partnerCashAuthorized
            ? Number(document.getElementById('partnerCashCollectedInput')?.value || 0)
            : 0;
          try {
            updatePartnerTripProgress(
              {
                role: 'partner_driver',
                email: 'pemandu.medicare@gmail.com',
                name: 'Mohd Hafizuddin bin Razak',
                partnerCompanyId: state.partnerCompanyId
              },
              {
                offerId: state.partnerOfferId,
                tripProgress: 'Selesai',
                handoverReceiverName: receiverName,
                completionNotes: notes,
                cashCollectedRm: cashVal
              }
            );
            showDriverToast('✓ Bukti penyiapan tugasan Rakan Ambulans dihantar ke HQ untuk pengesahan.');
          } catch (err) {
            console.warn('Partner trip progress notice:', err);
          }
        }

        updateMissionUI();
        switchTab('rekod');
        await syncDriverStepStatus('Selesai', { ...(pos || {}), receiver: receiverName, notes });
      } finally {
        handoverInFlight = false;
        btnConfirmHandover.disabled = false;
      }
    });
  }

  // Toggle Partner Driver vs Internal Driver Demo Mode
  const btnTogglePartnerDriverMode = document.getElementById('btnTogglePartnerDriverMode');
  if (btnTogglePartnerDriverMode) {
    btnTogglePartnerDriverMode.addEventListener('click', () => {
      playClickSound();
      applyDriverModeUI(!state.isPartnerDriver);
      showDriverToast(
        state.isPartnerDriver
          ? '🤝 Ditukar ke Mod Pemandu Rakan (MediCare Ambulance - DDU 8892)'
          : '🏥 Ditukar ke Mod Pemandu Dalaman Al-Farhain (VPQ 7606)'
      );
    });
  }

  // Screen 08: Tandakan Bersedia (requires 3/3 readiness checklist)
  const btnMarkReady = document.getElementById('btnMarkReady');
  if (btnMarkReady) {
    btnMarkReady.addEventListener('click', () => {
      const total08 = document.querySelectorAll('#screen08Checklist .driver-check-item').length;
      const checked08 = document.querySelectorAll('#screen08Checklist .driver-check-item.checked').length;
      if (total08 > 0 && checked08 < total08) {
        showDriverToast(`⚠️ Sila sahkan senarai kesiapsiagaan (${checked08}/${total08}) dahulu.`);
        return;
      }
      playSuccessChime();
      const statusPill = document.getElementById('vehicleReadinessPill');
      if (statusPill) {
        statusPill.textContent = '✓ Kenderaan Bersedia';
        statusPill.className = 'driver-pill driver-pill-green';
      }
      btnMarkReady.textContent = '✓ Ambulans Siap Sedia';
      btnMarkReady.style.backgroundColor = '#10B981';
      btnMarkReady.disabled = true;
    });
  }

  // Navigation App Launchers (Screens 04 & 06)
  document.querySelectorAll('.btn-launch-nav').forEach((btn) => {
    btn.addEventListener('click', () => {
      playClickSound();
      // Screens 06/07 head to the hospital; 04/05 head to the patient.
      const toHospital = Boolean(btn.closest('#screen06, #screen07'));
      launchExternalNav(toHospital ? 'dest' : 'pickup');
    });
  });

  // Call Caller / HQ Buttons (Official 24h Al-Farhain HQ hotline & active patient phone)
  document.querySelectorAll('.btn-call-hq').forEach((btn) => {
    btn.addEventListener('click', () => {
      playClickSound();
      window.location.href = 'tel:0139147606';
    });
  });

  document.querySelectorAll('.btn-call-caller').forEach((btn) => {
    btn.addEventListener('click', () => {
      playClickSound();
      const tel = (state.activeMission?.patientPhone || '0139147606').replace(/[^0-9+]/g, '');
      window.location.href = `tel:${tel || '0139147606'}`;
    });
  });

  // Report Issue / Delay Buttons
  document.querySelectorAll('.btn-report-issue').forEach((btn) => {
    btn.addEventListener('click', () => {
      playClickSound();
      openModal('modalReportIssue');
    });
  });

  // Profile actions: Switch to Patient App
  const btnSwitchPatient = document.getElementById('btnSwitchToPatientApp');
  if (btnSwitchPatient) {
    btnSwitchPatient.addEventListener('click', () => {
      playClickSound();
      window.location.href = '/index.html';
    });
  }

  // Profile Sign Out
  const btnSignOut = document.getElementById('btnDriverSignOut');
  if (btnSignOut) {
    btnSignOut.addEventListener('click', async () => {
      playClickSound();
      // Remove the live position before the session token goes away.
      await Promise.race([locationTracker.stopSharing(), new Promise((r) => setTimeout(r, 2500))]);
      await signOutUser();
      window.location.href = '/pemandu';
    });
  }

  // Dashboard (Screen 01) Quick Access & Action Bindings
  const btnViewMissionDetail = document.getElementById('btnViewMissionDetail');
  if (btnViewMissionDetail) {
    btnViewMissionDetail.addEventListener('click', () => {
      playClickSound();
      switchTab('tugasan');
    });
  }

  const btnVehicleDetails = document.getElementById('btnVehicleDetails');
  if (btnVehicleDetails) {
    btnVehicleDetails.addEventListener('click', () => {
      playClickSound();
      switchTab('profil');
    });
  }

  const btnSummaryToday = document.getElementById('btnSummaryToday');
  if (btnSummaryToday) {
    btnSummaryToday.addEventListener('click', () => {
      playClickSound();
      switchTab('rekod');
    });
  }

  const btnQARekod = document.getElementById('btnQARekod');
  if (btnQARekod) {
    btnQARekod.addEventListener('click', () => {
      playClickSound();
      switchTab('rekod');
    });
  }

  const btnQASayakan = document.getElementById('btnQASayakan');
  if (btnQASayakan) {
    btnQASayakan.addEventListener('click', () => {
      playClickSound();
      switchTab('tugasan');
    });
  }

  const btnQAJadual = document.getElementById('btnQAJadual');
  if (btnQAJadual) {
    btnQAJadual.addEventListener('click', () => {
      playClickSound();
      switchTab('rekod');
    });
  }
}

// =====================================================================
// REALTIME DATA SYNC & MISSION ENGINE
// =====================================================================
function syncStepWithStatus(status, tripStatus = '') {
  const norm = (status || '').toLowerCase().trim();
  const tNorm = (tripStatus || '').toLowerCase().trim();

  if (tNorm === 'completed' || norm.includes('selesai') || norm.includes('arrived') || norm.includes('completed')) {
    state.currentStep = 8;
  } else if (norm.includes('tiba di hospital') || norm.includes('serahan')) {
    state.currentStep = 7;
  } else if (tNorm === 'en_route_destination' || norm.includes('transit') || norm.includes('menuju hospital') || norm.includes('ke hospital')) {
    state.currentStep = 6;
  } else if (tNorm === 'arrived_pickup') {
    state.currentStep = 5;
  } else if (tNorm === 'en_route_pickup') {
    state.currentStep = 4;
  } else if (norm.includes('menuju') || norm.includes('en route')) {
    // "Menuju Lokasi" contains "lokasi" but means still travelling to pickup.
    state.currentStep = 4;
  } else if (norm.includes('lokasi') || norm.includes('scene') || norm.includes('tiba di pengambilan')) {
    state.currentStep = 5;
  } else if (norm.includes('diterima') || norm.includes('accepted')) {
    state.currentStep = 3;
  } else {
    state.currentStep = 2; // Tugasan Baharu (Incoming)
  }
}

function updateMissionUI() {
  const m = state.activeMission;
  if (!m) return;

  const isEmpty = !m.code || m.code === 'TIADA TUGASAN';
  const pickupCity = isEmpty ? '-' : (m.pickupLocation || '-').split(',')[0].trim();
  const destCity = isEmpty ? '-' : (m.destLocation || '-').split(',')[0].trim();

  // Update Mission Code on all matching elements
  document.querySelectorAll('.driver-mission-code, .driver-card-title, .driver-hero-task-tag span:last-child').forEach(el => {
    if (el.id === 'driverNextMissionCode') {
      el.textContent = isEmpty ? 'Tiada tugasan' : m.code;
      return;
    }
    if (el.id === 'rekodLatestCode') {
      return;
    }
    if (el.textContent.includes('AMC-') || el.classList.contains('driver-mission-code')) {
      el.textContent = isEmpty ? 'Tiada tugasan' : m.code;
    }
  });

  // Fill every data-m placeholder from the live mission.
  const stepLabels = { 2: 'Menunggu penerimaan', 3: 'Diterima', 4: 'Menuju pengambilan', 5: 'Di lokasi', 6: 'Menuju hospital', 7: 'Serahan', 8: 'Selesai' };
  const km = Number(m.recordedDistance) || 0;
  const bound = {
    code: isEmpty ? 'Tiada tugasan' : m.code,
    patient: isEmpty ? 'Tiada pesakit' : (m.patientName || 'Pesakit AMC'),
    route: `${pickupCity} → ${destCity}`,
    distanceLine: km > 0 ? `Jarak dianggarkan: ${km} km` : 'Jarak belum dikira',
    pickupShort: pickupCity,
    pickup: isEmpty ? '-' : (m.pickupLocation || '-'),
    destShort: destCity,
    dest: isEmpty ? '-' : (m.destLocation || '-')
  };
  document.querySelectorAll('[data-m]').forEach(el => {
    const v = bound[el.dataset.m];
    if (v != null) el.textContent = v;
  });
  const heroStatusEl = document.getElementById('driverHeroStatus');
  if (heroStatusEl) heroStatusEl.textContent = isEmpty ? 'Bersedia bertugas' : (state.currentStep <= 2 ? 'Tugasan baharu' : 'Dalam tugasan');

  const nextMetaEl = document.getElementById('driverNextMissionMeta');
  if (nextMetaEl) {
    nextMetaEl.textContent = isEmpty
      ? 'Menunggu agihan daripada HQ'
      : (m.patientName || 'Pesakit AMC');
  }

  const nextPriorityEl = document.getElementById('driverNextMissionPriority');
  if (nextPriorityEl) {
    nextPriorityEl.textContent = isEmpty ? 'Bersedia' : (stepLabels[state.currentStep] || 'Aktif');
  }

  const nextPickupEl = document.getElementById('driverNextPickupCity');
  if (nextPickupEl) nextPickupEl.textContent = pickupCity;

  const nextDestEl = document.getElementById('driverNextDestCity');
  if (nextDestEl) nextDestEl.textContent = destCity;

  const screen05DestEl = document.getElementById('screen05DestName');
  if (screen05DestEl) screen05DestEl.textContent = isEmpty ? '-' : (m.destLocation || '-');

  renderTripLog(m, isEmpty);
  renderCashCard(m, isEmpty);

  const completedCountEl = document.getElementById('driverSummaryCompletedCount');
  if (completedCountEl) {
    completedCountEl.textContent = state.currentStep >= 8 && !isEmpty ? '1' : '0';
  }

  const pendingCountEl = document.getElementById('driverSummaryPendingCount');
  if (pendingCountEl) {
    pendingCountEl.textContent = !isEmpty && state.currentStep < 8 ? '1' : '0';
  }

  const rekodCodeEl = document.getElementById('rekodLatestCode');
  const rekodMetaEl = document.getElementById('rekodLatestMeta');
  const rekodStatusEl = document.getElementById('rekodLatestStatus');
  const rekodDistEl = document.getElementById('rekodLatestDist');
  const rekodEndTimeEl = document.getElementById('rekodLatestEndTime');
  if (rekodCodeEl && !isEmpty && state.currentStep >= 8) {
    rekodCodeEl.textContent = m.code;
    if (rekodMetaEl) rekodMetaEl.textContent = `${m.patientName || 'Pesakit AMC'} - ${m.ambulancePlate || '-'}`;
    if (rekodStatusEl) rekodStatusEl.textContent = m.status || 'Selesai';
    if (rekodDistEl) rekodDistEl.textContent = `${m.recordedDistance || 0} km`;
    const log = m.tripLog || {};
    if (rekodEndTimeEl) rekodEndTimeEl.textContent = fmtClock(log.done?.at);
    [['rekodStop1Time', log.start], ['rekodStop2Time', log.pickup], ['rekodStop3Time', log.dest]].forEach(([id, point]) => {
      const el = document.getElementById(id);
      if (el) el.textContent = fmtClock(point?.at);
    });
  }

  // Update Route Cities & Labels
  document.querySelectorAll('.driver-preview-route-city').forEach((el, idx) => {
    if (idx === 0) el.textContent = pickupCity;
    if (idx === 1) el.textContent = destCity;
  });

  // Update Patient Details
  document.querySelectorAll('.driver-card, .driver-subcard').forEach(card => {
    const nameEl = card.querySelector('.driver-card-title, div[style*="font-weight:800"]');
    if (nameEl && nameEl.textContent.includes('Pesakit')) {
      nameEl.textContent = m.patientName || 'Pesakit AMC';
    }
  });
}

function isTerminalBooking(b) {
  const st = String(b.status || '').toLowerCase();
  const bk = String(b.booking_status || b.bookingStatus || '').toLowerCase();
  return ['cancelled', 'ditolak', 'dibatalkan', 'rejected'].includes(st) || ['cancelled', 'rejected'].includes(bk);
}

function applyBookingToDriverState(booking, autoSwitch = false) {
  if (isTerminalBooking(booking)) {
    const inv = booking.invoice_number || booking.invoiceNumber;
    if (!inv || inv === state.activeMission.code) clearMission();
    return;
  }
  const code = booking.invoice_number || booking.invoiceNumber || 'AMC-1043';
  // Status echoes from this app carry only part of the row; keep what we know.
  const prev = code === state.activeMission.code ? state.activeMission : {};
  state.activeMission = {
    ...state.activeMission,
    code,
    patientName: booking.patient_name || booking.patientName || 'Pesakit AMC',
    patientPhone: booking.patient_phone || booking.patientPhone || '013-914 7606',
    pickupLocation: booking.origin_name || booking.originName || 'Kota Bharu, Kelantan',
    destLocation: booking.destination_name || booking.destinationName || 'HRPZ II',
    ambulancePlate: booking.plate_number || booking.plateNumber || state.activeMission.ambulancePlate || 'VPQ 7606',
    driverName: booking.driver_name || booking.driverName || state.activeMission.driverName || 'Abe Di',
    recordedDistance: booking.distance_km || booking.distanceKm || 0,
    pickupCoords: parseCoords(booking.pickup_confirmed_coords)
      || parseCoords(booking.pickup_coordinates)
      || parseCoords(booking.route_snapshot?.pickupConfirmedCoords)
      || parseCoords(booking.route_snapshot?.pickupCoords)
      || prev.pickupCoords || null,
    destCoords: parseCoords(booking.destination_coordinates)
      || parseCoords(booking.route_snapshot?.destinationCoords)
      || prev.destCoords || null,
    status: booking.status || 'Menunggu penerimaan',
    tripStatus: booking.trip_status || booking.tripStatus || '',
    tripLog: mergeTripLog(prev.tripLog, tripLogFromAudit(booking.audit_trail)),
    paymentMethod: booking.payment_method ?? prev.paymentMethod ?? null,
    paymentStatus: booking.payment_status ?? prev.paymentStatus ?? null,
    amountDue: booking.amount_due ?? booking.total_fare ?? prev.amountDue ?? null,
    paidAmount: booking.paid_amount ?? prev.paidAmount ?? null,
    cashDeclared: prev.cashDeclared || null
  };

  syncStepWithStatus(state.activeMission.status, state.activeMission.tripStatus);
  // Only the Serahan screen needs it, so skip the lookup on earlier steps.
  if (!state.activeMission.cashDeclared && state.currentStep >= 7) refreshCashDeclaration(code);
  updateMissionUI();

  if (autoSwitch) {
    state.activeTab = 'tugasan';
    document.querySelectorAll('.driver-dock-item').forEach(b => {
      b.classList.toggle('active', b.dataset.tab === 'tugasan');
    });
  }
  renderActiveView();
}

function showDriverToast(msg) {
  let toast = document.getElementById('driverSyncToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'driverSyncToast';
    toast.style.cssText = 'position:fixed;top:calc(16px + env(safe-area-inset-top, 0px));left:50%;max-width:calc(100% - 32px);transform:translateX(-50%);background:#1E293B;color:#fff;padding:10px 18px;border-radius:24px;font-size:0.82rem;font-weight:700;z-index:9999;box-shadow:0 8px 24px rgba(0,0,0,0.3);display:flex;align-items:center;gap:8px;border:1px solid #334155;transition:opacity 0.3s ease;';
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.style.opacity = '1';
  setTimeout(() => {
    toast.style.opacity = '0';
  }, 4500);
}

let driverSyncHeartbeat = null;

function setDriverSyncBanner(mode, message) {
  const banner = document.getElementById('driverSyncStatusBanner');
  if (!banner) return;
  if (mode === 'idle') {
    banner.hidden = true;
    banner.textContent = '';
    banner.classList.remove('is-error', 'is-loading');
    return;
  }
  banner.hidden = false;
  banner.classList.toggle('is-error', mode === 'error');
  banner.classList.toggle('is-loading', mode === 'loading');
  if (mode === 'error') {
    banner.innerHTML = '';
    const textSpan = document.createElement('span');
    textSpan.textContent = message || 'Gagal menyegerakkan tugasan dari HQ.';
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'driver-sync-retry-btn';
    retryBtn.textContent = 'Cuba semula';
    retryBtn.addEventListener('click', () => {
      initDriverRealtimeSync();
    });
    banner.appendChild(textSpan);
    banner.appendChild(retryBtn);
  } else {
    banner.textContent = message || 'Menyegerakkan tugasan terkini daripada HQ...';
  }
}

async function initDriverRealtimeSync() {
  // 1. Initial fetch of active mission
  setDriverSyncBanner('loading', 'Menyegerakkan tugasan terkini daripada HQ...');
  try {
    const initial = await fetchActiveMissionForDriver(state.activeMission.ambulancePlate);
    if (initial) {
      applyBookingToDriverState(initial, false);
    }
    setDriverSyncBanner('idle');
  } catch (err) {
    console.warn('[Driver Sync] Initial mission fetch failed:', err);
    setDriverSyncBanner('error', 'Sambungan HQ terganggu buat sementara waktu.');
  }

  // 2. Subscribe to unified sync (Patient Portal <-> Admin Portal <-> Driver Portal)
  subscribeToUnifiedSync({
    onNewBooking: (newBooking) => {
      const assignedPlate = (newBooking.plate_number || newBooking.plateNumber || '').toUpperCase().trim();
      const myPlate = (state.activeMission.ambulancePlate || '').toUpperCase().trim();
      const isAssignedToMe = (newBooking.assignment_status === 'assigned' || Boolean(assignedPlate)) &&
        (!assignedPlate || !myPlate || assignedPlate === myPlate);
      if (isAssignedToMe) {
        console.info('[Driver Sync] Assigned new mission detected:', newBooking);
        playAlertSound();
        applyBookingToDriverState(newBooking, true);
        showDriverToast(`🚨 Tugasan Baharu: ${newBooking.invoice_number || newBooking.invoiceNumber}`);
      } else {
        showDriverToast(`🔔 Tempahan Baharu Masuk ke HQ: ${newBooking.invoice_number || newBooking.invoiceNumber}`);
      }
    },
    onUpdateBooking: (updatedBooking) => {
      const inv = updatedBooking.invoice_number || updatedBooking.invoiceNumber;
      const assignedPlate = (updatedBooking.plate_number || updatedBooking.plateNumber || '').toUpperCase().trim();
      const myPlate = (state.activeMission.ambulancePlate || '').toUpperCase().trim();
      const bStatus = (updatedBooking.booking_status || '').toLowerCase();
      const isCancelledOrRejected = bStatus === 'cancelled' || bStatus === 'rejected';
      const isAssignedToMe = (updatedBooking.assignment_status === 'assigned' || Boolean(assignedPlate)) &&
        (!assignedPlate || !myPlate || assignedPlate === myPlate);

      if (inv === state.activeMission.code) {
        if (isCancelledOrRejected) {
          applyBookingToDriverState(updatedBooking, false);
          showDriverToast(`⚠️ Tugasan ${inv} telah dibatalkan oleh HQ.`);
          return;
        }
        applyBookingToDriverState(updatedBooking, false);
        showDriverToast(`🔄 Status Tugasan ${inv} Dikemas Kini: ${updatedBooking.status || updatedBooking.trip_status || 'Aktif'}`);
      } else if (isAssignedToMe && !isCancelledOrRejected) {
        // Newly assigned mission from Admin Portal!
        playAlertSound();
        applyBookingToDriverState(updatedBooking, true);
        showDriverToast(`🚨 Tugasan Baharu Diagihkan HQ: ${inv} (${assignedPlate || myPlate})`);
      }
    },
    onDeleteBooking: (deletedBooking) => {
      const inv = deletedBooking?.invoice_number || deletedBooking?.invoiceNumber;
      if (inv && inv === state.activeMission.code) {
        showDriverToast(`⚠️ Rekod tugasan ${inv} telah dipadamkan oleh HQ.`);
      }
    },
    onStatusChange: (status) => {
      const syncValEl = document.querySelector('.driver-status-card .driver-status-icon-wrap.sync ~ .driver-status-texts .driver-status-value');
      if (syncValEl) {
        syncValEl.textContent = status?.connected ? 'Disegerak' : (status?.mode === 'reconnecting' ? 'Menyambung semula...' : 'Luar Talian');
        syncValEl.style.color = status?.connected ? '#10B981' : '#F59E0B';
      }
    }
  });

  // 3. Heartbeat reconciliation for mobile background suspend / reconnect
  if (driverSyncHeartbeat) driverSyncHeartbeat.stop();
  driverSyncHeartbeat = createLiveSyncHeartbeat({
    intervalMs: 15000,
    onRefresh: async () => {
      const fresh = await fetchActiveMissionForDriver(state.activeMission.ambulancePlate);
      if (!fresh) return;
      const freshInv = fresh.invoice_number || fresh.invoiceNumber;
      const isNewMission = Boolean(freshInv && freshInv !== state.activeMission.code && state.activeMission.code === 'TIADA TUGASAN');
      const changed =
        freshInv !== state.activeMission.code ||
        fresh.status !== state.activeMission.status ||
        (fresh.trip_status || '') !== (state.activeMission.tripStatus || '');

      if (changed) {
        if (isNewMission) {
          playAlertSound();
          showDriverToast(`🚨 Tugasan Baharu Diagihkan HQ: ${freshInv}`);
        }
        applyBookingToDriverState(fresh, isNewMission);
      }
    }
  });
}

// =====================================================================
// 4. CHECKLIST SYSTEMS
// =====================================================================
function initChecklists() {
  const items = document.querySelectorAll('.driver-check-item');
  const toggleItem = (item) => {
    playClickSound();
    const isChecked = item.classList.toggle('checked');
    item.setAttribute('aria-checked', isChecked ? 'true' : 'false');
    updateChecklistProgress();
  };

  items.forEach((item) => {
    item.addEventListener('click', () => toggleItem(item));
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleItem(item);
      }
    });
  });
  updateChecklistProgress();
}

function updateChecklistProgress() {
  const total = document.querySelectorAll('#screen03Checklist .driver-check-item').length;
  const checked = document.querySelectorAll('#screen03Checklist .driver-check-item.checked').length;
  const pct = Math.round((checked / (total || 1)) * 100);

  const textEl = document.getElementById('preTripProgressText');
  const pctEl = document.getElementById('preTripProgressPct');
  const iconEl = document.getElementById('preTripProgressIcon');
  const barEl = document.getElementById('preTripProgressBar');
  const btnStart = document.getElementById('btnStartPickupTrip');

  if (textEl) textEl.textContent = `${checked} daripada ${total} disemak`;
  if (pctEl) {
    pctEl.textContent = `${pct}%`;
    pctEl.style.color = pct === 100 ? 'var(--driver-green)' : 'var(--driver-red)';
  }
  if (iconEl) iconEl.textContent = pct === 100 ? '✅' : '⚠️';
  if (barEl) barEl.style.width = `${pct}%`;
  if (btnStart) {
    btnStart.disabled = total > 0 && checked < total;
    btnStart.title = pct === 100 ? 'Mula perjalanan sekarang' : 'Lengkapkan 4 semakan keselamatan terlebih dahulu';
  }
}

// =====================================================================
// 5. TRIP LOG & CASH DECLARATION (screen 07)
// =====================================================================
// Statuses this app writes, and the trip-log point each one marks.
const TRIP_LOG_STATUS = {
  'menuju lokasi': 'start',
  'di lokasi pengambilan': 'pickup',
  'tiba di hospital': 'dest',
  'selesai': 'done'
};

// Rebuild the trip log from the booking's audit trail, so it survives a reload.
// A repeated status (driver went back a step) keeps the latest time.
function tripLogFromAudit(trail) {
  const log = {};
  if (!Array.isArray(trail)) return log;
  for (const e of trail) {
    if (!e || e.by !== 'driver') continue;
    if (e.action === 'driver_status') {
      const key = TRIP_LOG_STATUS[String(e.status || '').toLowerCase().trim()];
      if (key && e.at) log[key] = { ...log[key], at: e.at };
    } else if (e.action === 'trip_start_location' && Number.isFinite(e.lat) && Number.isFinite(e.lng)) {
      log.start = { ...log.start, lat: e.lat, lng: e.lng, place: e.place || null, noGps: false };
    } else if (e.action === 'trip_started_without_gps') {
      log.start = { ...log.start, noGps: true };
    }
  }
  return log;
}

// Read back this driver's cash record from the protected table (not the audit
// trail, which patients can also append to), so a reload keeps the card closed.
async function refreshCashDeclaration(code) {
  const row = await fetchDriverCashDeclaration(code);
  if (!row || state.activeMission.code !== code) return;
  state.activeMission.cashDeclared = { outcome: row.outcome, amountRm: Number(row.amount_rm), channel: row.pay_channel || null };
  updateMissionUI();
}

// Send the cash record to HQ. Returns false (after telling the driver) if it did not land.
async function sendCashDeclaration(code, cash) {
  const e = cash.entry;
  const res = await declareDriverCash(code, {
    outcome: e.outcome, amountRm: e.amount_rm, reason: e.reason, channel: e.channel, reference: e.reference
  });
  // 23505 is either "this booking already has a record" (fine, move on) or
  // "this reference was used for another booking" (the driver must fix it).
  if (!res.success && res.code === '23505' && !/rujukan/i.test(res.error || '')) {
    showDriverToast('Bayaran untuk tugasan ini sudah direkod sebelum ini.');
    return true;
  }
  if (!res.success && res.code === 'missing') {
    // Server migration not run yet: keep the trip moving and leave the record in the booking timeline.
    const ok = await notifyHqFromDriver(code, 'cash', cash.title, e.note, e);
    if (!ok) showDriverToast('Rekod bayaran belum sampai ke HQ. Semak sambungan dan cuba lagi, atau hubungi HQ.');
    return ok;
  }
  if (!res.success) {
    showDriverToast(`Rekod bayaran tidak diterima: ${res.error || 'ralat pelayan'}. Cuba lagi atau hubungi HQ.`);
    return false;
  }
  createInAppNotification({
    bookingRef: code,
    recipientEmail: 'admin',
    recipientRole: 'admin',
    title: `${cash.title}: ${code}`,
    message: e.note,
    notificationType: 'DRIVER_CASH'
  });
  return true;
}

// What the server knows wins; what this phone noted fills the gaps.
function mergeTripLog(local = {}, server = {}) {
  const out = {};
  ['start', 'pickup', 'dest', 'done'].forEach((k) => {
    if (local?.[k] || server?.[k]) out[k] = { ...(local?.[k] || {}), ...(server?.[k] || {}) };
  });
  return out;
}

function markTripPoint(key, extra = null) {
  const m = state.activeMission;
  m.tripLog = { ...(m.tripLog || {}), [key]: { ...(m.tripLog?.[key] || {}), ...(extra || {}), at: new Date().toISOString() } };
}

// This phone's position for an audit entry, only if the fix is recent.
function freshFixForAudit() {
  const fix = locationTracker.getState().fix;
  if (!fix || !locationTracker.hasFreshFix()) return null;
  return {
    lat: Number(fix.lat.toFixed(6)),
    lng: Number(fix.lng.toFixed(6)),
    accuracy_m: fix.accuracy != null ? Math.round(fix.accuracy) : null
  };
}

// Street or area name for a GPS point. Gives up after 5 s; null means show coordinates.
async function placeNameFor(lat, lng) {
  try {
    const lookup = (async () => {
      const google = await loadGoogleMaps();
      if (!google?.maps?.Geocoder) return null;
      const res = await new google.maps.Geocoder().geocode({ location: { lat, lng } });
      return res?.results?.[0]?.formatted_address || null;
    })();
    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 5000));
    return await Promise.race([lookup.catch(() => null), timeout]);
  } catch (e) {
    return null;
  }
}

function fmtClock(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const time = d.toLocaleTimeString('ms-MY', { hour: '2-digit', minute: '2-digit', hour12: false });
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? time : `${d.toLocaleDateString('ms-MY', { day: '2-digit', month: 'short' })} ${time}`;
}

const fmtRm = (n) => `RM ${Number(n).toFixed(2)}`;

function setLogCell(id, text, missing) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-missing', Boolean(missing));
}

function renderTripLog(m, isEmpty) {
  const log = isEmpty ? {} : (m.tripLog || {});
  const start = log.start || {};
  let startPlace = 'Tidak direkod';
  if (start.place) startPlace = start.place;
  else if (Number.isFinite(start.lat) && Number.isFinite(start.lng)) startPlace = `${start.lat.toFixed(5)}, ${start.lng.toFixed(5)}`;
  else if (start.noGps) startPlace = 'Tidak direkod (bertolak tanpa GPS)';
  setLogCell('tripLogStartPlace', startPlace, !start.place && !Number.isFinite(start.lat));

  [['tripLogStartTime', log.start], ['tripLogPickupTime', log.pickup], ['tripLogDestTime', log.dest], ['tripLogDoneTime', log.done]]
    .forEach(([id, point]) => setLogCell(id, fmtClock(point?.at), !point?.at));

  setLogCell('tripLogDoneNote', log.done?.at ? 'Tugasan disahkan tamat' : 'Dicatat apabila anda tekan Sahkan tamat tugasan', !log.done?.at);
}

const isNoMission = (m) => !m.code || m.code === 'TIADA TUGASAN';

// What the cash card should show for this trip.
function paymentView(m, isEmpty) {
  if (isEmpty || state.isPartnerDriver) return { kind: 'hidden' };
  const status = String(m.paymentStatus || 'unpaid').toLowerCase();
  const method = String(m.paymentMethod || 'cash').toLowerCase();
  const expected = m.amountDue != null && Number.isFinite(Number(m.amountDue)) ? Math.round(Number(m.amountDue) * 100) / 100 : null;
  if (status === 'paid') return { kind: 'paid' };
  if (method !== 'cash') return { kind: 'online' };
  if (m.cashDeclared) return { kind: 'declared', expected };
  return { kind: 'collect', expected };
}

let cashFormCode = null;

const CHANNEL_LABEL = { bank_transfer: 'pindahan online', qr: 'QR', ewallet: 'e-wallet' };

function resetCashForm() {
  document.querySelectorAll('input[name="cashOutcome"], input[name="cashChannel"]').forEach((r) => { r.checked = false; });
  ['cashReceivedInput', 'cashReasonInput', 'cashReferenceInput'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  updateCashFormFields();
}

function renderCashCard(m, isEmpty) {
  const card = document.getElementById('cashPaymentCard');
  if (!card) return;
  if (cashFormCode !== m.code) {
    cashFormCode = m.code;
    resetCashForm();
  }
  const view = paymentView(m, isEmpty);
  card.hidden = view.kind === 'hidden';
  if (card.hidden) return;

  const pill = document.getElementById('cashStatusPill');
  const line = document.getElementById('cashInfoLine');
  const block = document.getElementById('cashCollectBlock');
  const setPill = (text, tone) => {
    if (!pill) return;
    pill.textContent = text;
    pill.className = `driver-pill driver-pill-${tone}`;
  };
  if (block) block.hidden = view.kind !== 'collect';
  if (!line) return;

  if (view.kind === 'paid') {
    setPill('Sudah dibayar', 'green');
    line.textContent = m.paidAmount != null
      ? `Bayaran ${fmtRm(m.paidAmount)} sudah diterima. Jangan kutip bayaran.`
      : 'Bayaran sudah diterima. Jangan kutip bayaran.';
  } else if (view.kind === 'online') {
    setPill('Dalam talian', 'amber');
    line.textContent = 'Pesakit memilih bayaran dalam talian melalui aplikasi. Jangan kutip bayaran. Jika pesakit mahu bayar cara lain, hubungi HQ dahulu.';
  } else if (view.kind === 'declared') {
    const d = m.cashDeclared;
    setPill('Dihantar ke HQ', 'green');
    if (d.outcome === 'received') line.textContent = `Tunai ${fmtRm(d.amountRm)} sudah direkod. Serahkan tunai kepada HQ.`;
    else if (d.outcome === 'paid_noncash') line.textContent = `Bayaran ${CHANNEL_LABEL[d.channel] || 'online'} ${fmtRm(d.amountRm)} sudah direkod. HQ akan menyemak penyata.`;
    else line.textContent = 'Direkod sebagai belum dibayar. HQ akan susuli dengan pesakit.';
  } else {
    setPill('Belum direkod', 'amber');
    line.textContent = '';
    if (view.expected != null) {
      line.append('Jumlah perlu dibayar: ');
      const b = document.createElement('b');
      b.textContent = fmtRm(view.expected);
      line.append(b);
    } else {
      line.textContent = 'Jumlah belum ditetapkan oleh HQ. Rekod jumlah yang dibayar.';
    }
    updateCashFormFields();
  }
}

const FOOTER_HINT = {
  '': 'Pilih cara pesakit membayar.',
  received: 'Serahkan tunai kepada HQ. HQ akan menyemak jumlah ini dan mengeluarkan resit kepada pesakit.',
  paid_noncash: 'HQ akan menyemak penyata bank atau e-wallet sebelum tempahan ditanda sudah dibayar.',
  not_paid: 'HQ akan menghubungi pesakit atau waris untuk bayaran.'
};

// Show only the boxes the chosen answer needs.
function updateCashFormFields() {
  const outcome = document.querySelector('input[name="cashOutcome"]:checked')?.value || '';
  const view = paymentView(state.activeMission, isNoMission(state.activeMission));
  const paid = outcome === 'received' || outcome === 'paid_noncash';
  const show = (id, on) => { const el = document.getElementById(id); if (el) el.hidden = !on; };
  show('cashChannelBlock', outcome === 'paid_noncash');
  show('cashAmountBlock', paid);
  show('cashReferenceBlock', outcome === 'paid_noncash');
  show('cashAmountHint', outcome === 'received');

  const amountLabel = document.getElementById('cashAmountLabel');
  if (amountLabel) amountLabel.textContent = outcome === 'paid_noncash' ? 'Jumlah dibayar (RM)' : 'Jumlah tunai yang anda simpan (RM)';
  const amountInput = document.getElementById('cashReceivedInput');
  if (amountInput) amountInput.placeholder = view.expected != null ? view.expected.toFixed(2) : '0.00';
  const footer = document.getElementById('cashFooterHint');
  if (footer) footer.textContent = FOOTER_HINT[outcome] || FOOTER_HINT[''];

  let reasonText = '';
  if (outcome === 'not_paid') {
    reasonText = 'Sebab belum dibayar (contoh: waris akan bayar di kaunter)';
  } else if (paid && view.expected != null && amountInput && amountInput.value !== '') {
    const amount = Number(amountInput.value);
    if (Number.isFinite(amount) && Math.abs(amount - view.expected) >= 0.005) {
      reasonText = `Sebab jumlah berbeza daripada ${fmtRm(view.expected)}`;
    }
  }
  show('cashReasonBlock', Boolean(reasonText));
  const reasonLabel = document.getElementById('cashReasonLabel');
  if (reasonLabel && reasonText) reasonLabel.textContent = reasonText;
}

function initCashForm() {
  document.querySelectorAll('input[name="cashOutcome"]').forEach((r) => {
    r.addEventListener('change', () => {
      playClickSound();
      updateCashFormFields();
      if (!r.checked) return;
      if (r.value === 'received') document.getElementById('cashReceivedInput')?.focus();
      if (r.value === 'paid_noncash') document.querySelector('input[name="cashChannel"]')?.focus();
    });
  });
  document.querySelectorAll('input[name="cashChannel"]').forEach((r) => {
    r.addEventListener('change', () => { playClickSound(); });
  });
  document.getElementById('cashReceivedInput')?.addEventListener('input', updateCashFormFields);
}

// Check the payment form before the trip closes. entry is null when nothing needs recording.
function readCashDeclaration() {
  const m = state.activeMission;
  const view = paymentView(m, isNoMission(m));
  if (view.kind !== 'collect') return { ok: true, entry: null };

  const firstRadio = document.querySelector('input[name="cashOutcome"]');
  const outcome = document.querySelector('input[name="cashOutcome"]:checked')?.value || '';
  const amountEl = document.getElementById('cashReceivedInput');
  const reasonEl = document.getElementById('cashReasonInput');
  const reason = reasonEl?.value?.trim() || '';
  const expected = view.expected;
  const needLine = expected != null ? ` (perlu ${fmtRm(expected)})` : '';

  if (!outcome) return { ok: false, error: 'Pilih cara pesakit membayar.', focusEl: firstRadio };

  if (outcome === 'not_paid') {
    if (!reason) return { ok: false, error: 'Nyatakan sebab bayaran belum dikutip.', focusEl: reasonEl };
    return {
      ok: true,
      title: 'Bayaran belum dikutip',
      entry: {
        action: 'driver_cash_declared',
        outcome: 'not_paid',
        amount_rm: 0,
        expected_rm: expected,
        reason,
        note: `Bayaran belum dikutip${needLine}. Sebab: ${reason}`
      }
    };
  }

  let channel = null;
  let reference = null;
  if (outcome === 'paid_noncash') {
    channel = document.querySelector('input[name="cashChannel"]:checked')?.value || null;
    if (!channel) return { ok: false, error: 'Pilih kaedah: pindahan online, QR atau e-wallet.', focusEl: document.querySelector('input[name="cashChannel"]') };
  }

  const raw = amountEl?.value ?? '';
  const amount = Math.round(Number(raw) * 100) / 100;
  if (raw === '' || !Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: outcome === 'received' ? 'Masukkan jumlah tunai yang diterima.' : 'Masukkan jumlah yang dibayar.', focusEl: amountEl };
  }
  if (amount > 99999) return { ok: false, error: 'Jumlah terlalu besar. Semak semula.', focusEl: amountEl };

  if (outcome === 'paid_noncash') {
    const refEl = document.getElementById('cashReferenceInput');
    reference = refEl?.value?.trim() || '';
    if (reference.length < 4) return { ok: false, error: 'Masukkan nombor rujukan transaksi (sekurang-kurangnya 4 aksara).', focusEl: refEl };
  }

  const differs = expected != null && Math.abs(amount - expected) >= 0.005;
  if (differs && !reason) {
    return { ok: false, error: `Jumlah berbeza daripada ${fmtRm(expected)}. Nyatakan sebabnya.`, focusEl: reasonEl };
  }
  const diffLine = differs ? `. Sebab beza: ${reason}` : '';

  if (outcome === 'paid_noncash') {
    return {
      ok: true,
      title: `Bayaran ${CHANNEL_LABEL[channel]} ${fmtRm(amount)}`,
      entry: {
        action: 'driver_cash_declared',
        outcome: 'paid_noncash',
        amount_rm: amount,
        expected_rm: expected,
        reason: differs ? reason : null,
        channel,
        reference,
        note: `Bayaran ${CHANNEL_LABEL[channel]} ${fmtRm(amount)}${needLine}, rujukan ${reference}${diffLine}. Menunggu semakan penyata HQ.`
      }
    };
  }
  return {
    ok: true,
    title: `Tunai dikutip pemandu ${fmtRm(amount)}`,
    entry: {
      action: 'driver_cash_declared',
      outcome: 'received',
      amount_rm: amount,
      expected_rm: expected,
      reason: differs ? reason : null,
      note: `Tunai diterima ${fmtRm(amount)}${needLine}${diffLine}. Menunggu pengesahan HQ.`
    }
  };
}

// =====================================================================
// 6. TRIP MAP (phone GPS position -> booking pickup / destination)
// =====================================================================
const AMB_MARKER_HTML = `<div style="background:#C61E2F;color:#fff;border-radius:50%;width:32px;height:32px;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 8px rgba(15,23,42,0.35);border:2px solid #fff;font-size:16px;">🚑</div>`;
const TARGET_MARKER_HTML = `<div style="background:#1E293B;color:#fff;border-radius:50%;width:30px;height:30px;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 8px rgba(0,0,0,0.3);border:2px solid #fff;font-size:14px;">📍</div>`;

// The leg shown on the current step: 4 = to the patient, 6 = to the hospital.
function currentLeg() {
  if (state.currentStep === 4) return { mapId: 'mapCanvas04', key: 'pickup', target: state.activeMission.pickupCoords };
  if (state.currentStep === 6) return { mapId: 'mapCanvas06', key: 'dest', target: state.activeMission.destCoords };
  return null;
}

function fixToCoords(fix) {
  return fix ? [fix.lat, fix.lng] : null;
}

function initTripMap(leg) {
  const container = document.getElementById(leg.mapId);
  if (!container) return;

  const old = state.mapInstances[leg.mapId];
  if (old) {
    if (typeof old.destroy === 'function') old.destroy();
    else if (typeof old.remove === 'function') old.remove();
    state.mapInstances[leg.mapId] = null;
  }

  const here = fixToCoords(locationTracker.getState().fix);
  // Before the first GPS fix on the hospital leg, the pickup point is the best guess.
  const start = here || (leg.key === 'dest' ? state.activeMission.pickupCoords : null);
  const points = [start, leg.target].filter(Boolean);
  state.mapHasDriverFix = Boolean(here);

  const mapCtrl = createGoogleAmcMap(leg.mapId, {
    center: points[0] || HQ_COORDS,
    zoom: points.length ? 14 : 11,
    interactive: true,
    showNavigation: true,
    onReady: (ctrl) => {
      if (leg.target) ctrl.addOrUpdateMarker('driverTarget', { coords: leg.target, customHtml: TARGET_MARKER_HTML });
      if (here) ctrl.addOrUpdateMarker('driverAmb', { coords: here, customHtml: AMB_MARKER_HTML });
      const route = routeForLeg(leg);
      if (route?.geometry?.length > 1) {
        ctrl.setRoute('driverRoute', route.geometry, { color: '#C61E2F', width: 4.5, opacity: route.isRealRoad ? 0.95 : 0.6 });
      }
      if (points.length > 1) ctrl.fitBounds(points, { top: 40, bottom: 30, left: 30, right: 30 });
    }
  });

  state.mapInstances[leg.mapId] = mapCtrl;
  if (start && leg.target) ensureLegRoute(leg, start);
}

function legKey(leg) {
  return `${state.activeMission.code}:${leg.key}`;
}

function routeForLeg(leg) {
  return state.legRoute && state.legRoute.key === legKey(leg) ? state.legRoute : null;
}

let legRouteInFlight = null;

// Road distance and time for the leg, fetched once and refreshed every few
// minutes. Live figures scale it by how much straight-line distance is left.
function ensureLegRoute(leg, start) {
  const key = legKey(leg);
  const cached = routeForLeg(leg);
  if (cached && Date.now() - cached.at < 180000) return;
  if (legRouteInFlight === key) return;
  legRouteInFlight = key;
  fetchRoadRoute(start, leg.target, leg.target)
    .then((r) => {
      if (!r) return;
      state.legRoute = {
        key,
        startStraightKm: haversineKm(start, leg.target, 1),
        roadKm: Number(r.leg1Km) || 0,
        roadMin: Number(r.leg1DurationMin) || 0,
        isRealRoad: Boolean(r.isRealRoad),
        geometry: r.leg1Geometry || [start, leg.target],
        at: Date.now()
      };
      const ctrl = state.mapInstances[leg.mapId];
      const visible = currentLeg();
      if (ctrl && visible && legKey(visible) === key && state.legRoute.geometry.length > 1) {
        ctrl.setRoute('driverRoute', state.legRoute.geometry, { color: '#C61E2F', width: 4.5, opacity: state.legRoute.isRealRoad ? 0.95 : 0.6 });
      }
      renderLiveTripFigures();
    })
    .catch(() => { /* figures fall back to the straight-line estimate */ })
    .finally(() => { if (legRouteInFlight === key) legRouteInFlight = null; });
}

function formatDistance(km) {
  if (km < 1) return `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m`;
  return `${km.toFixed(1)} km`;
}

function formatMinutes(min) {
  if (min < 1) return '< 1 min';
  if (min < 60) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m ? `${h} j ${m} min` : `${h} j`;
}

// ETA / distance left on screens 04 and 06, from the latest phone fix.
function renderLiveTripFigures() {
  const leg = currentLeg();
  if (!leg) return;
  const suffix = leg.key === 'pickup' ? '04' : '06';
  const etaEl = document.getElementById(`liveEta${suffix}`);
  const distEl = document.getElementById(`liveDist${suffix}`);
  const noteEl = document.getElementById(`liveNote${suffix}`);
  if (!etaEl || !distEl || !noteEl) return;

  const s = locationTracker.getState();
  const here = fixToCoords(s.fix);

  if (!leg.target) {
    etaEl.textContent = '-';
    distEl.textContent = '-';
    noteEl.textContent = 'Tempahan ini tiada koordinat lokasi. Gunakan butang navigasi untuk alamat penuh.';
    return;
  }
  if (!here) {
    etaEl.textContent = '-';
    distEl.textContent = '-';
    noteEl.textContent = s.error === 'denied'
      ? 'Akses lokasi disekat, jadi anggaran tidak dapat dikira.'
      : 'Menunggu lokasi GPS telefon untuk mengira anggaran.';
    return;
  }

  const straightKm = haversineKm(here, leg.target, 1);
  const route = routeForLeg(leg);
  let km;
  let min;
  if (route && route.isRealRoad && route.startStraightKm > 0.05) {
    const ratio = Math.min(1.5, straightKm / route.startStraightKm);
    km = route.roadKm * ratio;
    min = route.roadMin * ratio;
  } else {
    km = haversineKm(here, leg.target, 1.28);
    min = estimateDurationMin(km);
  }

  if (straightKm < 0.15) {
    distEl.textContent = formatDistance(straightKm);
    etaEl.textContent = 'Hampir tiba';
  } else {
    distEl.textContent = formatDistance(km);
    etaEl.textContent = formatMinutes(min);
  }

  const parts = [route?.isRealRoad
    ? 'Anggaran ikut jalan raya, dari lokasi GPS telefon anda.'
    : 'Anggaran kasar dari lokasi GPS telefon anda.'];
  if (s.fix.accuracy > WEAK_ACCURACY_M) parts.push(`Isyarat GPS lemah (±${Math.round(s.fix.accuracy)} m).`);
  noteEl.textContent = parts.join(' ');

  if (!route || Date.now() - route.at > 180000) ensureLegRoute(leg, here);
}

// Move the ambulance pin as fixes arrive, without re-fitting the view each time.
function updateMapDriverMarker() {
  const leg = currentLeg();
  if (!leg || state.activeTab !== 'tugasan') return;
  const ctrl = state.mapInstances[leg.mapId];
  const here = fixToCoords(locationTracker.getState().fix);
  if (!ctrl || !here) return;
  ctrl.addOrUpdateMarker('driverAmb', { coords: here, customHtml: AMB_MARKER_HTML });
  if (!state.mapHasDriverFix) {
    state.mapHasDriverFix = true;
    const pts = [here, leg.target].filter(Boolean);
    if (pts.length > 1) ctrl.fitBounds(pts, { top: 40, bottom: 30, left: 30, right: 30 });
    else ctrl.panTo(here);
  }
}

function launchExternalNav(leg) {
  const m = state.activeMission;
  const address = leg === 'dest' ? m.destLocation : m.pickupLocation;
  if (!address || address === '-' || m.code === 'TIADA TUGASAN') {
    showDriverToast('Tiada alamat untuk dinavigasi. Semak tugasan dengan HQ.');
    return;
  }
  // Navigate to the booking's own address, not a fixed demo point.
  const googleMapsUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;
  window.open(googleMapsUrl, '_blank');
}

// =====================================================================
// 7. VIEW RENDERING ENGINE
// =====================================================================
function renderActiveView() {
  // Hide all screens
  document.querySelectorAll('.driver-screen-view').forEach((el) => {
    el.classList.remove('active');
  });

  const headerTitleEl = document.getElementById('driverHeaderTitle');
  const navBrandEl = document.getElementById('driverNavBrand');
  const navSubEl = document.getElementById('driverNavSub');

  if (state.activeTab === 'utama') {
    const screenUtama = document.getElementById('screenUtama');
    if (screenUtama) screenUtama.classList.add('active');
    if (navBrandEl) navBrandEl.style.display = 'flex';
    if (navSubEl) navSubEl.style.display = 'none';
  } else if (state.activeTab === 'tugasan') {
    if (navBrandEl) navBrandEl.style.display = 'none';
    if (navSubEl) navSubEl.style.display = 'flex';
    const targetScreen = document.getElementById(`screen0${state.currentStep}`);
    if (targetScreen) targetScreen.classList.add('active');
    updateHeaderTitle(state.currentStep);

    // Maps on screens 04 & 06 follow this phone's GPS
    const leg = currentLeg();
    if (leg) {
      setTimeout(() => initTripMap(leg), 100);
      renderLiveTripFigures();
    }
  } else if (state.activeTab === 'rekod') {
    if (navBrandEl) navBrandEl.style.display = 'none';
    if (navSubEl) navSubEl.style.display = 'flex';
    const screen08 = document.getElementById('screen08');
    if (screen08) screen08.classList.add('active');
    if (headerTitleEl) headerTitleEl.textContent = 'Rekod tugasan';
  } else if (state.activeTab === 'profil') {
    if (navBrandEl) navBrandEl.style.display = 'none';
    if (navSubEl) navSubEl.style.display = 'flex';
    const screenProfil = document.getElementById('screenProfil');
    if (screenProfil) screenProfil.classList.add('active');
    if (headerTitleEl) headerTitleEl.textContent = 'Profil Pemandu';
  }

  syncLocationSharing();
}

function updateHeaderTitle(step) {
  const titles = {
    2: 'Tugasan baharu',
    3: 'Semakan pra-perjalanan',
    4: 'Menuju pengambilan',
    5: 'Pengambilan pesakit',
    6: 'Menuju hospital',
    7: 'Serahan & tamat',
    8: 'Rekod tugasan'
  };
  const headerTitleEl = document.getElementById('driverHeaderTitle');
  if (headerTitleEl) headerTitleEl.textContent = titles[step] || 'Tugasan Lapangan';
}

function initFieldActions() {
  const bellBtn = document.getElementById('driverBellBtn');
  if (bellBtn) {
    bellBtn.addEventListener('click', () => {
      playClickSound();
      const hasTask = state.activeMission?.code && state.activeMission.code !== 'TIADA TUGASAN';
      if (hasTask) {
        switchTab('tugasan');
        showDriverToast(`Tugasan aktif: ${state.activeMission.code}`);
      } else {
        showDriverToast('Tiada notifikasi tugasan baharu setakat ini.');
      }
    });
  }

  const photoBtn = document.getElementById('btnAttachDriverPhoto');
  const photoInput = document.getElementById('driverPhotoAttachmentInput');
  if (photoBtn && photoInput) {
    photoBtn.addEventListener('click', () => {
      playClickSound();
      photoInput.click();
    });
    photoInput.addEventListener('change', () => {
      const file = photoInput.files?.[0];
      if (file) {
        showDriverToast(`Foto "${file.name}" dilampirkan untuk tugasan ini.`);
      }
    });
  }

  const screen05NavBtn = document.getElementById('btnScreen05OpenNav');
  if (screen05NavBtn) {
    screen05NavBtn.addEventListener('click', () => {
      playClickSound();
      const dest = state.activeMission?.destLocation;
      if (!dest || dest === '-') {
        showDriverToast('Tiada destinasi tugasan aktif untuk navigasi.');
        return;
      }
      const mapsUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`;
      window.open(mapsUrl, '_blank', 'noopener,noreferrer');
    });
  }

  const extraStopBtn = document.getElementById('btnRequestExtraStop');
  if (extraStopBtn) {
    extraStopBtn.addEventListener('click', () => {
      playAlertSound();
      openModal('modalReportIssue');
      const reportTextarea = document.querySelector('#modalReportIssue textarea');
      if (reportTextarea && !reportTextarea.value.trim()) {
        reportTextarea.value = 'Permohonan perhentian tambahan / perubahan laluan: ';
        reportTextarea.focus();
      }
    });
  }

  const rekodTabBtns = document.querySelectorAll('.driver-rekod-tab-btn');
  const rekodPanels = document.querySelectorAll('[data-rekod-panel]');
  rekodTabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      playClickSound();
      const targetTab = btn.dataset.rekodTab;
      rekodTabBtns.forEach((b) => {
        const isActive = b === btn;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-selected', isActive ? 'true' : 'false');
      });
      rekodPanels.forEach((panel) => {
        panel.hidden = panel.dataset.rekodPanel !== targetTab;
      });
    });
  });

  const summaryBtn = document.getElementById('btnViewMissionSummary');
  const summaryDetail = document.getElementById('driverMissionSummaryDetail');
  if (summaryBtn && summaryDetail) {
    summaryBtn.addEventListener('click', () => {
      playClickSound();
      const willShow = summaryDetail.hidden;
      summaryDetail.hidden = !willShow;
      summaryBtn.textContent = willShow ? 'Tutup ringkasan tugasan' : 'Lihat ringkasan tugasan ›';
      if (willShow) {
        const m = state.activeMission || {};
        const isEmpty = !m.code || m.code === 'TIADA TUGASAN';
        summaryDetail.textContent = isEmpty
          ? 'Tiada rekod tugasan aktif atau selesai dalam sesi semasa.'
          : `Kod: ${m.code} | Pesakit: ${m.patientName || '-'} | Ambil: ${m.pickupLocation || '-'} | Destinasi: ${m.destLocation || '-'} | Jarak: ${m.recordedDistance || 0} km`;
      }
    });
  }
}

// =====================================================================
// 8. MODAL CONTROLS
// =====================================================================
function initModals() {
  document.querySelectorAll('.driver-modal-close').forEach((btn) => {
    btn.addEventListener('click', () => {
      playClickSound();
      document.querySelectorAll('.driver-modal-overlay').forEach((m) => m.classList.remove('show'));
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.driver-modal-overlay.show').forEach((m) => m.classList.remove('show'));
    }
  });

  const btnConfirmDecline = document.getElementById('btnConfirmDecline');
  if (btnConfirmDecline) {
    btnConfirmDecline.addEventListener('click', async () => {
      const code = state.activeMission.code;
      if (!code || code === 'TIADA TUGASAN') return;
      const modal = document.getElementById('modalDeclineReason');
      const reason = modal?.querySelector('select')?.value || 'Tiada sebab dinyatakan';
      const note = modal?.querySelector('textarea')?.value?.trim() || '';
      btnConfirmDecline.disabled = true;
      const ok = await notifyHqFromDriver(code, 'decline', 'Pemandu menolak tugasan', [reason, note].filter(Boolean).join(' - '));
      btnConfirmDecline.disabled = false;
      if (ok) playAlertSound();
      document.querySelectorAll('.driver-modal-overlay').forEach((m) => m.classList.remove('show'));
      showDriverToast(ok
        ? 'Penolakan dihantar kepada HQ. Tunggu HQ mengagihkan semula.'
        : 'Penolakan gagal dihantar. Hubungi HQ terus.');
    });
  }

  const btnSubmitReport = document.getElementById('btnSubmitReport');
  if (btnSubmitReport) {
    btnSubmitReport.addEventListener('click', async () => {
      const code = state.activeMission.code;
      const text = document.querySelector('#modalReportIssue textarea')?.value?.trim() || '';
      if (!code || code === 'TIADA TUGASAN') {
        showDriverToast('Tiada tugasan aktif untuk dikaitkan dengan laporan ini.');
        return;
      }
      if (!text) {
        showDriverToast('Sila terangkan isu sebelum menghantar.');
        return;
      }
      btnSubmitReport.disabled = true;
      const ok = await notifyHqFromDriver(code, 'issue', 'Pemandu melaporkan isu', text);
      btnSubmitReport.disabled = false;
      if (ok) {
        playSuccessChime();
        const ta = document.querySelector('#modalReportIssue textarea');
        if (ta) ta.value = '';
      }
      document.querySelectorAll('.driver-modal-overlay').forEach((m) => m.classList.remove('show'));
      showDriverToast(ok ? 'Laporan isu dihantar kepada HQ.' : 'Laporan gagal dihantar. Hubungi HQ terus.');
    });
  }
}

const HQ_NOTE_KINDS = {
  decline: { action: 'driver_declined', type: 'DRIVER_DECLINED' },
  issue: { action: 'driver_issue', type: 'DRIVER_ISSUE' },
  no_gps: { action: 'trip_started_without_gps', type: 'DRIVER_NO_GPS' },
  cash: { action: 'driver_cash_declared', type: 'DRIVER_CASH' }
};

// extra: more fields for the audit entry. Cash records also carry the
// actor / timestamp / notes keys the portal's booking timeline reads.
async function notifyHqFromDriver(code, kind, title, detail, extra = null) {
  const k = HQ_NOTE_KINDS[kind] || HQ_NOTE_KINDS.issue;
  const portalKeys = kind === 'cash'
    ? { actor: state.activeMission.driverName || 'Pemandu', timestamp: new Date().toISOString(), notes: detail }
    : {};
  const res = await appendDriverAuditNote(code, { ...(extra || {}), ...portalKeys, action: k.action, note: detail });
  if (!res.success) return false;
  createInAppNotification({
    bookingRef: code,
    recipientEmail: 'admin',
    recipientRole: 'admin',
    title: `${title}: ${code}`,
    message: detail || title,
    notificationType: k.type
  });
  return true;
}

function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('show');
}

function closeModal(id) {
  document.getElementById(id)?.classList.remove('show');
}

// =====================================================================
// 9. DEVICE LOCATION (trip start check, live sharing, status UI)
// =====================================================================
const GPS_FAILURE_TEXT = {
  denied: 'Akses lokasi untuk laman ini disekat. Benarkan Lokasi dalam tetapan pelayar (ikon di sebelah alamat laman), kemudian tekan Cuba semula.',
  timeout: 'GPS tidak memberi bacaan dalam masa 15 saat. Pastikan Lokasi telefon dihidupkan, atau bergerak ke kawasan terbuka.',
  unavailable: 'Telefon tidak dapat menentukan lokasi. Hidupkan Lokasi dalam tetapan telefon, kemudian tekan Cuba semula.',
  insecure: 'Apl ini dibuka tanpa sambungan selamat (https), jadi pelayar tidak membenarkan GPS.',
  unsupported: 'Pelayar ini tidak menyokong GPS.'
};
const GPS_FAILURE_SHORT = {
  denied: 'akses lokasi disekat',
  timeout: 'tiada bacaan GPS',
  unavailable: 'lokasi tidak tersedia',
  insecure: 'sambungan tidak selamat',
  unsupported: 'pelayar tiada GPS'
};

let pendingGpsFailure = '';
let tripStartInFlight = false;

function preTripChecklistComplete() {
  const total = document.querySelectorAll('#screen03Checklist .driver-check-item').length;
  const checked = document.querySelectorAll('#screen03Checklist .driver-check-item.checked').length;
  if (total > 0 && checked < total) {
    showDriverToast(`⚠️ Sila lengkapkan semakan keselamatan (${checked}/${total}) sebelum bertolak.`);
    return false;
  }
  return true;
}

function setStartButtonBusy(busy) {
  const btn = document.getElementById('btnStartPickupTrip');
  if (!btn) return;
  if (busy) {
    if (!btn.dataset.idleHtml) btn.dataset.idleHtml = btn.innerHTML;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.textContent = 'Mengesan lokasi peranti...';
  } else {
    if (btn.dataset.idleHtml) btn.innerHTML = btn.dataset.idleHtml;
    delete btn.dataset.idleHtml;
    btn.removeAttribute('aria-busy');
    updateChecklistProgress();
  }
}

// "Sahkan & mula perjalanan": checklist first, then a GPS fix from this phone.
async function startPickupTripFlow() {
  if (tripStartInFlight) return;
  if (!preTripChecklistComplete()) return;

  const s = locationTracker.getState();
  let failure = '';
  if (s.support !== 'ok') {
    failure = s.support;
  } else if (!locationTracker.hasFreshFix()) {
    tripStartInFlight = true;
    setStartButtonBusy(true);
    try {
      await locationTracker.getFix({ timeoutMs: 15000 });
    } catch (err) {
      failure = GPS_FAILURE_TEXT[err.message] ? err.message : 'unavailable';
    } finally {
      tripStartInFlight = false;
      setStartButtonBusy(false);
    }
  }

  if (failure) {
    showGpsRequiredModal(failure);
    return;
  }
  await beginPickupTrip({ withoutGps: false });
}

function showGpsRequiredModal(failure) {
  pendingGpsFailure = failure;
  const reasonEl = document.getElementById('gpsModalReason');
  if (reasonEl) reasonEl.textContent = GPS_FAILURE_TEXT[failure] || GPS_FAILURE_TEXT.unavailable;
  // Retrying cannot help when the browser itself cannot read GPS.
  const retryBtn = document.getElementById('btnGpsRetry');
  const canRetry = !['insecure', 'unsupported'].includes(failure);
  if (retryBtn) retryBtn.hidden = !canRetry;
  playAlertSound();
  openModal('modalGpsRequired');
  (canRetry ? retryBtn : document.getElementById('btnGpsStartWithout'))?.focus();
}

async function beginPickupTrip({ withoutGps, reason = '' }) {
  const code = state.activeMission.code;
  playSuccessChime();
  const startFix = withoutGps ? null : locationTracker.getState().fix;
  markTripPoint('start', startFix
    ? { lat: Number(startFix.lat.toFixed(6)), lng: Number(startFix.lng.toFixed(6)), noGps: false }
    : { noGps: true });
  state.activeMission.status = 'Menuju Lokasi';
  state.currentStep = 4;
  renderActiveView();
  await syncDriverStepStatus('Menuju Lokasi');
  if (!code || code === 'TIADA TUGASAN') return;

  if (withoutGps) {
    const detail = `Pemandu bertolak tanpa lokasi GPS (${GPS_FAILURE_SHORT[reason] || 'lokasi tidak tersedia'}).`;
    const ok = await notifyHqFromDriver(code, 'no_gps', 'Bertolak tanpa GPS', detail);
    showDriverToast(ok
      ? 'HQ dimaklumkan bahawa lokasi tidak dihantar. Hubungi HQ jika perlu.'
      : 'HQ belum dimaklumkan tentang GPS. Sila hubungi HQ.');
    return;
  }

  const fix = startFix;
  if (fix) {
    const acc = fix.accuracy != null ? ` (ketepatan ±${Math.round(fix.accuracy)} m)` : '';
    const lat = Number(fix.lat.toFixed(6));
    const lng = Number(fix.lng.toFixed(6));
    placeNameFor(lat, lng).then((place) => {
      if (place && state.activeMission.code === code && state.activeMission.tripLog?.start) {
        state.activeMission.tripLog.start.place = place;
        updateMissionUI();
      }
      return appendDriverAuditNote(code, {
        action: 'trip_start_location',
        lat,
        lng,
        place: place || null,
        accuracy_m: fix.accuracy != null ? Math.round(fix.accuracy) : null,
        note: `Perjalanan dimulakan di ${place || `${fix.lat.toFixed(5)}, ${fix.lng.toFixed(5)}`}${acc}.`
      });
    }).catch(() => { /* the live position still reaches HQ */ });
  }
}

// Share the phone's position while a trip is under way (screens 04 to 07).
// On the pre-trip screen, warm the GPS up if permission is already granted.
function syncLocationSharing() {
  const m = state.activeMission;
  const hasMission = Boolean(m.code && m.code !== 'TIADA TUGASAN');
  const tripStatus = hasMission ? LIVE_TRIP_STEPS[state.currentStep] : null;

  if (tripStatus) {
    locationTracker.startSharing({ plate: m.ambulancePlate, invoice: m.code, tripStatus });
    return;
  }
  locationTracker.stopSharing();
  if (hasMission && state.currentStep === 3) {
    locationTracker.refreshPermission().then((perm) => {
      if (perm === 'granted' && state.currentStep === 3) locationTracker.startWatch();
    });
  } else {
    locationTracker.stopWatch();
  }
}

function describeGps(s) {
  const acc = s.fix?.accuracy != null ? Math.round(s.fix.accuracy) : null;
  if (s.support === 'unsupported') {
    return { tone: 'bad', title: 'Peranti tidak menyokong GPS', desc: 'Pelayar ini tidak boleh membaca lokasi. Maklumkan HQ sebelum bertolak.', dash: ['Tiada', 'is-off'] };
  }
  if (s.support === 'insecure') {
    return { tone: 'bad', title: 'GPS memerlukan sambungan selamat', desc: 'Buka apl ini melalui alamat https:// supaya telefon boleh berkongsi lokasi.', dash: ['Tiada', 'is-off'] };
  }
  if (s.permission === 'denied' || s.error === 'denied') {
    return { tone: 'bad', title: 'Akses lokasi disekat', desc: GPS_FAILURE_TEXT.denied, action: 'Cuba semula', dash: ['Disekat', 'is-bad'] };
  }
  if (s.locating && !s.fix) {
    return { tone: 'wait', title: 'Mencari isyarat GPS', desc: 'Pastikan Lokasi telefon dihidupkan. Isyarat lebih lambat di dalam bangunan.', dash: ['Mencari', 'is-wait'] };
  }
  if (s.fix && !s.error) {
    if (acc != null && acc > WEAK_ACCURACY_M) {
      return { tone: 'wait', title: 'Isyarat GPS lemah', desc: `Ketepatan ±${acc} m. Bergerak ke kawasan terbuka untuk bacaan lebih tepat.`, dash: ['Lemah', 'is-wait'] };
    }
    const accText = acc != null ? `Ketepatan ±${acc} m. ` : '';
    return s.sharing
      ? { tone: 'ok', title: 'Lokasi peranti dikesan', desc: `${accText}Lokasi dihantar ke HQ sepanjang perjalanan.`, dash: ['Dikongsi', ''] }
      : { tone: 'ok', title: 'Lokasi peranti dikesan', desc: `${accText}Lokasi mula dihantar ke HQ sebaik anda bertolak.`, dash: ['Sedia', ''] };
  }
  if (s.error === 'timeout' || s.error === 'unavailable') {
    return { tone: 'bad', title: 'GPS tidak memberi bacaan', desc: GPS_FAILURE_TEXT[s.error], action: 'Cuba semula', dash: ['Tiada isyarat', 'is-bad'] };
  }
  if (s.permission === 'granted') {
    return { tone: 'wait', title: 'Lokasi dibenarkan', desc: 'Menunggu bacaan pertama GPS telefon ini.', dash: ['Sedia', 'is-wait'] };
  }
  return { tone: 'wait', title: 'Lokasi belum dibenarkan', desc: 'Benarkan akses lokasi supaya HQ boleh menjejak ambulans sepanjang perjalanan.', action: 'Benarkan lokasi', dash: ['Belum dibenarkan', 'is-wait'] };
}

function timeAgo(ms) {
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 60) return `${sec} s lalu`;
  return `${Math.round(sec / 60)} min lalu`;
}

function describeShare(s) {
  if (!s.sharing) return { cls: 'driver-pill-amber', text: 'Belum dihantar' };
  if (!s.fix) {
    return s.error === 'denied'
      ? { cls: 'driver-pill-red', text: 'GPS disekat' }
      : { cls: 'driver-pill-amber', text: 'Menunggu GPS' };
  }
  const { status, lastSentAt } = s.share;
  if (status === 'error') return { cls: 'driver-pill-red', text: 'Gagal dihantar ke HQ' };
  if (status === 'offline') {
    return navigator.onLine === false
      ? { cls: 'driver-pill-amber', text: 'Luar talian, akan cuba semula' }
      : { cls: 'driver-pill-amber', text: 'Pelayan tidak disambung' };
  }
  if (lastSentAt) return { cls: 'driver-pill-green', text: `Dihantar ke HQ ${timeAgo(lastSentAt)}` };
  return { cls: 'driver-pill-amber', text: 'Menghantar lokasi...' };
}

function renderLocationUi() {
  const s = locationTracker.getState();
  const g = describeGps(s);

  const card = document.getElementById('preTripGpsCard');
  if (card) {
    card.dataset.gpsTone = g.tone;
    const titleEl = document.getElementById('preTripGpsTitle');
    const descEl = document.getElementById('preTripGpsDesc');
    const actionBtn = document.getElementById('btnPreTripGpsAction');
    if (titleEl) titleEl.textContent = g.title;
    if (descEl) descEl.textContent = g.desc;
    if (actionBtn) {
      actionBtn.hidden = !g.action;
      if (g.action) actionBtn.textContent = g.action;
    }
  }

  const dashVal = document.getElementById('dashGpsValue');
  const dashDot = document.getElementById('dashGpsDot');
  if (dashVal) dashVal.textContent = g.dash[0];
  if (dashDot) dashDot.className = `driver-status-green-dot ${g.dash[1]}`.trim();

  const share = describeShare(s);
  document.querySelectorAll('[data-live-share]').forEach((el) => {
    el.className = `driver-pill ${share.cls}`;
    el.textContent = share.text;
  });

  renderLiveTripFigures();
  updateMapDriverMarker();
}

function initDeviceLocationUi() {
  locationTracker.subscribe(renderLocationUi);
  locationTracker.refreshPermission();

  document.getElementById('btnPreTripGpsAction')?.addEventListener('click', () => {
    playClickSound();
    locationTracker.getFix({ timeoutMs: 15000 })
      .then(() => { if (state.currentStep === 3) locationTracker.startWatch(); })
      .catch(() => { /* the card shows the reason */ });
  });

  // Keep "Dihantar ke HQ x s lalu" current between fixes.
  setInterval(() => {
    if (locationTracker.getState().sharing) renderLocationUi();
  }, 5000);
}

function initNetworkStatus() {
  const valEl = document.getElementById('dashNetValue');
  const dotEl = document.getElementById('dashNetDot');
  if (!valEl || !dotEl) return;
  const conn = navigator.connection;
  const render = () => {
    let text = 'Baik';
    let cls = '';
    if (navigator.onLine === false) {
      text = 'Luar talian';
      cls = 'is-bad';
    } else if (conn && ['slow-2g', '2g'].includes(conn.effectiveType)) {
      text = 'Lemah';
      cls = 'is-wait';
    }
    valEl.textContent = text;
    dotEl.className = `driver-status-green-dot ${cls}`.trim();
  };
  window.addEventListener('online', render);
  window.addEventListener('offline', render);
  conn?.addEventListener?.('change', render);
  render();
}
