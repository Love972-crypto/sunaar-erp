# Sunaar ERP — UI/UX audit findings inventory

Generated 11-Sep-2026. 13 read-only area agents over every route group, page, shared component and stylesheet.

**452 findings** — P0: 16 | P1: 133 | P2: 209 | P3: 94

Verification status: an adversarial verifier was launched per finding; **30 were independently confirmed** before the session hit its agent limit and the remaining 401 verifiers were killed. Unverified findings below are therefore *claims*, not confirmed defects — each still carries file:line + quoted evidence so they can be checked cheaply.

## Severity definitions

- **P0** — data integrity, permission, or a state the user cannot escape (permanent loader, fabricated metric)
- **P1** — breaks a documented contract app-wide or on a daily-use path
- **P2** — localised rule violation (tokens, copy, a11y detail)
- **P3** — cleanup / dead code / consistency polish

## By category

| Count | Category |
|---:|---|
| 63 | hardcoded-token |
| 51 | zero-for-missing |
| 42 | missing-state |
| 42 | copy |
| 41 | forked-control |
| 34 | mobile-layout |
| 30 | a11y |
| 24 | requirement-gap |
| 24 | other |
| 15 | overflow |
| 10 | page-loader-misuse |
| 10 | missing-tooltip |
| 10 | missing-unit |
| 9 | discard-confirm |
| 8 | missing-retry |
| 8 | z-index |
| 8 | fixed-grid |
| 7 | desktop-density |
| 6 | duplicate-submit |
| 6 | pagination |
| 3 | permission |
| 1 | native-dialog |

## Hotspot files

| Count | File |
|---:|---|
| 28 | `web/src/styles/globals.css` |
| 16 | `web/src/pages/payments/PaymentMethodPage.jsx` |
| 13 | `web/src/pages/stock/StockNorms.jsx` |
| 13 | `web/src/pages/crm/CrmDashboard.jsx` |
| 12 | `web/src/pages/Dashboard.jsx` |
| 11 | `web/src/pages/targets/RsoIncentivePayout.jsx` |
| 11 | `web/src/styles/vendors-pages.css` |
| 11 | `web/src/pages/vendors/VendorMyProducts.jsx` |
| 10 | `web/src/styles/payments-pages.css` |
| 10 | `web/src/components/shared/shared.css` |
| 9 | `web/src/pages/crm/CustomerReferences.jsx` |
| 8 | `web/src/pages/crm/Celebrations.jsx` |
| 8 | `web/src/pages/vendors/VendorOrderDetail.jsx` |
| 7 | `web/src/pages/targets/TargetDashboard.jsx` |
| 7 | `web/src/pages/sales/SalesCategory.jsx` |
| 7 | `web/src/pages/sales/VendorTurnDashboard.jsx` |
| 7 | `web/src/pages/org/RecentActivity.jsx` |
| 7 | `web/src/styles/crm-pages.css` |
| 6 | `web/src/pages/targets/SetRsoTargets.jsx` |
| 6 | `web/src/pages/dashboard/FounderCustomerInsights.jsx` |
| 6 | `web/src/styles/dashboard.css` |
| 6 | `web/src/styles/org-pages.css` |

---

# Findings by area

## Targets (showroom, RSO, Kitty schemes, incentives, scoring, payouts)

42 findings.

### [P1] Dashboard load failure shows the raw axios message and offers no Retry

- **Where:** `web/src/pages/targets/TargetDashboard.jsx:379`
- **Category:** missing-retry
- **Rule:** STATE PATTERNS — "Failed request must show a message + Retry — never an infinite spinner"; COPY — "no raw API errors/stack traces shown to users". `error` is `r.error.message` (useApiQuery.js:35), i.e. axios boilerplate.
- **Evidence:**

```
{!loading && error && <div className="tva-empty">{error}</div>}
```
- **Detail:** This is the only one of the seven target pages with no retry affordance at all; the user's only recovery is a full browser reload. The same raw-message-to-the-user problem (but with a Retry present) exists at SetShowroomTargets.jsx:226, SetRsoTargets.jsx:280, SetRsoIncentive.jsx:214, SetStaffIncentive.jsx:132, SetScoring.jsx:225 and RsoIncentivePayout.jsx:666, and is additionally toasted raw at SetShowroomTargets.jsx:84, SetRsoTargets.jsx:95, SetRsoIncentive.jsx:94, SetStaffIncentive.jsx:67, SetScoring.jsx:72. Every one of those files already imports getApiErrorMessage for its mutations.
- **Fix:** Render a blame-free message plus a retry: `<div className="tva-note" role="alert"><span>Could not load achievement for {prettyMonth(month)}.</span><AppButton variant="secondary" loading={dashQ.isFetching} onClick={dashQ.refetch}>Retry</AppButton></div>` — the same shape SetRsoIncentive.jsx:214 already uses. Pass the message through getApiErrorMessage at the api layer or drop it from the UI entirely.

### [P1] `?? 0` turns "no target set" into "0% achieved" in the Showrooms-on-track KPI

- **Where:** `web/src/pages/targets/TargetDashboard.jsx:343`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — "Any `?? 0` or `|| 0` applied to a per-branch or per-source METRIC before display is a BUG"; BRANCH ROSTER — "never shown as 0".
- **Evidence:**

```
const onTrack = stores.filter((s) => (s.heads?.sale?.achievement_pct ?? 0) >= 100).length;
```
- **Detail:** The backend explicitly refuses to fabricate this number — targets.service.js:1854 sets `achievement_pct: null,  // null, never 0% — there is no target to be 0% of` for roster showrooms with no scheme row. The UI coerces that null to 0 and then counts the branch in the denominator at line 401 (`{onTrack}<span className="tgx-kpi-of"> / {stores.length}</span>`), so "Showrooms on track 2 / 8" silently means "2 of 5 targeted showrooms, plus 3 that were never targeted". The bar at line 405 (`onTrack / stores.length`) inherits the same fabricated denominator.
- **Fix:** Count only showrooms that actually have a sale target and report the covered denominator: `const scored = stores.filter((s) => s.heads?.sale?.achievement_pct != null); const onTrack = scored.filter((s) => s.heads.sale.achievement_pct >= 100).length;` then render `{onTrack} / {scored.length}` with a sub-line naming the `stores.length - scored.length` showrooms awaiting a target.

### [P1] KPI achievement % divides total actual (including untargeted showrooms) by total target

- **Where:** `web/src/pages/targets/TargetDashboard.jsx:192`
- **Category:** zero-for-missing
- **Rule:** BRANCH ROSTER — "Never fabricate a metric"; MISSING IS NOT ZERO — absent per-branch data must not be silently folded into a displayed aggregate.
- **Evidence:**

```
const achievement = target > 0 ? round1((actual / target) * 100) : null;   // bar + colour
```
- **Detail:** `sumHead` (line 175, `rows.reduce((acc, r) => acc + Number(r.heads?.[slug]?.[field] || 0), 0)`) sums the actuals of roster showrooms the backend added with `target: 0` (targets.service.js:1850-1856), so their sales land in the numerator while contributing nothing to the denominator. With one untargeted high-revenue showroom the headline "Sale 118%" can be reported while every targeted showroom is behind. This accumulator is NOT coverage-gated, so the rubric's `|| 0`-on-an-accumulator exemption does not apply. The server-supplied coverage flags `state: 'not-set'` and `has_actuals` are never read anywhere in this file.
- **Fix:** Sum actual and target over the SAME covered set, and show coverage: build `const covered = stores.filter((s) => Number(s.heads?.[slug]?.target) > 0)`, compute `actual`/`target` from `covered`, and when `covered.length < stores.length` append a sub-line such as `{stores.length - covered.length} showrooms have no {label} target` instead of letting their revenue inflate the ratio.

### [P1] Big brand loader replaces the whole region on pagination and search

- **Where:** `web/src/pages/targets/SetRsoTargets.jsx:449`
- **Category:** page-loader-misuse
- **Rule:** STATE PATTERNS — "The big brand/page loader … is only for initial route/data readiness. Filters, pagination, tab switch, refresh and mutations must not hide the whole page." STATE_PATTERNS.md:44 — "After initial readiness, filters, pagination, tabs, refresh and mutations use the affected table/card/drawer … They must not replay page branding."
- **Evidence:**

```
{loadQ.error ? null : loading ? <BrandLoader label="Loading RSO targets…" className="tgx-loader" />
```
- **Detail:** `page` and `q: dq` are part of the query key (line 79), so every first visit to a page number and every debounced search makes the key un-cached → `isPending && isFetching` → `loading` true (useApiQuery.js:31) → the entire list swaps to the branded loader. The identical misuse on month change (a filter) is at TargetDashboard.jsx:378 and SetShowroomTargets.jsx:245.
- **Fix:** Swap the BrandLoader branch for the shared async region that keeps the list geometry: `<AsyncTableRegion loading={loading} error={loadQ.error} isEmpty={rows.length === 0} skeletonRows={PAGINATION_PAGE_SIZE} errorState={<ErrorState onRetry={loadQ.refetchAll} />}>` (or AppDataTable's `loading/error/onRetry/minRows`), so a page change shows a skeleton in the table only and the toolbar/pager stay usable.

### [P1] Big brand loader replays on a tab switch

- **Where:** `web/src/pages/targets/RsoIncentivePayout.jsx:665`
- **Category:** page-loader-misuse
- **Rule:** STATE PATTERNS — "tab switch … must not hide the whole page" (STATE_PATTERNS.md:44).
- **Evidence:**

```
{loading && <BrandLoader label="Computing payout…" className="tgx-loader" />}
```
- **Detail:** `tab` and `live` are in the query key (line 501), so pressing a class tab (line 656-662) or 'View live' (line 642) blanks the KPI strip, both analysis cards and the payout list behind the branded loader. Same defect on the two config pages whose tabs also key the query: SetStaffIncentive.jsx:170 (`loading || !cfg ? <BrandLoader label="Loading config…"`) and SetScoring.jsx:262 (`<BrandLoader label="Loading scoring config…"`).
- **Fix:** Keep the KPI strip and analysis cards mounted and render the loading state inside the payout SectionCard (AsyncContentRegion / AppDataTable `loading`), so switching RSO → Showroom Manager does not blank the page.

### [P1] Page-local hardcoded hex palette for incentive heads

- **Where:** `web/src/pages/targets/RsoIncentivePayout.jsx:46`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — "No hardcoded px/rem/hex … No page-local color constants (const colors = {...})"; the values must come from theme.css.
- **Evidence:**

```
const HEAD_DEFS_RSO = [
    { key: 'diamond',       label: 'Diamond',         tone: '#06b6d4' },
    { key: 'antique',       label: 'Antique / PJWS',  tone: '#8b5cf6' },
```
- **Detail:** Ten literal hexes across HEAD_DEFS_RSO (46-51) and HEAD_DEFS_STAFF (52-57), injected into inline styles at line 408 (`style={{ width: …, background: tone }}`) plus a twelfth literal at line 429 (`background: '#6366f1'`). theme.css defines a `[data-theme="dark"]` block (line 367), so these fills do not re-tone in dark mode.
- **Fix:** Replace each `tone` with a token string (`'var(--color-cyan-500)'`, `'var(--color-violet-500)'`, `'var(--color-amber-500)'`, `'var(--color-emerald-500)'`, `'var(--color-rose-500)'`) — `background: tone` at line 408 already accepts any CSS value — and drop the hardcoded `'#6366f1'` at line 429 for `var(--color-primary)`.

### [P1] Showrooms with zero incentive are dropped from "Incentive by showroom" instead of shown with no coverage

- **Where:** `web/src/pages/targets/RsoIncentivePayout.jsx:567`
- **Category:** missing-state
- **Rule:** BRANCH ROSTER — "a branch present in the roster but absent from data must render as a row with coverage:false — never dropped, never shown as 0".
- **Evidence:**

```
return Object.values(m).filter((s) => s.total > 0).sort((a, b) => b.total - a.total);
```
- **Detail:** `branchesQ` (line 487) already fetches the server roster, but `branchMap` (line 492) uses it only as an id→code lookup. A showroom whose staff earned nothing — or whose rows never reached the payout response — vanishes from the breakdown and from the `byShowroom.length` count in the card sub-line (line 748), so the owner cannot distinguish "earned ₹0" from "not computed". Line 559 (`if (r.branch_id == null) return;`) additionally discards branch-less rows with no "Unassigned" bucket, so the showroom split can silently sum to less than the grand total shown at line 720.
- **Fix:** Seed the map from the roster already loaded in this component and mark uncovered branches rather than filtering them out: `for (const b of (branchesQ.data || [])) m[b.code] ||= { code: b.code, total: 0, rsos: 0, paid: 0, heads: {}, coverage: false };` then drop the `.filter(s => s.total > 0)` and render a coverage row ("No incentive earned" / "Awaiting data") for `coverage: false` entries instead of a ₹0 bar.

### [P1] A missing grand total is rendered as ₹0 on the Total-incentive KPI

- **Where:** `web/src/pages/targets/RsoIncentivePayout.jsx:33`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — absent per-source data must render "No data"/"Awaiting data", and "Never fabricate a metric" (financial page).
- **Evidence:**

```
const rs = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
```
- **Detail:** `rs()` is applied to `data?.grandTotal` at line 682 for the month's headline payout, so a response missing that field shows a confident "₹0" with the sub-line "Live estimate". The same coercion hits `avg` at line 674 (`(data.grandTotal || 0) / paid.length`), and because `grand` at line 546 is `Number(data?.grandTotal) || 0`, both analysis cards (716, 733) silently disappear rather than saying why. `rs` is also a fork of `fullRs`, which this file already imports on line 22 and uses at line 194.
- **Fix:** Guard the display rather than the number: `value={data?.grandTotal == null ? 'Awaiting data' : fullRs(data.grandTotal)}` (and likewise for `avg`), keeping `|| 0` only inside arithmetic that is separately coverage-gated.

### [P1] Blank showroom sale makes every % tier resolve to "= ₹0"

- **Where:** `web/src/pages/targets/SetShowroomTargets.jsx:132`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — "`|| 0` applied to a per-branch … METRIC before display is a BUG"; the resolved value is a financial target shown to the user.
- **Evidence:**

```
if (tier.method === 'ratio_of_total_sale') return Math.round(Number(storeState[bid]?.sale || 0) * Number(tier.param) / 100);
```
- **Detail:** Line 325 prints `{t.method === 'ratio_of_total_sale' && res != null ? `= ${compactRs(res)}` : ''}`. With Diamond at 9% and the Sale box still empty, the resolved figure reads "= ₹0" as if the target were zero rupees, on the page that defines the month's targets. Identical class of bug at SetRsoTargets.jsx:465 (`const sal = Number(r.salary || 0)`) feeding line 511 (`<strong>{compactRs(sal * Number(r[h.slug]))}</strong>`), which shows "Sale: ₹0" for an RSO whose salary has not been entered yet.
- **Fix:** Return a distinct "unknown" when the base is absent: `const sale = storeState[bid]?.sale; if (sale === '' || sale == null) return undefined;` and render `= —` (or "needs sale target") for `undefined` at line 325, keeping `null` for "tier not filled in".

### [P1] "Mark inactive" stops tracking an RSO with no confirmation dialog

- **Where:** `web/src/pages/targets/SetRsoTargets.jsx:353`
- **Category:** missing-state
- **Rule:** FORMS — "Financial, destructive, permission and lifecycle actions need the app-owned accessible dialog."
- **Evidence:**

```
<AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn tva-linkbtn--danger" onClick={() => setActive(u, false)}>Mark inactive</AppButton>
```
- **Detail:** One mis-tap on a dense mobile row immediately POSTs `/targets/rso-status` (line 136) and the RSO disappears from the list — the action is only discoverable in reverse via the collapsed "Show N inactive" panel at line 376. The sibling writes on this card, `Add` (line 352 → saveRso) and `Restore` (line 388), are also unconfirmed lifecycle actions, and the page's own destructive "Clear all" (line 429) does use ConfirmDialog, so the pattern is available and inconsistently applied.
- **Fix:** Route it through the ConfirmDialog already imported in this file: hold `const [confirmInactive, setConfirmInactive] = useState(null)`, have the button call `setConfirmInactive(u)`, and render `<ConfirmDialog open={Boolean(confirmInactive)} title={`Stop tracking ${confirmInactive?.name}?`} message="They leave the RSO target list and their sales stop counting towards incentive for this month." tone="danger" busy={operation.busy} onConfirm={…} onCancel={…} />`.

### [P1] Hardcoded hex/rgba colour palette ignores the dark theme

- **Where:** `web/src/styles/targets-pages.css:632`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — "No hardcoded … hex … Must use CSS vars from web/src/styles/theme.css". theme.css:367 defines a `[data-theme="dark"]` palette these literals cannot follow.
- **Evidence:**

```
.tgx .tva-pill--good { background: rgba(16, 185, 129, 0.13); color: #047857; }
.tgx .tva-pill--mid  { background: rgba(245, 158, 11, 0.14); color: #b45309; }
.tgx .tva-pill--bad  { background: rgba(244, 63, 94, 0.12);  color: #be123c; }
```
- **Detail:** Full list in this file: 63-64 (status chips `#b45309`, `#047857`), 108/111-113/127-128 (danger buttons `#e11d48`, `#be123c`), 220-221 (leaderboard captions), 275 + 326 (`#6b7280`, `#a6adbd` icon greys), 439 + 453 (`rgba(18,28,60,.06/.12)` bar tracks — invisible on a dark surface), 450-452 (three achievement-bar gradients), 632-635 (pills), 655-657 (tier badges), 719/723/728-729 (period + gate text `#5b647a`, `#b45309`, `#047857`), 1070/1074-1075/1080-1081 (note + alert cards), 1138-1139 (`rgba(255,255,255,0.45)`/`0.75)` zebra — white-on-white in dark mode). In dark theme the achievement pills and gate reasons become dark ink on a translucent fill over a dark surface.
- **Fix:** Map each literal onto the existing semantic tokens — `--color-success`/`--color-success-soft`, `--color-warning`/`--color-warning-soft`, `--color-danger`/`--color-danger-soft`, `--color-text-muted`, `--color-surface-inset` — all of which are re-declared in the dark block (theme.css:404-409), and delete the `rgba(255,255,255,…)` washes in favour of `--color-row-alt`.

### [P2] Showroom column-header grid does not match the row grid it labels

- **Where:** `web/src/styles/targets-pages.css:582`
- **Category:** desktop-density
- **Rule:** LAYOUT — column labels must sit over their data; "cramped/overlapping rows" / desktop density. The rso variant proves the intent by sharing one rule for head and header (lines 591-600).
- **Evidence:**

```
.tgx .tva-perf-columns--store {
    grid-template-columns:
        calc(var(--space-16) + var(--space-2))
        minmax(var(--space-24), 1fr)
        auto
        calc(var(--space-24) + var(--space-4))
        var(--space-5);
}
```
- **Detail:** Above 1100px the Showrooms tab's header row uses these token tracks while the data rows fall back to targets.css:45 `grid-template-columns: 4.5rem minmax(8rem, 1fr) auto 7rem 1.25rem` — column 2's min differs (6rem vs 8rem) and, worse, the shared `auto` track is sized by "Achievement" in the header but by the pill + "₹1.2L / ₹2L" string in the row, so the Achievement/Progress labels never line up with their columns. Below 1100px the two are paired correctly (lines 1165-1172), so the defect is desktop-only and was clearly an oversight.
- **Fix:** Add `.tgx .tva-perf-head--store` to this selector exactly as the rso pair does, so header and rows resolve identical tracks: `.tgx .tva-perf-head--store, .tgx .tva-perf-columns--store { grid-template-columns: … }`.

### [P2] Mobile hides the showroom and target summary instead of restacking them

- **Where:** `web/src/styles/targets-pages.css:1238`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — "Mobile (<768): vertical flow … tables become MobileDataCard"; data must be restacked, not dropped.
- **Evidence:**

```
.tgx .tva-rso-branch,
    .tgx .tva-rso-sum { display: none; }
```
- **Detail:** At ≤760px the collapsed rows on SetRsoTargets and SetShowroomTargets show only the emp/branch code and the name: the branch pill and `.tva-rso-sum` — which carry "Sale ₹12L · 3 cat targets" (SetShowroomTargets.jsx:291) and "4 targets · ₹45,000 sal" (SetRsoTargets.jsx:478) — are hidden with no replacement, so a phone user must expand every row to see which showrooms even have targets. targets.css:416 does the same at ≤640px. Worse on the dashboard: line 1234 `.tgx .tva-perf-metric__val { display: none; }` hides the only element a target-less row renders (TargetDashboard.jsx:142-145 puts "· no sale target" inside that span), so on a phone a showroom with no target shows a completely empty metric cell.
- **Fix:** Give `.tva-rso-head`/`.tva-store-head` the same `grid-template-areas` restack the rso perf head already gets at lines 1200-1222 (`"emp name chev" / "emp sum chev"`) so the branch pill and the summary line move under the name instead of disappearing.

### [P2] Abbreviated rupee amounts carry no full-value tooltip on the payout breakdown

- **Where:** `web/src/pages/targets/RsoIncentivePayout.jsx:104`
- **Category:** missing-tooltip
- **Rule:** NUMBERS & UNITS — "Large amounts abbreviated in the cell, FULL value in title/tooltip." numberFormat.js:19 documents the contract: "Hover the value (title=\"₹XX,XX,XXX\") to see the exact rupee figure."
- **Evidence:**

```
target {compactRs(h.target)} · achieved {compactRs(h.actual)}
```
- **Detail:** Rounded-to-2dp lakh/crore figures with no exact value anywhere: lines 104, 106 (`net {compactRs(h.net_value)} ← paid on this`), 109, 132-133 (per-period target/achieved/net), 145 (the reconcile warning comparing two nets that a user must verify before finalizing). This is the page where the numbers become money. The established convention is visible at CustomerPurchases.jsx:48 and PaymentMethodPage.jsx:385 (`title={fullRs(x)}`), and this same file honours it for scoring at line 220. The dashboard has the same gap at TargetDashboard.jsx:87, 89, 90, 144, 150, 152, 213, 214, 237, as do SetRsoTargets.jsx:310, 349, 387, 478, 511, 514 and SetShowroomTargets.jsx:291, 325.
- **Fix:** Wrap each compact figure the way the rest of the app does — `<span title={fullRs(h.target)}>{compactRs(h.target)}</span>` (`fullRs` is already imported on line 22) — or add one `title` to `.tva-mini__sub` listing the exact target/actual/net.

### [P2] SectionCard aria-label receives a JSX node, producing "[object Object]"

- **Where:** `web/src/pages/targets/RsoIncentivePayout.jsx:719`
- **Category:** a11y
- **Rule:** A11Y — "Proper roles/ARIA"; SectionCard.jsx:28 renders `<section … aria-label={title}>`, so a non-string title stringifies to "[object Object]".
- **Evidence:**

```
title={<span className="tgx-sc-ttl"><IconGem size={15} /> Incentive by head</span>}
```
- **Detail:** Both analysis landmarks on the payout page are affected: line 719 ("Incentive by head") and line 747 ("Incentive by showroom"). A screen-reader user navigating by region hears "[object Object]" twice on the page that reports payouts. Every other SectionCard in the area passes a plain string (e.g. line 781, TargetDashboard.jsx:436).
- **Fix:** Add an explicit string name for the landmark — give SectionCard an optional `ariaLabel` prop and pass `ariaLabel="Incentive by head"` — or keep `title` a string and move the icon into a new `titleIcon` slot.

### [P2] Cancel discards unsaved target/config edits with no discard confirmation

- **Where:** `web/src/pages/targets/SetRsoTargets.jsx:190`
- **Category:** discard-confirm
- **Rule:** FORMS — "Unsaved-changes close => discard confirmation."
- **Evidence:**

```
const cancelEdit = () => { if (operation.busy) return; setEditing(false); if (grid) setRows(seedRows(grid)); };
```
- **Detail:** One click on the ghost "Cancel" button (line 431) wipes a whole page of hand-entered salaries and multiples with no prompt and no undo. The same unguarded cancel exists at SetShowroomTargets.jsx:111, SetRsoIncentive.jsx:129, SetStaffIncentive.jsx:82 and SetScoring.jsx:92 — and on those config pages it also discards an entire imported CSV of special tags or a re-weighted scorecard.
- **Fix:** Track dirtiness (compare the edit buffer with the last seeded response, or set a `dirty` flag in `setCell`) and when dirty route Cancel through the imported ConfirmDialog: `title="Discard unsaved targets?" message="Your changes to this page's RSO targets will be lost." confirmLabel="Discard" tone="danger"`.

### [P2] "Clear all" wipes every special-tag incentive row with no confirmation

- **Where:** `web/src/pages/targets/SetRsoIncentive.jsx:410`
- **Category:** missing-state
- **Rule:** FORMS — "Financial, destructive … actions need the app-owned accessible dialog"; FORBIDDEN to run a destructive action with no dialog.
- **Evidence:**

```
{cfg.specialTags.length > 0 && <AppButton disabled={operation.busy} variant="ghost" size="sm" className="tgx-btn-danger" onClick={() => upd((n) => { n.specialTags = []; })}>Clear all</AppButton>}
```
- **Detail:** The button sits immediately beside "+ row" and "Upload CSV" in the same ghost-button cluster, and it destroys an entire uploaded rate sheet (the page explains at line 441 that these tags earn their own rate instead of the slab, so the rows are money). It is styled `tgx-btn-danger` yet is the only destructive control in the area with no dialog.
- **Fix:** Gate it behind ConfirmDialog (as the two target editors already do): `title="Clear all special tag incentives?" message={`This removes all ${cfg.specialTags.length} special tag rates. Save afterwards to make it permanent.`} confirmLabel="Clear all" tone="danger"`.

### [P2] Scoring form saves with Σ weightage ≠ 100 and no field-level validation

- **Where:** `web/src/pages/targets/SetScoring.jsx:232`
- **Category:** requirement-gap
- **Rule:** FORMS — "Validation under the field + focus moves to first invalid field"; the page's own rule at line 353 states "Active weightages must total 100".
- **Evidence:**

```
<span className={`tva-status ${activeWeight === 100 ? 'tva-status--locked' : 'tva-status--draft'}`}>Σ weightage {activeWeight} / 100</span>
```
- **Detail:** The only signal that the scorecard is invalid is an amber chip in the toolbar, far from the Weightage inputs at line 196; nothing stops `targetsApi.saveScoring` from persisting a scorecard summing to 85 or 115, which silently rescales every RSO/SM/FM payout through Total Score % → payout %. None of the numeric fields on this page or on SetRsoIncentive (slab `threshold_pct`/`rate`, gate `threshold_pct`, `slabs_down`) use AppInput's `error` slot, so no validation is ever shown under a field in this area.
- **Fix:** In `onSave` (line 127) block the write when `activeWeight !== 100`: set an error message, focus the first weightage input via a ref, and render the message under that field (AppInput supports `error`) instead of relying on a toolbar chip.

### [P2] Config checkboxes stay live during a save/lock operation

- **Where:** `web/src/pages/targets/SetScoring.jsx:207`
- **Category:** duplicate-submit
- **Rule:** FORMS — "Duplicate submit must be blocked (loading+disabled)"; every other control on this page is `disabled={(ro) || operation.busy}`.
- **Evidence:**

```
<input type="checkbox" checked={!!p.is_active} disabled={ro}
                                                onChange={(e) => setP(i, { is_active: e.target.checked })} aria-label="Active" />
```
- **Detail:** While a save or lock is in flight the parameter-Active checkbox (line 207) and the showroom on/off checkbox (line 273) remain clickable, so `cfg` can mutate after the payload was read at line 132 — the user then sees a "Scoring saved" toast for state that was not sent, and the next seed silently reverts their click. Compare line 190/196/200 on the same rows, which all add `|| operation.busy`. These two are also the only real action controls in the area rendered as raw `<input type="checkbox">` rather than a shared control (they are config fields, not row selection, so the rubric's row-selection exemption does not cover them).
- **Fix:** Match the neighbouring controls: `disabled={ro || operation.busy}` on both checkboxes.

### [P2] Icon-only ✕ remove buttons have no accessible name

- **Where:** `web/src/pages/targets/SetRsoIncentive.jsx:342`
- **Category:** a11y
- **Rule:** A11Y — "Icon-only controls need an accessible name."
- **Evidence:**

```
<td>{!ro && <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn tva-linkbtn--danger" onClick={() => rmBonus(i)}>✕</AppButton>}</td>
```
- **Detail:** Three destructive controls announce only the glyph "✕": tag bonuses (342), gates (382) and special tags (434). Where an aria-label IS present in the area it is the non-specific "Remove" repeated once per row (SetRsoIncentive.jsx:307, SetShowroomTargets.jsx:328, SetStaffIncentive.jsx:193, SetScoring.jsx:210/340), and SetScoring.jsx:208 repeats `aria-label="Active"` on every row's checkbox, so a screen-reader user cannot tell which row a control belongs to.
- **Fix:** Add a row-specific name, e.g. `aria-label={`Remove tag bonus ${i + 1}`}` (gates: `Remove gate ${i + 1}`; special tags: `Remove special tag ${t.tag_id || i + 1}`) — the slab remover on line 307 of this same file already does `aria-label="Remove"`.

### [P2] Tabs are not wired to their panels (no tabpanel, no aria-controls)

- **Where:** `web/src/pages/targets/SetStaffIncentive.jsx:152`
- **Category:** a11y
- **Rule:** A11Y — "Proper roles/ARIA": a `role="tablist"` with `role="tab"` children requires an `aria-controls` target carrying `role="tabpanel"`, and the list needs an accessible name.
- **Evidence:**

```
<div className="tva-tabs" role="tablist"
                 style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', margin: 'var(--space-2) 0 var(--space-3)' }}>
```
- **Detail:** Screen readers announce "tab, 1 of 3" with no group name and no linked panel, and the `aria-selected` button is the only state cue. Identical at SetScoring.jsx:246-255, RsoIncentivePayout.jsx:654-663 and TargetDashboard.jsx:463-474 (which does at least set `aria-label="Performance view"` but still has no tabpanel).
- **Fix:** Either complete the pattern — add `aria-label="Staff class"` to the tablist, `id`/`aria-controls` pairs, and `role="tabpanel" aria-labelledby` on the SectionCard body — or drop the tab roles and expose the group as a radiogroup/segmented control, which is what the buttons actually behave like.

### [P2] Top performers and "Needs attention" show the same RSO when 6-9 RSOs have sales

- **Where:** `web/src/pages/targets/TargetDashboard.jsx:294`
- **Category:** other
- **Rule:** "Never fabricate a metric" / correctness: a leaderboard must not classify the same record as both best and worst.
- **Evidence:**

```
const bottomRsos = rankedRsos.length > 5 ? rankedRsos.slice(-5).reverse() : [];
```
- **Detail:** With 7 RSOs, `topRsos` (line 293) is indices 0-4 and `bottomRsos` is indices 2-6 reversed, so three people appear in both columns of the "RSO Leaderboard" card (rendered at lines 422 and 427) — flagged simultaneously as a top performer and as needing attention. The overlap exists for any `rankedRsos.length` between 6 and 9.
- **Fix:** Take the bottom slice from what is left after the top slice: `const bottomRsos = rankedRsos.length > 10 ? rankedRsos.slice(-5).reverse() : rankedRsos.length > 5 ? rankedRsos.slice(5).reverse() : [];`

### [P2] Dashboard never surfaces a failed background refresh despite a 60s poll

- **Where:** `web/src/pages/targets/TargetDashboard.jsx:260`
- **Category:** missing-state
- **Rule:** STATE PATTERNS — "Background refresh must NOT replace loaded data with a skeleton; keep data + show refreshing hint"; STATE_PATTERNS.md:53 — "A background failure stays visible as a local stale-data warning where supported." `useApiQuery` exposes `backgroundError` precisely for this.
- **Evidence:**

```
const dashQ = useApiQuery(['targets', 'dashboard', { month }], () => targetsApi.dashboard(month), { refetchInterval: 60_000 });
```
- **Detail:** The page auto-polls every minute; once the poll starts failing the KPI strip and every row keep showing indefinitely-old achievement numbers with no indication they are stale, on the screen used to judge showroom performance. `backgroundError` is destructured nowhere in this file. Same omission on SetShowroomTargets (useApiQueries also returns `backgroundError`), SetRsoIncentive, SetStaffIncentive and SetScoring; SetRsoTargets.jsx:277 and RsoIncentivePayout.jsx:667 do it correctly.
- **Fix:** Render the same stale-data note the payout page uses: `{dashQ.backgroundError && <div className="tva-note" role="alert">Achievement refresh failed. Figures below are from the last successful load.<AppButton variant="secondary" loading={dashQ.isFetching} onClick={dashQ.refetch}>Retry</AppButton></div>}`.

### [P2] Correction-queue tables have no loading/empty/error state inside their own container

- **Where:** `web/src/pages/targets/SetRsoTargets.jsx:298`
- **Category:** missing-state
- **Rule:** STATE PATTERNS — "Every data-fetching region handles loading / empty / error / loaded IN THE SAME CONTAINER."
- **Evidence:**

```
{missing.total > 0 && (
                <div className="tva-card tva-alert">
```
- **Detail:** Three separately-fetched regions — missing emp codes (298), untargeted/inactive (329) and their nested inactive table (381) — are gated purely on `total > 0`. While `missingQ`/`untargetedQ`/`inactiveQ` load, the cards are absent (content then pops in and shifts the page); when they fail, the card stays absent and the failure is reported by a note at the very top of the page (lines 277-279), far from where the data belongs. All three also use raw `<table>` markup with no MobileDataCard path, so on a phone a 6-column row (name, emp code, showroom, sale, kitty, actions) only survives via horizontal scroll.
- **Fix:** Wrap each queue in `AsyncContentRegion` (or AppDataTable with `loading/error/onRetry/emptyTitle`) keyed on its own query, so the card renders skeleton → rows → "No RSOs missing emp codes" → error+Retry in place, instead of existing only when `total > 0`.

### [P2] Bulk Excel/CSV import bypasses the shared BulkUploadDialog

- **Where:** `web/src/pages/targets/SetRsoTargets.jsx:425`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS — canonical `ui/BulkUploadDialog` exists for this; "Extend shared components with a prop; never fork."
- **Evidence:**

```
<input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={onImportFile} />
```
- **Detail:** Three one-off hidden file inputs re-implement bulk import: SetRsoTargets.jsx:425, SetShowroomTargets.jsx:255 and SetRsoIncentive.jsx:407. The consequence is visible in the result handling — a toast is the only report ("Imported 12 row(s)" at line 234, "12 special tag(s) loaded" at SetRsoIncentive.jsx:171), so rejected rows, partial imports and validation detail are lost the moment the toast dismisses, on an action that rewrites a whole month of targets.
- **Fix:** Replace the hidden input + `fileRef.current?.click()` with `<BulkUploadDialog>`, which owns file choice, progress, per-row result reporting and error recovery.

### [P2] Scoring groups stay single-column until 1440px, leaving desktop dead space

- **Where:** `web/src/pages/targets/RsoIncentivePayout.jsx:335`
- **Category:** desktop-density
- **Rule:** LAYOUT — "Desktop: dense. Do NOT leave large right-side empty space where another column/card fits." Test widths include 1024, 1280.
- **Evidence:**

```
<ResponsiveGrid mobile={1} tablet={1} desktop={1} className="tgx-score-groups">
```
- **Detail:** "Rate-Based Metrics" and "Count-Based Metrics" (lines 336-337) are two narrow 4-column tables forced into one column; the CSS only relaxes to two columns at `min-width: 90rem` (targets-pages.css:994). At 1024-1439px — the common showroom desktop — the expanded payout row shows one half-width table column with the right half of the card empty, and the reader has to scroll vertically past 10+ parameters instead of comparing the two groups side by side.
- **Fix:** Let the shared grid do it — `<ResponsiveGrid mobile={1} tablet={1} desktop={2} className="tgx-score-groups">` — and delete the `@media (min-width: 90rem)` override in targets-pages.css:994-1002 that currently patches only ≥1440px.

### [P2] Hardcoded rem literals in JSX inline styles

- **Where:** `web/src/pages/targets/SetShowroomTargets.jsx:324`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — "No hardcoded px/rem/hex/shadow/radius/font-size in JSX inline styles … A raw value in a page CSS file or inline style is a violation."
- **Evidence:**

```
<span className="tva-resolved" style={{ minWidth: '4.5rem' }}>
```
- **Detail:** Five raw rem values sit in inline styles across the editors: SetShowroomTargets.jsx:324 (`minWidth: '4.5rem'`), SetRsoIncentive.jsx:296 (`minWidth: '1.6rem'`), SetStaffIncentive.jsx:182 (`minWidth: '1.6rem'`), SetScoring.jsx:189 (`gap: '.3rem'`) and SetScoring.jsx:304 (`minWidth: '3.2rem'`). SetScoring.jsx:274 and 299 additionally hardcode `fontWeight: 400` where `--font-weight-*` tokens exist. Note the same files use tokens correctly elsewhere (e.g. SetShowroomTargets.jsx:300 `paddingTop: 'var(--space-4)'`), so these are slips, not a convention.
- **Fix:** Move the width into the page CSS class the element already has (`.tgx .tva-resolved`) using space tokens — e.g. `min-width: var(--space-20)` for 5rem / `calc(var(--space-16) + var(--space-2))` for 4.5rem — and drop the inline style.

### [P2] Page CSS restyles the shared AppButton through a bare element selector

- **Where:** `web/src/styles/targets.css:32`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS — "Extend shared components with a prop; never fork"; TOKENS — no raw `2px` / `-1px`.
- **Evidence:**

```
.tva-tabs button {
    background: none; border: none; font: inherit; cursor: pointer;
    padding: var(--space-2) var(--space-4);
    font-size: var(--fs-body); font-weight: var(--font-weight-control);
    color: var(--color-neutral-500);
    border-bottom: 2px solid transparent; margin-bottom: -1px;
}
```
- **Detail:** `.tva-tabs button` (specificity 0,1,1) outranks `.app-button--sm` (0,1,0), so passing `size="sm"` to the class tabs on SetStaffIncentive.jsx:155, SetScoring.jsx:249 and RsoIncentivePayout.jsx:657 silently has no effect on padding or font-size, and the shared control gains a raw 2px border plus a -1px negative margin. Lines 39-40 (`.tva-tabs button:hover`, `.tva-tabs button.is-active`) are dead — no page sets `is-active`, they use `variant="primary"` — so the rule only does damage.
- **Fix:** Delete the `.tva-tabs button*` block (lines 32-40) and let AppButton's `variant`/`size` own the geometry; if a selected-tab underline is wanted, add it as a token-based rule on `.tva-tabs .app-button[aria-selected="true"]` using `--app-border-width`.

### [P2] Page CSS re-declares the shared input's box, focus ring and width

- **Where:** `web/src/styles/targets.css:229`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS — no page-local fork of a shared control; TOKENS — no raw `7rem`, `1px`, `2px`, `4.5rem`, `36px`.
- **Evidence:**

```
.tva-input {
    width: 7rem;
    padding: var(--space-1) var(--space-2);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: var(--fs-table);
    ...
}
.tva-input:focus { outline: 2px solid var(--color-focus-ring); border-color: var(--color-accent); }
```
- **Detail:** Two layers of fork: targets.css:229-247 declares the whole control (fixed `width: 7rem`, own 1px border, own `2px` focus outline, `--input--sm { width: 4.5rem }`), then targets-pages.css:132-169 re-declares it again including `height: 36px`, which fights `.app-input--inline { min-height: var(--control-height-md) }` (= 2.75rem = the 44px touch target) — the token only wins because min-height clamps height. targets.css:243-247 and 311 also still style `select.tva-input`, a native control these pages no longer render (all dropdowns are AppDropdown), so the fork carries dead code too.
- **Fix:** Drop the geometry/appearance from `.tva-input`/`.tva-input--sm` and keep only layout hooks (flex sizing inside `.tva-tier-row`), letting `.app-input--inline` own border, radius, background, height and focus ring; add a `size` prop to AppInput if a compact variant is genuinely needed.

### [P2] Ad-hoc pixel breakpoints instead of the responsive-system scale

- **Where:** `web/src/styles/targets-pages.css:1190`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — test widths 360/390/430/768/1024/1280/1440 with mobile <768; responsive-system.css:10-19 defines `--bp-compact-max: 47.9375rem`, `--bp-mobile-max: 767px`, `--bp-tablet-min: 768px`, `--bp-tablet-max: 1024px`.
- **Evidence:**

```
@media (max-width: 760px) {
```
- **Detail:** Six different breakpoints govern these two files: 374px (targets-pages.css:261, 308, 377), 640px (targets.css:80, 149, 413), 760px (1190), 1100px (1164), 47.9375rem (954) and 90rem (994). Concrete consequences: at 761-767px the perf rows are still in desktop layout while the scoring block inside them has already switched to its compact layout (954); and at 375-767px — i.e. iPhone 390 and 430, two of the mandated test widths — the leaderboard rows (261), showroom bars (308) and breakdown rows (377) keep their desktop multi-column grids because the only mobile rule for them stops at 374px.
- **Fix:** Normalise every query in the area to the system scale — `max-width: 47.9375rem` for compact and `max-width: 63.9375rem` for medium — and fold the 374px and 640px rules into it, so one breakpoint governs the whole group.

### [P2] Raw px values throughout the page stylesheet

- **Where:** `web/src/styles/targets-pages.css:133`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — "No hardcoded px/rem/hex/shadow/radius/font-size … in CSS. Must use CSS vars from web/src/styles/theme.css + responsive-system.css."
- **Evidence:**

```
.tgx .tva-input {
    height: 36px;
    padding: 0 10px;
```
- **Detail:** Representative set: 21 (`gap: clamp(12px, 1.6vw, 18px)`), 33 (`padding: 48px 0`), 41-42, 53-54, 133-134, 169 (`padding-right: 26px`), 175 (`clamp(150px, 22vw, 230px)`), 188, 194-195, 203-204, 211, 218, 225-229 (`border-radius: 9px`), 283 + 290 + 294 (showroom head tracks/padding/radius), 303-306, 322-324, 329-332, 343-344 (`height: 8px; border-radius: 5px`), 349, 368 (`margin-top: -3px`), 373-375, 387-390, 396-399, 422, 437-438, 466-469 (`min-width: 40px; padding: 3px 8px; border-radius: 7px`), 509-510, 559-560, 625, 639-640, 680-681 (`border-radius: 12px; padding: 11px 12px`), 698, 703-708, 722, 727, 1009-1010, 1016, 1045, 1059, 1063, 1085, 1104, 1121-1122, 1236-1237 (`3.4rem`, `1.25rem`). targets.css adds its own: 15, 37, 45, 57, 61, 85, 143-147, 208, 230-247, 352, 367, 388, 397, 414-415. Line 427 also hardcodes a relative font-size (`font-size: 0.55em`).
- **Fix:** Replace with the existing scale: heights → `--control-height-md/-sm`, paddings/gaps → `--space-*`, radii → `--radius-sm/md/lg/pill`, and let `--card-pad*` own card padding. `height: 36px` specifically should become `min-height: var(--control-height-md)` so it stops contradicting the shared control.

### [P2] Special-tag CSV export hand-concatenates rows instead of using the escaping helper

- **Where:** `web/src/pages/targets/SetRsoIncentive.jsx:158`
- **Category:** other
- **Rule:** NUMBERS & UNITS — "Never manual string concat" for exported/displayed money; SHARED COMPONENTS — utils/csv.js `toCsv` exists and RFC-4180-escapes commas/quotes/newlines (csv.js:29-40).
- **Evidence:**

```
const csv = 'Main Category,Tag ID,Rate,Type\n'
            + (cfg.specialTags || []).map((t) => `${t.main_category || ''},${t.tag_id},${t.rate},${t.rate_type === 'flat' ? '₹' : '%'}`).join('\n') + '\n';
```
- **Detail:** Any tag_id or category containing a comma or quote silently shifts every following column, and the round-trip is lossy: this "Download current" file is the one an admin edits and re-uploads through `incentiveSpecialImport` (line 169) to set per-tag incentive rates, so a corrupted row becomes a wrong payout rate.
- **Fix:** `downloadCsv(`special-tags-${month}.csv`, toCsv(cfg.specialTags, [{ key: 'main_category', label: 'Main Category' }, { key: 'tag_id', label: 'Tag ID' }, { key: 'rate', label: 'Rate' }, { key: 'rate_type', label: 'Type', format: (v) => (v === 'flat' ? '₹' : '%') }]))` — both helpers are already used by TargetDashboard.jsx:360 and RsoIncentivePayout.jsx:622.

### [P2] Hinglish warning copy on the finalize result toast

- **Where:** `web/src/pages/targets/RsoIncentivePayout.jsx:520`
- **Category:** copy
- **Rule:** COPY — blame-free, consistent product voice; every other user-facing string in the area is English.
- **Evidence:**

```
toast(`Dhyan dein: pichhle finalize se total badla — ${rs(r.previousGrandTotal)} → ${rs(r.grandTotal)}`, { icon: '⚠️', duration: 7000 });
```
- **Detail:** This is the warning that tells an admin the month's payout total moved between finalizes — the single most consequential message on the page — and it is the only transliterated-Hindi string shown to users in the area (the rest of the Hinglish in this group is in code comments, e.g. SetRsoIncentive.jsx:52-63, which is fine). Mixed language here also means it will not localise or read consistently beside the English confirmation dialog at line 629.
- **Fix:** `toast(`Heads up: the total changed since the last finalize — ${rs(r.previousGrandTotal)} → ${rs(r.grandTotal)}.`, { icon: '⚠️', duration: 7000 });`

### [P2] `|| 0` renders a missing per-showroom sale target as "/ ₹0"

- **Where:** `web/src/pages/targets/TargetDashboard.jsx:150`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — "`|| 0` applied to a per-branch … METRIC before display is a BUG."
- **Evidence:**

```
<span className="tgx-ach">{compactRs(sale?.actual || 0)}</span>
                                {' '}
                                <span className="tgx-tgt">/ {compactRs(sale?.target || 0)}</span>
```
- **Detail:** Reached whenever `achievement_pct` is non-null but a sibling field is absent, so the row reads "₹0 / ₹0" or "₹12L / ₹0" — a rounding artefact of the coercion rather than the branch's real state. Same pattern at line 237 (`compactRs(s?.actual || 0)` in the leaderboard row) and line 101 (`Number(head.actual || 0) >= t.target` deciding whether a tier badge shows as met).
- **Fix:** Render the token only when present: `{sale?.target == null ? <span className="tgx-tgt">/ no target</span> : <span className="tgx-tgt">/ {compactRs(sale.target)}</span>}`, same treatment for `actual`.

### [P2] `?? 0` shows an unset kitty negative-deduction as 0%

- **Where:** `web/src/pages/targets/SetRsoIncentive.jsx:259`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — absent per-source configuration must read as "Not set", not 0; this value multiplies a negative kitty balance into a deduction from an RSO's incentive.
- **Evidence:**

```
<AppInput layout="inline" type="number" step="any" min={0} className="tva-input" value={cfg.settings.kitty_negative_deduct_pct ?? 0} disabled={(ro) || operation.busy}
```
- **Detail:** An admin opening a month whose config never specified the deduction sees a definite "0", which reads as "negatives are not deducted" — a substantive payout rule — rather than "nobody has set this yet". The field is described at line 269 as "this % of the negative amount is deducted from their incentive". `kitty_periods_count ?? 1` on line 264 is fine by contrast, because seedCfg (line 104-107) genuinely normalises 1 as the documented default.
- **Fix:** `value={cfg.settings.kitty_negative_deduct_pct ?? ''}` with `placeholder="Not set"`, and keep the numeric default (if any) explicit on save rather than in the display layer.

### [P2] Section-2 scoring target is rendered as a bare number with no unit

- **Where:** `web/src/pages/targets/SetScoring.jsx:299`
- **Category:** missing-unit
- **Rule:** NUMBERS & UNITS — "Weight/qty must always carry its unit and the CORRECT unit for context … A bare number for a weight is a violation" (same principle for count/multiple targets).
- **Evidence:**

```
{p.label} <span className="tva-resolved" style={{ fontWeight: 400 }}>(target {p.target_value}{Number(p.section) === 1 ? '%' : ''})</span>
```
- **Detail:** In the Manual achievements block a Section-2 target prints as "(target 3)" with no indication whether it is a count, a multiple of total RSOs, or a ratio — even though `targetSuffix` in the same file resolves exactly that and the Section-2 table uses it at line 192. The manual inputs beneath it (line 305) are also unitless, with only `placeholder="—"`.
- **Fix:** Reuse the helper already defined for this purpose at line 30: `(target {p.target_value}{targetSuffix(p)})` — it yields `%` for section 1 and `× RSO` for `per_rso_multiple`.

### [P3] Internal branch id leaks into the showroom label

- **Where:** `web/src/pages/targets/RsoIncentivePayout.jsx:560`
- **Category:** copy
- **Rule:** COPY — no raw internal identifiers shown to users; "Never fabricate a metric. If a source is unavailable, show \"Awaiting data\"/\"No data\"."
- **Evidence:**

```
const code = branchMap[r.branch_id] || r.branch_code || `#${r.branch_id}`;
```
- **Detail:** If the roster read fails (its error is never surfaced — `branchesQ.error` is unused in this file) or a payout row references a branch missing from the roster, the "Incentive by showroom" card labels a real money row "#7". That id is also used as the React key and the expand key (lines 757-758).
- **Fix:** Fall back to a human label and flag the gap: `` `Unknown showroom` `` (or keep the row out of the aggregate and report it as "1 showroom could not be identified"), and rely on the existing `branchReady` gate at line 752 rather than a synthetic code.

### [P3] ConfirmDialog's dedicated error slot is unused; the recovery message is nested in the body copy

- **Where:** `web/src/pages/targets/RsoIncentivePayout.jsx:629`
- **Category:** forked-control
- **Rule:** FORMS — "API error => toast AND a persistent in-form recovery message" in the component's own error region; ConfirmDialog.jsx:12 accepts `error` and renders it as `<p className="form-operation-error" role="alert">` (line 43).
- **Evidence:**

```
message={<><p>Save {confirmFinalize?.label} incentive for {prettyMonth(confirmFinalize?.month || month)}. This freezes the month's payout; re-finalizing can update it later.</p>{operation.error && <p role="alert">{operation.error}</p>}</>}
```
- **Detail:** Because the failure text is injected into `message`, it lands inside the element referenced by `aria-describedby` (ConfirmDialog.jsx:37), so the dialog's description silently changes after a failed finalize instead of announcing a distinct alert, and it misses the shared `form-operation-error` styling used everywhere else.
- **Fix:** Pass it through the prop: `error={operation.error}` and keep `message` to the plain explanatory text.

### [P3] Percentages in the incentive breakdown are not shown to one decimal

- **Where:** `web/src/pages/targets/RsoIncentivePayout.jsx:411`
- **Category:** other
- **Rule:** NUMBERS & UNITS — "Percentages one decimal."
- **Evidence:**

```
<span className="tgx-bd-pct">{pct}%</span>
```
- **Detail:** `pct` is computed as `Math.round((value / total) * 1000) / 10` (line 403), so a whole-number share prints "23%" while its neighbour prints "23.4%" — inconsistent column formatting in the same list. Same at line 432 (`ShowroomBar`). The dashboard has the mirror problem of printing server percentages unrounded: TargetDashboard.jsx:85, 148 and 238 render `{pct}%` / `{head.actual_ratio}%` straight from the API while locally-computed values go through `round1` (line 192).
- **Fix:** Use the shared formatter the rest of the app uses: `{formatPct(pct)}` from utils/numberFormat.js (which also renders `<0.1%` instead of a misleading `0%`), or at minimum `pct.toFixed(1)`.

### [P3] Stray separator when a showroom has no sale target and no sales

- **Where:** `web/src/pages/targets/TargetDashboard.jsx:144`
- **Category:** copy
- **Rule:** COPY — empty states must read cleanly; no orphaned punctuation.
- **Evidence:**

```
{Number(sale?.actual) ? `${compactRs(sale.actual)} sold` : ''} · no sale target
```
- **Detail:** For a roster showroom with neither a target nor sales (the exact rows the backend adds at targets.service.js:1846-1860) the metric cell renders "· no sale target" with a leading middle dot and no left-hand value.
- **Fix:** Move the separator inside the conditional: `{Number(sale?.actual) ? `${compactRs(sale.actual)} sold · ` : ''}no sale target`.

### [P3] Page copy says pagination is blocked during an edit, but the pager stays live

- **Where:** `web/src/pages/targets/SetShowroomTargets.jsx:224`
- **Category:** copy
- **Rule:** COPY — instructions must match behaviour; the sibling page enforces the same sentence in code.
- **Evidence:**

```
{editing && <p className="tva-note" role="status">Save or cancel your edits before changing the month or record page. Background refreshes keep your changes.</p>}
```
- **Detail:** The month picker and nav buttons are correctly disabled while editing (lines 229, 233-234) but the pager at 268-275 is not, so the user can page away despite being told not to. Nothing is actually lost here (storeState holds every branch, so edits survive), which is why this is P3 rather than a data-loss finding — but the note is currently false on this page and true on the RSO page.
- **Fix:** Enforce what the note promises, matching SetRsoTargets.jsx:442: `onChange={editing || operation.busy ? undefined : setPage}` on the AppPagination at line 268.

### [P3] Redundant re-formatting of the salary chip

- **Where:** `web/src/pages/targets/SetRsoTargets.jsx:478`
- **Category:** other
- **Rule:** NUMBERS & UNITS — "Never manual string concat for currency"; the rupee symbol is stripped and re-prepended by hand.
- **Evidence:**

```
<span className="tva-rso-sum">{setCount ? `${setCount} target${setCount > 1 ? 's' : ''}${sal ? ` · ₹${compactRs(sal).slice(1)} sal` : ''}` : 'no targets yet'}</span>
```
- **Detail:** `compactRs(sal).slice(1)` removes the ₹ that `compactRs` just added (numberFormat.js:32) only to concatenate a literal ₹ back on, which breaks the moment the formatter's prefix changes and hides the fact that the abbreviated salary has no full-value tooltip.
- **Fix:** `${sal ? ` · ${compactRs(sal)} sal` : ''}` — and add `title={fullRs(sal)}` so the abbreviated salary has its exact value.

**Already satisfied in this area (25):**

- Financial confirmation is app-owned and accessible: the payout finalize flow uses the shared ConfirmDialog — RsoIncentivePayout.jsx:628-631 (`<ConfirmDialog open={Boolean(confirmFinalize)} title="Finalize incentive?" ... busy={finalizing}`), which is role="alertdialog" + aria-modal with useModalFocus (focus trap, Esc, focus restored to trigger) at ConfirmDialog.jsx:19-40. No native confirm() anywhere in the area.
- Duplicate submit is blocked on the financial action: RsoIncentivePayout.jsx:514 `if (!confirmFinalize || !isAdmin || !operation.start()) return;` with the ref-based latch in useTargetOperation.js:14-19, plus `busy={finalizing}` on the dialog (line 630) and `loading={finalizing}` on the toolbar button (line 645).
- Finalize is gated on a real successful load, so a failed/`in-flight` fetch cannot be finalized: RsoIncentivePayout.jsx:645 `disabled={!data || Boolean(error) || payoutQ.isFetching}`.
- Payout amounts in the KPI strip, breakdown bars and row pills are FULL Indian-formatted rupees (not abbreviated), so they need no tooltip: RsoIncentivePayout.jsx:33 `toLocaleString('en-IN', { maximumFractionDigits: 0 })` used at lines 371, 410, 431, 682, 698, 706.
- Scoring numbers use Intl 'en-IN' with one decimal and carry a full-value tooltip on the abbreviated actual/target cell: RsoIncentivePayout.jsx:158-170 (`scoreNumber`/`scorePct`), 180/187/194 (`title:` with fullN/fullRs/…), consumed at 220 `title={detail.title}` and 278 for the mobile card.
- The payout page is the only one in the area that handles background-refresh failure without destroying loaded data: RsoIncentivePayout.jsx:667 `{payoutQ.backgroundError && <div className="tva-note" role="alert">Payout refresh failed. Previously loaded amounts remain visible.<AppButton ... onClick={load}>Retry</AppButton>`.
- The payout list/scoring tables use the canonical shared table with a mobile card renderer: RsoIncentivePayout.jsx:293-301 `<AppDataTable ... mobileCard={scoringMobileCard} minRows={params.length}` plus the matching mobile styles at targets-pages.css:977-991.
- Scoring has an explicit non-zero empty state rather than a fabricated result: RsoIncentivePayout.jsx:343-348 `ScoringUnavailable` ("No active scoring parameters were returned for this payout."), selected at 391-393.
- Showroom-target rows are built from the SERVER roster, so every branch appears even with no saved target: SetShowroomTargets.jsx:74 (`targetsApi.branches()`) and 89 `for (const b of br) ss[b.id] = { sale: '', diamond: [], antique: [], kitty: [] };`.
- RSO grid pagination is correctly frozen (not silently inert) while an edit is pending: SetRsoTargets.jsx:442 `onChange={editing || operation.busy ? undefined : setPage}` — AppPagination.jsx:49 turns a missing onChange into `cannotChange`, which disables every pager button.
- Every mutation surfaces BOTH a toast and a persistent in-form recovery message: useTargetOperation.js:24-26 `fail()` + the `{operation.error && <p className="tva-note" role="alert">` line on each page (SetShowroomTargets.jsx:225, SetRsoTargets.jsx:276, SetRsoIncentive.jsx:213, SetStaffIncentive.jsx:131, SetScoring.jsx:224) alongside `toast.error(getApiErrorMessage(e))`.
- Mutation errors (as opposed to read errors) are sanitised through the shared blame-free formatter: getApiErrorMessage() at SetShowroomTargets.jsx:152/162/173/182/189/199, SetRsoTargets.jsx:139/154/183/196/207/216/223/238, SetRsoIncentive.jsx:155/172/186/199, SetStaffIncentive.jsx:104/117, SetScoring.jsx:136/149, RsoIncentivePayout.jsx:523.
- Destructive 'Clear all' on both target editors uses the app dialog with danger tone, a busy flag and irreversibility copy: SetShowroomTargets.jsx:351-360 and SetRsoTargets.jsx:534-543 (`message="This permanently deletes every ... This cannot be undone."`, `tone="danger"`, `busy={clearing}`).
- The correction queues on the RSO target page each report their own failure WITH a retry and keep previously loaded rows visible: SetRsoTargets.jsx:277-279 (`{label}: {query.data ? 'Refresh failed; previously loaded records remain visible.' : 'Could not load records.'}` + `<AppButton ... loading={query.isFetching} onClick={query.refetch}>Retry`).
- Every AppInput/AppDropdown in the editors has an explicit accessible name — e.g. SetShowroomTargets.jsx:303 `aria-label={`${b.code || b.name} sale target`}`, 320 `aria-label={`${h.label} tier ${idx + 1} method`}`; SetRsoIncentive.jsx:297-306, 334-341, 367-381; SetScoring.jsx:185-204, 333-337.
- Per-branch scoring toggles never invent data: SetScoring.jsx:114 `const manualVal = (pk, branchId) => cfg?.manual?.[pk]?.[branchId] ?? '';` and 118 `if (value === '' || value == null) delete n.manual[pk][branchId];` — an unset showroom stays blank (placeholder "—" at line 306), never 0.
- Month-over-month deltas avoid the hyphen/U+2212 problem entirely by rendering magnitude + ▲/▼: TargetDashboard.jsx:208 `deltas={[{ value: momPct, label: 'vs LM' }]}` consumed by KpiCard.jsx:24-34 (`Math.abs(n).toFixed(1)%` with an arrow glyph), which also gives the one-decimal percentage.
- The best-effort last-month query is explicitly prevented from blocking or erroring the page: TargetDashboard.jsx:267-271 `{ retry: 0 }` with the documented "a failure just hides the deltas (no retry, never blocks the page)".
- Tablet/desktop wide tables scroll inside their own container rather than the body: targets.css:154 `.tva-table-wrap { overflow-x: auto; }` wrapping every raw table (SetRsoTargets.jsx:307/340, SetRsoIncentive.jsx:326/359/419, SetScoring.jsx:169/326), with `.tgx > * { min-width: 0 }` at targets-pages.css:26 preventing body-level overflow.
- Grids in the area are auto-fit/minmax or ResponsiveGrid, never a hardcoded repeat(4,1fr): targets.css:15, 63, 288, 397 and targets-pages.css:210, 269 all use `repeat(auto-fit, minmax(...))`; the only fixed `repeat(2, …)` occurrences (targets-pages.css:960, 996) are deliberate breakpoint overrides using minmax(0,1fr).
- Long identifiers and names truncate rather than blow out the row: targets.css:382 `.tva-rso-name__text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`, targets-pages.css:249-257 (`.tgx-leader-name`), 334-341 (`.tgx-bd-label`), 858-875 (`.tgx-score-metric > strong` / `__detail`), and RsoIncentivePayout.jsx:219 carries the full text in `title={param.label}`.
- Keyboard focus is kept inside the clipping expandable card: targets-pages.css:533-535 `.tgx #tgx-perf .tva-perf-head:focus-visible { outline-offset: calc(var(--app-border-width) * -2); }`.
- Expandable payout rows are properly wired for screen readers: RsoIncentivePayout.jsx:351/359-360 (`aria-expanded`, `aria-controls={panelId}`) and 379-381 (`id={panelId} role="region" aria-label={`Payout details for …`}`).
- Pager page-clamping never fights an in-flight fetch (no page-reset flicker): TargetDashboard.jsx:319-323, SetRsoTargets.jsx:261-271 and RsoIncentivePayout.jsx:579-583 all guard with `if (!data || isFetching) return;`.
- Empty states explain the next action, or why the user cannot create data: SetRsoTargets.jsx:454-458 ("Either add users (role User) with an emp code & branch, or download the Excel template…"), RsoIncentivePayout.jsx:791-792 ("set targets + incentive config first"), TargetDashboard.jsx:384-385 ("No targets set for {month}. Set targets →", shown only when `canSet`).

**Notes:** KittySchemes.jsx was on my list but DOES NOT EXIST in the repo — `ls web/src/pages/targets/` returns only TargetDashboard, SetShowroomTargets, SetRsoTargets, SetRsoIncentive, SetStaffIncentive, SetScoring, RsoIncentivePayout and useTargetOperation.js. Kitty is not a separate page; it is a head inside SetShowroomTargets (CAT_HEADS), SetRsoIncentive (SLAB_HEADS + kitty periods/negative-cut settings) and the payout page. Nothing to audit at that path.

Context that shaped severities: the BACKEND is already disciplined about "missing is not zero". backend/src/services/targets.service.js:1825-1861 deliberately re-adds roster showrooms with `target: 0, achievement_pct: null  // null, never 0% — there is no target to be 0% of` and `state: 'not-set'`. The frontend then re-introduces the zeros the backend went out of its way to avoid (`?? 0`, `|| 0`, `sum(actual)/sum(target)`) and ignores `state`/`has_actuals` entirely. That is why findings 2, 3 and 51/52 are P1 — the data contract is right and the UI breaks it.

Two cross-cutting patterns I folded into single anchored findings instead of repeating 6x (all sibling line numbers are listed in each `detail`): (a) the big BrandLoader replayed on filter/tab/page change, (b) `useApiQuery.error` (raw `axios err.message`) rendered/toasted directly while `getApiErrorMessage()` — the repo's own sanitiser, imported in 5 of these files — is used only for mutations. Also folded: missing discard-confirmation on Cancel (4 config pages).

Not reported (checked and correct): no window.confirm/alert/prompt anywhere in the area; no z-index literals; no raw <select>; AppPagination used everywhere with the canonical copy and attached via SectionCard footer; PAGINATION_PAGE_SIZE=15 honoured on all six lists; `AppInput type="month"` is the app-wide pattern (10 call sites), not a DateDisplayField violation; `.tgx .tva-input{height:36px}` does NOT break the 44px touch target because `.app-input--inline` sets `min-height: var(--control-height-md)` = 2.75rem = 44px (still reported as a token violation, not as a touch-target one); AppButton size="sm" already gets `min-height: var(--touch-target)` under 767px so the expandable row heads are tappable.


## Sales (dashboard, audit, category, branch, RSO, vendor turn, what-is-sold)

36 findings.

### [P1] Showroom Performance drops roster branches that had no sales in the range

- **Where:** `web/src/pages/sales/SalesDashboard.jsx:520`
- **Category:** requirement-gap
- **Rule:** BRANCH ROSTER: branch lists/counts come from the server roster; a branch in the roster but absent from data must render as a row with coverage:false — never dropped.
- **Evidence:**

```
sub={branch ? `${branchLabel} · ${rangeLabel}` : `${count(showrooms?.total)} showrooms with sales records · ${rangeLabel}`}
... rows={showrooms?.rows || []} getRowId={(row) => row.branch_code}
<p className="sales-overview__source-note">Share is of accessible network sales. This report lists showrooms with sales records in the range.</p>
```
- **Owner requirement:** BRANCH ROSTER
- **Fix:** The roster is already on the page as `overview.branches` (with `activeSince`/`traded`, lines 229-245). Merge roster-only codes into the rendered rows as coverage:false rows (Sale/Pieces/Bills = "No data", not 0) and take the section count from the roster, not from `showrooms.total`. If the server pager makes a client merge unsafe, extend the `/sales/showrooms-range` payload with the roster's non-trading codes plus a coverage flag.

### [P1] Date-filter change replaces the whole Showroom Profile with the brand page loader

- **Where:** `web/src/pages/sales/SalesBranchDetail.jsx:260`
- **Category:** page-loader-misuse
- **Rule:** STATE PATTERNS: the big brand/page loader is only for initial route/data readiness — filters, pagination, tab switch, refresh must not hide the whole page; loaded data must not be replaced by a skeleton.
- **Evidence:**

```
{!data ? (
    branchQuery.loading ? <BrandLoader label="Loading showroom…" className="sov-pageloader" /> :
```
- **Fix:** `branchQuery` (line 119) has no `placeholderData`, so a new from/to key nulls `data` and the whole page unmounts into BrandLoader. Add `{ placeholderData: (prev) => prev }` like the Overview queries do, and keep the KPI/section shells mounted with the existing `refreshing` hint.

### [P1] Date-filter change replaces the whole RSO Profile with the brand page loader

- **Where:** `web/src/pages/sales/SalesRsoDetail.jsx:334`
- **Category:** page-loader-misuse
- **Rule:** STATE PATTERNS: whole-page loader only for initial readiness; a filter change must not hide the page.
- **Evidence:**

```
{!data ? (
    rsoQuery.loading ? <BrandLoader label="Loading RSO profile…" className="sov-pageloader" /> :
```
- **Fix:** Add `{ placeholderData: (prev) => prev }` to the `['sales','rso-detail', …]` query at line 170 so the previous range stays visible while the new one loads.

### [P1] Category page: changing the period blanks every loaded section (BrandLoader + skeletons)

- **Where:** `web/src/pages/sales/SalesCategory.jsx:498`
- **Category:** page-loader-misuse
- **Rule:** STATE PATTERNS: background/filter refresh must not replace loaded data with a skeleton; the page loader is initial-only.
- **Evidence:**

```
{!pulse ? (
    coreQ.loading ? <BrandLoader label="Loading pulse…" className="sov-pageloader" /> :
```
- **Fix:** `coreQ = useApiQueries([...])` (line 200) passes no `shared` options, so a from/to change nulls pulse/range/grid at once — BrandLoader here plus `CardGridSkeleton` at lines 681 and 782. Pass `{ placeholderData: (prev) => prev }` as the shared option to `useApiQueries` and keep the summary cards mounted with a "Updating…" note.

### [P1] Page CSS re-declares core design tokens with hardcoded hex, including --text

- **Where:** `web/src/styles/sales-drill.css:244`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no page-local color constants or re-declared tokens; no hardcoded hex outside a token definition in theme.css / responsive-system.css.
- **Evidence:**

```
.sales-page.sdx .sales-trend-line-chart__tooltip-ratio > span,
.sales-page.sdx .sales-trend-line-chart__tooltip-cat-dot {
    --gold-deep: #f59e0b;
    --sapphire: #06b6d4;
    --ruby: #f43f5e;
    --text: #8b5cf6;
}
```
- **Fix:** theme.css already defines `--gold-deep`, `--sapphire`, `--ruby` (lines 259-265) and `--text: var(--color-text)` (line 252). Delete this block and give the chart spans an explicit category variable (e.g. `--sales-cat-color`) fed from CAT_COLOR, so overriding `--text` app-wide inside a sales selector stops happening.

### [P1] Sales drill pages pin --accent to indigo, defeating the app theme

- **Where:** `web/src/styles/sales-drill.css:33`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no re-declared tokens / page-local color constants; colours come from theme.css.
- **Evidence:**

```
.page.sdx { --accent: #4f46e5; }
```
- **Fix:** theme.css defines `--accent: #4f46e5` at :root but re-points it to `var(--color-primary)` in the alternate themes (lines 325-337, primary = emerald/Pearl). Remove this override so SalesTrendLineChart (which paints with `var(--accent)`) follows the active theme instead of staying indigo in all of them.

### [P1] Vendor Turn builds its own toolbar, so phones get a vertical filter stack instead of the filter drawer

- **Where:** `web/src/pages/sales/VendorTurnDashboard.jsx:1043`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE: mobile (<768) filters go in a DRAWER (AppFilterBar mobile drawer), not a vertical stack; SHARED COMPONENTS: no page-local fork of a shared control.
- **Evidence:**

```
<div className="sov-toolbar" role="group" aria-label="Vendor turn filters">
```
- **Fix:** Every other sales page uses `<AppFilterBar mobileTitle=… actions=…>`, which renders the fields into `.app-filter-drawer` (role=dialog) under 768px. Move Window from/to, Min pieces and Vendor search into AppFilterBar children, the reload/Excel buttons into `actions`, and keep the verdict/category/basis chips as `activeFilters` or drawer content — vendor-turn.css needs no new rules for this.

### [P2] Showroom Pulse silently omits showrooms with no sale on the selected day

- **Where:** `web/src/pages/sales/SalesCategory.jsx:232`
- **Category:** requirement-gap
- **Rule:** BRANCH ROSTER: never drop a roster branch; absent per-branch data renders as coverage:false / "No data".
- **Evidence:**

```
const rows = (selectedBranches.rows || []).map((r) => {
    const prev = previousMap.get(String(r.key || r.name)) || null;
    return { ...r, code: branchCode(r), previous: prev, growth: pctDelta(r.value, prev?.value) };
});
```
- **Owner requirement:** BRANCH ROSTER
- **Fix:** Build the card list from the active-branch roster (the same source the overview dropdown uses) and render roster branches with no row for that date as a card reading "No sale recorded" instead of omitting them, so a missing showroom cannot be mistaken for a complete list.

### [P2] Audit log renders a raw <table> with no MobileDataCard fallback

- **Where:** `web/src/pages/sales/SalesAudit.jsx:460`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS: AppDataTable is canonical; LAYOUT: tables become MobileDataCard below 768px.
- **Evidence:**

```
<table className="data-table">
    <thead>
        <tr>
            <th>Sale date</th>
```
- **Fix:** sales-drill.css keeps this alive with `.data-table { min-width: 880px }` / `640px` under 760px inside `.sdx-tablewrap{overflow-x:auto}`, so on a phone the operator side-scrolls a 640px grid with Tag and Flips hidden (`className="hide-md"`). Port the rows to AppDataTable with `expanded`/`renderExpandedRow` (the pattern SalesDashboard already uses for Daily Trend at line 561) and supply `mobileCard` so phones get cards.

### [P2] "Mark Reviewed" lifecycle action uses an inline table-row note form, not the app dialog

- **Where:** `web/src/pages/sales/SalesAudit.jsx:524`
- **Category:** native-dialog
- **Rule:** FORMS: financial, destructive, permission and lifecycle actions need the app-owned accessible dialog (ConfirmWithReasonDialog); unsaved-changes close => discard confirmation; A11Y: focus restored to the trigger on close.
- **Evidence:**

```
{showNoteInput && (
    <tr className="sdx-noterow">
        <td colSpan={10}>
            <div className="sdx-noteform">
                <span>Reason / note (optional):</span>
                <AppInput layout="inline" … autoFocus />
```
- **Fix:** Replace the `noteFor` row with `ConfirmWithReasonDialog` (already in components/ui) driven by the same `markReviewed(r, note)` call. That brings focus trap, Esc, focus restoration to the Mark Reviewed button and the discard prompt that `setNoteFor(null)` (line 547) currently skips.

### [P2] Send/Skip drawer discards typed vendor instructions and skip reason with no confirmation

- **Where:** `web/src/pages/sales/WhatIsSold.jsx:416`
- **Category:** discard-confirm
- **Rule:** FORMS: unsaved-changes close => discard confirmation.
- **Evidence:**

```
const closeAction = () => {
    if (savingAction) return;
    setActionDrawer(null);
```
- **Fix:** FormDrawer has no dirty guard — `useModalFocus` wires Esc straight to `onClose` and the scrim calls it on click (FormDrawer.jsx:35). Track dirtiness (vendorInstructions changed from the seeded default, or non-empty reason/note) and route `closeAction` through ConfirmDialog when dirty; the mapping drawer's `closeMapping` needs the same when a vendor has been picked.

### [P2] Raw axios error strings are shown to users as empty-state hints and toasts

- **Where:** `web/src/pages/sales/SalesCategory.jsx:500`
- **Category:** copy
- **Rule:** COPY: blame-free errors, no raw API errors shown to users.
- **Evidence:**

```
<EntityEmptyState title="Sales pulse unavailable" hint={coreQ.error || 'Check your connection, then try again.'}
```
- **Fix:** useApiQuery sets `error: r.error.message` (hooks/useApiQuery.js:35) and api/client.js does not normalise it, so users see "Request failed with status code 500" / "Network Error" / "timeout of 20000ms exceeded". Run it through `getApiErrorMessage`/`cleanUiText` (utils/errorText.js already has the status fallbacks and an `isAxiosBoilerplate` guard) — either inside useApiQuery or at each site. Same pattern at SalesCategory.jsx:597, 735, 783, 1022, 1156 and 277-281 (`toast.error(coreQ.error)`), SalesBranchDetail.jsx:262, SalesRsoDetail.jsx:336, SalesAudit.jsx:161 and 446, VendorTurnDashboard.jsx:907 and 1330.

### [P2] Per-vendor piece counts render 0 when the metric is absent

- **Where:** `web/src/pages/sales/VendorTurnDashboard.jsx:58`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS: MISSING IS NOT ZERO — `?? 0` / `|| 0` on a per-branch or per-source metric before display is a bug.
- **Evidence:**

```
const fmtN   = (n) => Number(n || 0).toLocaleString('en-IN');
```
- **Fix:** The file already models this correctly for weight (`fmtWt` returns '—' for null, line 73) and percentages (`fmtPctOrDash`, line 97). Add the same guard for counts and use it at lines 662/674/768/788 (`fmtN(row.inStock)`, `fmtN(row.received)`, `${fmtN(row.avgAgeToday)} d`), so a vendor whose showroom is missing from the snapshot reads '—', not 0.

### [P2] Stuck capital and window revenue assert ₹0 when the figure is missing

- **Where:** `web/src/pages/sales/VendorTurnDashboard.jsx:794`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS / NEVER FABRICATE: absent per-source data must render "No data"; `fullRs(null)` is "₹0".
- **Evidence:**

```
<span className="num hide-md" role="cell" title={fullRs(row.stockValue)}>
    {row.stockValue > 0 ? compactRs(row.stockValue) : '₹0'}
</span>
```
- **Fix:** Distinguish null from 0: `row.stockValue == null ? '—' : compactRs(row.stockValue)` and only set `title` when the value exists. This matters precisely when `data.stockCoverage.complete === false` (the banner at line 1202) — a vendor absent from the snapshot currently reads as having zero capital stuck.

### [P2] Sell-through and turn print 0.0% / 0.00 in pieces mode but '—' in weight mode

- **Where:** `web/src/pages/sales/VendorTurnDashboard.jsx:665`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — a measured claim of 0% must not stand in for "not measured".
- **Evidence:**

```
{ k: useWt ? `Sell-through (${detailUnit})` : 'Sell-through',
  v: useWt ? fmtPctOrDash(row.wtSellThroughPct) : fmtPct(row.sellThroughPct) },
{ k: useWt ? `Turn / month (${detailUnit})` : "Turn / month (Sir's)",
  v: useWt
      ? <>{row.wtTurnPctPerMonth == null ? '—' : row.wtTurnPctPerMonth.toFixed(2)} <small>%</small></>
      : <>{(row.turnPctPerMonth || 0).toFixed(2)} <small>%</small></> },
```
- **Fix:** Use `fmtPctOrDash(row.sellThroughPct)` and the same `== null ? '—'` guard for `turnPctPerMonth` in the pieces branch, matching the weight branch beside it.

### [P2] Per-branch bills and pieces on the day cards default to 0

- **Where:** `web/src/pages/sales/SalesCategory.jsx:650`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — `|| 0` on a per-branch metric before display is a bug (`fmtN` is `Number(n || 0)…`, line 84).
- **Evidence:**

```
<span><strong>{fmtN(r.bills)}</strong> bills</span>
<span><strong>{fmtN(r.pieces)}</strong> pcs</span>
```
- **Fix:** Add a `hasNumber`-style guard (SalesDashboard.jsx:37-41 already has one) and render 'No data' for absent per-branch counts; same for the karat card meta at line 902.

### [P2] "Prev ₹0" is shown for a showroom with no previous-day record, with no full-value tooltip

- **Where:** `web/src/pages/sales/SalesCategory.jsx:647`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO (compactRs(undefined) === '₹0'); NUMBERS: abbreviated amounts carry the FULL value in title/tooltip.
- **Evidence:**

```
<small>Prev {fmtRs(r.previous?.value)}</small>
```
- **Fix:** `r.previous` is explicitly `null` when the branch is absent from the comparison day (line 233). Render `Prev — (no record)` when `r.previous == null`, and add `title={fmtRsFull(r.previous.value)}` when it exists.

### [P2] Shared cadence rows coerce every absent row metric to zero

- **Where:** `web/src/components/sales/SalesCadenceParts.jsx:558`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — absent per-entity data must read "No data", not ₹0 / 0 bills / 0 pcs.
- **Evidence:**

```
const value  = Number(row?.value)  || 0;
const bills  = Number(row?.bills)  || 0;
const pieces = Number(row?.pieces) || 0;
```
- **Fix:** This is the row used by every drill page (branch, RSO, category, showroom cadence), so a null metric prints "₹0 · 0 bills · 0 pcs" while the Overview table for the same data prints "No data". Keep 0 only when the API actually sent 0: render '—' when the field is null/undefined. Same in SalesPeriodRow (lines 461-463).

### [P2] Queue summary counts fall back to 0 when the summary field is absent

- **Where:** `web/src/pages/sales/WhatIsSold.jsx:770`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — `?? 0` on a per-source metric before display is a bug.
- **Evidence:**

```
key: 'eligible', label: 'Eligible', value: data ? summary.eligible ?? 0 : null,
```
- **Fix:** The page already renders '-' for a failed summary (line 912) and a skeleton for null (line 915); drop the `?? 0` so an absent field takes the same '-' path instead of asserting a zero queue. Applies to all five tiles (lines 770-789).

### [P2] Page-local hex category palette duplicated in two drill pages

- **Where:** `web/src/pages/sales/SalesBranchDetail.jsx:77`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no page-local color constants; no hardcoded hex outside a token definition.
- **Evidence:**

```
const DRILL_CATS = [
    { slug: 'gold-plain',        label: 'Gold Plain', color: '#f59e0b' },
    { slug: 'diamond-jewellery', label: 'Diamond',    color: '#06b6d4' },
    { slug: 'pjws',              label: 'PJWS',       color: '#f43f5e' },
    { slug: 'others',            label: 'Others',     color: '#8b5cf6' },
];
```
- **Fix:** SalesCadenceParts exports `CAT_ORDER`, `CAT_LABEL` and `CAT_COLOR` backed by tokens (`var(--gold-deep)`, `var(--sapphire)`, `var(--ruby)`). Import those and delete the local array here and the byte-identical copy at SalesRsoDetail.jsx:76-79 (plus the inline `style={{ background: c.color }}` at line 86 of both files and `DRILL_CAT_COLOR` use at SalesRsoDetail.jsx:547).

### [P2] Vendor Turn keeps two page-local hex palettes for categories and age buckets

- **Where:** `web/src/pages/sales/VendorTurnDashboard.jsx:141`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no page-local color constants / hardcoded hex; colours come from theme.css.
- **Evidence:**

```
const CATEGORY_OPTIONS = [
    { value: 'gold-plain',        label: 'Gold Plain', color: '#f59e0b' },
…
const AGE_BUCKETS = [
    { key: 'piecesNormal',    wtKey: 'wtNormal',    label: 'Normal',    range: '<90d',     color: '#059669' },
```
- **Fix:** Swap the category colours for `CAT_COLOR(slug)` and give the five age buckets tokenised health-ramp vars (the same ramp Stock Overview uses) so the aging bar and legend (`style={{ background: b.color }}`, lines 576 and 582) stop hardcoding hex. Also `style={{ background: on ? '#fff' : o.color }}` at line 1160.

### [P2] Raw px numbers passed into AsyncContentRegion's inline minHeight

- **Where:** `web/src/pages/sales/SalesCategory.jsx:627`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no hardcoded px/rem in JSX inline styles (AsyncContentRegion applies it as `style={{ minHeight }}`).
- **Evidence:**

```
minHeight={320}
```
- **Fix:** SalesDashboard already passes token strings (`minHeight="calc(var(--control-height-md) * 4)"`, line 493). Do the same at SalesCategory.jsx:627/1019/1153, SalesBranchDetail.jsx:432/490 and SalesRsoDetail.jsx:510, and change AsyncContentRegion's `minHeight = 280` default to a token string.

### [P2] Tag-level drill hand-builds a sov-card instead of using the shared SectionCard

- **Where:** `web/src/pages/sales/SalesCategory.jsx:950`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS: extend a shared component with a prop; never fork it.
- **Evidence:**

```
{/* Hand-built sov-card so the open state stays in page state —
    the table only fetches when shown. */}
<section className={`sov-card ${showTx ? '' : 'is-closed'}`} aria-label="Tag-level sales drill-down">
```
- **Fix:** The stated reason (lazy fetch on open) is a prop, not a fork: add controlled `open`/`onToggle` to SectionCard (it already has `defaultOpen`, `right`, `footer`) and use it here, so the drill section keeps the same header, focus ring, aria wiring and attached footer as every other section.

### [P2] Hardcoded px, radii and shadows throughout the shared sales page stylesheet

- **Where:** `web/src/styles/sales-overview.css:20`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no hardcoded px/rem/shadow/radius/font-size in CSS — use vars from theme.css / responsive-system.css.
- **Evidence:**

```
.sov-toolbar {
    …
    gap: 10px 14px;
    padding: 10px 14px;
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: 14px;
```
- **Fix:** Convert to `var(--space-*)`, `var(--radius-*)`, `var(--app-border-width)` and `var(--elevation-*)`. Same file: `.sov-pageloader { padding: 64px 0 }` (16), `.sov-date { height: 36px; border-radius: 9px }` (71-75), `.sov-iconbtn { width/height: 36px }` (109-112), `box-shadow: 0 0 0 3px …` (87, 375), the fixed-px grid templates at 165/252-254/443-452, `.sov-daily { height: 168px }` (401) and `.sov-search input { height: 32px; border-radius: 9px }` (359-365). sales-dashboard.css next door is fully tokenised and is the model to follow.

### [P2] The search clear button overflows the search field it sits inside

- **Where:** `web/src/styles/sales-overview.css:378`
- **Category:** overflow
- **Rule:** LAYOUT: no cramped/overlapping rows; touch targets >= 44px come from the shared control, so page CSS must not fight them.
- **Evidence:**

```
.sov-search__clear {
    position: absolute;
    right: 5px;
    …
    width: 20px;
    height: 20px;
```
- **Fix:** The element is an AppButton (SalesAudit.jsx:361, SalesCategory.jsx:974), so `.app-button { min-height: var(--app-control-md) }` (44px) and, under 767px, `min-width: var(--touch-target)` win over this 20px box while `.app-input` holds the field at 42px — the clear control ends up taller than the field and wider than the 28px right padding the input reserves, overlapping typed text. Use AppInput's own suffix/action slot (`.app-input__action` is already sized to `var(--touch-target)` on mobile) instead of an absolutely-positioned button.

### [P2] Hardcoded colours, gradients, shadows and an undefined token in vendor-turn.css

- **Where:** `web/src/styles/vendor-turn.css:512`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no hardcoded hex/shadow/radius in CSS; no invented tokens.
- **Evidence:**

```
.vtx .vtx-catunit {
    …
    color: var(--ink-faint, #6b7280);
```
- **Fix:** `--ink-faint` is defined nowhere in web/src/styles, so this always resolves to the literal #6b7280 and ignores the theme — use `var(--color-text-muted)`. Same file: chip dots and pills (66-68, 151-153, 268), verdict gradients plus `box-shadow: 0 4px 12px -4px rgba(...)` (71-73), the coverage banner's `rgba()`/`#7c4a03`/`#3730a3` (111-125), the shimmer gradient (436), `border-radius: var(--r-md, 10px)` (112 — `--r-md` exists in theme.css, drop the literal fallback) and `var(--space-3, 12px)` (456).

### [P2] Vendor scorecard drops five of eight data columns on phones with no card fallback

- **Where:** `web/src/styles/vendor-turn.css:475`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE: below 768px tables become MobileDataCard; data must not simply disappear.
- **Evidence:**

```
@media (max-width: 760px) {
    .vtx .vtx-table .hide-sm,
    .vtx .vtx-catrow .hide-sm { display: none; }

    /* Vendor | Verdict | Turn | chev */
    .vtx { --vtx-cols: minmax(118px, 1.6fr) 78px 78px 22px; }
```
- **Fix:** Sell-through, Rotation, In stock/Dead, Stuck ₹ and Window ₹ are all `hide-sm`/`hide-md` (VendorTurnDashboard.jsx:776-800), so a phone shows only Vendor/Verdict/Turn. Render the row as a MobileDataCard-shaped card under 768px (fields for the hidden metrics) instead of hiding them, or move them into the always-available expanded detail and say so in the row.

### [P2] Printable calculation guide breaks the font, grid and z-index rules

- **Where:** `web/src/pages/sales/VendorTurnDashboard.jsx:278`
- **Category:** hardcoded-token
- **Rule:** TOKENS: Oswald is the ONLY font family; no hardcoded px/hex/radius/font-size; grids use repeat(auto-fit, minmax(...)); no z-index literals (use --layer-*/--z-*).
- **Evidence:**

```
.formula { background: #f5f6fa; padding: 10px 14px; border-radius: 8px; font-family: 'Courier New', monospace; font-size: 12.5px; …
.kpi-strip { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; … }
.toolbar { … z-index: 10; }
```
- **Fix:** This document is authored by the app and carries the app's name (footer, line 525), so it should follow the same rules: drop 'Courier New' for Oswald with tabular numerals, replace `repeat(4, 1fr)` with `repeat(auto-fit, minmax(…))` (it holds 8 KPI tiles, so the fourth column truncates the layout awkwardly), and remove the `z-index: 10` literal. If a print sheet genuinely cannot use runtime tokens, move it to a dedicated print stylesheet with a documented exemption rather than inline hex.

### [P2] Chart hover targets are focusable SVG circles with no accessible name inside role="img"

- **Where:** `web/src/components/sales/SalesCadenceParts.jsx:365`
- **Category:** a11y
- **Rule:** A11Y: icon-only/interactive controls need an accessible name and proper roles; content inside role="img" is presentational to assistive tech.
- **Evidence:**

```
<circle
    cx={p.x} cy={p.y} r={16}
    fill="transparent"
    style={{ cursor: 'pointer' }}
    tabIndex={0}
    onMouseEnter={() => setHoverIdx(i)}
    onFocus={() => setHoverIdx(i)}
    onBlur={() => setHoverIdx(null)}
/>
```
- **Fix:** The parent `<svg role="img" aria-label=…>` (line 279) makes these children invisible to screen readers while still taking 13+ tab stops per chart. Either drop `tabIndex` and expose the series as a visually-hidden data list/table, or give each point `role="button"` + `aria-label={`${xLabel(p.xv)}: ${fmtRsFull(p.value)}`}` and remove `role="img"` from the svg. Esc should also clear `hoverIdx`.

### [P3] Hardcoded px in an inline style

- **Where:** `web/src/pages/sales/VendorTurnDashboard.jsx:1338`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no hardcoded px in JSX inline styles — use a CSS var.
- **Evidence:**

```
<div className="sdx-meta" style={{ marginBottom: 8 }}>
```
- **Fix:** Move the spacing into vendor-turn.css as `.vtx .sdx-meta { margin-bottom: var(--space-2); }` and drop the inline style.

### [P3] Hardcoded SVG font sizes in the trend chart

- **Where:** `web/src/components/sales/SalesCadenceParts.jsx:301`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no hardcoded font-size in JSX; use a CSS var.
- **Evidence:**

```
textAnchor="end" fontSize="10"
fill="var(--text-muted)" fontFamily="var(--font)"
```
- **Fix:** The same elements already use `var(--font)` and `var(--text-muted)`; use `fontSize="var(--fs-2xs)"` (or style the text nodes from sales-drill.css) here and at line 312 so axis labels follow the type scale.

### [P3] Category grid TOTAL always prints "100.0%", even with no sales

- **Where:** `web/src/components/sales/SalesCadenceParts.jsx:139`
- **Category:** zero-for-missing
- **Rule:** NEVER FABRICATE a metric; MISSING IS NOT ZERO.
- **Evidence:**

```
<span className="sales-cat-grid__total-meta">{fmtN(totalPieces)} pcs · 100.0%</span>
```
- **Fix:** Only render the share when `totalValue > 0`; otherwise show the pieces line alone (or "No sales in this period"). The duplicated copy at SalesShowroomRangeSection.jsx:126 needs the same.

### [P3] The only colour key for the category palette is hidden from assistive tech

- **Where:** `web/src/pages/sales/SalesBranchDetail.jsx:83`
- **Category:** a11y
- **Rule:** A11Y: proper roles/ARIA — meaningful content must not be aria-hidden; colour must not carry data alone.
- **Evidence:**

```
<div className="sov-legend" aria-hidden>
```
- **Fix:** Drop `aria-hidden` from the legend wrapper and keep it only on the colour dots, so screen-reader users still get "Gold Plain, Diamond, PJWS, Others". Same at SalesRsoDetail.jsx:83.

### [P3] Empty sub-category drill still renders a "Total pages: 0 | Records: 0" pager

- **Where:** `web/src/pages/sales/SalesRsoDetail.jsx:119`
- **Category:** pagination
- **Rule:** PAGINATION: the canonical footer belongs to a list that has records; an empty state should not carry a pager.
- **Evidence:**

```
{!rows.length && (
    <div className="sov-empty">No sub-category breakdown for {masterLabel}.</div>
)}
</div>
<AppPagination
    page={pager.page}
    pageCount={pager.pages}
```
- **Fix:** Wrap the AppPagination in `{rows.length > 0 && …}`. Every master category renders this component (line 529), so four empty pagers can stack under one RSO profile.

### [P3] Five KPI tiles in a four-column grid leave a row of desktop dead space

- **Where:** `web/src/pages/sales/WhatIsSold.jsx:904`
- **Category:** desktop-density
- **Rule:** LAYOUT: desktop must be dense — do not leave large right-side empty space where another card fits.
- **Evidence:**

```
<ResponsiveGrid mobile={2} tablet={3} desktop={4} className="wis-summary" aria-label="Queue summary">
```
- **Fix:** There are exactly five `summaryItems`, so 1280/1440 renders 4 + 1 with three empty cells. Either use `desktop={5}` or let `.wis-summary`'s existing `repeat(auto-fit, minmax(min(100%, var(--cols-kpi-min)), 1fr))` (WhatIsSold.css:130) drive the count without the fixed `desktop` prop.

### [P3] Three dead sales components carry rule violations and no retry path

- **Where:** `web/src/pages/sales/SalesShowroomRangeSection.jsx:392`
- **Category:** missing-retry
- **Rule:** STATE PATTERNS: a failed request must show a message + Retry; SHARED COMPONENTS: never fork; TOKENS: no hardcoded px/rem/font-size in inline styles.
- **Evidence:**

```
{error && (
    <div className="empty" role="alert">{error}</div>
)}
```
- **Fix:** Nothing imports SalesShowroomRangeSection.jsx, SalesTrendMatrix.jsx or SalesTrendDrillPanel.jsx (verified by grep over web/src), so these cannot hurt users today — delete them rather than fix them. If any is revived: this error state needs a Retry button and the manual `useState` + `AbortController` fetch (lines 211-266) should become `useApiQuery`; the file also forks the shared SalesCategoryGrid (line 88, "Re-implemented here") and uses a raw `<button>` row head (line 149). SalesTrendMatrix.jsx:66 puts a hardcoded rem in an inline style (`${Math.max(visibleRows.length * 6.5, 40)}rem`) and SalesTrendDrillPanel.jsx:8-15 defines `DRILL_LABEL = { fontSize: 9.5, marginBottom: 6 }`.

**Already satisfied in this area (26):**

- TOKENS/CSS discipline — web/src/styles/sales-dashboard.css (whole file, 1-500) and web/src/pages/sales/WhatIsSold.css (whole file, 1-890) are fully tokenised: no hex, no raw px, radii via --radius-*/--r-*, z-index via var(--layer-sticky) (WhatIsSold.css:81), and every token they reference exists in theme.css/responsive-system.css (verified). These two files are the model the other three sales stylesheets should be converted to.
- FORBIDDEN native dialogs — no window.confirm/alert/prompt in any of the 14 assigned JSX files (grep verified); mutations go through FormDrawer (WhatIsSold.jsx:1002, 1160, 1230).
- PAGINATION canonical — AppPagination is used everywhere with the exact "Total pages: N | Records: N" copy (AppPagination.jsx:71-73) and a fixed 15/page from PAGINATION_PAGE_SIZE: SalesDashboard.jsx:521, 557, 581, 606; SalesAudit.jsx:428; SalesCategory.jsx:582, 759, 1065, 1130; SalesBranchDetail.jsx:524; SalesRsoDetail.jsx:119; VendorTurnDashboard.jsx:1309; WhatIsSold.jsx:978. Client-side pagers go through useClientPager, which hard-pins PAGINATION_PAGE_SIZE (useClientPager.js:28). No numbered/ellipsis pager and no page-size selector anywhere in the area.
- STATE PATTERNS on the Overview — every region handles loading/empty/error/loaded in the same container with retry: AppDataTable with loading/refreshing/error/onRetry/emptyTitle at SalesDashboard.jsx:527-541 (showrooms), 586-600 (RSOs), 611-623 (vendors), and AsyncContentRegion with a matching skeleton at 74-82 and 492-516.
- Background refresh keeps loaded data — SalesDashboard.jsx:383-388 `backgroundNotice()` renders "… could not refresh. Showing the previous result." + a Retry button and is wired into every section (lines 470-472, 525, 584, 609); the same pattern exists at SalesAudit.jsx:440, SalesCategory.jsx:594/1008/1142, SalesBranchDetail.jsx:259, SalesRsoDetail.jsx:333, VendorTurnDashboard.jsx:1324, WhatIsSold.jsx:939-941.
- MISSING IS NOT ZERO, done correctly — SalesDashboard.jsx:37-42 (`hasNumber` → 'No data'/'—') used for every cell (323-325, 349); SalesDailyShowrooms.jsx:9-19 (`numeric()` + statusLabel → 'Not trading yet'/'Before opening'/'No data'/'Unavailable'); SalesDailyShowrooms.jsx:23-31 keeps calendar rows at `value: null` rather than 0; VendorTurnDashboard.jsx:73 (`fmtWt` → '—'), :97 (`fmtPctOrDash`), :107-112 (`rotationLabel` distinguishes a genuine 0-day seller from no-data).
- Filter change must not blank the page — satisfied on SalesDashboard (all queries use `placeholderData: (prev) => prev`, lines 161/172/183), SalesAudit.jsx:154, VendorTurnDashboard.jsx:902 and WhatIsSold.jsx:283. Only the three drill pages lack it (reported).
- New-showroom / degenerate-comparison guards — SalesDashboard.jsx:250-261 nulls MoM/YoY pills when `basis === 'new-showroom'`, including the client-computed avgTicket delta, and renders "No comparable period — showroom opened later" (lines 316-320, 449-457) instead of a fabricated growth %.
- Branch roster as the source for pickers — SalesDashboard.jsx:229-237 builds the showroom dropdown from `overview.branches` (core.v_active_branches), not from transaction data, and the comment documents it; the roster's `activeSince`/`traded` flags drive the two distinct empty messages at lines 244-245 and 389-392.
- Roster merge across two sources — SalesDailyShowrooms.jsx:35-39 `mergeDailyShowrooms()` unions the sales and Kitty rosters so one failed source cannot hide the other's branches or supply zeros; the partial-coverage notice at :111-115 and the "N of M eligible showrooms covered" line at :104 surface incomplete coverage.
- Snapshot coverage never reported as fact — VendorTurnDashboard.jsx:1202-1214 renders the incomplete-stock-snapshot banner naming the missing showroom codes and explaining that turn reads high; Kitty does the equivalent on the Overview (SalesDashboard.jsx:462-469, including "Available" prefix + Retry).
- UNITS and correct unit per context — SalesDashboard.jsx:265-267 and :348-350 switch between `ct` (diamond carat) and `g`; SalesDailyShowrooms.jsx:55 renders the API-supplied `category.unit`; VendorTurnDashboard.jsx:61-92/426-447 keep grams and carats strictly separate and refuse to add them; WhatIsSold.jsx:671-681 labels NET WT (G)/GROSS WT (G)/DIAMOND (CT) with `formatMeasurement` tooltips, and the same units carry into the mobile card (:752-763) and the vendor-facing order preview (:1097-1099).
- Abbreviated amounts carry the full value — SalesDashboard.jsx:323 (`title={exactAmount(value)}`), :435, :444, :506; SalesCategory.jsx:509/521/529/646/898; SalesCadenceParts.jsx:273-275/396/427/658/665; VendorTurnDashboard.jsx:684/1263; WhatIsSold.jsx:917 (`title={Number(item.value).toLocaleString('en-IN')}` under a compact KPI).
- Indian formatting — every money/count path goes through utils/numberFormat.js (`toLocaleString('en-IN')`, lakh/crore compaction) or `Intl.NumberFormat('en-IN')` (WhatIsSold.jsx:127/138); no manual currency string concatenation in the area.
- Percentages to one decimal — utils/numberFormat.js `formatPct(value, precision = 1)` plus explicit `.toFixed(1)` at SalesCategory.jsx:111/896/1186, SalesBranchDetail.jsx:456/510, SalesRsoDetail.jsx:104/110/551, SalesCadenceParts.jsx:124/426.
- Duplicate submit blocked — WhatIsSold.jsx:1028 passes `loading={savingAction}` and AppButton.jsx:90-91 sets `disabled={loading || disabled}`, so the primary action cannot double-fire; `closeAction`/`closeMapping` also refuse to close mid-save (WhatIsSold.jsx:417, 503) and the button label/width stays stable because AppButton swaps the icon for a same-slot spinner (AppButton.jsx:37-41).
- Validation under the field + in-form recovery message — WhatIsSold.jsx:1112 and :1135 pass `error={…}` to AppTextarea (set at :428 and :433) and the persistent in-form error renders at :1154 (`<p className="wis-form-error" role="alert">`) alongside the toast; the API-error branches at :460-487 keep the drawer open with an actionable message per error code.
- Focus management on drawers — WhatIsSold.jsx:1016-1017 passes `initialFocusRef`/`fallbackFocusRef` (a stable SectionCard toggleRef, :926) to all three FormDrawers, and FormDrawer.jsx:29 wires useModalFocus for trap + Esc + focus restore.
- Mobile card fallbacks where AppDataTable is used — SalesDashboard.jsx:534-541/568-572/594-600/617-623, SalesDailyShowrooms.jsx:138-143, WhatIsSold.jsx:716-766 (full mobileCard with status, block reason, units and portal order).
- Mobile filter drawer — SalesDashboard.jsx:405 and WhatIsSold.jsx:875 use AppFilterBar with mobileTitle/applyLabel/activeFilters/onReset, and AppFilterBar.jsx:214-225 renders a real `role="dialog" aria-modal` drawer; sales-dashboard.css:444-467 and WhatIsSold.css:709-726 size the drawer controls to var(--touch-target). The drill pages also use AppFilterBar (SalesAudit.jsx:306, SalesCategory.jsx:459, SalesBranchDetail.jsx:213, SalesRsoDetail.jsx:278) — only Vendor Turn does not (reported).
- Tablet horizontal scroll is scoped, not body-level — sales-drill.css:468-471 `.sdx-tablewrap { overflow-x: auto; min-width: 0 }` around the audit table's `min-width: 880px`; WhatIsSold.css:272-274 puts the wide table behind AppDataTable's own scroll container with an inset scroll shadow at :723-725; every sales page root and card carries `min-width: 0` (sales-dashboard.css:7/95/192, sales-drill.css:42), so no body-level horizontal overflow.
- Grids use auto-fit/ResponsiveGrid — sales-overview.css:142 `repeat(auto-fit, minmax(216px, 1fr))` for the KPI strip, sales-drill.css:366 `repeat(auto-fill, minmax(200px, 1fr))`, vendor-turn.css:296 `repeat(auto-fill, minmax(148px, 1fr))`, WhatIsSold.css:95/130 `repeat(auto-fit, minmax(min(100%, var(--cols-kpi-min)), 1fr))`; SalesDashboard and WhatIsSold use ResponsiveGrid (SalesDashboard.jsx:428/447/494/499, WhatIsSold.jsx:904).
- Long text truncates with the full value available — sales-overview.css:261-269 and vendor-turn.css:240-257 ellipsis the entity/vendor names, sales-dashboard.css:343-352 line-clamps to 2 lines, WhatIsSold.css:395-402 ellipsis the cell stacks; the full string is on `title` at SalesDashboard.jsx:343/346, WhatIsSold.jsx:632/637/642/648, VendorTurnDashboard.jsx:764.
- Empty states are friendly and say what to do next — SalesDashboard.jsx:389-392 ("is registered but has not started trading yet" vs "Change the period or showroom filter"), :591-593 (no-match state with a Clear-search action), WhatIsSold.jsx:966-970 ("Open queue is clear" + Reset filters), VendorTurnDashboard.jsx:1372-1375 ("Try loosening the search or lowering min pieces"). No "Oops!", no stack traces, no marketing copy anywhere in the area.
- Role gating comes from server capability flags — SalesAudit.jsx:117-118 and VendorTurnDashboard.jsx:844 use `canExportStock(user)` / role list for export and the mark-reviewed actions (SalesAudit.jsx:257, 274 re-check `admin` before calling), and WhatIsSold.jsx:324/398 gates row selection and every action on `actionsReady`/`isReadyRow` (server `readyToSend`, `currentEligible`, `portalVendorId`) rather than on data presence.
- Weight-mode integrity (Vendor Turn) — the page never adds grams to carats: WEIGHT_CAPABLE gate at VendorTurnDashboard.jsx:71/881-887 resets basis and any wt_* sort when the scope leaves a single weight-capable category, the server's refusal is surfaced verbatim-but-explained at :1351-1356, and the verdict deliberately stays piece-based with the reason documented at :741-746 and :1358-1370.

**Notes:** VERIFICATION NOTES (claims I checked and deliberately did NOT report):\n1. No touch-target findings survived verification. `.sov-iconbtn{width:36px}`, `.sov-date{height:36px}`, `.sdx-btn{padding:5px 10px}`, `.sdx-noteform input{height:36px}` and `.sov-search__clear{height:20px}` all look like sub-44px targets, but shared.css:81 gives `.app-button` `min-height: var(--app-control-md)` (= --control-height-md = 2.75rem = 44px), shared.css:176-177 adds mobile min-width/min-height, `.app-button.sov-iconbtn` (sales-overview.css:127) resets to `var(--touch-target)`, and `.app-input{min-height:calc(var(--app-control-md) - 2*border)}` beats the page's `height`. The only real consequence is the clear-button overflow reported above.\n2. No `window.confirm/alert/prompt` anywhere in the area (grep over all 14 JSX files) and no z-index literals in any of the four stylesheets — WhatIsSold.css:81 correctly uses `var(--layer-sticky)`.\n3. AppPagination emits exactly \"Total pages: N\" / \"Records: N\" / \"Page N\" (AppPagination.jsx:71-108) and `useClientPager` is hard-pinned to PAGINATION_PAGE_SIZE, so every pager in the area is canonical; no numbered/ellipsis pagers and no page-size selectors exist here.\n4. OUT-OF-AREA BUG worth routing to whoever owns web/src/utils/numberFormat.js: `compactN` builds its sign with an ASCII hyphen (`const sign = num < 0 ? '-' : ''`), so every negative amount on these pages (refund/negative window revenue, negative growth) violates the U+2212 rule. `compactRsLoss` in the same file already uses U+2212, so the fix is one character. Every `fullN`/`compactRs` call also coerces null to 0 (`Number(value || 0)`), which is the root of most of the zero-for-missing findings above — a `fullNOrDash`/`compactRsOrDash` pair in that util would let all the sales pages be fixed consistently.\n5. VendorTurnDashboard.jsx:1209 reads `coverage.missingShowrooms.map(...)` with no optional chaining while treating `coverage.complete` as optional — a `complete:false` payload without the array would throw inside the render. I left it out of the findings because I could not confirm the API always sends it, but it is a cheap `?.` to add.\n6. SalesAudit.jsx:64 `fmtN = (n) => Number(n || 0)…` makes the status chips and KPI strip read \"0\" for an absent `head.*` count. I treated these as whole-result aggregates rather than per-branch/per-source metrics, so they are not in the findings list; if the orchestrator wants the `?? 0` rule applied to aggregates too, this is the site.\n7. Dead code confirmed by grep: SalesShowroomRangeSection.jsx, SalesTrendMatrix.jsx and SalesTrendDrillPanel.jsx have no importers anywhere in web/src (only self-references). Their defects are folded into one P3 finding; deleting them removes ~600 lines and two forked controls.\n8. Theme conflict data point for the design-doc dispute: theme.css:84 sets `--color-primary: var(--color-emerald-600)` (Pearl) and re-points `--accent` to the primary in the alternate theme blocks (325-337), while the sales drill pages hard-pin `--accent: #4f46e5` and pass `accent=\"indigo\"` to KpiCard. \"indigo\" IS a valid KpiCard accent (ACCENTS list, KpiCard.jsx:20), so the prop is not itself a violation — only the CSS override is.


## Payments and Reports — web/src/pages/payments/PaymentMethodPage.jsx, web/src/pages/Reports.jsx, web/src/styles/payments-pages.css

31 findings.

### [P0] Date-filter change replaces the whole page with the BrandLoader

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:1551`
- **Category:** page-loader-misuse
- **Rule:** STATE PATTERNS — "The big brand/page loader (BrandLoader page / PageLoadBoundary) is only for initial route/data readiness. Filters, pagination, tab switch, refresh and mutations must not hide the whole page."
- **Evidence:**

```
const insightsQ = useApiQuery(
        ['payments', 'insights', { view, from, to }],
        () => paymentsApi.insights({ view, from, to }),
        { refetchInterval: 60_000 },   // auto-refresh while viewing
    );
```
- **Fix:** Add `placeholderData: (previous) => previous` to the insights query options (line 1554), exactly as the sibling queries in this same file already do (line 489 `placeholderData: (previous) => previous`, line 1190 `placeholderData: (prev) => prev`). If the view switch must still hard-gate, compare a `dataViewRef` against `view` and gate the BrandLoader on that mismatch instead of on `!data`.

### [P1] 60s background auto-refresh dims the loaded page and swallows all clicks

- **Where:** `web/src/styles/payments-pages.css:532`
- **Category:** missing-state
- **Rule:** STATE PATTERNS — "Background refresh must NOT replace loaded data with a skeleton; keep data + show refreshing hint."
- **Evidence:**

```
.pmx-dim { opacity: 0.55; pointer-events: none; }
```
- **Fix:** Drop `pointer-events: none` and raise opacity (e.g. 0.85) so a background revalidation never steals interaction; `busy` here is `insightsQ.isFetching` (PaymentMethodPage.jsx:1557) driven by `refetchInterval: 60_000` (line 1554), so every minute the method table (line 1462), showroom table (line 921), RSO table (line 1069) and the in-section AppSearchBar inside MethodsSection's dimmed wrapper all go 45% transparent and inert. Show the refreshing hint instead (the page already has `.pmx-note` + `aria-busy`).

### [P1] Showroom list is built from data, not from the server branch roster

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:805`
- **Category:** requirement-gap
- **Rule:** BRANCH ROSTER — "Branch lists/counts/dropdowns come from the server roster; a branch present in the roster but absent from data must render as a row with coverage:false — never dropped, never shown as 0."
- **Evidence:**

```
const seen = new Set();
        const rows = [];
        for (const b of branches) {
            const upper = String(b.code || '').toUpperCase();
            seen.add(upper);
            const h = healthByCode.get(upper) || {};
            rows.push({ ...h, ...b, _hasCollection: true });
        }
```
- **Fix:** Seed `merged` from the roster, not from the payload: call the existing `paymentsApi.showrooms()` (web/src/api/payments.js:31, currently never used by this page) and left-join `data.branches` / `data.showroomHealth` onto it, marking unmatched roster entries `coverage: false`. A showroom with no payment row and no health row in the window is today absent from both the table and the `${fullN(merged.length)} showrooms` count on line 877.

### [P1] `_hasCollection` coverage flag is computed then never read; no-collection rows render as ₹0

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:825`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS — "MISSING IS NOT ZERO: absent per-branch/per-source data must render 'No data'/'Not set'/'Awaiting data'." / BRANCH ROSTER coverage:false
- **Evidence:**

```
rows.push({
                ...h,
                code: h.code,
                name: h.name,
                value: 0,
                bills: h.bills_total || 0,
                method_mix: [],
                _hasCollection: false,
            });
```
- **Fix:** `_hasCollection` appears nowhere else in the file (grep confirms line 813 and 825 are its only occurrences). Read it in the Collection cell (line 959) and render `No data` when false instead of `compactRs(0)` → `₹0`: `{row._hasCollection ? <span title={fullRs(val)}>{compactRs(val)}</span> : 'No data'}`. Same for the Share cell (line 960) and the Collection stat (line 981).

### [P1] Per-showroom reconciliation metrics fabricated as ₹0 when the health source has no row

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:982`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS — "Any `?? 0` or `|| 0` applied to a per-branch or per-source METRIC before display is a BUG" / "Never fabricate a metric."
- **Evidence:**

```
{ label: 'Sales Net',    value: compactRs(row.sale_net_value || 0), title: fullRs(row.sale_net_value || 0) },
                                            { label: 'Payments Net', value: compactRs(row.pay_net_value || 0),  title: fullRs(row.pay_net_value || 0) },
                                            { label: 'GRN Diff',     value: compactRs(row.value_diff_grn || 0), title: fullRs(row.value_diff_grn || 0) },
                                            { label: 'Other Diff',   value: compactRs(row.value_diff_other || 0), title: fullRs(row.value_diff_other || 0) },
```
- **Fix:** `merged` sets `const h = healthByCode.get(upper) || {}` (line 811), so for any showroom missing from `showroomHealth` all four fields are `undefined` and the expand shows a perfectly reconciled ₹0/₹0/₹0/₹0 that was never measured. Follow the app's own pattern from web/src/pages/sales/components/SalesDailyShowrooms.jsx:13-18: `numeric(v) ? compactRs(v) : 'Awaiting data'`, and drop the `|| 0`.

### [P1] GEP Applied defaults to ₹0, turning unmeasured branches into a full pending-liability Δ

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:1390`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS MISSING IS NOT ZERO + BRANCH ROSTER "Never fabricate a metric."
- **Evidence:**

```
const applied = appliedByCode.get(String(b.branch_code).toUpperCase()) || 0;
            const delta = b.total_value - applied;
```
- **Fix:** Distinguish "applied = 0" from "branch absent from the applied source": `const has = appliedByCode.has(code); const applied = has ? appliedByCode.get(code) : null;` then render `Applied`/`Δ Pending` as `No data` when `applied === null` (cells at lines 1491-1494) instead of `₹0` and a Δ equal to the whole issued value — the note on line 1440 calls Δ "pending voucher liability", so a fabricated zero here overstates liability. Also `rows` (line 1388) maps only `data.byBranch`, so a roster branch with no GEP receipts never appears at all.

### [P1] Reports discards the backend's stale-source warning, presenting cached rows as a live report

- **Where:** `web/src/pages/Reports.jsx:435`
- **Category:** missing-state
- **Rule:** BRANCH ROSTER / COPY — "Never fabricate a metric. If a source is unavailable, show 'Awaiting data'/'No data'."
- **Evidence:**

```
{result && !busy && (
                        <div className="pmx-runmeta">
                            <span><strong>{fullN(result.rowCount)}</strong> rows</span>
                            <span>Report <strong>{fullN(result.executionMs)}</strong> ms</span>
                            <span>Total <strong>{fullN(result._totalMs)}</strong> ms</span>
```
- **Fix:** The report response carries `warning` and `source` (backend/src/controllers/reports.controller.js:4-13), and backend/src/services/reports.service.js:329-330 sets `_source: 'postgres-crm-cache'` with `_warning: 'MSSQL customer SP failed; returned cached CRM rows from PostgreSQL.'`. Reports.jsx never reads either field, so that fallback renders as a normal successful run. Add a `.pmx-note` with `role="status"` above the table rendering `result.warning` (blame-free rewrite) whenever it is present, and surface `result.source` next to the `cached` pill.

### [P1] Raw API error detail, HTTP status and error code shown to the user

- **Where:** `web/src/pages/Reports.jsx:425`
- **Category:** copy
- **Rule:** COPY — "Blame-free errors, no raw API errors/stack traces shown to users"
- **Evidence:**

```
{error.detail && <pre>{error.detail}</pre>}
```
- **Fix:** `error.detail` is `getApiErrorMessage(err, 'Unknown error.')` (line 192) — the unfiltered server/axios message — and it is rendered in a `<pre>` with `white-space: pre-wrap` (payments-pages.css:667-677) alongside `HTTP {error.status}` (line 422) and `{error.code}` (line 423). Show only the already-cleaned `error.message` (`cleanUiText(...)`, line 194) plus the Retry button; keep status/code/detail for `console.debug` or an owner-only diagnostics toggle.

### [P1] Showroom row grid overflows and is clipped at the 768px test width

- **Where:** `web/src/styles/payments-pages.css:696`
- **Category:** overflow
- **Rule:** LAYOUT & RESPONSIVE — "Test widths … 768 …" / "Tablet 768-1024: scoped horizontal table scroll with min-width, not body scroll."
- **Evidence:**

```
.pmx-table--showrooms .sov-tr { grid-template-columns: minmax(150px, 1.4fr) 96px minmax(90px, 1fr) minmax(calc(var(--cols-kpi-min) - var(--space-4)), 1.1fr) 88px 28px; }
```
- **Fix:** At 768px: `--cols-kpi-min` = 13.5rem (responsive-system.css:86) so the track mins are 150+96+90+200+88+28 = 652px, plus 5×10px `.sov-tr` gaps (sales-overview.css:201) and 20px row padding = 722px. Content width is 768 − 2×20 (`--page-pad-x: --space-5`) = 728px and `.sov-card__body` removes another 32px (section-card.css:77) → 696px interior; `.sov-card.has-footer { overflow: hidden }` (section-card.css:16) then clips the 26px overflow, so the 28px chevron column is cut with no scrollbar. It fits again only from ~794px up. Either give `.pmx-table--showrooms` its own `overflow-x: auto` + `min-width` wrapper for 768-1024, or add a `@media (max-width: 820px)` step that drops the method-mix track (it is already `hide-sm`-eligible).

### [P2] Page-local colour constants and inline hex override the Pearl token palette

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:97`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — "No page-local color constants (const colors = {…}) or re-declared tokens" and "No hardcoded … hex … in JSX inline styles"
- **Evidence:**

```
const HUES = {
    indigo:  '#6366f1',
    cyan:    '#06b6d4',
    amber:   '#f59e0b',
    rose:    '#f43f5e',
    emerald: '#10b981',
    violet:  '#8b5cf6',
};
```
- **Fix:** Move the method palette into theme.css as `--method-cash`, `--method-upi`, … and read them with `var()`. The same violation repeats at `VIEW_META[*].hue` (lines 56, 62, 68, 74, 80, 86, 92), `diffSeverity().hex` (309-312), the `NO PAYMENT` severity (361), `deltaColor()` (1417-1418), and the raw inline hex at line 458 `style={{ color: '#e11d48' }}`, line 1341 `style={{ color: '#9aa3b5' }}` and line 1491 `style={{ color: '#047857' }}`. None of these have a dark-theme value, and theme.css:375-410 defines a full dark palette, so every one of them is a fixed light-mode colour on a dark surface.

### [P2] Sticky raw-table header uses a light-only hex background

- **Where:** `web/src/styles/payments-pages.css:454`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — "No hardcoded … hex … in CSS. Must use CSS vars from web/src/styles/theme.css"
- **Evidence:**

```
background: #f3f4fb;
```
- **Fix:** Use `var(--color-surface-inset)` (or `--color-surface-muted`). theme.css:375-377 redefines the surfaces for `[data-theme="dark"]`, so this fixed near-white sticky header sits behind `var(--color-text-muted)` dark-mode text in the report result table and the per-mode bill dump — the header row becomes unreadable.

### [P2] Every severity/status pill colour is hardcoded rgba + hex with no dark variant

- **Where:** `web/src/styles/payments-pages.css:196`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — no hardcoded hex/rgba in CSS
- **Evidence:**

```
.pmx-pill--rose    { background: rgba(244, 63, 94, 0.12);   color: #e11d48; }
.pmx-pill--amber   { background: rgba(245, 158, 11, 0.14);  color: #b45309; }
.pmx-pill--cyan    { background: rgba(6, 182, 212, 0.12);   color: #0e7490; }
.pmx-pill--emerald { background: rgba(16, 185, 129, 0.12);  color: #047857; }
.pmx-pill--indigo  { background: rgba(99, 102, 241, 0.12);  color: #4f46e5; }
.pmx-pill--muted   { background: rgba(18, 28, 60, 0.07);    color: #7a8398; }
```
- **Fix:** Map the six pills onto the semantic tokens that already exist in both themes: `--color-danger`/`--color-danger-soft`, `--color-warning`/`--color-warning-soft`, `--color-info`/`--color-info-soft`, `--color-success`/`--color-success-soft`, `--color-primary`/`--color-primary-soft`, `--color-text-muted`/`--color-surface-inset` (theme.css:98-103, 404-410). The same hardcoded-danger pattern repeats at lines 383, 424-429 (`.pmx-error`), 656 and 665 (`.pmx-errblock`), and as the `#8a93a8` fallback on line 305.

### [P2] z-index literal on the sticky table header

- **Where:** `web/src/styles/payments-pages.css:452`
- **Category:** z-index
- **Rule:** LAYOUT & RESPONSIVE — "No z-index literals; use --layer-* / --z-* scale."
- **Evidence:**

```
z-index: 1;
```
- **Fix:** `z-index: var(--layer-sticky);` (theme.css:214) or the `--z-header` alias (responsive-system.css:87). A literal `1` also loses to the app's real sticky toolbars, so the raw-table header can be painted over during scroll.

### [P2] Report "Preparing report…" spinner has no visible rotation

- **Where:** `web/src/styles/payments-pages.css:634`
- **Category:** missing-state
- **Rule:** STATE PATTERNS — a running state must actually read as running (loading affordance); plus TOKENS: hardcoded 2px border width
- **Evidence:**

```
border: 2px solid var(--color-primary-border);
    border-top-color: var(--color-primary-border);
    animation: pmx-spin 0.8s linear infinite;
```
- **Fix:** The rotating segment is set to the same colour as the rest of the ring, so the element spins invisibly and a 10-minute report run looks frozen next to the live elapsed timer (Reports.jsx:404-411). Use `border: var(--app-border-width) solid var(--color-border); border-top-color: var(--color-primary);`.

### [P2] Page CSS forks AppButton into a text link instead of using variant="text"

- **Where:** `web/src/styles/payments-pages.css:611`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS — "a page-local fork of a shared control" is a violation; "Extend shared components with a prop; never fork."
- **Evidence:**

```
.pmx-hint .app-button {
    border: 0;
    background: none;
    padding: var(--space-1) var(--space-2);
    font-family: var(--font);
    font-size: var(--fs-xs);
    font-weight: 500;
    color: var(--color-primary);
    cursor: pointer;
}
```
- **Fix:** Delete this block and the bare-element rule on line 622 (`.pmx-hint button:hover`), and pass the existing variant at the call sites — Reports.jsx:382 and 393 use `variant="ghost" contentLayout="grid"` where `variant="text" size="sm"` is what the design wants (the same page already uses `variant="text" size="sm"` correctly at PaymentMethodPage.jsx:516, 1286, 1450).

### [P2] Reports uses AppInput type="date" instead of the canonical AppDatePicker, with no min/max

- **Where:** `web/src/pages/Reports.jsx:312`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS — "raw <input type=\"date\"> outside DateDisplayField" is a violation; AppDatePicker is the canonical control
- **Evidence:**

```
<AppInput layout="inline"
                                            id="pmx-rpt-from"
                                            type="date" className="sov-date" value={from}
                                            disabled={busy}
                                            onChange={(_value, e) => setFrom(e.target.value)}
                                        />
```
- **Fix:** AppInput forwards `type` straight to a native `<input>` (AppInput.jsx:44/70), so this renders a bare `type="date"` field — the exact control AppDatePicker → DateDisplayField exists to replace (AppDatePicker.jsx:12-19). Swap both fields (lines 312-317 and 321-326) for `<AppDatePicker label="From" value={from} max={to} onChange={setFrom} disabled={busy} />` / `<AppDatePicker label="To" value={to} min={from} max={todayYMD()} … />`, matching PaymentMethodPage.jsx:1762-1771. That also adds the missing range clamping — today nothing stops To < From, and the only feedback is a toast on run (lines 150/154).

### [P2] Report catalog tablist ARIA is invalid: no tabpanel, tabs not owned, no arrow-key nav

- **Where:** `web/src/pages/Reports.jsx:252`
- **Category:** a11y
- **Rule:** A11Y / KEYBOARD — "Proper roles/ARIA" and "Logical tab order"
- **Evidence:**

```
<div className="sov-toolbar" role="tablist" aria-label="Report catalog">
                    <div className="sov-toolbar__presets">
                        {catalog.map((r) => (
                            <AppButton variant="ghost" contentLayout="grid"
                                key={r.key}
                                type="button"
                                role="tab"
                                aria-selected={r.key === activeKey}
```
- **Fix:** The `role="tab"` buttons are grandchildren of the `role="tablist"` (an untyped `.sov-toolbar__presets` div sits between), no element carries `role="tabpanel"`, no tab has `aria-controls`, and every tab stays in the tab order with no arrow-key roving focus. Either move `role="tablist"` onto `.sov-toolbar__presets` and add `aria-controls="pmx-report-runner"` + `role="tabpanel"`/`aria-labelledby` on the Section body plus ArrowLeft/Right handling with `tabIndex={r.key === activeKey ? 0 : -1}`, or drop the tab roles entirely and expose them as a `role="group"` of `aria-pressed` toggles (simpler, and matches the status chips pattern).

### [P2] role="row" on AppButton inside plain divs breaks the table structure

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:945`
- **Category:** a11y
- **Rule:** A11Y / KEYBOARD — "Proper roles/ARIA"
- **Evidence:**

```
<div key={row.code} className={`pmx-rowwrap ${isOpen ? 'is-open' : ''}`}>
                            <AppButton variant="ghost" contentLayout="grid"
                                type="button"
                                className="sov-tr sov-tr--click"
                                role="row"
```
- **Fix:** Each `role="row"` is wrapped in a generic `.pmx-rowwrap` div that has no `role="rowgroup"`, so the rows are not owned by the `role="table"` container (lines 921, 705, 1069) and the `role="cell"` children are dropped in most screen readers. Worse, `.pmx-expand` — which contains a `<nav>` AppPagination (line 668) and nested `<article>` bill rows — becomes a non-row child of the table. Add `role="rowgroup"` to `.pmx-rowwrap` and move the expanded panel out of the table role (render it as a sibling after the table container, or set `role="presentation"` on the table wrapper and use a plain list semantic).

### [P2] Showroom/RSO share bars are scaled to the current page's maximum, not to the number beside them

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:960`
- **Category:** other
- **Rule:** NUMBERS & UNITS — a rendered metric must mean what it says; "Never fabricate a metric."
- **Evidence:**

```
<ShareBar pct={(val / maxVal) * 100} />
                                    {formatPct(share)}
```
- **Fix:** `maxVal` is `Math.max(1, ...visible.map(...))` over the current page only (lines 866-869, and 1031-1034 for RSOs), so the bar next to "12.4%" means "relative to the biggest row on page 2" and every bar rescales when you page. The same component in MethodsSection is called correctly with the real percentage (`<ShareBar pct={m.pct} …>`, line 736). Pass `share` (or `val / totalCollection * 100`) here and at line 1103 so the bar and the number agree and stay stable across pages.

### [P2] Percentage rendered with zero decimals above 10%, bypassing formatPct

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:655`
- **Category:** copy
- **Rule:** NUMBERS & UNITS — "Percentages one decimal."
- **Evidence:**

```
{pct >= 0.1 && <em>{pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%</em>}
```
- **Fix:** Replace with `{formatPct(pct)}` (utils/numberFormat.js:57) — it already handles the `<0.1%` and zero cases this expression is hand-rolling, and it is what every other percentage on the page uses (lines 244, 737, 961, 1104).

### [P2] Abbreviated rupee figures in KPI sub-lines and section sub-headers have no full-value tooltip

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:1806`
- **Category:** missing-tooltip
- **Rule:** NUMBERS & UNITS — "Large amounts abbreviated in the cell, FULL value in title/tooltip."
- **Evidence:**

```
sub={view === 'dashboard'
                        ? `Gross ${compactRs(returns?.gross_value || 0)} ${compactRsLoss(Math.abs(returns?.return_value || 0))} GRN = Net`
                        : (headlineBasis === 'mode-gross' ? 'Gross collection (this mode)' : 'Mode total')}
```
- **Fix:** `KpiCard` renders `sub` into `.kpi__sub` with no title (KpiCard.jsx:63) and `SectionCard` does the same for `sub` (SectionCard.jsx:40) — but both props accept nodes, so no fork is needed: pass `sub={<span title={`Gross ${fullRs(...)} · GRN ${fullRs(...)}`}>…</span>}`. Same gap at lines 1817, 1827, 1837 and 1845 (KPI subs) and lines 697, 877, 1045 (`compactRs(totalAbs)` / `compactRs(totalCollection)` / `compactRs(total)` in section sub-headers).

### [P2] Signed amounts render with a hyphen instead of U+2212

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:1464`
- **Category:** copy
- **Rule:** NUMBERS & UNITS — "Negative numbers use the minus sign U+2212, not hyphen."
- **Evidence:**

```
{ label: 'Δ Pending Liability', value: compactRs(totals.delta),   title: fullRs(totals.delta) },
```
- **Fix:** `compactRs` → `compactN` builds the sign as `const sign = num < 0 ? '-' : ''` (utils/numberFormat.js:24, U+002D), so any signed value passed straight to `compactRs` prints a hyphen. This page handles the sign correctly where it is explicit (line 395 and line 1493 both use U+2212) but passes raw signed values at line 1464 (Δ Pending Liability, which is negative whenever applied > issued), line 269 and line 739 (`compactRs(m.value)` — GRN Credit is a negative mode), and lines 984-985 (GRN/Other Diff). Cheapest safe fix is in the util: `const sign = num < 0 ? '−' : ''` in `compactN` and a matching `.replace('-', '−')` in `fullN`; otherwise wrap each of these call sites the way line 1493 does.

### [P2] Average Bill is recomputed client-side and falls back to ₹0, against the page's own locked-headline contract

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:1850`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS MISSING IS NOT ZERO + the file's own contract (lines 14-17: "headline.value is the backend's canonical number … never recomputed here")
- **Evidence:**

```
value={compactRs(avgBill || (totals.bills > 0 ? totals.value / totals.bills : 0))}
```
- **Fix:** When `returns.avg_bill_net` / `totals.avg_bill` are absent this silently divides `totals.value` (a net headline for the dashboard view) by `totals.bills` (a gross bill count), producing a number the backend never sanctioned; when both are missing it prints `₹0` for an unmeasured average. Render `Awaiting data` when `avgBill` is not finite and delete the inline division (also on line 1851's title).

### [P2] Returns/reconciliation KPIs show ₹0 when their source is missing from the payload

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:1814`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS — "Any `?? 0` or `|| 0` applied to a per-branch or per-source METRIC before display is a BUG"
- **Evidence:**

```
value={compactRs(Number(returns?.gross_value) || 0)}
                        title={fullRs(Number(returns?.gross_value) || 0)}
```
- **Fix:** `returns` is defaulted to `{}` on line 1576 (`const returns = data?.returns || {};`), so if the returns/GRN source is unavailable while insights otherwise succeeds, the dashboard prints `Gross Collection ₹0` and `GRN Returns ₹0` as facts. Gate these three cards on `data.returns != null` / `recon != null` and render `Awaiting data` in the value slot otherwise; same treatment for lines 1824-1825 and 1834-1835, and for `(Number(data?.totals?.weight) || 0).toFixed(1)` on line 1466/1495.

### [P2] GEP table wastes ~60% of the desktop row on a 3-character branch code with no branch name

- **Where:** `web/src/styles/payments-pages.css:40`
- **Category:** desktop-density
- **Rule:** LAYOUT & RESPONSIVE — "Desktop: dense. Do NOT leave large right-side empty space where another column/card fits."
- **Evidence:**

```
.pmx-table--gep       .sov-tr { grid-template-columns: minmax(110px, 1fr) 84px 112px 112px 112px 84px; }
```
- **Fix:** The single `1fr` track absorbs every spare pixel — at 1440px the section interior is ~1180px and the five numeric tracks take 504px, so ~620px is given to a cell that renders only `<span className="sov-code">{r.branch_code}</span>` (PaymentMethodPage.jsx:1486-1488) while Issued/Applied/Δ sit cramped at 112px. Render the branch name alongside the code (the Showroom section already does, line 952-955) and rebalance to `minmax(170px, 1.2fr) 84px minmax(120px,1fr) minmax(120px,1fr) minmax(120px,1fr) 96px`.

### [P3] Bill-row header grid is the only grid not shrunk at ≤374px; the customer name collapses to zero width

- **Where:** `web/src/styles/payments-pages.css:707`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — "Test widths 360, 390, 430 …" and "Long text must truncate / line-clamp with tooltip or accessible full text."
- **Evidence:**

```
.pmx-billrow__head { grid-template-columns: minmax(86px, auto) minmax(0, 1fr) auto 20px; }
```
- **Fix:** The `@media (max-width: 374px)` block (lines 717-722) deliberately shrinks every `.sov-tr`-based grid because "the ≤760 templates [are] clipped 13-82px inside the 270px card interior", but skips `.pmx-billrow__head`, whose fixed demands (86px bill + nowrap status pill + 20px chev + 3×10px gaps + 20px padding) leave the `minmax(0, 1fr)` customer column at ~0px inside the ~248px `.pmx-expand` interior — the customer name and id (lines 328-329) disappear entirely. Add a ≤374 rule shrinking it to `minmax(64px, auto) minmax(0, 1fr) auto 16px` with `gap: 6px`, and give `.pmx-billrow__cust` a `title` so the truncated name stays reachable.

### [P3] 761-767px: --cols-kpi-min becomes 100% while the ≤1100 payments templates still subtract from it

- **Where:** `web/src/styles/payments-pages.css:697`
- **Category:** overflow
- **Rule:** LAYOUT & RESPONSIVE — "NO body-level horizontal scroll"
- **Evidence:**

```
.pmx-table--rsos      .sov-tr { grid-template-columns: minmax(150px, 1.4fr) 96px minmax(90px, 1fr) minmax(calc(var(--cols-kpi-min) - var(--space-4)), 1.1fr) 28px; }
```
- **Fix:** responsive-system.css:167 sets `--cols-kpi-min: 100%` under `@media (max-width: 767px)`, while this `@media (max-width: 1100px)` block still resolves `calc(var(--cols-kpi-min) - var(--space-4))` → `calc(100% - 1rem)` as a track minimum. The `@media (max-width: 760px)` override (lines 702-705) only covers up to 760px, leaving 761-767px with a grid track demanding nearly the whole container plus four more tracks. Use a literal token (`minmax(11rem, 1.1fr)`) here, or widen the mobile override to `max-width: 767px` so the two breakpoint systems meet.

### [P3] Status filter chips expose no pressed state to assistive tech

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:906`
- **Category:** a11y
- **Rule:** A11Y / KEYBOARD — "Proper roles/ARIA"
- **Evidence:**

```
<AppButton variant="ghost" contentLayout="grid"
                            key={opt.value}
                            type="button"
                            className={`sov-chip ${isOn ? 'is-on' : ''}`}
                            onClick={() => { setStatusFilter(opt.value); setPage(1); }}
                        >
```
- **Fix:** Selection is communicated only by the `is-on` class, so a screen-reader user inside the `role="group"` (line 901) cannot tell which reconciliation filter is active. Add `aria-pressed={isOn}`. The report catalog chips in the same area already pass `aria-selected` (Reports.jsx:259), so this is inconsistent within one feature.

### [P3] Disabled/paused bill-health query renders a connection error for a request never made

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:517`
- **Category:** missing-state
- **Rule:** STATE PATTERNS — "A disabled/offline query must not hold the page in loading forever" (and must not be reported as a failure); COPY — blame-free, accurate errors
- **Evidence:**

```
{listQ.error || (!data && !listQ.loading) ? (
                    <section className="pmx-error" role="alert">
                        <div>
                            <strong>Could not load {title.toLowerCase()}</strong>
                            <span>{listQ.error || 'Check your connection, then try again.'}</span>
```
- **Fix:** The query is `{ enabled: Boolean(branchCode) }` (line 489) and `useApiQuery` documents that "Disabled and offline/paused reads are not loading" (useApiQuery.js:10-12), so a disabled or network-paused query satisfies `!data && !listQ.loading` and shows a red "Could not load … Check your connection" alert for a fetch that was never attempted. Gate the error branch on `listQ.error` alone and render a neutral "Select a showroom to load bills" / offline notice for the disabled case.

### [P3] Method Mix section header sums absolute values, contradicting the headline total

- **Where:** `web/src/pages/payments/PaymentMethodPage.jsx:697`
- **Category:** other
- **Rule:** NUMBERS & UNITS / "Never fabricate a metric" — two different totals for the same window with no explanation
- **Evidence:**

```
sub={`${active.length} methods · ${compactRs(totalAbs)} · ${rangeLabel}`}
```
- **Fix:** `totalAbs` is `active.reduce((s, m) => s + Math.abs(m.value || 0), 0)` (line 685), so whenever a mode is negative — GRN Credit is, and `normaliseMix` keeps it via `Math.abs(m.value) > 0` (line 168) — this header total exceeds the KPI's canonical `headline.value` by twice the credit. Either sum the signed values or label it explicitly ("gross movement across N methods") and add the full-value tooltip noted above.

### [P3] Reports page has no AppFilterBar; its run controls stack vertically on mobile

- **Where:** `web/src/pages/Reports.jsx:307`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — "Mobile (<768): … filters in a DRAWER (AppFilterBar mobile drawer) not a vertical stack of dropdowns"
- **Evidence:**

```
<div className="pmx-runbar">
```
- **Fix:** `.pmx-runbar` is `display: flex; flex-wrap: wrap` (payments-pages.css:579-585) with no mobile treatment, so at 360-430px the report selector chip strip (8 chips), From, To, inst-no, BOID and Refresh become one long vertical stack above the result — the exact pattern AppFilterBar's mobile drawer exists to replace, and which PaymentMethodPage.jsx:1732 already uses. Wrap the selector + parameter fields in `<AppFilterBar mobileTitle="Report options" applyLabel="Run report" onApply={onRun}>` and keep Run/Cancel as the single primary action.

**Already satisfied in this area (23):**

- OWNER NOTE 'Financial actions need the app-owned confirmation dialog, never native confirm' — SATISFIED: grep for window.confirm/window.alert/window.prompt across both JSX files returns zero hits. Both pages are read-only analytics (insights/transactions/billHealth/gepIssued GETs plus client-side CSV download); there are no mutating financial actions that would need a dialog.
- SHARED COMPONENTS 'no raw <button> as a real action control, no raw <select>, no raw <input type="date"> outside DateDisplayField' — SATISFIED for raw button/select: grep for '<button', '<select', '<input' across web/src/pages/payments/PaymentMethodPage.jsx and web/src/pages/Reports.jsx returns zero hits; every control is AppButton/AppInput/AppDropdown/AppDatePicker/AppSearchBar. (The AppInput type="date" fork in Reports.jsx:312 is reported separately.)
- TOKENS & TYPE 'Oswald is the ONLY font family' — SATISFIED: the only font-family declarations in web/src/styles/payments-pages.css are var(--font) at lines 319, 446 and 616, and neither JSX file sets fontFamily inline. theme.css:115-116 maps --font-brand/--font-sans to Oswald.
- PAGINATION 'Canonical AppPagination footer, fixed 15 records/page' — SATISFIED: all six pagers use the shared AppPagination with PAGINATION_PAGE_SIZE (=15, constants/pagination.js:7) — PaymentMethodPage.jsx:543 (bill health), 670 (method showrooms), 884 (showrooms, in the SectionCard footer slot), 1047 (RSOs, footer slot), 1249 (mode bills, footer slot), 1428 (GEP, footer slot); Reports.jsx:285 (report result, footer slot). No numbered/ellipsis pager, no page-size selector, no detached pager anywhere in the three files.
- PAGINATION copy 'Total pages: N | Records: N + first/prev/Page N/next/last' — SATISFIED by construction: every call site uses the shared component, which renders exactly that string (AppPagination.jsx:70-74) and the five-control cluster (lines 77-130).
- LAYOUT 'Grids must use repeat(auto-fit, minmax(...)) or ResponsiveGrid — never hardcoded repeat(4,1fr)' — SATISFIED: payments-pages.css uses repeat(auto-fit, minmax(132px,1fr)) at line 87 (.pmx-stats) and repeat(auto-fit, minmax(140px,1fr)) at line 366 (.pmx-billrow__facts); the KPI strip uses .sov-kpis which is repeat(auto-fit, minmax(216px,1fr)) (sales-overview.css:142). The only fixed-count grid is .pmx-chips--compact repeat(2, minmax(0,1fr)) (line 124), which is a 2-up chip pair inside one table cell, not a page grid.
- LAYOUT 'Tablet: scoped horizontal table scroll with min-width, not body scroll' — SATISFIED for the raw dumps: .pmx-rawwrap wraps both wide <table>s in `overflow: auto; max-height: min(62vh, 560px)` (payments-pages.css:434-440), used by the per-mode bill dump (PaymentMethodPage.jsx:1322) and the report result table (Reports.jsx:452). (The .sov-tr grid tables are the exception — reported above.)
- LAYOUT responsive column collapse is internally consistent — SATISFIED: I verified the visible-cell count matches the track count for every payments table at every breakpoint. methods 5/4/4/4 cells vs 5/4/4/4 tracks; showrooms 8 cells → 6 at ≤1100 (hide-md drops Bills+Customers) → 4 at ≤760 (hide-sm drops Share+Method mix) vs 8/6/4/4 tracks; rsos 7/5/3/3 vs 7/5/3/3; gep 6/5/4/4 vs 6/5/4/4. No orphaned or missing tracks (payments-pages.css:37-40, 695-705, 719-722 against sales-overview.css:442, 449).
- STATE PATTERNS 'Failed request must show a message + Retry — never an infinite spinner' — SATISFIED at every region: page-level insights error at PaymentMethodPage.jsx:1783-1791 (message + 'Try again'), bill health at 517-527, mode bills at 1300-1306, GEP at 1451-1452 (EntityEmptyState + 'Retry GEP issued'), report catalog at Reports.jsx:240-244, report run at Reports.jsx:418-431.
- STATE PATTERNS 'stale-data notice on background failure rather than replacing loaded data' — SATISFIED: backgroundError is consumed everywhere it exists — PaymentMethodPage.jsx:515 ('Bill details could not refresh. Showing the last loaded page.' + Retry), 1285 (bills), 1449 (GEP issued), 1795 ('Payment refresh failed. Showing the last loaded report'), Reports.jsx:240-244 ('Report list could not refresh' / 'Your previous report list is still available.').
- STATE PATTERNS 'loading is initial-only; a disabled/offline query must not hold the page in loading forever' — SATISFIED in Reports.jsx: catalogReady = !catalogQ.loading (line 89) gates the single BrandLoader, and useApiQuery.js:31 defines loading as isPending && isFetching, so a paused read releases the gate.
- A11Y 'Esc closes modals; focus trap; focus RESTORED to the trigger on close (useModalFocus)' — SATISFIED for the only overlay in my area: Reports.jsx:502-508 reuses the shared PhotoLightbox, which calls useModalFocus({ open, surfaceRef, onClose }) at PhotoLightbox.jsx:33.
- A11Y 'Icon-only controls need an accessible name' — SATISFIED: the CsvButton helper always sets both aria-label and title (PaymentMethodPage.jsx:285-296) and every call site passes a distinct label ('Download method mix CSV' line 698, 'Download showroom CSV' 886, 'Download RSO CSV' 1049, 'Download bill CSV' 1243); the toolbar Refresh button sets aria-label + title (lines 1744-1745); the thumbnail button sets title='Click to enlarge' with the img carrying alt='Product' (Reports.jsx:470-477).
- A11EY/STATE 'paginated regions are wired to their content' — SATISFIED: every AppPagination receives ariaControls pointing at a real region id plus a distinct ariaLabel, and each region sets aria-busy — PaymentMethodPage.jsx:513/546, 618/673, 921/890, 1069/1053, 1269/1254, 1436/1432; Reports.jsx:291/449.
- FORMS 'Duplicate submit must be blocked (loading+disabled)' — SATISFIED: the CSV export guards with `if (exporting) return;` plus `disabled={busy}` on the button (PaymentMethodPage.jsx:1213-1215 and 289-292); the report runner guards with `if (!active || abortRef.current) return;` (Reports.jsx:143) and replaces Run with Cancel while busy (Reports.jsx:275-283); the toolbar Refresh is `disabled={busy}` (PaymentMethodPage.jsx:1743).
- NUMBERS 'Indian formatting via Intl.NumberFormat(en-IN); never manual string concat for currency' — SATISFIED: all currency and counts go through compactRs/fullRs/fullN/compactRsLoss/formatPct from utils/numberFormat.js, which use toLocaleString('en-IN'); Reports.jsx:50 formats numeric cells with toLocaleString('en-IN', { maximumFractionDigits: 2 }) and AppPagination uses a cached Intl.NumberFormat('en-IN') (AppPagination.jsx:3).
- NUMBERS 'Large amounts abbreviated in the cell, FULL value in title/tooltip' — SATISFIED inside the tables: every abbreviated cell carries title={fullRs(...)} — method chips (PaymentMethodPage.jsx:243-244), method value cell 739, showroom collection 959, RSO collection 1101, sub-list values 674, bill-row Sale/Pay/Diff 383-397, mode-bill Invoice/mode cells 1346-1347, GEP Issued/Applied/Delta/totals 1489-1503, and every Stats item passes a title. (The KPI/section sub-lines are the exception, reported above.)
- MOBILE 'filters in a DRAWER (AppFilterBar mobile drawer) not a vertical stack of dropdowns' — SATISFIED on PaymentMethodPage: the period dropdown and both date pickers live inside <AppFilterBar mobileTitle="Payment filters" applyLabel="Show results"> (PaymentMethodPage.jsx:1732-1772), and the filters apply immediately so the drawer's Apply only dismisses it.
- MOBILE 'touch targets >= 44px' — SATISFIED for the shared controls: .app-button has min-height: var(--app-control-md) and gets min-width: var(--touch-target) plus min-height: var(--touch-target) for sm under @media (max-width: 767px) (shared.css:80-86, 169-172); the report thumbnail button wraps a 44x44 image (payments-pages.css:494-498); .sov-card__toggle sets min-height: var(--touch-target) (section-card.css:33).
- ROLE/PERMISSION 'UI must not infer permission from data presence' — SATISFIED trivially: neither page renders a permission-gated control. The one role-ish rule is the ADMIN counter-login exclusion, which uses the shared utils/rso.js helper (`const rsoRows = withoutAdminRso(rsos)`, PaymentMethodPage.jsx:1602) rather than an inline string test, and the CSV export mirrors it (line 1706).
- COPY 'Empty states: friendly headline + likely next action (or explanation when the user cannot create data)' — SATISFIED: 'No payment collections in this range.' (PaymentMethodPage.jsx:701), 'No showrooms match this filter.' (919), 'No RSOs match "q" / No RSO payment data for this range.' (1080-1082), 'No matching bills in this window.' (538), 'No showrooms used this method in the picked window.' (625), 'No GEP voucher receipts found for this period.' (1473), 'Click Run report to load data.' (Reports.jsx:495), 'No reports available / No reports are currently assigned to your role.' (Reports.jsx:246) — the last correctly explains rather than offering a create action.
- COPY 'no Oops!, no marketing-speak, blame-free' — SATISFIED across both pages; the reconciliation explainers (PaymentMethodPage.jsx:317-350) are plain-English cause + recommended action, and the Issued-vs-Applied and legacy-Revenue-Report notes (lines 1279-1290, 1438-1446) explain a data discrepancy without blaming the user.
- STATE PATTERNS 'server-page clamping' — SATISFIED: each server-paginated region clamps its page against the response rather than trusting local state, and skips the clamp while fetching — bill health (PaymentMethodPage.jsx:500-505), mode bills (1201-1209), and the client-side pagers clamp via useClientPager's pages/qx effect (useClientPager.js:52-56) or an explicit validPage effect (615-618, 1037-1040, 1412-1415).

**Notes:** Scope note: I audited the three assigned files in full (PaymentMethodPage.jsx 1928 lines read in 6 chunks, Reports.jsx 515 lines, payments-pages.css 723 lines) plus the supporting files listed in files_read, which were needed to confirm rather than speculate.

Three root causes live OUTSIDE my assigned files and will need orchestrator routing — I located them precisely so another agent does not have to re-derive them:

1. web/src/utils/numberFormat.js:24 — `const sign = num < 0 ? '-' : '';` in compactN uses U+002D. Every page that passes a signed value to compactRs/compactN prints a hyphen instead of U+2212. `fullN` (line 36) inherits the same problem from toLocaleString. Fixing it there fixes the four call sites I reported in PaymentMethodPage and almost certainly the same class of finding in other agents' areas. This is a one-line fix with app-wide reach.

2. web/src/components/shared/shared.css — there is NO `.app-button--text` rule anywhere in web/src (grep for "app-button--text" returns zero hits), yet `variant="text"` is used in at least 9 files including PaymentMethodPage.jsx:516, 1286, 1450. Those buttons fall through to the bare `.app-button` base (no background, no colour), which is why pages like payments-pages.css:611 hand-roll a `.pmx-hint .app-button` override. Adding a real `--text` variant to shared.css would let several page-local forks be deleted.

3. web/src/styles/sales-overview.css:195 — `.sov-table { display: flex; flex-direction: column; }` with no `overflow-x`, combined with `.sov-card.has-footer { overflow: hidden }` (section-card.css:16), means ANY `.sov-tr` grid whose fixed track minimums exceed the card interior is silently clipped with no scrollbar rather than scrolling. That is the mechanism behind my 768px showroom-table finding, and it will reproduce for every `.sov-table--*` / `.pmx-table--*` variant in the app. A shared fix (give `.sov-table` `overflow-x: auto` and the row grid a `min-width`) would be better than per-page breakpoint patches.

Two things I deliberately did NOT report, to save the orchestrator time:
- The `Run report` → `Cancel` button swap (Reports.jsx:275-283) technically changes button width during the operation, but the FORMS rule ("Button width must not change while saving") is about form submits; this is a deliberate action swap on a long-running job with a live elapsed timer, and blocking it would remove the only cancel affordance for a 10-minute request.
- `role="listitem"` chips, `style={{ minWidth: 0 }}` inline layout resets, and the `!important` declarations at payments-pages.css:32 and 526 — no rule in the rubric covers them and they are not defects.

One backend fact worth flagging to whoever owns Reports: backend/src/services/reports.service.js:329-330 is the ONLY place `_warning` is set, and it fires specifically for the customer-report MSSQL fallback. So finding #7 (discarded warning) has exactly one live trigger today — the `new-customer-create-datewise` report — but it is the silent-stale-data kind of bug that is worth fixing before more fallbacks are added.


## Stock (dashboard, category, norms, category norms, daily ledger)

43 findings.

### [P0] Ledger weight formatter renders missing weight as "0" — its own comment says em-dash

- **Where:** `web/src/pages/stock/ledger/LedgerBranchRow.jsx:25`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS — MISSING IS NOT ZERO: absent per-branch/per-source data must render "No data"; a `|| 0`-style coercion on a displayed metric is a bug
- **Evidence:**

```
/* ... Empty / nullish values render as the em-dash so a missing weight reads as "no data" rather than 0.000 g (which would imply we measured and got zero). */
const fmtWt = (g, places = 3) => {
    const num = Number(g);
    if (!Number.isFinite(num) || num === 0) return '0';
```
- **Fix:** Return null/'—' (or better, the string 'No data') when the value is not finite, and keep '0' only for a real numeric zero: `if (!Number.isFinite(num)) return null;` then at the call sites (lines 166, 232) render `{wt == null ? 'No data' : `${wt} ${unit}`}`.

### [P0] Diamond close weight silently falls back to grams but is labelled "ct"

- **Where:** `web/src/pages/stock/ledger/LedgerBranchRow.jsx:81`
- **Category:** missing-unit
- **Rule:** NUMBERS & UNITS — weight must carry the CORRECT unit for context (ct for diamond carat, g for gold); never fabricate a metric
- **Evidence:**

```
const pickWeight = (cat, slug, suffix) => {
    const meta = CAT_META[slug] || CAT_META.others;
    const key  = `${suffix}_${meta.weightKey}`;   // 'close_carat' for diamond
    const val  = cat?.[key];
    if (val != null) return Number(val);
    return Number(cat?.[`${suffix}_net_weight`] || 0);   // grams
// …rendered at line 166 as: {fmtWt(c.closeWt)} {c.meta.weightLabel}  → "12.500 ct"
```
- **Fix:** Drop the cross-unit fallback: if `close_carat` is absent for a diamond row, return null and render "No data" instead of substituting the gram figure under a `ct` label.

### [P1] A category absent from a branch's ledger renders as measured zeros, not "No data"

- **Where:** `web/src/pages/stock/ledger/LedgerBranchRow.jsx:101`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS — MISSING IS NOT ZERO; BRANCH ROSTER — never fabricate a metric for a source that reported nothing
- **Evidence:**

```
/* Missing categories render as empty placeholders so the 4-up grid stays visually stable across branches. */
const cat  = (byCategory || []).find((x) => x.main_category === slug || x.slug === slug);
const open   = Number(cat?.open_pcs)             || 0;
const close  = Number(cat?.close_pcs)            || 0;
```
- **Fix:** When `cat` is undefined, render the cell in a `is-nodata` state showing "No data" for Open/Close/flows/weight (keep the 4-up grid stable) instead of computing 0s, and exclude it from the TOTAL accumulation.

### [P1] Slab-delete confirmation hardcodes "g" for carat-based diamond norms

- **Where:** `web/src/pages/stock/StockNorms.jsx:2542`
- **Category:** missing-unit
- **Rule:** NUMBERS & UNITS — weight must carry the CORRECT unit for context (diamond norms are ct, everything else g)
- **Evidence:**

```
: `The slab ${confirmDel.row?.min_weight}-${confirmDel.row?.max_weight}g and its norms will be deleted.`
```
- **Fix:** Use the page's own unit token: `…${confirmDel.row?.max_weight}${meta.unit} and its norms…` (meta.unit is already 'ct' for diamond-jewellery).

### [P1] Product / MFG drawer Save can be submitted repeatedly (no loading+disabled)

- **Where:** `web/src/pages/stock/StockNorms.jsx:2293`
- **Category:** duplicate-submit
- **Rule:** FORMS — duplicate submit must be blocked (loading+disabled)
- **Evidence:**

```
<AppButton variant="primary" size="sm" type="submit" className="btn btn-primary" onClick={submitProduct}
        style={{ padding: '11px 22px', fontSize: 12 }}>
// submitProduct (line 837-875) sets no busy flag at all; same for submitMfgAdd at line 2561
```
- **Fix:** Add `const [savingProduct, setSavingProduct] = useState(false)`, wrap submitProduct/submitMfgAdd bodies in setSavingProduct(true/false), and pass `loading={savingProduct} disabled={savingProduct}` to both footer buttons. The slab EDIT branch (lines 954-967) also never sets `savingSlabs`, so line 2394's `disabled={savingSlabs}` never engages for an edit — set it there too.

### [P1] Changing the ledger date shows the previous date's KPI numbers as if they were the new date's

- **Where:** `web/src/pages/stock/DailyLedgerDashboard.jsx:141`
- **Category:** missing-state
- **Rule:** STATE PATTERNS — background refresh must keep data AND show a refreshing hint; never present one date's data under another date's header (cf. StockDashboard.jsx:250 "never show a previous date's stock while a newly selected snapshot is loading")
- **Evidence:**

```
{ placeholderData: (prev) => prev },
// …KPI row (277-313) and Day Movement table (322-363) render `totals`/`flows` with no refreshing state;
// only the branch list gets it: className={`ledger-rows ${busy ? 'is-busy' : ''}`} (line 394)
```
- **Fix:** Either drop `placeholderData` so a new date shows the region skeleton, or stamp the loaded payload's date and render an explicit "Loading <new date> — showing <old date>" notice plus an `is-busy`/aria-busy state on the KPI row and Day Movement table while `isFetching`.

### [P1] Order-commitment counts render "NaN" when a status bucket is absent

- **Where:** `web/src/pages/stock/components/StockOrderSummary.jsx:16`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS — MISSING IS NOT ZERO (and never render NaN); numbers must be formatted via a null-safe path
- **Evidence:**

```
const count = (value) => <span title={fullN(value)}>{compact.format(value)}</span>;
// rows built from: const rows = data ? STATUSES.map(([key, label, action]) => ({ key, label, action, ...data.counts[key] })) : [];
```
- **Fix:** Mirror StockMovementSummary's `pieces()` helper: `const count = (v) => v == null ? 'No data' : <span title={fullN(v)}>{compact.format(v)}</span>;` and read `data?.counts?.[key]` so a missing bucket cannot spread `undefined` into the row.

### [P1] Raw axios error text is shown to users ("Request failed with status code 500")

- **Where:** `web/src/pages/stock/StockCategory.jsx:383`
- **Category:** copy
- **Rule:** COPY — blame-free errors, no raw API errors shown to users (errorText.js: axios boilerplate "must never reach a user")
- **Evidence:**

```
useEffect(() => { if (insightsQ.error) toast.error(insightsQ.error); }, [insightsQ.error]);
// …and rendered: hint={insightError || 'Check your connection, then try again.'} (line 658),
// {insightError} (670), {karatError} (779), {szError} (844), {venError} (913), {shError} (978), {deadError} (1070), {tagError} (1144)
// useApiQuery.js:35 → error: (r.error && r.data == null) ? (r.error.message || 'Request failed') : null
```
- **Fix:** Never render `useApiQuery().error` verbatim. Pass every message through `getApiErrorMessage`/`cleanUiText` (or have useApiQuery do it once) and use the page's own sentence as the visible text, keeping the raw message out of the UI.

### [P1] Actionable anomaly list is hard-capped at 20 rows with no way to reach the rest

- **Where:** `web/src/pages/stock/ledger/LedgerAnomaliesCard.jsx:58`
- **Category:** pagination
- **Rule:** PAGINATION — operational lists use the canonical AppPagination footer at 15 records/page; a truncated top-N is only allowed for analytics widgets, and these rows carry a "Mark Reviewed" action
- **Evidence:**

```
{items.slice(0, 20).map((it) => (
…
{items.length > 20 && (
    <p className="ledger-anomalies-section__more">
        +{fullN(items.length - 20)} more not shown
```
- **Fix:** Wrap each SectionList in `AppPagination` (15/page, attached below the list) over the full `items` array, or paginate server-side; remove the "+N more not shown" dead end so every anomaly can be reviewed.

### [P1] Missing anomaly counts are coerced to 0 and reported as "all movements reconciled cleanly"

- **Where:** `web/src/pages/stock/ledger/LedgerAnomaliesCard.jsx:147`
- **Category:** zero-for-missing
- **Rule:** BRANCH ROSTER / STATE PATTERNS — never fabricate a metric; if a source is unavailable show "Awaiting data", never a clean bill of health
- **Evidence:**

```
const unknownPcs   = Number(safe.unknown_out_pcs    || 0);
const sameDayPcs   = Number(safe.same_day_churn_pcs || 0);
const orphanPcs    = Number(safe.orphan_sale_pcs    || 0);
const reconFails   = Number(safe.recon_failures_count || 0);
const hasIssues    = total > 0 || reconFails > 0;
// line 180: 'No anomalies today — all movements reconciled cleanly'
```
- **Fix:** Distinguish absent from zero: if any of the four count fields is null/undefined, render an "Anomaly check awaiting data" state instead of the success copy; only claim "no anomalies" when all four came back as real zeros.

### [P1] Hardcoded hex colour in a JSX inline style

- **Where:** `web/src/pages/stock/StockNorms.jsx:1752`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — no hardcoded hex in JSX inline styles; use CSS vars from theme.css
- **Evidence:**

```
<span className="ng-slab-avg"
      style={{ color: '#a4302a' }}
      title="Avg weight not set. Edit this slab to add an Avg weight.">
// duplicated at line 2125 in the MFG grid
```
- **Fix:** Delete both inline styles and add `.stx .ng-slab-avg.is-unset { color: var(--color-danger); }` to stock-pages.css, applying `is-unset` in the JSX.

### [P1] Page-local colour constants and a re-declared global token in the stock stylesheet

- **Where:** `web/src/styles/stock-pages.css:26`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — no page-local colour constants or re-declared tokens; raw values belong only in a token DEFINITION in theme.css/responsive-system.css
- **Evidence:**

```
.page.stx {
    --stx-normal:    #10b981;
    --stx-monitor:   #14b8a6;
    --stx-push:      #f59e0b;
    --stx-clearance: #f97316;
    --stx-dead:      #f43f5e;
    --accent: #4f46e5;
```
- **Fix:** Move the five aging colours into theme.css as real tokens (or map `--stx-*` onto the existing `--color-success/info/warning/antique-ink/danger`, as StockDashboard.jsx:75-79 already does) and delete the `--accent` override entirely so the page cannot shift the global accent.

### [P2] Snapshot-date change replaces the category posture region with the big brand loader

- **Where:** `web/src/pages/stock/StockCategory.jsx:666`
- **Category:** page-loader-misuse
- **Rule:** STATE PATTERNS — the big brand/page loader is only for initial route/data readiness; filters must not hide the region
- **Evidence:**

```
) : !insights ? (
    <BrandLoader label={`Loading ${meta.label} stock…`} className="stx-pageloader" />
// `insights` is null on every new query key, i.e. on every date change (line 239-247)
// stock-pages.css:40 → .stx .stx-pageloader { padding: 64px 0; }
```
- **Fix:** Gate BrandLoader on first paint only (e.g. a `hasLoadedOnce` ref) and use `AsyncContentRegion busy ready={false} skeleton={<SkRows rows={6} />}` — as StockDashboard.jsx:499 already does — for subsequent date changes.

### [P2] Unknown product/showroom age is displayed as "0 d"

- **Where:** `web/src/pages/stock/StockCategory.jsx:97`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS — MISSING IS NOT ZERO; any `|| 0` on a per-source metric before display is a bug
- **Evidence:**

```
const ageOf = (sortBy, row) => sortBy === 'age_ho' ? (row?.avgAgeHo || 0) : (row?.avgAge || 0);
// rendered at line 876: {fullN(ageOf(szSortBy, r), 0)} d
```
- **Fix:** Return null when the age is nullish (`row?.avgAgeHo ?? null`) and render `age == null ? <span className="stock-no-data">No data</span> : `${fullN(age,0)} d``.

### [P2] Mobile branch totals on Category Norms print weights with no unit

- **Where:** `web/src/pages/stock/StockCategoryNorms.jsx:600`
- **Category:** missing-unit
- **Rule:** NUMBERS & UNITS — a bare number for a weight is a violation; every weight carries its unit
- **Evidence:**

```
<span><em>Norm</em>{fmt(bNorm)}</span>
<span><em>Actual</em>{isCovered(branch.id) ? fmt(bAct) : 'No data'}</span>
<span className={…}><em>Diff</em>{isCovered(branch.id) ? diffFmt(bDiff) : 'No data'}</span>
// fmt() defaults to 3dp and these values are grams / carats (meta.unit)
```
- **Fix:** Append the page unit to each value: `{fmt(bNorm)} {meta.unit}` (and the same for Actual/Diff), matching the desktop cell at lines 248/261/279.

### [P2] Slab-drawer Save button changes width while saving

- **Where:** `web/src/pages/stock/StockNorms.jsx:2397`
- **Category:** forked-control
- **Rule:** FORMS — button width must not change while saving
- **Evidence:**

```
{savingSlabs
    ? 'Saving...'
    : (slabDrawer.editing ? 'Save' : `Save ${slabRows.length} Slab${slabRows.length === 1 ? '' : 's'}`)}
```
- **Fix:** Keep the label constant and let AppButton's `loading` prop show the spinner (it already swaps the icon for a spinner): `<AppButton loading={savingSlabs} disabled={savingSlabs}>Save {slabRows.length} Slab…</AppButton>`.

### [P2] Form drawers discard typed data with no confirmation

- **Where:** `web/src/pages/stock/StockNorms.jsx:835`
- **Category:** discard-confirm
- **Rule:** FORMS — unsaved-changes close must raise a discard confirmation
- **Evidence:**

```
const closeProductDrawer = () => { if (!saving) setProductDrawer({ open: false, editing: null }); };
// also closeSlabDrawer (898) and closeAddMfg (1182); FormDrawer.jsx:35 closes on scrim click and
// useModalFocus closes on Escape, both calling onClose directly
```
- **Fix:** Compute a dirty flag per drawer (name/selected/manual, or any slab row non-empty) and route close through a ConfirmDialog ("Discard unsaved changes?") when dirty; pass the same guard to FormDrawer's onClose so Escape and the scrim honour it.

### [P2] Validation does not move focus to the first invalid field

- **Where:** `web/src/pages/stock/StockNorms.jsx:949`
- **Category:** a11y
- **Rule:** FORMS — validation under the field AND focus moves to the first invalid field
- **Evidence:**

```
setSlabErr(errs);
if (Object.keys(errs).length) {
    toast.error('Fill every field (numbers only).');
    return;
}
// same shape in submitProduct (842) and the Add-mode branch (1002-1006)
```
- **Fix:** Keep refs for the slab min/max/avg and product-name inputs and call `.focus()` on the first key present in the error object after `setSlabErr`/`setProductErr`.

### [P2] Save failures in the drawers are toast-only, with no persistent in-form recovery message

- **Where:** `web/src/pages/stock/StockNorms.jsx:965`
- **Category:** missing-state
- **Rule:** FORMS — API error => toast AND a persistent in-form recovery message
- **Evidence:**

```
} catch (err) {
    toast.error(getApiErrorMessage(err, 'Save failed.'));
}
// same at 849 (product edit), 873 (bulk add), 1024 (slab add partial failure), 1202 (MFG add)
```
- **Fix:** Store the message in a `formError` state per drawer and render it inside the drawer body (role="alert") above the fields, keeping the toast as the transient cue.

### [P2] Coverage warning is suppressed when the server reports incomplete coverage without a showroom list

- **Where:** `web/src/pages/stock/components/BelowProductNormSection.jsx:316`
- **Category:** requirement-gap
- **Rule:** BRANCH ROSTER — a branch absent from the snapshot must always be surfaced; an incomplete report must never look complete
- **Evidence:**

```
{coverage && !coverage.complete && missingShowrooms.length > 0 && (
    <div className="stx-alert is-warn" role="status">
        Stock coverage is missing for {fullN(missingShowrooms.length)} showroom(s):
```
- **Fix:** Split the condition: when `!coverage.complete`, always show the warning using the counts (`coveredShowrooms of eligibleShowrooms`) as StockCategory.jsx:683-688 does, and append the names only when `missingShowrooms.length`.

### [P2] Coverage banner dereferences nested payload fields unguarded (render crash risk)

- **Where:** `web/src/pages/stock/components/StockMovementSummary.jsx:85`
- **Category:** missing-state
- **Rule:** STATE PATTERNS — a data region must degrade to its empty/error state, never throw; the same fields are used unguarded in the export at lines 43 and 52
- **Evidence:**

```
<strong>{data.coverage.coveredShowrooms} of {data.coverage.eligibleShowrooms} trading showrooms covered</strong>
<span>{data.coverage.complete ? '…' : `Partial report. Awaiting complete ledger: ${data.coverage.missingShowrooms.map((branch) => branch.code).join(', ')}.`}</span>
```
- **Fix:** Use optional chaining with fallbacks (`data.coverage?.coveredShowrooms ?? 'No data'`, `(data.coverage?.missingShowrooms || []).map(...)`) and render the whole banner only when `data.coverage` exists.

### [P2] CSV/XLSX export handlers have no try/catch — a failure is silent

- **Where:** `web/src/pages/stock/components/StockOrderSummary.jsx:30`
- **Category:** missing-state
- **Rule:** STATE PATTERNS / COPY — a failed user-triggered action must surface a message; other stock exports use try/catch + toast (StockCategory.jsx:560, BelowProductNormSection.jsx:241)
- **Evidence:**

```
const exportReport = () => {
    const allRows = rows.map((row) => ({ ...row, showroom: 'All visible showrooms', asOf: data.asOf }));
    for (const branch of data.branches) for (const [key, label, action] of STATUSES) {
// no try/catch, no toast; StockMovementSummary.exportReport (lines 41-66) is the same
```
- **Fix:** Wrap both export bodies in try/catch with `toast.error(getApiErrorMessage(err, 'Could not download the report.'))`, and guard `data.branches`/`data.counts` with `|| []`/`|| {}`.

### [P2] Drill-down modal builds currency by string concat ("Rs ") and drops the full-value tooltip

- **Where:** `web/src/components/stock/StockDrilldownModal.jsx:191`
- **Category:** hardcoded-token
- **Rule:** NUMBERS & UNITS — Indian formatting via Intl, never manual string concat for currency; abbreviated amounts must carry the FULL value in a title/tooltip
- **Evidence:**

```
<span><em>Stock value</em><strong>Rs {fmtCompact(stockValue)}</strong></span>
// and line 25: if (isStockValueColumn(column)) return `Rs ${fmtN(v, 0)}`;
```
- **Fix:** Use the shared helpers: `<strong title={fullRs(stockValue)}>{compactRs(stockValue)}</strong>` and `fullRs(v)` in fmtCellValue, so the ₹ symbol and en-IN grouping come from numberFormat.js.

### [P2] A failed reload inside the drill-down leaves stale rows with no in-region error or retry

- **Where:** `web/src/components/stock/StockDrilldownModal.jsx:220`
- **Category:** missing-retry
- **Rule:** STATE PATTERNS — a failed request must show a message + Retry in the same container; loading/empty/error/loaded all live together
- **Evidence:**

```
{!busy && loadError && !data && (
    <div className="stock-drill-state" role="alert">
        <p>{loadError}</p>
```
- **Fix:** Render a persistent inline warning whenever `loadError` is set, regardless of `data` (e.g. a `stx-alert is-warn` strip above the table saying the refresh failed and the rows are the last loaded ones, with the Try again button).

### [P2] Fixed 6-row-high scrollbox holds a 15-row operational table

- **Where:** `web/src/styles/stock-pages.css:135`
- **Category:** overflow
- **Rule:** LAYOUT — desktop should be dense but not cramped; a 15-record page must not be clipped into a nested scrollbox (pagination is the scroll mechanism)
- **Evidence:**

```
.stock-dashboard-page .stock-operational-table .app-data-table__content {
    height: calc(var(--control-height-md) * 6);
    overflow: auto;
}
```
- **Fix:** Replace `height` with `min-height` (as the sibling rules at lines 130 and 140 do) and drop `overflow: auto` so all 15 showroom/vendor rows render with the attached pager below.

### [P2] Product sidebar row is a div role="button" with interactive buttons nested inside it

- **Where:** `web/src/pages/stock/StockNorms.jsx:1386`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS / A11Y — real action controls use the shared button; nesting focusable controls inside a role="button" breaks roles and keyboard order
- **Evidence:**

```
<div
    key={p.id}
    role="button"
    tabIndex={0}
    className={`np-item ${p.id === activeId ? 'is-active' : ''}`}
    onClick={() => setActiveId(p.id)}
// …contains the Edit/Delete AppButtons at lines 1414-1423
```
- **Fix:** Make the row a plain container and put the selection affordance on an AppButton (variant="ghost", contentLayout="grid") that wraps only the name/meta block, leaving Edit/Delete as siblings — the same pattern LedgerBranchRow.jsx:221 already uses.

### [P2] Role gate uses a raw role string instead of the shared permission helper

- **Where:** `web/src/pages/stock/components/StockMovementSummary.jsx:99`
- **Category:** permission
- **Rule:** ROLE/PERMISSION — gates come from server capability flags / the centralised permission module, not inline role-string comparisons (permissions.js owns every other stock gate)
- **Evidence:**

```
{user?.role === 'super_admin' && <AppButton variant="text" size="sm" to={`/stock/daily-ledger?date=${data.ledgerDate}`}>Open movement details</AppButton>}
```
- **Fix:** Add `canViewDailyLedger(user)` to web/src/utils/permissions.js (backed by the server capability flag where one exists) and call it here, like `canExportStock(user)` at line 83.

### [P2] Background refresh failure renders a full empty-state block above live data

- **Where:** `web/src/pages/stock/StockCategoryNorms.jsx:504`
- **Category:** missing-state
- **Rule:** STATE PATTERNS — a background refresh failure keeps the loaded data and shows a refreshing/stale hint; the empty state is for an empty region
- **Evidence:**

```
{gridQ.backgroundError && <EntityEmptyState title="Could not refresh category norms" hint="The last loaded snapshot remains visible. Retry to confirm current stock."
    action={<AppButton variant="secondary" onClick={load}>Retry</AppButton>} />}
```
- **Fix:** Swap EntityEmptyState for the inline notice used elsewhere in the area (`<div className="stx-alert is-warn" role="status">… <AppButton variant="text" onClick={load}>Retry</AppButton></div>`, cf. StockCategory.jsx:670 / stock-pages.css .stock-notice).

### [P2] Route guard returns before the component's hooks run

- **Where:** `web/src/pages/stock/StockNorms.jsx:79`
- **Category:** other
- **Rule:** Correctness — a conditional early return before hooks changes hook count between renders (React "rendered fewer hooks than expected" crash when :main changes from a valid to an invalid slug)
- **Evidence:**

```
if (!CAT_META[main]) return <Navigate to="/stock/norms/gold-plain" replace />;
const meta = CAT_META[main];

const { user } = useAuth();
// StockCategoryNorms.jsx:56 has the identical pattern
```
- **Fix:** Compute `const valid = !!CAT_META[main]` first, run all hooks unconditionally, and return the `<Navigate>` after them (or move the guard into the route definition).

### [P2] Raw HTTP status codes shown in ledger error copy

- **Where:** `web/src/pages/stock/DailyLedgerDashboard.jsx:163`
- **Category:** copy
- **Rule:** COPY — blame-free errors, no raw API errors/status codes shown to users
- **Evidence:**

```
: `Export failed (HTTP ${res.status}).`);
// and line 138 `throw new Error(`HTTP ${res.status}`)` which surfaces through
// toast.error(ledgerQ.error) (149) and hint={error} (257)
```
- **Fix:** Map statuses to sentences with `getApiErrorMessage`/STATUS_FALLBACKS (errorText.js already has 400-504 copy) and keep the code out of the visible string; the thrown Error message should not be rendered at all.

### [P2] Ledger category colours duplicated as hex !important, overriding the JSX palette

- **Where:** `web/src/styles/stock-pages.css:455`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — no hardcoded hex outside a token definition; one source of truth per colour (position-based nth-child colouring also decouples colour from category identity)
- **Evidence:**

```
.stx .ledger-cat-grid .ledger-cat-cell:nth-child(1) { --ledger-cat-color: #f59e0b !important; }
.stx .ledger-cat-grid .ledger-cat-cell:nth-child(2) { --ledger-cat-color: #06b6d4 !important; }
…
.stx .ledger-cat-cell__dot { background: var(--ledger-cat-color) !important; }
// LedgerBranchRow.jsx:46-49 sets --ledger-cat-color from CAT_META (var(--gold-deep)/--sapphire/--ruby) and
// line 130 sets the dot background inline — both are dead under these !important rules
```
- **Fix:** Delete the nth-child block and the dot `!important`, and let CAT_META's token values (already `var(--gold-deep)` etc.) flow through `--ledger-cat-color`; if the palette must change, change the tokens.

### [P2] Hardcoded px, font-size and spacing in JSX inline styles across the norms drawers

- **Where:** `web/src/pages/stock/StockNorms.jsx:2290`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — no hardcoded px/rem/font-size in inline styles; use --space-*/--fs-* tokens
- **Evidence:**

```
style={{ padding: '11px 22px', fontSize: 12 }}
// also 2266 style={{ marginTop: 12, padding: '11px 18px' }}, 2205 style={{ fontSize: 11 }},
// 2339-2342 / 2455-2461 / 2520-2526 / 2579-2582 { marginTop: 8|10, fontSize: 11, lineHeight: 1.5 },
// 2294, 2390, 2395, 2516, 2558, 2562 identical padding/fontSize pairs
```
- **Fix:** Delete the inline styles and let AppButton's `size` prop own its padding; give the helper paragraphs a class (e.g. `.norms-drawer-hint`) in stock-pages.css using `var(--space-2)`, `var(--fs-caption)`, `var(--line-height-body)`.

### [P2] Ledger KPI weights render a missing weight as "0.000 g" while the table beside them renders "—"

- **Where:** `web/src/pages/stock/DailyLedgerDashboard.jsx:283`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS — MISSING IS NOT ZERO for a per-source metric
- **Evidence:**

```
sub={`${fmtWt(totals.open_net_weight)} g at day start`}
// fmtWt = fullN(v, 3) → Number(v || 0); compare the flows table which guards properly:
// w = (k) => (totals?.[k] === undefined || totals?.[k] === null) ? null : Number(totals[k])  (line 195)
// and renders {f.wt == null ? '—' : `${fmtWt(Math.abs(f.wt))} g`} (line 360)
```
- **Fix:** Reuse the existing `w()` guard for the three KPI subs (open_net_weight, unknown_out_weight, close_net_weight) and print "No data" when null instead of 0.000 g.

### [P3] Negative differences use an ASCII hyphen, not the minus sign

- **Where:** `web/src/pages/stock/StockNorms.jsx:598`
- **Category:** copy
- **Rule:** NUMBERS & UNITS — negative numbers use the minus sign U+2212, not a hyphen
- **Evidence:**

```
const diffFmt   = (d) => d > 0 ? `+${fmtN(d)}` : fmtN(d);
// fmtN → toLocaleString('en-IN') emits U+002D; StockCategoryNorms.jsx:49 has the same shape,
// while both files use U+2212 in their tooltips ("Actual stock pcs − Norm pcs")
```
- **Fix:** Format the magnitude and prepend the sign explicitly: `d > 0 ? `+${fmtN(d)}` : d < 0 ? `−${fmtN(Math.abs(d))}` : fmtN(0)`.

### [P3] "No showrooms match" quotes an empty search when the filter, not the search, emptied the list

- **Where:** `web/src/pages/stock/DailyLedgerDashboard.jsx:408`
- **Category:** copy
- **Rule:** COPY — empty states need a friendly headline plus the likely next action, matched to the actual cause
- **Evidence:**

```
{Number(data?.total) === 0 && (
    <div className="sov-empty">No showrooms match “{branchSearch.trim()}”.</div>
)}
```
- **Fix:** Branch the copy: with a search term keep the quoted phrase; otherwise say "No showroom movement for this date and category" plus a hint to clear the branch/category filter.

### [P3] "No data pcs" reads as a broken sentence in the movement summary

- **Where:** `web/src/pages/stock/components/StockMovementSummary.jsx:87`
- **Category:** copy
- **Rule:** COPY / NUMBERS & UNITS — the unit must attach to a number, and copy must stay readable when data is missing
- **Evidence:**

```
{totals && <span>Opening {pieces(totals.open_pcs)} → closing {pieces(totals.close_pcs)} pcs. Net change {pieces(…)} pcs.</span>}
// pieces() returns the string 'No data' when the value is null (line 12); also 93, 95-98
```
- **Fix:** Move the unit inside the helper (`pieces(v, 'pcs')` → `No data` or `1,234 pcs`) so the " pcs" suffix is not appended to the "No data" label.

### [P3] Anomaly summary line states quantities without their unit

- **Where:** `web/src/pages/stock/ledger/LedgerAnomaliesCard.jsx:179`
- **Category:** missing-unit
- **Rule:** NUMBERS & UNITS — quantities carry their unit (pcs for pieces); the section hints below do say "pcs"
- **Evidence:**

```
? `Today's anomalies: ${fullN(unknownPcs)} unknown · ${fullN(sameDayPcs)} same-day · ${fullN(orphanPcs)} orphan · ${fullN(reconFails)} recon-fail`
```
- **Fix:** Add the unit to the piece counts: `${fullN(unknownPcs)} pcs unknown · …`, leaving recon-fail as a count of failures.

### [P3] Page-local SVG icon glyphs instead of extending the shared Icons module

- **Where:** `web/src/pages/stock/ledger/LedgerAnomaliesCard.jsx:14`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS — ui/Icons is canonical; extend the shared set rather than forking a page-local variant
- **Evidence:**

```
/* Inline warning icon — Icons.jsx has no IconWarning yet and adding a token-system icon is a design-system change. */
const WarnGlyph = ({ size = 16 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" …
```
- **Fix:** Add IconWarning/IconCheck to web/src/components/ui/Icons.jsx and import them here, deleting both local glyph components.

### [P3] Tooltip contradicts the visible "No data" value in norms cells

- **Where:** `web/src/pages/stock/StockNorms.jsx:705`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS — an uncovered branch must read as "No data" everywhere, including the accessible/tooltip text
- **Evidence:**

```
<span className="ng-row-value ng-stack-actwt"
      title={`Current stock ${wtLabel.toLowerCase()} = ${fmtD(actWeight, 3)} ${unit}`}>
    {covered ? `${fmtD(actWeight, 2)} ${unit}` : 'No data'}
```
- **Fix:** Make the title conditional on `covered`, e.g. `title={covered ? `Current stock … = ${fmtD(actWeight,3)} ${unit}` : `No stock snapshot captured for ${branch?.code || 'this showroom'} on this date.`}`.

### [P3] Icon-only hide control has no accessible name beyond title

- **Where:** `web/src/pages/stock/StockCategoryNorms.jsx:665`
- **Category:** a11y
- **Rule:** A11Y — icon-only controls need an accessible name (every other icon-only control in the area passes aria-label)
- **Evidence:**

```
<AppButton variant="ghost" size="sm" type="button"
        className="cn-hide-btn"
        onClick={() => toggleHide(p)}
        title="Hide from matrix (kept in 'Show hidden' panel)">
    <IconEyeOff size={11}/>
```
- **Fix:** Add `aria-label={`Hide ${p.name} from the matrix`}` alongside the title.

### [P3] Cancel / close controls are typed as submit buttons

- **Where:** `web/src/pages/stock/StockNorms.jsx:2289`
- **Category:** forked-control
- **Rule:** FORMS — a cancel/close control must not be a submit control (it only survives today because FormDrawer renders the footer outside the <form>)
- **Evidence:**

```
<AppButton variant="ghost" size="sm" type="submit" className="btn btn-ghost" onClick={closeProductDrawer}
// also 2388 (slab Cancel), 2557 (MFG Cancel) and 2265 ("Add First Product", outside any form)
```
- **Fix:** Drop `type="submit"` from these four buttons (AppButton already defaults to `type="button"`), keeping submit only on the actual save action.

### [P3] Mobile anomaly row declares grid-template-areas its children never claim

- **Where:** `web/src/styles/daily-ledger.css:621`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — mobile layout rules must actually apply; the primary action should span the card width
- **Evidence:**

```
.ledger-anomalies-row {
    grid-template-columns: 1fr auto;
    grid-template-areas:
        "main value"
        "action action";
// none of .ledger-anomalies-row__id/__value/__action set grid-area, so auto-placement wins and the
// action cell occupies column 1 instead of spanning the row
```
- **Fix:** Assign the areas (`__id { grid-area: main } __value { grid-area: value } __action { grid-area: action; justify-self: stretch }`) or drop the template-areas and use `grid-column: 1 / -1` on the action.

### [P3] Header counts print 0 products / 0 branches while the grid is still loading

- **Where:** `web/src/pages/stock/StockCategoryNorms.jsx:444`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS — MISSING IS NOT ZERO; a not-yet-loaded count must not read as a real zero
- **Evidence:**

```
{grid?.products?.length || 0} {normType === 'mfg_type' ? 'MFG types' : 'products'}
{' '}· {grid?.branches?.length || 0} branches · unit <b>{meta.unit}</b>
// StockNorms.jsx:1450 has the same `|| 0` pair
```
- **Fix:** Render an em-dash/skeleton until the grid resolves: `{grid ? grid.products.length : '—'} products · {grid ? grid.branches.length : '—'} branches`.

**Already satisfied in this area (17):**

- EVERY weight/qty carries its unit in the main stock tables, with the right unit per context: StockCategory.jsx:803/872/941/1099 (`{fullN(r.weight, 2)} {unit}` where unit = 'ct' for diamond via StockCategory.jsx:287), StockDashboard.jsx:454 (`stockNumber(row, 'weight', ` ${row.unit}`)` — backend supplies per-category unit, insights.service.js:550-566), StockDashboard.jsx:180 (dead-by-category tooltip carries g/ct), StockCategoryNorms.jsx:248/261/279/292 (`{fmt(v,3)} {unit}`), StockNorms.jsx:335/441/449/703/719/752/763 (metricValueText / salesLine / KPI weights), BelowProductNormSection.jsx:220/226/364 (unit in the column header and mobile label), LedgerBranchRow.jsx:132/165-166 (per-category unit label g/ct).
- A branch present in the roster but missing from the snapshot renders as a coverage row, never dropped and never 0 — Stock Overview: StockDashboard.jsx:88-96 (`covered()`/`coverageLabel()` → 'Not trading yet' / 'Before opening' / 'No data' for pieces, value, ages) and StockDashboard.jsx:495 (explicit snapshot-coverage notice listing the missing showrooms); Category page: StockCategory.jsx:997-1015 (every cell falls back to 'No data' / 'Not trading' / 'Before opening') and StockCategory.jsx:683-688 (partial-coverage banner with covered/eligible counts); Product Norms: StockNorms.jsx:320 + 692/707/744-748 (ACTUAL PCS, ACTUAL WEIGHT and DIFFERENCE all render 'No data' with an explanatory title, and suggestNorm refuses to advise at 485-492); Category Norms: StockCategoryNorms.jsx:256/272/601-602; Daily Stock Summary: StockMovementSummary.jsx:13-14 + 54-55 (uncovered branch row kept with a status, exported as 'Incomplete').
- No `?? 0` / `|| 0` on a displayed per-branch metric in the overview and summary regions: StockDashboard.jsx:91-96 and StockMovementSummary.jsx:12 both return the 'No data' label for null before any Number() coercion; StockMovementSummary.jsx:87 even null-guards the derived net change.
- Canonical pagination everywhere, 15 records/page from the single constant: PAGINATION_PAGE_SIZE = 15 (constants/pagination.js:7) is used by StockDashboard.jsx:252-263, StockCategory.jsx:299-342, BelowProductNormSection.jsx:159-163, DailyLedgerDashboard.jsx:129, StockMovementSummary.jsx:79, StockDrilldownModal.jsx:87 and useClientPager.js:28; footers are the shared AppPagination attached under their table (StockCategory.jsx:823/892/957/1049/1117, DailyLedgerDashboard.jsx:377, StockNorms.jsx:1430) or AppDataTable's own `pagination` prop (StockDashboard.jsx:544/556, BelowProductNormSection.jsx:335, StockMovementSummary.jsx:107). No numbered/ellipsis pager and no page-size selector anywhere in the area.
- No native dialogs: grep for window.confirm/alert/prompt across web/src/pages/stock and web/src/components/stock returns nothing; deletions go through the app-owned ConfirmDialog (StockNorms.jsx:2535-2547) with a busy-gated cancel.
- No raw action controls: grep for `<button`, `<select`, `<input` and `type="date"` across the assigned files returns nothing — every control is AppButton / AppInput / AppTextarea / AppDropdown / AppSearchBar / SearchableSelect / AppDatePicker (e.g. StockDashboard.jsx:487, StockCategory.jsx:634, StockNorms.jsx:1499, DailyLedgerDashboard.jsx:234).
- No z-index literals in stock-pages.css, daily-ledger.css, norm-procurement.css or any assigned JSX (grep clean).
- Oswald-only typography: the three assigned stylesheets contain no font-family literal — every declaration is `var(--font)` (stock-pages.css:191/220/250/375, daily-ledger.css:33/148/195, norm-procurement.css inherits), and theme.css:121 defines `--font: var(--font-sans)`.
- Modal/drawer a11y is handled by the shared hook: StockDrilldownModal.jsx:58 and FormDrawer.jsx:29 both call useModalFocus, which traps focus, isolates the background with inert, closes on Escape and restores focus to the captured trigger (useModalFocus.js:35-60); the drill-down is a proper role="dialog" aria-modal with aria-labelledby (StockDrilldownModal.jsx:165) and an accessible close control (171-180).
- Expanders are accessible: LedgerBranchRow.jsx:221-241 and LedgerAnomaliesCard.jsx:166-187 use AppButton with aria-expanded + aria-controls pointing at the animated body id; StockMovementSummary.jsx:102-104 and StockNorms.jsx:1649/1897/1930/1999 do the same.
- Tables get a mobile card path via the shared component: StockDashboard.jsx:467-477 and 526-530, BelowProductNormSection.jsx:343-372, StockMovementSummary.jsx:93 and 106, StockOrderSummary.jsx:53 all pass `mobileCard` to AppDataTable; the norms matrices swap to purpose-built card views (StockNorms.jsx:1626-1719, StockCategoryNorms.jsx:566-637) with the table display:none under 720px (globals.css:7385).
- The wide norms matrix scrolls inside its own container rather than the body: shared.css:4593-4603 gives `.stock-matrix-page .norms-grid-wrap { overflow-x: auto }` with `.norms-grid { min-width: max-content }`, and both pages carry the `stock-matrix-page` root class (StockNorms.jsx:1312, StockCategoryNorms.jsx:437).
- Every data-fetching region offers a message + Retry instead of an infinite spinner: StockDashboard.jsx:500/524/542/554, StockCategory.jsx:655-664/780-781/846-847/915-916/980-981/1072-1073/1146-1147, BelowProductNormSection.jsx:329-330, StockMovementSummary.jsx:91, StockOrderSummary.jsx:51, DailyLedgerDashboard.jsx:254-268, StockCategoryNorms.jsx:508-518, StockNorms.jsx:1376-1377/1612-1613/1857-1858, StockDrilldownModal.jsx:220-227.
- Background refresh keeps loaded data and shows a stale-data hint rather than a skeleton: StockDashboard.jsx:497/540/552 with `refreshing={busyBr && !!br}` on AppDataTable (541-542), BelowProductNormSection.jsx:310-314 plus `refreshing={reportQuery.isFetching && !reportQuery.loading}` (328), StockMovementSummary.jsx:89, StockOrderSummary.jsx:49, StockCategory.jsx:844/913/978/1070, DailyLedgerDashboard.jsx:245.
- Abbreviated money carries the full value in a tooltip: StockDashboard.jsx:96 (`title={fullRs(row.value)}` with compactRs), 503-505 (KPI titles), 531 (table total), StockCategory.jsx:804/867/936/1100, BelowProductNormSection.jsx:82 and 288, StockMovementSummary.jsx:12 / StockOrderSummary.jsx:16 (`title={fullN(value)}` on the compact count).
- Percentages are one decimal through the shared helpers (`formatPct`, `fullN(x, 1)`): StockDashboard.jsx:104/125/182/505, StockCategory.jsx:93/141/807/1006.
- Long text truncates with an accessible full value: StockDashboard.jsx:460/468 (`title={row.name}` + stock-pages.css:112-116 ellipsis), StockCategory.jsx:865/934/1004/1090-1097, BelowProductNormSection.jsx:185-187, daily-ledger.css:77-97 and 218-225 (ellipsis on branch/category names).

**Notes:** Cross-file issues that govern my pages but live outside the files I was assigned (flagging so the owner of those files can act, not counted as my findings):\n\n1. web/src/hooks/useApiQuery.js:35-36 is the ROOT of the raw-error finding: `error: (r.error && r.data == null) ? (r.error.message || 'Request failed') : null`. It returns the unsanitised axios/Error message, so every page that renders `error`/`backgroundError` verbatim leaks \"Request failed with status code 500\". Fixing it there (run the message through getApiErrorMessage/cleanUiText) repairs StockCategory, BelowProductNormSection, StockCategoryNorms and DailyLedgerDashboard at once.\n\n2. web/src/styles/globals.css:7316-7325 (and the duplicate inside the <=720px block) force the norms-page toolbar controls to 42px: `width: 42px !important; height: 42px; min-height: 42px;` — below the 44px requirement (theme.css:182 `--touch-target-min: 2.75rem`). Same block at globals.css:5831-5836 uses a hardcoded `grid-template-columns: 140px repeat(4, 42px) minmax(0, 1fr) !important`, which is exactly the fixed-column-count pattern the rulebook forbids. This is what StockNorms/StockCategoryNorms render into on mobile.\n\n3. web/src/utils/numberFormat.js:26-30 `compactN` builds negative values with an ASCII hyphen (`const sign = num < 0 ? '-' : ''`), so any negative money anywhere in the app breaks the U+2212 rule; `fullN` = `Number(value || 0)` is also the reason several stock call sites turn null into 0 (the call sites I reported are the ones that do not guard before calling it).\n\n4. web/src/components/ui/FormDrawer.jsx has no dirty/discard hook at all — its scrim click (line 35) and useModalFocus's Escape both call `onClose` directly. My StockNorms discard-confirmation finding cannot be fixed cleanly without either a page-level guard or a new `confirmClose`/`dirty` prop on the shared drawer; worth deciding centrally since every page with a FormDrawer has the same hole.\n\n5. Not a defect, but a stale comment worth correcting: StockNorms.jsx:313-319 claims \"Missing coverage data at all (older API) degrades to 'covered'\". It does not — utils/stockNormProcurement.js:29-33 returns false when `grid.coverage` is absent, so an older payload would blank every ACTUAL/DIFFERENCE cell to \"No data\". The current backend always sends the map (norm.service.js:1092/1513/1855), so behaviour is safe today; only the comment is wrong (and it errs in the safe direction).\n\n6. StockCategoryNorms.jsx carries dead editing machinery — `saving` (69), `dirty`/`setNorm`/`getNorm`/`numericNorm` (70, 136-156), `editing`/`effectiveEdit` (74, 89), `dirtyCount` (365) and `onSave` (417-434) are never reachable from the render, because the Edit/Cancel/Save cluster was deliberately removed (comment at 492-494). Safe to delete; I did not file it as a finding since no UI rule is broken.\n\n7. StockDashboard.jsx:131-134 / MetricSplit.jsx:20-23: an age-mix cell with no data renders the component's default `—` rather than the page's \"No data\" wording used by the sibling cells. Not zero-for-missing, so I left it out of findings, but passing `emptyText=\"No data\"` would make the row read consistently.


## Home / Founder Dashboard (web/src/pages/Dashboard.jsx, web/src/pages/dashboard/FounderCustomerInsights.jsx, web/src/pages/dashboard/founder-customer-insights.css, web/src/styles/dashboard.css)

26 findings.

### [P1] Per-showroom coverage gate is dead code, so an unavailable sales source renders as Rs 0

- **Where:** `web/src/pages/Dashboard.jsx:271`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO / BRANCH ROSTER: absent per-branch data must render "No data", never 0; never fabricate a metric.
- **Evidence:**

```
coverage: s.coverage,   // Dashboard.jsx:271
const missing = row.coverage === false || head?.coverage === false;   // Dashboard.jsx:360
if (!head || head.pending || head.coverage === false || row.coverage === false) return null;   // Dashboard.jsx:64
```
- **Fix:** Have /targets/dashboard emit coverage per store and per head (derive it from `has_actuals` / whether storeAchievement returned a row) and stop coalescing the actual to 0 in targets.service.js:1780-1781. Until the field exists, gate on `head.actual == null` and render 'No data' rather than trusting a 0 that the service manufactured.

### [P1] House sale total and achievement % sum per-branch metrics with `|| 0` and no coverage gate

- **Where:** `web/src/pages/Dashboard.jsx:249`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO: `|| 0` on a per-branch metric before display is a bug unless the accumulator is separately coverage-gated. The result is displayed as a headline amount and achievement % at Dashboard.jsx:536 and :539.
- **Evidence:**

```
for (const s of stores) {
    target += Number(s.heads?.sale?.target) || 0;
    actual += Number(s.heads?.sale?.actual) || 0;
}
return { target, actual, pct: target > 0 ? (actual / target) * 100 : null };
```
- **Fix:** Count covered vs visible branches while summing (`const missingSale = stores.filter(s => !hasNumber(s.heads?.sale?.actual)).length`) and return it from the memo; when missingSale > 0 suppress `pct` (render '—') and extend the note at Dashboard.jsx:543-546, which today only discloses missing TARGETS, to disclose missing ACTUALS too.

### [P1] Showroom rows are not expandable - AppDataTable never receives renderExpandedRow

- **Where:** `web/src/pages/Dashboard.jsx:578`
- **Category:** requirement-gap
- **Rule:** Owner requirement 8: showroom rows must be expandable revealing total jewellery sale, category-wise sale, Kitty value, bills, pieces, targets, achievement percentage.
- **Evidence:**

```
<AppDataTable
    className="dbx-target-table"
    columns={storeColumns}
    rows={storePager.pageRows}
    getRowId={(row) => row.id ?? row.code}
    ... loading / error / onRetry / emptyTitle / minRows / pagination / mobileCard ...
/>   // no expanded, no onExpandedChange, no renderExpandedRow
```
- **Owner requirement:** 8
- **Fix:** Add `expanded` / `onExpandedChange` / `renderExpandedRow` exactly as FounderCustomerInsights.jsx:236 already does. Absent sub-fields that the expansion must add: per-showroom BILLS, per-showroom PIECES, and the OTHER/remaining category sale. Total jewellery sale, Diamond, Antique/PJWS, Kitty value, targets and achievement % already exist in metricCell (Dashboard.jsx:397-410) and can be reused inside the panel. Bills/pieces need a per-branch source (salesApi.dailyShowrooms or a branch breakdown on /sales/pulse); /targets/dashboard carries neither.

### [P1] Category heads show no pieces, and there is no OTHER category head at all

- **Where:** `web/src/pages/Dashboard.jsx:54`
- **Category:** requirement-gap
- **Rule:** Owner requirement 5: for Diamond, Antique/PJWS and OTHER categories show value, pieces, share/ratio, target vs achievement, and showroom contribution.
- **Evidence:**

```
const SHOWROOM_METRICS = [
    { key: 'sale', label: 'Sale' },
    { key: 'diamond', label: 'Diamond' },
    { key: 'antique', label: 'Antique / PJWS' },
    { key: 'kitty', label: 'Kitty' },
];
```
- **Owner requirement:** 5
- **Fix:** Of the five required facets: for Diamond and Antique/PJWS only PIECES is missing (metricCell at Dashboard.jsx:397-410 renders actual, ratio, target, achievement and the rows are per showroom). For OTHER categories ALL FIVE are missing - the head does not exist in SHOWROOM_METRICS, and targets.heads only defines sale/diamond/antique/kitty/collection (targets.service.js:2059). Add an `other` metric fed by (total sale - diamond - antique) with its own pieces count, and add a `pieces` line to each category cell. Note dashboard.css:264-265 hardcodes the column widths to exactly 4 metrics and will need changing with it.

### [P2] Founder showroom selector is single-select, not multi-select

- **Where:** `web/src/pages/dashboard/FounderCustomerInsights.jsx:186`
- **Category:** requirement-gap
- **Rule:** Owner requirement 6: showroom selector must be searchable AND multi-select. `searchable` is present, `multiple` is not.
- **Evidence:**

```
<AppDropdown label="Showroom" value={branchId} options={branchOptions} onChange={setBranchId}
    allowClear={false} searchable loading={initialLoading && !branches.length} />
```
- **Owner requirement:** 6
- **Fix:** Add `multiple`, hold an array in state, and derive `params.branchId` as a comma-joined list (the MIS query already accepts an int[] branch filter - customerMis.service.js:$4::int[]). Mirror Dashboard.jsx:566-571, which does this correctly for the same roster.

### [P2] Founder dashboard shows no category contribution and no conversion ratios

- **Where:** `web/src/pages/dashboard/FounderCustomerInsights.jsx:202`
- **Category:** requirement-gap
- **Rule:** Owner requirement 9: founder dashboard must show buyers, new registrations, Kitty accounts, new vs existing customers, returns, showroom contribution, category contribution, conversion ratios, source coverage.
- **Evidence:**

```
<div className="founder-insights__metrics">
    <Metric label="Buyers" ... />
    <Metric label="Net customer sales" ... />
    <Metric label="New registrations" ... />
    <Metric label="New Kitty accounts" ... />
</div>
```
- **Owner requirement:** 9
- **Fix:** Two gaps. (a) CATEGORY CONTRIBUTION: neither showroomColumns (:151-159) nor renderShowroomDetails (:160-175) carries any Diamond / Antique-PJWS / Other split; add a category row to the expansion or a category contribution section. (b) CONVERSION RATIOS: none are rendered. `summary.total` (customers in scope), `summary.bill_count` and `summary.kitty_active_accounts` are already in the payload (customerMis.service.js:219, 226, 236) and unused, so directory->buyer conversion and bills-per-buyer can be shown without any new source. Keep the honest walk-in disclosure at :214 - visit-based conversion genuinely has no source. Also note only NEW Kitty accounts are shown; `kitty_active_accounts` / `kitty_customers` are never displayed, so 'Kitty accounts' is only half met.

### [P2] variant="text" is not a defined AppButton variant - the founder Retry control renders with UA default styling

- **Where:** `web/src/pages/dashboard/FounderCustomerInsights.jsx:194`
- **Category:** forked-control
- **Rule:** Shared components are canonical and must be theme-aware; a variant with no stylesheet is an undeclared fork. `grep -rc "button--text"` returns 0 across app-button.css, shared.css, globals.css, responsive-system.css and crm-pages.css.
- **Evidence:**

```
<AppButton variant="text" onClick={report.refetch} disabled={report.isFetching}>Retry</AppButton>
```
- **Fix:** The rendered class list is `app-button app-button--text app-button--sm` and base .app-button (shared.css:80-101) sets no background or color, so a <button> falls back to the browser's buttonface grey and ignores the dark palette. Either add `.app-button--text` to web/src/components/shared/app-button.css (transparent background, --color-primary label, token focus ring) or change these three sites to variant="ghost". Also at :140 and :232 in this file; 19 call sites app-wide, so the fix belongs in app-button.css.

### [P2] 38-line page-local fork of the shared SearchableSelect mobile panel, incl. 12 !important and a re-declared touch target

- **Where:** `web/src/styles/dashboard.css:436`
- **Category:** forked-control
- **Rule:** Extend shared components with a prop; never fork. Touch targets >= 44px are a component responsibility, not a page override.
- **Evidence:**

```
.dbx-showroom-filters .app-filter-drawer .ss-panel {
    /* Override legacy global mobile popup positioning inside this drawer. */
    position: static !important;
    inset: auto !important;
    ...
    max-height: calc(var(--control-height-md) * 7) !important;
}
...
.dbx-showroom-filters .ss.is-multi .ss-opt { min-height: var(--touch-target); }
```
- **Fix:** Add an in-drawer/inline presentation to SearchableSelect (a `.ss--inline` class or an `anchored={false}` prop) and move the touch sizing into web/src/components/ui/searchable-select.css. This matters beyond this page: globals.css:7119 sets `.ss.is-multi .ss-search input { min-height: 42px }` - under the 44px minimum - and only .dbx-showroom-filters patches it, so every other filter drawer with a multi-select is still short.

### [P2] Quick links use a hardcoded 4-column grid: labels clip on mobile with a tooltip that shows the wrong text

- **Where:** `web/src/styles/dashboard.css:393`
- **Category:** fixed-grid
- **Rule:** Grids must use repeat(auto-fit, minmax(...)) or ResponsiveGrid - never a hardcoded column count. Long text must truncate with a tooltip or accessible full text. Desktop must not leave large dead space.
- **Evidence:**

```
.dbx-links {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--space-2) var(--space-4);
}
```
- **Fix:** Nine links in a 4-column grid leave a 3-cell gap on the last desktop row; at 360px the mobile override (dashboard.css:479, repeat(2,...)) leaves ~90px of label width while `.dbx-quick-link .app-button__label` (dashboard.css:407-412) sets overflow:hidden + text-overflow:ellipsis and inherits white-space:nowrap from .app-button, so 'Target vs Achievement' and 'RSO Incentive (Rs)' clip. The title is the description, not the label (Dashboard.jsx:622 `title={link.desc}`), so hovering never reveals the clipped label. Use `repeat(auto-fit, minmax(11rem, 1fr))`, drop the mobile override, and set `title={`${link.label} — ${link.desc}`}`.

### [P2] Desktop workspace is locked to one column, so Quick Access is a full-width strip and >=1280px has no second column

- **Where:** `web/src/styles/dashboard.css:115`
- **Category:** desktop-density
- **Rule:** Desktop: dense. Do NOT leave large right-side empty space where another column/card fits.
- **Evidence:**

```
/* The operational report leads; shortcuts follow it at every breakpoint. */
.dbx-workspace {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-items: start;
    gap: var(--space-6);
}
```
- **Fix:** The markup already declares the sidebar (`<aside className="dbx-quick-access" aria-label="Quick access">` at Dashboard.jsx:616) and the grid is a two-column scaffold that never materialises, so at 1440px nine short links occupy a ~1360px card with a mostly empty third row. Add `@media (min-width: 80rem) { .dbx-workspace { grid-template-columns: minmax(0, 1fr) minmax(16rem, 20rem); } .dbx-links { grid-template-columns: minmax(0, 1fr); } }`.

### [P2] Expandable showroom table is trapped in a fixed 10-row-high scroll box, so expansions open inside a nested scroller

- **Where:** `web/src/pages/dashboard/founder-customer-insights.css:75`
- **Category:** overflow
- **Rule:** Pagination footer must be attached to a readable table; revealed detail must be reachable without a second scrollbar. --control-height-md is 2.75rem (theme.css:180) = 440px for a page of 15 rows (FounderCustomerInsights.jsx:234 minRows={15}, useClientPager page size 15).
- **Evidence:**

```
.founder-insights__showrooms > .app-data-table__content {
    height: calc(var(--control-height-md) * 10);
    min-height: calc(var(--control-height-md) * 10);
    overflow: auto;
    scrollbar-gutter: stable;
}
```
- **Fix:** Each showroom row carries a 2-3 line identity cell (FounderCustomerInsights.jsx:149-150), so 15 rows exceed 1000px inside a 440px box; an expanded panel (a 9-fact dl + two notes + a button, :160-175) then renders inside that scroller. Replace `height` with `min-height` only, or drop the fixed height whenever `expanded.size > 0`.

### [P2] Target table is a 528px scroll box for a 15-row page, so ~6 of 15 rows are visible above the attached pager

- **Where:** `web/src/styles/dashboard.css:304`
- **Category:** overflow
- **Rule:** Canonical AppPagination footer attached below its table at 15 records/page; a nested vertical scrollbar inside the paginated region double-pages the list.
- **Evidence:**

```
.dbx-target-table .app-data-table__content {
    height: calc(var(--control-height-md) * 12);
    min-height: calc(var(--control-height-md) * 12);
    overflow-y: auto;
}
```
- **Fix:** 12 * 2.75rem = 528px, while every row is a three-line dbx-metric-cell (Dashboard.jsx:397-410) of roughly 80-90px, so a full 15-row page needs ~1250px. Change `height` to `min-height` only and let PageContainer scroll, keeping the pagination footer attached.

### [P2] Compact rupee amounts in the KPI sub-line carry no full-value tooltip

- **Where:** `web/src/pages/dashboard/FounderCustomerInsights.jsx:206`
- **Category:** missing-tooltip
- **Rule:** Large amounts abbreviated in the cell, FULL value in title/tooltip. `money(value, compact = true)` (line 68) returns COMPACT_MONEY, and neither call passes compact=false nor wraps the output in a titled element.
- **Evidence:**

```
sub={<><span>Gross {money(summary.gross_sales)} · Returns on bills {money(summary.return_value)}</span><span>{financialStatus(summary.financial_coverage_complete)}</span></>}
```
- **Fix:** Use the component that already pairs compact text with a full-value title: `<Money value={summary.gross_sales} />` and `<Money value={summary.return_value} />` (defined at line 78).

### [P2] Hard-error notice tells the user to retry but has no Retry control, and the four KPI cards show "No data" instead of an error

- **Where:** `web/src/pages/dashboard/FounderCustomerInsights.jsx:195`
- **Category:** missing-retry
- **Rule:** A failed request must show a message AND Retry, in the same container as the region it describes. The background-error branch immediately above (:193-194) does include a Retry button; the hard-failure branch does not.
- **Evidence:**

```
{error && <p className="founder-insights__notice" role="alert">{error}</p>}
```
- **Fix:** On failure `initialLoading` is false (`!data && report.isFetching` with isFetching false), so the metrics at :203-210 each render `count(undefined)` = 'No data' with no indication the request failed. Render the same control in the error notice: `{error && <div className="founder-insights__notice" role="alert"><span>{error}</span><AppButton variant="ghost" onClick={report.refetch} loading={report.isFetching}>Retry</AppButton></div>}`.

### [P3] Negative percentages use a hyphen in the achievement cell while the ratio in the same cell uses U+2212

- **Where:** `web/src/pages/Dashboard.jsx:395`
- **Category:** copy
- **Rule:** Negative numbers use the minus sign U+2212, not a hyphen. compactN/formatPct emit '-' (numberFormat.js:24, :63) and only two of five call sites in this file substitute it.
- **Evidence:**

```
return <span className="dbx-number">{value}</span>;   // Dashboard.jsx:395, value from percentage(head.achievement_pct)
// vs, two lines of the same cell above:
<span className="dbx-value-secondary">{ratio == null ? 'Ratio —' : `${percentage(ratio).replace('-', '−')} of sale`}</span>   // Dashboard.jsx:366
```
- **Fix:** Move the substitution into the page's `percentage`/`amount` helpers (Dashboard.jsx:40-43) instead of at call sites, so Dashboard.jsx:395, :539 and :610 and every amount() output are covered. The existing `.replace('-', '−')` at :366 and :468 then becomes redundant.

### [P3] Every showroom without a target renders the string "— achieved"

- **Where:** `web/src/pages/Dashboard.jsx:408`
- **Category:** copy
- **Rule:** Blame-free, sensible copy; a unit label must not be appended to an unavailable value. achievementCell returns '—' whenever the head has no configured target (Dashboard.jsx:393-394) and kittyAchievement does the same (:51). `.dbx-achieved-label` has no rule in dashboard.css (0 matches), so the word is always visible.
- **Evidence:**

```
<dd>{achievementCell(row, metric.key)}<span className="dbx-achieved-label"> achieved</span></dd>
```
- **Fix:** Render the label only for a real percentage: `{value !== '—' && <span className="dbx-achieved-label"> achieved</span>}`, or return the label from achievementCell alongside the value.

### [P3] Local const shadows the global `window` for the rest of the component

- **Where:** `web/src/pages/Dashboard.jsx:328`
- **Category:** other
- **Rule:** Correctness hazard: any later use of window.matchMedia / requestAnimationFrame inside Dashboard would resolve to the sales-period object and throw.
- **Evidence:**

```
const window = pulse?.thisMtd?.window;
```
- **Fix:** Rename to `salesWindow` and update the two uses at Dashboard.jsx:329-330.

### [P3] Table drops the shared minimum width and hardcodes percentage widths tied to exactly four metrics

- **Where:** `web/src/styles/dashboard.css:257`
- **Category:** mobile-layout
- **Rule:** Tablet 768-1024: scoped horizontal table scroll with min-width, not squeeze-to-fit. The shared control sets `.app-data-table__table { min-width: var(--table-min-wide) }` with `.app-data-table__desktop { overflow-x: auto }` (shared.css:821-830); overriding min-width to 100% disables that pattern for this table only.
- **Evidence:**

```
.dbx-target-table .app-data-table__table {
    min-width: 100%;
    table-layout: fixed;
    ...
}
.dbx-target-table .app-data-table__table th:first-child { width: 25%; }
.dbx-target-table .app-data-table__table th:nth-child(n + 2) { width: 18.75%; }
```
- **Fix:** Keep the shared min-width and let .app-data-table__desktop scroll horizontally at 768-1023px. Separately, 25% + 4 x 18.75% = 100% only while SHOWROOM_METRICS has four entries - adding the missing OTHER category head overflows to 118.75%; derive the widths from the metric count or drop table-layout: fixed.

### [P3] Page mobile breakpoint (767px) disagrees with the shared mobile switch (47.9375rem)

- **Where:** `web/src/styles/dashboard.css:424`
- **Category:** mobile-layout
- **Rule:** Mobile (<768) rules must fire together with the component's own mobile switch. AppDataTable uses COMPACT_TABLE_QUERY = '(max-width: 47.9375rem)' (AppDataTable.jsx:16) and shared.css:4960 uses the same, i.e. up to 767.99px.
- **Evidence:**

```
@media (max-width: 767px) {   // dashboard.css:424
@media (max-width: 63.9375rem) {   // dashboard.css:537
```
- **Fix:** Between 767px and 767.99px (browser zoom, fractional DPR) AppDataTable has already switched to MobileDataCard while the page's mobile-card rules at dashboard.css:492-526 are not applied, so the cards render with desktop spacing. Use 47.9375rem here; the file already uses rem for the 63.9375rem query, and founder-customer-insights.css:90 uses 1023px for the same boundary - pick one unit across both files.

### [P3] Hardcoded repeat(4, ...) grids in the founder section

- **Where:** `web/src/pages/dashboard/founder-customer-insights.css:41`
- **Category:** fixed-grid
- **Rule:** Grids must use repeat(auto-fit, minmax(...)) or ResponsiveGrid - never a hardcoded column count.
- **Evidence:**

```
.founder-insights__metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--space-3); }
```
- **Fix:** Replace with `repeat(auto-fit, minmax(13rem, 1fr))` and delete the two breakpoint overrides at :92 and :99. Same pattern at :7 for `.founder-insights__filters .app-filter-bar__fields` (override at :91) and :67 for `.founder-insights__facts` (override at :102). At 1024-1200px the four KPI cards get roughly 230px each for values like 'Net customer sales' plus a two-line sub.

### [P3] Nested description list duplicates every field label to screen readers on mobile

- **Where:** `web/src/pages/Dashboard.jsx:597`
- **Category:** a11y
- **Rule:** Proper roles/ARIA and non-redundant announcements. metricCell returns a <dl> whose <dt>s are sr-only copies of the metric label (Dashboard.jsx:397-410), and MobileDataCard already wraps each field value in <dt>{field.label}</dt><dd> (MobileDataCard.jsx:33-40).
- **Evidence:**

```
fields: SHOWROOM_METRICS.map((metric) => ({
    key: metric.key, label: metric.label, value: metricCell(row, metric),
})),
```
- **Fix:** Announced as 'Sale / Sale actual: ... / Sale Target ... / Sale achievement: ... achieved'. Give metricCell a `labelled` flag and omit the sr-only <dt>s (rendering a plain div list) when the mobile card already supplies the label.

### [P3] CSV uses "Unavailable" where the column is not applicable, colliding with its own missing-data marker

- **Where:** `web/src/pages/Dashboard.jsx:110`
- **Category:** copy
- **Rule:** Blame-free, unambiguous copy; the same export already uses 'Unavailable' to mean lost data at line 105, so a head configured with an absolute rupee target reads as a data failure rather than as having no ratio.
- **Evidence:**

```
result[`${key}_target_ratio`] = !configured ? 'Not set'
    : head?.is_ratio ? numeric(head.param, 'Unavailable') : 'Unavailable';
```
- **Fix:** Emit 'Not applicable' for the non-ratio branch and keep 'Unavailable' for the numeric-missing fallback.

### [P3] "Sale · Visible Showroom Total" ignores the showroom filter but sits in the same card as it

- **Where:** `web/src/pages/Dashboard.jsx:534`
- **Category:** copy
- **Rule:** Copy must not mislead: `overall` is computed from `tva?.stores` (Dashboard.jsx:246), never from `filteredStores`, so selecting one showroom changes the table and pager but leaves this headline and its achievement % unchanged.
- **Evidence:**

```
<span className="dbx-label">Sale · Visible Showroom Total</span>
```
- **Fix:** Either label it 'All visible showrooms (not affected by filters)' or compute it from `storePager.filtered` so it tracks the selection like the status line at :574 does.

### [P3] Home screen advertises "Walk-ins, conversion" that the founder section says is unavailable

- **Where:** `web/src/pages/Dashboard.jsx:157`
- **Category:** copy
- **Rule:** No marketing-speak / no promising data the app does not have. FounderCustomerInsights.jsx:214, on the same screen for the same role, states 'Reception visit data is not connected, so walk-ins and visit conversion are unavailable.' The description is also the button's title attribute (line 622).
- **Evidence:**

```
{ to: '/crm/dashboard', label: 'CRM', desc: 'Walk-ins, conversion, returns', icon: IconUserCheck,
  roles: ['super_admin'] },
```
- **Owner requirement:** 10
- **Fix:** Reword to 'Customers, buyers, returns' until reception visit data is connected. Requirement 10 itself is met - nothing here derives walk-ins from registrations, bills or referrals - but the two strings contradict each other on one screen.

### [P3] No export in the founder section although the export endpoint already exists

- **Where:** `web/src/pages/dashboard/FounderCustomerInsights.jsx:179`
- **Category:** requirement-gap
- **Rule:** Owner requirement 7 (CSV/export/download available) - met for the area by Dashboard.jsx:554, but neither founder table offers it, while web/src/api/crm.js:16 already exposes `customerMisExport` returning a server-encoded CSV blob.
- **Evidence:**

```
right={<AppButton variant="secondary" size="sm" to={fullReportUrl}>Open Customer MIS</AppButton>}
```
- **Owner requirement:** 7
- **Fix:** Add an Export CSV action to the AppFilterBar `actions` (line 182) calling crmApi.customerMisExport(params) -> downloadCsv, with the cancel/abort pattern already used in web/src/pages/crm/CustomerMis.jsx:419.

### [P3] Two separate import statements from the same module

- **Where:** `web/src/pages/Dashboard.jsx:20`
- **Category:** other
- **Rule:** Single import per module (no-duplicate-imports); the second sits between two unrelated imports, hiding the duplication.
- **Evidence:**

```
import { toCsv } from '../utils/csv.js';        // line 20
...
import { downloadCsv } from '../utils/csv.js';  // line 22
```
- **Fix:** Merge into `import { toCsv, downloadCsv } from '../utils/csv.js';` and delete line 22.

**Already satisfied in this area (10):**

- (1) Jewellery sales and Kitty never merged: Kitty is its own query (Dashboard.jsx:194-203 salesApi.kittyRange), its own KPI cards (Dashboard.jsx:436, :449), its own table column (Dashboard.jsx:58 SHOWROOM_METRICS kitty entry) and its own target/achievement helpers (Dashboard.jsx:49-51 hasKittyTarget/kittyTargetText/kittyAchievement). Copy states it explicitly at Dashboard.jsx:505-506. FounderCustomerInsights.jsx:214 repeats the separation.
- (2) Today's Sale and Today's Kitty shown separately: Dashboard.jsx:432-435 (label "Today's Sale") and Dashboard.jsx:436-444 (label "Today's Kitty") are two distinct Metric cards.
- (3) Sales MTD and Kitty MTD shown separately: Dashboard.jsx:445-448 (label "Sales (MTD)") and Dashboard.jsx:449-457 (label "Kitty (MTD)").
- (4) Kitty FTD is today-only: Dashboard.jsx:199-203 kittyTodayQ requests { from: todayYmd, to: todayYmd }. Confirmed zero renders as money/count zero: Dashboard.jsx:438 amount(kittyTodaySummary.value) -> compactRs(0) -> "Rs 0" (numberFormat.js:26-30) and Dashboard.jsx:441 count(0) -> "0 new accounts". Unavailable source is never zeroed: Dashboard.jsx:207-208 kittyTodayHasValue requires hasNumber(value) AND coveredShowrooms > 0, otherwise Dashboard.jsx:438 renders 'Awaiting data' and :439 the tooltip 'Today's showroom reports are not available. A confirmed zero is shown as Rs 0.'
- (5) PARTIAL - value, share/ratio, target vs achievement and showroom contribution ARE present for Diamond and Antique/PJWS: Dashboard.jsx:362-367 (value + 'of sale' ratio), :374-389 (target), :390-396 (achievement), and the rows themselves are per-showroom (Dashboard.jsx:261-277, :411-417). Pieces and the OTHER category are missing - see findings.
- (6) Satisfied on the Dashboard target table only: Dashboard.jsx:566-571 <AppDropdown label="Showrooms" multiple searchable ...> with searchPlaceholder and emptyLabel. NOT satisfied in the founder section - see finding on FounderCustomerInsights.jsx:186.
- (7) CSV export available: Dashboard.jsx:554-556 Export CSV AppButton wired to exportShowrooms (Dashboard.jsx:312-323) -> buildShowroomReport (Dashboard.jsx:76-117) -> downloadCsv. Export uses full rupee values (no abbreviation), preserves missing data as 'No data'/'Not set'/'Pending', and neutralises spreadsheet-formula injection at Dashboard.jsx:78-81.
- (8) NOT met - see finding. The only satisfied part is that the collapsed row already shows total jewellery sale, Diamond, Antique/PJWS, Kitty, targets and achievement % (Dashboard.jsx:397-417).
- (9) PARTIAL - buyers FounderCustomerInsights.jsx:203; new registrations :207 (keyed off registration_segments at :107); new Kitty accounts :209; new vs existing customers :61-65 buyerRows + :140-148 groupColumns + :162-165 expanded first-time/existing shares; returns :206 and :167 and :212 (with the correct 'returns follow the original bill date' caveat); showroom contribution :230-245; source coverage :71-76 financialStatus/kittyStatus/branchState + :196-201 coverage notices + :241 per-card coverage field. Category contribution and conversion ratios are missing - see finding.
- (10) Met. No code in this area derives walk-ins from registrations, bills or referrals. FounderCustomerInsights.jsx:214 states 'Reception visit data is not connected, so walk-ins and visit conversion are unavailable.'; :226 states 'No-purchase and unknown groups are customer directory records, not lost visits.'; :172 and :227 keep returns attributed to the original bill date and refuse to invent a returning-customer count. Registration counts are labelled 'New registrations' (:207, :156), never 'visits'.

**Notes:** Things I verified as CLEAN in this area, so the orchestrator does not re-audit them: no inline style={{...}} anywhere in either JSX file; no raw <button>/<select>/<input type=\"date\">; no window.confirm/alert/prompt; no z-index literals; no page-local color constants; no raw px/rem/hex/rgba in either CSS file (the only numeric literals are media-query breakpoints, which cannot take custom properties); Oswald is the only font family (dashboard.css:260 uses var(--font) -> var(--font-sans) -> Oswald); every custom property referenced by both CSS files is defined in theme.css/responsive-system.css (--app-border-width is defined in shared.css:2, an app-wide pre-existing token); pagination is the canonical attached AppPagination at 15 records/page via useClientPager -> PAGINATION_PAGE_SIZE on both tables, with no page-size selector and no numbered/ellipsis pager; both tables pass loading/error/onRetry/emptyTitle/emptyMessage/minRows and refreshing (so background refresh dims rather than skeletons); the whole-page loader cannot reopen on filter change because createInitialPageLoadTracker latches `finished` (PageLoadingContext.jsx:22-27); AppFilterBar supplies the mobile drawer, Esc-to-close, focus trap and focus restore to the trigger, and both pages use it rather than stacking dropdowns; AppDatePicker correctly wraps the shared DateDisplayField; both pages use Intl en-IN formatting (no manual currency concat); pieces/bills carry their units at Dashboard.jsx:434 and :447.\n\nTwo cross-file facts underpinning the P1 findings. (1) /targets/dashboard never emits `coverage`: `grep -c coverage backend/src/services/targets.service.js` returns 0, and the payload is assembled at targets.service.js:1946 as `stores: [...storeByBranch.values()]` where each entry carries only branch_id/branch_code/branch_name/heads (+ state/has_actuals for roster-added rows). So every `row.coverage === false` / `head?.coverage === false` branch in Dashboard.jsx (lines 64, 67, 100, 360, 393) is unreachable. (2) The service itself zero-coalesces the per-branch actual at targets.service.js:1780-1781 (`Number(act[t.head_slug] ?? 0)`), which is what turns an unavailable achievement source into a displayed Rs 0 - the frontend fix alone is not sufficient, so finding 1 needs a backend companion change. This is the same class of hazard recorded in memory as \"Stock SP silently drops unreachable branches\".\n\nOne judgement call to flag: dashboard.css:436-473 (the SearchableSelect drawer fork) and dashboard.css:257 (min-width: 100%) both exist to work around legacy global CSS in web/src/styles/globals.css, which is full of raw hex/px/z-index literals (e.g. globals.css:10583-10600 sets `.ss-panel { z-index: 60 !important; box-shadow: 0 18px 40px -14px rgba(20,19,17,0.24) !important; }`). Those globals are outside my assigned files but are the root cause; fixing the page-local forks without touching globals.css will not hold.


## Organisation (branches, users, admins, staff, categories, activity, WhatsApp)

31 findings.

### [P0] Recent Activity tab counts fabricate 0 for missing per-source counts

- **Where:** `web/src/pages/org/RecentActivity.jsx:137`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS — MISSING IS NOT ZERO: absent per-source data must render "No data"/"Awaiting data"; any `?? 0` / `|| 0` on a metric before display is a bug
- **Evidence:**

```
const [counts, setCounts] = useState({ logged_in: 0, never: 0 });   // line 54
<span className="act-tab__count">{fullN(counts[t.v] || 0)}</span>   // line 137
```
- **Fix:** Seed `useState(null)` and render the chip as an em-dash/"—" placeholder until `res.counts` arrives: `{counts ? fullN(counts[t.v]) : '—'}`. Keep the existing `if (res?.counts) setCounts(res.counts)` persistence so counts do not blank on tab switch, but never substitute 0 for absent.

### [P0] Recent Activity "Created" column can never hide — .act-row has no hide-md rule, so mobile rows wrap into garbage

- **Where:** `web/src/styles/org-pages.css:974`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — mobile (<768) vertical flow, no broken/overlapping rows; hidden columns must actually hide
- **Evidence:**

```
.orgx .orgx-gr .hide-md { display: none; }   /* line 974 — only .orgx-gr and .orgx-tr are covered */
@media (max-width: 760px) { .orgx .act-row { grid-template-columns: 1fr auto; } }   /* line 913 */
```
- **Fix:** There is no global `.hide-md` rule anywhere in web/src/styles (only `.hide-sm` at globals.css:1441, and at 720px not 760px). Add `.orgx .act-row .hide-md { display: none; }` inside the ≤1100 block and `.orgx .act-row .hide-sm { display: none; }` inside the ≤760 block, and move the `.act-row` collapse breakpoint to 720px to match the global `.hide-sm`. Today at 721–760px five cells sit in a two-track grid and auto-place into three stacked rows per record.

### [P1] Recent Activity table has fixed rem tracks totalling ~792px and no scoped scroll — the Last-login column is clipped at 768–1100px

- **Where:** `web/src/styles/org-pages.css:904`
- **Category:** overflow
- **Rule:** LAYOUT & RESPONSIVE — Tablet 768-1024: scoped horizontal table scroll with min-width, not body scroll; no body-level horizontal overflow
- **Evidence:**

```
.orgx .act-row { display: grid; grid-template-columns: minmax(11rem, 2fr) 8rem 6rem 9rem 11rem; gap: 12px; ...
```
- **Fix:** Minimum content width is 45rem (720px) + 4×12px gaps + 24px row padding = 792px. At 768px the card interior is ~696px (768 − 40 page padding − 32 card padding) and the shell chain uses `overflow-x: clip` (globals.css:46-47), so the overflow is silently cut, not scrollable. Wrap `.act-table` in an `overflow-x: auto` container with `min-width` on the table, or convert the fixed rem tracks to `minmax(0, Nfr)`. The same rem tracks also give the User column ~534px of dead space at 1440px.

### [P1] Row action icon-buttons are 28px wide (44px tall) and shrink to ~17px on mobile — below --touch-target-min

- **Where:** `web/src/styles/org-pages.css:810`
- **Category:** mobile-layout
- **Rule:** TOKENS — no hardcoded px; LAYOUT & RESPONSIVE — touch targets >= 44px (--touch-target-min / --control-height-md)
- **Evidence:**

```
.orgx .orgx-act {
    width: 28px;
    height: 28px;   /* dead: base .app-button sets min-height: var(--app-control-md) = 44px */
```
- **Fix:** `height: 28px` is already a no-op (shared.css:86 `.app-button { min-height: var(--app-control-md) }` = 2.75rem wins), so these render 28×44 — asymmetric and 16px under the minimum width. Set `width: var(--touch-target-min); height: var(--touch-target-min); flex: 0 0 auto;` (drop the px literals) and widen the actions tracks to match (see the 64px mobile track finding).

### [P1] Mobile actions track is 64px but Users/Admins/Staff rows put three 28px buttons in it

- **Where:** `web/src/styles/org-pages.css:995`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — mobile touch targets >= 44px; rows must not be cramped/overlapping at 360/390/430
- **Evidence:**

```
.orgx .orgx-list--users .orgx-gr,
.orgx .orgx-list--admins .orgx-gr { grid-template-columns: minmax(110px, 1.7fr) minmax(72px, auto) 64px; }
```
- **Fix:** Users (UsersList.jsx:179-208), Admins (AdminsList.jsx:126-157) and Staff (StaffList.jsx:119-134) render toggle + edit + delete = 3×28px + 2×6px gaps = 96px. `.orgx-act` has no `flex: 0 0 auto`, so they flex-shrink to ~17px each inside the 64px track. Size the track from the token instead: `calc(var(--touch-target-min) * 3 + var(--space-2) * 2)`, and give Categories (2 buttons) its own narrower track.

### [P1] Staff list reuses the six-column Users grid with only five cells — actions squeezed into 96px and a dead 76px column on every row

- **Where:** `web/src/pages/org/StaffList.jsx:437`
- **Category:** desktop-density
- **Rule:** LAYOUT & RESPONSIVE — Desktop: dense, do NOT leave large right-side empty space; grids must match their content
- **Evidence:**

```
<div className={`orgx-list orgx-list--users${busy ? ' is-busy' : ''}`} role="table" aria-label="Staff" aria-busy={busy || undefined}>
```
- **Fix:** `.orgx-list--users .orgx-gr` (org-pages.css:671-672) defines 6 tracks `minmax(190px,1.6fr) minmax(190px,1.5fr) 122px minmax(128px,1fr) 96px 76px`, but Staff renders 5 cells (Staff, Role, Showroom, Status, Actions). The actions cell lands in the 96px track (three buttons, zero slack) and the trailing 76px track stays empty on every row; the Role chip gets a 190px+1.5fr column. Add a `.orgx-list--staff` template with 5 tracks plus its own ≤1100 and ≤760 overrides, and use that class here.

### [P1] No discard confirmation when a dirty Add/Edit drawer is closed — five org CRUD pages

- **Where:** `web/src/pages/org/BranchesList.jsx:391`
- **Category:** discard-confirm
- **Rule:** FORMS — Unsaved-changes close => discard confirmation
- **Evidence:**

```
const close = () => { if (!mutationRef.current) setDrawer({ open: false, editing: null }); };
```
- **Fix:** Esc, the scrim click (FormDrawer.jsx:35) and Cancel all discard silently. The Branches form has six required fields including a full address. Same hole at UsersList.jsx:414, AdminsList.jsx:312, StaffList.jsx:272, CategoriesList.jsx:273. The repo already has the pattern: TrainingManage.jsx:226-231 compares `comparableForm(form) !== comparableForm(initialForm)` and gates the drawer behind a ConfirmDialog ("Discard changes?" / "Keep editing"); AdvanceOrderDrawer.jsx:203-227 does the same. Reuse it.

### [P1] Submit with validation errors never moves focus to the first invalid field

- **Where:** `web/src/pages/org/BranchesList.jsx:406`
- **Category:** a11y
- **Rule:** FORMS — Validation under the field + focus moves to first invalid field
- **Evidence:**

```
const errs = validate(form);
if (Object.keys(errs).length) return;
```
- **Fix:** The bail-out is silent apart from a footer hint; on a long drawer the offending field can be scrolled out of view. Same at UsersList.jsx:440, AdminsList.jsx:318, StaffList.jsx:278, CategoriesList.jsx:282, WhatsAppBusiness.jsx:204. Copy the proven helper in AdvanceOrderSendForm.jsx:341-349 (`focusFirstError`): find the first key in a declared FIELD_ORDER present in `errs`, then `document.getElementById(fieldId(k))?.focus()` + `scrollIntoView`. AppInput already emits a stable `inputId` (AppInput.jsx:42/68).

### [P1] WhatsApp save / validate / subscribe / sync show only a toast — no persistent in-form recovery message

- **Where:** `web/src/pages/org/WhatsAppBusiness.jsx:232`
- **Category:** missing-state
- **Rule:** FORMS — API error => toast AND a persistent in-form recovery message
- **Evidence:**

```
} catch (error) {
    toast.error(getApiErrorMessage(error, 'WhatsApp settings could not be saved.'));
} finally { setSaving(false); }
```
- **Fix:** A dismissed/missed toast leaves the credential form with no record that the save failed, on a page whose whole point is a credential handshake. Same for runAction (lines 245-248) and syncGroups (lines 268-271). Add a `saveError` / `actionError` state rendered as a persistent `.wab-inline-state is-warning` block with `role="alert"` above `.wab-actions`, cleared on the next attempt — the sibling org pages already do exactly this (UsersList.jsx:748, StaffList.jsx:481, BranchesList.jsx:668).

### [P1] Org list rows are not inside a rowgroup — role="table" ownership is broken by the .orgx-rg wrapper

- **Where:** `web/src/pages/org/BranchesList.jsx:154`
- **Category:** a11y
- **Rule:** A11Y — Proper roles/ARIA
- **Evidence:**

```
<div className={`orgx-rg${isOpen ? ' is-open' : ''}`}>
    <div className="orgx-gr orgx-gr--row" role="row" ...
```
- **Fix:** `role="row"` must be owned by `table`/`rowgroup`; the generic `.orgx-rg` div between `role="table"` and each `role="row"` breaks ownership, so assistive tech announces no table structure at all in Branches, Users, Admins, Staff and Categories. Add `role="rowgroup"` to the `.orgx-rg` wrapper (BranchesList.jsx:154, UsersList.jsx:145, AdminsList.jsx:90, StaffList.jsx:87, CategoriesList.jsx:68).

### [P1] Recent Activity "Download" re-fires the whole multi-page fetch on a second click

- **Where:** `web/src/pages/org/RecentActivity.jsx:126`
- **Category:** duplicate-submit
- **Rule:** FORMS — Duplicate submit must be blocked (loading+disabled)
- **Evidence:**

```
<AppButton variant="secondary" size="sm" icon={<IconDownload size={13} />} onClick={download} disabled={!rows.length}>Download</AppButton>
```
- **Fix:** `download` walks every page via `fetchAllPages` (lines 91-116) with no busy flag, so a double click issues two full crawls and two file writes. Add `const [dlBusy, setDlBusy] = useState(false)`, guard the handler on it, and pass `loading={dlBusy}` — AppButton already sets `disabled={disabled || loading}` (AppButton.jsx:25/91).

### [P1] BranchesList hand-rolls its own toolbar, active-filter row and empty state instead of the shared EntityToolbar / EntityActiveFilters / EntityEmptyState

- **Where:** `web/src/pages/org/BranchesList.jsx:498`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS — Extend shared components with a prop; never fork. A page-local fork of a shared control is a violation
- **Evidence:**

```
<div className="branches-toolbar">
    <div className="branches-toolbar-search">
```
- **Fix:** Every other org page uses `<EntityToolbar search={…} actions={…} />` (UsersList.jsx:575, AdminsList.jsx:433, StaffList.jsx:374, CategoriesList.jsx:365, RecentActivity.jsx:120), `<EntityActiveFilters groups={filterGroups} />` and `<EntityEmptyState …/>`. BranchesList instead forks all three: the toolbar here, `ActiveFiltersRow` at lines 100-143, and `BranchesEmpty` at lines 252-279. The fork is why the sticky offset and z-index are hardcoded and why its filter trigger renders at the wrong height. Replace with the shared trio and delete the local copies.

### [P1] Page-local color palette: ~40 hardcoded hex/rgba values in org-pages.css

- **Where:** `web/src/styles/org-pages.css:98`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — No hardcoded hex in CSS; no page-local color constants or re-declared tokens; must use vars from theme.css / responsive-system.css
- **Evidence:**

```
background: linear-gradient(90deg, #6366f1, #8b5cf6);   /* 98 */
color: #101426;   /* 104 */
color: #7a8398;   /* 112 */
```
- **Fix:** Also lines 228-267 (the whole `.pill-*` recolour block: `#4f46e5`, `#7c3aed`, `rgba(99,102,241,.12)`, `#4338ca`, `#0369a1`, `#4a5266`, `#047857`, `#be123c`), 600-601, 758-771 (`.orgx-chip--*` tones: `#6d28d9`, `#4a5266`, `#b45309`, `#0f766e`, `#f59e0b`, `#06b6d4`, `#f43f5e`, `#8b5cf6`), 790-793 (`.orgx-state--*`: `#047857`, `#10b981`, `#94a3b8`), 828-830, 1079-1084 (`#e11d48`, `#be123c`, `box-shadow: 0 0 0 3px`). These duplicate the semantic tokens the same file already uses elsewhere (`--color-primary-soft`, `--color-success`, `--color-danger`, `--color-text-muted`). Map each tone to an existing token or add the missing chip tones to theme.css once.

### [P1] font-family: var(--font-mono) — a non-Oswald typeface

- **Where:** `web/src/pages/org/BranchesList.css:324`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — Oswald is the ONLY font family. Any other font family = violation
- **Evidence:**

```
.branches-filter-section-count {
    font-family: var(--font-mono);
```
- **Fix:** theme.css:120 defines `--font-mono: "SF Mono", Consolas, "Liberation Mono", ui-monospace, monospace` — not Oswald. Same violation at BranchesList.css:761 (`.branch-card-code`). Use `var(--font)` with `font-variant-numeric: tabular-nums` for the digit-stability the comment is actually after.

### [P1] Branch role pill map has no entry for floor_manager — the raw DB role slug is shown to users

- **Where:** `web/src/pages/org/OrgDashboard.jsx:66`
- **Category:** copy
- **Rule:** COPY — no raw API values shown to users; ROLE/PERMISSION — role strings are payout math and must render with their proper label
- **Evidence:**

```
const ROLE_PILL = {
    super_admin: …, admin: …, branch_manager: …, manager: …, inventory: …, user: …
};
// consumed at 132 and 258: ROLE_PILL[row.role] || { label: row.role, cls: 'pill-light' }
```
- **Fix:** `floor_manager` is a live employee role (UsersList.jsx:42 ROLE_OPTIONS, App.jsx:79 CORE_STAFF_ROLES) and the dashboard groups `employees` by `role` (backend/src/controllers/org.controller.js:224-233), so "Users by Role" and "Recent Activity" render the literal string `floor_manager`. Add `floor_manager: { label: 'Floor Manager', cls: 'pill-soft' }` (and `vendor`, which ROLE_TONE in UsersList.jsx:59 already anticipates). Do not fold it into `manager` — the two are distinct payout ladders.

### [P2] Percentage rendered with zero decimals

- **Where:** `web/src/pages/org/OrgDashboard.jsx:103`
- **Category:** missing-unit
- **Rule:** NUMBERS & UNITS — Percentages one decimal
- **Evidence:**

```
<span className="orgx-dist__pct">{pct > 0 ? `${pct.toFixed(0)}%` : '—'}</span>
```
- **Fix:** Use the existing shared helper: `formatPct(pct)` from utils/numberFormat.js:57, which already gives one decimal, `'—'` at zero and `'<0.1%'` for sub-0.1 shares (today a 0.4% role share prints as "0%").

### [P2] BranchesList filter trigger renders 36px tall while every sibling control in the same toolbar is 44px

- **Where:** `web/src/styles/org-pages.css:354`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — touch targets >= 44px (--touch-target-min / --control-height-md); TOKENS — no hardcoded px
- **Evidence:**

```
.orgx .entity-toolbar .app-button,
.orgx .branches-toolbar .app-button,
.orgx .entity-filter__trigger,
.orgx .branches-filter-trigger {
    height: 36px;
    min-height: 36px;
```
- **Fix:** shared.css:1098-1101 forces `.entity-toolbar .entity-filter__trigger` back to `var(--control-height-md)` with `!important`, so this 36px only actually lands on BranchesList, whose trigger sits in `.branches-toolbar` (BranchesList.css:66-71 targets the dead `.branches-filter-trigger` class, not the rendered `.entity-filter__trigger`). Delete this px block and let the shared 44px rule apply; adding `.branches-toolbar` to the shared selector list is the one-line stopgap.

### [P2] Recent Activity tabs: role="tab" with no tabpanel, no aria-controls and no arrow-key navigation

- **Where:** `web/src/pages/org/RecentActivity.jsx:133`
- **Category:** a11y
- **Rule:** A11Y — Proper roles/ARIA; logical tab order
- **Evidence:**

```
<AppButton variant="ghost" contentLayout="grid" key={t.v} type="button" role="tab" aria-selected={status === t.v}
```
- **Fix:** The `role="tablist"`/`role="tab"` pair (lines 131-139) promises a tab widget but the SectionCard below has no `role="tabpanel"`/`aria-labelledby`, the tabs carry no `aria-controls`, and both remain in the tab order with no Left/Right roving-tabindex handler. Either complete the pattern (ids + `aria-controls` + `role="tabpanel"` on the SectionCard + arrow-key handler with `tabIndex={status === t.v ? 0 : -1}`) or drop the ARIA roles and let them be two ordinary toggle buttons in a `role="group"`.

### [P2] Filter-chip remove buttons are 18×18 — far below the 44px touch minimum

- **Where:** `web/src/pages/org/BranchesList.css:514`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — touch targets >= 44px (--touch-target-min); TOKENS — no hardcoded px
- **Evidence:**

```
.branches-active-chip button {
    …
    width: 18px;
    height: 18px;
```
- **Fix:** This rule is live: ActiveFiltersRow (BranchesList.jsx:113-131) renders an `<AppButton>` inside `.branches-active-chip`, so the per-chip remove control is an 18px-wide hit area on a phone. Switching BranchesList to the shared `EntityActiveFilters` removes the rule; otherwise size from `--touch-target-min` with a negative margin to keep the chip compact.

### [P2] Recent Activity never surfaces a failed background refresh

- **Where:** `web/src/pages/org/RecentActivity.jsx:70`
- **Category:** missing-retry
- **Rule:** STATE PATTERNS — Failed request must show a message + Retry; a failed revalidation must show a stale-data notice, never fail silently
- **Evidence:**

```
const error = activityQ.error || '';   // backgroundError is never read
```
- **Fix:** `useApiQuery` only populates `error` when `data == null` (useApiQuery.js:35), so once a page has loaded, every subsequent failure lands in `backgroundError` and is dropped here — the list silently shows stale rows. BranchesList.jsx:488 already has the right shape: `{listQ.backgroundError && <div className="orgx-recovery" role="alert">Refresh failed. Previously loaded … remain visible.<AppButton …onClick={load}>Retry</AppButton></div>}`. Add it here and on UsersList, AdminsList, StaffList and CategoriesList, none of which read `listQ.backgroundError` either.

### [P2] Recent Activity replaces its record count with "loading…" on every background refetch

- **Where:** `web/src/pages/org/RecentActivity.jsx:145`
- **Category:** missing-state
- **Rule:** STATE PATTERNS — Background refresh must NOT replace loaded data; keep data + show a refreshing hint
- **Evidence:**

```
sub={busy ? 'loading…'
    : isLogged ? `${fullN(pg.total)} accounts logged in · ${from} → ${to}`
```
- **Fix:** `busy` is `isFetching`, so the header count flips to "loading…" on refetches that keep the rows on screen. Gate it the way the sibling pages do — `showSkeleton = busy && rows.length === 0 && !error` (BranchesList.jsx:480, UsersList.jsx:548) — and keep the count visible during refresh.

### [P2] Categories rows show an Active/Inactive status the user can never change

- **Where:** `web/src/pages/org/CategoriesList.jsx:86`
- **Category:** requirement-gap
- **Rule:** COPY / requirement gap — do not surface state the UI offers no path to act on; every other org entity pairs a status column with a toggle or a Status field
- **Evidence:**

```
<span className={`orgx-state ${row.is_active ? 'orgx-state--on' : 'orgx-state--off'}`}>
    <span className="orgx-state__dot" aria-hidden />
    {row.is_active ? 'Active' : 'Inactive'}
```
- **Fix:** The status is also repeated in the expansion panel (line 131), but the row has only Edit and Delete (lines 92-109) and the drawer has only Main category + Category name (lines 536-559) — no Status control and no activate/deactivate action, unlike Branches (BranchesList.jsx:189-198), Users, Admins and Staff. Either add the Status field/toggle (`categoryUpdate` already takes a body) or drop the status column until the endpoint supports it.

### [P2] Date pickers in the Recent Activity toolbar have no reflow rule — they keep intrinsic width on mobile

- **Where:** `web/src/pages/org/RecentActivity.jsx:124`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — Mobile (<768): vertical flow, filters must not be a raw stack of controls; no body-level horizontal scroll
- **Evidence:**

```
<AppDatePicker value={from} max={to} onChange={(value) => { setPage(1); setFrom(value); }} label="From date" />
<AppDatePicker value={to} max={todayYMD()} onChange={(value) => { setPage(1); setTo(value); }} label="To date" />
```
- **Fix:** shared.css:1131-1137 only flexes `.entity-toolbar__actions > .app-button` and `> .entity-filter` at container ≤48rem, so the two labelled date fields (each a `.date-display-input-wrap` at `width: 100%` of an unconstrained flex item) are unhandled in org-pages.css. vendors-pages.css:273-297 is the established fix: `.entity-toolbar__actions:has(> .app-date-picker)` becomes a 2-column grid under 767px with `.app-date-picker { width: 100% }`. Add the equivalent `.orgx` rules.

### [P2] Hardcoded sticky offset and z-index literal on the branches toolbar

- **Where:** `web/src/pages/org/BranchesList.css:25`
- **Category:** z-index
- **Rule:** LAYOUT & RESPONSIVE — No z-index literals; use the --layer-* / --z-* scale. TOKENS — no hardcoded px
- **Evidence:**

```
position: sticky;
top: 60px;
z-index: 25;
```
- **Fix:** The shared toolbar uses `top: var(--shell-header-height); z-index: var(--layer-sticky)` (shared.css:1086-1087). Use those tokens — or better, adopt EntityToolbar and delete this block. Lines 44, 171 and 428 also inline a `1200` fallback for `--z-dropdown`, which the shared rule (shared.css:1202) does not.

### [P3] Hardcoded px drawer widths passed as inline style — and dead at runtime

- **Where:** `web/src/pages/org/UsersList.jsx:716`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — No hardcoded px in JSX inline styles; widths must come from CSS vars
- **Evidence:**

```
width={500}
```
- **Fix:** FormDrawer converts a number to `${width}px` and writes it as the inline custom property `--drawer-w` (FormDrawer.jsx:31/39), but responsive-system.css:693 sets `.drawer { width: min(var(--drawer-w-responsive), 100vw) !important; }`, so the prop has no effect at all — a maintainer reading `430` vs `500` is being misled. Same at AdminsList.jsx:565, StaffList.jsx:466, CategoriesList.jsx:500 (`width={430}`). Drop the prop and let `--drawer-w-responsive` own it, or pass a token string.

### [P3] Page-local icon forks duplicating existing Icons.jsx exports

- **Where:** `web/src/pages/org/OrgDashboard.jsx:17`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS — ui/Icons is canonical; extend shared components, never fork
- **Evidence:**

```
const MetricSvg = ({ children, size = 15 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" …
const IconShowroom = …  const IconUsersGroup = …  const IconUserActive = …  const IconCategoryStack = …
```
- **Fix:** Icons.jsx already exports near-identical glyphs: `IconStore` (line 33), `IconUsers` (34), `IconUserCheck` (47), `IconLayers` (95). Use those. Related: BranchesList.jsx:29-35 defines a local `IconFilter` that duplicates the existing `IconFunnel` (Icons.jsx:48) and is never referenced anywhere in the file — pure dead code. `IconExternal` (BranchesList.jsx:74-82) has no shared equivalent, so add it to Icons.jsx rather than keeping it page-local.

### [P3] ~600 lines of dead forked CSS in BranchesList.css

- **Where:** `web/src/pages/org/BranchesList.css:701`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS — no page-local forks of shared controls; TOKENS — the dead block carries the --font-mono, px font-size and z-index violations
- **Evidence:**

```
.branch-card {
    background: linear-gradient(180deg, var(--glass-fill-strong), var(--glass-fill));
```
- **Fix:** `.branch-card*`, `.branches-list`, `.branches-list-wrap`, `.branches-skel*` and the entire `.branches-filter-*` popover fork (lines 100-458) match no class rendered by any JSX in web/src — the page now renders `.orgx-list`/`.orgx-gr` rows, `EntityFilterPopover` (`.entity-filter__*`) and `BrandLoader`. Delete lines ~100-458 and ~682-1001; that also removes the two `--font-mono` uses and most of the px font-size literals (117, 154, 263, 325, 334, 361, 404, 478, 496, 506, 536, 662, 762, 784, 795, 862, 872, 949, 958).

### [P3] Users page offers Admin / Super Admin in the Role dropdown, but the list can never show those accounts

- **Where:** `web/src/pages/org/UsersList.jsx:36`
- **Category:** requirement-gap
- **Rule:** Requirement gap / ROLE-PERMISSION — the UI must not offer an action whose result it cannot then display
- **Evidence:**

```
const ROLE_OPTIONS = [
    { value: 'super_admin',    label: 'Super Admin'    },
    { value: 'admin',          label: 'Admin'          },
```
- **Fix:** `listUsers` hides super_admin/admin rows unless `include_admins === '1'` AND the caller is a super_admin (backend/src/controllers/org.controller.js:482-484), and `orgApi.usersList` never sends that flag (web/src/api/org.js:52). So a Super Admin who creates an Admin from this page sees the success toast and then no row. Either drop `super_admin`/`admin` from `formRoleOptions` (line 259) and point to /org/admins, or send `include_admins=1` for super_admins.

### [P3] Delete is offered on your own row in Users while Deactivate is hidden

- **Where:** `web/src/pages/org/UsersList.jsx:200`
- **Category:** permission
- **Rule:** ROLE/PERMISSION — the UI must not offer a dead or self-destructive action; be consistent with the sibling page
- **Evidence:**

```
{!isSelf && (   /* line 179 — guards only the activate/deactivate button */
…
<AppButton … className="orgx-act orgx-act--danger" title="Delete user"   /* line 200 — no isSelf guard */
```
- **Fix:** AdminsList.jsx:147 wraps its Delete in `{!isSelf && (…)}` with the comment "Self-deactivate and self-delete are refused by the API too — hiding the buttons just avoids offering a dead action." Apply the same guard to the Users delete button so the two pages behave identically.

### [P3] Raw ISO dates in user-facing Recent Activity copy

- **Where:** `web/src/pages/org/RecentActivity.jsx:146`
- **Category:** copy
- **Rule:** COPY — no raw API/internal values shown to users; formatting must match the rest of the page
- **Evidence:**

```
: isLogged ? `${fullN(pg.total)} accounts logged in · ${from} → ${to}`
```
- **Fix:** `from`/`to` are raw `YYYY-MM-DD` strings, so the card subtitle reads "… · 2026-08-12 → 2026-09-11" while every other date on the same page uses medium format via `fmtDate`/`fmtDateTime` and the pickers themselves display `prettyDate`. Wrap both in `prettyDate` (utils/numberFormat.js:73).

### [P3] KPI strip prints a fabricated 0 for any KPI the dashboard response omits

- **Where:** `web/src/pages/org/OrgDashboard.jsx:186`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS — MISSING IS NOT ZERO; BRANCH ROSTER — never fabricate a metric
- **Evidence:**

```
const kpis = data?.kpis || {};   /* line 127 */
value={fullN(kpis.branches)}     /* 186, and 195 / 204 / 213 */
```
- **Fix:** `fullN` coerces with `Number(value || 0)` (utils/numberFormat.js:35-36), so an absent `kpis.branches` renders a confident "0" showrooms rather than "Awaiting data". Render `kpis.branches == null ? 'No data' : fullN(kpis.branches)` (KpiCard takes a node), same for `users`, `active_users`, `categories`.

**Already satisfied in this area (23):**

- Canonical pagination everywhere: AppPagination in the SectionCard `footer` slot (attached) with the fixed shared page size — BranchesList.jsx:566-579 + 336, UsersList.jsx:628-641 + 323, AdminsList.jsx:477-490 + 237, StaffList.jsx:402-415 + 219, CategoriesList.jsx:416-429 + 202, RecentActivity.jsx:148-158 + 64, WhatsAppBusiness.jsx:629-635. All import PAGINATION_PAGE_SIZE (constants/pagination.js:7 = 15). No numbered/ellipsis pager, no page-size selector, no detached pager. Canonical copy "Total pages: N | Records: N" comes from AppPagination.jsx:70-74.
- No native dialogs anywhere in the area: grep for window.confirm / window.alert / window.prompt across web/src/pages/org/*.jsx returns nothing. Every destructive action goes through the app-owned ConfirmDialog — BranchesList.jsx:775-783, UsersList.jsx:856-864, AdminsList.jsx:678-688, StaffList.jsx:542-550, CategoriesList.jsx:572-580.
- Duplicate submit is blocked on every mutation: a `mutationRef` re-entrancy guard plus `loading`/`disabled` on the button, which AppButton turns into `disabled` (AppButton.jsx:25, 91) — BranchesList.jsx:407-409 + 651-662, UsersList.jsx:437 + 734-743, AdminsList.jsx:316 + 583-592, StaffList.jsx:276 + 474-476, CategoriesList.jsx:279 + 518-529. Delete handlers guard identically (UsersList.jsx:512, AdminsList.jsx:384, StaffList.jsx:332, CategoriesList.jsx:313).
- Button width does not change while saving: AppButton keeps the same `.app-button__label` and swaps the icon slot for a same-size spinner (AppButton.jsx:39-42), and the save labels are length-stable ("Saving…" vs "Save changes").
- Persistent in-form recovery message alongside the toast on the five CRUD pages: UsersList.jsx:748, AdminsList.jsx:597, StaffList.jsx:481, CategoriesList.jsx:534 (`<p className="app-field__error" role="alert">{saveError}</p>`), BranchesList.jsx:668 (`.orgx-recovery`); delete errors are rendered inside the ConfirmDialog message (UsersList.jsx:860, AdminsList.jsx:684, StaffList.jsx:546, CategoriesList.jsx:576, BranchesList.jsx:779).
- Validation errors render under their field and are gated until touch/submit: `showErr` at BranchesList.jsx:312, UsersList.jsx:283, AdminsList.jsx:226, StaffList.jsx:191, CategoriesList.jsx:191; AppInput renders them with `aria-invalid` + `aria-describedby` + `role="alert"` (AppInput.jsx:75, 30, 95).
- Esc close, focus trap and focus restoration to the trigger are handled by the shared useModalFocus for both FormDrawer (FormDrawer.jsx:29) and ConfirmDialog (ConfirmDialog.jsx:19-20) — Escape at useModalFocus.js:74-76, Tab cycling at 77-89, restore-to-captured-element at 106-110.
- No raw `<button>` used as a real action control, no raw `<select>`, no raw `<input type="date">`: every control is AppButton / AppInput / AppTextarea / AppDropdown / AppSearchBar / AppDatePicker (which delegates to the canonical DateDisplayField — AppDatePicker.jsx:12, RecentActivity.jsx:124-125).
- Row loading/empty/error/loaded all render in the same container, with a message + Retry on failure: UsersList.jsx:643-677, AdminsList.jsx:492-526, StaffList.jsx:417-435, CategoriesList.jsx:431-465, BranchesList.jsx:581-595, RecentActivity.jsx:160-168. WhatsAppBusiness uses the canonical AppDataTable contract (`loading`, `refreshing`, `error`, `onRetry`, `emptyTitle`, `minRows`) at WhatsAppBusiness.jsx:608-636, and OrgDashboard uses AsyncContentRegion (OrgDashboard.jsx:172-178) with an error+Retry branch at 156-170.
- No whole-page loader on filter/page/tab change: `showSkeleton` is gated on `rows.length === 0` and every list query passes `placeholderData: (prev) => prev` (BranchesList.jsx:343, UsersList.jsx:332, AdminsList.jsx:245, StaffList.jsx:221, CategoriesList.jsx:204, RecentActivity.jsx:66). The inline BrandLoader is the quiet skeleton variant, not the branded page loader (BranchesLoader path: BrandLoader.jsx:14, 36-38), and the initial-load gate latches once settled so it cannot reopen (PageLoadingContext.jsx:8-9, 19-23).
- Background refresh keeps data visible with a refreshing hint rather than a skeleton: WhatsAppBusiness.jsx:363 ("Refreshing status...") plus `refreshing={groupsQ.isFetching || syncing}` at 613; the org lists dim in place via `.orgx-list.is-busy` (org-pages.css:621) with `aria-busy` (UsersList.jsx:683).
- Missing-is-not-zero honoured on the WhatsApp groups data: `row.participantCount ?? 'Not set'` at WhatsAppBusiness.jsx:305, 624 and `match.participantCount ?? 'Participant count not set'` at 569; coverage renders "Inconclusive" rather than a fabricated result (311-313, 602-605).
- Branch dropdowns come from the server roster, never inferred from data: `orgApi.branchesLookup()` (UsersList.jsx:286, StaffList.jsx:194) hitting `/org/branches/lookup`, which returns the full roster for super_admin/admin (backend/src/controllers/org.controller.js:74-77). A roster failure shows a message + Retry instead of an empty control (UsersList.jsx:289-294, StaffList.jsx:197-202).
- Role strings are preserved as payout math — not renamed, not folded: StaffList.jsx:39-46 deliberately keeps `floor_manager` as a selectable "Floor Manager (legacy)" option with the comment "staff_role is payout math", so editing a pre-migration row cannot silently re-class it onto the Other Staff ladder; the toggle copy states the payout consequence (StaffList.jsx:123, 317-319). Role labels are display-only lookups over unchanged values (UsersList.jsx:106, AdminsList.jsx:64, StaffList.jsx:79).
- Role gates come from the server, not from data presence: routes are gated at App.jsx:240-264 (PRIV_ROLES for org, SUPER_ADMIN_ONLY for /org/admins), creating or assigning super_admin is refused server-side (backend/src/controllers/org.controller.js:214-226), the Users form hides the super_admin option for non-super-admins (UsersList.jsx:251, 259-261), and an admin cannot change their own role (AdminsList.jsx:612-615). No can_delete / can_remove_items capability flags exist in the org API, so there are none to honour.
- Indian number formatting via Intl throughout: `fullN` (utils/numberFormat.js:35-36, `toLocaleString('en-IN')`) at OrgDashboard.jsx:186/195/204/213/102, BranchesList.jsx:565, UsersList.jsx:627, AdminsList.jsx:476, StaffList.jsx:401, CategoriesList.jsx:415, RecentActivity.jsx:137; AppPagination uses its own `Intl.NumberFormat('en-IN')` (AppPagination.jsx:3). No manual currency concatenation anywhere in the area.
- Long text truncates with an accessible full value: `title` attributes plus ellipsis on the name/email/branch cells — BranchesList.jsx:168-172, UsersList.jsx:161/165/129 (`title={branchFullList(row)}` for the "+N" branch chips), AdminsList.jsx:106/110/114, StaffList.jsx:100/109, CategoriesList.jsx:82, RecentActivity.jsx:181-182; ellipsis rules at org-pages.css:676-706, 909-910.
- Icon-only controls all carry an accessible name: `aria-label` on every row action (BranchesList.jsx:184/194/203, UsersList.jsx:185/195/204, AdminsList.jsx:132/142/152, StaffList.jsx:124/129/132, CategoriesList.jsx:96/105) and on the filter-chip removers (BranchesList.jsx:113/121/129).
- Mobile filters are a bottom sheet, not a vertical stack of dropdowns: all six list pages use the shared EntityFilterPopover (BranchesList.jsx:93, UsersList.jsx:586, AdminsList.jsx:444, StaffList.jsx:385, CategoriesList.jsx:376), which becomes a fixed bottom sheet with a grab handle on small screens (shared.css:3663-3683).
- Grids use auto-fit/minmax rather than fixed column counts: `.orgx-kpis` (org-pages.css:47), `.orgx-xp__grid` (854), `.wab-summary__facts` (WhatsAppBusiness.css:150), `.wab-form__grid` (200); the only fixed template is the intentional 2-up KPI grid on phones (org-pages.css:54).
- WhatsAppBusiness.css is fully tokenised — every color, space, radius, font-size and control height resolves through theme.css / responsive-system.css vars (e.g. `--touch-target-min` at lines 10/54/252, `--control-height-sm` at 101/374, `--r-card`/`--r-control`/`--r-pill`, `--fs-*`, `--space-*`). No hex, px, rem or shadow literal in the file, and no `font-family` other than `var(--font)` (lines 6, 357).
- Blame-free, no-jargon copy with actionable empty states: "No branches added yet / Add your first showroom to start tracking sales, stock and customers." (BranchesList.jsx:265-268), "Add Other Staff here. RSO, Manager and Floor Manager are login accounts — add them under Users." (StaffList.jsx:430), "Groups have not been synced" + scope explanation (WhatsAppBusiness.jsx:616-617). Errors are routed through `getApiErrorMessage` rather than raw exception text, no "Oops!" and no stack traces.
- Secrets are write-only on the WhatsApp page: blank fields keep the stored encrypted value, placeholders are masked, and the UI says so — WhatsAppBusiness.jsx:417-441 (`connection?.appSecretMasked`, "Leave blank to keep the encrypted secret.") and 456-459; the form clears secret fields after a successful save (line 225).

**Notes:** Verification method: read all 11 assigned files in full, plus the shared machinery they depend on — AppButton.jsx, AppPagination.jsx, SectionCard.jsx, BrandLoader.jsx, FormDrawer.jsx, ConfirmDialog.jsx, AsyncContentRegion.jsx, DateDisplayField.jsx, AppDatePicker.jsx, EntityList.jsx, useApiQuery.js, useModalFocus.js, PageLoadingContext.jsx, utils/numberFormat.js, shared/shared.css, shared/app-button.css, shared/section-card.css, ui/form-overlays.css, ui/date-display-field.css, styles/theme.css, styles/responsive-system.css, styles/globals.css (targeted), styles/vendors-pages.css (for the established datepicker-toolbar fix), App.jsx routes, api/org.js, and backend/src/controllers/org.controller.js. Several plausible-looking defects were checked and are NOT findings, so the orchestrator does not re-open them: (1) the inline BrandLoader in the list cards is the quiet skeleton variant, not the branded page loader, and the initial-page gate latches after first settle (BrandLoader.jsx:14/36-38, PageLoadingContext.jsx:8-9), so filters and pagination never hide the page; (2) `aria-expanded` and `aria-controls` on `role="row"` are valid ARIA and the rows have Enter/Space handlers guarded by `e.target === e.currentTarget` — the real ARIA break is the missing rowgroup, reported separately; (3) UsersList cannot be used to edit or demote an Admin/Super Admin, because `listUsers` hides those rows unless `include_admins=1` from a super_admin (org.controller.js:482-484) and the client never sends it — the residual issue is the reverse (created admins vanish), reported at P3; (4) the raw `<input type="checkbox">` exemption is unused here — there is no bulk row selection on any org page. Two cross-cutting items too minor to file as findings: ConfirmDialog exposes a dedicated `error` prop (ConfirmDialog.jsx:12/43) that all five CRUD pages ignore in favour of stuffing the delete error into `message`, which places it inside the `aria-describedby` region instead of the canonical alert slot; and `IconSearch` is imported but unused in BranchesList.jsx:16, UsersList.jsx:27 and CategoriesList.jsx:27. Finally, three findings are cross-file and need coordinated fixes: the touch-target trio (org-pages.css:354-355, 806-811, 994-995) should be fixed together against `--touch-target-min`; the StaffList grid fix (org-pages.css:671-672 + StaffList.jsx:437) needs a new `.orgx-list--staff` template with its own ≤1100/≤760 overrides; and adopting EntityToolbar/EntityActiveFilters/EntityEmptyState in BranchesList.jsx would simultaneously retire the z-index literal, the 36px filter trigger, the 18px chip removers and roughly 600 lines of dead BranchesList.css.


## CRM customer (MIS, 360, references, celebrations, scheme calling, reviews)

36 findings.

### [P1] Money column header says "PAID TILL DATE" but renders the maturity amount

- **Where:** `web/src/pages/crm/SchemeCalling.jsx:779`
- **Category:** copy
- **Rule:** NUMBERS & COPY — a figure must be labelled for what it is; never fabricate/mislabel a metric. The same field is labelled 'Maturity amount' in this very file (:258 `{ key: 'amount', label: 'Maturity amount', value: amountValue(account.maturity_amount) }` and :434 `<dt>Maturity amount</dt>`), and backend/src/services/schemeCallingSource.service.js:177 maps it from the source column `Maturity_Amount`.
- **Evidence:**

```
header: 'PAID TILL DATE',
            align: 'right',
            render: (row) => <strong title={amountTitle(row.maturity_amount)}>{amountValue(row.maturity_amount)}</strong>,
```
- **Fix:** Rename the column header to 'MATURITY AMOUNT' (keep the same render/title). If a real paid-to-date figure is wanted, it must come from a new API field — do not derive it.

### [P1] Reference KPIs render 0 when the overview request fails (missing is not zero)

- **Where:** `web/src/pages/crm/CustomerReferences.jsx:412`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO. `totals = overview?.totals` (:144) comes from `overviewQ` (:111), but the whole KPI block is gated on the *list* query's data (:405 `{data && (`). When the overview call fails or is still pending and the list succeeds, `totals` is undefined and `fmtN` → `fullN` → `Number(value || 0)` (web/src/utils/numberFormat.js:35) prints "0" for Total References, Showrooms, Active RSOs and Unique Mobiles.
- **Evidence:**

```
value={fmtN(totals?.total)}
                        sub={`${fmtN(totals?.unique_mobiles)} unique numbers`}
```
- **Fix:** Gate the KPI row on `overview` (not the list's `data`) and render 'No data' when a value is absent, e.g. `const kpi = (v) => v == null ? 'No data' : fmtN(v);` — the same file's sibling page already does this at GoogleReviews.jsx:336.

### [P1] Review KPIs render 0 / 0% when the overview request fails

- **Where:** `web/src/pages/crm/GoogleReviews.jsx:330`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO. `totals = overview?.totals` (:165) but the block is gated on the list query (:324 `{data && (`). With the overview failed, Total Reviews / 5-Star / Mapped-to-RSO all print "0" and the subs print "0% of total" (:342, :347, :355, :370). The same card row proves the page knows the correct pattern at :336 `value={totals?.avg_rating != null ? `${totals.avg_rating}` : '—'}`.
- **Evidence:**

```
label="Total Reviews" value={fmtN(totals?.total)}
                        sub={`${fmtN(totals?.replied)} replied`}
```
- **Fix:** Gate on `overview` and wrap the counts: `const kpi = (v) => v == null ? 'No data' : fmtN(v)`; use '—' for the percentage subs when `totals` is absent.

### [P1] All Reviews register clips its last column (RSO + assign control) at phone widths

- **Where:** `web/src/styles/crm-pages.css:601`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — mobile must not clip data and must not body-scroll; a dense table needs a scoped horizontal scroll with min-width. Track minimums sum to 390px + 3×10px gap + 20px row padding (sales-overview.css:198-202) = ~440px min-content, inside `.sov-card.has-footer { overflow: hidden }` (components/shared/section-card.css:16 — the All Reviews Section has a pagination footer, GoogleReviews.jsx:549) whose body is ~335px at a 390px viewport (page padding ~10px + `--space-4` 16px each side). ~100px of the RSO column — including the ✎ assign button (GoogleReviews.jsx:613) — is cut off with no scrollbar. The ≤374px block (:615-634) admits this class of bug but only adds `overflow-x` for three other tables (:626-634).
- **Evidence:**

```
.crx .sov-table--reviews      .sov-tr { grid-template-columns: minmax(96px, 1fr) 64px minmax(110px, 1.3fr) minmax(120px, 150px); }
```
- **Fix:** In the `max-width: 760px` block, give `.crx .sov-table--reviews` (and `--refs`, :598) `overflow-x: auto; -webkit-overflow-scrolling: touch;` with one shared `.sov-tr { min-width: 440px; }` so every row scrolls in step — or migrate the register to AppDataTable + MobileDataCard (see the forked-table finding).

### [P1] Registers are hand-rolled div tables that hide whole columns on mobile instead of MobileDataCard

- **Where:** `web/src/pages/crm/CustomerReferences.jsx:545`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS — a page-local fork of a shared control is a violation; LAYOUT — "tables become MobileDataCard" on mobile. `.hide-sm`/`.hide-md` are `display: none` (styles/sales-overview.css:442, :449), so the reference Date + Showroom + Referred By are unreachable below 760px; the same fork drops Date/Showroom/Reply in GoogleReviews.jsx:567-576 and Showroom/RSO in Celebrations.jsx:781-789. All three also re-implement head/row/empty markup that AppDataTable already owns (used correctly in CustomerMis.jsx:489 and SchemeCalling.jsx:974).
- **Evidence:**

```
<div className={`sov-table sov-table--refs ${busy ? 'is-busy' : ''}`} role="table" aria-label="Customer references">
                        <div className="sov-tr sov-tr--head" role="row">
                            <span role="columnheader" className="hide-sm">Date</span>
                            <span role="columnheader" className="hide-sm">Showroom</span>
```
- **Fix:** Replace each `sov-table` block with `<AppDataTable columns rows getRowId loading error onRetry emptyTitle emptyMessage mobileCard={...} minRows={PAGINATION_PAGE_SIZE} pagination={{…}} />` so the hidden columns become MobileDataCard fields instead of being deleted; delete the matching `sov-table--refs/--reviews/--celebs` templates from crm-pages.css.

### [P2] Celebration photo row can only be opened by clicking a 34px image — no keyboard path

- **Where:** `web/src/pages/crm/Celebrations.jsx:848`
- **Category:** a11y
- **Rule:** A11Y / SHARED COMPONENTS — an action control must be a real button with an accessible name, and mobile touch targets must be ≥ 44px (--touch-target-min). `CelebPhoto` renders `<img … onClick={onClick} />` (:89) with no role, tabIndex or keyboard handler, and crm-pages.css:698-701 sizes it `width: 34px; height: 34px; cursor: pointer`. For an already-celebrated row with a photo this is the ONLY way to reopen the drawer, so keyboard users cannot reach it at all.
- **Evidence:**

```
<CelebPhoto id={row.celebration_id} onClick={() => openCeleb(row)} />
```
- **Fix:** Wrap the thumbnail in `<AppButton variant="ghost" onClick={() => openCeleb(row)} aria-label={`Open celebration for ${row.customer_name || row.customer_id}`}>` and drop the `onClick` from the `<img>`; give the button `min-height/min-width: var(--touch-target)` on mobile.

### [P2] Failed celebration-photo fetch leaves a pulsing skeleton forever

- **Where:** `web/src/pages/crm/Celebrations.jsx:85`
- **Category:** missing-retry
- **Rule:** STATE PATTERNS — a failed request must show a message + Retry, never an infinite spinner. The `.catch(() => {})` swallows the failure and `celeb-thumb--loading` animates indefinitely (crm-pages.css:702 `animation: celebpulse 1.1s ease-in-out infinite`).
- **Evidence:**

```
celebrationsApi.photoObjectUrl(id)
            .then((u) => { if (alive) { setUrl(u); made = u; } else URL.revokeObjectURL(u); })
            .catch(() => {});
        return () => { alive = false; if (made) URL.revokeObjectURL(made); };
    }, [id]);
    if (!url) return <span className={`celeb-thumb celeb-thumb--loading ${className || ''}`} aria-hidden />;
```
- **Fix:** Add `const [failed, setFailed] = useState(false)` set in the catch, and render a static placeholder with a title/label ('Photo could not be loaded') plus a small retry that re-runs the effect (bump a nonce).

### [P2] Correct-dates drawer uses bare native <input type="date"> instead of AppDatePicker

- **Where:** `web/src/pages/crm/Celebrations.jsx:989`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS — a raw `<input type="date">` outside DateDisplayField is a violation. With `layout="inline"` and no label/hint/error, AppInput short-circuits to a bare `<input>` (components/shared/AppInput.jsx:37-52). The same page already uses the canonical control at :599 and :602 (`<AppDatePicker value={from} max={to} … label="From date" />`). The anniversary field at :997 is identical.
- **Evidence:**

```
<AppInput layout="inline" type="date" max={todayYMD()} value={editBday}
                                   onChange={(_value, e) => setEditBday(e.target.value)} />
```
- **Fix:** `<AppDatePicker label="Birthday" value={editBday} max={todayYMD()} onChange={setEditBday} />` — the `max={todayYMD()}` business constraint (no future DOB/DOA) must be kept, AppDatePicker accepts min/max (see CustomerMis.jsx:401-402). Also drop the ad-hoc wrapping `<label>` (:987-994) so the 'Server has: …' note (:992) stops being folded into the field's accessible name.

### [P2] Inline call-status styling is orphaned: CSS targets .celeb-status, JSX renders .celeb-status-field

- **Where:** `web/src/pages/crm/Celebrations.jsx:838`
- **Category:** other
- **Rule:** TOKENS/LAYOUT — page CSS must actually apply. Every rule for this control still uses the old class: crm-pages.css:684 `.crx .celeb-status { width: 100%; height: 32px; … }`, :689-694 the `[data-status="…"]` colour coding, :714 `.celeb-status:disabled`, and :792 `.crx .sov-table--celebs .celeb-status { width: 100% }`. None match `.celeb-status-field`, so the per-status colour coding and the past-month disabled affordance are dead, and the control loses its full-width mobile sizing inside the `auto` track of the ≤760px row grid (crm-pages.css:780). `data-status` is also set on the wrapping cell (:836), where no rule reads it.
- **Evidence:**

```
<AppDropdown className="celeb-status-field"
                                        value={row.call_status} onChange={(nextValue) => setStatus(row, nextValue)}
```
- **Fix:** Rename the CSS block to `.celeb-status-field` and rewrite the status colours against the cell that carries the attribute: `.crx .sov-table--celebs [data-status="wished"] .celeb-status-field { … }`; delete whatever AppDropdown now owns (height/border/background) and keep only width + tone.

### [P2] Raw axios error text is shown to users in CRM error banners and toasts

- **Where:** `web/src/pages/crm/CustomerReferences.jsx:540`
- **Category:** copy
- **Rule:** COPY — no raw API errors shown to users. `err` is `useApiQuery().error` = `r.error.message` (hooks/useApiQuery.js:35) and nothing in the API layer sanitises (api/crm.js / api/client.js just reject the axios error), so the banner prints "Request failed with status code 500" / "timeout of 60000ms exceeded" / "Network Error" — the exact strings utils/errorText.js:66-71 declares "must never reach a user". Same raw value at :131-132 (toasts), Customer360.jsx:79, GoogleReviews.jsx:149-151/423/478/562, Celebrations.jsx:192/777 and SchemeCalling.jsx:402 (rendered inside DetailState, :227).
- **Evidence:**

```
{err && <CrmErrorBanner message={err} onRetry={load} />}
```
- **Fix:** Sanitise once at the boundary: in useApiQuery map `error`/`backgroundError` through `getApiErrorMessage(r.error, 'Could not load this data.')` (utils/errorText.js:73) so every consumer inherits blame-free copy.

### [P2] Drawers discard a filled form with no confirmation (Cancel, Esc and scrim)

- **Where:** `web/src/pages/crm/CustomerReferences.jsx:589`
- **Category:** discard-confirm
- **Rule:** FORMS — unsaved-changes close must raise a discard confirmation. FormDrawer wires Esc and the scrim straight into `onClose` (components/ui/FormDrawer.jsx:29,35) and Cancel calls `setDrawerOpen(false)` directly (:599), so a fully typed referral (showroom, RSO, referrer, customer, mobile) vanishes silently. Same hole in Celebrations.jsx:472-476/881 (typed notes + picked photo) and GoogleReviews.jsx:642/652 (changed RSO). SchemeCalling.jsx:595-603 shows the intended pattern with ConfirmDialog.
- **Evidence:**

```
onClose={() => !saving && setDrawerOpen(false)}
```
- **Fix:** Track dirty (`form !== emptyForm()`), and route close/Cancel through `<ConfirmDialog open={…} title="Discard this reference?" confirmLabel="Discard" cancelLabel="Keep editing" …>` exactly as FocusedSchemeCall does.

### [P2] Scheme-call draft in an expanded queue row is dropped without confirmation

- **Where:** `web/src/pages/crm/SchemeCalling.jsx:993`
- **Category:** discard-confirm
- **Rule:** FORMS — unsaved-changes close must confirm. In the queue the profile form lives in the expanded row (:996-998); collapsing the row, paging (`onChange: (nextPage) => { setPage(nextPage); setExpanded(new Set()); }`, :1004-1006) or changing any filter (:638-641 `setExpanded(new Set())`) unmounts the form and throws away the status/remark/follow-up draft. The focused view guards the identical draft (:579-583 + ConfirmDialog :595) and the profile already publishes `onDraftStateChange` (:326), which the queue never passes.
- **Evidence:**

```
onExpandedChange={setExpanded}
```
- **Fix:** Pass `onDraftStateChange` from the queue too, keep the dirty task id in state, and gate collapse/page/filter changes behind the same ConfirmDialog (or block only the dirty row's collapse).

### [P2] Showroom-wise breakdown shows an empty state instead of an error + retry

- **Where:** `web/src/pages/crm/CustomerReferences.jsx:436`
- **Category:** missing-state
- **Rule:** STATE PATTERNS — every data-fetching region must handle loading/empty/error/loaded in the same container. `loading`/`error`/`onRetry` are not passed, so a failed overview renders CrmBreakdown's empty branch (components/CrmShared.jsx:296-297) and tells the user there are no references when the request actually failed. GoogleReviews.jsx:379-387 has the identical omission, while the sibling RSO breakdown right next to it does it correctly (GoogleReviews.jsx:361-363).
- **Evidence:**

```
<CrmBreakdown
                    id="cref-showrooms"
                    title="Showroom-wise"
                    sub={`${overview?.byShowroom?.length || 0} showrooms`}
                    rows={showroomBars}
                    searchable
                    searchPlaceholder="Search showroom…"
                    emptyText="No references in this window."
                />
```
- **Fix:** Add `loading={overviewQ.isFetching} error={overviewQ.error} onRetry={overviewQ.refetch}` to both Showroom-wise breakdowns.

### [P2] Deep-linked page number is discarded on mount by the filter reset effect

- **Where:** `web/src/pages/crm/CustomerReferences.jsx:97`
- **Category:** pagination
- **Rule:** PAGINATION / correctness — the page state is deliberately seeded from the URL at :90 (`useState(() => Math.max(1, Math.trunc(Number(searchParams.get('page')) || 1)))`) and then written back to the URL at :105, but this effect also runs on mount, so `?page=4` always lands on page 1 and the URL is rewritten to page=1. Identical mount-reset in GoogleReviews.jsx:91 and Celebrations.jsx:130.
- **Evidence:**

```
useEffect(() => { setPage(1); }, [from, to, qDebounced, branchId]);
```
- **Fix:** Skip the first run: `const mounted = useRef(false); useEffect(() => { if (!mounted.current) { mounted.current = true; return; } setPage(1); }, [...]);` — or reset the page inside the individual filter setters.

### [P2] Referral save failure shows only a toast, and validation never moves focus

- **Where:** `web/src/pages/crm/CustomerReferences.jsx:336`
- **Category:** missing-state
- **Rule:** FORMS — an API error needs a toast AND a persistent in-form recovery message; validation needs focus on the first invalid field. The drawer footer only ever shows the validation hint (:593-597), so once the toast auto-dismisses the user has no record of why the save failed. `submitReferral` also just does `setAttempted(true); if (!isValid) return;` (:315-316) with no focus move. SchemeCalling.jsx:392-394 keeps a persistent `formError` and is the pattern to copy.
- **Evidence:**

```
} catch (e2) {
            toast.error(getApiErrorMessage(e2, 'Could not save reference.'));
        } finally {
```
- **Fix:** Add `const [saveError, setSaveError] = useState('')`, set it in the catch, render it in the drawer body with `role="alert"`, clear it on the next submit; keep refs for the five fields and focus the first key of `formErrors` that is non-empty on an invalid submit.

### [P2] Inline call-status dropdown is not blocked while its write is in flight

- **Where:** `web/src/pages/crm/Celebrations.jsx:841`
- **Category:** duplicate-submit
- **Rule:** FORMS — duplicate submit must be blocked (loading + disabled). `setStatus` (:438) optimistically patches the cache and awaits `celebrationsApi.update` with no per-row pending state, and the dropdown is only disabled for past months, so a second selection during the request fires another write (and a failure invalidates, silently reverting both).
- **Evidence:**

```
disabled={locked}
```
- **Fix:** Keep `const [pendingKey, setPendingKey] = useState(null)`, set/clear it around the await in `setStatus`, and pass `disabled={locked || pendingKey === key} loading={pendingKey === key}` to the AppDropdown.

### [P2] Export CSV ignores the active "Unassigned" filter

- **Where:** `web/src/pages/crm/GoogleReviews.jsx:225`
- **Category:** requirement-gap
- **Rule:** Correctness/copy — the export must match what the screen says it is exporting. `onlyUnassigned` (:78) is part of the list query key (:116-117) and the section header advertises it ("· unassigned only", :511), but it is omitted here, so with the Unassigned toggle on the CSV silently contains every review in the window.
- **Evidence:**

```
const response = await googleReviewsApi.list({
                        ...args,
                        from,
                        to,
                        q: qDebounced,
                        rating,
                        branchId,
                    });
```
- **Fix:** Add `unassigned: onlyUnassigned` to the list args inside `fetchAllPages` (and to the filename or a toast note so the scope is obvious).

### [P2] Hardcoded hex colour in the rating tone map

- **Where:** `web/src/pages/crm/GoogleReviews.jsx:173`
- **Category:** hardcoded-token
- **Rule:** TOKENS — no hardcoded hex in JSX; no page-local colour constants. Four of the five tones come from the shared map and the fifth is inlined. The matching CSS is hardcoded too: crm-pages.css:253-257 `.gr-rating--5 { color: #10b981; } … .gr-rating--2 { color: #fb923c; }`.
- **Evidence:**

```
const tone = { 5: TONES.emerald, 4: TONES.sky, 3: TONES.amber, 2: '#fb923c', 1: TONES.rose };
```
- **Fix:** Add the missing tone to `TONES` in components/CrmShared.jsx (e.g. `orange`) sourced from a theme token, use `TONES.orange` here, and convert the `.gr-rating--N` colours to the same tokens.

### [P2] Bill-item quantity has no unit and renders missing as 0

- **Where:** `web/src/pages/crm/components/CustomerPurchases.jsx:87`
- **Category:** missing-unit
- **Rule:** NUMBERS & UNITS — a weight/qty must always carry its unit (pcs for pieces); MISSING IS NOT ZERO. `fullN` is `Number(value || 0).toLocaleString(...)` (utils/numberFormat.js:35), so a null qty prints "0". The weights in the same column set are handled correctly by the guarded helper at :13 (`weight = (value, unit) => value == null ? 'Not available' : `${fullN(value, 3)} ${unit}``). Mobile card repeats it at :101.
- **Evidence:**

```
{ key: 'qty', header: 'Quantity', align: 'right', render: (row) => fullN(row.qty) },
```
- **Fix:** Add `const qty = (value) => value == null ? 'Not available' : `${fullN(value)} pcs`;` and use it in both the column render and the mobile card field.

### [P2] Missing return amount renders as a currency zero (or ₹NaN)

- **Where:** `web/src/pages/crm/components/CustomerPurchases.jsx:147`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO. `amount()` only guards `value == null` (:10), but the expression converts first: `Number(null)` → 0 → renders a signed zero, and `Number(undefined)` → NaN → renders "₹NaN". The tooltip on the same cell correctly says 'Not available' (`fullRs`, :12), so the cell and its own tooltip disagree.
- **Evidence:**

```
{ key: 'return_amt', header: 'Returns', align: 'right', render: (bill) => <span title={fullRs(bill.return_amt)}>{amount(-Math.abs(Number(bill.return_amt)))}</span> },
```
- **Fix:** `render: (bill) => bill.return_amt == null ? <span>Not available</span> : <span title={fullRs(bill.return_amt)}>{amount(-Math.abs(Number(bill.return_amt)))}</span>`

### [P2] Total Bills KPI is abbreviated with no full value in a tooltip

- **Where:** `web/src/pages/crm/Customer360.jsx:157`
- **Category:** missing-tooltip
- **Rule:** NUMBERS — large amounts abbreviated in the cell must carry the FULL value in title/tooltip. `fmtN` uses `notation: 'compact'` (:29, :33), so 1,240 bills shows as "1.2K", and this card (unlike the three beside it at :165, :173, :181) passes no `title`.
- **Evidence:**

```
value={fmtN(lifetime.total_bills)}
```
- **Fix:** Add `title={lifetime.total_bills == null ? undefined : new Intl.NumberFormat('en-IN').format(Number(lifetime.total_bills))}` to the Total Bills CrmKpiCard (a `fullN`-style formatter alongside the existing compact one).

### [P2] Upload dropzone is a div with role="button" and a scroll-jumping Space handler

- **Where:** `web/src/pages/crm/Celebrations.jsx:934`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS / A11Y — a real action control must be a button (AppButton), and Space on a faux button must `preventDefault()` or the page scrolls behind the drawer. The dropzone is also styled with hardcoded values (crm-pages.css:737-742 `border: 1.5px dashed …; border-radius: 12px; padding: 20px; font-size: 13px`).
- **Evidence:**

```
<div className="celeb-drop" role="button" tabIndex={0}
                                     onClick={() => fileRef.current?.click()}
                                     onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileRef.current?.click(); }}>
```
- **Fix:** Render `<AppButton variant="secondary" className="celeb-drop" onClick={() => fileRef.current?.click()} icon={<IconUpload size={18} />}>` (a real button handles Enter/Space natively), and move the dashed styling onto that class using tokens.

### [P2] Brand page loader used for section- and row-level regions

- **Where:** `web/src/pages/crm/SchemeCalling.jsx:232`
- **Category:** page-loader-misuse
- **Rule:** STATE PATTERNS — the big brand/page loader is only for initial route/data readiness. Here it fills an expanded table row (`DetailState`, returned at :401), and the same misuse appears for in-card regions at Celebrations.jsx:779, GoogleReviews.jsx:425/480/565 and CustomerReferences.jsx:483/543.
- **Evidence:**

```
<BrandLoader label="Loading scheme and call history…" />
```
- **Fix:** Use `AsyncContentRegion` with a small skeleton (or `TableSkeleton`) for these regions, and let AppDataTable's own `loading`/`minRows` cover table bodies; keep BrandLoader for route-level readiness only.

### [P2] Save buttons change their label while saving, so the button width jumps

- **Where:** `web/src/pages/crm/CustomerReferences.jsx:605`
- **Category:** copy
- **Rule:** FORMS — button width must not change while saving. AppButton already swaps the icon for a spinner and disables itself when `loading` is set (components/shared/AppButton.jsx:25, :39), so the label swap only shrinks the control mid-request. Same pattern at GoogleReviews.jsx:658 and Celebrations.jsx:885 and :972; SchemeCalling.jsx:537-539 keeps a static label.
- **Evidence:**

```
{saving ? 'Saving…' : 'Save Reference'}
```
- **Fix:** Keep the label constant (`Save Reference`) and rely on `loading={saving}` for the busy affordance.

### [P2] Percentages rendered without the mandated one decimal (and 0% when data is missing)

- **Where:** `web/src/pages/crm/GoogleReviews.jsx:342`
- **Category:** copy
- **Rule:** NUMBERS — percentages use one decimal. `safePct` returns a Number (components/CrmShared.jsx:69-73), so 30 renders "30%" and 0 renders "0%" even when the numerator/denominator are missing. Same at :347 (`${safePct(totals?.assigned, totals?.total)}% tagged · ${replyRate}% replied`), Celebrations.jsx:621 and CustomerReferences.jsx:158. CrmShared already exports the correct helper at :75 (`pctStr`), and CrmBars formats bar percentages properly (:224).
- **Evidence:**

```
sub={`${fiveShare}% of total`}
```
- **Fix:** Use `pctStr(num, den)` from CrmShared for these subs, and render '—' when either side is null instead of a computed 0%.

### [P2] Follow-up validation message is not under its field and does not move focus

- **Where:** `web/src/pages/crm/SchemeCalling.jsx:362`
- **Category:** missing-state
- **Rule:** FORMS — validation must render under the offending field and focus must move to the first invalid field. The message renders once at the bottom of the form (:535 `<p className="scheme-call-form__error" role="alert">`) while AppDropdown and AppInput both accept an `error` prop, and focus stays on the submit button. (Note the `min={todayIso()}` bound at :518 is a business constraint and must be kept.)
- **Evidence:**

```
if (status === 'follow_up' && !followUpDate) {
            setFormError('Choose a follow-up date for Follow-up status.');
            return;
        }
```
- **Fix:** Keep a `fieldErrors` object, pass `error={fieldErrors.followUpDate}` to the Follow-up AppInput (and `error={fieldErrors.status}` to the AppDropdown), and focus that input via a ref when the check fails; keep the footer message only for API failures.

### [P3] role="tablist" on a div of plain buttons; Unassigned toggle has no aria-pressed

- **Where:** `web/src/pages/crm/GoogleReviews.jsx:680`
- **Category:** a11y
- **Rule:** A11Y — proper roles/ARIA. A `tablist` must contain `role="tab"` children with `aria-selected` and controlled tabpanels; AppButton renders a plain `<button>`, so screen readers announce a broken widget. Relatedly, the list's Unassigned toggle (:520-523) signals state only by colour variant and a literal "✓" in the label, with no `aria-pressed`.
- **Evidence:**

```
<div className="gr-assign-scope" role="tablist" aria-label="RSO list scope">
                                <AppButton size="sm" variant={!assignAll ? 'primary' : 'ghost'} onClick={() => setAssignAll(false)}>This showroom</AppButton>
```
- **Fix:** Swap `role="tablist"` for `role="group"` and add `aria-pressed={!assignAll}` / `aria-pressed={assignAll}` to the two scope buttons; add `aria-pressed={onlyUnassigned}` to the Unassigned toggle and drop the "✓" from the label.

### [P3] Celebration KPI fallback fabricates zeros for absent metrics

- **Where:** `web/src/pages/crm/Celebrations.jsx:196`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — a metric default of 0 is a bug. Today backend/src/services/celebrations.service.js:288 always returns `kpis`, so this is latent rather than live, but the fallback is exactly the pattern the rulebook forbids and will silently print "0 To Wish" the moment the payload shape changes.
- **Evidence:**

```
const kpis  = data?.kpis || { total: 0, wished: 0, celebrated: 0, pending: 0 };
```
- **Fix:** `const kpis = data?.kpis || {};` and let the formatter print the absent state (`fmtN` needs the same null guard as the other CRM pages: `v == null ? 'No data' : fullN(v)`).

### [P3] Customer MIS KPI and Kitty regions show "No data" on a failed load, with no error or retry

- **Where:** `web/src/pages/crm/CustomerMis.jsx:446`
- **Category:** missing-state
- **Rule:** STATE PATTERNS — loading/empty/error/loaded in the same container. When the report request fails outright, `report.loading` is false and `summary` is `{}` (:314), so all four KPIs and the Kitty facts (:468-472) render "No data" with no indication that anything failed; only the tables below receive `error`/`onRetry` (:457, :491). `AsyncContentRegion` has no error prop (components/ui/AsyncContentRegion.jsx:31-38), so the state must be handled by the page.
- **Evidence:**

```
<ResponsiveGrid mobile={2} tablet={2} desktop={4} className="customer-mis__metrics" aria-label="Customer sales summary">
                <Metric label="Net Sales" loading={initialLoading} value={money(summary.net_sales)} title={money(summary.net_sales, false)}
```
- **Fix:** When `report.error` is set, render an error + `Try again` notice above the metrics (reuse the `.customer-mis__notice` markup at :433) and skip the metric/kitty shells rather than printing 'No data' for every figure.

### [P3] Mobile segment cards forced into two fixed columns

- **Where:** `web/src/pages/crm/CustomerMis.css:253`
- **Category:** fixed-grid
- **Rule:** LAYOUT — grids must use `repeat(auto-fit, minmax(...))` or ResponsiveGrid, never a hardcoded column count. Inside the ≤767px block this puts two five-field MobileDataCards side by side (~155px each at 360px), which cramps the label/value rows the shared card lays out horizontally.
- **Evidence:**

```
.customer-mis__segment-table .mobile-data-card__list { grid-template-columns: repeat(2, minmax(0, 1fr)); }
```
- **Fix:** `grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--cols-kpi-min)), 1fr));` so the cards collapse to one column on narrow phones.

### [P3] CRM page root declares a page-local colour constant and hardcoded spacing

- **Where:** `web/src/styles/crm-pages.css:28`
- **Category:** hardcoded-token
- **Rule:** TOKENS — no page-local colour constants or re-declared tokens, and no hardcoded px. This is the root of four pages in this area (CustomerReferences.jsx:370, GoogleReviews.jsx:307, Celebrations.jsx:568, Customer360 via `crx`), and the hardcoded indigo contradicts the Pearl palette the code otherwise uses.
- **Evidence:**

```
.page.crx {
    display: flex;
    flex-direction: column;
    gap: clamp(12px, 1.6vw, 18px);
    padding-top: clamp(12px, 1.6vw, 18px);
    padding-bottom: 28px;
    --accent: #4f46e5; /* legacy var consumers resolve to brand indigo */
}
```
- **Fix:** Delete `--accent` (or alias it to `var(--color-primary)`) and replace the clamps/28px with `--section-gap` / `--space-*`.

### [P3] CRM pages bypass PageContainer for a legacy .page div

- **Where:** `web/src/pages/crm/GoogleReviews.jsx:307`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS — PageContainer is the canonical page shell; the same area uses it correctly at CustomerMis.jsx:382, Customer360.jsx:87 and SchemeCalling.jsx:585/809. Using the raw `.page` class inherits the legacy globals.css `.page` padding cascade (four competing definitions, e.g. globals.css:863, :4511, :5694, :6660) instead of the shared container's responsive padding. Same at CustomerReferences.jsx:370 and Celebrations.jsx:568.
- **Evidence:**

```
<div className="page crx cref-page">
```
- **Fix:** `<PageContainer className="crx cref-page">` and drop the `.page` class from these three roots.

### [P3] Hardcoded px sizing that fights the shared control it overrides

- **Where:** `web/src/styles/crm-pages.css:276`
- **Category:** hardcoded-token
- **Rule:** TOKENS — no hardcoded px in CSS. These override AppButton, whose own `min-height`/`min-width` win anyway (components/shared/shared.css:86, :176-177), so the `height` declaration is dead and only a 24px width survives on desktop — a lopsided control. Same shape at :675-677 (`.celeb-editbtn { width: 22px; height: 22px; }`), :698-703 (`.celeb-thumb` 34px / `--lg` `max-height: 280px`) and :307-312 (`.crx-shopfilter .ss-trigger { height: 36px; … font-size: 13.5px }`, fully dead because ui/searchable-select.css:20-21 sets `height/min-height: var(--control-height-md) !important`, and its comment refers to a "native rating / per-page dropdown" that is now an AppDropdown, GoogleReviews.jsx:536).
- **Evidence:**

```
.gr-rso__btn { flex: none; margin-left: auto; display: inline-flex; align-items: center; justify-content: center;
    width: 24px; height: 24px; border-radius: var(--radius-md); cursor: pointer;
```
- **Fix:** Delete the dead `height`/`min-height`/`font-size` overrides and express the remaining icon-button sizing in tokens (`--control-height-sm`, `--space-*`, `--touch-target` on mobile).

### [P3] Category-mix meta prints "No data pcs" and silently sums missing pieces as 0

- **Where:** `web/src/pages/crm/Customer360.jsx:212`
- **Category:** copy
- **Rule:** COPY / MISSING IS NOT ZERO — `fmtN` returns the string 'No data' for null (:33), which concatenates into "No data pcs"; and the section subtitle at :198 sums with `Number(row.pieces) || 0`, so absent piece counts read as 0 pcs in the header.
- **Evidence:**

```
meta: `${fmtN(row.pieces)} pcs${Number(row.return_value) > 0 ? ` · ${fmtRsLoss(row.return_value)} ret` : ''}`,
```
- **Fix:** Build the meta conditionally (`row.pieces == null ? 'Pieces not available' : `${fmtN(row.pieces)} pcs``) and show 'No data' for the total when any row's pieces are missing instead of adding 0.

### [P3] Raw checkbox with hardcoded box size for "Mark as celebrated"

- **Where:** `web/src/pages/crm/Celebrations.jsx:922`
- **Category:** hardcoded-token
- **Rule:** SHARED COMPONENTS / TOKENS — a raw checkbox is only accepted for row selection; this is a real form control that gates a lifecycle action, and it is sized with hardcoded px (crm-pages.css:735 `.celeb-check input { width: 17px; height: 17px; … }`). The wrapping label only gets a 44px min-height below 760px (crm-pages.css:791), so at 761-1023px the hit area is the 17px box plus text.
- **Evidence:**

```
<input type="checkbox" checked={celChecked} onChange={(e) => setCelChecked(e.target.checked)} />
```
- **Fix:** Express the box size in tokens (`inline-size: var(--space-4)`) and give `.celeb-check` `min-height: var(--touch-target)` at all widths; if a shared checkbox/switch is added later, adopt it here.

### [P3] FormDrawer width passed as a raw number, inlining a px value

- **Where:** `web/src/pages/crm/CustomerReferences.jsx:590`
- **Category:** hardcoded-token
- **Rule:** TOKENS — no hardcoded px in inline styles. FormDrawer turns a number into `${width}px` and writes it into `style={{ '--drawer-w': resolvedWidth }}` (components/ui/FormDrawer.jsx:31, :39), bypassing the component's own `var(--drawer-w-responsive)` default. Same at GoogleReviews.jsx:643 (`width={460}`) and Celebrations.jsx:877 (`width={460}`) / :964 (`width={440}`).
- **Evidence:**

```
width={460}
```
- **Fix:** Drop the `width` prop so the responsive token default applies, or pass a token string (`width="var(--drawer-w-md)"`).

**Already satisfied in this area (24):**

- Canonical pagination (AppPagination, fixed 15/page, attached below its list, no page-size selector, no numbered pages): CustomerMis.jsx:506-507 + web/src/constants/pagination.js:7; CustomerReferences.jsx:121-122 and :527-537; GoogleReviews.jsx:549-559; Celebrations.jsx:701-711; SchemeCalling.jsx:1000-1010; client-side pagers all route through useClientPager, which hardcodes PAGINATION_PAGE_SIZE (components/shared/useClientPager.js:28) — CustomerMis.jsx:159, CustomerRelationship.jsx:72/128/182/214, CustomerPurchases.jsx:141. Copy comes from the shared component (components/shared/AppPagination.jsx:71-73 'Total pages: N' / 'Records: N').
- Mobile filters are in the canonical drawer, not a vertical stack: every filter set uses AppFilterBar (CustomerMis.jsx:383, CrmShared.jsx:123 for CustomerReferences/GoogleReviews, Celebrations.jsx:578 and :713, SchemeCalling.jsx:845) and components/shared/shared.css:4962-4980 hides `.app-filter-bar__desktop` and shows the drawer trigger below 47.9375rem.
- Esc closes drawers, focus is trapped and RESTORED to the trigger: FormDrawer delegates to useModalFocus (components/ui/FormDrawer.jsx:29) which captures `document.activeElement` (useModalFocus.js:42) and refocuses it on unmount (useModalFocus.js:105-108); Esc at :74-78, Tab trap at :78-89. AppFilterBar restores focus to its trigger on close (AppFilterBar.jsx:40-43) and traps Tab/Esc (:135-153).
- Background refresh keeps loaded data and shows a refreshing hint instead of a skeleton: CustomerMis.jsx:431 + :490 (`refreshing={report.isFetching && Boolean(data)}`), SchemeCalling.jsx:933 + :980, CustomerPurchases.jsx:96 and :71, Customer360.jsx:124.
- backgroundError surfaced as a quiet stale-data notice with retry: CustomerMis.jsx:433, Customer360.jsx:124, CustomerPurchases.jsx:42 and :92, SchemeCalling.jsx:423-426 and :945-954.
- Table regions handle loading/empty/error/retry in one container via AppDataTable: CustomerMis.jsx:107-111 and :489-493, SchemeCalling.jsx:974-990, CustomerPurchases.jsx:71-75, :96-98 and :151-155.
- MISSING IS NOT ZERO honoured in the formatter layer of the newer pages: CustomerMis.jsx:50-52 (`count`/`money` return 'No data'), :64 (`purchaseDate` distinguishes 'Purchase history incomplete' from 'No purchase in available history'), Customer360.jsx:33-37, CustomerRelationship.jsx:9-11, SchemeCalling.jsx:120-137 ('—' for absent) and :143-150 (`getDueMeta` returns 'Pending data unavailable' rather than 0 pending).
- Branch roster kept whole with coverage state rather than dropped or zeroed: CustomerMis.jsx:70-72 (`branchState`), :335 (every roster branch is an option, labelled with its coverage), :434-436 (missing-showroom notice), :522-524 (per-showroom coverage list); SchemeCalling.jsx:114-118 and :965-972 ('Missing showrooms are not counted as zero').
- Indian formatting via Intl.NumberFormat('en-IN') everywhere, no manual currency concat: CustomerMis.jsx:18-24, Customer360.jsx:29-32, CustomerPurchases.jsx:9-11, CustomerRelationship.jsx:6-7, SchemeCalling.jsx:57-74.
- Abbreviated amounts carry the full value in a tooltip: CustomerMis.jsx:74 (`<span title={money(value, false)}>`), :447-451 (KPI `title`), CustomerPurchases.jsx:48/:89/:146-148, CustomerRelationship.jsx:136/:145, SchemeCalling.jsx:433-434/:781/:816.
- Weights carry the correct unit per context: CustomerPurchases.jsx:88 and :102-104 — gross/net in `g`, diamond in `ct`, via the guarded `weight()` helper at :13.
- Duplicate submit blocked: SchemeCalling.jsx:357 (`if (savingRef.current || !editable) return;`) plus `loading={saving}` on the submit button (:537) and `disabled={saving}` on every field (:513, :521, :530).
- API error shows a toast AND a persistent in-form recovery message: SchemeCalling.jsx:391-394 (`setFormError(message); toast.error(message);`) rendered at :535 with role="alert".
- Unsaved-changes discard confirmation with the app dialog: SchemeCalling.jsx:579-583 + :595-603 (ConfirmDialog 'Discard call changes?'), plus a beforeunload guard at :327-335.
- No window.confirm / window.alert / window.prompt anywhere in the eight assigned files (all dialogs go through FormDrawer/ConfirmDialog; verified by grep).
- Business-constraint native bounds preserved: SchemeCalling.jsx:518 `min={todayIso()}` on the follow-up date; Celebrations.jsx:989/:997 `max={todayYMD()}` on the corrected birthday/anniversary; CustomerMis.jsx:401-402 `max={to}` / `min={from} max={businessToday}`; Celebrations.jsx:599/:602 from/to bounds.
- Past-month lock (server-mirrored) enforced in the UI without inferring permission from data: Celebrations.jsx:50-51, :439, :487-490, :841, :854-857, :913-918; role gates read explicit role flags at Celebrations.jsx:105, GoogleReviews.jsx:62-68 (`canEdit` respects the server's `rso_manager_locked`), CustomerReferences.jsx:81.
- Filter/tab/page changes do not hide the page behind a loader: CustomerMis.jsx:379 uses initial-only `report.loading`; CustomerReferences.jsx:123, GoogleReviews.jsx:118, Celebrations.jsx:159 and SchemeCalling.jsx:660 all set `placeholderData: (prev) => prev`.
- Disabled/offline queries do not hold the page in loading: hooks/useApiQuery.js:28-31 gates on `isPending && isFetching`; used with `enabled` at GoogleReviews.jsx:129/:144, Celebrations.jsx:178/:186.
- Long text truncates with an accessible full value: CustomerMis.css:138-145 + CustomerMis.jsx:176/:367/:372 (title on every truncated cell), SchemeCalling.css:130-137 with titles at SchemeCalling.jsx:181/:188-189/:195/:202-203, Customer360.css:86-89 (`white-space: pre-wrap` for remarks).
- No z-index literals in the area's own CSS: SchemeCalling.css:15 uses `var(--z-header)`; CustomerMis.css and Customer360.css declare none. All custom properties referenced by the three page stylesheets resolve to real definitions (verified against styles/ + components/**.css).
- Oswald-only typography: the page stylesheets set `font-family: var(--font)` (CustomerMis.css:7, SchemeCalling.css:5) or inherit; no other font family is declared in the assigned files or their CSS.
- Empty states are friendly and name the next action: CustomerMis.jsx:110-111, :187-188, :492-493 (with a Reset filters action); SchemeCalling.jsx:984-990; CustomerPurchases.jsx:154-155 (distinguishes 'Purchase data unavailable' from 'No linked purchases yet'); CustomerRelationship.jsx:173-174, :205-206, :247 (explains why the user cannot create the data).
- Tablet/desktop density handled without right-side dead space: CustomerMis.css:237-239 (two segment tables side by side from 1280px), SchemeCalling.css:337-342 (1.25fr/1fr two-column profile collapsing at 63.9375rem), Customer360.css:122-128 (scoped scroll with `scrollbar-gutter: stable`), and auto-fit grids at SchemeCalling.css:259/:311/:384 and CustomerMis.css:161.

**Notes:** Scope note: four of the eight assigned pages (CustomerReferences, GoogleReviews, Celebrations, Customer360) have no page-local stylesheet — their styles live in the shared web/src/styles/crm-pages.css, so several findings are anchored there. I limited CSS findings to the blocks that exist only for my pages (`sov-table--refs/--refrso/--reviews/--celebs`, `gr-*`, `celeb-*`, `crx-shopfilter`, `.page.crx`); the rest of that file (crx-funnel, crx-bars, crmshowrooms/crmrsos/cohort/coldleads/returners/fullreturns templates, crx-pill/crx-badge/crx-error) belongs to the CRM dashboard/conversion/returns pages and is full of the same hardcoded px/hex — whoever owns those pages should get it, and the two of us should not both rewrite the file.

Cross-cutting fixes worth doing once rather than per page: (1) sanitise `error`/`backgroundError` inside hooks/useApiQuery.js with getApiErrorMessage — that single change clears the raw-axios-text finding in all five pages; (2) `fmtN` in components/CrmShared.jsx:63 is `Number(value || 0)`, so every CRM KPI built on it prints 0 for missing data — giving it a null guard (like Customer360.jsx:33) fixes the two P1 zero-for-missing findings and prevents recurrences; (3) migrating the three `sov-table` registers to AppDataTable + MobileDataCard removes the mobile column-hiding, the ≤496px clipping and roughly 60 lines of hardcoded px column templates at once.

Claims I checked and did NOT file: the 22-24px `.gr-rso__btn` / `.celeb-editbtn` and the 36px `.crx-shopfilter .ss-trigger` are not real touch-target violations — the shared `min-height/min-width: var(--touch-target)` (shared.css:176-177) and `height: var(--control-height-md) !important` (ui/searchable-select.css:20-21) win the cascade, so I downgraded these to dead/hardcoded CSS. Celebrations.jsx:659 `issues.totals.affected` looked like an unguarded dereference but backend/src/services/celebrations.service.js:348-349 always returns `totals`, so it is safe. CRM mobile filters are genuinely in the drawer (I verified AppFilterBar's own media query) despite crm-pages.css:75 styling the same children as a stack — those children are the drawer body.

Breakpoint drift worth a decision by whoever owns crm-pages.css: it collapses columns at 1100px / 760px / 374px while the design system's shared components switch at 48rem/64rem (767px/1023px). Between 761px and 767px the CRM registers still render their desktop column set, and the ≤760 band is where the clipping finding bites. Aligning on 47.9375rem/63.9375rem would remove the gap.


## CRM core (dashboard, conversion, non-conversion, returns, data fill)

33 findings.

### [P0] "Walked-in" KPI and the whole Walk-in Funnel are customer registrations, not visits

- **Where:** `web/src/pages/crm/CrmDashboard.jsx:147`
- **Category:** requirement-gap
- **Rule:** CRITICAL owner requirement: no page may present customer registrations as reception walk-ins or as a visit-conversion denominator; a conversion ratio without a real visit source must be labelled, not fabricated. Also "Never fabricate a metric."
- **Evidence:**

```
label="Walked-in"
 value={fmtN(kpis.walked_in)}
 sub="new customer IDs created"
```
- **Detail:** backend/src/services/crmInsights.service.js:82-115 defines walked_in as `SELECT c.unique_customer_id FROM crm.v_customers c WHERE c.created_date BETWEEN $1 AND $2` -> `COUNT(*) FROM wc_flags`. It is a count of customer IDs CREATED in the window, i.e. registrations. There is no reception/visit source in the payload at all. The page nonetheless labels it "Walked-in" (line 146), computes conversion_pct against it (line 154 `${Number(kpis.conversion_pct||0).toFixed(1)}%`), titles the section "Walk-in Funnel" (line 191), labels the bar `aria-label="Walk-in conversion split"` (line 204), names the legend item "Walked-in" (line 217), and heads the showroom column "Walked" (line 259). The only disclosure anywhere is the 12-word `sub` on one of six KPI cards; every other surface on the page asserts a visit metric the database cannot produce. The page header tag (line 44, "Customer walk-ins, conversion, returns and showroom follow-up pulse.") repeats the claim.
- **Owner requirement:** CRITICAL-walkin-source
- **Fix:** Relabel the metric to its real source everywhere on the page: KPI label "New Customer IDs" (keep sub "created in this window"), section title "Registration -> Purchase Funnel", legend "Registered", column "New IDs", and change the derived ratio's label from "Conv %" to "Purchase % of new IDs". Do not rename the API field; rename only the display strings. If a true walk-in count is ever captured, it becomes a separate KPI.

### [P0] Conversion Funnel page states walk-in cohorts with zero disclosure of the real source

- **Where:** `web/src/pages/crm/CrmConversion.jsx:136`
- **Category:** requirement-gap
- **Rule:** CRITICAL owner requirement: conversion ratios without a real visit source must be labelled, not fabricated.
- **Evidence:**

```
label="Walked-in Cohort"
 value={fmtN(totals.walked)}
 sub={`${cohort.length} walk-in months`}
```
- **Detail:** backend/src/services/crmInsights.service.js:555-558 builds the cohort from `to_char(date_trunc('month', c.created_date),'YYYY-MM') AS walkin_month` over crm.v_customers — registration month, renamed "walkin_month" in SQL and then surfaced verbatim. Unlike CrmDashboard this page carries NO disclosing sub-line anywhere: "Walked-in Cohort" (136), "walk-in months" (138, 191), page tag "Walk-in cohorts, time-to-first-purchase and kitty conversion split" (62), table aria-label "Walk-in cohort conversion" (193), column "Walked" (196), and the histogram bucket label `pre_walkin: 'Bought before walk-in'` (40) — which is really "bought before being registered", a routine event, not an anomaly. Every percentage on the page (144 `pctStr(totals.ever, totals.walked)`, 151, 198 "Ever %") uses registrations as the denominator while calling it a walk-in rate.
- **Owner requirement:** CRITICAL-walkin-source
- **Fix:** Rename the page's display strings to the registration cohort: KPI "New-Customer Cohort", sub "N registration months", column "New IDs", table aria-label "Registration cohort conversion", and bucket label 'pre_walkin' -> 'Bought before registration'. Add one line of sub-copy under the KPI strip stating the denominator is customer IDs created, not counted visits.

### [P1] Cold-lead list prints the registration date under a "Walked-in" column header

- **Where:** `web/src/pages/crm/CrmNonConversion.jsx:179`
- **Category:** requirement-gap
- **Rule:** CRITICAL owner requirement: registrations must not be presented as reception walk-ins. Also "Never fabricate a metric."
- **Evidence:**

```
<span role="columnheader" className="hide-md">Walked-in</span>
...
<span className="crx-plain hide-md" role="cell">{formatDate(row.created_date)}</span>
```
- **Detail:** The cell at line 206 renders `row.created_date`, which backend/src/services/crmInsights.service.js:351 selects as `c.created_date` from crm.v_customers. The column header (179) calls it "Walked-in", the Days column (180/207 `{fmtN(row.days_since_walkin)}d`) is `(CURRENT_DATE - c.created_date)` (service line 352), and the CSV export labels it `'Walked-in Date'` (line 108). A caller reading "walked in 42 days ago" is being told a visit happened on a day only a record was created.
- **Owner requirement:** CRITICAL-walkin-source
- **Fix:** Change the column header and the CSV label to "Registered" / "Registered Date", and the Days column tooltip/header to "Days since registration". No data change.

### [P1] Showroom Pulse silently drops roster branches and labels the survivors "showrooms"

- **Where:** `web/src/pages/crm/CrmDashboard.jsx:235`
- **Category:** zero-for-missing
- **Rule:** BRANCH ROSTER: branch lists/counts come from the server roster; a branch present in the roster but absent from data must render as a row with coverage:false — never dropped, never shown as 0.
- **Evidence:**

```
: `${branches.length} showrooms · ${rangeLabel}`}
```
- **Detail:** backend/src/services/crmInsights.service.js:165-183 builds the grid as `FROM cust_per_branch c FULL OUTER JOIN bills_per_branch p ON ... LEFT JOIN branches br ON br.id = COALESCE(...)`. The roster (`branches`) is only joined to enrich rows that already exist, so a showroom with no customers created AND no bills in the window produces no row at all and vanishes from the table, the search box, and the "N showrooms" count. The page has no coverage concept: it renders `branchPager.pageRows` (line 270) and prints `branches.length` as the showroom count. Per MEMORY this is exactly the KHO (never sells) / N18 (opened 15-Aug-2026) hazard — the branch the owner most needs to see as "no data" is the one that disappears. Worse, service line 173 `COALESCE(c.walked_in, 0) AS walked_in` means a branch with bills but no registrations arrives as a hard 0, and the UI then prints "0" and a 0.0% conversion bar (lines 296, 300) as if measured.
- **Fix:** Have /crm/dashboard right-join the branch roster so every roster branch returns a row carrying `coverage: false` when it has no customer or bill data, then in this page render those rows with "No data" in every metric cell (not 0/0.0%), exclude them from `totals`, and change the sub-line to `${branches.length} showrooms (${withCoverage} reporting)`.

### [P1] Data Fill Rate drops showrooms with no customers and calls the remainder the showroom count

- **Where:** `web/src/pages/crm/CrmDataFillRate.jsx:248`
- **Category:** zero-for-missing
- **Rule:** BRANCH ROSTER: a branch in the roster but absent from data must render as coverage:false, never dropped. MISSING IS NOT ZERO.
- **Evidence:**

```
sub={`${showroomTotal} showrooms · % of data filled`} defaultOpen
```
- **Detail:** backend/src/services/crmDataFill.service.js:149-159 is `FROM crm.customers c JOIN core.branches b ON b.id = c.branch_id ... GROUP BY b.id`, and the count at 143-147 is `COUNT(DISTINCT b.id)` over the same inner join. A showroom that registered ZERO customers in the window is therefore absent from `byShowroom` and from `showroomTotal`. On a data-QUALITY page this inverts the meaning: the branch with the worst possible capture (nothing captured at all) is the one that silently disappears, and `showroomTotal` is printed as "N showrooms". Line 263-265 renders whatever array arrives (`showroomBars.length ? <CrmBars/> : <CrmEmptyState/>`) with no roster reconciliation.
- **Fix:** Right-join core.branches in byShowroomSql so zero-customer showrooms return with `total: 0, coverage: false`, and render those bars as "Awaiting data" rows (no bar, no %) rather than omitting them; label the sub-line `${showroomTotal} of ${rosterTotal} showrooms reporting`.

### [P1] RSO Pulse presents a server top-10 slice as the full RSO list, with partial sums labelled "Total"

- **Where:** `web/src/pages/crm/CrmDashboard.jsx:369`
- **Category:** copy
- **Rule:** Never fabricate a metric. Copy: no misleading labels. Empty states must explain rather than mislead.
- **Evidence:**

```
: `${rsos.length} RSOs · by emp code`}
```
- **Detail:** backend/src/services/crmInsights.service.js:186-204 ends `ORDER BY net_value DESC LIMIT 10`. Three consequences on this page: (1) line 369 prints "10 RSOs" (or 9, after `withoutAdminRso` at line 82 strips ADMIN client-side AFTER the server limit) as if that were the RSO population; (2) line 454 `Total · {rsoPager.filtered.length} RSOs` sits on a row of sums (`rsoTotals`, lines 102-108) that are the top-10 sums only, presented with the same "TOTAL" styling as the showroom grand total; (3) the AppSearchBar at 372-375 can only match inside those 10 rows, so searching any other RSO yields "No RSO matches “X”." (line 466) — the app telling the user an existing employee does not exist.
- **Fix:** Title the section "Top 10 RSOs by net", change the sub to `Top ${rsos.length} by net value`, relabel the footer row "Top-10 subtotal", and either remove the search box or point it at a server-side RSO search endpoint; if it stays client-side, change the empty text to "Not in the top 10 for this window."

### [P1] Top Returners shows a top-50 slice labelled as the returner population, contradicting the KPI above it

- **Where:** `web/src/pages/crm/CrmReturns.jsx:156`
- **Category:** copy
- **Rule:** Never fabricate a metric. Copy: no misleading labels. Large amounts abbreviated in the cell need the FULL value in a tooltip.
- **Evidence:**

```
sub={`${fmtN(top.length)} customers · ${fmtRs(topReturnTotal)} returned · ${rangeLabel}`}
```
- **Detail:** backend/src/services/crmInsights.service.js:411-432 ends `ORDER BY total_return_value DESC NULLS LAST LIMIT 50`. The sub-line therefore reads "50 customers · ₹X returned" while the "Returners" KPI card 30 lines above (147, `fmtN(kpis.returners)`) shows the true distinct-returner count from the KPI query — two different totals on one screen, the smaller one unqualified. `topReturnTotal` (95-98) is likewise the top-50 sum presented as "returned" for the window. Secondary defect: the abbreviated `fmtRs(topReturnTotal)` has no full-value tooltip (SectionCard `sub` has no title slot), and the 50-row table is rendered unpaginated with a row-click drill-down while every other operational CRM list uses the 15/page AppPagination footer.
- **Fix:** Title it "Top 50 Returners" and change the sub to `Top ${fmtN(top.length)} of ${fmtN(kpis.returners)} returners · ${fmtRsFull(topReturnTotal)} returned`; if the owner wants the full list, page it server-side with PAGINATION_PAGE_SIZE and an attached AppPagination footer like Full-Bill Returns already has.

### [P1] CRM formatters coerce null/undefined to 0, so absent per-branch metrics print "0" and "₹0"

- **Where:** `web/src/pages/crm/components/CrmShared.jsx:63`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO: absent per-branch/per-source data must render "No data"/"Not set"/"Awaiting data". Any `?? 0` / `|| 0` applied to a per-branch or per-source metric before display is a BUG.
- **Evidence:**

```
export const fmtN      = (value) => fullN(value, 0);
export const fmtRs     = (value) => compactRs(value);
```
- **Detail:** web/src/utils/numberFormat.js:36 is `Number(value || 0).toLocaleString('en-IN')` and :20 is `Number(value || 0)`, so `fmtN(undefined)` is "0" and `fmtRs(undefined)` is "₹0". The `|| 0` is baked into the CRM display layer, giving these pages no way to render a missing value. Live call sites where the field can be absent per row/branch: CrmDashboard.jsx:302 `fmtN(row.kitty_count)`, :304 `fmtN(row.bills)`, :316 `fmtN(row.bills_with_return)`, :426 `fmtN(row.bills_with_return)`, and the entire KPI strip via `const kpis = data?.kpis || {}` (line 78) — a payload without `kpis` renders six confident zeros. Same pattern at CrmReturns.jsx:75/124-148 and CrmConversion.jsx:226-231.
- **Fix:** Add a missing-value path to the CRM formatters only: `export const fmtN = (v) => (v == null || v === '' ? 'No data' : fullN(v, 0));` and the same guard in `fmtRs`/`fmtRsFull`/`fmtRsLoss` (returning '—' inside dense numeric cells). Leave genuine server zeros printing as 0.

### [P1] `?? 0` on the overall-validity metric renders a fabricated 0% data-quality score

- **Where:** `web/src/pages/crm/CrmDataFillRate.jsx:227`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO: any `?? 0` or `|| 0` applied to a per-source METRIC before display is a BUG.
- **Evidence:**

```
label="Overall Validity" value={`${totals?.fill_pct ?? 0}%`}
```
- **Detail:** Three separate fabricated zeros on this KPI strip: line 227 `totals?.fill_pct ?? 0` (a literal `?? 0` on a metric), line 238 `${totals?.fill_pct ?? 0}% overall valid` in the section sub, and lines 230/232 `${pctOf(totals,'mobile')}%` / `${pctOf(totals,'email')}%` where `pctOf` -> `safePct` returns 0 for a zero denominator (CrmShared.jsx:69-73). Because the `{data && ...}` guard at line 217 passes as soon as ANY payload arrives, a window with no customers renders "Customers 0 · Overall Validity 0% · Valid Mobile 0% · Valid Email 0%" — four measured-looking scores for a population that does not exist, on the page whose sole job is to grade data quality.
- **Fix:** Gate the strip on population: `const hasPop = Number(totals?.total) > 0;` then render `hasPop ? `${totals.fill_pct.toFixed(1)}%` : 'No data'` for the three percentage cards, and drop the `?? 0` from line 227 and the sub at 238.

### [P1] A date-filter change blanks the entire Overview and Conversion pages to a loader

- **Where:** `web/src/pages/crm/CrmDashboard.jsx:64`
- **Category:** page-loader-misuse
- **Rule:** The big brand/page loader is only for initial route/data readiness. Filters, pagination, tab switch, refresh and mutations must not hide the whole page. Background refresh must not replace loaded data with a skeleton.
- **Evidence:**

```
const q = useApiQuery(
        ['crm', 'dashboard', { from, to }],
        () => crmApi.dashboard({ from, to }),
        { refetchInterval: 60_000 },   // auto-refresh while viewing
    );
```
- **Detail:** No `placeholderData` is passed, so changing `from`/`to` produces a new React Query key with no cached data; `q.data` is null (useApiQuery.js:30), `!data` at line 136 is true, and the ENTIRE page body — six KPI cards, the Walk-in Funnel, Showroom Pulse and RSO Pulse — unmounts and is replaced by `<BrandLoader label="Loading CRM overview…" className="sov-pageloader" />` (line 137, padded 64px top and bottom by sales-overview.css:16). CrmConversion.jsx:79-82 has the identical omission and the same `!data` gate at line 127. The other three CRM pages already do it correctly (`{ placeholderData: (prev) => prev }` at CrmNonConversion.jsx:76, CrmReturns.jsx:64, CrmDataFillRate.jsx:92), so this is an inconsistency inside one feature area with a one-line fix.
- **Fix:** Add `placeholderData: (prev) => prev` to both queries (CrmDashboard.jsx:67 and CrmConversion.jsx:81), matching the three sibling pages; the existing `busy` flag then carries the refreshing hint instead of a full-page swap.

### [P1] The 60-second auto-refresh dims the tables and kills all clicks and pagination every minute

- **Where:** `web/src/pages/crm/CrmDashboard.jsx:70`
- **Category:** missing-state
- **Rule:** Background refresh must NOT replace loaded data with a skeleton; keep data + show a refreshing hint. useApiQuery's `loading` is initial-only.
- **Evidence:**

```
const busy = q.isFetching;
```
- **Detail:** `busy` is `isFetching`, which is true during every background refetch, and `refetchInterval: 60_000` (line 67) fires one every minute. `busy` is then applied as `is-busy` to both tables (lines 256, 390) where sales-overview.css:196 defines `.sov-table.is-busy { opacity: 0.55; pointer-events: none; }` — so twice a minute the loaded data fades to 55% and every row becomes unclickable, meaning an open expander cannot be collapsed and a row cannot be opened until the request lands. The same `busy` is passed to both `AppPagination loading={busy}` props (lines 250, 384), and AppPagination.jsx:32/48 turns `loading` into `cannotChange`, disabling first/prev/next/last — pointlessly, since both pagers are client-side over data already in memory (useClientPager). The Refresh button also self-disables (CrmShared.jsx:135 `disabled={busy}`).
- **Fix:** Separate initial from background state on this page: keep `is-busy` for the initial fetch only (`q.loading`), and for `isFetching` show a non-blocking "Refreshing…" hint in the section sub instead. Pass `loading={q.loading}` to both AppPagination footers so client-side paging never goes dead.

### [P1] A failed background or auto refresh is completely silent on all five CRM pages

- **Where:** `web/src/pages/crm/CrmDashboard.jsx:75`
- **Category:** missing-retry
- **Rule:** A failed request must show a message + Retry — never an infinite spinner or silence. useApiQuery gives {data, loading, error, backgroundError, isFetching, refetch}.
- **Evidence:**

```
useEffect(() => { if (q.error) toast.error(q.error); }, [q.error]);
```
- **Detail:** useApiQuery.js:35-36 splits the two cases: `error` is non-null only when `r.data == null`, and a failure that leaves cached data visible is exposed separately as `backgroundError`. None of the five CRM pages reads `backgroundError` (CrmDashboard.jsx:69-72, CrmConversion.jsx:83-86, CrmNonConversion.jsx:78-81, CrmReturns.jsx:66-69, CrmDataFillRate.jsx:94-97 all destructure only data/isFetching/error/refetch). On CrmDashboard, where a refetch fires every 60s, a backend that starts failing produces no toast, no banner and no stale marker — the owner keeps reading figures that silently stopped updating. The same hole affects every filter change and every Refresh press on the three pages that use `placeholderData`, because those keep `data` non-null.
- **Fix:** Destructure `backgroundError` alongside `error` on each page and render a quiet inline notice above the affected region, e.g. `{q.backgroundError && <p className="crx-stale" role="status">Showing the last successful load — refresh failed. <AppButton variant="ghost" size="sm" onClick={load}>Retry</AppButton></p>}`. Do not route it through the existing full-width CrmErrorBanner, which is for load failures.

### [P1] Raw axios error strings are shown to users in the toast and the error banner

- **Where:** `web/src/pages/crm/CrmDashboard.jsx:132`
- **Category:** copy
- **Rule:** COPY: blame-free errors, no raw API errors or stack traces shown to users.
- **Evidence:**

```
{err && <CrmErrorBanner message={err} onRetry={load} />}
```
- **Detail:** web/src/api/client.js:16-25 rejects the axios error unchanged (the only interceptor logic is the 401 redirect), and useApiQuery.js:35 passes `r.error.message` straight through. So `err` is the literal axios string and the user sees "Request failed with status code 500", "Network Error" or "timeout of 60000ms exceeded" — the exact three patterns web/src/utils/errorText.js:66-71 declares "must never reach a user" — both in `<CrmErrorBanner message={err}>` (CrmDashboard.jsx:132, CrmConversion.jsx:123, CrmNonConversion.jsx:166, CrmReturns.jsx:225, CrmDataFillRate.jsx:260/282) and in `toast.error(q.error)` (CrmDashboard.jsx:75, CrmConversion.jsx:89, CrmNonConversion.jsx:84, CrmReturns.jsx:72, CrmDataFillRate.jsx:100). CrmDataFillRate already imports the sanitizer (line 18) but uses it only on the CSV path (line 197), proving the helper is available and simply not wired into the query path.
- **Fix:** Wrap each fetcher so the thrown message is already user-safe: `() => crmApi.dashboard({ from, to }).catch((e) => { throw new Error(getApiErrorMessage(e, 'Could not load the CRM overview.')); })`, importing getApiErrorMessage from utils/errorText.js on the four pages that lack it.

### [P1] KPI strip and first section vanish on load failure with no error container of their own

- **Where:** `web/src/pages/crm/CrmReturns.jsx:115`
- **Category:** missing-state
- **Rule:** STATE PATTERNS: every data-fetching region handles loading / empty / error / loaded IN THE SAME CONTAINER. A failed request must show a message + Retry.
- **Evidence:**

```
{data && (

            <>
            {/* ── KPI row — the return verdict ── */}
```
- **Detail:** On CrmReturns the four KPI cards and the whole Top Returners section are gated on `{data && ...}` with no `!data` branch, so on a first-load failure they simply do not exist — no loader, no empty state, no error, no retry. The only CrmErrorBanner on the page is nested inside the third section (line 225), below a "Full-Bill Returns" header that is still rendering `${fmtN(fullTotal)} bills` = "0 bills" (line 212). CrmDataFillRate has the identical structure: the KPI strip and the "Field Validity" section are inside `{data && (` at line 217 with no failure branch, and its banners live only in the two sections below (260, 282), so the same failure duplicates the error message twice while the top half of the page is blank.
- **Fix:** Give each region its own state: replace `{data && (...)}` with `{err ? <CrmErrorBanner message={err} onRetry={load}/> : !data ? <BrandLoader .../> : (...)}` for the KPI+first-section block, and render the banner once at page level instead of repeating it inside every section.

### [P1] Page-local colour constants (TONES, CATS) with hardcoded hex values

- **Where:** `web/src/pages/crm/components/CrmShared.jsx:79`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no page-local color constants (const colors = {...}) or re-declared tokens; no hardcoded hex. Must use CSS vars from theme.css / responsive-system.css.
- **Evidence:**

```
export const TONES = {
    emerald: '#10b981',
    sky:     '#0ea5e9',
    amber:   '#f59e0b',
    rose:    '#f43f5e',
    indigo:  '#6366f1',
    violet:  '#8b5cf6',
    slate:   '#94a3b8',
};
```
- **Detail:** A seven-entry hex palette declared in the CRM page layer, plus a second one at lines 90-95 (`CATS` with '#f59e0b', '#06b6d4', '#f43f5e', '#8b5cf6'). The comment claims RULEBOOK authority, but theme.css already ships the semantic set these duplicate (--color-success/-warning/-danger/-info at theme.css:96-103, re-themed for dark at 403-410). Consumers then push these literals into inline styles: CrmDashboard.jsx:209 `background: s.tone`, :216 `background: TONES.indigo`, :221, :323-325, CrmShared.jsx:219 `background: row.tone || TONES.indigo`, :311 `style={{ color: item.tone }}` — and three raw hex literals are written inline on top of that (CrmDashboard.jsx:314, :318, :440 `tone: '#be123c'`). Because theme.css defines a `[data-theme="dark"]` palette (theme.css:367-410), none of these values can follow a theme.
- **Fix:** Replace the TONES/CATS objects with `getComputedStyle`-free token references — either `var(--color-success)` style strings used directly in the inline `background`, or a CSS-variable-per-tone class set in crm-pages.css (`.crx-bar--success .crx-bar__fill { background: var(--color-success); }`) selected by a `tone` key instead of a colour value. Delete the three inline '#be123c' literals in favour of `var(--color-danger)`.

### [P1] Bar-list and funnel-legend text colours are hardcoded hex in the page stylesheet

- **Where:** `web/src/styles/crm-pages.css:165`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no hardcoded hex/px/radius in a page CSS file; use CSS vars from theme.css + responsive-system.css.
- **Evidence:**

```
.crx .crx-bar__val {
    text-align: right;
    font-size: var(--fs-sm);
    font-weight: 600;
    color: #101426;
```
- **Detail:** Every text and track colour in the two most-used CRM widgets is a literal: `.crx-funnel__item` #7a8398 (line 120), `.crx-funnel__item strong` #101426 (125), `.crx-bar__label` #3c4357 (146), `.crx-bar__val` #101426 (165), `.crx-bar__pct` #7a8398 (174), `.crx-bar__meta` #9aa3b5 (182), plus the track fills `rgba(18, 28, 60, 0.05)` (98) and `rgba(18, 28, 60, 0.06)` (155), and `.crx .num.crx-neg` #be123c (448-449). These paint the Walk-in Funnel legend, the Time-to-First-Purchase histogram, Field Validity, Showroom-wise and every negative number across the five pages, all inside a `var(--color-surface)` card. theme.css:367-410 ships a `[data-theme="dark"]` palette in which --color-surface is #111a18 and --color-text is #eaf1ef; these literals cannot follow it (I did not find a live theme switcher, so this is a token-rule violation today rather than an observed rendering bug).
- **Fix:** Swap for the existing equivalents already used elsewhere in the same file: #101426 -> var(--color-text), #3c4357 -> var(--color-text-soft), #7a8398 / #9aa3b5 -> var(--color-text-muted), the two rgba tracks -> var(--color-surface-inset), and #be123c -> var(--color-danger).

### [P1] Dense CRM tables are clipped with no scroll affordance between 375px and 760px

- **Where:** `web/src/styles/crm-pages.css:615`
- **Category:** mobile-layout
- **Rule:** LAYOUT: test widths 360, 390, 430, 768…; mobile must have no clipped/overflowing content, tablet uses scoped horizontal table scroll with min-width. Long content must remain reachable.
- **Evidence:**

```
@media (max-width: 374px) {
...
    .crx .sov-table--crmshowrooms,
    .crx .sov-table--fullreturns,
    .crx .sov-table--bills {
        overflow-x: auto;
        -webkit-overflow-scrolling: touch;
    }
```
- **Detail:** The ≤760px templates at lines 589-601 have hard pixel floors wider than the card interior: `.sov-table--crmshowrooms .sov-tr` is `minmax(118px,1.5fr) 52px minmax(68px,1fr) 84px 18px` = 340px of floors + 4x10px gaps + 20px row padding = 400px, and `.sov-table--fullreturns` = 386px+padding. Card interior below 768px is viewport − 2x--page-pad-x (--space-4, responsive-system.css:144) − 2x--space-4 of `.sov-card__body` padding = viewport − 64px, i.e. 326px at 390 and 366px at 430. The escape hatch (overflow-x:auto + min-width) is scoped to `@media (max-width: 374px)` only, so at 390px and 430px — two of the required test widths — roughly 35-75px of the right edge is cut off by `.sov-card.has-footer { overflow: hidden }` (section-card.css:16) with no scrollbar: the chevron and part of "Net" on Showroom Pulse, part of "Return" on Full-Bill Returns, and 14px of "Days" on Cold Leads. Top Returners (CrmReturns.jsx:153, no footer) is worse — its card has no `overflow:hidden`, so the 324px row escapes the card border entirely and is then clipped by `body { overflow-x: clip }` (globals.css:46-47).
- **Fix:** Move the `overflow-x: auto; -webkit-overflow-scrolling: touch;` + shared `min-width` block out of the ≤374px query and into the `@media (max-width: 760px)` block, applying it to `.sov-table--crmshowrooms, .sov-table--fullreturns, .sov-table--coldleads, .sov-table--returners` with `min-width: 400px` on their `.sov-tr`.

### [P1] The fill percentage — the point of the page — is hidden on mobile

- **Where:** `web/src/styles/crm-pages.css:604`
- **Category:** mobile-layout
- **Rule:** LAYOUT/mobile: no data loss at <768px. Long or truncated content needs an accessible full text; a tooltip is not reachable on touch.
- **Evidence:**

```
.crx .crx-bar__pct, .crx .crx-bar__meta { display: none; }
```
- **Detail:** Inside `@media (max-width: 760px)` both the `__pct` and `__meta` cells are removed. CrmDataFillRate.jsx:146-151 puts the showroom fill rate in BOTH of those slots only (`pct: s.fill_pct` and `meta: `${s.fill_pct}%``), with the customer count in `value` — so on every phone the Showroom-wise list degrades to "code, a coloured bar, a customer count" and the actual data-fill percentage is gone, while the bar's colour (toneFor, line 43) becomes the only remaining signal. The `title` at line 150 is unreachable on touch. The same rule strips the percentage from Field Validity (line 139 `pct`) and the qualifier "of married" from the Anniversary row (line 140 `meta`), leaving a bare count that reads as a total; and it strips every percentage from the Conversion histogram (CrmConversion.jsx:177).
- **Fix:** Keep the percentage on mobile: drop `.crx-bar__pct` from line 604, and at ≤760px re-flow `.crx-bar` to two rows (`grid-template-columns: minmax(0,1fr) auto; grid-template-areas: "label val" "track pct"`) so label+value sit on one line and the bar+percentage on the next. Hide only `__meta`.

### [P2] RSO Leaderboard is a page-local raw <table> fork with a 720px floor and no mobile card

- **Where:** `web/src/pages/crm/CrmDataFillRate.jsx:287`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS: canonical AppDataTable / MobileDataCard; a page-local fork of a shared control is a violation. Mobile (<768): tables become MobileDataCard.
- **Evidence:**

```
<div className="df-tablewrap">
                            <table className="df-table">
```
- **Detail:** This is the only real HTML `<table>` in the CRM area — every other CRM list uses the shared `.sov-table` grid rows or AppDataTable. It hand-rolls thead/tbody, zebra striping (crm-pages.css:323), header typography (321-322) and cell padding (318), i.e. a private reimplementation of AppDataTable's presentation, and it has no MobileDataCard path: crm-pages.css:317 sets `min-width: 720px` inside a `.df-tablewrap { overflow-x: auto }`, so on a 360-430px phone the matrix becomes a 720px horizontal scroller (the file's own comment at 314-315 acknowledges this). It also carries no loading/empty handling of its own beyond the ternary at 283-314.
- **Fix:** Render this matrix through AppDataTable with a `columns` array built from `fields` (giving it loading/error/onRetry/emptyTitle/minRows for free) and supply a MobileDataCard renderer that shows RSO + showroom + customer count + overall %, with the per-field percentages in an expandable detail — rather than a 720px scroller.

### [P2] df-table hardcodes font sizes, padding, min-width and status hex colours

- **Where:** `web/src/styles/crm-pages.css:317`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no hardcoded px/hex/font-size in a page CSS file; use CSS vars from theme.css + responsive-system.css.
- **Evidence:**

```
.crx .df-table { width: 100%; border-collapse: collapse; font-size: 12.5px; min-width: 720px; }
.crx .df-table th, .crx .df-table td { padding: 8px 10px; text-align: right; white-space: nowrap; }
```
- **Detail:** Lines 317-328 contain `font-size: 12.5px`, `min-width: 720px`, `padding: 8px 10px`, `font-size: 11px`, `min-width: 150px`, and three raw status colours `.df-pct--good #10b981`, `.df-pct--mid #f59e0b`, `.df-pct--low #f43f5e`. responsive-system.css already publishes the exact tokens this table needs: `--fs-table-cell-compact`, `--fs-table-header-compact` and `--table-min` (set per breakpoint at lines 106-107, 118, 137-138, 164-165), and theme.css:96-103 publishes --color-success/-warning/-danger.
- **Fix:** font-size -> var(--fs-table-cell-compact); thead font-size -> var(--fs-table-header-compact); padding -> var(--space-2) var(--space-3); min-width -> var(--table-min); and the three .df-pct colours -> var(--color-success) / var(--color-warning) / var(--color-danger).

### [P2] Expander detail panels claim role="row" but contain no cells

- **Where:** `web/src/pages/crm/CrmDashboard.jsx:310`
- **Category:** a11y
- **Rule:** A11Y: proper roles/ARIA. A role="row" must own cell / gridcell / columnheader / rowheader children.
- **Evidence:**

```
<div className="crx-exp" role="row">
```
- **Detail:** Both expander bodies on this page — the showroom panel at line 310 and the RSO panel at line 433 — are declared `role="row"` inside `role="table"`, but their children are plain divs (`CrmMetrics` at CrmShared.jsx:306-317, `CrmBars` at 209-229) and an AppButton. A row with no owned cells is announced as an empty row, so a screen-reader user who activates the disclosure hears nothing of the six metrics or three bars that just appeared. The same mistake appears where `CrmEmptyState` (`<div className="sov-empty">`, CrmShared.jsx:336) is rendered as a direct child of `role="table"` at CrmDashboard.jsx:358 and 466, CrmConversion.jsx:252, CrmNonConversion.jsx:211 and CrmReturns.jsx:202/265 — non-row content inside a table role.
- **Fix:** Wrap the panel content in a single cell: `<div className="crx-exp" role="row"><div role="cell">…</div></div>`, or drop the table semantics for the panel with `role="presentation"` and move the disclosure relationship onto the trigger's existing aria-expanded/aria-controls. Give the empty states `role="row"`+`role="cell"` or move them outside the table container.

### [P2] CrmEmptyState forks EntityEmptyState and structurally cannot carry a headline or next action

- **Where:** `web/src/pages/crm/components/CrmShared.jsx:335`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS: EntityEmptyState is canonical; extend a shared component with a prop, never fork. COPY: empty states need a friendly headline + likely next action (or an explanation when the user cannot create data).
- **Evidence:**

```
export const CrmEmptyState = ({ children }) => (
    <div className="sov-empty">{children}</div>
);
```
- **Detail:** `EntityEmptyState` (components/shared/EntityList.jsx:367-378, exported from shared/index.js:22) already provides `title` / `hint` / `action`. This fork accepts one string, so every CRM empty state is a lone muted sentence with no headline and no next step: "No showroom CRM data for this window." (CrmDashboard.jsx:358), "No RSO CRM data for this window." (466), "No cohort data for this window." (CrmConversion.jsx:252), "No histogram data for this window." (183), "No non-converters in this window." (CrmNonConversion.jsx:211), "No returns in this window." (CrmReturns.jsx:202), "No full-bill returns in this window." (265), "No customers in this window." (CrmDataFillRate.jsx:265), "No RSO data in this window." (314). None offers the obvious action (widen the date range) and none explains that the user cannot create this data.
- **Fix:** Replace the fork with EntityEmptyState at the call sites, e.g. `<EntityEmptyState title="No showrooms reported in this window" hint="Try a wider date range — CRM data is synced nightly from the showroom system." action={<AppButton variant="secondary" size="sm" onClick={() => { setFrom(fyStart()); setTo(todayYMD()); }}>Widen to this FY</AppButton>} />`, keeping `.sov-empty` only as a style hook if needed.

### [P2] Cohort Cadence table has no pagination footer and is unbounded by the date range

- **Where:** `web/src/pages/crm/CrmConversion.jsx:188`
- **Category:** pagination
- **Rule:** PAGINATION: canonical AppPagination footer, attached below its table, fixed 15 records/page for operational lists.
- **Evidence:**

```
<Section
                id="crx-cohort"
                title="Cohort Cadence"
                sub={`${cohort.length} walk-in months · conversion by window`}
            >
```
- **Detail:** backend/src/services/crmInsights.service.js:537-552 groups by registration month with no LIMIT, so the row count equals the number of months in the selected window — 12 for "This FY" and unbounded for any custom range (a 5-year range renders 60 rows in one list). The Section is constructed without the `footer` slot, so there is no AppPagination at all, while every sibling CRM table has one (CrmDashboard.jsx:244-254 and 378-388, CrmNonConversion.jsx:153-163, CrmReturns.jsx:213-223, CrmDataFillRate.jsx:249-258). `useClientPager` is already the established primitive for exactly this shape.
- **Fix:** Wrap the cohort array in `useClientPager(cohort)` and add the canonical attached footer to the Section: `footer={<AppPagination page={pager.page} pageCount={pager.filteredTotal ? pager.pages : 0} totalRecords={pager.filteredTotal} onChange={pager.setPage} ariaControls="crx-cohort-table" ariaLabel="Cohort pagination" />}`, rendering `pager.pageRows`.

### [P2] "Open showroom CRM detail" is a dead control that only toasts "coming soon"

- **Where:** `web/src/pages/crm/CrmDashboard.jsx:332`
- **Category:** copy
- **Rule:** COPY / no marketing-speak or placeholder promises in shipped UI; controls must do what they say.
- **Evidence:**

```
onClick={() => toast(`Showroom CRM detail for ${code} coming soon`)}
```
- **Detail:** A secondary AppButton labelled "Open showroom CRM detail" (lines 329-335) sits at the bottom of every expanded showroom panel — the exact place the owner will click to drill into a branch — and does nothing but fire a bare `toast(...)` (not toast.success/error, so it renders with no status styling or icon). It ships a promise the app cannot keep, once per showroom row.
- **Fix:** Remove the button until the route exists. If the affordance must stay, render it as disabled with an accessible explanation (`disabled` + `title="Showroom CRM detail is not available yet"`) rather than an interactive control that fires a placeholder toast.

### [P2] Cold-lead RSO cell drops the emp-code chip even though the API returns it

- **Where:** `web/src/pages/crm/CrmNonConversion.jsx:204`
- **Category:** requirement-gap
- **Rule:** Owner-locked RSO standard: the UI renders an EMP-CODE CHIP + clean name — never "Name-259" strings (utils/rso.js:1-7).
- **Evidence:**

```
<RsoCell raw={row.rso_name} />
```
- **Detail:** backend/src/services/crmInsights.service.js:349-350 selects both `c.rso_name` and `c.rso_emp_code`, and `RsoCell` takes an `empCode` prop (CrmShared.jsx:183-193) which CrmDashboard.jsx:421 passes correctly (`<RsoCell raw={row.rso_name} empCode={row.rso_emp_code} />`). Here the prop is omitted, so `rsoDisplay` falls back to regex-parsing trailing digits out of the name (utils/rso.js:13-19) and any RSO whose stored name has no embedded code renders with no chip — inconsistent with the same employee's appearance on the Overview page. The CSV export has the same gap: the column list at lines 101-110 exports `rso_name` only, while CrmDataFillRate's export includes `rso_emp_code` (line 187).
- **Fix:** Pass the field: `<RsoCell raw={row.rso_name} empCode={row.rso_emp_code} />`, and add `{ key: 'rso_emp_code', label: 'RSO Emp' }` to the export columns at line 107.

### [P2] Abbreviated rupee values in KPI and section sub-lines have no full-value tooltip

- **Where:** `web/src/pages/crm/CrmDashboard.jsx:176`
- **Category:** missing-tooltip
- **Rule:** NUMBERS: large amounts abbreviated in the cell, FULL value in title/tooltip.
- **Evidence:**

```
sub={`gross ${fmtRs(kpis.gross_purchase_value)} · ${fmtN(kpis.bills)} bills`}
```
- **Detail:** KpiCard puts `title` only on `.kpi__value` (KpiCard.jsx:59) and SectionCard's `sub` has no title slot at all (SectionCard.jsx:40), so every abbreviated amount placed in a sub-line is unrecoverable: CrmDashboard.jsx:176 `gross ${fmtRs(kpis.gross_purchase_value)}` (e.g. "gross ₹2.58 Cr" with no exact figure anywhere on the page), CrmReturns.jsx:133 `% of gross ${fmtRs(kpis.gross_value)}`, :156 `${fmtRs(topReturnTotal)} returned`, :212 `largest ${fmtRs(fullPagination?.largest_return)}`. Two in-table cells have the same gap while their expander twins are correct: CrmDashboard.jsx:428 and :460 render `fmtRs(net / bills)` with no title, whereas the expander's Avg ticket at :442 does pass `title: fmtRsFull(...)`.
- **Fix:** Move the abbreviated figures out of `sub` into titled nodes (pass `sub={<span title={fmtRsFull(v)}>…</span>}` — KpiCard renders sub as a node) and add `title={bills > 0 ? fmtRsFull(net / bills) : undefined}` to the two avg-ticket cells at lines 428 and 460.

### [P2] RSO total row leaves the Return % cell blank though both inputs are known

- **Where:** `web/src/pages/crm/CrmDashboard.jsx:461`
- **Category:** missing-unit
- **Rule:** MISSING IS NOT ZERO / do not drop a metric: a total row must total what its column measures, or say why it cannot.
- **Evidence:**

```
<span className="num hide-md" role="cell" aria-hidden />
```
- **Detail:** The RSO footer row totals net, returns, bills, with-return, customers and avg ticket (lines 455-460) but then emits an empty aria-hidden cell under the "Ret %" column (399), even though `rsoTotals.returns` and `rsoTotals.net` are both accumulated at lines 103-104 and each data row computes the same figure at line 429 (`gross > 0 ? pctStr(returns, gross) : '—'`). The reader gets a blank where the aggregate return rate belongs, with no indication whether it is zero, unknown or omitted.
- **Fix:** Fill it the same way the rows do: `<span className="num hide-md" role="cell">{(rsoTotals.net + rsoTotals.returns) > 0 ? pctStr(rsoTotals.returns, rsoTotals.net + rsoTotals.returns) : '—'}</span>`.

### [P2] Six KPI cards resolve to five columns at 1280 and 1440, orphaning the sixth

- **Where:** `web/src/pages/crm/CrmDashboard.jsx:141`
- **Category:** desktop-density
- **Rule:** LAYOUT: desktop must be dense — do not leave large right-side empty space where another column/card fits. Test widths 1280, 1440.
- **Evidence:**

```
<div className="sov-kpis">
```
- **Detail:** sales-overview.css:140-143 defines `.sov-kpis { grid-template-columns: repeat(auto-fit, minmax(216px, 1fr)); gap: clamp(10px,1.4vw,16px); }`. At 1280px the content box is 1280 − 2x--space-8 = 1216px, and 216n + 16(n−1) ≤ 1216 gives n = 5; at 1440px it is 1440 − 2x--space-10 = 1360px, which also gives n = 5. This page is the only CRM page with SIX cards (lines 142-185), so at both required desktop widths the strip renders 5 + 1 with four empty columns of dead space beside the lone "Return Value" card. The four-card pages (Conversion, Returns, Data Fill) do not hit this.
- **Fix:** Scope a tighter minimum for this one strip in crm-pages.css: `.crm-dashboard-page .sov-kpis { grid-template-columns: repeat(auto-fit, minmax(min(100%, 176px), 1fr)); }` so six tracks fit at ≥1280px, keeping the global 216px default for four-card strips.

### [P2] Section headers print "0 showrooms" and "0 RSOs" while the data is still loading

- **Where:** `web/src/pages/crm/CrmDataFillRate.jsx:248`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO: absent data must render "No data"/"Awaiting data", not 0. A region's loading state must be consistent across the region.
- **Evidence:**

```
sub={`${showroomTotal} showrooms · % of data filled`} defaultOpen
```
- **Detail:** Both bottom Sections are rendered outside the `{data && ...}` guard (they start at lines 247 and 269), and their subs read `showroomTotal` / `rsoTotal`, which are `Number(pagination?.total) || 0` at lines 108-109. Before the first response — and after a failed one — the headers assert "0 showrooms · % of data filled" and "0 RSOs · most customers first" above a BrandLoader or an error banner. The raw numbers also bypass `fmtN`, so they will not be Indian-grouped once a roster grows past 999.
- **Fix:** Render the counts only once data exists: `sub={data ? `${fmtN(showroomTotal)} showrooms · % of data filled` : 'Loading…'}` (and the same for the RSO section), using fmtN for the grouping.

### [P3] Percentages on Data Fill Rate bypass the one-decimal rule

- **Where:** `web/src/pages/crm/CrmDataFillRate.jsx:306`
- **Category:** copy
- **Rule:** NUMBERS: percentages one decimal.
- **Evidence:**

```
<td key={fl.key} className={pctClass(pctOf(r, fl.key), r[`a_${fl.key}`])}>{pctOf(r, fl.key)}%</td>
```
- **Detail:** `pctOf` -> `safePct` returns `Number(((n/d)*100).toFixed(1))` (CrmShared.jsx:69-73), so the trailing zero is stripped by the Number cast: 80.0 renders "80%" and 83.3 renders "83.3%", giving a ragged matrix. The same raw interpolation is used at lines 227 (`${totals?.fill_pct ?? 0}%`), 230, 232, 238, 308 (`{r.fill_pct}%`) and 141/150 (bar titles), while the rest of the CRM area routes through `pctStr` (CrmShared.jsx:75) which always emits one decimal.
- **Fix:** Use the existing canonical helper everywhere on this page — import `pctStr` and render `pctStr(row[`f_${key}`], row[`a_${key}`])`, and `${Number(totals.fill_pct).toFixed(1)}%` for the KPI/sub values.

### [P3] aria-label on the mobile date-range paragraph replaces its visible text

- **Where:** `web/src/pages/crm/components/CrmShared.jsx:166`
- **Category:** a11y
- **Rule:** A11Y: proper roles/ARIA; an accessible name must not hide the content it labels.
- **Evidence:**

```
<p className="crx-filter-summary" aria-label={ariaLabel}>
                {formatDate(from)} → {formatDate(to)}
            </p>
```
- **Detail:** This paragraph is the only place a mobile user can read the active date range (crm-pages.css:61 hides it on desktop, 80-86 shows it below 768px). Putting `aria-label` on a generic `<p>` overrides its text content for assistive tech that exposes it, so the announcement becomes "Date range" / "Walk-in window" / "Returns window" instead of the actual dates — the one piece of information the element exists to convey. The same string is already used as the `aria-label` of the `role="group"` on line 145, so it is a duplicate label too.
- **Fix:** Drop the attribute and put the label in the text: `<p className="crx-filter-summary"><span className="sr-only">{ariaLabel}: </span>{formatDate(from)} → {formatDate(to)}</p>`.

### [P3] A marriage-specific tooltip is applied to every not-applicable field

- **Where:** `web/src/pages/crm/CrmDataFillRate.jsx:305`
- **Category:** copy
- **Rule:** COPY: explanations must be accurate for the state they describe.
- **Evidence:**

```
? <td key={fl.key} className="df-pct df-pct--none" title="Not applicable (no married customers)">—</td>
```
- **Detail:** `isNA(row, key)` (line 117) is generic — it is true whenever `a_<key>` is 0 for ANY field — but the tooltip hardcodes the anniversary-only reason. Today the fields list (backend/src/services/crmDataFill.service.js:71-76) marks mobile/email/address/DOB as `applicable: 'TRUE'`, so only anniversary can trip it; the moment a second conditional field is added (the FIELDS array is explicitly owner-editable) every N/A cell will assert "no married customers" for an unrelated reason. The CSV path at line 183 shares the same generic `isNA` and writes a blank with no explanation at all.
- **Fix:** Derive the copy from the field, e.g. `title={fl.key === 'anniversary' ? 'Not applicable — no married customers here' : `Not applicable to any customer in this window`}`, or have the service return a per-field `na_reason` label alongside `fields`.

### [P3] Negative net amounts render with a hyphen instead of the minus sign

- **Where:** `web/src/pages/crm/CrmDashboard.jsx:305`
- **Category:** copy
- **Rule:** NUMBERS: negative numbers use the minus sign U+2212, not a hyphen.
- **Evidence:**

```
<span className="num strong" role="cell" title={fmtRsFull(net)}>{fmtRs(net)}</span>
```
- **Detail:** `fmtRs` -> `compactRs` -> `compactN`, and web/src/utils/numberFormat.js:27 is `const sign = num < 0 ? '-' : '';` — an ASCII hyphen-minus. Net is reachably negative: the service computes it as `SUM(b.gross_invoice_amt - b.sales_return_value)` (backend/src/services/crmInsights.service.js:157), so a window in which returns of older bills exceed new sales yields a negative branch or RSO net. Affected call sites: CrmDashboard.jsx:305, :352 (`fmtRs(totals.net_value)`), :423, :455, and CrmReturns.jsx:139 (`fmtRs(kpis.net_value)`). `fmtRsLoss` is correct (numberFormat.js:49 uses U+2212), so the two sign conventions sit side by side in the same row.
- **Fix:** Fix the shared formatter: change numberFormat.js:27 to `const sign = num < 0 ? '−' : '';` (and the same in `fullN` if a negative can reach it) so every compact amount matches compactRsLoss.

**Already satisfied in this area (22):**

- CRITICAL (partial): the ONE honest disclosure of the walk-in denominator is CrmDashboard.jsx:147 `sub="new customer IDs created"` — this is the only place on any of the five pages that names the real source. CrmDataFillRate is fully honest: CrmDataFillRate.jsx:224 `sub={'created in this window'}` and the page tag at line 49 say "customer-data quality ... per RSO / showroom", never claiming a visit.
- CRITICAL (met): no CRM-core page presents BILLS as walk-ins or as a conversion denominator. Every bill-derived figure is windowed on bill_first_date and labelled as bills/purchase: CrmDashboard.jsx:176 'bills', :264 'Bills', :395 'Bills'; CrmReturns.jsx:124 'Bills with Return'. Bill counts are never divided into a visit count.
- CRITICAL (met): no CRM-core page presents REFERRALS as walk-ins. Referral data does not appear in any of the five assigned pages (the .sov-table--refs / --refrso column templates at crm-pages.css:232-240 belong to the Customer References page, outside this area).
- FORBIDDEN native dialogs: none. Grep for window.confirm / window.alert / window.prompt across all five pages plus CrmShared.jsx returns zero hits.
- SHARED CONTROLS (met): no raw <button>, <select> or <input type="date"> anywhere in the five pages or CrmShared.jsx (grep returns zero hits). Dates go through AppDatePicker -> DateDisplayField (AppDatePicker.jsx:1,12); every action control is AppButton (e.g. CrmDashboard.jsx:284, CrmNonConversion.jsx:184).
- PAGINATION (met) on four of five tables: canonical AppPagination in the SectionCard `footer` slot, attached by default (AppPagination.jsx:36-42), fixed size via PAGINATION_PAGE_SIZE with no page-size selector and no numbered/ellipsis pager — CrmDashboard.jsx:244-254 and 378-388, CrmNonConversion.jsx:153-163, CrmReturns.jsx:213-223, CrmDataFillRate.jsx:249-258 and 271-280. Summary copy is exactly "Total pages: N | Records: N" + first/prev/Page N/next/last (AppPagination.jsx:70-133).
- MOBILE FILTER DRAWER (met): CrmToolbar routes all filters through the shared AppFilterBar (CrmShared.jsx:123-165), and shared.css:4961-4981 swaps `.app-filter-bar__desktop` for `.app-filter-bar__mobile` at 47.9375rem (767px) with the panel rendered as `role="dialog" aria-modal="true"` (AppFilterBar.jsx:214) — not a vertical stack of dropdowns.
- A11Y modal contract (met) for the filter drawer: Esc closes (AppFilterBar.jsx:136-140), focus is trapped (142-153), background branches are made inert (51-71), and focus is RESTORED to the trigger on close (40-43 `triggerRef.current?.focus`). No other modal/drawer is owned by these pages.
- TOUCH TARGETS (met) on the CRM toolbar: crm-pages.css:73-74 `.crx-filter-actions > .app-button { min-height: var(--touch-target); }` and `.sov-iconbtn { flex: 0 0 var(--touch-target); }`, with --touch-target resolving to --touch-target-min = 2.75rem (responsive-system.css:66, theme.css:182).
- ICON-ONLY CONTROL NAMING (met): the refresh control carries both an accessible name and a tooltip — CrmShared.jsx:136-137 `aria-label="Refresh" title="Refresh"`.
- KPI GRID (met): no hardcoded column count. `.sov-kpis` uses `repeat(auto-fit, minmax(216px, 1fr))` (sales-overview.css:142) with explicit 2-up and 1-up phone steps (149-154); `.crx-metrics` likewise uses `repeat(auto-fill, minmax(148px, 1fr))` (crm-pages.css:370).
- Z-INDEX (met): crm-pages.css contains no z-index declarations at all (grep returns zero hits) — no literals to migrate.
- FONT (met): Oswald only. crm-pages.css declares no font-family; the two `font: inherit` uses (748, 755) belong to the Celebrations drawer and inherit the global --font.
- RESPONSIVE COLUMN BOOKKEEPING (met): every ≤1100px and ≤760px grid template matches exactly the number of cells that survive the hide-md/hide-sm utilities (sales-overview.css:441-450). Verified for all five CRM-core tables, e.g. crmshowrooms 10 -> 7 -> 5 cells/tracks and coldleads 7 -> 5 -> 3.
- DUPLICATE SUBMIT (met) on the only async action in the area: CrmDataFillRate.jsx:154 `if (!rsoTotal || exporting) return;` plus `loading={exporting}` on the AppButton (line 211), and AppButton sets `disabled={disabled || loading}` while keeping the label in place so the width does not change (AppButton.jsx:25, 37-44).
- TABLET SCOPED SCROLL (met) for the widest matrix: crm-pages.css:316-317 keeps the RSO leaderboard's horizontal scroll inside its own `.df-tablewrap` with a min-width, not on the body.
- NO BODY-LEVEL HORIZONTAL SCROLL (met at the container level): globals.css:46-47 uses `overflow-x: clip` on body and `.sov-card.has-footer { overflow: hidden }` (section-card.css:16) keeps paginated cards clipped — though see the P1 mobile-layout finding, where that clipping destroys data rather than offering a scroll.
- TOOLTIPS ON ABBREVIATED MONEY (met in tables and expanders): CrmDashboard.jsx:305, 313-314, 352, 423-424, 439-442, 455-456 and CrmReturns.jsx:193, 259-260 all pair `fmtRs`/`fmtRsLoss` with `title={fmtRsFull(...)}`; CrmDataFillRate.jsx:141 and 150 give every bar a full-text title.
- UNITS (met where they apply): the days-cold column carries its unit — CrmNonConversion.jsx:207 `{fmtN(row.days_since_walkin)}d` under a "Days" header (180). No weight or piece quantities exist anywhere in the CRM-core payloads, so the g/kg/ct/pcs rule has nothing to violate here.
- URL STATE + PAGE CLAMPING (met): all five pages mirror the range (and page) into the query string with `replace: true` (CrmDashboard.jsx:54-60 etc.), and the three server-paged pages clamp an out-of-range URL page only after the response settles, explicitly avoiding stale placeholder data — CrmNonConversion.jsx:92-97, CrmReturns.jsx:84-89, CrmDataFillRate.jsx:119-131.
- ADMIN EXCLUSION (met): the shared counter login is filtered out of the RSO list per the owner-locked rule — CrmDashboard.jsx:81-84 `withoutAdminRso(data?.rsos || [])` (utils/rso.js:31-37), and the data-fill service excludes it server-side (crmDataFill.service.js:107).
- SEARCH DEBOUNCE + SERVER SEARCH (met) on the one large list: CrmNonConversion.jsx:49-52 debounces 300ms and line 74 keys the query on the debounced term, so typing does not thrash the API.

**Notes:** SCOPE / CONFIDENCE NOTES

1. The walk-in fabrication is a LABELLING defect, not a data defect, and it is systemic across three of the five pages. I traced it to backend/src/services/crmInsights.service.js:82-115 (`walked_in` = COUNT of crm.v_customers rows by created_date) and :555-558 (`walkin_month` = date_trunc of created_date). The SQL itself already names registrations "walkin_*", so a fix that only touches the JSX will drift again; recommend renaming the API fields in the same change, or adding a `source: 'registrations'` field the UI must render. Whoever owns backend/CRM services should get findings 1-3 and 4-5 mirrored.

2. Two findings depend on backend SELECT lists another area owns, so I scoped them narrowly: (a) CrmReturns.jsx:257 cannot show the RSO emp-code chip because fullReturnsSql (crmInsights.service.js:449-459) selects `b.rso_name` without `b.rso_emp_code`, even though payments.v_bill_net exposes it (used at :188 and :526). I did NOT file that as a frontend finding; I filed only CrmNonConversion.jsx:204, where the field is already delivered. (b) The per-branch zeros in finding 4 are produced by `COALESCE(c.walked_in, 0)` at crmInsights.service.js:173 — the frontend cannot distinguish missing from zero until that stops coalescing.

3. Cross-area root cause worth routing: web/src/utils/numberFormat.js:27 uses an ASCII hyphen for negatives while :49 (`compactRsLoss`) correctly uses U+2212, and :20/:36 bake `|| 0` into every formatter so no consumer anywhere in the app can render "No data". Findings 8 and 33 are the CRM-visible symptoms; the fix belongs in that one shared file and will affect Sales/Stock/Vendors too.

4. Also cross-area: web/src/components/shared/AppFilterBar.jsx:167 and :223 render `children` TWICE (desktop container and drawer body), so every CRM filter control — the Period AppDropdown and both AppDatePickers — is mounted twice simultaneously, as are the `actions` (Refresh, Export CSV) at :173 and :190. Only CSS hides one copy (shared.css:4970-4981). I did not file this against my pages since CrmToolbar uses the component as designed, but duplicated controlled inputs and duplicated accessible names are a shared-component defect someone should own.

5. Deliberately NOT reported as findings, to keep the signal clean:
   - `histogramMap[key] || 0` (CrmConversion.jsx:174). The buckets are a complete partition of the cohort (crmInsights.service.js:565-577 assigns every customer exactly one bucket), so an absent bucket IS a genuine zero, not missing data.
   - `Number(row.conversion_pct) || safePct(...)` (CrmDashboard.jsx:279-280, CrmConversion.jsx:213). The `||` fallback is reached only for a true 0, and the fallback also yields 0, so there is no observable defect.
   - `role="row"` on the AppButton table rows. AppButton wraps children in `.app-button__label`, but app-button.css:15 sets `display: contents` on it, which removes the wrapper from both the layout and the accessibility tree — so the `role="cell"` spans remain the row's own children. This is the sanctioned `contentLayout="grid"` pattern and it works.
   - crm-pages.css breakpoints 760px/1100px vs the token system's 767px/1024px. They match the global `.hide-sm`/`.hide-md` utilities (sales-overview.css:441-450) exactly, so the collapse is internally consistent; changing them is an app-wide decision, not a CRM defect.
   - Dark-theme legibility. theme.css:367-410 ships a full `[data-theme="dark"]` palette, but I found no JS that sets `data-theme` and no `prefers-color-scheme` query anywhere in web/src, so the hardcoded near-black text in crm-pages.css is currently a token-rule violation rather than an observed rendering bug. I worded findings 16 and 15 accordingly and did not claim a live contrast failure.

6. One invalid prop worth a one-line fix that I folded nowhere: CrmDataFillRate.jsx:228 passes `accent="sky"` to CrmKpiCard, but KpiCard.jsx:20 only accepts ['neutral','violet','emerald','blue','amber','rose','teal','indigo','cyan'] and silently falls back to 'violet' (KpiCard.jsx:49). The "Valid Mobile" card therefore renders the same violet as the "Overall Validity" card immediately to its left, collapsing the strip's colour coding. Change to `accent="blue"` or `accent="cyan"`.

7. No forms, mutations, or destructive/financial actions exist in this area — CSV export is the only side-effecting action. The discard-confirmation, in-form recovery-message, validation-focus and button-width-while-saving rules therefore have no applicable surface here and are not counted as either met or violated.


## globals.css and cross-cutting CSS risk — web/src/styles/globals.css (15,152 lines)

28 findings.

### [P0] body font-size pinned to hardcoded 12px with !important, defeating the canonical responsive type scale app-wide

- **Where:** `web/src/styles/globals.css:10096`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — no hardcoded px font-size; must use CSS vars from theme.css + responsive-system.css. This is the LAST declaration for `body { font-size }` in the whole bundle and it carries !important, so it beats responsive-system.css:198-204 `body { font-size: var(--fs-body) }` (1rem desktop / 0.98rem tablet / 0.95rem mobile, no !important). The entire responsive base scale is dead.
- **Evidence:**

```
body { font-size: var(--fs-body-3) !important; }   /* --fs-body-3: 12px  (globals.css:10049); 11.5px <=720px (globals.css:10102) */
```
- **Fix:** Delete `body` from the grouped selector at globals.css:10092-10096 (and the dead `body { font-size: var(--fs-body-2) }` at 9935). Let responsive-system.css:204 own the base size.

### [P0] Two parallel :root token scales re-declared inside globals.css with raw px values

- **Where:** `web/src/styles/globals.css:9923`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — "No page-local color constants or re-declared tokens"; token DEFINITIONS are only legal in theme.css / responsive-system.css. These 4 :root blocks (globals.css:9923, 9990, 10044, 10099) are the only :root blocks in globals.css and they define a non-responsive px scale that duplicates responsive-system.css:42-54 (--fs-section-title/--fs-body/--fs-table/--fs-label/--fs-kpi, all rem + per-breakpoint).
- **Evidence:**

```
:root {
    --fs-body-2: 12.5px;
    --fs-h1-2:   28px;
    --fs-h2-2:   18px;
    --fs-h3-2:   14px;
    --fs-kpi-2:  28px;
    --fs-label-2: 10px;
    --fs-table-2: 12px;
    --fs-small-2: 11px;
}
/* ...and a SECOND scale at 10044: */
:root {
    --fs-h1-3:   22px;  --fs-h2-3: 15px;  --fs-h3-3: 12px;
    --fs-kpi-3:  24px;  --fs-body-3: 12px; --fs-small-3: 10px; --fs-label-3: 9.5px;
}
```
- **Fix:** Delete all four :root blocks from globals.css and rewrite the ~40 consumer rules (9936-9995, 10054-10096) to reference responsive-system.css's --fs-* aliases. The `-2` scale is already fully dead (superseded by `-3`), so it can be removed with zero visual change as step one.

### [P0] Shared AsyncTableRegion container capped at 60vh with a nested scrollbar, never reset

- **Where:** `web/src/styles/globals.css:1198`
- **Category:** overflow
- **Rule:** LAYOUT & RESPONSIVE — tablet/mobile tables get SCOPED horizontal scroll; a 60vh vertical cap turns every shared async table region into a second vertical scroller inside the page scroller (double scrollbars, thumb-in-thumb on touch). `.table-wrap` is the class emitted by the shared ui/AsyncTableRegion.jsx:36 and by StockDrilldownModal.jsx:240, so this is live. None of the later `.table-wrap` blocks (globals.css:4858, 8463, 10184; responsive-system.css:611; shared.css:8485) resets `max-height`.
- **Evidence:**

```
.table-wrap {
    margin-top: 14px;
    ...
    overflow: auto;
    max-height: 60vh;
```
- **Fix:** Remove `max-height: 60vh` from globals.css:1198. If a height cap is wanted for a specific page, add an opt-in class (e.g. `.table-wrap.is-capped`) rather than capping the shared container.

### [P1] Mobile pagination buttons forced to 28px — far below the 44px touch minimum

- **Where:** `web/src/styles/globals.css:10420`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — mobile touch targets >= 44px (--touch-target-min / --control-height-md, both 2.75rem in theme.css:180-182). 28px is 36% under. Same block also shrinks `.pager .pg-gap` to 28px (10432) and `.pager-size-control` to 28px (10436).
- **Evidence:**

```
@media (max-width: 720px) {
    .pager .pg-btn {
        min-width: 28px !important;
        height: 28px !important;
        padding: 0 6px !important;
        font-size: 10px !important;
```
- **Fix:** Delete this whole @media block (the markup it targets is already gone — see the pagination finding below). If kept, set `min-width`/`height` to `var(--touch-target-min)`.

### [P1] Forbidden pagination pattern encoded in CSS: numbered pages, ellipsis gap, and a page-size selector

- **Where:** `web/src/styles/globals.css:9190`
- **Category:** pagination
- **Rule:** PAGINATION — "Forbidden: numbered/ellipsis pagination, page-size selector, detached pager" and the canonical footer must keep first/prev/"Page N"/next/last. Also SHARED COMPONENTS — raw <select>. NOTE: no JSX renders `pg-btn`, `pager-size`, `pg-gap` or `pg-pages` any more (AppPagination.jsx emits `.app-pagination__*`), so these 173 selector lines across 8 duplicate `.pager` blocks (1722, 5092, 5868, 8774, 9191 + media at 5454, 6858, 8995, 9480, 10419) are dead — but they are a live landmine the moment anyone reuses the class names.
- **Evidence:**

```
/* Pagination v2: desktop gets numbered pages; mobile gets a compact pager. */
...
.pager-size,
.pg-btn,
.pg-gap {           /* 9231-9233 — .pg-gap is the ellipsis cell */
...
.pg-pages { ... }   /* 9254 */
.pg-btn.pg-page { width: 42px; padding: 0; }   /* 9288 */
.pager-size-control select { appearance: none; ... outline: none; }  /* 9627-9634 — raw <select> */
.pg-edge { display: none; }   /* 9007 — hides first/last at mobile */
```
- **Fix:** Delete every `.pager` / `.pg-*` / `.pager-size*` block from globals.css. AppPagination.jsx + its own CSS is the only pagination surface.

### [P1] .shell-topbar declared at 30 sites in one file with 4 conflicting heights and 5 conflicting left offsets

- **Where:** `web/src/styles/globals.css:4304`
- **Category:** forked-control
- **Rule:** Cross-cutting CSS risk — duplicate/conflicting selectors for a shared shell component. The header geometry is decided by whichever declaration wins, and shell.css:267-268 (loaded AFTER globals.css) independently sets `left: var(--shell-sidebar-width) !important; z-index: var(--z-header) !important`. The `height: 60px !important` at 14437 silently overrides the mobile `height: 56px` at 13939 because media queries add no specificity, making the mobile height rule dead.
- **Evidence:**

```
/* 743 */  .shell-topbar { ... position: sticky; top: 0; z-index: 20; }
/* 4304 */ .shell-topbar { position: fixed; left: 282px; height: 72px; z-index: 20; }
/* 5475 */ .shell-topbar { left: 282px; height: 58px; }
/* 13842 */.shell-topbar { position: fixed; left: 282px; height: 60px; }
/* 13939 */@media (max-width: 768px) { .shell-topbar { height: 56px; ... } }
/* 14405 */.shell-topbar { left: 232px !important; }
/* 14436 */.shell-topbar { height: 60px !important; left: 232px !important; padding: 0 24px !important; }
/* 14491 */.shell-topbar { position: fixed !important; top: 0 !important; z-i
```
- **Fix:** Collapse globals.css's `.shell-topbar` rules to zero and let shell.css + responsive-system.css own the topbar (they already use --shell-sidebar-width and --z-header). At minimum delete 4304, 5475, 13842, 14405, 14436, 14491.

### [P1] .shell-content padding-top declared 6 times with five different values — three of them dead

- **Where:** `web/src/styles/globals.css:4301`
- **Category:** z-index
- **Rule:** Cross-cutting CSS risk — the content offset must match the topbar height or the first row of every page is hidden under the fixed header. 14453's `60px !important` is the last non-media declaration at specificity (0,1,0), so it beats BOTH media-query values (54px at 6600 and 56px at 13940); those two are dead. Any future change to the topbar height at one of the other five sites will silently not take effect.
- **Evidence:**

```
/* 4301  */ padding-top: 72px;
/* 5472  */ padding-top: 58px;
/* 6600  */ padding-top: 54px !important;   (inside @media (max-width: 720px))
/* 13865 */ padding-top: 60px;
/* 13940 */ .shell-content { padding-top: 56px; }  (inside @media (max-width: 768px))
/* 14453 */ padding-top: 60px !important;
```
- **Fix:** Delete 4301, 5472, 6600, 13865, 13940 and express the single survivor as `padding-top: var(--topbar-h)`, with `--topbar-h` defined once in theme.css and reused by `.shell-topbar { height }`.

### [P1] Shared AppInput forced to a 40px min-height with !important on the auth page — under the 44px touch minimum

- **Where:** `web/src/styles/globals.css:14780`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — touch targets >= 44px. --app-control-lg = --control-height-lg = 3rem = 48px (shared.css:5, theme.css:181) and --space-2 = 0.5rem = 8px (theme.css:154), so this computes to 40px. The `!important` means the shared AppInput cannot recover its own height. This is also a page-local override of a canonical control's geometry rather than a prop.
- **Evidence:**

```
.stage.auth-split .app-input {
    min-height: calc(var(--app-control-lg) - var(--space-2)) !important;
    border-radius: inherit !important;
}
```
- **Fix:** Change to `min-height: var(--touch-target-min) !important`, or drop the rule and add a `size` prop to AppInput if the auth form genuinely needs a different height.

### [P1] .ss-panel (SearchableSelect popup) has four competing !important z-index values in globals.css alone, plus a fully dead bottom-sheet block

- **Where:** `web/src/styles/globals.css:10012`
- **Category:** z-index
- **Rule:** No z-index literals — use --layer-* / --z-* (theme.css:213-219, responsive-system.css:87-91). Plus cross-cutting risk: `.ss-panel` is declared 9 times in globals.css and in 6 different stylesheets. The winner is actually responsive-system.css:586-587 `.ss-panel { z-index: var(--z-dropdown) !important }` (loaded after globals, same specificity), so the 1200/60/200 literals are all dead, and the entire mobile bottom-sheet block at 10001-10032 (position:fixed, scrim, two @keyframes) is dead code reverted by 10580-10598.
- **Evidence:**

```
/* 10003-10032, @media (max-width:720px) */ .ss-panel { position: fixed !important; ... z-index: 1200 !important; }  /* + .ss.is-open::before scrim, z-index: 1199 */
/* 10036 */ .modal-card .ss-panel, .drawer .ss-panel { position: absolute; z-index: 80; }
/* 10581-10593, @media (max-width:720px) */ .ss-panel { position: absolute !important; ... z-index: 60 !important; }  /* + .ss.is-open::before { content: none !important } — kills the 10024 scrim */
/* 11307 */ .ss-panel { z-index: 200 !important; }
/* 11321 */ .modal-card .ss-panel, .drawer .ss-panel { z-index: 1300 !important; }
```
- **Fix:** Delete globals.css:10001-10036, 11306-11332 outright (all superseded), and replace 10036's `z-index: 80` with `var(--z-dropdown)`. Leave responsive-system.css as the single owner of the popup layer.

### [P1] globals.css !important typography layer overrides components' own inline token font-sizes

- **Where:** `web/src/styles/globals.css:10061`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — a stylesheet !important beats an element's inline style. SalesShowroomRangeSection.jsx:317-323 renders `<h2 style={{ fontSize: 'var(--fs-h3)' ... }}>` inside `.page`, so the component's deliberate token choice is silently replaced by a hardcoded 15px. Same pattern at 10054-10057 (h1/.greet .name/.auth-head .title/.brand-line -> 22px !important) and 10403 (`.page > h3` -> 8.5px !important).
- **Evidence:**

```
.page h2,
.page h3 { font-size: var(--fs-h2-3) !important; line-height: 1.22; }
/* --fs-h2-3: 15px — globals.css:10046 */
```
- **Fix:** Drop the `!important` and the `-3` tokens; give SectionHeader / page headings real classes that read responsive-system's --fs-section-title / --fs-caption.

### [P1] backdrop-filter on the shared .table-wrap creates a containing block that traps absolutely-positioned popups, and is redundant under an opaque background

- **Where:** `web/src/styles/globals.css:1199`
- **Category:** overflow
- **Rule:** Cross-cutting CSS risk — `backdrop-filter` on a non-`none` value makes the element a containing block for fixed/absolute descendants and a new stacking context, so any `.ss-panel` / tooltip inside a shared AsyncTableRegion is clipped by the wrapper and its z-index is scoped to the wrapper. The comment at 8462 ("Opaque tables: prevents sticky columns from showing scrolled numbers behind") shows the blur is no longer wanted. Note globals.css:8466-8474 explicitly sets `backdrop-filter: none` on `.data-table thead th` but never on `.table-wrap` itself.
- **Evidence:**

```
.table-wrap {
    ...
    backdrop-filter: blur(14px) saturate(180%);
    -webkit-backdrop-filter: blur(14px) saturate(180%);
/* but later, globals.css:8463-8465: */
.table-wrap {
    background: #fffdf8;    /* fully opaque — nothing left to blur */
}
```
- **Fix:** Add `backdrop-filter: none; -webkit-backdrop-filter: none;` to globals.css:8463, or delete the blur at 1199-1200.

### [P1] Mobile breakpoint is 720/721px in globals.css but 767/768px everywhere else — the 721-767px band gets both desktop and mobile rules

- **Where:** `web/src/styles/globals.css:7809`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE — "Mobile (<768)". globals.css uses `max-width: 720px` 43 times and `min-width: 721px` 9 times, so at 736-760px (iPhone Plus landscape, small Android tablets) globals.css applies its DESKTOP layout while responsive-system.css:122/833/1050 simultaneously applies its MOBILE layout. Off-set breakpoints in globals.css total 67 occurrences across 9 values the project never uses elsewhere: 720px x43, 721px x9, 480px x4, 520px x3, 900px x3, 540px x2, 640px x1, 981px x1, 1599px x1 (lines 8967, 9138, 9320, 10804, 11270, 12363, 13139 for the 721px set). globals.css also mixes `max-width: 767px` (3832) with `max-width: 768px` (13585, 13938, 14530) — at exactly 768px the latter fires together with responsive-system.css:94/781's tablet range.
- **Evidence:**

```
@media (min-width: 721px) {
    .dt-tools-desktop {
        display: contents;
    }
}
/* vs responsive-system.css:833  @media (max-width: 767px) { ... }  — both match at 721-767px */
```
- **Fix:** Global find/replace in globals.css: `max-width: 720px` -> `max-width: 767px`, `min-width: 721px` -> `min-width: 768px`, `max-width: 768px` -> `max-width: 767px`; then re-test 768 and 1024.

### [P1] Line-clamped subtitle with a comment promising a hover tooltip that the CSS cannot provide and the consumer does not supply

- **Where:** `web/src/styles/globals.css:10068`
- **Category:** missing-tooltip
- **Rule:** LAYOUT & RESPONSIVE — "Long text must truncate / line-clamp with tooltip or accessible full text." The clamp is applied but no tooltip exists: CSS cannot create one, and the live consumer SalesShowroomRangeSection.jsx:315 renders `<header className="panel-head">` with no `title` on its subtitle. At <=720px the clamp tightens to 3 lines (globals.css:10105) and the overflow is unreachable by keyboard or screen reader.
- **Evidence:**

```
.panel-head p,
.greet .tag {
    font-size: var(--fs-small-3) !important;
    ...
    /* Cap to a single line of subtitle on narrow screens — tooltip on hover. */
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
}
```
- **Fix:** Either remove the clamp, or have the panel-head component set `title={subtitle}` on the `<p>` (and keep the clamp).

### [P2] 344 hardcoded hex colours in rule bodies, none inside a token definition

- **Where:** `web/src/styles/globals.css:2390`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — "No hardcoded px/rem/hex/shadow/radius/font-size in ... CSS. Must use CSS vars from theme.css + responsive-system.css." TOTAL: 344 hex occurrences on 283 lines. The only `:root` blocks in globals.css are the four font-size ones (9923, 9990, 10044, 10099) and contain no colours, so every one of the 344 is in a rule body. A further 982 raw `rgba(...)` literals appear on 912 lines (e.g. 1195 `rgba(255,255,255,0.45)`, 7836 `rgba(220, 38, 38, 0.20)`, 13756 `rgba(255, 255, 255, 0.92)`).
- **Evidence:**

```
.cn-group-norm  { background: #fff3da !important; color: #6f4f1d !important; }
.cn-group-act   { background: #e3eef5 !important; color: #1f4863 !important; }
.cn-group-diff  { background: #f5e2dc !important; color: #7a261f !important; }
/* other representative sites: */
/* 29    */ linear-gradient(135deg, #fdf4e3 0%, #ebebe2 50%, #e4d9ee 100%);
/* 340   */ background: linear-gradient(180deg, #4a5a66 0%, #36454f 50%, #1f2a32 100%);
/* 2124  */ background: linear-gradient(180deg, #d56560 0%, #c0413c 50%, #99312d 100%);
/* 7835  */ .alert-pill.is-critical { ... color: #991b1b; }
/* 8767  */ .repo
```
- **Fix:** Map the recurring families to existing theme.css tokens (the slate #4a5a66/#36454f/#1f2a32 gradient appears 12 times; #fffefa/#fffdf8/#fbf6ec are --surface variants; #dc2626/#b91c1c/#16a34a/#f59e0b are --danger/--success/--warn). Add the handful that have no token to theme.css, then sweep.

### [P2] 447 hardcoded px font-sizes, 245 raw border-radius values and 88 raw box-shadow values in rule bodies

- **Where:** `web/src/styles/globals.css:34`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — no hardcoded px/hex/shadow/radius/font-size in CSS rule bodies. Tokens exist for all four families (theme.css --fs-*, --r-*, --shadow-*, --space-*). TOTALS: font-size px 447 lines; border-radius literal 245 lines; box-shadow literal 88 lines; `padding: <number>` 410 lines; `gap: <number>` 329 lines. An 8.5px font-size (10403) is also below any legible minimum.
- **Evidence:**

```
/* 34    */ font-size: 15px;                        (body — dead, see globals.css:10096)
/* 3961  */ body { min-width: 320px; ... font-size: 15px; }
/* 3038  */ color: #6f4f1d !important; font-size: 11px !important;
/* 10403 */ font-size: 8.5px !important;
/* 13754 */ .kpi-card .label { ... font-size: 11px !important; }
/* 112   */ border-radius: 8px;
/* 13295 */ border-radius: 14px;
/* 363   */ box-shadow: 0 2px 8px -2px rgba(120, 80, 30, 0.12);
/* 13715 */ box-shadow: 0 14px 32px -10px rgba(20, 19, 17, 0.28), 0 4px 12px -4px rgba(20, 19, 17, 0.14) !important;
```
- **Fix:** Sweep file-by-section, mapping 8px->var(--r-md), 14px->var(--r-card), the three repeated shadow recipes->var(--shadow-sm/-pop), and every font-size to the responsive-system --fs-* aliases. Start with the 966 `!important` declarations since those are the ones that actually win.

### [P2] 21 hardcoded 'SF Mono' font stacks and 9 hardcoded 'Oswald' stacks instead of the font tokens

- **Where:** `web/src/styles/globals.css:1661`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — "Oswald is the ONLY font family. Any other font family = violation" and no hardcoded values. theme.css:120 already defines `--font-mono: "SF Mono", Consolas, "Liberation Mono", ui-monospace, monospace`, and globals.css itself uses `var(--font-mono)` correctly 22 times (e.g. 3077, 4662, 11953). The 21 literal stacks additionally inject `Menlo`, which is not in the token, so the two stacks resolve differently on macOS. The 9 `'Oswald', sans-serif` literals duplicate `var(--font)`.
- **Evidence:**

```
font-family: 'SF Mono', Menlo, Consolas, monospace;
/* also 993, 1287, 1297, 1383, 1940, 2267, 2410, 2439, 2465, 2769, 2780, 2796, 2818, 2845, 2902, 3296, 3893, 7874, 7894, 7903 */
/* and: */
/* 7856 */ .donut-num { font-family: 'Oswald', sans-serif; font-size: 24px; ... }
/* 7916, 7995, 8005 */ font-family: 'Oswald', sans-serif;
```
- **Fix:** Replace all 21 with `var(--font-mono)` and all 9 with `var(--font)` / `var(--font-display)`. Raise the Oswald-only question about --font-mono itself with the design-doc owner separately.

### [P2] 67 raw z-index literals while a --layer-*/--z-* scale exists

- **Where:** `web/src/styles/globals.css:14494`
- **Category:** z-index
- **Rule:** LAYOUT & RESPONSIVE — "No z-index literals; use --layer-* / --z-* scale" (theme.css:213-219: --layer-base 0, --layer-sticky 200, --layer-dropdown 1200, --layer-scrim 1400, --layer-drawer 1450, --layer-modal 1500, --layer-toast 1600; responsive-system.css:87-91 exposes --z-header/--z-dropdown/--z-scrim/--z-drawer/--z-modal). TOTAL 67 literals. The values are not merely unidiomatic — they are mutually inconsistent: globals.css puts the drawer (45) and its scrim (40) BELOW the fixed topbar (50), which would leave the topbar clickable over an open FormDrawer. That specific inversion is currently masked only because responsive-system.css:667/693 (loaded later) re-sets `.drawer`/`.drawer-scrim` to `var(--z-drawer)`/`var(--z-scrim)`.
- **Evidence:**

```
/* 14491-14495 */ .shell-topbar { position: fixed !important; top: 0 !important; z-index: 50 !important; }
/* 1769  */ .drawer-scrim { ... z-index: 40; }
/* 1793  */ .drawer { ... z-index: 45; }
/* 7041  */ z-index: 120;
/* 10036 */ .modal-card .ss-panel, .drawer .ss-panel { position: absolute; z-index: 80; }
/* 11307 */ .ss-panel { z-index: 200 !important; }
/* 14205 */ .sb-flyout { ... z-index: 1300; }
/* 13856 */ z-index: 20;
```
- **Fix:** Replace each literal with the matching token (50/20 -> var(--z-header), 40 -> var(--z-scrim), 45 -> var(--z-drawer), 60/70/80/120/200/1200/1300 -> var(--z-dropdown)), then delete the now-duplicate declarations that responsive-system.css already owns.

### [P2] overflow-x: auto paired with overflow-y: visible — the stated fix is a no-op per the CSS spec

- **Where:** `web/src/styles/globals.css:11316`
- **Category:** overflow
- **Rule:** Cross-cutting CSS risk — per CSS Overflow, when one axis is `auto` and the other is `visible`, the `visible` computes to `auto`. So `.dt-wrap` remains a scroll container on BOTH axes and still clips the `.ss-panel` popup vertically; the comment's promise is not delivered. responsive-system.css:611-617 repeats the same invalid pair on `.table-wrap, .dt-wrap, .norms-grid-wrap`.
- **Evidence:**

```
/* When the trigger sits inside a .dt-wrap with overflow-x:auto, the
   popup gets clipped. Lift overflow on parent rows so popup escapes. */
.dt-controls,
.dt-tools-desktop {
    overflow: visible !important;
}
.dt { overflow: visible !important; }
.dt-wrap { overflow-x: auto; overflow-y: visible; }
```
- **Fix:** Use `overflow-x: auto; overflow-y: clip;` (clip is legal alongside auto and does not coerce), or keep `.dt-wrap` as-is and portal the SearchableSelect panel to the body layer.

### [P2] Fixed 13-column grid for the monthly bar chart, never reduced below 768px

- **Where:** `web/src/styles/globals.css:13463`
- **Category:** fixed-grid
- **Rule:** LAYOUT & RESPONSIVE — "Grids must use repeat(auto-fit, minmax(...)) or ResponsiveGrid — never hardcoded repeat(4,1fr)". At 360px: (360 - 8 padding - 12*6 gap) / 13 = 21.5px per column, with an absolutely-positioned `.payments-month-label` (globals.css:13485-13491) sitting in it — month labels will overlap. `1fr` (not `minmax(0, 1fr)`) also leaves a min-content floor, so any in-flow bar content overflows the grid.
- **Evidence:**

```
.payments-month-bars {
    display: grid;
    grid-template-columns: repeat(13, 1fr);
    align-items: end;
    gap: 6px;
    height: 180px;
    padding: 0 4px;
}
/* only mobile override is height, globals.css:13607-13608: */
.payments-month-bars { height: 140px; }
.payments-month-label { font-size: 9px; }
```
- **Fix:** Change to `repeat(13, minmax(0, 1fr))` and add a <=767px rule that shows every other month label (or rotates them), matching the height override already at 13607.

### [P2] Five more fixed grid column counts without minmax(0, ...)

- **Where:** `web/src/styles/globals.css:1414`
- **Category:** fixed-grid
- **Rule:** LAYOUT & RESPONSIVE — hardcoded repeat(N, ...) instead of auto-fit/minmax or ResponsiveGrid; and `1fr`/`auto` tracks have a min-content floor so a long cell overflows the container instead of shrinking. globals.css uses `repeat(auto-fit, ...)` only 10 times against 32 fixed `repeat(N, ...)`; the other 26 at least use `minmax(0, 1fr)`, which is the acceptable form for a deliberate 2/3-column mobile step.
- **Evidence:**

```
/* 1414  */ .sk-row { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; }
/* 1535  */ .sk-row { grid-template-columns: repeat(3, 1fr); }
/* 12791 */ grid-template-columns: repeat(2, auto);
/* 13591 */ grid-template-columns: repeat(2, 1fr);
/* 13602 */ grid-template-columns: repeat(2, 1fr);
```
- **Fix:** Add `minmax(0, ...)` to all five, and switch `.sk-row` (the table skeleton) to `repeat(auto-fit, minmax(4rem, 1fr))` so the skeleton column count matches whatever the real table shows.

### [P2] CSS selectors that match against JSX inline-style strings

- **Where:** `web/src/styles/globals.css:13785`
- **Category:** forked-control
- **Rule:** Cross-cutting CSS risk — matching on the serialized `style` attribute couples the stylesheet to exact whitespace and colour notation in JSX (three spellings are enumerated at 13785-13786 precisely because of this). It breaks silently whenever a component switches to a token, and it is unreachable via any lint. globals.css:10394-10397 is additionally an empty rule block that ships for nothing.
- **Evidence:**

```
.kpi-card div[style*="background: rgb(238, 240, 243)"],
.kpi-card div[style*="background:#eef0f3"],
.kpi-card div[style*="background: #eef0f3"] {
    background: rgba(0, 0, 0, 0.18) !important;
}
/* and globals.css:10394-10412 */
.page h3[style*="letter-spacing"],
.sales-page h3,
.stock-page h3 {
    /* JSX SectionHeader uses inline style; this is a safety net. */
}
h3[style*="0.32em"],
h3[style*="0.32em"][style*="uppercase"] {
    font-size: 8.5px !important;
```
- **Fix:** Delete all five `[style*=...]` selectors and the empty block; give the affected elements real classes (`.kpi-card__track`, `.section-eyebrow`) in the components that render them.

### [P2] Dead .kpi-card block forces white text on all descendants and rotates six hardcoded gradients by DOM position

- **Where:** `web/src/styles/globals.css:13711`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS / TOKENS — the canonical KpiCard emits `.kpi` / `.kpi__value` (KpiCard.jsx:53-59), and NO .jsx file in web/src renders `kpi-card`, so this ~120-line block (13708-13828) plus its 66 selector references are dead. It is still a defect: the `!important` white catch-all at 13755/13775 would kill every semantic state colour (globals.css:7847 `.kpi-card.is-warn .value { color: #b45309 }` and 7848 `.is-critical` are already dead because of it), and `:nth-child(6n+k)` makes a card's colour depend on DOM position, so a conditionally-rendered card re-colours every card after it.
- **Evidence:**

```
.kpi-card {
    position: relative;
    color: #ffffff !important;
    border: 0 !important;
    background: linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%);
...
.kpi-card div, .kpi-card span, .kpi-card p, .kpi-card a,
.kpi-card small, .kpi-card strong, .kpi-card em, .kpi-card li {
    color: rgba(255, 255, 255, 0.92) !important;   /* 13775 */
}
.kpi-card:nth-child(6n+1) { background: linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%); }  /* 13801 */
```
- **Fix:** Delete globals.css:13703-13828 and the other 66 `.kpi-card` references (7846-7848, 8270-8272, 8756-8757, 9981, 10090). If the vibrant KPI look is wanted, add an `accent` prop to KpiCard.jsx driven by tokens, not by :nth-child.

### [P2] Sidebar width hardcoded as 260px and 282px in 12 places, competing with --shell-sidebar-width

- **Where:** `web/src/styles/globals.css:14400`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE — no hardcoded px; the canonical token is `--shell-sidebar-width: 14.5rem` (= 232px, responsive-system.css:79) and shell.css:32-33 already applies it with `!important`. globals.css:14400's `.shell.sb-shown .sb` has specificity (0,3,0) and therefore BEATS shell.css:32's `.sb` (0,1,0) — so the sidebar width comes from globals.css when the sidebar is shown and from shell.css when it is not. Changing the token alone will not change the shown state.
- **Evidence:**

```
/* 14395-14403, the file's own confession: */
/* Earlier rules across the file were setting the sidebar to 260-282px
 * and the brand to 9-18px. This block wins the cascade ... */
.sb,
.shell.sb-shown .sb {
    width: 232px !important;
    flex-basis: 232px !important;
}
/* the earlier rules it is fighting: 543-544 (260px), 4389-4390 (282px), 5500-5501 (282px), 9078-9086 (282px), 4308/5476/9068/13846 (left: 282px), 565/5345/9087 (margin-left: -260/-282px) */
```
- **Fix:** Delete globals.css:543-544, 565, 4308, 4389-4390, 5345, 5476, 5500-5501, 9068, 9078-9087, 13846, 14399-14408, 14436-14448 and let shell.css + responsive-system.css own `.sb` / `.shell-topbar` geometry from --shell-sidebar-width.

### [P2] #root gets overflow-x: clip on mobile, so anything wider than the viewport is silently unreachable

- **Where:** `web/src/styles/globals.css:6591`
- **Category:** overflow
- **Rule:** LAYOUT & RESPONSIVE — "NO body-level horizontal scroll" is satisfied, but clipping at `#root` (an ordinary element, not the viewport-propagating body) means overflow is cut with NO scroll affordance rather than being scrollable in a scoped container. Any table not inside `.table-wrap`/`.dt-wrap` becomes partly unreachable at 360-430px. There are live raw tables outside a wrapper: StockDrilldownModal.jsx:241 and SalesAudit.jsx:460 both render `<table className="data-table">`. The `overflow-x: hidden` fallback on the preceding line also reintroduces exactly the phantom-scroll-container/sticky breakage the comment warns about, on engines without `clip`.
- **Evidence:**

```
@media (max-width: 720px) {
    html,
    body,
    #root {
        width: 100%;
        /* clip, not hidden — hidden would make body/#root phantom scroll
           containers and kill position:sticky (see body rule at top). */
        overflow-x: hidden;
        overflow-x: clip;
    }
```
- **Fix:** Keep the guard on `html, body` only (where it propagates to the viewport) and drop `#root` from the selector; make sure every wide table is inside a `.table-wrap` with scoped `overflow-x: auto`.

### [P2] .page width caps are dead: 1180px and 1460px both lose to responsive-system's --content-max

- **Where:** `web/src/styles/globals.css:864`
- **Category:** hardcoded-token
- **Rule:** Cross-cutting CSS risk + TOKENS — two hardcoded content widths that contradict each other (863's `max-width: 1180px` would clamp 4511's 1460px intent, since they are different properties on the same selector), and both are then overridden by responsive-system.css:358-360 `.page { width: 100%; max-width: var(--content-max) }`, which is loaded later at equal specificity. Three sources of truth for the desktop content width; only one is live.
- **Evidence:**

```
/* 863-867 */
.page {
    max-width: 1180px;
    margin: 0 auto;
    padding: 36px 22px 80px;
}
/* 4511-4514 */
.page {
    width: min(100%, 1460px);
    padding: 28px 30px 44px;
}
```
- **Fix:** Delete `max-width: 1180px` (864) and `width: min(100%, 1460px)` (4512), and move the padding to var(--page-pad-x) / var(--page-pad-y) as globals.css:14525-14527 already does for the horizontal axis.

### [P2] .table-wrap and .dt-wrap each declared 4-6 times in globals.css alone, spread across 1,000-9,000-line distances

- **Where:** `web/src/styles/globals.css:8463`
- **Category:** forked-control
- **Rule:** Cross-cutting CSS risk — "duplicate/conflicting selectors for the shared components ... that could override the shared CSS unpredictably." Both classes are the containers emitted by shared components (AsyncTableRegion.jsx:36, DataTable.jsx:99), and responsive-system.css:611-617/1014/1050 and shared.css:8485 add two more owners. A developer editing the appearance of a shared table wrapper has 10 candidate sites and no way to know which wins.
- **Evidence:**

```
/* .table-wrap: */ 1192 (overflow/max-height/blur/border), 4858 (border/background/shadow), 8463 (background: #fffdf8), 10184 (position/min-height) + @media 6877
/* .dt-wrap:    */ 1631 (overflow-x/radius/border), 5033 (border: 0; border-radius: 0; box-shadow: none), 8761 (background), 10448 (position/min-height), 11316 (overflow-x/overflow-y) + @media 1693 (display: none)
/* 5033-5037 silently strips what 1631-1635 just set: */
.dt-wrap {
    border: 0;
    border-radius: 0;
    box-shadow: none;
}
```
- **Fix:** Consolidate into one `.table-wrap` and one `.dt-wrap` block in whichever file owns the shared component (responsive-system.css), and delete the globals.css copies. Start with 5033-5037, which exists only to undo 1631-1635.

### [P2] .sales-page horizontal clip box can cut off the min-width: 240px SearchableSelect popup near the right edge

- **Where:** `web/src/styles/globals.css:8232`
- **Category:** overflow
- **Rule:** Cross-cutting CSS risk / overflow — `.ss-panel` is `position: absolute; left: 0; right: 0` on its trigger (globals.css:3457-3458), which normally keeps it inside the trigger's box; the `min-width: 240px !important` at 11330 lets it exceed a narrow trigger, and `.sales-page`'s horizontal clip box then cuts the overflow with no scroll. The `overflow-x: hidden` fallback line additionally makes `.sales-page` a scroll container on engines without `clip`, which is the exact sticky-rail breakage the comment documents.
- **Evidence:**

```
/* 8229-8235 */
.sales-page {
    /* clip, not hidden — hidden made .sales-page the sticky scrollport
       and disabled the sticky date-range rail (.is-sticky, top: 64px). */
    overflow-x: hidden;
    overflow-x: clip;
}
/* vs globals.css:11329-11331 */
.ss-panel {
    min-width: 240px !important;
}
```
- **Fix:** Drop the `overflow-x: hidden` fallback line (keep only `clip`), and give `.ss-panel` a right-edge flip (a `.ss-flip-right` class alongside the existing `.ss-flip-up` at 10602) instead of an unconditional 240px floor.

### [P2] 966 !important declarations make the shared-component cascade effectively unpredictable

- **Where:** `web/src/styles/globals.css:10356`
- **Category:** forked-control
- **Rule:** Cross-cutting CSS risk — the audit's own rules assume shared components are extended with a prop, not overridden. With 966 `!important`s stacked in "revert" layers inside one 15k-line file, a change to a shared component's own CSS has no predictable effect, and three separate blocks in this file were confirmed to be wholly dead only because a later block in the SAME file re-reverted them (the .ss-panel bottom sheet at 10001-10032, the -2 type scale at 9923-9995, the 54px/56px topbar offsets at 6600/13940).
- **Evidence:**

```
.search-control {
    height: 36px !important;
    max-height: 36px !important;
    min-height: 36px !important;
    align-self: flex-start;
    box-sizing: border-box;
}
/* representative of the pattern: 1,925 rule blocks, 966 !important declarations, and comment headers like
   "R2.2", "R3.4", "R4.2", "R5.4 — Revert ...", "R6.7 — ... Earlier flex-wrap didn't separate ..."
   at 9919, 10040, 10416, 10575, 11365 that document successive override rounds rather than edits. */
```
- **Fix:** Freeze globals.css (no new rules), then delete in this order — the three confirmed-dead layers above, the .pager/.pg-* family (173 lines), the .kpi-card family (~120 lines), the .search-control family — and move anything still live into the owning component's CSS file. Each deletion is independently verifiable because the winning declaration is elsewhere.

**Already satisfied in this area (15):**

- Body-level horizontal scroll is guarded, and guarded CORRECTLY with `clip` rather than `hidden` so position:sticky is not broken app-wide — web/src/styles/globals.css:40-47 (`overflow-x: hidden; overflow-x: clip;` with an accurate explanatory comment), repeated with the same reasoning at 6589-6593 and 8230-8234. responsive-system.css:198-202 agrees.
- No fixed min-width on body that would overflow the 360px test width — web/src/styles/globals.css:3959 `body { min-width: 320px; }` is below the 360px floor.
- Wide tables use SCOPED horizontal scroll rather than body scroll, as the tablet 768-1024 rule requires — web/src/styles/globals.css:1631-1635 `.dt-wrap { overflow-x: auto; ... }` and 1197 `.table-wrap { overflow: auto; }`; the wide tables declare their min-width inside those wrappers (8310 `.sales-wide-table { min-width: 1100px }`, 8316-8317 `.sales-grid-table`, 8376 `.sales-rso-table { min-width: 860px }`, 3957 `.sales-daily-table { min-width: 980px }`).
- Tables become cards on mobile rather than scrolling horizontally — web/src/styles/globals.css:1692-1700 `@media (max-width: 720px) { .dt-wrap { display: none; } .dt-cards { display: flex; ... } }`, and the shared ui/DataTable.jsx:145 does render the `.dt-cards` branch, so the swap is real and not a disappearing table.
- Background refresh keeps loaded data instead of replacing it with a skeleton — web/src/styles/globals.css:10217 `.table-wrap.is-busy table tbody { opacity: 0.55; transition: opacity .15s var(--ease-ios); }` and 10470 `.dt-wrap.is-busy table tbody { opacity: 0.55; }`, with a refreshing spinner overlaid via `.table-wrap.is-busy::after` (10201-10212) rather than a full-region skeleton.
- First-load height is stabilised so the panel does not collapse or yo-yo — web/src/styles/globals.css:10186 `.table-wrap { min-height: 120px; }`, 10346 `.panel { min-height: 180px; }`, 10347 `.panel .empty { min-height: 90px; ... }`, 10448 `.dt-wrap { position: relative; min-height: 200px; }`.
- prefers-reduced-motion is honoured, including a global animation/transition kill switch — web/src/styles/globals.css:95-106 (stops the two body orbs) and 3942-3949 (`*, *::before, *::after { animation-duration: 0.001ms !important; transition-duration: 0.001ms !important; }`), plus 14316 and 14851.
- Font family is tokenised in the overwhelming majority of the file and the tokens do resolve to Oswald — web/src/styles/globals.css:32 `font-family: var(--font);` (~230 such declarations) against theme.css:115-121 where --font -> --font-sans -> `Oswald, ...`, --font-condensed -> --font-brand -> Oswald, --font-display -> --font-sans. Only the 21 'SF Mono' and 9 'Oswald' literals reported above break this.
- Mobile viewport height uses dvh rather than vh, so drawer footers survive the browser chrome — web/src/styles/globals.css:1776-1779 `.drawer { height: 100dvh; }` with the reasoning in the comment, 805 `.app-shell { min-height: 100dvh; }`; 36 dvh uses total.
- Flex/grid children carry min-width: 0 guards so long cell text shrinks instead of blowing out the row — web/src/styles/globals.css:8756-8757 `.kpi-card, .panel, .sales-daily-card { min-width: 0; }` and `.kpi-card .value, .kpi-card .hint, .panel-head h3, .panel-head p { overflow-wrap: anywhere; }`, plus 8237-8243 for `.sales-page` descendants and 11739 `.stock-drill-controls .app-field { min-width: 0; }`.
- Some grids do use the required auto-fit/minmax form — web/src/styles/globals.css:8261 `grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));` and 13350-13352 `.payments-kpi-grid { grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); }` (10 auto-fit/auto-fill uses in total).
- The newest layers of the file do use spacing/control tokens correctly, which is the pattern the rest should be migrated to — web/src/styles/globals.css:14525-14527 `.page { padding-left: var(--page-pad-x) !important; padding-right: var(--page-pad-x) !important; }`, 11735 `gap: var(--app-space-3);`, 11743/11747 `min-height: var(--app-control-md);`, 12781 `--stock-drill-control-h: var(--app-control-md);`, 14776-14777 `border-radius: var(--r-control) !important;`, 15119-15129 `.confirm-reason-textarea` using --font, --line-height-body, --duration-fast, --ease-standard, --color-focus, --color-focus-ring, --color-danger.
- Most outline suppressions are compensated by a visible focus indicator rather than removing the ring outright — web/src/styles/globals.css:6194-6196 (`:focus { border-color: ...; box-shadow: 0 0 0 3px rgba(200, 161, 90, 0.18); }`), 13087-13090, 13247-13250, 15125-15129 (`box-shadow: 0 0 0 3px var(--color-focus-ring)`), 9877 `.search-control:focus-within`.
- Long single-line labels do truncate with ellipsis where the layout is tight — web/src/styles/globals.css:7880 `.bl-name { ... overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`, 2238, 3336-3337, 3434-3435, 3820-3821, 6571-6572, 14423-14427 (`.sb-brand .brand-line` with !important).
- The shared-component container classes the audit lists (.app-pagination, .app-data-table, .mobile-data-card, .app-filter-bar, .app-btn, .section-card, .app-search, Entity* parts) are NOT overridden from globals.css at all — grep for each returns 0 matches in web/src/styles/globals.css, so the canonical AppPagination / AppDataTable / MobileDataCard / AppFilterBar / SectionCard / AppSearchBar / EntityList CSS is not being shadowed from this file. Only `.app-field`, `.app-input`, `.app-input-shell`, `.app-button` appear, and only under page-scoped prefixes (11738-11748, 12829-12851, 14715-14718, 14774-14780).

**Notes:** SCOPE: globals.css is 15,152 lines / 1,925 rule blocks. I worked by grep across every category in my brief and read every region that produced a hit, plus theme.css, responsive-system.css, shell.css, shared.css and main.jsx to resolve the cascade. Import order (web/src/main.jsx:11-17) is globals.css -> responsive-system.css -> shared.css -> daily-ledger -> auth -> shell -> sales-overview, so for equal specificity anything in globals.css LOSES to the later files unless it carries !important. I verified winners rather than assuming; several findings are explicitly labelled dead-but-dangerous rather than live, and I did not report as live anything I could not trace to a winning declaration.

EXACT COUNTS (so nothing above is silently truncated): hex colours 344 occurrences / 283 lines; raw rgba() 982 occurrences / 912 lines; hardcoded px font-size 447 lines; raw border-radius 245 lines; raw box-shadow 88 lines; `padding: <number>` 410 lines; `gap: <number>` 329 lines; z-index literals 67; !important 966; @media 108 (101 width-based); non-Oswald literal font stacks 21 ('SF Mono', Menlo, ...) + 9 ('Oswald', sans-serif) against ~230 correct var(--font*) uses; fixed repeat(N,...) grids 32 (6 without minmax(0,...)) vs 10 auto-fit; min-height/height under 44px inside mobile media queries: 40+ sites, tightest 28px (10420-10439).

BREAKPOINT LEDGER (project's de-facto set from responsive-system.css = 360/600/767/768/980/1024/1025/1440). Off-set in globals.css: 720px x43, 721px x9, 480px x4, 520px x3, 900px x3, 540px x2, 640px x1, 981px x1, 1599px x1 = 67 occurrences / 9 distinct values. On-set: 980px x11, 1025px x9, 1024px x7, 768px x3, 360px x2, 767px x1, 600px x1.

DEAD-SELECTOR LEDGER (0 .jsx files reference these; useful for the cleanup order): pg-btn, pager-size, pg-gap, pg-pages, kpi-card (66 selector lines), search-control, cn-* (54 lines), ng-dot, sk-row, alert-pill (12), age-pill (4), donut-* (8), ab-seg (4), dl-row (7), bl-name, payments-month-bars, payments-returns-row, seg-btn, btn-download. Still LIVE and therefore governed by globals.css: table-wrap (6 files, incl. shared ui/AsyncTableRegion), dt-wrap (ui/DataTable), ss-panel, drawer (30 files), modal-card, panel (21), skeleton (25), shell-topbar, data-table (5).

TWO ITEMS OUTSIDE MY FILE that other agents should own: (1) web/src/components/stock/StockDrilldownModal.jsx:241 and web/src/pages/sales/SalesAudit.jsx:460 both render a raw `<table className="data-table">` instead of AppDataTable — a forked control, and the reason globals.css:1198's 60vh cap and 8463's opaque-background patches are still load-bearing. (2) responsive-system.css:611-617 repeats the spec-invalid `overflow-x: auto; overflow-y: visible` pair on `.table-wrap, .dt-wrap, .norms-grid-wrap`, so fixing only globals.css:11316 will not fix the clipped-popup symptom.

NOT REPORTED AS FINDINGS (no rule behind them, flagging for the owner's judgement): globals.css:10-47 paints the body with a six-layer radial/linear mesh gradient plus `background-attachment: fixed`, and 53-93 add two `position: fixed` 540px/480px orbs with `filter: blur(100px)`, `will-change: transform` and 28s/34s infinite alternating animations. That is a continuously compositing full-viewport layer on every scroll on mobile. `prefers-reduced-motion` is honoured at 95-106 (animation: none) but the blur, the fixed attachment and the will-change layers remain. Also, ~28 of the 31 `outline: none/0` sites do pair with a visible `:focus` box-shadow, so I did not report them; they use `:focus` rather than `:focus-visible`, which shows the ring on mouse click too — a minor deviation, not a violation.


## Vendors catalogue — list, dashboard, my products, product review, approval queue (+ vendor components, catalogue grid hook, vendors-pages.css)

39 findings.

### [P0] Approval queue infers delete permission from a client-side role list instead of server can_delete

- **Where:** `web/src/pages/vendors/VendorApprovalQueue.jsx:60`
- **Category:** permission
- **Rule:** ROLE/PERMISSION: role gates must come from server capability flags (can_delete); the UI must not infer permission. Owner requirement: require explicit server can_delete:true.
- **Evidence:**

```
const DELETE_ROLES_FE = ['super_admin', 'admin'];  ... line 425: const canDelete = DELETE_ROLES_FE.includes(role);  ... line 274: {canDelete && (<AppButton ... onClick={onDelete}>Delete</AppButton>)}
```
- **Owner requirement:** can_delete
- **Fix:** Replace canDelete={canDelete} with per-row canDelete={row.can_delete === true}; disable the button and show row.delete_blocked_reason as the title/hint, exactly as VendorMyProducts.jsx:131 deleteBlockedReason() already does. Keep the role list only as a coarse pre-check.

### [P1] Vendor list Actions column is clipped away between ~375px and ~435px

- **Where:** `web/src/styles/vendors-pages.css:2453`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE: test 390/430; no clipped controls, no body-level horizontal scroll; tables become MobileDataCard on mobile.
- **Evidence:**

```
.vnx-table--vendlist .vnx-tr { grid-template-columns: minmax(140px, 1.6fr) 86px 86px; }  (inside @media (max-width: 760px))
```
- **Fix:** Lower the first track (e.g. minmax(0, 1.6fr)) and drop .vnx-tr padding/gap in this band, or render MobileDataCard below 768. Verify against .sov-card.has-footer{overflow:hidden} (section-card.css:16) which silently clips the overflow instead of scrolling.

### [P1] Vendor dashboard renders 0 for metrics whose source failed to load

- **Where:** `web/src/pages/vendors/VendorDashboard.jsx:263`
- **Category:** zero-for-missing
- **Rule:** STATE PATTERNS / MISSING IS NOT ZERO: absent per-source data must render "No data"/"Awaiting data"; never fabricate a metric.
- **Evidence:**

```
const counts         = countsRaw ?? EMPTY_PRODUCT_COUNTS;\nconst orderStats     = normalizeOrderStats(orderStatsRaw);  // line 313: const newOrders = Number(orderCounts.sent_to_vendor || 0);
```
- **Fix:** Keep countsRaw/orderStatsRaw null on failure and render "Awaiting data" in the affected KpiCard values/subs (gate per query result, not on the shared dashQ.error), so a failed order-stats read cannot show "0 new orders".

### [P1] Rejected-sample and recent-activity failures are swallowed, so Activity (7d) shows a fabricated 0

- **Where:** `web/src/pages/vendors/VendorDashboard.jsx:111`
- **Category:** zero-for-missing
- **Rule:** Never fabricate a metric; a failed request must show a message + Retry, not an invented zero. Errors must not be silently swallowed.
- **Evidence:**

```
} catch {\n        return [];\n    }   (getRejectedSample, and again at 122-124 for getRecentActivity)  → line 517: value={countText(activity7d)} with sub "Updates on your products in the last 7 days"
```
- **Fix:** Let both fetchers reject (or return null) so the query records an error; render the Activity (7d) tile and the Recent Activity card as "Awaiting data" with the existing Retry banner instead of 0/hidden.

### [P1] Page-local colour constants with hardcoded hex drive the status-mix bar and insight cards

- **Where:** `web/src/pages/vendors/VendorDashboard.jsx:69`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no page-local color constants and no hardcoded hex in JSX inline styles; use theme.css vars.
- **Evidence:**

```
const STATUS_SEGMENTS = [\n    { key: 'draft',     label: 'Draft',     color: '#94a3b8' }, ... { key: 'ordered', label: 'Ordered', color: '#8b5cf6' },\n];   // applied at 187 style={{ background: s.color }} and 202; plus accent: '#f59e0b'/'#f43f5e'/'#6366f1' at 374/385/398 fed to style={{ '--ins': accent }} (220)
```
- **Fix:** Move the five status tones and three insight accents to theme.css tokens (e.g. --status-draft, --status-submitted…) and reference var(--status-*) in STATUS_SEGMENTS/accent, mirroring the .vnx-pill--* tone classes.

### [P1] Catalogue filters are an always-visible stacked dropdown + number inputs on mobile, not a drawer

- **Where:** `web/src/styles/vendors-pages.css:658`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE: below 768 filters belong in the AppFilterBar mobile drawer, not a vertical stack of dropdowns.
- **Evidence:**

```
@media (max-width: 760px) {\n    /* Stacked toolbar on mobile ... */\n    .vnx .vnx-catfilter { flex: 1 1 100%; min-width: 0; }\n    .vnx .vnx-rangefilter { flex: 1 1 100%; }
```
- **Fix:** Below 768 move the category dropdown and the weight/carat range into the existing EntityFilterPopover/AppFilterBar drawer used by VendorProductReview.jsx:362, leaving only search + one Filters trigger in the toolbar.

### [P1] Catalogue toolbar controls are 36px/26px/18px, far under the 44px touch minimum

- **Where:** `web/src/styles/vendors-pages.css:586`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE: touch targets >= 44px (--touch-target-min / --control-height-md) on mobile; never fork a shared control's sizing.
- **Evidence:**

```
.vnx .entity-toolbar .vnx-catfilter .app-dropdown__trigger, ... { height: 36px; min-height: 36px; }   /* comment admits: "AppDropdown ships as a full form field (44px+ ...)" */  plus .vnx-rangefilter .app-input { height: 26px } (625) and .vnx-rangefilter__clear { width: 18px; height: 18px } (645)
```
- **Fix:** Scope the 36px/26px shrink to (min-width: 768px) and restore min-height: var(--touch-target) for the dropdown trigger, the two range inputs and the clear button below 768.

### [P1] Single Approve mutates immediately with no confirmation, and fires on a bare "A" keypress

- **Where:** `web/src/pages/vendors/VendorApprovalQueue.jsx:175`
- **Category:** other
- **Rule:** FORMS: financial, destructive, permission and lifecycle actions need the app-owned accessible dialog. Bulk approve already uses ConfirmDialog (1165).
- **Evidence:**

```
if (k === 'a') { e.preventDefault(); onApprove(); }   → line 715: const doApprove = async (id) => { ... await vendorProductApi.approve(id); toast.success('Approved.'); animateRemove(id); }
```
- **Fix:** Route doApprove through the same ConfirmDialog used for bulk approve (reuse setApproveConfirm with a single id) so the A shortcut opens the dialog rather than committing; pass fallbackFocusRef={queueToggleRef} since the card is removed and focus would otherwise drop to body.

### [P1] Failed background refreshes are completely silent on all four list pages

- **Where:** `web/src/pages/vendors/VendorApprovalQueue.jsx:506`
- **Category:** missing-state
- **Rule:** STATE PATTERNS: a failed request must show a message + Retry; background refresh must keep data and show a refreshing/stale hint.
- **Evidence:**

```
const loadError = queueQ.error;   // useApiQuery.js:35 sets error only when data == null; backgroundError is never read here (same at VendorsList.jsx:295, VendorMyProducts.jsx:237, VendorProductReview.jsx:194)
```
- **Fix:** Read backgroundError alongside error and render the existing .vnx-banner--danger strip (with Retry) above the list when a revalidation fails, as ProductDetailDrawer already does at VendorProductReview.jsx:639.

### [P1] Raw axios error text is toasted to users on all five pages

- **Where:** `web/src/pages/vendors/VendorsList.jsx:321`
- **Category:** copy
- **Rule:** COPY: no raw API errors shown to users. errorText.js states axios boilerplate ("Request failed with status code 500") "must never reach a user"; useApiQuery.error is exactly r.error.message.
- **Evidence:**

```
useEffect(() => { if (listQ.error) toast.error(listQ.error); }, [listQ.error]);   // same: VendorsList 323, VendorDashboard 280, VendorApprovalQueue 530, VendorMyProducts 254, VendorProductReview 204
```
- **Fix:** Wrap every toast in getApiErrorMessage(err, '<page-specific fallback>'), or normalise once inside useApiQuery so error/backgroundError are already user-safe.

### [P1] Vendor list error state prints the raw error string in the page

- **Where:** `web/src/pages/vendors/VendorsList.jsx:584`
- **Category:** copy
- **Rule:** COPY: blame-free errors, no raw API errors/stack traces in the UI. Sibling pages use getApiErrorMessage(loadError, …) (VendorApprovalQueue 1079, VendorMyProducts 630, VendorProductReview 394).
- **Evidence:**

```
<strong>Could not load vendors</strong>\n{loadError}
```
- **Fix:** Render getApiErrorMessage(loadError, 'Try again or contact support if this continues.'); apply the same to the VendorDashboard banner sub at VendorDashboard.jsx:420.

### [P1] Vendor create/edit can double-submit via Enter in any field

- **Where:** `web/src/pages/vendors/VendorsList.jsx:435`
- **Category:** duplicate-submit
- **Rule:** FORMS: duplicate submit must be blocked (loading + disabled). The form at line 692 submits on Enter, and `saving` state is stale within the same tick.
- **Evidence:**

```
const onSubmit = async (event) => {\n        event?.preventDefault?.();\n        setSubmitAttempted(true);   // no `if (saving) return` / ref guard before submitPayload()
```
- **Fix:** Add a savingRef guard at the top of onSubmit/submitPayload exactly as AddProductDrawer does (VendorMyProducts.jsx:1939 `if (savingRef.current …) return;`).

### [P1] Vendor save failure shows only a toast, with no persistent in-form recovery message

- **Where:** `web/src/pages/vendors/VendorsList.jsx:429`
- **Category:** missing-state
- **Rule:** FORMS: API error => toast AND a persistent in-form recovery message.
- **Evidence:**

```
} catch (err) {\n            toast.error(getApiErrorMessage(err, 'Save failed.'));\n        } finally {
```
- **Fix:** Store the message in a saveError state and render it in the FormDrawer footer/hint slot (role="alert"), the way AddProductDrawer keeps uploadError (VendorMyProducts.jsx:2033).

### [P1] Invalid submit does not move focus to the first invalid field

- **Where:** `web/src/pages/vendors/VendorsList.jsx:439`
- **Category:** a11y
- **Rule:** FORMS: validation under the field AND focus moves to the first invalid field.
- **Evidence:**

```
const errs = validate(form, { isEdit: !!drawer.editing });\n        if (Object.keys(errs).length) return;
```
- **Fix:** Keep refs (or query the drawer for [aria-invalid="true"]) and focus the first invalid control before returning; the same gap exists in AddProductDrawer (VendorMyProducts.jsx:1941) and the edit drawer (1179).

### [P1] Closing a drawer with unsaved form data and picked photos discards silently

- **Where:** `web/src/pages/vendors/VendorMyProducts.jsx:1931`
- **Category:** discard-confirm
- **Rule:** FORMS: unsaved-changes close => discard confirmation. FormDrawer closes on scrim click and Esc (FormDrawer.jsx:35) with no dirty check.
- **Evidence:**

```
const closeDrawer = () => {\n        if (savingRef.current) return;\n        if (createdIdRef.current || uncertainRef.current) finishCreated();\n        else onClose?.();\n    };
```
- **Fix:** Track dirty (form !== EMPTY_FORM || photos.length) and open ConfirmDialog before closing; apply the same to the edit drawer close/Cancel (VendorMyProducts.jsx:1294, 1318) and VendorsList.jsx:386.

### [P1] Photo removal is irreversible with no confirmation dialog

- **Where:** `web/src/pages/vendors/VendorMyProducts.jsx:1399`
- **Category:** other
- **Rule:** FORMS: destructive actions need the app-owned accessible dialog. (Backend deletePhoto is a hard DELETE — vendorProduct.service.js:1804.)
- **Evidence:**

```
<AppButton variant="ghost" contentLayout="grid" type="button" onClick={() => onDeletePhoto(p.id)} aria-label="Remove photo"   → line 1250: await vendorProductApi.deletePhoto(photoId);
```
- **Fix:** Gate onDeletePhoto behind ConfirmDialog ("Remove this photo?"), noting it cannot be undone; disable the control while a removal is in flight.

### [P1] Remove-photo buttons are 20px and 22px hit targets

- **Where:** `web/src/pages/vendors/VendorMyProducts.jsx:1401`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE: touch targets >= 44px (--touch-target-min); no hardcoded px in inline styles.
- **Evidence:**

```
style={{ position: 'absolute', top: -4, right: -4, ... borderRadius: 999, width: 20, height: 20, cursor: 'pointer', ...}}   // and 22x22 at 2166-2170
```
- **Fix:** Move both to a .vp-photo-remove class using min-width/min-height: var(--touch-target) (with a smaller visual glyph inside), dropping the inline px.

### [P1] Product detail drawer is built almost entirely from hardcoded px/hex inline styles

- **Where:** `web/src/pages/vendors/VendorProductReview.jsx:643`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no hardcoded px/hex/radius/font-size in inline styles; use theme.css + responsive-system.css vars. Loading states must use the shared skeleton components.
- **Evidence:**

```
<div style={{ display: 'grid', gap: 12 }}>\n  <div style={{ aspectRatio: '4/3', borderRadius: 10, background: 'linear-gradient(120deg, #eef0f7, #f7f8fc, #eef0f7)' }} />   // plus 605 (fontSize 12, #7a8398), 656-689 (#f1f3fa, borderRadius 12, width/height 64, rgba(18,28,60,.10), #9aa3b5), 758-767 (fontSize 11/13, #8a93a8, #1b2030)
```
- **Fix:** Move this block to classes in vendors-pages.css using var(--space-*)/var(--radius-*)/var(--fs-*)/var(--color-*), and replace the hand-rolled shimmer with the shared TableSkeleton/AsyncContentRegion skeleton.

### [P1] My Products drawers use hardcoded px/hex inline styles throughout

- **Where:** `web/src/pages/vendors/VendorMyProducts.jsx:1374`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no hardcoded px/rem/hex/shadow/radius/font-size in JSX inline styles.
- **Evidence:**

```
style={{ aspectRatio: '4/3', overflow: 'hidden', borderRadius: 10, background: '#f1f3fa', cursor: 'zoom-in' }}   // also 1391 ('2px solid #6366f1'), 1403 (rgba(20,19,17,0.85), '#fff'), 1501-1515 (padding '12px 14px', rgba(245,158,11,0.08), fontSize 12, lineHeight 1.45), 2040-2046 ('#1b2030'), 2353, 2398 (padding 14), 2425, 2477
```
- **Fix:** Promote these to .vp-* classes in vendors-pages.css built from existing tokens (--space-*, --radius-*, --fs-*, --color-surface-inset, --color-warning-soft); keep only dynamic values inline.

### [P1] Bulk-upload report uses a fixed 3-column grid and px track/height literals

- **Where:** `web/src/pages/vendors/VendorMyProducts.jsx:2461`
- **Category:** fixed-grid
- **Rule:** LAYOUT: grids must use repeat(auto-fit, minmax(...)) or ResponsiveGrid — never a hardcoded column count; no px literals.
- **Evidence:**

```
<div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(3, 1fr)', marginTop: 10 }}>   // plus 2484 maxHeight: 200 and 2486 gridTemplateColumns: '50px 1fr'
```
- **Fix:** Use repeat(auto-fit, minmax(var(--cols-stat-min), 1fr)) (or ResponsiveGrid) for the Total/OK/Errors tiles and token-based max-height for the error list; the three tiles currently squeeze into one row inside the drawer at 360-390px.

### [P1] Photo galleries use raw <img> instead of the shared SafeProductImg fallback

- **Where:** `web/src/pages/vendors/VendorApprovalQueue.jsx:373`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS: don't fork/bypass a shared control. SafeProductImg exists precisely for "file deleted on disk while the DB row still references it" (SafeProductImg.jsx:3-7).
- **Evidence:**

```
<img src={p.url} alt="" />   // same in VendorProductReview.jsx:660 & 677 and VendorMyProducts.jsx:1378 & 1395, while both files already import SafeProductImg and use it for the primary thumb
```
- **Fix:** Swap every gallery <img> for <SafeProductImg src={p.url} alt=… /> so a missing file renders the "No photo" placeholder instead of a browser broken-image icon.

### [P1] Card photo is a clickable div with no role, tabIndex or key handler

- **Where:** `web/src/pages/vendors/VendorProductReview.jsx:419`
- **Category:** a11y
- **Rule:** A11Y: real action controls must be keyboard-operable with proper role/accessible name; logical tab order.
- **Evidence:**

```
<div\n     className="vp-card__photo"\n     onClick={() => row.primary_photo_url && setLightbox({...})}\n     style={{ cursor: row.primary_photo_url ? 'zoom-in' : 'default' }}>   // same shape at VendorMyProducts.jsx:912-919
```
- **Fix:** Make the zoom trigger an AppButton (variant="ghost" contentLayout="grid") with aria-label={`Open photo of ${row.name}`}, or add role="button", tabIndex=0 and an Enter/Space handler.

### [P1] Expanded approval card swallows its detail fetch error and shows "No photos uploaded"

- **Where:** `web/src/pages/vendors/VendorApprovalQueue.jsx:349`
- **Category:** missing-retry
- **Rule:** STATE PATTERNS: a failed request must show a message + Retry; never present an unavailable source as absent data.
- **Evidence:**

```
.catch(() => { /* fall back to list row */ })   → 360-364: {visiblePhotos.length === 0 && (<div className="vaq-card__photos-empty">{loading ? 'Loading photos…' : 'No photos uploaded'}</div>)}
```
- **Fix:** Track the error in state and render "Couldn't load photos" + a Retry AppButton in the same container (the pattern ProductActivityTimeline.jsx:252-271 already uses).

### [P1] Bulk import has no retry of failed rows, and the error CSV cannot be re-imported

- **Where:** `web/src/pages/vendors/VendorMyProducts.jsx:2326`
- **Category:** requirement-gap
- **Rule:** Owner requirement 8: import/upload shows partial success row-wise, WITH retry of failed rows and an error-CSV download.
- **Evidence:**

```
const lines = ['Row,Error', ...report.errors.map((e) => `${e.row},\"${String(e.message).replace(/\"/g, '\"\"')}\"`)];
```
- **Owner requirement:** 8
- **Fix:** Have the dry-run/import response echo each failed row's original cells, emit them in the CSV in template column order (Row, Error, then the original fields) so the vendor can fix and re-upload only the failures; add a "Retry failed rows" action like BulkPhotosDialog's "Retry remaining" (line 2965).

### [P1] z-index literal on the cart FAB instead of the --layer-* scale

- **Where:** `web/src/styles/vendors-pages.css:1713`
- **Category:** z-index
- **Rule:** LAYOUT: no z-index literals; use the --layer-*/--z-* scale (theme.css:213-219 defines --layer-base…--layer-toast).
- **Evidence:**

```
.vnx .cart-fab { position: fixed; ... z-index: 60;
```
- **Fix:** z-index: var(--layer-sticky);  (also replace the two bare `z-index: 1` at lines 2357 and 2585 with var(--layer-base) + a positioned context).

### [P2] vendors-pages.css carries ~436 px literals, 53 hex colours and 48 rgba() values

- **Where:** `web/src/styles/vendors-pages.css:534`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no hardcoded px/hex/shadow/radius/font-size in CSS — only in token definitions inside theme.css/responsive-system.css.
- **Evidence:**

```
.vnx-pill--slate { background: rgba(100, 116, 139, 0.12); border: 1px solid rgba(100, 116, 139, 0.26); color: #475569; }   // representative others: 33 (padding: 64px 0), 130-133 (height:36px; border-radius:999px), 174 (#9aa3b5), 567-573 (--cat: #f59e0b …), 950 (#6366f1,#8b5cf6), 1297 (#f43f5e), 1826-1830 (#ffffff, 1px solid rgba(18,28,60,.07), box-shadow 0 1px 2px …), 1848 (#101426), 1887
```
- **Fix:** Define the status/category tone pairs and the 36px control rhythm as tokens (e.g. --tone-slate-bg/-br/-fg, --control-h-compact) in theme.css and replace the literals; use var(--elevation-*) for the shadows and var(--radius-pill) for 999px.

### [P2] Vendor list row action buttons are 30px with no mobile override

- **Where:** `web/src/styles/vendors-pages.css:820`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE: touch targets >= 44px on mobile (--touch-target-min). .vp-products-page overrides its equivalents to var(--touch-target) at lines 1642-1648; .vnx-act never does.
- **Evidence:**

```
.vnx-act { ... width: 30px;\n    height: 30px;
```
- **Fix:** Add a <=767 rule giving .vnx-act min-width/min-height: var(--touch-target) (icon size unchanged).

### [P2] Save button label changes while saving, so the button width shifts

- **Where:** `web/src/pages/vendors/VendorsList.jsx:676`
- **Category:** other
- **Rule:** FORMS: button width must not change while saving.
- **Evidence:**

```
{saving\n     ? 'Saving...'\n     : drawer.editing ? 'Save changes' : 'Add vendor'}   // same pattern at VendorMyProducts.jsx:2027
```
- **Fix:** Keep the label constant and let AppButton's loading spinner convey progress (AppButton already swaps the icon for a spinner and disables itself).

### [P2] Catalogue record count is not Indian-formatted

- **Where:** `web/src/pages/vendors/VendorProductReview.jsx:376`
- **Category:** copy
- **Rule:** NUMBERS & UNITS: Indian formatting via Intl.NumberFormat('en-IN') — the other four pages use fullN() for the same slot (VendorsList 563, VendorApprovalQueue 1060, VendorMyProducts 612).
- **Evidence:**

```
sub={showLoader ? 'loading…' : `${data.pagination.total} approved products`}
```
- **Fix:** sub={… : `${fullN(data.pagination.total)} approved products`} and import fullN from utils/numberFormat.js.

### [P2] Activity timeline "new event" highlight never matches for events without an id

- **Where:** `web/src/components/vendor/ProductActivityTimeline.jsx:289`
- **Category:** other
- **Rule:** Correctness: the isFresh lookup key must match the key used when recording fresh ids.
- **Evidence:**

```
const k = e.id || `${e.event_type}-${e.created_at}-${idx}`;   // but the fresh set is keyed without the index at 190/193: e.id || `${e.event_type}-${e.created_at}`
```
- **Fix:** Extract one eventKey(e) helper (no index) and use it for both the fresh set and the isFresh lookup; keep the index only in the React key.

### [P2] Import/upload stat tiles print their label twice

- **Where:** `web/src/pages/vendors/VendorMyProducts.jsx:3138`
- **Category:** copy
- **Rule:** COPY: no redundant duplicated labels. Both nodes are visible — shared.css:3080 and 3102 style them, neither is hidden.
- **Evidence:**

```
<div className="vp-stat__label">{label}</div>\n <div className="vp-stat__row">\n   <div className="vp-stat__value">{value}</div>\n   <span className={`pill ${tone}`}>{label}</span>
```
- **Fix:** Drop the label from the pill (keep the pill as a tone-only dot/marker) or drop the .vp-stat__label line; also pass fullN(value) for large counts.

### [P3] SafeProductImg placeholder is focusable as a button but cannot be activated by keyboard

- **Where:** `web/src/components/vendor/SafeProductImg.jsx:24`
- **Category:** a11y
- **Rule:** A11Y: keyboard operability and proper roles for action controls.
- **Evidence:**

```
role={onClick ? 'button' : undefined}\n                 tabIndex={onClick ? 0 : undefined}>   // no onKeyDown
```
- **Fix:** Add onKeyDown handling Enter/Space (calling onClick) when onClick is provided, or render an AppButton wrapper instead of role="button".

### [P3] Hand-rolled CSV download duplicates the shared csv utils

- **Where:** `web/src/pages/vendors/VendorMyProducts.jsx:2329`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS/helpers: extend shared helpers, never fork them per page.
- **Evidence:**

```
const blob = new Blob([lines.join('\\r\\n')], { type: 'text/csv;charset=utf-8;' });\n        const url = URL.createObjectURL(blob);   // repeated at 2941; VendorApprovalQueue.jsx:34 imports { toCsv, downloadCsv } from utils/csv.js
```
- **Fix:** Replace both downloadErrorReport bodies with downloadCsv(name, toCsv(rows, cols)) from utils/csv.js.

### [P3] File pickers restyle a <label> with AppButton's classes instead of using AppButton

- **Where:** `web/src/pages/vendors/VendorMyProducts.jsx:1444`
- **Category:** forked-control
- **Rule:** SHARED COMPONENTS: no page-local fork of a shared control; extend with a prop instead.
- **Evidence:**

```
<label className="app-button app-button--secondary app-button--sm"   // also 3002: className={`app-button app-button--secondary app-button--sm vp-bulk-photo__picker${busy ? ' is-disabled' : ''}`}
```
- **Fix:** Use the hidden-input + ref pattern already used at 2177-2182 (AppButton onClick -> photoInputRef.current.click()), or add an `as="label"` prop to AppButton.

### [P3] FormDrawer numeric width props are dead — overridden by !important

- **Where:** `web/src/pages/vendors/VendorMyProducts.jsx:1298`
- **Category:** hardcoded-token
- **Rule:** TOKENS: no hardcoded px in JSX; dead overrides mislead the next reader.
- **Evidence:**

```
width={680}   // also VendorsList 650 (460), VendorApprovalQueue 1241 (520), VendorProductReview 601 (620), VendorMyProducts 2016/2343/2958; responsive-system.css:694 forces .drawer { width: min(var(--drawer-w-responsive), 100vw) !important; }
```
- **Fix:** Drop the numeric width props (or pass a token string such as 'var(--drawer-w-lg)') and, if per-drawer widths are wanted, add the token variants to responsive-system.css.

### [P3] Catalogue grid pagination fires a second list request immediately after first paint

- **Where:** `web/src/hooks/useCatalogueGridPagination.js:17`
- **Category:** other
- **Rule:** Efficiency/state: perPage is part of the React Query key (VendorProductReview.jsx:180, VendorMyProducts.jsx:220), so any column count that does not divide 15 re-keys and refetches right after mount.
- **Evidence:**

```
const next = Math.min(30, Math.ceil(PAGINATION_PAGE_SIZE / columns) * columns);\n            if (next !== currentSize.current) { currentSize.current = next; onPageChange(1); setPerPage(next); }
```
- **Fix:** Measure the column count before the first fetch (e.g. derive it from the CSS track width, or keep the request disabled until the first measure settles) so only one request is issued per view.

### [P3] Timestamps use the browser locale instead of en-IN

- **Where:** `web/src/pages/vendors/VendorProductReview.jsx:752`
- **Category:** copy
- **Rule:** NUMBERS/COPY: Indian formatting (the module already uses en-IN elsewhere, e.g. ProductActivityTimeline.jsx:46 and VendorsList.jsx:71 with timeZone Asia/Kolkata).
- **Evidence:**

```
try { return new Date(s).toLocaleString(); }   // same at VendorMyProducts.jsx:1631, VendorsList.jsx:235, VendorDashboard.jsx:148
```
- **Fix:** Use one shared formatter: toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).

### [P3] Activity row tooltip exposes the raw ISO timestamp

- **Where:** `web/src/pages/vendors/VendorDashboard.jsx:580`
- **Category:** missing-tooltip
- **Rule:** NUMBERS/COPY: an abbreviated value's tooltip must carry the readable full value, not a raw machine string.
- **Evidence:**

```
<span title={row.ts}>{fmtRelative(row.ts)}</span>
```
- **Fix:** title={fmtAbsolute(row.ts)} using the en-IN date/time formatter.

### [P3] `layout: 'grid'` is sent on every catalogue request but the backend ignores it

- **Where:** `web/src/pages/vendors/VendorMyProducts.jsx:220`
- **Category:** other
- **Rule:** Correctness/clarity: dead request params imply server behaviour that does not exist and add a query-key dimension.
- **Evidence:**

```
perPage, layout: 'grid',   // also VendorProductReview.jsx:181; no `layout` reference exists in vendorProduct.controller.js / .service.js / .routes.js
```
- **Fix:** Remove the param from catalogParams/listMine args (or implement the narrower grid projection server-side if that was the intent).

**Already satisfied in this area (10):**

- (1) single AND multi-select removal — MET: web/src/pages/vendors/VendorMyProducts.jsx:698 (single: onDelete={() => openDelete([row])}), :729 (multi: onClick: () => openDelete(selectedRows)), :1345 (from the detail drawer), dispatching to vendorProductApi.cancel(id, reason) for one and deleteMineBulk(ids, reason) for many at :453-454, both behind ConfirmWithReasonDialog at :816-832 with a required reason and a preview list.
- (2) deletion is soft, with reason/history/photos preserved — MET: backend/src/services/vendorProduct.service.js:1501 UPDATE vendors.products SET status='cancelled', status_reason=$2, review_reason=$2 (no row delete); :1507-1512 insertProductHistory(... metadata: { bulk, snapshot: row, photos }) after reading the photo rows at :1488-1496 (product_photos rows are never deleted). UI surfaces it: VendorMyProducts.jsx:823 'Their details, photos and activity history will remain in Deleted', the 'Deleted' tab at :61, and reason display at :972-975.
- (8) PARTIAL — row-wise partial success IS shown: VendorMyProducts.jsx:2461-2464 (Total/Imported/Errors stats), :2466-2468 ('N rows imported … correct only the failed rows'), :2476-2496 (per-row 'Row {e.row}: {e.message}' list, first 30 + overflow note), and an error-CSV download at :2326-2335. Missing half is reported as a finding (no failed-row retry; CSV lacks the original row values). Note BulkPhotosDialog does implement retry properly at :2965-2970 ('Retry remaining' → runUpload(failedFiles)) plus its own skipped-CSV at :2937.
- (9) photo-upload failure retains draft + files + form values, retries the same draft, no duplicate product — MET: VendorMyProducts.jsx:1964-1971 creates once and stores createdIdRef/setCreatedId; :1974 retries uploadPhotos(createdIdRef.current, photos.map(p => p.file)) against the SAME id; :1980-1982 keeps the drawer open with a persistent recovery message ('Your draft is saved… Retry photo upload to finish with the same files'); :2026-2027 relabels the primary action 'Retry photo upload'; :1898/1904/1919 freeze the form and photo list once created so nothing is lost; :1985-1989 handles the unconfirmed-create case without a second create.
- (10) approval-queue FIFO sort is applied SERVER-SIDE before pagination — MET: backend/src/services/vendorProduct.service.js:536 ['oldest', 'COALESCE(p.submitted_at, p.created_at) ASC, p.id ASC'] (stable id tie-break), :551 orderBy resolved from that whitelist map, :583-585 `ORDER BY ${orderBy} LIMIT $n OFFSET $n+1` on the full filtered set, with the count query separate; controller passes `sort` through at vendorProduct.controller.js:281/286, api sends it at VendorApprovalQueue.jsx:494, and the client does NOT re-sort: VendorApprovalQueue.jsx:583 `const sortedRows = useMemo(() => data.data || [], [data.data]);`.
- Canonical pagination — MET on all four lists: AppPagination in the SectionCard footer slot (attached) with fixed PAGINATION_PAGE_SIZE=15 for the operational lists (VendorsList.jsx:565-576, VendorApprovalQueue.jsx:1062-1070), and the documented catalogue-grid exception via useCatalogueGridPagination (row-multiple of 15 capped at 30) for the two card grids (VendorProductReview.jsx:110, VendorMyProducts.jsx:163). No numbered/ellipsis pager, no page-size selector.
- No forbidden native dialogs or raw controls anywhere in the area — verified by grep: no window.confirm/alert/prompt, no raw <button>, no raw <select>, no raw <input type="date"> in the five pages or the two vendor components; no non-Oswald font-family in vendors-pages.css (every rule uses var(--font)).
- Focus restoration on dialogs that destroy their trigger — MET: fallbackFocusRef={queueToggleRef} on all three approval dialogs (VendorApprovalQueue.jsx:1191/1207/1227) and fallbackFocusRef={productsFocusRef} on the delete dialog (VendorMyProducts.jsx:830, target at :602), handled by the shared useModalFocus (Esc + focus trap + restore).
- Initial-only whole-page loader — MET: showLoader is gated on useApiQuery's initial-only `loading` with placeholderData: (prev) => prev, so filter/pagination/tab changes keep the loaded rows (VendorApprovalQueue.jsx:887+499, VendorMyProducts.jsx:312+229, VendorProductReview.jsx:210+187); VendorsList uses busy && rows.length === 0 (:491) to the same effect.
- Bulk reject/delete partial-failure handling — MET: VendorApprovalQueue.jsx:804-819 keeps the un-changed ids selected, narrows bulkConfirm to the remaining ids, and shows a persistent in-dialog message with per-product reasons plus 'Your remaining selection and reason are kept' (rendered via reasonFeedback at :890 inside the dialog message).

**Notes:** Scope/verification notes for the orchestrator. (1) I verified against the backend before filing: `can_delete` + `delete_blocked_reason` ARE returned on every staff list row (vendorProduct.service.js:92-101 deletionCapability, applied at :509 and in listAllVendorProducts), which is what makes the VendorApprovalQueue permission finding a real gap rather than a missing API — VendorMyProducts already consumes those flags correctly (:131, :829, :1005). (2) I deliberately did NOT report the `row.stock_pcs ?? 1` / `Number(row.net_weight || 0)` fallbacks (VendorApprovalQueue 181-182/381-382/395, VendorProductReview 448/455/606/698/726, VendorMyProducts 962/969/1306/1464/1496) as missing-is-not-zero bugs: vendors-schema.sql:100-101 and :125 make gross_weight/net_weight/stock_pcs NOT NULL with positive CHECKs and the list SQL always selects them, so the fallbacks are inert defensive code, not fabricated metrics. They are still worth a cleanup sweep if the orchestrator wants consistency with the rulebook's wording. (3) Dark mode is not currently reachable (no code sets data-theme anywhere in web/src), so I did not claim contrast breakage for the hardcoded hex — the findings stand on the token rule alone, but note that `.vnx-insight { background: #ffffff }` (css:1826) and `.vnx-mixlegend__item strong { color: #101426 }` (css:1887) will be unreadable the day a theme токen switch ships. (4) Mobile-clipping math for the P1 layout finding: at 390px → .page padding 24+24 (globals.css ~5694, <=720 block), .sov-card border 2, .sov-card__body padding var(--space-4)=16+16 (section-card.css:77), .vnx-tr padding 10+10 → ~288px available versus a 332px minimum track+gap width from the <=760 vendlist template; `.sov-card.has-footer { overflow: hidden }` (section-card.css:16) clips rather than scrolls, so the right-most action button is unreachable. 360px is safe (the <=374 template at css:2504 fits); the failing band is roughly 375-435px, i.e. both the 390 and 430 test widths. (5) VendorApprovalQueue's \"Submitted today\" / \"Avg wait\" / \"Top vendor\" KPIs are computed from the current page only (computeKpis at :123) but are honestly labelled \"(this page)\" / \"From the rows on this page\", so I did not file them. (6) VendorMyProducts tab counts are safe: listVendorProducts computes counts with a filter-independent GROUP BY (service.js:493-498), so `Number(counts[t.key] || 0)` cannot zero a live status — though those badges intentionally ignore the active search/category filter, which may confuse when a search is active. (7) Areas outside my file list that I touched only to verify claims (useApiQuery error normalisation, AppButton loading→disabled, FormDrawer dirty-close, AppPagination copy, compactN's use of a hyphen rather than U+2212 for negatives in utils/numberFormat.js:24) are not reported as findings here; the compactN minus-sign issue belongs to whoever owns utils/.


## Training pages, auth states, app shell

31 findings.

### [P0] Per-resource / per-user metrics fall back to 0 when the API omits them

- **Where:** `web/src/pages/training/TrainingReports.jsx:95`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — `?? 0`/`|| 0` on a per-source metric before display is a bug
- **Evidence:**

```
viewers: Number(readValue(row, ['viewers', 'uniqueViewers', 'unique_viewers'], 0)) || 0,
```
- **Detail:** Same pattern on lines 96, 97 (byResource sessions/activeSeconds) and 105, 106, 107 (byUser resources/sessions/activeSeconds). formatCount also hard-zeroes (trainingPageUtils.js:78 `Number(value) || 0`). A resource whose viewer count is absent from the payload renders as '0' viewers / '0 sec' active time, which reads as 'nobody watched it' instead of 'not reported'. This is the training engagement report leadership acts on.
- **Fix:** Keep null when every candidate key is absent (drop the `|| 0` and the 0 fallback in readValue for metrics), and render `row.viewers == null ? 'No data' : formatCount(row.viewers)` in the cell.

### [P1] Session ELAPSED and LAST POSITION print "0 sec" for values that were never recorded

- **Where:** `web/src/pages/training/TrainingReports.jsx:380`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — absent data must render "No data"/"Not set"/"Awaiting data"
- **Evidence:**

```
render: (row) => formatDuration(row.elapsedSeconds || (
                row.endedAt && row.startedAt
                    ? Math.max(0, (new Date(row.endedAt) - new Date(row.startedAt)) / 1000)
                    : 0
            )),
```
- **Detail:** An in-progress session has no endedAt, so the `: 0` branch renders '0 sec' elapsed. Line 391 does the same for LAST POSITION (`formatDuration(row.lastPositionSeconds)` where normalizeSession defaults it to 0 — trainingPageUtils.js:37), and formatDuration(0) returns the string '0 sec' (trainingPageUtils.js:54-55). The mobile cards repeat both (lines 427-431, 437). A live or unsynced session is indistinguishable from a session where the viewer watched nothing.
- **Fix:** Render 'In progress' when endedAt is empty and 'Not recorded' when lastPositionSeconds is null; stop defaulting elapsedSeconds/lastPositionSeconds to 0 in normalizeSession.

### [P1] Paging the session table wipes the KPI cards and both summary tables back to skeletons

- **Where:** `web/src/pages/training/TrainingReports.jsx:239`
- **Category:** missing-state
- **Rule:** STATE_PATTERNS.md "Background refresh": "Don't replace existing data with a skeleton — the user is still reading the previous values"; after initial readiness refetches must use the affected region only
- **Evidence:**

```
}, [reportFilters, requestParams, reloadKey]);
```
- **Detail:** loadReport (209-239) fires BOTH requests and sets summaryLoading + sessionsLoading true. requestParams (203-207) contains sessionPage, so clicking 'next page' in Session Details re-runs the whole callback: the four KPI cards (612 `busy={summaryLoading} ready={!summaryLoading}`), By Resource (644 `loading={summaryLoading}`) and By User (674) all drop to skeletons even though their data did not change. AppDataTable already has a dedicated `refreshing` prop for this (AppDataTable.jsx:46, 132) and AsyncContentRegion has an `is-busy` dim state for busy+ready (AsyncContentRegion.jsx:44).
- **Fix:** Split into two effects: summary keyed on reportFilters only, sessions keyed on requestParams. Then pass `ready` / `loading` for the first load only (`!summary.byResource.length`) and hand the refetch to `refreshing={summaryLoading}` / `refreshing={sessionsLoading}`.

### [P1] Every filter keystroke replaces the loaded resource grid with a 12-card skeleton

- **Where:** `web/src/pages/training/TrainingLibrary.jsx:256`
- **Category:** missing-state
- **Rule:** STATE_PATTERNS.md "Background refresh": don't replace existing data with a skeleton; filters/pagination must not blank the region
- **Evidence:**

```
<AsyncContentRegion busy={loading} ready={!loading} skeleton={<GridSkeleton />}>
```
- **Detail:** loadResources (116-142) sets loading=true on every debounced search, type/topic change and page change, so `ready={!loading}` unmounts the children (AsyncContentRegion.jsx:43 `const shell = !ready`) and the whole catalogue flashes to skeleton cards while the user is reading it. TrainingManage has the same shape via AppDataTable (line 477 `loading={loading}`), which renders TableSkeleton in place of the table (AppDataTable.jsx:232-236).
- **Fix:** `ready={!loading || result.data.length > 0}` keeps the grid and lets AsyncContentRegion apply its `is-busy` refreshing state; in TrainingManage pass `loading={loading && result.data.length === 0}` plus `refreshing={loading}`.

### [P1] Unauthorized page's only CTA is a dead end for inventory and vendor roles

- **Where:** `web/src/pages/Unauthorized.jsx:25`
- **Category:** requirement-gap
- **Rule:** Owner requirement: "Unauthorized links back usefully"; empty/blocked states must offer a likely next action
- **Evidence:**

```
<Link to="/dashboard" className="auth2-cta">
```
- **Detail:** /dashboard is gated to CORE_STAFF_ROLES (App.jsx:126), which excludes 'inventory'; the whole AppShell branch is gated to STAFF_ROLES (App.jsx:121), which excludes 'vendor'. So an inventory or vendor user who lands on /unauthorized clicks 'Back to dashboard', ProtectedRoute.jsx:12 redirects to /unauthorized again, and they are stuck with no other control on the page (no sign-out, no role-appropriate link). Login.jsx:21-25 already has homeForRole() for exactly this.
- **Owner requirement:** R2
- **Fix:** Read useAuth() and point the CTA at homeForRole(user?.role) (extract that helper into utils), falling back to /login when there is no user; add a secondary 'Sign out' action.

### [P2] Resource save failure shows only a toast — no persistent in-form recovery message

- **Where:** `web/src/pages/training/TrainingManage.jsx:317`
- **Category:** missing-state
- **Rule:** Forms: API error => toast AND a persistent in-form recovery message
- **Evidence:**

```
toast.error(friendlyError(requestError, 'Could not save the resource. Try again.'));
```
- **Detail:** After a failed create/update the drawer stays open but the only surviving text is footerHint (357-363), which keeps showing 'Published resources are visible to all internal staff.' — the user has no record of why the save failed once the toast expires. The repo convention is a `saveError` state rendered as a persistent role="alert" (pages/org/UsersList.jsx:278 and :748, StaffList.jsx:481, CategoriesList.jsx:534).
- **Fix:** Add `const [saveError, setSaveError] = useState('')`, set it in the catch alongside the toast, clear it at the top of saveResource/updateForm, and render `{saveError && <p className="form-operation-error" role="alert">{saveError}</p>}` inside the form.

### [P2] Archive failure leaves the confirm dialog open with no message, though ConfirmDialog supports `error`

- **Where:** `web/src/pages/training/TrainingManage.jsx:341`
- **Category:** missing-state
- **Rule:** Forms/dialogs: API error => toast AND a persistent recovery message in the surface that owns the action
- **Evidence:**

```
toast.error(friendlyError(requestError, 'Could not archive the resource. Try again.'));
```
- **Detail:** archiveResource (332-345) keeps archiveTarget set on failure so the dialog stays mounted, but nothing is passed to the dialog's existing error slot (ConfirmDialog.jsx:12 `error` prop, :43 renders `<p className="form-operation-error" role="alert">`). The user re-presses Archive with no idea what went wrong.
- **Fix:** Hold the message in state and pass `error={archiveError}` to the ConfirmDialog at line 684; clear it in onCancel and at the start of archiveResource.

### [P2] Validation failure does not move focus to the first invalid field

- **Where:** `web/src/pages/training/TrainingManage.jsx:246`
- **Category:** a11y
- **Rule:** Forms: validation under the field + focus moves to first invalid field (STATE_PATTERNS.md form states: "form scrolls to first error")
- **Evidence:**

```
setFormErrors(nextErrors);
        return Object.keys(nextErrors).length === 0;
```
- **Detail:** saveResource (290-296) returns silently when validateForm fails. In a scrolling drawer the offending field can be off-screen; a keyboard/screen-reader user gets no indication beyond the footer hint. The page already owns refs for the two focusable culprits (driveLinkInputRef, titleInputRef) and uses requestAnimationFrame focusing elsewhere (160, 287). Login.jsx:55-57 has the same hole (it only shakes the card).
- **Owner requirement:** R1
- **Fix:** Have validateForm return the first invalid key and focus its ref inside requestAnimationFrame (`{ preventScroll: false }`); in Login focus the email/password input for the first key in `errs`.

### [P2] ForgotPassword uses raw <button className="btn btn-primary"> for every real action

- **Where:** `web/src/pages/ForgotPassword.jsx:133`
- **Category:** forked-control
- **Rule:** Shared components: raw <button> as a real action control is a violation; canonical control is AppButton
- **Evidence:**

```
<button type="submit" className="btn btn-primary"
                            disabled={busy}
                            style={{ width: '100%', marginTop: 22 }}>
```
- **Detail:** Five raw buttons: submit at 133, 163, 194 and `btn-text` at 151, 155. They inherit the legacy `.btn/.btn-primary/.btn-text` chain (globals.css:4130-4185, partially re-skinned by shell.css:505-527), so the reset flow shows a flat/legacy primary button while Login's own submit is the auth2 gradient AppButton (auth.css:465-486) — two different button languages inside one flow. They also lose AppButton's spinner and aria-busy (AppButton.jsx:36, 88-90).
- **Owner requirement:** R1
- **Fix:** Replace with `<AppButton type="submit" fullWidth size="lg" loading={busy} icon={<IconSend/>}>` (and `variant="text"` for the two link-style buttons), then delete the inline width/margin styles.

### [P2] ForgotPassword renders inputs through a page-local Field fork instead of AppInput

- **Where:** `web/src/pages/ForgotPassword.jsx:122`
- **Category:** forked-control
- **Rule:** Shared components: no page-local fork of a shared control; canonical inputs are AppInput / PasswordInput
- **Evidence:**

```
<Field
                        id="forgot-email"
                        label="Registered email"
```
- **Detail:** components/ui/Field.jsx is imported by ForgotPassword only (verified repo-wide) and is a fork of AppInput: it emits `.field/.field-shell/.field-input/.field-error`, so the auth2 restyle (auth.css:313-435, which targets `.app-field*`/`.app-input*`) never applies and the reset screens fall back to the legacy cream/gold heritage inputs (globals.css:4063-4113) beside Login's white/indigo card. It also drops every a11y attribute AppInput provides — no aria-invalid, no aria-describedby, no role="alert" on the error (AppInput.jsx:75-76, 95) — and its password reveal is keyboard-unreachable (`tabIndex={-1}`, Field.jsx:26).
- **Owner requirement:** R1
- **Fix:** Swap the three Field usages for AppInput (type="password" already gives the accessible reveal toggle) and delete components/ui/Field.jsx once nothing imports it.

### [P2] Sign-in / OTP / reset API failures never leave a persistent message on the card

- **Where:** `web/src/pages/Login.jsx:67`
- **Category:** missing-state
- **Rule:** Forms: API error => toast AND a persistent in-form recovery message
- **Evidence:**

```
toast.error(getApiErrorMessage(err, 'Sign-in failed. Try again.'));
```
- **Detail:** The toast is the only trace of a failed sign-in; once it auto-dismisses (4s, main.jsx:29) the card looks untouched apart from the shake. ForgotPassword is the same at lines 59, 71, 85 and 104 — a failed 'Send OTP' or 'Reset failed' leaves the form with no visible reason, which matters most here because these are the screens a locked-out user retries repeatedly.
- **Owner requirement:** R1
- **Fix:** Add a `formError` state rendered above the submit button as `<p className="form-operation-error" role="alert">`, set alongside the toast and cleared on the next change/submit.

### [P2] auth.css is built entirely from raw hex/px/radius/shadow literals

- **Where:** `web/src/styles/auth.css:248`
- **Category:** hardcoded-token
- **Rule:** No hardcoded px/rem/hex/shadow/radius/font-size outside token definitions — must use theme.css / responsive-system.css vars
- **Evidence:**

```
background: #ffffff;
    border: 1px solid rgba(18, 28, 60, 0.07);
    border-radius: 20px;
    box-shadow:
        0 1px 2px rgba(18, 28, 60, 0.04),
```
- **Detail:** Systemic across the file: canvas `background: #f7f9fc` (16), input shell `min-height: 48px; border: 1px solid rgba(18,28,60,.12); border-radius: 12px` (330-333), focus ring `#6366f1` + `0 0 0 3px rgba(99,102,241,.13)` (342-343), error `#e11d48`/`#be123c` (417, 428), submit `linear-gradient(135deg,#4f46e5,#7c3aed,#9333ea)` + two-layer shadow (480-483), CTA repeat (539-542), divider `height: 1px` (564). The palette is also indigo/violet while the app's committed palette is Pearl (--color-primary), so the login screen does not follow the product's own brand tokens.
- **Fix:** Replace with --color-surface/--color-border/--r-card/--elevation-*/--color-primary*/--control-height-md etc.; if the auth screen is deliberately its own brand surface, declare that palette as `--auth-*` tokens in theme.css and reference them.

### [P2] `.auth2 { overflow: hidden }` clips the auth card with no scroll path on short viewports

- **Where:** `web/src/styles/auth.css:19`
- **Category:** overflow
- **Rule:** Layout & responsive: content must remain reachable at 360-430 widths; no clipped, unscrollable regions
- **Evidence:**

```
overflow: hidden;
```
- **Detail:** `.auth2` is `min-height: 100dvh` with `overflow: hidden`, and `.auth2-center` centres the card (234-242). When the card is taller than the viewport — the 3-stage reset form (two password fields + button + footer) on a 360x640 phone, or any phone with the software keyboard open, or landscape — the top and bottom of the card are cut off and cannot be scrolled to. The `@media (max-height: 720px)` patch at 603-606 only trims padding, it does not restore a scroll path.
- **Fix:** Use `overflow-x: clip` (or `overflow-x: hidden`) and leave the vertical axis scrollable; add `align-items: flex-start` + vertical padding on `.auth2-center` below ~700px height.

### [P2] Password reveal control on the login card is 34px — below the 44px touch minimum

- **Where:** `web/src/styles/auth.css:403`
- **Category:** mobile-layout
- **Rule:** Mobile: touch targets >= 44px (--touch-target-min / --control-height-md)
- **Evidence:**

```
width: 34px; height: 34px;
```
- **Detail:** `.auth2 .app-input__action` is AppInput's password show/hide button (AppInput.jsx:79-88) — the one icon-only control on the sign-in form. At 34x34 it misses the 2.75rem minimum (theme.css:182) on the app's most-used mobile screen.
- **Fix:** `width: var(--touch-target-min); height: var(--touch-target-min);` and keep the icon at 16px.

### [P2] PDF toolbar sticks at viewport top 0 on the same layer as the fixed app topbar

- **Where:** `web/src/styles/training-pages.css:1057`
- **Category:** z-index
- **Rule:** No z-index/layer misuse; sticky page furniture must respect --shell-header-height
- **Evidence:**

```
.training-pdf-viewer__toolbar {
    position: sticky;
    top: 0;
    z-index: var(--z-header);
```
- **Detail:** `.shell-topbar` is `position: fixed; top: 0` (globals.css:4304-4306) with `z-index: var(--z-header)` (shell.css:268) — the identical layer (--layer-sticky = 200, responsive-system.css:87). The PDF toolbar lives later in the DOM inside .shell-content, so when the document viewer is scrolled the toolbar sticks into the header band and paints over the app topbar (page title, role chip, Sign out). It is only `position: static` below 768px (training-pages.css:1221-1225), so this hits tablet and desktop.
- **Fix:** `top: var(--shell-header-height)` and drop the layer to the page level (e.g. `z-index: var(--layer-base)` with a local stacking context), so the toolbar parks under the header instead of over it.

### [P2] Hardcoded grid column counts, including a duplicate selector that overrides the auto-fit rule

- **Where:** `web/src/styles/training-pages.css:814`
- **Category:** fixed-grid
- **Rule:** Grids must use repeat(auto-fit, minmax(...)) or ResponsiveGrid — never hardcoded repeat(4,1fr)
- **Evidence:**

```
grid-template-columns: repeat(4, minmax(0, 1fr));
```
- **Detail:** `.training-kpi-skeleton-grid` is declared twice: line 211 correctly uses `repeat(auto-fit, minmax(var(--cols-card-min), 1fr))`, then line 813-816 re-declares the same selector with `repeat(4, minmax(0,1fr))` and wins, needing a second hand-written override at 1142-1144 to stop it being 4-up on phones. `.training-report-filter .app-filter-bar__fields` does the same (868 `repeat(3,...)`, 1148-1150 `repeat(4,...)`), and lines 1241-1250 override the shared ResponsiveGrid's own breakpoints for `.training-resource-grid` from the page stylesheet.
- **Fix:** Delete the duplicate block at 813-816 (and the 1142-1144 patch) and keep the auto-fit rule; express the filter grid as `repeat(auto-fit, minmax(var(--cols-kpi-min), 1fr))`; let ResponsiveGrid's mobile/tablet/desktop props drive the card grid instead of page media queries.

### [P3] Raw `1px` borders in training CSS where --app-border-width is used two lines away

- **Where:** `web/src/styles/training-pages.css:103`
- **Category:** hardcoded-token
- **Rule:** No hardcoded px in page CSS — use the token (--app-border-width)
- **Evidence:**

```
border: 1px solid var(--line);
```
- **Detail:** Nine sites mix the literal with the token in the same file: 103 (.training-type-mark), 131 (.training-badge/.training-status), 275 (.training-state), 961, 968, 979, 1020, 1046, 1066 — while 22, 230, 444, 466, 539, 699 correctly use `var(--app-border-width)`.
- **Fix:** Replace all nine `1px` occurrences with `var(--app-border-width)`.

### [P3] Resource card description is line-clamped with no tooltip or accessible full text

- **Where:** `web/src/pages/training/TrainingLibrary.jsx:84`
- **Category:** missing-tooltip
- **Rule:** Long text must truncate / line-clamp with tooltip or accessible full text
- **Evidence:**

```
<p className="training-resource-card__description">{resource.description}</p>
```
- **Detail:** training-pages.css:187-196 clamps this paragraph to 2 lines (`-webkit-line-clamp: 2`) with `overflow: hidden`. The sibling topic and title both carry titles (79, 82) — the description is the one truncated string a user cannot read in full anywhere, and the card links away rather than expanding.
- **Fix:** Add `title={resource.description}` (and keep the clamp), matching the title/topic treatment on the same card.

### [P3] Report table USER / RESOURCE cells ellipsize without a tooltip

- **Where:** `web/src/pages/training/TrainingReports.jsx:341`
- **Category:** missing-tooltip
- **Rule:** Long text must truncate / line-clamp with tooltip or accessible full text
- **Evidence:**

```
<div className="training-table-title">
                    <strong>{row.name}</strong>
                    <span>{row.employeeCode}</span>
                </div>
```
- **Detail:** training-pages.css:308-315 forces `white-space: nowrap; text-overflow: ellipsis` on `.training-table-title strong/span`, and these cells are the widest strings in the report: By User name (341), Session user + role (359) and Session resource title (368). The same component on the adjacent page does add a title (TrainingManage.jsx:377), and the resource column of the same page does too (327).
- **Fix:** Add `title={row.name}` / `title={row.userName}` / `title={row.resourceTitle}` on the wrapping div, as TrainingManage.jsx:377 already does.

### [P3] Hardcoded inline px spacing throughout ForgotPassword

- **Where:** `web/src/pages/ForgotPassword.jsx:135`
- **Category:** hardcoded-token
- **Rule:** No hardcoded px in inline style={{...}} — use spacing tokens / component props
- **Evidence:**

```
style={{ width: '100%', marginTop: 22 }}
```
- **Detail:** Off-scale literals at 118 (gap 6), 135/165/196 (marginTop 22), 143 (marginBottom 6), 146 (marginTop 8), 149-150 (marginTop 18, gap 14), 152/158 (gap 6), 173 (gap 16). None of these values exist on the --space-* scale, so the reset flow's rhythm does not match the login card.
- **Fix:** Move the layout into auth.css classes using var(--space-*) (e.g. reuse `.login-form-grid` for the reset stage) and drop the inline objects.

### [P3] The ≤720px mobile picker block in shell.css is raw hex, px and shadows, off-palette

- **Where:** `web/src/styles/shell.css:995`
- **Category:** hardcoded-token
- **Rule:** No hardcoded px/hex/shadow/radius in CSS; tokens only
- **Evidence:**

```
border: 1px solid rgba(18, 28, 60, 0.12) !important;
        border-radius: 12px !important;
        background: #fbfcfe !important;
        color: #101426 !important;
```
- **Detail:** Lines 979-1060 contain ~30 raw values (#ffffff, #7a8398, #3c4357, #101426, #6366f1, #4f46e5, `0 24px 64px -24px rgba(18,28,60,.40)`, radii 9/12/14px), all `!important`. Elsewhere in the same file the same concerns are tokenised (`--color-surface`, `--r-control`, `--elevation-dropdown`). Related one-off literals: 431 (`rgba(10,8,30,.50)` + `blur(2px)`), 495/669/863 (`#be123c`), 514 (`#e11d48`/`#f43f5e`), 540-548 (`200px`, `7px`), 663 (`0.08em`), 688 (`gap: 7px`), 815 (`padding: 7px 13px`), 876. The indigo values also contradict the Pearl palette the rest of the file uses.
- **Fix:** Swap each literal for the existing token (--color-surface/-muted, --color-border-control, --r-control, --elevation-*, --color-danger, --space-*) and drop the !importants that only exist to beat the legacy block.

### [P3] Sidebar NavLink `end` drops the active state on the training viewer route

- **Where:** `web/src/components/Sidebar.jsx:669`
- **Category:** other
- **Rule:** Navigation must reflect the current location (proper state on the owning nav item)
- **Evidence:**

```
end
```
- **Detail:** `end` is applied to every nav item, so 'Training & Resources' (to: '/training') is not marked active while the user is on /training/:resourceId (App.jsx:136) — the only child route of a top-level item in the tree. The user watching a video sees no highlighted section in the rail.
- **Fix:** Drop `end` for items that own child routes (or set `end={!n.hasChildRoutes}`), so /training stays active under /training/*.

### [P3] Auth card is announced as "Sign in" on the password-reset screens

- **Where:** `web/src/components/AuthLayout.jsx:140`
- **Category:** a11y
- **Rule:** A11y: accurate accessible names; blame-free/accurate copy
- **Evidence:**

```
aria-label="Sign in"
```
- **Detail:** AuthLayout is shared by Login and ForgotPassword (ForgotPassword.jsx:114). On 'Reset password', 'Enter OTP' and 'New password' the section landmark still announces 'Sign in', which misdescribes the whole screen for screen-reader users.
- **Fix:** Use the incoming `title` (or a new `cardLabel` prop defaulting to it): `aria-label={cardLabel || title || 'Sign in'}`.

### [P3] Unauthorized hand-rolls the auth layout and uses a styled <Link> instead of AppButton

- **Where:** `web/src/pages/Unauthorized.jsx:7`
- **Category:** forked-control
- **Rule:** Extend shared components with a prop; never fork. AppButton supports `to` for navigation actions
- **Evidence:**

```
<div className="auth2">
        <span className="auth2-topline" aria-hidden />
        <div className="auth2-panel">
```
- **Detail:** Lines 7-16 duplicate AuthLayout's canvas markup (topline, panel, bg, three washes, centred card) minus the planes and the entrance motion, so it will silently drift from AuthLayout.jsx:81-136. The primary action at line 25 is a raw `<Link className="auth2-cta">` with its own gradient/shadow rules (auth.css:525-544) instead of `<AppButton to=...>` (AppButton.jsx:70-80 handles Link rendering).
- **Owner requirement:** R2
- **Fix:** Render `<AuthLayout eyebrow="Access denied" title="No permission" sub=...>` with a `hero={false}` prop, and use `<AppButton to={homeForRole(user?.role)} fullWidth size="lg">`.

### [P3] OTP label is not associated with any input and its error is not announced

- **Where:** `web/src/pages/ForgotPassword.jsx:144`
- **Category:** a11y
- **Rule:** ACCESSIBILITY.md Forms: every field has an associated visible label; errors render as role="alert" linked via aria-describedby
- **Evidence:**

```
<label className="field-label">6-digit code</label>
```
- **Detail:** The label has no htmlFor and wraps nothing, so the six OTP cells (OtpInput.jsx:47-58) are announced only by their own 'Digit n of 6' labels with no group name. The error at line 146 is a bare `<span className="field-error">` with no role="alert" and no aria-describedby link, so 'Enter the full OTP.' is silent for screen readers. OtpInput also omits autoComplete="one-time-code", so mobile OTP autofill never offers the code.
- **Owner requirement:** R1
- **Fix:** Wrap the cells in `<fieldset>` + `<legend>6-digit code</legend>`, give the error `role="alert"` and an id referenced by the group's aria-describedby, and add `autoComplete="one-time-code"` to the first cell.

### [P3] Card catalogue paginates at a flat 15, leaving a ragged final row

- **Where:** `web/src/pages/training/TrainingLibrary.jsx:125`
- **Category:** pagination
- **Rule:** Pagination: catalogue card grids use useCatalogueGridPagination (row-multiple of 15, capped 30); 15/page is the rule for operational lists
- **Evidence:**

```
perPage: PAGINATION_PAGE_SIZE,
```
- **Detail:** The library renders a 4-up ResponsiveGrid (line 282) but requests a flat 15 records, so the last row always has 3 orphans on desktop and a half row at tablet (2-up) — the exact case hooks/useCatalogueGridPagination.js was written for (`Math.ceil(15/columns)*columns`, capped 30), already used by pages/vendors/VendorMyProducts.jsx and VendorProductReview.jsx.
- **Fix:** Adopt useCatalogueGridPagination: attach its gridRef to the ResponsiveGrid and pass its perPage to trainingApi.listResources and the AppPagination footer.

### [P3] A successful sign-in can be reported as a failure when full_name is absent

- **Where:** `web/src/pages/Login.jsx:62`
- **Category:** other
- **Rule:** Copy: blame-free, accurate errors; never report success as failure
- **Evidence:**

```
toast.success(`Welcome, ${u.full_name.split(' ')[0]}`);
```
- **Detail:** The unguarded `.split` sits inside the try before navigate (63-64). If the API returns a user without full_name (AuthContext.jsx:95 passes the server object straight through), the TypeError is caught at 65 and the user is told 'Sign-in failed. Try again.' while actually being authenticated — and navigation never runs, so the card just shakes on every retry.
- **Owner requirement:** R1
- **Fix:** `const firstName = u.full_name?.trim().split(' ')[0];` then `toast.success(firstName ? \`Welcome, ${firstName}\` : 'Welcome back')`, and navigate before the toast.

### [P3] Report filter lookups fail silently to empty dropdowns

- **Where:** `web/src/pages/training/TrainingReports.jsx:194`
- **Category:** missing-state
- **Rule:** Branch roster: branch lists come from the server roster and are never silently dropped; a failed request must surface a message
- **Evidence:**

```
orgApi.branchesLookup().then(setBranches).catch(() => setBranches([]));
```
- **Detail:** Both lookups swallow their errors (193 `.catch(() => setResources([]))`, 194 for branches). If the roster call fails, the BRANCH dropdown (591-598) offers only 'All branches' and the RESOURCE dropdown only 'All resources' — the user cannot tell that filtering by showroom is unavailable rather than that no showrooms exist, and there is no retry.
- **Fix:** Track a lookup error per list and render it as a hint on the affected AppDropdown (e.g. `hint="Branch list unavailable — retry"`) with a retry that re-runs the lookup.

### [P3] Layout tokens used for the wrong axis / sr-only re-implemented from border tokens

- **Where:** `web/src/styles/training-pages.css:1086`
- **Category:** hardcoded-token
- **Rule:** Use the token that means the thing (theme.css / responsive-system.css); do not fork shared utilities
- **Evidence:**

```
height: var(--table-min);
```
- **Detail:** --table-min is a table WIDTH token (responsive-system.css:82, 48rem, dropping to 40rem on mobile) but is used as the PDF viewport height (1086) and the video max-height (1039), so the media area resizes with the table-width breakpoints. Lines 900-910 also re-implement `.sr-only` with `width: var(--app-border-width); height: var(--app-border-width); padding: var(--space-0); border: var(--space-0)` — border and space tokens standing in for 1px/0 — while the shared `.sr-only` utility already exists.
- **Fix:** Introduce (or reuse) an explicit media-height token for the viewer and drop the local caption block in favour of the shared `.sr-only` class AppDataTable already applies.

### [P3] Sign out fires on a single click with no app-owned confirmation

- **Where:** `web/src/components/AppShell.jsx:69`
- **Category:** other
- **Rule:** Financial, destructive, permission and lifecycle actions need the app-owned accessible dialog
- **Evidence:**

```
const onLogout = () => {
        logout();
```
- **Detail:** The Sign out control sits in the topbar next to the AI assistant (132-140) and ends the session immediately, discarding any open FormDrawer work. On mobile it is an icon-only 44px button with the label hidden (shell.css:959-965), i.e. easy to hit by accident. ConfirmDialog is available and already used for far smaller actions (e.g. TrainingManage archive). Flagging it as the owner's call, not a defect in the mechanics.
- **Fix:** Gate onLogout behind a ConfirmDialog ('Sign out of Sunaar Reports?') with fallbackFocusRef on the topbar button.

### [P3] Topbar menu button advertises a toggle but only ever opens the drawer

- **Where:** `web/src/components/AppShell.jsx:100`
- **Category:** a11y
- **Rule:** A11y: aria-expanded must describe a control that actually collapses; state and behaviour must agree
- **Evidence:**

```
onClick={() => setSbOpen(true)}
                        aria-label="Open navigation"
                        aria-expanded={sbOpen}
```
- **Detail:** The button reports aria-expanded and aria-controls but its handler can only set true, while the page already has a toggleSidebar callback (67) that is passed to the sidebar's own toggle (88). It is hidden above 1024px (shell.css:883), so the mismatch is limited to the mobile/tablet drawer, where the button ends up inert behind the scrim — but the ARIA contract still advertises a collapse it does not perform.
- **Fix:** Use `onClick={toggleSidebar}` (the drawer close path already restores focus to this trigger via Sidebar.jsx:474-483), or drop aria-expanded/aria-controls and keep it a pure opener.

**Already satisfied in this area (21):**

- R1 duplicate submit (Login): Login.jsx:115-124 passes loading={busy} + fullWidth to AppButton, and AppButton.jsx:24/88 makes loading imply disabled — re-submit is blocked and the button width cannot change while saving.
- R1 duplicate submit (ForgotPassword): every submit is disabled={busy} (ForgotPassword.jsx:134, 164, 195), Verify OTP additionally requires 6 digits (164), and Resend is guarded by a 45s cooldown (ForgotPassword.jsx:40-45, 64, 156).
- R1 keyboard (Login): real <form onSubmit> with noValidate (Login.jsx:79) so Enter submits, autoFocus on email (92), correct autoComplete email / current-password (91, 105), and AppInput's reveal toggle is in tab order with aria-pressed (AppInput.jsx:79-88).
- R1 keyboard (ForgotPassword): OTP cells support Backspace-to-previous, ArrowLeft/Right and full-code paste (OtpInput.jsx:29-41); each stage is a real form so Enter submits; autoFocus is set on the first field of each stage (ForgotPassword.jsx:131, 182).
- R1 validation copy: errors render under the field via AppInput's own error slot with role="alert" + aria-describedby (Login.jsx:90, 106; AppInput.jsx:75-76, 95) — blame-free strings, no raw API text (getApiErrorMessage / friendlyError map 401/403/404 to plain sentences, trainingPageUtils.js:80-96).
- R3 Sidebar drawer Esc: document keydown handler closes on Escape while compact && open (Sidebar.jsx:447-453); the collapsed-rail flyout has its own Escape handler that also returns focus to the group head (609-620).
- R3 Sidebar drawer focus trap: Tab/Shift+Tab cycle within the nav, filtered to elements with client rects, and focus is pulled back if it escapes the panel (Sidebar.jsx:454-465); the background branch is set inert and body scroll is locked (425, 434-435).
- R3 Sidebar focus restoration: on close, focus goes to triggerRef (the topbar menu button) or the previously focused element, validated for connectedness/visibility/non-inert before focusing (Sidebar.jsx:474-483); initial focus lands on the drawer's own toggle (436-445), and both timers are cleaned up on unmount (486-489).
- R3 Sidebar drawer semantics: role="dialog" + aria-modal + aria-label only in compact mode (Sidebar.jsx:778-783), aria-hidden/inert when closed (425, 782), scrim is pointer-events:none until .is-open (globals.css:730-740).
- R4 no body-level horizontal scroll: body is overflow-x: clip (globals.css:46-47), .shell-main is flex:1 with min-width:0 (globals.css:529-531), .training-page sets overflow-x: clip and min-width:0 (training-pages.css:1-8), and wide tables scroll inside their own container via min-width: var(--table-min) on .app-data-table__table (training-pages.css:407-409, 912-918) — the tablet rule. The PDF canvas overflows inside .training-pdf-viewer__viewport { overflow: auto } (1083-1096), not the body.
- R4 breakpoint parity: AppShell's DESKTOP_BP/isDesktop (AppShell.jsx:21-22, innerWidth > 1024) lines up exactly with shell.css's @media (min-width: 1025px) rail and @media (max-width: 1024px) drawer (shell.css:881, 934), so there is no dead width where JS and CSS disagree.
- R5 skip link works: it is the first focusable node in the shell (AppShell.jsx:79-83), targets #shell-content which is a real <main> with tabIndex={-1} (143), is removed from the tab order while the mobile drawer is open (80-81), and is parked off-canvas until :focus with a visible focus ring and 44px min-height (shell.css:362-377, 348-355).
- No native dialogs anywhere in this area: grep for window.confirm/alert/prompt across all assigned files returns nothing; destructive/lifecycle flows use ConfirmDialog (TrainingManage.jsx:684, 697).
- Discard confirmation: dirty-close is detected by comparing serialised form state and routed to a ConfirmDialog with a fallbackFocusRef (TrainingManage.jsx:54-60, 229-233, 697-706); close is blocked while saving/validating (230).
- Error + retry in the same container for every fetching region: TrainingLibrary.jsx:257-265, TrainingViewer.jsx:206-214, TrainingPdfViewer.jsx:349-357 (plus a 120s load timeout at 144-153 so a stalled PDF can never spin forever), TrainingReports.jsx:613-619 and AppDataTable error/onRetry at 644-645, 674-675, 707-708, TrainingManage.jsx:478-479 — all role="alert" with a Try again control.
- Mobile filters are a drawer, not a stack: all three list pages use the shared AppFilterBar (TrainingLibrary.jsx:199, TrainingManage.jsx:423, TrainingReports.jsx:551), which swaps to .app-filter-drawer at <=767px (shared.css:4961-4978) with role=dialog/aria-modal, Escape, Tab trap, background inert, body scroll lock and focus restored to the trigger (AppFilterBar.jsx:40-42, 50-69, 117-162, 213-228).
- Canonical pagination: PAGINATION_PAGE_SIZE = 15 on every list request (constants/pagination.js:7; TrainingLibrary.jsx:125, TrainingManage.jsx:134, TrainingReports.jsx:206, 245, 255), attached-by-default AppPagination with the exact "Total pages: N | Records: N" summary and first/prev/Page N/next/last controls (AppPagination.jsx:36-42, 70-75) — no page-size selector, no numbered/ellipsis pager, and the footer is inside the owning SectionCard/table (TrainingLibrary.jsx:243-254; AppDataTable pagination prop).
- Page-loader discipline: PageLoadBoundary is keyed by pathname only and its tracker latches `finished`, so filters/pagination/refresh cannot replay the brand loader (AppShell.jsx:144; PageLoadingContext.jsx:24-30; PageLoadBoundary.jsx:8-38).
- Units carried on every measure: formatDuration always emits 'n sec' / 'n min' / 'n hr n min' (trainingPageUtils.js:53-61) — no bare numbers for watch/view time; counts go through Intl.NumberFormat('en-IN') (trainingPageUtils.js:78) and are not string-concatenated.
- Route role gating comes from the router, not from data: /training/manage and /training/reports are PRIV_ROLES-only, viewer/library STAFF_ROLES (App.jsx:130-141), and the page-level admin affordances use the same source (canManageTraining, TrainingLibrary.jsx:100). The training backend exposes no per-row capability flags, so there is nothing for the UI to be ignoring here.
- Shared components used throughout the training pages: PageContainer, SectionCard, AppFilterBar, AppInput, AppDropdown, AppDatePicker, AppTextarea, AppDataTable (+mobileCard), ResponsiveGrid, KpiCard, EntityToolbar, AsyncContentRegion, FormDrawer, ConfirmDialog, AppButton — no raw <select>, no raw <input type="date">, no raw action <button>, and no inline style objects in any of the four training pages (verified by grep).

**Notes:** Severity note: I ranked the two MISSING-IS-NOT-ZERO items and the three skeleton-swap items highest because they change what the owner reads off the engagement report, and the /unauthorized dead end because it permanently traps two roles.

Cross-area observations (not counted as findings in my files):
1. globals.css:4052-4060 sets `.field-label { font-family: var(--font-condensed) }` — a second font family. It is currently neutralised by shell.css:6 (`*, *::before, *::after { font-family: var(--font) !important }`), so Oswald still wins, but the declaration should go when someone owns globals.css.
2. shell.css:6 relies on a universal `!important` font rule to enforce the Oswald mandate; anything my findings move out of legacy classes stays safe only because of it.
3. AsyncContentRegion (components/ui/AsyncContentRegion.jsx:31-60) already implements the correct contract — `busy && ready` produces an `is-busy` dim-overlay state — and AppDataTable has a matching `refreshing` prop (AppDataTable.jsx:46, 132). Both are unused by every training page; the same misuse (`ready={!loading}`) is likely repeated in other areas, so a repo-wide grep for `ready={!loading}` is worth one pass.
4. shell.css duplicates topbar/sidebar geometry that globals.css also declares (globals.css:4304-4319 vs shell.css:265-277), with conflicting `left` values settled only by import order (main.jsx:11-17). The PDF-toolbar z-index finding is a symptom of that layering being spread across three files.
5. `.training-reports-page` overrides the shared AppFilterBar breakpoint from 767px to 1024px in page CSS (training-pages.css:1120-1140). With six filters that is a reasonable product decision, so I did not file it, but it belongs in AppFilterBar as a prop (e.g. `drawerFrom=\"tablet\"`) rather than a page-local fork of the shared component's responsive behaviour.
6. Sidebar.jsx:277 carries `{ to: '/stock/daily-ledger', rolesOnly: ['super_admin'] }` inside INVENTORY_NAV, which only ever renders for role 'inventory' — dead entry, correctly hidden, no user-visible defect.


## Vendor orders (list, detail, dashboard, advance orders)

34 findings.

### [P0] Analytics failure leaves the Orders Dashboard in a permanent loader with no error or Retry

- **Where:** `web/src/pages/vendors/VendorOrdersDashboard.jsx:307`
- **Category:** missing-state
- **Rule:** STATE PATTERNS: every data-fetching region handles loading/empty/error/loaded in the same container; a failed request must show a message + Retry, never an infinite spinner
- **Evidence:**

```
{!data ? (<BrandLoader label="Loading orders analytics…" className="vnx-pageloader" />) : (
```
- **Detail:** data = analyticsQ.data (line 144). On failure useApiQuery returns data:null + error:string, and queryClient retries once then stops (api/queryClient.js:27). The render only branches on !data, so the whole page stays on BrandLoader forever. The only error signal is a transient toast at line 149. There is no error branch and no Retry anywhere in the page body.
- **Fix:** Add an error branch before the loader: {analyticsQ.error && !data ? <error panel with blame-free copy + AppButton onClick={load}>Retry</AppButton> : !data ? <BrandLoader/> : ...}, mirroring VendorOrdersList.jsx:458-468.

### [P1] Dashboard KPI drill-through sends ?status= but the orders list never reads it

- **Where:** `web/src/pages/vendors/VendorOrdersDashboard.jsx:327`
- **Category:** other
- **Rule:** Do not ship a control whose stated behaviour does not happen (aria-label at line 328 promises "Open the filtered orders list")
- **Evidence:**

```
onClick={() => navigate(`${ordersListPath}?status=${t.key}`)}
```
- **Detail:** VendorOrdersList.jsx holds statusF in useState([]) (line 99) and imports only useNavigate — there is no useSearchParams/useLocation anywhere in the file (verified by grep). Clicking any of the 8 dashboard tiles lands on an UNFILTERED list while the URL carries ?status=pending_approval, so the count the user clicked never matches what they see.
- **Fix:** In VendorOrdersList, seed statusF from useSearchParams() ('status' param, validated against STATUS_OPTIONS) and keep the param in sync in toggleStatus.

### [P1] Status tile counts render 0 when the stats request fails

- **Where:** `web/src/pages/vendors/VendorOrdersList.jsx:201`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO / never fabricate a metric — an unavailable source must render "No data"/"Awaiting data"
- **Evidence:**

```
const stats = statsQ.data ?? { counts: {}, total: 0 };
```
- **Detail:** statsQ has no error handling at all; the comment at line 183 states the intent ("tiles just show 0 on failure"). With c = {} every tile renders c.<key> || 0 (lines 352-374) and allCount sums to 0 (lines 338-346), so an approver sees "Pending Approval 0" while the table below lists pending orders. VendorAdvanceOrders.jsx:379 already does this correctly ({countsQ.data ? fullN(...) : '—'} plus a "Queue counts unavailable" notice at 387-392).
- **Fix:** Gate the tile value on statsQ.data: value={statsQ.data ? compactN(v) : '—'} and render statsQ.error as a small "Counts unavailable" notice with a retry, exactly as VendorAdvanceOrders does.

### [P1] Advance-order queue tabs show hard 0s while the summary is loading or failed

- **Where:** `web/src/pages/orders/AdvanceOrdersList.jsx:92`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO: `|| 0` applied to a metric before display is a bug
- **Evidence:**

```
const safeCount = (value) => Number(value) || 0;
```
- **Detail:** summary = summaryQ.data || {} (line 416); queueCount/attentionCount funnel every lookup through safeCount, so lines 586 and 604 render "0" for all six queues and all three attention filters during the first load and permanently after a summary failure. The "Counts unavailable" hint at line 608 sits next to nine zeros that still read as real numbers, and the operator may conclude nothing needs sending.
- **Fix:** Return null from queueCount/attentionCount when the key is absent and render '—' (e.g. {summaryQ.data ? fullN(count) : '—'}) so an unknown count is visibly unknown.

### [P1] Showroom filter is built from advance-order rows, not the branch roster

- **Where:** `web/src/pages/orders/AdvanceOrdersList.jsx:418`
- **Category:** other
- **Rule:** BRANCH ROSTER: branch lists/counts/dropdowns come from the server roster; a branch in the roster but absent from data must still appear — never dropped
- **Evidence:**

```
const branches = summary.branches || [];
```
- **Detail:** summary.branches comes from backend/src/services/advanceOrdersQuery.service.js:259-267, a `GROUP BY d.branch_code HAVING COUNT(*) FILTER (WHERE d.status='open') > 0`. Any showroom with no open advance orders vanishes from the filter, so the user cannot distinguish "this showroom has no advance orders" from "this showroom does not exist". The rows also carry only branch_code, so the label at line 423 degrades to a bare code. VendorOrdersList.jsx:127-138 and VendorCartDrawer.jsx:79 already use orgApi.branchesLookup() for exactly this reason.
- **Fix:** Load options from orgApi.branchesLookup() (roster, already RBAC-scoped) and use summary.branches only to annotate counts; keep zero-order showrooms selectable so they render the empty state.

### [P1] Order timeline prints "No events yet." when the timeline request failed

- **Where:** `web/src/pages/vendors/VendorOrderDetail.jsx:134`
- **Category:** missing-state
- **Rule:** MISSING IS NOT ZERO / never fabricate: if a source is unavailable show "Awaiting data", not an empty state
- **Evidence:**

```
const timeline = timelineData || [];
```
- **Detail:** coreQ is a useApiQueries pair (lines 127-132). If the order load succeeds but the timeline load fails, `order` is truthy so the page renders normally, timelineData is null, and the sidebar shows "Timeline (0)" (line 722) plus "No events yet." (line 725). For an audit surface that is an affirmative false statement — the approval/removal history is claimed to be empty. The failure is only toasted (line 211).
- **Fix:** Track the timeline query's own error (useApiQueries exposes results positionally; use two useApiQuery calls or check coreQ.error with timelineData == null) and render "Timeline unavailable" + a Retry in that card instead of the empty state.

### [P1] Peek drawer shows the previous order's data when the newly opened order fails to load

- **Where:** `web/src/components/vendor/OrderPeekDrawer.jsx:362`
- **Category:** missing-state
- **Rule:** STATE PATTERNS: error must be handled in the same container; never present stale data as the requested record
- **Evidence:**

```
{!loading && loadError && !order && (<EntityEmptyState title="Could not load order"
```
- **Detail:** load() only calls setOrder on success (line 166) and the comment at 177-179 deliberately keeps the old data after close. Open order A, then open order B and let B's request fail: `order` still holds A, so both the error branch (guarded by !order) and the skeleton (line 356, guarded by !order) are skipped and the drawer renders A's order number, vendor, items and timeline as if it were B. The status pill and the Confirm/Approve footer actions are then computed from the wrong order.
- **Fix:** Clear order/timeline when orderId changes (or on failure: setOrder(null) in the catch) and gate the body on the loaded id matching orderId, so a failed load always falls through to the error state.

### [P1] Showroom managers cannot remove items — owner requirement 3 unmet

- **Where:** `web/src/pages/vendors/VendorOrderDetail.jsx:136`
- **Category:** requirement-gap
- **Rule:** Owner requirement (3): until the vendor confirms, showroom manager + authorised inventory/admin roles can remove individual items
- **Evidence:**

```
const canRemoveItems = !isVendor && canApproveVendorOrders(user) && order?.can_remove_items === true;
```
- **Detail:** canApproveVendorOrders (utils/permissions.js:21) allows only VENDOR_ORDER_APPROVER_ROLES = [super_admin, admin, inventory]; SHOWROOM_ORDER_ROLES = [branch_manager, manager, floor_manager] is a deliberately disjoint set (permissions.js:17-18). A branch/floor manager therefore never sees the selection shelf, the per-card Remove button or the bulk bar for their own pending order. The server agrees with the UI (backend/src/services/vendorOrder.service.js:143 canRemoveOrderItems gates on APPROVAL_ROLES), so the capability is missing on both sides, not just hidden.
- **Owner requirement:** 3
- **Fix:** Widen the server rule to include the order's own showroom roles (with assertOrderBranchAccess), then drop the client-side role test and trust the server flag: const canRemoveItems = !isVendor && order?.can_remove_items === true.

### [P2] Peek drawer borders use var(--border), a token that does not exist

- **Where:** `web/src/components/vendor/OrderPeekDrawer.jsx:629`
- **Category:** hardcoded-token
- **Rule:** TOKENS: use CSS vars from theme.css / responsive-system.css — an undefined custom property makes the whole declaration invalid at computed-value time
- **Evidence:**

```
border: 1px solid var(--border);
```
- **Detail:** `--border` is defined nowhere in web/src (grep for '--border:' returns 0 hits; theme.css exposes --color-border and the --glass-border alias). All five usages are in this file's inline <style>: lines 629, 643, 701, 708 and the 3px border-left at 732. Every one of those borders silently fails to render, so the status banner, the section cards, the item rows, the thumbs and the remark rule all lose their outline. The hardcoded `1px` also bypasses --app-border-width.
- **Fix:** Replace var(--border) with var(--color-border) and 1px with var(--app-border-width) in all five declarations.

### [P2] Peek drawer ships a page-local <style> block full of hardcoded hex colours, px sizes and radii

- **Where:** `web/src/components/vendor/OrderPeekDrawer.jsx:659`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE: no hardcoded px/hex/radius/font-size outside a token definition; no page-local colour constants
- **Evidence:**

```
font-size: 12.5px; color: #7c4a03;
```
- **Detail:** The block is introduced as "Tokens only" (line 620) but contains raw hex (#7c4a03 line 659, #8a6534 line 663, #f6f8fc line 125), raw rgba (656, 658), raw radii (10px line 657, 999px line 673), raw type sizes (11px 633, 12px 640, 12.5px 659, 13px 681, 9px 714) and raw geometry (grid-template-columns: 80px 1fr line 679, max-height: 320px line 692, 44px thumbs lines 697/706). The same file's MiniTimeline repeats it inline: lines 99, 109, 114, 117 and 122-127 ({ fontSize: 12, marginTop: 4, padding: '6px 10px', background: '#f6f8fc', borderRadius: 6 }). The amber warn panel is a page-local colour set that no theme controls, so it will not follow dark mode.
- **Fix:** Move the block into a vendor stylesheet (or extend .opd-* in vendors-pages.css) using --color-*, --space-*, --radius-* and --fs-* tokens; replace the amber literals with the shared warning tokens (--color-warning-soft / --color-warning) used by .aox-notification-state.

### [P2] Cart line renders a missing net weight as "0.00 g" and formats it by hand

- **Where:** `web/src/components/vendor/VendorCartDrawer.jsx:349`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO (`|| 0` on a per-product metric) + NUMBERS: Indian formatting via Intl.NumberFormat('en-IN')
- **Evidence:**

```
{p.vendor_tag_id} · {catLabel(p.master_category)} · Net {Number(p.net_weight || 0).toFixed(2)} g
```
- **Detail:** A product whose net_weight is null/'' shows "Net 0.00 g" — a fabricated weight on the screen where the manager decides what to order. toFixed(2) also bypasses en-IN grouping. The same file already has the correct helper two screens up: budgetMetric (line 19-20) returns 'No data' for null and uses toLocaleString('en-IN'), and the allowance block uses 'Not set'/'No data' (lines 340-342).
- **Fix:** Render Net {budgetMetric(p.net_weight, 'g')} so a missing weight reads "No data".

### [P2] Raw axios messages are shown to users in three order surfaces

- **Where:** `web/src/pages/orders/AdvanceOrdersList.jsx:731`
- **Category:** copy
- **Rule:** COPY: blame-free errors, no raw API errors or stack traces shown to users
- **Evidence:**

```
error={listQ.error}
```
- **Detail:** useApiQuery.error is r.error.message (hooks/useApiQuery.js:35) and api/client.js does not normalise rejections, so the value is axios boilerplate like "Request failed with status code 500" / "timeout of 20000ms exceeded". AppDataTable prints it verbatim (AppDataTable.jsx:196: <p>{typeof error === 'string' ? error : 'Try again…'}</p>). The same raw string is rendered in AdvanceOrderDrawer.jsx:551 (<span>{detailQ.error}</span>) and toasted in VendorOrdersList.jsx:208, VendorOrderDetail.jsx:211 and VendorOrdersDashboard.jsx:149. utils/errorText.js:67-71 exists precisely to suppress these strings. VendorAdvanceOrders.jsx:440 does it right by passing error={Boolean(listQ.error)} so the component's own blame-free copy is used.
- **Fix:** Pass a boolean (or a friendly string) to AppDataTable/error panels, and make the fetchers reject with getApiErrorMessage(err) so useApiQuery.error is already user-safe everywhere.

### [P2] In-page error panel discards the real reason because getApiErrorMessage is given a string

- **Where:** `web/src/pages/vendors/VendorOrdersList.jsx:461`
- **Category:** copy
- **Rule:** COPY: errors must tell the user what happened and what to do
- **Evidence:**

```
{getApiErrorMessage(loadError, 'Try again or contact support if this continues.')}
```
- **Detail:** loadError is listQ.error, already a plain string (useApiQuery.js:35). getApiErrorMessage expects an error object: with a string it finds no err.response and no err.message, isAxiosBoilerplate(undefined) is true, and it always returns the fallback (utils/errorText.js:73-105). So the panel can never say "You do not have permission" or "No connection to the server" — while the toast at line 208 shows the raw axios text instead. Same pattern in VendorOrderDetail.jsx:341 ({loadError || 'Order not found.'}).
- **Fix:** Normalise at the fetcher (throw new Error(getApiErrorMessage(err))) and render the resulting message directly, or keep the raw error object in page state for the panel.

### [P2] Lifecycle action dialogs leave no persistent recovery message, and reject-approval loses the typed reason

- **Where:** `web/src/pages/vendors/VendorOrderDetail.jsx:262`
- **Category:** missing-state
- **Rule:** FORMS: API error => toast AND a persistent in-form recovery message
- **Evidence:**

```
} catch (err) { toast.error(getApiErrorMessage(err, 'Action failed.')); }
```
- **Detail:** onConfirmAction (send/approve/cancel/complete/confirm/reject) only toasts. The dialog stays open with the typed remarks but shows nothing, and ConfirmDialog already accepts an `error` prop that renders a persistent role=alert line (ui/ConfirmDialog.jsx:43) which is never passed here or in OrderPeekDrawer.jsx:564. Worse, the reject-approval flow closes the dialog *before* awaiting (line 845 setRejectApprovalOpen(false) then await vendorOrderApi.rejectApproval): on failure the dialog and the mandatory typed reason are gone and only a toast remains, so the approver must retype the justification. confirmRemoval (lines 185-193) shows the correct pattern.
- **Fix:** Add actionError state and pass it to ConfirmDialog's error prop; in the reject-approval onConfirm, keep the dialog open until the request resolves and surface the failure inside it.

### [P2] Order lifecycle buttons stay live during an in-flight item removal

- **Where:** `web/src/pages/vendors/VendorOrderDetail.jsx:445`
- **Category:** duplicate-submit
- **Rule:** Owner requirement (6): race-condition checks preserved; FORMS: concurrent mutations must be blocked while one is in flight
- **Evidence:**

```
{canSend && <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />} onClick={() => openAction('send')}>Send to vendor</AppButton>}
```
- **Detail:** The guard is one-directional: openRemoval refuses while actionBusy/busyDownload (line 149) and runDownload refuses while removalInFlight (line 274), but openAction (line 230) checks nothing and the Send/Approve/Reject/Complete/Cancel buttons (lines 445-458) carry no disabled prop — only the three download buttons do (414, 427, 438). An approver can therefore start a removal and approve the order while the removal POST is still in flight, sending a half-edited order to the vendor.
- **Fix:** Add `if (removeBusy || removalInFlight.current) return;` to openAction and pass disabled={removeBusy || actionBusy || !!busyDownload} to the six lifecycle buttons.

### [P2] Removal dialog copy is computed from a stale snapshot and stale selection is never surfaced

- **Where:** `web/src/pages/vendors/VendorOrderDetail.jsx:775`
- **Category:** requirement-gap
- **Rule:** Owner requirement (7): STALE SELECTION must be clearly handled
- **Evidence:**

```
{removeModal?.items.length === order.items?.length ? 'This removes every item and cancels the order.
```
- **Detail:** removeModal.items is a snapshot captured at open time (line 151) and is never reconciled against the refreshed order, although order.items_removed events do refetch in the background (lines 206-208). Two consequences: (a) the preview at 770-772 keeps listing items another approver already removed; (b) the cancel-the-order warning at 775 and the confirm label at 785 compare the stale snapshot length against the live item count, so after a concurrent removal the dialog can claim "Remove all & cancel order" when it will not, or stay silent when it will. Selected ids that disappeared are also dropped silently from selectedItems (lines 137-139) with no notice to the user. Delete-failure, 409 and 503 are handled (185-189), stale selection is the one path that is not.
- **Owner requirement:** 7
- **Fix:** Recompute removeModal.items against order.items on each render, drop vanished lines, and show a role=alert note in the dialog ("2 selected items were already removed — review before confirming") plus recompute the all-items comparison from the live list.

### [P2] Item photo opens the lightbox only with a mouse

- **Where:** `web/src/pages/vendors/VendorOrderDetail.jsx:574`
- **Category:** a11y
- **Rule:** A11Y: logical tab order, visible focus ring, proper roles; every action must be keyboard reachable
- **Evidence:**

```
<div className="order-item-card__photo" onClick={() => {
```
- **Detail:** The click handler (574-581) sits on a plain div with no role, no tabIndex and no onKeyDown, and the CSS advertises interactivity with cursor: zoom-in (vendors-pages.css:2033). A keyboard or screen-reader user cannot open the photo lightbox at all — inspecting the piece is a core step in approving a vendor order. OrderPeekDrawer and AdvanceOrderDrawer use AppButton for the same job (AdvanceOrderDrawer.jsx:665-674).
- **Fix:** Wrap the photo in an AppButton (variant="ghost", contentLayout="grid") with aria-label={`Open photo of ${item.snapshot_name}`}, or add role="button" tabIndex={0} plus Enter/Space handling.

### [P2] Catalog-drift warnings are only readable as a mouse tooltip

- **Where:** `web/src/pages/vendors/VendorOrderDetail.jsx:449`
- **Category:** missing-tooltip
- **Rule:** LAYOUT: long text must truncate with a tooltip OR accessible full text — essential information cannot live in a title attribute alone
- **Evidence:**

```
<span className="vnx-pill vnx-pill--amber" title={order.item_warnings.map((w) => ...).join(' · ')}>
```
- **Detail:** The pill next to the Approve button says "N items changed since raised", and the only place the actual detail lives (which product, "only 2 left, 5 requested", "no longer in the catalog") is a title on a non-focusable <span>. Keyboard and touch users approving the order can never see which items are affected. OrderPeekDrawer.jsx:396-412 renders exactly the same payload as a visible <ul> in an .opd-warn panel, so the accessible variant already exists.
- **Fix:** Render the warnings as a visible list/disclosure in the items card (reuse the .opd-warn markup) and keep the pill as the summary.

### [P2] Download buttons change width while saving

- **Where:** `web/src/pages/vendors/VendorOrderDetail.jsx:417`
- **Category:** other
- **Rule:** FORMS: button width must not change while saving
- **Evidence:**

```
{busyDownload === 'xlsx' ? 'Downloading…' : 'Excel'}
```
- **Detail:** The label itself is swapped for a longer one on three header buttons — 'Excel'→'Downloading…' (417), 'Order PDF'→'Building…' (430), 'All items (ZIP)'→'Building…' (442) — and the per-item button swaps its icon for '…' (598-600). Because .app-button has white-space: nowrap and no fixed width (shared.css:95), the whole action row reflows mid-download; AppButton already renders a spinner in place of the icon while loading (AppButton.jsx:38), so the label change is both redundant and disruptive.
- **Fix:** Keep the label constant and rely on AppButton's loading spinner (loading={busyDownload === 'xlsx'}); if progress wording is wanted, put it in a separate status line.

### [P2] "Clear all" empties the whole cart with no confirmation dialog

- **Where:** `web/src/components/vendor/VendorCartDrawer.jsx:227`
- **Category:** discard-confirm
- **Rule:** FORMS: destructive and lifecycle actions need the app-owned accessible dialog (ConfirmDialog)
- **Evidence:**

```
onClick={() => { clear(); toast('Cart cleared.'); }}
```
- **Detail:** A single click wipes every vendor group and every per-item quantity the user assembled across catalogue pages (the cart is the localStorage-backed CartContext, so there is no undo and no server copy). The toast is after-the-fact. Every comparable destructive action in this area goes through ConfirmDialog/ConfirmWithReasonDialog (VendorOrderDetail.jsx:765, 792).
- **Fix:** Route it through ConfirmDialog (tone="danger", title "Clear the whole cart?", body naming the item and vendor counts) and only call clear() on confirm.

### [P2] Unknown order allowance is printed as "Can order: 0 pcs"

- **Where:** `web/src/components/vendor/VendorCartDrawer.jsx:339`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO: `|| 0` on a per-branch/per-product metric before display is a bug
- **Evidence:**

```
<strong>Can order: {Number(allowance.maxQuantity || 0).toLocaleString('en-IN')} pcs</strong>
```
- **Detail:** maxQuantity may be absent/non-numeric (capacityAllowed at line 57-61 explicitly treats a non-finite maxQuantity as "not allowed", i.e. unknown), and this line then asserts a hard allowance of 0 pcs. The immediately following lines get it right — 'Not set' for a null norm and 'No data' for null actual/open (line 340) — so the inconsistency is local to the headline number the user actually acts on.
- **Fix:** Render Number.isFinite(Number(allowance.maxQuantity)) ? `${…} pcs` : 'Awaiting allowance check' so an unknown allowance never reads as zero.

### [P2] Send-to-vendor form shows no persistent error when the submit fails

- **Where:** `web/src/pages/orders/components/AdvanceOrderSendForm.jsx:369`
- **Category:** missing-state
- **Rule:** FORMS: API error => toast AND a persistent in-form recovery message
- **Evidence:**

```
await onSubmit(normalizeAdvanceOrderSendPayload(values, files));
```
- **Detail:** The submit path has no catch and no error-region prop; the failure is handled one level up by a toast only (AdvanceOrderDrawer.jsx:260). After the toast auto-dismisses, a user who filled a long diamond brief and attached photos has no on-screen record that the send failed or why — the form looks identical to a pristine one. The form already has the right pattern for option-loading failures (line 486-488, .aosf__option-state with role="alert").
- **Fix:** Add a submitError prop (or local state set from a catch around onSubmit) and render it as a persistent role="alert" block above .aosf__actions.

### [P2] Reassign-vendor dropdown silently shows no options when the vendor list fails

- **Where:** `web/src/pages/orders/AdvanceOrderDrawer.jsx:498`
- **Category:** missing-state
- **Rule:** STATE PATTERNS: every data-fetching region handles loading/empty/error; a failed request must show a message + Retry
- **Evidence:**

```
options={(vendorsQ.data || [])
```
- **Detail:** vendorsQ (lines 163-167) has no error surface anywhere in the file. If it fails, the "Change vendor" form renders an empty searchable dropdown with placeholder "Select a different vendor", the confirm button stays disabled (localSubmitDisabled, line 401) and the user is stuck with no explanation and no retry. The sibling query specOptionsQ is handled properly — its error is passed down and rendered (line 585, AdvanceOrderSendForm.jsx:426-430).
- **Fix:** Surface vendorsQ.error next to the dropdown with a Retry (onClick={() => vendorsQ.refetch()}), matching the optionsError treatment.

### [P2] Source-order Quantity and Gold Rate are rendered as bare numbers

- **Where:** `web/src/pages/orders/AdvanceOrderDrawer.jsx:98`
- **Category:** missing-unit
- **Rule:** NUMBERS & UNITS: weight/qty must always carry its unit (pcs for pieces); currency via Indian formatting with its symbol
- **Evidence:**

```
{ label: 'Quantity', value: hasValue(order.qty) ? fullN(order.qty, 3) : null },
```
- **Detail:** Quantity prints e.g. "2" with no pcs, and the next-but-one row prints the gold rate as a bare number with no ₹ (line 102: { label: 'Gold Rate', value: hasValue(order.goldrate) ? fullN(order.goldrate, 3) : null }). Every neighbouring row in the same grid carries its unit — Total Order Weight via formatWeight (line 94, ' g'), Diamond Carat via 'ct' (line 138) — so these two read as unlabelled magnitudes in a vendor brief where grams, carats, pieces and rupees all appear together. fullRs() already exists in utils/numberFormat.js:38.
- **Fix:** Use `${fullN(order.qty)} pcs` and fullRs(order.goldrate) (or `₹${fullN(order.goldrate, 2)}`).

### [P2] Failed photo fetches are reported as "No order photo is available"

- **Where:** `web/src/pages/orders/AdvanceOrderDrawer.jsx:662`
- **Category:** missing-state
- **Rule:** Never fabricate: if a source is unavailable show "Awaiting data"/an error, not an empty state
- **Evidence:**

```
{galleryPhotos.length ? (<div className="aox-photo-grid">
```
- **Detail:** The photo loader swallows every failure (line 309: `} catch { return null; }`) and filters the nulls out (316), so a blob endpoint outage turns into "0 photos" in the heading (660) and "No order photo is available." (678) even though detail.photo_count says otherwise (the count is available and used at line 583). The vendor brief then appears to have no reference image. Same swallow in AdvanceOrdersList.jsx:250 and VendorAdvanceOrders.jsx:168-170, where the thumb falls back to aria-label="No reference photo".
- **Fix:** Keep the failed ids and render a "Could not load N photos — Retry" row in the section (and a neutral "Photo unavailable" thumb in the lists) instead of an empty state.

### [P2] Orders toolbar controls are pinned to 36px/34px on phones, defeating the shared 44px rule

- **Where:** `web/src/styles/vendors-pages.css:302`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE: touch targets >= 44px (--touch-target-min / --control-height-md) below 768px
- **Evidence:**

```
.vnx .entity-toolbar .app-button, .vnx .entity-filter__trigger { height: 36px; min-height: 36px; padding: 0 13px; }
```
- **Detail:** --touch-target-min is 2.75rem = 44px (theme.css:182) and shared.css:174-177 raises .app-button--sm to it below 767px, but this rule (specificity 0,3,0, and loaded after shared.css because the page imports vendors-pages.css last) hard-sets height AND min-height to 36px at every width. It applies to the Search field, both From/To AppDatePickers and the Filters trigger of VendorOrdersList's EntityToolbar. Line 321 compounds it: .vnx .entity-toolbar .app-input { min-height: 34px; }. The same file also hardcodes 13px padding and px radii here.
- **Fix:** Scope the 36px rhythm to a min-width: 768px media query (or use min-height: var(--control-height-sm) there) and let the shared mobile rule restore var(--touch-target) below 768px.

### [P2] Orders table stays a truncated column grid on mobile instead of MobileDataCard

- **Where:** `web/src/styles/vendors-pages.css:2452`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE: below 768px tables become MobileDataCard; SHARED COMPONENTS: AppDataTable/MobileDataCard are canonical
- **Evidence:**

```
.vnx-table--orders .vnx-tr { grid-template-columns: 44px minmax(110px, 1.6fr) 44px 92px; }
```
- **Detail:** The list is a hand-built role="table" div grid (VendorOrdersList.jsx:483-559) that survives on mobile by deleting columns: .hide-md removes Showroom and Placed by at <=1100px (line 2377) and .hide-sm removes When at <=760px (2450), leaving photo | order | items | status. On a phone a manager cannot see which showroom raised an order, who raised it, or when — the exact data the page header promises. The sibling advance-order pages use AppDataTable with a mobileCard (VendorAdvanceOrders.jsx:447, AdvanceOrdersList.jsx:741) and lose nothing.
- **Fix:** Move the list to AppDataTable with a mobileCard() that carries order/showroom/placed-by/when/status, or render MobileDataCard below 768px instead of hiding columns.

### [P2] Dashboard filters are a wrapped stack of dropdowns on mobile with no filter drawer

- **Where:** `web/src/pages/vendors/VendorOrdersDashboard.jsx:246`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE: on mobile filters go in a DRAWER (AppFilterBar mobile drawer), not a vertical stack of dropdowns
- **Evidence:**

```
<div className="vnx-toolbar" role="group" aria-label="Analytics filters">
```
- **Detail:** .vnx-toolbar is flex-wrap (vendors-pages.css:102-111) with no mobile treatment, so below 768px the vendor dropdown, the rolling-window dropdown, From, the arrow, To, Clear, two CSV buttons and Refresh wrap into a tall stack that pushes the KPI tiles off screen. The two dropdowns also carry inline pixel widths that are not tokens — style={{ minWidth: 190 }} (line 249) and style={{ minWidth: 150 }} (line 260). AdvanceOrdersList.jsx:612-618 shows the compliant approach (AppFilterBar with mobileTitle + keyboardShortcut).
- **Fix:** Wrap the vendor/window/date controls in AppFilterBar (activeFilters + onReset + mobileTitle) and replace the inline minWidth values with a class using --control-* tokens.

### [P2] Advance-orders filter bar uses a fixed five-column grid

- **Where:** `web/src/styles/advance-orders.css:138`
- **Category:** fixed-grid
- **Rule:** LAYOUT: grids must use repeat(auto-fit, minmax(...)) or ResponsiveGrid — never a hardcoded column count
- **Evidence:**

```
grid-template-columns: minmax(0, 1.4fr) repeat(4, minmax(0, 1fr));
```
- **Detail:** Five controls are forced onto one row for every width above 1024px (the desktop grid is hidden only below 63.9375rem, line 763). At 1024-1280px each 1fr track is roughly 150px minus gaps while holding a searchable Showroom dropdown, an Order Month dropdown whose labels read "Sep 2026 · 1,240", a three-button Source Status segmented control and a Sort By dropdown with labels like "Delivery date (soonest)" — all of which then truncate. minmax(0,1fr) guarantees they shrink rather than wrap.
- **Fix:** Use repeat(auto-fit, minmax(14rem, 1fr)) for .app-filter-bar__fields so controls wrap to a second row instead of compressing.

### [P2] Category summary hides the carat column on small screens for diamond categories

- **Where:** `web/src/styles/vendors-pages.css:2266`
- **Category:** mobile-layout
- **Rule:** NUMBERS & UNITS: weight/qty must carry the CORRECT measure for context (ct for diamond carat); mobile may reflow but must not drop the primary metric
- **Evidence:**

```
.vnx .order-summary__row > span:nth-child(4) { display: none; }
```
- **Detail:** The rule's own comment says "Gross weight is the least-consulted column", but the 4th cell is only gross weight for gold/PJWS — for a diamond category it holds the DIAMOND CARAT, both in the header (VendorOrderDetail.jsx:507: cat.measure === 'carat' ? 'Carat' : 'Gross wt') and in the body (515-518). Below 560px a diamond order's per-product carat — the measure diamonds are bought by — disappears entirely, leaving only pcs and net weight.
- **Fix:** Tag the row with a measure class (e.g. .is-carat) from cat.measure and only hide the 4th column when it is gross weight; for carat rows drop net weight instead.

### [P2] Clickable order rows override the button role, and a generic wrapper sits between row and cells

- **Where:** `web/src/pages/vendors/VendorOrdersList.jsx:501`
- **Category:** a11y
- **Rule:** A11Y: proper roles/ARIA; an interactive control must expose its interactive role, and role="cell" must be owned by its role="row"
- **Evidence:**

```
<AppButton variant="ghost" contentLayout="grid" type="button" key={row.id} className="vnx-tr vnx-tr--click" role="row"
```
- **Detail:** role="row" replaces the native button role, so assistive tech announces a table row and never tells the user it is activatable (activating it opens the peek drawer). In addition AppButton wraps children in <span class="app-button__label"> (AppButton.jsx:39) — with contentLayout="grid" it is only display: contents for layout, but in the accessibility tree it remains a generic element between the role="row" and its role="cell" children, which breaks the required owned-element relationship for the whole table (the header row at 489-499 is a real div row, so the two are also structurally inconsistent).
- **Fix:** Either keep the native button role and mark the container role="list"/role="grid" appropriately, or render real rows and put a single AppButton in the first cell; if role="row" is kept, drop the label wrapper (AppButton needs a prop to render children directly).

### [P3] Icon-only order controls are below the 44px touch minimum

- **Where:** `web/src/styles/vendors-pages.css:2085`
- **Category:** mobile-layout
- **Rule:** LAYOUT & RESPONSIVE: touch targets >= 44px (--touch-target-min / --control-height-md)
- **Evidence:**

```
width: 22px;
```
- **Detail:** .vnx .order-item-card__pdf (2083-2088) sets width/height 22px on an AppButton; the paired height loses to .app-button's min-height: var(--app-control-md) so the control actually renders 22px wide by 44px tall — the intended square never appears and the hit area stays 22px wide at tablet widths (min-width: var(--touch-target) only applies below 767px, shared.css:175). .vnx-iconbtn (176-186: width/height 36px) has the same problem for the dashboard's Refresh and Clear-range buttons. The neighbouring selection controls were fixed properly at line 2158.
- **Fix:** Give both selectors min-width/min-height: var(--touch-target) (or --control-height-md) and drop the fixed width/height.

### [P3] Hardcoded px, radii and a hex colour throughout the order-area styles and inline styles

- **Where:** `web/src/styles/vendors-pages.css:174`
- **Category:** hardcoded-token
- **Rule:** TOKENS & TYPE: no hardcoded px/hex/radius/font-size in page CSS or inline style={{...}}
- **Evidence:**

```
.vnx-toolbar__arrow { color: #9aa3b5; font-size: var(--fs-sm); }
```
- **Detail:** CSS: raw hex #9aa3b5 (174, the arrow between the dashboard date pickers); .order-detail-header gap/padding 10px 14px and border-radius 14px (1964-1968); .order-detail-body clamp(240px, 26vw, 320px) and clamp(12px, 1.6vw, 18px) (2004-2006); .order-item-card__body gap 5px / padding 10px 12px 12px (2048); .order-summary__cat border-radius 11px, padding 10px 11px (2199-2200); .order-summary__row gap 6px, padding 3px 0, 44px/66px tracks (2230-2234); .order-side-card padding 13px 15px (2274). Inline: VendorOrderDetail.jsx 342 (marginTop: 10), 479 and 529 (gap: 10), 556 (marginTop: 12), 724 (marginTop: 6), 806 (marginBottom: 8); VendorOrdersList.jsx 462 (marginTop: 10); VendorCartDrawer.jsx 205 (fontSize: 12), 212 (fontSize: 11 plus border: 'none' overriding the shared AppButton), 238-241 (padding '40px 20px', fontSize 13 — a page-local empty state where EntityEmptyState is the shared one), 289/293 (fontSize 14/11), 335 (fontSize 9, below any legible minimum).
- **Fix:** Replace with --space-*, --radius-*, --fs-* and --color-* tokens; move the repeated inline flex/gap objects into the existing .order-* classes and swap the cart's empty state for EntityEmptyState.

### [P3] Weight/percentage precision and unit gaps in the advance-order brief

- **Where:** `web/src/pages/orders/components/AdvanceOrderSendForm.jsx:381`
- **Category:** missing-unit
- **Rule:** NUMBERS & UNITS: weight/qty must always carry its unit; percentages one decimal
- **Evidence:**

```
<WeightInput id={fieldId('grossWeightMin')} label="Gross Weight Minimum"
```
- **Detail:** The four weight inputs (381-418) and the two carat inputs (586-603) label the field but never state the unit — only placeholder "0.000" (WeightInput, line 120) — while every read-only view of the same values shows g/ct (AdvanceOrderDrawer.jsx:77-79). A user typing a PJWS gross range cannot tell grams from carats. Separately, making percentage is rendered to three decimals in three places against the one-decimal rule: AdvanceOrdersList.jsx:102 and :466 (`${fullN(row.making_per, 3)}%`) and AdvanceOrderDrawer.jsx:97.
- **Fix:** Pass a unit suffix/hint ('g' / 'ct') to WeightInput and render making percentage with fullN(value, 1).

**Already satisfied in this area (19):**

- (4) Single-item removal: VendorOrderDetail.jsx:568-571 per-card Remove AppButton with aria-label `Remove item N: <name>`; multi-select removal: checkbox per card at :562-565 plus BulkActionBar 'Remove selected' at :634-642 — both route through the same openRemoval()/confirmRemoval() path.
- (5) Removing all items cancels the order but retains history: VendorOrderDetail.jsx:181-183 reads the committed server state (`response.data?.status === 'cancelled_by_manager'`) and toasts 'All items removed. Order cancelled; history retained.'; the confirm copy states it up front at :775-777 and :785; the emptied order explains itself at :553 ('This order is cancelled. Item removal details are retained in the timeline.').
- (6) Server capability gates the UI: VendorOrderDetail.jsx:136 requires `order?.can_remove_items === true`, which the server computes at backend/src/services/vendorOrder.service.js:1315 from canRemoveOrderItems (role + order_type + ITEM_REMOVAL_STATUSES = draft_cart/pending_approval/sent_to_vendor, i.e. never after vendor confirmation). ConfirmWithReasonDialog is additionally hard-gated by confirmDisabled={!canRemoveItems} at :783.
- (6) Race conditions: single-flight ref at VendorOrderDetail.jsx:120 checked at :154 and released at :191; capability re-checked mid-flight at :156-159 with a recovery message; late responses discarded via currentSelectionKey comparison at :174 and :186; downloads refuse while a removal is in flight at :273-274; committed server state published with cancelQueries + setQueryData at :169-170.
- (7) Delete failure: VendorOrderDetail.jsx:185-189 keeps the dialog open, preserves selection and reason, and shows a persistent role=alert message (:779). 409 conflict: :188 refetches on 403/404/409 and utils/errorText.js:55 maps 409 to 'That change conflicts with an existing record. Refresh and try again.' 503 retry: utils/errorText.js:61 maps 503 to 'The service is temporarily unavailable. Please try again in a moment.' with the dialog left open so the same reason can be resubmitted.
- Selection persists across the canonical 15-item pages: items are paged client-side by useClientPager (VendorOrderDetail.jsx:135) at PAGINATION_PAGE_SIZE = 15 (useClientPager.js:28, constants/pagination.js:7) while selection lives in a page-independent Set (:116, :143-147); 'Select this page' at :539-542 unions itemPager.pageRows, 'Select all N items' at :543-546 unions order.items.
- Route/user-role change resets selection: selectionKey = `${user?.role}:${id}` (VendorOrderDetail.jsx:113) with the reset effect at :224-228 (clears selection, closes the removal dialog, clears the error) and every read guarded by `itemSelection.key === selectionKey` (:137) / `removeModal?.key === selectionKey` (:140).
- Canonical pagination everywhere in this area: AppPagination is used with page/pageCount/totalRecords/onChange and prints exactly 'Total pages: N | Records: N' plus first/prev/'Page N'/next/last (AppPagination.jsx:71-135) — VendorOrdersList.jsx:445-453 (attached as the SectionCard footer), VendorOrderDetail.jsx:627-633, OrderPeekDrawer.jsx:520-526, VendorOrdersDashboard.jsx:417-424, and via AppDataTable's pagination prop in AdvanceOrdersList.jsx:742-749 and VendorAdvanceOrders.jsx:448-455. No numbered/ellipsis pager and no page-size selector anywhere; server lists all request perPage: PAGINATION_PAGE_SIZE.
- No native dialogs: grep for window.confirm/window.alert/window.prompt across all ten assigned files returns nothing; every destructive or lifecycle action uses ConfirmDialog or ConfirmWithReasonDialog (VendorOrderDetail.jsx:765/792/834, OrderPeekDrawer.jsx:564/606, AdvanceOrderDrawer.jsx:744).
- Esc, focus trap and focus restoration: every drawer/dialog in this area goes through useModalFocus (FormDrawer.jsx:29, ConfirmDialog.jsx:19, ConfirmWithReasonDialog.jsx:55) which handles Escape (useModalFocus.js:74-76), Tab cycling (:77-89), background inerting (:16-31) and restores focus to the captured trigger on close (:106-110). VendorOrderDetail.jsx:782 additionally supplies fallbackFocusRef={itemsHeadingRef} for the case where the removed row that had focus no longer exists.
- Unsaved-changes discard confirmation: AdvanceOrderDrawer.jsx:206 computes dirty from the send form and the action forms, :217-224 intercepts close, and :744-758 asks 'Discard changes?' before losing them; AdvanceOrderSendForm reports its own dirty state upward at :204-208.
- Validation under the field + focus moves to the first invalid field: AdvanceOrderSendForm.jsx:353-362 sets per-field errors (passed to AppInput/AppDropdown `error` props) and focusFirstError (:341-349) focuses and scrolls the first invalid control in declared FIELD_ORDER.
- Duplicate submit blocked: AppButton sets disabled = disabled || loading (AppButton.jsx:24, 88), and every mutation passes loading={busy} — AdvanceOrderDrawer.jsx:462-467, AdvanceOrderSendForm.jsx:695-700, VendorOrderDetail via ConfirmDialog busy (:794) and ConfirmWithReasonDialog busy (:787). OrderStockReconciliation.jsx:69 adds an explicit inFlight ref guard.
- Loading/empty/error/retry in one container for the advance-order tables: AppDataTable receives loading, refreshing, error, onRetry, emptyTitle/emptyMessage (and emptyAction) — AdvanceOrdersList.jsx:729-740 and VendorAdvanceOrders.jsx:438-447; the error branch renders blame-free copy plus a Try again button (AppDataTable.jsx:189-201).
- Background refresh keeps data and shows a hint instead of a skeleton: AdvanceOrdersList.jsx:721 and VendorAdvanceOrders.jsx:430 render a 'Refreshing' status only when data already exists; placeholderData: (previous) => previous on the list/summary queries (AdvanceOrdersList.jsx:394-399) and on VendorOrdersList.jsx:174 prevents null-flashing; VendorAdvanceOrders.jsx:390-392 and :427-429 surface backgroundError as 'may be outdated' / 'Could not refresh orders' without replacing the loaded region.
- Missing-is-not-zero done correctly in several places worth copying: VendorAdvanceOrders.jsx:379 renders '—' until counts load; VendorCartDrawer.jsx:19-20 budgetMetric returns 'No data'; VendorOrderDetail.jsx:66-91 finiteMetric/formatMetric/summaryAmount return '—' rather than 0.00 and carry g/ct units with carat at three decimals; utils/numberFormat.js:57-63 formatPct never prints a misleading 0.0%.
- Mobile filter drawer and scoped table scroll on the advance-order pages: AppFilterBar with mobileTitle/keyboardShortcut at AdvanceOrdersList.jsx:612-620, with the desktop grid hidden and the drawer shown below 63.9375rem (advance-orders.css:763-781); the 20-column table scrolls inside its own container (.app-data-table__desktop { overflow-x: auto }, shared.css:821-825, with min-width via --table-min-wide at advance-orders.css:256-259) and is replaced by MobileDataCard below 47.9375rem (shared.css:5004-5012), so there is no body-level horizontal scroll.
- Abbreviated numbers carry the full value in a tooltip: VendorOrdersList.jsx:399-400 and VendorOrdersDashboard.jsx:334-335 pass value={compactN(v)} with title={fullN(v)} into KpiCard, which applies the title to the headline (KpiCard.jsx:58).
- Branch filter on the vendor orders list correctly comes from the server roster, not from order data: VendorOrdersList.jsx:127-138 uses orgApi.branchesLookup() (the comment at :122-126 states the rule explicitly), so a showroom that has never ordered still appears and shows the empty state; VendorCartDrawer.jsx:79-89 and OrderStockReconciliation.jsx:58-59 do the same.

**Notes:** Scope note: the order-area styles live in web/src/styles/vendors-pages.css (not in my assigned advance-orders.css, which is clean and fully tokenised apart from the fixed 5-column filter grid). I audited only the order-specific selectors there (.vnx-table--orders*, .order-detail-*, .order-item-*, .order-summary__*, .order-items-*, .vnx-toolbar*, .vnx-iconbtn, .entity-toolbar overrides); the shared .vnx-tr base (line 673: gap 10px, padding 8px 10px, border-radius 10px) and the .drawer .pill-* hex block at the end of that file (lines 2509-2515: #4f46e5, #7c3aed, #4338ca, #1d4ed8, #047857, #7a8398, #be123c) are also raw values but are shared with the vendor catalogue/product pages, so whoever owns that file should fold them in.

Cross-area observations I did not file as findings in my area: (1) utils/numberFormat.js:24 builds negative numbers with an ASCII hyphen (`const sign = num < 0 ? '-' : ''`) rather than U+2212, so any compactN/compactRs negative breaks the minus-sign rule app-wide (compactRsLoss at :49 is correct). (2) Backend gap behind requirement 3: backend/src/services/vendorOrder.service.js:139-144 restricts item removal to APPROVAL_ROLES, so widening the UI alone will not let a showroom manager remove items — both sides need the change. (3) advance orders expose no server capability flags (no can_* fields in advanceOrdersDetail.service.js / advanceOrders.controller.js), so the client role lists in AdvanceOrderDrawer.jsx:361-370 are the only gate available; that is consistent with the rule's "where they exist" wording, not a violation. (4) VendorOrderDetail's selectionKey uses user.role, so switching between two different users with the same role would keep a selection; the owner requirement only asks for a role change, so I left it out. (5) VendorOrdersList.jsx:146 claims "refetchOnWindowFocus (global default)" but api/queryClient.js:25 sets it to false — a stale comment, no behavioural defect. (6) Icon sizes are passed as raw numbers (size={13}) nearly everywhere including inside shared components (ConfirmDialog.jsx:40), while VendorOrderDetail.jsx:412/425/436 uses size="var(--icon-sm)"; the mixed convention inside one file is untidy but reporting the numeric form as a token violation would indict the whole codebase, so I left it as a note. (7) I verified vendor order item quantity is NOT NULL DEFAULT 1 with a CHECK > 0 (backend/db/vendors-schema.sql:384-394), so the itemQuantity(...)=>1 fallbacks in VendorOrderDetail.jsx:61-64 and OrderPeekDrawer.jsx:75-78 cannot fabricate a quantity in practice — deliberately not filed. (8) FormDrawer width props that are raw numbers (OrderPeekDrawer.jsx:341 width={540}, VendorCartDrawer.jsx:200 width={560}) are both non-token and dead: responsive-system.css:694 sets .drawer { width: min(var(--drawer-w-responsive), 100vw) !important }, so they never take effect and there is no mobile overflow from them — worth deleting during cleanup but not a live defect.


## Shared components, overlays and the token layer (web/src/components/shared/*, web/src/components/ui/*, web/src/hooks/useModalFocus.js, web/src/styles/theme.css, web/src/styles/responsive-system.css, web/src/utils/{numberFormat,csv,errorText}.js)

42 findings.

### [P0] App-wide number formatters coerce missing metrics to 0

- **Where:** `web/src/utils/numberFormat.js:21`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — any `?? 0` or `|| 0` applied to a per-branch/per-source METRIC before display is a BUG; absent data must render "No data"/"Not set"/"Awaiting data"; never fabricate a metric
- **Evidence:**

```
export const compactN = (value, precision = 2) => {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return '0';
```
- **Detail:** `Number(value || 0)` appears in every display formatter: compactN (:21), fullN (:36), compactRsLoss (:47), formatPct (:58). null/undefined/''/NaN all become 0, and the `Number.isFinite` guard at :22 fires AFTER the coercion so it can never catch null — it returns the string '0' anyway. Because compactRs/fullRs/compactN are the only currency helpers in the app, every caller that hands them an absent per-branch or per-source value renders a fabricated "₹0" that is visually identical to a real zero. This is the single widest breach of the branch-roster rule in the foundation: a showroom missing from a stock/sales payload renders ₹0 rather than a coverage:false row.
- **Fix:** Add one guard at the top of each exported formatter: `if (value === null || value === undefined || value === '' || Number.isNaN(Number(value))) return NO_DATA;` with `export const NO_DATA = 'No data'` (or '—' plus a documented aria/tooltip), and only then `const num = Number(value)`. Keep `|| 0` nowhere in this file.

### [P0] AsyncContentRegion shows the skeleton forever when a request fails

- **Where:** `web/src/components/ui/AsyncContentRegion.jsx:43`
- **Category:** missing-state
- **Rule:** Every data-fetching region handles loading / empty / error / loaded IN THE SAME CONTAINER. Failed request must show a message + Retry — never an infinite spinner.
- **Evidence:**

```
const shell = !ready;
```
- **Detail:** AsyncContentRegion accepts only `busy`, `ready`, `minHeight`, `skeleton`, `children` — there is no `error`/`onRetry` prop and no error branch. When a fetch rejects, `busy` returns to false and `ready` never becomes true, so `shell = !ready` stays true and the region renders its skeleton indefinitely with no message and no way to retry. This is the canonical non-table async wrapper named by the state rules, so the defect is inherited by every consumer (OrgDashboard, sales card grids, norms panels).
- **Fix:** Add `error` and `onRetry` props and an error branch rendered inside the same wrapper div, before the shell check: `if (error) return <div className={wrapClass} role="alert">…message + <AppButton onClick={onRetry}>Try again</AppButton></div>;` and make `shell = !ready && !error`.

### [P0] AsyncTableRegion renders an empty box with no message or retry on failure

- **Where:** `web/src/components/ui/AsyncTableRegion.jsx:25`
- **Category:** missing-state
- **Rule:** Every data-fetching region handles loading / empty / error / loaded IN THE SAME CONTAINER; failed request must show a message + Retry
- **Evidence:**

```
const showSkeleton = busy && !ready;
    const showTable = ready;
```
- **Detail:** There is no `error`/`onRetry` prop. After a failed fetch busy=false and ready=false, so both `showSkeleton` and `showTable` are false and the `.table-wrap` renders completely empty — no error text, no retry, no explanation. The paired wrapper AsyncContentRegion has the mirror-image bug (permanent skeleton). Both are the components the state rules name as the sanctioned wrappers.
- **Fix:** Add `error`/`onRetry` props and render an error state inside the same `.table-wrap` div (`role="alert"` + message + retry button) whenever `error && !ready`; keep the skeleton/table branches unchanged.

### [P1] Undefined --app-focus-width silently deletes the focus ring on six interactive card types

- **Where:** `web/src/components/shared/shared.css:7193`
- **Category:** a11y
- **Rule:** Visible focus ring; no silently-failing var() — every token referenced must be defined in theme.css/responsive-system.css
- **Evidence:**

```
outline: none;
…
.sales-page .sales-bar-chart__item:focus-visible {
    box-shadow: 0 0 0 var(--app-focus-width) var(--gold-glow);
}
```
- **Detail:** `--app-focus-width` is referenced at shared.css:7193, :7349 and :8643 (and styles/training-pages.css:44) but is defined nowhere in the codebase (only `--app-border-width` exists, shared.css:2). A var() with no fallback makes the whole declaration invalid at computed-value time, so the replacement box-shadow is dropped — and the same rules set `outline: none` (:7188, :7345, :8644). Net effect: `.sales-bar-chart__item`, `.sales-trend-card`, `.sales-breakdown-card.is-clickable`, `.sales-drill-card.is-clickable`, `.sales-showroom-card` and `.sales-rso-card.is-clickable` are keyboard-operable cards with no focus indicator at all.
- **Fix:** Either define `--app-focus-width: calc(var(--app-border-width) * 2)` next to `--app-border-width` in shared.css:2, or replace the three usages with `calc(var(--app-border-width) * 2)`. Do not leave `outline: none` without a rendering replacement.

### [P1] AppSearchBar stylesheet is entirely off-token, with a 22px clear button and an indigo focus ring

- **Where:** `web/src/components/shared/search-bar.css:22`
- **Category:** hardcoded-token
- **Rule:** No hardcoded px/rem/hex/shadow/radius in CSS — must use tokens from theme.css/responsive-system.css; all interactive controls >= 44px touch target; one focus treatment for every control
- **Evidence:**

```
.app-searchbar input {
    width: 100%;
    height: 36px;
    padding: 0 30px 0 33px;
    border: 1px solid rgba(18, 28, 60, 0.12);
    border-radius: 10px;
    background: #fbfcfe;
…
    color: #101426;
    outline: none;
```
- **Detail:** THE app search control (owner-mandated single component) has 12 hardcoded px values and 8 hardcoded colours in 65 lines: `left: 11px` (:14), `#8a93a8` (:16), `height: 36px` (:22), `border-radius: 10px` (:25), `#fbfcfe` (:26), `#101426` (:31), `#9aa3b5` (:36), and the focus state `border-color: #6366f1; box-shadow: 0 0 0 3px rgba(99,102,241,0.13)` (:40-44) — indigo, while every other control focuses with `--color-focus` (= `--color-primary`, slate #304d60, theme.css:335). The 36px height only looks right because styles/shell.css:531-534 patches it with `height: var(--control-height-md) !important` from a different file; the clear button is never patched and stays `width: 22px; height: 22px` (:54-55), a 22×22 tap target (fixed only for `.crx .celeb-list-filters` in crm-pages.css:558). Outside the shell (auth pages) the input is 36px tall.
- **Fix:** Rewrite search-bar.css against tokens: `height: var(--control-height-md)`, `border-radius: var(--radius-md)`, `border: var(--app-border-width) solid var(--color-border-control, var(--color-border))`, `background: var(--color-surface)`, `color: var(--color-text)`, focus `border-color: var(--color-focus)` + `box-shadow: 0 0 0 var(--space-1) var(--color-focus-ring)`, clear button `width/height: var(--touch-target)`. Then delete the `!important` patch in shell.css:531-534.

### [P1] Active-filter chips are display:none on desktop and tablet

- **Where:** `web/src/components/shared/shared.css:602`
- **Category:** requirement-gap
- **Rule:** Active filters: removable chips, one style (owner uniformity contract)
- **Evidence:**

```
.app-filter-bar__chips {
    display: none;
```
- **Detail:** `.app-filter-bar__chips` is `display: none` at base and only becomes `display: flex` inside `@media (max-width: 47.9375rem)` (shared.css:4982-4984). So the chips AppFilterBar renders from `activeFilters` (AppFilterBar.jsx:193-211) are invisible at 768px and above unless a page adds its own opt-in rule — only styles/dashboard.css:241 and styles/sales-dashboard.css:31 do. Every other consumer that passes `activeFilters` (Celebrations.jsx:715, CrmCalling.jsx:241, CustomerMis.jsx:383, SchemeCalling.jsx:847, FounderCustomerInsights.jsx:181, AdvanceOrdersList.jsx:614, WhatIsSold.jsx:878, BelowProductNormSection.jsx:297) shows no chips on desktop, so the user has no visible or removable record of active filters.
- **Fix:** Make `.app-filter-bar__chips` `display: flex` at base (it is already `:empty`-safe because AppFilterBar only renders the wrapper when `chips.length > 0`) and delete the mobile-only override plus the two page-level opt-ins.

### [P1] Two different removable active-filter chip styles ship side by side

- **Where:** `web/src/components/shared/shared.css:1470`
- **Category:** forked-control
- **Rule:** Active filters: removable chips, ONE style (owner uniformity contract)
- **Evidence:**

```
.entity-active-filters__chip {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-height: var(--control-height-sm);
    padding: var(--space-0) var(--space-3);
    background: var(--gold-soft);
```
- **Detail:** `.app-filter-chip` (shared.css:611-625, used by AppFilterBar) is 44px tall (`min-height: var(--touch-target)`), `--color-primary-soft` fill, `--color-primary-border` border, sentence-case label. `.entity-active-filters__chip` (shared.css:1470-1482, used by EntityActiveFilters) is 36px tall (`--control-height-sm`), `--gold-soft` fill, `--glass-border-hi` border, with an uppercase `__kind` prefix (shared.css:1456-1464) and a 36px remove button (shared.css:1499-1504). Pages using EntityList get one look, pages using AppFilterBar get another. `.entity-active-filters` also hardcodes `background: rgba(255, 255, 255, 0.68)` (shared.css:1451), which is not a token at all.
- **Fix:** Delete `.entity-active-filters__chip`/`__kind`/`__clear` rules and have EntityActiveFilters emit `className="app-filter-chip"` with the same markup as AppFilterBar's chip (label span + IconX), so there is one chip rule. Replace the `rgba(255,255,255,0.68)` container fill with `var(--glass-fill-strong)`.

### [P1] BulkActionBar forks AppButton with raw buttons for destructive bulk actions

- **Where:** `web/src/components/shared/BulkActionBar.jsx:93`
- **Category:** forked-control
- **Rule:** Raw <button> used as a real action control is a violation; a page-local fork of a shared control is a violation — extend shared components with a prop, never fork
- **Evidence:**

```
<button
                                        key={a.key}
                                        type="button"
                                        className={`bulk-action-bar__btn is-${variant}`}
```
- **Detail:** The bar re-implements AppButton's entire variant system (`is-primary`/`is-secondary`/`is-danger`, styles/globals.css:15000-15022) with raw `<button>` elements for the app's bulk approve / reject / delete actions. Its clear control (BulkActionBar.jsx:74-81) is a second raw button. Consequences visible in the fork's CSS: `min-height: 36px` (globals.css:14993) at every width — the `@media (max-width: 640px)` block (globals.css:15034-15056) only makes them full-width, never 44px tall, and 640px is not one of the app's breakpoints, so 641-767px keeps a horizontal row of 36px buttons; `font-size: 12px` and `border: 1px solid` (globals.css:14989, 14992) are hardcoded.
- **Fix:** Render `<AppButton variant={a.variant} size="md" loading={a.loading} disabled={a.disabled} icon={a.icon} onClick={() => a.onClick?.(ids)}>` for each action and `<AppButton variant="ghost" size="sm" icon={<IconX/>}>Clear</AppButton>` for the clear control, then delete `.bulk-action-bar__btn*` and `.bulk-action-bar__clear` from globals.css and change the media query to `max-width: 767px`.

### [P1] Bulk action buttons change width while saving

- **Where:** `web/src/components/shared/BulkActionBar.jsx:107`
- **Category:** forked-control
- **Rule:** Button width must not change while saving
- **Evidence:**

```
<span>{a.loading ? 'Working…' : a.label}</span>
```
- **Detail:** The label text is swapped for 'Working…' during the action, and `.bulk-action-bar__btn` (styles/globals.css:14979-14996) has no `min-width` — its width is purely padding + text, so an "Approve" button visibly shrinks/grows the moment the request starts, shifting every sibling button in the shelf. AppButton avoids this correctly by keeping the label and swapping only the icon for an equally-sized spinner (AppButton.jsx:39-42).
- **Fix:** Keep `a.label` rendered at all times and express the pending state with the shared spinner (`loading` on AppButton), or as a minimum add `min-width` to `.bulk-action-bar__btn` — but the real fix is the AppButton migration above.

### [P1] FormDrawer has no unsaved-changes discard confirmation and no way to add one

- **Where:** `web/src/components/ui/FormDrawer.jsx:35`
- **Category:** discard-confirm
- **Rule:** Unsaved-changes close => discard confirmation; shared FormDrawer owns form container behaviour
- **Evidence:**

```
<div className={`drawer-scrim ${open ? 'is-open' : ''}`} onClick={() => onCloseRef.current?.()} aria-hidden />
```
- **Detail:** All three dismissal paths call `onClose` unconditionally: the scrim click (:35), the header X (:51) and Escape via useModalFocus (:29 → useModalFocus.js:74-76). The component exposes no `isDirty`/`confirmDiscard`/`onRequestClose` prop, so no consumer can obtain a discard confirmation from the canonical form container. The consequence is visible downstream: pages/crm/components/CallEditor.jsx:229 hand-rolls `if (dirty && !window.confirm('Keep this unsaved call note as a draft and close?')) return;` — the forbidden native dialog — precisely because the shared drawer offers nothing.
- **Fix:** Add an `isDirty` prop (and optional `discardTitle`/`discardMessage`). Route all three dismissal paths through one `requestClose()` that, when `isDirty`, opens the app ConfirmDialog instead of calling `onClose`. Then replace the `window.confirm` in CallEditor.jsx:229 with the prop.

### [P1] compactN emits a hyphen for negatives and puts the sign after the rupee symbol

- **Where:** `web/src/utils/numberFormat.js:24`
- **Category:** copy
- **Rule:** Negative numbers use the minus sign U+2212, not hyphen; Indian currency formatting must be consistent
- **Evidence:**

```
const sign = num < 0 ? '-' : '';
```
- **Detail:** Two defects in one line. (1) U+002D hyphen instead of U+2212 — the same file proves the intended convention at :49 (`return `−${compactRs(Math.abs(num), precision)}`;`) and :61 (`'>−0.1%'`), both of which use U+2212. (2) Because `compactRs` (:32-33) prefixes `₹` to compactN's already-signed output, a negative renders as "₹-2.5 L" with the sign between the symbol and the digits, instead of "−₹2.5 L" as compactRsLoss produces. `formatPct` has the same hyphen bug at :62 (`${num.toFixed(precision)}%` → "-3.2%"), and KpiCard's delta tooltip inherits it (KpiCard.jsx:29, `${n.toFixed(1)}%`).
- **Fix:** In compactN use `const sign = num < 0 ? '−' : ''`; in compactRs move the sign outside the symbol (`num < 0 ? `−₹${compactN(Math.abs(num))}` : `₹${compactN(num)}``); in formatPct and KpiCard.jsx:29 replace `toFixed()` output's leading '-' with U+2212.

### [P1] formatPct renders a real 0% as "—", making it indistinguishable from missing data

- **Where:** `web/src/utils/numberFormat.js:59`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — a real zero and an absent value must be visually distinguishable; never fabricate or erase a metric
- **Evidence:**

```
if (!Number.isFinite(num) || num === 0) return '—';
```
- **Detail:** A showroom with a genuine 0% conversion rate, 0% growth or 0% fill rate renders the same em dash as a showroom whose data never arrived (and, via the `Number(value || 0)` at :58, as a null). The rule is violated in both directions by the same function: absent becomes 0, then 0 becomes "—". Every percentage on the CRM/sales dashboards goes through this helper.
- **Fix:** Return the no-data sentinel only for null/undefined/''/NaN and render a true zero as `'0.0%'`: `if (value == null || value === '' ) return NO_DATA; const num = Number(value); if (!Number.isFinite(num)) return NO_DATA; if (num === 0) return '0.0%';`

### [P1] AppDataTable prints the raw axios error message to users

- **Where:** `web/src/components/shared/AppDataTable.jsx:200`
- **Category:** copy
- **Rule:** Blame-free errors — no raw API errors or stack traces shown to users
- **Evidence:**

```
<p>{typeof error === 'string' ? error : 'Try again or contact support if this continues.'}</p>
```
- **Detail:** The string is rendered verbatim. Its source is `useApiQuery`, which hands back the untreated message: web/src/hooks/useApiQuery.js:35 `error: (r.error && r.data == null) ? (r.error.message || 'Request failed') : null`. So a 500 surfaces as "Request failed with status code 500" and an offline fetch as "Network Error" inside the table's error card. The project already has the sanitiser for exactly this (web/src/utils/errorText.js:73-105, `getApiErrorMessage`, whose comment at :65-71 says these axios strings "must never reach a user"), and BulkUploadDialog uses it correctly (BulkUploadDialog.jsx:86, :98).
- **Fix:** Fix at the source: in useApiQuery.js:35 and :37 (and useApiQueries :62-63) return `getApiErrorMessage(r.error)` instead of `r.error.message`. As a belt-and-braces measure wrap the display in AppDataTable.jsx:200 with `cleanUiText(error)`.

### [P1] A failed options fetch makes every dropdown claim there are no options

- **Where:** `web/src/components/ui/SearchableSelect.jsx:561`
- **Category:** missing-state
- **Rule:** BRANCH ROSTER — a branch present in the roster but absent from data must never be dropped; if a source is unavailable show "Awaiting data"/"No data"; never fabricate
- **Evidence:**

```
{!loading && filtered.length === 0 && (
                            <li className="ss-empty" role="presentation">
                                {canCreate ? 'No existing matches.' : emptyLabel}
                            </li>
                        )}
```
- **Detail:** SearchableSelect has a `loading` state (:560) but no options-error state — its `error` prop is field validation, rendered below the control (:653). A page whose branch-roster request fails passes `options={[]}`, and the dropdown asserts "No matches." — telling the operator that no showrooms exist rather than that the roster could not be loaded. Since AppDropdown delegates to this component (AppDropdown.jsx:37-50), every branch/category/RSO picker in the app has the same failure mode.
- **Fix:** Add an `optionsError` prop; when set, render the listbox placeholder as an alert row ("Could not load options — retry") with an optional `onRetryOptions` button instead of `emptyLabel`, and set `aria-invalid` on the trigger. Have AppDropdown forward it.

### [P1] Table row hover and row selection paint the identical background

- **Where:** `web/src/components/shared/shared.css:881`
- **Category:** requirement-gap
- **Rule:** Hover must not be colour-only — check row padding, separation, focus and next-row overlap; selection state must be distinguishable
- **Evidence:**

```
.app-data-table__table tbody tr:hover,
.app-data-table__table tbody tr.is-selected {
    background: var(--color-primary-soft);
}
```
- **Detail:** Hover and `.is-selected` resolve to the same fill, so a user cannot tell whether a row is merely under the pointer or actually ticked for a bulk action — and moving the pointer across a selected row gives no feedback at all. The same collision exists in the dropdown list: `.ss-opt.is-hl`, `.ss-opt:hover` and `.ss-opt.is-sel` all use `--color-primary-soft` (searchable-select.css:180-190), and `.ss-opt.is-sel.is-hl` forces `color: var(--color-text) !important`, so hovering a selected option makes it look unselected. Hover is also colour-only here — there is no border, weight or inset cue.
- **Fix:** Keep `--color-primary-soft` for `.is-selected` and give `:hover` a distinct non-colour-only cue: `background: var(--color-surface-inset)` plus `box-shadow: inset var(--space-1) 0 0 var(--color-border-strong)`. For `.is-selected` add `box-shadow: inset var(--space-1) 0 0 var(--color-primary)`. Apply the same split to `.ss-opt` hover vs `.is-sel`.

### [P1] Filter-popover search input has outline:none and no replacement focus indicator

- **Where:** `web/src/components/shared/shared.css:1309`
- **Category:** a11y
- **Rule:** Visible focus ring; proper keyboard affordances
- **Evidence:**

```
.entity-filter__search input {
…
    outline: none;
}
…
.entity-filter__search:focus-within {
    /* Subtle focus state — no halo / glow. … */
    border-color: var(--glass-border-hi, var(--glass-border));
}
```
- **Detail:** The global focus rule in responsive-system.css:225-229 is written as `:where(a, button, input, …):focus-visible`, and `:where()` contributes zero specificity — so that rule's specificity is (0,1,0) and `.entity-filter__search input` (0,1,1) wins, killing the outline. The only substitute is a 1px border-colour change on the parent wrapper (shared.css:1288-1292), which is not a focus ring. This is the filter search field inside every EntityFilterPopover — the first element focused when the popover opens (EntityList.jsx:113-114 sets `initialFocusRef: searchRef`), so a keyboard user opening filters sees no focus at all.
- **Fix:** Delete `outline: none` at shared.css:1309 and let the global ring apply, or give `.entity-filter__search:focus-within` the standard treatment: `outline: calc(var(--app-border-width) * 2) solid var(--color-focus); outline-offset: var(--space-1);`

### [P1] KpiCard ships a page-local hardcoded colour palette

- **Where:** `web/src/components/shared/kpi.css:123`
- **Category:** hardcoded-token
- **Rule:** No page-local colour constants or re-declared tokens; no hardcoded hex/shadow/radius/px — use theme.css tokens
- **Evidence:**

```
.kpi--violet  { --kpi-accent: #7c3aed; --kpi-accent-2: #a78bfa; --kpi-tint: rgba(124, 58, 237, 0.08); }
.kpi--emerald { --kpi-accent: #059669; --kpi-accent-2: #34d399; --kpi-tint: rgba(5, 150, 105, 0.08); }
```
- **Detail:** Eight accent triples of raw hex + rgba at kpi.css:123-130, plus the defaults at :8-10, the growth-pill colours `#047857`/`#be123c` at :118-120, two hardcoded box-shadows at :23-25 and :35-37, `box-shadow: 0 8px 16px -8px var(--kpi-accent)` at :75, and 43 hardcoded px/rem values (`gap: 0.55rem` :15, `min-height: 8.25rem` :16, `padding: 1.2rem 1.25rem 1.3rem` :17, `border-radius: 1rem` :18, `height: 4px` :43, `width: 2.3rem` :69-70, `background-size: 960px 100%` :147). None of it is in the token layer and none of it matches the Pearl/slate palette the shell actually renders (theme.css:284-365). The `--foundation` overrides at :166-286 correctly use tokens, which shows the vivid layer is legacy — but it still activates whenever `surface !== 'pearl'` (KpiCard.jsx:53-54).
- **Fix:** Delete `.kpi--violet|emerald|blue|amber|rose|teal|indigo|cyan` and the base `--kpi-accent*`/`--kpi-tint` declarations, drop the `accent` prop from KpiCard (or map it to `--color-info/success/warning/danger` semantics), and replace the remaining raw rem/px/shadows in kpi.css with `--space-*`, `--radius-*`, `--elevation-*`, `--icon-*`.

### [P2] AppFilterBar mounts every filter control twice and forks the shared modal-focus hook

- **Where:** `web/src/components/shared/AppFilterBar.jsx:167`
- **Category:** forked-control
- **Rule:** Extend shared components with a prop, never fork; mobile filters live in the AppFilterBar drawer
- **Evidence:**

```
<div className="app-filter-bar__fields">{children}</div>
…
                        <div className="app-filter-drawer__body">{children}</div>
```
- **Detail:** `children` is rendered in the desktop row (:167) and again in the drawer body (:223), and `actions` likewise (:173 and :190). On mobile the desktop copy is only visually hidden (`.app-filter-bar__desktop { display: none }`, shared.css:4973-4975), so both copies stay mounted: every AppDropdown/AppDatePicker in the bar runs as two independent instances with two sets of effects and state. The component itself has to disambiguate them at runtime by DOM probing — `const mobileTriggerVisible = triggerRef.current?.offsetParent !== null` (:88) and `selectedTargets.find((target) => target.offsetParent !== null)` (:92) — which is the workaround, not the fix. Separately, :51-71 and :119-162 hand-roll `inert` isolation, an Escape handler, a Tab trap, focus restore and `document.body.style.overflow = 'hidden'` — all of which already exist in useModalFocus (hooks/useModalFocus.js:16-31, 44-47, 72-91, 106-110), which the bar does not use; the duplicate body-overflow lock also contradicts the documented rule in responsive-system.css:198-202 about not making body a scroll container.
- **Fix:** Render `children` once into a single container and move it between the inline row and the drawer with CSS (or portal the same element), so only one instance exists; then delete the `offsetParent` probing. Replace the bespoke focus/inert/scroll-lock code with `useModalFocus({ open, surfaceRef: panelRef, onClose: close, fallbackFocusRef: triggerRef })`.

### [P2] Legacy DataTable has no error state and stacks mobile filters instead of using a drawer

- **Where:** `web/src/components/ui/DataTable.jsx:81`
- **Category:** mobile-layout
- **Rule:** Mobile (<768): filters in a DRAWER (AppFilterBar mobile drawer), not a vertical stack; every region handles loading/empty/error/loaded in the same container; no raw <button> as a real action control
- **Evidence:**

```
<button
                            type="button"
                            className={`dt-tools-toggle ${toolsOpen ? 'is-open' : ''}`}
                            onClick={() => setToolsOpen((v) => !v)}
                            aria-expanded={toolsOpen}
                        >
                            Filters & actions <IconChevD size={12} />
```
- **Detail:** This component is still in the render path — AppDataTable delegates to it whenever any legacy prop is present (AppDataTable.jsx:212-223) and it is the only consumer of ui/Pagination.jsx. Defects: the mobile filter mechanism is an inline expander that reveals `.dt-tools-mobile` as a vertical stack (:92-96), not the AppFilterBar drawer, and the toggle has `aria-expanded` but no `aria-controls`; there is no error/retry branch anywhere (only loading at :100-106/:148 and empty at :122/:149); the search control is a raw `<input type="text">` with only a placeholder for a name (:65-70) instead of AppSearchBar; and two hardcoded pixel values sit in inline styles — `<th style={{ width: 100, textAlign: 'right' }}>` (:117) and `style={… { minHeight: 240 }}` (:146).
- **Fix:** Migrate the remaining legacy callers to the modern AppDataTable contract and delete ui/DataTable.jsx + ui/Pagination.jsx. If it must live on: replace the toggle with AppFilterBar, swap the raw input for AppSearchBar, add `error`/`onRetry` rendered in the same `.dt-wrap`, and move `width: 100`/`minHeight: 240` into `.dt-actions-col`/`.dt-cards` classes using `--touch-target`/`--control-h`.

### [P2] AppDataTable's legacy passthrough silently drops emptyTitle, emptyMessage, refreshing and minRows

- **Where:** `web/src/components/shared/AppDataTable.jsx:212`
- **Category:** missing-state
- **Rule:** Use AppDataTable(loading, error, onRetry, emptyTitle, minRows) — the documented contract must actually take effect
- **Evidence:**

```
if (usesLegacyContract) {
        return (
            <DataTable
                {...legacyTableProps}
                {...legacyPaginationProps}
                columns={columns}
                rows={rows}
                loading={paginationLoading}
                actions={actions}
            />
        );
    }
```
- **Detail:** `usesLegacyContract` is true if the caller passes any one of title/subtitle/total/page/pages/perPage/onPage/onPerPage/onSearch/searchValue/rightSlot/emptyText (:136-139). In that branch `emptyTitle`, `emptyMessage`, `emptyAction`, `refreshing` and `minRows` are never forwarded, so the empty state falls back to ui/DataTable's `emptyText = 'No records.'` (DataTable.jsx:31) and the refreshing hint (`.is-refreshing`, shared.css:810-812) never renders. A page that correctly supplies `emptyTitle`/`emptyMessage` plus a legacy `title` gets neither, with no warning.
- **Fix:** Map the modern props onto the legacy component in `legacyTableProps` (`emptyText: emptyTitle`, or better render the shared `.app-data-table__empty` block as DataTable's `emptyText` node) and pass `refreshing`/`minRows` through; add a DEV `console.warn` naming the ignored props so the remaining legacy callers get found.

### [P2] Three conflicting values for the 60px topbar height, two of them wrong

- **Where:** `web/src/components/shared/shared.css:2447`
- **Category:** hardcoded-token
- **Rule:** No hardcoded px in CSS — use the tokens (--shell-header-height); geometry contracts must be single-sourced
- **Evidence:**

```
top: calc(var(--topbar-h, 56px) + var(--space-3, 16px));
```
- **Detail:** The real topbar height is `--shell-header-height: 3.75rem` (responsive-system.css:81) = 60px, applied at shell.css:26, :43-44, :266, and shared.css:1086 uses it correctly. But: (1) shared.css:2447 offsets a sticky element from an undefined `--topbar-h` with a 56px fallback, so it sticks 4px too high and its top edge slides under the topbar; (2) shared.css:6428-6429 hardcodes `top: 64px; z-index: 15;` with a comment claiming the topbar is "~64px tall" and "z-index 20", leaving a 4px gap for content to show through between the topbar and the sticky sales filter band; (3) responsive-system.css:858 and :864 hardcode `padding-top: 60px !important` / `height: 60px` instead of the token, with a comment recording that this exact number drifted before. `--layer-sticky` is 200, not 20, so the comment's z-index claim is stale too.
- **Fix:** Replace all four with `var(--shell-header-height)` (and `var(--layer-sticky)` / a value below it from the `--layer-*` scale for the z-index), and delete `--topbar-h`.

### [P2] Sidebar and rail widths hardcoded in px beside the tokens that define them

- **Where:** `web/src/styles/responsive-system.css:759`
- **Category:** hardcoded-token
- **Rule:** No hardcoded px in CSS — must use CSS vars from theme.css/responsive-system.css (a literal is only allowed inside a token definition)
- **Evidence:**

```
.shell.sb-shown .shell-topbar {
        left: 232px !important;
    }

    .shell.sb-hidden .shell-topbar {
        left: 76px !important;
    }

    .shell.sb-hidden .sb {
        width: 76px !important;
        flex-basis: 76px !important;
```
- **Detail:** `--shell-sidebar-width: 14.5rem` (=232px) and `--shell-rail-width: 4.75rem` (=76px) are defined 680 lines earlier in this same file (:79-80) and are used correctly in shell.css:884-885 — these four literals are the same numbers re-typed, so any change to the tokens desynchronises the topbar offset from the sidebar it is supposed to clear.
- **Fix:** `left: var(--shell-sidebar-width) !important;` / `left: var(--shell-rail-width) !important;` and `width/flex-basis: var(--shell-rail-width) !important;`

### [P2] Five silently-failing tokens delete a separator, two font sizes and a proportion bar

- **Where:** `web/src/components/shared/shared.css:8919`
- **Category:** hardcoded-token
- **Rule:** No token may be referenced that is not defined in theme.css/responsive-system.css — a silently-failing var() invalidates the whole declaration
- **Evidence:**

```
border-top: var(--app-border-width) solid var(--hairline);
```
- **Detail:** Verified by diffing every `var(--x)` reference against every `--x:` definition in web/src. Undefined with no fallback, so the declaration is dropped: `--hairline` at :8919 (the separator above `.sales-showroom-card__mix` never renders — an actual row-separation defect); `--fs-card-value` at :8218 (`.sales-trend-summary__value` falls back to inherited body size); `--fs-body-lg` at :8558 (`.sales-expansion-panel__head strong` likewise). Defined nowhere and never set inline, so they resolve to their fallback: `--sales-cat-pct` at :8880 (`flex: 0 0 var(--sales-cat-pct, 0)` — the month mini-mix bar is permanently zero-width); `--payment-method-color` (:9516, :9539-9540, :9552, :9565, :9601) and `--payment-section-accent` (:9387) always fall back to `--gold`/`--text-muted`; `--shadow-card-sm` (:1879, :10276) always falls back to a hardcoded `0 1px 2px rgba(20,19,17,0.04)`; `--space-2-5` (:6962) falls back to `--space-2`.
- **Fix:** Define `--hairline: var(--color-border)`, `--fs-card-value: var(--fs-2xl)`, `--fs-body-lg: var(--fs-md)`, `--shadow-card-sm: var(--elevation-1)` and `--space-2-5: 0.625rem` in theme.css; set `--sales-cat-pct` from the component that renders `.sales-month-mini-mix > div` (or delete the rule); delete the two unused `--payment-*` hooks or set them where the payment rows are rendered.

### [P2] --color-border-control exists only inside the shell and is used unguarded 20+ times

- **Where:** `web/src/styles/theme.css:317`
- **Category:** hardcoded-token
- **Rule:** Tokens must be defined in theme.css for every scope in which they are consumed; no silently-failing var()
- **Evidence:**

```
:root:has(.shell) {
…
    --color-border-control: #7c8d99;
```
- **Detail:** This is the only definition in the codebase — it is scoped to documents containing a `.shell` element, and it is not redefined in the `[data-theme="dark"]` block (theme.css:367-440). It is then consumed with no fallback in shared.css:280 (`.app-input--inline`), :2080, :2122-2123, :2149 (qty-stepper), components/ui/date-display-field.css:20 (every AppDatePicker) and components/ui/form-overlays.css:74 (every drawer field), plus 14 more times in org-pages.css/crm-pages.css. Outside the shell those `border` declarations are invalid and the control renders with no border at all. Three sites already guard it correctly — shared.css:233 and searchable-select.css:25, :45, :76 use `var(--color-border-control, var(--color-border))` — which makes the inconsistency the defect.
- **Fix:** Move `--color-border-control` into the base `:root` in theme.css (and add a dark-theme value), or add the `, var(--color-border)` fallback at every unguarded usage. Prefer the former so the token has one definition per theme.

### [P2] PhotoLightbox is styled entirely with hardcoded inline px, hex and shadows

- **Where:** `web/src/components/ui/PhotoLightbox.jsx:174`
- **Category:** hardcoded-token
- **Rule:** No hardcoded px/rem/hex/shadow/radius/font-size in JSX inline styles — must use CSS vars
- **Evidence:**

```
const navBtnStyle = (side) => ({
    position: 'absolute',
    top: '50%',
    transform: 'translateY(-50%)',
    [side]: 18,
    width: 44, height: 44, borderRadius: 999,
    border: 0, background: 'rgba(255,255,255,0.16)', color: '#fff',
```
- **Detail:** The component imports no stylesheet; all 11 style objects are inline literals: `background: 'rgba(10, 9, 8, 0.86)'` and `padding: 'clamp(12px, 4vw, 32px)'` (:70, :72); `top: 18, right: 18`, `background: 'rgba(255,255,255,0.16)'`, `color: '#fff'`, `backdropFilter: 'blur(8px)'` (:80-85); `gap: 12` (:118); `minHeight: 280, borderRadius: 12, border: '1px dashed rgba(255,255,255,0.25)', gap: 8, padding: 24, color: 'rgba(255,255,255,0.85)', fontSize: 16, fontSize: 12, maxWidth: 360, lineHeight: 1.5` (:124-136); `borderRadius: 12, boxShadow: '0 20px 50px rgba(0,0,0,0.45)', background: '#fff'` (:149-151); `fontSize: 13, color: 'rgba(255,255,255,0.86)'` (:157); and the nav-button factory above. Only `zIndex: 'var(--z-modal)'` (:69) uses the token layer.
- **Fix:** Add web/src/components/ui/photo-lightbox.css, move every declaration there against `--space-*`, `--radius-*`, `--elevation-*`, `--fs-*`, `--touch-target` and `--ink`-derived scrim colours, and reduce the JSX to class names.

### [P2] Non-Oswald monospace font family in seven shared-CSS rules

- **Where:** `web/src/components/shared/shared.css:5072`
- **Category:** hardcoded-token
- **Rule:** Oswald is the ONLY font family — any other font family is a violation
- **Evidence:**

```
.stock-age-summary-card .age-card-range {
    font-family: 'SF Mono', Menlo, Consolas, monospace;
    font-size: 10px;
```
- **Detail:** One rule names a monospace stack literally (:5072), and six more reach it through `--font-mono`, which theme.css:120 defines as `"SF Mono", Consolas, "Liberation Mono", ui-monospace, monospace`: shared.css:1351 (`.entity-filter-section__count`), :1777 (`.vp-card__tag`), :3515, :5608, :7547, :10223 (`.vd-activity-row__tag`). responsive-system.css:23 also republishes it as `--font-data`. These elements render in a completely different typeface from the rest of the app; tabular figures are already available without it via `font-variant-numeric: tabular-nums`, which the same rules mostly also set.
- **Fix:** Replace all seven `font-family` declarations with `var(--font)` and keep `font-variant-numeric: tabular-nums` for digit alignment. Delete `--font-mono` from theme.css:120 and `--font-data` from responsive-system.css:23 so the family cannot be reintroduced.

### [P2] AppButton --sm and AppPagination buttons are 36px on desktop and tablet

- **Where:** `web/src/components/shared/shared.css:159`
- **Category:** mobile-layout
- **Rule:** All interactive controls >= 44px touch target (--touch-target-min / --control-height-md)
- **Evidence:**

```
.app-button--sm {
    min-height: var(--app-control-sm);
    padding-inline: var(--app-space-4);
    font-size: var(--app-font-xs);
}
```
- **Detail:** `--app-control-sm` maps to `--control-height-sm` = 2.25rem = 36px (shared.css:3, theme.css:179). The 44px floor is only restored inside `@media (max-width: 767px)` (shared.css:176-177, :4997-5002), so at 768-1024px — iPad, a touch device inside the tablet range the rules require testing — `size="sm"` buttons and all five `.app-pagination__btn` controls (shared.css:426-433, `width/min-width/height: var(--control-height-sm)`) are 36px. `size="sm"` is the default for toolbar and pagination-adjacent actions across the shared components (AppFilterBar.jsx:171/181/208/219/225/226, AppDataTable.jsx:176/202, EntityList.jsx:245).
- **Fix:** Raise the mobile override to `@media (max-width: 1024px)`, or simply give `.app-button--sm` and `.app-pagination__btn` `min-height: var(--touch-target)` at base and keep the compact 36px look via padding/font-size only.

### [P2] shared.css declares a second, non-responsive font scale that AppButton uses

- **Where:** `web/src/components/shared/shared.css:13`
- **Category:** hardcoded-token
- **Rule:** No re-declared tokens; no hardcoded rem outside a token definition in theme.css/responsive-system.css; fluid --fs-* scale is mandated for all new/redesigned UI (theme.css:130-131)
- **Evidence:**

```
--app-font-xs: 0.75rem;
    --app-font-sm: 0.875rem;
    --app-font-md: 0.9375rem;
    --app-font-lg: 1.125rem;
```
- **Detail:** These four literals live in a component stylesheet, not the token layer, and duplicate `--fs-xs`/`--fs-sm`/`--fs-base`/`--fs-lg` (theme.css:134-138) — except they are fixed, not `clamp()`ed. `.app-button { font-size: var(--app-font-sm) }` (:91) therefore renders a 14px label at 360px and at 1440px, while the legacy `.btn` next to it uses `--fs-button`, which responsive-system.css scales from 0.84rem (≤360px) to 0.92rem. The result is two button label sizes in the same toolbar at the extremes of the range. `.app-field__hint`/`__error` (:351) and `.app-page-header h1 { font-size: clamp(1.5rem, 2vw, 2rem) }` (:550) have the same problem.
- **Fix:** Alias the four tokens to the fluid scale in place (`--app-font-xs: var(--fs-xs);` …) so no call site changes, then replace shared.css:550's clamp with `var(--fs-2xl)`.

### [P2] Fullscreen BrandLoader uses a z-index literal that sits under dropdowns, modals and toasts

- **Where:** `web/src/components/shared/brand-loader.css:21`
- **Category:** z-index
- **Rule:** No z-index literals; use the --layer-* / --z-* scale
- **Evidence:**

```
.brand-loader--fullscreen {
    position: fixed;
    inset: 0;
    z-index: 1000;
```
- **Detail:** The layer scale is `--layer-dropdown: 1200`, `--layer-scrim: 1400`, `--layer-drawer: 1450`, `--layer-modal: 1500`, `--layer-toast: 1600` (theme.css:213-219). At 1000 the boot/route splash paints below every one of them, so an open SearchableSelect panel, FormDrawer, ConfirmDialog or react-hot-toast renders on top of the fullscreen loading screen. This file is also the second-most off-token in the area: 24 hardcoded px/rem values and the `#f7f9fc` / `rgba(125,165,255,…)` / `#2563eb→#d946ef` / `#aab2c4` / `#7a8398` / `#22b8f0` / `#7c3aed` / `#f5500a` colours at :23-30, :38, :51, :75-78, :103, none of which come from the token layer.
- **Fix:** `z-index: var(--layer-modal)` (the splash should outrank page chrome) and replace the hardcoded sizes/colours with `--space-*`, `--icon-*`, `--color-canvas`, `--color-text-muted` and `--color-primary`-derived values.

### [P2] AppDatePicker drops id, error, hint and required, so a date field can never show validation

- **Where:** `web/src/components/shared/AppDatePicker.jsx:3`
- **Category:** requirement-gap
- **Rule:** Every date picker: same format, range, clear/apply/cancel behaviour; validation under the field; shared controls are uniform by construction
- **Evidence:**

```
export const AppDatePicker = ({
    label,
    value,
    onChange,
    min,
    max,
    disabled = false,
    className = '',
}) => (
```
- **Detail:** AppInput (AppInput.jsx:95), AppTextarea (AppTextarea.jsx:92) and AppDropdown-via-SearchableSelect (SearchableSelect.jsx:653) all render `<p role="alert">{error}</p>` under the control and accept `id`/`hint`/`required`. AppDatePicker accepts none of them and forwards nothing else to DateDisplayField, so a required or invalid date field has no label asterisk, no error text, no `aria-invalid` and no `aria-describedby`. DateDisplayField also offers no clear affordance — the native input is `tabIndex={-1}` and visually collapsed (DateDisplayField.jsx:50-60) — so once a date is set the user cannot unset it, unlike every other control which has a clear button (`.ss-clear`, `.app-searchbar__clear`).
- **Fix:** Add `id`, `hint`, `error`, `required` and `name` to AppDatePicker, pass them to DateDisplayField, and render the shared `.app-field__hint`/`.app-field__error` paragraphs plus `aria-invalid`/`aria-describedby` on the wrapper. Add an optional clear button (`allowClear`, default true) that calls `onChange('')`.

### [P2] An unset date renders as "-" in the field and in its accessible name

- **Where:** `web/src/utils/numberFormat.js:74`
- **Category:** copy
- **Rule:** MISSING IS NOT ZERO — absent data must render "No data"/"Not set"/"Awaiting data"; icon-only and composite controls need a meaningful accessible name
- **Evidence:**

```
export const prettyDate = (yyyyMMdd) => {
    if (!yyyyMMdd || typeof yyyyMMdd !== 'string') return '-';
```
- **Detail:** DateDisplayField renders `<strong>{prettyDate(value)}</strong>` (DateDisplayField.jsx:49) and builds its accessible name as `aria-label={`${label || 'Date'}: ${prettyDate(value)}`}` (:46). With no date chosen a screen reader announces "From date: -" and the control shows a bare hyphen, which reads as a value rather than an empty state. The same '-' leaks into AppDataTable/MobileDataCard cells via `renderCell` (AppDataTable.jsx:127) and `field.value ?? '-'` (MobileDataCard.jsx:36).
- **Fix:** Return a named constant (`'Not set'`) from prettyDate for absent input, and in DateDisplayField use `aria-label={`${label || 'Date'}: ${value ? prettyDate(value) : 'Not set'}`}`. Align the table/card fallbacks on the same sentinel.

### [P2] MobileDataCard title, meta and values have no truncation and no tooltip

- **Where:** `web/src/components/shared/MobileDataCard.jsx:27`
- **Category:** overflow
- **Rule:** Long text must truncate / line-clamp with tooltip or accessible full text; no body-level horizontal scroll on mobile
- **Evidence:**

```
<div className="mobile-data-card__title">{title}</div>
                {meta && <div className="mobile-data-card__meta">{meta}</div>}
```
- **Detail:** Neither the JSX nor the CSS constrains the text. `.mobile-data-card__title` (shared.css:762-765) and `__meta` (:767-770) set only colour/weight/size; `.mobile-data-card__row` is a flex row with `justify-content: space-between` and `dd { text-align: right }` (:778-792) and neither `dt` nor `dd` gets `min-width: 0`. responsive-system.css:597-609 adds `overflow-wrap: anywhere` to the legacy `.dt-card-title`/`.dt-card-val` but not to any `.mobile-data-card__*` class. An unbroken token (tag id, SKU, long customer name) therefore overflows the card; `.page` has `overflow-x: clip` on mobile (responsive-system.css:848-850) so the text is clipped away with no tooltip rather than scrolling. EntityCard does this correctly — `<strong title={title}>` (EntityList.jsx:328).
- **Fix:** Add `min-width: 0; overflow-wrap: anywhere;` to `.mobile-data-card__title`, `__meta`, `__row dt` and `__row dd`, and pass `title={typeof title === 'string' ? title : undefined}` on the title element (same for `meta` and each `field.value`).

### [P2] Inline BrandLoader permanently reports "busy" to the page-load gate

- **Where:** `web/src/components/shared/BrandLoader.jsx:13`
- **Category:** page-loader-misuse
- **Rule:** The big brand/page loader is only for initial route/data readiness; a disabled/offline query must not hold the page in loading forever; never an infinite spinner
- **Evidence:**

```
useInitialPageLoad(!fullscreen && !page, 'legacy');
```
- **Detail:** Any `<BrandLoader label=… />` without `page`/`fullscreen` — roughly 45 call sites, e.g. pages/crm/SchemeCalling.jsx:232 and pages/org/WhatsAppBusiness.jsx:326 — registers `busy: true` with source 'legacy' for as long as it is mounted. `createInitialPageLoadTracker.pending()` only prefers 'query'/'region' entries when at least one exists and otherwise falls back to all entries (context/PageLoadingContext.jsx:14-17), and that fallback comment explicitly records the hazard: "legacy `!data` loader markup, which may stay mounted after an initial error". On a route with no useApiQuery/Async region, a legacy loader that stays mounted after a failure keeps `pending()` true forever, so PageLoadBoundary holds the whole route behind the brand loader with the content `inert` and `aria-hidden` (PageLoadBoundary.jsx:35-40). The many `!err && <BrandLoader …>` / `error ? null : loading ? <BrandLoader …>` guards at the call sites are workarounds for this.
- **Fix:** Stop registering inline loaders with the tracker (drop the `useInitialPageLoad` call when neither `page` nor `fullscreen` is set) — inline loaders are section skeletons, not route readiness. Additionally give the tracker a failsafe: `commit()` should schedule a timeout that forces `onChange(false)` if nothing settles.

### [P2] SearchableSelect's flip-up threshold is smaller than the panel it has to fit

- **Where:** `web/src/components/ui/SearchableSelect.jsx:282`
- **Category:** overflow
- **Rule:** Overlays must stay within the viewport; no body-level overflow; long content scrolls inside its own container
- **Evidence:**

```
setFlipUp(spaceBelow < 260 && spaceAbove > spaceBelow);
```
- **Detail:** The panel's height is `min(26rem, calc(100dvh - 7rem))` = up to 416px on desktop (responsive-system.css:588-590), but the component only flips it upward when there is less than 260px below the trigger. With, say, 300px of space below, the panel opens downward and its bottom ~116px — which is where the multi-select footer actions and the create row live (SearchableSelect.jsx:520-550, :597-649) — render off-screen. `.ss-panel` is absolutely positioned inside `.ss`, so the page cannot scroll to reveal it.
- **Fix:** Measure against the real panel height instead of a literal: read the token (`26rem`/`48dvh`) or the rendered `ss-panel` height and flip when `spaceBelow < panelHeight && spaceAbove > spaceBelow`; also cap `max-height` to `spaceBelow - gutter` when opening downward so the panel always fits.

### [P2] ConfirmWithReasonDialog has no error slot, unlike its sibling ConfirmDialog

- **Where:** `web/src/components/ui/ConfirmWithReasonDialog.jsx:171`
- **Category:** missing-state
- **Rule:** API error => toast AND a persistent in-form recovery message; sibling shared dialogs must behave identically
- **Evidence:**

```
<div className="modal-actions">
                    <AppButton
                        variant="ghost"
                        onClick={onCancel}
```
- **Detail:** ConfirmDialog accepts `error` and renders `{error && <p className="form-operation-error" role="alert">{error}</p>}` above the actions (ConfirmDialog.jsx:12, :43). ConfirmWithReasonDialog — the dialog used for rejections, deletes-with-reason and manual overrides, i.e. the higher-stakes half of the pair — has no `error` prop at all, so a failed submit leaves the dialog open with the typed reason intact and no in-dialog explanation. The `.form-operation-error` style already exists (components/ui/form-overlays.css:100-110). Secondary: `aria-invalid` is set only for `tooLong` (:157), never for the too-short case whose message sits in the character counter (:160-169) without `role="alert"`.
- **Fix:** Add an `error` prop and render the same `<p className="form-operation-error" role="alert">` block before `.modal-actions`; set `aria-invalid={tooLong || (tooShort && trimmed.length > 0) || undefined}` and give the validation line `role="alert"`.

### [P2] Component stylesheets load before the global sheets, forcing an !important war

- **Where:** `web/src/main.jsx:6`
- **Category:** other
- **Rule:** Design-system layering must be deterministic; components own their appearance and are extended by props, not overridden by global sheets
- **Evidence:**

```
import App from './App.jsx';
import { AuthProvider } from './context/AuthContext.jsx';
import { CartProvider } from './context/CartContext.jsx';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './api/queryClient.js';
import './styles/globals.css';
import './styles/responsive-system.css';
import './components/shared/shared.css';
```
- **Detail:** `App.jsx` is imported at :6, before the five global sheets at :11-17. Every stylesheet reached through the component graph (app-button.css, kpi.css, section-card.css, search-bar.css, brand-loader.css, searchable-select.css, form-overlays.css, date-display-field.css) is therefore emitted ahead of globals.css/shared.css/shell.css, so the global sheets win all equal-specificity ties against the components they are meant to theme. The cost is measurable and self-documented: searchable-select.css opens with "the few important paint declarations neutralize existing important indigo/cream rules in globals and shell" (:1-6) and carries 47 `!important`s; shared.css carries 195; `.app-searchbar input` has to be resized from another file entirely (shell.css:531-534); `.entity-filter__trigger` is redefined in five places (shared.css:1145, shell.css:678-700, org-pages.css:352/410, vendors-pages.css:303/341), so which focus ring and border a filter trigger gets depends on file order rather than on the component.
- **Fix:** Move the five global CSS imports above `import App from './App.jsx'` in main.jsx so component sheets cascade last, then delete the `!important`s that exist only to win that race (start with searchable-select.css and shell.css:531-534). Longer term, wrap the layers with `@layer tokens, globals, components, pages;` so order is explicit rather than import-order dependent.

### [P3] Dropdown create button changes width while saving and is a raw button

- **Where:** `web/src/components/ui/SearchableSelect.jsx:638`
- **Category:** forked-control
- **Rule:** Button width must not change while saving; no raw <button> as a real action control; duplicate submit must be blocked
- **Evidence:**

```
<span>{creating
                                        ? 'Adding...'
                                        : createMode
                                            ? createSubmitLabel
                                            : createTriggerLabel || (canCreate
                                                ? createOptionLabel(trimmedQuery)
                                                : createActionLabel)}</span>
```
- **Detail:** `.ss-create` is a raw `<button>` (:627-645) performing a record-creating action, and its label is swapped for 'Adding...' during the request while the rule set has no `min-width` for it — so the button resizes mid-save. Duplicate submit is correctly blocked (`disabled={creating || …}`, :631). The same pattern appears on `.ss-clear-all`/`.ss-select-all` (:528-547) and `.ss-create-cancel` (:618-625), which are real action controls rendered as raw buttons. Copy note: 'Adding...', 'Select...' (:61), 'Type to search...' (:72) and 'Loading options...' (:76) use three dots while the rest of the app uses the ellipsis character (AppSearchBar.jsx:14 'Search…', BrandLoader.jsx:7 'Loading…').
- **Fix:** Keep the label fixed and express the pending state with AppButton's `loading` spinner: replace `.ss-create`/`.ss-create-cancel`/`.ss-clear-all` with `<AppButton size="sm" variant=… loading=… />`. Normalise the four placeholder strings to '…'.

### [P3] Dead forked pager still exported from the shared barrel, with off-token indigo styling

- **Where:** `web/src/components/shared/Pager.jsx:48`
- **Category:** forked-control
- **Rule:** Canonical AppPagination footer only; forbidden: non-canonical pagers; no hardcoded px/hex
- **Evidence:**

```
return (
        <div
            className={['sov-pager', className].filter(Boolean).join(' ')}
            role="navigation"
            aria-label="Pagination"
```
- **Detail:** No page imports Pager — the only reference is the barrel re-export at web/src/components/shared/index.js:6 — so it is dead code that remains available for accidental use, and it renders a non-canonical "Prev / N / M / Next" control with raw buttons whenever `total` is absent (:46-77). Its `attached` default is `false`, the opposite of AppPagination's (AppPagination.jsx:36-42). Its stylesheet is off-token and off-palette: `.sov-pager__btn { padding: 6px 12px; border: 1px solid rgba(18,28,60,0.10); border-radius: 8px; background: #ffffff; color: #3c4357 }` with hover `#4f46e5` / `rgba(99,102,241,0.40)` and `.sov-pager__info { color: #7a8398 }` (components/shared/section-card.css:91-115) — ~27px tall, and indigo where the shell is slate.
- **Fix:** Delete Pager.jsx, the barrel export in index.js:6, and the `.sov-pager*` rules in section-card.css. Endpoints without an exact total should report one, or use AppPagination with `totalRecords` from the loaded page count.

### [P3] ForgotPassword still imports the legacy ui/Field control instead of AppInput

- **Where:** `web/src/pages/ForgotPassword.jsx:6`
- **Category:** forked-control
- **Rule:** Canonical shared controls only (AppInput); legacy duplicates must not be imported by pages
- **Evidence:**

```
import { Field } from '../components/ui/Field.jsx';
```
- **Detail:** Audit of the four named legacy duplicates: shared/Pager.jsx has no page importers (barrel only, see previous finding); ui/Pagination.jsx is imported only by ui/DataTable.jsx:3 and is a thin, correct adapter onto AppPagination (ui/Pagination.jsx:16-23), so it is harmless but should die with DataTable; ui/DataTable.jsx is imported only by shared/AppDataTable.jsx:2 (the legacy-contract branch); ui/Field.jsx has exactly one real page importer, this line. Field is not on the canonical list and bypasses AppInput's label/hint/error/aria wiring.
- **Fix:** Replace `<Field …>` usages in ForgotPassword.jsx with `<AppInput label=… error=… hint=… />` and delete web/src/components/ui/Field.jsx.

### [P3] MetricSplit's missing-data default is an em dash, not a no-data phrase

- **Where:** `web/src/components/shared/MetricSplit.jsx:11`
- **Category:** zero-for-missing
- **Rule:** MISSING IS NOT ZERO — absent per-branch/per-source data must render "No data"/"Not set"/"Awaiting data"
- **Evidence:**

```
emptyText = '—',
```
- **Detail:** MetricSplit is the shared breakdown cell for dense dashboard rows; when every item is null/undefined/'' it renders `<span className="metric-split metric-split--empty">—</span>` (:21-23). A bare em dash does not tell the operator whether the source is unavailable or the breakdown is genuinely empty, and it is the same glyph formatPct uses for a real 0% (numberFormat.js:59).
- **Fix:** Default `emptyText = 'No data'` (the component already has a muted style for it, shared.css:77-79), and keep '—' only where a caller explicitly asks for the compact glyph.

### [P3] Framer-motion animations in shared components ignore prefers-reduced-motion

- **Where:** `web/src/components/shared/EntityList.jsx:345`
- **Category:** a11y
- **Rule:** Respect prefers-reduced-motion; shared components behave uniformly
- **Evidence:**

```
transition={{ duration: 0.24, ease: [0.32, 0.72, 0, 1] }}
```
- **Detail:** The global `@media (prefers-reduced-motion: reduce)` block (responsive-system.css:236-244) can only neutralise CSS animations — framer-motion animates inline style via JS and is unaffected. EntityCard animates `height: 0 → auto` with no guard (EntityList.jsx:336-346) and BulkActionBar slides in with no guard (BulkActionBar.jsx:60-63). EntityFilterPopover in the same file does it correctly with `useReducedMotion()` (EntityList.jsx:107, :178-181), which is the pattern to copy. The hardcoded `0.24`/`0.18` durations and the `[0.32, 0.72, 0, 1]` curve also duplicate `--duration-slow`/`--duration-enter` and `--ease-emphasized` (theme.css:222-229).
- **Fix:** Call `const reducedMotion = useReducedMotion()` in EntityCard and BulkActionBar and gate `initial`/`animate`/`exit` and `transition.duration` on it, exactly as EntityFilterPopover does.

### [P3] The entire dark token block is unreachable and would be outranked by the shell palette

- **Where:** `web/src/styles/theme.css:367`
- **Category:** other
- **Rule:** Token layer must be coherent; no dead or unreachable token declarations
- **Evidence:**

```
[data-theme="dark"],
:root[data-theme="system-dark"] {
    color-scheme: dark;
```
- **Detail:** Nothing in web/src ever sets `data-theme` (grep across all .jsx/.js/.html returns no writer), and there is no `@media (prefers-color-scheme: dark)` mapping, so these 74 lines never apply. If a toggle were added they still would not work inside the ERP: `:root:has(.shell)` (theme.css:284) has specificity (0,2,0) against `[data-theme="dark"]`'s (0,1,0), so canvas/surface/border/text/primary/focus would stay on the light Pearl values — while `--color-info/success/warning/danger` and `--elevation-*`, which `:root:has(.shell)` does not redeclare, would flip to their dark variants, putting pale pastels like `--color-danger: #ff8d84` on `#ffffff` surfaces (~2.2:1 contrast). Reporting this so the many hardcoded light-only hex values elsewhere in the area are not mis-triaged as live dark-mode bugs — today they are token violations only.
- **Fix:** Either delete theme.css:367-440 as dead code, or make dark reachable and correct: raise the dark selector's specificity above the shell block (`:root[data-theme="dark"]:has(.shell)` variants, or restructure so the shell palette is expressed as primitives that dark overrides), add a `@media (prefers-color-scheme: dark)` mapping, and have the shell block declare dark values for the tokens it owns.

**Already satisfied in this area (26):**

- Pagination is canonical and copy-exact: AppPagination.jsx:70-74 renders "Total pages: <n> | Records: <n>", AppPagination.jsx:77-133 gives exactly first/prev/"Page N"/next/last with accessible names and titles, AppPagination.jsx:3 uses Intl.NumberFormat('en-IN'), and attached-below-the-table is the default (AppPagination.jsx:36-42, `is-attached` styling shared.css:389-394). No numbered/ellipsis pages and no page-size selector are rendered anywhere in the component.
- No raw <select> exists anywhere in the app — grep for `<select` across all web/src/**/*.jsx returns zero hits; every dropdown goes through AppDropdown -> SearchableSelect (AppDropdown.jsx:37-50).
- Escape, focus trap and focus restoration are correctly centralised in web/src/hooks/useModalFocus.js: Escape with a busy guard at :74-76, Tab cycling at :77-89, focusin re-capture at :92-94, restore to the captured trigger or `fallbackFocusRef` at :106-110, background `inert` isolation at :16-31, and stacked body scroll-lock at :44-47/:105. It is used by FormDrawer.jsx:29, ConfirmDialog.jsx:19, ConfirmWithReasonDialog.jsx:55, BulkUploadDialog.jsx:42, PhotoLightbox.jsx:33 and EntityList.jsx:113.
- Duplicate submit is blocked and AppButton's width is stable while saving: AppButton.jsx:25 `const unavailable = disabled || loading` -> :91 `disabled={unavailable}`, and :39-42 swaps the icon for an equally-sized spinner while keeping the label, so the button does not resize. ConfirmDialog.jsx:49/57 and BulkUploadDialog.jsx:77-78/:200 use it correctly.
- A complete blame-free error-copy sanitiser exists and works: web/src/utils/errorText.js:67-71 detects axios boilerplate, :50-63 supplies per-status copy, :29-43 rewrites internal jargon (PostgreSQL/JewelDB/stored procedure/foreign key). BulkUploadDialog.jsx:86 and :98 route every failure through `getApiErrorMessage`, and :181 routes per-row messages through `cleanUiText`.
- Background refresh keeps loaded data instead of swapping in a skeleton: ui/DataTable.jsx:100 and :107 gate the skeleton on `loading && rows.length === 0`, and the refreshing hint is a dim + spinner overlay over the retained rows (styles/globals.css:10249-10272 `.async-content-region.is-busy::before/::after`, `> * { opacity: 0.55 }`); AppDataTable adds `.is-refreshing { opacity: 0.82 }` (shared.css:810-812) plus `aria-busy` (AppDataTable.jsx:226).
- The big page loader is initial-only: context/PageLoadingContext.jsx latches `finished = true` on first settle (:9, :19-23) and `report()` early-returns afterwards (:27), so filter changes, pagination, tab switches and mutations can never re-raise the whole-page BrandLoader. useApiQuery.js:29 registers `isPending && isFetching` only, so disabled/paused reads never hold the gate.
- useApiQuery honours the documented query contract: loading is initial-only (`r.isPending && r.isFetching`, hooks/useApiQuery.js:30), `data` is not null-flashed during background refetch (:29 comment and `r.data ?? null`), and a failed revalidation is separated into `backgroundError` while cached data stays visible (:36-37).
- AppDataTable handles error and empty in the same container with a retry: error branch at AppDataTable.jsx:189-207 renders a message plus `{onRetry && <AppButton…>{retryLabel}</AppButton>}`, and the empty state renders `emptyTitle`/`emptyMessage`/`emptyAction` inside both the table body (:267-276) and the mobile list (:347-352) — the modern (non-legacy) code path is compliant.
- Tables scroll inside their own container, never the body: `.app-data-table__desktop { overflow-x: auto }` with `min-width: var(--table-min-wide)` on the table (shared.css:821-830), `.table-wrap`/`.dt-wrap` at responsive-system.css:611-621, and body is `overflow-x: clip` (not hidden) with a documented reason at responsive-system.css:198-208 and :841-850.
- Tables become cards on mobile: AppDataTable.jsx:338-401 renders MobileDataCard per row, and shared.css:5004-5012 hides `.app-data-table__desktop` and shows `.app-data-table__mobile` below 47.9375rem, matching the JS media query at AppDataTable.jsx:16 so expanded-row content renders in exactly one place (:316, :388).
- Mobile filters are a real drawer, not a vertical stack: AppFilterBar.jsx:213-230 renders `role="dialog" aria-modal="true"` with a bottom-sheet panel, backdrop, Apply/Reset footer and a labelled close, shown only below 47.9375rem (shared.css:4973-4980); the panel is styled as a sheet at shared.css:632-682.
- KPI and category grids are fluid, not fixed-count: responsive-system.css:426-439 uses `repeat(auto-fit, minmax(min(100%, var(--cols-kpi-min)), 1fr))` for `.kpi-grid`/`.cat-grid`/`.sales-day-grid`/`.stock-metric-grid`/`.dashboard-grid`, collapsing to `1fr` at ≤767px (:910-917). ResponsiveGrid's fixed counts are breakpoint-scoped per viewport (ResponsiveGrid.jsx:16-18 with shared.css:573-576, :4946-4959).
- Percentages are one decimal: numberFormat.js:57-62 `formatPct` defaults to `precision = 1` with a `<0.1%` tier for sub-precision values, and KpiCard's delta pill uses `Math.abs(n).toFixed(1)}%` (KpiCard.jsx:31).
- Indian number grouping is used, not string concat: numberFormat.js:36 `toLocaleString('en-IN')`, AppPagination.jsx:3 `new Intl.NumberFormat('en-IN')`, Pager.jsx:4 likewise.
- One date format app-wide: numberFormat.js:73-79 `prettyDate` produces DD-Mon-YYYY and is the only formatter DateDisplayField uses (DateDisplayField.jsx:3, :49), so every AppDatePicker shows the same format; min/max range is forwarded consistently (AppDatePicker.jsx:16-17 -> DateDisplayField.jsx:54-55).
- Raw `<input type="date">` is confined to the shared control: DateDisplayField.jsx:52 is the only bare instance; the remaining hits (pages/crm/Celebrations.jsx:989/997, pages/crm/components/CallEditor.jsx:356, pages/crm/SchemeCalling.jsx:517) go through `<AppInput layout="inline" type="date">`. Only pages/Reports.jsx:314 and :323 look like true raw usages (outside my area — flagging for the pages auditor).
- Dropdown trigger and option geometry is uniform at 44px: searchable-select.css:21-22 (`height`/`min-height: var(--control-height-md)`), option rows at :157 (`min-height: var(--control-height-md)`) with `margin-top: var(--space-1)` separation at :153-155, panel padding `var(--space-2)` at :152, and the EntityFilterPopover trigger is pinned to the same 44px and `--fs-body` by styles/shell.css:685-697.
- Dropdown keyboard behaviour is complete: SearchableSelect.jsx:357-381 (Enter/Space open, ArrowUp/Down move, Escape closes and returns focus) and :383-397 for the panel, Home/End plus type-ahead at :331-355, `aria-activedescendant` wiring at :401-403/:444/:498, `role="combobox"`+`aria-expanded`+`aria-controls` at :437-440, and active-option scroll-into-view at :310-314.
- AppDropdown validation does reach the user: AppDropdown.jsx:41-43 passes `error`/`errorId` to SearchableSelect, which renders `<p id={resolvedErrorId} className="ss-error" role="alert">{error}</p>` under the control (SearchableSelect.jsx:653) and sets `aria-invalid`/`aria-describedby` on the trigger (:404-406, :443, :445).
- AppInput and AppTextarea wire labels, hints, errors and ARIA correctly: AppInput.jsx:25-30 builds hint/error ids, :75-76 sets `aria-invalid`/`aria-describedby`, :94-95 renders hint and `role="alert"` error under the field; AppTextarea.jsx:29-31/:86-92 mirrors it. The password reveal is an accessible named toggle (AppInput.jsx:80-89).
- form-overlays.css is fully tokenised — zero hardcoded px/hex/shadow in 133 lines; drawer/modal padding, titles, close buttons (`var(--touch-target)` at :48-51), the in-form error surface (:100-110) and mobile stacking (:125-132) all use tokens. date-display-field.css and app-button.css are likewise clean (0 hardcoded units).
- Native window.confirm/alert/prompt is essentially eliminated: exactly one survivor app-wide, pages/crm/components/CallEditor.jsx:229 (outside my area; its root cause is the FormDrawer gap reported above). All confirmations in my area use the app-owned accessible dialogs (ConfirmDialog `role="alertdialog"` at :32-36, ConfirmWithReasonDialog at :103-107).
- Skeletons are correctly hidden from assistive technology: TableSkeleton.jsx:16 `aria-hidden="true"`, BarListSkeleton/CardGridSkeleton at AsyncContentRegion.jsx:5/:17, EntitySkeletonList at EntityList.jsx:384, AppDataTable's mobile skeleton at :341.
- CSV export does not fabricate zeros: utils/csv.js:29 `if (v === null || v === undefined) return '';` so absent values export as empty cells rather than 0, and RFC-4180 escaping is correct at :31.
- Sticky-layout hazards are documented and honoured in the token layer: responsive-system.css:199-202 and :842-850 use `overflow-x: clip` rather than `hidden` with an explicit explanation, and `.entity-toolbar` sticks to `var(--shell-header-height)` with `var(--layer-sticky)` (shared.css:1080-1087) — the correct pattern that the three topbar-height literals reported above should be aligned to.

**Notes:** SCOPE / METHOD. Read in full: all 20 assigned shared/*.jsx, all 12 assigned ui/* files, useModalFocus.js, theme.css, responsive-system.css, numberFormat.js, csv.js, errorText.js, and the six assigned component stylesheets. shared.css is 10,813 lines and is ~85% page CSS (sales/stock/vendor/payment pages) rather than shared-component CSS; I read the shared-component regions in full (1-1520, 4930-5020, 720-1015) and machine-scanned the remainder for the specific violation classes (undefined vars, z-index literals, outline:none, non-Oswald families, hex, hardcoded px). Findings from the page regions of shared.css are included only where they are foundation-level (undefined tokens, deleted focus rings, the topbar-height conflict).

CROSS-AREA ITEMS the orchestrator should route elsewhere:
- web/src/hooks/useApiQuery.js:35-37 and :62-63 return the raw axios message as `error`. This is the upstream cause of the raw-error finding and it affects every page, not just AppDataTable. One-line fix in that file (wrap in `getApiErrorMessage`) resolves it app-wide.
- web/src/pages/crm/components/CallEditor.jsx:229 is the only `window.confirm` in the app. It exists because FormDrawer has no discard-confirmation contract; fix the shared drawer first, then this line.
- web/src/pages/ForgotPassword.jsx:6 imports the legacy `ui/Field.jsx` (reported above as P3 since the importer is a page).
- web/src/pages/Reports.jsx:314 and :323 appear to be raw `<input type="date" className="sov-date">` outside DateDisplayField — I did not read that file, so the pages auditor should confirm.
- styles/globals.css:14900-15056 holds BulkActionBar's stylesheet even though the component lives in components/shared/. Two of my findings point at those lines; whoever owns globals.css should expect edits there.

QUANTIFIED TOKEN DEBT in my area (raw px/rem literals outside token definitions, `!important` count): shared.css 615 / 195; kpi.css 43 / 0; brand-loader.css 24 / 0; search-bar.css 12 / 0; section-card.css 5 / 0; searchable-select.css 1 / 47; form-overlays.css 1 / 0; app-button.css 0 / 0; date-display-field.css 0 / 0. shared.css also contains 68 hardcoded hex values; most are dead `var(--token, #fallback)` fallbacks, but these are unconditional and will not follow any palette change: :2554 `#fffefa`, :3222 `#8b2820`, :4189 `#f59e0b`, :4194 `#ea580c`, :4199 `#d97706`, :5105 `#2e8b57`, :5107 `#1f6a3f`. I did not file these individually because they sit in page regions of the file and the dark theme they would break is currently unreachable (see the theme.css finding) — they are best swept in one pass with the search-bar/kpi/brand-loader rewrites.

TWO THINGS I CHECKED AND DELIBERATELY DID NOT REPORT, so nobody re-investigates them:
1. `.entity-filter__trigger` initially looks like a 0-height control (shared.css:1145-1151 sets `padding: var(--space-0) var(--space-4)` with no height). It is in fact pinned to 44px by styles/shell.css:685-689 (`height`/`min-height: var(--control-height-md) !important`) for every compound selector. Not a defect — but it is the clearest example of the load-order/!important problem reported separately.
2. The "gold vs --color-focus" focus-ring split (shared.css:458, :1172, :1269, :1402 use `var(--gold)`) is cosmetically inert inside the ERP, because `:root:has(.shell)` aliases `--color-accent`/`--gold` to `--color-primary`, the same value as `--color-focus` (theme.css:330-337). It only diverges on the auth pages. Downgraded out of the findings list rather than reported as a live mismatch.

HIGHEST-LEVERAGE FIX ORDER for this area: (1) numberFormat.js zero-coercion and the U+2212 sign — five lines, removes fabricated ₹0 app-wide; (2) error/retry on AsyncContentRegion + AsyncTableRegion — removes the permanent-skeleton and blank-region failure modes for every non-table section; (3) define `--app-focus-width` (one line) — restores six missing focus rings; (4) `.app-filter-bar__chips { display: flex }` at base — makes active filters visible on desktop for eight pages; (5) main.jsx import order — lets the subsequent 242 `!important` declarations be deleted rather than worked around.

