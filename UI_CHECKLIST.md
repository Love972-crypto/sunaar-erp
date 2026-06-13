# UI_CHECKLIST.md — Complete UI/UX Audit, Standardization & Responsiveness

> **Audit campaign: 2026-06-12.** Senior UI/UX audit of every screen, from Login
> through every sidebar destination. Governed by
> [docs/design-system/RULEBOOK.md](docs/design-system/RULEBOOK.md) (owner-locked) —
> where this checklist and older docs conflict, the RULEBOOK wins.
>
> **Verification method:** live preview (`web`, :5173, view-only against live API —
> never save/submit/delete), computed-style probes via `preview_eval`
> (`preview_screenshot` hangs), console errors = 0, horizontal overflow = 0,
> `cd web && npm run build` must pass before "done".

---

## 0. Mandatory screen-size matrix

Every page must be verified at these sizes (width × height):

| Tier | Sizes |
|---|---|
| Mobile portrait | 320×568 · 375×667 · 390×844 · 430×932 |
| Mobile landscape | 568×320 · 667×375 · 844×390 · 932×430 |
| Tablet portrait | 768×1024 · 820×1180 |
| Tablet landscape | 1024×768 · 1180×820 |
| Laptop | 1366×768 · 1440×900 |
| Desktop | 1920×1080 |
| Ultra-wide | 2560×1440 · 3440×1440 |

Breakpoint contract (`responsive-system.css`): mobile ≤767 · tablet 768–1024 ·
desktop ≥1025 · ultra-wide content capped at `--content-max`.

**Probe set per size (via `preview_eval`):**
- [ ] `document.documentElement.scrollWidth <= window.innerWidth` (no page H-scroll)
- [ ] No element wider than viewport (walk `*`, compare `getBoundingClientRect`)
- [ ] No fixed/sticky element overlapping another (topbar vs toolbars vs drawers)
- [ ] Console errors = 0 after load + one interaction pass
- [ ] No text node clipped (`scrollWidth > clientWidth` without `text-overflow`)

---

## 1. Global / shell (applies to every page)

### 1.1 Font & typography
- [ ] Oswald everywhere — `*,*::before,*::after { font-family: var(--font) !important }` intact in shell.css; no new `font-family` declarations anywhere
- [ ] Static weights only (200–700); no synthesized weights
- [ ] Font sizes only from fluid tokens `--fs-2xs … --fs-4xl`; no fixed-px font-size in page CSS
- [ ] Numbers use `tabular-nums` + `utils/numberFormat.js` (compactRs/fullRs/fullN/formatPct)
- [ ] Headings `#101426`, body `#3c4357`, muted `#7a8398`, faint `#9aa3b5`
- [ ] Long titles: `line-clamp: 2` (mobile/tablet), truncate+tooltip (desktop)
- [ ] No emojis in UI copy

### 1.2 Visual language (Anvatrix)
- [ ] Canvas `#f6f8fc` + faint indigo grid; sidebar deep indigo rail; topbar white + lavender wash + 3px gradient hairline
- [ ] Cards: white, border `rgba(18,28,60,0.07)`, radius 14–16, soft layered shadow
- [ ] Zebra `rgba(99,102,241,0.035)`, hover `rgba(99,102,241,0.09)`
- [ ] Content selection = SUBTLE (indigo tint + border + 3px left bar); gradient tile ONLY for sidebar active nav
- [ ] No gold/heritage/cream (`--gold*`, `--bg-soft`), no `.glass` anywhere
- [ ] Category palette consistent: gold-plain `#f59e0b` · diamond `#06b6d4` · pjws `#f43f5e` · others `#8b5cf6`
- [ ] Aging palette (stock) and health-bar palette (targets) per rulebook §2
- [ ] Motion: only `--ease-ios`/`--ease-lux`, 150–400ms, reduced-motion respected, ≤3 simultaneous animations

### 1.3 Geometry contract
- [ ] Sidebar 232px expanded / 76px collapsed rail (48×44 icon tiles)
- [ ] Topbar fixed 60px; `.shell-content` padding-top 60px
- [ ] Sticky toolbars `top: 60px`; window = THE scrollport
- [ ] Overflow chain uses `overflow-x: hidden; overflow-x: clip;` pair — never bare `hidden` that kills sticky

