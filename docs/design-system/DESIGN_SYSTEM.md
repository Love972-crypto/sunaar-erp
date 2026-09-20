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
--fs-table-cell-compact:   0.8125rem; /* AppDataTable desktop cells — 13px */
--fs-table-header-compact: 0.6875rem; /* AppDataTable desktop headers — 11px uppercase */
--ls-table-header:         0.05em;    /* AppDataTable header tracking */
--fs-helper:         0.82rem;   /* helper text under fields */
--fs-error:          0.82rem;
--fs-kpi:            2.45rem;   /* KPI big number */
```

Table text is 13px under the Pearl & Platinum decision of 14-Sep-2026
(it was 11.5px). Tablet and mobile never go below 12.5px cells and
10.5px headers:

| Viewport tier | `--fs-table-cell-compact` | `--fs-table-header-compact` |
|---|---:|---:|
| Desktop (> 1024px) | `0.8125rem` (13px) | `0.6875rem` (11px) |
| Tablet (768–1024px) | `0.78125rem` (12.5px) | `0.65625rem` (10.5px) |
| Mobile (< 768px) | `0.78125rem` (12.5px) | `0.65625rem` (10.5px) |

`AppDataTable` consumes these tokens only in its desktop/tablet table
branch. Cells use `--fw-regular` (400); headers are uppercase with
`--ls-table-header` tracking; headers and explicit emphasis use
`--fw-label` (500), and both use the compact `--lh-ui` line-height.
Right-aligned numeric cells keep tabular numerals. Row hover and
selection change only the background (`--color-row-hover` /
`--color-row-selected`), so row height is stable. Below 768px the table
branch is hidden and `MobileDataCard` keeps its existing typography and
touch-target tokens. `vendors-pages.css` and `SchemeCalling.css` also
read these two tokens.

Accessibility props (cleanup U106): `selectionLabel(row, index)` names each
row checkbox and mobile-card checkbox ("Select order VO-202609-0042"); without
it the row's tag or name is used, never a bare "Select record" when a page
can say more. `sortState = { key, direction }` puts `aria-sort` on the sorted
column's header (`ascending` or `descending`) and `aria-sort="none"` on every
other column marked `sortable: true`; the sort buttons inside the headers
carry no `aria-pressed`.

### Body size pin (owner decision U044, 19-Sep-2026)

`web/src/styles/globals.css` pins `body` (and legacy `.data-table td`,
`.field-input`, `.date-field input`, `.search-control input`) to
`--fs-body-3` with `!important`: **13px** on desktop and tablet, **12px**
at 720px and below. The owner raised everyday body text from 12px / 11.5px
to these values in the eighth batch of
`docs/implementation/OWNER_DECISIONS_2026-09-14.md` (U044). The pin still
overrides `--fs-body` for unstyled text, and its selectors are unchanged
because many pages depend on it; folding it into this scale remains a
separate consolidation. Shared components set their own token sizes and
are unaffected. `web/test/pearl-tokens.browser.mjs` asserts the computed
body size at every width it checks.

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

## Color — Pearl & Platinum

> **Approved palette.** On 14-Sep-2026 the owner adopted **Pearl &
> Platinum** app-wide ([owner decisions, OQ-18 Palette](../implementation/OWNER_DECISIONS_2026-09-14.md);
> approved [design canvas](https://claude.ai/code/artifact/2cef3ac7-72e9-4bda-a9f9-d7ec79065fa0)).
> This resolves the indigo-vs-Pearl documentation conflict in favour of
> Pearl & Platinum. The Anvatrix indigo palette in
> [RULEBOOK.md](RULEBOOK.md) §2 and [MASTER_COMPONENTS.md](MASTER_COMPONENTS.md)
> ("design v2": `#4f46e5` → `#7c3aed`, canvas `#f6f8fc`, "no gold",
> Others `#5e4269`) and the warm cream values that used to be listed here
> are **superseded**. The values below mirror
> [`theme.css`](../../web/src/styles/theme.css); if they ever differ,
> theme.css wins and this file must be corrected.

### Roles — one job per colour family

