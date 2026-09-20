# Continue here — Sunaar ERP implementation (state at 20-Sep-2026, 07:40 IST)

Read this file first. It is the handover from the previous AI session (Claude Code, session id `8c7f613d-9010-4f05-9126-dd4e9ddde6ee`) to whoever continues the work. The owner's four root briefs (`UNIFIED MASTER IMPLEMENTATION PROMPT.md`, `Customer 360.md`, `Stock + Norms.md`, `ERP Redesign.md`) are the task; this file says how far it got, where everything lives, and what is left.

## 1. Hard rules (the owner set these; breaking one is a task failure)

- **Never `git commit`.** Also never stash, reset, checkout, clean, restore or revert. The tree holds hundreds of uncommitted changes, including the owner's own edits. Preserve all of them.
- **Never load `backend/.env`.** It points at the REMOTE PRODUCTION database. No `npm start`, `npm run dev`, `node server.js`, `node db/migrate.js`, `node db/seed.js`, no `backend/scripts/*` that connects to a DB, no `--env-file=.env`.
- **Tests run only against the disposable loopback PostgreSQL** at `127.0.0.1:55432` (user `sunaar_test`, password in `%USERPROFILE%\.cache\sunaar-erp-test-postgres\local-test-password.txt` — never print it). Always set `DOTENV_CONFIG_PATH=NUL`, `DB_HOST=127.0.0.1`, `DB_PORT=55432`, `DB_USER=sunaar_test`, `DB_NAME=sunaar_guard_nonexistent` (or the suite's own fresh database), `DB_SSL=false`, `JWT_SECRET=local-test-only-secret`. `backend/test/run-tests.mjs` (`npm test` in `backend/`) enforces this. Create fresh empty databases per suite and drop them; the 18 pre-existing `sunaar_*_test_2026091*` databases must stay.
- **No production deployment or migration** without the owner's separate authorization. Nothing has been deployed.
- **No new npm packages**, except `axe-core` as a web devDependency, which the owner approved on 19-Sep (item U105).
- Do not kill processes you did not start (ports 3000/8080 belong to other projects; PostgreSQL on 55432 must stay up). Free RAM is about 2 GB: run at most one browser at a time.
- `window.confirm` is forbidden (use FormDrawer's isDirty guard or ConfirmDialog). Never rename role strings — they feed incentive payout math. No new tables beyond the approved list in `docs/implementation/MASTER_TRACKER.md`.
- Talk to the owner in **Hinglish** (Roman script). When a decision is needed, ask with a recommendation; they have taken the recommended option almost every time.

## 2. What is done

- **All 83 work packages of the gap plan (waves 0–11) are implemented and verified** by per-wave regression checks. Plan: `docs/implementation/GAP_PLAN_2026-09-14.md`. Log: `docs/implementation/IMPLEMENTATION_LOG_2026-09-14.md` (waves 0–6 are written up; waves 7–11 are written by the log agent in the workflow's last phase, which had not run yet).
- **Cleanup of every unowned follow-up:** 277 items were triaged, then built in 5 file-disjoint rounds. ~192 items.
- **Design QA against the owner-approved canvas:** 8 audits (Main Dashboard desktop + mobile, Customer 360, Calling desktop + mobile, Norm order, Order exceptions, plus an app-wide colour/token audit) found 132 deviations; they were built in 4 rounds. Canvas: https://claude.ai/code/artifact/2cef3ac7-72e9-4bda-a9f9-d7ec79065fa0 (local copy in the scratchpad, see §4).
- Item outcomes so far: **307 done, 11 already correct, 12 blocked, 1 partial** (details in §6).
- **Owner decisions are recorded in `docs/implementation/OWNER_DECISIONS_2026-09-14.md`**, **batches 1–14**. Batches 8 and 9 (19-Sep) came from the cleanup triage and the design QA; batches 10, 11 and 12 (20-Sep) settled the 23 blocked items, added the new-vs-existing customer capability, and fixed how customer identity works; **batch 13** (20-Sep) answered the stock-take questions and recorded the OQ-17 photo assessment the owner deferred; **batch 14** (20-Sep) answered three of the 15 verified gaps and named what must **not** be "fixed" later. Design answers are also in the scratchpad file `design-qa/owner-answers.md`, which the design build agents read.
- **The handover is written:** `docs/implementation/HANDOVER_2026-09.md` (20-Sep), with the **19-step deploy order checklist** and all 36 files of `backend/db/migrate.js` in order. Its sections 7 and 9 need refreshing once the final check runs.
- **Waiting on the owner** (details in the handover, section 9): the `SALES_HISTORY_START` date, the real opening date of any showroom whose stock predates it, the thank-you go-live date, whether vendor reminder emails start on day one, the Kitty field meanings — and still the one sample reception register page (§6). **Waiting on the server person, in writing:** OQ-17 (does production nginx serve `/uploads` from disk?) and the rest of that list.

## 3. What is left

> **State at 20-Sep-2026, late evening IST.** The sweep is **finished**. The 297-item sweep closed in session 2 (12 of its last 18 refs were routed by their own instruction text into the red-fixture repair phase, 2 were optional, 4 were real work done with proof); session 3 ran the red-fixture repair; four adversarial reviews (tests, correctness, scope-auth, ui-design) returned no critical or high problem and no false claim, and one fix round closed what they raised. A verified gap hunt then found **15 real gaps**, and **those fixes are running right now**. Nothing has been committed, nothing reverted, nothing deployed.
>
> **Two items remain open from the sweep, both optional by their own instruction text and both waiting on the design owner:** `DESIGN-R3-G1-FU7` and `DESIGN-R3-G3-FU4`. Neither is a defect — FU7's actual defect is already fixed by the static toolbar, and FU4 was never asked for by the audit. **Ask the owner before closing either.**

**Running now:** run `wf_bc675a9c-d82` — the 15 gap fixes, in five file-disjoint groups (`GAPG1-payroll`, `GAPG2-stock`, `GAPG3-crm`, `GAPG4-shell`, `GAPG5-phone`), Build → Review → Fix. Progress notes are written continuously to `<this scratchpad>/gap-progress-GAPG*.md`. **Nothing in that batch is proven.** Where the repair is already visible in the tree (the scoring-unavailable guard in both payout engines and its refusal in both finalizers; the three missing migrations now registered in `backend/db/migrate.js`), report only that the code is there and the proof is not. One known breakage the crm group could not fix: `backend/test/crmRemainingPagination.test.js` tests 4 and 5 assert a `LIMIT 10` the GAP-04 fix removed.

In order:

1. **Finish and prove the 15 gap fixes** (`<this scratchpad>/state/gaps-ranked.json` for the ranking, `state/gap-work.json` for the buildable items). Do not mark any of them done until a test run confirms it. Three of them the owner answered in batch 14: GAP-04, GAP-13 and GAP-15.
2. **Cleanup check:** a targeted regression check over everything the cleanup, design and gap work changed (full offline backend suite, all web unit tests, `npx vite build`, the PostgreSQL suites and browser fixtures that touch changed files), then up to 2 repair rounds.
3. **The one full final check:** the whole backend suite, **every one of the 45** `backend/test/*.postgres.test.js` suites on fresh databases, all web unit tests, `npx vite build`, and **all 108** `web/test/*.browser.mjs` fixtures (109 files, one is `*baseline*`), then up to 2 repair rounds. **This phase must also carry the 12 sweep refs routed into it** — see `<this scratchpad>/RESUME.md`, section "IMPORTANT routing". **Four dashboard fixtures were repaired on 20-Sep but the repair was never independently re-run** (see §6); this check is what settles them. Expect roughly 5–9 hours: memory allows only one browser at a time, so the fixtures run one by one.
4. **Final screenshots** of the 7 canvas screens into `<previous scratchpad>/design-qa/final/` — that folder does not exist yet.
5. **Log and tracker:** append "Waves 7-11, cleanup, design QA, the gap fixes and the final check" to `IMPLEMENTATION_LOG_2026-09-14.md` (waves 7–11 were never written); update every row of `MASTER_TRACKER.md` (last written 19-Sep 22:14, so its test counts are Wave-6-era) and `SCREEN_COVERAGE.md` (stale header, and it is missing `/stock/norm-coverage/:main`, `/crm/reception-visits` and `/vendors/capacity-review`). **Fix `web/scripts/inventory-routes.mjs` before regenerating** — it rewrites that file wholesale and deletes the hand-written `/vendors/order-exceptions` row. Keep Implemented / Tested locally / Verified distinct, and never claim production verification.
6. **Handover — WRITTEN.** `docs/implementation/HANDOVER_2026-09.md` exists as of 20-Sep and meets brief §25, including the **19-step DEPLOY ORDER checklist** with all 36 files of `backend/db/migrate.js` in order. **Refresh two parts of it once the work above finishes:** section 7 (commands and results) and section 9 (open blockers). Do not rewrite the rest.
7. **The owner-answer round, OB-01 … OB-30.** Not started. OB-01…OB-23 are in `<previous scratchpad>/cleanup/owner-work-2.json` (decision batches 10–12); OB-24…OB-30 are in `<this scratchpad>/state/owner-work-3.json` (batch 13). A ready workflow script for the first set is `<previous scratchpad>/sunaar-owner-round.js`. Two of the thirty are new capability, not cleanup — **OB-22** (new vs existing customer business) and **OB-23** (customer identity and mobile linking); see §6.
8. Tell the owner, in Hinglish, what to do next: the deploy checklist in the handover (starting with step 1, which is a blocker — 17 migration files are untracked in git), the answers only they can give (`SALES_HISTORY_START`, showroom opening dates, the thank-you go-live date, whether vendor reminder emails start on day one), the questions only the server person can answer in writing (OQ-17 nginx `/uploads` first), and the one thing they still owe (a sample reception register page, item U266).

**Already done, do not repeat:** `state/owner-batch-13.md` and batch 14 are appended to `OWNER_DECISIONS_2026-09-14.md` (batches 1–14 are complete in that file).

## 3b. Live state

> **READ THIS PART, NOT THE AUTO BLOCK BELOW IT.** A leftover copy of `live-state.mjs` from the **previous** session's scratchpad is still running on this machine and rewrites everything between the `LIVE-STATE` markers every few minutes, with the state of run `wf_86179c46-91b` — a run that belongs to the previous session and stopped mid-sweep on 20-Sep. It is stale by a whole phase and it cannot be edited in place: anything written inside those markers is overwritten. Nobody stopped it, because it was not this session's process to stop. The state below is hand-written and survives.

**Hand-written 2026-09-20, late evening IST, by the deploy-and-handover phase of run `wf_79e893f4-713`. Session `68e4b047-84c6-42e2-89cc-851f509d3289`. Nothing committed, nothing reverted, nothing deployed.**

**Phases**
- **Sweep**: FINISHED (sessions 1–3, four adversarial reviews, one fix round). Two optional items left with the design owner.
- **Gap hunt**: FINISHED — 27 findings raised, 12 refuted by an adversarial verifier, **15 survived**.
- **Gap fixes**: **RUNNING** in `wf_bc675a9c-d82`, five groups. Two reviewers have already returned findings (payroll 4, stock 6) and repairs are in progress. **Nothing in that batch is proven.**
- **Deploy research and handover**: FINISHED in `wf_79e893f4-713` — `HANDOVER_2026-09.md` written, with the 19-step deploy checklist.
- **Cleanup check**: not started
- **One full final check**: not started — about 5–9 hours (45 PostgreSQL suites on fresh databases, 108 browser fixtures one at a time)
- **Screenshots (7 screens)**: not started
- **Owner round OB-01 … OB-30**: not started
- **Log / tracker / SCREEN_COVERAGE**: not started

**Measured in the tree on 20-Sep:** 144 `backend/test/*.test.js` files (45 of them `*.postgres.test.js`), 68+5 web unit files, 109 `web/test/*.browser.mjs` of which 1 is a baseline → **108 to run**. `backend/db/migrate.js` applies **36** files. **17 of the 23 files in `backend/db/migrations/` are untracked in git** — that is deploy-checklist step 1, and it is a blocker.

**Last full local run (20-Sep):** backend suite 1193 pass / 0 fail / 211 skip (every skip a suite whose own `*_TEST_URL` was not supplied), 0 blocked network attempts, 0 blocked `.env` reads. Web unit 494–510 pass / 0 fail. All LOCAL, on the disposable loopback PostgreSQL with fixture data.

<!-- LIVE-STATE:START -->
_Auto-updated by `scratchpad/live-state.mjs`. Written 2026-09-20 18:34 UTC. Journal last write: 2026-09-20 04:49 UTC. If this stamp is hours old, the session that ran the workflow has stopped — read the journal yourself (§5)._

Run `wf_86179c46-91b`. Item outcomes across every build and fix agent: 433 done, 72 already_done, 33 blocked, 82 not_done (620 items).

**Phases**
- **Sweep**: 3 agent(s) finished, 1 running
- **Cleanup check**: not started
- **Final full check**: not started
- **Screenshots**: not started
- **Log and handover**: not started

**Agents running now**
- `build:CLEANUP-SWEEP:s4` (phase Sweep) — 1021 steps, last activity 761 min ago

Finished agents: 143. Failed agents: 12 (12 of these were the 19-Sep internet outage).
<!-- LIVE-STATE:END -->

## 4. Where everything is

**There are two scratchpads. Both stay on disk. A new session gets a third, so always use these absolute paths.**

### 4a. This session's scratchpad (`68e4b047-84c6-42e2-89cc-851f509d3289`)

```
C:\Users\samir\AppData\Local\Temp\claude\d--Apps-Sunaar-The-Jeweller-ERP\68e4b047-84c6-42e2-89cc-851f509d3289\scratchpad
```

| Path (inside that scratchpad) | What it holds |
|---|---|
| `RESUME.md` | **read this second, after this file** — run ids, the deferred-ref routing, the OQ-17 assessment, the 12 sweep refs routed into the final-check phase, and the gap-hunt summary |
| `state/gaps-ranked.json` | the 15 verified gaps, ranked by business harm, each with its verifier's reasoning |
| `state/gap-work.json` | the same 15 as buildable work items, GAP-01 … GAP-15 |
| `state/owner-work-3.json` | OB-24 … OB-30, from owner decision batch 13 |
| `state/owner-batch-13.md` | the owner's batch 13 and 14 answers **(already appended to `OWNER_DECISIONS_2026-09-14.md` — do not append again)** |
| `state/sweep-s1-report.json` | the sweep's session-1 report |
| `state/sweep-continue-results.json`, `sweep-continue-items.json` | the sweep continuation — the last 18 refs and what became of each |
| `state/stock-results.json`, `stock-notes.json`, `stock-slices.json` | the read-only stock-take over the 87 refs left at the previous session's stop |
| `state/remaining-94.json`, `sweep-items.json`, `sweep-input.json` | the 94 refs at that stop, and the 87 handed to the sweep |
| `state/deferred-to-owner-round.json` | the 7 refs superseded by owner batches 10–12, routed to OB-xx instead |
| `state/journal-item-notes.json`, `journal-followups-bylabel.json` | every item outcome and follow-up extracted from the previous session's journal (720 refs) |
| `gap-progress-GAPG*.md` | live progress notes from the five gap-fix groups |
| `evidence*/` | per-run evidence the gap agents wrote |
| `deploy/` | the deploy research phase's own notes (file hashes taken before and after, the environment-variable inventory) |
| `backend-test.log` | the 20-Sep full backend run |

### 4b. The previous session's scratchpad (`8c7f613d-9010-4f05-9126-dd4e9ddde6ee`)

```
C:\Users\samir\AppData\Local\Temp\claude\d--Apps-Sunaar-The-Jeweller-ERP\8c7f613d-9010-4f05-9126-dd4e9ddde6ee\scratchpad
```

| Path (inside that scratchpad) | What it holds |
|---|---|
| `RESUME.md` | short resume notes, run ids |
| `sunaar-cleanup-final.js` | the cleanup + design + checks + handover workflow script (the one that is running) |
| `cleanup/workflow-args.json` | the exact `args` that script was launched with |
| `cleanup/chunks/*.md`, `cleanup/chunks.json` | the 16 triage chunks (277 unowned follow-ups) |
| `cleanup/owner-work.json` | the 15 owner-answer work items from batch 8 |
| `cleanup/owner-questions-triage.{json,md}` | the 29 owner questions and their answers |
| `design-qa/owner-answers.md` | **the owner's design answers; design agents read this file** |
| `design-qa/deviations.json`, `design-qa/owner-flagged.txt` | all 132 design deviations, with the owner-flagged ones |
| `design-qa/<screen>/canvas.png`, `app.png` | canvas vs real screenshots per screen |
| `design-canvas/` | the approved canvas (HTML), its token sheet and build script |
| `packages/*.json`, `packages/_index.json` | the 83 package specs with owner_resolution and integration_notes |
| `snapshots/<PACKAGE or GROUP>/` | pre-change copies of every file each package or group edited (use `git diff --no-index` against them) |
| `results-waves2-5.json`, `results-wave6*.json`, `results-waves7-11.json` | extracted results of the earlier waves, used by the log and handover agents |
| `unrouted-followups.md` | the original unowned follow-up list (277 bullets, the triage source) |
| `status.mjs`, `peek-fails.mjs`, `design-owner-qs.mjs`, `plan-test.mjs`, `snapdiff.mjs` | helper scripts for progress, failures, deviations, round planning and snapshot diffs |
| `checks/` | logs the check agents wrote |

Workflow journal (every agent's start, result and failure):

```
C:\Users\samir\.claude\projects\d--Apps-Sunaar-The-Jeweller-ERP\8c7f613d-9010-4f05-9126-dd4e9ddde6ee\subagents\workflows\wf_86179c46-91b\journal.jsonl
```

Useful commands (run from the scratchpad):

```bash
node status.mjs                      # progress of the latest workflow
node snapdiff.mjs "CLEANUP-R1-G"     # what changed against a group's snapshots
```

## 5. How to continue the workflow

**The workflow run ids, in the order they ran.** Each journal is at
`C:\Users\samir\.claude\projects\d--Apps-Sunaar-The-Jeweller-ERP\<session id>\subagents\workflows\<run id>\journal.jsonl`.

| Run | Session | What it was | State |
|---|---|---|---|
| `wf_86179c46-91b` | `8c7f613d-…` (previous) | the cleanup + design + checks + handover workflow (script `sunaar-cleanup-final.js`, args in `cleanup/workflow-args.json`) | stopped mid-sweep, 20-Sep 11:25 IST |
| `wf_83a05619-982` | `68e4b047-…` (this one) | `sunaar-sweep-finish` — take stock (9 read-only) → sweep → 4 adversarial reviews → fix | finished |
| `wf_a013d6c5-303` | this one | sweep continuation — the last 18 refs | finished |
| `wf_959bbb48-101` | this one | the verified gap hunt — 10 read-only lenses, every finding put to an adversarial verifier | finished, 15 gaps survived |
| `wf_bc675a9c-d82` | this one | the 15 gap fixes, five file-disjoint groups | **running** |
| `wf_79e893f4-713` | this one | deploy research (migrations, config, post-deploy), two order verifiers, then this handover | finished |

The previous session's earlier runs (`wf_13ef9f5c-b9a`, `wf_32a7ed1b-91d`, `wf_4050df5a-a45`, `wf_4817d9db-476`, `wf_7d2c28a8-348`, `wf_8200709a-48e`, `wf_8f8f53fd-bfb`, `wf_968cdfe0-a6b`, `wf_9809bbc8-48f`) are the waves and earlier phases; their journals are under the previous session's id.

- **A workflow run belongs to the session that launched it.** A new session cannot resume it. Resume (`resumeFromRunId`) also only reuses an *unchanged prefix* of agent calls, and with parallel branches most finished agents re-run anyway — see the memory note `workflow-resume-is-prefix-only`.
- So in a new session, do **not** try to resume. Instead run the remaining phases (§3) as a **new, small workflow** (or as plain agents, one phase at a time). Copy the prompt bodies from `sunaar-cleanup-final.js`: `groupPrompt`, `groupReviewPrompt`, `integrateFast`, `integrateFull`, the screenshots agent, the log agent and the handover agent are all in there, along with the SAFETY / FACTS / OWNER preambles that every agent must get.
- Before relaunching anything, read the journal to see which phases already finished, so work is not repeated.
- If a phase's agent crashes, re-run it with "take stock first" instructions: the tree already holds its partial edits, and the snapshots show the pre-change state.

## 6. Open items (what the sweep and the checks must close)

**Four browser fixtures were deliberately red** because the design work changed what they assert: `web/test/dashboard.browser.mjs`, `web/test/dashboard-design-qa.browser.mjs`, `web/test/dashboard-definitions.browser.mjs`, `web/test/showroom-target-table.browser.mjs`. **Sweep session 3 repaired all four and reports them green — but nobody has independently re-run them.** The correctness reviewer could not: the port it needed was held by a process it was not allowed to kill, so it checked only by reading the diffs. Two of the four (`dashboard-definitions`, `showroom-target-table`) had already been re-pointed in the tree at 18:20–18:34 before that session started. **Treat all four as repaired-but-unconfirmed until the one full final check settles them**, and carry the 12 sweep refs routed into that phase (`RESUME.md`, "IMPORTANT routing"). Never weaken or delete a test.

**Blocked or partial items** (the sweep agent has the full notes; each needs a file outside its group's allowed list):

- `U123` — `web/test/run-fixtures.mjs` needs playwright from `SUNAAR_QA_NODE_MODULES`.
- `U134` — BrandLoader still rendered in `VendorsList.jsx`, `VendorDashboard.jsx`, `VendorMyProducts.jsx` (U130 never landed).
- `web/test/crm.browser.mjs` — a four-line tab-selector patch, verified on a copy, not applied.
- `crmLinkOverrides` — `summary_link_basis` contradiction, exact change recorded.
- `D-Main-Dashboard-desktop-1-1` — the 6% colour-mix background left after `sales-drill.css` was deleted.
- `D-Main-Dashboard-desktop-1-6`, `-1-11` — expanded-row and pagination items, partially done; the rest is outside the group.
- `D-Main-Dashboard-mobile-39-7`, `-39-21` — second halves outside the group.
- `D-Norm-coverage-to-order-t-10` — `NormCoverageSection.jsx:364-370` "Slabs open for ordering".
- `D-tokens-20`, `D-Calling-workspace-deskto-14` — the owner chose **no change**; leave them alone.

**Items that need the owner or production** (22 out-of-scope triage items, listed in `unrouted-followups.md` and in the triage results): production migrations and deploys, read-only production queries (emp-code formats, category values, placeholder years), setting `core.branches.opened_on` for showrooms whose stock predates their opening, and the Customer MIS performance measurement. The handover document must list these with the minimum input needed.

**Still owed by the owner:** one real reception (walk-in) register page, as Excel or a photo with names and phones hidden (item U266). Until it arrives, register imports keep the column-matching step, labelled provisional.

**All 23 previously blocked items are now answered.** The owner settled them on 20-Sep (batches 10, 11 and 12 in `OWNER_DECISIONS_2026-09-14.md`), so nothing in that list is waiting on them any more. The work is item OB-01 … OB-23 in `<scratchpad>/cleanup/owner-work-2.json`, to be run by `<scratchpad>/sunaar-owner-round.js` (see §3, step 7). Two of those items are new capability, not cleanup:

- **OB-22 — new vs existing customer business.** A month's sales and Kitty split into New / Existing / History unknown, count and value, showroom-wise and RSO-wise: a Sales Dashboard card, a showroom-table column, and a new Customer MIS tab with export. Two bases behind a toggle: "New to Sunaar" (first purchase anywhere, across linked IDs) and "New to this showroom". A Kitty enrolment counts as new only when there was no earlier bill AND no earlier Kitty.
- **OB-23 — customer identity.** Identity is **showroom + customer ID** (the schema already does this: `crm.customers UNIQUE (branch_id, cust_id)`, stored `unique_customer_id`; verified 20-Sep). One person has one ID per showroom, and every bill carries an ID. New rule: the same person's IDs in different showrooms **link automatically on the mobile number alone**, but only for a real 10-digit number starting 6-9 that is not junk — all-same-digit (**9999999999**, which staff use as a placeholder, 0000000000 and the rest), straight runs (1234567890, 9876543210), blank or short numbers never link. Customer 360 must say the profile was linked by mobile and offer an admin unlink, because a shared family number can merge two people; an admin override always wins.

## 7. Facts that repeatedly bite

- Production `core.v_active_branches` has **no `is_active` filter**. Roster reads (lists, counts, dropdowns, completeness, healer queues, scopes) must add `is_active = TRUE`; historical joins may leave it off with a comment. PostgreSQL fixtures define the view WITHOUT the filter.
- KHO is a warehouse that never sells. N18 opened 15-Aug-2026. Neither is a data bug.
- The MSSQL stock SP is today-only and slow (~70 s); stock history can never be re-fetched.
- Each showroom's staff share one NAT public IP, so any per-IP limit is really per-branch.
- Design tokens live in `web/src/styles/theme.css` (Pearl & Platinum). Oswald is the only font. Gold is for actions only.
- Antique and PJWS are ONE category. FTD means "For The Day". The Kitty headline is gross new Kitty value.
- Missing data is never shown as zero. Pagination is fixed at 15 rows. Exports carry a "Report info" sheet or a `# ...` CSV preamble (added in wave 7).
- The owner hand-edited the vendor-order files on 18-Sep (`vendorOrder.service.js`, `vendorOrder.api.js`, `NormOrderDrawer.jsx`, `VendorCartDrawer.jsx`, the dispatched migration, `vendors-schema.sql` and their tests). Treat that content as their intent; never revert it.