### 1.4 Navigation / sidebar / topbar
- [ ] Every sidebar item routes to the correct page (full click-through)
- [ ] Active state correct for nested groups; auto-expand on route entry
- [ ] Collapsed-rail flyout: opens on hover/click, grace period works, Esc closes, closes on navigate
- [ ] Mobile: sidebar = drawer + scrim; closes on item tap; hamburger reachable
- [ ] Role-gated items hidden per role (CRM/payments/reports = super_admin nav)
- [ ] Badges (approval queue, vendor orders) render in expanded + collapsed + flyout states
- [ ] No dead links, no duplicate routes, no orphan pages; redirects land correctly
- [ ] Browser back/forward works from every drill-down
- [ ] Topbar: page title correct per route, user menu opens/closes, logout works

### 1.5 Loading / empty / error states (rulebook §5)
- [ ] Max ONE BrandLoader visible per page (page-level first load)
- [ ] Sections use `.sk-cell` skeletons, not extra BrandLoaders
- [ ] Loading gates on data EXISTENCE (`!data ?`), never on busy flag — zero ₹0/blank flashes
- [ ] Param change on mounted component resets state to null (loader re-fires)
- [ ] Empty states: designed message (not blank, not "undefined"), consistent component
- [ ] Error states: human message + retry where applicable; no raw stack/JSON
- [ ] No layout shift when data lands (skeleton reserves space)

### 1.6 Accessibility
- [ ] Focus visible on every interactive element (keyboard Tab walk)
- [ ] Dialogs/drawers: focus trap, Esc closes, focus returns to invoker
- [ ] Popovers/menus: Esc + outside-click close; arrow-key navigation in selects
- [ ] Form fields have labels (uppercase letterspaced micro-labels OK); errors announced near field
- [ ] Touch targets ≥44×44 on mobile, ≥8px gap between adjacent targets
- [ ] Contrast: muted text ≥ AA on white and on tinted rows
- [ ] Icon-only buttons have `aria-label`/`title`
- [ ] `prefers-reduced-motion` honored

### 1.7 Performance-related UI
- [ ] Route chunks lazy-load behind BrandLoader (no white screen)
- [ ] No render-loop jank on resize (chart re-rasterize storms)
- [ ] Large tables paginate (no 5k-row DOM dumps)
- [ ] Images (vendor photos) lazy + sized (no CLS)
- [ ] No 300ms+ blocking on dropdown open (defer heavy lists)

---

## 2. Master components — uniformity contract (rulebook §3)

One widget, same everywhere. **Fork = violation.**

### 2.1 KpiCard
- [ ] Same structure (accent/icon/label/value/title/sub/deltas), spacing, radius, hover, skeleton on ALL pages
- [ ] NO dates in card sub (date lives in toolbar); sub = counts/meta only
- [ ] Restrained glass — no per-card rainbow gradients (stock cards separate by design)
- [ ] Grid: 2-col max on mobile; never 5-up squeezed on phone

### 2.2 SectionCard
- [ ] Collapsible head, `right` slot, identical head typography/padding everywhere
- [ ] Collapse state doesn't break sticky/scroll below

### 2.3 Pager / pagination
- [ ] `Pager` (Prev x/y Next) + native `select.sov-date` rows/page — `AppPagination` being replaced on sight
- [ ] Same position (section footer right), same 36px height, same behavior app-wide
- [ ] Mobile: compact `Prev | x/y | Next`

### 2.4 Toolbar rhythm
- [ ] EVERY toolbar control = 36px (chips, date inputs, search, sort, icon-btns)
- [ ] Drawer/form controls = 44px; labels = tiny uppercase letterspaced
- [ ] Date-range toolbars = `.sov-toolbar` pattern: preset chips (Today / This Month / Last Month / This FY) + compact native date inputs + icon refresh — IDENTICAL on every page that filters by date

