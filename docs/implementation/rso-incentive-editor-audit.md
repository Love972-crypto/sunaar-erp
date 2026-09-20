# RSO incentive editor checkpoint

This bounded UI plan was audited and accepted within the user's pre-authorized master implementation scope. Files: `web/src/pages/targets/SetRsoIncentive.jsx`, local pure helper `rsoIncentiveModel.js`, namespaced `.rso-incentive-*` rules in `web/src/styles/targets-pages.css`, pure/browser fixtures and this report. Backend targets/scoring/payout logic is outside this slice.

## Audit and behavior

The original page mixed canonical dropdowns with native bonus/gate/special-tag controls and buttons. Render-time query reseeding reset active drafts on fresh data, a failed initial fetch stayed in an endless loader, and save/import/lock requests lacked synchronous guards. Cancel, month changes, navigation and imported rows could replace unsaved work without review. Special-tag CSV construction did not escape quotes, commas, line breaks or formula-like text.

The editor now uses `AppInput`, `AppDropdown`, `AppButton` and an attached fixed-15 `AppDataTable`/`MobileDataCard` special-tag register. Slabs, bonuses and gates are configuration field groups, rendered once with responsive grid layout; they do not create duplicate hidden inputs or invent operational-list pagination. Calculation descriptions remain available in native disclosure elements. Existing source/default/previous-month and lock labels remain visible. The shared async region has initial loading and an inline error/retry state; a background failure retains the current data.

Edits are compared to a normalized baseline; string versus numeric formatting alone does not imply a change. Active drafts survive fresh query data. If the fetched saved configuration differs, save is disabled and an explicit latest-config/discard decision is required. Drafts live in the existing query cache under account identity/role plus month and clear on successful save/discard and root's session boundaries. They are not saved to localStorage. Month and in-app link navigation use a discard decision; browser back can return to the retained draft, and full-page unload warns before loss. A client request guard blocks repeated save, import and lock actions while controls are busy. Failures retain editable values with focused inline feedback.

Imported rows are parsed by the unchanged API. A nonempty result requires confirmation before replacing the draft, then the user reviews the resulting fields before saving the month. Empty/error imports keep the existing draft. Clear-all also applies only to the draft after confirmation. Shared CSV serialization handles escaping and text safety; all current draft tags are downloaded, not just the visible page.

## Preserved rules and limits

The same API payload and row order are retained. Kitty period basis, deductions, percentage/flat units, upward/downward gates, head/category definitions, special-tag overrides and admin amendment of locked months are unchanged. Numeric validation catches incomplete or non-finite fields before the backend can silently skip a row. It enforces existing period bounds (integer 1–10), nonnegative deduction input and positive whole slab counts/tier indices. It adds no rate or percentage ceiling and does not sort ladders. Hidden settings such as kitty basis, installment threshold and refund basis survive seed/edit/save.

The existing server does not provide a configuration version or compare-and-swap token. A visible refetch conflict is handled; cross-client updates between the last read and save remain an API limitation. No protection against that race is claimed, and no payout formula or backend write semantics were changed. Parser import still follows its existing skip/default behavior; no new import-validation backend is invented here. The page is behind its existing admin route gate.

## Canonical component map

| Capability | Canonical owner | Source of truth | Allowed variants | Verification |
| --- | --- | --- | --- | --- |
| Form | AppInput / AppButton / ConfirmDialog | Shared components; local model; unchanged targets API | Numeric settings, string tag IDs, month selector, guarded save/import/lock | Numeric validity, focus, retry, dirty guard, payload preservation |
| Select/Listbox | AppDropdown / SearchableSelect | Existing head/category/unit/direction definitions | Authored single selection | Keyboard/pointer choice, bounds, disabled state |
| Date | AppInput month / AppDatePicker | Project `premium-ui.json` native Date ownership; current business month | Native calendar/month semantics with shared wrapper | Month bounds, dirty change guard, keyboard input |
| Table Selection | AppDataTable / AppPagination / MobileDataCard | Current configuration specialTags array | Fixed 15, no row selection | Same full draft across pages and CSV |
| Toast | Existing application Toaster | Common success/error utility | Successful saved/lock action | Persistent mutation errors are inline |

