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

The old `var(--gold)` outline with a `var(--gold-glow)` halo is superseded.
`--gold` and `--gold-glow` remain only as compatibility aliases for
existing CSS; new code uses the `--color-focus` pair.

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
