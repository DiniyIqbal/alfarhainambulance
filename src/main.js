// AL-FARHAIN MEDICAL CENTER (AMC) - AMBULANCE MEDICAL SYSTEM
// Main Application Controller & Dynamic Interaction Engine
// Faithfully redesigned based on Mockups 01, 02, 03

import {
  HUBS,
  OTHER_BRANCHES,
  PRESET_PICKUP_LOCATIONS,
  PRESET_DESTINATIONS,
  TRIP_TYPES,
  SERVICE_PACKAGES,
  getServicePackageById,
  ASSISTANCE_PACKAGES,
  ADDITIONAL_EQUIPMENTS,
  BASE_SETTINGS,
  FAQ_DATABASE
} from './data/pricingData.js';

import {
  playClickSound,
  playCalculateChime,
  playEmergencyAlertSiren,
  playSuccessChime
} from './utils/soundFx.js';

import {
  getStoredSupabaseConfig,
  isSupabaseConfigured,
  saveSupabaseConfig,
  testSupabaseConnection,
  insertBookingToSupabase,
  fetchBookingsFromSupabase,
  fetchPatientBookingsFromSupabase,
  saveLocalBookingCache,
  updateBookingStatusInSupabase,
  subscribeToRealtimeBookings,
  subscribeToUnifiedSync,
  signUpUser,
  signInUser,
  signOutUser,
  changeUserPassword,
  requestPasswordReset,
  completePasswordReset,
  getPasswordRecoveryState,
  clearPasswordRecovery,
  getCurrentAuthUser,
  getStoredUserProfile,
  saveStoredUserProfile,
  resolveUserRole,
  redirectBasedOnRole,
  refreshRealtimeAuth,
  hideDemoLoginUi,
  DEMO_MODE
} from './services/supabaseClient.js';

import {
  haversineKm,
  estimateDurationMin,
  fetchRoadRoute,
  searchAddressGeocode
} from './services/routingService.js';

import {
  createGoogleAmcMap as createAmcMap,
  createGoogleAmcMap,
  toGoogleLatLng as toLngLat,
  toLatLngArray as toLatLng,
  AMC_MAP_COLORS,
  setupPlacesAutocomplete,
  isGoogleMapsAvailable
} from './services/googleMapsService.js';

import {
  calculateTransportFare,
  calculateBookingQuotation
} from './services/pricingService.js';

import {
  initiateChipPayment,
  parsePaymentReturnStatus,
  clearPaymentQueryParams
} from './services/chipPaymentService.js';

import {
  redeemPartnerInvitation,
  getPartnerState
} from './services/partnerAmbulanceService.js';

import {
  getPublishedServicePackages,
  getServicePackageByIdOrCode
} from './services/servicePackageManager.js';

import {
  LocationSearchSession,
  getDeviceCurrentLocation,
  PICKUP_CATEGORIES,
  SEARCH_REGIONS
} from './services/locationSearchService.js';

import {
  searchVerifiedFacilities,
  findVerifiedFacilityMatch,
  calculateDirectDistanceKm
} from './data/verifiedFacilitiesData.js';

import {
  initCustomerBookingModule,
  loadAndRenderCustomerBookings
} from './services/customerBookingModule.js';

import {
  createPatientBooking,
  flushOfflinePendingBookings,
  deriveCustomerStatus
} from './services/bookingManagementService.js';

/* =========================================================================
   APPLICATION STATE (MATCHES MOCKUP DEFAULTS)
   ========================================================================= */
const state = {
  currentHub: HUBS.KOK_LANAS,
  originCoords: HUBS.KOK_LANAS.coords,

  // Stop 2: Customer Pickup Point (Home / Hospital / Clinic / Verified Facility / Custom Pin)
  pickupPresetId: 'kediaman_kb',
  pickupName: 'Bandar Kota Bharu',
  pickupAddress: 'Bandar Kota Bharu, 15000 Kota Bharu, Kelantan',
  pickupCoords: [6.1248, 102.2544],
  pickupOriginalCoords: [6.1248, 102.2544],
  pickupCategory: 'Rumah / Kediaman',
  pickupPlaceId: null,
  pickupFacilityId: null,
  pickupSource: 'preset',
  pickupInstructions: '',
  pickupLocationConfirmed: true,

  // Stop 3: Destination Point (Hospital / Drop-off)
  selectedDestId: 'hrpz',
  destinationName: 'Hospital Raja Perempuan Zainab II',
  destinationAddress: 'Hospital Raja Perempuan Zainab II (HRPZ II), Kota Bharu',
  destinationCoords: [6.1256, 102.2482],

  // Stop 4: Optional Multi-Stop / Return Point (Home or 2nd Medical Center)
  hasStop4: false,
  stop4Type: 'return', // 'return' | 'second_dest'
  returnName: 'Kediaman Pesakit (Pulang)',
  returnAddress: 'Bandar Kota Bharu, 15000 Kota Bharu, Kelantan',
  returnCoords: null,

  // Multi-Leg Distances & Durations
  // Leg 1: Hub -> Pickup, Leg 2: Pickup -> Dest 1, Leg 3: Dest 1 -> Return/Dest 2
  leg1Km: 25.2,
  leg1DurationMin: 24,
  leg2Km: 1.1,
  leg2DurationMin: 3,
  leg3Km: 0,
  leg3DurationMin: 0,
  distanceKm: 26.3,
  totalDurationMin: 27,
  isRealRoad: false,
  isCalculatingRoute: false,
  routeGeometry: null,
  leg1Geometry: null,
  leg2Geometry: null,
  leg3Geometry: null,

  calcStep: 1, // 1: Lokasi, 2: Kategori, 3: Invois
  scheduleType: 'asap', // 'asap' | 'scheduled'
  scheduledDateTime: null,
  step1Mode: 'lokasi', // 'lokasi' | 'peta'

  selectedPackage: SERVICE_PACKAGES[0], // Kecemasan standard (RM450)
  selectedTripType: SERVICE_PACKAGES[0],
  selectedAssistance: null,
  equipmentQuantities: {},

  // Booking Section: Regular Trip vs Ambulance Standby (Event)
  bookingType: 'regular_trip', // 'regular_trip' | 'event_standby'
  standbyDurationHours: 4,
  standbyEventName: '',

  // Patient Information (Name, Age, Gender, Mobility, Chronic & Specific Disease)
  patientInfo: {
    name: '',
    age: '',
    gender: '',
    mobility: '', // 'Walking' | 'Wheelchair' | 'Stretcher' (chosen by the user)
    chronicDiseases: [],
    specificDisease: '',
    phone: ''
  },

  driverStage: 2, // 1: Diterima, 2: Menuju lokasi, 3: Tiba di lokasi, 4: Dalam transit, 5: Selesai
  activeTab: 'calculator-view',
  activeCatalogFilter: 'all',
  activeReportMonth: 'Oktober 2026',
  isPhoneFrame: true,

  // Payment Tracking
  currentInvoiceNumber: null,
  paymentStatus: 'unpaid',
  paymentMethod: 'cash'
};

// Map References & Request Tokens
let miniMap = null;
let miniRouteLeg1 = null;
let miniRouteLeg2 = null;
let miniRouteLeg3 = null;
let miniMarkers = [];
let fullMap = null;
let fullRouteLeg1 = null;
let fullRouteLeg2 = null;
let fullRouteLeg3 = null;
let fullMarkers = [];
let routeRequestId = 0;

/* =========================================================================
   INITIALIZATION ON DOM LOAD
   ========================================================================= */
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  initBranchDropdown();
  initFontDropdown();
  initNavigationTabs();
  initModeSegmentedSwitch();
  initDispatchStepper();
  initLocationModal();
  initPatientAndBookingSection();
  initServicesList();
  initStaffList();
  initEquipmentList();
  initStickyBar();
  initFleetSection();
  initReportsSection();
  initCatalogSection();
  initUserProfileSection();
  initActionModals();
  initLegalAndAccessibilityControls();
  initSupabaseIntegration();
  initMobileAuth();
  initPaymentReturnHandler();
  initCustomerBookingModule(state);

  // Initial calculation and map render
  calculateAll();
  initMiniLeafletMap();
  calculateMultiLegRoute(true);

  // Deep link support (e.g. ?step=2 for direct service package view)
  const urlParams = new URLSearchParams(window.location.search);
  const initialStep = parseInt(urlParams.get('step'), 10);
  if (initialStep && initialStep >= 1 && initialStep <= 3) {
    switchCalcStep(initialStep);
  }
});

/* =========================================================================
   3. THEME TOGGLE (LIGHT MEDICAL DEFAULT VS DARK)
   ========================================================================= */
function initTheme() {
  const themeBtn = document.getElementById('themeToggleBtn');
  const icon = document.getElementById('themeToggleIcon');

  const savedTheme = localStorage.getItem('amc_theme') || 'light';
  document.documentElement.setAttribute('data-theme', savedTheme);
  if (icon) icon.textContent = savedTheme === 'dark' ? '☀️' : '🌙';

  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      playClickSound();
      const current = document.documentElement.getAttribute('data-theme') || 'light';
      const next = current === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('amc_theme', next);
      if (icon) icon.textContent = next === 'dark' ? '☀️' : '🌙';
    });
  }
}

/* =========================================================================
   4. BRANCH DROPDOWN (HQ KOK LANAS, CAWANGAN RAUB, JELI, MACHANG, ETC.)
   ========================================================================= */
function initBranchDropdown() {
  const btn = document.getElementById('branchSelectBtn');
  const menu = document.getElementById('branchDropdownMenu');
  const items = document.querySelectorAll('.branch-item');

  if (btn && menu) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      playClickSound();
      menu.classList.toggle('show');
    });

    document.addEventListener('click', () => {
      menu.classList.remove('show');
    });

    items.forEach(item => {
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        playClickSound();
        const hubKey = item.dataset.hub;
        items.forEach(i => i.classList.remove('active'));
        item.classList.add('active');
        menu.classList.remove('show');

        switchBranch(hubKey);
      });
    });
  }
}

function initFontDropdown() {
  const btn = document.getElementById('fontSizeToggleBtn');
  const menu = document.getElementById('headerFontMenu');
  const profileCard = document.querySelector('.header-profile-card');
  const signOutBtn = document.getElementById('mobileHeaderSignOutBtn');

  if (btn && menu) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      playClickSound();
      menu.classList.toggle('show');
    });

    document.addEventListener('click', () => {
      menu.classList.remove('show');
    });

    if (profileCard) {
      profileCard.addEventListener('click', () => {
        menu.classList.remove('show');
      });
    }

    if (signOutBtn) {
      signOutBtn.addEventListener('click', () => {
        menu.classList.remove('show');
      });
    }
  }
}

function switchBranch(hubKey) {
  if (hubKey === 'raub') {
    state.currentHub = HUBS.RAUB;
    state.originCoords = HUBS.RAUB.coords;
    if (!state.pickupPresetId || state.pickupPresetId.startsWith('kediaman_kb') || state.pickupPresetId.startsWith('kediaman_koklanas')) {
      state.pickupPresetId = 'kediaman_raub';
      state.pickupName = 'Bandar Raub';
      state.pickupAddress = 'Bandar Raub, 27600 Raub, Pahang Darul Makmur';
      state.pickupCoords = [3.7899, 101.8570];
      state.selectedDestId = 'h_raub';
      state.destinationName = 'Hospital Raub';
      state.destinationCoords = [3.7915, 101.8590];
    }
  } else if (hubKey === 'kok_lanas') {
    state.currentHub = HUBS.KOK_LANAS;
    state.originCoords = HUBS.KOK_LANAS.coords;
    if (!state.pickupPresetId || state.pickupPresetId.startsWith('kediaman_raub')) {
      state.pickupPresetId = 'kediaman_kb';
      state.pickupName = 'Bandar Kota Bharu';
      state.pickupAddress = 'Bandar Kota Bharu, 15000 Kota Bharu, Kelantan';
      state.pickupCoords = [6.1248, 102.2544];
      state.selectedDestId = 'hrpz';
      state.destinationName = 'Hospital Raja Perempuan Zainab II';
      state.destinationCoords = [6.1256, 102.2482];
    }
  } else {
    const customBranch = OTHER_BRANCHES.find(b => b.id === hubKey);
    if (customBranch) {
      state.currentHub = {
        id: customBranch.id,
        name: customBranch.name,
        shortName: customBranch.name.replace('Al-Farhain Medical Center (Cawangan ', '').replace(')', ''),
        state: customBranch.state,
        coords: customBranch.coords,
        ambulancePlate: 'AMC 7606',
        primaryDriver: 'Kru Bertugas Al-Farhain',
        contactNumber: '013-914 7606',
        address: `${customBranch.name}, ${customBranch.state}`
      };
      state.originCoords = customBranch.coords;
    }
  }

  // Update labels across all views
  const branchLabel = document.getElementById('activeBranchLabel');
  if (branchLabel) branchLabel.textContent = state.currentHub.shortName;

  const pangkalanName = document.getElementById('displayPangkalanName');
  if (pangkalanName) pangkalanName.textContent = state.currentHub.shortName;

  const pickupName = document.getElementById('displayPickupName');
  if (pickupName) pickupName.textContent = state.pickupName;

  const destName = document.getElementById('displayDestName');
  if (destName) destName.textContent = state.destinationName;

  // Fleet View updates
  const fleetSubtitle = document.getElementById('fleetSubtitleLocation');
  if (fleetSubtitle) fleetSubtitle.textContent = `📍 ${state.currentHub.shortName}`;

  const fleetPlate = document.getElementById('fleetAmbulancePlate');
  if (fleetPlate) fleetPlate.textContent = state.currentHub.ambulancePlate;

  const fleetBranch = document.getElementById('fleetAmbulanceBranch');
  if (fleetBranch) fleetBranch.textContent = `📍 ${state.currentHub.shortName}`;

  // Recalculate Multi-Leg Route dynamically from new starting hub
  calculateMultiLegRoute(true);
}

/* =========================================================================
   ROUTING & MULTI-LEG DISTANCE ENGINE
   Leg 1: Starting Hub (Kok Lanas / Raub) ➔ Lokasi Pengambilan (Pesakit)
   Leg 2: Lokasi Pengambilan (Pesakit) ➔ Hospital Tujuan
   ========================================================================= */
async function calculateMultiLegRoute(forceRecalc = false) {
  const currentReq = ++routeRequestId;
  state.isCalculatingRoute = true;
  updateRouteCalculationStatus(true);

  const dest2Coords = (state.hasStop4 && state.returnCoords && state.returnCoords.length >= 2)
    ? state.returnCoords
    : null;

  // 1. Instant preliminary calculation using calibrated Haversine road formula
  const fastLeg1 = haversineKm(state.originCoords, state.pickupCoords, 1.28);
  const fastLeg2 = haversineKm(state.pickupCoords, state.destinationCoords, 1.28);
  const fastLeg3 = dest2Coords ? haversineKm(state.destinationCoords, dest2Coords, 1.28) : 0;
  const fastTotal = Math.round((fastLeg1 + fastLeg2 + fastLeg3) * 10) / 10;

  // If we don't have real road geometry yet, set fast values immediately
  if (!state.isRealRoad || forceRecalc) {
    state.leg1Km = fastLeg1;
    state.leg1DurationMin = estimateDurationMin(fastLeg1);
    state.leg2Km = fastLeg2;
    state.leg2DurationMin = estimateDurationMin(fastLeg2);
    state.leg3Km = fastLeg3;
    state.leg3DurationMin = dest2Coords ? estimateDurationMin(fastLeg3) : 0;
    state.distanceKm = fastTotal;
    state.totalDurationMin = estimateDurationMin(fastTotal);
    calculateAll();
  }

  // 2. Fetch high-precision road route via OSRM
  try {
    const route = await fetchRoadRoute(state.originCoords, state.pickupCoords, state.destinationCoords, dest2Coords);

    // Guard against race conditions if user clicked again while fetching
    if (currentReq !== routeRequestId) return;

    state.leg1Km = route.leg1Km;
    state.leg1DurationMin = route.leg1DurationMin;
    state.leg2Km = route.leg2Km;
    state.leg2DurationMin = route.leg2DurationMin;
    state.leg3Km = route.hasLeg3 ? route.leg3Km : 0;
    state.leg3DurationMin = route.hasLeg3 ? route.leg3DurationMin : 0;
    state.distanceKm = route.totalKm;
    state.totalDurationMin = route.totalDurationMin;
    state.isRealRoad = route.isRealRoad;
    state.routeGeometry = route.fullGeometry;
    state.leg1Geometry = route.leg1Geometry;
    state.leg2Geometry = route.leg2Geometry;
    state.leg3Geometry = route.hasLeg3 ? route.leg3Geometry : null;
  } catch (err) {
    console.warn('[Routing] Failed to fetch live road route:', err);
  } finally {
    if (currentReq === routeRequestId) {
      state.isCalculatingRoute = false;
      updateRouteCalculationStatus(false);
      calculateAll();
      updateMapMarkers();
    }
  }
}

function updateRouteCalculationStatus(isCalculating) {
  const badge = document.getElementById('mapRoutingStatusBadge');
  const text = document.getElementById('mapRoutingStatusText');
  if (badge) {
    badge.classList.toggle('calculating', isCalculating);
  }
  if (text) {
    text.textContent = isCalculating
      ? 'Mengira laluan jalan raya...'
      : (state.isRealRoad ? 'Laluan Jalan Raya Sebenar' : 'Anggaran Rangkaian Jalan');
  }
}

/* =========================================================================
   5. NAVIGATION TABS (DISPATCH, FLEET, REPORTS, KATALOG)
   ========================================================================= */
function initNavigationTabs() {
  const dockButtons = document.querySelectorAll('.dock-tab-item');
  const sections = document.querySelectorAll('.view-section');
  const stepperContainer = document.getElementById('dispatchStepperContainer');
  const stickyBar = document.getElementById('stickyStepActionBar');

  dockButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      playClickSound();
      const targetId = btn.dataset.tab;

      dockButtons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      sections.forEach(s => {
        s.classList.toggle('active', s.id === targetId);
      });

      state.activeTab = targetId;

      // Show stepper & sticky bar ONLY in Dispatch view
      const isDispatch = targetId === 'calculator-view';
      if (stepperContainer) stepperContainer.style.display = isDispatch ? 'block' : 'none';

      if (stickyBar) {
        const showSticky = isDispatch && state.calcStep === 2;
        stickyBar.style.display = showSticky ? 'flex' : 'none';
      }

      // Refresh maps if switching to dispatch or tugasan
      if (isDispatch) {
        setTimeout(() => {
          if (state.step1Mode === 'lokasi' && miniMap) miniMap.invalidateSize();
          if (state.step1Mode === 'peta' && fullMap) fullMap.invalidateSize();
        }, 150);
      } else if (targetId === 'customer-bookings-view') {
        loadAndRenderCustomerBookings();
      } else if (targetId === 'driver-view') {
        setTimeout(() => {
          initTugasanMissionMap();
        }, 150);
      } else if (targetId === 'profile-view') {
        renderUserProfileDetails();
        renderUserProfileRecords();
      }
    });
  });
}

let tugasanMap = null;
function initTugasanMissionMap() {
  const container = document.getElementById('tugasanMapCanvas');
  if (!container) return;

  if (tugasanMap) {
    tugasanMap.resize();
    return;
  }

  const startCoords = [6.1254, 102.2381]; // Kota Bharu
  const endCoords = [6.1265, 102.2464];   // HRPZ II

  const routePoints = [
    startCoords,
    [6.1245, 102.2415],
    [6.1255, 102.2440],
    endCoords
  ];

  tugasanMap = createAmcMap('tugasanMapCanvas', {
    zoom: 14,
    center: startCoords,
    interactive: true,
    showNavigation: false,
    showAttribution: false
  });

  tugasanMap.setRoute('tugasanRoute', routePoints, {
    color: '#C61E2F',
    width: 5,
    opacity: 0.95,
    autoFit: false
  });

  tugasanMap.addOrUpdateMarker('ambTugasan', {
    coords: startCoords,
    customHtml: `<div style="background:#C61E2F;color:#fff;border-radius:50%;width:34px;height:34px;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 10px rgba(198,30,47,0.45);border:2px solid #fff;font-size:16px;">🚑</div>`
  });

  tugasanMap.addOrUpdateMarker('hospTugasan', {
    coords: endCoords,
    customHtml: `<div style="background:#1E293B;color:#fff;border-radius:50%;width:30px;height:30px;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 8px rgba(0,0,0,0.3);border:2px solid #fff;font-size:14px;">🏥</div>`
  });

  tugasanMap.fitBounds(routePoints, { top: 25, bottom: 25, left: 25, right: 25 });

  // Attach button action handlers
  const btnNav = document.getElementById('btnTugasanOpenNav');
  const btnFloatingNav = document.getElementById('btnLaunchTugasanNav');
  const launchNav = () => {
    playClickSound();
    window.open('https://www.google.com/maps/dir/?api=1&destination=6.1265,102.2464&destination_place_id=HRPZ+II', '_blank');
  };
  if (btnNav) btnNav.onclick = launchNav;
  if (btnFloatingNav) btnFloatingNav.onclick = launchNav;

  const btnArrived = document.getElementById('btnTugasanArrivedHospital');
  if (btnArrived) {
    btnArrived.onclick = () => {
      playSuccessChime();
      alert('Ambulans telah tiba di Hospital HRPZ II. Sila teruskan ke serahan pesakit.');
    };
  }

  const btnReroute = document.getElementById('btnTugasanReportReroute');
  if (btnReroute) {
    btnReroute.onclick = () => {
      playClickSound();
      alert('Pusat Operasi HQ telah dimaklumkan tentang pertukaran laluan.');
    };
  }
}

/* =========================================================================
   6. SEGMENTED SWITCH: [ 📍 Lokasi ] [ 🗺️ Peta ] (STEP 1)
   ========================================================================= */
function initModeSegmentedSwitch() {
  const btnLokasi = document.getElementById('btnModeLokasi');
  const btnPeta = document.getElementById('btnModePeta');
  const contentLokasi = document.getElementById('step1LokasiModeContent');
  const contentPeta = document.getElementById('step1PetaModeContent');
  const miniMapBox = document.getElementById('miniMapContainer');
  const btnUseRoute = document.getElementById('btnUseThisRoute');

  function setMode(mode) {
    state.step1Mode = mode;
    if (btnLokasi) btnLokasi.classList.toggle('active', mode === 'lokasi');
    if (btnPeta) btnPeta.classList.toggle('active', mode === 'peta');

    if (contentLokasi) contentLokasi.style.display = mode === 'lokasi' ? 'block' : 'none';
    if (contentPeta) contentPeta.style.display = mode === 'peta' ? 'block' : 'none';

    if (mode === 'peta') {
      initFullLeafletMap();
      setTimeout(() => {
        if (fullMap) fullMap.invalidateSize();
      }, 150);
    } else {
      setTimeout(() => {
        if (miniMap) miniMap.invalidateSize();
      }, 150);
    }
  }

  if (btnLokasi) btnLokasi.addEventListener('click', () => { playClickSound(); setMode('lokasi'); });
  if (btnPeta) btnPeta.addEventListener('click', () => { playClickSound(); setMode('peta'); });
  if (miniMapBox) miniMapBox.addEventListener('click', () => { playClickSound(); setMode('peta'); });

  if (btnUseRoute) {
    btnUseRoute.addEventListener('click', () => {
      playSuccessChime();
      setMode('lokasi');
      switchCalcStep(2);
    });
  }
}

/* =========================================================================
   7. DISPATCH 5-STEP TRACKER CONTROLLER
   ========================================================================= */
function syncPatientInfoFromDom() {
  const nameEl = document.getElementById('patientNameInput');
  const phoneEl = document.getElementById('patientPhoneInput');
  const ageEl = document.getElementById('patientAgeInput');
  const genderEl = document.getElementById('patientGenderSelect');
  const specEl = document.getElementById('specificDiseaseInput');
  const standbyEl = document.getElementById('standbyEventNameInput');
  const schedEl = document.getElementById('customerScheduledDateTime');

  if (nameEl) state.patientInfo.name = nameEl.value.trim();
  if (phoneEl) state.patientInfo.phone = phoneEl.value.trim();
  if (ageEl) {
    const parsed = parseInt(ageEl.value, 10);
    state.patientInfo.age = Number.isNaN(parsed) ? '' : parsed;
  }
  if (genderEl) state.patientInfo.gender = genderEl.value;
  if (specEl) state.patientInfo.specificDisease = specEl.value.trim();
  if (standbyEl) state.standbyEventName = standbyEl.value.trim();
  if (schedEl && state.scheduleType === 'scheduled' && schedEl.value) {
    state.scheduledDateTime = schedEl.value;
  }
}

function validateStep1BeforeNext() {
  syncPatientInfoFromDom();
  const banner = document.getElementById('step1ValidationBanner');
  const showErr = (msg, targetId, focusableId = targetId) => {
    if (banner) {
      banner.textContent = `⚠️ ${msg}`;
      banner.style.display = 'block';
    } else {
      alert(msg);
    }
    const scrollTarget = document.getElementById(targetId);
    if (scrollTarget) scrollTarget.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const focusEl = document.getElementById(focusableId || targetId);
    if (focusEl && typeof focusEl.focus === 'function') focusEl.focus({ preventScroll: true });
    return false;
  };

  if (banner) banner.style.display = 'none';

  const patientNameVal = (state.patientInfo?.name || '').trim();
  const patientPhoneVal = (state.patientInfo?.phone || '').trim();
  const patientAgeVal = Number(state.patientInfo?.age);

  if (!patientNameVal) return showErr('Sila lengkapkan nama penuh pesakit.', 'patientNameInput');
  if (patientPhoneVal.replace(/\D/g, '').length < 9) {
    return showErr('Sila masukkan nombor telefon yang sah supaya krew boleh menghubungi anda.', 'patientPhoneInput');
  }
  if (!(patientAgeVal >= 1 && patientAgeVal <= 120)) {
    return showErr('Sila masukkan umur pesakit antara 1 hingga 120 tahun.', 'patientAgeInput');
  }
  if (!state.patientInfo?.gender) return showErr('Sila pilih jantina pesakit.', 'patientGenderSelect');
  if (!state.patientInfo?.mobility) {
    return showErr('Sila pilih status mobiliti pesakit (Walking, Wheelchair atau Stretcher).', 'mobilityPillsContainer', '');
  }
  if (
    (state.patientInfo.mobility === 'Wheelchair' || state.patientInfo.mobility === 'Stretcher') &&
    (!state.patientInfo.chronicDiseases || state.patientInfo.chronicDiseases.length === 0) &&
    !(state.patientInfo.specificDisease || '').trim()
  ) {
    return showErr(
      'Untuk pesakit Wheelchair / Stretcher, sila pilih penyakit kronik (atau "Tiada Penyakit Kronik") atau nyatakan keadaan khusus pesakit.',
      'mobilityConditionSlidePanel',
      'specificDiseaseInput'
    );
  }
  if (state.bookingType === 'event_standby' && !(state.standbyEventName || '').trim()) {
    return showErr('Sila masukkan nama acara untuk tempahan standby.', 'standbyEventNameInput');
  }
  if (state.scheduleType === 'scheduled') {
    if (!state.scheduledDateTime) {
      return showErr('Sila pilih tarikh dan masa jadual pengambilan.', 'customerScheduledDateTime');
    }
    const schedTime = new Date(state.scheduledDateTime).getTime();
    if (isNaN(schedTime) || schedTime < Date.now() - (5 * 60 * 1000)) {
      return showErr('Masa jadual perjalanan tidak boleh pada waktu lampau.', 'customerScheduledDateTime');
    }
  }
  return true;
}

function initDispatchStepper() {
  const nodeButtons = document.querySelectorAll('.stepper-node-item');
  const btnContinue1 = document.getElementById('btnContinueToCategory');

  nodeButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const step = parseInt(btn.dataset.step, 10);
      if (step > 1 && state.calcStep === 1 && !validateStep1BeforeNext()) return;
      switchCalcStep(step);
    });
  });

  if (btnContinue1) {
    btnContinue1.addEventListener('click', () => {
      if (!validateStep1BeforeNext()) return;
      playClickSound();
      switchCalcStep(2);
    });
  }
}

