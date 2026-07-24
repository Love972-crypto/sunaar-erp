# UX_RULES.md — UX Laws

These are the behavioral / cognitive rules. Visual tokens live in
[DESIGN_SYSTEM.md](DESIGN_SYSTEM.md); these rules govern **how the
system behaves**.

---

## Law 1 — The 3-second rule

Every screen must answer **within 3 seconds** of arrival:

1. **Where am I?** (breadcrumb / page title / sidebar highlight)
2. **What can I do?** (primary action visible without scrolling)
3. **What happens next?** (consequences of the action are predictable)

If a user has to read a paragraph or scroll to answer any of these, the
screen has failed. Audit your screen against this rule before shipping.

---

## Law 2 — One primary action per viewport

There is exactly **one** primary action visible on a given viewport
(viewport = what's on screen at that breakpoint without scrolling).

- Primary: gold-filled `AppButton` (variant=`primary`)
- Secondary: ghost / outlined `AppButton` (variant=`secondary`)
- Tertiary: text-only `AppButton` (variant=`text`)

If you have two primary buttons competing, one is wrong.

**Mobile exception:** primary action may be sticky at the bottom of the
viewport (sticky footer pattern). That counts as the same one primary.

---

## Law 3 — Friction reduction is the highest-leverage skill

Before adding **anything** (a field, a step, a confirmation modal),
ask:

1. Can this step disappear entirely?
2. Can a sensible default eliminate the decision?
3. Can the system predict the intent from context?
4. Can we remember the last value the user chose?
5. Can we auto-suggest from history?

Every click costs energy. Every field costs energy. Every decision
costs energy. Showroom users do these flows **daily** — the cost
compounds.

**Examples of good friction reduction (apply these):**
- Date range on Sales Dashboard defaults to "This Month" — remembers
  user's last choice within session.
- Branch filter defaults to user's branch if they have one assigned.
- Search inputs auto-focus on page load when the page IS a search.
- Forms pre-fill from the last submission where it makes sense.
- "Save and add another" pattern in entry-heavy forms.

---

## Law 4 — Information prioritization (ruthless hierarchy)

On every screen, decide:

- **Primary information** — what the user came for. Largest. Most
  prominent. Above the fold.
- **Secondary information** — supports the decision. Smaller. Lower
  contrast.
- **Tertiary information** — meta / debug / "in case you need it."
  Often hidden in tooltips, drawers, or "More" menus.

**Anti-pattern**: "show everything equally." If everything is loud,
nothing stands out. Weak designers do this; do not.

**Test**: squint at your screen. Can you identify the primary content?
If no, hierarchy is broken.

---

## Law 5 — Dashboards surface decisions, not data

A bad dashboard: 20 charts the user has to interpret.
A good dashboard: 3 anomalies the user has to **act on**.

Required dashboard patterns (especially CEO sales dashboard):

- **MoM / YoY growth %** beside every key metric — color-coded
  (emerald positive, ruby negative).
- **Anomaly highlighting** — auto-surface things that changed by ≥X% so
  the user doesn't have to scan.
- **Category mix digits** on every showroom row — show each labelled
  percentage directly. A bar may supplement the digits, never replace them.
- **TOTAL footers** on every multi-row table — never make the user add
  rows mentally.
- **Drill-down on click** — expand a row inline, not navigate to a new
  page (preserves context).

Forbidden dashboard patterns:

- A grid of identical-looking KPI cards with no comparison.
- Pie charts with >5 slices (use bars).
- Charts without axis labels.
- Colour- or length-only data summaries with exact values hidden in a
  tooltip.
- Numbers without context (`₹12,34,567` is meaningless without "vs last
  month").
- "Loading..." with no skeleton (jumps layout).

See [feedback_sales_dashboard.md](../../memory/feedback_sales_dashboard.md)
in user memory.

---

## Law 6 — Predict intent before the user acts

AI-native UX wins on this single skill. Where you can predict, predict:

- **Smart defaults** — most likely value pre-filled.
- **Remembered preferences** — sort order, filter state, column
  visibility persisted per user.
- **Auto-suggest** — typeahead on entity inputs (customers, SKUs,
  branches).
- **Contextual actions** — show the user's likely next action based on
  what they just did.
- **Adaptive forms** — hide irrelevant fields when earlier fields
  determine they're unused.

Where you **cannot** predict, expose the choice fast — never bury it.

---

## Law 7 — Recovery is a feature, not an error

Users will:
- Click "Delete" by accident.
- Submit a wrong value.
- Lose network mid-save.
- Hit the back button.

Plan for it:

- **Destructive actions** (delete, void, cancel) require a confirm
  modal with the **exact entity name** in the prompt — never generic
  "Are you sure?".
- **Long forms** auto-save draft state to memory (in-session, not server).
- **Optimistic UI** for fast-feeling updates — but always reconcile
  with server response and revert visually on failure with a clear
  toast.
- **Toast errors** include a "Retry" action when applicable.
- **404 / unauthorized** pages link back to dashboard, not just "Go
  home" generic.

---

## Law 8 — Keyboard is a first-class input

On desktop, every primary flow must work without a mouse:

- `Tab` order is logical (top-down, left-right).
- `Enter` submits a focused form.
- `Esc` closes modals / drawers / dropdowns.
- `/` focuses the page's search input (if present).
- Arrow keys navigate dropdown / select / date picker options.

See [ACCESSIBILITY.md](ACCESSIBILITY.md) for the full keyboard contract
per control.

---

## Law 9 — Empty states are sales opportunities

When a list is empty, the user is **most willing** to be guided. Don't
waste it with "No data found." Show:

1. A short empathetic message ("No invoices this month yet")
2. The likely first action ("Create your first invoice")
3. A link to the relevant help / video if onboarding is complex

Pattern is enforced by [STATE_PATTERNS.md](STATE_PATTERNS.md).

---

## Law 10 — Don't decorate; clarify

Every visual decision must serve a clarity goal:

- Color → priority / state / risk / success (semantic)
- Size → hierarchy
- Spacing → grouping
- Motion → orientation / feedback / continuity
- Shadow → depth / focus
- Animation → state change explanation

If a visual element does **not** serve clarity, remove it. "Looks
nice" is not a reason to ship.

---

## Law 11 — Long titles must truncate

Showroom names, customer names, product SKUs can be long. The system
must handle them:

- Single-line cells: `text-overflow: ellipsis` + tooltip on hover.
- Card titles: `line-clamp: 2` max — never `line-clamp: 3+` (looks like
  paragraph text).
- Tooltips appear after ~400ms hover, dismiss on `Esc` / mouse leave.

Never let a long title break layout, wrap unexpectedly, or push neighbors.

---

## Law 12 — Numbers must format

- Currency: `₹1,23,456` (Indian numbering system — lakhs / crores).
- Large numbers in cells: abbreviate (`1.23L`, `12.4Cr`) with full
  value in tooltip.
- Percentages: `12.4%` (one decimal) unless ≥100 then `124%` (no decimal).
- Negative numbers: prefix `−` (minus sign, U+2212) not hyphen, color
  `--ruby`.
- Use `Intl.NumberFormat('en-IN', ...)` — never manual string math.

---

## Law 13 — Loading is a UX state, not an absence

Every async region has a loading state:

- < 300ms expected: spinner (rare — usually faster than this)
- ≥ 300ms expected: **skeleton** matching the shape of incoming content
- ≥ 5s expected: skeleton + progress indication ("Fetching 1,234 of 5,000…")

Never show a blank container then snap content in. That's a jump, not a load.

Use `AsyncContentRegion` and `AsyncTableRegion` — they handle the
contract. See [STATE_PATTERNS.md](STATE_PATTERNS.md).

---

## Law 14 — Mobile is not a smaller desktop

This is a redesign rule, lives in [RESPONSIVE_RULES.md](RESPONSIVE_RULES.md).
Summary: vertical flow, thumb zones, drawer filters, sticky primary
action, MobileDataCard instead of table.

---

## Law 15 — Consistency > novelty

If a similar pattern exists in another part of the app, **reuse it
exactly**. A user who learns the Sales filter pattern should not have
to relearn Stock filters.

When you find yourself wanting to do something "differently here," the
correct answer is almost always: **don't**. Match the existing pattern.
If the existing pattern is bad, fix it *everywhere* (separate task,
phased).