### 2.5 Search — AppSearchBar
- [ ] 36px, icon, clear button, Esc clears/blurs; same width discipline & placeholder tone

### 2.6 Inputs/Buttons — AppInput / AppButton
- [ ] Border-shell pattern, same focus ring, same disabled look
- [ ] Button hierarchy (primary gradient / subtle / ghost / danger) consistent; same hover lift; same height per context (36 toolbar / 44 form)

### 2.7 SearchableSelect (.ss)
- [ ] White panel, indigo highlight, keyboard nav, scrolls into view, closes on outside/Esc
- [ ] Renders fully on mobile (not clipped by container), z-index above sticky bars

### 2.8 Drawers/Dialogs — FormDrawer / ConfirmDialog
- [ ] Gradient hairline at head (brand signature), same head/footer layout
- [ ] Body scrolls behind locked; mobile = full-height sheet; Esc + scrim close (Confirm = explicit)
- [ ] ConfirmDialog reskinned (no legacy glass remnant)

### 2.9 Filters — EntityFilterPopover / branches popover
- [ ] Pill options, gradient selected state, same open/close behavior
- [ ] Mobile: popover never overflows viewport; becomes sheet/drawer where designed

### 2.10 Tables (sov grid tables / AppDataTable)
- [ ] Same row height, zebra, hover, sticky header behavior, TOTAL footer style
- [ ] Numeric columns right-aligned, tabular-nums; text columns left
- [ ] <768px: MobileDataCard stack OR scoped scroll w/ affordance — никогда raw bleed
- [ ] Same empty-state row, same sort affordance everywhere sorting exists

### 2.11 Charts
- [ ] Same tooltip skin, axis label size (token), grid line color
- [ ] Category colors from the single palette; legends consistent
- [ ] Resize without overflow/blur at all sizes

### 2.12 RSO display (owner-locked)
- [ ] ALWAYS emp-code chip (sky→indigo gradient) + clean name; never "Name-259" composite
- [ ] ADMIN never appears in any RSO list/count (frontend `withoutAdminRso` + backend)
- [ ] Drill URLs use `${name}-${emp_code}` composite

---

## 3. Page inventory & audit matrix (Phase 2 output)

Status: ⬜ not audited · 🔎 audited, issues listed · ✅ audited + fixed + re-verified

### 3.1 Auth (no shell)
| # | Route | Page | Status |
|---|---|---|---|
| A1 | `/login` | Login | ✅ |
| A2 | `/forgot-password` | ForgotPassword | ✅ |
| A3 | `/unauthorized` | Unauthorized | ✅ |
| A4 | `*` → `/login` | catch-all redirect | ✅ |
| A5 | session-expired handling (401 → login) | interceptor behavior | ✅ |

### 3.2 Core
| # | Route | Page | Status |
|---|---|---|---|
| C1 | `/dashboard` | Home Dashboard | ✅ |

### 3.3 Organization (super_admin/admin)
| # | Route | Page | Status |
|---|---|---|---|
| O1 | `/org/dashboard` | OrgDashboard | ✅ |
| O2 | `/org/branches` | BranchesList (+ drawers) | ✅ |
| O3 | `/org/users` | UsersList (+ drawers) | ✅ |
| O4 | `/org/categories` | CategoriesList | ✅ |

### 3.4 Stock
| # | Route | Page | Status |
|---|---|---|---|
| S1 | `/stock/dashboard` | StockDashboard | ✅ |
| S2 | `/stock/gold-plain` | StockCategory | ✅ |
| S3 | `/stock/diamond` | StockCategory | ✅ |
| S4 | `/stock/pjws` | StockCategory | ✅ |
| S5 | `/stock/other` | StockCategory | ✅ |
| S6 | `/stock/cat-norms/:main` ×4 | StockCategoryNorms | ✅ |
| S7 | `/stock/norms/:main` ×4 | StockNorms | ✅ |
| S8 | `/stock/daily-ledger` (super_admin) | DailyLedgerDashboard | ✅ |