| Role | Family | Use | Never |
|---|---|---|---|
| **Action** | Gold | Primary buttons, active navigation item, focus rings, brand hairline | Body text, provenance labels, decoration |
| **Provenance** | Ice | Scope, source and as-of labels (topbar page label, "Synced 06:12 IST", "Targets · September 2026"), table row hover and selection | Actions or state |
| **State** | Semantic green / amber / red / blue | Success, warning, danger, info — always with an icon or words | Decoration, category series |
| **Data** | Ink (platinum neutrals) | Text, figures, borders, surfaces | — |

Category colours are a separate data-series role (see below) and are
always paired with a text label.

### Neutral primitives — platinum

```css
--color-neutral-0:   #ffffff;
--color-neutral-25:  #fafaf9;
--color-neutral-50:  #f7f7f5;   /* pearl canvas */
--color-neutral-100: #efefec;
--color-neutral-200: #e3e5e8;   /* platinum line */
--color-neutral-300: #c9cdd2;
--color-neutral-400: #9aa0a8;
--color-neutral-500: #656c75;   /* muted text */
--color-neutral-600: #4b525a;
--color-neutral-700: #3a4047;
--color-neutral-800: #2a2f35;
--color-neutral-900: #1c2024;   /* charcoal ink text */
--color-neutral-950: #111418;
```

### Surfaces, lines and text (light)

```css
--color-canvas:              #f7f7f5;   /* page background */
--color-canvas-subtle:       #efefec;
--color-canvas-strong:       #e3e5e8;
--color-canvas-very-subtle:  #f3f5f7;   /* inline panels, expanded rows */
--color-surface:             #ffffff;   /* cards, tables */
--color-surface-muted:       #fafaf9;   /* table headers, drawer footers */
--color-surface-inset:       #efefec;   /* hover fills, neutral chips */
--color-row-alt:             #fafaf9;   /* zebra rows */
--color-border:              #e3e5e8;
--color-border-strong:       #c9cdd2;
--color-border-interactive:  rgba(28, 32, 36, 0.28);
--color-text:                #1c2024;   /* 16.4:1 on surface */
--color-text-soft:           #3a4047;
--color-text-muted:          #656c75;   /* 5.3:1 on surface, 5.0:1 on canvas */
--color-text-faint:          #9aa0a8;   /* placeholder, disabled only */
--color-text-inverse:        #ffffff;
```

### Accent — gold (actions only)

The gold family is unchanged by the palette adoption.

```css
--color-accent:        #b8862f;                    /* brand hairline */
--color-accent-hover:  #94681e;                    /* primary button fill, active nav, focus */
--color-accent-active: #715017;                    /* primary button hover/pressed */
--color-accent-soft:   #fbf4e7;                    /* active nav item fill */
--color-accent-border: rgba(184, 134, 47, 0.34);   /* active nav border, focus ring */
```

**When to use gold:** primary button background, the active sidebar
item, focus rings, the hairline under the brand wordmark.

**When NOT to use gold:** body text (fails 4.5:1), provenance or scope
labels (use ice), default borders (use `--color-border`), decoration, more
than ~2 gold elements per viewport.

### Provenance — ice

```css
--color-ice-50:  #f3f6fa;
--color-ice-100: #eef3f8;
--color-ice-200: #d3dfeb;
--color-ice-600: #48688f;

--color-provenance:        var(--color-ice-600);   /* label text, icons */
--color-provenance-soft:   var(--color-ice-100);   /* label fill */
--color-provenance-border: var(--color-ice-200);   /* label border */
--color-row-hover:         var(--color-ice-50);    /* AppDataTable hover */
--color-row-selected:      var(--color-ice-50);    /* selected / expanded rows and cards */
```

The topbar page label uses the provenance trio. Table hover and
selection change the background only, never the border width, so row
height is stable.

### Semantic state (unchanged)

```css
--color-success: #176344;   --color-success-soft: #e9f7ef;
--color-warning: #875700;   --color-warning-soft: #fff7e6;
--color-danger:  #a63229;   --color-danger-soft:  #fff0ee;
--color-info:    #234f9d;   --color-info-soft:    #eaf2ff;
```

