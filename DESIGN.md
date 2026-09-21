---
version: alpha
name: "Sunaar The Jeweller"
description: "Dense jewellery ERP operations with quiet light glass, Oswald, platinum neutrals and restrained gold actions."
colors:
  canvas: "#f7f7f5"
  surface: "#ffffff"
  surfaceMuted: "#fafaf9"
  border: "#e3e5e8"
  borderStrong: "#c9cdd2"
  text: "#1c2024"
  textSoft: "#3a4047"
  muted: "#656c75"
  accent: "#94681e"
  provenance: "#48688f"
  provenanceSoft: "#eef3f8"
  provenanceBorder: "#d3dfeb"
  rowHover: "#f3f6fa"
  rowSelected: "#f3f6fa"
  success: "#176344"
  warning: "#875700"
  danger: "#a63229"
  info: "#234f9d"
  categoryGold: "#94681e"
  categoryDiamond: "#234f9d"
  categoryPjws: "#a63229"
  categoryOthers: "#6d5bb0"
typography:
  body:
    fontFamily: "Oswald"
  heading:
    fontFamily: "Oswald"
  tableCell:
    fontFamily: "Oswald"
    fontSize: "0.8125rem"
  tableHeader:
    fontFamily: "Oswald"
    fontSize: "0.6875rem"
    letterSpacing: "0.05em"
rounded:
  control: "0.5rem"
  card: "0.5rem"
spacing:
  compact: "0.75rem"
  regular: "1rem"
  section: "1.25rem"
components:
  AppButton: {}
  AppInput: {}
  AppDropdown: {}
  AppDataTable: {}
---

# Sunaar The Jeweller Design System

## Overview

This is an Indian jewellery operating workspace for showroom owners, managers, inventory staff, salespeople and authorized vendors. Repeated operational tasks lead: find a customer, inspect sales, verify stock, place an eligible order and reconcile a receipt. The signature is a quiet glass navigation frame around compact, legible operational data. Marketing hero blocks, decorative gemstones, animated wordmarks and ornamental backgrounds are excluded.

Existing [design-system documents](docs/design-system/README.md) govern the product. This document records the master brief's application-wide direction and the migration away from the hardcoded indigo reskin. English UI, Indian rupee formatting and Asia/Kolkata business dates follow existing business contracts. No Japan-market scope is inferred.

## Colors

