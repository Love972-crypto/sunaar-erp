# ANTI_PATTERNS.md — What NEVER To Do

> This file is the **hallucination killer**. Whenever the AI is about
> to do something on this list, **STOP**, name the anti-pattern, and
> pick the correct alternative instead.

If you catch yourself defending one of these with "but in this case…",
you're rationalising. The list exists *because* the rationalisations
felt reasonable at the time.

---

## Design hallucinations

### ❌ Inventing a logo / monogram / S-tile / glyph mark
The brand is **typography only**. Render as `"Sunaar The Jeweller"`
in Oswald. No icon mark, no monogram, no boxed initial, no glyph,
no decoration beyond an optional hairline rule under the wordmark.

✅ **Correct**: pure type, no enclosure.

### ❌ Adding a non-Oswald font
Italiana, Cormorant Garamond, Manrope, Inter, system, Roboto, anything.
**Oswald is the only font.** If you find yourself importing a font, stop.

✅ **Correct**: Oswald variable, weights 200–700, self-hosted from
`/public/fonts/oswald/`.

### ❌ Reintroducing "Heritage Atelier" / editorial luxury styling
Midnight onyx backgrounds, gem motifs, animated wordmarks, decorative
corner flourishes, paper / grain textures, editorial pull-quotes,
gold-on-black hero treatments.

The README still describes this aesthetic — **the README is stale.**
The current direction is iOS glass on light backgrounds. See
[VISION.md](VISION.md) and [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md).

✅ **Correct**: light surface, frosted glass, restrained gold accents,
Oswald.

### ❌ Hardcoded values
Stop the moment you type:

- `padding: 17px`
- `color: #c8a15a`
- `font-size: 15px`
- `border-radius: 11px`
- `box-shadow: 0 2px 4px rgba(0,0,0,0.1)`
- `width: 240px`
- `margin-top: 22px`

✅ **Correct**: `var(--card-pad)`, `var(--gold)`, `var(--fs-body)`,
`var(--r-control)`, `var(--shadow-card)`, token-based widths.

### ❌ Decorative shadows / glows / gradients everywhere
"Make it pop" with deep shadows on every card, glowing borders,
multi-stop gradients on buttons. This is what cheap UI looks like.

✅ **Correct**: subtle shadows reserved for true elevation (modal,
drawer, hover lift). One ambient gradient orb in the background is
plenty; do not pile on.

### ❌ Animated brand wordmark / "gem pulse" / shimmering logo
The brand is static, typographic, quiet. Animation is for state
changes, not vanity.

✅ **Correct**: no brand animation. Period.

---

## Component hallucinations

### ❌ Creating a page-specific button / input / select
`OrderButton.jsx`, `SalesDropdown.jsx`, `StockDatePicker.jsx`,
inline `<button>` for a primary action, raw `<select>` for a filter.

✅ **Correct**: use `AppButton` / `AppDropdown` / etc. with a prop
variant. If the prop doesn't exist, add it to the shared component
(approved scope) — don't fork.

### ❌ One-off pagination
Building pagination logic inside a specific page because "the table
here is different."

✅ **Correct**: `AppPagination`. Its attached status-and-navigation
footer and fixed 15-record page size are implemented once.

### ❌ Page-local design tokens
Defining `const colors = { brand: '#c8a15a' }` in a page file.
Re-declaring `--gold: ...` inside a component's style block.

✅ **Correct**: tokens live in `theme.css` and
`responsive-system.css`. Reference via CSS vars.

### ❌ Recreating loading / empty / error logic
Writing `if (loading) return <Spinner /> ...` in every page.

✅ **Correct**: wrap with `AsyncContentRegion` or `AsyncTableRegion`.

---

## Layout & responsive hallucinations

### ❌ `flex-wrap: wrap` as the responsive strategy
Wrapping is **emergency behavior**, not a design. If you can't fit
4 fields in a row on mobile, you don't wrap them — you redesign for
mobile (drawer / stacked / hidden until tap).

✅ **Correct**: media queries with intentional per-breakpoint layout
(see [RESPONSIVE_RULES.md](RESPONSIVE_RULES.md)).

### ❌ Vertical filter stack on mobile
5 dropdowns stacked vertically on a 360px screen. Eats half the
viewport before the user sees data.

✅ **Correct**: filters move into a drawer. Active filters shown as
chips below the title.

### ❌ Horizontal page scroll on mobile
The whole page scrolls left-right because some element is too wide.

✅ **Correct**: scope any horizontal scroll to a clearly-scrolled
container (e.g., wide tables wrapped in `overflow-x: auto`).

### ❌ "Mobile" = "desktop with smaller fonts"
Identical layout, just shrunk. Wastes the screen on desktop and
crowds the screen on mobile.

✅ **Correct**: mobile is a redesign — different interaction model,
different priorities, different controls. See
[RESPONSIVE_RULES.md](RESPONSIVE_RULES.md).

### ❌ Whitespace-heavy desktop
Marketing-site whitespace ratios on an ERP dashboard. Owners want to
see more, not less. They are not browsing — they are working.

