# Phase 5 — UI/UX Contract

**Status:** ✅ Internal panel sign-off
**Owners:** Hema (Frontend Lead), Imran (UX/IA), Nidhi (Visual Critic)
**Reviewed by:** Pradeep (Arch), Riya (PO), Manish (Red-team), Jaya (API match)
**Date:** 2026-05-27
**Exits to:** Phase 6 — Red-Team Pass

> Locks layout, columns, sidebar, drilldown, badge palette. Tokens-only per [design-system/DESIGN_SYSTEM.md](../design-system/DESIGN_SYSTEM.md). Shared components only — **no new components** introduced. Oswald 200-700, iOS-glass light surface.

---

## 1. Sidebar entry — locked

**File:** [`web/src/components/Sidebar.jsx`](../../web/src/components/Sidebar.jsx#L101)

```jsx
{ type: 'item', to: '/sales/vendor-turn-2', label: 'Vendor Turn 2', icon: IconBox },
```

Insert at **line 102**, immediately after the existing `Vendor Turn` entry (line 101). Same `Sales` group. No sub-menu — flat sibling.

**Nidhi:** Different icon from VT1 (`IconReports`) to give visual separation. `IconBox` is in the existing import set; no new icon needed.

**Permission:** Same `CORE_STAFF_ROLES` as VT1 — admin sees by default; during shadow run we may restrict to admin via `roles={['super_admin', 'admin']}`. Sir to decide at Phase 7 gate.

---

## 2. Router entry — locked

**File:** [`web/src/App.jsx`](../../web/src/App.jsx#L115)

```jsx
{/* Vendor Turn 2 must come BEFORE /sales/:cat or it gets eaten by the catchall. */}
<Route path="/sales/vendor-turn-2" element={
    <ProtectedRoute roles={CORE_STAFF_ROLES}><VendorTurn2Dashboard /></ProtectedRoute>
}/>
```

Insert at **line 119**, right after existing `/sales/vendor-turn` route, **before** the `/sales/:cat` catchall.

---

## 3. Page layout — locked

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ TOPBAR: "Vendor Turn 2" · subtitle "VBI score, action labels, drilldown"│  ← TopbarPageHeader
├─────────────────────────────────────────────────────────────────────────┤
│ TOOLBAR (sticky):                                                       │
│   [period 90d|180d|365d] [branch ▾] [main_category chips] [slab chips]  │
│   [action chips × 6] [confidence slider] [min pieces] [search] [⟳ refresh] [⤓ XLSX]
├─────────────────────────────────────────────────────────────────────────┤
│ KPI STRIP (6 tiles, one per action label, with count + share %):       │
│   BUY_MORE 42 (12%) │ SELECTIVE 88 │ HOLD 116 │ ROTATE 54 │ STOP 36 │ TEST 12
├─────────────────────────────────────────────────────────────────────────┤
│ VENDOR LIST (EntityCard rows):                                          │
│   ┌──────────────────────────────────────────────────────────────────┐  │
│   │ Vendor name (aka 3) · [action badge] · VBI 68.4 · sparkline 90/180/365
│   │ Velocity 0.71 · Margin 0.58 · Ageing 0.82 · Confidence 0.88        │  │
│   │ Reason: "SELECTIVE_BUY for gold-plain 5–10g @ BR1 (VBI 82) …"       │  │
│   │ Sold 612 pcs · Stock 87 pcs (₹42.5L) · Dead 6% · Returns 2.9%      │  │
│   │                                                          [Expand ▾]│  │
│   └──────────────────────────────────────────────────────────────────┘  │
│   … paginated rows …                                                    │
├─────────────────────────────────────────────────────────────────────────┤
│ PAGINATION (AppPagination)                                              │
└─────────────────────────────────────────────────────────────────────────┘
```

Page widths: `var(--container-page-max)`. Sticky toolbar uses existing pattern from [Branches page](../redesign-branches.md). No hero, no decoration, no grain texture, no gradient orbs (anti-pattern §1).

---

## 4. Column / metric spec (vendor row)

| Region | Width | Content | Token / component |
|---|---|---|---|
| Identity | 22% | Vendor name (Oswald 500, fs-md) + aka chip if `spellingCount > 1` | text only + `SidebarNavBadge` style chip |
| Action | 11% | Badge with action label | new badge variant via existing chip (see §5) |
| VBI | 9% | Big number (Oswald 600, fs-lg) + 3-dot sparkline (90/180/365) | inline SVG, tokens only |
| Velocity | 6% | 0.00 + tiny bar | bar uses `--color-primary` at score×100% width |
| Margin | 6% | same | same |
| Ageing | 6% | same | same |
| Confidence | 6% | 0.00 + percent | text only |
| Dead % | 6% | % + ₹ amount (compactRs) | red-tinted text if ≥ 15% |
| Return % | 5% | % | normal text |
| Reason | 13% | First 80 chars, truncated with title tooltip | `--color-text-soft` |
| Expand | 6% | `[▾]` button | `AppButton variant="ghost" size="sm"` |

**Imran:** "11 columns max — past that, hide everything under expand. Buyers scan vertically." Approved.
**Nidhi:** "No hover-glow on rows. Subtle background change `--surface-hover`. Anti-pattern §1." Approved.

---

## 5. Badge palette — 6 action labels (locked, tokens-only)

| Label | Bg token (or fallback hex) | Fg token | Notes |
|---|---|---|---|
| `BUY_MORE` | `--success-bg` (fallback `#dcfce7`) | `--success-fg` (`#166534`) | green |
| `SELECTIVE_BUY` | sky tint — add `--sky-bg` / `--sky-fg` tokens to `shared.css` | | newly introduced token |
| `HOLD` | `--gold-soft-bg` (`#fef3c7`) | `--gold-deep` (`#92400e`) | amber |
| `ROTATE_OR_RETURN` | `--warning-bg` (orange tint) | `--warning-fg` | bridge orange — introduce token |
| `STOP_BUYING` | `--danger-bg` (`#fee2e2`) | `--danger-fg` (`#991b1b`) | red |
| `TEST_ORDER_ONLY` | `--surface-muted` | `--color-text-soft` | gray, low-attention |

**Nidhi:** "Two new tokens needed: `--sky-bg/--sky-fg` and `--warning-bg/--warning-fg`. Add to `shared.css` once. Do NOT inline hex in badge component." Approved.

**Badge size:** padding `var(--space-1) var(--space-2)`, font-size `var(--font-xs)`, font-weight 600, letter-spacing `0.04em`, border-radius `var(--r-sm)`. Matches existing badge from VT1 dashboard.

**No icons in badges** — text only. Anti-pattern §1: no glyphs.

---

## 6. Drilldown drawer (on row expand)

Tabs:

| Tab | Content | Component |
|---|---|---|
| **Cells** | Table of all (branch × category × slab) cells with per-cell VBI + best/worst markers | `AppDataTable` |
| **Tags** | List of in-stock tags with age bucket, value, age days, days since first seen | `EntityList` |
| **Sales window** | Monthly net-sold pcs/weight/value over L12 — simple line chart | inline SVG, tokens-only |
| **Spelling map** | Every raw spelling that maps to this canonical name | chip list |
| **Calculation guide** | Static HTML doc explaining VBI, opens new tab | reuse VT1 pattern |

Width: full-row width (no side drawer). Animation: `motion.div initial={{height: 0}} animate={{height: 'auto'}}` with `var(--duration-fast)` and `var(--ease-ios)`.

---

## 7. Empty / loading / error states

| State | Component | Copy |
|---|---|---|
| Loading | `EntitySkeletonList` rows | — |
| Empty (no vendors match filters) | `EntityEmptyState` | "No vendors match — try removing filters." |
| Empty (MV not populated) | `EntityEmptyState` | "Vendor Buy Index not yet built. Ask an admin to refresh." (with refresh button if admin) |
| 5xx error | `EntityEmptyState` red variant | "Couldn't load Vendor Turn 2 — server returned <status>. Retry?" |

Anti-pattern §3: no spinner-only screens, no flickering placeholders. Skeleton matches row shape.

---

## 8. Mobile / responsive

| Breakpoint | Layout |
|---|---|
| `≥ lg` (desktop) | Full layout per §3 |
| `md` (tablet) | Toolbar wraps to 2 rows; hide Velocity/Margin/Ageing columns (show in expand) |
| `< md` (mobile) | `MobileDataCard` per vendor — only Identity, Action, VBI, Reason visible; tap to expand |

Per [RESPONSIVE_RULES.md](../design-system/RESPONSIVE_RULES.md), sticky toolbar collapses to sheet on mobile.

---

## 9. Calculation Guide (built-in doc, opens new tab)

Mirror existing pattern from `VendorTurnDashboard.jsx:116-479`. Rebuild content:
- TL;DR what VBI is
- The 6 components + weights (sourced live from `/api/sales/vendor-turn-2/health` if available)
- Worked example using a live vendor from current page (Fast and Slow)
- Action labels meaning
- Why "Vendor Turn 2" not "Vendor Turn 1" — what changed and why
- Print-friendly CSS (mediumweight Oswald, no chrome)

---

## 10. Accessibility (per [ACCESSIBILITY.md](../design-system/ACCESSIBILITY.md))

- All badges have `aria-label` with full action label name
- Sortable columns are real buttons with `aria-sort`
- Drilldown expand is a button with `aria-expanded`
- Tab navigation works through toolbar → list → drilldown
- Color is not the only signal — action label always shows in text
- Min contrast 4.5:1 for all text on tinted bg (Nidhi will verify in Phase 7 visual review)

---

## 11. Refresh + freshness UI

Top-right of toolbar shows: `Last refreshed 2h ago · [⟳]`
- < 6h: gray text
- 6-24h: amber text
- 24-36h: amber + tooltip "Refresh recommended"
- > 36h: red + "Refresh required" + admin-only button to call `POST /refresh`

---

## 12. Sort + filter persistence

Use URL search params: `/sales/vendor-turn-2?period=90d&category=gold-plain&action=BUY_MORE&sortBy=vbi_desc&page=1` so the team can share links to filtered views. Existing `useSearchParams` hook handles this (already used in `VendorTurnDashboard.jsx`).

---

## 13. Compare to old verdict (shadow period)

During the 30-day shadow run, each row shows a small tooltip on the action badge:
> "Vendor Turn 1 verdict: <green|amber|red>"

This lets buyers see at a glance which vendors VT1→VT2 flipped on. Helps trust building. Backend response includes a `vt1Verdict` field (computed by joining to legacy formula); the field is dropped after Phase 8 sign-off.

---

## 14. Anti-pattern compliance checklist (Nidhi)

- [x] No logo/monogram/glyph mark
- [x] No font other than Oswald
- [x] No editorial / heritage styling, no midnight backgrounds
- [x] No hardcoded px/hex/rem — every value via token (incl. 2 new ones in §5)
- [x] No decorative shadows/glows beyond `--shadow-card` on the drawer
- [x] No animated wordmark or brand vanity
- [x] No page-specific button/input forks — reuse shared components
- [x] No raw `<select>` / `<input>` — use `AppDropdown` / `AppInput`
- [x] No grain texture, gem motif, gold-on-black hero

✅ Zero anti-patterns triggered.

---

## 15. Panel sign-off

- **Hema:** ✅ "All shared components I need are already there. Two new badge color tokens to add — that's the only `shared.css` change."
- **Imran:** ✅ "11-column row fits in `--container-page-max`. Reason string truncates cleanly. Mobile collapses to card."
- **Nidhi:** ✅ "Zero anti-patterns. Two new tokens (`--sky-bg/--sky-fg`, `--warning-bg/--warning-fg`) are additive — no override of existing values. Print-friendly calc guide retains Oswald."
- **Jaya:** ✅ "Response shape from §2 of Phase 4 covers everything this UI needs without extra round-trips."
- **Manish:** ⚠️ "Phase 6 verifies: badge text remains visible at min contrast, drilldown does not leak data across vendors via cached state, refresh button respects throttle, URL params are sanitized."
- **Pradeep:** ✅ "EXIT APPROVED for Phase 5. Phase 6 (Red-Team) cleared."

---

## 16. Exit checklist

- [x] Sidebar entry exact line + label
- [x] Router entry exact line + position
- [x] Page layout sketch with regions
- [x] Column spec (width, content, token)
- [x] Badge palette (6 labels)
- [x] Drilldown drawer (5 tabs)
- [x] Empty / loading / error states
- [x] Responsive breakpoints
- [x] Accessibility rules
- [x] Refresh UI freshness ladder
- [x] Filter persistence via URL
- [x] Compare-to-old toggle for shadow run
- [x] Anti-pattern compliance verified

**🟢 Phase 5 EXIT. Phase 6 (Red-Team) cleared.**
