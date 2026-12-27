# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Existing codebase: Vite multi-page app (`portal.html` is the HQ portal, `index.html` the patient app, `driver.html` the driver app), plain JavaScript modules in `src/portal/`, one stylesheet `src/portal/portal.css`, Vercel serverless functions in `api/`, Supabase (Postgres, Auth, RLS). Deployed on Vercel at alfarhainambulance.vercel.app (portal at `/portal`).

## Users

The HQ web portal is used by Al-Farhain staff who hold an active row in `staff_roles`: `hq_admin`, `branch_manager`, `dispatcher` and `hq_finance`. The user confirmed (2026-12-02) that the portal serves back-office work and live dispatch **equally**, so no single role dominates. Staff access is granted manually by linking a Supabase `user_id`. Partner ambulance companies (B2B) have their own portal view, previewed from HQ.

Inferred, not yet confirmed: staff work on desktop or laptop at a desk. Phone/tablet use by staff is undecided.

## Product Purpose

AFAMS runs an ambulance service end to end for Poliklinik Al-Farhain 24 Jam (Kelantan and Pahang): receive booking requests from patients, approve or reject them, assign an ambulance and crew, dispatch and monitor trips, manage partner ambulance companies and the 5% partner commission, price services, and record payment. Success is a booking handled quickly and correctly, with no double work between screens.

## Positioning

An in-house operations portal tied to Al-Farhain's own fleet, branches, partner network and price list, not a generic fleet tool.

## Operating Context

- Patients book in the patient app; HQ approves first, then the patient pays (decided 2026-11-22: online CHIP payment opens only after approval; cash is recorded by finance/admin staff in the portal).
- Bookings are priced from service packages (flat rate up to 25 km plus a per-km rate beyond).
- HQ approves bookings, then assigns an in-house ambulance or a partner company's ambulance.
- Drivers use the separate driver app; partners use the partner portal view.

## Capabilities and Constraints

- Screens today (9 sidebar items, 14 screens): Papan Pemuka; Tempahan (Senarai, Dispatch & Kiraan); Armada & Peta (Peta langsung, Cawangan); Krew & Rakan (Pemandu, Rakan ambulans); Pengguna (registered accounts, hq_admin only, added 2026-12-27); Portal Rakan (B2B); Kewangan (Hasil & invois, Bayaran tunai & diskaun); Katalog (Pakej & servis, Alatan & armada); Tetapan. The old Rekod Perjalanan screen was retired on 2026-12-02: finished and cancelled trips are the Selesai and Dibatalkan tabs of Tempahan.
- Roles and branch scoping are enforced in the database (RLS); the UI should only hide what a role cannot use.
- Interface language is Bahasa Melayu; some English terms are mixed in today. Standardising terminology is part of the redesign.
- Agreed navigation (2026-12-02): 8 items driven by src/portal/portalNav.js, with Portal Rakan (B2B) kept as its own item. Dashboard, Hasil & invois and Cawangan figures are computed from the real booking list; sample numbers must not return.
- Open decisions: whether staff use the portal on tablets/phones; whether each role should see only its own sections (recommended, not yet confirmed).

## Brand Commitments

Keep the current Al-Farhain identity: red (`#C61E2F` primary) and white, existing logo (`public/amc_logo.svg`). The user chose, on 2026-12-02, to restructure and unify the interface while keeping this look; no new visual world.

## Evidence on Hand

Real structure and logic in `src/portal/*.js` and `portal.html`. The portal currently shows made-up sample data (for example fixed dates, plates, revenue figures and labels such as "contoh"); none of it is evidence. Do not invent fleet numbers, revenue, customers or GPS data. Show real data or an honest empty state; sample data only in demo mode.

## Product Principles

1. One job, one place: every task and every piece of information has a single home; no duplicate screens, labels or counts.
2. A page names itself once. Navigation, title and tabs do not repeat each other.
3. Honest data: never show invented values in production; empty states say what to do next.
4. The same pattern for the same thing: one page header, one tab style, one table style, one status badge style.
5. Speed over decoration for dispatchers, clarity over density for finance and admin.

## Accessibility & Inclusion

No product-specific standard was stated. Working target: WCAG AA text contrast and a minimum readable text size (the detector reports 101 text-size and 13 contrast findings on `portal.html`). Bahasa Melayu first.
