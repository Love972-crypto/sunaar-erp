# MOTION_SYSTEM.md — Animation

> **Motion is functional, not decorative.** Every animation must
> explain a state change, orient the user, or provide feedback. If it
> does none of these — remove it.

Stack: **Framer Motion** (`framer-motion` 11.x) for component-level
animation, **CSS transitions** for hover / focus / micro-states.

---

## Eases (from theme.css)

```css
--ease-ios: cubic-bezier(0.32, 0.72, 0, 1);   /* default UI */
--ease-lux: cubic-bezier(0.2, 0.8, 0.2, 1);   /* large-distance / hero */
```

**Always use a token ease.** Never `ease-in-out` or custom inline
beziers.

---

## Duration scale

There are no `--dur-*` CSS tokens yet — use these constants in JS /
inline styles, but keep them consistent:

| Purpose | Duration |
|---|---|
| **Micro** (hover, focus, color shift) | 150ms |
| **Standard** (state toggle, accordion, fade) | 250ms |
| **Element transition** (modal in/out, drawer in/out) | 320ms |
| **Page transition** (route change, optional) | 400ms |
| **Hero / large distance** (orb drift, ambient) | 800–1200ms |

Anything > 500ms for a *required* UI interaction is too slow. Users
wait, not enjoy.

---

## Where motion is required

### 1. State changes
- Toggle / switch flip: 250ms, `--ease-ios`
- Tab switch: cross-fade content 200ms
- Accordion expand / collapse: 250ms height animation

### 2. Element entry / exit
- Modal: scale 0.96 → 1, opacity 0 → 1, 320ms `--ease-ios`
- Drawer: slide from edge, 320ms `--ease-ios`
- Toast: slide-in from top-right, auto-dismiss after 4s
- Dropdown: scale 0.96 → 1 from top, fade, 200ms

### 3. Orientation
- Page route change (optional): subtle fade between pages, 300ms
- Drill-down expand inline: 300ms height + content fade

### 4. Feedback
- Button press: scale 0.98 → 1 (50ms in, 100ms out)
- Form save success: green check pulse 200ms + toast
- Form save error: subtle shake (3 oscillations, 200ms total)
- Loading: skeleton shimmer (continuous, 1500ms cycle)

---

## Where motion is FORBIDDEN

- ❌ Decorative animation that doesn't serve a state change.
- ❌ Continuous animation on idle pages (CPU drain, distracting).
- ❌ Bouncy / springy easing on enterprise UI (this isn't iOS Photos).
  Use `--ease-ios` not `spring`.
- ❌ Auto-scrolling content (carousels, marquees).
- ❌ Parallax on dashboards.
- ❌ Hover animations on mobile (no hover state — wastes work and
  fires on tap).
- ❌ Loading spinners > 300ms — use skeleton instead.
- ❌ "Gem pulse" / brand wordmark shimmer / animated logos. The brand
  is **typography only**, no animation. (See [VISION.md](VISION.md).)
- ❌ More than ~3 elements animating simultaneously on one viewport.

---

## Framer Motion patterns

### Modal entry / exit

```jsx
<AnimatePresence>
    {open && (
        <motion.div
            className="modal"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.32, ease: [0.32, 0.72, 0, 1] }}
        >
            ...
        </motion.div>
    )}
</AnimatePresence>
```

### Drawer entry / exit

```jsx
<motion.aside
    initial={{ x: '100%' }}
    animate={{ x: 0 }}
    exit={{ x: '100%' }}
    transition={{ duration: 0.32, ease: [0.32, 0.72, 0, 1] }}
/>
```

### Accordion height

Prefer `framer-motion` `<motion.div>` with `animate={{ height: 'auto' }}`
inside `<AnimatePresence>` — or just CSS `grid-template-rows: 0fr → 1fr`
trick for cheap.

### Skeleton shimmer

CSS only, defined once in globals.css:

```css
@keyframes shimmer {
    0%   { background-position: -200px 0; }
    100% { background-position: 200px 0; }
}
.skeleton {
    background: linear-gradient(90deg, var(--bg-deep), var(--bg-soft), var(--bg-deep));
    background-size: 200px 100%;
    animation: shimmer 1500ms infinite linear;
}
```

---

## Prefer-reduced-motion

Always respect `prefers-reduced-motion: reduce`:

```css
@media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
        animation-duration: 0.01ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.01ms !important;
    }
}
```

This must be in globals.css globally. Framer Motion respects this
automatically via `useReducedMotion()` — leverage it for variants that
disable distance-based animations.

---

## Page transitions

Currently **off** by default — pages render instantly. If adding:

- Fade-only (no slide) at 300ms
- Use `<AnimatePresence mode="wait">` around `<Routes>` in App.jsx
- Disable on mobile (perceived slowness)
- Disable for back navigation (users want speed)

---

## Anti-patterns

- ❌ `transition: all 1s` — too slow, too vague. Animate specific
  properties at specific durations.
- ❌ `animation: bounce infinite` — annoying after 2 seconds.
- ❌ Hover transitions > 200ms — feels laggy.
- ❌ Layout-shift animations on data load (use skeleton, not
  expand-from-zero).
- ❌ Multiple Framer Motion `<AnimatePresence>` nested deeply (perf cost).
- ❌ `whileHover` / `whileTap` on every card on a list page (10 items
  × 4 animations = perf hit).

---

## Validation

Before claiming motion is done:

```
[ ] All durations from the scale (150 / 250 / 320 / 400 / 800)
[ ] All eases from --ease-ios / --ease-lux
[ ] No continuous idle animations except skeleton shimmer
[ ] prefers-reduced-motion respected
[ ] No motion explains nothing (audit: what state does this convey?)
[ ] Mobile has no hover animations
[ ] Maximum ~3 concurrent animations per viewport
```
