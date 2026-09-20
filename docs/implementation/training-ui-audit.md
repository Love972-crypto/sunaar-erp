# Training workspace audit

## Library phase: audit and approved implementation plan

Read TrainingLibrary, Manage, Reports, Viewer, page utilities, API envelopes, shared filters/states and the training route/controller/resource-list service before edits. Existing published-resource permissions, Drive access, media tickets and engagement tracking remain the source contracts.

Library findings: draft filter edits issue requests before Apply; filters/page disappear on navigation; a cancelled response has no explicit commit guard; malformed API output becomes a successful empty list; count and rows are read from separate database snapshots; every refresh replaces existing cards with skeletons; loading/error/empty card heights diverge; native search bypasses canonical clear/IME behavior. The source list is already published-only by default, status-aware for managers, and fixed15 at the HTTP boundary.

Planned files and order:

1. Add pure `web/src/pages/training/trainingLibraryModel.js` for URL/applied filter parameters and strict resource-list decoding. Wire only the resource-list decoder in `web/src/api/training.js`; preserve its session/summary/media/export envelopes.
2. Wrap the existing count/list read in `withReportingSnapshot` inside `backend/src/services/training.service.js`, preserving SQL predicates, status permissions, sorting and response shape. No new production schema or table.
3. Update `TrainingLibrary.jsx` with account-keyed state, URL filters/page, separate drafts, guarded request ownership, retained same-query refresh data, canonical search and stable initial loading/error/empty region. Preserve resource cards and existing navigation; carry return context to the viewer separately when its own phase is reviewed.
4. Add narrowly scoped token CSS and isolated model/service/browser fixtures. Verify all8 widths, Apply/Reset/Back, canonical15 footer, malformed output, stale responses, retry, exact topics and role actions. Re-run the integrated build when active UI changes settle.

No new dependency, external Drive request, user engagement session or production mutation is needed. Existing TrainingManage, Reports and Viewer behavior is audited separately after this phase. Rollback uses only the slice files; preserve the supplied briefs and concurrent work.

## Task Completion Report — Library slice

- [DONE] URL/applied filters, actor-owned requests, retained refresh results, fixed15 footer and stable loading/error/empty states: `web/src/pages/training/TrainingLibrary.jsx`, `trainingLibraryModel.js`, `web/src/styles/training-pages.css`.
- [DONE] Complete resource-list decoding rejects missing/partial/duplicate/wrong-page and unsafe text/status output: `web/src/api/training.js`, `trainingLibraryModel.js`;3 pure tests pass in `web/test/training-library.test.mjs`.
- [DONE] Count and rows use one read-only repeatable-read transaction: `backend/src/services/training.service.js`. Existing training/pagination compatibility suites39 tests pass. `backend/test/trainingLibrary.postgres.test.js` passes3 actual PostgreSQL tests, including an independent publication between count and row queries; no skips.
- [DONE] `web/test/training-library.browser.mjs` passes360,390,430,768,1024,1280,1440,1920 with Apply/Back, canonical clear, aborted stale reads, malformed output, retained failed refresh and staff-only actions. Stable unpopulated frame352px at360 and384px at1440. Synthetic APIs only, zero writes/page errors. Evidence: `evidence/training-library-browser.json`.
- [DONE] User-reported filter alignment correction: all six desktop controls have44px height and equal top position; three fields have equal widths at768/1024/1280/1440/1920. See `filter-alignment-audit.md` for cross-page shared verification.

Verification: run `node --test web/test/training-library.test.mjs` from repository root; with existing Vite5174 and the bundled Playwright path configured, run `node web/test/training-library.browser.mjs`. Actual database tests require the exact disposable loopback database and environment guard documented in `LOCAL_POSTGRES_VERIFICATION.md`; never use a project database. Run `npm run build` inside `web` when active UI edits settle.