**Palette: Pearl & Platinum.** The owner adopted it app-wide on 14-Sep-2026 ([owner decisions, OQ-18 Palette](docs/implementation/OWNER_DECISIONS_2026-09-14.md); approved [design canvas](https://claude.ai/code/artifact/2cef3ac7-72e9-4bda-a9f9-d7ec79065fa0)). It keeps Oswald, 8px radii, 44px controls and the shell geometry. Neutrals moved from green-tinted to platinum, and each colour family now has one job:

| Role | Family | Use | Never |
|---|---|---|---|
| Action | Gold (`#94681e`, hover `#715017`, soft `#fbf4e7`) | Primary buttons, active navigation item, focus ring | Body text, provenance labels, data series other than the Gold category |
| Provenance | Ice (`#48688f` on `#eef3f8`, border `#d3dfeb`, row `#f3f6fa`) | Scope, source and as-of labels (topbar page label, "Synced 06:12 IST"), table row hover and selection | Actions or state |
| State | Semantic green / amber / red / blue (unchanged) | Success, warning, danger, info; always with an icon or words | Decoration |
| Data | Ink: platinum neutrals (canvas `#f7f7f5`, border `#e3e5e8`, text `#1c2024`, muted `#656c75`) | Text, figures, borders, surfaces | — |

Category colours are a separate data-series role: Gold plain `#94681e`, Diamond `#234f9d`, Antique / PJWS `#a63229` (one category), Others `#6d5bb0`. Others replaced `#5e4269`, which failed the palette validator's lightness band and chroma floor; the new set passes colour-blind separation, normal-vision distance and 3:1 contrast. Charts always pair colour with a label.

Runtime ownership is model B: [theme.css](web/src/styles/theme.css) and [responsive-system.css](web/src/styles/responsive-system.css) remain canonical. This file mirrors accepted runtime values; it does not generate CSS. AppButton primary uses `--color-accent-hover` / `--color-accent-active` with inverse text. The semantic emerald family (`--color-primary*`) remains for existing data roles only; hover and selection no longer use `--color-primary-soft`. Text and muted text keep at least 4.5:1 contrast on the surface in both the light and the neutral-charcoal dark theme.

**Documentation conflict resolved.** `docs/design-system/RULEBOOK.md` §2 and `docs/design-system/MASTER_COMPONENTS.md` still describe the June 2026 Anvatrix indigo reskin (`#4f46e5` → `#7c3aed`, canvas `#f6f8fc`, "no gold", Others `#5e4269`). The owner decision of 14-Sep-2026 supersedes them: Pearl & Platinum is the only approved palette, and this file plus [DESIGN_SYSTEM.md](docs/design-system/DESIGN_SYSTEM.md) record it. Page stylesheets that still hardcode indigo or old neutrals are tracked migration work for their owning packages, not a competing direction.

## Typography

Oswald is the single product typeface, self-hosted with existing static weights. Use regular weight for data, label weight for controls and heading weight for hierarchy; align numbers with tabular numerals. Long labels truncate with a discoverable full value. Component font and responsive sizing tokens remain authoritative.

Table text is 13px: AppDataTable desktop cells use `--fs-table-cell-compact` (0.8125rem) and uppercase headers use `--fs-table-header-compact` (0.6875rem) tracked `--ls-table-header` (0.05em). Tablet and mobile never go below 12.5px cells and 10.5px headers. Right-aligned numeric cells keep tabular numerals.

Table and section STATE headings are sentence case, for the empty state and the error state alike — "No admins yet", "Could not load records" — with proper nouns and acronyms keeping their capitals (Kitty, RSO, FTD, PJWS, Excel). This is the project's first rule on heading case and it is a case rule only: wording, meaning and the components themselves do not change with it (OWNER_DECISIONS batch 13, 20-Sep-2026, DESIGN-R2-G5-FU8). The shared owners are `AppDataTable` (`emptyTitle`, and the error heading it renders itself) and `SectionCard` (`emptyTitle` / `errorTitle`); a page that passes its own title follows the same rule. The owner asked for one pass "so no screen is left mixed", so the pass covered the page-level `emptyTitle` / `errorTitle` props and the hand-rolled `<h2>` / `<strong>` state headings as well as the shared components; `web/test/owner-round-styles.test.mjs` scans all of `web/src` and fails on a Title-Case state heading anywhere, so the rule cannot drift back one screen at a time.

`globals.css` still pins `body` to 12px with `!important` (11.5px at 720px and below). The pin was intentionally left in place during the palette adoption because many pages rely on it for unstyled text. Changing it needs its own owner decision and a consolidation into the canonical `--fs-*` scale. Shared components set their own token sizes and are unaffected.

## Layout

Use PageContainer, shared table/list surfaces and attached fixed-15 pagination. Desktop shows compact parallel data; mobile prioritizes a focused task, 44px targets and drawer filters. Verify 360, 390, 430, 768, 1024, 1280, 1440 and 1920. Scope wide-table overflow locally. Loading/error/empty content retains the owning surface. Forms keep natural height and their own scroll behavior.

Filter rows use the shared44px control token for search, inputs, date/dropdown triggers and action buttons. Labels occupy one consistent line; full text remains in the accessible name and label tooltip. Helpers/errors stay below that control row. Desktop action groups stay together; dense groups with five or more actions use a separate row at constrained desktop/tablet widths so controls remain usable. Stock header filters explicitly opt into inline labels through AppFilterBar, while mobile uses the existing drawer. Page CSS must not restore36/48px filter-control overrides or bottom-align fields with helper text.

## Elevation & Depth

Frosted light navigation and topbar use existing glass tokens. Raise actual drawers, menus and dialogs with existing elevation tokens; their shadows use charcoal ink (`rgba(20,24,28,…)`), and glass borders use `rgba(28,32,36,…)`. Flat data panels need only a border and restrained shadow. No continuous decorative animation is allowed.

## Shapes

Use the established `--r-control`, `--r-card`, `--r-modal` and `--r-pill` roles. Geometry is derived from existing space/control/layout variables, not screen-local literals. Do not add new tokens without a documented proposal.

## Components

| Capability | Canonical owner | Source of truth | Allowed variants | Verification |
|---|---|---|---|---|
| Table Selection | AppDataTable + owning server selection scope | COMPONENT_RULES / master brief | visible page, explicit all eligible | Scope and mutation tests |
| Select/Listbox | AppDropdown / SearchableSelect | COMPONENT_RULES | authored single/multiple | Open popup + keyboard |
| Date | AppDatePicker / DateDisplayField | COMPONENT_RULES / native HTML date contract | native date and existing month controls; India business dates | Native browser acceptance, bounds, keyboard |
| Form | AppInput / FormDrawer / ConfirmDialog | UX_RULES / STATE_PATTERNS | create/edit/read-only | Error association, recovery |
| Scrollbar | globals.css and shell geometry | Runtime tokens | global baseline, scoped geometry | Computed styles |
| Toast | react-hot-toast in main.jsx | STATE_PATTERNS | success/error/info/pending | Live region and one result per action |
| CRUD | Existing routes/API services | Role and lifecycle contracts | API-confirmed save, confirmed destructive action | Full flow + failures |

Shared button busy states retain label/icon geometry while exposing `aria-busy` and blocking duplicate activation. Fields associate only rendered help/error elements, and retain external accessible descriptions. Menus and overlays return focus on close. The shell provides a keyboard skip link. All financial, receipt and order success states require a server-confirmed result.

SearchableSelect keeps authored listbox selection and keyboard behavior. On supporting browsers, the native manual popover top layer only owns escaping clipped table/card ancestors; the element keeps its DOM ancestry so inherited styling and drawer focus ownership remain intact. Position and height are measured against the visible viewport. The older positioned fallback remains for WebViews without this API; that fallback and physical Android devices are not covered by desktop Chrome viewport tests. The browser behavior is defined by the [HTML popover specification](https://html.spec.whatwg.org/multipage/popover.html).

| Mirrored role | Runtime token | Consumers |
|---|---|---|
| canvas/surface/text/muted | --color-canvas / --color-surface / --color-text / --color-text-muted | Shell and shared surfaces |
| border / strong border | --color-border / --color-border-strong | Cards, tables, controls, SectionCard |
| action accent | --color-accent-hover / --color-accent-soft / --color-accent-border | AppButton primary, active sidebar item, focus |
| provenance | --color-provenance / --color-provenance-soft / --color-provenance-border | Topbar page label, scope and as-of chips |
| row hover / selected | --color-row-hover / --color-row-selected | AppDataTable rows, selected and expanded records |
| category series | --color-category-gold / -diamond / -pjws / -others | Category legends and charts (always labelled) |
| danger and other states | --color-danger / --color-success / --color-warning / --color-info | Semantic actions and state chips |
| table type | --fs-table-cell-compact / --fs-table-header-compact / --ls-table-header | AppDataTable |
| body/heading | --font / --font-weight-body / --font-weight-heading | Shared controls and headings |
| control/card shape | --r-control / --r-card | Inputs, menus, cards |
| compact/regular/section rhythm | --space-3 / --space-4 / --section-gap | Shared layouts |

## Do's and Don'ts

- Reuse and extend shared primitives; preserve business rules during visual migration.
- Show missing coverage, unknown allowance and incomplete history honestly.
- Preserve API permissions and explicit financial/source identities.
- Never introduce a second font, invented logo, gratuitous motion or page-specific control fork.
- Use gold only for actions, ice only for provenance and scope, semantic colours only for state.
- Shell, shared drawers, filter popovers, tables, SectionCard and KPI surfaces use the Pearl & Platinum semantic tokens. Remaining page-local reskins are tracked migration work.

## Verification and migration

[Master tracker](docs/implementation/MASTER_TRACKER.md) owns scope and verification status. [UX rules](docs/design-system/UX_RULES.md), [component contracts](docs/design-system/COMPONENT_RULES.md), [states](docs/design-system/STATE_PATTERNS.md) and [accessibility](docs/design-system/ACCESSIBILITY.md) are the maintained behavioral equivalent of UX-CONTRACT.md. They are not duplicated into a competing policy file.

Palette verification: `web/test/pearl-tokens.browser.mjs` renders the real shared components at 360, 390, 430, 768, 1024, 1280, 1440 and 1920 and asserts the computed canvas, border, text, table type, row hover/selection, primary button, overflow, row-height stability and contrast. Evidence is written to `docs/implementation/evidence/pearl-tokens-browser.json`.

Figma workspace: https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1. A design file or a static audit is not proof of a working route. Browser, service, security and live reconciliation evidence remain separate.
