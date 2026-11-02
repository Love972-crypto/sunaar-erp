# Staff incentive gates — 2 November 2026

## Requested behavior

Set Staff Incentive now has the same editable **Gates (slab shifts)** section as
Set RSO Incentive. Showroom Manager, Floor Manager and Other Staff each have their
own monthly rules. The owner adds and changes those rules; the eight RSO rules in
the reference screenshot are not automatically copied to staff.

Use **Set Staff Incentive → month → staff class → Edit → Add gate → Save**.
Each gate selects a payout head, showroom measure, threshold, Up/Down direction
and number of slabs. Remove gate deletes that rule from the draft; Save persists
the complete class-specific list, including a deliberately empty list.

## Calculation

The affected heads are Sale, Diamond, Antique / PJWS and Kitty. The base slabs
and their payout bases remain the existing staff calculation.

| Gate measure | Achievement used |
| --- | --- |
| Store total sale | Showroom sale divided by its sale target |
| Store category sale | Diamond or Antique / PJWS sale divided by that category's showroom target; Selected head infers Sale, Diamond or Antique |
| Kitty vs store kitty target | Showroom gross Kitty value divided by its Kitty target |
| Collection target | Showroom collection divided by its collection target |

There are no Gold Plain or Others category targets in the staff target setup,
so those categories are not offered for staff category gates. RSO choices remain
as before. A Kitty payout head may use a Diamond or Antique category gate.

- Down applies strictly **below** the threshold; Up applies **at or above** it.
- Several matching rules use the largest Down and largest Up shift, then combine
  them, just as RSO gates do. Same-direction shifts do not add together.
- A gate only shifts an already reached slab, bounded by the first and last slab.
- Missing/zero targets and absent gate measurements do not trigger a gate.
- A failed required source read refuses the calculation instead of inventing an
  achievement. Collection is read only when a configured gate needs it.
- Kitty still selects its base slab from gross achievement and pays percentage
  rates on the existing net value. Gates do not change those bases.
- The payout and its what-if calculation share the staff gate arithmetic.

## Compatibility and storage

Untouched staff plans keep their historical two conditions: showroom sale below
80% drops Diamond and Antique by one slab. Those conditions are now visible and
editable. Explicitly removing all gates keeps them removed after reload and when
the plan is carried forward. Older clients that omit the new gates field preserve
the applicable rules and the old slab-only fallback behavior.

Rules use the existing `targets.incentive_gates` table and its existing
`staff_class` column. RSO reads, saves and audit snapshots now scope that table to
`staff_class = 'rso'`. A staff save replaces only the selected class's rows.

One additive column on the existing `targets.schemes` table,
`staff_incentive_gates_configured TEXT[]`, distinguishes untouched legacy rules
from an intentionally saved empty list. No new business table or schema is added.
The addition is present in the base schema, narrow migration, normal migration
list and existing guarded incentive schema preparation.

Gate changes participate in optimistic versions, audited before/after state and
transactional saves. A coherent read-only reporting snapshot supplies config
rows and their version. Invalid replacement rules are rejected before any delete.
Existing finalized payout snapshots remain unchanged; the existing Undo finalize
workflow is required to return a finalized month to live calculations.

## Files

- `backend/src/services/targets.service.js`: scoped persistence, version/audit,
  legacy fallback, coherent config reads and payout inputs.
- `backend/src/services/incentiveGates.js`: gate measures, shifts and staff head pay.
- `backend/src/services/incentiveWhatIf.js`: uses the same saved staff rules.
- `backend/db/targets-schema.sql`, `backend/db/migrate.js`,
  `backend/db/migrations/2026_11_02_staff_incentive_gates.sql`: additive marker.
- `web/src/pages/targets/IncentiveGateSection.jsx`, `incentiveGateModel.js`:
  shared RSO/staff editor and options.
- `web/src/pages/targets/SetStaffIncentive.jsx`, `SetRsoIncentive.jsx`,
  `targetEditorModel.js`: editor integration, draft/review/save/error handling.
