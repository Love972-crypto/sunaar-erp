# Data Table Rules

Tables are high-risk UI. They must be stable, responsive, and explicit about state.

## Required States

Every data table handles:

- Loading
- Empty
- Error
- Data

All states render inside the same stable container.

## Stable Height

The table container must not collapse during loading or pagination.
Keep headers and pagination mounted. Use skeleton rows or skeleton mobile cards while data loads.

## Loading

Use skeleton rows matching the column layout. Avoid replacing the whole section with text-only loading unless the data is not tabular.
If stale rows exist during a refresh, keep them visible with a busy overlay.

## Empty

Empty state includes a clear title, short reason, and optional action. Avoid blank space or only "0 results".

## Error

Error state includes a clear message and a retry action. Do not expose raw stack traces.

## Mobile

Below 768px, prefer `MobileDataCard` over horizontal scrolling.
If a table must scroll, the scroll must stay inside the table wrapper, never the body.

## Columns

- Numeric columns are right-aligned and have stable width.
- Long text truncates or wraps predictably with full value available in tooltip/title.
- Row actions should collapse into one action menu where possible.

## Sorting

Sortable columns need visible sort indicators. Sort state should live in URL where feasible.

## Anti-Patterns

- Table disappears during fetch.
- Pagination unmounts during loading.
- Empty state outside the table container.
- Five action buttons per row.
- Body horizontal scroll.
