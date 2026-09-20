# Shared Frontend Components

See [`../../../../docs/DESIGN_SYSTEM.md`](../../../../docs/DESIGN_SYSTEM.md) for the
product-level design system. These wrappers are the implementation entry point
for new and migrated screens.

Use these wrappers for new and migrated pages before creating page-specific controls.

- `AppButton`: all buttons, including loading states.
- `AppInput`: text, email, number, and password fields with label, hint, and error slots.
- `AppDropdown`: searchable single or multiple select.
- `AppDatePicker`: token-backed date field wrapper. Props: `label`, `value`,
  `onChange`, `min`, `max`, `disabled`, `id`, `error`, `hint` (or `helper`),
  `className`, `aria-describedby`, and `placeholder`. `placeholder` names the
  empty state explicitly; left out, DateDisplayField reads its own ancestors and
  shows "Any day" inside a filter bar, entity filter or search region and
  "Choose a date" anywhere else.
- `AppDataTable`: table entry point with loading, empty, error, and retry contract.
- `AppPagination`: canonical attached fixed-page-size footer with total-pages,
  records, first, previous, current-page, next, and last controls.
- `AppFilterBar`: desktop inline filters and mobile drawer filters.
- `MetricSplit`: compact labelled values for proportions; colour may support
  the digits but never replace them.
- `MobileDataCard`: mobile card representation for data rows.
- `PageContainer` and `ResponsiveGrid`: page shell and responsive layout primitives.

## Component contracts

Each contract below summarises the component's header comment. If the source
comment and this file disagree, the source wins; update this file to match.

### SectionCard (`SectionCard.jsx`)

The collapsible section wrapper for every report page. Each card owns its
loading, error, empty and stale state (owner decision OQ-18), so one slow or
failed section never blanks its siblings. The header (title, sub, right tools)
stays visible in every state; only the body changes.

State precedence: **error > loading > empty > content**.

| State | When | Props |
|---|---|---|
| error | The load failed and there is nothing to show. A danger-toned `role="alert"` block with a Try again button. It never looks like the empty state. | `error` (boolean or message), `errorTitle` (default "Could not load this section"), `errorMessage`, `onRetry`, `retryLabel` (default "Try again"), `retrying` |
| loading | First load, no data yet. A layout-matched skeleton; the card sets `aria-busy`. | `loading`, `skeleton` (a node), otherwise `skeletonRows` placeholder lines |
| empty | Loaded with nothing to show. A quiet `role="status"` block. | `empty`, `emptyTitle` (default "Nothing to show"), `emptyMessage`, `emptyAction` |
| content | `children`. With `backgroundError`, a `role="status"` note above the content says the refresh failed and when the shown data is from, with Try again; the content stays visible. | `backgroundError`, `backgroundErrorMessage` (replaces the copy), `updatedAt` (shown as HH:MM IST) |

Accessible name: `ariaLabel` wins, and a string title is used as-is. A JSX
title is never turned into an `aria-label` string (that would name the region
"[object Object]"); the region is labelled by the rendered title text instead.

The open state is uncontrolled (`defaultOpen`) unless `open` is passed. Then
the header toggle calls `onOpenChange(!open)`. `id` is set on the card body;
the `sub` line is in the header.

The state props line up with `useApiQuery`:

```jsx
<SectionCard
    loading={q.loading} error={q.error} backgroundError={q.backgroundError}
    updatedAt={q.updatedAt} onRetry={q.refetch} retrying={q.isFetching}
/>
```

### KpiCard (`KpiCard.jsx`)

The single KPI card for the whole app.

- `value`: `null` or `undefined` renders "No data"; a real 0 renders 0.
- `loading`: the first load, before there is a value. The label and icon
  stay, the value and sub-line become placeholders at their loaded size, and
  the card sets `aria-busy`. Only this card waits; sibling cards are untouched.
