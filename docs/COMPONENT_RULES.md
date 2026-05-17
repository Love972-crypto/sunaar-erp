# Component Rules

Shared components are the default path for all governed UI.

## Required Shared Components

Create and migrate toward:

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

If a page needs a variant, add a prop to the shared component instead of creating a parallel implementation.

## AppButton

Supports:

- Variants: primary, secondary, ghost, destructive.
- Sizes: sm, md, lg.
- States: default, hover, focus, disabled, loading.
- Optional left and right icons.
- Full-width mode.

Use for all page buttons after migration.

## AppInput

Supports:

- Label, hint, error.
- Prefix and suffix slots.
- Text, email, password, number, tel, and url types.
- Disabled and required states.

Use for all text-like inputs after migration.

## AppDropdown

Supports:

- Single and multiple values.
- Searchable options.
- Loading and error states.
- Keyboard navigation.
- Viewport-aware popover placement.

Use instead of raw select or page-level dropdowns.

## AppDatePicker

Supports single date and range mode, min/max dates, disabled state, and locale-aware display.
Mobile uses a sheet/full-screen pattern rather than a cramped popover.

## AppFilterBar

Desktop renders filters inline. Mobile collapses filters into a drawer or bottom sheet with Apply and Reset actions.

## AppPagination

Uses ellipsis on desktop and simplified controls on mobile. See `docs/PAGINATION_RULES.md`.

## AppDataTable

Owns data, loading, empty, error, and mobile-card states. See `docs/DATA_TABLE_RULES.md`.

## MobileDataCard

Mobile representation for table rows. Primary data appears first; secondary fields can expand; row actions live in one menu.

## ResponsiveGrid

Replaces custom grid layout strings and repeated CSS snippets.

## PageContainer

Owns page max-width, padding, page header, breadcrumbs, and top actions.
