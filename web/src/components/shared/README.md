# Shared Frontend Components

See [`../../../../docs/DESIGN_SYSTEM.md`](../../../../docs/DESIGN_SYSTEM.md) for the
product-level design system. These wrappers are the implementation entry point
for new and migrated screens.

Use these wrappers for new and migrated pages before creating page-specific controls.

- `AppButton`: all buttons, including loading states.
- `AppInput`: text, email, number, and password fields with label, hint, and error slots.
- `AppDropdown`: searchable single or multiple select.
- `AppDatePicker`: token-backed date field wrapper.
- `AppDataTable`: table entry point with loading, empty, error, and retry contract.
- `AppPagination`: canonical attached fixed-page-size footer with total-pages,
  records, first, previous, current-page, next, and last controls.
- `AppFilterBar`: desktop inline filters and mobile drawer filters.
- `MetricSplit`: compact labelled values for proportions; colour may support
  the digits but never replace them.
- `MobileDataCard`: mobile card representation for data rows.
- `PageContainer` and `ResponsiveGrid`: page shell and responsive layout primitives.