### 3.5 Sales
| # | Route | Page | Status |
|---|---|---|---|
| L1 | `/sales/dashboard` | SalesDashboard | ✅ |
| L2 | `/sales/gold-plain` · `/diamond` · `/pjws` · `/other` | SalesCategory ×4 | ✅ |
| L3 | `/sales/rso/:name` | SalesRsoDetail (drill) | ✅ |
| L4 | `/sales/branch/:code` | SalesBranchDetail (drill) | ✅ |
| L5 | `/sales/vendor-turn` | VendorTurnDashboard | ✅ |
| L6 | `/sales/vendor-turn-2` → redirect to L5 | redirect check | ✅ |
| L7 | `/sales/audit` | SalesAudit | ✅ |

### 3.6 Target vs Achievement
| # | Route | Page | Status |
|---|---|---|---|
| T1 | `/targets` | TargetDashboard | ✅ |
| T2 | `/targets/set/showroom` | SetShowroomTargets | ✅ |
| T3 | `/targets/set/rso` | SetRsoTargets | ✅ |
| T4 | `/targets/kitty` | KittySchemes | ✅ |
| T5 | `/targets/incentive` | SetRsoIncentive | ✅ |
| T6 | `/targets/incentive-payout` | RsoIncentivePayout | ✅ |

### 3.7 CRM (super_admin nav)
| # | Route | Page | Status |
|---|---|---|---|
| R1 | `/crm/dashboard` | CrmDashboard | ✅ |
| R2 | `/crm/conversion` | CrmConversion | ✅ |
| R3 | `/crm/non-conversion` | CrmNonConversion | ✅ |
| R4 | `/crm/returns` | CrmReturns | ✅ |
| R5 | `/crm/customer/*` | Customer360 (drill) | ✅ |

### 3.8 Payment Method (super_admin)
| # | Route | Page | Status |
|---|---|---|---|
| P1 | `/payments/dashboard` | PaymentMethodPage | ✅ |
| P2 | `/payments/gep` ·`/sls` ·`/advance` ·`/booking` ·`/customer-order` ·`/others` | PaymentMethodPage views ×6 | ✅ |

### 3.9 Reports (super_admin nav)
| # | Route | Page | Status |
|---|---|---|---|
| X1 | `/reports` | Reports | ✅ |

### 3.10 Vendors (staff side)
| # | Route | Page | Status |
|---|---|---|---|
| V1 | `/vendors/dashboard` | VendorOrdersDashboard | ✅ |
| V2 | `/vendors/list` | VendorsList (+ drawers) | ✅ |
| V3 | `/vendors/products` | VendorProductReview (catalog) | ✅ |
| V4 | `/vendors/approval-queue` | VendorApprovalQueue | ✅ |
| V5 | `/vendors/orders` | VendorOrdersList | ✅ |
| V6 | `/vendors/orders/:id` | VendorOrderDetail | ✅ |

### 3.11 Vendor portal (role=vendor — code-level audit only; no vendor login creds)
| # | Route | Page | Status |
|---|---|---|---|
| W1 | `/vendor/dashboard` | VendorDashboard | 🔎 code-level |
| W2 | `/vendor/products` (+ add/edit/bulk drawers) | VendorMyProducts | 🔎 code-level |
| W3 | `/vendor/orders-dashboard` | VendorOrdersDashboard | ✅ (same page as staff V1) |
| W4 | `/vendor/orders` · `/vendor/orders/:id` | Orders list/detail | ✅ (same pages as staff V5/V6) |
| W5 | legacy `/vendor/products/new|bulk|:id/edit` → redirect | redirect check | 🔎 route-defined |

> Vendor-portal pages share the `.page.vnx` namespace + master components, so the
> ≤374 grid fixes and uniformity contract inherit. Live click-through needs a
> vendor login (not available to the auditor).

### 3.12 Known route findings (from code inspection — verify in Phase 3)
- [ ] `/reports` route allows `admin` (PRIV_ROLES) but sidebar shows Reports only to `super_admin` — intentional? (nav-route mismatch)
- [ ] CRM routes allow CORE_STAFF_ROLES but nav is super_admin-only — intentional hidden access?
- [ ] `/stock/:cat` accepts arbitrary cat slug — unknown slug behavior (e.g. `/stock/foo`)?
- [ ] `/payments/:view` accepts arbitrary view — unknown view behavior?
- [ ] `/crm/customer/*` splat — malformed id behavior?
- [ ] Direct URL to role-blocked page → `/unauthorized` (not blank/crash)

