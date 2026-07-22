# SUNAAR UI RULEBOOK — owner-locked, never forget

> Ye file isliye hai taaki koi baat kabhi na bhoole. Har AI session / developer
> **pehle ye file padhe**, fir koi UI kaam kare. Har rule owner (Vipin) ne
> explicitly lock kiya hai — inse hatna = bug.
> Last updated: 2026-06-12 (the great redesign campaign).

---

## 1. FONT — OSWALD, AUR KUCH NAHI

- **Owner ne font file khud di hai** (`D:\Oswald.zip` → installed at
  `web/public/fonts/oswald/static/*.ttf`). App mein **sab jagah yahi font** —
  headings, body, numbers, inputs, tables, charts, placeholders, sab.
- `@font-face` = **STATIC weights** (200/300/400/500/600/700, one real file per
  weight) in [theme.css](../../web/src/styles/theme.css). Variable-font weight
  synthesis alag dikhta tha — dobara variable pe mat jao.
- Enforcement: `web/src/styles/shell.css` mein universal rule
  `*, *::before, *::after { font-family: var(--font) !important }`.
  **Ise kabhi mat hatao.** Naya font-family declare karna = violation.
- Sizes **sirf** fluid tokens se: `--fs-2xs … --fs-4xl` (theme.css). Fixed px
  font-size page CSS mein banned.

## 2. VISUAL LANGUAGE (Anvatrix)

- Canvas: light `#f6f8fc` + faint indigo grid. Sidebar: deep indigo rail
  (`#0e0b22 → #141132`), active item = `linear-gradient(135deg,#4f46e5,#7c3aed)`
  tile. Topbar: white + lavender wash + **3px gradient hairline**
  (`#2563eb → #6366f1 → #8b5cf6 → #d946ef`) — ye hairline drawers/popovers ke
  head pe bhi hai (brand signature).
- Cards: white, border `rgba(18,28,60,0.07)`, radius 14-16, soft layered shadow.
- Text: `#101426` headings · `#3c4357` body · `#7a8398` muted · `#9aa3b5` faint.
- Zebra rows `rgba(99,102,241,0.035)`, hover `rgba(99,102,241,0.09)`.
- **Selection in CONTENT lists/cards = SUBTLE**: soft indigo tint
  `rgba(99,102,241,0.07)` + indigo border + 3px left accent bar — text/chips
  readable rehne chahiye. **Gradient-fill tile SIRF sidebar nav ke active item
  ka hai** — content pe kabhi nahi (ho chuki galti, stock norms 2026-06-12).
- **No gold/heritage/cream kahin bhi** (`--gold*`, `--bg-soft` creams = legacy,
  on sight maaro). No `.glass`. No emojis in UI copy.
- Category palette (single source, sab jagah same): gold-plain `#f59e0b` ·
  diamond `#06b6d4` · pjws `#f43f5e` · others `#8b5cf6`.
- Aging palette (stock): Normal `#10b981` · Monitor `#14b8a6` · Push `#f59e0b`
  · Clearance `#f97316` · Dead `#f43f5e`.
- Health bars (targets): <60% rose · 60-90% amber · ≥90% emerald.
- Motion: tokens `--ease-ios`/`--ease-lux`, durations 150/200/250/320/400ms.
  Reduced-motion respect. Max ~3 simultaneous animations.

## 3. MASTER COMPONENTS — ek widget, har jagah wahi

`web/src/components/shared/` = the only source. **Fork mat karo, extend karo.**

| Need | Master |
|---|---|
| KPI | `KpiCard` (accent/icon/label/value/title/sub/deltas) |
| Section wrapper | `SectionCard` (collapsible head, `right` slot) |
| Pagination | `AppPagination` only — table/list ke niche attached: `Total pages: N \| Records: N` + first / previous / `Page N` / next / last; operational lists fixed 50 |
| Loading | `BrandLoader` (page-level, max EK per page) / `.sk-cell` skeletons (sections) |
| Search | `AppSearchBar` (36px, icon, clear, Esc) |
| Inputs/Buttons | `AppInput` (border shell pattern) / `AppButton` |
| Selects | `SearchableSelect` (.ss — white panel, indigo highlight) |
| Drawers/Dialogs | `FormDrawer` / `ConfirmDialog` (shell.css mein reskinned) |
| Filters | `EntityFilterPopover` / branches popover (pill options, gradient selected) |

- Toolbar rhythm: **har control 36px** (chips, dates, search, sort, icon-btns);
  drawer/form controls **44px**, labels = tiny uppercase letterspaced.
- Date-range toolbars: preset chips (Today / This Month / Last Month / This FY)
  + compact native date inputs + icon refresh — `.sov-toolbar` pattern.
- Pagination mein `Pager`, numbered / ellipsis strip, ya rows-per-page selector
  kabhi nahi. Har breakpoint pe same DOM tree; mobile targets minimum 44px aur
  horizontal overflow zero. Lookup / dropdown results aur intentionally
  bounded top-N analytics iss operational-list rule se excluded hain.

## 4. DATA RULES (owner-locked)

- **RSO = emp_code se track hota hai.** UI mein HAMESHA: emp-code chip
  (sky→indigo gradient) + **saaf naam**. Kabhi "Name-259" composite mat
  dikhao. Parser: `web/src/utils/rso.js` (`rsoDisplay`, separators -,/,_,space).
  Drill URL ko composite chahiye: `${name}-${emp_code}`.
