# Sunaar ERP UI/UX Audit Report

Date: 2026-05-18
Status: Read-only audit complete enough for implementation planning. App code fixes are not started and require explicit approval.

Figma status: Pending user-provided Figma file URL or file key. The design system and screen notes below are structured so they can be converted into Figma pages, variables, components, and key screen frames when a file is available.

## Audit Scope

Routes audited from `web/src/App.jsx`:

- Public: `/login`, `/forgot-password`, `/unauthorized`.
- App shell: `/dashboard`, `/reports`.
- Organisation: `/org/dashboard`, `/org/branches`, `/org/users`, `/org/categories`.
- Stock: `/stock/dashboard`, `/stock/:cat`, `/stock/norms/:main`, `/stock/cat-norms/:main`.
- Sales: `/sales/dashboard`, `/sales/audit`, `/sales/rso/:name`, `/sales/branch/:code`, `/sales/:cat`.

Shared components audited:

- Shell/navigation: `AppShell`, `Sidebar`, `ProtectedRoute`, `AuthLayout`.
- New shared system: `AppButton`, `AppInput`, `AppDropdown`, `AppDatePicker`, `AppFilterBar`, `AppPagination`, `AppDataTable`, `MobileDataCard`, `PageContainer`, `ResponsiveGrid`.
- Legacy UI system: `DataTable`, `Pagination`, `FormDrawer`, `ConfirmDialog`, `BulkUploadDialog`, `SearchableSelect`, `DateDisplayField`, `Field`, `PasswordInput`, `OtpInput`.
- Stock-specific modal: `StockDrilldownModal`.

## Audit Evidence

Commands used during audit:

- `rg --files web/src/pages web/src/components`
- `rg -n "<Route|path=|element=" web/src/App.jsx`
- `rg -n "<button|<select|<input|<textarea|<table|style={{" web/src`
- `rg -n "AppButton|AppInput|AppDropdown|AppDatePicker|AppFilterBar|AppPagination|AppDataTable|MobileDataCard|ResponsiveGrid|PageContainer" web/src`
- `rg -n "FormDrawer|ConfirmDialog|BulkUploadDialog|SearchableSelect|DataTable|Pagination|DateDisplayField" web/src/pages web/src/components`
- `rg -n "safe-area|env\\(|Keyboard|StatusBar|NavigationBar|Capacitor|viewport-fit" web/src web/index.html web/capacitor.config.json`

Important findings from evidence:

- `web/src/main.jsx` imports CSS in this order: `globals.css`, `responsive-system.css`, then `components/shared/shared.css`.
- `web/src/styles/globals.css` is the dominant legacy layer with more than 12,000 lines and many late overrides. It contains repeated rules for pagination, shell, tables, stock norms, sales, and mobile breakpoints.
- `web/src/styles/responsive-system.css` has a stronger token model, but app pages still rely heavily on older page classes and inline styles.
- Shared components exist, but only `Login.jsx` and `StockDrilldownModal.jsx` use the new shared wrappers meaningfully. Most pages still use raw buttons, raw inputs, raw tables, legacy `DataTable`, and inline styles.
- `web/capacitor.config.json` does not define an explicit keyboard/status-bar/safe-area strategy. `web/index.html` correctly has `viewport-fit=cover`, but CSS safe-area handling is partial.

## Root System Diagnosis

The app is not failing because of one broken screen. It has three competing UI systems:

1. Legacy global CSS and page-local markup in `globals.css` and most page files.
2. New responsive tokens in `responsive-system.css`.
3. New shared components and `components/shared/shared.css`.

Because these systems are not fully consolidated, small screens get a mix of old fixed-ish control sizes, page-level filter stacks, table overflow, and late CSS overrides. This explains the inconsistent APK behavior across 320px, 360px, 390px, 430px, tablet, and landscape widths.

## Page-by-Page Audit Table

