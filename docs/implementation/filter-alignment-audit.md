# Shared filter alignment correction

User supplied the Training Library toolbar screenshot showing different control heights and baselines, with Reset/Apply/Refresh wrapping. This correction is part of the already authorized whole-app UI scope.

Audit: AppInput reserves48px, AppSearchBar44px and some button variants36px. AppFilterBar aligns field wrappers to their bottom, so a helper or validation line raises that field's control. Actions can shrink and wrap independently. Training grids also reserve oversized minimum widths. Similar overrides exist in Sales, Reports, Organization and operational lists.

Plan: centralize the filter-only height/label/control-row contract in AppFilterBar's shared CSS; top-align fields so hints/errors remain below the controls; keep desktop actions together. Preserve shared control semantics and mobile drawers. Adjust the Training grid's minimum columns to use available space. Test real Training Library plus isolated compositions matching nested date groups, Organization grids, unlabelled Stock fields and helper/error states at all8 widths. Inspect screenshots and measure actual control bounds. No data/API/mutation behavior changes.

## Task Completion Report — shared AppFilterBar correction

- [DONE] Shared44px height, consistent label line, top-aligned controls and helpers/errors below: `web/src/components/shared/shared.css`, `web/src/components/shared/AppFilterBar.jsx`. Labels retain full accessible text and a tooltip in `AppInput.jsx`, `AppDropdown.jsx`, `AppSearchBar.jsx` and `web/src/components/ui/DateDisplayField.jsx`.
- [DONE] Equal Training field widths and one desktop control row: `web/src/styles/training-pages.css`. Measured Search/Type/Topic/Reset/Apply/Refresh at768,1024,1280,1440,1920: all44px and identical vertical position; three fields have equal widths. Screenshot `evidence/training-filter-row-1440.png`.
- [DONE] Compact Stock headers explicitly use `labelPlacement="inline"` in `StockDashboard.jsx` and `StockCategory.jsx`; inline labels remain readable and mobile drawers stay vertical. Dense groups with five or more actions retain a separate complete action row through1600px rather than compressing controls underneath their clear targets. This fixes the Categories1280px pointer failure found during regression.
- [DONE] `web/test/filter-alignment.browser.mjs`:78 normal/error/mobile cases across6 representative compositions and8 widths. Real Training Library, Sales reporting filters, Categories/Activity and both Stock routes pass all8 widths after correction. Evidence: `filter-alignment-browser.json`, `training-library-browser.json`, `sales-filters-browser.json`, `org-search-integration-browser.json`, `stock-filter-alignment-browser.json` under `evidence/`. No real APIs/writes; no page errors.
- [DONE] Integrated frontend build:713 modules,8.01s PASS after the mobile small-button and Vendor popup corrections. Existing browser target/dependencies unchanged. `DESIGN.md` records the shared rule for later page work.

Verification from repository root with fixture Vite5174 and bundled Playwright path configured: `node web/test/filter-alignment.browser.mjs`, `node web/test/training-library.browser.mjs`, `node web/test/sales-reporting.browser.mjs`, `node web/test/org-search-integration.browser.mjs`. Stock-only alignment uses `$env:SUNAAR_STOCK_ALIGNMENT_ONLY='1'; node web/test/stock-reporting.browser.mjs`; its evidence is separate from the full stock contract matrix. Run suites sequentially. Run `npm run build` inside `web` after active source changes settle.

Completion score:5/5 shared-filter slice. Vendor EntityToolbar's scoped36px override correction also passes four real routes at all8 widths, including popup bounds, Escape/focus, search clear and pending geometry; see `evidence/vendor-filter-alignment-browser.json` and `stock-order-audit.md`. Whole-app migration, physical-device verification and live data are not certified here. Rollback remains limited to the listed slice files; preserve concurrent work.

### Follow-up: mobile action buttons

Branches screenshot review found canonical size=sm Edit/Activate at36px next to44px Delete/Details outside a filter. `shared.css` now gives all canonical small buttons a44px minimum on mobile, preserving36px compact desktop buttons. The shared fixture passes all8 widths and the full Branches suite passes again with explicit equal44px measurements for all four actions at360/390/430; stable state frames remain308px mobile/336px desktop. The713-module/8.01s build includes this follow-up. No page-level button fork or data behavior change.

### Follow-up: compact recovery visibility

The compact table's inherited regular empty minimum could hide its message and primary action even when the outer state height was correct. The shared correction now keeps the entire empty guidance visible inside the same loading/error viewport.49 focused checks (real Management and shared state combinations plus long copy) and the full shared8-width suite pass. Build9cf7dc includes the correction. See [compact-table-recovery-audit.md](compact-table-recovery-audit.md) for affected files, screenshots and exact verification.
