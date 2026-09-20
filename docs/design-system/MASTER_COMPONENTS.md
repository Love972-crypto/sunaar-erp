# MASTER COMPONENTS — single source of truth

Effective 2026-06-12 (Phase 1 audit). From this date, **every** new or
redesigned screen uses exactly the components below. Extending a master is
allowed (new prop / variant inside its file); forking, re-implementing, or
copying its CSS classes into page CSS is not. If a master is marked
**TO BUILD**, build it once in `web/src/components/shared/` before the first
page that needs it ships.

Companion inventory with every legacy version and verdict:
[AUDIT_2026-06-12.md](AUDIT_2026-06-12.md).

---

## Global token contract (applies to every master)

- **Font:** Oswald only, always via `var(--font)`. Never a literal font stack.
- **Type scale:** `--fs-2xs … --fs-4xl` fluid scale from `theme.css`. No fixed
  `px` font sizes in new CSS.
- **Spacing:** `--space-*` tokens from `theme.css` only. Never type raw
  spacing values in component CSS.
- **Radius:** 8 (controls) / 12 (inner cards, popovers) / 16 (cards) / 999
  (pills).
- **Palette — Pearl & Platinum:**

  > Superseded by Pearl & Platinum (docs/implementation/OWNER_DECISIONS_2026-09-14.md, OQ-18). Runtime tokens: web/src/styles/theme.css; reference: docs/design-system/DESIGN_SYSTEM.md "Color — Pearl & Platinum".

  The "design v2 — colorful + premium" palette that used to be here (indigo
  `#4f46e5` → violet `#7c3aed` gradient, borders `rgba(18, 28, 60, .07)`,
  text `#101426` / `#3c4357` / `#7a8398` / `#9aa3b5`, the old category
  palette `#f59e0b` / `#06b6d4` / `#f43f5e` / `#8b5cf6` and the eight-colour
  KpiCard accent set) is superseded and no longer locked. Use the token
  roles; never type a hex in component CSS or JSX:
  - Primary interaction: gold `--color-accent-hover` (`#94681e`) — primary
    button fill, active sidebar item, focus (`--color-focus`,
    `--color-focus-ring`). Gold is for actions only.
  - Surface: `--color-surface` (`#ffffff`) cards on `--color-canvas`
    (`#f7f7f5`).
  - Borders: `--color-border` (`#e3e5e8`) resting, `--color-border-strong` /
    `--color-border-interactive` for interactive edges.
  - Text: `--color-text` (`#1c2024`) / `--color-text-soft` /
    `--color-text-muted` (`#656c75`) / `--color-text-faint` (placeholder and
    disabled only).
  - Provenance (scope, source, as-of labels, row hover and selection): ice
    `--color-provenance` (`#48688f`) / `--color-provenance-soft` (`#eef3f8`).
  - Category palette (`--color-category-*`, always with a label): gold-plain
    `#94681e` · diamond-jewellery `#234f9d` · pjws `#a63229` · others
    `#6d5bb0` (dark values in DESIGN_SYSTEM.md "Category series").
  - Stock age: the `--color-age-*` state ramp (DESIGN_SYSTEM.md "Stock-age
    ramp"), always with the bucket label.
  - Health: semantic danger (bad) / warning (mid) / success (good).
  - Emp-code chip: `.sov-code--emp` on the platinum chip tokens.
  - KpiCard accents are semantic (`kpi.css`): neutral (default, platinum
    ink), success, info, warning, danger. Legacy names map to them
    (violet/indigo → neutral, emerald/teal → success, blue/cyan → info,
    amber → warning, rose → danger).
- **Motion:** 150 / 200 / 250 ms, ease `cubic-bezier(0.32, 0.72, 0, 1)`
  (`--ease-emphasized`). Stagger via the shared variants in
  `SalesCadenceParts.jsx` (`STAGGER_ITEM_VARIANTS`, 0.25 s).
- **Zebra rows:** `--color-row-alt` (`#fafaf9`); hover and selection
  `--color-row-hover` / `--color-row-selected` (ice, background only).
  ~~`rgba(99, 102, 241, .035)`~~ is superseded.
- **Data:** real data only — never seeded/guessed values (owner mandate).

---

## The masters

### 1) KPI card — `KpiCard` ✅ already master
- File: `web/src/components/shared/KpiCard.jsx` (+ `kpi.css`, grid wrapper
  `.kpi-strip`).
- Props: `accent` (neutral|success|info|warning|danger; the legacy names
  violet|emerald|blue|amber|rose|teal|indigo|cyan map onto these), `icon`,
  `label`, `value`, `title` (hover full ₹), `sub`, `deltas:[{value,label}]`,
  `loading`, `className`.
- Rules: semantic accent chip (no gradients), tabular-nums value,
  ▲/▼ delta pills. `loading` renders the layout-matched skeleton
  (`.kpi.is-loading`); a missing figure is never shown as 0.
  Clickable/tab usage = same component + `onClick` (extend with an
  `as`/`active` prop — do NOT revive `.kpi-card`).
- Replaces: `.kpi-card` (globals/shared), `CrmKpiCard`, `vod-card` stats,
  `kpi-filter-strip` tiles, `stock-overview-kpi` (when stock is ever touched).

### 2) Section card — `SectionCard` ✅ already master
- File: `web/src/components/shared/SectionCard.jsx` (+ `section-card.css`,
  class root `.sov-card`).
- Props: `id`, `title`, `sub` (uppercase note), `right` (header actions
  such as search / chips; pagination is forbidden here), `footer`
  (attached content below the body, including canonical pagination),
  `defaultOpen`, `children`.
- Tokens: `--color-surface`, border `--color-border`, radius 16, title
  `--fs-md`/600/`--color-text`, sub `--fs-2xs` uppercase `--color-text-muted`,
  chevron hover `--color-text` (Pearl & Platinum; the old indigo `#4f46e5`
  chevron hover is superseded).
- `loading` shows the card's layout-matched skeleton; each card owns its
  loading, error, empty and stale state.
- Replaces: `.panel`, `tva-card`, `stock-report-card`, ad-hoc section divs.

### 3) Legacy compact pager — `Pager` (retire)
- File: `web/src/components/shared/Pager.jsx` (`.sov-pager`).
- Do not add new instances. Migrate every existing instance to
  `AppPagination`; pagination never belongs in a `SectionCard` `right` slot.

### 4) Pagination — `AppPagination` (sole master)
- File: `web/src/components/shared/AppPagination.jsx` (CSS in `shared.css`).
- Preferred props: `page`, `pageCount`, `totalRecords`, `onChange`,
  `loading`, `className`. Legacy aliases (`currentPage`, `totalPages`,
  `totalItems`, `onPageChange`, `busy`) exist only for phased migration.
- Visible contract: left `Total pages: N | Records: N`; right first /
  previous / `Page N` / next / last.
- Attached styling is the default. Render below the table / list surface
  inside the same container. Use the same DOM tree at every breakpoint;
  mobile targets are at least 44px and the
  footer never scrolls horizontally.
- Operational lists use a fixed **15 records per page**. Numbered /
  ellipsis strips and rows-per-page / page-size selectors are forbidden.
- Replaces: `Pager`, `ui/Pagination` (`.pager`), `orgx-pp` selects, and
  `tgx-rows` selects.
- Lookup / dropdown results and intentionally bounded top-N analytics are
  excluded from the operational-list pagination rule.

### 5) Loading — `BrandLoader` (app level) + layout-matched skeletons (in page)
- `BrandLoader`: `web/src/components/shared/BrandLoader.jsx`
  (+ `brand-loader.css`). Props: `label`, `fullscreen`, `size` (sm|md|lg),
  `className`. Used **only** for app boot (the fullscreen `Suspense` in
  `App.jsx`) and for pages without the shell (`ProtectedRoute`'s session
  check, the auth pages).
- A route change inside the shell shows AppShell's `RouteContentSkeleton`
  (`components/AppShell.jsx`), never a BrandLoader.
- Pages show their own layout-matched skeletons, never an in-page
  BrandLoader:
  - `SectionCard` `loading` — the card's skeleton; each card loads
    independently.
  - `AppDataTable` `loading` — skeleton rows inside the same table frame.
  - `EntitySkeletonList` (`components/shared/EntityList.jsx`) — card lists.
  - `KpiCard` `loading` — the `.kpi.is-loading` skeleton, same height as a
    loaded card.
  - Busy regions: `AsyncContentRegion` / `CardGridSkeleton`
    (`ui/AsyncContentRegion.jsx`).
- A missing figure never shows as 0: loading shows the skeleton, and a
  value that did not arrive shows "No data" or "—".
- No new bespoke shimmer CSS.

### 6) Button — `AppButton`
- File: `web/src/components/shared/AppButton.jsx` (CSS `shared.css` @30).
- Props: `variant` (primary|secondary|ghost|danger), `size` (sm|md|lg),
  `loading`, `disabled`, `icon`, `iconRight`, `fullWidth`, `type`.
- Primary = gold `--color-accent-hover` (`#94681e`) flat fill with
  `--color-text-inverse` text; ghost = transparent + `--color-text-soft`
  text; danger = `--color-danger`. Height via `--control-height-*`. (The old
  indigo→violet gradient fill is superseded by Pearl & Platinum, OQ-18.)
- Replaces: `.btn*` legacy, `dbx-btn`, `tva-linkbtn`, `tgx-btn-danger`,
  `sdx-btn`, `sales-back-button`, raw `className="app-button"` hijacks.

### 7) Icon button — **TO BUILD** `AppIconButton`
- Target file: `web/src/components/shared/AppIconButton.jsx`.
- Source of the look: `.sov-iconbtn` (`sales-overview.css` @104) — square,
  radius 8, border `--color-border-strong`, hover border/text
  `--color-accent-hover`, focus `--color-focus-ring` (the old indigo
  `#4f46e5` hover is superseded).
- Props: `icon` (required), `label` (aria, required), `size=28|32`, `active`,
  `busy`, `variant` (default|danger).
- Replaces: `sov-iconbtn` raw buttons, `orgx-act`, `app-icon-button`,
  `dt-*` toggles.

### 8) Input — `AppInput`
- File: `web/src/components/shared/AppInput.jsx`.
- Props: `label`, `value`, `onChange(value, event)`, `type`, `error`, `hint`,
  `prefix`, `suffix`, `required`, `disabled`, `className`, `inputClassName`.
  Password toggle built in.
- Field chrome classes: `.app-field`, `.app-field__label`, `.app-input-shell`,
  `.app-field__hint`, `.app-field__error`.
- Dense table-cell variant needed for targets editors (extend with
  `size="cell"` — replaces `tva-input`).
- `AppTextarea` (shared) is the textarea master — BranchesList's local copy
  must be deleted and repointed.

### 9) Select — `AppDropdown` (engine: `SearchableSelect`)
- Files: `web/src/components/shared/AppDropdown.jsx` →
  `web/src/components/ui/SearchableSelect.jsx`.
- Props: `label`, `hint`, `error`, `required`, `multiple`, plus engine props
  `value`, `onChange`, `options[{value,label,hint}]`, `placeholder`,
  `allowClear`, `searchable`, `disabled`.
- Pages never import SearchableSelect directly (stock pages exempt until
  touched). Native `<select>` is banned outside this component.

### 10) Search — **TO BUILD** `AppSearchField` (one skin, two contexts)
- Target file: `web/src/components/shared/AppSearchField.jsx`.
- Source look: `.sov-search` (input + magnifier + clear ×, focus ring
  `--color-focus` / `--color-focus-ring`; the old indigo ring is
  superseded).
- Props: `value`, `onChange`, `placeholder`, `onClear`, `debounce=250`,
  `width`.
- Replaces: `sov-search` raw markup, `sales-toolbar-search`,
  `branches-toolbar-search`, `showroom-range-toolbar-search`, `tva-search`.
  EntityToolbar keeps accepting it via its `search` slot.

### 11) Date / month picker — `DateDisplayField` engine, one exported name
- Engine: `web/src/components/ui/DateDisplayField.jsx` (pretty value +
  `showPicker()`).
- Contract going forward: export as `AppDatePicker`
  (`web/src/components/shared/AppDatePicker.jsx` already wraps it — adopt it
  as THE name; `SalesDateField` becomes an alias to retire).
- Props: `label`, `value (YYYY-MM-DD)`, `onChange`, `min`, `max`, `disabled`.
- **TO BUILD:** `mode="month"` support to replace the 8 raw
  `<input type="month" class="sov-date">` in targets, and toolbar skin parity
  with `.sov-date` so sales toolbars can adopt it without layout change.

### 12) Grid table — **TO BUILD** `DataGrid` (the `sov-table` pattern, componentized)
- Source of truth today: `.sov-table` / `.sov-tr` in `sales-overview.css`
  (CSS-grid rows, sticky header row, zebra `rgba(99,102,241,.035)`,
  TOTAL footer row, expandable row support, `--cols` template var).
- Target file: `web/src/components/shared/DataGrid.jsx`.
- Props (contract): `columns[{key,label,align,width}]`, `rows`, `renderCell`,
  `footer` (TOTAL), `expandable + renderDetail`, `onRowClick`, `busy`,
  `emptyText`.
- Replaces: `orgx-list/orgx-gr`, `tva-table` (read-only ones), `data-table`
  `<table>`s (SalesAudit, Reports), `vod-table`, `sales-tr` remnants.
- Card-list alternative for entity pages stays `EntityCard` + `EntityToolbar`
  (`web/src/components/shared/EntityList.jsx`) — both are masters, pick by
  density: reporting grids → DataGrid; CRUD/browse lists → EntityCard.

### 13) Filter popover — `EntityFilterPopover` ✅ master
- File: `web/src/components/shared/EntityList.jsx`.
- Props: `title`, `triggerLabel`, `sections[{key,label,options,selected,
  onChange,formatValue}]`, `closeOnSelect`, `hideFooter`, `className`.
- Active-filter chips: `EntityActiveFilters`. Sort: `SalesSortControl`
  (`web/src/components/sales/SalesSortControl.jsx`) — a thin preset of this
  popover; rename to `AppSortControl` when convenient.
- Replaces: `BranchesFilters` local fork, ad-hoc filter rows.

### 14) Chips / tabs — `.sov-chip` row (promote to `ChipTabs` when touched)
- Source: `sales-overview.css` @38 (`.sov-chip`, `.is-on` state).
- Use for: date presets, status filters, tab switches (add `role="tablist"`).
- Replaces: `tab-strip` (Reports), `kpi-filter-strip` tabs,
  `payment-method-chips`, page-local tablists.

### 15) Status pill — **TO BUILD** `StatusPill`
- Target file: `web/src/components/shared/StatusPill.jsx`.
- Props: `tone` (emerald|amber|rose|indigo|slate — health semantics), `label`,
  `icon?`, `size`.
- Replaces: `.pill*` (vendors), `tva-pill/tva-status`, `orgx-state`,
  `crm-inline-badge`, `err-pill/meta-pill`, SalesAudit local `StatusPill`.
- Code/emp chips stay `.sov-code` / `.sov-code--emp` (platinum chip tokens; the old sky→indigo tint is superseded) — promote
  to a `CodeChip` component in the same file.
- Nav counts stay `SidebarNavBadge` ✅ master
  (`web/src/components/shared/SidebarNavBadge.jsx`).

### 16) Charts
- Trend/cadence line + category grid: `SalesCadenceParts.jsx` ✅ master
  (`SalesCategoryGrid`, trend chart, stagger variants). Charts paint with
  `var(--accent)`, now defined app-wide in `theme.css` as
  `var(--color-accent-hover)` (Pearl & Platinum); the old advice to define
  it as indigo `#4f46e5` is superseded.
- Bars/share: `.sov-daily`, `.sov-cats`, `.sov-sharebar`, `.sov-mix`
  (sales-overview.css) — the vocabulary for inline bars.
- **TO BUILD:** `HealthBar` (target-vs-achievement bar, rose/amber/emerald
  ramp) — replaces `tgx-bar`, `tva-perf-bar`, `dbx-bar`, `orgx-dist`,
  `crm-bar-list`, `vod-bars`, `payment-method-mixbar`, vendor aging stacks.
- Delete orphans: `Globe`. (The three `components/sales/*` orphans this list
  used to name are already deleted — see AUDIT_2026-06-12.md row 10 and
  `web/test/design-r4-g4-tokens.test.mjs`.)

### 17) Drawer — `FormDrawer`
- File: `web/src/components/ui/FormDrawer.jsx` (portal, scrim, Esc, body
  lock). Props: `open`, `title`, `sub`, `onClose`, `children`, `footer`,
  `width=460`.
- Extension example done right: `OrderPeekDrawer` builds on it.
- **Debt:** `.drawer` CSS in globals is legacy-skinned — re-skin to the
  Pearl & Platinum tokens (surface, radius 16, gold actions only; not the
  superseded indigo accents) without touching the API.

### 18) Confirm dialog — `ConfirmDialog` (+ `ConfirmWithReasonDialog`)
- Files: `web/src/components/ui/ConfirmDialog.jsx`,
  `ui/ConfirmWithReasonDialog.jsx`, `ui/BulkUploadDialog.jsx`.
- Props (Confirm): `open`, `title`, `message`, `confirmLabel`, `cancelLabel`,
  `tone` (danger|default), `busy`, `onConfirm`, `onCancel`.
- **Known debt (from rollout status):** still renders legacy `glass`
  `.modal-card` + `.btn` buttons with inline styles. Re-skin pass: swap
  internals to AppButton + v2 card tokens. API stays.
- Lightbox niche: `PhotoLightbox` ✅ master.

### 19) Empty state — `EntityEmptyState`
- File: `web/src/components/shared/EntityList.jsx`.
- Props: `title`, `hint`, `action`, `className`.
- Replaces: `.empty`, `sov-empty` (alias its skin), `tva-empty`, `dbx-empty`,
  `orgx-*-empty`, `vd-empty-state`, `BranchesEmpty`.

### 20) Toasts & inline alerts
- Toasts: react-hot-toast through the single `<Toaster>` in `main.jsx`
  (`className: 't-toast'`, 4000 ms). Never mount a second Toaster.
  **Debt:** `.t-toast` defined twice in globals (@476, @4012) — keep one.
- **TO BUILD:** `InlineAlert` (`tone`, `title`, `message`, `onRetry`) —
  replaces `CrmErrorBanner`, `vd-alert`, ad-hoc error divs.

### 21) Page scaffold
- Shell geometry is LOCKED: 232 px rail / fixed 60 px topbar (`shell.css`).
- Page header: `usePageHeaderSet` (topbar slot) is the standard — used by 38
  pages. `PageContainer` (`shared/PageContainer.jsx`) provides the body
  wrapper (`.app-page-container`) for targets/stock; do not add a second
  in-body `<h1>` when the topbar header is set.
- `BulkActionBar` ✅ master for multi-select shelves
  (`web/src/components/shared/BulkActionBar.jsx`).

---

## Known debt register (carried from rollout status + confirmed in audit)

| Debt | Evidence | Fix window |
|---|---|---|
| ConfirmDialog/BulkUpload/ConfirmWithReason still legacy glass + `.btn` | `ui/ConfirmDialog.jsx` @23–40 | next org/vendor polish pass |
| ~~`--accent` undefined app-wide (charts fall back)~~ Resolved: `theme.css` defines `--accent: var(--color-accent-hover)` in `:root` | `web/src/styles/theme.css` | done (Pearl & Platinum) |
| Sticky toolbars dead (`is-sticky` no-ops outside sales) | `CrmShared.jsx` @52 `sales-range-controls is-sticky` | CRM redesign |
| Duplicate `.t-toast`, `.kpi-card`, `.pager`, `.btn` definitions | `globals.css` (see audit header) | progressive deletion as pages migrate |
| Targets pages: third dialect `tva-*` under new `tgx-*` skin | `targets.css` + `targets-pages.css` both loaded | targets consolidation pass |
| Orphan shared components advertise unused contracts | audit §“Orphan summary” | delete after grep-verify, one PR |

**Process rule (unchanged):** read before write · plan before code · extend a
master instead of forking · report before "done". Any new component requires
an entry in this file in the same PR.