| Screen name | Current UI issue | Current UX issue | Responsiveness issue | Root cause in code | Exact file/component responsible | Recommended fix | Priority | Final status after fixing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| App shell and navigation | Topbar/sidebar use raw buttons and legacy classes. Sidebar and shared drawer z-index scales are inconsistent. | Mobile drawer lacks focus trap/return and safe-area-aware nav comfort. Long nested labels can feel crowded. | Multiple shell breakpoint rules across CSS; topbar/sidebar do not consistently use `env(safe-area-inset-*)`. | Shell is still page-shell specific, not tokenized shared layout. | `web/src/components/AppShell.jsx`, `web/src/components/Sidebar.jsx`, `web/src/styles/globals.css`, `web/src/styles/responsive-system.css` | Create a shell token layer, use `AppButton` for shell actions, add drawer focus handling, safe-area padding, stable mobile topbar height. | Critical | Fix pending approval |
| Login | Mostly uses new `AppInput`/`AppButton`, but visual shell still uses old auth card/background conventions. | Primary flow is clear, but keyboard-open and tiny-height behavior are not proven. | Auth card and footer may crowd on short landscape mobile. | `Login` has migrated controls but depends on legacy `AuthLayout`/auth CSS. | `web/src/pages/Login.jsx`, `web/src/components/AuthLayout.jsx`, `web/src/styles/globals.css` | Keep flow, align auth layout to tokens, verify 320px and keyboard-open. | Low | Fix pending approval |
| Forgot password | Uses legacy `Field`, `OtpInput`, raw `.btn`, inline styles, and page-local layout. | Multi-step flow is understandable but inconsistent with login and shared validation styling. | OTP row and secondary action row can crowd at 320px and keyboard-open states. | Auth reset flow predates shared input/button primitives. | `web/src/pages/ForgotPassword.jsx`, `web/src/components/ui/Field.jsx`, `web/src/components/ui/OtpInput.jsx` | Migrate to `AppInput`/`AppButton`, make OTP cells fluid, add stable per-step loading/error layout. | High | Fix pending approval |
| Unauthorized | Old auth card and raw full-width link button. | Recovery action exists, but visual system differs from login. | Small-screen behavior depends on legacy auth CSS. | Page is not migrated to shared auth controls. | `web/src/pages/Unauthorized.jsx` | Use shared auth layout/button state and responsive card rules. | Low | Fix pending approval |
| Dashboard | Uses inline action row and raw `Link` buttons. KPI values show placeholder text instead of skeletons. | Entry points are clear but not visually aligned with later enterprise data pages. | Action links wrap by luck; no shared `PageContainer` or responsive action group. | Page uses legacy `page`, `greet`, `kpi-card`, and inline styles. | `web/src/pages/Dashboard.jsx` | Use `PageContainer`, shared action buttons, stable loading cards, and tokenized spacing. | Medium | Fix pending approval |
| Reports console | Raw tabs/buttons/date controls; error detail uses `<pre>`; running state replaces the result area. | User can lose context during loading; raw API detail can overwhelm mobile users. | Result table is wide; filters are inline and can push content below fold. | Uses page-local report controls and raw `table.data-table` instead of shared filter/data states. | `web/src/pages/Reports.jsx`, `Pagination`, `DateDisplayField` | Use `AppFilterBar`, `AppDataTable` or `AsyncTableRegion`, mobile result cards, user-safe error state, stable skeleton container. | High | Fix pending approval |
| Organisation dashboard | Inline bar widths and grid-column styles; no skeleton while data loads. | Dashboard can look partially blank while loading. | Panels and bars may compress on mobile; long role/category labels rely on generic overflow rules. | Page-local KPI/bar layouts and inline styles. | `web/src/pages/org/OrgDashboard.jsx` | Tokenize bars/cards, add skeleton/empty states inside stable panels, use responsive grid primitives. | Medium | Fix pending approval |
| Branches | Legacy `DataTable` with filters/actions in `rightSlot`; raw toolbar buttons; drawer fields are local/raw. | Mobile tools are hidden behind a generic "Filters & actions" toggle instead of a clear filter sheet. | Filter widths (`minWidth` inline) and drawer forms can crowd; drawer has no focus trap/keyboard-safe handling. | Page uses legacy table/filter/drawer primitives. | `web/src/pages/org/BranchesList.jsx`, `DataTable`, `FormDrawer`, `SearchableSelect`, `BulkUploadDialog` | Move filters to `AppFilterBar`, buttons to `AppButton`, fields to shared inputs/dropdowns, improve drawer safe-area/focus. | High | Fix pending approval |
| Users | Same legacy table pattern plus the densest organisation drawer form. | Add/edit flow is long and easy to lose position in on mobile. | Multi-field drawer and multi-select branch picker are vulnerable to keyboard and viewport height issues. | Raw drawer form controls and legacy search/select/table. | `web/src/pages/org/UsersList.jsx`, `FormDrawer`, `SearchableSelect`, `DataTable` | Convert to shared form sections, sticky mobile drawer footer, keyboard-safe scroll, shared filter bar. | Critical | Fix pending approval |
| Categories | Legacy table, raw toolbar, raw form input/dropdown. | CRUD flow works but differs from Branches/Users styling and state handling. | Mobile filters/actions depend on legacy `DataTable` tools area. | Same legacy page structure as other org lists. | `web/src/pages/org/CategoriesList.jsx`, `DataTable`, `FormDrawer`, `SearchableSelect` | Migrate with Branches/Users using the same list/form component pattern. | High | Fix pending approval |
| Stock dashboard | Snapshot controls, category cards, branch/vendor tables, and sort/search controls are page-local. | Important inventory tables require scanning many columns on mobile. | Branch/vendor tables have many columns and horizontal scrolling; filters stay inline. | Raw `report-controls`, raw `data-table`, inline styles, legacy `Pagination`. | `web/src/pages/stock/StockDashboard.jsx`, `Pagination`, `DateDisplayField` | Use shared filter/header components, convert branch/vendor rows to mobile cards, keep desktop comparison tables scoped. | Critical | Fix pending approval |
| Stock category dashboard | Multiple independent panels use raw sort toggles, search controls, tables, running cards, and export buttons. | Page is powerful but cognitively heavy; loading/empty behavior differs per panel. | Product/showroom/dead/tag tables are too wide for small phones without a designed card mode. | Page-local tables and controls repeated across sections. | `web/src/pages/stock/StockCategory.jsx`, `StockDrilldownModal`, `Pagination` | Create reusable stock data section component with filter drawer, skeletons, mobile cards, export action grouping. | Critical | Fix pending approval |
| Stock product norms | Custom sidebar, product picker, mobile branch cards, dense norm grid, and multiple drawers. | Editing norms on mobile is high-friction; users can lose context between product, branch, slab, and MFG tabs. | Dense inputs and nested accordions need keyboard-safe behavior, sticky actions, and tablet-specific layouts. | Complex page-local UI with raw inputs/buttons plus legacy `FormDrawer` and `SearchableSelect`. | `web/src/pages/stock/StockNorms.jsx` | Preserve business logic, but introduce shared norm editor primitives, stronger mobile edit cards, sticky save/cancel, focus/keyboard handling. | Critical | Fix pending approval |
| Stock category norms | Similar norms grid with hidden product panel and mobile branch groups. | Hidden products, edit state, and branch selection need clearer hierarchy. | Desktop grid is wide; mobile card mode exists but is page-specific and not shared with product norms. | Page-local norm grid/card implementation. | `web/src/pages/stock/StockCategoryNorms.jsx` | Share norm grid/card primitives with product norms, tokenized toolbar, safe-area sticky actions. | Critical | Fix pending approval |
| Stock drill-down modal | Uses some shared controls but still renders raw table and custom modal shell. | Search/export/reload are clear, but modal lacks robust focus trap and return focus. | Full-screen mobile modal exists, but keyboard and safe-area behavior need verification. | Hybrid shared controls plus legacy modal/table CSS. | `web/src/components/stock/StockDrilldownModal.jsx`, `globals.css` stock-drill rules | Convert table to shared data region/mobile cards, add focus trap, escape handling, safe-area content padding. | High | Fix pending approval |
| Sales dashboard | Many duplicate page-local UI primitives and raw tables. | Screen contains too many competing sections; primary tasks are harder on mobile. | Trend/showroom/RSO tables are wide; filters are inline; expanded rows create nested table pressure. | Large page-local component with inline styles and legacy pagination. | `web/src/pages/sales/SalesDashboard.jsx`, `Pagination`, `ConfirmDialog` | Extract shared sales section/card/table primitives, use filter drawer, stable skeletons, mobile cards, and simplified hierarchy. | Critical | Fix pending approval |
| Sales category | Some newer async wrappers exist, but many panels still use raw controls/tables and duplicate sales visual components. | Mixed old/new states make the experience feel inconsistent. | Transactions and breakdown tables still need consistent mobile card behavior. | Partial migration only. | `web/src/pages/sales/SalesCategory.jsx`, `AsyncTableRegion`, `Pagination` | Finish migration to shared async data sections, shared category mix/growth components, mobile cards. | High | Fix pending approval |
| Sales audit | Wide audit table, expandable rows, raw inline edit controls, hardcoded status colors/emoji-like visual markers. | Audit actions are powerful but dense; errors and validation inside rows can be hard to parse on mobile. | Table is not mobile-card-first; inline expansion can overflow or become cramped. | Raw table/actions and page-local status pill styles. | `web/src/pages/sales/SalesAudit.jsx`, `Pagination` | Build mobile audit cards with expandable details, shared status badges, tokenized row editing controls, stable loading/error. | Critical | Fix pending approval |
| Sales RSO detail | Duplicated category mix components and raw back/filter/table buttons. | Profile is clear on desktop but secondary tables compete on mobile. | Long RSO names and trend breakdown tables need designed wrapping/card behavior. | Page-local mix components, inline styles, raw tables. | `web/src/pages/sales/SalesRsoDetail.jsx` | Share profile detail layout with branch detail, tokenized category mix, mobile table cards, responsive title handling. | High | Fix pending approval |
| Sales branch detail | Same issues as RSO detail, with extra branch code/name title risk. | User flow is understandable, but comparison tables are not optimized for one-hand mobile use. | Long branch names and monthly expansion rows can overflow. | Duplicated profile layout and raw tables. | `web/src/pages/sales/SalesBranchDetail.jsx` | Merge with shared sales profile primitives and mobile cards; enforce long title behavior. | High | Fix pending approval |
| Shared data components | `DataTable` partly handles mobile cards, but uses inline width/text-align and owns a generic tools drawer. `Pagination` has raw selects/buttons. | Table, filter, pagination behavior differs between pages. | Late CSS makes mobile pagination sometimes smaller than 44px; mobile page-size selector is not ideal. | Legacy table/pagination predates shared wrappers. | `web/src/components/ui/DataTable.jsx`, `web/src/components/ui/Pagination.jsx`, `web/src/components/shared/AppDataTable.jsx`, `AppPagination.jsx` | Make `AppDataTable` the canonical surface, keep states mounted, use `MobileDataCard`, enforce 44px controls, simplify mobile pagination. | Critical | Fix pending approval |
| Shared overlays/forms | `FormDrawer`, `ConfirmDialog`, `BulkUploadDialog`, `SearchableSelect`, and `AppFilterBar` lack complete focus/safe-area rules. | Modal/sheet interactions can feel unstable on APK, especially with keyboard. | Z-index scales conflict; drawer/footer safe-area and keyboard behavior are incomplete. | Legacy overlay components plus low `--app-drawer-z: 50`. | `web/src/components/ui/FormDrawer.jsx`, `ConfirmDialog.jsx`, `BulkUploadDialog.jsx`, `SearchableSelect.jsx`, `components/shared/AppFilterBar.jsx`, `shared.css` | Create a single overlay z-index scale, focus trap/return, body scroll lock, safe-area padding, mobile sheet variants. | Critical | Fix pending approval |

