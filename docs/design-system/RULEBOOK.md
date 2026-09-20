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

## 2. VISUAL LANGUAGE (Pearl & Platinum)

> Superseded by Pearl & Platinum (docs/implementation/OWNER_DECISIONS_2026-09-14.md, OQ-18). Runtime tokens: web/src/styles/theme.css; reference: docs/design-system/DESIGN_SYSTEM.md "Color — Pearl & Platinum".

The Anvatrix indigo language that used to be here (canvas `#f6f8fc` with an
indigo grid, the deep indigo sidebar rail, the indigo-to-violet gradient
tiles and hairline, indigo zebra, hover and selection, "no gold", and the
old category and aging palettes) is **superseded**. Current rules, from
theme.css (if this list ever differs, theme.css wins):

- Canvas **`#f7f7f5`** (pearl, `--color-canvas`), surfaces white, border
  **`#e3e5e8`** (platinum, `--color-border`). Sidebar = light glass surface
  with a platinum border; no indigo rail, no gradient tiles.
- Text **`#1c2024`** (`--color-text`) · muted **`#656c75`**
  (`--color-text-muted`) · faint `#9aa0a8` (placeholder / disabled only).
- **Gold = actions only**: `#94681e` (`--color-accent-hover`) for primary
  buttons, the active sidebar item, focus rings, and `#b8862f` for the brand
  hairline. Never body text, provenance or decoration.
- **Ice = provenance**: `#48688f` text / `#eef3f8` fill
  (`--color-provenance`, `--color-provenance-soft`) for scope, source and
  as-of labels. Row hover and selection = `--color-row-hover` /
  `--color-row-selected` (`#f3f6fa`), background only, never a border-width
  change.
- **Selection in CONTENT lists/cards = SUBTLE** (the rule stays, the colour
  changed): ice background only, text/chips readable. A filled tile is only
  the sidebar's active item, never content.
- No `.glass` recomposed inline, no emojis in UI copy.
- Category palette (single source, sab jagah same, always with a label):
  gold-plain **`#94681e`** · diamond **`#234f9d`** · PJWS **`#a63229`**
  (Antique and PJWS are one category) · Others **`#6d5bb0`**. Dark theme
  values: DESIGN_SYSTEM.md "Category series".
- Aging palette (stock) = the stock-age state ramp `--color-age-*`: Normal
  `#176344` · Monitor `#b4902e` · Push `#ca4a27` · Clearance `#8d1d0a` ·
  Dead `#2a2f35` (dark values: DESIGN_SYSTEM.md "Stock-age ramp"), always
  with the bucket label.
- ~~Canvas `#f6f8fc` + indigo grid · rail `#0e0b22 → #141132` · tile
  `#4f46e5 → #7c3aed` · hairline `#2563eb → #6366f1 → #8b5cf6 → #d946ef` ·
  zebra/hover/selection `rgba(99,102,241,…)` · text `#101426`/`#3c4357`/`#7a8398`
  · "No gold" · categories `#f59e0b`/`#06b6d4`/`#f43f5e`/`#8b5cf6` · aging
  `#10b981`/`#14b8a6`/`#f59e0b`/`#f97316`/`#f43f5e`~~ — do not use.
- Health bars (targets): <60% rose · 60-90% amber · ≥90% emerald.
- Motion: tokens `--ease-ios`/`--ease-lux`, durations 150/200/250/320/400ms.
  Reduced-motion respect. Max ~3 simultaneous animations.

## 3. MASTER COMPONENTS — ek widget, har jagah wahi

`web/src/components/shared/` = the only source. **Fork mat karo, extend karo.**