- `accent`: the semantic colour of the icon chip: `neutral` (default),
  `success`, `warning`, `danger` or `info`. Totals, counts and averages are
  neutral. Use success, warning and danger only for a KPI that is itself a
  health state. Legacy names remain aliases: `violet` and `indigo` → neutral,
  `emerald` and `teal` → success, `blue` and `cyan` → info, `amber` → warning,
  `rose` → danger.
- `deltas`: an array of `{ value, label, title? }` growth pills (▲/▼). An
  unknown value renders no pill.
- `deltaTitle`: the basis of the pills, as a string or
  `(delta, index) => string`. It is the pill tooltip, and screen readers read
  it too. A delta's own `title` wins.
- `title` is the value's hover tooltip, for example the exact ₹ figure. `sub`
  is the small muted line. Other props, such as `data-*`, are passed to the
  card element.
- `subTone`: the sub-line's tone, mirroring `SectionCard`'s. `provenance` makes
  it ice-blue (`.kpi__sub--provenance`, `var(--color-provenance)`) for a scope,
  an as-of time or a source. Any other value keeps the muted default, which is
  what an ordering or a rule (for example "Due on the day only") should use.

### SelectableKpi (`SelectableKpi.jsx`)

Makes one `KpiCard` a control — a filter tile, a tab over a list or a drill
link — without a second KPI card. The card goes inside as children.

- `selected`: the filter or tab this card stands for is applied. Rendered as a
  stronger border plus an inset bar (`.kpi-select.is-on` in `kpi.css`).
- `onSelect`: the click handler of the button.
- `to`: render a router `Link` (a drill-down) instead of a button. A link has no
  selected state of its own.
- `role`: `'tab'` for a tab strip — the caller then passes `aria-selected` and no
  `aria-pressed` is added. Otherwise the button announces
  `aria-pressed={selected}`.
- `disabled` with `disabledReason`: the card cannot be chosen (for example a
  type that is not configured). The reason becomes the tooltip and is read after
  the accessible name, so a disabled tile always says why.

Any other prop (`aria-label`, `aria-controls`, `id`, …) reaches the element.
Styles are `.kpi-select` in `kpi.css`: token-only and unscoped.

### AppCheckbox (`AppCheckbox.jsx`)

The one checkbox. The root element always carries `.app-checkbox`.

- `checked`, `onChange(checked, event)`, `disabled`.
- `indeterminate`: a DOM property only, so it is applied through the input's
  ref and re-applied after every render (a click clears the flag).
- `label`: the visible text. The default form is a `<label>` wrapping the input,
  and that label is the hit area, so below the phone breakpoint it is at least
  44x44px while the box itself stays small.
- `inline`: renders only the styled input. Use it **only** inside something that
  is already a clickable label, such as a showroom card, so one label is never
  nested in another; the enclosing label then provides the hit area.
- `aria-label` (needed when there is no visible label), `className` and every
  other prop land on the input.

### DisclosureButton (`DisclosureButton.jsx`)

The shared head that opens and closes a region: a real
`<button type="button">`.

- `expanded` → `aria-expanded`. Left `undefined` or `null` the attribute is not
  rendered at all, so a head with nothing to disclose (the ledger anomalies card
  with no issues) is a plain button rather than a collapsed disclosure.
- `controls` → `aria-controls`, the id of the region it toggles.
- Children render directly inside the button, with no label wrapper, so a
  CSS-grid head keeps its grid items as direct children.
- The page's own `className` sets layout and look; `.app-disclosure` in
  `shared.css` only resets the native button and adds the focus ring, at zero
  specificity.

### PageContainer heading rule (`PageContainer.jsx`)

Every page has exactly one `h1`.

- If the page sets a topbar title (`usePageHeaderSet`), AppShell renders the
  `h1`, so the PageContainer title renders as an `h2`.
- If there is no topbar title (or no shell at all), the PageContainer title
  is the page `h1`.
- `headingLevel={1}` or `headingLevel={2}` overrides the choice.

The level updates in the same render as the topbar, so a page never has two
`h1`s or none, even for a moment. PageContainer renders a `div` by default,
because AppShell already renders the single `<main id="main-content">`.

