# UI/UX MCP - Sunaar ERP

This document is the persistent source of truth for the Sunaar ERP app UI/UX across mobile APK, tablet, and desktop web surfaces. It must be updated during every UI audit, design-system change, responsive fix, shared-component migration, or screen polish.

Status: Audit source of truth created before app-code changes. Page-by-page findings are now captured in `docs/UI_UX_AUDIT_REPORT.md`. App-code fixes are pending explicit approval.

## 1. Product UX Goal

Sunaar ERP should feel like a premium, production-ready enterprise mobile application for jewellery operations. Screens must be clear, consistent, fast, touch-friendly, and predictable across small Android phones, normal phones, large phones, tablets, foldables, and desktop views.

The UX priority is:

1. Data clarity.
2. Fast task completion.
3. Responsive stability.
4. Uniform shared components.
5. Accessible touch and text behavior.
6. No visual or layout surprises between pages.

## 2. App Design Principles

- Mobile first: every page must work cleanly at 320px before scaling up.
- Data first: mobile screens should show the most important business data before filters or secondary decoration.
- Shared UI first: prefer shared controls, shared layout wrappers, and shared state components over page-specific UI.
- Stable containers: loading, empty, error, and data states should not collapse or jump.
- Minimal visual noise: use clear hierarchy, restrained shadows, consistent spacing, and predictable actions.
- No page-specific hacks: if a pattern repeats, make or improve a reusable component.
- Preserve business behavior: UI work must not alter API contracts, auth flows, database logic, or business rules unless explicitly approved.
- Prove completion: every fixed page needs files changed, before issue, after behavior, screen sizes tested, and remaining risk.

## 3. Responsive Rules

Required audit/test width categories:

- Small mobile: 320px to 360px.
- Normal mobile: 375px to 430px.
- Large mobile: 431px to 480px.
- Tablet: 600px to 900px.
- Landscape mobile: short height, wide width.
- Foldable/large Android: treat as tablet when width allows multi-column layout.
- Desktop reference: 1024px, 1280px, 1440px when the same code serves web.

Breakpoint behavior:

- Under 768px: single-column, data-first, compact headers, filters in drawer/bottom sheet where possible.
- 768px to 1023px: tablet-optimized layout, 2-column forms where useful, side content only if it does not reduce readability.
- 1024px and above: denser enterprise layout with stable tables and visible filters/actions.

Hard rules:

- Do not allow body-level horizontal scrolling.
- Avoid fixed widths/heights except for icons, avatars, stable controls, and intentional fixed-format UI.
- Use min/max, flex, grid, wrapping, and intrinsic sizing instead of viewport-specific hacks.
- Long text must truncate, wrap, or line-clamp intentionally.
- Touch targets should be at least 44px high/wide on mobile.
- Bottom navigation, FABs, sheets, and form actions must respect Android safe areas and navigation bars.

## 4. Typography Scale

Typography must use shared tokens/classes, not random per-page values.

Recommended scale:

| Token | Mobile | Tablet/Desktop | Use |
| --- | ---: | ---: | --- |
| text.display | 24/32 | 30/38 | Rare dashboard highlights only |
| text.h1 | 22/30 | 28/36 | Page title |
| text.h2 | 20/28 | 24/32 | Section title |
| text.h3 | 18/26 | 20/28 | Card title |
| text.body | 14/22 | 15/24 | Default content |
| text.body-sm | 13/20 | 14/22 | Dense metadata |
| text.caption | 12/18 | 12/18 | Labels, hints, table metadata |
| text.button | 14/20 | 14/20 | Buttons and controls |

Rules:

- Font scaling must not break layout.
- Avoid negative letter spacing.
- Page titles need responsive wrapping or line clamp.
- Numeric values should use tabular numbers where available.
- Secondary labels should remain readable, not ultra-low contrast.

## 5. Spacing System

Use a shared spacing scale:

| Token | Value | Use |
| --- | ---: | --- |
| space.0 | 0 | Reset |
| space.1 | 4px | Tight inline gaps |
| space.2 | 8px | Icon/text gap, compact controls |
| space.3 | 12px | Dense cards, form helper spacing |
| space.4 | 16px | Default mobile page padding |
| space.5 | 20px | Section spacing |
| space.6 | 24px | Tablet/desktop page padding |
| space.8 | 32px | Large section spacing |
| space.10 | 40px | Rare major spacing |

Rules:

- Mobile page gutters should normally be 16px.
- Tablet gutters should normally be 20px to 24px.
- Desktop content should use a constrained max width only when the workflow benefits from it.
- Avoid random one-off margins.

## 6. Color, Radius, and Elevation

Colors must come from semantic tokens:

- surface.page
- surface.card
- surface.raised
- surface.inverse
- border.default
- border.strong
- text.primary
- text.secondary
- text.muted
- action.primary
- action.primaryHover
- action.secondary
- status.success
- status.warning
- status.error
- status.info

Radius scale:

- radius.none: 0
- radius.sm: 4px
- radius.md: 8px
- radius.lg: 12px
- radius.sheet: 16px top corners for mobile sheets
- radius.full: pills, badges, circular controls only

Elevation:

- elevation.0: flat
- elevation.1: subtle card separation
- elevation.2: sticky header/footer, dropdown
- elevation.3: modal/sheet/drawer

Rules:

- Avoid heavy shadows on mobile.
- Do not mix unrelated shadow, border, and background styles per page.
- Cards should be visually calm and scannable.

## 7. Card Rules

- Cards need consistent padding, radius, border, and state behavior.
- Repeated data cards should share the same internal rhythm: title, metadata, status, primary value, actions.
- Cards must not contain nested cards unless representing a genuinely separate repeated item.
- Mobile cards should avoid cramped multi-column layouts.
- Long names, SKUs, tags, and notes must wrap or clamp predictably.
- Empty/loading/error states should use the same card/list container dimensions where possible.

## 8. Form Rules

- Inputs must use shared field components.
- Labels remain visible; placeholders are not labels.
- Validation text appears close to the field and does not shift unrelated layout excessively.
- Required fields are indicated consistently.
- Keyboard open state must keep focused input and primary action reachable.
- Forms on mobile should be single-column unless fields are tiny and naturally paired.
- Tablet can use 2-column forms when scanning remains easy.
- Primary action placement: sticky bottom action area for long mobile forms when appropriate.

## 9. Button Rules

Required variants:

- Primary
- Secondary
- Tertiary/ghost
- Destructive
- Icon-only
- Compact
- Full-width mobile CTA

Rules:

- Minimum mobile touch target: 44px.
- Buttons must not clip text at 320px.
- Icons need consistent size and spacing.
- Destructive actions need clear visual distinction and confirmation when irreversible.
- Loading button state must prevent duplicate submission.

## 10. Table and List Rules

- Mobile should prefer list/cards over wide tables unless comparison is essential.
- Tables must live in a scoped overflow container, never body-level horizontal scroll.
- Headers and pagination stay mounted during loading.
- Use skeleton rows/cards, not layout-collapsing loading text.
- Empty, error, and loading states render inside the same stable data container.
- Large datasets need pagination, infinite scroll, or server-side search strategy.
- Pagination on desktop uses ellipsis; mobile uses simplified Previous / current / Next.
- Numeric and currency values must be formatted safely and not overflow.

## 11. Filters, Search, and Date Pickers

- Mobile filters should open in a drawer or bottom sheet.
- Active filters should be visible as compact chips or summary text.
- Search should be reachable without pushing data far below the fold.
- Date ranges must be touch-friendly and keyboard-safe.
- Reset/apply actions should be predictable and sticky in mobile sheets.

## 12. Modal, Drawer, and Bottom-Sheet Rules

- Mobile uses bottom sheets for focused tasks and drawers for broader filters/navigation.
- Tablet/desktop may use centered modals where appropriate.
- Sheets and modals must trap focus when possible and close predictably.
- Content must scroll inside the sheet/modal, not behind it.
- Primary actions remain visible or sticky for long content.
- Safe areas and Android navigation bars must be respected.

## 13. Empty, Error, Loading, and Success States

Empty state:

- Explain what is missing.
- Provide one clear next action when applicable.
- Keep it inside the same page/list container.

Error state:

- Say what failed in user language.
- Provide retry or recovery action.
- Avoid raw API error dumps unless in developer-only surfaces.

Loading state:

- Use skeletons for lists/cards/tables.
- Preserve final layout dimensions.
- Avoid full-page blocking loaders except during initial app boot/auth.

Success state:

- Use concise confirmation.
- Keep the user in flow.
- Avoid blocking modals for routine success.

## 14. Navigation Rules

- Mobile navigation must be reachable with one hand.
- Bottom navigation must not overlap content or primary actions.
- Active route state must be obvious.
- Back behavior must match Android expectations.
- Deep screens need clear title and back affordance.
- Tablet may introduce side navigation only if it improves scanning and does not crowd content.
- Navigation labels must be consistent across screens.

## 15. Mobile APK Behavior Checklist

Every key screen must be checked for:

- Android safe area/status bar/navigation bar.
- Keyboard covering inputs.
- Scroll-to-focused-input behavior.
- Bottom navigation overlap.
- Floating action button overlap.
- Touch target size.
- Font scaling behavior.
- Landscape behavior.
- Long text handling.
- Large data behavior.
- Offline/error/retry behavior where applicable.
- Rendering performance with realistic data volume.

## 16. Page-by-Page UX Audit

Detailed audit table: `docs/UI_UX_AUDIT_REPORT.md`.

Do not mark a screen fixed until code changes and responsive checks are complete.