## State Coverage Findings

| State/category | Current coverage | Main gap | Recommended standard |
| --- | --- | --- | --- |
| Loading | Some `DataTable`, `AsyncTableRegion`, and norm grids use skeleton/busy shells. Other pages show text like "Loading..." or blank values. | Loading states are inconsistent and sometimes outside the final layout. | Loading, empty, error, and data all render inside the same stable container. |
| Empty | Most tables have an empty row or empty block. | Empty state placement and language vary; some sit outside table/card shells. | Use shared empty state with title, helpful message, and optional next action. |
| Error | Reports and some norms flows expose errors; many dashboard panels rely on toast or no inline state. | Raw technical detail can appear on mobile; retry is inconsistent. | User-safe inline error with retry and optional collapsed developer detail. |
| Success | Mostly toast-based. | Success feedback is not tied to changed rows/forms consistently. | Use toast for routine success plus inline saved/dirty state for editors. |
| Validation | Login has shared input errors; org/norms drawers use raw errors. | Form validation UI is inconsistent. | Shared field validation styles with error near field and stable spacing. |
| Long title/content | Some CSS uses ellipsis/overflow-wrap. | Long branch/user/product names are handled ad hoc. | Define title wrapping, line clamp, and tooltip/expand rules per component. |
| Small mobile 320-360 | Partial CSS coverage exists. | Wide tables, dense buttons, OTP/actions, filters, and norm inputs remain risky. | Verify every migrated screen at 320, 360, 375, 390, 430, 480. |
| Tablet 600-900 | Token breakpoints exist. | Pages do not consistently choose tablet-specific layouts. | Add tablet rules for two-column forms, data cards, and visible filters where appropriate. |
| Landscape mobile | No dedicated audit evidence in code. | Sticky headers, drawers, modals, and dense grids can consume too much height. | Use `dvh`, max-height rules, scrollable sheet bodies, and compact headers. |
| Keyboard open | `DateDisplayField` uses `preventScroll`; most forms do not manage focus visibility. | Drawers and mobile editors can hide focused fields/actions. | Add keyboard-safe drawer/sheet bodies and scroll-to-focused-input behavior where needed. |
| Safe areas/notches | `viewport-fit=cover` is present; some CSS uses `env(safe-area-inset-bottom)`. | Shell, drawers, modals, and filter sheets do not consistently use safe-area top/bottom. | Apply safe-area padding to shell topbar, sidebar/drawers, modal footers, bottom sheets. |
| Large data | Server pagination exists. | Mobile cards and pagination are inconsistent; no virtualized long lists. | Keep pagination stable; consider virtualization only for client-rendered 50+ item lists. |
| Accessibility | Some ARIA exists in selects, pagination, and dialogs. | Focus trap absent; duplicate `ss-listbox` IDs; icon buttons/raw buttons vary. | Unique IDs, focus trap/return, keyboard navigation, visible focus, 44px controls. |