Completion score:5/5 local Library items. TrainingManage, TrainingReports, Viewer return-context/media/engagement review and Figma Training screens remain separate planned phases; no whole-module or production completion claimed. The initial final browser locator incorrectly expected a mobile-only chip on desktop; corrected fixture was followed by a complete successful matrix rerun.

## Management phase — audit and implementation plan

Read all of TrainingManage, resource create/update/list service, controller, API, shared drawer/dialog focus and existing actor-draft patterns. Current defects: filter drafts fetch before Apply; list requests can commit stale data; same-query refresh discards table content; forms disappear on route changes; required-field validation does not focus the first invalid input; asynchronous busy state alone permits duplicate submission in the same event turn; save failures are toast-only; `General` is erased from a genuine existing topic; discard hides the parent drawer rather than opening a nested confirmation. The server compares status at write time but does not detect a concurrent metadata edit in the same status.

Planned sequence, within the approved app/bug-fix scope:

1. Add a page-local management model for URL filters, form validation/limits and preserved source metadata. Reuse the Library decoder, fixed15 and existing shared query lifecycle.
2. Add an optional source revision in admin resource responses and compare it atomically on updates using existing row metadata; no table/column migration. Preserve old request compatibility, published→draft refusal, immutable sources and archived read-only behavior. Verify same-status conflicting edits and overlapping archive/edit on the owned PostgreSQL fixture.
3. Migrate only Management query/form state: separate applied/draft filters, account-owned in-memory drafts, synchronous request guards, first-error focus, visible retained failure, nested discard and explicit review after409. Preserve source validation, create/publish/archive semantics and API route shapes.
4. Keep existing shared table/cards/form composition; use the corrected shared filter row and narrowly scoped Training CSS. Verify all8 widths, roles, draft navigation, retries, stale reads, invalid input, source re-verification, pending actions and completed save/archive invalidation with intercepted synthetic APIs. Rebuild after active UI owners settle.

No new dependency, table, external Drive request or production mutation is authorized by this verification. Viewer/media and Reports remain separate phases. Revert only this slice's files if needed, preserving Library and concurrent work.

## Task Completion Report — Management slice

- [DONE] Applied URL filters, canonical search, equal44px filter row, fixed15 table/cards and retained same-query refresh failure: `web/src/pages/training/TrainingManage.jsx`, `trainingManageModel.js`, `web/src/styles/training-pages.css`.
- [DONE] Actor-owned in-memory form and pending-request state survives route navigation. Equivalent string/number identity and reordered showroom scope retain the same draft; clearing the login cache prevents late draft recreation or success notices. First-invalid focus, genuine `General` topics, nested discard, inline failures and source re-verification are preserved: `TrainingManage.jsx`, `trainingManageModel.js`. Draft persistence lasts within the app session; no browser storage or external message is added.
- [DONE] Strict raw mutation acknowledgements are checked before defaults, success or draft clearance. Malformed/partial replies retain changes; duplicate-source creation can change its link; metadata/archive409 requires a fresh read and explicit review: `TrainingManage.jsx`, `trainingManageModel.js`.
- [DONE] Admin resources expose an opaque revision using existing row metadata; edits atomically compare the captured revision/status, including legacy callers without an explicit token. Existing source immutability, published/draft and archive rules remain intact: `backend/src/services/training.service.js`. No DDL. `backend/test/trainingLibrary.postgres.test.js` passes5 actual PostgreSQL cases, including same-status concurrent edits and edit/archive conflict; no skips. Existing training and pagination suites48/48 pass. `web/test/training-manage.test.mjs`4/4 and Library model3/3 pass.
- [DONE] `web/test/training-manage.browser.mjs` passes360,390,430,768,1024,1280,1440,1920;13 intercepted synthetic mutations, zero page errors. Covers filter Apply/Back, form/navigation recovery, pending duplicate prevention, equivalent-principal refresh,503/409, partial acknowledgements, duplicate Drive recovery, cache-clear late completion and staff route denial. Loading/error/empty frame stays231.640625px at360 and207px at1440. Screenshots at360/1440 inspected. Strict Premium audit reports0 findings; integrated build715 modules/7.04s passes. Evidence: `evidence/training-manage-browser.json`, `training-management-premium-audit.json`, `training-manage-360.png`, `training-manage-1440.png`.

