# COMPONENT_RULES.md — Shared Component Contracts

> All pages **must** consume components from
> [`web/src/components/shared/`](../../web/src/components/shared/) and
> async / overlay primitives from
> [`web/src/components/ui/`](../../web/src/components/ui/).
>
> **Never create a page-level custom button, input, select, or pagination.**
> A new variant = a new prop on the existing shared component.

---

## The canonical shared component set

| Component | Purpose | Source |
|---|---|---|
| `AppButton` | All buttons everywhere | [`shared/AppButton.jsx`](../../web/src/components/shared/AppButton.jsx) |
| `AppInput` | All single-line text inputs | [`shared/AppInput.jsx`](../../web/src/components/shared/AppInput.jsx) |
| `AppDropdown` | All select / dropdown menus | [`shared/AppDropdown.jsx`](../../web/src/components/shared/AppDropdown.jsx) |
| `AppDatePicker` | All date / date-range inputs | [`shared/AppDatePicker.jsx`](../../web/src/components/shared/AppDatePicker.jsx) |
| `AppFilterBar` | Filter row at the top of list pages | [`shared/AppFilterBar.jsx`](../../web/src/components/shared/AppFilterBar.jsx) |
| `AppPagination` | All pagination | [`shared/AppPagination.jsx`](../../web/src/components/shared/AppPagination.jsx) |
| `AppDataTable` | All tables (auto-switches to cards on mobile) | [`shared/AppDataTable.jsx`](../../web/src/components/shared/AppDataTable.jsx) |
| `MobileDataCard` | The mobile variant rendered inside AppDataTable | [`shared/MobileDataCard.jsx`](../../web/src/components/shared/MobileDataCard.jsx) |
| `ResponsiveGrid` | Responsive grid (cards / KPIs) | [`shared/ResponsiveGrid.jsx`](../../web/src/components/shared/ResponsiveGrid.jsx) |
| `PageContainer` | Page wrapper providing padding + max-width | [`shared/PageContainer.jsx`](../../web/src/components/shared/PageContainer.jsx) |

Async / overlay primitives (legacy `ui/` folder — also shared):

| Component | Purpose | Source |
|---|---|---|
| `AsyncContentRegion` | Wraps any async content with loading/empty/error | [`ui/AsyncContentRegion.jsx`](../../web/src/components/ui/AsyncContentRegion.jsx) |
| `AsyncTableRegion` | Async wrapper specifically shaped for tables | [`ui/AsyncTableRegion.jsx`](../../web/src/components/ui/AsyncTableRegion.jsx) |
| `TableSkeleton` | Skeleton rows | [`ui/TableSkeleton.jsx`](../../web/src/components/ui/TableSkeleton.jsx) |
| `Pagination` (legacy) | Legacy — migrate to `AppPagination` | [`ui/Pagination.jsx`](../../web/src/components/ui/Pagination.jsx) |
| `DataTable` (legacy) | Legacy — migrate to `AppDataTable` | [`ui/DataTable.jsx`](../../web/src/components/ui/DataTable.jsx) |
| `Field` (legacy) | Legacy form field — migrate to `AppInput` | [`ui/Field.jsx`](../../web/src/components/ui/Field.jsx) |
| `SearchableSelect` | Typeahead select | [`ui/SearchableSelect.jsx`](../../web/src/components/ui/SearchableSelect.jsx) |
| `FormDrawer` | Side drawer for forms (mobile / tablet / overlay) | [`ui/FormDrawer.jsx`](../../web/src/components/ui/FormDrawer.jsx) |
| `ConfirmDialog` | Destructive action confirmation modal | [`ui/ConfirmDialog.jsx`](../../web/src/components/ui/ConfirmDialog.jsx) |
| `BulkUploadDialog` | CSV / spreadsheet bulk import | [`ui/BulkUploadDialog.jsx`](../../web/src/components/ui/BulkUploadDialog.jsx) |
| `OtpInput` | 6-digit OTP entry | [`ui/OtpInput.jsx`](../../web/src/components/ui/OtpInput.jsx) |
| `PasswordInput` | Password with show/hide | [`ui/PasswordInput.jsx`](../../web/src/components/ui/PasswordInput.jsx) |
| `DateDisplayField` | Read-only formatted date display | [`ui/DateDisplayField.jsx`](../../web/src/components/ui/DateDisplayField.jsx) |
| `Icons` | Centralised icon set | [`ui/Icons.jsx`](../../web/src/components/ui/Icons.jsx) |

