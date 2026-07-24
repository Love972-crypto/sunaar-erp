# VISION.md — Product Philosophy

## What Sunaar is

An **enterprise ERP** for jewellery houses: stock, sales, payments,
showroom operations, CEO-level analytics. Used daily by owners, branch
managers, and RSOs across multiple showrooms.

## What Sunaar is not

- ❌ A marketing site
- ❌ A consumer mobile app
- ❌ A heritage / luxury editorial brand experience
- ❌ A Dribbble shot
- ❌ A B2B SaaS landing page

If a design decision would make sense for **stripe.com/landing** but not
for **stripe.com/dashboard**, it's wrong for Sunaar.

## Three commandments

### 1. Reduce cognitive load
Every screen must answer in **3 seconds**:
- Where am I?
- What can I do?
- What happens next?

If a user has to read a paragraph to understand the screen, we failed.

### 2. Reduce friction
Every click, field, decision costs the user energy. Before adding
anything, ask:
- Can this step disappear?
- Can a smart default replace it?
- Can the system predict the intent?
- Can a remembered filter / previous value pre-fill it?

### 3. Show insight, not data
Dashboards surface **decisions**, not numbers. Anomalies, growth %,
urgency, category mix. Not 20 charts the user has to interpret.

See [feedback_sales_dashboard.md](../../memory/feedback_sales_dashboard.md)
in user memory for CEO dashboard requirements — MoM/YoY growth,
expandable showroom grid, digit-first category mix, TOTAL footers.

## Design direction

**Modern iOS glassmorphism.** Light surface, frosted glass cards,
restrained gold accents, **Oswald-only** typography.

**Rejected** (do not propose, do not introduce):
- "Heritage Atelier" / editorial luxury treatments
- Italiana, Cormorant, Manrope, Inter, system fonts
- Dark "midnight onyx" backgrounds
- Gem / diamond / ornamental motifs
- Animated brand wordmarks
- Decorative hairline corners as a primary visual
- Texture / grain / paper backgrounds
- Editorial asides with quotes
- Invented logos, monograms, S-tiles, glyph marks

See [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) for the affirmed visual spec.

## Density philosophy

Sunaar is closer to **Linear / Figma / Bloomberg Terminal** in density
than to **Apple consumer apps**. Showroom owners want to see this
month's anomalies on one screen, not scroll through hero cards.

Acceptable density patterns:
- Multi-column data tables on desktop
- Sticky filter bars at the top of list pages
- Side-by-side KPIs (no card-per-screen)
- 8–16px padding inside table cells (not 24–32px)
- Compact form rows (not paragraph-spaced fields)

Rejected density patterns:
- Marketing-style hero blocks on dashboards
- 50%+ whitespace ratios
- "Featured" cards taking 1/3 of viewport
- Card grids with one card per row on desktop

## Mobile philosophy

Mobile is a **redesign**, not a shrunk desktop. Showroom users on phones
are doing **focused tasks** — check sales for one day, look up a stock
item, approve a record. Not multitasking.

- One primary action per viewport.
- Filters live in a drawer / bottom sheet — never stacked vertically on
  the page.
- Touch targets ≥ 44px.
- Tables render as `MobileDataCard` stack — not horizontally scrolling
  tables (unless explicitly required and clearly scoped).

## Reference psychology

When designing a flow, ask "how would Linear / Stripe-dashboard / Figma
do this?" — copy their **interaction quality**, not their visuals:

| Reference | Lesson |
|---|---|
| Linear | Speed, keyboard, ruthless hierarchy |
| Stripe (dashboards, not landing) | Trust, spacing rhythm, restraint |
| Notion | Flexibility without chaos |
| Figma | Collaborative density |
| ClickUp | Dense productivity UX |
| Apple Wallet / Settings | iOS glass depth without noise |

## North-star metrics

Not Dribbble likes. Track:
- **Task completion rate** — does the user finish what they started?
- **Time-to-value** — how long until first useful action?
- **Workflow speed** — clicks / time per repeated task
- **Error rate** — wrong submissions, abandoned forms
- **Support tickets per feature** — confusion proxy

If a redesign improves all five, ship it. If it improves none, don't.