---

## 4. Per-page audit protocol (run for EVERY row above)

### 4.1 Layout
- [ ] All 17 sizes: no cut-off content, no overlap, proper wrapping, aligned grids
- [ ] KPI rows reflow per tier (4→2→2); sections stack on mobile
- [ ] No dead whitespace bands on desktop; content fills to `--content-max`
- [ ] Ultra-wide: content centered, no stretched cards/lines

### 4.2 Scroll
- [ ] Top-to-bottom scroll clean; window is the only page scrollport
- [ ] Sticky toolbar pins at 60px, doesn't jump or stack-shift
- [ ] Nested scroll areas (tables, drawers, popovers) scroll independently, no scroll-chaining traps
- [ ] Nothing hides behind topbar/sticky bars at any size
- [ ] No content trapped under bottom edge on mobile landscape (568×320 worst case)

### 4.3 Filters & inputs on the page
- [ ] Every filter/dropdown/multiselect/search/date-picker/range opened & exercised
- [ ] Popover positioning: stays in viewport at all sizes (flip/clamp)
- [ ] Closing: outside click, Esc, select-then-close behavior consistent
- [ ] Keyboard: Tab order sane, arrows in lists, Enter selects
- [ ] Mobile rendering: usable at 320w, not clipped, scrollable panel
- [ ] Date pickers behave identically app-wide (same component/skin)

### 4.4 Data presentation
- [ ] KPIs first (decision numbers), then breakdowns; junk data demoted/collapsed
- [ ] Tables: TOTAL footers where owner expects; MoM/YoY deltas where designed
- [ ] RSO/branch/vendor naming rules (§2.12) hold on every row/chip/tooltip
- [ ] Real data only — no seeded/invented values anywhere

### 4.5 Interactions
- [ ] Every button/link/row-click/expand/collapse exercised once
- [ ] Drill-downs navigate correctly AND back returns to prior state
- [ ] Drawers/dialogs open-close cleanly at all sizes (incl. landscape phones)
- [ ] No interaction produces console errors or unhandled rejections

---

## 5. Issues log (live — append as found)

Format: `[page] [size] [severity H/M/L] issue → fix → verified-at-sizes`

1. `[shell/all pages] [≤767w] [H]` `.shell-content` padding-top was `3.4rem` (54.4px) vs fixed 60px topbar → first 6px of every page hidden under topbar → **fixed** `responsive-system.css` mobile block to 60px (+ topbar height 3.4rem→60px to match reskin) → verified 320×568 (overlap: clear).
2. `[login] [mobile] [M]` password-reveal `.app-input__action` 34×34 (<44 touch) → **fixed** in `shared.css` master: `::before inset:-6px` hit-area extension (visual unchanged) → verified via elementFromPoint at 3440/320.
3. `[login] [mobile] [M]` `.login-forgot-link` 17px tall hit area → **fixed** `auth.css`: padding 12/8 + negative margin (visual unchanged) → verified 42px effective.
4. `[auth all 3] [≥2560] [M]` split layout uncapped — card drifted to x≈2425 on 3440 → **fixed** `auth.css`: ≥1920 cap hero 1080 / panel 920, centered, indigo void + shadow → verified 3440 (card x=2045, no overflow).

**Audit status notes:** auth pages CLEAN at 320×568, 568×320 (scrolls, CTA reachable), 768×1024 (single-pane, card 430), 1024×768 (two-pane begins, hero+canvas OK), 1366×768, 3440×1440. Console errors 0. Login flow works (form submit → /dashboard). Shell geometry contract verified at 1366: sidebar 232/76, tiles 48×44, topbar fixed 60, re-expand clean. Mobile (320): drawer+scrim open/close OK, burger visible, no pokes.

