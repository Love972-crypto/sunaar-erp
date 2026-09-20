# Training session acknowledgement and retry integrity

The Training session protocol corrections are implemented and verified locally. The retained pre-change proofs show lost fresh active time, retransmission of already accepted time, false acknowledgement success and duplicate starts after a lost response. The corrected implementation passes 57 service, real PostgreSQL and pure/API tests, plus 21 browser scenarios. No production migration or media/provider request was performed. This report concerns the session protocol; the previous generation-ownership fix is preserved and retested.

## Scope and evidence

The assessment covers `useTrainingEngagement.js`, the session methods in `web/src/api/training.js`, their Viewer call sites, `startTrainingSession`, pulse/end processing in `training.service.js`, session controller/routes, and the existing `training.engagement_sessions` schema. The repository's rollout acceptance requires active playback/view time, a 60-second stale-session timeout, staff-only access and retained historical sessions.[^1] No new media rendering, PDF layout, Reports query or payout rule belongs to this audit.

`web/test/training-session-protocol-baseline.browser.mjs` loads the real hook with promise-controlled API calls and a deterministic monotonic clock. It blocks every API and external request. The eight correctness assertions all fail, with zero page errors, checkpoint `cc8491`; exact call traces are retained in `evidence/training-session-protocol-baseline.json`. This is a browser execution of the product hook, not an actual database or media-provider test.

The baseline script `backend/test/trainingSessionStart.baseline.mjs` was retired after the fix (cleanup U003). It was not a `*.test.js` file, so the test runner never ran it; after the fix it failed at `startTrainingSession` with 428 (no `client_start_key`), and it still rewrote its evidence file in its `finally` block, so running it by hand would have overwritten the frozen pre-fix record. Before the fix it ran real exported service functions against a SQL-boundary stub and recorded two INSERT statements and different returned IDs for an uncertain start/retry, a 403 without a write for a foreign session owner, and the existing elapsed-time planner's limit. `evidence/training-session-start-baseline.json` (final checkpoint `7e38d4`) is kept unchanged as that historical pre-fix record. Current behaviour is covered by `backend/test/trainingSession.postgres.test.js`: a start without `client_start_key` returns 428 and a malformed key 422 with no partial session (line 46), and the same key replays the committed session; the replay path is the `client_start_key` lookup and `ON CONFLICT` insert in `startTrainingSession` (`backend/src/services/training.service.js`, lines 361-390). At the time of the baseline, `backend/test/training.service.test.js` still passed all 36 tests (`989b57`), including the server's same-sequence acknowledgement and elapsed-time cap; those tests do not cover the browser race traces.

No product source, database, provider, customer or employee record was changed for these baseline proofs. The isolated fixture clock is used only to create known active intervals; the production heartbeat timers remain unchanged.

## Confirmed findings

| Priority | Finding | Reproduction and impact |
|---|---|---|
| P1 | A duplicate acknowledgement consumes new time | Two flushes in the same JavaScript turn issue two requests for sequence 2, each containing ten seconds. After the first response, three new active seconds are collected. The second response acknowledges the same ten seconds again; the hook subtracts them from the new buffer. Its final end payload is zero instead of three. |
| P1 | A closed-session acknowledgement is not applied to the buffer | Session 101 acknowledges ten seconds and reports itself closed. The hook releases it before consuming the receipt, starts session 202 and sends those same ten seconds again. The client therefore retransmits already accepted time across session IDs. |
| P2 | HTTP or envelope success is treated as recording confirmation | A start ID containing `invalid-session` enters `tracking`. Empty and foreign-session heartbeat responses also enter `tracking`. A keepalive HTTP success with an empty JSON body enters `ended`. The hook neither binds those receipts to the requested session nor validates required state fields. |
| P2 | An uncertain start is retried as a different session | The start endpoint ignores request identity and always INSERTs. The boundary proof returns 101, then 102 for the same resource and actor after the first result is considered lost. Reports count both sessions, and the unobserved first session later times out. |
| P2 | Same-turn end calls are not coalesced | Both callers test `finishPromiseRef` before awaiting `ensureSession`; each then creates an end request. The proof records two identical end calls. The server's row lock and closed-session handling prevent an automatic conclusion of double-counted time, but the duplicate client operation is real. |

### Receipt loss and duplicate requests

