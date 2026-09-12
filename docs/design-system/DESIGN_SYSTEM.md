# DESIGN_SYSTEM.md — Tokens

All visual values come from CSS custom properties defined in:

- [`web/src/styles/theme.css`](../../web/src/styles/theme.css) — colors, fonts, radii, shadows, eases
- [`web/src/styles/responsive-system.css`](../../web/src/styles/responsive-system.css) — spacing, type scale, control sizes, layout widths, z-index

> **Do not invent values.** If a value you need isn't a token, the
> answer is to **add a token**, not to hardcode. Adding a token is a
> deliberate change that goes through review.

---

## Typography

### Font family — ONE

```css
--font:           Oswald, 'Segoe UI', sans-serif;
--font-display:   Oswald, 'Segoe UI', sans-serif;
--font-condensed: Oswald, 'Segoe UI', sans-serif;
--font-mono:      'SF Mono', consolas, monospace;  /* numeric data only */
```

Oswald is variable (200–700), self-hosted at `/public/fonts/oswald/`.
**Never import Italiana, Cormorant, Manrope, Inter, system-ui, or any
Google Font.** No exceptions.

### Weight scale

Values below match `web/src/styles/theme.css`. **Do not edit this table
without also updating theme.css and verifying visually** — these are the
single source of truth that downstream pages copy from.

```css
--font-weight-regular:  400;  /* body text */
--font-weight-body:     400;  /* dense body / table cells */
--font-weight-label:    500;  /* form labels, KPI labels (uppercase) */
--font-weight-control:  600;  /* form controls, buttons */
--font-weight-heading:  600;  /* card / section headings */
--font-weight-display:  700;  /* page title / hero numbers */
```

Legacy `--fw-*` aliases (still recognised in shared.css for back-compat):

| Alias | Resolves to |
|---|---|
| `--fw-regular`        | `--font-weight-regular` (400) |
| `--fw-body`           | `--font-weight-body` (400) |
| `--fw-label`          | `--font-weight-label` (500) |
| `--fw-button`         | `--font-weight-control` (600) |
| `--fw-card-title`     | `--font-weight-heading` (600) |
| `--fw-section-title`  | `--font-weight-heading` (600) |
| `--fw-page-title`     | `--font-weight-display` (700) |

### Size scale (rem-based, scales with root)

```css
--fs-display:        2.5rem;    /* hero numbers on dashboards */
--fs-page-title:     2.25rem;   /* h1 — page title */
--fs-section-title:  1.55rem;   /* h2 — section heading */
--fs-card-title:     1.25rem;   /* h3 — card heading */
--fs-body:           1rem;      /* body text */
--fs-body-sm:        0.92rem;   /* dense body / secondary */
--fs-caption:        0.82rem;   /* captions */
--fs-label:          0.76rem;   /* form labels, table headers (uppercase) */
--fs-button:         0.92rem;
--fs-table:          0.9rem;    /* table cells */
--fs-table-cell-compact:   0.72rem;   /* AppDataTable desktop cells */
--fs-table-header-compact: 0.608rem;  /* AppDataTable desktop headers */
--fs-helper:         0.82rem;   /* helper text under fields */
--fs-error:          0.82rem;
--fs-kpi:            2.45rem;   /* KPI big number */
```

The compact table tokens are always exactly 20% below the responsive
`--fs-table` and `--fs-label` values:

| Viewport tier | `--fs-table-cell-compact` | `--fs-table-header-compact` |
|---|---:|---:|
| Desktop (> 1024px) | `0.72rem` | `0.608rem` |
| Tablet (768–1024px) | `0.688rem` | `0.608rem` |
| Mobile (< 768px) | `0.656rem` | `0.576rem` |

`AppDataTable` consumes these tokens only in its desktop/tablet table
branch. Cells use `--fw-regular` (400), headers and explicit emphasis
use `--fw-label` (500), and both use the compact `--lh-ui` line-height.
Below 768px the table branch is hidden and `MobileDataCard` keeps its
existing typography and touch-target tokens.

### Line-height

```css
--line-height-tight:  1.08;  /* display numbers */
--line-height-title:  1.16;  /* headings */
--line-height-body:   1.5;   /* paragraph text */
--line-height-ui:     1.25;  /* UI labels, buttons */
```

### Letter-spacing

