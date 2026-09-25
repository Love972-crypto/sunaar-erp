# Branches page redesign — change log

A focused record of every change made to `/org/branches` during the
big UI/UX pass. Use this as a reference when migrating other list
pages (`/org/users`, `/org/categories`, payment-method dashboards) to
the same patterns.

Last updated: **2026-05-20**.

---

## 1. Files touched

| File | Status | What it owns |
|---|---|---|
| [web/src/pages/org/BranchesList.jsx](../web/src/pages/org/BranchesList.jsx) | rewritten | Page component, header registration, filter UX, form drawer, card list |
| web/src/pages/org/BranchesList.css | new file, since **deleted** | All page-scoped styles (no longer dumping into globals.css). A later wave folded them into web/src/styles/org-pages.css as the `.org-branches-page` block; the Anvatrix pass then deleted org-pages.css too, and the block now lives in [web/src/anvatrix/org-bridge.css](../web/src/anvatrix/org-bridge.css) as `.org-branches-page`. Neither deleted file is linked — on purpose (DESIGN-R1-G5-FU10) |
| [web/src/context/PageHeaderContext.jsx](../web/src/context/PageHeaderContext.jsx) | new | Topbar context shared with `AppShell` |
| [web/src/components/Globe.jsx](../web/src/components/Globe.jsx) | new (auth pages, not Branches but related) | cobe globe wrapper |
| [web/src/components/AppShell.jsx](../web/src/components/AppShell.jsx) | rewritten | Wraps in `PageHeaderProvider`, renders topbar with page header |
| [web/src/components/Sidebar.jsx](../web/src/components/Sidebar.jsx) | rewritten | Flyout submenu when collapsed, simpler toggle |
| [web/src/components/shared/AppPagination.jsx](../web/src/components/shared/AppPagination.jsx) | rewritten | Self-contained premium pagination |
| [web/src/styles/globals.css](../web/src/styles/globals.css) | many edits | Atmospheric background, topbar/sidebar locks |
| [web/src/components/shared/shared.css](../web/src/components/shared/shared.css) | edits | `.app-pagination` styles |

---

## 2. What the page looked like before

- Legacy `<DataTable>` from `components/ui/` with horizontal table layout
- 3 side-by-side `<SearchableSelect>` filter dropdowns inline in the toolbar
- Inline `<section className="greet">` block at top of the page taking ~120px
- Custom `<Field>` component for the Add/Edit form (no live validation, no helper, no char counter)
- Raw `<button className="btn btn-ghost">` / `btn-primary` footer buttons with hardcoded inline styles
- Pagination from `ui/Pagination.jsx` styled with the original `.pg-*` ruleset

### Pain points the user flagged

- City / State / Map columns squeezed character-by-character ("Ch / an / dig / arh")
- Toolbar buttons overflowing on narrow desktop widths
- Dropdown popup transparent, cards bleeding through it
- Three identical dropdowns side-by-side looked like generic SaaS admin
- Form drawer fields had a "weird inner line"
- Pagination looked busy / black active page felt heavy
- Topbar duplicated the page header treatment
- Sidebar toggle button looked oval / out of place
- Bland flat background

Everything in this list is fixed below.

---

## 3. Big-picture changes

### 3.1 Table → expandable card list

Old `<DataTable>` is gone. Each branch now renders as a
`<BranchCard>` showing:

**Collapsed**

```
┌─────────────────────────────────────────────────────────┐
│ [CHK]  Sector 22                                  [▼]   │
│        CHANDIGARH · CHANDIGARH                          │
└─────────────────────────────────────────────────────────┘
```

**Expanded** (Framer Motion height + opacity animation, 250ms `--ease-ios`)

```
┌─────────────────────────────────────────────────────────┐
│ [CHK]  Sector 22                                  [▲]   │
│        CHANDIGARH · CHANDIGARH                          │
├─────────────────────────────────────────────────────────┤
│ ADDRESS                                                 │
│ Jewellery Market Jewellery Market, Scf 22, …            │
│                                                         │
│ GOOGLE MAP                                              │
│ Open in Maps ↗                                          │
│ ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄                       │
│                            [Edit]  [Delete]             │
└─────────────────────────────────────────────────────────┘
```

