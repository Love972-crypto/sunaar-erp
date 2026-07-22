# RESPONSIVE_RULES.md — Responsive Intelligence

> **Responsive is a redesign, not a compression.**
> Each breakpoint is its own interaction model. Stop using `flex-wrap`
> as the responsive strategy.

---

## Breakpoints (from `responsive-system.css`)

```css
--bp-mobile-max:   767px;   /* phones */
--bp-tablet-min:   768px;
--bp-tablet-max:   1024px;  /* tablets, foldables, narrow desktops */
--bp-desktop-min:  1025px;  /* desktops, large screens */
```

**Test viewports for every UI change:**
- `360` — small Android
- `390` — iPhone 14
- `430` — iPhone 14 Pro Max
- `768` — iPad portrait
- `1024` — iPad landscape / narrow desktop
- `1280` — common laptop
- `1440` — large laptop / monitor

If your screen breaks at any of these, the change is **not done**.

---

## Tier 1 — Compact (< 768px) — Mobile

Showroom users on phones do **focused tasks**: check today's sales,
look up a stock item, approve a record. They are **not multitasking**.

### Layout rules

- **Vertical flow.** Everything stacks. No multi-column layouts except
  KPI grids that snap to 2 columns max.
- **One primary action per viewport.** Sticky at bottom if the screen
  has long content above.
- **Thumb-reach zone** — primary actions in the bottom 1/3 of viewport,
  navigation in top or bottom (not middle).
- **No horizontal scrolling** for body content. Scoped table scroll is
  OK if the table is wrapped in a clearly-scrolled container with
  visual affordance.

### Filter pattern

**Filters live in a drawer, not stacked vertically on the page.**

```
[Page title]                                    [⟲ Filters]
─────────────────────────────────────────────────────────────
[Active filter chips: "This Month" × | "BR1" × | "Gold" ×]
─────────────────────────────────────────────────────────────
[Data — MobileDataCard stack]
```

- Tap "Filters" → opens bottom drawer with all controls.
- Active filters shown as removable chips below the title.
- "Clear all" button if 2+ filters active.

**Never** stack 5 dropdowns vertically on a mobile screen. That's an
emergency layout, not a design.

### Tables become cards

`AppDataTable` automatically switches to `MobileDataCard` stack below
768px. Each row becomes a card with:

- 1–2 primary fields prominent
- 2–4 secondary fields below in a compact grid
- Tap → drill-down / open detail / open action sheet
- Optional swipe gestures for primary actions (delete, mark, etc.)

### Navigation

- Sidebar collapses to a hamburger that opens a left drawer.
- Bottom tab bar is acceptable for top-level sections (Stock / Sales /
  Reports) if cognitive load is low.
- Back chevron at top-left on detail pages — always returns to the
  parent list, never to the dashboard.

### Forms

- Single column always.
- Long labels above input, not beside.
- Label + helper + error stacked (no inline).
- Date picker uses native iOS-style wheel or fullscreen modal.
- Submit button is full-width and sticky at bottom (not floating
  somewhere inside the form).

### Type scale on mobile

The token scale doesn't shrink — but be careful with:
- `--fs-display` (40px) → use sparingly, may need to swap to
  `--fs-page-title` on mobile via media query.
- `--fs-page-title` (36px) is fine if the title is short.
- Long titles must `line-clamp: 2`.

---

## Tier 2 — Medium (768 – 1024px) — Tablet / Foldables

The hybrid zone. Use it intelligently — don't just blow mobile up or
shrink desktop down.

### Layout rules

- **2–3 columns** where it helps (KPI grids, card grids).
- **Filters back on the page** as horizontal bar at top — but if there
  are >5 filters, keep them in a drawer with a "+ More filters" button.
- **Tables visible** but with min-width — wrap in scoped horizontal
  scroll container with `--table-min` enforced. Show a subtle right-
  edge gradient indicating scrollable.
- **Sidebar** can be a permanent narrow rail (icons only) or stay
  hidden behind hamburger — both acceptable depending on density.

### Don't do

- Don't render every desktop feature compressed into a tablet width.
  Choose what matters.
- Don't keep mobile bottom tabs *and* a sidebar simultaneously. Pick one.

---

## Tier 3 — Expanded (> 1024px) — Desktop

The primary user environment. Owners and managers spend hours here.

### Layout rules

- **Density is acceptable** — even desired. Showroom owners want more
  visible data, not whitespace.
