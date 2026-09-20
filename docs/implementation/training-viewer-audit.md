# Training Viewer — lifecycle audit

14 September 2026. Within the authorized full-app bug-fix goal, a focused browser harness runs the real `useTrainingEngagement` hook with synthetic promise-controlled API methods and blocked network access.

## Reproduced baseline

`web/test/training-engagement.browser.mjs` failed both targeted scenarios, checkpoint69c5ec, with0 page errors. See `evidence/training-engagement-baseline.json`.

1. A resource101 heartbeat fails after navigation starts resource202. Its unguarded catch changes the new resource's status from Recording to Sync pending.
2. An old resource's end chain waits for its heartbeat. After navigation, that continuation retries through current shared refs and sends an unsolicited heartbeat for the new session202. This can allow an obsolete completion flow to keep working on a different resource.

## Bounded correction plan

Add generation and mounted-owner checks in `web/src/pages/training/useTrainingEngagement.js` around async heartbeat/end continuations, before reading/mutating current-session refs or starting retries. Obsolete start responses may only make their existing best-effort close call, with rejection handled. Preserve heartbeat timing, active-time rules, sequence retry semantics, visibility rules and server protocol.

Verify the two regressions plus valid same-resource retry/end and delayed-start navigation using the synthetic hook fixture. No UI layout, media, API or backend-write change belongs to this first slice. Full Viewer/PDF rendering, raw acknowledgement validation, unknown resource decoding and start-request idempotency remain separately audited work; passing these lifecycle tests does not certify them.

## Task Completion Report — obsolete session continuations

- [DONE] Capture the lifecycle generation in foreground heartbeat/end work and recheck ownership after every relevant await, before changing refs, showing a failure, restarting or retrying. An unmounted foreground operation stops; the existing best-effort navigation close remains available. `web/src/pages/training/useTrainingEngagement.js`.
- [DONE] Obsolete start responses close only their returned session, with rejected best-effort close promises handled. Existing same-resource frozen sequence/delta retries and end reasons remain intact. No engagement endpoint, timer, media player, layout or business-rule change.
- [DONE] Focused browser verification passes5/5 with0 failures and0 page errors, checkpoint33efd3: stale heartbeat error, stale end continuation, stale end response, delayed start after navigation with failed cleanup, and valid same-resource retry/completion. The first two failed before the correction. `web/test/training-engagement.browser.mjs`, `web/test/fixtures/training-engagement.jsx`, `web/test/fixtures/training-engagement.html`; evidence `evidence/training-engagement-browser.json` and retained baseline.

Completion score:3/3 for this hook-only correction. No production/session/media traffic occurred. This is not full Viewer/PDF UI verification. Raw response validation and start idempotency remain open; the correction does not claim durable tracking across a browser reload or offline closure.

Verify against local fixture Vite5174 with the existing bundled Playwright runtime: `node web/test/training-engagement.browser.mjs`. Run serially with other browser suites. The harness uses the real hook and blocks every API/external request while controlling synthetic promises. Revert only this hook diff and its fixture/evidence if necessary; preserve other Training work.

Integrated frontend build722 modules/6.88s PASS, checkpointeea949. Training Library/Management/filter models and existing PDF-fit helpers23/23 pass; these model checks are not a full media-rendering or acknowledgement test.
