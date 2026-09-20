# Sunaar Figma design handoff

Date: 13 September 2026. Scope: the editable design-system foundation and four workstream references. This is one slice of the wider application implementation; it does not certify that every application route is redesigned.

[Open the Figma file](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1).

## Deliverables

| View | Desktop | Mobile content | Mobile viewport |
|---|---|---|---|
| Sales Overview | [1440 px](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=18-2) | [390 px, full content](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=18-34) | [390 × 900](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=24-186) |
| Customer 360 | [1440 px](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=18-135) | [390 px, full content](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=18-170) | [390 × 900](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=24-490) |
| Stock Capacity | [1440 px](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=18-202) | [390 px, full content](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=18-236) | [390 × 900](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=24-803) |
| Payments Overview | [1440 px](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=36-3) | [390 px, full content](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=36-4) | [390 × 900](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=47-322) |

The full-content mobile boards expose every example record for review. The separate900px viewport frames have vertical overflow and one fixed primary-action child. They establish the intended scrolling layout. Action buttons, filters and bill expansion are visual specifications, not wired backend actions.

Payments adds98 component instances across desktop, mobile content and viewport frames. All inspected text uses Oswald and no in-progress shimmer remains. Its reference includes seven metrics, method mix, all four synthetic coverage states, assigned/unassigned RSO records and disabled navigation for a single result page. A local, synthetic-only capture was reviewed before refining the sidebar, background, grid and header; the temporary captures were removed. The first capture was blank because React had not loaded, and a later fully populated capture succeeded. The test-only capture entry isolates local storage, replaces the API adapter and disables SSE; it is not imported into the production app.

The Payments board is a workflow reference rather than an exact duplicate of every live control: desktop combines bills/customers into one column, and detailed parameter controls, bill expansion and GEP-specific states still need their own Figma specifications. The implemented application retains separate fields and its verified controls. Exact frame IDs and remaining design work are recorded in `figma-payments-state.json`. Remaining application routes also require Figma references; four workspaces are not full-application design coverage.

The file contains15 pages: Cover, Getting Started, Foundations, two separator pages, AppButton, AppInput, AppDataTable, AppPagination, Dashboard, Customer360, Stock Capacity, Utilities, KpiCard and Payments.

## Design source and discovery

The target file was empty when inspected. No existing Sunaar components, variables or text styles were present. A repository search found no `*.figma.*` Code Connect files. Library discovery exposed community kits, but searches for the actual needed shared component and token names did not find an owned compatible Sunaar library. The file therefore uses native local components derived from the existing repository contracts.

Canonical sources:

- `web/src/styles/theme.css`: semantic colours, source palette, radii, type family and elevation.
- `web/src/styles/responsive-system.css`: responsive type and geometry.
- `web/src/components/shared/shared.css`: control, input, table and pagination details.
- `docs/design-system/COMPONENT_RULES.md`, `UX_RULES.md`, `STATE_PATTERNS.md`, `RESPONSIVE_RULES.md`, `ACCESSIBILITY.md` and `COPY_GUIDELINES.md`: interaction and presentation contracts.
- `web/src/pages/crm/Customer360.jsx`: linked-history sections and unavailable financial evidence.
- `web/src/pages/sales/SalesDashboard.jsx`: sales overview, category grouping and period context.
- `Stock + Norms.md` and the unified implementation prompt: stock capacity and receipt invariants.

The source initially used emerald for AppButton primary, while the component and UX specifications require gold. The implementation owner resolved that drift using existing `--color-accent-hover` for primary and `--color-accent-active` for hover; Figma follows that decision. It does not replace the separate emerald semantic palette or introduce a new primitive. Focus examples use the existing gold accent values. Source colour tokens take precedence over stale prose colour literals.

## Foundations and component map

The file contains **87 variables**, split across Sunaar Primitives, Sunaar Color and Sunaar Geometry. Color semantics alias primitives in Light and Dark modes. All 87 variables have WEB code syntax, and no variable is left with `ALL_SCOPES`. The screens are reviewed in Light mode; the Dark token mode is a foundation, not a claim of full Dark-screen verification.

There are **11 Oswald text styles**: Title, Section, Body, Caption, Label, Button, Metric, Control, Input, Table and Table Header. The source control style is 14 px, separate from the general 14.72 px button-type token. Compact table styles use 11.52 px cells and 9.728 px headers. The file includes the source Elevation 1 effect style.

| Figma family | States / properties | Source |
|---|---|---|
| [AppButton](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=9-50) | 20 variants: Primary / Secondary / Ghost / Danger × Default / Hover / Focus / Disabled / Loading; linked Label property | `web/src/components/shared/AppButton.jsx` |
| [AppInput](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=10-26) | Default / Focus / Error / Disabled; Label, Value and Hint | `web/src/components/shared/AppInput.jsx` |
| [AppPagination](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=12-78) | Desktop / Mobile × First / Middle / Empty; Summary and Current page | `web/src/components/shared/AppPagination.jsx` |
| [AppDataTable](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=13-150) | Loaded / Loading / Empty / Error; four configurable columns and five example records | `web/src/components/shared/AppDataTable.jsx`, `web/src/components/ui/AsyncTableRegion.jsx` |
| [MobileDataCard](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=15-56) | Title, Meta, four labelled fields; wrapping facts | `web/src/components/shared/MobileDataCard.jsx` |
| [KpiCard](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=17-3) | Label, Value and Note; source coverage next to the metric | `web/src/components/shared/KpiCard.jsx` |