- `web/src/anvatrix/Fields.jsx`: optional explicit SelectField id for error focus.
- `web/src/anvatrix/set-targets-bridge.css`: token-based mobile gate touch targets.

The current Anvatrix components and Roboto Condensed are reused. The conflicting
older Oswald/glass guidance was flagged during the task; no visual redesign or
package installation was performed. The pre-existing `.mcp.json` edit is excluded.

## Verification and release status

**Implementation complete and locally verified.** The [verification summary](evidence/staff-incentive-gates-verification-20261102.json)
records 243 distinct backend checks, 104 frontend model checks and three complete
browser suites, all passing with no skips. The backend total counts the shared
eight-test helper suite once. A normal production build (fixture mode off), Node
syntax checks and scoped `git diff --check` passed.

The dedicated browser suite passed 16 checks, including all three staff classes,
read/edit at 360 → 905 → 1240 in light/dark/AI themes, mobile last-gate reachability,
44px controls, field error focus, loading/error states and permissions. It reported
zero accessibility violations, page errors, external requests or unexpected
writes. Existing RSO incentive and target-editor browser regressions also passed.

The PostgreSQL tests cover coherent reads while another connection saves, exact
class/RSO isolation, atomic rejection of malformed replacement lists, audit/version
conflicts, legacy and empty-list fallback, gate math, source failures, what-if
agreement and preserved finalized snapshots. Owned test databases were dropped;
the isolated PostgreSQL, Vite and browser processes were stopped.

All backend fixtures use an owned loopback PostgreSQL instance and the repository
network/dotenv guards. Browser fixtures intercept API reads and writes and use a
dead backend proxy. No production business data or incentive configuration was
changed during implementation.

Implementation verification preceded Git publication. The owner-authorized Git
release uses `codex/staff-incentive-gates-20261102` into `main`, excluding the
pre-existing `.mcp.json` change. Hostinger rollout is a separate manual step.
Deploy backend support and the additive marker before serving the new frontend. The existing guarded
incentive bootstrap also applies the same idempotent marker addition. Do not run
the complete production migration history just to apply this single addition.
After custom staff gates have been saved, do not roll back to the pre-feature
backend: it ignores staff gates and its RSO save deletes all gate classes. Keep
the class-scoped backend when reverting a frontend release.

## Task Completion Report

- DONE — Shared RSO/staff gate editor and configurable heads/metrics/directions:
  `IncentiveGateSection.jsx`, `incentiveGateModel.js`, both editor pages.
- DONE — Draft dirty/stale guards, validation and field-focused failures:
  `targetEditorModel.js`, `Fields.jsx`.
- DONE — Per-class save/load, explicit empty rules, legacy fallback and audit:
  `targets.service.js`, existing-scheme additive migration.
- DONE — Actual payout and what-if use the same rules: `incentiveGates.js`,
  `incentiveWhatIf.js`.
- DONE — Backend and frontend regression checks: tests and evidence above.
- DONE — Required responsive/theme/accessibility checks and production build.
- DONE — No package installation or new business tables; existing `.mcp.json`
  changes remain untouched.
- DONE — Usage, rollout and verification documented here.

Completion: **8/8 implementation items**. The owner-authorized Git release follows
verification; production deployment remains pending. The live ERP was not changed
during this implementation and verification phase.

### Reproduce verification

1. Run `node --test web/test/target-editor-model.test.mjs web/test/rso-incentive-model.test.mjs`.
2. Run `node web/test/run-fixtures.mjs staff-incentive-gates target-editors rso-incentive`
   with `SUNAAR_QA_NODE_MODULES` pointing to the existing Playwright installation.
   The runner starts its own guarded local Vite fixture server.
3. For backend tests, use `node backend/test/run-tests.mjs --help` and the disposable
   loopback URL requirements at the top of each PostgreSQL test. Never point these
   tests at `backend/.env` or an existing business database.
4. Run `npm run build` from `web/`.