`flushHeartbeat` checks `heartbeatPromiseRef` at lines 248–250, then awaits `ensureSession` before assigning the promise at line 307. A second caller can pass the first check during that await. Both use the same frozen sequence/payload, which is good for server retry idempotency but does not reserve a single client operation. Each success handler independently subtracts `acceptedSeconds` and advances the sequence. `endSession` has the corresponding reservation gap between lines 330 and 425.[^2]

The loss proof is stronger than merely counting duplicate requests. It first records ten seconds normally. It then freezes another ten-second payload twice, advances the monotonic clock by three seconds, resolves one response, pauses activity to collect the fresh three seconds, and resolves the other response. The hook sends a final zero-second end payload. The server may have correctly counted the repeated sequence only once; the client has nevertheless discarded three seconds that were never submitted.

### Closed receipts and the server elapsed-time cap

The closed-response branch at lines 276–280 precedes receipt subtraction at lines 282–285. `releaseClosedSession` retains the pending milliseconds so legitimate unaccepted work can continue, but the branch does not first remove accepted work. The restarted session therefore receives the old accepted payload.[^2]

This proof establishes retransmission, not unconditional immediate overcount. The backend limits each new sequence by that session's elapsed allowance, so a replacement pulse arriving immediately may accept zero. The cap is per session, however; it cannot know that a payload was previously credited to a different session. The existing planner accepts all ten retransmitted seconds once the replacement session has fifteen elapsed seconds and no credited time. A delayed replacement request can therefore fit the cap even when there was no fresh active interval. A paired PostgreSQL/browser regression should prove the final cross-session total as well as the observed outgoing payload before claiming complete accounting repair.[^3]

The server intentionally returns the cumulative accepted amount for a repeated current sequence. It also allows a same-sequence end to include the unaccepted remainder of an in-flight heartbeat: for example, a fifteen-second heartbeat followed by an eighteen-second page-hide end adds only three more seconds and acknowledges eighteen. The fix must preserve this behavior. A blanket rule that `acceptedSeconds` can never exceed the earlier heartbeat's fifteen-second payload would reject this legitimate terminal receipt. Client receipt application must track the amount already consumed for each session/sequence and apply only the additional confirmed amount.

### Acknowledgement validation

The hook's `readSessionId` accepts any truthy ID. `pulseAcceptedSeconds` converts values and falls back to the submitted delta if the response omits it; `pulseIsClosed` accepts a truthy end field or status. Neither validates a matching session ID. The API's general `objectEnvelope` is permissive and the keepalive method returns a raw Fetch response. The keepalive caller checks `response.ok` and never parses the application acknowledgement.[^2]

An HTTP success status and a successfully parsed application receipt are separate checks: Fetch exposes the status and requires an explicit body read.[^4] The observed defects do not require a hostile server; a stale backend bundle, malformed response or accidental response-shape regression can falsely move the UI from pending to Recording/Ended. Failed validation should retain the frozen operation and report an unconfirmed result, never invent accepted seconds.

### Start retries and history

`startTrainingSession` reads a published resource, loads branch snapshots and performs an unconditional INSERT at lines 354–386. The existing session table has a generated primary key and reporting indexes, but no logical start-operation key. The client sends an empty body and clears its start promise after failure, so its next retry is indistinguishable from a deliberate new visit.[^3]

The boundary proof is not presented as a database concurrency test. It does establish that the real service takes the unconditional INSERT path twice and returns different IDs. Source inspection confirms there is no unique operation key or retry lookup to suppress the second insert. Existing historical sessions must remain unchanged; consolidating old zero-time or nearby sessions would guess intent and could merge legitimate separate visits.

## Controls that currently work

The Training router runs `requireAuth` and internal-staff role checks before session endpoints. The shared authentication middleware validates current account state. Pulse/end processing takes a PostgreSQL row lock, then compares both account type and account ID before updates. The boundary proof confirms a foreign owner gets 403, rollback and no write. No foreign-user session-write bypass was found in these reviewed paths.[^3]

The existing server sequence logic prevents a repeated current sequence from automatically adding its whole delta twice; the same-sequence end adds only the remainder. It caps a reported pulse at twenty seconds and limits total accepted active time by elapsed session time. Sixty-second-stale sessions close at their last heartbeat. Those controls and the previous hook generation guards should be retained. Engagement remains client-reported activity bounded by server time; it is not proof of attention or training completion.

