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
- ✗ A machine code (`EXPORT_TOO_LARGE`, `LEGACY_BRANCH_CLOSED_HISTORY_ONLY`),
  a snake_case field name, or axios's own "Request failed with status code
  500". A user-facing message is a plain sentence.

### One origin for the inline message (GAP-11)

`hooks/useApiQuery.js` is where an error becomes the words on the screen.
Every one of `error`, `backgroundError` and `refreshError` — in both
`useApiQuery` and `useApiQueries` — runs through
`utils/errorText.js` `getApiErrorMessage()` before it is returned, so the
roughly forty pages that hand the value straight to `SectionCard` or
`AppDataTable` cannot print a raw rejection.

- A page-level `errorMessage` / `errorTitle` override still wins; it is
  applied at the component, not in the hook.
- A page that already cleans its own error inside the fetcher (the
  `loadFailure` helpers) is unaffected: `getApiErrorMessage` is idempotent
  on a sentence that is already plain.
- **Do not** re-add `error.message` anywhere in that hook.

### A refused download says what was refused

A blob request (`responseType: 'blob'`) carries its JSON error body as a
Blob, so `getApiErrorMessage` alone sees only the status and prints the
wrong reason — a 422 row-limit refusal reads as "Some fields need fixing".
Decode it first:

```jsx
} catch (err) {
    toast.error(getApiErrorMessage(await readBlobError(err), 'Download failed.'));
}
```

`readBlobError` lives in `utils/workbookDownload.js` and returns anything
that is not a Blob unchanged. The reader must be told the real reason —
"The export is limited to N orders. Narrow the filters and export again."
— not to check the fields.

---

## Render and chunk failures (the fifth state)

Every screen below Login is a lazy chunk. Without a boundary, a chunk that
never arrives (normal on showroom wifi) or a screen that throws while
drawing unmounts the whole tree: no menu, no message, no way back.

`components/RouteErrorBoundary.jsx` is the app's only error boundary. It is
mounted twice: inside `AppShell`'s `<main>` (so the sidebar, the topbar and
Sign out survive a failed screen) and around `<App />` in `main.jsx` (Login,
Forgot password, Unauthorized, and anything that throws before the shell).

Rules it keeps, and any replacement must keep:

- **It never swallows the error.** `componentDidCatch` logs the real error
  and the component stack to the console. The screen shows only plain
  copy — never the message, never the stack.
- **The way back is a full-page reload.** React caches a failed lazy import
  for the life of the tab, so returning to the same menu item throws again.
  The block leads with "Reload the page" and never offers navigation as the
  cure.
- It resets on a route change, so a render error on one screen does not
  poison the next.
- **It is not a PageContainer.** Browser checks read `.app-page-container`
  inside `#main-content` as "the page has rendered" — the same reason
  `AppShell`'s `RouteContentSkeleton` avoids one. The recovery block uses the
  neutral `.page` wrapper, so a screen that failed to open never satisfies
  that signal.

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
| API error | A focused inline `role="alert"` block inside the form, next to the action that failed, says why the submit failed; the form stays open with every value kept, and the user can retry. No error toast. Precedent: WhatsAppBusiness (`wab-failure` blocks, focused on failure); GoogleReviews keeps a refused Assign RSO reason on its field with the drawer open. Toasts are for success only |
| Dirty + closing | `FormDrawer`'s own `isDirty` guard: Escape, the scrim, the header close button **and the footer Cancel** all go through `requestClose`, which opens the nested `ConfirmDialog` ("Discard changes" / "Keep editing"). `window.confirm` is forbidden. Compute dirty by comparing the current form against the values the drawer was seeded with, password fields included; count an unsaved attachment (a picked photo) as dirty, and an attachment already stored on the server as not |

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
[ ] Forms handle dirty-close confirmation via FormDrawer isDirty (never window.confirm)
[ ] Inline error copy comes from useApiQuery, so it is a sentence and not a code
[ ] Blob downloads decode the body (readBlobError) before the toast
[ ] A failed screen leaves the shell standing and offers a page reload
[ ] Destructive actions confirm with entity name in the prompt
```
