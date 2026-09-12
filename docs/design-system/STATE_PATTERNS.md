# STATE_PATTERNS.md — Loading / Empty / Error / Success

> Every data-fetching component handles **all four** states. Not
> handling a state = a bug, not "a future enhancement."

The pattern is enforced by:
- [`ui/AsyncContentRegion.jsx`](../../web/src/components/ui/AsyncContentRegion.jsx) — generic async wrapper
- [`ui/AsyncTableRegion.jsx`](../../web/src/components/ui/AsyncTableRegion.jsx) — table-shaped async wrapper
- [`ui/TableSkeleton.jsx`](../../web/src/components/ui/TableSkeleton.jsx) — skeleton rows

Use these. Don't write your own loading / empty / error logic per page.

---

## The four states

1. **Loading** — request in flight, no data yet
2. **Empty** — request succeeded, zero results
3. **Error** — request failed
4. **Loaded** — request succeeded, ≥ 1 result (the happy path)

All four render **inside the same container** — no layout shift between
them. The container has a stable height set by content or min-height,
so loading → loaded doesn't snap.

---

## Loading state

### Page entry versus actions (approved 2026-09-11)

- `AppShell` keys `PageLoadBoundary` by **pathname**, never search parameters.
  The large page loader covers only initial data readiness and leaves navigation
  usable. The existing fullscreen loader remains for session and lazy route chunks.
  Its surface fills the viewport below `--shell-header-height`, with the indicator
  centred in that area. Never cap it to a fixed-height card or leave a second
  canvas below it; filter and drawer loading remains local.
- `useApiQuery` / `useApiQueries` report active initial requests. Their `loading`
  flag is `isPending && isFetching`; raw pending alone is not visual loading.
  Cached, disabled and offline/paused queries do not hold the page gate. Success
  or failure settles it; no minimum delay or timer reopens it.
- After initial readiness, filters, pagination, tabs, refresh and mutations use
  the affected table/card/drawer or the submitting `AppButton loading` state.
  They must not replay page branding or hide other usable page regions.
- Explicit `AsyncContentRegion`, `AsyncTableRegion` and `AppDataTable` initial
  reads also participate, including manual-fetch work alongside query observers.
  Registration settles after the current effect commit, so a dependent query
  starting when its prerequisite resolves does not briefly reveal the page.
- Legacy inline `BrandLoader` renders a neutral local skeleton and status. Its
  presence can report initial readiness on manual-fetch pages; explicit query
  observer state takes precedence so `isPending` alone cannot trap the page.
- Keep cached/placeholder data and existing local skeleton/error/empty geometry.
  This boundary does not change query keys, response data, cache or API calls.
  A background failure stays visible as a local stale-data warning where supported.
- The route boundary keeps content mounted while initially hidden and inert.
  Its loading illustration does not register itself as pending work.

### When to use what

| Expected delay | Indicator |
|---|---|
| < 300ms | Nothing (data arrives faster than the eye notices) |
| 300ms – 2s | **Skeleton** matching the shape of incoming content |
| 2s – 5s | Skeleton + subtle "Loading…" caption |
| > 5s | Skeleton + progress text ("Fetched 1,234 of 5,000") |
| Indefinite (background) | Spinner in top-right corner of region, content stays usable if it was previously loaded |

### Skeleton rules

- Shape matches the real content (rectangles where text will go).
- Same height per row as the real row — no jump.
- Shimmer animation: 1500ms cycle, linear (defined in globals.css).
- Use `aria-busy="true"` on the container; `aria-live="polite"` to
  announce when load completes.
- Skeleton count: ~5 rows for tables, exact card count for known KPI
  grids.

### Loading patterns

**Table**:
```jsx
<AsyncTableRegion
    loading={isLoading}
    error={error}
    isEmpty={data.length === 0}
    emptyState={<EmptyState ... />}
    errorState={<ErrorState onRetry={refetch} />}
    skeletonRows={5}
>
    <AppDataTable ... />
</AsyncTableRegion>
```

**Card / generic block**:
```jsx
<AsyncContentRegion
    loading={isLoading}
    error={error}
    isEmpty={data == null}
    skeleton={<KpiSkeleton />}
    emptyState={<EmptyState ... />}
    errorState={<ErrorState onRetry={refetch} />}
>
    <KpiCard ... />
</AsyncContentRegion>
```

**Button (action in flight)**:
```jsx
<AppButton loading={isSaving} disabled={isSaving} onClick={save}>
    Save
</AppButton>
```

The button stays the same width, just shows a spinner. Disabled while
loading to prevent double-submit.

---

## Empty state

The most underrated state. When a user lands on an empty list, they are
**most open to guidance** — don't waste it.

### Structure

```
┌─────────────────────────────────────────────────┐
│                                                  │
│            [Icon / illustration]                 │
│                                                  │
│         Short empathetic headline                │
│   One line explaining what should happen next    │
│                                                  │
│           [Primary action button]                │
│            [Secondary: Learn more]               │
│                                                  │
└─────────────────────────────────────────────────┘
```

### Copy rules