## Responsive Design System Target

The implementation should consolidate around these rules:

- One token layer for typography, spacing, radius, elevation, z-index, and semantic color.
- One page shell: `PageContainer` with standardized page header, actions, and section rhythm.
- One mobile filter pattern: `AppFilterBar` with drawer/bottom-sheet mode, active summary, sticky reset/apply.
- One data region pattern: `AppDataTable` for desktop/tablet plus `MobileDataCard` for mobile, with stable loading/empty/error/data states.
- One pagination pattern: ellipsis desktop, simplified mobile previous/current/next, 44px minimum targets.
- One overlay pattern: shared modal/drawer/sheet with focus trap, return focus, escape handling, body scroll lock, z-index tokens, and safe-area padding.
- One form pattern: `AppInput`, `AppDropdown`, `AppDatePicker`, shared validation, mobile sticky footer for long drawers.
- One status system: badges/pills use semantic tokens, never raw hex/emoji-only meaning.

## Figma Work Plan

When a Figma file key is provided, create or update these pages:

- `00 Audit Map`: route inventory, issue heatmap, and priority map.
- `01 Foundations`: color variables, typography styles, spacing/radius/elevation/z-index tokens.
- `02 Components`: Button, Input, Dropdown, Date Picker, Filter Bar, Data Table, Mobile Data Card, Pagination, Modal, Drawer, Bottom Sheet, Empty/Error/Loading states, Status Badge.
- `03 Mobile Key Screens`: Dashboard, Reports, Stock Dashboard, Stock Category, Product Norms, Category Norms, Sales Dashboard, Sales Audit, Org Users.
- `04 Tablet Rules`: two-column form behavior, card/table switching, shell/sidebar behavior.
- `05 UX Flows`: Login/reset, report run, CRUD drawer, stock drill-down, norms edit/save, sales audit edit.