function switchCalcStep(stepNum) {
  stepNum = Math.max(1, Math.min(3, stepNum));
  state.calcStep = stepNum;

  // 1. Toggle Step Pages (1: Lokasi, 2: Kategori, 3: Invois)
  const pages = document.querySelectorAll('.calc-step-page');
  pages.forEach(p => {
    const s = parseInt(p.dataset.step, 10);
    p.classList.toggle('active', s === stepNum);
  });

  // 2. Update Stepper Header
  const nodeButtons = document.querySelectorAll('.stepper-node-item');
  nodeButtons.forEach(btn => {
    const s = parseInt(btn.dataset.step, 10);
    const circle = btn.querySelector('.node-circle');
    btn.classList.remove('active', 'completed');

    if (s === stepNum) {
      btn.classList.add('active');
      circle.textContent = s;
    } else if (s < stepNum) {
      btn.classList.add('completed');
      circle.textContent = '✓';
    } else {
      circle.textContent = s;
    }
  });

  // 3. Update Progress Bar Fill Width for 3 steps
  const progressFill = document.getElementById('stepperProgressFill');
  if (progressFill) {
    const widths = { 1: '15%', 2: '50%', 3: '100%' };
    progressFill.style.width = widths[stepNum] || '15%';
  }

  // 4. Update Sticky Action Bar (visible on Step 2: Kategori / Jenis Perkhidmatan)
  const stickyBar = document.getElementById('stickyStepActionBar');
  if (stickyBar) {
    const isDispatch = state.activeTab === 'calculator-view';
    stickyBar.style.display = (isDispatch && stepNum === 2) ? 'flex' : 'none';
  }

  // 5. Scroll container to top
  const phoneContent = document.getElementById('phoneContent');
  if (phoneContent) {
    phoneContent.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // Map resizing if returning to step 1
  if (stepNum === 1) {
    setTimeout(() => {
      if (state.step1Mode === 'lokasi' && miniMap) miniMap.invalidateSize();
      if (state.step1Mode === 'peta' && fullMap) fullMap.invalidateSize();
    }, 150);
  }
}

/* =========================================================================
   7.B. BOOKING SECTION & PATIENT INFORMATION CONTROLLER
   ========================================================================= */
function initPatientAndBookingSection() {
  const btnRegular = document.getElementById('btnBookingTypeRegular');
  const btnStandby = document.getElementById('btnBookingTypeStandby');
  const standbyOptions = document.getElementById('standbyEventOptionsBox');
  const standbyDuration = document.getElementById('standbyDurationSelect');
  const standbyEventName = document.getElementById('standbyEventNameInput');

  const patientName = document.getElementById('patientNameInput');
  const patientAge = document.getElementById('patientAgeInput');
  const patientGender = document.getElementById('patientGenderSelect');
  const mobilityPills = document.querySelectorAll('.mobility-pill-btn');

  // Booking Type Toggle (Regular vs Standby Event)
  function setBookingType(type) {
    state.bookingType = type;
    if (btnRegular) btnRegular.classList.toggle('active', type === 'regular_trip');
    if (btnStandby) btnStandby.classList.toggle('active', type === 'event_standby');
    if (standbyOptions) standbyOptions.style.display = type === 'event_standby' ? 'block' : 'none';
    updatePatientSummaryBadges();
    calculateAll();
  }

  if (btnRegular) {
    btnRegular.addEventListener('click', () => {
      playClickSound();
      setBookingType('regular_trip');
    });
  }

  if (btnStandby) {
    btnStandby.addEventListener('click', () => {
      playClickSound();
      setBookingType('event_standby');
    });
  }

  if (standbyDuration) {
    standbyDuration.addEventListener('change', (e) => {
      state.standbyDurationHours = parseInt(e.target.value, 10) || 4;
      updatePatientSummaryBadges();
      calculateAll();
    });
  }

  if (standbyEventName) {
    const syncStandby = (e) => {
      state.standbyEventName = e.target.value.trim();
    };
    standbyEventName.addEventListener('input', syncStandby);
    standbyEventName.addEventListener('change', syncStandby);
  }

  // Patient Info Inputs (bind both input & change for iOS/Android autofill compatibility)
  if (patientName) {
    const syncName = (e) => {
      state.patientInfo.name = e.target.value.trim();
      updatePatientSummaryBadges();
    };
    patientName.addEventListener('input', syncName);
    patientName.addEventListener('change', syncName);
  }

  if (patientAge) {
    const syncAge = (e) => {
      state.patientInfo.age = parseInt(e.target.value, 10) || '';
      updatePatientSummaryBadges();
    };
    patientAge.addEventListener('input', syncAge);
    patientAge.addEventListener('change', syncAge);
  }

  if (patientGender) {
    patientGender.addEventListener('change', (e) => {
      state.patientInfo.gender = e.target.value;
      updatePatientSummaryBadges();
    });
  }

  // Contact phone: pre-filled only from the signed-in account, never from a placeholder
  const patientPhoneField = document.getElementById('patientPhoneInput');
  if (patientPhoneField) {
    const savedPhone = String(getStoredUserProfile()?.user_metadata?.phone || '').trim();
    if (savedPhone && !patientPhoneField.value) {
      patientPhoneField.value = savedPhone;
      state.patientInfo.phone = savedPhone;
    }
    const syncPhone = (e) => {
      state.patientInfo.phone = e.target.value.trim();
    };
    patientPhoneField.addEventListener('input', syncPhone);
    patientPhoneField.addEventListener('change', syncPhone);
  }

  const condSlidePanel = document.getElementById('mobilityConditionSlidePanel');
  const condTitle = document.getElementById('mobilityConditionTitle');
  const condSubtitle = document.getElementById('mobilityConditionSubtitle');
  const condReqBadge = document.getElementById('mobilityConditionReqBadge');
  const chronicChips = document.querySelectorAll('.chronic-chip-btn');
  const specificDiseaseField = document.getElementById('specificDiseaseInput');

  const MOBILITY_PROMPTS = {
    Stretcher: {
      title: '🛏️ Keadaan Kesihatan Pesakit Usungan (Stretcher)',
      sub: 'Sila pilih penyakit kronik dan nyatakan keadaan khusus supaya ambulans & alatan sesuai disediakan.',
      badge: 'Wajib untuk Stretcher',
      placeholder: 'Cth: Pesakit strok terlantar, perlu sokongan oksigen 3L/min atau pemindahan katil ke katil...',
      priority: true
    },
    Wheelchair: {
      title: '🧑‍🦽 Keadaan Kesihatan Pesakit Kerusi Roda (Wheelchair)',
      sub: 'Sila pilih penyakit kronik biasa dan nyatakan keperluan khusus (cth: dialisis / pasca bedah).',
      badge: 'Penting untuk Wheelchair',
      placeholder: 'Cth: Pesakit dialisis berkerusi roda, lemah sebelah badan, perlu bantuan naik tangga...',
      priority: true
    },
    Walking: {
      title: '🚶 Maklumat Penyakit Kronik & Keadaan Khusus',
      sub: 'Pilih penyakit kronik biasa (jika ada) atau nyatakan keperluan khusus pesakit.',
      badge: 'Pilihan',
      placeholder: 'Cth: Pesakit boleh berjalan dengan pengawasan, hadir temu janji susulan klinik...',
      priority: false
    }
  };

  function openMobilityConditionDrawer(mobilityVal) {
    if (!condSlidePanel) return;
    const cfg = MOBILITY_PROMPTS[mobilityVal] || MOBILITY_PROMPTS.Walking;
    condSlidePanel.classList.add('is-open');
    condSlidePanel.classList.toggle('is-priority', Boolean(cfg.priority));
    condSlidePanel.setAttribute('aria-hidden', 'false');
    if (condTitle) condTitle.textContent = cfg.title;
    if (condSubtitle) condSubtitle.textContent = cfg.sub;
    if (condReqBadge) condReqBadge.textContent = cfg.badge;
    if (specificDiseaseField) specificDiseaseField.placeholder = cfg.placeholder;
  }

  // Mobility Pills
  mobilityPills.forEach(pill => {
    pill.addEventListener('click', () => {
      playClickSound();
      mobilityPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      const mobilityVal = pill.dataset.mobility;
      state.patientInfo.mobility = mobilityVal;
      openMobilityConditionDrawer(mobilityVal);
      updatePatientSummaryBadges();
    });
  });

  // Chronic Disease Chips (multi-select with exclusive 'Tiada Penyakit Kronik')
  chronicChips.forEach(chip => {
    chip.addEventListener('click', () => {
      playClickSound();
      const disease = chip.dataset.disease;
      const isExclusive = chip.dataset.exclusive === 'true';
      let current = [...(state.patientInfo.chronicDiseases || [])];

      if (isExclusive) {
        current = current.includes(disease) ? [] : [disease];
      } else {
        current = current.filter(d => d !== 'Tiada Penyakit Kronik');
        if (current.includes(disease)) {
          current = current.filter(d => d !== disease);
        } else {
          current.push(disease);
        }
      }

      state.patientInfo.chronicDiseases = current;
      chronicChips.forEach(btn => {
        btn.classList.toggle('active', current.includes(btn.dataset.disease));
      });
      updatePatientSummaryBadges();
    });
  });

  if (specificDiseaseField) {
    const syncSpec = (e) => {
      state.patientInfo.specificDisease = e.target.value.trim();
      updatePatientSummaryBadges();
    };
    specificDiseaseField.addEventListener('input', syncSpec);
    specificDiseaseField.addEventListener('change', syncSpec);
  }

  function updatePatientSummaryBadges() {
    const invPatientName = document.getElementById('invSummaryPatientName');
    if (invPatientName) invPatientName.textContent = state.patientInfo.name || '\u2014';

    const invPatientAgeGender = document.getElementById('invSummaryPatientAgeGender');
    if (invPatientAgeGender) invPatientAgeGender.textContent = state.patientInfo.age ? `${state.patientInfo.age} Tahun (${state.patientInfo.gender || '\u2014'})` : '\u2014';

    const invMobilityBadge = document.getElementById('invSummaryMobilityBadge');
    if (invMobilityBadge) {
      const mobIcons = { Walking: '🚶', Wheelchair: '🧑‍🦽', Stretcher: '🛏️' };
      invMobilityBadge.textContent = state.patientInfo.mobility
        ? `${mobIcons[state.patientInfo.mobility] || ''} MOBILITI: ${state.patientInfo.mobility.toUpperCase()}`
        : 'MOBILITI: BELUM DIPILIH';
    }

    const invConditionEl = document.getElementById('invSummaryPatientCondition');
    if (invConditionEl) {
      const { summaryLine } = formatPatientClinicalSummary(state.patientInfo);
      invConditionEl.textContent = summaryLine || 'Belum dinyatakan';
    }

    const invBookingTypeBadge = document.getElementById('invSummaryBookingTypeBadge');
    if (invBookingTypeBadge) {
      invBookingTypeBadge.textContent = state.bookingType === 'event_standby'
        ? `🎪 STANDBY EVENT (${state.standbyDurationHours} JAM)`
        : '🚑 REGULAR TRIP';
    }
  }

  // Render the summary from the (empty) state so no stale demo text is shown
  updatePatientSummaryBadges();

  // Emergency direct call sound effect
  const loginEmergencyBtn = document.getElementById('loginEmergencyDirectCall');
  if (loginEmergencyBtn) {
    loginEmergencyBtn.addEventListener('click', () => {
      playEmergencyAlertSiren();
    });
  }
}

/* =========================================================================
   8. STICKY ACTION BAR NAVIGATION (STEP 2: KATEGORI / JENIS PERKHIDMATAN)
   ========================================================================= */
function initStickyBar() {
  const btnPrev = document.getElementById('btnStickyPrev');
  const btnNext = document.getElementById('btnStickyNext');
  const btnBack2 = document.getElementById('btnBackToStep2');

  if (btnPrev) {
    btnPrev.addEventListener('click', () => {
      playClickSound();
      switchCalcStep(state.calcStep - 1);
    });
  }

  if (btnNext) {
    btnNext.addEventListener('click', () => {
      playClickSound();
      switchCalcStep(state.calcStep + 1);
    });
  }

  if (btnBack2) {
    btnBack2.addEventListener('click', () => {
      playClickSound();
      switchCalcStep(2);
    });
  }
}

/* =========================================================================
   9. CALCULATION ENGINE
   ========================================================================= */
function calculateAll() {
  const quote = calculateBookingQuotation({
    distanceKm: state.distanceKm,
    servicePackage: state.selectedPackage,
    tripType: state.selectedPackage || state.selectedTripType,
    assistancePackage: state.selectedAssistance,
    equipmentQuantities: state.equipmentQuantities,
    isEventStandby: state.bookingType === 'event_standby',
    standbyHours: state.standbyDurationHours
  });

  const baseFare = quote.transport.baseFare;
  const extraKm = quote.transport.extraKm;
  const extraKmRate = quote.transport.extraKmRate;
  const extraDistanceFee = quote.transport.extraDistanceFee;
  const step1BaseTotal = quote.transport.totalTransportFare;
  const staffFee = quote.staffFee;
  const equipTotal = quote.equipmentTotal;
  const grandTotal = quote.grandTotal;
  const totalKm = state.distanceKm;

  // Persist pricing properties on application state
  state.baseFare = baseFare;
  state.extraKm = extraKm;
  state.extraKmRate = extraKmRate;
  state.extraDistanceFee = extraDistanceFee;
  state.staffFee = staffFee;
  state.equipmentTotal = equipTotal;
  state.grandTotal = grandTotal;

  // UPDATE DOM ELEMENTS:

  // Step 1: Distance and Base Fare Display
  const distSplit = document.getElementById('displayDistanceSplit');
  if (distSplit) {
    if (state.bookingType === 'event_standby') {
      distSplit.textContent = `Pakej Acara: ${state.standbyDurationHours} Jam`;
    } else if (state.hasStop4) {
      distSplit.textContent = `${state.leg1Km.toFixed(1)} km + ${state.leg2Km.toFixed(1)} km + ${state.leg3Km.toFixed(1)} km`;
    } else {
      distSplit.textContent = `${state.leg1Km.toFixed(1)} km + ${state.leg2Km.toFixed(1)} km`;
    }
  }

  const totalKmEl = document.getElementById('displayTotalKm');
  if (totalKmEl) totalKmEl.textContent = `${totalKm.toFixed(1)} km`;

  const formulaEl = document.getElementById('displayEstimateFormula');
  if (formulaEl) {
    if (state.bookingType === 'event_standby') {
      formulaEl.textContent = `Standby ${state.standbyDurationHours} Jam (Ambulans + Krew EMT di lokasi acara)`;
    } else {
      formulaEl.textContent = `RM${baseFare.toFixed(0)} + (${extraKm.toFixed(1)} km × RM${extraKmRate.toFixed(0)}) Kadar asas + jarak tambahan`;
    }
  }

  const step1PriceEl = document.getElementById('displayStep1Price');
  if (step1PriceEl) step1PriceEl.textContent = `RM${step1BaseTotal.toFixed(2)}`;

  // Step 1 Peta view labels with dynamic route endpoints and driving durations
  const leg1Label = document.getElementById('mapLeg1Label');
  if (leg1Label) leg1Label.textContent = `${state.currentHub.shortName} ➔ ${state.pickupName}`;

  const leg1KmEl = document.getElementById('mapLeg1Km');
  if (leg1KmEl) leg1KmEl.textContent = `${state.leg1Km.toFixed(1)} km (~${state.leg1DurationMin} min)`;

  const leg2Label = document.getElementById('mapLeg2Label');
  if (leg2Label) leg2Label.textContent = `${state.pickupName} ➔ ${state.destinationName}`;

  const leg2KmEl = document.getElementById('mapLeg2Km');
  if (leg2KmEl) leg2KmEl.textContent = `${state.leg2Km.toFixed(1)} km (~${state.leg2DurationMin} min)`;

  // Step 1 Peta Leg 3
  const mapLeg3Row = document.getElementById('mapLeg3Row');
  const leg3Label = document.getElementById('mapLeg3Label');
  const leg3KmEl = document.getElementById('mapLeg3Km');
  if (mapLeg3Row) {
    mapLeg3Row.style.display = state.hasStop4 ? 'flex' : 'none';
  }
  if (leg3Label && state.hasStop4) {
    const returnPrefix = state.stop4Type === 'return' ? 'Pulang (' + state.returnName + ')' : state.returnName;
    leg3Label.textContent = `${state.destinationName} ➔ ${returnPrefix}`;
  }
  if (leg3KmEl && state.hasStop4) {
    leg3KmEl.textContent = `${state.leg3Km.toFixed(1)} km (~${state.leg3DurationMin} min)`;
  }

  const mapTotalEl = document.getElementById('mapTotalDistanceKm');
  if (mapTotalEl) mapTotalEl.textContent = `${totalKm.toFixed(1)} km (~${state.totalDurationMin} min)`;

  // Sticky Bar estimate updates based on step (matches mockup Kadar asas):
  const stickyAmount = document.getElementById('stickyFareAmount');
  if (stickyAmount) {
    const pkgBase = state.selectedPackage ? state.selectedPackage.baseFare : baseFare;
    stickyAmount.textContent = `RM${pkgBase.toFixed(2)}`;
  }

  // Step 5 Invois summary updates
  const invTotalKm = document.getElementById('invSummaryTotalKm');
  if (invTotalKm) invTotalKm.textContent = `${totalKm.toFixed(1)} km`;

  const invStop1Title = document.getElementById('invSummaryStop1Title');
  if (invStop1Title) invStop1Title.textContent = state.currentHub.shortName;

  const invStop2Title = document.getElementById('invSummaryStop2Title');
  if (invStop2Title) invStop2Title.textContent = state.pickupName;

  const invStop3Title = document.getElementById('invSummaryStop3Title');
  if (invStop3Title) invStop3Title.textContent = state.destinationName;

  // Step 5 Stop 4 update
  const invStop4Row = document.getElementById('invSummaryStop4Row');
  const invStop4Title = document.getElementById('invSummaryStop4Title');
  const invStop4Sub = document.getElementById('invSummaryStop4Sub');
  if (invStop4Row) {
    invStop4Row.style.display = state.hasStop4 ? 'flex' : 'none';
  }
  if (invStop4Title && state.hasStop4) {
    invStop4Title.textContent = state.returnName;
  }
  if (invStop4Sub && state.hasStop4) {
    invStop4Sub.textContent = state.returnAddress || (state.stop4Type === 'return' ? 'Hantar pulang ke kediaman' : 'Fasiliti Perubatan Seterusnya');
  }

  const invGrandTotalEl = document.getElementById('invSummaryGrandTotal');
  if (invGrandTotalEl) invGrandTotalEl.textContent = `RM${grandTotal.toFixed(2)}`;

  // Populate Butiran Kos list in Step 5
  populateCostItems(baseFare, extraKm, extraKmRate, extraDistanceFee, staffFee, equipTotal);

  // Populate Printable Official Invoice Modal
  populatePrintableInvoice(baseFare, extraKm, extraKmRate, extraDistanceFee, staffFee, grandTotal);
}

function populateCostItems(baseFare, extraKm, extraKmRate, extraDistanceFee, staffFee, equipTotal) {
  const container = document.getElementById('costItemsContainer');
  if (!container) return;

  const pkg = state.selectedPackage || SERVICE_PACKAGES[0];

  let html = '';
  if (state.bookingType === 'event_standby') {
    html = `
      <div class="cost-item-row">
        <span>Kadar Acara Standby (${state.standbyDurationHours} Jam) - ${state.standbyEventName || 'Acara / Sukan'}</span>
        <span class="cost-item-price">RM${baseFare.toFixed(2)}</span>
      </div>
    `;
  } else {
    html = `
      <div class="cost-item-row">
        <span>Kadar asas: ${pkg.name} (${BASE_SETTINGS.standardBaseKm.toFixed(0)} km)</span>
        <span class="cost-item-price">RM${baseFare.toFixed(2)}</span>
      </div>
    `;

    if (extraKm > 0) {
      html += `
        <div class="cost-item-row">
          <span>Lebihan jarak (${extraKm.toFixed(1)} km × RM${extraKmRate.toFixed(0)})</span>
          <span class="cost-item-price">RM${extraDistanceFee.toFixed(2)}</span>
        </div>
      `;
    }
  }

  // Display included staff if package specifies staff
  if (pkg.includedStaff && pkg.includedStaff.length > 0) {
    html += `
      <div class="cost-item-row" style="color: #64748B; font-size: 0.85rem;">
        <span>Staf Termasuk (${pkg.includedStaff.join(', ')})</span>
        <span class="cost-item-price" style="color: #10B981; font-weight: 700;">Termasuk</span>
      </div>
    `;
  }

  // Display included equipment summary
  if (pkg.includedEquipment && pkg.includedEquipment.length > 0) {
    html += `
      <div class="cost-item-row" style="color: #64748B; font-size: 0.85rem;">
        <span>Alatan Termasuk (${pkg.includedEquipment.length} jenis alatan)</span>
        <span class="cost-item-price" style="color: #10B981; font-weight: 700;">Termasuk</span>
      </div>
    `;
  }

  if (state.selectedAssistance && state.selectedAssistance.price > 0) {
    html += `
      <div class="cost-item-row">
        <span>Pakej Staf Tambahan: ${state.selectedAssistance.roleTitle}</span>
        <span class="cost-item-price">RM${staffFee.toFixed(2)}</span>
      </div>
    `;
  }

  // Standalone equipment lines if any
  ADDITIONAL_EQUIPMENTS.forEach(eq => {
    const qty = state.equipmentQuantities[eq.id] || 0;
    if (qty > 0) {
      html += `
        <div class="cost-item-row">
          <span>${eq.name.split('(')[0]} × ${qty}</span>
          <span class="cost-item-price">RM${(qty * eq.price).toFixed(2)}</span>
        </div>
      `;
    }
  });

  container.innerHTML = html;
}

/* ---- Patient clinical condition helpers (shared by summary, invoice, receipt & payload) ---- */
function formatMobilityLabel(mobility) {
  const map = {
    Walking: 'Walking (Boleh jalan)',
    Wheelchair: 'Wheelchair (Kerusi roda)',
    Stretcher: 'Stretcher (Usungan baring)'
  };
  return map[mobility] || mobility || '-';
}

function formatPatientClinicalSummary({ mobility = '', chronicDiseases = [], specificDisease = '' } = {}) {
  const chronicList = Array.isArray(chronicDiseases)
    ? chronicDiseases.filter(Boolean)
    : (chronicDiseases ? [String(chronicDiseases)] : []);
  const chronicText = chronicList.length > 0 ? chronicList.join(', ') : 'Tiada / Tidak dinyatakan';
  const specificText = String(specificDisease || '').trim();
  const mobilityText = formatMobilityLabel(mobility);

  const parts = [];
  if (chronicList.length > 0) parts.push(chronicList.join(', '));
  if (specificText) parts.push(`Khusus: ${specificText}`);
  const summaryLine = parts.join(' • ');

  const noteParts = [];
  if (mobility) noteParts.push(`Mobiliti: ${mobilityText}`);
  if (chronicList.length > 0) noteParts.push(`Penyakit Kronik: ${chronicList.join(', ')}`);
  if (specificText) noteParts.push(`Penyakit / Keadaan Khusus: ${specificText}`);

  return {
    mobilityText,
    chronicText,
    specificText,
    summaryLine,
    combinedNotes: noteParts.join(' | ')
  };
}

function extractPatientConditionFromRecord(rec) {
  const cond = rec?.route_snapshot?.patientCondition || {};
  const mobility = cond.mobility || rec?.patientMobility || '';
  const chronicDiseases = Array.isArray(cond.chronicDiseases)
    ? cond.chronicDiseases
    : (Array.isArray(rec?.chronicDiseases) ? rec.chronicDiseases : []);
  const specificDisease = cond.specificDisease || rec?.specificDisease || '';
  return { mobility, chronicDiseases, specificDisease, legacyNotes: rec?.patient_notes || '' };
}

function applyClinicalBlockToInvoice(cond) {
  const section = document.getElementById('invClinicalSection');
  const mobEl = document.getElementById('invPatientMobility');
  const chronicEl = document.getElementById('invChronicDiseases');
  const specRow = document.getElementById('invSpecificDiseaseRow');
  const specEl = document.getElementById('invSpecificDisease');
  if (!section) return;

  const hasMobility = Boolean(cond?.mobility);
  const hasChronic = Array.isArray(cond?.chronicDiseases) ? cond.chronicDiseases.length > 0 : Boolean(cond?.chronicText);
  const specificText = String(cond?.specificDisease || '').trim();
  const legacyNotes = String(cond?.legacyNotes || '').trim();

  if (!hasMobility && !hasChronic && !specificText && !legacyNotes) {
    section.style.display = 'none';
    return;
  }

  section.style.display = 'block';
  const summary = formatPatientClinicalSummary(cond || {});
  if (mobEl) mobEl.textContent = hasMobility ? summary.mobilityText : '-';
  if (chronicEl) chronicEl.textContent = hasChronic ? summary.chronicText : (legacyNotes ? 'Lihat catatan khusus' : 'Tiada / Tidak dinyatakan');

  const specDisplay = specificText || (!hasMobility && !hasChronic ? legacyNotes : '');
  if (specRow && specEl) {
    if (specDisplay) {
      specEl.textContent = specDisplay;
      specRow.style.display = 'block';
    } else {
      specRow.style.display = 'none';
    }
  }
}

/* ---- Receipt (invoice modal): one compact layout for new bookings and history ---- */
function receiptMoney(n) {
  return 'RM ' + (Number(n) || 0).toFixed(2);
}

function receiptLinesHtml(items, included = [], payNote = '') {
  const rows = items.map((i) => `
    <div class="rcpt-line">
      <div class="rcpt-line-main">
        <span class="rcpt-line-label">${escapeHtml(i.label)}</span>
        ${i.detail ? `<span class="rcpt-line-detail">${escapeHtml(i.detail)}</span>` : ''}
      </div>
      <span class="rcpt-line-amt">${receiptMoney(i.amount)}</span>
    </div>`).join('');
  const incl = included.length
    ? `<details class="rcpt-incl"><summary>Termasuk dalam pakej (${included.length} item)</summary><ul>${included.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul></details>`
    : '';
  const pay = payNote ? `<div class="rcpt-paynote">${escapeHtml(payNote)}</div>` : '';
  return rows + incl + pay;
}

function setReceiptStatus(kind, text) {
  const el = document.getElementById('invBadgeStatus');
  if (!el) return;
  el.textContent = text;
  el.className = 'rcpt-status is-' + kind;
  el.removeAttribute('style');
}

function receiptDateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('ms-MY', { dateStyle: 'medium', timeStyle: 'short' });
}

const RECEIPT_STOP_LABELS = { return: 'Pulang', second_dest: 'Destinasi kedua' };

function receiptJourneyLabel(stopType) {
  if (stopType === 'return') return 'Pergi dan pulang';
  if (stopType === 'second_dest') return 'Dua destinasi';
  return 'Sehala';
}

function setReceiptPatient(name, phone) {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('invPatientName', name || '-');
  const phoneText = String(phone || '').trim();
  const phoneRow = document.getElementById('invPatientPhoneRow');
  if (phoneRow) phoneRow.hidden = !phoneText;
  if (phoneText) set('invPatientPhone', phoneText);
  // The name takes the full width when there is no phone beside it.
  document.getElementById('invPatientCell')?.classList.toggle('is-wide', !phoneText);
}

/** Rows without a value are skipped, so the receipt never shows invented details. */
function setReceiptTripDetails(rows) {
  const box = document.getElementById('invTripDetails');
  if (!box) return;
  box.innerHTML = rows
    .filter((r) => r && String(r.v || '').trim())
    .map((r) => `<div${r.wide ? ' class="is-wide"' : ''}><dt class="rcpt-k">${escapeHtml(r.k)}</dt><dd class="rcpt-v${r.muted ? ' is-muted' : ''}">${escapeHtml(r.v)}</dd></div>`)
    .join('');
}

function setReceiptRoute({ pickup, dropoff, stopType, stopName, stopKm, distanceKm, isStandby }) {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('invPickup', pickup || '-');
  set('invDestination', dropoff || '-');
  // A standby has one place: the event venue.
  const sameVenue = isStandby && (!dropoff || String(dropoff).trim() === String(pickup || '').trim());
  set('invPickupLabel', isStandby ? 'Lokasi acara' : 'Dari');
  const destRow = document.getElementById('invDestinationRow');
  if (destRow) destRow.style.display = sameVenue ? 'none' : '';

  const stopRow = document.getElementById('invReturnInfoRow');
  const hasStop = Boolean(stopName);
  if (stopRow) stopRow.style.display = hasStop ? '' : 'none';
  if (hasStop) {
    set('invReturnLabel', RECEIPT_STOP_LABELS[stopType] || 'Hentian seterusnya');
    set('invReturnInfo', stopKm > 0 ? `${stopName} (${stopKm.toFixed(1)} km)` : stopName);
  }

  // A standby booking is charged by hours, so a distance line would mislead.
  const distRow = document.getElementById('invDistanceRow');
  if (distRow) distRow.style.display = isStandby ? 'none' : '';
  if (!isStandby) set('invDistanceKm', `${(Number(distanceKm) || 0).toFixed(1)} km`);
}

