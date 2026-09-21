# ACCESSIBILITY.md — A11y Standards

> Accessibility is not a feature — it's a baseline. Build it in from
> day one. Showroom owners include older users, users in bright
> sunlight on phones, users with one hand on a counter, users with
> imperfect English literacy. All of them are our users.

Sunaar targets **WCAG 2.1 AA** at minimum.

---

## Color contrast

| Element | Minimum ratio |
|---|---|
| Body text on background | **4.5 : 1** |
| Large text (≥ 18pt or 14pt bold) | **3 : 1** |
| UI components (borders, icons) | **3 : 1** |
| Focus indicators against adjacent colors | **3 : 1** |

Verify with a tool (browser DevTools "Inspect Accessibility", axe,
WAVE) — never eyeball.

**Sunaar specifics:**

> Superseded by Pearl & Platinum (docs/implementation/OWNER_DECISIONS_2026-09-14.md, OQ-18). Runtime tokens: web/src/styles/theme.css; reference: docs/design-system/DESIGN_SYSTEM.md "Color — Pearl & Platinum".

- `--color-text` (#1c2024) on `--color-canvas` (#f7f7f5) ≈ 15.3:1 ✓,
  on `--color-surface` (#ffffff) ≈ 16.4:1 ✓
- `--color-text-muted` (#656c75) on `--color-surface` ≈ 5.3:1 ✓, on
  `--color-canvas` ≈ 5.0:1 ✓ — still check before using it for small
  non-decorative text on tinted fills
- **Gold is for actions only, never body text** (OQ-18). Gold-600
  `#94681e` (`--color-accent-hover`, 4.9:1 on white) fills primary
  buttons and draws the focus ring (`--color-focus`). Gold-500 `#b8862f`
  (`--color-accent`, 3.2:1 on white) fails 4.5:1 as text and is used only
  for the brand hairline.
- ~~`--text` #24221e on `--bg` #f4f6f1; gold `--gold` #c8a15a~~ — old warm
  palette, superseded.

---

## Touch targets

- **Minimum 44 × 44 px** on mobile (use `--touch-target`).
- 8px+ spacing between adjacent targets.
- Icon-only buttons must have a 44px hit zone — add padding even when
  the icon is 16px.

---

## Keyboard navigation

Every interactive element must be reachable and operable via keyboard.

### Global keys

| Key | Action |
|---|---|
| `Tab` / `Shift+Tab` | Move focus forward / backward |
| `Enter` | Activate focused button / submit focused form |
| `Space` | Activate button, toggle checkbox |
| `Esc` | Close open modal / drawer / dropdown |
| `/` | Focus page's primary search input (if present) |
| `Arrow keys` | Navigate menu / dropdown / date picker |

### Tab order

- Top-down, left-right matching visual order.
- Sticky elements (filter bar) are included in tab flow.
- Skip-to-content link should be available on every page (currently
  pending — implement when adding the top nav).

### Focus trap

- Modals trap focus inside until closed (cycle within modal on Tab).
- Drawers trap focus inside (`FormDrawer` enforces).
- After close, return focus to the element that opened the overlay.

---

## Focus indicators

> Superseded by Pearl & Platinum (docs/implementation/OWNER_DECISIONS_2026-09-14.md, OQ-18). Runtime tokens: web/src/styles/theme.css; reference: docs/design-system/DESIGN_SYSTEM.md "Color — Pearl & Platinum".

Every focusable element shows a visible focus ring, from the focus pair in
`theme.css` (`--color-focus` / `--color-focus-ring`, defined in both
themes):

```css
:focus-visible {
    outline: 2px solid var(--color-focus);          /* gold-600 #94681e */
    outline-offset: 2px;
    box-shadow: 0 0 0 4px var(--color-focus-ring);  /* rgba(184, 134, 47, 0.34) */
}
```

The old `var(--gold)` outline with a `var(--gold-glow)` halo is superseded
everywhere, not only in new code. OWNER_DECISIONS batch 13 (20-Sep-2026,
CLEANUP-R2-G7-FU5) moved the last twelve `:focus-visible` rules in
`web/src/components/shared/shared.css` onto the `--color-focus` /
`--color-focus-ring` pair, so no shared-component focus ring is
grandfathered on the aliases any more. Two of those twelve shared their
declarations with `:hover` / `.is-active` / `:focus-within`; the
`:focus-visible` selectors
were lifted into rules of their own so the focus ring darkened and those
other states kept their gold, which is what the owner asked for.

`--gold` and `--gold-glow` still exist, but for FILLS, borders, gradients
and the payment-method colours only — never for a focus ring. Three
`:focus-visible` rules in `shared.css` still read the alias through its
literal fallback form, `var(--gold, #c8a15a)` (`.vp-card`, `.vo-kpi`,
`.kpi-card--clickable`), and `.payment-rank-row.is-clickable` reads
`var(--gold-deep)`; those four were outside the owner's twelve and are
recorded as an open follow-up, not as an exemption. So are the focus
rings still on `var(--gold)` in other sheets — `.customer360-link`,
`.customer360-back`, `.customer360-tab`, `.customer360-panel` and
`.customer360-queue__item` in `Customer360.css`, `.topbar-signout` and
`.sb-toggle` in `globals.css`, and `.vnx .vaq-checkbox input` in
`vendors-pages.css`. Batch 13 scoped this change to `shared.css`; those
sheets need the owner's word before they move.

**Open, and a design call, not a bug fix: `--app-focus-width` is read but
never defined.** Four declarations read `var(--app-focus-width)` —
`shared.css:7307` (`.sales-page .sales-trend-card:focus-visible`),
`shared.css:8451` and `shared.css:8464` (the sales breakdown / drill / RSO
cards, hover and focus) and `training-pages.css:44` — and the token is
defined nowhere in `web/src`. A `box-shadow` whose length is an invalid
custom property is invalid at computed-value time, so all four compute to
`box-shadow: none` and have never painted. Two of those are among the
twelve rules the owner asked to darken, so that part of the decision is
carried in the source but not yet on the screen; the cards still change
border colour from the sibling rule, so the indicator is weakened rather
than absent. This predates batch 13 and is not a side effect of it. The
app's halo elsewhere is 4px (`globals.css` `0 0 0 4px var(--color-focus-ring)`,
`shared.css:581` `calc(var(--app-border-width) * 4)`), so
`--app-focus-width: calc(var(--app-border-width) * 4)` on `:root` in
`theme.css` would match — but adding a halo that has never been visible
changes four screens, and `theme.css` is the token file. It waits for the
owner.

- Use `:focus-visible` (not `:focus`) to hide ring on mouse-only
  interactions.
- Never `outline: none;` without providing an alternative indicator.

---

## Forms

- Every `AppInput` has a visible `label` prop. Placeholder is **not**
  a label.
- Required fields marked with `*` and announced via `aria-required`.
- Errors render as `<span role="alert">` with `aria-describedby`
  linked to the input.
- Helper text linked via `aria-describedby` so screen readers read it.
- Group related fields with `<fieldset>` + `<legend>`.

```jsx
<AppInput
    label="Email"
    required
    type="email"
    error={errors.email}
    helper="We'll send the OTP to this address"
    aria-invalid={!!errors.email}
/>
```

---

## ARIA usage

- Use semantic HTML first (`<button>`, `<a>`, `<table>`, `<nav>`,
  `<main>`, `<header>`). ARIA is a fallback, not a substitute.
- `<button>` for actions, `<a href>` for navigation. Never `<div onClick>`.
- Required ARIA per pattern:
  - **Modal**: `role="dialog"`, `aria-modal="true"`, `aria-labelledby`
    pointing to title id.
  - **Drawer**: `role="dialog"` + `aria-label`.
  - **Tabs**: `role="tablist"` / `role="tab"` / `role="tabpanel"`,
    `aria-selected`, `aria-controls`.
  - **Dropdown menu**: `role="menu"` / `role="menuitem"`,
    `aria-expanded`, `aria-haspopup="menu"`.
  - **Toast**: `role="status"` (polite) or `role="alert"` (assertive
    for errors).
  - **Skeleton**: `aria-busy="true"` on the container, `aria-live`
    region announces completion.

---

## Screen reader text

Hide visually-only text from screen readers and vice versa:

```css
.sr-only {
    position: absolute;
    width: 1px; height: 1px;
    padding: 0; margin: -1px;
    overflow: hidden;
    clip: rect(0,0,0,0);
    white-space: nowrap;
    border: 0;
}
```

Use for:
- Icon-only buttons (add a `<span class="sr-only">Close</span>`)
- Status updates after async actions
- Skip-to-content links

---

## Tables

- `<table>` for actual data — never for layout.
- `<th scope="col">` for column headers, `<th scope="row">` for row
  headers.
- `<caption>` describes the table purpose (visually hidden if
  redundant with surrounding heading).
- Sort controls: `aria-sort="ascending" | "descending" | "none"` on
  the active column.

---

## Color is never the only signal

- Errors: red border **+ error message text**.
- Success: green **+ checkmark icon**.
- Required: red asterisk **+ "required" attribute / label**.
- Positive growth: emerald color **+ ▲ icon**.
- Negative growth: ruby color **+ ▼ icon**.

Colorblind users must be able to read every state without seeing color.

---

## Motion and animation

Respect `prefers-reduced-motion: reduce`. See
[MOTION_SYSTEM.md](MOTION_SYSTEM.md#prefer-reduced-motion).

Animations should not cause vestibular issues:
- No more than 3 concurrent animations per viewport.
- No flashing > 3 times per second (seizure risk).
- Parallax / large motion is reduced or removed for reduced-motion
  users.

---

## Language and direction

- `<html lang="en">` set in `index.html` ✓
- Future i18n: any new user-facing text goes through a translation
  function (when implemented). Hardcoded English strings are
  acceptable today but flag if the feature is i18n-critical.
- RTL not currently supported. If added: use logical properties
  (`margin-inline-start` not `margin-left`).

---

## Mobile screen reader

- Test with **VoiceOver (iOS)** and **TalkBack (Android)** on real
  devices when shipping major flows.
- Single-tap focus, double-tap activate is the gesture model.
- Custom gestures (swipe to delete) must have a button alternative
  reachable by screen reader.

---

## Validation

Run before claiming any interactive feature is done:

```
[ ] Keyboard: every action reachable via Tab + Enter / Space
[ ] Focus ring visible on every focusable element
[ ] Esc closes overlays; focus returns to opener
[ ] No <div onClick> — use <button> / <a>
[ ] All form fields have <label> (not just placeholder)
[ ] Errors announced via role="alert" + aria-describedby
[ ] Color contrast verified with a tool
[ ] State (error / success / sort) shown by icon or text + color
[ ] Touch targets ≥ 44px on mobile
[ ] Screen reader announces async state changes (aria-live)
[ ] prefers-reduced-motion respected
```