- **ADMIN RSO nahi hai** — har showroom ka same counter login hai. Uski sale
  showroom/category totals mein COUNT hoti hai, par **kisi RSO list/count mein
  ADMIN kabhi nahi** (backend exclusion in salesInsights + frontend
  `withoutAdminRso`).
- Showroom = branch_code se. Vendor = canonical name se.
- **KPI cards pe DATE mat likho** — date toolbar/picker batata hai. Card sub =
  sirf counts/meta (`752 bills · 1,128 pcs`). Section headers mein context-date
  theek hai.
- Numbers: `utils/numberFormat.js` (compactRs/fullRs/fullN/formatPct) +
  tabular-nums. Invented/seeded data NEVER — real API ya kuch nahi.
- Data presentation philosophy (owner): *"showroom-wise, RSO-wise, vendor-wise
  track karna hai. Decision numbers pehle (KPI), fir breakdowns. Faltu data jo
  page bharta hai usko demote/collapse karo — analysis improve karo."*

## 5. LOADING RULES

- **Max EK BrandLoader visible per page.** Page-level first load = ek
  BrandLoader; sections = skeletons.
- Gate **data EXISTENCE pe (`!data ?`), busy flag pe NAHI** — busy first paint
  pe false hota hai → ₹0/blank flash (repeat ho chuki galti, ab kabhi nahi).
- Mounted-component param change (category switch, branch→branch) = **states
  null reset** taaki loader fire ho. (`useEffect(() => setX(null), [param])`)
- `AsyncContentRegion` ab `!ready` pe skeleton dikhata hai — waisa hi rehne do.

## 6. ARCHITECTURE — kaise kaam karte hain

- **globals.css (14k lines) = legacy graveyard. Usse inline mat lado.**
  Reskin layers: `shell.css` (app-wide authority — portals, dropdowns,
  pagination, font enforcement) + per-page scoped css
  (`sales-overview.css .sov` / `sales-drill.css .sdx` / `org-pages.css .orgx` /
  `targets-pages.css .tgx` / `dashboard.css .dbx` / `auth.css .auth2` /
  stock `.stx` / vendor-turn `.vtx`).
- Page css **page file se import** hota hai — `main.jsx` ko agents kabhi na
  chhuein (collision).
- Geometry contract (mat todna): sidebar 232px / collapsed rail 76px (48×44
  icon tiles), topbar fixed 60px, `.shell-content` padding-top 60px.
- **Icons.jsx mein naya icon = pehle
  `grep "export const Icon" | sort | uniq -d`** — duplicate export =
  SyntaxError = poori app blank (ho chuka hai).
- Sidebar icons: unique + related (dashboard=bars, weight norm=scale,
  pcs norm=hash; categories ki ek identity sab jagah).

## 7. VERIFICATION DISCIPLINE — "preview dekh dekh kar"

- Har change ke baad **live preview mein khud dekho** (server `web`, :5173,
  live API view-only — **kabhi save/submit/delete mat karo**).
- `preview_screenshot` HANG karta hai — **computed-style probes** (preview_eval)
  use karo. Loaders/flash pakadne ke liye ~180ms polling probe.
- Har page: desktop (1366) + mobile (375), **sidebar expanded + collapsed rail
  dono states**, console errors zero, horizontal overflow zero.
- Khatam karne se pehle: `cd web && npm run build` pass.
- Kuch bhi "perfect" mat bolo — dikhao, owner judge karega.

## 8. CAMPAIGN STATUS (2026-06-12)

- ✅ DONE: Login+splash/BrandLoader/AnvatrixIntro · App shell + rail + icons ·
  Home Dashboard (TvA widget + Set Targets) · Sales Overview (sov template) ·
  Sales drills (branch/RSO/category/audit) · Org (deep tables + forms) ·
  Targets (sab 6) · **Stock sab 5 pages (data-presentation IA: KPIs → age
  profile → showroom/vendor tables; raw dumps demoted)** · **Vendor Turn
  (vtx redesign + calculation audit: 5 backend bugs FIXED — breakdown
  shadowing, minPieces=0 coercion, rotation-0 conflation, 2099 sentinel,
  negative-net clamp; formula-design flaws owner-decision pending — dekho
  vendor-turn code header + docs/vbi)** · VT2 page REMOVED (route → VT1) ·
  loader-rule sweep app-wide (max 1 BrandLoader, 0 ₹0/blank frames — CRM/
  payments/vendors/reports pe minimal correctness bhi) · drawers/dialogs/
  dropdowns/filters/search/pagination app-wide · Oswald static-files
  enforcement · KPI subs mein dates removed.
- ⏳ PENDING: CRM · Payment Method · Reports · Vendors full redesign (isi
  rulebook se). **Backend deploy pending: ADMIN exclusion + vendor-turn ke 5
  fixes** (VPS one-liner owner chalata hai). Vendor-turn formula redesign =
  owner decision. Pre-existing backend 500 on stock MFG-types endpoint
  (flagged, alag task).

> **Kaam karne ka tarika:** audit → master component → page → 3 sizes test →
> report → next. Consistency > creativity. Owner ki har choti detail seriously.