App shell primitives:

| Component | Purpose | Source |
|---|---|---|
| `AppShell` | Authenticated app layout (sidebar + content) | [`AppShell.jsx`](../../web/src/components/AppShell.jsx) |
| `Sidebar` | Primary navigation | [`Sidebar.jsx`](../../web/src/components/Sidebar.jsx) |
| `AuthLayout` | Stage / glass card for auth pages | [`AuthLayout.jsx`](../../web/src/components/AuthLayout.jsx) |
| `Brand` | Sunaar wordmark (typography only) | [`Brand.jsx`](../../web/src/components/Brand.jsx) |
| `ProtectedRoute` | Auth + role gate | [`ProtectedRoute.jsx`](../../web/src/components/ProtectedRoute.jsx) |

---

## Universal contract — every shared component MUST have

Every shared component declares and handles:

1. **Variants** via a `variant` prop with documented allowed values.
2. **Size** via a `size` prop (`sm`, `md`, `lg`) where applicable.
3. **Disabled state** — visually distinct + non-interactive.
4. **Loading state** — for async actions (e.g., button shows spinner).
5. **Focus state** — visible focus ring using `--color-focus` (gold-600
   `#94681e`) with the `--color-focus-ring` halo (theme.css, both themes).
   Superseded by Pearl & Platinum (docs/implementation/OWNER_DECISIONS_2026-09-14.md,
   OQ-18): the old `--gold-glow` ring is a compatibility alias only; see
   [ACCESSIBILITY.md](ACCESSIBILITY.md) "Focus indicators".
6. **Hover state** — subtle elevation / color shift.
7. **Active / pressed state** — distinct from hover.
8. **Error state** — for inputs (red border + helper text).
9. **Empty state** — for tables / lists / dropdowns.
10. **Responsive behavior** — defined for mobile / tablet / desktop.
11. **Accessibility** — proper roles, ARIA, keyboard handling.
12. **All values from tokens** — never inline px / hex / rem.

If a component is missing any of these, **fix the component** — do not
fork a page-specific version.

---

## Toolbar Height Baseline

Branch `EntityToolbar` is the canonical height for list/report toolbars.
Search inputs, sort/filter triggers, reload/export/bulk/add buttons, and
compact report actions must use `--control-height-md` with the same visual
height across Branch, Stock, Sales, Organisation, and Payments pages. Use
`--control-height-lg` only for standalone form/date inputs where the extra
height is intentionally part of the workflow.

---

## AppButton

```jsx
<AppButton variant="primary" size="md" loading={isSaving} onClick={save}>
    Save
</AppButton>
```

- `variant`: `primary` (gold), `secondary` (ghost), `text`, `danger`,
  `success`
- `size`: `sm`, `md` (default), `lg`
- `loading`: boolean — shows spinner, disables clicks
- `disabled`: boolean
- `icon`: optional ReactNode (left)
- `iconRight`: optional ReactNode
- `type`: `button` (default), `submit`, `reset`
- `fullWidth`: boolean (used on mobile sticky CTAs)

