# Sunaar Design System — `/docs/design-system/`

This folder is the **AI Design Operating System** for Sunaar The
Jeweller ERP. Any AI coding tool (Claude / Codex / Cursor / Copilot)
working on UI must read these docs before changing code.

The root [AGENTS.md](../../AGENTS.md) is the master pointer. Start there.

---

## Files

| File | What it covers | Read when |
|---|---|---|
| [VISION.md](VISION.md) | Product philosophy — what Sunaar is / isn't | Once per session |
| [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) | Tokens — colors, type, spacing, radius, shadow | Any visual change |
| [UX_RULES.md](UX_RULES.md) | UX laws — friction, hierarchy, intent, recovery | Any flow / interaction |
| [RESPONSIVE_RULES.md](RESPONSIVE_RULES.md) | Breakpoints, mobile / tablet / desktop redesign rules | Any layout change |
| [COMPONENT_RULES.md](COMPONENT_RULES.md) | Shared component contracts + canonical set | Any component change |
| [LAYOUT_ENGINE.md](LAYOUT_ENGINE.md) | Grid, page anatomy, pagination strategy, overflow | Any page-level layout |
| [MOTION_SYSTEM.md](MOTION_SYSTEM.md) | Animation eases, durations, patterns | Any animation |
| [ACCESSIBILITY.md](ACCESSIBILITY.md) | A11y — contrast, keyboard, ARIA, focus | Any interactive control |
| [STATE_PATTERNS.md](STATE_PATTERNS.md) | Loading / empty / error / toasts / optimistic UI | Any data-fetching UI |
| [COPY_GUIDELINES.md](COPY_GUIDELINES.md) | Voice, tone, labels, numbers, errors | Any user-facing text |
| [AI_EXECUTION_RULES.md](AI_EXECUTION_RULES.md) | How AI tools must behave — workflow + report format | Every task |
| [ANTI_PATTERNS.md](ANTI_PATTERNS.md) | Hallucination killer — what never to do | Every task |

---

## Source of truth

Visual tokens live in code, not in docs:

- [`web/src/styles/theme.css`](../../web/src/styles/theme.css) — colors, fonts, glass, shadows, eases, radii
- [`web/src/styles/responsive-system.css`](../../web/src/styles/responsive-system.css) — spacing, type scale, control sizes, layout widths, z-index

If a doc and the code disagree, **the code is the source of truth**.
Update the doc to match (or update the code with the user's approval).

---

## Component source of truth

- [`web/src/components/shared/`](../../web/src/components/shared/) — canonical shared UI (`AppButton`, `AppInput`, `AppDropdown`, `AppDatePicker`, `AppFilterBar`, `AppPagination`, `AppDataTable`, `MobileDataCard`, `ResponsiveGrid`, `PageContainer`)
- [`web/src/components/ui/`](../../web/src/components/ui/) — async / overlay primitives (`AsyncContentRegion`, `AsyncTableRegion`, `TableSkeleton`, `FormDrawer`, `ConfirmDialog`, `BulkUploadDialog`, `SearchableSelect`, `OtpInput`, `PasswordInput`, `DateDisplayField`, `Icons`)

If a page is implementing its own button / select / table / pagination,
that's a bug — refactor to the shared component.

---

## How to use this system as an AI

For every UI task:

1. Read [AGENTS.md](../../AGENTS.md) → know the constitution.
2. Read [AI_EXECUTION_RULES.md](AI_EXECUTION_RULES.md) → know the workflow.
3. Read [ANTI_PATTERNS.md](ANTI_PATTERNS.md) → know what to refuse.
4. Read the topic-specific doc for the change you're about to make.
5. Follow the 5-step workflow: **audit → plan → confirm → implement → report**.
6. Use the validation checklist before claiming "done."

---

## How to use this system as a human

Use these docs as:
- A **rubric** when reviewing AI output ("did it follow X rule?")
- A **lookup** when you forget a token value or pattern
- A **source of authority** when an AI argues for a deviation
- A **growing document** — when a new convention emerges from real
  work, codify it here so it survives the next session

---

## Updating this system

When a rule needs to change:

1. Discuss the proposed change with the team.
2. Update the relevant doc here.
3. If the change affects tokens, update `theme.css` /
   `responsive-system.css` in the same commit.
4. Sweep the codebase for places that violate the new rule (search
   for the old value / pattern); migrate or flag as tech debt.
5. Mention the change in the commit message so future-you / future-AI
   know when the rule changed.