✅ **Correct**: dense, scannable, multitasking-friendly. See
[VISION.md "Density philosophy"](VISION.md#density-philosophy).

### ❌ Fixed pixel column widths in tables
`<th style={{ width: 240 }}>` breaks at narrow viewports.

✅ **Correct**: `minmax(160px, 1fr)`-style widths. Let the table adapt.

### ❌ `position: absolute` for body layout
Absolute is for overlays (modals, tooltips, scrim) — not for laying
out cards or forms.

✅ **Correct**: CSS Grid + Flexbox for body layout. Absolute only
for floating UI.

---

## Behavior hallucinations

### ❌ Numbered pagination, ellipsis, or page-size selectors
`[1][2][3][4]…[97][98][99]`, a shorter numbered strip, and a "Rows per
page" selector all create a second pagination language and can overflow.

✅ **Correct**: the attached `AppPagination` footer — left
`Total pages: N | Records: N`; right first / previous / `Page N` / next /
last — with a fixed 15 records per operational-list page. Lookup /
dropdown results and intentionally bounded top-N analytics are excluded.

### ❌ Manual currency formatting
`'₹' + amount.toString()` → produces `₹1234567` instead of `₹12,34,567`.

✅ **Correct**: `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`.

### ❌ Showing raw API errors to users
"Error 500: ECONNREFUSED" / "TypeError: Cannot read property 'x' of undefined."

✅ **Correct**: "Something went wrong. Try again." Log the raw error
to console / monitoring, show the user a calm message.

### ❌ Forcing the user to confirm trivial actions
"Are you sure you want to apply this filter?" — no.

✅ **Correct**: confirm only **destructive / irreversible** actions
(delete, void, cancel). Use entity name in the prompt.

### ❌ Generic "Are you sure?" confirmations
Provides zero information.

✅ **Correct**: `Delete branch "Mumbai Flagship"? This cannot be
undone.`

### ❌ Auto-redirecting on session expiry without warning
User loses their unsaved form because the token expired silently.

✅ **Correct**: detect 401, show a re-login prompt that preserves
the user's location and (if possible) form state.

---

## Process hallucinations

### ❌ "Let me rewrite the whole thing"
Triggered by audit findings, complex bugs, or "while I'm here."
Always results in scope creep + new bugs.

✅ **Correct**: phased migration. One page at a time. Verify each
before moving on. See
[AI_EXECUTION_RULES.md "Phasing rules"](AI_EXECUTION_RULES.md#phasing-rules).

### ❌ Claiming "done" without verification
"I've updated the styles. The task is complete." (No file paths. No
steps to test.)

✅ **Correct**: Task Completion Report with paths + runnable steps.
See [AI_EXECUTION_RULES.md "Task Completion Report"](AI_EXECUTION_RULES.md#task-completion-report).

### ❌ Touching unrelated files
While fixing a button, "noticing" that the date picker also needs
work and editing it.

✅ **Correct**: one task = one concern. Note the date picker in a
follow-up suggestion to the user; don't sneak it into the current change.

### ❌ Installing dependencies silently
`npm install some-package` without asking.

✅ **Correct**: propose the dependency, justify it, wait for approval.
99% of the time, the existing stack covers it.

### ❌ Modifying business logic during a UI change
"While refactoring this component, I also fixed how the totals are
calculated." → broke the API contract.

✅ **Correct**: UI refactor leaves API calls, state shape, and
business rules untouched. If business logic needs fixing, that's a
separate task.

### ❌ Skipping the audit
"This is a small change, I'll just dive in." → discovers mid-flight
that 3 other files also need to change → scope explodes.

✅ **Correct**: 30-second audit always. Even for small changes.

---

## Communication hallucinations

### ❌ Verbose internal narration
"I'm now going to think about how to approach this. Let me consider the
options. First, I'll explore the codebase. Then I'll formulate a plan.
Then I'll evaluate the trade-offs."

✅ **Correct**: one short sentence on what you're doing, then do it.

### ❌ Dumping tool output back at the user
Pasting full `Read` results, `Bash` outputs, error logs in the response.

✅ **Correct**: summarise findings. Quote only the relevant 1–3 lines.

### ❌ Decorative emojis in code / comments / responses
Unless the user asks for them.

✅ **Correct**: no emojis by default. Markdown checkboxes / arrows are
fine where structural.

### ❌ Hedging without action
"I could either do X or Y, what do you prefer?" when you have enough
context to recommend one with a one-sentence trade-off.

✅ **Correct**: "Going with X because [reason]. Tell me if you want Y
instead."

---

## Copy hallucinations

### ❌ Marketing-speak
"Powerful", "seamless", "world-class", "next-generation",
"revolutionary", "magically".

✅ **Correct**: plain descriptions of what the thing does.

### ❌ "Oops!" / "Whoops!" / "Hey there!" / "Hi! 👋"
Startup-MVP voice.

✅ **Correct**: calm, direct. See [COPY_GUIDELINES.md](COPY_GUIDELINES.md).

### ❌ Generic empty states ("No data found")
Wasted opportunity.

✅ **Correct**: friendly headline + likely-next-action CTA. See
[STATE_PATTERNS.md "Empty state"](STATE_PATTERNS.md#empty-state).

---

## When you catch yourself

The single most useful sentence to internalise:

> "If I'm about to do this and it appears in ANTI_PATTERNS.md, the
> correct action is to STOP, explain the violation in one sentence,
> and pick the alternative."

Don't argue. Don't rationalise. Don't "just this once." Patterns
become standards through ruthless consistency.
