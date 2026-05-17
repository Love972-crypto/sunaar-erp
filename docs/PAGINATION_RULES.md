# Pagination Rules

Pagination must scale from small local lists to large server-side datasets.

## Desktop Ellipsis

Always show:

- First page
- Last page
- Current page
- One or two neighbors around current
- Ellipsis where pages are skipped

Examples:

- `1 2 [3] 4 5`
- `[1] 2 3 ... 20`
- `1 ... 5 [6] 7 ... 20`
- `1 ... 49 [50] 51 ... 99`

Do not render every page number.

## Mobile

Default mobile pattern:

`Prev | Page 6 of 99 | Next`

Compact mobile pattern:

`< | 6 / 99 | >`

The page-size selector should move into a filter/settings drawer on mobile.

## Page Size

Use standard options such as 10, 25, 50, and 100. Changing page size resets to page 1.
Persist the chosen page size in URL or localStorage when feasible.

## Server Side

For large datasets, pagination must be server-side. Keep page, page size, filters, and sort in URL when feasible.

## Edge Cases

- Total 0: show empty state, hide pagination.
- One page: hide pagination.
- Current page exceeds total: redirect to last valid page.
- Loading: keep pagination mounted but disabled.