## Approved implementation phases (original plan)

### T1 — Receipt and operation ownership

Modify only `web/src/pages/training/useTrainingEngagement.js`, a small new pure session-protocol helper, the four session methods in `web/src/api/training.js`, and the session acknowledgement serializer/queries in `backend/src/services/training.service.js`. Add controller forwarding only where an explicit protocol field requires it. Coordinate the narrow API/service regions with the Reports owner; do not change Reports methods, queries or response decoding.

Coalesce heartbeat and foreground-end operations across the first await. The final bounded implementation rechecks the existing promise after the shared start resolves and before payload creation/request dispatch. Keep generation/session ownership checks on every continuation. Retain the exact frozen sequence and payload for an uncertain retry. Apply cumulative receipts at most once per session/sequence, including closed responses and the keepalive/foreground overlap. Subtract a valid terminal receipt before releasing the old session so only unaccepted time can carry forward.

Decode required session IDs, resource IDs, acknowledged sequence, non-negative bounded accepted time, cumulative active time, status and terminal timestamp/reason consistently. Additive backend acknowledgement fields should identify the requested resource and sequence rather than leaving the client to infer them. Validate keepalive JSON as well as HTTP status. Reject missing, mismatched or malformed acknowledgement without clearing the pending buffer. Preserve the current fifteen-second interval, twenty-second pulse cap, sixty-second staleness threshold, focus/visibility eligibility and source-time cap.

Convert the baseline cases into positive regressions; retain the original failing evidence. Also test partial acceptance, a same-sequence fifteen-to-eighteen-second end, late responses after navigation, repeated valid acknowledgements, closed receipts from a different end reason, malformed/foreign terminal responses and retry after temporary disconnection. Run the parent's existing five generation scenarios unchanged in intent.

### T2 — Idempotent start on the existing table

Add a nullable `client_start_key` to existing `training.engagement_sessions` with an actor/key unique partial index. Existing rows remain null and are never backfilled or merged. The current UI creates one stable key for an intended session and reuses it after an uncertain start response. A confirmed close or deliberately new session receives a new key. Reusing a key for another resource must fail with a conflict rather than return a different resource's session.

Use one client and transaction for the resource validation, existing-operation lookup, branch snapshot and insert. A published-resource lock should make its state at new-session creation coherent with concurrent archive/edit. Database uniqueness must enforce simultaneous retries; a prior result is read back after a conflict, not generated again. PostgreSQL unique-index conflict handling is the appropriate database primitive; JavaScript promise reuse alone cannot cover network retries or separate server processes.[^5]

Recommended rollout is a versioned required start key with a refresh-required 428 response for an old missing-key client. A transitional optional-key path would preserve the known duplicate-start hole for old clients; that tradeoff requires an explicit rollout decision. Existing historical sessions and tables remain in place. Replaying a previously committed own start after a later resource archive should reconcile that prior operation, not create another session or grant media access; this exact behavior needs approval and tests. A lifecycle-memory key does not promise durable recovery across a full browser reload or a closed tab, which may represent a new visit.

Files: existing `backend/db/training-schema.sql`, one schema-qualified migration and migration registry if required by the current migration mechanism; session-start service/controller; the four session API methods; hook/protocol helper; owned tests. No new table, schema, dependency or business formula is proposed.

### T3 — Real transaction and paired verification

Provision the explicitly owned empty loopback database `sunaar_training_session_test_20260914` only after approval. Reuse the actual current Training table definitions without public Drive seeds or external calls; guard against unowned tables and clean synthetic rows. Prove concurrent same-key starts return one stored session, different-key visits stay separate, cross-resource key reuse fails, a committed-but-lost response replays, and failed resource validation leaves no partial session.

Exercise real same-sequence pulse/end races, account-type/ID ownership, stale timeout, accepted-time receipts, cross-session replay prevention and elapsed caps. Keep the UI fixture's deterministic eligible time separate from PostgreSQL clock control. Rerun the existing service compatibility suite and the parent's generation regressions; coordinate the browser/build queue and report actual counts and remaining limits. Native Viewer/PDF visual verification remains a separate owner task.

## Task Completion Report — T1–T3

