# Task Completion Report — shared foundation checkpoint

This report covers verified local foundation changes. The full four-brief ERP goal remains active and incomplete; fixture results are not live business reconciliation.

## Status per checklist item

- [DONE] Stable busy actions, accessible field descriptions, IME-safe search and bounded remarks — `web/src/components/shared/AppButton.jsx`, `AppInput.jsx`, `AppSearchBar.jsx`, `AppTextarea.jsx`.
- [DONE] Nested dialog focus, background isolation, Escape ownership and restored opener focus — `web/src/hooks/useDialogFocus.js`, `web/src/components/ui/FormDrawer.jsx`, `ConfirmDialog.jsx`, `ConfirmWithReasonDialog.jsx`, `web/src/components/shared/AppFilterBar.jsx`.
- [DONE] Canonical mobile card rendering and stable table states — `web/src/components/shared/AppDataTable.jsx`, `shared.css`.
- [DONE] Viewport-aware menus escape clipped/transformed table ancestors in the tested Chrome runtime — `web/src/components/ui/SearchableSelect.jsx`, `web/src/styles/shell.css`. Actual pointer selection and keyboard selection were tested, without forced clicks.
- [DONE] Actor-scoped cart/query state and stale-response protection — `web/src/context/AuthContext.jsx`, `CartContext.jsx`, `web/src/api/client.js`. The later strict quantity slice also passes the session browser suite.
- [DONE] Token-based light shell, mobile navigation and skip link — `web/src/components/AppShell.jsx`, `Sidebar.jsx`, `web/src/styles/shell.css`, `globals.css`.
- [DONE] Canonical control migrations across eight target, stock and organization routes — changed page controls are covered by `web/test/control-migration.browser.mjs`.
- [DONE FOR THIS SLICE] Common reporting filters and revised Main/Sales data contract — `web/src/components/sales/SalesReportingFilters.jsx`, `web/src/hooks/useSalesReportingFilters.js`, `web/src/pages/Dashboard.jsx`, Sales dashboard/service files. Main, Sales and filter browser matrices each pass8 widths. Includes exact static amounts, same-scope requests, India date boundaries, explicit target null/zero states and whole-month target drill.
- [DONE] Mobile password reveal has a real44px target; native date fields attach validation descriptions to both keyboard control and input. Auth and reporting-filter8-width matrices pass.
- [DONE] Shared CSV pagination traverses total-only APIs and rejects incomplete/changing results. CSV/formula escaping plus pagination regressions pass8/8; report date tests pass6/6.
- [NOT DONE] Full route/state/role/export coverage, physical Android validation, zoom/reduced-motion matrix and production reconciliation. See `MASTER_TRACKER.md` and `SCREEN_COVERAGE.md`.
- [DONE FOR LOCAL INTEGRATION] Dedicated loopback PostgreSQL18.6 tests pass CRM33/33 and stock/vendor32/32 without skips. These use synthetic fixture data and owned disposable databases; production migration and live financial reconciliation remain outstanding.

## Verification steps

From the repository root, set the existing bundled Playwright location (no installation):

```powershell
$env:SUNAAR_QA_NODE_MODULES='C:\Users\samir\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\node_modules'
node web/test/shared-ui.browser.mjs
node web/test/session.browser.mjs
node web/test/control-migration.browser.mjs
node --test web/test/salesReporting.test.mjs
```

The fixture frontend must be running at `http://127.0.0.1:5174`; launch with `npm run dev -- --host 127.0.0.1 --port 5174 --strictPort` inside `web`. Browser suites intercept APIs and external media and use synthetic identities only. They verify 360, 390, 430, 768, 1024, 1280, 1440 and1920 widths. Do not reuse these fixture credentials against a running backend.

Evidence: `evidence/shared-ui-browser.json`, `evidence/session-browser.json`, `evidence/control-migration-browser.json`, module-specific browser reports and screenshots. Run `npm run build` inside `web` after active slices settle; earlier build results do not cover later edits.

## Completion score and phase status

Shared foundation checkpoint: 7/7 original foundation items plus reporting, field accessibility, CSV and local database verification completed. Full goal remains partial, with target/payment/stock reporting and remaining route migration active. No deployment, production migration or external customer/vendor message was performed.

Rollback is by the specific slice files; preserve unrelated work and the supplied briefs. Do not reset the worktree. No package or runtime token was added silently.


### Attached table frames and one active DOM owner — verified follow-up

`AppDataTable.jsx` mounts only the active mobile/desktop representation so editable IDs and keyboard targets have one owner. Its parent-owned selection and expansion state survive breakpoint changes. The shared fixture retained a leading-zero reference, expanded draft and selected row across all8 widths. `shared.css` uses a column layout to anchor the fixed15 footer at the bottom of the reserved frame. The opt-in compact density uses an equal loading/empty/error frame:134px through1024 and146px at1280/1440/1920. Default operational density remains unchanged. Exact frame and footer assertions pass in `evidence/shared-ui-browser.json`; busy-button geometry is measured after the self-hosted font finishes loading.

### Dialogs, disabled options and record identity — verified follow-up

`FormDrawer.jsx`, `ConfirmDialog.jsx` and `ConfirmWithReasonDialog.jsx` render16px close icons inside44px shared targets. `SearchableSelect.jsx` now respects unavailable options for pointer, arrows/Enter and select-all. `AppDataTable.jsx` encodes expansion panel IDs without collapsing punctuation, so distinct source identities retain distinct accessible regions. `PhotoLightbox.jsx`/`.css` reuse the shared dialog lifecycle and controls, including loading/error/retry, gallery arrows, focus containment and opener restoration.

All8 widths pass `web/test/shared-followup.browser.mjs`, and the complete existing shared suite passes again. Evidence: `evidence/shared-followup-browser.json` and `evidence/shared-ui-browser.json`. Integrated build passes712 modules in22.53s after the Stock owner’s exact-arithmetic compatibility correction; browser target and dependencies are unchanged.

### Equal filter control rows — verified follow-up

User's screenshot exposed48px input shells beside44px search/selects and wrapping actions. AppFilterBar now owns one44px control/label-row contract; helpers/errors sit below, labels retain tooltips and complete accessible names. Training fields have equal widths; compact Stock labels opt into the inline layout. At constrained widths, a dense group of five or more actions sits together below the fields so it cannot crush a dropdown beneath its clear target. `filter-alignment-audit.md` records the full5/5 completion report and files. Six compositions × all8 widths (78 state/layout cases), actual Training/Sales/Organization filters and Stock's two routes all pass. Vendor EntityToolbar's four real routes also pass all8 widths. Canonical small mobile buttons now have44px minimum heights, including the verified Branches card actions. Latest integrated build715 modules in7.04s PASS includes these corrections.
