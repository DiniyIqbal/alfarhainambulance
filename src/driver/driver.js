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
  DEMO_MODE
} from '../services/supabaseClient.js';
import { createInAppNotification } from '../services/bookingManagementService.js';
import { playSuccessChime, playClickSound, playEmergencyAlertSiren as playAlertSound } from '../utils/soundFx.js';
import { createGoogleAmcMap } from '../services/googleMapsService.js';
import {
  getPartnerState,
  updatePartnerTripProgress
} from '../services/partnerAmbulanceService.js';

// Coordinates
const COORDS = {
  KOK_LANAS_HQ: [5.8234, 102.2471],
  KOTA_BHARU_PICKUP: [6.1254, 102.2381],
  HRPZ_II: [6.1265, 102.2464]
};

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
    odometerStart: 0,
    odometerEnd: 0,
    recordedDistance: 0,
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
    map04: null,
    map06: null
  }
};

document.addEventListener('DOMContentLoaded', async () => {
  if (!(await enforceDriverRole())) return;
  initNavigationTabs();
  initStepActions();
  initChecklists();
  initOdometerTracker();
  initModals();
  initFieldActions();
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
    window.location.replace('/index.html');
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
async function syncDriverStepStatus(statusLabel) {
  try {
    const res = await updateBookingStatusInSupabase(state.activeMission.code, statusLabel);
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
    tripStatus: ''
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

  // Screen 03: Sahkan & Mula Perjalanan -> Move to Screen 04 (gated by 4/4 checklist)
  const btnStartPickupTrip = document.getElementById('btnStartPickupTrip');
  if (btnStartPickupTrip) {
    btnStartPickupTrip.addEventListener('click', async () => {
      const total = document.querySelectorAll('#screen03Checklist .driver-check-item').length;
      const checked = document.querySelectorAll('#screen03Checklist .driver-check-item.checked').length;
      if (total > 0 && checked < total) {
        showDriverToast(`⚠️ Sila lengkapkan semakan keselamatan (${checked}/${total}) sebelum bertolak.`);
        return;
      }
      playSuccessChime();
      state.activeMission.status = 'Menuju Lokasi';
      state.currentStep = 4;
      renderActiveView();
      await syncDriverStepStatus('Menuju Lokasi');
    });
  }

  // Screen 04: Saya Sudah Tiba -> Move to Screen 05
  const btnArrivedPickup = document.getElementById('btnArrivedPickup');
  if (btnArrivedPickup) {
    btnArrivedPickup.addEventListener('click', async () => {
      playSuccessChime();
      state.activeMission.status = 'Di Lokasi Pengambilan';
      state.currentStep = 5;
      renderActiveView();
      await syncDriverStepStatus('Di Lokasi Pengambilan');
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
      state.activeMission.status = 'Tiba di Hospital';
      state.currentStep = 7;
      renderActiveView();
      await syncDriverStepStatus('Tiba di Hospital');
    });
  }

  // Screen 07: Sahkan Tamat Tugasan -> Move to Screen 08 (with Partner Completion Evidence if Partner Driver)
  const btnConfirmHandover = document.getElementById('btnConfirmHandover');
  if (btnConfirmHandover) {
    btnConfirmHandover.addEventListener('click', async () => {
      playSuccessChime();
      state.activeMission.status = 'Selesai';
      state.currentStep = 8;

      if (state.isPartnerDriver && state.partnerOfferId) {
        const receiverName = document.getElementById('handoverReceiverInput')?.value?.trim() || 'Unit Kecemasan Hospital';
        const notes = document.getElementById('handoverNotesInput')?.value?.trim() || 'Diserahkan dengan selamat';
        const odoEnd = Number(document.getElementById('odometerEndInput')?.value || state.activeMission.odometerEnd || 124607);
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
              odometerStartKm: state.activeMission.odometerStart,
              odometerEndKm: odoEnd,
              cashCollectedRm: cashVal
            }
          );
          showDriverToast('✓ Bukti penyiapan tugasan Rakan Ambulans dihantar ke HQ untuk pengesahan.');
        } catch (err) {
          console.warn('Partner trip progress notice:', err);
        }
      }

      switchTab('rekod');
      await syncDriverStepStatus('Selesai');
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
      await signOutUser();
      window.location.href = '/index.html';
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

  const odoStartDisplayEl = document.getElementById('odometerStartDisplay');
  if (odoStartDisplayEl) {
    odoStartDisplayEl.textContent = m.odometerStart ? `${m.odometerStart} km` : '0 km';
  }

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
    const handoverVal = document.getElementById('handoverTimeInput')?.value;
    if (rekodEndTimeEl) rekodEndTimeEl.textContent = handoverVal || '-';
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
    status: booking.status || 'Menunggu penerimaan',
    tripStatus: booking.trip_status || booking.tripStatus || ''
  };

  syncStepWithStatus(state.activeMission.status, state.activeMission.tripStatus);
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
    toast.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);background:#1E293B;color:#fff;padding:10px 18px;border-radius:24px;font-size:0.82rem;font-weight:700;z-index:9999;box-shadow:0 8px 24px rgba(0,0,0,0.3);display:flex;align-items:center;gap:8px;border:1px solid #334155;transition:opacity 0.3s ease;';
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
// 5. ODOMETER CALCULATION
// =====================================================================
function initOdometerTracker() {
  const endInput = document.getElementById('odometerEndInput');
  const distEl = document.getElementById('recordedDistanceVal');

  if (endInput && distEl) {
    endInput.addEventListener('input', () => {
      const endVal = parseInt(endInput.value, 10) || state.activeMission.odometerStart;
      const startVal = state.activeMission.odometerStart;
      const diff = Math.max(0, endVal - startVal);
      distEl.textContent = `${diff} km`;
      state.activeMission.odometerEnd = endVal;
      state.activeMission.recordedDistance = diff;
    });
  }
}

// =====================================================================
// 6. MAP ENGINE (LEAFLET INTEGRATION)
// =====================================================================
function initLeafletMap(mapId, startCoords, endCoords) {
  const container = document.getElementById(mapId);
  if (!container) return;

  // Cleanup old map if initialized
  if (state.mapInstances[mapId]) {
    if (typeof state.mapInstances[mapId].destroy === 'function') {
      state.mapInstances[mapId].destroy();
    } else if (typeof state.mapInstances[mapId].remove === 'function') {
      state.mapInstances[mapId].remove();
    }
    state.mapInstances[mapId] = null;
  }

  const routePoints = [
    startCoords,
    [(startCoords[0] + endCoords[0]) / 2 + 0.005, (startCoords[1] + endCoords[1]) / 2 - 0.008],
    endCoords
  ];

  // Initialize with Google Maps Controller
  const mapCtrl = createGoogleAmcMap(mapId, {
    center: startCoords,
    zoom: 13,
    interactive: true,
    showNavigation: true,
    onReady: (ctrl) => {
      ctrl.setRoute('driverRoute', routePoints, {
        color: '#C61E2F',
        width: 4.5,
        opacity: 0.95
      });

      ctrl.addOrUpdateMarker('driverAmb', {
        coords: startCoords,
        customHtml: `<div style="background:#C61E2F;color:#fff;border-radius:50%;width:32px;height:32px;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 10px rgba(198,30,47,0.4);border:2px solid #fff;font-size:16px;">🚑</div>`
      });

      ctrl.addOrUpdateMarker('driverTarget', {
        coords: endCoords,
        customHtml: `<div style="background:#1E293B;color:#fff;border-radius:50%;width:30px;height:30px;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 8px rgba(0,0,0,0.3);border:2px solid #fff;font-size:14px;">📍</div>`
      });

      ctrl.fitBounds(routePoints, { top: 30, bottom: 30, left: 30, right: 30 });
    }
  });

  state.mapInstances[mapId] = mapCtrl;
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

    // Initialize maps for screens 04 & 06
    if (state.currentStep === 4) {
      setTimeout(() => {
        initLeafletMap('mapCanvas04', COORDS.KOK_LANAS_HQ, COORDS.KOTA_BHARU_PICKUP);
      }, 100);
    } else if (state.currentStep === 6) {
      setTimeout(() => {
        initLeafletMap('mapCanvas06', COORDS.KOTA_BHARU_PICKUP, COORDS.HRPZ_II);
      }, 100);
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

async function notifyHqFromDriver(code, kind, title, detail) {
  const res = await appendDriverAuditNote(code, { action: kind === 'decline' ? 'driver_declined' : 'driver_issue', note: detail });
  if (!res.success) return false;
  createInAppNotification({
    bookingRef: code,
    recipientEmail: 'admin',
    recipientRole: 'admin',
    title: `${title}: ${code}`,
    message: detail || title,
    notificationType: kind === 'decline' ? 'DRIVER_DECLINED' : 'DRIVER_ISSUE'
  });
  return true;
}

function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('show');
}
