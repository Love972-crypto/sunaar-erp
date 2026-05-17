# Design System Rules

Sunaar ERP uses a token-driven CSS design system. The goal is consistent enterprise UI across sales, stock, reports, and organization pages.

## Token Categories

Maintain semantic tokens for:

- Color: surface, text, muted text, border, brand, success, warning, danger, info.
- Typography: display, page title, section title, card title, body, caption, label, table.
- Spacing: page padding, section gap, card padding, control gap.
- Radius: small, medium, large, full.
- Shadow: card, popover, overlay.
- Z-index: header, dropdown, drawer, modal, toast.
- Motion: fast, base, slow duration and shared easing.

## Hardcoded Values

Avoid new raw hex colors, arbitrary pixel spacing, raw shadows, and direct font sizes in page code.
If a value is needed more than once, add or reuse a token.

## Typography

Use centralized text tokens or token-backed classes. Page code should not scatter raw `fontSize`, letter spacing, or font weight.
Long names, branch labels, RSO names, and product labels must truncate or wrap predictably.

## Color

Use semantic names, not visual names. For example, page code should reference danger/success/brand behavior rather than inventing new green/red/blue values.

## Layout

Page layout belongs in `PageContainer`, `ResponsiveGrid`, and shared section patterns. Avoid page-specific spacing fixes unless the page is being migrated and the rule is documented.

## Existing Debt

The current codebase has a large `globals.css` with many late overrides. Do not keep appending emergency CSS. Prefer extracting stable component styles during migration.
