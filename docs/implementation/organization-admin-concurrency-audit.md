# Organization administrator survival and mutation audit

14 September 2026. Audit and isolated reproduction only; no product source edits or production account changes.

The current administrator service can leave the ERP with no active Super Admin. Four real PostgreSQL concurrency scenarios reproduce that outcome through the current dedicated and generic account routes. Two additional single-request cases bypass the own-account guard because PostgreSQL accepts non-boolean status values that the JavaScript guard does not recognize.

## Invariant and affected paths

Existing policy allows only Super Admins to manage admin accounts. An account may edit its own profile, but may not deactivate, demote or delete itself; removing the last active Super Admin is forbidden. This is already stated in `backend/src/services/user.service.js` and enforced in the existing sequential tests. The audit preserves that policy rather than defining a new administrator role.

Affected endpoints are `PUT /org/admins/:id`, `DELETE /org/admins/:id`, `PUT /org/users/admin/:id` and `DELETE /org/users/admin/:id`. Both route families already use the Super Admin route guard and call `updateAdmin`/`deleteAdmin`. `POST /org/admins` and generic admin creation are relevant when checking the complete set of writers, but creation does not reduce the survivor count. Employee mutations and versionless profile overwrite are outside this bounded concern.

The application resolves current account state in `requireAuth` before route-specific handlers. That prevents a new request after revocation; it does not serialize two requests that both passed authentication while both actors were still active. The baseline explicitly uses two actual `resolveSession` results before dispatching reciprocal changes. It does not invent a nonexistent authorized actor.

## Confirmed findings

| Priority | Finding | Local evidence and effect |
|---|---|---|
| P1 | Count and destructive write are separate unprotected operations | `findAdmin` at user.service.js321, `countOtherActiveSuperAdmins`330, `assertSuperAdminSurvives`343 and `updateAdmin`382/`deleteAdmin`402 use separate pool queries without one transaction or shared lock. Two targets each see the other as an active survivor before both writes succeed. |
| P1 | Non-boolean status bypasses own/last-active checks | The own-account guard tests `data.is_active === false`; the survival guard regards anything other than literal false as still active. The admin SQL writes `COALESCE($4,is_active)` into a BOOLEAN column. `validateUserInput` does not validate `is_active`. JSON `"false"` and numeric0 both become SQL false after bypassing the guard. |

### Actual PostgreSQL baseline

The baseline script `backend/test/orgAdminConcurrency.baseline.mjs` was retired after the fix (cleanup U003): it was not a `*.test.js` file, so the test runner never ran it, and running it by hand would have overwritten the frozen pre-fix evidence. `evidence/organization-admin-concurrency-baseline.json` is kept unchanged as the historical record of pre-fix behaviour, which the table below summarises. When it was captured, the script ran only against explicit loopback 127.0.0.1:55432 with `DOTENV_CONFIG_PATH=NUL`, created only the existing `identity.admins` definition in an empty owned database and dropped its synthetic fixture afterward. Current behaviour is covered by `backend/test/orgAdminConcurrency.postgres.test.js`, whose reciprocal deactivate/demote/delete scenarios (line 57) run through both routes on a disposable PostgreSQL database and assert that an active owner always survives.

Checkpoint `e433e9`; full evidence `evidence/organization-admin-concurrency-baseline.json`:

| Requests, issued by the two initially active owners against each other | Route responses | Actual survivor-count reads | Final active Super Admins |
|---|---:|---:|---:|
| Deactivate / deactivate | 200 / 200 | 1 / 1 | 0 |
| Demote / demote | 200 / 200 | 1 / 1 | 0 |
| Delete / delete | 200 / 200 | 1 / 1 | 0 |
| Deactivate / delete | 200 / 200 | 1 / 1 | 0 |

The fixture pauses each real count result before allowing its subsequent mutation. It does not stub the count or the write: PostgreSQL returns both counts and commits both actual writes. This creates a deterministic valid interleaving of the existing service's autocommit queries. The first request uses the dedicated route, the reciprocal request the generic Users route. Both actors had been resolved by current-account authentication. Their next protected request returns401 because the accounts are disabled/deleted or their role claims are stale.

With one remaining owner, literal boolean false is correctly rejected409 and leaves one survivor. Changing only that field to string `"false"` or number0 returns200 and leaves zero survivors, without concurrency. The same existing required name/email/role fields were supplied in all three cases.