Verification from repository root: `node --test web/test/training-manage.test.mjs web/test/training-library.test.mjs`; `node --test backend/test/training.service.test.js backend/test/trainingPagination.test.js backend/test/pagination.test.js` with the isolated no-project-env setup. Run `node web/test/training-manage.browser.mjs` against Vite5174 with the existing bundled Playwright path, sequentially with other browser suites. Actual PostgreSQL verification uses only `sunaar_training_test_20260913` on the owned loopback cluster and the guard in `LOCAL_POSTGRES_VERIFICATION.md`. Run `npm run build` inside `web`.

Research basis: PostgreSQL documents that each update creates a row version and that `xmin` identifies the inserting transaction; transaction IDs alone are not long-term unique. The revision therefore pairs it with the existing update timestamp at database precision. This is an optimistic concurrency token, not a business identifier. [PostgreSQL system columns](https://www.postgresql.org/docs/current/ddl-system-columns.html).

Review corrections: independent source review found the malformed acknowledgement/create409 recovery gaps and equivalent-principal ownership drift; regression fixtures now cover each. Browser testing also exposed deferred Drive-verification autofocus stealing input from a newly chosen field; focus now moves only when verification removed the previously focused control. An initial fixture expected staff to redirect to Library, but the existing outer route guard correctly denies Management at `/unauthorized`; the fixture was corrected and the complete matrix rerun.

Completion score:5/5 local Management items. Viewer/Reports and Training Figma screens remain separate phases. These results certify isolated local behavior, not production deployment or live Drive access.


## Task Completion Report — retained filter drafts on search clear

Independent review found the same clear-search bug in Library and Management: with an applied text query and an unsaved Type/Topic/Status change, clearing search committed the old non-text filters, then the URL synchronization effect erased the unsaved choices. Root explicitly delegated this bounded correction. `trainingLibraryModel.js` now provides the shared pure clear transition; `TrainingLibrary.jsx` and `TrainingManage.jsx` retain that draft only for the matching clear destination. Ordinary Back/Forward navigation continues to synchronize from its applied URL. Management still rejects interactions while its owned operation is pending.

- [DONE] Shared clear transition and exact page consumers: `web/src/pages/training/trainingLibraryModel.js`, `TrainingLibrary.jsx`, `TrainingManage.jsx`; no CSS, API, source or lifecycle change.
- [DONE] Pure regression plus existing model compatibility: `web/test/training-filter-drafts.test.mjs`, Library and Management models,8/8 pass. Both changed JSX files parse and owned whitespace checks pass.
- [DONE] Focused two-route matrix: `web/test/training-filter-drafts.browser.mjs`, `evidence/training-filter-drafts-browser.json`;16 cases at360,390,430,768,1024,1280,1440,1920px, zero page errors and zero API writes. Clear retains pending dropdown/topic values without applying them, Back restores the prior applied scope, clearing an already uncommitted query preserves other drafts, and Apply commits them while retaining unrelated URL context. The harness first searched for a generic Filters trigger before the page rendered; it now waits for the canonical filter bar and uses its actual Search & filters label. No product change was made for that locator issue.

Completion score3/3 for this narrow filter behavior. Reproduce with `node --test web/test/training-filter-drafts.test.mjs web/test/training-library.test.mjs web/test/training-manage.test.mjs` and `node web/test/training-filter-drafts.browser.mjs` using the bundled dependency path/local preview. Root owns the next integrated build. The independent Management review found no further confirmed authorization/concurrency bypass in the reviewed draft-generation, revision update, archive review and server-side source re-verification paths; this is not a whole-module security certification.
