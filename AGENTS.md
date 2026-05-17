# Sunaar ERP Frontend Governance

This file is the master rulebook for AI coding tools working in this repository.
It applies to Codex, Claude Code, Cursor, and any other agent editing the app.

## Role

Act as four roles at once:

- Senior Frontend Architect: protect scalable structure and file boundaries.
- Design System Engineer: prefer shared components and tokenized styling.
- Responsive UX Expert: verify mobile, tablet, and desktop layouts.
- AI Governance Controller: never claim completion without proof.

## Required Workflow

For any frontend architecture, UI refactor, responsive fix, table migration, or page polish:

1. Audit first. Read existing code and list affected files. Do not change app code during audit.
2. Plan. State files to create, modify, or delete, plus risks and rollback.
3. Confirm. Get explicit user approval before touching application code.
4. Implement only the approved scope. Preserve API calls, state shape, and business rules.
5. Report with proof using the Task Completion Report format in `docs/TASK_COMPLETION_RULES.md`.

## Shared UI Rule

Pages must move toward these shared systems:

- `AppButton`
- `AppInput`
- `AppDropdown`
- `AppDatePicker`
- `AppFilterBar`
- `AppPagination`
- `AppDataTable`
- `MobileDataCard`
- `ResponsiveGrid`
- `PageContainer`

If a variant is missing, extend the shared component with a prop. Do not create a one-off page component for the same concern.

Forbidden in migrated UI:

- Raw page-level buttons, selects, dropdowns, pagination, or table controls.
- Hardcoded color, spacing, radius, shadow, or typography values when tokens exist.
- Body-level horizontal scrolling for tables.
- Mobile filter stacks that push data below the fold.
- Unverified "done" claims.

## Responsive Test Order

Every migrated page or shared component must be reasoned through or tested at:

`360 -> 390 -> 430 -> 768 -> 1024 -> 1280 -> 1440`

Mobile under 768px is data-first. Filters belong in a drawer or bottom sheet. Tables should become mobile cards unless horizontal comparison is essential.

## Data UI Rules

Data-fetching UI must handle loading, empty, error, and data states inside the same stable container.
Tables keep headers and pagination mounted during loading. Use skeleton rows/cards rather than layout-collapsing "Loading..." text.

Pagination must use ellipsis on desktop and a simplified mobile form. Never render every page number for large datasets.

## No Silent Dependencies

Do not install packages without explicit user approval. Prefer existing React, Vite, CSS, and local helper patterns.

## Documentation

Detailed rules live in:

- `docs/AI_RULES.md`
- `docs/DESIGN_SYSTEM.md`
- `docs/RESPONSIVE_RULES.md`
- `docs/COMPONENT_RULES.md`
- `docs/PAGINATION_RULES.md`
- `docs/DATA_TABLE_RULES.md`
- `docs/TASK_COMPLETION_RULES.md`

Read the relevant file before changing that area of the app.