function populatePrintableInvoice(baseFare, extraKm, extraKmRate, extraDistanceFee, staffFee, grandTotal) {
  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };
  const isPaid = state.paymentStatus === 'paid';

  const isStandby = state.bookingType === 'event_standby';
  const pkg = state.selectedPackage || SERVICE_PACKAGES[0];
  const user = getStoredUserProfile();

  setReceiptPatient(state.patientInfo.name, state.patientInfo.phone || user?.user_metadata?.phone);
  applyClinicalBlockToInvoice(state.patientInfo);
  setReceiptRoute({
    pickup: state.pickupName,
    dropoff: state.destinationName,
    stopType: state.stop4Type,
    stopName: !isStandby && state.hasStop4 ? state.returnName : '',
    stopKm: Number(state.leg3Km) || 0,
    distanceKm: state.distanceKm,
    isStandby
  });

  const scheduled = state.scheduleType === 'scheduled' && receiptDateTime(state.scheduledDateTime);
  setReceiptTripDetails([
    { k: 'Jenis tempahan', v: isStandby ? 'Standby acara' : 'Perjalanan pesakit' },
    { k: 'Pakej', v: isStandby ? '' : pkg.name },
    { k: 'Acara', v: isStandby ? state.standbyEventName : '' },
    { k: 'Tempoh standby', v: isStandby ? `${state.standbyDurationHours} jam` : '' },
    { k: 'Perjalanan', v: isStandby ? '' : receiptJourneyLabel(state.hasStop4 ? state.stop4Type : '') },
    { k: isStandby ? 'Mula standby' : 'Masa ambil', v: scheduled || 'Segera, selepas diluluskan HQ' },
    { k: 'Cawangan', v: state.currentHub?.name || '' },
    { k: 'Ambulans & pemandu', v: 'Ditetapkan selepas kelulusan HQ', muted: true, wide: true }
  ]);

  const items = [];
  if (state.bookingType === 'event_standby') {
    items.push({
      label: `Pakej Standby Acara (${state.standbyDurationHours} jam)`,
      detail: state.standbyEventName || '',
      amount: baseFare
    });
  } else {
    items.push({
      label: `Kadar asas \u00B7 ${pkg.name}`,
      detail: `Kadar tetap sehingga ${BASE_SETTINGS.standardBaseKm.toFixed(0)} km`,
      amount: baseFare
    });
    if (extraKm > 0) {
      items.push({
        label: 'Caj jarak tambahan',
        detail: `${extraKm.toFixed(1)} km \u00D7 RM ${extraKmRate.toFixed(2)}`,
        amount: extraDistanceFee
      });
    }
  }
  if (staffFee > 0) items.push({ label: 'Caj staf pengiring', amount: staffFee });

  ADDITIONAL_EQUIPMENTS
    .filter((eq) => (state.equipmentQuantities[eq.id] || 0) > 0)
    .forEach((eq) => {
      const qty = state.equipmentQuantities[eq.id];
      items.push({
        label: eq.name,
        detail: `${qty} ${eq.unit} \u00D7 RM ${eq.price.toFixed(2)}`,
        amount: qty * eq.price
      });
    });

  const included = state.bookingType === 'event_standby'
    ? []
    : [...(pkg.includedStaff || []), ...(pkg.includedEquipment || [])];
  const payNote = isPaid
    ? `Dibayar melalui ${({ chip: 'CHIP (FPX / DuitNow / Kad)', qr: 'QR', ewallet: 'e-wallet', bank_transfer: 'pindahan online' })[state.paymentMethod] || 'tunai'}`
    : '';

  const tbody = document.getElementById('invTableBody');
  if (tbody) tbody.innerHTML = receiptLinesHtml(items, included, payNote);

  setText('invGrandTotal', receiptMoney(grandTotal));
  setText('invTotalLabel', isPaid ? 'Jumlah dibayar' : 'Perlu dibayar');

  // The payment buttons belong to a booking that is still unpaid.
  const paymentBox = document.getElementById('invoicePaymentActionBox');
  if (paymentBox) paymentBox.style.display = isPaid ? 'none' : 'block';

  getOrGenerateInvoiceNumber();

  if (isPaid) setReceiptStatus('paid', '\u2713 Telah dibayar');
  else setReceiptStatus('due', 'Menunggu bayaran');

  setText('invDate', receiptDateTime(new Date()));
}

/* =========================================================================
   10. STEP 2: SERVICES SELECTION (SCREEN 02)
   ========================================================================= */
function getActivePackages() {
  try {
    const published = getPublishedServicePackages();
    if (Array.isArray(published) && published.length > 0) {
      return published;
    }
  } catch (err) {
    console.warn('Fallback to static SERVICE_PACKAGES:', err);
  }
  return SERVICE_PACKAGES;
}

function initServicesList() {
  const container = document.getElementById('serviceCardsContainer');
  if (!container) return;

  container.innerHTML = '';

  const packageIcons = {
    'emergency_standard': `
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect x="2" y="7" width="20" height="14" rx="3"></rect>
        <path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"></path>
        <line x1="12" y1="11" x2="12" y2="17"></line>
        <line x1="9" y1="14" x2="15" y2="14"></line>
      </svg>`,
    'non_emergency': `
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M22 12h-4l-3 9L9 3l-3 9H2"></path>
      </svg>`,
    'emergency_inhouse': `
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 21h18M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16"></path>
        <line x1="9" y1="9" x2="15" y2="9"></line>
        <line x1="12" y1="6" x2="12" y2="12"></line>
        <rect x="9" y="16" width="6" height="5"></rect>
      </svg>`,
    'aed_critical': `
      <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" stroke="none">
        <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"></path>
      </svg>`
  };

  const activePackages = getActivePackages();

  activePackages.forEach(pkg => {
    const pkgCode = pkg.code || pkg.id;
    const isSelected = (state.selectedPackage && (state.selectedPackage.id === pkg.id || state.selectedPackage.code === pkgCode || state.selectedPackage.id === pkgCode)) ||
      (!state.selectedPackage && (pkgCode === 'emergency_standard' || pkg.id === 'emergency_standard' || pkg.id === 'pkg-1'));

    if (isSelected && !state.selectedPackage) {
      state.selectedPackage = pkg;
      state.selectedTripType = pkg;
    }

    const card = document.createElement('div');
    card.className = `service-pkg-card ${isSelected ? 'selected' : ''}`;
    card.dataset.id = pkg.id;
    card.dataset.code = pkgCode;

    // Build Equipment Grid HTML (2-column grid with check icons)
    const equipItemsHtml = (pkg.includedEquipment || []).map(item => `
      <div class="pkg-item-row">
        <span class="pkg-check-circle">✓</span>
        <span class="pkg-item-name">${item}</span>
      </div>
    `).join('');

    // Build Staff Box HTML (Omitted completely for Bukan Kecemasan)
    let staffBoxHtml = '';
    if (pkg.includedStaff && pkg.includedStaff.length > 0) {
      staffBoxHtml = `
        <div class="pkg-staff-box">
          <div class="pkg-staff-avatar">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
              <circle cx="12" cy="7" r="4"></circle>
            </svg>
          </div>
          <div class="pkg-staff-info">
            <div class="pkg-staff-label">STAF TERMASUK</div>
            <div class="pkg-staff-value">${pkg.includedStaff.join(', ')}</div>
          </div>
        </div>
      `;
    }

    const iconKey = packageIcons[pkgCode] ? pkgCode : (packageIcons[pkg.id] ? pkg.id : 'emergency_standard');

    card.innerHTML = `
      <div class="pkg-card-header">
        <div class="pkg-header-left">
          <div class="pkg-icon-box">
            ${packageIcons[iconKey] || '🚑'}
          </div>
          <div class="pkg-header-texts">
            <div class="pkg-title">${pkg.name}</div>
            <div class="pkg-price-row">
              <span class="pkg-price-val">RM${Number(pkg.baseFare || 250).toFixed(0)}</span>
              <span class="pkg-price-divider">|</span>
              <span class="pkg-price-sub">Kadar asas</span>
            </div>
          </div>
        </div>
        <div class="pkg-header-right">
          <span class="pkg-selected-badge" style="display: ${isSelected ? 'flex' : 'none'};">✓</span>
          <span class="pkg-chevron-icon">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </span>
        </div>
      </div>

      <div class="pkg-card-body" style="display: ${isSelected ? 'block' : 'none'};">
        <div class="pkg-example-cases">${pkg.exampleCases || ''}</div>
        <div class="pkg-body-divider"></div>
        <div class="pkg-section-title">ALATAN TERMASUK</div>
        <div class="pkg-equipment-grid">
          ${equipItemsHtml}
        </div>
        ${staffBoxHtml}
      </div>
    `;

    card.addEventListener('click', () => {
      playClickSound();

      // Set selected package
      state.selectedPackage = pkg;
      state.selectedTripType = pkg;

      // Reset stale additions and charges
      state.selectedAssistance = null;
      state.equipmentQuantities = {};

      // Update accordion card states
      container.querySelectorAll('.service-pkg-card').forEach(c => {
        const cId = c.dataset.id;
        const cCode = c.dataset.code;
        const cSelected = cId === pkg.id || (cCode && cCode === pkgCode);
        c.classList.toggle('selected', cSelected);

        const badge = c.querySelector('.pkg-selected-badge');
        if (badge) badge.style.display = cSelected ? 'flex' : 'none';

        const body = c.querySelector('.pkg-card-body');
        if (body) body.style.display = cSelected ? 'block' : 'none';
      });

      calculateAll();
    });

    container.appendChild(card);
  });
}

/* =========================================================================
   11. STEP 3: STAFF SELECTION (SCREEN 03)
   ========================================================================= */
function initStaffList() {
  const container = document.getElementById('staffCardsContainer');
  if (!container) return;

  container.innerHTML = '';

  const staffIcons = {
    'none': '👨‍✈️',
    'ca': '👩‍⚕️',
    'ma': '👨‍⚕️',
    'dr': '🩺'
  };

  ASSISTANCE_PACKAGES.forEach(pkg => {
    const isSelected = state.selectedAssistance.id === pkg.id;

    const card = document.createElement('div');
    card.className = `staff-card ${isSelected ? 'selected' : ''}`;
    card.dataset.id = pkg.id;

    let priceTagHtml = pkg.price === 0
      ? '<span class="staff-price-tag included">Termasuk</span>'
      : `<span class="staff-price-tag">+RM${pkg.price.toFixed(0)}</span>`;

    let badgesHtml = '';
    if (pkg.id === 'ma') {
      badgesHtml = `
        <div class="staff-badges-row">
          <span class="staff-pill-badge">✨ Pemantauan</span>
          <span class="staff-pill-badge">👥 Sokongan transit</span>
        </div>
      `;
    }

    card.innerHTML = `
      <div class="staff-card-left">
        <div class="staff-avatar-box">
          <span>${staffIcons[pkg.id] || '👨‍⚕️'}</span>
        </div>
        <div class="staff-texts">
          <div class="staff-title-row">
            <span class="staff-name">${pkg.roleTitle}</span>
            ${priceTagHtml}
          </div>
          <div class="staff-desc">${pkg.description}</div>
          ${badgesHtml}
        </div>
      </div>
      <div class="custom-radio-circle"></div>
    `;

    card.addEventListener('click', () => {
      playClickSound();
      container.querySelectorAll('.staff-card').forEach(c => c.classList.remove('selected'));
      card.classList.add('selected');
      state.selectedAssistance = pkg;
      calculateAll();
    });

    container.appendChild(card);
  });
}

/* =========================================================================
   12. STEP 4: EQUIPMENT LIST & STEPPERS (SCREEN 04)
   ========================================================================= */
function initEquipmentList() {
  const container = document.getElementById('equipmentListContainer');
  const searchInput = document.getElementById('equipmentSearchInput');
  const btnShowAll = document.getElementById('btnShowAllEquipment');

  let showAll = false;

  function renderList(filterQuery = '') {
    if (!container) return;
    container.innerHTML = '';

    const q = filterQuery.toLowerCase();
    const visibleList = ADDITIONAL_EQUIPMENTS.filter((eq, idx) => {
      const match = eq.name.toLowerCase().includes(q) || eq.category.toLowerCase().includes(q);
      if (filterQuery.trim()) return match;
      return showAll ? true : idx < 5; // Top 5 items matching mockup
    });

    visibleList.forEach(eq => {
      const qty = state.equipmentQuantities[eq.id] || 0;

      const card = document.createElement('div');
      card.className = 'equipment-row-card';

      card.innerHTML = `
        <div class="equip-left-col">
          <div class="equip-icon-box">${eq.icon}</div>
          <div class="equip-text-col">
            <span class="equip-item-name">${eq.name.split('(')[0]}</span>
            <span class="equip-item-rate">RM${eq.price.toFixed(0)} / ${eq.unit.split('/')[0].toLowerCase().trim()}</span>
          </div>
        </div>
        <div class="stepper-counter-box">
          <button class="stepper-btn btn-minus" data-id="${eq.id}">-</button>
          <span class="stepper-qty-display" id="qty-val-${eq.id}">${qty}</span>
          <button class="stepper-btn btn-add" data-id="${eq.id}">+</button>
        </div>
      `;

      const minusBtn = card.querySelector('.btn-minus');
      const addBtn = card.querySelector('.btn-add');
      const qtyDisplay = card.querySelector(`#qty-val-${eq.id}`);

      minusBtn.addEventListener('click', () => {
        playClickSound();
        if (state.equipmentQuantities[eq.id] > 0) {
          state.equipmentQuantities[eq.id]--;
          qtyDisplay.textContent = state.equipmentQuantities[eq.id];
          calculateAll();
        }
      });

      addBtn.addEventListener('click', () => {
        playClickSound();
        state.equipmentQuantities[eq.id] = (state.equipmentQuantities[eq.id] || 0) + 1;
        qtyDisplay.textContent = state.equipmentQuantities[eq.id];
        calculateAll();
      });

      container.appendChild(card);
    });
  }

  renderList();

  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      renderList(e.target.value);
    });
  }

  if (btnShowAll) {
    btnShowAll.addEventListener('click', () => {
      playClickSound();
      showAll = !showAll;
      btnShowAll.textContent = showAll ? '▲ Kurangkan peralatan' : '📑 Lihat semua peralatan';
      renderList();
    });
  }
}

/* =========================================================================
   13. MAPLIBRE GL JS MAPS: MINI PREVIEW & FULL INTERACTIVE MAP
   ======================================================================== */
function initMiniLeafletMap() {
  const container = document.getElementById('miniLeafletMap');
  if (!container) return;
  if (miniMap) {
    updateMiniMap();
    return;
  }

  miniMap = createAmcMap('miniLeafletMap', {
    interactive: false,
    showNavigation: false,
    showAttribution: false,
    zoom: 11,
    center: state.pickupCoords
  });

  updateMiniMap();
}

function updateMiniMap() {
  if (!miniMap) return;

  miniMap.clearAllRoutes();
  miniMap.clearAllMarkers();

  const leg1Points = state.leg1Geometry && state.leg1Geometry.length > 1
    ? state.leg1Geometry
    : [state.originCoords, state.pickupCoords];

  const leg2Points = state.leg2Geometry && state.leg2Geometry.length > 1
    ? state.leg2Geometry
    : [state.pickupCoords, state.destinationCoords];

  // Draw Leg 1 (solid #C61E2F)
  miniMap.setRoute('miniLeg1', leg1Points, {
    color: '#C61E2F',
    width: 4.5,
    opacity: 0.9,
    autoFit: false
  });

  // Draw Leg 2 (dashed #C61E2F)
  miniMap.setRoute('miniLeg2', leg2Points, {
    color: '#C61E2F',
    width: 4.5,
    opacity: 0.9,
    dashArray: [2, 2],
    autoFit: false
  });

  // Dot markers
  miniMap.addOrUpdateMarker('miniOrigin', {
    coords: state.originCoords,
    customHtml: '<div style="width:10px;height:10px;background:#FFFFFF;border:2.5px solid #C61E2F;border-radius:50%;box-shadow:0 1px 4px rgba(0,0,0,0.3);"></div>'
  });

  miniMap.addOrUpdateMarker('miniPickup', {
    coords: state.pickupCoords,
    customHtml: '<div style="width:12px;height:12px;background:#FFF0F2;border:2.5px solid #C61E2F;border-radius:50%;box-shadow:0 1px 6px rgba(198,30,47,0.4);"></div>'
  });

  miniMap.addOrUpdateMarker('miniDest', {
    coords: state.destinationCoords,
    customHtml: '<div style="width:10px;height:10px;background:#FFFFFF;border:2.5px solid #C61E2F;border-radius:50%;box-shadow:0 1px 4px rgba(0,0,0,0.3);"></div>'
  });

  const allPoints = [...leg1Points, ...leg2Points];

  if (state.hasStop4 && state.returnCoords && state.returnCoords.length >= 2) {
    const leg3Points = state.leg3Geometry && state.leg3Geometry.length > 1
      ? state.leg3Geometry
      : [state.destinationCoords, state.returnCoords];

    miniMap.setRoute('miniLeg3', leg3Points, {
      color: '#7C3AED',
      width: 4.5,
      opacity: 0.9,
      autoFit: false
    });

    miniMap.addOrUpdateMarker('miniReturn', {
      coords: state.returnCoords,
      customHtml: '<div style="width:10px;height:10px;background:#EDE9FE;border:2.5px solid #7C3AED;border-radius:50%;box-shadow:0 1px 4px rgba(0,0,0,0.3);"></div>'
    });

    allPoints.push(...leg3Points);
  }

  miniMap.fitBounds(allPoints, { top: 15, bottom: 15, left: 15, right: 15 });
}

function initFullLeafletMap() {
  const container = document.getElementById('leafletMapFull');
  if (!container) return;

  if (fullMap) {
    updateFullMap();
    return;
  }

  fullMap = createAmcMap('leafletMapFull', {
    interactive: true,
    showNavigation: true,
    showAttribution: true,
    zoom: 12,
    center: state.pickupCoords,
    onClick: ({ coords }) => {
      const lat = Math.round(coords[0] * 100000) / 100000;
      const lng = Math.round(coords[1] * 100000) / 100000;
      playClickSound();
      setPatientPickupLocation(
        'Lokasi Dipilih Pada Peta',
        `Koordinat: ${lat.toFixed(4)}, ${lng.toFixed(4)}`,
        [lat, lng],
        'custom_map_click'
      );
    }
  });

  updateFullMap();
}

function updateFullMap() {
  if (!fullMap) return;

  fullMap.clearAllRoutes();

  const leg1Points = state.leg1Geometry && state.leg1Geometry.length > 1
    ? state.leg1Geometry
    : [state.originCoords, state.pickupCoords];

  const leg2Points = state.leg2Geometry && state.leg2Geometry.length > 1
    ? state.leg2Geometry
    : [state.pickupCoords, state.destinationCoords];

  // Draw Leg 1 (Pangkalan ➔ Pesakit)
  fullMap.setRoute('fullLeg1', leg1Points, {
    color: '#C61E2F',
    width: 5.5,
    opacity: 0.9,
    autoFit: false
  });

  // Draw Leg 2 (Pesakit ➔ Hospital)
  fullMap.setRoute('fullLeg2', leg2Points, {
    color: '#C61E2F',
    width: 5.5,
    opacity: 0.9,
    dashArray: [2, 2],
    autoFit: false
  });

  // Marker 1: Starting Hub
  fullMap.addOrUpdateMarker('hub', {
    coords: state.originCoords,
    customHtml: `
      <div class="custom-leaflet-marker marker-hub">
        <div class="marker-emoji-box">🏛️</div>
        <div class="marker-tag-label">1. Pangkalan</div>
      </div>
    `,
    customPopupHtml: `
      <div style="font-family: var(--font-body, sans-serif); font-size: 0.8rem; padding: 4px;">
        <strong style="color: #007D77; font-size: 0.88rem;">🏛️ 1. Pangkalan Bertolak</strong>
        <div style="font-weight: 700; margin-top: 3px;">${state.currentHub.name}</div>
        <div style="color: #64748B; font-size: 0.72rem; margin-top: 2px;">${state.currentHub.address}</div>
        <div style="margin-top: 6px; font-size: 0.72rem; background: #F0FDFA; padding: 4px 8px; border-radius: 4px;">
          Ambulan: <b>${state.currentHub.ambulancePlate}</b> (${state.currentHub.primaryDriver || 'Pemandu Bertugas'})
        </div>
      </div>
    `
  });

  // Marker 2: Patient Pickup (DRAGGABLE!)
  fullMap.addOrUpdateMarker('pickup', {
    coords: state.pickupCoords,
    draggable: true,
    customHtml: `
      <div class="custom-leaflet-marker marker-pickup">
        <div class="marker-emoji-box">📍</div>
        <div class="marker-tag-label">2. Pesakit</div>
      </div>
    `,
    customPopupHtml: `
      <div style="font-family: var(--font-body, sans-serif); font-size: 0.8rem; padding: 4px;">
        <strong style="color: #0284C7; font-size: 0.88rem;">📍 2. Lokasi Pesakit (Pengambilan)</strong>
        <div style="font-weight: 700; margin-top: 3px;">${state.pickupName}</div>
        <div style="color: #64748B; font-size: 0.72rem; margin-top: 2px;">${state.pickupAddress}</div>
        <div style="margin-top: 6px; font-size: 0.75rem; background: #E0F2FE; color: #0369A1; padding: 4px 8px; border-radius: 4px;">
          🛣️ Jarak dari Pangkalan: <b>${state.leg1Km.toFixed(1)} km</b> (~${state.leg1DurationMin} min)
        </div>
        <div style="font-size: 0.68rem; color: #94A3B8; margin-top: 4px;">
          💡 <i>Tip: Anda boleh seret pin ini untuk melaraskan kedudukan rumah pesakit.</i>
        </div>
      </div>
    `,
    onDragEnd: (newCoords) => {
      const lat = Math.round(newCoords[0] * 100000) / 100000;
      const lng = Math.round(newCoords[1] * 100000) / 100000;
      playClickSound();
      setPatientPickupLocation(
        'Lokasi Pin Dilaras',
        `Koordinat: ${lat.toFixed(4)}, ${lng.toFixed(4)}`,
        [lat, lng],
        'custom_drag'
      );
    }
  });

  // Marker 3: Destination Medical Center
  fullMap.addOrUpdateMarker('dest', {
    coords: state.destinationCoords,
    customHtml: `
      <div class="custom-leaflet-marker marker-dest">
        <div class="marker-emoji-box">🏥</div>
        <div class="marker-tag-label">3. Destinasi 1</div>
      </div>
    `,
    customPopupHtml: `
      <div style="font-family: var(--font-body, sans-serif); font-size: 0.8rem; padding: 4px;">
        <strong style="color: #DC2626; font-size: 0.88rem;">🏥 3. Pusat Perubatan Tujuan (Destinasi 1)</strong>
        <div style="font-weight: 700; margin-top: 3px;">${state.destinationName}</div>
        <div style="color: #64748B; font-size: 0.72rem; margin-top: 2px;">${state.destinationAddress}</div>
        <div style="margin-top: 6px; font-size: 0.75rem; background: #FEE2E2; color: #991B1B; padding: 4px 8px; border-radius: 4px;">
          🚑 Jarak dari Pesakit: <b>${state.leg2Km.toFixed(1)} km</b> (~${state.leg2DurationMin} min)
        </div>
      </div>
    `
  });

  const allFullPoints = [...leg1Points, ...leg2Points];

  // Draw Leg 3 and Marker 4 if Stop 4 is active
  if (state.hasStop4 && state.returnCoords && state.returnCoords.length >= 2) {
    const leg3Points = state.leg3Geometry && state.leg3Geometry.length > 1
      ? state.leg3Geometry
      : [state.destinationCoords, state.returnCoords];

    fullMap.setRoute('fullLeg3', leg3Points, {
      color: '#7C3AED',
      width: 6,
      opacity: 0.92,
      autoFit: false
    });

    fullMap.addOrUpdateMarker('stop4', {
      coords: state.returnCoords,
      customHtml: `
        <div class="custom-leaflet-marker marker-return">
          <div class="marker-emoji-box">${state.stop4Type === 'return' ? '🔄' : '🏥'}</div>
          <div class="marker-tag-label" style="background:#7C3AED;">4. ${state.stop4Type === 'return' ? 'Pulang' : 'Destinasi 2'}</div>
        </div>
      `,
      customPopupHtml: `
        <div style="font-family: var(--font-body, sans-serif); font-size: 0.8rem; padding: 4px;">
          <strong style="color: #7C3AED; font-size: 0.88rem;">${state.stop4Type === 'return' ? '🔄 4. Hantar Pulang (Kediaman)' : '🏥 4. Fasiliti Perubatan Ke-2'}</strong>
          <div style="font-weight: 700; margin-top: 3px;">${state.returnName}</div>
          <div style="color: #64748B; font-size: 0.72rem; margin-top: 2px;">${state.returnAddress}</div>
          <div style="margin-top: 6px; font-size: 0.75rem; background: #F3E8FF; color: #6D28D9; padding: 4px 8px; border-radius: 4px;">
            🛣️ Jarak dari Destinasi 1: <b>${state.leg3Km.toFixed(1)} km</b> (~${state.leg3DurationMin} min)
          </div>
          <div style="margin-top: 4px; font-size: 0.78rem; font-weight: 800; color: #007D77;">
            🛣️ Jumlah Keseluruhan Perjalanan: ${state.distanceKm.toFixed(1)} km (~${state.totalDurationMin} min)
          </div>
        </div>
      `
    });

    allFullPoints.push(...leg3Points);
  } else {
    fullMap.removeMarker('stop4');
    fullMap.removeRoute('fullLeg3');
  }

  fullMap.fitBounds(allFullPoints, { top: 35, bottom: 35, left: 35, right: 35 });
}

function updateMapMarkers() {
  updateMiniMap();
  updateFullMap();
}

/* =========================================================================
   14. FLEET SECTION CONTROLLER (SCREEN 07)
   ========================================================================= */
function initFleetSection() {
  const btnUpdateStatus = document.getElementById('btnUpdateFleetStatus');
  const timelineSteps = document.querySelectorAll('#fleetTimelineBar .timeline-step');
  const missionBadge = document.getElementById('fleetMissionBadge');
  const etaVal = document.getElementById('fleetEtaVal');
  const remKmVal = document.getElementById('fleetRemainingKmVal');
  const checklistHeader = document.getElementById('checklistHeaderToggle');
  const checklistStack = document.getElementById('checklistItemsStack');
  const checklistChevron = document.getElementById('checklistChevron');

  const stageData = [
    { name: 'Diterima', badge: 'Pesanan Diterima', eta: '35 min', baki: '26.3 km' },
    { name: 'Menuju lokasi', badge: 'Dalam perjalanan', eta: '27 min', baki: '26.3 km' },
    { name: 'Tiba di lokasi', badge: 'Tiba di lokasi', eta: '15 min', baki: '12.0 km' },
    { name: 'Dalam transit', badge: 'Dalam transit', eta: '8 min', baki: '4.5 km' },
    { name: 'Selesai', badge: 'Selesai di hospital', eta: '0 min', baki: '0.0 km' }
  ];

  function setStage(stageNum) {
    state.driverStage = stageNum;

    timelineSteps.forEach((step, idx) => {
      const s = idx + 1;
      const dot = step.querySelector('.timeline-dot');
      step.classList.remove('active', 'completed');

      if (s === stageNum) {
        step.classList.add('active');
        dot.textContent = '●';
      } else if (s < stageNum) {
        step.classList.add('completed');
        dot.textContent = '✓';
      } else {
        dot.textContent = '○';
      }
    });

    const curr = stageData[stageNum - 1];
    if (missionBadge) missionBadge.textContent = curr.badge;
    if (etaVal) etaVal.textContent = curr.eta;
    if (remKmVal) remKmVal.textContent = curr.baki;
  }

  if (btnUpdateStatus) {
    btnUpdateStatus.addEventListener('click', () => {
      playSuccessChime();
      let next = state.driverStage + 1;
      if (next > 5) next = 1;
      setStage(next);
    });
  }

  timelineSteps.forEach((step, idx) => {
    step.addEventListener('click', () => {
      playClickSound();
      setStage(idx + 1);
    });
  });

  function mapStatusToStage(status, tripStatus = '') {
    const t = (tripStatus || '').toLowerCase().trim();
    if (t === 'completed') return 5;
    if (t === 'en_route_destination') return 4;
    if (t === 'arrived_pickup') return 3;
    if (t === 'en_route_pickup') return 2;

    const s = (status || '').toLowerCase();
    if (s.includes('selesai') || s.includes('completed') || s.includes('tiba di hospital') || s.includes('arrived')) return 5;
    if (s.includes('transit') || s.includes('ke hospital') || s.includes('menuju hospital') || s.includes('destinasi')) return 4;
    if (s.includes('lokasi') || s.includes('scene') || s.includes('pengambilan')) return 3;
    if (s.includes('menuju') || s.includes('en route')) return 2;
    return 1;
  }

  // Unified Realtime Subscription for Live Patient Journey
  subscribeToUnifiedSync({
    onUpdateBooking: (updated) => {
      const activeInv = localStorage.getItem('amc_active_invoice');
      const ref = updated.invoice_number || updated.invoiceNumber;
      if (!activeInv || ref === activeInv) {
        if (updated.status || updated.trip_status || updated.tripStatus) {
          const stageNum = mapStatusToStage(updated.status, updated.trip_status || updated.tripStatus);
          setStage(stageNum);
          playSuccessChime();
        }
        if (updated.plate_number || updated.driver_name) {
          const isPartner = updated.provider_type === 'partner_company' ||
            (updated.assigned_provider_name && !updated.assigned_provider_name.toLowerCase().includes('al-farhain'));
          updateCustomerProviderBanner(Boolean(isPartner), {
            companyName: updated.assigned_provider_name || updated.partner_company_name || undefined,
            plate: updated.plate_number || updated.plateNumber || undefined,
            driver: updated.driver_name || updated.driverName || undefined
          });
        }
      }
      scheduleProfileRecordsRefresh();
    },
    onNewBooking: (newBooking) => {
      const activeInv = localStorage.getItem('amc_active_invoice');
      if (!activeInv) {
        localStorage.setItem('amc_active_invoice', newBooking.invoice_number || newBooking.invoiceNumber);
      }
      scheduleProfileRecordsRefresh();
    },
    onDeleteBooking: () => {
      scheduleProfileRecordsRefresh();
    }
  });

  // Safety Checklist Accordion
  if (checklistHeader && checklistStack) {
    checklistHeader.addEventListener('click', () => {
      playClickSound();
      const isHidden = checklistStack.style.display === 'none';
      checklistStack.style.display = isHidden ? 'flex' : 'none';
      if (checklistChevron) checklistChevron.textContent = isHidden ? '▲' : '▼';
    });
  }

  // Provider Identity Toggle on Customer Tracking View (Al-Farhain Internal vs Approved Partner)
  const btnToggleProviderDemo = document.getElementById('btnToggleProviderDemo');
  let showingPartnerProvider = false;
  function updateCustomerProviderBanner(isPartner, customData = null) {
    const iconEl = document.getElementById('customerProviderBadgeIcon');
    const tagEl = document.getElementById('customerProviderTypeTag');
    const companyEl = document.getElementById('customerProviderCompanyName');
    const plateEl = document.getElementById('customerProviderPlate');
    const driverEl = document.getElementById('customerProviderDriver');
    const cardEl = document.getElementById('customerProviderCard');
    if (!companyEl || !cardEl) return;

    if (isPartner) {
      const compName = customData?.companyName || 'MediCare Ambulance Services Sdn. Bhd.';
      const plate = customData?.plate || 'DDU 8892';
      const driver = customData?.driver || 'Mohd Hafizuddin bin Razak';
      if (iconEl) iconEl.textContent = '🤝';
      if (tagEl) {
        tagEl.textContent = 'SYARIKAT RAKAN AMBULANS DILULUSKAN HQ AFAMS';
        tagEl.style.color = '#B45309';
      }
      companyEl.textContent = compName;
      if (plateEl) plateEl.textContent = `🚑 Unit Rakan: ${plate}`;
      if (driverEl) driverEl.textContent = `👨‍✈️ Pemandu Rakan: ${driver}`;
      cardEl.style.borderColor = '#FCD34D';
      cardEl.style.background = '#FFFBEB';
    } else {
      const compName = customData?.companyName || 'Poliklinik Al-Farhain (Armada Dalaman)';
      const plate = customData?.plate || 'VPQ 7606';
      const driver = customData?.driver || 'Abe Di (EMT)';
      if (iconEl) iconEl.textContent = '🏥';
      if (tagEl) {
        tagEl.textContent = 'PENYEDIA PERKHIDMATAN RASMI AL-FARHAIN';
        tagEl.style.color = '#047857';
      }
      companyEl.textContent = compName;
      if (plateEl) plateEl.textContent = `🚑 Unit: ${plate}`;
      if (driverEl) driverEl.textContent = `👨‍✈️ Pemandu: ${driver}`;
      cardEl.style.borderColor = '#E2E8F0';
      cardEl.style.background = '#FFFFFF';
    }
  }

  if (btnToggleProviderDemo) {
    btnToggleProviderDemo.addEventListener('click', () => {
      playClickSound();
      showingPartnerProvider = !showingPartnerProvider;
      updateCustomerProviderBanner(showingPartnerProvider);
    });
  }
}