The emerald family (`--color-primary`, `--color-primary-soft`,
`--color-primary-border`) remains as a data role for existing screens. It
is no longer used for hover or selection.

### Category series

```css
--color-category-gold:    #94681e;   /* Gold plain */
--color-category-diamond: #234f9d;   /* Diamond */
--color-category-pjws:    #a63229;   /* Antique / PJWS — one category */
--color-category-others:  #6d5bb0;   /* Others (was #5e4269) */
```

Dark theme (`[data-theme="dark"]`, `system-dark`): the light values fall
below 3:1 on the charcoal surface (Diamond 2.25:1, PJWS 2.61:1), so the
same hues step up in lightness:

```css
--color-category-gold:    #bd8630;   /* Gold plain */
--color-category-diamond: #3072d0;   /* Diamond */
--color-category-pjws:    #c04730;   /* Antique / PJWS — one category */
--color-category-others:  #9c7ae8;   /* Others */
```

The old Others `#5e4269` read as grey: it failed the palette validator's
lightness band and chroma floor. The new set passes colour-blind
separation, normal-vision distance and 3:1 contrast in both themes.
Charts always pair colour with a label. Consumers use CSS classes, never a
hex in JSX.

### Stock-age ramp

The five action buckets shared by Stock Overview, Stock Category and
Vendor Turn: Normal <90 d · Monitor 90-179 d · Push 180-269 d ·
Clearance 270-364 d · Dead 365 d+. This is a **state** ramp (healthy green,
then darker and more severe, ending in inert charcoal for dead stock), not
a category series: its steps are their own values, so an age bar never
reuses a category colour. It always carries a text label (the bucket name,
with values in the legend).

```css
/* Light */
--color-age-normal:    #176344;
--color-age-monitor:   #b4902e;
--color-age-push:      #ca4a27;
--color-age-clearance: #8d1d0a;
--color-age-dead:      #2a2f35;

/* Dark ([data-theme="dark"], system-dark) */
--color-age-normal:    #72d39d;
--color-age-monitor:   #eae142;
--color-age-push:      #faa871;
--color-age-clearance: #e7624b;
--color-age-dead:      #6d747c;
```

Validated as adjacent segments of a stacked bar: light, normal-vision
dE >= 16.0 and colour-blind dE >= 8.5 between neighbours, every step
>= 3:1 on `--color-surface` (Monitor is 2.9:1 on `--color-surface-muted`,
so every bar keeps its labelled legend); dark, normal-vision dE >= 15.9,
colour-blind dE >= 8.5, every step >= 3:1 on the dark surface.

### Glass and shadow colour

```css
--glass-fill:        rgba(255, 255, 255, 0.84);
--glass-fill-strong: rgba(255, 255, 255, 0.96);
--glass-fill-soft:   rgba(247, 247, 245, 0.72);
--glass-border:      rgba(28, 32, 36, 0.12);
--glass-rim-top:     rgba(255, 255, 255, 0.92);
--glass-rim-bot:     rgba(28, 32, 36, 0.05);
/* --elevation-* shadows use charcoal ink rgba(20, 24, 28, …) */
```

Use the `.glass` class from globals.css for any frosted card. **Never**
recompose `backdrop-filter` inline.

### Dark theme (`[data-theme="dark"]`, `system-dark`)

Neutral charcoal, no green tint:

```css
--color-canvas: #0f1113;   --color-surface: #16191c;   --color-surface-raised: #1c2024;
--color-border: rgba(230, 233, 236, 0.12);   --color-border-strong: rgba(230, 233, 236, 0.2);
--color-text: #eceef0;     /* 15:1 on surface */
--color-text-muted: #9aa1a9;   /* 6.7:1 on surface */
--color-provenance: #9db6d6;
--color-provenance-soft: rgba(157, 182, 214, 0.14);
--color-provenance-border: rgba(157, 182, 214, 0.32);
--color-row-hover: rgba(157, 182, 214, 0.08);   /* also --color-row-selected */
```

### Legacy aliases

`--bg`, `--surface`, `--surface-2`, `--ink*`, `--text*`, `--gold*` and
`--line` are compatibility aliases that resolve to the tokens above. New
code uses the `--color-*` roles.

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