All three approved phases are complete locally. The original baseline failures above are historical evidence; their source line numbers refer to that baseline. New verification does not rerun the old failing harness against changed signatures or overwrite its evidence.

### Implemented behavior and files

- `web/src/pages/training/trainingSessionProtocol.js` decodes a required application receipt. Identity, resource, requested sequence, integer ranges, explicit UTC timestamps and terminal state must agree. Start acknowledgements accept zero new seconds. Accepted seconds cannot exceed the session total or the maximum delta actually submitted by this lifecycle for this session/sequence. A same-sequence terminal receipt of eighteen is valid after a heartbeat of fifteen and an in-flight close of eighteen; a receipt of twenty for a lone zero-second request is rejected. An open receipt cannot claim an unrecorded newer sequence. A terminal timeout may legitimately echo requested sequence 2 with stored sequence 1 and accepted zero; actual PostgreSQL verification preserves that exception.
- `web/src/pages/training/useTrainingEngagement.js` rechecks/coalesces operations after a shared start, retains uncertain payloads, consumes only the incremental cumulative receipt, and applies closed receipts before carrying any remainder into a replacement session. A stable UUID survives uncertain start responses within the lifecycle. Session/generation resets clear receipt/submission ownership. Existing generation guards, focus/visibility eligibility, fifteen-second interval, twenty-second cap and sixty-second staleness behavior remain in place.
- Session methods only in `web/src/api/training.js` send `client_start_key`; keepalive checks HTTP success and reads JSON into the normal `{data}` envelope before hook validation. Reports/resource/media methods are outside this slice.
- Session sections only in `backend/src/services/training.service.js` require the start UUID, replay an existing actor/key operation, reject cross-resource key reuse and use one transaction for resource state, branch snapshot and insert. The resource row is locked for share before a new session is created. Unique-index conflict handling resolves simultaneous retries to one stored session. A replay after resource archival reconciles an earlier own operation without granting media access. Existing pulse row locks, owner checks, elapsed allowance, terminal cumulative receipts and stale timeout are preserved. Additive receipt fields are resource ID, start key, start timestamp, requested acknowledgement sequence and stored last sequence. The existing optional-client branch snapshot helper now uses the same start transaction. The touched controller forwards the start request body.
- `backend/db/training-schema.sql`, `backend/db/migrations/2026_09_14_training_session_start.sql` and the ordered entry in `backend/db/migrate.js` add nullable UUID `client_start_key` and an actor/key unique partial index to existing `training.engagement_sessions`. They create no new business table. Old null-key history is neither backfilled nor merged.

### Verification and practical limits

| Verification | Result and evidence |
|---|---|
| Real PostgreSQL 18.6, explicitly owned loopback `sunaar_training_session_test_20260914` | 10/10 pass, no skips, checkpoint `215835`; `backend/test/trainingSession.postgres.test.js`. Empty-business/marker guard, no project environment and cleanup of synthetic rows. Concurrent five-way same-key creation, ignored committed response/retry, account/key/resource separation, missing/invalid keys, archived-resource denial/replay, observed archive-lock waiter, same-sequence heartbeat/end races, owner denial, elapsed cap, sixty-second timeout, idempotent migration preserving null history, and explicit terminal-start replay. |
| Final cross-session accounting | Real old session accepts ten seconds and closes. Its wire-serialized closed receipt drains the ten-second client buffer. A replacement session is given fifteen elapsed seconds, but receives/accepts zero; the sum across both rows remains ten. This combines the actual service/DB with the same pure receipt helper used by the real hook; the separate browser case proves the real hook sends that zero replacement payload. |
| Existing Training service compatibility plus pure receipt checks | 45/45 pass, checkpoint `2d9fa9`: existing service suite36 and pure receipt suite9. Provider-facing service tests use stubs; they are not live Drive checks. |
| Session API transport/body checks | 2/2 pass, checkpoint `314b7f`: logical start UUID/body preservation, existing authorization/keepalive transport, HTTP-error and invalid-JSON rejection. `web/test/training-session-api.test.mjs` uses the actual API module with isolated transport imports. |
| Real hook protocol browser | 16/16 pass, zero page errors, checkpoint `af2d07`; `web/test/training-session-protocol.browser.mjs`, `evidence/training-session-protocol-browser.json`. Includes malformed/foreign/missing acknowledgements, frozen retries, same-turn start/flush/end, accepted-close carry, fresh-three-second retention, partial acceptance, both heartbeat15/close18 response orders and old open-end sequence advancement. All API/nonlocal requests blocked. |
| Existing generation browser | 5/5 pass, zero page errors, checkpoint `9afdd9`; `web/test/training-engagement.browser.mjs`, `evidence/training-engagement-browser.json`. The fixture now supplies valid additive receipts; the five lifecycle scenarios and their meaning are unchanged. |

