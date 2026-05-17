# Responsive Rules

Responsive behavior is part of the feature, not a final polish pass.

## Required Test Order

Check every migrated page or shared component in this order:

`360 -> 390 -> 430 -> 768 -> 1024 -> 1280 -> 1440`

## Mobile Under 768px

Mobile is data-first:

- Filters collapse into a drawer or bottom sheet.
- Main content should not begin with a tall vertical filter stack.
- Tables become mobile cards unless side-by-side comparison is essential.
- Actions become compact icon buttons or one primary action plus an overflow menu.
- Tap targets must be at least 44px.
- Modals become sheets or full-screen panels.

## Tablet 768px to 1024px

Tablet layouts may use two or three columns where useful.
If filters exceed four controls, prefer a drawer/popover pattern.
Tables should show primary columns and hide secondary fields behind expanders or cards.

## Desktop Above 1024px

Desktop should be dense, clean, and scannable.
Do not waste width with oversized cards or single-column operational views.

## Common Failures

Watch for:

- Body-level horizontal scroll.
- Long text pushing controls out of their container.
- Table min-width escaping the scroll wrapper.
- Dropdowns opening off-screen.
- Sticky topbar covering content.
- Search/filter controls stretching too tall or too wide.
- Buttons wrapping text vertically.

## Drawer Pattern

Mobile filter drawer:

- Header with title and close button.
- Scrollable body.
- Sticky footer with Reset and Apply.
- Active filter count badge on trigger.
- Backdrop click closes without applying.
- Focus returns to trigger on close.