- **Multitasking** — side panels, expandable rows, sticky filters at
  top, persistent sidebar.
- **Visible information > clicking** — operational lists show the fixed
  15-record page, not 5 rows with a "Load more."
- **Keyboard-first** — every primary flow works without mouse. See
  [UX_RULES.md Law 8](UX_RULES.md#law-8--keyboard-is-a-first-class-input).

### Layout structure

```
┌─Sidebar──┬──────────────────────────────────────────────┐
│          │  [Page title]              [Actions: + New]  │
│  Stock   │  ────────────────────────────────────────    │
│  Sales   │  [Filter bar: Date | Branch | Cat | Search]  │
│  Org     │  ────────────────────────────────────────    │
│  Reports │  [Table — dense, full width]                 │
│          │                                              │
│          │  ────────────────────────────────────────    │
│          │  [Total pages: 17 | Records: 250] [|‹ ‹ Page 1 › ›|] │
└──────────┴──────────────────────────────────────────────┘
```

### Don't do

- Don't add 200px of empty space on either side of content — fill the
  viewport up to `--content-max`.
- Don't replicate the mobile vertical flow on desktop — that wastes the
  screen.
- Don't hide filters behind a drawer on desktop — show them inline.

---

## Tier 4 — Ultra-wide (> 1440px) — Power users

Same as Tier 3 but content centered at `--content-max` (112rem). No
new layouts; just respect the max width so reading distance stays sane.

Optional: multi-panel split-views for power workflows (e.g., a
spreadsheet-like editor with side-by-side detail).

---

## Touch targets

- **Minimum 44 × 44 px** for any tappable element on mobile (use
  `--touch-target`).
- Spacing **between** adjacent targets must be ≥ 8px to avoid mis-taps.
- Icon-only buttons must have a 44px hit zone even if the icon is
  smaller — use padding.

### Pagination footer

- The canonical footer uses the same DOM tree and control order at
  every breakpoint: left `Total pages: N | Records: N`; right first,
  previous, `Page N`, next, last.
- It remains attached directly below its table / list. On compact widths,
  reflow the summary and controls within that footer instead of moving a
  pager elsewhere on the page.
- Every navigation control keeps a minimum 44px hit target on mobile.
- The footer must fit at 360px without body-level or footer-level
  horizontal scrolling. It may use two rows when needed, while preserving
  the same reading and tab order.
- Operational lists remain fixed at 15 records per page on mobile,
  tablet, and desktop. Never reveal a page-size selector at a breakpoint.

---

## Overflow behavior

| Content | Mobile | Tablet | Desktop |
|---|---|---|---|
| Table rows | → MobileDataCard | scoped scroll | full-width |
| Long titles | `line-clamp: 2` | `line-clamp: 2` | truncate + tooltip |
| Form fields | full-width single col | grouped pairs | grouped pairs / wider |
| Filter bar | drawer | inline (with overflow drawer if >5) | inline |
| Pagination | Same footer; may reflow to 2 rows | Same footer | Same footer |
| Nav | hamburger drawer | rail OR drawer | persistent sidebar |

---

## Anti-patterns

- ❌ `flex-wrap: wrap` as the only responsive strategy
- ❌ Vertical filter stack on mobile (5 dropdowns one above another)
- ❌ Horizontal page scroll on mobile (except scoped containers)
- ❌ Hiding the primary action above the fold on mobile
- ❌ Showing 5 KPI cards in one row on mobile (forces shrinking text)
- ❌ Same exact desktop layout on mobile with smaller fonts
- ❌ Mobile-first that ignores desktop density (resulting in airy
  whitespace-heavy desktop)
- ❌ Different paddings at different breakpoints without using tokens
- ❌ Fixed pixel widths that break on iPhone SE (360px)

---

## Validation checklist

Before claiming a responsive change is done:

```
[ ] Tested at 360, 390, 430, 768, 1024, 1280, 1440
[ ] No horizontal page scroll at any breakpoint
[ ] Primary action visible without scrolling at 360 (sticky if needed)
[ ] Filter pattern correct per breakpoint (drawer / inline)
[ ] Touch targets ≥ 44px on mobile
[ ] Long titles truncate or line-clamp gracefully
[ ] Tables → MobileDataCard at < 768
[ ] Pagination uses one DOM tree, 44px mobile targets, and no overflow
[ ] Sidebar collapses appropriately
[ ] No layout shift when data loads (skeleton in place)
```