| Need | Master |
|---|---|
| KPI | `KpiCard` (accent/icon/label/value/title/sub/deltas) |
| Section wrapper | `SectionCard` (collapsible head, `right` slot) |
| Pagination | `AppPagination` only — table/list ke niche attached: `Total pages: N \| Records: N` + first / previous / `Page N` / next / last; operational lists fixed 15 |
| Loading | `BrandLoader` **sirf** app boot (App.jsx fullscreen Suspense) aur shell ke bahar ke pages (ProtectedRoute, auth pages). Shell ke andar route change = AppShell ka `RouteContentSkeleton`. Page ke andar = layout-matched skeletons: `SectionCard` `loading`, `AppDataTable` `loading`, `EntitySkeletonList` (`components/shared/EntityList.jsx`), `KpiCard` `loading` (`.kpi.is-loading`). In-page BrandLoader kabhi nahi |
| Search | `AppSearchBar` (36px, icon, clear, Esc) |
| Inputs/Buttons | `AppInput` (border shell pattern) / `AppButton` |
| Selects | `SearchableSelect` (.ss — white panel, gold `--color-accent-soft` highlight; the selected row is `--color-accent-hover` ink) |
| Drawers/Dialogs | `FormDrawer` / `ConfirmDialog` (shell.css mein reskinned) |
| Filters | `EntityFilterPopover` / branches popover (pill options; selected = `--gold-soft` fill on a `--gold` border, no gradient) |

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
  (`.sov-code.sov-code--emp` — inset surface + hairline border, no gradient)
  + **saaf naam**. Kabhi "Name-259" composite mat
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

- **BrandLoader sirf do jagah:** app boot (App.jsx fullscreen `Suspense`)
  aur shell ke bahar ke pages (ProtectedRoute session check, auth pages).
  Shell ke andar route change pe AppShell ka `RouteContentSkeleton` dikhta
  hai. **Page ke andar BrandLoader kabhi nahi** — na first load pe, na
  section pe.
- Page apne layout-matched skeletons dikhata hai: `SectionCard` `loading`,
  `AppDataTable` `loading`, `EntitySkeletonList`
  (`components/shared/EntityList.jsx`) aur `KpiCard` `loading` skeleton
  (`.kpi.is-loading`). Har section apna loading/error/empty khud sambhalta
  hai (sections independently load hote hain, OQ-18 Brand and loading).
- **Missing figure kabhi 0 nahi dikhta** — load ho raha ho to skeleton, na
  mile to "No data" / "—", kabhi `₹0` ya `0`.
- Gate **data EXISTENCE pe (`!data ?`), busy flag pe NAHI** — busy first paint
  pe false hota hai → ₹0/blank flash (repeat ho chuki galti, ab kabhi nahi).
- Mounted-component param change (category switch, branch→branch) = **states
  null reset** taaki loader fire ho. (`useEffect(() => setX(null), [param])`)
- `AsyncContentRegion` ab `!ready` pe skeleton dikhata hai — waisa hi rehne do.

## 6. ARCHITECTURE — kaise kaam karte hain

- **globals.css (14k lines) = legacy graveyard. Usse inline mat lado.**
  Reskin layers: `shell.css` (app-wide authority — portals, dropdowns,
  pagination, font enforcement) + per-page scoped css
  (`sales-overview.css .sov` / `targets-pages.css .tgx` / `dashboard.css .dbx` /
  `auth.css .auth2` / stock `.stx` / vendor-turn `.vtx`).
  D-tokens-14 retired two of these: `sales-drill.css` is deleted and `sdx`
  appears nowhere in `web/src`; `org-pages.css` declares no `.orgx` rule (U041).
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

- ✅ DONE: Login+splash/BrandLoader · App shell + rail + icons ·
  (AnvatrixIntro, the animated logo intro, was never mounted; it was removed
  on owner decision U240, 19-Sep-2026. The Anvatrix favicon and touch icon
  in web/public/brand stay.) ·
  Home Dashboard (TvA widget + Set Targets) · Sales Overview (sov template) ·
  Sales drills (branch/RSO/category/audit) · Org (deep tables + forms) ·
  Targets (sab 6) · **Stock sab 5 pages (data-presentation IA: KPIs → age
  profile → showroom/vendor tables; raw dumps demoted)** · **Vendor Turn
  (vtx redesign + calculation audit: 5 backend bugs FIXED — breakdown
  shadowing, minPieces=0 coercion, rotation-0 conflation, 2099 sentinel,
  negative-net clamp; formula-design flaws owner-decision pending — dekho
  vendor-turn code header + docs/vbi)** · VT2 page REMOVED (route → VT1) ·
  loader-rule sweep app-wide (max 1 BrandLoader at the time — rule since
  replaced by §5: no in-page BrandLoader; 0 ₹0/blank frames — CRM/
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