```css
--ls-normal: 0;
--ls-label:  0.08em;  /* uppercase labels — REQUIRED for uppercase */
```

**Rule:** any uppercase text uses `letter-spacing: var(--ls-label)`.
Uppercase without tracking looks cramped.

---

## Color

### Pearl white + platinum, Diamond-led — approved 10 September 2026

The owner explicitly selected Pearl white + platinum, Diamond-led, after
rejecting the first ivory/gold and bronze-navigation treatment. This is the
current authenticated direction, superseding both that phase and the first
generic neutral-only Dashboard. Jewellery character comes from pearl
surfaces, platinum boundaries, graphite ink and clear hierarchy. Oswald,
information density, shared components, responsive behavior and business
rules remain unchanged. No ornamental diamond mark or logo is introduced. See
[VISION.md](VISION.md#design-direction) for the approved intent.

Runtime ownership is `web/src/styles/theme.css`, in
`:root:has(.shell)`. The authenticated document root supplies the palette
to both the shell and body-portalled dialogs/dropdowns. Auth screens retain
their existing palette. Earlier rollout sections below still define
behavior and geometry; this section owns their current visual treatment.

### Workspace surfaces

| Token | Authenticated value | Role |
|---|---|---|
| `--color-canvas` | `--color-neutral-50` · `#F4F6F8` | Pearl page canvas |
| `--color-surface` | `#FFFFFF` | White cards and controls |
| `--color-surface-muted` | `--color-neutral-25` · `#FBFCFD` | Quiet secondary surfaces |
| `--color-surface-raised` | `--color-neutral-0` · `#FFFFFF` | Floating panels |
| `--color-surface-inset`, `--color-canvas-subtle` | `--color-neutral-100` · `#EDF1F4` | Recessed detail regions |
| `--color-border`, `--color-canvas-strong` | `--color-neutral-200` · `#D9E0E5` | Structural separators |
| `--color-border-strong` | `--color-neutral-300` · `#BCC8D0` | Stronger separators |
| `--color-border-control` | `#7C8D99` | Default interactive field boundary |
| `--color-row-alt`, `--color-canvas-very-subtle` | `--color-neutral-25` · `#FBFCFD` | Alternating rows / quiet detail |

Keep operational records on calm surfaces. Home uses a consistent pearl
finish across all five summary cards. Material colors never replace labels,
monetary coverage, loading states or error/success signals.

### Text

| Token | Authenticated value |
|---|---|
| `--color-text-strong` | `--color-neutral-950` · `#14252F` |
| `--color-text` | `--color-neutral-900` · `#20333F` |
| `--color-text-soft` | `--color-neutral-700` · `#374B58` |
| `--color-text-muted` | `--color-neutral-500` · `#5F707C` |
| `--color-text-faint` | `--color-neutral-400` · `#8998A3` |
| `--color-text-inverse` | `--color-neutral-0` · `#FFFFFF` |

Additional neutral primitives are `--color-neutral-600: #4C606D` and
`--color-neutral-800: #293F4D`. Faint text is decorative/disabled only;
use muted or stronger text for labels, account counts, dates and help.

### Primary controls and focus

| Token | Authenticated value |
|---|---|
| `--color-primary` | `#304D60` |
| `--color-primary-hover` | `#223A4B` |
| `--color-primary-active` | `#182F3D` |
| `--color-primary-soft` | `#E9F0F4` |
| `--color-primary-border` | `#A7BAC7` |

The corresponding `--color-accent` roles alias these primary roles.
`--color-border-interactive`, `--color-focus` and `--accent` use primary;
`--accent-soft` uses primary-soft. Primary buttons use white labels and
graphite/platinum treatment, rather than inheriting a gold material color.

### Gold material

| Token | Authenticated value |
|---|---|
| `--color-gold-50` | `#F8F0DF` |
| `--color-gold-100` | `#ECDBB8` |
| `--color-gold-300` | `#D8B875` |
| `--color-gold-500` | `#B89556` |
| `--color-gold-600` | `#89652B` |
| `--color-gold-700` | `#6E5022` |

Gold remains available for material/category expression, not the default
workspace, navigation or primary action. Gold-300/500 are metal accents on
light surfaces, not small-text colors. Gold-600/700 provide readable gold
ink where that material has a relevant role.

### Diamond and Antique finishes

| Material role | Surface | Ink | Border |
|---|---|---|---|
| `--color-diamond-*` | `--color-diamond-surface: #F1F6FA` | `--color-diamond-ink: #38586D` | `--color-diamond-border: #C6D5DF` |
| `--color-antique-*` | `--color-antique-surface: #F4EBE2` | `--color-antique-ink: #876345` | `--color-antique-border: #DBC5AF` |

Material roles express appearance, not financial status. Preserve the
existing success, warning, danger and information tokens. In particular,
`--emerald` and `--emerald-soft` remain mapped to emerald-600/50 rather
than inheriting the graphite primary color.

### Pearl navigation

| Token | Authenticated value |
|---|---|
| `--color-nav-surface` | `#FBFCFD` |
| `--color-nav-raised` | `#EDF2F5` |
| `--color-nav-border` | `#D9E0E5` |
| `--color-nav-text` | `#344A59` |
| `--color-nav-muted` | `--color-neutral-500` · `#5F707C` |
| `--color-nav-accent` | `#38586D` |
| `--color-nav-active` | `#E5EDF2` |
| `--color-nav-active-text` | `#243E51` |

Navigation, content and data cards remain light. Active navigation uses
graphite text on a platinum tint; shell focus uses nav-accent. The earlier
dark bronze shell is superseded by this pearl navigation treatment.

### Glass and compatibility aliases

`--glass-fill` mixes surface at 84% with transparent;
`--glass-fill-strong` uses 96%; `--glass-fill-soft` mixes canvas at 72%.
`--glass-border` maps to the structural border, and
`--glass-border-hi` maps to the accent border. The focus halo
`--color-focus-ring` mixes the primary focus color at 20% with transparent;
`--gold-glow` aliases it. Components consume these variables rather
than reproducing the mixes.

Legacy `--bg`, `--surface`, `--text`, `--text-muted`, `--gold`,
`--gold-deep` and `--line` resolve through the existing semantic aliases.
Their runtime declarations remain in theme.css. Do not copy an old hex
value from an earlier screenshot or rollout into component CSS.

### Contrast and ownership

Opaque sRGB pair checks for the approved values:

| Foreground / background | Contrast |
|---|---:|
| Main text / card surface | 13.07:1 |
| Muted text / card surface | 5.13:1 |
| Muted text / inset | 4.51:1 |
| White label / primary | 8.91:1 |
| Primary / primary-soft | 7.74:1 |
| Gold-600 / gold-50 | 4.68:1 |
| Diamond ink / diamond surface | 6.93:1 |
| Antique ink / antique surface | 4.57:1 |
| Nav text / nav surface | 9.01:1 |
| Nav muted / raised nav | 4.55:1 |
| Active nav text / active platinum | 9.42:1 |
| Nav focus / active platinum | 6.37:1 |
| Control border / canvas | 3.16:1 |
| Control border / card surface | 3.43:1 |
| Control border / raised nav | 3.04:1 |

Do not apply opacity to the material inks or muted labels: several pairs
have limited contrast headroom. Gold-500 on the card surface is only
2.81:1. Material borders and the structural border (1.33:1 on white)
are decorative boundaries,
not sufficient focus indicators or the sole sign of an interactive control.
Default AppInput and AppDropdown boundaries use the stronger control-border
token. Outside the authenticated scope, these shared controls retain their
existing border fallback.
Verify actual composited glass, hover, selected, disabled and focus states
in the browser; these opaque calculations are not a rendered audit.

| Concern | Canonical owner |
|---|---|
| Palette, material/nav roles, glass aliases | `web/src/styles/theme.css` |
| Type/spacing, shell dimensions, breakpoints, touch targets | `web/src/styles/responsive-system.css` — geometry unchanged |
| Authenticated navigation, flyout and topbar treatment | `web/src/styles/shell.css` |
| Default AppInput field boundary | `web/src/components/shared/shared.css` — consumes `--color-border-control` |
| AppDropdown / SearchableSelect trigger and popup boundary | `web/src/components/ui/searchable-select.css` — consumes `--color-border-control` |
| Optional material KPI finish | `KpiCard.jsx` + `kpi.css`: `finish="gold" \| "antique" \| "diamond"` with the existing neutral accent |
| Home composition and uniform pearl summary treatment | `web/src/pages/Dashboard.jsx` + `web/src/styles/dashboard.css` — financial meaning, queries and source states unchanged |

The finish prop is an extension of the shared KPI, not a new page-level
card component. Existing accent variants and semantic delta meaning remain
intact. Shared controls, tables and portal surfaces consume semantic
tokens; any hardcoded legacy skin must be reviewed at its owning stylesheet.

---

## Spacing

Use the canonical spacing tokens defined in
[`theme.css`](../../web/src/styles/theme.css). Components must reference
these variables instead of typing raw spacing values:

```css
--space-0; --space-1; --space-1-5; --space-2; --space-3; --space-4;
--space-5; --space-6; --space-7; --space-8; --space-10; --space-12;
--space-16; --space-20; --space-24;
```

Do not invent a new spacing value in page or component CSS. If the scale
cannot express a required layout, propose a token-system change first.

Layout-level tokens:

```css
--page-pad-x:   clamp(1.5rem, 2.4vw, 2.5rem);   /* page horizontal padding */
--page-pad-y:   1.5rem;                          /* page vertical padding */
--section-gap:  1.25rem;                         /* between page sections */
--card-pad:     1.5rem;                          /* glass card interior */
--card-pad-sm:  1rem;                            /* compact card interior */
--grid-gap:     1rem;                            /* grid item gap */
--control-gap:  0.75rem;                         /* between adjacent controls */
```

---

## Radius

```css
--r-sm:       6px;
--r-md:       8px;
--r-lg:       8px;
--r-xl:       8px;
--r-card:     0.625rem;   /* 10px — glass cards */
--r-control:  0.55rem;    /* ~9px — inputs, buttons */
--r-modal:    0.875rem;   /* 14px — modals */
--r-pill:     999px;      /* pills, badges */
```

**Rule:** all radii within a viewport should be **consistent**. If
buttons are `--r-control` and the surrounding card is `--r-card`, that's
correct (nested radii decrease inward). Never mix `4px` and `12px`
buttons on the same screen.

---

## Shadow & elevation

```css
--shadow-card:
    0 1px 1px rgba(20, 19, 17, 0.04),
    0 14px 40px -26px rgba(20, 19, 17, 0.36);

--shadow-glass:
    inset 0 1px 0 rgba(255, 255, 255, 0.82),
    0 20px 55px -32px rgba(20, 19, 17, 0.44);

--shadow-pop:
    0 24px 70px -30px rgba(20, 19, 17, 0.48),
    inset 0 1px 0 rgba(255, 255, 255, 0.72);
```

**Elevation hierarchy** (z-index):

```css
--z-header:   200;
--z-dropdown: 1200;
--z-scrim:    1400;
--z-drawer:   1450;
--z-modal:    1500;
```

Stacking order — modal **always** beats drawer beats dropdown beats
scrim beats header. Do not introduce new z-index values; reuse these.

---

## Motion eases

```css
--ease-ios: cubic-bezier(0.32, 0.72, 0, 1);   /* default for UI */
--ease-lux: cubic-bezier(0.2, 0.8, 0.2, 1);   /* hero / large-distance */
```

See [MOTION_SYSTEM.md](MOTION_SYSTEM.md) for durations and patterns.

---

## Controls

```css
--control-h:     2.875rem;   /* 46px — default input / button height */
--control-h-sm:  2.5rem;     /* 40px — compact */
--touch-target:  2.75rem;    /* 44px — minimum tappable */
--icon-sm:       0.9rem;
--icon-md:       1.05rem;
--icon-lg:       1.25rem;
```

**Rule:** controls inside the same form / filter bar must share the same
height. Mixing `--control-h` and `--control-h-sm` in one row = broken.

---

## Layout widths

```css
--content-max:          112rem;   /* max page content width */
--modal-w:              34rem;    /* default modal width */
--drawer-w-responsive:  30rem;    /* form drawer / filter drawer */
--table-min:            48rem;    /* minimum table content width */
--table-min-wide:       64rem;
--cols-card-min:        17rem;    /* min column width in card grid */
--cols-kpi-min:         13.5rem;  /* min column width in KPI grid */
```

---

## Breakpoints

```css
--bp-mobile-max:   767px;
--bp-tablet-min:   768px;
--bp-tablet-max:   1024px;
--bp-desktop-min:  1025px;
```

Test order for every UI change: **360 → 390 → 430 → 768 → 1024 → 1280 → 1440**.

---

## Adding a token

If you genuinely need a value that doesn't exist:

1. Propose the token name + value + use case in plain text to the user.
2. Wait for approval.
3. Add to the **correct** file (`theme.css` for visual, `responsive-system.css` for layout).
4. Document it here in this file (DESIGN_SYSTEM.md) — same section as similar tokens.
5. Use the token, not the literal value.

Never hardcode "just this once."

## Dashboard foundation rollout — September 2026

The authenticated shell and Home Dashboard are the first implementation of
the approved Figma foundations. The existing runtime token files remain the
canonical source; this is a phased migration. Other reports retain their
current shared variants until their page review.

| Purpose | Canonical owner / token | Dashboard usage |
|---|---|---|
| Shell geometry | `responsive-system.css`: `--shell-sidebar-width`, `--shell-rail-width`, `--shell-header-height` | Existing 232px / 76px / 60px geometry, named once |
| Canvas, cards, borders | `--color-canvas`, `--color-surface`, `--color-border` | Current authenticated jewellery surfaces from the Color section |
| Primary action | `AppButton variant="brand"`: `--color-primary`, hover `--color-primary-hover` | White label; 44px default control; visible graphite focus outline |
| Route actions | `AppButton to="/route"` | Router link; disabled/loading removes destination and activation |
| Summary metric | `KpiCard accent="neutral"` | Consistent pearl treatment across five separate Home cards; Oswald KPI value |
| Operational list | `AppDataTable` with `mobileCard` and `pagination` | Shared table/mobile-card states and attached fixed-15 footer |

Home uses one shell h1, a compact context header, five separate summary
metrics, a full-width target report, and a compact role-filtered shortcut
strip. The former competing Quick Access side column is superseded. Mobile
uses two metric columns and full-width showroom cards; the fifth Avg Bill
card spans both columns in a compact horizontal layout. Dates are context
labels because Home's
existing endpoints expose fixed current/day windows; filter controls must
not imply a date range the page does not request.

Healthy source explanations belong in the collapsed Data details section.
Dates, scope, partial/missing coverage, stale/error warnings and relevant
retry actions remain visible outside it. Keep any comparison caveat beside
its percentages, including when both are in Data details. Never let a
collapsed explanation hide a financial qualification. Sales MTD can end
before Kitty's through-today window; both windows remain explicit.

The Dashboard's five-column table opts into the existing `--fs-table` token
for readable amounts; legacy compact reports keep their current table size.
At 768px and above, its data region is `12 × --control-height-md` (528px),
with internal scrolling and the pagination footer outside that scroll area.
Loading, successful-empty, request-error and populated states retain this
same footprint. Mobile cards use natural document flow. KPI containers reserve
`--space-24 + --space-8` (128px minimum), growing for wrapped labels. The compact
horizontal Avg Bill card on phone/tablet uses `--control-height-md + --space-8`
as its smaller minimum; its value remains separate from all other cards.

The mobile shell is modal: the main region becomes inert, body scrolling is
locked, Tab remains in navigation, and Escape restores the menu trigger.
Opening animates only transform; visibility becomes immediate so focus is
never attempted on a hidden control. The collapsed desktop rail opens a
group on both hover and click, with Escape/blur dismissal.

Data presentation follows the existing service contracts: pulse dates come
from its response, showroom activity is labelled "Showrooms with sales",
and missing values never pass through formatters that convert them to zero.
All returned target-less showroom rows remain visible with "Not set" and no
invented achievement percentage. Existing overall calculations are retained.
Each showroom shows Sale, Diamond, Antique / PJWS and Kitty actual, target
and achievement values. Diamond and Antique show their ratio of the same
showroom's total sale separately from target achievement. Prefer the supplied
`actual_ratio`; when absent, derive the display ratio from that response's
category actual and positive showroom Sale actual, using the service's
one-decimal rounding. Pending or known missing coverage cannot produce a
derived ratio. Do not clamp signed or greater-than-100 ratios.

For Diamond/Antique ratio targets, show the active tier's percentage and its
resolved rupee amount. Absolute targets remain rupee amounts. Never select a
different tier in the UI. Kitty uses `heads.kitty`: gross new monthly Kitty
value. A missing head is unavailable, not zero; a configured zero target is
distinct from an unset target. The aggregate above the table remains Sale.

Desktop keeps one compact row per showroom, with Sale, Diamond, Antique /
PJWS and Kitty as separate columns. Each metric cell presents its actual
value, any category ratio, target and achievement together. Ratio targets
keep their resolved rupee amount in the full-value tooltip. Mobile showroom
cards arrange the four labelled metric blocks in a 2×2 grid, preserving the
same value/context/target/achievement hierarchy.
The showroom report uses `AppFilterBar`, `AppInput` search and the searchable
multi-select `AppDropdown`. Options retain the complete access-scoped report
roster, including targetless entries. Name/code search intersects selected
showrooms; an empty selection means all report showrooms. Search and selected
IDs persist in the Dashboard URL, and filter changes reset the shared fixed-15
pager. Mobile moves controls into the filter drawer, with removable active
chips and the export action outside. Escape first closes a nested dropdown.
Filtering affects the showroom list and CSV only; the overall Sale summary
retains its labelled all-visible-showroom scope. Export uses shared CSV helpers
and includes all matching rows across pages, full numeric amounts, separate
category ratios and target achievement, explicit missing/pending states and
the report month. Spreadsheet formula-leading identity text is escaped.
The frontend cannot recover missing branches or source completeness that the
server does not return. See `salesInsights.service.js` and `targets.service.js`.

Figma source: file `pkInEOuYumXW2M2vyRwDAJ`, desktop `29:3`, mobile `30:70`.
Figma examples use illustrative data; runtime uses the authenticated API.

## Sales Overview rollout — September 2026

Sales Overview uses the same shared foundation through `SalesDashboard.jsx`
and the route-scoped `sales-dashboard.css`. The globally imported legacy
`sales-overview.css` continues to serve other reports. Do not change its
generic `.sov-*` rules to style this page.

The canonical control owners are `AppFilterBar`, `AppDropdown`,
`AppDatePicker` and `AppButton`. The existing `from`, `to` and single `branch`
URL parameters remain the filter contract. Presets retain their existing
calendar calculations; showroom options come from the complete authorized
roster returned by Sales Insights. Phone filters use the shared modal drawer,
with live changes, reset and a closing Show results action. An inline dropdown
panel stays within the scrollable drawer. This page's API accepts one showroom
at a time; the Home report's client-side multi-selection is a different scope.

### Current Pearl composition

Four main `KpiCard accent="neutral"` summaries show Total Sale, Kitty, Bills
and Avg Bill Value. Total Sale, Bills and Avg Bill Value use the same
`overview.totals` response; they do not use a paginated showroom subtotal or
the pulse response. Kitty retains its separate range response and never
enters jewellery Sale or average-bill calculations. Supporting pieces,
accounts and the relevant dates remain beside their figures.

Last Month and Last Year remain visible as two compact shared comparison
cards below the main row. Keep their returned windows, new-showroom
"Not comparable" guard, like-for-like showroom counts and existing comparison
basis. Growth labels say "Current vs LM" and "Current vs LY" so they cannot
be mistaken for the prior period's own growth. Headline growth and
like-for-like growth remain distinct. Main cards use a 128px token-based
minimum and 12px padding. Comparison cards use an 88px minimum and 8px
vertical padding inside a borderless comparison row.
Loading and loaded content share their respective minimum and may grow for
long context. Oswald weights and spacing follow the Pearl Home hierarchy.

Healthy counts and provenance are available through collapsed Data details.
Comparison qualifications, scope, dates, partial/missing coverage, errors,
cached-refresh warnings and retries remain visible. Missing values must read
"No data" or "Unavailable"; they never pass through a money formatter that
converts null to zero. Each source retains its own loading and retry state.

Category Share is paired with the category amount, while pieces and weight
remain visible at every width, with carats for Diamond and grams for the
other existing categories. The page uses semantic primary/focus and control
boundary roles; it must not restore the superseded gold interaction skin.

Showroom, RSO and vendor lists use `AppDataTable` with explicit `MobileDataCard`
fields, named detail links and attached fixed-15 `AppPagination` footers.
Desktop data containers reserve `10 × --control-height-md` (440px); mobile
cards use natural document flow. Showroom page count falls back to
`ceil(total / perPage)` when the response omits `pages`. A separate "Page total"
summary must not claim a 100% network share. Daily Trend follows Showroom
Performance, before RSO Performance and Vendor Contribution. Its readable
date/value/bills/pieces representation keeps details available without
hovering. Existing date/showroom expansion, mounted-query timing and all
attached pagination behavior remain unchanged.

Known service limitations remain open: the showroom performance endpoint
starts from sales facts and can omit roster branches with no matching sales;
its user-role category query also needs an employee-scope review. These are
backend corrections, not reasons to invent rows, coverage, zero values or
alternative calculations in the presentation layer.

### Shared dropdown consistency

`SearchableSelect.jsx` owns single and multiple selection behavior, including
direct legacy consumers and the `AppDropdown` wrapper. Its `ss--foundation`
marker and `components/ui/searchable-select.css` own the shared appearance:
44px triggers, 8px corners from `--radius-md`, 12px side padding from
`--space-3`, semantic surfaces, visible semantic focus and semantic error states.
The clear action reserves space before the common trailing caret. Search,
options and clear/select-all actions retain a minimum 44px touch target.
Multiselect counts and named actions remain visible in narrow panels.

Page styles may control the field width and popup placement, including the
mobile filter drawer's inline popup. They must not invent control heights,
corners, fonts, colors or selected states. The canonical stylesheet overrides
the old 36/48px toolbar skins and important indigo/cream rules. Selection,
creation, loading, disabled, clear and ARIA behavior remain unchanged.

Eighteen raw native selects remain in nine older CRM, stock, sales and target
pages. They are a separate migration inventory, including controls that save
records on selection; they are not covered by the shared dropdown appearance
claim. Review those flows before replacing their controls.

### Kitty as a separate sales head and daily showroom details

Home uses five compact KPI cards: Today's Sale, Kitty (FTD), Sales (MTD),
Kitty (MTD) and Avg Bill Value. Each Kitty period has its own card, amount,
accounts and source state. `ResponsiveGrid` supports the opt-in desktop
five-column layout; phone/tablet layouts pair the daily and monthly cards,
with Avg Bill Value spanning the final row. Showroom and RSO counts remain
available in Data details. Sales MTD dates are visible in its own card.
FTD queries today
through today and handles its source failure independently. On the first day
of a month, both observers share the same query and Refresh requests it once.
Sales Overview includes both Kitty and Avg Bill Value as separate main
summaries for the selected range; prior-period sales sit in the compact
comparison row. Kitty uses gross NEW value and new
accounts from the scoped read-only `/sales/kitty-range` endpoint. Jewellery
sale, category share denominators and comparisons never include Kitty.

Each Kitty summary discloses its own returned dates and coverage. Partial
amounts have an "Available" qualifier; missing values are not zero. Source
failure and refresh have independent retry controls. Source permissions and
opening dates are applied on the server, including own-RSO access.

Daily Trend includes every calendar day in the selected range. Shared
`AppDataTable` expansion opens a date, then a showroom. The date fetches
`/sales/daily-showrooms` and same-day Kitty only when opened. The complete
permitted active roster remains visible with distinct not-trading,
before-opening and no-data states. Category value, share, pieces and weight
appear beside a separate Kitty value/accounts block. Signed sale values
and category shares are preserved, including returns.

The expanded date uses natural height; its showroom table reserves one
440px data window on desktop and has an attached fixed-15 footer. Mobile
uses natural-flow cards with two-column category details. Both source
failures retain the other source's available data; loading and error remain
inside the same report container. Closing a date unmounts its reader;
reopening can use the scoped query cache. No per-showroom report requests,
database tables, migrations or new dependencies are needed.

### Shared ERP forms and module rollout — 10 September 2026

The approved Pearl treatment now applies to authenticated module surfaces,
not only Home and Sales Overview. `KpiCard` defaults to `surface="pearl"`:
quiet white surfaces and plain icons, with semantic growth indicators.
`surface="accent"` retains the explicit legacy accent presentation where a
future reviewed use genuinely needs it. Category, status and chart meaning
is not changed by a surface migration. Showroom identity badges use the
primary-soft/platinum roles rather than a decorative purple gradient.

`AppInput` and `AppTextarea` own labels, hints, invalid state and description
IDs. Their change signature remains `(value, event)`. External description
IDs are merged with the currently rendered hint or error. `AppTextarea`
auto-grows by default and preserves forwarded refs; `autoGrow={false}` is
available where an existing form deliberately owns its row height.

`AppInput layout="inline"` is for editable table cells or an existing
associated label. It renders the same canonical input without extra layout
wrappers, preserving native `id`, `name`, value, numeric/date constraints,
ref, blur and keyboard events. Fields requiring a managed label, hint,
error, adornment or password toggle use the normal field layout. Native
file, checkbox and radio inputs remain inside their typed/shared owners;
replacing them with a text field is not a valid migration.

Controls use the 44px height token, white surfaces, control boundary token,
normal label tracking and visible focus. Drawer padding and form gaps use
16px tokens. Mobile footers respect safe-area padding; long forms scroll
inside the drawer. `AppButton contentLayout="grid"` lets existing report
headers keep their grid cells while retaining shared button semantics.
Navigation actions use `AppButton to` rather than nested Link/button pairs.
`PageContainer` defaults to `section`; the authenticated shell owns `main`.

`useModalFocus` owns modal stacking, background inert state, body scroll
locking, Tab/Escape behavior and focus restoration. FormDrawer, confirmation,
reason, bulk-upload, stock drill-down and photo overlays reuse it. A nested
popup consumes Escape before its parent; busy confirmations cannot dismiss.
When a focused submit is disabled during a save, focus stays inside the top
modal. Existing per-form cancel/close/save guards remain authoritative.

`AppDatePicker` wraps the shared native DateDisplayField: localized visible
text, native date constraints and keyboard picker behavior. Existing native
month and correction-date semantics remain in inline AppInput where the
form owns labels/IDs or clear-to-revert behavior. Non-searchable dropdowns
support Arrow keys, Home/End and typeahead while open; Enter commits the
highlighted choice. Highlight movement alone never saves an inline editor.

Sales drill and CRM date toolbars use AppFilterBar mobile drawers. Existing
instant date/preset changes remain instant; closing Show results does not
introduce a second commit. Existing independently scoped list filters keep
their original scope. The native Figma Forms & ERP workflows page contains
reusable fields and representative branch/list/filter states, not a claim
that every routed page has an individual Figma frame.

### Interactive spacing — 10 September 2026

Hover feedback keeps the same geometry as the resting control. A text action
with a filled hover surface must retain an inset: compact report identities,
clear actions and sortable headers use `--space-1` vertically and `--space-2`
horizontally. Approval-card text uses `--space-2` on every side with
`--space-1` between text lines. Home shortcuts use `--space-2` / `--space-3`
padding and `--space-2` between rows. Do not reset these actions to zero
padding while retaining the shared ghost hover fill.

`AppButton` applies an inline flex layout and `--space-2` gap to labels with
a direct SVG child. Text-only labels keep their normal ellipsis behavior;
structured report headers retain `contentLayout="grid"` and their existing
layout. Icon-only actions use a centered `--touch-target` square with zero
text-button padding so the glyph cannot collapse inside the control.

AppDropdown option lists use `--space-2` outer padding, `--space-1` between
adjacent options and the existing `--space-2` / `--space-3` option inset.
Each option retains the `--control-height-md` minimum height. Hover and
keyboard highlight may change paint, never padding, gap, border width or size.

Achievement showroom and salesperson rows use `--space-1` between cards and
at the list edges. Alternate rows use neutral `--color-row-alt`; the platinum
`--color-primary-soft` fill identifies hover. A hovered row must never merge
visually with the next stripe. Row headers use `--space-2` / `--space-3`
padding and inherit the card radius. Focus outlines sit inside clipped cards.

### Toolbar, footer and report spacing — 11 September 2026

EntityToolbar owns search/action geometry across modules. Wide toolbars align
search and controls on one baseline; below48rem usable container width, search
spans the row and actions wrap from the start with token gaps. Missing search or
action slots do not reserve an empty column. Controls use the44px height token.
Module CSS may style surfaces and labelled date groups, not fork this layout.

A composed FormDrawer footer spans the entire footer grid, including tablet
layouts. Status/help text has its own line, actions wrap without shrinking their
labels, and each mobile action retains a44px target. Product delete reasons are
visible inside the drawer, associated with the disabled action, and use the
neutral inset surface. CRM total rows use `--space-2` above the total and a token
top separator, preserving numeric columns and the attached pagination footer.