### FormDrawer (`../ui/FormDrawer.jsx`)

The one side drawer for create and edit forms.

- `isDirty`: true while the form holds edits that closing would lose. Escape,
  the scrim and the header close button then open a nested ConfirmDialog
  (danger tone) instead of closing. "Keep editing" returns to the drawer with
  every input intact; "Discard" closes it through `onClose`.
- `discardTitle` (default "Discard unsaved changes?"), `discardMessage`,
  `discardConfirmLabel` and `discardCancelLabel` set the dialog copy.
- `busy` blocks every way of closing while a save is in flight.
- `footer` may be a node or a render function `({ requestClose, busy })`, so a
  Cancel button goes through the same guard as Escape and the scrim.

`window.confirm` is forbidden in this app. Pass `isDirty` (or use
ConfirmDialog) instead of writing a native close prompt.

### BulkActionBar (`BulkActionBar.jsx`)

The sticky action shelf shown while at least one row is selected. Every
action renders as the shared AppButton in its `variant`: `primary`,
`secondary` (default), `danger` or `ghost`. So loading keeps the label width,
shows the spinner, sets `aria-busy` and disables the button, and on mobile
each action gets the 44px touch target.

### AppDataTable `stickyActions` (`AppDataTable.jsx`)

Wide desktop tables keep the row actions visible. With `stickyActions`, the
ACTIONS column sticks to the inline end of the horizontal scroll area on a
surface background. When the table is also expandable, the Details toggle
joins that sticky column instead of scrolling away in its own DETAIL column.
Mobile cards are unaffected. It applies only when `actions` is passed.

### useApiQuery and useApiQueries (`../../hooks/useApiQuery.js`)

`useApiQuery(key, fetcher, options)` returns `{ data, loading, error,
backgroundError, refreshError, updatedAt, errorUpdatedAt, isFetching,
refetch }`.

- `data` is `null` until the first success, then the last successful value.
  It is not cleared during a background refetch, so a `!data` "no invented
  zeros" gate stays correct.
- `loading` is true only when there is no cached data yet.
- `error` is a load failure only (no data to show). `backgroundError` is a
  failed refresh while the cached data stays visible.
- `updatedAt` is when the shown data was last fetched successfully (epoch ms),
  or `null` before the first success. `errorUpdatedAt` is when the latest
  failure happened. Pages render them as "Updated HH:MM IST" and, together
  with `backgroundError`, as "Refresh failed · showing data from HH:MM".

`useApiQueries(descriptors, shared)` returns one shared gate: `{ results,
loading, error, backgroundError, isFetching, updatedAt, updatedAts,
refetchAll }`. `loading` is true while any query has no cached data.
`updatedAt` is the latest success across the queries, and `updatedAts` keeps
each query's own time for pages whose sections load independently.

### formatPctKnown (`../../utils/numberFormat.js`)

A zero-preserving percentage, for figures where a real 0% must look different
from missing data:

- `null`, `undefined`, `''` or a non-number → "Not available"
- 0 → "0.0%" (at the given precision)
- a non-zero value smaller than the smallest step → "<0.1%" or ">-0.1%"
  ("<1%" or ">-1%" at precision 0)
- otherwise "X.X%"

A known non-zero value never rounds to "0%" or "-0%". Negative values always
use the ASCII hyphen-minus, the same sign that `toFixed` and
`Intl.NumberFormat` emit.

### ShellMotionConfig (`../AppShell.jsx`)

The app's only reduced-motion handling for framer-motion. It wraps the shell
in `MotionConfig reducedMotion="user"` and sets
`MotionGlobalConfig.skipAnimations` while the OS asks for reduced motion. So
expanding rows, accordions and sliding shelves reach their final state on the
next frame. Portalled drawers and shelves inherit the setting through React
context.

Keep `<ShellMotionConfig>` wrapping `<ShellLayout />` in AppShell:
`web/test/shared-ui.browser.mjs` fails if the wrapper is dropped. Routes
outside AppShell (login and other public pages) are not covered.