/* =========================================================================
   15. REPORTS SECTION CONTROLLER (SCREEN 08)
   ========================================================================= */
function initReportsSection() {
  const monthPill = document.getElementById('monthSelectorPill');
  const monthText = document.getElementById('activeReportMonth');
  const barItems = document.querySelectorAll('.bar-column-item');

  const months = ['Oktober 2026', 'September 2026', 'Ogos 2026'];
  let monthIdx = 0;

  if (monthPill && monthText) {
    monthPill.addEventListener('click', () => {
      playClickSound();
      monthIdx = (monthIdx + 1) % months.length;
      monthText.textContent = months[monthIdx];
    });
  }

  barItems.forEach(bar => {
    bar.addEventListener('click', () => {
      playClickSound();
      const day = bar.dataset.day;
      const val = bar.dataset.val;
      alert(`Prestasi: ${day} mencatatkan sebanyak ${val} trip ambulans Al-Farhain.`);
    });
  });
}

/* =========================================================================
   16. KATALOG SECTION CONTROLLER (SCREEN 09)
   ========================================================================= */
function initCatalogSection() {
  const container = document.getElementById('catalogListContainer');
  const searchInput = document.getElementById('catalogSearchInput');
  const filterPills = document.querySelectorAll('.catalog-filter-pill');

  const catalogItems = [
    { type: 'service', icon: '🚑', name: 'Kecemasan standard', code: 'AMB-EMG', price: 450 },
    { type: 'service', icon: '🚐', name: 'Bukan kecemasan', code: 'AMB-NEMG', price: 250 },
    { type: 'service', icon: '🛣️', name: 'Tambahan jarak', code: 'AMB-KM · setiap km selepas 25 km', price: 3 },
    { type: 'staff', icon: '👩‍⚕️', name: 'Pembantu klinikal', code: 'STF-CA', price: 100 },
    { type: 'staff', icon: '👨‍⚕️', name: 'Penolong pegawai perubatan', code: 'STF-MA', price: 200 },
    { type: 'staff', icon: '🩺', name: 'Pegawai perubatan', code: 'STF-DR', price: 400 },
    { type: 'equipment', icon: '💨', name: 'Tangki oksigen', code: 'EQP-02', price: 50 },
    { type: 'equipment', icon: '🩹', name: 'Kit pertolongan cemas', code: 'EQP-01', price: 20 },
    { type: 'equipment', icon: '👶', name: 'Inkubator bayi', code: 'EQP-03', price: 250 },
    { type: 'equipment', icon: '🫁', name: 'Ventilator mudah alih', code: 'EQP-04', price: 150 },
    { type: 'equipment', icon: '🧪', name: 'Unit sedutan mudah alih', code: 'EQP-05', price: 30 },
    { type: 'equipment', icon: '⚡', name: 'Unit AED Defibrillator', code: 'EQP-06', price: 500 },
    { type: 'equipment', icon: '🩼', name: 'Papan tulang belakang', code: 'EQP-07', price: 40 },
    { type: 'equipment', icon: '💧', name: 'Pek infusi cecair IV', code: 'EQP-08', price: 25 }
  ];

  function renderCatalog(filter = 'all', query = '') {
    if (!container) return;
    container.innerHTML = '';

    const q = query.toLowerCase().trim();
    const filtered = catalogItems.filter(item => {
      const matchType = filter === 'all' || item.type === filter;
      const matchQuery = !q || item.name.toLowerCase().includes(q) || item.code.toLowerCase().includes(q);
      return matchType && matchQuery;
    });

    filtered.forEach(it => {
      const row = document.createElement('div');
      row.className = 'catalog-item-row';
      row.innerHTML = `
        <div class="catalog-item-left">
          <div class="catalog-icon-box">${it.icon}</div>
          <div class="catalog-item-info">
            <span class="catalog-item-name">${it.name}</span>
            <span class="catalog-item-code">${it.code}</span>
          </div>
        </div>
        <div class="catalog-item-right">
          <span class="catalog-item-price">RM${it.price}</span>
          <span class="catalog-chevron">›</span>
        </div>
      `;

      row.addEventListener('click', () => {
        playClickSound();
        alert(`Katalog: ${it.name} (${it.code})\nHarga Standard Rasmi: RM${it.price}.00\nSedia digunakan untuk semua tempahan ambulans Al-Farhain.`);
      });

      container.appendChild(row);
    });
  }

  renderCatalog();

  filterPills.forEach(pill => {
    pill.addEventListener('click', () => {
      playClickSound();
      filterPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      state.activeCatalogFilter = pill.dataset.filter;
      renderCatalog(state.activeCatalogFilter, searchInput ? searchInput.value : '');
    });
  });

  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      renderCatalog(state.activeCatalogFilter, e.target.value);
    });
  }
}

/* =========================================================================
   16. PAYMENT GATEWAY & INVOICE HELPERS
   ========================================================================= */
function getOrGenerateInvoiceNumber() {
  if (!state.currentInvoiceNumber) {
    const today = new Date();
    const dateStr = today.getFullYear().toString() +
      String(today.getMonth() + 1).padStart(2, '0') +
      String(today.getDate()).padStart(2, '0');
    const randomDigits = Math.floor(1000 + Math.random() * 9000);
    state.currentInvoiceNumber = `AMC-${dateStr}-${randomDigits}`;
  }
  const el = document.getElementById('invNumber');
  if (el) el.textContent = state.currentInvoiceNumber;
  return state.currentInvoiceNumber;
}

function getCurrentBookingPayload(paymentMethod = 'cash', paymentStatus = 'unpaid') {
  syncPatientInfoFromDom();
  const user = getStoredUserProfile();
  const patientEmail = (user?.email || state.patientInfo?.email || '').trim();
  const patientName = (state.patientInfo?.name || user?.user_metadata?.name || user?.user_metadata?.full_name || 'Pesakit AMC').trim();
  const patientPhone = String(state.patientInfo?.phone || user?.user_metadata?.phone || '').trim();

  // Accurate patient pickup & destination locations
  const originName = state.pickupName || state.pickupAddress || state.currentHub?.shortName || 'Lokasi Pesakit';
  const destinationName = state.destinationName || state.destinationAddress || 'Hospital Pilihan';

  const isEventStandby = state.bookingType === 'event_standby';
  const pkg = state.selectedPackage || SERVICE_PACKAGES[0];
  const packageSnapshot = {
    id: pkg.id,
    code: pkg.code || pkg.id,
    version: pkg.version || 1,
    name: pkg.name,
    baseFare: Number(pkg.baseFare || 250.00),
    exampleCases: pkg.exampleCases || '',
    includedEquipment: [...(pkg.includedEquipment || [])],
    includedStaff: [...(pkg.includedStaff || [])]
  };

  const staffIncludedStr = pkg.includedStaff && pkg.includedStaff.length > 0
    ? pkg.includedStaff.join(', ')
    : 'Pemandu Sahaja';

  const equipIncludedStr = pkg.includedEquipment && pkg.includedEquipment.length > 0
    ? pkg.includedEquipment.join(', ')
    : 'Tiada Tambahan';

  const tripTypeTitle = isEventStandby
    ? `Ambulance Standby (Event - ${state.standbyDurationHours || 4} Jam)`
    : (pkg.name || state.selectedTripType?.name || 'Kecemasan Standard');

  const baseFareCalculated = Number(state.baseFare !== undefined ? state.baseFare : (pkg.baseFare || 250.00));
  const grandTotalCalculated = Number(state.grandTotal !== undefined ? state.grandTotal : 250.00);

  return {
    invoiceNumber: getOrGenerateInvoiceNumber(),
    hubId: state.currentHub?.id || 'kok_lanas',
    hubName: state.currentHub?.name || 'HQ Pusat Rawatan Al-Farhain',
    originName,
    destinationName,
    pickupCategory: state.pickupCategory || 'Rumah / Kediaman',
    pickupName: state.pickupName || originName,
    pickupAddress: state.pickupAddress || originName,
    pickupCoords: state.pickupCoords || null,
    pickupOriginalCoords: state.pickupOriginalCoords || state.pickupCoords || null,
    pickupPlaceId: state.pickupPlaceId || null,
    pickupFacilityId: state.pickupFacilityId || null,
    pickupSource: state.pickupSource || 'custom',
    pickupInstructions: state.pickupInstructions || '',
    pickupLocationConfirmed: Boolean(state.pickupLocationConfirmed),
    stop4Type: !isEventStandby && state.hasStop4 ? state.stop4Type : null,
    stop4Name: !isEventStandby && state.hasStop4 ? state.returnName : null,
    stop4Address: !isEventStandby && state.hasStop4 ? (state.returnAddress || state.returnName) : null,
    stop4Coords: !isEventStandby && state.hasStop4 ? (state.returnCoords || null) : null,
    distanceKm: isEventStandby ? 0 : Number(state.distanceKm || state.totalDistanceKm || 25.0),
    packageId: pkg.id,
    packageCode: pkg.code || pkg.id,
    packageVersion: pkg.version || 1,
    packageName: pkg.name,
    packageBasePrice: Number(pkg.baseFare || 250.00),
    packageSnapshot,
    tripType: tripTypeTitle,
    baseFare: baseFareCalculated,
    extraKmCost: isEventStandby ? 0.00 : Number(state.extraDistanceFee || 0.00),
    assistancePackage: staffIncludedStr,
    assistanceCost: Number(state.staffFee || 0.00),
    equipmentItems: equipIncludedStr,
    equipmentCost: Number(state.equipmentTotal || 0.00),
    miscFee: 0.00,
    totalFare: grandTotalCalculated,
    isDieselSurge: false,
    plateNumber: '',
    driverName: '',
    contactPhone: state.currentHub?.contactNumber || '013-914 7606',
    patientName,
    patientPhone,
    patientEmail,
    patientMobility: state.patientInfo.mobility || '',
    chronicDiseases: [...(state.patientInfo.chronicDiseases || [])],
    specificDisease: state.patientInfo.specificDisease || '',
    patientNotes: [
      isEventStandby ? `Acara Standby: ${state.standbyEventName || 'Program'} (${state.standbyDurationHours} Jam)` : '',
      formatPatientClinicalSummary(state.patientInfo).combinedNotes
    ].filter(Boolean).join(' | '),
    booking_status: 'pending_approval',
    assignment_status: 'unassigned',
    trip_status: 'not_started',
    status: 'Menunggu kelulusan',
    is_scheduled: state.scheduleType === 'scheduled',
    scheduled_time: state.scheduledDateTime,
    isScheduled: state.scheduleType === 'scheduled',
    scheduledTime: state.scheduledDateTime,
    isEventStandby,
    is_event_standby: isEventStandby,
    standbyHours: Number(state.standbyDurationHours || 4),
    standby_hours: Number(state.standbyDurationHours || 4),
    standbyEventName: state.standbyEventName || '',
    standby_event_name: state.standbyEventName || '',
    paymentStatus,
    paymentMethod,
    created_at: new Date().toISOString()
  };
}

function initPaymentReturnHandler() {
  const returnInfo = parsePaymentReturnStatus();
  if (!returnInfo || !returnInfo.status) return;

  const statusModal = document.getElementById('paymentStatusModal');
  const statusIcon = document.getElementById('paymentStatusIcon');
  const statusTitle = document.getElementById('paymentStatusTitle');
  const statusDesc = document.getElementById('paymentStatusDesc');
  const invoiceText = document.getElementById('paymentStatusInvoiceText');
  const badgeText = document.getElementById('paymentStatusBadgeText');
  const invoiceModal = document.getElementById('invoiceModal');

  if (invoiceText && returnInfo.invoice) {
    invoiceText.textContent = returnInfo.invoice;
  }

  if (returnInfo.status === 'success') {
    playSuccessChime();

    if (returnInfo.invoice) {
      // Display only. The booking is marked paid in the database exclusively by
      // /api/payment/webhook after it re-verifies the purchase with CHIP.
      saveLocalBookingCache({ invoice_number: returnInfo.invoice, payment_method: 'chip' });
      setTimeout(() => renderUserProfileRecords(), 1500);
    }

    if (statusIcon) statusIcon.textContent = '🎉';
    if (statusTitle) statusTitle.textContent = 'Pembayaran Berjaya!';
    if (statusDesc) {
      statusDesc.textContent = returnInfo.isMock
        ? 'Simulasi Pembayaran Berjaya! Tempahan telah direkodkan sebagai LUNAS (Mod Ujian Sandbox).'
        : 'Terima kasih. Bayaran tempahan ambulans telah disahkan oleh gerbang CHIP. Kru Al-Farhain AMC sedang bersiap sedia.';
    }
    if (badgeText) {
      badgeText.textContent = '✅ DIBAYAR (LUNAS)';
      badgeText.style.color = '#10B981';
    }

    if (statusModal) statusModal.classList.add('show');
  } else if (returnInfo.status === 'cancelled') {
    if (statusIcon) statusIcon.textContent = '⚠️';
    if (statusTitle) statusTitle.textContent = 'Pembayaran Dibatalkan';
    if (statusDesc) statusDesc.textContent = 'Sesi pembayaran dalam talian telah dibatalkan. Anda boleh mencuba semula dari Profil > Rekod Perkhidmatan, atau membayar tunai semasa ambulans tiba.';
    if (badgeText) {
      badgeText.textContent = 'DIBATALKAN';
      badgeText.style.color = '#F59E0B';
    }
    if (statusModal) statusModal.classList.add('show');
  } else if (returnInfo.status === 'failed') {
    if (statusIcon) statusIcon.textContent = '❌';
    if (statusTitle) statusTitle.textContent = 'Pembayaran Tidak Berjaya';
    if (statusDesc) statusDesc.textContent = 'Pihak bank atau gerbang bayaran gagal memproses transaksi ini. Anda boleh mencuba lagi dari Profil > Rekod Perkhidmatan, atau membayar tunai semasa ambulans tiba.';
    if (badgeText) {
      badgeText.textContent = 'GAGAL';
      badgeText.style.color = '#EF4444';
    }
    if (statusModal) statusModal.classList.add('show');
  }

  const btnViewInv = document.getElementById('btnPaymentStatusViewInvoice');
  const btnCloseStatus = document.getElementById('btnPaymentStatusClose');
  if (btnViewInv && statusModal) {
    btnViewInv.addEventListener('click', () => {
      statusModal.classList.remove('show');
      openReceiptForInvoice(returnInfo.invoice);
    });
  }
  if (btnCloseStatus && statusModal) {
    btnCloseStatus.addEventListener('click', () => {
      statusModal.classList.remove('show');
    });
  }

  // Clear query params so refresh doesn't pop up again
  clearPaymentQueryParams();
}

/* =========================================================================
   17. MODAL CONTROLLERS & ACTIONS
   ========================================================================= */
function initActionModals() {
  // Invoice Modal
  const btnGenModal = document.getElementById('btnSubmitCustomerBooking') || document.getElementById('btnGenerateInvoiceModal');
  const invoiceModal = document.getElementById('invoiceModal');
  const closeInvModal = document.getElementById('closeInvoiceModalBtn');
  const btnConfirmClose = document.getElementById('btnConfirmBookingClose');
  const btnPrint = document.getElementById('btnPrintInvoice');
  const btnPayCashArrival = document.getElementById('btnPayCashArrival');

  if (btnGenModal && invoiceModal) {
    btnGenModal.addEventListener('click', () => {
      // Sync DOM inputs first in case mobile browser autofill skipped input events
      syncPatientInfoFromDom();
      const patientNameVal = (state.patientInfo?.name || '').trim();
      const patientPhoneVal = (state.patientInfo?.phone || '').trim();

      if (!patientNameVal) {
        alert('Sila lengkapkan nama pesakit.');
        switchCalcStep(1);
        const nameInput = document.getElementById('patientNameInput');
        if (nameInput) nameInput.focus();
        return;
      }

      // The crew must be able to reach the patient, and must know who they are collecting.
      const stopWith = (msg, fieldId) => {
        alert(msg);
        switchCalcStep(1);
        const el = document.getElementById(fieldId);
        if (el) el.focus();
      };
      if (patientPhoneVal.replace(/\D/g, '').length < 9) {
        stopWith('Sila masukkan nombor telefon yang sah supaya pasukan kami boleh menghubungi anda.', 'patientPhoneInput');
        return;
      }
      const patientAgeVal = Number(state.patientInfo?.age);
      if (!(patientAgeVal >= 1 && patientAgeVal <= 120)) {
        stopWith('Sila masukkan umur pesakit (1 hingga 120).', 'patientAgeInput');
        return;
      }
      if (!state.patientInfo?.gender) {
        stopWith('Sila pilih jantina pesakit.', 'patientGenderSelect');
        return;
      }
      if (!state.patientInfo?.mobility) {
        stopWith('Sila pilih status mobiliti pesakit (Walking, Wheelchair atau Stretcher).', 'mobilityPillsContainer');
        return;
      }
      if (
        (state.patientInfo.mobility === 'Wheelchair' || state.patientInfo.mobility === 'Stretcher') &&
        (!state.patientInfo.chronicDiseases || state.patientInfo.chronicDiseases.length === 0) &&
        !(state.patientInfo.specificDisease || '').trim()
      ) {
        stopWith('Untuk pesakit Wheelchair / Stretcher, sila pilih penyakit kronik (atau "Tiada Penyakit Kronik") atau nyatakan penyakit khusus pesakit.', 'mobilityConditionSlidePanel');
        return;
      }
      if (state.bookingType === 'event_standby' && !(state.standbyEventName || '').trim()) {
        stopWith('Sila masukkan nama acara untuk tempahan standby.', 'standbyEventNameInput');
        return;
      }

      if (!state.pickupCoords || !Array.isArray(state.pickupCoords) || state.pickupCoords.length < 2) {
        alert('Sila sahkan lokasi pengambilan pesakit pada peta terlebih dahulu.');
        switchCalcStep(1);
        return;
      }

      if (state.scheduleType === 'scheduled') {
        if (!state.scheduledDateTime) {
          alert('Sila pilih tarikh dan masa jadual pengambilan.');
          switchCalcStep(1);
          const dtInput = document.getElementById('customerScheduledDateTime');
          if (dtInput) dtInput.focus();
          return;
        }
        const schedTime = new Date(state.scheduledDateTime).getTime();
        if (isNaN(schedTime) || schedTime < Date.now() - (5 * 60 * 1000)) {
          alert('Masa jadual perjalanan tidak boleh pada waktu lampau.');
          switchCalcStep(1);
          return;
        }
      }

      // Reset modal state from any prior read-only receipt inspection
      state.paymentStatus = 'unpaid';
      calculateAll();
      const paymentActionBox = document.getElementById('invoicePaymentActionBox');
      if (paymentActionBox) paymentActionBox.style.display = 'block';
      if (btnPayCashArrival) {
        btnPayCashArrival.disabled = false;
        btnPayCashArrival.innerHTML = '<span>Hantar Tempahan</span>';
      }

      playCalculateChime();
      invoiceModal.classList.add('show');
    });
  }

  if (closeInvModal && invoiceModal) {
    closeInvModal.addEventListener('click', () => invoiceModal.classList.remove('show'));
  }

  if (btnConfirmClose && invoiceModal) {
    btnConfirmClose.addEventListener('click', () => {
      invoiceModal.classList.remove('show');
    });
  }

  // Submit the booking for HQ approval (payment comes later)
  if (btnPayCashArrival) {
    btnPayCashArrival.addEventListener('click', async () => {
      if (btnPayCashArrival.disabled) return;
      try {
        btnPayCashArrival.disabled = true;
        btnPayCashArrival.innerHTML = '<span>⏳ Menghantar tempahan...</span>';
        playSuccessChime();

        syncPatientInfoFromDom();
        const bookingPayload = getCurrentBookingPayload('cash', 'unpaid');
        bookingPayload.isScheduled = state.scheduleType === 'scheduled';
        bookingPayload.scheduledTime = state.scheduledDateTime;

        const res = await createPatientBooking(bookingPayload);
        if (!res.success) {
          throw new Error(res.error || 'Gagal merekod tempahan');
        }
        const booking = res.data || bookingPayload;
        const inv = booking.invoice_number || booking.invoiceNumber;

        // Clear cached draft invoice number so subsequent bookings always generate a new invoice & key
        state.currentInvoiceNumber = null;

        localStorage.setItem('amc_active_invoice', inv);
        loadAndRenderCustomerBookings({ silent: true });
        scheduleProfileRecordsRefresh();
        if (invoiceModal) invoiceModal.classList.remove('show');

        // Show confirmation modal
        const confModal = document.getElementById('bookingConfirmationModal');
        const confRef = document.getElementById('confModalInvoiceRef');
        if (confRef) confRef.textContent = inv;
        if (confModal) {
          confModal.classList.add('show');
          confModal.style.display = 'flex';
        }

        btnPayCashArrival.disabled = false;
        btnPayCashArrival.innerHTML = '<span>Hantar Tempahan</span>';
      } catch (err) {
        console.error('Error submitting booking:', err);
        alert('Ralat semasa menghantar tempahan: ' + err.message);
        btnPayCashArrival.disabled = false;
        btnPayCashArrival.innerHTML = '<span>Hantar Tempahan</span>';
      }
    });
  }

  if (btnPrint) {
    btnPrint.addEventListener('click', () => {
      document.querySelectorAll('#printableInvoice details').forEach((d) => { d.open = true; });
      window.print();
    });
  }

  // Direct Call & WhatsApp Share buttons in Step 5
  const btnCall = document.getElementById('btnDirectCall');
  const btnShare = document.getElementById('btnShareWhatsApp');

  if (btnCall) {
    btnCall.addEventListener('click', () => {
      window.location.href = `tel:${state.currentHub.contactNumber.replace(/[^0-9]/g, '')}`;
    });
  }

  if (btnShare) {
    btnShare.addEventListener('click', () => {
      let stopBreakdown = `• Pangkalan ➔ Pesakit: ${state.leg1Km.toFixed(1)} KM (~${state.leg1DurationMin} min)\n` +
        `• Pesakit ➔ Destinasi 1: ${state.leg2Km.toFixed(1)} KM (~${state.leg2DurationMin} min)\n`;

      if (state.hasStop4) {
        const dest4Label = state.stop4Type === 'return' ? `Pulang (${state.returnName})` : state.returnName;
        stopBreakdown += `• Destinasi 1 ➔ ${dest4Label}: ${state.leg3Km.toFixed(1)} KM (~${state.leg3DurationMin} min)\n`;
      }

      const returnLine = state.hasStop4
        ? `🔄 *Destinasi Ke-2 / Pulang:* ${state.returnName} (${state.returnAddress || '-'})\n`
        : '';

      const btypeLabel = state.bookingType === 'event_standby'
        ? `🎪 AMBULANCE STANDBY (EVENT) - ${state.standbyDurationHours} Jam`
        : `🚑 AMBULANCE REGULAR TRIP`;

      const clinicalSummary = formatPatientClinicalSummary(state.patientInfo);
      const clinicalWaLines =
        `♿ *Mobiliti Pesakit:* ${clinicalSummary.mobilityText}\n` +
        `🩺 *Penyakit Kronik:* ${clinicalSummary.chronicText}\n` +
        (clinicalSummary.specificText ? `📝 *Penyakit / Keadaan Khusus:* ${clinicalSummary.specificText}\n` : '');

      const msg = `*AL-FARHAIN AMC AMBULANS - SEBUTHARGA & TEMPAHAN*\n\n` +
        `📋 *Jenis Tempahan:* ${btypeLabel}\n` +
        `👤 *Nama Pesakit:* ${state.patientInfo.name} (${state.patientInfo.age} tahun, ${state.patientInfo.gender})\n` +
        clinicalWaLines + `\n` +
        `🏛️ *Pangkalan Bertolak:* ${state.currentHub.name}\n` +
        `📍 *Lokasi Pengambilan:* ${state.pickupName} (${state.pickupAddress})\n` +
        `🏥 *Pusat Perubatan Tujuan:* ${state.destinationName}\n` +
        returnLine + `\n` +
        `🛣️ *Pecahan Jarak Jalan Raya:*\n` +
        stopBreakdown +
        `• *JUMLAH JARAK KESELURUHAN:* ${state.distanceKm.toFixed(1)} KM (~${state.totalDurationMin} min)\n\n` +
        `🚑 *Kategori:* ${state.selectedTripType.name}\n` +
        `👨‍⚕️ *Bantuan Staf:* ${state.selectedAssistance.roleTitle}\n` +
        `*JUMLAH ANGGARAN: ${document.getElementById('invSummaryGrandTotal').textContent}*\n\n` +
        `Hubungi Talian 24 Jam Al-Farhain: ${state.currentHub.contactNumber}`;

      window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
    });
  }

  // SOS Modal
  const btnSos = document.getElementById('sosEmergencyBtn');
  const sosModal = document.getElementById('sosModal');
  const closeSos = document.getElementById('closeSosModalBtn');

  if (btnSos && sosModal) {
    btnSos.addEventListener('click', () => {
      playEmergencyAlertSiren();
      sosModal.classList.add('show');
    });
  }
  if (closeSos && sosModal) {
    closeSos.addEventListener('click', () => sosModal.classList.remove('show'));
  }

  // Supabase Modal
  const btnSupabase = document.getElementById('supabaseConnectBtn');
  const supabaseModal = document.getElementById('supabaseModal');
  const closeSupabase = document.getElementById('closeSupabaseModalBtn');
  if (btnSupabase && supabaseModal) {
    btnSupabase.addEventListener('click', () => {
      playClickSound();
      supabaseModal.classList.add('show');
    });
  }
  if (closeSupabase && supabaseModal) {
    closeSupabase.addEventListener('click', () => supabaseModal.classList.remove('show'));
  }

  // Close modals when clicking on background backdrop
  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        overlay.classList.remove('show');
      }
    });
  });
}

/* =========================================================================
   18. LOCATION PICKER MODAL (PANGKALAN, PICKUP, DESTINASI)
   ========================================================================= */
function setPatientPickupLocation(arg1, address, coords, presetId = 'custom') {
  if (typeof arg1 === 'object' && arg1 !== null && !Array.isArray(arg1)) {
    const opts = arg1;
    state.pickupPresetId = opts.source === 'preset' ? (opts.placeId || 'preset') : 'custom';
    state.pickupName = (opts.name || 'Lokasi Pesakit').trim();
    state.pickupAddress = (opts.address || opts.name || '').trim();
    state.pickupCoords = opts.coords;
    state.pickupOriginalCoords = opts.originalCoords || opts.coords;
    state.pickupCategory = opts.category || 'Rumah / Kediaman';
    state.pickupPlaceId = opts.placeId || null;
    state.pickupFacilityId = opts.facilityId || null;
    state.pickupSource = opts.source || 'custom';
    state.pickupInstructions = (opts.instructions || '').trim();
    state.pickupLocationConfirmed = Boolean(opts.confirmed !== false);
  } else {
    state.pickupPresetId = presetId;
    state.pickupName = (arg1 || 'Lokasi Pesakit').trim();
    state.pickupAddress = (address || arg1 || '').trim();
    state.pickupCoords = coords;
    state.pickupOriginalCoords = coords;
    state.pickupCategory = 'Rumah / Kediaman';
    state.pickupPlaceId = null;
    state.pickupFacilityId = null;
    state.pickupSource = presetId;
    state.pickupInstructions = '';
    state.pickupLocationConfirmed = true;
  }

  const displayEl = document.getElementById('displayPickupName');
  if (displayEl) {
    displayEl.textContent = state.pickupName;
  }

  // Update pickup stop item label/subtext if category is a hospital/clinic
  const pickupStopItem = document.getElementById('stopPickupRow');
  if (pickupStopItem) {
    const label = pickupStopItem.querySelector('.stop-label');
    if (label) {
      if (state.pickupCategory && state.pickupCategory !== 'Rumah / Kediaman' && state.pickupCategory !== 'Lain-lain') {
        label.textContent = `Pengambilan (${state.pickupCategory})`;
      } else {
        label.textContent = 'Pengambilan';
      }
    }
  }

  calculateMultiLegRoute(true);
}