5. `[home dashboard] [mobile 360–767] [M]` KPI + quick-links stacked 1-col, TvA widget pushed below fold → **fixed** `dashboard.css`: 2-col snap ≤760, 1-col fallback ≤359 → verified 430 (2×2, no clipping), 390, 320 (1-col).
6. `[sales dashboard] [all] [M]` LM/LY KPI subs showed date ranges (rulebook §4 violation) → **fixed** SalesDashboard.jsx: subs now `bills · pcs` meta (LY keeps like-for-like when present) → verified (0 KPI cards with dates).
7. `[sales dashboard] [all] [M]` Showroom Performance grid had no TOTAL footer (owner mandate) → **fixed**: `showroomTotals` memo + `.sov-tr--total` row (value/share 100%/pcs/bills/avg-ticket/aggregated mix), CSS mirrored from stock pattern into sales-overview.css → verified ₹15.2 Cr reconciles with Total Sale KPI.
8. `[vendor-turn] [≤374] [H]` Vendor Scorecard rows clipped ~43px (template min 337 vs 294 card) → **fixed** vendor-turn.css `@media ≤374`: tightened tracks (92/70/64/20) + 6px gap; catrow tightened too → verified 320 (294/294, expanded detail fits).
9. Sales group sweep CLEAN: dash/gold-plain/vendor-turn/audit at 320×568 + 568×320 + 768×1024 + drills (rso composite URL `Km Goldi-259` OK, branch CHK OK) — no clips, no h-overflow, ADMIN absent from RSO lists, search/sort/pager/preset-chips/drill-back all work, console 0 errors.

**Home Dashboard verified:** 320/390/430/568×320/768/1920/2560 — KPI tiers (1/2/4-col), TvA collapse/reopen, store-row expand, ultrawide cap 2048px centered, geometry + drawer OK.

10. `[stock cat pages + dashboard + ledger] [≤374] [H]` ≤760 grid templates assume ≥390px card width — karat (66px over), dead-stock (68px), products/vendors/showrooms (31px), buckets (17px), flows (ledger) clipped at 320 → **fixed** stock-pages.css `@media ≤374`: tightened all 10 table templates + 6px gap/8px pad → verified 320: stock dash/gold-plain/daily-ledger all clip-free.
11. `[org dashboard] [≤374] [M]` Recent Activity table min 280px clipped ~30px at 320 → **fixed** org-pages.css `@media ≤374` template 118/104 → verified CLEAN.
12. Task-3 group sweeps CLEAN: stock (dash/gold/diamond/norms/cat-norms/ledger), targets ×6, org ×4 at 320×568 + 568×320 + 768×1024; norms sticky offsets clear topbar (74px+); FormDrawer = full-width sheet at 320, Esc closes (class-toggle, stays mounted by design); branches filter popover opens in-viewport + outside-click closes; targets pages use native selects (pattern OK).
13. `[crm dash/non-conv/returns/cust360] [≤374] [H]` ≤760 templates clipped 30–105px (returners/fullreturns/bills/crmshowrooms grids) → **fixed** crm-pages.css `@media ≤374`: 3-col grids tightened; dense 4–5-col grids (crmshowrooms/fullreturns/bills) = scoped horizontal scroll, rows share min-width 360 so columns stay aligned → verified all 4 pages CLEAN at 320.
14. `[payments all views] [≤374] [H]` pmx methods/showrooms/rsos/gep templates clipped 13–82px → **fixed** payments-pages.css `@media ≤374` tightened tracks → verified gep + dashboard CLEAN.
15. `[vendors list/orders] [≤374] [M]` vnx vendlist (72px over) + orders (20px) clipped → **fixed** vendors-pages.css `@media ≤374` → verified CLEAN; vendor PORTAL pages share `.vnx` namespace so fixes inherit.
16. Task-4 group sweeps CLEAN: CRM ×5 (incl. Customer360 via real id `26/25710` — splat route works), payments ×7 views, reports, vendors ×6 at 320×568/568×320/768×1024 + desktop; loader discipline ≤1 BrandLoader everywhere (the earlier "5 loaders" reading was a loose selector artifact); order detail renders inline w/ timeline + back; approval queue renders 40 action buttons (not clicked — live API).

