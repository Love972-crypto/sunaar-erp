# Sunaar ERP — Fixes & Polish Plan

**Stack detected**: React 18 + Vite + plain CSS (theme.css tokens, globals.css, responsive-system.css). No Tailwind / MUI / styled-components. Font: Oswald.

Existing breakpoints in `globals.css` already use `@media (max-width: 720px / 980px / 1024px)` and `(min-width: 1025px)`. A `responsive-system.css` foundation file is already in place.

---

## Asks (in user's order)

### 1. Monthly Trend — column width feels excessive on small screens (image 1)
The table has 5 columns (Month, Pieces, Bills, Sale value, Avg ticket) but month rows hog ~33% of width and side-scroll only reveals 2 columns on mobile. Fix:
- Compact "Month" cell (cap min-width on month chev cell).
- Use `table-layout: fixed` with explicit `min-width`s so columns stay proportionate.
- On narrow screens the row stack should still show all 5 numbers without 2-line wrap.

### 2. Category pages (Gold Plain / Diamond / PJWS / Others) — Daily Showroom Mix block (image 3 + 4)
**Remove**: "16-May-2026 total" + "15-May-2026 total" cards inside *Showroom-wise category ratio* panel.
**Add**: "Yesterday (closed)" + "Today (live, partial)" cards (mirroring the Sales Overview).
**Fix table columns**: in *Gold Plain Sales*, columns "Diamond / PJWS / Others" are meaningless (everything is already filtered to gold-plain). Replace those 4 main-cat columns with the top **sub-category** columns for that main_category (e.g. for Gold Plain: Chain, Bangle, Finger Ring, Pendant). Same idea for Diamond, PJWS, Others — each shows its own sub-cats.

### 3. Monthly Trend on category pages — match Sales Overview (image 1)
Currently shows just Month / Pieces / Sale value. Must show:
- Common: **Pieces · Bills · Sale value · Avg ticket**
- Gold Plain / PJWS / Others: add **Net Weight (NW, g)** column
- Diamond: add **Carat** column (using `dmdwt`)