- Multiple cards can be expanded at once (state is `Set<id>`)
- `aria-expanded`, `aria-controls`, `role="listitem"`
- Glass surface (`var(--glass-fill)` + 20px blur), gold-tinted code pill
- Hover: stronger border + card shadow lift
- Open state: gold-soft pill background + chevron rotates 180°

### 3.2 Filter system — single popover replaces 3 dropdowns

Old: 3 inline `<SearchableSelect>` (`codes`, `locations`, `states`)
side-by-side.

New: one **`FILTERS`** trigger button in the toolbar's actions row.
Clicking it opens a glass popover anchored beneath:

```
┌───────────────────────────────────┐
│ FILTER BRANCHES              [×]  │
├───────────────────────────────────┤
│ [🔍 Search options across all…  ] │  ← appears when total > 12 options
├───────────────────────────────────┤
│ SHOWROOM CODE                  5  │
│   [CHK] [DLK] [DRG] [MMK] [PRA]   │  ← center-aligned toggle chips
│                                   │
│ LOCATION                       5  │
│   [Sector 22] [Lajpat Nagar] …    │
│                                   │
│ STATE                          2  │
│   [Chandigarh] [Delhi]            │
├───────────────────────────────────┤
│ CLEAR ALL                  [Done] │
└───────────────────────────────────┘
```

- Toggle chips (not checkboxes) — active = gold-soft fill + gold border + bolder
- Filters apply live; no Apply button friction
- Outside click / Escape closes
- Mobile: popover becomes a bottom sheet with a drag-bar accent
- When `codeOptions.length + locOptions.length + stateOptions.length > 12`,
  a sticky search input appears at the top — types narrow chips per section
- Section auto-hides when its query matches nothing AND no value is selected
- Section count badge `5 / 50` updates live with mono-tabular nums
- Trigger button shows gold pill badge with active count when filters set

### 3.3 Active filters row

When any filter is set, an "Active" chip row appears below the toolbar:

```
ACTIVE  [Code CHK ×] [Code DLK ×] [State Delhi ×]               Clear all →
```

- Each chip has a dimension prefix (`Code` / `Loc` / `State`) + value
- Remove a single value without reopening the popover
- "Clear all" wipes everything

### 3.4 Toolbar — sticky chrome below the topbar

`.branches-toolbar` is now `position: sticky; top: 60px` so the search +
filters + actions stay accessible while the card list scrolls beneath.

**All toolbar controls locked to 38px height** — search input, Filters
trigger, Bulk / Export / Add Branch buttons. The row reads as a clean
horizontal strip:

```
[🔍 Search …                        ] [Filters] [Bulk] [Export] [+ Add Branch]
```

`min-height: 60px` on the toolbar so it visually matches the 60px
topbar above. Lighter shadow than before so the toolbar feels at the
same visual weight as topbar chrome.

### 3.5 Add / Edit drawer form

Old: custom `<Field>` component, no live validation, raw `<button>`
footer with inline styles.