The isolated database is not production and does not reconcile real employee engagement totals. Browser fixtures control monotonic time and synthetic API promises; actual PostgreSQL tests control only owned fixture timestamps. Media playback, PDF geometry and full Viewer layout are being verified in their separate UI slice. Existing public-source access policy is unchanged. The start key is retained in lifecycle memory, not durable storage: full reload/tab closure may begin a new intended visit. Unload transport is still best effort, and the existing capped terminal/offline accounting policy is not a durable activity queue or proof of attention.

### Coordinated rollout and rollback

1. Review and apply the existing-table migration before enabling the new backend session code. It is additive and leaves all historical session rows intact. No production application occurred in this task.
2. Release the backend and frontend session protocol together and require already open Training clients to refresh. The new backend deliberately responds 428 `TRAINING_START_KEY_REQUIRED` to a missing start key; it does not retain an optional-key path that would preserve the duplicate-start defect. Malformed UUID is 422; reuse by the same actor for another resource is 409.
3. An old frontend against the new backend cannot start safely; a new frontend against an old backend cannot confirm the required receipt shape and must remain unconfirmed. Deployment coordination is required for both directions. Existing historical null-key rows remain readable by Reports and are not guessed into new operations.
4. If reverting, revert the narrow frontend/backend session protocol together. The nullable column/index may remain; do not delete historical session data to roll back. Resource management, Reports and native Viewer/PDF changes belong to other slices and must be preserved.

Verify locally with the three pure/compatibility test files plus the guarded PostgreSQL file, then run the protocol and existing generation browser harnesses serially against the fixture preview. `evidence/training-session-verification.json` records the exact checkpoint and scope. An integrated app build is a separate coordinated root checkpoint, not implied by these test passes.

## Separate boundary for future review

The video-ticket route uses a four-hour signed bearer ticket before `requireAuth`. `streamVideo` verifies the ticket and current published resource but does not reload the ticket owner's current account state. A later account disable or role change therefore does not revoke that already issued ticket until expiration or another existing denial condition. This is source-confirmed behavior, separate from the correctly authenticated session-write routes. Its intended revocation policy should be resolved in the media-access slice; no permission behavior was changed here. The underlying Drive source is already publicly link-shared by the documented content policy, so this concerns continued ERP-route access rather than a claim that private Drive permissions were bypassed.[^1][^6]

## Sources

1. Private repository, `docs/TRAINING_RESOURCES_ROLLOUT.md`, acceptance checks and rollback/media-ticket sections; `AGENTS.md`; assessed 14 September 2026. Defines local tracking, retention and media-source expectations.
2. Private repository, `web/src/pages/training/useTrainingEngagement.js`, especially receipt helpers, keepalive, heartbeat and end continuations; `web/src/api/training.js` session methods; real-hook baseline fixtures and evidence listed above. Assessed 14 September 2026.
3. Private repository, `backend/src/services/training.service.js` session functions; `backend/db/training-schema.sql`; Training routes/controller; current auth middleware and `training.service.test.js`. Assessed 14 September 2026.
4. MDN, [Using the Fetch API](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch), status checking and response-body handling, accessed 14 September 2026.
5. PostgreSQL Global Development Group, [PostgreSQL 18 INSERT](https://www.postgresql.org/docs/current/sql-insert.html) and [Explicit Locking](https://www.postgresql.org/docs/current/explicit-locking.html), unique conflict handling and row locks, accessed 14 September 2026. These explain proposed concurrency mechanisms; they are not substitutes for actual transaction tests.
6. Private repository, `backend/src/controllers/training.controller.js` media ticket and stream handlers; `backend/src/services/trainingMedia.service.js`; assessed 14 September 2026.

[^1]: Source 1.
[^2]: Source 2.
[^3]: Source 3.
[^4]: Source 4.
[^5]: Source 5.
[^6]: Source 6.