(Mirrors stock module's choice of weight unit per cat.)

### 4. Pagination redesign (image 2 / image 3)
Current pagination looks cramped. Redesign:
- **Mobile**: compact form — `‹ Prev · Page 3 / 10 · Next ›` with a tap-friendly height (≥ 40 px). Page-size selector moves below.
- **Tablet**: 3–5 page numbers + prev/next + ellipsis if needed.
- **Desktop**: 7–10 numbers + first/last.
- Active page clearly highlighted; disabled prev/next greyed.
- Spacing/font come from tokens, not inline numbers.

### 5. Back-date sales tracking (image 5)
Already implemented:
- Schema: `sales.sale_adjustments` table (`change_type` = late_add | removed | value_change, `delta_value`, `detected_business_date`).
- Writer: inside `replaceMonth` / `replaceDay`, a CTE (`post` vs `_rso_pre`) detects diffs against pre-DELETE snapshot, filters `sale_date < detectedBusinessDate`, inserts into `sale_adjustments`.
- Reader: `saleAdjustmentsSummary` service + `/sales/sale-adjustments` route.
- UI: "Sales posted later for old dates" panel on Sales Dashboard.

**Cross-check needed**:
- Confirm "late_add" only fires when the sale_date already had pre-existing rows (guard `pre_days.pre_rows > 0` — verified, line 332 of salesStorage.service.js).
- Confirm `sale_date < detectedBusinessDate` filter (verified, line 383).
- Confirm dashboard always reflects the cumulative day total (the transactions table is source of truth, sale_adjustments is just the audit delta).

Result: ✅ logic is correct. The "1L on 16 → +2L back-dated on 17" scenario lands as: transactions.sale_date=16 totals 3L; sale_adjustments has one late_add row with delta=+2L, detected_business_date=17.

### 6. Login screen — too wide on desktop (image 6)
Login card stretches edge-to-edge. Cap card width (~440 px), center the form, keep mobile full-width.

### 7. Responsive polish — biggest gaps
Not a full FlutterFlow rewrite this round (too large). Targeted fixes:
- Trend table column behaviour at < 720 px (#1)
- Pagination tap targets (#4)
- Login card centering (#6)
- Confirm `box-sizing: border-box` global (already in globals.css line 7 ✓)
- Confirm no horizontal scroll on Dashboard at 375 px (the showroom 13-month grid intentionally overflows — its parent `.table-wrap` already scrolls internally).

---

## Execution order

1. ☐ Backend — augment `categoryInsights.trend` to return bills, avgTicket, netWeight (nw sum), dmdCarat (dmdwt sum) per month.
2. ☐ Backend — augment day snapshot OR add per-cat sub-cat aggregation for the daily showroom mix table.
3. ☐ Frontend — SalesCategory: Monthly Trend table (5–6 cols, prettyMonth, TOTAL footer with weight/carat).
4. ☐ Frontend — SalesCategory: Replace 16/15 May totals with Yesterday + Today (live, partial) cards.
5. ☐ Frontend — SalesCategory: Daily showroom mix columns ← top sub-cats for this main_cat (drop main-cat columns).
6. ☐ Frontend — Pagination component redesign.
7. ☐ Frontend — Login screen narrow card.
8. ☐ Frontend — Monthly Trend table on Sales Dashboard / RSO Detail / Branch Detail — apply same column widths so months don't hog space.
9. ☐ Verify back-date watcher still working in fresh sync.
10. ☐ Commit + summarise.

---

## Out of scope (this round)

- Full design-token / typography refactor across every page.
- Storybook setup.
- Tailwind / MUI migration.
- Full mobile QA at 10 widths.

These can come later as a dedicated sweep.

---

## ROUND 2 — fresh issues from user (after first pass)

### R2.1 Search box broken alignment (image 1 — RSO Performance / Diamond Sales)
On every paginated section's search field the magnifying-glass icon and the
text input are NOT inside one control — the icon floats below the input,
sometimes far below. The `.search-control` wrapper isn't positioning the
icon absolutely.

**Fix**: rewrite `.search-control` CSS so:
- `position: relative` on the wrapper
- input has right-padding to make room for the icon
- icon is `position: absolute; right: 12px; top: 50%; transform: translateY(-50%)`
- enforce same height on input + wrapper

Verify across all 3+ search controls (RSO / Branches / Vendors / Products /
Transactions / Audit).

### R2.2 Whole-app text 20% smaller
User says everything feels oversized. Reduce the visual scale by ~20%.
Plan: drop the body font-size from 15 px → 13 px and clamp KPI / title
font-sizes proportionally. Use a single :root override so the change
cascades through `var(--font)` consumers without per-component edits.

### R2.3 Dropdown alignment broken on mobile (images 2 + 3)
SearchableSelect / "Add Gold Plain Products" picker / norm-row product
combobox — when opened on mobile, the popup floats in a completely
unrelated position (sometimes pinned to the bottom of the page, sometimes
overlapping other content). It's not anchored to the trigger.

**Fix**: review the SearchableSelect / Combobox positioning. Likely needs:
- `position: absolute` relative to the trigger wrapper (or fixed with
  recomputed offsetTop/offsetLeft)
- max-height + internal scroll on the popup
- z-index above modals
- on mobile (< 720), switch to full-width bottom-sheet style anchored to
  viewport bottom, not the trigger.

Also check ProductPicker / BulkUploadDialog dropdowns inside modals — same
class of bug.

### R2.4 Back-date watch — values look nonsensical (image 5)
Panel shows `₹86.89 L` total, with `Late add ₹2.61 Cr` and
`Removed ₹-1.74 Cr` underneath. Net math is correct
(2.61 − 1.74 ≈ 0.87 Cr ≈ ₹87 L) but visually it reads as garbage —
"why is each row Cr but the net is L?".

Most of this delta is **SP non-determinism**, not real back-dated sales —
each daily sync sees very slight recordset reshuffling and the diff
logic flags them as `late_add + removed` pairs that net to nearly zero.

**Fixes needed**:
1. **Net presentation**: the panel total should be the *signed net* per
   (sale_date, code), not the absolute sum of all deltas. Show a single
   number: "+₹X added back-dated" or "−₹X retracted".
2. **Threshold filter**: ignore micro-deltas (< ₹500 per row OR
   total |delta| < ₹10 000 per sale_date+showroom combo) to suppress SP
   shuffle noise.
3. **Group rows**: collapse `late_add` + `removed` pairs that occur on
   the same (sale_date, code) within the same detection window — show
   only the net per group.
4. **Re-check the detection CTE** — if a row appears in both pre and post
   with same key, it shouldn't trigger late_add/removed; only
   `value_change` (which is already correct). The volume of late_add +
   removed pairs implies the PK isn't matching the same row across syncs
   — possibly because qty or tagid is being normalised differently.

---

## ROUND 2 — execution order

1. ☑ Backend — `recordSaleAdjustments` review + threshold/grouping logic.
2. ☑ CSS — `.search-control` icon positioning (sticky inside input).
3. ☑ CSS — typography scale-down (~20%) via :root + key tokens.
4. ☑ Component — SearchableSelect popup anchoring (mobile bottom-sheet).
5. ☑ Frontend — Back-date Watch panel: net signed total, threshold UI.
6. ☑ Verify Login + Trend fixes from Round 1 actually applied (cache check).
7. ☑ Build + commit.

---

## ROUND 3 — UX polish (user feedback after Round 2)

### R3.1 Pagination loading flicker — height collapses while data loads
On page-change, the table rows briefly empty out → container shrinks → data
loads → container expands. Jarring. Fix:
- Lock `min-height` on the loading wrapper (= last-known content height)
- Show a soft spinner / skeleton overlay instead of clearing rows
- Keep stale rows visible with `opacity: 0.55` until new ones arrive

### R3.2 Mobile pagination = desktop pagination
Right now mobile collapses to `« ‹ 2/6 › »` which the user dislikes — they
want the same numbered buttons (`1 2 3 … 6`) on mobile too, smaller but
visible. Drop the simplified `.pager-mobile` variant; render the same
numbered set with smaller buttons via media query.

### R3.3 Date + Refresh side-by-side on desktop (image 3)
In the Daily Showroom Mix panel the Date picker and Refresh button stack
vertically on desktop. They should sit inline (flex-row). Mobile may stack.

### R3.4 Long headings — chop the long sub-paragraphs (images 4 & 5)
Sub-titles like "Selected day total, previous day total, and master-category
mix per showroom." and "Detected today. Main sale totals already include
these rows…" are too long. Trim to one short clause each. Plus shave another
~20% off heading sizes — they still feel bulky.

### R3.5 Back-date panel — Cr in Add/Remove confuses user (image 6)
User does not want a noisy "Added Cr / Removed Cr" pair — they want a single
clean line:  
"Today, CHK added net +₹86.89 L for 15-May-2026 (28 bills affected)."  
Hide the +Added / −Removed columns by default. Tooltip / expand if they
want the breakdown. Same NOISE_THRESHOLD already in place.

### R3.6 Back-date tracking is the right system — keep tracking it
User reiterated their scenario: showroom posts ₹1 L on 16 → next day adds
+₹2 L to 16 again → 16's day-total should read 3 L on dashboard AND the
back-date panel should show "+₹2 L back-dated to 16-May from 17-May".
This already works (transactions table is source of truth, sale_adjustments
captures the delta). Just label the display so it reads that story plainly.

## ROUND 3 execution order

1. ☑ R3.4 — Typography 2nd pass + trim sub-titles.
2. ☑ R3.3 — Daily Showroom Mix panel-head: date + refresh inline.
3. ☑ R3.2 — Mobile pagination: drop simplified variant.
4. ☑ R3.1 — Loading state: min-height + opacity overlay, no row clearing.
5. ☑ R3.5 — Back-date panel: simplified one-line presentation.
6. ☑ Build + commit.

---

## ROUND 4 — feedback after Round 3

### R4.1 Loading-state pattern must apply to EVERY paginated section
Right now only RSO list on Dashboard + the PaginatedSection in Category +
SalesAudit got the `is-busy` overlay. Need to find every `<table>` driven
by a paginated fetcher (Stock pages, Org pages, Reports, audit detail,
sales transactions drill, etc.) and apply the same pattern.

### R4.2 Mobile pagination — make buttons smaller, cap to 6–8 visible
Current mobile shows full numbered set but buttons still feel chunky.
Drop to 28 px height, font 10 px, and cap visible page numbers to 5
on mobile (with `…` for the rest).

### R4.3 Search box is enormous on every page (image 2)
The `.search-control` is being stretched by its flex parent, making it
a huge empty rectangle with the input pushed to the bottom-left.
Fix: lock `max-height` AND drop the `flex: 1` from the input. Make the
wrapper truly inline-sized (height = 38 px on desktop, 44 px on mobile)
regardless of parent stretching.

### R4.4 Section eyebrows are still too big (image 3)
Eyebrow lines like
`DAILY SHOWROOM MIX (16-MAY-2026 VS 15-MAY-2026)` and
`TIME PULSE · MTD VS LAST MONTH / LAST YEAR (THROUGH 15-MAY-2026)`
need ~60 % size reduction. Currently they sit around the same size
as h2/h3. Drop to ~9 px with tighter letter-spacing.

### R4.5 Back-date panel — expand per row to see bill / RSO breakdown
The user wants drill-down: who (RSO) posted these back-dated sales, on
which bills. Plus, the displayed net value (₹86.89 L) doesn't match
their mental model — 15-May CHK total is ₹43 L but we show ₹87 L of
"back-date change". This is real cumulative diff across the day's
syncs (sale_adjustments accumulates) — needs:
1. Inline expandable row → bill / RSO breakdown for that (sale_date, code)
2. Backend may need a per-(invno, tagid) endpoint or richer rows for
   the expansion.
3. Optional: dedupe / take latest detection only per (sale_date,
   invno, tagid) so cumulative doesn't double-count.

## ROUND 4 execution order

1. ☐ R4.3 — fix search-control height (cap to 38/44 px, no stretch).
2. ☐ R4.4 — eyebrow SectionHeader 60 % smaller.
3. ☐ R4.2 — mobile pagination tighter, fewer numbers.
4. ☐ R4.1 — propagate is-busy loading pattern to all paginated tables.
5. ☐ R4.5 — back-date expandable rows + per-RSO drill (backend + UI).
6. ☐ Build + commit.
