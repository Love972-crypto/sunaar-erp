# CLAUDE.md

This file points Claude Code (and any Claude-based agent) at the master
governance file for this repository.

## Read this first

> **[docs/design-system/RULEBOOK.md](docs/design-system/RULEBOOK.md)** —
> **THE owner-locked rulebook (2026-06-12).** Font (Oswald static files),
> visual language, master components, RSO/ADMIN data rules, loading rules,
> reskin-layer architecture, verification discipline, campaign status.
> For any UI work this OVERRIDES older docs below where they conflict.

> **[AGENTS.md](AGENTS.md)** — the constitution for all AI work on this repo.

## Then read the design system

Before any UI / UX / component / layout change, read the relevant docs in
[`docs/design-system/`](docs/design-system/):

- [VISION.md](docs/design-system/VISION.md) — product philosophy
- [AI_EXECUTION_RULES.md](docs/design-system/AI_EXECUTION_RULES.md) — how to behave
- [ANTI_PATTERNS.md](docs/design-system/ANTI_PATTERNS.md) — what NOT to do
- [DESIGN_SYSTEM.md](docs/design-system/DESIGN_SYSTEM.md) — tokens
- [RESPONSIVE_RULES.md](docs/design-system/RESPONSIVE_RULES.md) — breakpoints & mobile UX
- [COMPONENT_RULES.md](docs/design-system/COMPONENT_RULES.md) — shared component contracts
- [LAYOUT_ENGINE.md](docs/design-system/LAYOUT_ENGINE.md) — grid & page structure
- [MOTION_SYSTEM.md](docs/design-system/MOTION_SYSTEM.md) — animation
- [ACCESSIBILITY.md](docs/design-system/ACCESSIBILITY.md) — a11y
- [STATE_PATTERNS.md](docs/design-system/STATE_PATTERNS.md) — loading / empty / error
- [COPY_GUIDELINES.md](docs/design-system/COPY_GUIDELINES.md) — text & tone
- [UX_RULES.md](docs/design-system/UX_RULES.md) — UX laws

## Quick reminders

- **Oswald only**, no other fonts.
- **iOS glass aesthetic**, not heritage / editorial.
- **Shared components only** — extend, never fork.
- **Tokens only** — no invented px / hex / rem.
- **Read before write**, **plan before code**, **report before "done"**.
- **`public` schema is empty by design.** Never create a table in `public`. Every new table → ask the user which schema (identity / core / hr / audit / inventory / sales / payments — or a new one). See [AGENTS.md §3 → Database](AGENTS.md#database-postgresql).
- See the validation checklist at the end of [AGENTS.md](AGENTS.md#7-validation-checklist-run-before-saying-done).

## Stale README warning

[README.md](README.md) still describes the **old** "Heritage Atelier" /
Italiana / Cormorant design. **That is no longer the direction.** The
current direction lives in [docs/design-system/](docs/design-system/).
Treat the README as project setup info only — ignore its design
descriptions.