## Verification

`node --test web/test/rso-incentive-model.test.mjs`: **3 passed, 0 failed**. It verifies preservation of ordered ladders/period basis/gate direction/leading-zero tag IDs, normalized dirty detection, incomplete-field checks without a new rate ceiling, and shared CSV escaping/formula handling. JSX parse and tracked diff checks passed. Strict premium audit of the exact page/helper and targets stylesheet returned **0 errors, warnings or unresolved findings** in `evidence/rso-incentive-static-audit.json` (its scope is recorded in the artifact; this is a deterministic contract audit, not a claim that all legacy CSS has been redesigned).

`web/test/rso-incentive.browser.mjs` **passed** at 360, 390, 430, 768, 1024, 1280, 1440 and 1920px. It verifies read/edit/save with the same settings and order, bounded dropdowns, attached 15-record pagination and no page overflow. It additionally proves that mobile → desktop → mobile changes retain an edited tag, each editable ID appears once, and an invalid tag on a different page is revealed and focused. The first run exposed hidden desktop/mobile duplicate inputs in `AppDataTable`; root fixed the canonical component to mount the active presentation only and separately verified selection/expansion across resize. The full page rerun passed with no console page errors.

Failure/decision fixtures passed: repeated submit sends one save; a 503 preserves values and permits retry; month and dashboard navigation retain drafts when the discard decision is cancelled; fresh changed configuration preserves input and blocks save until explicit reload; imported rows require replacement review and do not save the month; CSV includes current draft rows; clear-all and cancel retain data when declined; empty settings render; initial loading and error regions both measure 288px; retry recovers; lock and existing admin amendment remain available. Browser history draft restoration is supported by the volatile cache implementation but is not a separately measured fixture. All API responses are synthetic and all other nonlocal requests are blocked. No real configuration write, email or production database access is performed by this UI suite.

Run the browser fixture with `SUNAAR_QA_NODE_MODULES` pointing to the bundled Playwright directory and `SUNAAR_QA_BASE` to the local preview (default 127.0.0.1:5174). It writes `evidence/rso-incentive-browser.json` and synthetic screenshots. Root owns integrated build and global shared regression. Scope rollback changes only this page/helper and its named CSS; no data/schema rollback is necessary.

For a reproducible directory-wide contract check, the premium skill's `audit_project.py . --mode strict --config docs/implementation/rso-incentive-ui-audit-config.json --output docs/implementation/evidence/targets-pages-static-audit.json` also passed with zero findings across the existing targets page directory. Its Date ownership matches the project `premium-ui.json`; this audit does not imply those other pages received this editor's full behavioral verification.

## Task Completion Report

- [DONE] Canonical responsive editor and guarded draft/save/import/lock behavior: `web/src/pages/targets/SetRsoIncentive.jsx`; `.rso-incentive-*` rules in `web/src/styles/targets-pages.css`.
- [DONE] Numeric validation, normalization and CSV contract: `web/src/pages/targets/rsoIncentiveModel.js`, `web/test/rso-incentive-model.test.mjs`.
- [DONE] Eight-width functional and failure verification: `web/test/rso-incentive.browser.mjs`, `docs/implementation/evidence/rso-incentive-browser.json`; inspected 360/1440 screenshots.
- [DONE] Source/API limits and canonical ownership documented in this file; exact-scope static report in `docs/implementation/evidence/rso-incentive-static-audit.json`.

Bounded phase score: **4/4**. To review, open `/targets/incentive` on a local preview at 360 and 1440px, edit a setting, retry a failed save, and review an imported draft before saving. The source server's versionless cross-client save race remains the documented backend limitation. Root owns the integrated production build checkpoint.