## Proposed Implementation Phases Requiring Approval

Phase 1: Foundation and shared UI primitives.

- Files: `web/src/styles/responsive-system.css`, `web/src/components/shared/shared.css`, shared components, selected legacy wrappers.
- Goal: establish tokens, overlay scale, button/input/filter/table/pagination contracts without changing business flows.
- Risk: CSS cascade conflicts with `globals.css`; rollback is local to shared CSS/component files.

Phase 2: App shell, auth, and organisation pages.

- Files: `AppShell.jsx`, `Sidebar.jsx`, auth pages, org dashboard/list pages.
- Goal: prove the shared pattern on lower-risk CRUD surfaces.
- Risk: drawer/search/dropdown interactions need careful regression checks.

Phase 3: Reports and shared data-region migration.

- Files: `Reports.jsx`, data state helpers, pagination/table wrappers.
- Goal: stable loading/error/empty/data containers and mobile card output.
- Risk: export/report run behavior must remain unchanged.

Phase 4: Stock dashboards and drill-down.

- Files: stock dashboard/category pages and `StockDrilldownModal.jsx`.
- Goal: convert repeated stock sections to mobile-first data cards and shared filters.
- Risk: many data columns; desktop comparison tables must remain usable.

Phase 5: Norms editors.

- Files: `StockNorms.jsx`, `StockCategoryNorms.jsx`, shared norm editor primitives if approved.
- Goal: improve dense editing UX without touching norm math/API contracts.
- Risk: highest interaction risk; should be migrated in smaller checkpoints.