**Rules:**
- Height comes from `--control-h` / `--control-h-sm`. Never hardcode.
- One primary button per viewport. (See [UX_RULES.md Law 2](UX_RULES.md#law-2--one-primary-action-per-viewport).)
- Loading state shows a spinner and prevents double-submit.

---

## AppInput

```jsx
<AppInput
    label="Customer name"
    value={name}
    onChange={setName}
    error={errors.name}
    helper="Full legal name"
    placeholder="e.g., Anita Verma"
/>
```

- `label`: above the input
- `helper`: below the input, neutral color
- `error`: below the input, red — overrides helper visually
- `prefix` / `suffix`: text or icon adornment (e.g., `₹`)
- `type`: `text` (default), `email`, `tel`, `number`, etc.
- `disabled`, `readOnly`, `autoFocus`

**Rules:**
- Label is **always above** on mobile. Inline labels forbidden on mobile.
- Error message replaces helper, doesn't stack.
- Numeric inputs use `inputMode="numeric"` for mobile keyboards.

---

## AppDropdown

```jsx
<AppDropdown
    label="Branch"
    value={branchId}
    onChange={setBranchId}
    options={[{ value: 'BR1', label: 'Mumbai Flagship' }, ...]}
    placeholder="Select branch"
    searchable
/>
```

- `searchable`: enables typeahead filter inside menu
- `clearable`: shows a × to reset
- `multiple`: allow multi-select with chips

**Rules:**
- Menu closes on `Esc` and on outside click.
- Keyboard: ↑/↓ moves selection, Enter selects, type-ahead jumps.
- No raw `<select>` anywhere in the app.

For typeahead-only / async-loaded options, use `SearchableSelect`.

---

## AppDatePicker

- `mode`: `single` (default), `range`
- `min` / `max`: date boundaries
- `presets`: array like `[{ label: 'This Month', start, end }, ...]`
- Returns ISO strings to `onChange`.

**Rules:**
- On mobile, opens a fullscreen modal with a wheel / calendar — not a
  floating popover.
- Presets are required on dashboards (Today / This Week / This Month /
  This Quarter / This Year / Custom).
- Date format displayed: `DD MMM YYYY` (e.g., `19 May 2026`).

---

## AppFilterBar

The horizontal bar at the top of list pages. On mobile, contents move
into a drawer; the filter bar shows active filter chips instead.

```jsx
<AppFilterBar
    onClear={resetFilters}
    activeCount={activeFilterCount}
>
    <AppDatePicker ... />
    <AppDropdown ... />
    <AppInput placeholder="Search…" prefix={<SearchIcon/>} />
</AppFilterBar>
```

**Rules:**
- Sticks to top of content area on scroll (sticky position).
- "Clear all" button visible when 2+ filters active.
- Mobile: collapses to chip row + "Filters" button.

---

## AppPagination

The canonical footer for paginated operational lists (see
[LAYOUT_ENGINE.md pagination footer](LAYOUT_ENGINE.md#pagination-footer-strategy)).
Attached styling is the default. Render it directly below the table / list
inside the same surface; `attached={false}` is reserved for an explicitly
approved non-operational standalone use.

```jsx
<AppPagination
    page={page}
    pageCount={pageCount}
    totalRecords={totalRecords}
    onChange={setPage}
    loading={isFetching}
/>
```

Visible contract on every breakpoint:

```
Total pages: 17 | Records: 250       |‹  ‹  Page 1  ›  ›|
```

**Rules:**
- Left summary copy is exactly `Total pages: N | Records: N`.
- Right controls are exactly first, previous, `Page N`, next, last.
- `Page N` is a current-page label, not a numbered-page strip or jump
  control.
- Operational lists use a fixed **15 records per page**. There is no
  page-size selector inside or outside this component.
- Numbered buttons and ellipsis pagination are forbidden.
- First / previous disable on page 1; next / last disable on the final
  page. All navigation disables while a new page is loading.
- Render the footer below and attached to its table / list; never put it
  in a section header, toolbar, or detached card.
- Use one DOM tree at all breakpoints. CSS may reflow the summary and
  controls, but mobile must retain the same information and five-control
  sequence.
- Every mobile navigation target is at least 44px (`--touch-target`),
  and the footer must fit without body-level or footer-level horizontal
  scrolling.
- The wrapper is a `<nav aria-label="Pagination">`; icon-only controls
  have explicit first / previous / next / last page accessible labels,
  and the current-page label is announced when it changes.
- Lookup / dropdown result sets and intentionally bounded top-N analytics
  widgets are excluded; they do not receive this footer merely to satisfy
  the 15-record operational-list rule.

---

## AppDataTable

The canonical table. Auto-switches to `MobileDataCard` stack below 768px.

```jsx
<AppDataTable
    columns={[
        { key: 'name', label: 'Name', width: 'minmax(140px, 1fr)' },
        { key: 'amount', label: 'Amount', align: 'right', format: fmtINR },
        ...
    ]}
    rows={data}
    loading={isLoading}
    pagination={{
        page,
        pageCount,
        totalRecords,
        onChange: setPage,
        loading: isFetching,
        ariaLabel: 'Records pagination',
    }}
    empty={<EmptyState .../>}
    onRowClick={openDetail}
    expanded={expandedIds}
    onExpandedChange={setExpandedIds}
    renderExpandedRow={(row) => <CustomerProfile customerId={row.id} />}
    expandLabel={(row) => `${row.name} profile`}
    stickyHeader
    showFooter
    footerTotals={{ amount: totalAmount }}
/>
```

**Rules:**
- Column widths use `minmax()` — never fixed px.
- `align` defaults to `left`; use `right` for numeric, `center`
  sparingly (status icons only).
- Loading state renders `TableSkeleton` **inside** the same container.
- Empty state renders inside the same container (no layout jump).
- `stickyHeader`: header stays visible on vertical scroll.
- `showFooter` + `footerTotals`: TOTAL row at bottom (required on
  dashboards).
- Long text in cells uses `text-overflow: ellipsis` + tooltip.
- Right-edge gradient on tablet to indicate horizontal scroll.

### Expandable-row contract

Use the shared expansion contract when an operational row needs lazy detail;
never fork a page-specific table or make the entire table row behave like a
button.

- `renderExpandedRow(row, index)`: enables expansion and renders the detail
  region only while that row is open. Lazy data hooks belong in the mounted
  detail component so collapsed rows do not fetch.
- `expanded`: optional controlled `Set` or array of values returned by
  `getRowId`. Omit it for internal state.
- `defaultExpanded`: initial IDs for uncontrolled use.
- `onExpandedChange(nextSet, meta)`: receives the complete next `Set` and
  `{ row, index, id, expanded }` after a toggle.
- `isRowExpandable(row, index)`: disables the disclosure for rows without
  detail.
- `expandLabel`: string or `(row, isExpanded) => string`, used in the
  disclosure button and detail-region accessible names.

The component owns the disclosure button, `aria-expanded`, `aria-controls`,
desktop detail row, and attached mobile detail panel. Keep expansion state
controlled when changing pages or filters must collapse open records. Expanded
content must define its own loading / empty / error states without changing the
outer table height.

---

## ResponsiveGrid

Used for card grids, KPI grids, photo grids.

```jsx
<ResponsiveGrid minColWidth="var(--cols-kpi-min)" gap="var(--grid-gap)">
    {kpis.map(k => <KpiCard {...k} />)}
</ResponsiveGrid>
```

- Implements `repeat(auto-fit, minmax(min, 1fr))` — never hardcoded
  column counts.
- Use the right token for min-width:
  - `--cols-kpi-min` (13.5rem) for KPIs
  - `--cols-card-min` (17rem) for general cards

---

## PageContainer

Wraps every authenticated page. Applies:
- `padding: var(--page-pad-y) var(--page-pad-x)`
- `max-width: var(--content-max)`
- `margin: 0 auto`

```jsx
<PageContainer>
    <PageHeader title="Sales Dashboard" />
    <SectionA />
    <SectionB />
</PageContainer>
```

**Rule:** Never apply page-level padding manually. Use `PageContainer`.

---

## FormDrawer

For forms that open as a side drawer (create / edit flows).

- Width: `var(--drawer-w-responsive)` (30rem) on tablet+.
- Fullscreen on mobile.
- `Esc` and backdrop click close it (unless dirty — then confirm).
- Drawer has its own scroll; backdrop dims with `--z-scrim`.

---

## ConfirmDialog

For destructive actions.

```jsx
<ConfirmDialog
    open={isDeleting}
    title="Delete branch?"
    description={`This will remove "${branch.name}". This cannot be undone.`}
    confirmLabel="Delete"
    confirmVariant="danger"
    onConfirm={doDelete}
    onCancel={() => setIsDeleting(false)}
/>
```

**Rules:**
- Always include the **entity name** in the description.
- Destructive confirm button is `danger` variant (ruby red).
- Cancel is always present and is the default focus target.

---

## When you think you need a new component

99% of the time, you don't. Walk through this:

1. Is it a button? → use `AppButton`. New variant? Add a prop.
2. Is it a select? → use `AppDropdown` or `SearchableSelect`.
3. Is it a date input? → use `AppDatePicker`.
4. Is it a table? → use `AppDataTable`.
5. Is it a list of cards? → use `ResponsiveGrid` + a small card
   component scoped to the page.
6. Is it page-specific content (a chart, a KPI tile, a custom row)?
   → fine to create a **page-local** display component (e.g.,
   `pages/sales/components/SalesTrendCard.jsx`) **as long as** it
   internally uses shared components for any standard control.

The 1% case where a **new shared component** is justified:

- It will be used on **3+ pages**.
- It cannot reasonably be a prop on an existing shared component.
- The user has approved the addition.

If those three conditions aren't all true, **don't add it**.
