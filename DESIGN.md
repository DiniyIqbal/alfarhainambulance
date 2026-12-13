# Al-Farhain AMC Ambulance System (AFAMS) — Design Direction

- **Product:** Poliklinik Al-Farhain 24 Jam Operations Portal (`portal.html`), Patient Booking App (`index.html`), and EMT Driver App (`driver.html`).
- **Regions:** Kelantan (Kok Lanas HQ, Jeli, Machang, Kuala Krai) and Pahang (Cawangan Raub).
- **Dial:** `ENERGY 1 / RHYTHM 2 / MOTION 1`
  - **ENERGY 1 (Calm):** Clinical clarity and operational speed over visual spectacle. Dispatchers, finance staff, and EMTs scan status, routes, and fares immediately.
  - **RHYTHM 2 (Balanced):** Consistent card and table structure with clear focal breaks for urgent actions (SOS, dispatch assignment, payment status).
  - **MOTION 1 (Restrained):** Hover, focus, and state transitions only (`150ms–200ms` ease). No endless decorative loops; all non-essential motion pauses under `prefers-reduced-motion: reduce`.

## Brand & Semantic Color Tokens (WCAG AA >= 4.5:1)

- **Primary Brand Accent:** `#C61E2F` (Crimson) | Hover `#A61625` | Soft Surface `#FFF0F2` | Soft Border `#FFD6DC`
- **Light Mode Neutrals:**
  - App Canvas: `#F8FAFC`
  - Card / Surface: `#FFFFFF`
  - Subtle Surface: `#F1F5F9`
  - Borders: `#E2E8F0`
  - Primary Text: `#1E293B`
  - Muted / Label Text: `#475569` (7.0:1 on `#FFFFFF`, 6.3:1 on `#F1F5F9`)
- **Dark Mode Neutrals:**
  - App Canvas: `#0F172A`
  - Sidebar Canvas: `#0B1120`
  - Card / Surface: `#1E293B`
  - Elevated / Input Surface: `#273449`
  - Borders: `#334155`
  - Primary Text: `#F1F5F9`
  - Muted / Label Text: `#CBD5E1`
  - Focus Accent: `#FF6B7A`
- **Semantic Status Text (on light surfaces >= 4.5:1):**
  - Success: `#047857` (on `#ECFDF5` / `#FFFFFF`)
  - Warning: `#B45309` (on `#FFFBEB` / `#FEF3C7` / `#FFFFFF`)
  - Danger: `#B91C2C` (on `#FFF0F2` / `#FEF2F2` / `#FFFFFF`)
  - Info: `#0369A1` (on `#E0F2FE` / `#FFFFFF`)

## Typography & Accessibility Baseline

- **Typeface:** `Plus Jakarta Sans` across all interfaces, with `font-variant-numeric: tabular-nums` for fares, distances, odometers, and reference numbers.
- **Keyboard & Focus:** Every interactive element uses native `<button>` or `<a href>`, is reachable by `Tab`, displays a high-contrast `:focus-visible` outline (`>= 3:1`), and all dialogs/drawers dismiss on `Escape`.
- **Resilience:** Every data view explicitly implements Loading, Empty (with next action), and Error (with retry) states, and never renders fabricated operational metrics outside explicit Demo Mode.