function setDestinationLocation(destId, name, coords, category = '') {
  state.selectedDestId = destId;
  state.destinationName = name;
  state.destinationAddress = name;
  state.destinationCoords = coords;
  state.destinationCategory = category;

  const displayEl = document.getElementById('displayDestName');
  if (displayEl) displayEl.textContent = state.destinationName;

  const iconEl = document.getElementById('stopDestIcon');
  if (iconEl) {
    if (category.includes('Klinik') || category.includes('Poliklinik')) iconEl.textContent = '💊';
    else if (category.includes('Dialisis')) iconEl.textContent = '🩸';
    else if (category.includes('Bersalin')) iconEl.textContent = '👶';
    else if (category.includes('Kesihatan')) iconEl.textContent = '🩺';
    else if (category.includes('Swasta')) iconEl.textContent = '🏨';
    else iconEl.textContent = '🏥';
  }

  const labelEl = document.getElementById('labelDest1');
  if (labelEl) {
    if (category.includes('Klinik') || category.includes('Poliklinik')) {
      labelEl.textContent = 'Klinik / Poliklinik Tujuan';
    } else if (category.includes('Dialisis')) {
      labelEl.textContent = 'Pusat Dialisis Tujuan';
    } else if (category.includes('Bersalin')) {
      labelEl.textContent = 'Pusat Bersalin Tujuan';
    } else {
      labelEl.textContent = 'Pusat Perubatan Tujuan';
    }
  }

  calculateMultiLegRoute(true);
}

function setStop4ReturnLocation(name, address, coords) {
  state.hasStop4 = true;
  state.stop4Type = 'return';
  state.stop4Category = 'Kediaman';
  state.returnName = name;
  state.returnAddress = address || name;
  state.returnCoords = coords;

  syncStop4UI();
  calculateMultiLegRoute(true);
}

function setStop4SecondDestLocation(destId, name, coords, category = '', address = '') {
  state.hasStop4 = true;
  state.stop4Type = 'second_dest';
  state.stop4Category = category;
  state.returnName = name;
  state.returnAddress = address || name;
  state.returnCoords = coords;

  syncStop4UI();
  calculateMultiLegRoute(true);
}

function syncStop4UI() {
  const row = document.getElementById('stopReturnRow');
  const addActions = document.getElementById('addStopActionsRow');
  const label = document.getElementById('stopReturnLabel');
  const nameEl = document.getElementById('displayReturnName');
  const iconEl = document.getElementById('stopReturnIcon');

  if (row) row.style.display = state.hasStop4 ? 'flex' : 'none';
  if (addActions) addActions.style.display = state.hasStop4 ? 'none' : 'flex';

  if (state.hasStop4) {
    if (label) {
      if (state.stop4Type === 'return') {
        label.textContent = 'Hantar Pulang (Kediaman)';
      } else {
        const cat = state.stop4Category || '';
        if (cat.includes('Klinik') || cat.includes('Poliklinik')) {
          label.textContent = 'Destinasi Ke-2 (Klinik / Poliklinik)';
        } else if (cat.includes('Dialisis')) {
          label.textContent = 'Destinasi Ke-2 (Pusat Dialisis)';
        } else if (cat.includes('Bersalin')) {
          label.textContent = 'Destinasi Ke-2 (Pusat Bersalin)';
        } else if (cat.includes('Swasta')) {
          label.textContent = 'Destinasi Ke-2 (Hospital Swasta)';
        } else if (cat.includes('Kerajaan')) {
          label.textContent = 'Destinasi Ke-2 (Hospital Kerajaan)';
        } else {
          label.textContent = 'Pusat Perubatan Ke-2';
        }
      }
    }
    if (nameEl) nameEl.textContent = state.returnName;
    if (iconEl) {
      if (state.stop4Type === 'return') {
        iconEl.textContent = '🔄';
      } else {
        const cat = state.stop4Category || '';
        if (cat.includes('Klinik') || cat.includes('Poliklinik')) iconEl.textContent = '💊';
        else if (cat.includes('Dialisis')) iconEl.textContent = '🩸';
        else if (cat.includes('Bersalin')) iconEl.textContent = '👶';
        else if (cat.includes('Kesihatan')) iconEl.textContent = '🩺';
        else if (cat.includes('Swasta')) iconEl.textContent = '🏨';
        else iconEl.textContent = '🏥';
      }
    }
  }
}

function initLocationModal() {
  const modal = document.getElementById('locationPickerModal');
  const closeBtn = document.getElementById('closeLocationModalBtn');
  const title = document.getElementById('locationModalTitle');
  const content = document.getElementById('locationPickerContent');

  const rowPangkalan = document.getElementById('stopPangkalanRow');
  const rowPickup = document.getElementById('stopPickupRow');
  const rowDest = document.getElementById('stopDestRow');

  if (closeBtn && modal) {
    closeBtn.addEventListener('click', () => modal.classList.remove('show'));
  }

  // STOP 1: PANGKALAN BERTOLAK
  if (rowPangkalan) {
    rowPangkalan.addEventListener('click', () => {
      playClickSound();
      title.textContent = 'Pilih Pangkalan Ambulans Bertolak';
      content.innerHTML = `
        <div style="display:flex; flex-direction:column; gap:10px;">
          <div class="service-card ${state.currentHub.id === 'kok_lanas' ? 'selected' : ''}" data-hub="kok_lanas">
            <div class="service-card-left">
              <span style="font-size:1.4rem;">🏛️</span>
              <div class="service-texts">
                <span class="service-name">HQ Pusat Rawatan Kok Lanas (Kelantan)</span>
                <span class="service-desc">Plat: VPQ 7606 • Abe Di / Syalihan • 24 Jam Kecemasan</span>
                <span style="font-size:0.68rem; color:var(--text-muted); margin-top:2px; display:block;">${HUBS.KOK_LANAS.address}</span>
              </div>
            </div>
            <div class="service-price-col">
              <span class="dist-badge-live">Kelantan HQ</span>
            </div>
          </div>

          <div class="service-card ${state.currentHub.id === 'raub' ? 'selected' : ''}" data-hub="raub">
            <div class="service-card-left">
              <span style="font-size:1.4rem;">🏛️</span>
              <div class="service-texts">
                <span class="service-name">Al-Farhain Medical Center (Cawangan Raub, Pahang)</span>
                <span class="service-desc">Plat: DFG 7606 • Abe Din Estimos • 24 Jam Kecemasan</span>
                <span style="font-size:0.68rem; color:var(--text-muted); margin-top:2px; display:block;">${HUBS.RAUB.address}</span>
              </div>
            </div>
            <div class="service-price-col">
              <span class="dist-badge-live">Pahang Hub</span>
            </div>
          </div>

          <div class="presets-section-title" style="margin-top:8px;">Cawangan Lain Al-Farhain</div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
            ${OTHER_BRANCHES.map(b => `
              <div class="service-card ${state.currentHub.id === b.id ? 'selected' : ''}" data-hub="${b.id}" style="padding:10px;">
                <div style="font-size:0.75rem; font-weight:700;">${b.name.replace('Al-Farhain Medical Center (Cawangan ', '').replace(')', '')}</div>
                <div style="font-size:0.65rem; color:var(--text-muted);">${b.state}</div>
              </div>
            `).join('')}
          </div>
        </div>
      `;

      content.querySelectorAll('.service-card').forEach(c => {
        c.addEventListener('click', () => {
          switchBranch(c.dataset.hub);
          modal.classList.remove('show');
        });
      });

      modal.classList.add('show');
    });
  }

  // STOP 2: LOKASI PENGAMBILAN PESAKIT (PATIENT ADDRESS)
  if (rowPickup) {
    rowPickup.addEventListener('click', () => {
      openPickupLocationModal();
    });
  }

  // STOP 3: PUSAT PERUBATAN TUJUAN (DESTINASI 1)
  if (rowDest) {
    rowDest.addEventListener('click', () => {
      openMedicalCenterModal('dest');
    });
  }

  // STOP 4 CONTROLS: Hantar Pulang & Destinasi Ke-2
  initStop4Controls();
}

function initStop4Controls() {
  const btnReturn = document.getElementById('btnAddReturnHome');
  const btnDest2 = document.getElementById('btnAddSecondDest');
  const btnRemove = document.getElementById('btnRemoveStop4');
  const rowStop4 = document.getElementById('stopReturnRow');

  if (btnReturn) {
    btnReturn.addEventListener('click', () => {
      playCalculateChime();
      setStop4ReturnLocation(
        `Kediaman Pesakit (Pulang)`,
        state.pickupAddress,
        [...state.pickupCoords]
      );
    });
  }

  if (btnDest2) {
    btnDest2.addEventListener('click', () => {
      playClickSound();
      openMedicalCenterModal('stop4');
    });
  }

  if (btnRemove) {
    btnRemove.addEventListener('click', (e) => {
      e.stopPropagation();
      playClickSound();
      state.hasStop4 = false;
      state.returnCoords = null;
      state.leg3Km = 0;
      state.leg3DurationMin = 0;
      state.leg3Geometry = null;
      syncStop4UI();
      calculateMultiLegRoute(true);
    });
  }

  if (rowStop4) {
    rowStop4.addEventListener('click', () => {
      playClickSound();
      openMedicalCenterModal('stop4');
    });
  }
}

/* =========================================================================
   ENHANCED PICKUP LOCATION PICKER & SEARCH ORCHESTRATOR (AFAMS)
   ========================================================================= */

let currentPickupSearchSession = null;
let confirmMapInstance = null;
let confirmMarkerInstance = null;

function openPickupLocationModal() {
  const modal = document.getElementById('locationPickerModal');
  const title = document.getElementById('locationModalTitle');
  const content = document.getElementById('locationPickerContent');
  if (!modal || !content) return;

  playClickSound();
  title.textContent = 'Lokasi pengambilan pesakit';

  let activeCategory = 'all';
  let activeRegionId = 'branch_near';

  content.innerHTML = `
    <div class="pickup-picker-wrapper">
      <div class="pickup-modal-header">
        <p class="pickup-modal-subtitle">Pilih lokasi sebenar pesakit untuk diambil.</p>
      </div>

      <!-- Search Input -->
      <div class="pickup-search-box">
        <span class="pickup-search-icon">🔍</span>
        <input type="text" id="pickupSearchInput" class="pickup-search-input" placeholder="Cari alamat, hospital, klinik atau nama tempat" autocomplete="off">
        <button type="button" id="clearPickupSearchBtn" class="pickup-search-clear" style="display:none;" title="Padam carian">&times;</button>
      </div>

      <!-- Category Filter Chips -->
      <div class="pickup-chips-row" id="pickupCatChipsRow">
        ${PICKUP_CATEGORIES.map(c => `
          <button type="button" class="pickup-chip-btn ${c.id === 'all' ? 'active' : ''}" data-cat="${escapeHtml(c.id)}">
            <span>${c.icon}</span> <span>${escapeHtml(c.label)}</span>
          </button>
        `).join('')}
      </div>

      <!-- Quick Actions: Device GPS & Interactive Pin Placement -->
      <div class="pickup-quick-actions">
        <button type="button" class="pickup-action-pill-btn primary" id="btnPickupDeviceGps">
          <span>📍</span> <span>Gunakan lokasi semasa</span>
        </button>
        <button type="button" class="pickup-action-pill-btn" id="btnPickupPickOnMap">
          <span>🗺️</span> <span>Pilih pada peta</span>
        </button>
      </div>

      <!-- Optional Search Area Filter -->
      <div class="pickup-region-bar">
        <span>Kawasan carian:</span>
        <select id="pickupRegionSelect" class="pickup-region-select">
          ${SEARCH_REGIONS.map(r => `
            <option value="${r.id}" ${r.id === 'branch_near' ? 'selected' : ''}>${escapeHtml(r.label)}</option>
          `).join('')}
        </select>
      </div>

      <!-- Search Results List -->
      <div id="pickupResultsList" class="pickup-results-container">
        <div style="text-align:center; padding:16px; color:var(--text-muted); font-size:0.75rem;">
          Memuatkan fasiliti & kawasan sekitar...
        </div>
      </div>

      <!-- Text Search Fallback -->
      <div id="pickupFallbackSearchContainer" style="display:none;">
        <button type="button" id="btnPickupTextSearch" class="pickup-text-search-btn">
          <span>🔍</span> <span>Cari lebih banyak tempat di Google Maps (Carian Teks)</span>
        </button>
      </div>
    </div>
  `;

  const searchInput = content.querySelector('#pickupSearchInput');
  const clearBtn = content.querySelector('#clearPickupSearchBtn');
  const chipsRow = content.querySelector('#pickupCatChipsRow');
  const regionSelect = content.querySelector('#pickupRegionSelect');
  const resultsContainer = content.querySelector('#pickupResultsList');
  const fallbackBox = content.querySelector('#pickupFallbackSearchContainer');
  const btnTextSearch = content.querySelector('#btnPickupTextSearch');
  const btnGps = content.querySelector('#btnPickupDeviceGps');
  const btnMap = content.querySelector('#btnPickupPickOnMap');

  // Initialize search session
  if (currentPickupSearchSession) {
    currentPickupSearchSession.destroy();
  }

  currentPickupSearchSession = new LocationSearchSession({
    hubCoords: state.currentHub.coords,
    defaultCategory: activeCategory,
    defaultRegionId: activeRegionId,
    onLoading: (isLoading) => {
      if (isLoading && searchInput?.value.trim().length >= 2) {
        resultsContainer.innerHTML = `
          <div style="text-align:center; padding:24px; color:var(--text-muted); font-size:0.78rem;">
            <div class="spinner" style="display:inline-block; margin-bottom:8px;">⏳</div>
            <div>Mencari lokasi di direktori & Google Maps...</div>
          </div>
        `;
      }
    },
    onResults: (results, meta) => {
      renderPickupResults(results, resultsContainer, meta);
      if (fallbackBox) {
        fallbackBox.style.display = (meta.query && meta.query.length >= 2 && !meta.isTextSearchFallback)
          ? 'block'
          : 'none';
      }
    },
    onError: (err) => {
      resultsContainer.innerHTML = `
        <div style="text-align:center; padding:16px; background:#FFF1F2; border:1px solid #FECDD3; border-radius:8px; color:#9F1239; font-size:0.76rem;">
          <div style="font-size:1.4rem; margin-bottom:4px;">⚠️</div>
          <strong>Penyedia carian tidak dapat dihubungi</strong>
          <p style="margin:4px 0 8px 0;">Sila cuba semula atau pilih lokasi terus pada peta.</p>
          <button type="button" class="pickup-action-pill-btn" id="btnRetrySearch">Cuba Semula</button>
        </div>
      `;
      const retryBtn = resultsContainer.querySelector('#btnRetrySearch');
      if (retryBtn) {
        retryBtn.addEventListener('click', () => {
          currentPickupSearchSession.executeSearch(searchInput.value);
        });
      }
    }
  });

  // Handle Search Input
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      // Invalidate confirmed state while typing
      state.pickupLocationConfirmed = false;
      const q = e.target.value;
      if (clearBtn) clearBtn.style.display = q ? 'flex' : 'none';
      currentPickupSearchSession.onInput(q);
    });

    searchInput.addEventListener('compositionstart', () => {
      currentPickupSearchSession.setCompositionState(true);
    });
    searchInput.addEventListener('compositionend', (e) => {
      currentPickupSearchSession.setCompositionState(false);
      currentPickupSearchSession.onInput(e.target.value);
    });
  }

  // Clear Button
  if (clearBtn && searchInput) {
    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      clearBtn.style.display = 'none';
      state.pickupLocationConfirmed = false;
      currentPickupSearchSession.onInput('');
      searchInput.focus();
    });
  }

  // Category Chips
  if (chipsRow) {
    chipsRow.querySelectorAll('.pickup-chip-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        playClickSound();
        chipsRow.querySelectorAll('.pickup-chip-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        activeCategory = btn.dataset.cat;
        currentPickupSearchSession.setCategory(activeCategory);
      });
    });
  }

  // Region Bias Select
  if (regionSelect) {
    regionSelect.addEventListener('change', () => {
      activeRegionId = regionSelect.value;
      currentPickupSearchSession.setRegion(activeRegionId);
    });
  }

  // Fallback Text Search Button
  if (btnTextSearch) {
    btnTextSearch.addEventListener('click', () => {
      playClickSound();
      currentPickupSearchSession.executeSearch(searchInput?.value || '', {
        immediate: true,
        isTextSearchFallback: true
      });
    });
  }

  // Quick Action: Device Geolocation
  if (btnGps) {
    btnGps.addEventListener('click', async () => {
      playClickSound();
      resultsContainer.innerHTML = `
        <div style="text-align:center; padding:24px; color:#0F766E; font-size:0.8rem;">
          <div style="font-size:1.6rem; margin-bottom:6px;">📡</div>
          <strong>Mengakses lokasi GPS peranti...</strong>
          <p style="font-size:0.72rem; color:var(--text-muted); margin-top:4px;">Sila benarkan akses lokasi pada peranti anda jika diminta.</p>
        </div>
      `;

      try {
        const deviceLocation = await getDeviceCurrentLocation();
        playSuccessChime();
        openPickupConfirmationView(deviceLocation);
      } catch (err) {
        resultsContainer.innerHTML = `
          <div style="padding:14px; background:#FFFBEB; border:1.5px solid #FCD34D; border-radius:8px; color:#92400E; font-size:0.76rem; text-align:center;">
            <div style="font-size:1.4rem; margin-bottom:4px;">⚠️</div>
            <strong>${escapeHtml(err.message)}</strong>
            <p style="margin:6px 0 10px 0; font-size:0.72rem;">Anda masih boleh memilih lokasi dengan menaip nama tempat atau meletakkan pin pada peta.</p>
            <div style="display:flex; justify-content:center; gap:8px;">
              <button type="button" class="pickup-action-pill-btn primary" id="btnDismissGpsErr">Kembali ke Senarai</button>
              <button type="button" class="pickup-action-pill-btn" id="btnGpsPickMap">Pilih pada Peta</button>
            </div>
          </div>
        `;

        resultsContainer.querySelector('#btnDismissGpsErr')?.addEventListener('click', () => {
          currentPickupSearchSession.executeSearch(searchInput?.value || '', { immediate: true });
        });

        resultsContainer.querySelector('#btnGpsPickMap')?.addEventListener('click', () => {
          openPickupConfirmationView({
            name: 'Lokasi Peta Pilihan Pengguna',
            address: 'Ditetapkan secara manual pada peta',
            coords: state.pickupCoords || state.currentHub.coords,
            category: 'Rumah / Kediaman',
            isBroadArea: false,
            source: 'map_pin'
          });
        });
      }
    });
  }

  // Quick Action: Pick on Map
  if (btnMap) {
    btnMap.addEventListener('click', () => {
      playClickSound();
      openPickupConfirmationView({
        name: 'Lokasi Peta Pilihan Pengguna',
        address: 'Ditetapkan secara manual pada peta',
        coords: state.pickupCoords || state.currentHub.coords,
        category: 'Rumah / Kediaman',
        isBroadArea: false,
        source: 'map_pin'
      });
    });
  }

  // Initial execution to populate verified directory facilities
  currentPickupSearchSession.executeSearch('', { immediate: true });

  modal.classList.add('show');
  if (searchInput) setTimeout(() => searchInput.focus(), 250);
}