- Headline: friendly, present-tense, **not** "No data found."
  - ✓ "No invoices this month yet"
  - ✓ "No customers added"
  - ✗ "No data found"
  - ✗ "Empty list"
- Body: explain **why** it might be empty + what to do next.
- CTA: the most likely next action.

### Examples

**No invoices**:
> No invoices this month yet
> Once you record a sale, it will appear here.
> [+ Record a sale]

**No customers**:
> No customers added
> Add your first customer to start tracking sales.
> [+ Add customer]

**No search results**:
> No matches for "diamond ring 1ct"
> Try a shorter term, or clear the filters.
> [Clear filters]

### When NOT to show a CTA

If the user **cannot** create the missing data (e.g., reports for a
period before they joined), skip the CTA and explain the situation:

> No sales recorded before May 2026
> This branch joined Sunaar on 12 May 2026.

---

## Error state

When a request fails, show:

```
┌─────────────────────────────────────────────────┐
│                                                  │
│            [⚠ icon, ruby color]                  │
│                                                  │
│           Something went wrong                   │
│      We couldn't load the sales data.            │
│                                                  │
│              [Try again]                          │
│       [Contact support if this continues]        │
│                                                  │
└─────────────────────────────────────────────────┘
```

### Copy rules

- Headline: clear, blame-free.
  - ✓ "Something went wrong"
  - ✓ "Couldn't load sales"
  - ✗ "Error 500: ECONNREFUSED" (don't show raw errors to users)
- Body: brief context. Include retry button.
- For **known errors** (401, 403, 404, 422), tailor the message:
  - 401 → "Your session expired. Please sign in again."
  - 403 → "You don't have access to this. Contact your admin."
  - 404 → "We couldn't find that. It may have been deleted."
  - 422 → Field-level errors on the form (don't show as page error).

### Always show

- A **retry** button that re-runs the same request.
- A **support / contact** affordance if retry doesn't work twice.
- A **error code** in a small caption (for support to diagnose).

### Never show

- ✗ Raw error stack traces.
- ✗ "Error" with no context.
- ✗ Auto-retry loops that don't tell the user.
- ✗ A redirect to a "Sorry" page that loses the user's context.

---

## Toast notifications

For transient feedback (save success, action confirmation, mild
errors), use `react-hot-toast`. Style is set globally.

### Rules

- **Success**: green left-border, ✓ icon, 3s auto-dismiss.
- **Error**: ruby left-border, ⚠ icon, 5s auto-dismiss, "Retry" action
  if applicable.
- **Info**: sapphire left-border, ℹ icon, 3s auto-dismiss.
- **Loading**: spinner, indefinite, **replaces** with success/error
  when the promise resolves.

### Use `toast.promise`

```jsx
toast.promise(saveInvoice(data), {
    loading: 'Saving invoice…',
    success: 'Invoice saved',
    error: 'Could not save. Try again.',
});
```

### Don't overuse

- One toast per user action. Multiple toasts stack and become noise.
- Don't toast for navigation events ("Navigated to dashboard" — no).
- Don't toast for things that are visually obvious (don't toast "Filter
  applied" when the table just changed).

---

## Optimistic updates

For fast-feeling UX on writes:

1. Apply the change to local state immediately.
2. Show a subtle indicator (e.g., greyed-out / "Saving…" badge).
3. On success: confirm with a toast + clear the indicator.
4. On failure: revert local state + show a clear error toast with a
   "Retry" action.

**Never** silently fail an optimistic update.

---

## Background refresh

If data may be stale (e.g., dashboard auto-refreshing every minute):

- Show a tiny "Refreshing…" indicator in the top-right of the region.
- Don't replace existing data with a skeleton — the user is still
  reading the previous values.
- On error, keep showing the old data with a "Last updated 5 min ago"
  + "Refresh now" link.

---

## Form states

| Form state | UI |
|---|---|
| Idle | Save button enabled |
| Submitting | Save button loading + disabled, fields disabled |
| Success | Toast + drawer closes / page navigates |
| Validation error | Inline `error` props on each field, form scrolls to first error |
| API error | Toast + form stays open, user can retry |
| Dirty + closing | Confirm dialog: "Discard changes?" |

---

## Skeleton anti-patterns

- ❌ Generic "Loading…" centered overlay that resizes the container.
- ❌ Spinner that runs for 5+ seconds (use skeleton).
- ❌ Skeleton that doesn't match content shape (one big block where
  rows should be).
- ❌ Skeleton that animates *into* content via height transition (just
  swap, no animation).
- ❌ Showing data + skeleton simultaneously (pick one per region).
- ❌ Skeleton that flashes too fast to register (< 100ms) — debounce
  loading state so it only shows after, say, 200ms.

---

## Validation

```
[ ] Loading: skeleton renders inside same container, no jump
[ ] Empty: friendly headline + likely-next-action CTA
[ ] Error: blame-free message + retry button + support fallback
[ ] All 4 states tested for each data-fetching component
[ ] aria-busy / aria-live on async containers
[ ] Toasts used sparingly, never for obvious visual changes
[ ] Forms handle dirty-close confirmation
[ ] Destructive actions confirm with entity name in the prompt
```
