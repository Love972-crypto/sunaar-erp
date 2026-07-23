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

### Surfaces (light theme — only theme)

```css
--bg:        #f4f6f1;   /* page background */
--bg-soft:   #fffdf8;   /* card surface (warm white) */
--bg-deep:   #e5e2d8;   /* recessed surface */
--surface:   #fffdf8;
--surface-2: #f7f1e3;
--surface-3: #edf6f1;
```

### Glass

```css
--glass-fill:         rgba(255, 253, 248, 0.82);
--glass-fill-strong:  rgba(255, 253, 248, 0.96);
--glass-fill-soft:    rgba(255, 253, 248, 0.68);
--glass-border:       rgba(39, 32, 24, 0.12);
--glass-border-hi:    rgba(200, 161, 90, 0.44);  /* gold-tinted border */
--glass-rim-top:      rgba(255, 255, 255, 0.92);  /* inner top highlight */
--glass-rim-bot:      rgba(39, 32, 24, 0.05);
--glass-blur:         20px;
--glass-sat:          150%;
```

Use the `.glass` class from globals.css for any frosted card. **Never**
recompose `backdrop-filter` inline.

### Text

```css
--ink:        #141311;   /* pure ink — rarely used directly */
--ink-2:      #24221e;
--ink-3:      #373127;
--text:       #24221e;                            /* default body */
--text-soft:  rgba(36, 34, 30, 0.74);             /* secondary */
--text-muted: rgba(36, 34, 30, 0.56);             /* tertiary */
--text-faint: rgba(36, 34, 30, 0.34);             /* placeholder, disabled */
--text-inv:   #fffaf0;                            /* on dark / on gold */
```

### Accent — gold (sparingly)

```css
--gold:      #c8a15a;
--gold-soft: #ead39a;
--gold-deep: #8d6528;
--gold-glow: rgba(200, 161, 90, 0.24);
```

**When to use gold:**
- Primary button background
- Active nav state indicator (subtle)
- Focus rings on critical controls
- Hairlines under brand wordmark or section dividers

**When NOT to use gold:**
- As a body text color (use `--text`)
- As a default border (use `--glass-border`)
- For decorative flourishes
- More than ~2 gold elements visible per viewport

### Semantic

```css
--emerald:      #11745f;   /* positive / growth */
--emerald-soft: #dff1ea;
--ruby:         #a8463f;   /* negative / loss */
--sapphire:     #275a82;   /* informational chart series */
--danger:       #b84b43;   /* errors */
--success:      #237858;   /* confirmations */
--info:         #315f86;
```

### Lines

```css
--line: #ded8ca;  /* default divider / table border */
```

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