function renderPickupResults(results, container, meta = {}) {
  if (!container) return;

  if (!results || results.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding:24px 16px; color:var(--text-muted); font-size:0.78rem;">
        <div style="font-size:2rem; margin-bottom:6px;">📍</div>
        <strong style="color:var(--text-heading); font-size:0.86rem; display:block;">Tiada lokasi dijumpai bagi kategori ini</strong>
        <p style="margin:4px 0 12px 0; font-size:0.72rem; line-height:1.4;">
          Cuba carian semua kategori atau letakkan pin terus pada peta.
        </p>
        <div style="display:flex; justify-content:center; gap:8px;">
          <button type="button" class="pickup-action-pill-btn primary" id="btnSearchAllEmptyFallback">
            🔍 Cari semua lokasi
          </button>
          <button type="button" class="pickup-action-pill-btn" id="btnPickMapEmptyFallback">
            🗺️ Pilih pada peta
          </button>
        </div>
      </div>
    `;

    container.querySelector('#btnSearchAllEmptyFallback')?.addEventListener('click', () => {
      playClickSound();
      const allChip = document.querySelector('#pickupCatChipsRow .pickup-chip-btn[data-cat="all"]');
      if (allChip) allChip.click();
    });

    container.querySelector('#btnPickMapEmptyFallback')?.addEventListener('click', () => {
      playClickSound();
      openPickupConfirmationView({
        name: 'Lokasi Peta Pilihan Pengguna',
        address: 'Ditetapkan secara manual pada peta',
        coords: state.pickupCoords || state.currentHub.coords,
        category: 'Rumah / Kediaman',
        isBroadArea: false,
        source: 'map_pin'
      });
    });
    return;
  }

  const categoryIcons = {
    'Hospital Kerajaan': '🏥',
    'Hospital Swasta': '🏨',
    'Klinik Swasta': '💊',
    'Klinik Kesihatan': '🩺',
    'Pusat Dialisis': '🩸',
    'Rumah / Kediaman': '🏠',
    'Lokasi Lain': '📍'
  };

  container.innerHTML = results.map((item, idx) => {
    const icon = categoryIcons[item.category] || '📍';
    const isSelected = state.pickupCoords && item.coords &&
      Math.abs(state.pickupCoords[0] - item.coords[0]) < 0.0001 &&
      Math.abs(state.pickupCoords[1] - item.coords[1]) < 0.0001;

    let distHtml = '';
    if (typeof item.directDistanceKm === 'number') {
      distHtml = `
        <span class="pickup-distance-pill">~${item.directDistanceKm} KM</span>
        <span class="pickup-distance-sub">(lurus)</span>
      `;
    }

    return `
      <div class="pickup-result-card ${isSelected ? 'selected' : ''}" data-idx="${idx}">
        <div class="pickup-res-left">
          <div class="pickup-res-title-row">
            <span style="font-size:1rem;">${icon}</span>
            <span class="pickup-res-name">${escapeHtml(item.name)}</span>
            ${item.isVerified ? `<span class="pickup-res-badge-verified">✓ Disahkan AMC</span>` : ''}
            ${item.category ? `<span class="pickup-res-badge-category">${escapeHtml(item.category)}</span>` : ''}
          </div>
          <div class="pickup-res-addr">${escapeHtml(item.address || item.name)}</div>
          <div class="pickup-res-source">Sumber: ${escapeHtml(item.sourceLabel || 'Direktori')}</div>
        </div>
        <div class="pickup-res-right">
          ${distHtml}
        </div>
      </div>
    `;
  }).join('');

  container.querySelectorAll('.pickup-result-card').forEach(card => {
    card.addEventListener('click', async () => {
      playClickSound();
      const idx = parseInt(card.dataset.idx, 10);
      const chosen = results[idx];
      if (!chosen) return;

      card.style.opacity = '0.6';

      try {
        const resolved = await currentPickupSearchSession.resolvePlaceDetails(chosen);
        openPickupConfirmationView(resolved);
      } catch (e) {
        openPickupConfirmationView(chosen);
      }
    });
  });
}

function openPickupConfirmationView(placeItem) {
  const modal = document.getElementById('locationPickerModal');
  const title = document.getElementById('locationModalTitle');
  const content = document.getElementById('locationPickerContent');
  if (!modal || !content) return;

  title.textContent = 'Sahkan Lokasi Pengambilan';

  let currentCategory = placeItem.category || 'Rumah / Kediaman';
  let confirmedCoords = placeItem.coords ? [...placeItem.coords] : [...state.currentHub.coords];
  const originalCoords = placeItem.coords ? [...placeItem.coords] : [...state.currentHub.coords];
  let isPinAdjusted = false;

  const categoryOptions = [
    { id: 'Rumah / Kediaman', label: 'Rumah / Kediaman', icon: '🏠' },
    { id: 'Hospital Kerajaan', label: 'Hospital Kerajaan', icon: '🏥' },
    { id: 'Hospital Swasta', label: 'Hospital Swasta', icon: '🏨' },
    { id: 'Klinik Swasta', label: 'Klinik Swasta', icon: '💊' },
    { id: 'Lain-lain', label: 'Lain-lain', icon: '📍' }
  ];

  content.innerHTML = `
    <div class="pickup-confirm-box">
      <!-- Selected Facility / Place Header Card -->
      <div class="confirm-place-header">
        <div class="confirm-place-name">${escapeHtml(placeItem.name)}</div>
        <div class="confirm-place-address">${escapeHtml(placeItem.address || placeItem.name)}</div>

        <!-- Category Selector -->
        <div style="font-size:0.68rem; font-weight:800; color:var(--text-muted); margin-top:8px; text-transform:uppercase;">
          Kategori Lokasi Pengambilan:
        </div>
        <div class="confirm-category-selector-row" id="confirmCatSelectorRow">
          ${categoryOptions.map(cat => `
            <button type="button" class="confirm-cat-pill ${cat.id === currentCategory ? 'active' : ''}" data-cat="${escapeHtml(cat.id)}">
              <span>${cat.icon}</span> <span>${escapeHtml(cat.label)}</span>
            </button>
          `).join('')}
        </div>
      </div>

      ${placeItem.isBroadArea ? `
        <div class="confirm-broad-warning">
          <strong>⚠️ Kawasan Pusat Bandar / Daerah:</strong>
          <div>Pilihan ini merujuk kepada kawasan umum. Sila seret pin merah pada peta atau masukkan alamat jalan/premis penuh bagi memastikan kru ambulans tiba ke lokasi tepat.</div>
        </div>
      ` : ''}

      <!-- Interactive Pin Map -->
      <div class="confirm-map-container" id="confirmPickupMiniMap"></div>
      <div class="confirm-pin-helper" id="confirmPinHelperText">
        <span>📍</span>
        <span id="confirmCoordsLabel">Koordinat: ${confirmedCoords[0].toFixed(5)}, ${confirmedCoords[1].toFixed(5)}</span>
      </div>

      <!-- Specific Entrance & Unit Inputs -->
      <div class="confirm-inputs-grid">
        <div class="confirm-field">
          <label>No. Rumah / Blok / Tingkat / Wad (Pilihan):</label>
          <input type="text" id="confirmUnitInput" placeholder="Cth: No. 14, Jalan Melati 2 / Wad 4A Tingkat 2" value="${escapeHtml(placeItem.unitNotes || '')}">
        </div>

        <div class="confirm-field">
          <label>Pintu Masuk Ambulans / Panduan Laluan (Pilihan):</label>
          <input type="text" id="confirmEntranceInput" placeholder="Cth: Unit Kecemasan & Trauma (A&E) / Lobi Utama / Pagar Belakang" value="${escapeHtml(placeItem.entranceNotes || '')}">
        </div>
      </div>

      <!-- Action Buttons -->
      <div class="confirm-actions-row">
        <button type="button" class="btn-confirm-cancel" id="btnConfirmBackSearch">
          ← Tukar Carian
        </button>
        <button type="button" class="btn-confirm-submit" id="btnConfirmSubmitPickup">
          <span>Sahkan Pengambilan</span> <span>➔</span>
        </button>
      </div>
    </div>
  `;

  // Attach Category Selector
  const catRow = content.querySelector('#confirmCatSelectorRow');
  if (catRow) {
    catRow.querySelectorAll('.confirm-cat-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        catRow.querySelectorAll('.confirm-cat-pill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        currentCategory = btn.dataset.cat;
      });
    });
  }

  // Initialize Interactive Draggable Leaflet / Google Mini Map
  const coordsLabel = content.querySelector('#confirmCoordsLabel');
  setTimeout(() => {
    initConfirmDraggableMap('confirmPickupMiniMap', confirmedCoords, (newCoords) => {
      confirmedCoords = newCoords;
      isPinAdjusted = true;
      if (coordsLabel) {
        coordsLabel.textContent = `Koordinat: ${confirmedCoords[0].toFixed(5)}, ${confirmedCoords[1].toFixed(5)} (Pin dilaraskan)`;
      }
    });
  }, 100);

  // Back to Search
  content.querySelector('#btnConfirmBackSearch')?.addEventListener('click', () => {
    playClickSound();
    openPickupLocationModal();
  });

  // Submit and Confirm Pickup
  content.querySelector('#btnConfirmSubmitPickup')?.addEventListener('click', () => {
    playClickSound();
    const unitText = content.querySelector('#confirmUnitInput')?.value.trim() || '';
    const entranceText = content.querySelector('#confirmEntranceInput')?.value.trim() || '';

    const instructionParts = [unitText, entranceText].filter(Boolean);
    const fullInstructions = instructionParts.join(' • ');

    setPatientPickupLocation({
      name: placeItem.name,
      address: placeItem.address || placeItem.name,
      coords: confirmedCoords,
      originalCoords: isPinAdjusted ? originalCoords : confirmedCoords,
      category: currentCategory,
      placeId: placeItem.placeId || null,
      facilityId: placeItem.id || null,
      source: placeItem.source || 'custom',
      instructions: fullInstructions,
      confirmed: true
    });

    modal.classList.remove('show');
  });
}

function initConfirmDraggableMap(containerId, coords, onPinMoved) {
  if (confirmMapInstance) {
    try { confirmMapInstance.remove(); } catch (e) {}
    confirmMapInstance = null;
  }

  const container = document.getElementById(containerId);
  if (!container) return;

  if (typeof window.L !== 'undefined') {
    try {
      confirmMapInstance = window.L.map(containerId, {
        zoomControl: true,
        attributionControl: false
      }).setView(coords, 16);

      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19
      }).addTo(confirmMapInstance);

      const customIcon = window.L.divIcon({
        className: 'custom-confirm-pin',
        html: `<div style="background:#C61E2F; width:30px; height:30px; border-radius:50% 50% 50% 0; transform:rotate(-45deg); border:2.5px solid #FFFFFF; box-shadow:0 3px 10px rgba(198,30,47,0.5); display:flex; align-items:center; justify-content:center;"><span style="transform:rotate(45deg); font-size:14px; color:#FFFFFF; font-weight:900;">📍</span></div>`,
        iconSize: [30, 30],
        iconAnchor: [15, 30]
      });

      confirmMarkerInstance = window.L.marker(coords, {
        draggable: true,
        icon: customIcon
      }).addTo(confirmMapInstance);

      confirmMarkerInstance.on('dragend', (e) => {
        const latLng = e.target.getLatLng();
        if (typeof onPinMoved === 'function') {
          onPinMoved([latLng.lat, latLng.lng]);
        }
      });

      confirmMapInstance.on('click', (e) => {
        confirmMarkerInstance.setLatLng(e.latlng);
        if (typeof onPinMoved === 'function') {
          onPinMoved([e.latlng.lat, e.latlng.lng]);
        }
      });

      setTimeout(() => {
        try { confirmMapInstance.invalidateSize(); } catch (e) {}
      }, 150);
      return;
    } catch (err) {
      console.warn('[ConfirmMap] Leaflet init error:', err);
    }
  }

  // Fallback placeholder if Leaflet is not ready
  container.innerHTML = `
    <div style="height:100%; display:flex; align-items:center; justify-content:center; background:#F8FAFC; color:#64748B; font-size:0.75rem; text-align:center; padding:10px;">
      📍 Kedudukan Pin: ${coords[0].toFixed(5)}, ${coords[1].toFixed(5)}
    </div>
  `;
}

/* =========================================================================
   COMPREHENSIVE MEDICAL CENTER & CUSTOM ADDRESS MODAL (DESTINASI 1 & STOP 4)
   ========================================================================= */
function openMedicalCenterModal(target = 'dest') {
  const modal = document.getElementById('locationPickerModal');
  const title = document.getElementById('locationModalTitle');
  const content = document.getElementById('locationPickerContent');
  if (!modal || !content) return;

  playClickSound();

  const isStop4 = target === 'stop4';
  title.textContent = isStop4
    ? 'Pilih Destinasi Ke-2 / Hantar Pulang'
    : 'Pilih Pusat Perubatan Tujuan (Destinasi 1)';

  const refName = isStop4 ? state.destinationName : state.pickupName;
  const refTypeLabel = isStop4 ? 'Pusat Perubatan 1' : 'Lokasi Pesakit';
  const refCoords = isStop4 ? state.destinationCoords : state.pickupCoords;

  let currentCategory = 'all';
  let customCoords = null;

  content.innerHTML = `
    <div class="modal-hub-banner" style="${isStop4 ? 'border-color: rgba(124, 58, 237, 0.3); background: #F5F3FF;' : ''}">
      <span>${isStop4 ? '🔄' : '📍'}</span>
      <div style="flex:1;">
        <span style="font-size:0.7rem; color:var(--text-muted); display:block;">Diukur Dari ${refTypeLabel}:</span>
        <strong style="color:${isStop4 ? '#7C3AED' : 'var(--amc-teal-dark)'};">${escapeHtml(refName)}</strong>
      </div>
    </div>

    ${isStop4 ? `
      <!-- Quick Return to Home Option -->
      <button type="button" class="pick-map-action-btn" id="btnQuickReturnHome" style="border-color:#7C3AED; background:#FAF5FF; color:#6D28D9; margin-bottom:12px;">
        <span>🏠</span>
        <span><b>Hantar Pulang ke Kediaman Pesakit</b> (${escapeHtml(state.pickupName)})</span>
        <span>✓</span>
      </button>
    ` : ''}

    <!-- Search Input -->
    <div class="patient-search-wrapper">
      <span class="search-icon">🔍</span>
      <input type="text" id="medicalCenterSearchInput" class="patient-search-input" placeholder="Cari hospital, klinik, pusat dialisis, poliklinik..." autocomplete="off">
    </div>

    <!-- Category Filter Pills -->
    <div class="dest-cat-pills-row" id="destCatPillsContainer">
      <button type="button" class="dest-cat-pill active" data-cat="all">Semua</button>
      <button type="button" class="dest-cat-pill" data-cat="Klinik Swasta / Poliklinik">💊 Poliklinik & Klinik Swasta</button>
      <button type="button" class="dest-cat-pill" data-cat="Hospital Swasta">🏨 Hospital Swasta</button>
      <button type="button" class="dest-cat-pill" data-cat="Pusat Dialisis">🩸 Pusat Dialisis</button>
      <button type="button" class="dest-cat-pill" data-cat="Pusat Bersalin & Pakar">👶 Pusat Bersalin & Pakar</button>
      <button type="button" class="dest-cat-pill" data-cat="Hospital Kerajaan">🏥 Hospital Kerajaan</button>
      <button type="button" class="dest-cat-pill" data-cat="Klinik Kesihatan">🩺 Klinik Kesihatan</button>
      <button type="button" class="dest-cat-pill" data-cat="custom" style="border-color:#007D77; color:#007D77;">✍️ Alamat Tersuai</button>
    </div>

    <!-- Custom Address Box (User Editable) -->
    <div class="custom-dest-box" id="customAddressBox" style="display:none;">
      <div class="custom-dest-box-header">
        <div class="custom-dest-title">
          <span>✍️</span> <span>Tulis Alamat Sendiri / Fasiliti Tersuai</span>
        </div>
        <span style="font-size:0.68rem; color:var(--text-muted);">Di seluruh Malaysia</span>
      </div>

      <div class="custom-field-group">
        <label class="custom-field-label">Nama Fasiliti / Lokasi</label>
        <input type="text" id="customDestNameInput" class="custom-input-field" placeholder="Cth: Klinik Primer Kok Lanas / Pusat Hemodialisis Swasta / Rumah">
      </div>

      <div class="custom-field-group">
        <label class="custom-field-label">Alamat / Kawasan (Untuk Carian Peta OSM)</label>
        <input type="text" id="customDestAddressInput" class="custom-input-field" placeholder="Cth: Ketereh, Kota Bharu, Kelantan">
      </div>

      <div id="customGeocodeResults" class="geocoding-results-list" style="display:none; margin:8px 0;"></div>

      <div class="custom-dest-actions">
        <button type="button" class="btn-geocode-search" id="btnGeocodeCustom">
          <span>🔍</span> <span>Cari Koordinat di Peta OSM</span>
        </button>
        <button type="button" class="btn-confirm-custom-dest" id="btnConfirmCustomLocation">
          <span>✅</span> <span>Guna Lokasi Ini</span>
        </button>
      </div>
    </div>

    <!-- Medical Centers List -->
    <div id="destListContainer" style="display:flex; flex-direction:column; gap:8px; max-height:320px; overflow-y:auto; padding-right:2px;">
      ${renderPresetDestCards(PRESET_DESTINATIONS, target)}
    </div>
  `;

  const searchInput = content.querySelector('#medicalCenterSearchInput');
  const destList = content.querySelector('#destListContainer');
  const catPills = content.querySelectorAll('.dest-cat-pill');
  const customBox = content.querySelector('#customAddressBox');
  const btnQuickHome = content.querySelector('#btnQuickReturnHome');

  // Setup Google Places API (New) Autocomplete for destinations
  if (searchInput) {
    setupPlacesAutocomplete(searchInput, {
      biasCoords: state.currentHub.coords,
      onPlaceSelect: (selectedPlace) => {
        playClickSound();
        if (isStop4) {
          setStop4Location(selectedPlace.name, selectedPlace.address, selectedPlace.coords, 'second_dest');
        } else {
          setSelectedDestination(selectedPlace.name, selectedPlace.address, selectedPlace.coords, 'google_places');
        }
        modal.classList.remove('show');
      }
    });
  }

  // Quick Return Home click
  if (btnQuickHome) {
    btnQuickHome.addEventListener('click', () => {
      playCalculateChime();
      setStop4ReturnLocation(
        `Kediaman Pesakit (Pulang ke ${state.pickupName})`,
        state.pickupAddress,
        [...state.pickupCoords]
      );
      modal.classList.remove('show');
    });
  }

  // Filter function
  function applyFilters() {
    const q = searchInput ? searchInput.value.toLowerCase().trim() : '';

    if (currentCategory === 'custom') {
      if (customBox) customBox.style.display = 'block';
      if (destList) destList.style.display = 'none';
      return;
    } else {
      if (customBox) customBox.style.display = 'none';
      if (destList) destList.style.display = 'flex';
    }

    const filtered = PRESET_DESTINATIONS.filter(d => {
      const matchCat = currentCategory === 'all' || d.category === currentCategory;
      const matchQuery = !q ||
        d.name.toLowerCase().includes(q) ||
        (d.shortName && d.shortName.toLowerCase().includes(q)) ||
        d.category.toLowerCase().includes(q) ||
        (d.state && d.state.toLowerCase().includes(q));
      return matchCat && matchQuery;
    });

    if (destList) {
      if (filtered.length) {
        destList.innerHTML = renderPresetDestCards(filtered, target);
        attachDestCardListeners();
      } else {
        destList.innerHTML = `
          <div style="text-align:center; padding:20px; color:var(--text-muted); font-size:0.8rem;">
            <div>🏥 Tiada pusat perubatan dijumpai untuk "${escapeHtml(q)}".</div>
            <button type="button" class="btn-geocode-search" id="btnSwitchToCustomFromEmpty" style="margin:10px auto; width:auto; padding:6px 14px;">
              ✍️ Masukkan sebagai Alamat Tersuai
            </button>
          </div>
        `;
        const btnEmptyCustom = destList.querySelector('#btnSwitchToCustomFromEmpty');
        if (btnEmptyCustom) {
          btnEmptyCustom.addEventListener('click', () => {
            const customPill = content.querySelector('.dest-cat-pill[data-cat="custom"]');
            if (customPill) customPill.click();
            const nameInp = content.querySelector('#customDestNameInput');
            if (nameInp) nameInp.value = q;
          });
        }
      }
    }
  }

  // Attach card click listeners
  function attachDestCardListeners() {
    if (!destList) return;
    destList.querySelectorAll('.service-card').forEach(c => {
      c.addEventListener('click', () => {
        const dId = c.dataset.destId;
        const found = PRESET_DESTINATIONS.find(d => d.id === dId);
        if (found && found.coords) {
          playSuccessChime();
          if (isStop4) {
            setStop4SecondDestLocation(found.id, found.name, found.coords, found.category, found.name);
          } else {
            setDestinationLocation(found.id, found.name, found.coords, found.category);
          }
          modal.classList.remove('show');
        }
      });
    });
  }

  // Category Pills Listeners
  catPills.forEach(pill => {
    pill.addEventListener('click', () => {
      playClickSound();
      catPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      currentCategory = pill.dataset.cat;
      applyFilters();
    });
  });

  // Search Input Listener
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      if (currentCategory === 'custom') {
        const customPill = content.querySelector('.dest-cat-pill[data-cat="all"]');
        if (customPill) {
          catPills.forEach(p => p.classList.remove('active'));
          customPill.classList.add('active');
          currentCategory = 'all';
        }
      }
      applyFilters();
    });
  }

  // Custom Address Controls
  const customNameInput = content.querySelector('#customDestNameInput');
  const customAddressInput = content.querySelector('#customDestAddressInput');
  const btnGeocode = content.querySelector('#btnGeocodeCustom');
  const btnConfirmCustom = content.querySelector('#btnConfirmCustomLocation');
  const geocodeResultsBox = content.querySelector('#customGeocodeResults');

  if (btnGeocode) {
    btnGeocode.addEventListener('click', async () => {
      const q = (customAddressInput?.value || customNameInput?.value || '').trim();
      if (!q) {
        alert('Sila taip nama fasiliti atau alamat untuk dicari di peta.');
        return;
      }

      playClickSound();
      geocodeResultsBox.style.display = 'block';
      geocodeResultsBox.innerHTML = '<div style="font-size:0.75rem; color:var(--text-muted); padding:8px; text-align:center;">🔍 Mencari lokasi tepat di OpenStreetMap...</div>';

      const results = await searchAddressGeocode(q, state.currentHub.state);
      if (results.length) {
        geocodeResultsBox.innerHTML = `
          <div style="font-size:0.68rem; font-weight:800; color:#0284C7; text-transform:uppercase; margin-bottom:4px;">
            Pilih Lokasi Dijumpai (${results.length}):
          </div>
          ${results.map(r => {
            const estDist = haversineKm(refCoords, r.coords, 1.28);
            const estMin = estimateDurationMin(estDist);
            return `
              <div class="geocoding-result-item" data-name="${escapeHtml(r.name)}" data-addr="${escapeHtml(r.address)}" data-lat="${r.coords[0]}" data-lng="${r.coords[1]}">
                <div style="flex:1; padding-right:8px;">
                  <div style="font-size:0.8rem; font-weight:700; color:var(--text-heading);">${escapeHtml(r.name)}</div>
                  <div style="font-size:0.68rem; color:var(--text-muted); line-height:1.3;">${escapeHtml(r.address)}</div>
                </div>
                <div style="text-align:right;">
                  <span class="dist-badge-live">~${estDist} KM</span>
                  <span class="dist-time-sub">~${estMin} min transit</span>
                </div>
              </div>
            `;
          }).join('')}
        `;

        geocodeResultsBox.querySelectorAll('.geocoding-result-item').forEach(item => {
          item.addEventListener('click', () => {
            playClickSound();
            const lat = parseFloat(item.dataset.lat);
            const lng = parseFloat(item.dataset.lng);
            customCoords = [lat, lng];

            if (customNameInput && !customNameInput.value) {
              customNameInput.value = item.dataset.name;
            }
            if (customAddressInput) {
              customAddressInput.value = item.dataset.addr;
            }

            // Highlight chosen
            geocodeResultsBox.querySelectorAll('.geocoding-result-item').forEach(i => i.style.borderColor = 'var(--border-light)');
            item.style.borderColor = '#16A34A';
            item.style.backgroundColor = '#F0FDF4';
          });
        });
      } else {
        geocodeResultsBox.innerHTML = '<div style="font-size:0.72rem; color:var(--text-muted); padding:6px; text-align:center;">Tiada koordinat tepat dijumpai. Anda masih boleh tekan "Guna Lokasi Ini".</div>';
      }
    });
  }

  if (btnConfirmCustom) {
    btnConfirmCustom.addEventListener('click', () => {
      const name = (customNameInput?.value || '').trim() || 'Fasiliti / Alamat Pilihan Pengguna';
      const address = (customAddressInput?.value || '').trim() || name;

      // If coordinates haven't been picked, default to nearby offset of reference coords
      let finalCoords = customCoords;
      if (!finalCoords || !finalCoords.length) {
        finalCoords = [refCoords[0] + 0.015, refCoords[1] + 0.015];
      }

      playSuccessChime();
      if (isStop4) {
        setStop4SecondDestLocation('custom_dest_' + Date.now(), name, finalCoords, 'Alamat Tersuai', address);
      } else {
        setDestinationLocation('custom_dest_' + Date.now(), name, finalCoords, 'Alamat Tersuai');
        state.destinationAddress = address;
      }

      modal.classList.remove('show');
    });
  }

  attachDestCardListeners();
  modal.classList.add('show');
  if (searchInput) setTimeout(() => searchInput.focus(), 200);
}

function renderPresetPickupCards(presets) {
  return presets.map(p => {
    const isCurrent = state.pickupPresetId === p.id || state.pickupName === p.name;
    const estDist = p.coords ? haversineKm(state.originCoords, p.coords, 1.28) : 0;
    const estMin = estimateDurationMin(estDist);
    return `
      <div class="service-card ${isCurrent ? 'selected' : ''}" data-pickup-id="${p.id}">
        <div class="service-card-left">
          <span style="font-size:1.3rem;">📍</span>
          <div class="service-texts">
            <span class="service-name">${escapeHtml(p.name)}</span>
            <span class="service-desc">${escapeHtml(p.address || p.area)}</span>
          </div>
        </div>
        <div class="service-price-col">
          <span class="dist-badge-live">🚗 ~${estDist} KM</span>
          <span class="dist-time-sub">~${estMin} min respon</span>
        </div>
      </div>
    `;
  }).join('');
}

function renderPresetDestCards(dests, target = 'dest') {
  const isStop4 = target === 'stop4';
  const refCoords = isStop4 ? state.destinationCoords : state.pickupCoords;

  const categoryIcons = {
    'Hospital Kerajaan': '🏥',
    'Hospital Swasta': '🏨',
    'Klinik Swasta / Poliklinik': '💊',
    'Pusat Dialisis': '🩸',
    'Pusat Bersalin & Pakar': '👶',
    'Klinik Kesihatan': '🩺'
  };

  const categoryColors = {
    'Hospital Kerajaan': '#0284C7',
    'Hospital Swasta': '#7C3AED',
    'Klinik Swasta / Poliklinik': '#059669',
    'Pusat Dialisis': '#DC2626',
    'Pusat Bersalin & Pakar': '#DB2777',
    'Klinik Kesihatan': '#D97706'
  };

  return dests.map(d => {
    const isCurrent = isStop4
      ? (state.hasStop4 && (state.returnName === d.name || state.returnName === d.shortName))
      : (state.selectedDestId === d.id || state.destinationName === d.name);

    const estDist = d.coords ? haversineKm(refCoords, d.coords, 1.28) : 0;
    const estMin = estimateDurationMin(estDist);
    const icon = categoryIcons[d.category] || '🏥';
    const tagColor = categoryColors[d.category] || 'var(--amc-teal-dark)';

    const isAlFarhain = d.name.toLowerCase().includes('al-farhain');

    return `
      <div class="service-card ${isCurrent ? 'selected' : ''}" data-dest-id="${d.id}" style="${isAlFarhain ? 'border-color: rgba(0, 168, 150, 0.4); background: linear-gradient(135deg, #F0FDF4 0%, #FFFFFF 100%);' : ''}">
        <div class="service-card-left">
          <span style="font-size:1.35rem; display:flex; align-items:center; justify-content:center; width:36px; height:36px; border-radius:10px; background:rgba(0,0,0,0.03); flex-shrink:0;">${icon}</span>
          <div class="service-texts" style="flex:1;">
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <span class="service-name" style="margin-bottom:0;">${escapeHtml(d.name)}</span>
              ${isAlFarhain ? '<span style="font-size:0.62rem; font-weight:800; padding:1px 6px; border-radius:6px; background:#007D77; color:#fff; letter-spacing:0.3px;">AMC CAWANGAN</span>' : ''}
            </div>
            <span class="service-desc" style="display:flex; align-items:center; gap:6px; margin-top:2px;">
              <span style="display:inline-block; font-size:0.68rem; font-weight:700; color:${tagColor};">${escapeHtml(d.category)}</span>
              <span style="color:var(--text-muted); font-size:0.68rem;">•</span>
              <span style="font-size:0.68rem; color:var(--text-muted);">${escapeHtml(d.state)}</span>
            </span>
          </div>
        </div>
        <div class="service-price-col">
          <span class="dist-badge-live">~${estDist} KM</span>
          <span class="dist-time-sub">~${estMin} min transit</span>
        </div>
      </div>
    `;
  }).join('');
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* =========================================================================
   19. SUPABASE CLOUD SYNC
   ========================================================================= */
function initSupabaseIntegration() {
  const urlInput = document.getElementById('supabaseUrlInput');
  const keyInput = document.getElementById('supabaseKeyInput');
  const testBtn = document.getElementById('testSupabaseBtn');
  const saveBtn = document.getElementById('saveSupabaseBtn');
  const resultDiv = document.getElementById('supabaseTestResult');
  const dot = document.getElementById('supabaseDot');

  const config = getStoredSupabaseConfig();
  if (config.url && urlInput) urlInput.value = config.url;
  if (config.key && keyInput) keyInput.value = config.key;

  if (dot) {
    dot.style.background = isSupabaseConfigured() ? '#10B981' : '#F59E0B';
  }

  if (testBtn) {
    testBtn.addEventListener('click', async () => {
      const url = urlInput.value.trim();
      const key = keyInput.value.trim();
      resultDiv.style.display = 'block';
      resultDiv.textContent = 'Menguji sambungan...';
      const res = await testSupabaseConnection(url, key);
      resultDiv.textContent = res.message;
      resultDiv.style.background = res.success ? '#ECFDF5' : '#FEE2E2';
      resultDiv.style.color = res.success ? '#065F46' : '#991B1B';
    });
  }

  if (saveBtn) {
    saveBtn.addEventListener('click', () => {
      const url = urlInput.value.trim();
      const key = keyInput.value.trim();
      saveSupabaseConfig(url, key);
      if (dot) dot.style.background = isSupabaseConfigured() ? '#10B981' : '#F59E0B';
      const modal = document.getElementById('supabaseModal');
      if (modal) modal.classList.remove('show');
      alert('Tetapan Supabase telah disimpan.');
    });
  }
}

/* =========================================================================
   20. MOBILE AUTHENTICATION & SECURITY GATEKEEPER (FIRST PAGE / DRIVER ACCESS)
   ========================================================================= */
function setMobileGateLocked(isLocked) {
  const gateEl = document.getElementById('mobileAuthGate');
  const shellEl = document.getElementById('appShell');
  if (gateEl) {
    if (isLocked) gateEl.classList.remove('hidden');
    else gateEl.classList.add('hidden');
  }
  if (shellEl) {
    if (isLocked) shellEl.classList.add('gate-locked');
    else {
      shellEl.classList.remove('gate-locked');
      // Invalidate Leaflet maps once viewport is visible
      setTimeout(() => {
        if (miniMap) miniMap.invalidateSize();
        if (fullMap) fullMap.invalidateSize();
      }, 300);
    }
  }
}

async function initMobileAuth() {
  const authBtn = document.getElementById('mobileAuthBtn');
  const modal = document.getElementById('mobileAuthModal');
  const closeBtn = document.getElementById('closeMobileAuthModalBtn');

  const formView = document.getElementById('mobileAuthFormContainer');
  const profileView = document.getElementById('mobileAuthProfileContainer');
  const form = document.getElementById('mobileAuthForm');
  const btnTabLogin = document.getElementById('btnMobileTabLogin');
  const btnTabRegister = document.getElementById('btnMobileTabRegister');
  const registerFields = document.getElementById('mobileRegisterFields');
  const btnSubmit = document.getElementById('btnMobileSubmitAuth');
  const statusMsg = document.getElementById('mobileAuthStatusMsg');
  const btnSignOut = document.getElementById('btnMobileSignOut');
  const headerSignOutBtn = document.getElementById('mobileHeaderSignOutBtn');

  // Gatekeeper First Page Elements
  const gateTabLogin = document.getElementById('mobileGateBtnTabLogin');
  const gateTabRegister = document.getElementById('mobileGateBtnTabRegister');
  const gateRegFields = document.getElementById('mobileGateRegisterFields');
  const gateForm = document.getElementById('mobileGateAuthForm');
  const gateSubmitLabel = document.getElementById('mobileGateSubmitLabel');
  const gateStatusMsg = document.getElementById('mobileGateStatusMsg');

  let authMode = 'login'; // 'login' | 'register'
  let gateMode = 'login'; // 'login' | 'register'

  // Production builds: remove 1-click demo logins entirely
  hideDemoLoginUi();

  // Drivers' entry (/pemandu): open on the driver login instead of the patient one.
  if (/^\/pemandu\/?$/.test(window.location.pathname)) {
    document.querySelectorAll('.auth-screen-panel').forEach((p) => {
      p.classList.toggle('active', p.id === 'authScreenDriverLogin');
    });
  }

  // 1. Check existing session on mobile load
  const currentUser = await getCurrentAuthUser();
  const recovery = getPasswordRecoveryState();
  // A reset link signs the user in, but the app stays locked until they choose a password.
  const choosingPassword = recovery === 'active' && Boolean(currentUser);
  updateMobileAuthUI(choosingPassword ? null : currentUser);

  if (choosingPassword) {
    setMobileGateLocked(true);
    showAuthScreen('authScreenNewPassword');
  } else if (currentUser) {
    setMobileGateLocked(false);
    const userRole = resolveUserRole(currentUser.email, currentUser.user_metadata, currentUser.app_access);
    const urlParams = new URLSearchParams(window.location.search);
    if (userRole === 'driver' && !urlParams.has('stay_patient')) {
      window.location.href = '/driver.html';
      return;
    }
  } else {
    setMobileGateLocked(true);
    if (recovery) {
      clearPasswordRecovery();
      showAuthScreen('authScreenForgotPassword');
      showAuthAlert('forgotPasswordAlert', 'Pautan emel itu telah tamat tempoh atau sudah digunakan. Untuk menetapkan semula kata laluan, minta pautan baharu di sini.');
    }
  }

  // 2. 4-Screen State Router
  function showAuthScreen(screenId) {
    playClickSound();
    document.querySelectorAll('.auth-screen-panel').forEach(p => p.classList.remove('active'));
    const target = document.getElementById(screenId);
    if (target) {
      target.classList.add('active');
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  // Role toggle buttons across screens (Login vs Register)
  document.querySelectorAll('[data-action="go-user"]').forEach(btn => {
    btn.addEventListener('click', () => showAuthScreen('authScreenUserLogin'));
  });
  document.querySelectorAll('[data-action="go-driver"]').forEach(btn => {
    btn.addEventListener('click', () => showAuthScreen('authScreenDriverLogin'));
  });
  document.querySelectorAll('[data-action="go-user-register"]').forEach(btn => {
    btn.addEventListener('click', () => showAuthScreen('authScreenUserRegister'));
  });
  document.querySelectorAll('[data-action="go-driver-register"]').forEach(btn => {
    btn.addEventListener('click', () => showAuthScreen('authScreenDriverActivate'));
  });

  // Cross-screen navigation links
  const btnToUserRegister = document.getElementById('btnToUserRegister');
  if (btnToUserRegister) {
    btnToUserRegister.addEventListener('click', () => showAuthScreen('authScreenUserRegister'));
  }

  const btnToUserLoginFromReg = document.getElementById('btnToUserLoginFromReg');
  if (btnToUserLoginFromReg) {
    btnToUserLoginFromReg.addEventListener('click', () => showAuthScreen('authScreenUserLogin'));
  }

  const btnToDriverLogin = document.getElementById('btnToDriverLogin');
  if (btnToDriverLogin) {
    btnToDriverLogin.addEventListener('click', () => showAuthScreen('authScreenDriverLogin'));
  }

  const btnDriverBackToUser = document.getElementById('btnDriverBackToUser');
  if (btnDriverBackToUser) {
    btnDriverBackToUser.addEventListener('click', () => showAuthScreen('authScreenUserLogin'));
  }

  const btnToDriverActivate = document.getElementById('btnToDriverActivate');
  if (btnToDriverActivate) {
    btnToDriverActivate.addEventListener('click', () => showAuthScreen('authScreenDriverActivate'));
  }

  const btnToDriverLoginFromAct = document.getElementById('btnToDriverLoginFromAct');
  if (btnToDriverLoginFromAct) {
    btnToDriverLoginFromAct.addEventListener('click', () => showAuthScreen('authScreenDriverLogin'));
  }

  // Quick Demo Account Auto-Fill Handlers
  document.querySelectorAll('.btn-demo-quick-mobile').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!DEMO_MODE) return;
      const email = btn.dataset.email;
      const pass = btn.dataset.pass;
      const target = btn.dataset.targetForm;

      if (target === 'user') {
        const emailInput = document.getElementById('userLoginEmail');
        const passInput = document.getElementById('userLoginPassword');
        if (emailInput) emailInput.value = email;
        if (passInput) passInput.value = pass;
        showAuthAlert('userLoginAlert', `⚡ Akaun demo dipilih: ${email}. Klik 'Log Masuk' untuk meneruskan.`, true);
      } else if (target === 'driver') {
        const emailInput = document.getElementById('driverLoginEmail');
        const passInput = document.getElementById('driverLoginPassword');
        if (emailInput) emailInput.value = email;
        if (passInput) passInput.value = pass;
        showAuthAlert('driverLoginAlert', `⚡ Akaun demo dipilih: ${email}. Klik 'Log Masuk' untuk semak peranan.`, true);
      }
      playClickSound();
    });
  });

  // Password eye visibility toggles
  document.querySelectorAll('[data-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const inputId = btn.dataset.toggle;
      const input = document.getElementById(inputId);
      if (input) {
        input.type = input.type === 'password' ? 'text' : 'password';
      }
    });
  });

  // Helper to show inline alerts
  function showAuthAlert(alertElId, msg, isSuccess = false) {
    const el = document.getElementById(alertElId);
    if (!el) return;
    el.textContent = msg;
    el.className = `auth-status-alert ${isSuccess ? 'success' : 'error'}`;
    el.style.display = 'block';
  }

  let forgotReturnScreen = 'authScreenUserLogin';
  document.querySelectorAll('.auth-forgot-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      forgotReturnScreen = btn.closest('.auth-screen-panel')?.id || 'authScreenUserLogin';
      const typedEmail = btn.closest('form')?.querySelector('input[type="email"]')?.value.trim();
      const emailInput = document.getElementById('forgotPasswordEmail');
      if (typedEmail) emailInput.value = typedEmail;
      document.getElementById('forgotPasswordAlert').style.display = 'none';
      showAuthScreen('authScreenForgotPassword');
      emailInput.focus({ preventScroll: true });
    });
  });
  document.getElementById('btnForgotBackToLogin')?.addEventListener('click', () => showAuthScreen(forgotReturnScreen));

  document.getElementById('formForgotPassword')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btnForgotPassword');
    const email = document.getElementById('forgotPasswordEmail').value.trim();
    btn.disabled = true;
    btn.textContent = 'Menghantar...';
    const res = await requestPasswordReset(email);
    btn.disabled = false;
    btn.textContent = res.success ? 'Hantar semula pautan' : 'Hantar pautan';
    showAuthAlert('forgotPasswordAlert', res.success
      ? `Jika ${email} berdaftar, pautan untuk menetapkan kata laluan baharu akan dihantar. Semak juga folder spam.`
      : res.error, res.success);
  });

  document.getElementById('formNewPassword')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btnNewPassword');
    const password = document.getElementById('newPasswordInput').value;
    if (password.length < 8) {
      showAuthAlert('newPasswordAlert', 'Kata laluan baharu mestilah sekurang-kurangnya 8 aksara.');
      return;
    }
    if (password !== document.getElementById('newPasswordConfirm').value) {
      showAuthAlert('newPasswordAlert', 'Kata laluan baharu dan pengesahan tidak sepadan.');
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Menyimpan...';
    const res = await completePasswordReset(password);
    if (!res.success) {
      showAuthAlert('newPasswordAlert', res.error);
      btn.disabled = false;
      btn.textContent = 'Simpan kata laluan';
      return;
    }
    showAuthAlert('newPasswordAlert', 'Kata laluan baharu telah disimpan. Membuka akaun anda...', true);
    // Reloading runs the normal signed-in startup, including the driver redirect.
    setTimeout(() => window.location.reload(), 900);
  });

  document.getElementById('btnNewPasswordCancel')?.addEventListener('click', async () => {
    clearPasswordRecovery();
    await signOutUser();
    document.getElementById('formNewPassword').reset();
    showAuthScreen('authScreenUserLogin');
  });

  // 3. Form 1: User Login (Screen 2)
  const formUserLogin = document.getElementById('formUserLogin');
  if (formUserLogin) {
    formUserLogin.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('userLoginEmail')?.value.trim();
      const password = document.getElementById('userLoginPassword')?.value;
      const btn = document.getElementById('btnUserLogin');
      if (btn) { btn.disabled = true; btn.innerHTML = '<span>⏳ Memproses...</span>'; }

      const res = await signInUser(email, password);
      if (res.success) {
        playSuccessChime();
        showAuthAlert('userLoginAlert', 'Log masuk berjaya! Membuka sistem...', true);
        const user = res.user || res.data?.user;
        updateMobileAuthUI(user);
        setTimeout(() => setMobileGateLocked(false), 500);
      } else {
        const arrowSvg = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="13 6 19 12 13 18"></polyline></svg>';
        showAuthAlert('userLoginAlert', res.error || 'Emel atau kata laluan tidak sah.');
        if (btn) { btn.disabled = false; btn.innerHTML = `<span>Log masuk</span> ${arrowSvg}`; }
      }
    });
  }

  // 4. Form 2: User Register (Screen 3)
  const formUserRegister = document.getElementById('formUserRegister');
  if (formUserRegister) {
    formUserRegister.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('userRegName')?.value.trim();
      const phone = document.getElementById('userRegPhone')?.value.trim();
      const email = document.getElementById('userRegEmail')?.value.trim();
      const password = document.getElementById('userRegPassword')?.value;
      const btn = document.getElementById('btnUserRegister');
      if (btn) { btn.disabled = true; btn.innerHTML = '<span>⏳ Mendaftar akaun...</span>'; }

      const res = await signUpUser(email, password, {
        full_name: name,
        phone,
        role: 'patient',
        role_label: 'Pengguna Awam / Waris Pesakit'
      });

      if (res.success) {
        playSuccessChime();
        showAuthAlert('userRegAlert', 'Pendaftaran akaun berjaya! Membuka sistem...', true);
        const user = res.user || res.data?.user;
        updateMobileAuthUI(user);
        setTimeout(() => setMobileGateLocked(false), 500);
      } else {
        const arrowSvg = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="13 6 19 12 13 18"></polyline></svg>';
        showAuthAlert('userRegAlert', res.error || 'Ralat semasa pendaftaran akaun.');
        if (btn) { btn.disabled = false; btn.innerHTML = `<span>Daftar akaun</span> ${arrowSvg}`; }
      }
    });
  }

  // 5. Form 3: Driver Login (Screen 1)
  const formDriverLogin = document.getElementById('formDriverLogin');
  if (formDriverLogin) {
    formDriverLogin.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('driverLoginEmail')?.value.trim();
      const password = document.getElementById('driverLoginPassword')?.value;
      const btn = document.getElementById('btnDriverLogin');
      const arrowSvg = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="13 6 19 12 13 18"></polyline></svg>';
      if (btn) { btn.disabled = true; btn.innerHTML = '<span>⏳ Mengesahkan pemandu...</span>'; }

      // 1. Check Driver Account Status in Local/Portal Registry
      const cleanEmail = (email || '').toLowerCase();
      let driverStatus = 'Aktif'; // default for official demo staff
      let statusReason = '';

      try {
        const storedDrivers = localStorage.getItem('amc_portal_drivers');
        if (storedDrivers) {
          const list = JSON.parse(storedDrivers);
          const found = list.find(d => d.email && d.email.toLowerCase() === cleanEmail);
          if (found) {
            driverStatus = found.account_status || 'Aktif';
            statusReason = found.correction_notes || found.rejection_reason || found.suspension_reason || '';
          }
        }
      } catch (e) {}

      // Block unapproved drivers
      if (driverStatus === 'Menunggu Kelulusan') {
        showAuthAlert('driverLoginAlert', 'Akaun pemandu anda masih dalam status Menunggu Kelulusan HQ. Sila tunggu pengesahan sebelum bertugas.');
        if (btn) { btn.disabled = false; btn.innerHTML = `<span>Log masuk</span> ${arrowSvg}`; }
        return;
      }
      if (driverStatus === 'Perlu Pembetulan') {
        showAuthAlert('driverLoginAlert', `HQ meminta pembetulan: "${statusReason || 'Maklumat lesen/profil tidak lengkap'}". Sila aktifkan semula atau hubungi HQ.`);
        if (btn) { btn.disabled = false; btn.innerHTML = `<span>Log masuk</span> ${arrowSvg}`; }
        return;
      }
      if (driverStatus === 'Digantung') {
        showAuthAlert('driverLoginAlert', `Akaun pemandu ini telah digantung oleh HQ: "${statusReason || 'Tindakan disiplin/operasi'}". Akses dispatch disekat.`);
        if (btn) { btn.disabled = false; btn.innerHTML = `<span>Log masuk</span> ${arrowSvg}`; }
        return;
      }
      if (driverStatus === 'Ditolak') {
        showAuthAlert('driverLoginAlert', `Permohonan akaun pemandu ini telah ditolak oleh HQ: "${statusReason || 'Kelayakan tidak mencukupi'}".`);
        if (btn) { btn.disabled = false; btn.innerHTML = `<span>Log masuk</span> ${arrowSvg}`; }
        return;
      }

      const res = await signInUser(email, password);
      if (res.success) {
        playSuccessChime();
        showAuthAlert('driverLoginAlert', 'Pengesahan berjaya! Membuka Portal Pemandu...', true);
        const user = res.user || res.data?.user;
        updateMobileAuthUI(user);
        setTimeout(() => {
          window.location.href = '/driver.html';
        }, 600);
      } else {
        showAuthAlert('driverLoginAlert', res.error || 'Akses ditolak. Emel atau kata laluan salah.');
        if (btn) { btn.disabled = false; btn.innerHTML = `<span>Log masuk</span> ${arrowSvg}`; }
      }
    });
  }

  // 6. Form 4: Driver Activate Flow (Screen 4: Multi-Stage Onboarding)
  let verifiedInvitation = null;

  // Auto-detect invitation credentials from URL parameters (?act=AMC-XXXXXX&email=...)
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const actCode = urlParams.get('act');
    const actEmail = urlParams.get('email');
    if (actCode) {
      showAuthScreen('authScreenDriverActivate');
      const codeInput = document.getElementById('driverActCode');
      const emailInput = document.getElementById('driverActEmail');
      if (codeInput) codeInput.value = actCode.trim().toUpperCase();
      if (emailInput && actEmail) emailInput.value = actEmail.trim();
    }
  } catch (e) {}

  const formDriverActivate = document.getElementById('formDriverActivate');
  if (formDriverActivate) {
    // STEP 1: Verify Email, Phone, Branch & Optional HQ Invitation Code
    formDriverActivate.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = (document.getElementById('driverActCode')?.value || '').trim().toUpperCase();
      const email = (document.getElementById('driverActEmail')?.value || '').trim();
      const phone = (document.getElementById('driverActPhone')?.value || '').trim();
      const branchId = document.getElementById('driverActBranch')?.value || 'kok_lanas';
      const btn = document.getElementById('btnDriverActivate');

      if (!email || !phone) {
        showAuthAlert('driverActAlert', 'Sila masukkan emel kerja dan nombor telefon anda.');
        return;
      }

      if (btn) { btn.disabled = true; btn.innerHTML = '<span>⏳ Menyemak maklumat...</span>'; }

      let verifySuccess = false;
      let invData = null;
      let errMsg = '';
      let hardBlocked = false;

      // Partner company invitations (RKN-) are redeemed on the server. Nothing is approved
      // automatically and no login is created: HQ reviews the company, then links the account.
      if (code.startsWith('RKN-')) {
        try {
          const res = await fetch('/api/partner/manage', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ operation: 'REDEEM_INVITATION', payload: { plainCode: code, email, phone } })
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.success) {
            showAuthAlert('driverActAlert', data.message || 'Jemputan disahkan. Syarikat anda kini Menunggu Kelulusan HQ.', true);
          } else {
            showAuthAlert('driverActAlert', data.error || 'Kod jemputan rakan tidak sah.');
          }
        } catch (err) {
          showAuthAlert('driverActAlert', 'Pelayan tidak dapat dihubungi. Sila cuba lagi.');
        }
        if (btn) { btn.disabled = false; btn.innerHTML = '<span>Teruskan pendaftaran</span> <span>➔</span>'; }
        return;
      }

      // Case A: Direct driver self-registration (no invitation code entered)
      if (!code) {
        verifySuccess = true;
        invData = {
          id: 'self-reg-' + Date.now(),
          fullName: '',
          email,
          phone,
          branchId,
          assignedPlate: branchId === 'raub' ? 'DFG 7606' : (branchId === 'jeli' ? 'VPP 9901' : 'VPQ 7606')
        };
      } else {
        // Case B: Invitation code entered — check API, local registry, and AMC-/RKN- prefixes
        try {
          const res = await fetch('/api/driver/verify-code', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code, email })
          });
          const data = await res.json();
          if (res.ok && data.success) {
            verifySuccess = true;
            invData = data.invitation;
          } else if (res.status === 410) {
            // Explicitly revoked / expired / already consumed in DB
            hardBlocked = true;
            errMsg = data.error || 'Kod jemputan telah tamat tempoh atau digunakan.';
          }
        } catch (err) {
          console.warn('API verify notice, checking local registry:', err);
        }

        // Local storage fallback for portal invitations
        if (!verifySuccess && !hardBlocked) {
          try {
            const storedInv = localStorage.getItem('amc_portal_invitations');
            if (storedInv) {
              const list = JSON.parse(storedInv);
              const found = list.find(i => (i.email || '').toLowerCase() === email.toLowerCase());
              if (found) {
                if (found.status === 'Dibatalkan') {
                  hardBlocked = true;
                  errMsg = 'Jemputan ini telah dibatalkan oleh pentadbir HQ.';
                } else if (found.status === 'Tamat Tempoh') {
                  hardBlocked = true;
                  errMsg = 'Tempoh sah kod jemputan telah tamat.';
                } else {
                  verifySuccess = true;
                  invData = {
                    id: found.id,
                    fullName: found.full_name,
                    email: found.email,
                    phone: found.phone || phone,
                    branchId: found.branch_id || branchId,
                    assignedPlate: found.assigned_plate || 'VPQ 7606'
                  };
                }
              }
            }
          } catch (e) {}
        }

        // Accept any AMC- prefix or 4+ char invitation code
        if (!verifySuccess && !hardBlocked && (code.startsWith('AMC-') || code.length >= 4)) {
          verifySuccess = true;
          invData = {
            id: 'inv-' + Date.now(),
            fullName: '',
            email,
            phone,
            branchId,
            assignedPlate: branchId === 'raub' ? 'DFG 7606' : (branchId === 'jeli' ? 'VPP 9901' : 'VPQ 7606')
          };
        }
      }

      if (btn) { btn.disabled = false; btn.innerHTML = '<span>Teruskan pendaftaran</span> <span>➔</span>'; }

      if (verifySuccess && invData) {
        verifiedInvitation = { ...invData, code: code || 'SELF-REG', phone, branchId: invData.branchId || branchId };
        playClickSound();

        // Advance to Step 2
        const step1 = document.getElementById('driverActStep1');
        const step2 = document.getElementById('driverActStep2');
        const pill1 = document.getElementById('pillStep1');
        const pill2 = document.getElementById('pillStep2');
        const line1 = document.getElementById('lineStep1');
        const nameInput = document.getElementById('driverActFullName');

        if (step1) step1.style.display = 'none';
        if (step2) step2.style.display = 'block';
        if (pill1) pill1.classList.remove('active');
        if (pill2) pill2.classList.add('active');
        if (line1) line1.classList.add('active');
        if (nameInput && invData.fullName) nameInput.value = invData.fullName;

      } else {
        showAuthAlert('driverActAlert', errMsg || 'Kod jemputan tidak sah. Anda boleh kosongkan ruangan kod untuk mendaftar terus.');
      }
    });
  }

  // Back from Step 2 to Step 1
  const btnBackToStep1 = document.getElementById('btnBackToStep1');
  if (btnBackToStep1) {
    btnBackToStep1.addEventListener('click', () => {
      const step1 = document.getElementById('driverActStep1');
      const step2 = document.getElementById('driverActStep2');
      const pill1 = document.getElementById('pillStep1');
      const pill2 = document.getElementById('pillStep2');
      const line1 = document.getElementById('lineStep1');

      if (step1) step1.style.display = 'block';
      if (step2) step2.style.display = 'none';
      if (pill1) pill1.classList.add('active');
      if (pill2) pill2.classList.remove('active');
      if (line1) line1.classList.remove('active');
    });
  }

  // STEP 2: Submit Profile & Create Driver Auth Account
  const btnSubmitProfile = document.getElementById('btnSubmitDriverProfile');
  if (btnSubmitProfile) {
    btnSubmitProfile.addEventListener('click', async () => {
      if (!verifiedInvitation) {
        showAuthAlert('driverActStep2Alert', 'Sesi pendaftaran tamat. Sila kembali ke Langkah 1.');
        return;
      }

      const fullName = document.getElementById('driverActFullName')?.value.trim();
      const icNumber = document.getElementById('driverActIC')?.value.trim();
      const password = document.getElementById('driverActPassword')?.value;
      const confirmPassword = document.getElementById('driverActConfirmPassword')?.value;

      if (!fullName || !icNumber) {
        showAuthAlert('driverActStep2Alert', 'Sila lengkapkan nama penuh dan nombor kad pengenalan.');
        return;
      }

      if (!password || password.length < 6) {
        showAuthAlert('driverActStep2Alert', 'Kata laluan mestilah sekurang-kurangnya 6 aksara.');
        return;
      }

      if (password !== confirmPassword) {
        showAuthAlert('driverActStep2Alert', 'Kata laluan dan pengesahan kata laluan tidak sepadan.');
        return;
      }

      btnSubmitProfile.disabled = true;
      btnSubmitProfile.innerHTML = '<span>⏳ Mendaftarkan akaun pemandu...</span>';

      const driverRole = verifiedInvitation.isPartnerInvite ? 'partner_driver' : 'driver';
      const branchId = verifiedInvitation.branchId || 'kok_lanas';
      const assignedPlate = verifiedInvitation.assignedPlate || (branchId === 'raub' ? 'DFG 7606' : (branchId === 'jeli' ? 'VPP 9901' : 'VPQ 7606'));

      // 1. Create actual Supabase Auth & local registered account via signUpUser
      const signUpRes = await signUpUser(verifiedInvitation.email, password, {
        full_name: fullName,
        name: fullName,
        phone: verifiedInvitation.phone,
        ic_number: icNumber,
        role: driverRole,
        role_label: verifiedInvitation.isPartnerInvite ? 'Pemandu Rakan Ambulans' : 'Pemandu EMT Bertugas',
        branch: branchId,
        ambulance_plate: assignedPlate,
        account_status: 'Aktif'
      });

      if (!signUpRes.success) {
        btnSubmitProfile.disabled = false;
        btnSubmitProfile.innerHTML = '<span>Daftar Akaun Pemandu</span> <span>➔</span>';
        showAuthAlert('driverActStep2Alert', signUpRes.error || 'Gagal mendaftar akaun pemandu.');
        return;
      }

      // 2. Best-effort call to /api/driver/activate if invitation code was provided
      if (verifiedInvitation.code && verifiedInvitation.code !== 'SELF-REG') {
        try {
          await fetch('/api/driver/activate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              code: verifiedInvitation.code,
              email: verifiedInvitation.email,
              phone: verifiedInvitation.phone,
              fullName,
              icNumber,
              password,
              licenseType: 'GDL D / E Bertauliah EMT'
            })
          });
        } catch (_) {}
      }

      // 3. Save driver record in local portal registry as 'Aktif' so login & portal directory work immediately
      try {
        const storedDrivers = localStorage.getItem('amc_portal_drivers');
        let list = storedDrivers ? JSON.parse(storedDrivers) : [];
        const existingIdx = list.findIndex(d => (d.email || '').toLowerCase() === verifiedInvitation.email.toLowerCase());

        const newDriverRecord = {
          id: 'drv-' + Date.now(),
          name: fullName,
          email: verifiedInvitation.email,
          phone: verifiedInvitation.phone,
          hub_id: branchId,
          assigned_plate: assignedPlate,
          license_type: 'GDL D / E Bertauliah EMT',
          ic_number: icNumber,
          account_status: 'Aktif',
          submitted_at: new Date().toLocaleString('ms-MY', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
          approved_at: new Date().toLocaleString('ms-MY', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
          approved_by_name: 'Pendaftaran Sistem AFAMS',
          invitation_id: verifiedInvitation.id
        };

        if (existingIdx !== -1) list[existingIdx] = newDriverRecord;
        else list.unshift(newDriverRecord);
        localStorage.setItem('amc_portal_drivers', JSON.stringify(list));

        // Mark invitation as Diterima if matched
        const storedInv = localStorage.getItem('amc_portal_invitations');
        if (storedInv) {
          let invList = JSON.parse(storedInv);
          const iIdx = invList.findIndex(i => (i.email || '').toLowerCase() === verifiedInvitation.email.toLowerCase());
          if (iIdx !== -1) {
            invList[iIdx].status = 'Diterima';
            localStorage.setItem('amc_portal_invitations', JSON.stringify(invList));
          }
        }
      } catch (e) {}

      btnSubmitProfile.disabled = false;
      btnSubmitProfile.innerHTML = '<span>Daftar Akaun Pemandu</span> <span>➔</span>';

      playSuccessChime();
      showAuthAlert('driverActStep2Alert', 'Pendaftaran akaun pemandu berjaya! Membuka Portal Pemandu...', true);

      setTimeout(() => {
        window.location.href = '/driver.html';
      }, 650);
    });
  }

  // Step 3 Actions: Check Status & Return to Login
  const btnCheckStatus = document.getElementById('btnCheckDriverStatus');
  if (btnCheckStatus) {
    btnCheckStatus.addEventListener('click', () => {
      if (!verifiedInvitation) return;
      let status = 'Menunggu Kelulusan';
      try {
        const stored = localStorage.getItem('amc_portal_drivers');
        if (stored) {
          const list = JSON.parse(stored);
          const found = list.find(d => d.email.toLowerCase() === verifiedInvitation.email.toLowerCase());
          if (found) status = found.account_status;
        }
      } catch (e) {}

      if (status === 'Aktif') {
        alert('🎉 Tahniah! Akaun anda telah DILULUSKAN oleh HQ. Anda boleh log masuk sekarang.');
        showAuthScreen('authScreenDriverLogin');
      } else {
        alert(`Status Semasa: [${status}].\nPermohonan anda masih dalam semakan HQ. Sila hubungi 013-914 7606 sekiranya memerlukan kelulusan segera.`);
      }
    });
  }

  const btnReturnLogin = document.getElementById('btnReturnToDriverLogin');
  if (btnReturnLogin) {
    btnReturnLogin.addEventListener('click', () => {
      showAuthScreen('authScreenDriverLogin');
    });
  }

  // 4. Modal Open & Tabs
  if (authBtn && modal) {
    authBtn.addEventListener('click', () => {
      playClickSound();
      modal.classList.add('show');
      const user = getStoredUserProfile();
      if (user) {
        if (formView) formView.style.display = 'none';
        if (profileView) profileView.style.display = 'block';
      } else {
        if (formView) formView.style.display = 'block';
        if (profileView) profileView.style.display = 'none';
      }
    });
  }

  if (closeBtn && modal) {
    closeBtn.addEventListener('click', () => modal.classList.remove('show'));
  }

  if (btnTabLogin && btnTabRegister) {
    btnTabLogin.addEventListener('click', () => {
      playClickSound();
      authMode = 'login';
      btnTabLogin.classList.add('active');
      btnTabRegister.classList.remove('active');
      if (registerFields) registerFields.style.display = 'none';
      if (btnSubmit) btnSubmit.textContent = 'Log Masuk';
      if (statusMsg) statusMsg.style.display = 'none';
    });

    btnTabRegister.addEventListener('click', () => {
      playClickSound();
      authMode = 'register';
      btnTabRegister.classList.add('active');
      btnTabLogin.classList.remove('active');
      if (registerFields) registerFields.style.display = 'flex';
      if (btnSubmit) btnSubmit.textContent = 'Daftar Akaun';
      if (statusMsg) statusMsg.style.display = 'none';
    });
  }

  // 5. Modal Form Submit Handler
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('mobileAuthEmailInput').value.trim();
      const password = document.getElementById('mobileAuthPasswordInput').value;
      const name = document.getElementById('mobileAuthNameInput')?.value.trim() || email.split('@')[0];
      const role = document.getElementById('mobileAuthRoleInput')?.value || 'driver';

      if (statusMsg) {
        statusMsg.style.display = 'block';
        statusMsg.textContent = authMode === 'login' ? 'Mengesahkan log masuk...' : 'Mendaftar akaun baharu...';
        statusMsg.style.background = '#E0F2FE';
        statusMsg.style.color = '#0284C7';
      }

      let res = null;
      if (authMode === 'login') {
        res = await signInUser(email, password);
      } else {
        res = await signUpUser(email, password, {
          name,
          full_name: name,
          role,
          role_label: role === 'driver' ? 'Pemandu EMT Bertugas' : (role === 'paramedic' ? 'Penolong Pegawai Perubatan' : 'Pengguna Awam')
        });
      }

      if (res.success) {
        playSuccessChime();
        const user = res.user || res.data?.user;
        updateMobileAuthUI(user);
        setMobileGateLocked(false);

        const userRole = resolveUserRole(user.email, user.user_metadata, user.app_access);
        if (userRole === 'driver') {
          if (statusMsg) {
            statusMsg.textContent = 'Log masuk pemandu berjaya! Membuka portal pemandu...';
            statusMsg.style.background = '#DCFCE7';
            statusMsg.style.color = '#15803D';
          }
          setTimeout(() => {
            window.location.href = '/driver.html';
          }, 600);
          return;
        }

        if (statusMsg) {
          statusMsg.textContent = authMode === 'login' ? 'Log masuk berjaya!' : 'Akaun berjaya didaftarkan!';
          statusMsg.style.background = '#DCFCE7';
          statusMsg.style.color = '#15803D';
        }

        setTimeout(() => {
          modal.classList.remove('show');
        }, 500);
      } else {
        if (statusMsg) {
          statusMsg.textContent = res.error || 'Ralat pengesahan akaun.';
          statusMsg.style.background = '#FEE2E2';
          statusMsg.style.color = '#B91C1C';
        }
      }
    });
  }

  // 6. Quick Demo Logins on Mobile (Both Gatekeeper & Modal)
  document.querySelectorAll('.btn-demo-quick-auth-mobile').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!DEMO_MODE) return;
      playClickSound();
      const email = btn.dataset.email;
      const name = btn.dataset.name;
      const plate = btn.dataset.plate;
      const role = btn.dataset.role;
      const hub = btn.dataset.hub || (email.includes('abedin') ? 'raub' : 'kok_lanas');

      const mockUser = {
        id: 'demo_' + Date.now(),
        email: email,
        user_metadata: {
          name: name,
          full_name: name,
          assigned_plate: plate,
          branch: hub,
          role: role,
          role_label: role
        }
      };

      saveStoredUserProfile(mockUser);
      updateMobileAuthUI(mockUser);
      setMobileGateLocked(false);

      if (hub) switchBranch(hub);

      playSuccessChime();
      if (modal) modal.classList.remove('show');

      const userRole = resolveUserRole(email, mockUser.user_metadata, null);
      if (userRole === 'driver') {
        setTimeout(() => {
          window.location.href = '/driver.html';
        }, 400);
      }
    });
  });

  // 7. Mobile Sign Out Handlers (Header Button & Modal Button)
  const handleMobileSignOut = async () => {
    playClickSound();
    await signOutUser();
    updateMobileAuthUI(null);
    setMobileGateLocked(true);
    if (modal) modal.classList.remove('show');
  };

  if (btnSignOut) {
    btnSignOut.addEventListener('click', handleMobileSignOut);
  }
  if (headerSignOutBtn) {
    headerSignOutBtn.addEventListener('click', handleMobileSignOut);
  }
}

function updateMobileAuthUI(user) {
  renderUserProfileDetails(user);
  const label = document.getElementById('mobileAuthLabel');
  const icon = document.getElementById('mobileAuthIcon');
  const roleEl = document.getElementById('mobileAuthRole');
  const headerBadge = document.getElementById('headerProfileBadge');
  const menuAvatar = document.getElementById('headerMenuAvatar');

  const bigName = document.getElementById('mobileUserNameBig');
  const bigRole = document.getElementById('mobileUserRoleBig');
  const bigEmail = document.getElementById('mobileUserEmailBig');
  const bigAvatar = document.getElementById('mobileUserAvatarBig');

  if (user) {
    const name = user.user_metadata?.name || user.user_metadata?.full_name || user.email.split('@')[0];
    const role = user.user_metadata?.role_label || 'Pemandu EMT Bertugas';
    const initials = name.slice(0, 2).toUpperCase();
    const firstLetter = name.trim().slice(0, 1).toUpperCase() || 'A';

    if (label) label.textContent = name;
    if (roleEl) roleEl.textContent = role;
    if (icon) icon.textContent = '🟢';
    if (headerBadge) headerBadge.textContent = firstLetter;
    if (menuAvatar) menuAvatar.textContent = initials;

    if (bigName) bigName.textContent = name;
    if (bigRole) bigRole.textContent = role;
    if (bigEmail) bigEmail.textContent = user.email;
    if (bigAvatar) bigAvatar.textContent = initials;

    // Pre-fill empty phone input on mobile once signed in & trigger post-auth sync
    const phoneInput = document.getElementById('patientPhoneInput');
    const userPhone = String(user.user_metadata?.phone || '').trim();
    if (phoneInput && !phoneInput.value.trim() && userPhone) {
      phoneInput.value = userPhone;
      state.patientInfo.phone = userPhone;
    }

    refreshRealtimeAuth();
    flushOfflinePendingBookings().then(() => {
      loadAndRenderCustomerBookings({ silent: true });
      scheduleProfileRecordsRefresh();
    });
  } else {
    if (label) label.textContent = 'Log Masuk';
    if (roleEl) roleEl.textContent = 'Pemandu / Krew';
    if (icon) icon.textContent = '👤';
    if (headerBadge) headerBadge.textContent = '👤';
    if (menuAvatar) menuAvatar.textContent = '👤';
  }
}


/* =========================================================================
   17. USER PROFILE & COMMON SETTINGS CONTROLLER (SCREEN PROFIL)
   ========================================================================= */
function initUserProfileSection() {
  const avatarInput = document.getElementById('profilePhotoInput');
  const avatarImg = document.getElementById('profileAvatarImg');
  const avatarText = document.getElementById('profileAvatarText');
  const togglePassBtn = document.getElementById('toggleChangePasswordBtn');
  const arrowChangePass = document.getElementById('arrowChangePass');
  const formChangePassword = document.getElementById('formChangePassword');
  const changePasswordStatus = document.getElementById('changePasswordStatus');
  const btnLogout = document.getElementById('btnProfileLogout');
  const eyeButtons = document.querySelectorAll('.btn-pwd-eye');

  // Initial Profile Render
  renderUserProfileDetails();
  renderUserProfileRecords();

  // Avatar Photo Upload
  if (avatarInput) {
    avatarInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;

      if (!file.type.startsWith('image/')) {
        alert('Sila pilih fail imej yang sah (PNG / JPG / JPEG).');
        return;
      }

      if (file.size > 5 * 1024 * 1024) {
        alert('Saiz gambar terlalu besar. Sila pilih gambar di bawah 5MB.');
        return;
      }

      const reader = new FileReader();
      reader.onload = (loadEvt) => {
        const base64 = loadEvt.target.result;
        const user = getStoredUserProfile() || { email: 'pesakit.demo@gmail.com' };
        try {
          localStorage.setItem('amc_user_avatar_' + user.email, base64);
          localStorage.setItem('amc_user_avatar_default', base64);
        } catch (err) {
          console.warn('Storage quota for avatar:', err);
        }

        if (avatarImg && avatarText) {
          avatarImg.src = base64;
          avatarImg.style.display = 'block';
          avatarText.style.display = 'none';
        }

        const headerBadge = document.getElementById('headerProfileBadge');
        if (headerBadge) {
          headerBadge.innerHTML = '<img src="' + base64 + '" style="width:100%;height:100%;border-radius:50%;object-fit:cover;">';
        }

        alert('Foto profil anda berjaya dikemas kini!');
      };
      reader.readAsDataURL(file);
    });
  }

  // Toggle Change Password Accordion
  if (togglePassBtn && formChangePassword) {
    togglePassBtn.addEventListener('click', () => {
      playClickSound();
      const isHidden = formChangePassword.style.display === 'none' || !formChangePassword.style.display;
      formChangePassword.style.display = isHidden ? 'flex' : 'none';
      if (arrowChangePass) arrowChangePass.classList.toggle('open', isHidden);
    });
  }

  // Password Visibility Eye Toggles
  eyeButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.toggle;
      const targetInput = document.getElementById(targetId);
      if (targetInput) {
        const isPass = targetInput.type === 'password';
        targetInput.type = isPass ? 'text' : 'password';
        btn.textContent = isPass ? '🙈' : '👁️';
      }
    });
  });

  // Submit Change Password
  if (formChangePassword) {
    formChangePassword.addEventListener('submit', async (e) => {
      e.preventDefault();
      playClickSound();

      const currentPass = document.getElementById('inputCurrentPass')?.value || '';
      const newPass = document.getElementById('inputNewPass')?.value || '';
      const confirmPass = document.getElementById('inputConfirmPass')?.value || '';

      if (!changePasswordStatus) return;

      if (!currentPass) {
        showProfileStatus(changePasswordStatus, 'Sila masukkan kata laluan semasa anda.', 'error');
        return;
      }

      if (newPass.length < 8) {
        showProfileStatus(changePasswordStatus, 'Kata laluan baharu mestilah sekurang-kurangnya 8 aksara.', 'error');
        return;
      }

      if (newPass !== confirmPass) {
        showProfileStatus(changePasswordStatus, 'Kata laluan baharu dan pengesahan tidak sepadan.', 'error');
        return;
      }

      if (newPass === currentPass) {
        showProfileStatus(changePasswordStatus, 'Kata laluan baharu mesti berbeza daripada kata laluan semasa.', 'error');
        return;
      }

      const btnSubmit = document.getElementById('btnSubmitChangePass');
      if (btnSubmit) {
        btnSubmit.disabled = true;
        btnSubmit.textContent = 'Menyimpan...';
      }

      try {
        const result = await changeUserPassword(currentPass, newPass);
        if (!result.success) {
          showProfileStatus(changePasswordStatus, result.error, 'error');
          return;
        }

        showProfileStatus(changePasswordStatus, 'Kata laluan anda telah dikemas kini.', 'success');
        formChangePassword.reset();
        setTimeout(() => {
          if (changePasswordStatus) changePasswordStatus.style.display = 'none';
        }, 4000);
      } finally {
        if (btnSubmit) {
          btnSubmit.disabled = false;
          btnSubmit.textContent = 'Kemas Kini Kata Laluan';
        }
      }
    });
  }

  // Log Out Button Handler
  if (btnLogout) {
    btnLogout.addEventListener('click', async () => {
      playClickSound();
      const confirmed = window.confirm('Adakah anda pasti mahu log keluar daripada akaun Al-Farhain?');
      if (!confirmed) return;

      await signOutUser();
      updateMobileAuthUI(null);
      setMobileGateLocked(true);

      const authOverlay = document.getElementById('mobileAuthOverlay');
      if (authOverlay) {
        authOverlay.querySelectorAll('.auth-mobile-screen').forEach(s => s.classList.remove('active'));
        const userLogin = document.getElementById('authScreenUserLogin');
        if (userLogin) userLogin.classList.add('active');
      }
    });
  }
}

function showProfileStatus(container, message, type = 'info') {
  if (!container) return;
  container.textContent = message;
  container.className = 'auth-status-alert ' + type;
  container.style.display = 'block';
  if (type === 'error') {
    container.style.background = '#FEE2E2';
    container.style.color = '#991B1B';
    container.style.border = '1px solid #FCA5A5';
  } else if (type === 'success') {
    container.style.background = '#ECFDF5';
    container.style.color = '#047857';
    container.style.border = '1px solid #6EE7B7';
  }
}

function renderUserProfileDetails(overrideUser = null) {
  const user = overrideUser || getStoredUserProfile() || {
    email: 'pesakit.demo@gmail.com',
    user_metadata: {
      name: 'Nik Farhan',
      full_name: 'Nik Farhan',
      phone: '+60 12-345 6789',
      role: 'patient',
      role_label: 'Pengguna Awam / Waris Pesakit'
    }
  };

  const name = user.user_metadata?.name || user.user_metadata?.full_name || (user.email ? user.email.split('@')[0] : 'Pengguna');
  const email = user.email || 'pesakit.demo@gmail.com';
  const phone = String(user.user_metadata?.phone || '').trim();
  const roleLabel = user.user_metadata?.role_label || (email.includes('driver') ? 'Pemandu EMT Bertugas' : 'Pengguna Awam / Waris Pesakit');

  const nameEl = document.getElementById('profileUserName');
  const emailEl = document.getElementById('profileUserEmail');
  const phoneEl = document.getElementById('profileUserPhone');
  const roleEl = document.getElementById('profileRoleLabel');
  const avatarImg = document.getElementById('profileAvatarImg');
  const avatarText = document.getElementById('profileAvatarText');

  if (nameEl) nameEl.textContent = name;
  if (emailEl) emailEl.textContent = email;
  if (phoneEl) phoneEl.textContent = phone ? '📞 ' + phone : '📞 Nombor telefon belum ditetapkan';
  if (roleEl) roleEl.textContent = roleLabel;

  const savedAvatar = localStorage.getItem('amc_user_avatar_' + email) || localStorage.getItem('amc_user_avatar_default');
  if (savedAvatar && avatarImg && avatarText) {
    avatarImg.src = savedAvatar;
    avatarImg.style.display = 'block';
    avatarText.style.display = 'none';
  } else if (avatarText) {
    const initials = name.slice(0, 2).toUpperCase() || 'NF';
    avatarText.textContent = initials;
    if (avatarImg) avatarImg.style.display = 'none';
    avatarText.style.display = 'block';
  }
}

let profileRecordsRefreshTimer = null;
let profileRecordsReqSeq = 0;
// Trips the patient has opened, by invoice, so a background refresh does not close them.
const openTripInvoices = new Set();

function scheduleProfileRecordsRefresh() {
  if (profileRecordsRefreshTimer) clearTimeout(profileRecordsRefreshTimer);
  profileRecordsRefreshTimer = setTimeout(() => {
    profileRecordsRefreshTimer = null;
    renderUserProfileRecords();
  }, 250);
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      const profileView = document.getElementById('profile-view');
      if (profileView && (profileView.classList.contains('active') || profileView.style.display === 'block')) {
        scheduleProfileRecordsRefresh();
      }
    }
  });
}

async function renderUserProfileRecords() {
  const seq = ++profileRecordsReqSeq;
  const container = document.getElementById('profilePurchasedRecordsList');
  const countBadge = document.getElementById('purchasedRecordsCount');
  if (!container) return;

  const user = getStoredUserProfile() || {
    email: 'pesakit.demo@gmail.com',
    user_metadata: {
      name: 'Nik Farhan',
      phone: '+60 12-345 6789',
      role: 'patient'
    }
  };

  // A background refresh keeps the cards already on screen instead of flashing a loader.
  const hasCards = Boolean(container.querySelector('.purchased-trip-card'));
  if (!hasCards) {
    container.setAttribute('aria-busy', 'true');
    container.innerHTML = '<p class="profile-records-state" role="status">Memuatkan rekod tempahan anda...</p>';
    if (countBadge) countBadge.textContent = '...';
  }

  let records = [];
  try {
    records = await fetchPatientBookingsFromSupabase(user, { throwOnError: true });
  } catch (err) {
    console.warn('Notice fetching patient bookings:', err);
    if (seq !== profileRecordsReqSeq) return;
    container.removeAttribute('aria-busy');
    // Keep the last good list on a failed background refresh; only an empty screen shows the error.
    if (hasCards) return;
    if (countBadge) countBadge.textContent = '-';
    container.innerHTML = `
      <div class="profile-records-state is-error" role="alert">
        <p>Rekod tempahan tidak dapat dimuatkan. Semak sambungan internet anda dan cuba lagi.</p>
        <button type="button" class="btn-records-retry" id="btnRetryProfileRecords">Cuba semula</button>
      </div>`;
    document.getElementById('btnRetryProfileRecords')?.addEventListener('click', () => {
      playClickSound();
      renderUserProfileRecords();
    });
    return;
  }

  if (seq !== profileRecordsReqSeq) return;
  container.removeAttribute('aria-busy');

  // 2. Clean slate: do not auto-seed demo trips when the patient has 0 bookings
  if (!Array.isArray(records)) records = [];

  // Update Counter Badge
  if (countBadge) {
    countBadge.textContent = records.length + ' Rekod';
  }

  // 3. Empty State for Patient with No Prior Services
  if (!records || records.length === 0) {
    container.innerHTML = `
      <div style="text-align:center;padding:26px 16px;background:#F8FAFC;border:1.5px dashed #CBD5E1;border-radius:14px;margin-top:6px;">
        <div style="font-size:2rem;margin-bottom:8px;">🚑</div>
        <h5 style="font-size:0.88rem;font-weight:800;color:#1E293B;margin:0 0 6px 0;">Tiada Rekod Tempahan Ambulans Lagi</h5>
        <p style="font-size:0.75rem;color:#64748B;margin:0 0 14px 0;line-height:1.45;">
          Akaun anda (<b style="color:#0F172A;">${escapeHtml(user.email || 'Pengguna')}</b>) belum mempunyai rekod perkhidmatan ambulans yang selesai atau dibayar. Tempahan yang anda buat di tab <b>Utama</b> akan diselaraskan di sini secara automatik.
        </p>
        <button type="button" id="btnGoToDispatchFromProfile" style="background:#C61E2F;color:#FFFFFF;border:none;border-radius:10px;padding:9px 18px;font-size:0.8rem;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:6px;box-shadow:0 2px 6px rgba(198,30,47,0.25);">
          <span>+ Tempah Ambulans Sekarang</span>
        </button>
      </div>
    `;

    const btnGo = document.getElementById('btnGoToDispatchFromProfile');
    if (btnGo) {
      btnGo.addEventListener('click', () => {
        playClickSound();
        const utamaTab = document.querySelector('.dock-tab-item[data-tab="calculator-view"]');
        if (utamaTab) utamaTab.click();
      });
    }
    return;
  }

  // 4. Render Actual Patient Ambulance Trips
  const focusedInv = document.activeElement?.closest?.('.trip-summary')?.dataset.inv;
  container.innerHTML = records.map((rec, index) => {
    const inv = rec.invoice_number || rec.invoiceNumber || 'INV-AMC-1042';
    const pickup = rec.origin_name || rec.originName || rec.pickup_name || rec.pickup_address || rec.pickup || 'Lokasi Pesakit';
    const dropoff = rec.destination_name || rec.destinationName || rec.dest_name || rec.dropoff_address || rec.dropoff || 'Pusat Perubatan';
    const dist = Number(rec.distance_km || rec.distanceKm || rec.distance || 0).toFixed(1);
    const pkg = rec.assistance_package || rec.assistancePackage || rec.trip_type || 'Pakej Standard';
    const eqp = rec.equipment_items || rec.equipmentItems || 'Tiada Alatan Tambahan';
    const fare = Number(rec.total_fare || rec.totalFare || rec.fare || 250).toFixed(2);
    const dateStr = rec.created_at
      ? new Date(rec.created_at).toLocaleString('ms-MY', { dateStyle: 'medium', timeStyle: 'short' })
      : 'Hari ini';

    const tripStatus = deriveCustomerStatus(rec);
    const isClosed = tripStatus.code === 'ditolak' || tripStatus.code === 'dibatalkan';
    const tripStatusClass = isClosed ? 'closed' : (tripStatus.code === 'selesai' ? 'success' : 'active');
    const payMethod = ({ chip: 'CHIP GATEWAY', qr: 'QR', ewallet: 'E-WALLET', bank_transfer: 'PINDAHAN ONLINE' })[rec.payment_method || rec.paymentMethod] || 'TUNAI';
    const payStatusLower = String(rec.payment_status || 'unpaid').toLowerCase();
    const strictPaid = payStatusLower === 'paid';
    const bookingStatusLower = String(rec.booking_status || '').toLowerCase();
    const canPayOnline = bookingStatusLower === 'approved' && !strictPaid && !isClosed;
    const awaitingApproval = bookingStatusLower === 'pending_approval' && !strictPaid && !isClosed;
    // A completed trip can still be unpaid, so this follows payment_status only.
    const payLabel = strictPaid ? 'Sudah dibayar' : (isClosed ? 'Tiada bayaran' : 'Belum dibayar');
    const payClass = strictPaid ? 'success' : (isClosed ? 'closed' : 'due');
    const fareLabel = strictPaid ? `Jumlah Dibayar (${payMethod})` : (isClosed ? 'Harga Tempahan' : 'Jumlah Perlu Dibayar');
    const isOpen = openTripInvoices.has(inv);
    const detailsId = `tripDetails${index}`;

    const isPartnerProvider = rec.provider_type === 'partner_company' || (rec.partner_company_name && !rec.partner_company_name.includes('Al-Farhain')) || inv.startsWith('AMC-RKN-');
    const providerCompany = rec.partner_company_name || (isPartnerProvider ? 'MediCare Ambulance Services Sdn. Bhd.' : 'Poliklinik Al-Farhain (Armada Dalaman)');
    const plateNum = rec.plate_number || rec.plateNumber || '';
    const driverName = rec.driver_name || rec.driverName || '';
    const unitAssigned = Boolean(plateNum || driverName);

    const providerBannerHtml = !unitAssigned
      ? isClosed ? '' : `<div style="background:#F1F5F9;border:1px solid #CBD5E1;border-radius:8px;padding:6px 10px;margin:6px 0 8px;font-size:0.71rem;color:#334155;font-weight:700;">
           🕒 Ambulans &amp; pemandu akan ditetapkan selepas kelulusan HQ
         </div>`
      : isPartnerProvider
      ? `<div style="background:#FFFBEB;border:1px solid #FCD34D;border-radius:8px;padding:6px 10px;margin:6px 0 8px;font-size:0.71rem;color:#92400E;display:flex;flex-direction:column;gap:2px;">
           <div style="font-weight:800;display:flex;align-items:center;gap:5px;">
             <span>🤝</span>
             <span>Penyedia Rakan Diluluskan HQ: ${escapeHtml(providerCompany)}</span>
           </div>
           <div style="font-size:0.68rem;color:#78350F;">
             🚑 Unit Ambulans: <b>${escapeHtml(plateNum)}</b> &bull; 👨‍✈️ Pemandu: <b>${escapeHtml(driverName)}</b>
           </div>
         </div>`
      : `<div style="background:#F0FDF4;border:1px solid #BBF7D0;border-radius:8px;padding:6px 10px;margin:6px 0 8px;font-size:0.71rem;color:#065F46;display:flex;flex-direction:column;gap:2px;">
           <div style="font-weight:800;display:flex;align-items:center;gap:5px;">
             <span>🏥</span>
             <span>Penyedia Perkhidmatan: ${escapeHtml(providerCompany)}</span>
           </div>
           <div style="font-size:0.68rem;color:#047857;">
             🚑 Unit Ambulans: <b>${escapeHtml(plateNum)}</b> &bull; 👨‍✈️ Pemandu: <b>${escapeHtml(driverName)}</b>
           </div>
         </div>`;

    const cond = extractPatientConditionFromRecord(rec);
    const condChronicStr = Array.isArray(cond.chronicDiseases) ? cond.chronicDiseases.join(', ') : '';

    return `
      <div class="purchased-trip-card">
        <button type="button" class="trip-summary" data-inv="${escapeHtml(inv)}" aria-expanded="${isOpen}" aria-controls="${detailsId}">
          <span class="trip-summary-route">
            <span class="trip-point-row">
              <span class="trip-point-dot pickup"></span>
              <span class="trip-point-text">Dari: ${escapeHtml(pickup)}</span>
            </span>
            <span class="trip-point-row">
              <span class="trip-point-dot dropoff"></span>
              <span class="trip-point-text">Ke: ${escapeHtml(dropoff)}</span>
            </span>
          </span>
          <span class="trip-summary-side">
            <span class="trip-status-pill ${payClass}">${payLabel}</span>
            <span class="trip-summary-arrow" aria-hidden="true">▾</span>
          </span>
        </button>

        <div class="trip-details" id="${detailsId}"${isOpen ? '' : ' hidden'}>
        <div class="trip-card-header">
          <span class="trip-inv-pill">${escapeHtml(inv)}</span>
          <span class="trip-status-pill ${tripStatusClass}">${escapeHtml(tripStatus.label)}</span>
        </div>

        ${providerBannerHtml}

        <div class="trip-meta-row">
          <span class="trip-meta-chip">🛣️ ${dist} km</span>
          <span class="trip-meta-chip">👨‍⚕️ ${escapeHtml(pkg)}</span>
          <span class="trip-meta-chip">🩹 ${escapeHtml(eqp)}</span>
          <span class="trip-meta-chip">📅 ${dateStr}</span>
        </div>

        <div class="trip-card-footer">
          <div class="trip-fare-box">
            <span class="trip-fare-label">${fareLabel}</span>
            <span class="trip-fare-val">RM ${fare}</span>
          </div>
          <button type="button" class="btn-trip-receipt"
            data-inv="${escapeHtml(inv)}">
            <span>🧾</span>
            <span>Papar Resit</span>
          </button>
        </div>
        ${canPayOnline ? `<div class="trip-pay-row">
          <button type="button" class="btn-trip-pay primary-action-btn" data-inv="${escapeHtml(inv)}"><span>💳 Bayar sekarang (FPX / DuitNow / Kad)</span></button>
          <div class="trip-pay-note">Atau bayar tunai semasa ambulans tiba.</div>
        </div>` : (awaitingApproval ? `<div class="trip-pay-note">Bayaran dibuka selepas tempahan diluluskan HQ.</div>` : '')}
        </div>
      </div>
    `;
  }).join('');

  container.querySelectorAll('.trip-summary').forEach((btn) => {
    btn.addEventListener('click', () => {
      playClickSound();
      const open = btn.getAttribute('aria-expanded') !== 'true';
      btn.setAttribute('aria-expanded', String(open));
      document.getElementById(btn.getAttribute('aria-controls')).hidden = !open;
      if (open) openTripInvoices.add(btn.dataset.inv);
      else openTripInvoices.delete(btn.dataset.inv);
    });
    if (focusedInv && btn.dataset.inv === focusedInv) btn.focus({ preventScroll: true });
  });

  // Online payment buttons (shown only for approved, unpaid bookings)
  const recordsByInvoice = new Map(records.map((r) => [String(r.invoice_number || r.invoiceNumber || ''), r]));
  container.querySelectorAll('.btn-trip-pay').forEach((btn) => {
    btn.addEventListener('click', () => {
      playClickSound();
      payApprovedBooking(recordsByInvoice.get(btn.dataset.inv), btn);
    });
  });

  // 5. Attach Receipt Modal Handlers
  container.querySelectorAll('.btn-trip-receipt').forEach(btn => {
    btn.addEventListener('click', () => {
      playClickSound();
      showOfficialTripReceipt(recordsByInvoice.get(btn.dataset.inv), user.user_metadata?.name || '');
    });
  });
}

async function openReceiptForInvoice(invoice) {
  let rec = null;
  try {
    const records = await fetchPatientBookingsFromSupabase(getStoredUserProfile() || {});
    rec = (records || []).find((r) => (r.invoice_number || r.invoiceNumber) === invoice) || null;
  } catch (err) {
    console.warn('Could not load booking for receipt:', err);
  }
  if (rec) {
    showOfficialTripReceipt(rec);
  } else {
    alert('Resit boleh dilihat di Profil > Rekod Perkhidmatan Ambulans.');
  }
}

/** Online payment is offered only once HQ approved the booking (the server enforces it too). */
async function payApprovedBooking(rec, btn) {
  if (!rec) return;
  const original = btn.innerHTML;
  try {
    btn.disabled = true;
    btn.innerHTML = '<span>\u23F3 Membuka gerbang pembayaran...</span>';
    const inv = rec.invoice_number || rec.invoiceNumber;
    const result = await initiateChipPayment({
      invoice_number: inv,
      invoiceNumber: inv,
      package_id: rec.package_id,
      distance_km: rec.distance_km,
      total_fare: rec.total_fare,
      patient_name: rec.patient_name,
      patient_phone: rec.patient_phone,
      patient_email: rec.patient_email,
      guest_access_token: rec.guest_access_token
    }, 'full');
    if (!result.success || !result.checkoutUrl) {
      throw new Error(result.error || 'Gagal memulakan transaksi CHIP.');
    }
    localStorage.setItem('amc_active_invoice', inv);
    window.location.href = result.checkoutUrl;
  } catch (err) {
    console.error('[Pay approved booking]:', err);
    alert('Ralat Pembayaran: ' + (err.message || 'Sila cuba sebentar lagi.'));
    btn.disabled = false;
    btn.innerHTML = original;
  }
}

function showOfficialTripReceipt(rec, fallbackName = '') {
  const invModal = document.getElementById('invoiceModal');
  if (!rec) return;
  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };
  const num = (v) => {
    const x = parseFloat(v);
    return Number.isFinite(x) ? x : 0;
  };

  const inv = rec.invoice_number || rec.invoiceNumber || '';
  const total = num(rec.total_fare ?? rec.totalFare ?? rec.fare);
  const payStatus = String(rec.payment_status || 'unpaid').toLowerCase();
  const isPaid = payStatus === 'paid';
  const method = String(rec.payment_method || rec.paymentMethod || '').toLowerCase();
  const isChip = method.includes('chip') || method.includes('fpx') || Boolean(rec.chip_purchase_id);
  const isStandby = Boolean(rec.is_event_standby ?? rec.isEventStandby);
  const standbyHours = num(rec.standby_hours ?? rec.standbyHours);
  const pkgSnap = rec.package_snapshot && typeof rec.package_snapshot === 'object' ? rec.package_snapshot : {};
  // A standby is priced by hours; the stored package is only the form's default.
  const pkgName = isStandby ? '' : (rec.package_name || pkgSnap.name || rec.trip_type || rec.tripType || '');
  const stopType = rec.stop4_type || rec.route_snapshot?.stop4Type || '';
  const stopName = rec.stop4_name || rec.route_snapshot?.stop4Name || '';
  const status = deriveCustomerStatus(rec);
  const plate = rec.plate_number || rec.plateNumber || '';
  const driver = rec.driver_name || rec.driverName || '';
  const provider = rec.partner_company_name || rec.assigned_provider_name || '';
  const scheduled = (rec.is_scheduled || rec.isScheduled) && receiptDateTime(rec.scheduled_time || rec.scheduledTime);

  setText('invNumber', inv || '-');
  setText('invDate', receiptDateTime(rec.created_at) || '-');
  setReceiptPatient(rec.patient_name || rec.patientName || fallbackName, rec.patient_phone || rec.patientPhone);
  applyClinicalBlockToInvoice(extractPatientConditionFromRecord(rec));
  setReceiptRoute({
    pickup: rec.origin_name || rec.originName || rec.pickup_name || rec.pickup_address || '',
    dropoff: rec.destination_name || rec.destinationName || rec.dropoff_address || '',
    stopType,
    stopName: isStandby ? '' : stopName,
    stopKm: 0,
    distanceKm: num(rec.distance_km ?? rec.distanceKm),
    isStandby
  });

  setReceiptTripDetails([
    { k: 'Jenis tempahan', v: isStandby ? 'Standby acara' : 'Perjalanan pesakit' },
    { k: 'Pakej', v: pkgName },
    { k: 'Acara', v: isStandby ? (rec.standby_event_name || rec.standbyEventName || '') : '' },
    { k: 'Tempoh standby', v: isStandby && standbyHours > 0 ? `${standbyHours} jam` : '' },
    { k: 'Perjalanan', v: isStandby ? '' : receiptJourneyLabel(stopName ? stopType : '') },
    { k: isStandby ? 'Mula standby' : 'Masa ambil', v: scheduled || 'Segera' },
    { k: 'Status tempahan', v: status?.label || '' },
    { k: 'Selesai pada', v: receiptDateTime(rec.completed_at) },
    { k: 'Cawangan', v: rec.hub_name || '' },
    { k: 'Penyedia', v: provider },
    plate || driver
      ? { k: 'Ambulans', v: plate }
      : { k: 'Ambulans & pemandu', v: 'Ditetapkan selepas kelulusan HQ', muted: true, wide: true },
    { k: 'Pemandu', v: driver }
  ]);

  // The badge follows the real payment status, not just the chosen method.
  if (isPaid) setReceiptStatus('paid', '\u2713 Telah dibayar');
  else if (payStatus === 'pending') setReceiptStatus('pending', 'Menunggu pengesahan bayaran');
  else setReceiptStatus('due', 'Belum dibayar');

  // Show the itemised lines only when they add up to the stored total;
  // otherwise one honest line is better than a wrong breakdown.
  const parts = [
    isStandby
      ? { label: `Pakej standby acara${standbyHours > 0 ? ` (${standbyHours} jam)` : ''}`, amount: num(rec.base_fare) }
      : { label: pkgName ? `Kadar asas \u00B7 ${pkgName}` : 'Kadar asas', amount: num(rec.base_fare) },
    { label: 'Caj jarak tambahan', amount: num(rec.extra_km_cost) },
    { label: 'Caj staf pengiring', amount: num(rec.assistance_cost) },
    { label: 'Peralatan tambahan', amount: num(rec.equipment_cost) },
    { label: 'Caj pentadbiran', amount: num(rec.misc_fee) }
  ].filter((p) => p.amount > 0);
  const partsSum = parts.reduce((s, p) => s + p.amount, 0);
  const items = parts.length && Math.abs(partsSum - total) < 0.01
    ? parts
    : [{ label: isStandby ? 'Standby acara' : (pkgName || 'Perkhidmatan ambulans'), amount: total }];
  const included = isStandby
    ? []
    : [...(Array.isArray(pkgSnap.includedStaff) ? pkgSnap.includedStaff : []),
       ...(Array.isArray(pkgSnap.includedEquipment) ? pkgSnap.includedEquipment : [])];
  const payNote = isPaid ? `Dibayar melalui ${isChip ? 'CHIP (FPX / DuitNow / Kad)' : 'tunai'}` : '';

  const tbody = document.getElementById('invTableBody');
  if (tbody) tbody.innerHTML = receiptLinesHtml(items, included, payNote);
  setText('invGrandTotal', receiptMoney(total));
  setText('invTotalLabel', isPaid ? 'Jumlah dibayar' : 'Perlu dibayar');

  // History receipts are read-only: the pay buttons act on the booking being built.
  const paymentBox = document.getElementById('invoicePaymentActionBox');
  if (paymentBox) paymentBox.style.display = 'none';

  if (invModal) invModal.classList.add('show');
}

function initLegalAndAccessibilityControls() {
  const legalModal = document.getElementById('legalInfoModal');
  const legalTitle = document.getElementById('legalInfoModalTitle');
  const legalBody = document.getElementById('legalInfoModalBody');
  const closeLegal = document.getElementById('closeLegalModalBtn');

  const docs = {
    terms: {
      title: 'Terma Penggunaan',
      body: '<p>Perkhidmatan tempahan ambulans Al-Farhain Medical Center (AFAMS) tertakluk kepada pengesahan ketersediaan unit dan semakan oleh Pusat Operasi HQ (013-914 7606). Bayaran dalam talian hanya dibuka selepas tempahan diluluskan oleh HQ.</p>'
    },
    privacy: {
      title: 'Dasar Privasi',
      body: '<p>Maklumat pesakit, lokasi pengambilan, dan nombor telefon yang diberikan hanya digunakan untuk penyelarasan penghantaran ambulans, komunikasi operasi, serta rekod bil rasmi Al-Farhain Medical Center.</p>'
    }
  };

  document.querySelectorAll('[data-legal-doc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const doc = docs[btn.dataset.legalDoc] || docs.terms;
      if (legalTitle) legalTitle.textContent = doc.title;
      if (legalBody) legalBody.innerHTML = doc.body;
      legalModal?.classList.add('show');
    });
  });

  closeLegal?.addEventListener('click', () => legalModal?.classList.remove('show'));
  legalModal?.addEventListener('click', (e) => {
    if (e.target === legalModal) legalModal.classList.remove('show');
  });

  // Keyboard support on Stop 4 interactive row
  const stopReturnRow = document.getElementById('stopReturnRow');
  stopReturnRow?.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target === stopReturnRow) {
      e.preventDefault();
      stopReturnRow.click();
    }
  });

  // Global Escape handler for all modals and dropdowns
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    document.querySelectorAll('.modal-overlay.show').forEach((m) => {
      m.classList.remove('show');
      if (m.id === 'bookingConfirmationModal') m.style.display = 'none';
    });
    const trackModal = document.getElementById('customerLiveTrackingModal');
    if (trackModal && trackModal.style.display && trackModal.style.display !== 'none') {
      trackModal.style.display = 'none';
    }
    document.getElementById('branchDropdownMenu')?.classList.remove('show');
    document.getElementById('headerFontMenu')?.classList.remove('show');
  });
}
