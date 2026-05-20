# LAYOUT_ENGINE.md — Grid & Page Structure

> The layout system answers: **where does content go, and how does it
> change per breakpoint?** Use this file for page-level structure,
> grids, content widths, and overflow strategy.

---

## Page anatomy

Every authenticated page is composed of these regions, in order:

```
┌─────────────────────────────────────────────────────────┐
│ PageContainer (padding + max-width)                     │
│                                                          │
│   PageHeader   ← title + breadcrumbs + page actions     │
│   ─────────                                              │
│   AppFilterBar (sticky)    ← list pages only             │
│   ─────────                                              │
│   Section 1    ← KPIs / hero metrics (dashboards)        │
│   Section 2    ← table / cards / form                    │
│   …                                                      │
│   AppPagination  ← list pages only                       │
└─────────────────────────────────────────────────────────┘
```

The shell sits **outside** PageContainer — sidebar at left, optional
top bar above. Pages don't render the shell; they're nested inside it
via React Router.

---

## Grid system

Sunaar uses **CSS Grid + Flexbox**, no library. Always `repeat(auto-fit,
minmax(min, 1fr))` for responsive grids — never hardcoded column counts.

### KPI grid

```jsx
<ResponsiveGrid minColWidth="var(--cols-kpi-min)" gap="var(--grid-gap)">
    <KpiCard ... />
    ...
</ResponsiveGrid>
```

- Min column width: `--cols-kpi-min` (13.5rem ≈ 216px)
- Gap: `--grid-gap` (1rem ≈ 16px)
- Auto-wraps based on viewport — typically 2 cols mobile, 3 tablet,
  4–6 desktop.

### Card grid

```jsx
<ResponsiveGrid minColWidth="var(--cols-card-min)" gap="var(--grid-gap)">
    <ProductCard ... />
    ...
</ResponsiveGrid>
```

- Min column width: `--cols-card-min` (17rem ≈ 272px)

### Form grid

Two-column form on tablet+, single column on mobile:

```css
.form-grid {
    display: grid;
    grid-template-columns: 1fr;
    gap: var(--grid-gap);
}
@media (min-width: 768px) {
    .form-grid {
        grid-template-columns: 1fr 1fr;
    }
}
```

Full-width fields (long names, descriptions) span both columns:

```jsx
<AppInput style={{ gridColumn: '1 / -1' }} ... />
```

---

## Spacing rhythm

Vertical rhythm is enforced by these tokens — never deviate:

| Between | Token | Value |
|---|---|---|
| Page top edge → first element | `--page-pad-y` | 1.5rem |
| Section → next section | `--section-gap` | 1.25rem |
| Within a card | `--card-pad` | 1.5rem |
| Compact card | `--card-pad-sm` | 1rem |
| Grid items | `--grid-gap` | 1rem |
| Inline controls | `--control-gap` | 0.75rem |

**Anti-pattern:** custom `margin-top: 17px` between two sections.
Always use a token or a layout primitive.

---

## Content widths

| Container | Token | Value |
|---|---|---|
| Page content max | `--content-max` | 112rem (1792px) |
| Form drawer | `--drawer-w-responsive` | 30rem |
| Modal | `--modal-w` | 34rem |
| Table min content | `--table-min` | 48rem |
| Table min wide content | `--table-min-wide` | 64rem |

Pages do **not** stretch beyond `--content-max` — content centers
horizontally on ultra-wide screens.

---

## Z-index hierarchy

```css
--z-header:   200;   /* top app bar (if used) */
--z-dropdown: 1200;  /* AppDropdown menus, tooltips */
--z-scrim:    1400;  /* modal / drawer backdrop */
--z-drawer:   1450;  /* FormDrawer */
--z-modal:    1500;  /* ConfirmDialog, BulkUploadDialog, AppDatePicker fullscreen */
```

**Rule:** Modal beats drawer. Drawer beats dropdown. Dropdown beats
scrim. Scrim beats header. Header beats body content.

Never introduce a new z-index value — reuse these.

---

## Pagination ellipsis strategy

Implemented in [`shared/AppPagination.jsx`](../../web/src/components/shared/AppPagination.jsx).

### Desktop (≥ 768px)

```
‹  1  …  4  5  [6]  7  8  …  99  ›
```

Rules:
- Always show first and last page.
- Show 2 pages on each side of current (sibling count = 2).
- Insert `…` when the gap > 1.
- Current page is highlighted (gold fill).
- `‹` / `›` are prev/next, disabled at boundaries.

Edge cases:
- ≤ 7 total pages: render all numbers, no ellipsis.
- Current ≤ 4: `1 2 3 4 5 … 99`
- Current ≥ N−3: `1 … 95 96 97 98 99`
- Total pages = 1: hide the pagination entirely.

### Mobile (< 768px)

```
‹  Prev  |  6 / 99  |  Next  ›
```

- Just prev / next + current/total summary.
- Tap "6 / 99" → opens a small popover with a "Go to page" input
  (optional).

**Never** render `[1][2][3]…[99]` with all numbers. That's broken.

---

## Table overflow strategy

| Breakpoint | Strategy |
|---|---|
| < 768 | Switch to `MobileDataCard` stack (no table at all) |
| 768 – 1024 | Render table inside scoped horizontal scroll container with `min-width: var(--table-min)`. Show subtle right-edge gradient indicating scrollable. |
| > 1024 | Full-width table. Use `minmax()` column widths so it adapts. |

**Body-level horizontal scroll is forbidden.** Always scope to a wrapper.

---

## Sticky elements

Allowed sticky elements:

- `AppFilterBar` at top of content area (sticks below page header)
- Table header (via `stickyHeader` prop on `AppDataTable`)
- Mobile sticky primary action at viewport bottom
- Sidebar (always fixed on desktop)

Forbidden:
- Sticky decorative banners
- Sticky chat / help bubbles in the middle of viewport
- Multiple competing sticky elements that stack and eat viewport
  (no more than 2 stickies at once)

---

## Loading / skeleton placement

Skeletons render **inside the same container** that will hold the
content. Never replace the container with a "Loading…" centered overlay
that resizes the layout.

See [STATE_PATTERNS.md](STATE_PATTERNS.md) for skeleton specs.

---

## Print / export layout

Tables and dashboards may be exported (PDF, image). Layout rules:

- Print stylesheet hides the sidebar and filter bar.
- Page header retains the title + the active filters as text below.
- Tables expand to full width, no horizontal scroll.
- Pagination is hidden in print (export expects all data inline).
- Color is preserved (not converted to grayscale) unless explicitly
  requested.

These are not implemented yet — when implementing, follow these rules.

---

## Anti-patterns

- ❌ Hardcoded `grid-template-columns: repeat(4, 1fr)` — use auto-fit.
- ❌ Margins everywhere instead of grid `gap`.
- ❌ Fixed pixel widths on table columns.
- ❌ `position: absolute` to lay out body content (only for overlays /
  decorations).
- ❌ `vh` / `vw` units for spacing (use `--page-pad-*` tokens).
- ❌ `z-index: 9999` — use the scale.
- ❌ Page-level padding applied inside pages instead of `PageContainer`.