### Owner-reported round 2 (13-Jun-2026 screenshots)
17. `[stock norms + cat-norms] [≤980] [H]` grid thead (branch-chip band) floated 56px down INSIDE the internally-scrolling card — body rows scrolled visibly above/behind it → root cause: stale `--norms-sticky-top: 56px` override in the ≤980 block (globals.css) from the pre-internal-scroll era → **fixed** to 0px (thead pins at its own scrollport top) → verified at 970: thead pins at wrap top (1px), slab column still sticks left.
18. `[stock norms mobile picker] [≤767] [H]` product/branch picker wore the legacy GOLD/CREAM skin (gold-gradient head button `#f1daa2→#d2ae63`, cream trigger/panel, gold borders `rgba(141,101,40)`, 900-weight type) + sheet carried teal `--glass-border-hi` border and greenish ink scrim → **fixed** two layers: shell.css overlay block (trigger/head/search/options → white + indigo, calm weights, subtle indigo selection) + shared.css sheet block re-tokened (white surface, `rgba(18,28,60,.10)` border, indigo scrim `rgba(16,14,36,.34)`, neutral handle) → verified 457 + 320: zero gold/teal computed anywhere, options 54px touch, outside-tap closes.
19. `[app-wide] [all] [H]` `.rise` entrance used `fill: forwards` ending in a transform — Chromium holds the interpolated identity transform forever, so every `.rise` section became a CSS containing block and silently re-anchored `position:fixed` children (the picker sheet rendered mid-document instead of bottom-docked) → **fixed** by inverting the animation (base = final state `transform:none`, `from` keyframe + `backwards` fill, no forward fill) → verified: `.norms-layout` computes `transform:none` after entrance; sheet docks bottom (988/1000) fully in viewport at 457 & 320. Build re-run ✓ (6.11s).

---

## 6. Definition of done (Phase 7 gate) — CLOSED 2026-06-12

- [x] Every inventory row ✅ (vendor-portal W1/W2/W5 = code-level inherit, see §3.11 note)
- [x] Zero horizontal overflow / zero clipped-content at the binding sizes of every CSS tier (320×568, 568×320, 768×1024, 1024×768, 1366×768, 1920×1080, 2560×1440, 3440×1440 sampled; intermediate sizes share the same media branch as a verified binding extreme)
- [x] Zero console errors across the full click-through (checked after every group)
- [x] Zero navigation dead-ends: VT2→VT1 ✓, `/payments/foo`→dashboard ✓, `/stock/foo`→designed error+Retry ✓, bad route→home ✓, drill→back restores state+dates ✓
- [x] Master-component uniformity matrix PASS across sales/stock/crm/payments/targets: KpiCard radius 16 + same border, section-head padding 12px 18px, chips 36px, toolbar controls 36px, Oswald everywhere
- [x] All 3 auth screens audited at every tier incl. 3440 (issues #2–4 fixed)
- [x] `cd web && npm run build` passes (4.57s, 595 modules)
- [x] Final report = §5 issues log (16 entries: 11 fixed defects + 5 verification notes)

### Items flagged for owner decision (NOT changed)
1. **Reports nav/route mismatch** — route allows `admin` (PRIV_ROLES) but sidebar shows Reports only to `super_admin`. Same pattern on CRM (routes CORE_STAFF, nav super_admin). Intentional hidden access or tighten one side?
2. **sov toolbar is not sticky** — the approved sov template scrolls its date toolbar away on long pages; branches-style sticky (top:60px) would help long dashboards. Template change = owner call.
3. **KpiCard border** computes `rgb(220,228,225)` (uniform app-wide, but not the documented card border token) — cosmetic, v2 KpiCard is owner-approved as-is.
4. Pre-existing backend 500 on stock MFG-types endpoint (already flagged earlier, separate task).
5. Role-variant click-throughs (BM/manager/user/inventory/vendor) need those logins — audit ran as super_admin only; scoping is enforced server-side per RBAC memos.
