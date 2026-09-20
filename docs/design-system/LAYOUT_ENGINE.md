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
│   AppFilterBar (sticky)    ← list pages, + target Month  │
│   ─────────                                              │
│   Section 1    ← KPIs / hero metrics (dashboards)        │
│   Section 2    ← table / cards / form                    │
│   …                                                      │
│   AppPagination  ← attached below list / table           │
└─────────────────────────────────────────────────────────┘
```

The shell sits **outside** PageContainer — sidebar at left, optional
top bar above. Pages don't render the shell; they're nested inside it
via React Router.

`AppFilterBar` is not only a list-page component any more. Since U225 the
target pages' toolbar Month filter (`web/src/pages/targets/TargetMonthFilter.jsx`)
uses it too: the field is inline from 768px up and becomes a phone filter
drawer below that, so the achievement and editor pages get the same 44px
control and the same "apply / clear" behaviour as a list page's filters.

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

## Pagination footer strategy

Implemented in [`shared/AppPagination.jsx`](../../web/src/components/shared/AppPagination.jsx).

The screenshot-style footer is the single pagination layout at every
breakpoint:

```
Total pages: 17 | Records: 250       |‹  ‹  Page 1  ›  ›|
```

Rules:
- The left region is exactly `Total pages: N | Records: N`.
- The right region is exactly first, previous, `Page N`, next, last.
- Attach the footer to the bottom edge of the table / list surface,
  immediately after its final data, loading, empty, or error region. It
  never belongs in the page header, section header, or filter toolbar.
- Operational lists use a fixed page size of **15 records**. Do not add
  a rows-per-page / page-size selector.
- Do not render individual page-number buttons, numbered strips,
  ellipsis, or a go-to-page input.
- First / previous are disabled on page 1. Next / last are disabled on
  the final page. All five positions remain present so the footer does
  not shift between pages.
- Keep one semantic DOM tree at every breakpoint. Responsive CSS may
  move the summary above the controls, but must not replace, hide, or
  reorder the controls.
- On mobile, each navigation target is at least 44px and the complete
  footer fits without horizontal overflow.

Edge cases:
- One-page results still show the footer so the total record count and
  attached layout remain stable; all navigation controls are disabled.
- Zero-result operational lists keep their defined empty-state container
  and attached footer. It reads `Total pages: 0 | Records: 0`, and every
  navigation control is disabled.
- Lookup / dropdown results and deliberately bounded top-N analytics
  widgets are not operational lists and are excluded from this footer.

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