New (see [BranchesList.jsx:42-122](../web/src/pages/org/BranchesList.jsx#L42-L122)):

| Field | Validation rules | UX bits |
|---|---|---|
| Showroom code | Required · max 20 · `[A-Z0-9_-]+` | Mono font · live char counter `5 / 20 characters` · auto-uppercase on type |
| Location | Required · ≥ 2 chars | Helper: "Locality or area within the city" |
| City | Required · ≥ 2 chars | Side-by-side with State at ≥ 520px |
| State | Required · ≥ 2 chars | Side-by-side with City |
| Address | Required · ≥ 10 chars | `AppTextarea` (local wrapper mirroring AppInput shape) · 3 rows · resize-vertical · no inner border issues |
| Google Maps link | Required · `https://` · ≥ 12 chars | Mono font · external-link icon suffix `↗` appears when URL parses · opens in new tab |

**Live validation pattern** (reuse this on every form):

```js
const [touched, setTouched] = useState({});
const [submitAttempted, setSubmitAttempted] = useState(false);

const errors = useMemo(() => validate(form), [form]);
const showErr = (k) => (touched[k] || submitAttempted) ? errors[k] : undefined;

// On blur:
const touchField = (k) => () => setTouched(t => ({ ...t, [k]: true }));

// On submit:
const onSubmit = (e) => {
    e.preventDefault();
    setSubmitAttempted(true);
    if (Object.keys(validate(form)).length) return;
    // ... save
};

// Reset both on drawer open/close.
useEffect(() => {
    if (!drawer.open) { setTouched({}); setSubmitAttempted(false); }
}, [drawer.open]);
```

Errors only show **after** the user has touched the field OR clicked
Save once. Hint + char counter share the same slot as the error (only
one shows at a time).

**Footer**: `<AppButton variant="ghost">` Cancel + `<AppButton
variant="primary" loading={saving}>` Save changes / Add branch. Label
changes based on `drawer.editing`. When invalid + Save attempted,
shows a small red hint "Fix the highlighted fields to save."

### 3.6 Page header — registers into the topbar

The inline `<section className="greet">` block is **gone**. Instead the
page registers its metadata into the topbar:

```jsx
usePageHeaderSet({
    label: 'Organisation',
    title: 'Branches',
    tag: 'Add, edit, search and bulk-upload your showrooms.',
});
```

`AppShell` reads this from `PageHeaderContext` and renders it in the
60px topbar as: `[ORGANISATION pill]  Branches  │  Add, edit search …`.
The page body opens up — gained ~100px vertical space.

### 3.7 Pagination

Uses the rewritten standalone `<AppPagination>` (no longer wraps the
legacy `ui/Pagination`). Props:

```jsx
<AppPagination
    currentPage={data.pagination.page}
    totalPages={data.pagination.pages}
    totalItems={data.pagination.total}
    pageSize={data.pagination.perPage}
    onPageChange={setPage}
    onPageSizeChange={(v) => { setPage(1); setPerPage(v); }}
/>
```

Desktop: `‹‹ ‹ 1 … 4 5 [6] 7 8 … 12 › ››`
Mobile (< 720px): `‹ Prev   6 / 12   Next ›`

Indian number formatting (`1,23,456`), tabular-nums, gold-soft active
state matching every other "active" pattern in the app.

---

## 4. Stacking-context gotcha (write this down)

When **any ancestor** has `backdrop-filter`, `transform`, `filter`,
`will-change: transform`, `perspective`, or `contain: paint/layout`, it
becomes a containing block for fixed-position descendants AND it caps
the z-index of its children to its own z-index.

This broke us twice:
1. SearchableSelect popup `z-index: 1200` inside the toolbar's
   `backdrop-filter` stacking context paint behind sibling card
   `backdrop-filter` stacking contexts at z: auto. Fix: bump the
   toolbar to `z-index: 20; isolation: isolate` so its stacking
   context outranks the cards.
2. `.shell-topbar { position: fixed }` was scrolling because an
   ancestor's `will-change` was forming a containing block. Fix:
   `transform: none !important; filter: none !important;
   will-change: auto !important; contain: none !important` on
   `.shell` and `.shell-main`.

**Whenever a fixed/dropdown overlay misbehaves, suspect a parent's
stacking-context property first.**

---

## 5. Color / token reference applied throughout

| Use case | Token |
|---|---|
| Active state fill (chips, page button, sidebar item) | `var(--gold-soft)` |
| Active state border | `var(--gold)` or `--glass-border-hi` |
| Active state text | `var(--gold-deep)` |
| Active state icon | `var(--gold)` |
| Card / surface base | `var(--glass-fill)` (0.82 alpha) or `--glass-fill-strong` (0.96) |
| Subdued surface (TOTAL footers, expand drilldown) | `var(--bg-deep)` |
| Warm wash surface (panel inside drilldown) | `var(--surface-2)` |
| Border / hairline | `var(--glass-border)` neutral, `--glass-border-hi` gold-tinted |
| Destructive (Delete chips, error border) | `var(--ruby)` + `rgba(168,70,63,0.08)` tinted fill on hover |
| Growth positive | `var(--emerald)` |
| Growth negative | `var(--ruby)` |
| Body text | `var(--text)` |
| Secondary text | `var(--text-muted)` |
| Tertiary / faint | `var(--text-faint)` |
| Mono / numeric | `var(--font-mono)` family |

Letter-spacing pattern for any uppercase label: `var(--ls-label)` (0.08em)
or a slightly tighter custom value (0.04em on long mono URLs).

---

## 6. Reusable patterns to lift onto other pages

When migrating `/org/users`, `/org/categories`, etc.:

### Pattern A — Card list with expand

1. Drop `<DataTable>`.
2. Render rows as `<article className="entity-card">` (mirror
   `branch-card` styling — only rename `.branch-` prefix to the
   entity).
3. Wrap in `<AnimatePresence>` for expand body.
4. Use `Set<id>` for openIds state.

### Pattern B — Filter popover with toggle chips

1. Pull the filter data into facets.
2. Reuse the `BranchesFilters` + `FilterSection` + `ActiveFiltersRow`
   structure (consider promoting these to a shared component once
   the third page needs them — 3+ rule from AGENTS.md).

### Pattern C — Live-validated form drawer

1. Define `validate(form) => errors` pure function.
2. Add `touched` + `submitAttempted` state, `showErr(k)` helper.
3. Use `<AppInput>` and the local `<AppTextarea>` wrapper.
4. Footer: `<AppButton variant="ghost" onClick={close}>` +
   `<AppButton variant="primary" loading={saving} type="submit">`.
5. Reset state on drawer open/close.

### Pattern D — Page header into topbar

1. Import `usePageHeaderSet` from `context/PageHeaderContext`.
2. Call it at the top of the component with `{ label, title, tag }`.
3. Delete the inline `<section className="greet">` block.

### Pattern E — Sticky toolbar

1. `.entity-toolbar { position: sticky; top: 60px; z-index: 25; }`
2. Background ≥ 0.96 alpha so cards don't bleed through.
3. Shadow below for separation.

### Pattern F — Uniform 38px control row

Scope a CSS block to the toolbar:

```css
.entity-toolbar .app-input-shell,
.entity-toolbar .app-input-shell input { height: 38px; min-height: 38px; }
.entity-toolbar .app-button,
.entity-toolbar .app-button--sm { height: 38px !important; min-height: 38px !important; }
```

---

## 7. Validation checklist when migrating a new page

```
[ ] Page calls usePageHeaderSet at the top (no inline .greet block)
[ ] All controls in the toolbar are 38px tall
[ ] Toolbar is sticky at top: 60px with appropriate z-index
[ ] Cards / rows have hover lift + open state with gold-soft pill
[ ] Filter popover follows BranchesFilters structure (single Filters button)
[ ] Add/Edit form uses AppInput + local AppTextarea
[ ] Form validation: touched + submitAttempted gating
[ ] Form footer uses AppButton variants (no raw <button className="btn">)
[ ] Pagination uses <AppPagination> with currentPage/totalPages props
[ ] No backdrop-filter on a parent that would clip a popover
[ ] No hardcoded hex / px font-size / shadow / radius in JSX or CSS
[ ] Tested at 360 / 430 / 768 / 1024 / 1280 / 1440
```

---

## 8. Known follow-ups (not done yet)

- Migrate `/org/users` to the card listview + filter popover
- Migrate `/org/categories` to the same pattern
- Migrate `/payments/*` if it has list views
- Promote `BranchCard`, `BranchesFilters`, `FilterSection`,
  `ActiveFiltersRow`, `AppTextarea` to shared components once any of
  them is used on a third page (3+ rule)
- Audit `SalesDashboard.jsx` for the same patterns (already migrated
  to tokens + AppButton + AppInput + AppPagination earlier in the
  session — but inline-style sweep + page-local component cleanup
  still pending)