These are 34 variants plus two standalone components. AppDataTable and MobileDataCard share one page as a responsive family. The table's five-record specimen is illustrative; it does not change the application's fixed-15 operational page limit. Loading, empty and error variants retain the same 344 px example region. Counts unavailable during loading/error are shown as dashes, not fabricated totals.

All screen buttons, KPIs, tables, pagination and mobile records are local component instances. Component descriptions name their implementation sources; label and data overrides remain editable. No raster screenshot is used as the design itself. No customer photograph, phone number, real identifier or live financial data was copied to Figma.

Code Connect templates and team-library publication were not part of this bounded design-file slice. No `.figma.ts` template or published Code Connect mapping is claimed. The source map above and component descriptions are the reviewable handoff. A future Code Connect publishing step must verify the team's publishing capability and map the actual prop API rather than present visual sample props as executable production code.

## Business meaning shown in the screens

Sales Overview separates illustrative gross sale ₹40.0L, returns −₹1.5L and net sale ₹38.5L. A missing target displays “Not set”. The five-record showroom example retains its registered, not-yet-trading branch with “No data” and “Not comparable”. The total is explicitly over four covered branches. Gold Plain, Diamond, PJWS and Others remain the existing category grouping. The example is not a live reconciliation or an invoice-grain certification.

Customer 360 labels values as available linked history and states that full lifetime coverage is unverified. Its five synthetic bills sum to ₹8.0L net, with gross and returns shown separately. Kitty collection/redemption ledgers, receivable and advance allocation are unavailable rather than inferred. A recorded dial action is not described as a connected call. The layouts use a synthetic identity and a clear Add follow-up action.

Stock Capacity shows the requested example: norm 100, physical 70, committed 20 and allowed 10 pieces. The three active example commitments are 10 + 4 + 6. The six-piece completed-but-unverified approval remains committed. A matched ten-piece receipt changes physical 70 → 80 and committed 20 → 10, leaving allowed capacity at 10. Unmatched or excess receipts remain exceptions. These frames describe required behavior; receipt persistence and concurrent correctness require the separate backend tests and migration review.

## Verification performed

- Inspected structure and rendered screenshots after each component family.
- Inspected all six desktop/full-mobile screens and the three mobile viewport screenshots.
- Checked all nine final screen frames programmatically: every text segment uses Oswald; no text extends horizontally beyond its immediate parent.
- Verified each mobile viewport is 390 × 900 with `overflowDirection: VERTICAL` and exactly one fixed child for its primary action.
- Verified all 87 variables have CSS code syntax, explicit scopes and valid semantic aliases.
- Corrected text auto-sizing order during validation so wrapped labels and mobile facts calculate their full height. Corrected explicit pagination instance overrides so empty/pending examples do not inherit loaded totals.
- Primary action controls are 44 px high, input fields 48 px; mobile pagination controls meet the 44 px target. Focus and disabled examples are visible in the library.
- No new package, database operation, production deployment or customer/vendor call was required for this design work.

To review: open the Figma links above, inspect component variants, change an instance's text properties and resize the selected mobile/card frame. For the viewport frames, enter presentation mode and check the content scrolls while the primary action remains fixed. Check loading/empty/error variants on the AppDataTable page. Actual application browser testing at 360 → 390 → 430 → 768 → 1024 → 1280 → 1440 is reported separately by the UI implementation owner; Figma screenshot verification does not replace it.

## Task completion report for this slice

| Item | Status | Evidence |
|---|---|---|
| P0.a–P0.f discovery, source mapping and scope | Complete | Empty-file inspection, repository source review, named-component library searches and documented gold resolution |
| P1.a–P1.h token and style foundations | Complete | 3 collections, 87 variables, 11 Oswald styles, source Elevation 1 |
| P2.a–P2.c file structure and foundation documentation | Complete | Cover / Getting Started / Foundations / component pages / screen pages / Utilities |
| P3.a–P3.g native component families and validation | Complete | Six linked source families, 34 variants plus two standalone components |
| P4.b–P4.e bounded layout/typography QA and source handoff | Complete for the named Light-mode designs | Nine reviewed frames, horizontal-bounds/font checks and this document |
| P4.a published Code Connect templates | Outside this design-file slice | Source mappings documented; no published mapping or runtime snippet claimed |
| Entire ERP redesign, live financial proof and deployed receipt workflow | Not certified by this artifact | Remain the wider implementation goal and its module-specific verification |