| Screen name | Current UI issue | Current UX issue | Responsiveness issue | Root cause in code | Exact file/component | Recommended fix | Priority | Final status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| App shell/navigation | Mixed legacy/shared styling; raw shell actions | Drawer focus/return and safe-area behavior incomplete | Breakpoint and z-index rules are split across CSS layers | Shell is not fully tokenized | `AppShell.jsx`, `Sidebar.jsx`, CSS shell rules | Tokenize shell, use shared actions, safe-area/focus handling | Critical | Fix pending approval |
| Auth pages | Login partially migrated; reset/unauthorized remain legacy | Reset flow and recovery states differ from shared forms | OTP/keyboard/short-height states need work | Mixed auth components | `Login.jsx`, `ForgotPassword.jsx`, `Unauthorized.jsx` | Migrate reset/unauthorized to shared inputs/buttons/states | High | Fix pending approval |
| Reports | Raw controls/tables/errors | Loading/error states replace or crowd data context | Wide table and inline filters on mobile | Page-local report UI | `Reports.jsx` | Shared filter bar, stable data region, mobile cards | High | Fix pending approval |
| Organisation | Legacy DataTable/rightSlot filters and raw drawer forms | CRUD actions are inconsistent across lists | Drawers and filters need keyboard/mobile handling | Legacy table/form patterns | Org pages and UI components | Migrate lists/forms to shared components | High | Fix pending approval |
| Stock | Multiple wide data tables and dense norm grids | Inventory/norm editing is hard on mobile | Tables, nested grids, and inline filters stress small APK widths | Page-local stock sections and legacy controls | Stock pages and stock modal | Shared stock data sections, mobile cards, safe editor patterns | Critical | Fix pending approval |
| Sales | Large duplicate page-local components and wide tables | Dashboard/audit/profile hierarchy is dense | Mobile cards/filter drawers are inconsistent | Raw sales tables, inline styles, legacy pagination | Sales pages | Shared sales data/profile/audit components | Critical | Fix pending approval |
| Shared primitives | New shared system exists but is under-adopted | Behavior differs page to page | Z-index, focus, pagination, and table states are inconsistent | Legacy and shared systems coexist | `components/shared`, `components/ui` | Consolidate shared wrappers and migration contracts | Critical | Fix pending approval |

## 17. Common Mistakes to Avoid

- Fixed page widths on mobile.
- Random page-level buttons, selects, cards, tables, or pagination.
- Hardcoded color, spacing, radius, shadow, and font values when tokens exist.
- Filter stacks that push data below the fold on mobile.
- Body-level horizontal scrolling.
- Tiny tap targets.
- Buttons clipped by narrow screens.
- Long text breaking card/table layout.
- Loading states that collapse layout.
- Empty states with no recovery path.
- Error messages that expose raw technical details.
- Bottom nav or FAB covering content.
- Keyboard covering active inputs.
- One-off fixes that cannot scale to other pages.

## 18. Acceptance Checklist for Every Screen

Before any screen is marked complete:

- [ ] Uses shared layout/components where available.
- [ ] Preserves existing API calls, state shape, and business rules.
- [ ] Works at 320px, 360px, 375px, 390px, 430px, 480px.
- [ ] Works at 600px, 768px, and 900px tablet widths.
- [ ] Works in landscape mobile where applicable.
- [ ] Has no body-level horizontal scroll.
- [ ] Handles loading, empty, error, success, and data states.
- [ ] Handles long titles/content.
- [ ] Handles large datasets without rendering every item/control unnecessarily.
- [ ] Keeps primary actions reachable on mobile.
- [ ] Keeps focused inputs visible when keyboard opens.
- [ ] Respects safe areas and bottom navigation.
- [ ] Has minimum 44px touch targets.
- [ ] Uses consistent typography, spacing, radius, shadows, and colors.
- [ ] Has verification evidence recorded in this document or the final QA report.

## 19. Figma Planning Notes

Figma will be used for:

- App design system planning.
- Component library structure.
- Key mobile-first screen layouts.
- Tablet layout rules.
- UX flow diagrams where useful.

Figma file/key: Pending user-provided Figma file URL or file key.

Figma sync status on 2026-05-18: The Figma connector is available, but direct write operations require a Figma file key. Until that is provided, this MCP and `docs/UI_UX_AUDIT_REPORT.md` are the Figma-ready source material.

Canva usage: Not required for app UX structure. Use only if a visual mood board or marketing-style reference is explicitly needed.

## 20. Implementation Phases

Phase 0: Create and maintain this MCP document.

Phase 1: Read-only codebase audit.

Phase 2: Page/component inventory and audit table.

Phase 3: Responsive design-system definition.

Phase 4: Global tokens/theme fixes after approval.

Phase 5: Shared component fixes after approval.

Phase 6: Page-by-page migration after approval.

Phase 7: Multi-size QA and final report.

## 21. Change Log

| Date | Change | Author | Evidence |
| --- | --- | --- | --- |
| 2026-05-18 | Created initial UI/UX MCP source-of-truth document before code audit. | Codex | UI_UX_MCP.md |
| 2026-05-18 | Completed read-only route/component/CSS audit and created detailed page-by-page report. | Codex | docs/UI_UX_AUDIT_REPORT.md |