## Minimal phased correction plan — awaiting parent review

### A. Strict admin status input

In the admin update wrapper, reject a supplied non-null `is_active` unless it is a real boolean, before any write. Preserve omitted/null as the existing unchanged-status convention. Keep the existing boolean self-change409 errors and valid full PUT contract. Add a credential-safe static validation message to `web/src/pages/org/userModel.js` only if needed for the shared error allowlist; no visual/UI layout change. Add actual own/other/last-owner tests for strings, numbers, arrays, objects and valid true/false/omitted/null.

### B. One serialized guard-and-write transaction

Modify only administrator mutation internals in `backend/src/services/user.service.js`. Prepare validation and any password hash before acquiring a mutation lock. Use one checked-out client, BEGIN at the normal READ COMMITTED level, then `LOCK TABLE identity.admins IN SHARE ROW EXCLUSIVE MODE` before reading the target, survivor set or performing a write. This is a small and explicit alternative to a new lock table or an application-only key convention. The lock is self-exclusive, conflicts with data-changing commands, and permits ordinary account/authentication reads; PostgreSQL holds it until transaction end. READ COMMITTED reads after a waiter obtains the lock see the earlier commit. [PostgreSQL explicit locking](https://www.postgresql.org/docs/current/explicit-locking.html), [transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html#XACT-READ-COMMITTED).

Read the current target and apply the existing self/survival guards inside that transaction; write through the same client and commit together. Roll back on every failure and release in finally. Extract the existing admin UPDATE into a private client-aware helper so employee validation, assignments and SQL behavior remain untouched. Keep returned account fields and status404/409/422 meanings for existing valid requests. Do not add a generic edit version or change passwords/roles/history formulas. No new table or DDL is required.

The tradeoff is brief serialization of writes to the small admin directory, including concurrent last-login/password writes that touch this table. Hashing outside the locked portion limits that interval. Plain authorization reads remain available. Direct database scripts can still intentionally violate application policy after the transaction; this fix does not claim a database-wide invariant enforced against arbitrary privileged SQL.

### C. Current mutation authority and compatibility proof

Within the same transaction/lock, optionally revalidate that the actor still exists as an active Super Admin before a queued account mutation proceeds. This matches the already required public route policy and prevents an in-flight request from continuing after a competing account change removes its authority. This behavior needs explicit parent approval because existing unit tests call the service with fabricated or ordinary-admin actors, while real protected routes never authorize those actors. Preserve authorized self profile edits and ordinary Admin employee-management routes. Stale actor denial should use the existing authentication/role error conventions.

Tests should exercise actual routes and actual current actors rather than relying on a nonexistent extra owner to reach a guard. Adapt `backend/test/adminAccounts.test.js` and `backend/test/orgAccountGuards.postgres.test.js` only where the service transaction/current-actor precondition requires it. Add a separate positive `orgAdminConcurrency.postgres.test.js` using the same guarded empty owned fixture: observe PostgreSQL waiters, then assert that reciprocal operations cannot both destroy the final owner; verify mixed dedicated/generic routes, rollback, self profile/password success, missing target, and no deadlock for opposite targets. Preserve baseline evidence as historical failure evidence. Rerun the Users compatibility suite and pure Admins/Users models; no browser matrix is required if the only frontend change is a static error allowlist entry.

## Scope and remaining limits

No product source has changed for this audit. The complete implementation plan is limited to admin status typing, the existing guard/write boundary, optional current mutation authority, focused tests and this report. The general versionless read/PUT race in Users/Admins remains separate. Employee/Staff identity collisions, arbitrary direct SQL, password policy, account recovery policy and new administrative roles are not part of this fix. Training session delivery remains independently documented and complete locally.

Primary local sources: `backend/src/services/user.service.js`; `backend/src/routes/org.routes.js`; `backend/src/controllers/org.controller.js`; `backend/src/middleware/auth.middleware.js`; `backend/src/services/account.service.js`; `backend/db/schema.sql`; `backend/test/adminAccounts.test.js`; `backend/test/orgAccountGuards.postgres.test.js`; `docs/implementation/organization-ui-audit.md`; `web/src/pages/org/adminModel.js` and `userModel.js`. External primary references above explain the proposed locking mechanism; the local PostgreSQL baseline, not those references, establishes the actual application defects.