Phase 6: Sales dashboards/details/audit.

- Files: sales dashboard/category/audit/profile pages and shared sales components.
- Goal: remove duplicated mix/growth/status components, stabilize mobile tables/cards.
- Risk: expandable rows and audit editing need precise QA.

## QA Matrix Required After Each Approved Implementation Slice

Screen widths:

- 320, 360, 375, 390, 430, 480, 600, 768, 900, 1024, 1280, 1440.

States:

- Initial loading.
- Refresh loading with existing data.
- Empty data.
- API error.
- Validation error.
- Long title/long content.
- Large data/pagination.
- Keyboard open.
- Landscape mobile.

APK checks:

- Android status bar and navigation bar.
- Safe-area padding.
- Keyboard covering inputs.
- Bottom actions and drawer footers.
- Touch targets 44px or larger.
- No body-level horizontal scroll.

## Current Completion Status

- `UI_UX_MCP.md`: Created and updated as the persistent UI/UX source of truth.
- Codebase scan: Completed for routes, pages, shared components, legacy components, CSS layers, and Capacitor metadata.
- Page-by-page audit: Documented in this report.
- Responsive design system: Target defined in this report and `UI_UX_MCP.md`.
- Fixed reusable components: Not started. Requires approval.
- Fixed screens/pages: Not started. Requires approval.
- Visual browser/device QA: Not started because app code fixes have not begun.

