# Continue here — Sunaar ERP implementation (state at **21-Sep-2026, evening IST**; the git position and the deploy route re-measured **22-Sep-2026**)

**✅ THE FULL LOCAL CHECK IS FINISHED AND GREEN. There is no first-action test debt.** All **80 of 80** database suites (1144 tests, 0 fail) and all **115 of 115** browser fixtures (0 fail, 0 skipped) ran and passed on 21-Sep-2026, along with the full backend offline suite, the web unit tests and `npx vite build`. Details in §3.

**⚠ BUT: green tests do not make deployment safe, and neither does being on GitHub.** `origin/main` still holds only **19 of the 38** migration files and a **16-file `migrate.js` of its own**, and `migrate.js` still **skips a missing file in complete silence with exit code 0**. **Take the code from the branch `backup/2026-09-21-erp-rebuild` (now on GitHub at `88a8cc3`), or copy the working tree. Never `git pull` on `main`.** Read `docs/implementation/HANDOVER_2026-09.md` §6.5 before any deploy conversation.

**⚠ Do NOT restart the wedged cluster on `127.0.0.1:55432`.** It is still wedged, deliberately: the **18 pre-existing `sunaar_*_test_2026091*` databases live on it** and must survive. The 21-Sep run used a **second, independent disposable cluster on 55433** instead (§3, step 0). Do the same if you need a database.

Read this file first. It was started as the handover from the previous AI session (Claude Code, session id `8c7f613d-9010-4f05-9126-dd4e9ddde6ee`) and was **brought up to date on 21-Sep-2026 by session `68e4b047-84c6-42e2-89cc-851f509d3289`**, whose scratchpad is the current one (§4a). The owner's four root briefs (`UNIFIED MASTER IMPLEMENTATION PROMPT.md`, `Customer 360.md`, `Stock + Norms.md`, `ERP Redesign.md`) are the task; this file says how far it got, where everything lives, and what is left.

## 1. Hard rules (the owner set these; breaking one is a task failure)

- **Never `git commit`.** Also never stash, reset, checkout, clean, restore or revert. (The rule stands unchanged. Note the state has moved: the 21-Sep work **is** committed, as `f0246e5` on `backup/2026-09-21-erp-rebuild`, and the working tree is now **clean** — so there are no longer hundreds of uncommitted changes to preserve. That commit was made under the owner's own instruction for that session; it is not a precedent. On **22-Sep the owner also asked for the work to be pushed**, and it was: the branch is on GitHub at **`88a8cc3`**. That too was the owner's instruction for that session and is likewise not a precedent — **do not commit and do not push on your own.**)
- **Never load `backend/.env`.** It points at the REMOTE PRODUCTION database. No `npm start`, `npm run dev`, `node server.js`, `node db/migrate.js`, `node db/seed.js`, no `backend/scripts/*` that connects to a DB, no `--env-file=.env`.
- **Tests run only against a disposable loopback PostgreSQL** (user `sunaar_test`, password in `%USERPROFILE%\.cache\sunaar-erp-test-postgres\local-test-password.txt` — never print it). Always set `DOTENV_CONFIG_PATH=NUL`, `DB_HOST=127.0.0.1`, `DB_USER=sunaar_test`, `DB_NAME=sunaar_guard_nonexistent` (or the suite's own fresh database), `DB_SSL=false`, `JWT_SECRET=local-test-only-secret`. **`DB_PORT` is whichever disposable cluster you are using:** the older one on **55432** is wedged and must be left alone, and the 21-Sep full check ran on a second cluster on **55433**. `backend/test/run-tests.mjs` (`npm test` in `backend/`) enforces a **loopback host**, not a particular port, which is exactly why the second cluster was allowed. Create fresh empty databases per suite and drop them; the 18 pre-existing `sunaar_*_test_2026091*` databases must stay.
- **No production deployment or migration** without the owner's separate authorization. Nothing has been deployed.
- **No new npm packages**, except `axe-core` as a web devDependency, which the owner approved on 19-Sep (item U105).
- Do not kill processes you did not start (ports 3000/8080 belong to other projects). **The wedged cluster on 55432 must be left exactly as it is** — do not restart it, do not connect to it: the 18 pre-existing databases are on it and nothing in the 21-Sep run reached it. If you need a database, create your own disposable cluster on a free loopback port, as the 21-Sep run did on 55433 (§3, step 0). Free RAM is about 2 GB: run at most one browser at a time.
- `window.confirm` is forbidden (use FormDrawer's isDirty guard or ConfirmDialog). Never rename role strings — they feed incentive payout math. No new tables beyond the approved list in `docs/implementation/MASTER_TRACKER.md`.
- Talk to the owner in **Hinglish** (Roman script). When a decision is needed, ask with a recommendation; they have taken the recommended option almost every time.

## 2. What is done

- **All 83 work packages of the gap plan (waves 0–11) are implemented and verified** by per-wave regression checks. Plan: `docs/implementation/GAP_PLAN_2026-09-14.md`. Log: `docs/implementation/IMPLEMENTATION_LOG_2026-09-14.md` (waves 0–6 are written up; waves 7–11 are written by the log agent in the workflow's last phase, which had not run yet).
- **Cleanup of every unowned follow-up:** 277 items were triaged, then built in 5 file-disjoint rounds. ~192 items.
- **Design QA against the owner-approved canvas:** 8 audits (Main Dashboard desktop + mobile, Customer 360, Calling desktop + mobile, Norm order, Order exceptions, plus an app-wide colour/token audit) found 132 deviations; they were built in 4 rounds. Canvas: https://claude.ai/code/artifact/2cef3ac7-72e9-4bda-a9f9-d7ec79065fa0 (local copy in the scratchpad, see §4).
- Item outcomes so far: **307 done, 11 already correct, 12 blocked, 1 partial** (details in §6).
- **Owner decisions are recorded in `docs/implementation/OWNER_DECISIONS_2026-09-14.md`**, **batches 1–14**. Batches 8 and 9 (19-Sep) came from the cleanup triage and the design QA; batches 10, 11 and 12 (20-Sep) settled the 23 blocked items, added the new-vs-existing customer capability, and fixed how customer identity works; **batch 13** (20-Sep) answered the stock-take questions and recorded the OQ-17 photo assessment the owner deferred; **batch 14** (20-Sep) answered three of the 15 verified gaps and named what must **not** be "fixed" later. Design answers are also in the scratchpad file `design-qa/owner-answers.md`, which the design build agents read.
- **The handover is written and was corrected on 21-Sep:** `docs/implementation/HANDOVER_2026-09.md`, with the **19-step deploy order checklist** and all **38** files of `backend/db/migrate.js` in order (it was 36 until 21-Sep). Its section 7 is now the record of the **complete** local check — 80 of 80 database suites and 115 of 115 browser fixtures, all green — and section 9 is current as of 21-Sep evening. **Its step 1 was corrected again on 22-Sep, when the branch was pushed: the recommended route is now to fetch and check out `backup/2026-09-21-erp-rebuild`, with copying the working tree kept as the fallback. The warning itself is unchanged and still governs — never `git pull` on `main`.**

### Done on 21-Sep-2026 (implemented and **tested locally** — never production-verified)

- **HIGH — the cross-product defect in `backend/src/services/crmInsights.service.js` is closed.** `relationshipOwnerSql` now matches **positional `(showroom, code)` pairs** instead of two independent `= ANY()` lists. A customer code is unique only *within* a showroom (`crm.customers UNIQUE (branch_id, cust_id)`), so the old cross product could match a **different real person** and show that stranger's Kitty enrolment as this profile's “Relationship owner”.
- **Closed with it:** a Kitty account an admin had **moved away** from a customer could still name that customer's “Relationship owner”. The relationship-owner query now reads the **same effective Kitty set** as the Kitty counts and the Kitty list.
- **OB-23's last clause is complete:** the **Customer Directory cohort now reads the linked identity**.
- **The two OB-23 migrations are registered in `backend/db/migrate.js`:** `migrations/2026_09_26_shared_mobile_rule.sql` (run **before** `crm-schema.sql`, file 14) and `migrations/2026_09_25_customer_identity_links.sql` (run **immediately after** `2026_09_21_customer_link_overrides.sql`, file 19, because it only widens that table's CHECK). **These two took the run list from 36 to 38 files.** Both are now **committed** in `f0246e5` (they were untracked until then) and, since 22-Sep, **pushed on `backup/2026-09-21-erp-rebuild`** — `git ls-tree -r --name-only origin/backup/2026-09-21-erp-rebuild backend/db/migrations/ | wc -l` → **25**. **`origin/main` still does not have them**, and never will unless someone merges.

- **The late MEDIUM is closed.** The Customer Directory cohort **filter** and the row's **displayed** cohort were two different identity computations and could disagree for a scope-limited viewer. The **unscoped-then-filter** resolution is now authoritative, the `person_key` CASE lives in exactly one place (`crmLinkOverrides.identityGroupCtes`) and both statements generate it byte-identically. The **data** stays scoped; the row discloses how many linked IDs the viewer cannot open.
- **An empty role capsule next to SIGN OUT is gone.** `web/src/components/AppShell.jsx` and `web/src/components/Sidebar.jsx` rendered the role chip (and the sidebar role line) even with no `role_display`. Both are guarded now: no role to show means no chip.

**Honest test evidence for the above, all LOCAL, on disposable loopback PostgreSQL and fixture data:**

- Backend offline suite, full: **154 files, 1247 pass, 0 fail, 245 skip**, blocked network 0, blocked dotenv 0, **exit 0**. The 245 skips are the database suites standing down in offline mode — exactly the ones that then ran on 55433.
- Web unit tests: **549 pass, 0 fail**.
- `npx vite build`: **exit 0**.
- **Database suites: 80 of 80 ran, 1144 tests, 0 fail**, both guard counters 0 — each on a **freshly created empty database** that was **dropped afterwards**, on the second disposable cluster at `127.0.0.1:55433`. **Every area, not just CRM:** stock, vendor, training, targets, payments, org, ledger, sales, norms, receipts and the rest. Among them `crmCustomer.postgres` **35/35** (OB-23 subtest included), `crmCustomer` (access) **45/45**, `crmLinkOverrides.postgres` **24/24**, `customerIdentityLinks.postgres` **13/13**, `crmCustomerMis.postgres` **10/10**, `newVsExisting.postgres` **8/8**, `contactPrivacy` **26/26**, `schemeCallingService` **31/31**, `customerWorkflowCallSteps.postgres` **1/1**, `rosterActiveFilter` **16/16**. The **18** pre-existing `sunaar_*_test_2026091*` databases were **never connected to, altered or dropped** — they are on the wedged 55432 cluster and nothing in the run reached it.
- **Browser fixtures: 115 of 115, 0 fail, 0 skipped**, about **43 minutes**, in fixture mode (no backend, no database), one browser at a time. Evidence: `…\68e4b047-84c6-42e2-89cc-851f509d3289\scratchpad\evidence-fullbrowser\`.

**Nothing above is production-verified. Nothing in this project ever has been.** Keep *Implemented* / *Tested locally* / *Verified in production* strictly distinct, and never present missing data as zero. **A complete green local run is not permission to deploy** — see the banner at the top of this file and `HANDOVER_2026-09.md` §6.5.
- **Waiting on the owner** (details in the handover, section 9): the `SALES_HISTORY_START` date, the real opening date of any showroom whose stock predates it, the thank-you go-live date, whether vendor reminder emails start on day one, the Kitty field meanings — and still the one sample reception register page (§6). **Waiting on the server person, in writing:** OQ-17 (does production nginx serve `/uploads` from disk?) and the rest of that list.

## 3. What is left (rewritten 21-Sep-2026, evening IST)

> **State.** The sweep is **finished**. The gap hunt is finished. **The full local check is finished and green** — every database suite and every browser fixture ran and passed (§2). The 21-Sep work listed in §2 is **implemented and tested locally**, and is **committed** as `f0246e5` on `backup/2026-09-21-erp-rebuild` (254 files changed, 17,821 insertions, 2,384 deletions); the working tree is clean. **On 22-Sep, at the owner's request, that branch was pushed**: it is now on GitHub at **`88a8cc3`** (the following commit, "Record the complete local check in the five project documents") in the **private** repository `vipin-anvatrix/Sunaar-The-Jeweller-ERP`, and the local branch tracks `origin/backup/2026-09-21-erp-rebuild`. **`origin/main` is untouched, still `e3b864e` (7-Sep-2026).** Nothing reverted, **nothing deployed**, and **nothing moved into *Verified*** — a push is not evidence that anything works. The handover `docs/implementation/HANDOVER_2026-09.md` was corrected on 21-Sep and again on 22-Sep and is the deploy document — read its section 6.5 before any deploy conversation.

### Step 0 — the database cluster: what was done, and what you should do

**There is no test debt to clear, so there is no mandatory first action.** This step exists so the next session does not do the wrong thing with the cluster.

The cluster on `127.0.0.1:55432` **wedged at 17:33 IST on 21-Sep**: an autovacuum worker was killed by exception `0xC0000142`, after which the postmaster failed every child with *“could not reserve shared memory region … error code 487”*. **It was never restarted and never touched again — leave it that way.** The 18 pre-existing `sunaar_*_test_2026091*` databases live on it, and leaving it alone is what guaranteed they were never connected to, altered or dropped.

Instead, a **second, independent disposable cluster** was created and the whole database run happened there:

- data directory `C:\Users\samir\.cache\sunaar-erp-test-postgres\cluster-20260921b`
- `127.0.0.1:55433`, `listen_addresses=127.0.0.1`, `shared_buffers=48MB`, `max_connections=60`
- created with `initdb` (user `sunaar_test`, scram-sha-256), started with `pg_ctl`

This is allowed because `backend/test/run-tests.mjs` requires a **loopback host**, not a specific port; each suite's `*_TEST_URL` and `DB_PORT` named 55433 consistently. **If you need a database, do the same:** make your own disposable cluster on a free loopback port, keep every suite's `*_TEST_URL` and `DB_PORT` consistent with it, create a fresh empty database per suite and drop it afterwards. Free RAM is about 2 GB and `--jobs 1` is required. If a shared-memory error appears, stop and say so rather than retrying in a loop.

**One harness lesson from that run:** a suite (`rosterActiveFilter`) once failed because the previous database had not finished dropping, so the fresh `CREATE DATABASE` never happened and the suite ran against a stale database. The runner script was hardened to terminate lingering connections before dropping, after which it passed **16/16**. That was a **test-harness race, not a product defect** — but if you write your own runner, terminate connections before you drop.

### What is OPEN

**Three items that used to be on this list are now CLOSED. They are recorded here so nobody re-opens them by mistake:**

- ~~**MEDIUM — Customer Directory cohort: the filter and the displayed value can disagree.**~~ **CLOSED on 21-Sep.** The **unscoped-then-filter** resolution was made authoritative — identity is a fact about the person, not about who is looking; only that order can compute the "linked IDs outside your access" count the owner requires; and the other caller, `crmCustomerMis.newVsExistingSummary`, already worked that way. The `person_key` CASE now exists in exactly one place (`crmLinkOverrides.identityGroupCtes`) and both statements generate it byte-identically. The data stays scoped; the row discloses how many linked IDs the viewer cannot open. Proved by new database-free tests plus **three red-proofs** (each break applied, run, reverted), then end to end by `crmCustomer.postgres` **35/35** on a fresh empty database. The OB-22 New-vs-Existing split on the Sales Dashboard can now be quoted with the same identity rule behind both the filter and the label.
- ~~**The database suites that did not run on 21-Sep.**~~ **CLOSED. All 80 of 80 ran: 1144 tests, 0 fail**, each on a freshly created empty database that was dropped afterwards (step 0). Nothing rests on earlier sessions any more.
- ~~**The browser fixtures that did not run on 21-Sep.**~~ **CLOSED. All 115 of 115 ran: 0 fail, 0 skipped**, about 43 minutes. That figure is the runner's own (`node web/test/run-fixtures.mjs --list` prints `{"fixtures":115,...}`): earlier notes said "114 non-baseline", but `selectFixtures` applies no baseline filter, so the baseline fixture runs like any other. This also settles the **four dashboard fixtures repaired on 20-Sep** (§6) — `dashboard`, `dashboard-design-qa`, `dashboard-definitions` and `showroom-target-table` all ran and passed in the sweep. Fixtures still need playwright from `SUNAAR_QA_NODE_MODULES` (**open item U123** remains open).

**Still genuinely OPEN:**

1. **OQ-17 — production nginx and `/uploads`. Needs production access; nobody here can answer it.** What must be confirmed **in writing** by whoever can read the live nginx configuration: **(a)** production nginx has **no** `location /uploads` block serving files from disk, and **(b)** both **`/uploads`** and **`/api/photos`** are proxied to the Node app, so the app's signed-link check actually runs. Only **pre-May-2026** vendor product photos still sit on disk; everything newer is **BYTEA in the database** (`vendors.product_photos.file_data`) and cannot be reached that way at all. **The owner deferred the permanent backfill on 20-Sep (“not now”)**, so the nginx answer is the whole of the control today. Until it is answered, **assume the on-disk photos are reachable by anyone holding a URL.**

2. **U266 — the owner still owes one sample reception (walk-in) register page**, as Excel or a photo with names and phone numbers hidden. **Until it arrives the importer cannot be matched to the real document**, so every register column meaning stays provisional and the import keeps its column-matching step, labelled as such.

3. **The owner's three answers needed before deploy day** (they are step 3 of the deploy checklist):
   - the **`SALES_HISTORY_START`** date — *from which date is the sales data in this system complete and trustworthy?* **A guessed date is worse than a blank one.**
   - the **real first trading date of any showroom whose stock data predates its opening** (`core.branches.opened_on`).
   - **yes or no: does the daily vendor reminder email start on day one**, or is it held for 24 hours while the order data is checked? Those emails go to people **outside** the company and cannot be taken back.

4. **The cleanup check** — a targeted regression check over everything the cleanup, design and gap work changed, then up to 2 repair rounds. **Still not run as its own round.** What *has* happened is that the whole automated suite — 80 of 80 database suites, 115 of 115 browser fixtures, the offline backend suite, the web units and the build — ran green over that changed code (§2). That is strong evidence there is no regression the existing tests can see, but it is **not** the same thing: the cleanup check was meant to look for regressions the existing tests were never written to catch. Treat this as reduced risk, not as a completed item.

5. **Final screenshots — captured, not yet reviewed.** `<this scratchpad>\design-qa\final\` was **counted at 21-Sep 18:15 IST and holds 8 `.png` files plus a `README.md`**: `01-main-dashboard-1440`, `02-main-dashboard-390`, `03-customer-360-1440`, `04-calling-workspace-1440`, `05-calling-workspace-390`, `06-norm-coverage-order-1440`, `06b-norm-coverage-order-drawer-1440`, `07-order-exceptions-1440` — the 7 canvas screens plus one extra drawer capture, all written at 18:09 IST, none empty. **What is still open is the comparison against the approved canvas.** Nobody has looked at these images against it.

6. **Log and tracker** — **partly done.** The **final check** is now written up in all three documents: `IMPLEMENTATION_LOG_2026-09-14.md` (its "21 September 2026" entry), `MASTER_TRACKER.md` ("Latest run of record") and `SCREEN_COVERAGE.md` (its browser-fixture section), each carrying the complete 80-of-80 and 115-of-115 results. **Still to write: waves 7–11, the cleanup and the design QA**, which were never logged. `SCREEN_COVERAGE.md`'s header counts were re-measured on 21-Sep and are current, and the three rows once reported missing — `/stock/norm-coverage/:main`, `/crm/reception-visits` and `/vendors/capacity-review` — **are now all present** (added by hand on 21-Sep; re-checked in the table, along with `/vendors/order-exceptions`). **Fix `web/scripts/inventory-routes.mjs` before regenerating anyway** — it rewrites that file wholesale and would delete those hand-written rows and the whole Verification column. Keep *Implemented* / *Tested locally* / *Verified* distinct and **never claim production verification** — a complete green run changes nothing about the third word.

7. **The owner-answer round, OB-01 … OB-30.** Not started as a round, though **OB-23 is now complete** (§2). `OB-01…OB-23` are in `<previous scratchpad>\cleanup\owner-work-2.json` (decision batches 10–12); `OB-24…OB-30` are in `<this scratchpad>\state\owner-work-3.json` (batch 13). A ready workflow script for the first set is `<previous scratchpad>\sunaar-owner-round.js`. **OB-22** (new vs existing customer business) is the other new capability — see §6.

8. **Tell the owner, in Hinglish, what to do next:** the deploy checklist in the handover, **starting with step 1, which is a blocker — the server takes the code from the branch `backup/2026-09-21-erp-rebuild` on GitHub (or a copy of the working tree), and must NEVER `git pull` on `main`** (see the next block); the three answers only they can give (item 6 above, plus the thank-you go-live date and the Kitty field meanings); the questions only the server person can answer in writing (**OQ-17 first**); and the one thing they still owe (**U266**).

### The git position — re-measured 22-Sep, after the push. Step 1 is still the deploy blocker; only the route changed

**The work is now on GitHub — on one branch, and only on that branch.**

- Branch **`backup/2026-09-21-erp-rebuild`** is pushed and tracked. `git rev-parse origin/backup/2026-09-21-erp-rebuild` → **`88a8cc3ca31027c0d5ec5f5942d62762393fa43c`**; `git branch -vv` shows the local branch at the same commit with `[origin/backup/2026-09-21-erp-rebuild]`; `git status -sb` is clean. **The remote branch is therefore an exact copy of the tested tree.**
- Remote `origin` = `https://github.com/vipin-anvatrix/Sunaar-The-Jeweller-ERP.git`. **The repository is private**, so the code is not public. That is all that means.
- Measured on the **remote** ref, not the local one: `git ls-tree -r --name-only origin/backup/2026-09-21-erp-rebuild backend/db/migrations/ | wc -l` → **25**; `git show origin/backup/2026-09-21-erp-rebuild:backend/db/migrate.js | grep -cE "^\s*'[^']+\.sql'"` → **38**; `git cat-file -e origin/backup/2026-09-21-erp-rebuild:backend/db/migrations/2026_09_15_session_version.sql` → exists. **All 25 migration files and the 38-file `migrate.js` are on GitHub.**

**`origin/main` did NOT change, and pulling it is exactly as fatal as it was yesterday.**

- `git rev-parse origin/main` → **`e3b864e` (7-Sep-2026, "initial commits")**, unchanged. `git ls-tree -r --name-only origin/main backend/db/migrations/` lists just **6** files.
- `backend/db/migrate.js` runs **38** files (**15** base schema files + **23** `migrations/` entries). It was **36**.
- Of those 38, only **19** exist in `origin/main`, and **`origin/main`'s own `migrate.js` lists just 16 files** (`git show origin/main:backend/db/migrate.js | grep -cE "^\s*'[^']+\.sql'"` → 16) — so a `main` deploy would overwrite the 38-file list with a 16-file one and the deployer would not even get the list they were told to count. `migrate.js` line **111** (`if (!fs.existsSync(fullPath)) continue;`) **skips a missing file in complete silence, no warning, exit code 0**. And `session_version` is absent from `main`, so **nobody can log in at all** — `backend/src/middleware/auth.middleware.js:53` reads it on every request.

**On the server: fetch and check out `backup/2026-09-21-erp-rebuild` and confirm HEAD is `88a8cc3` or later on that branch. Copying the working tree is the fallback — for instance if the server has no credentials for the private repository, or has local modifications that would block the checkout. Never `git pull` on `main`.** Run `git status` on the server **before and after** the checkout — a dirty working copy or a detached HEAD can make git refuse, or silently keep old files — and count `backend/db/migrations/*.sql` (**25**) and the `migrate.js` entries (**38**) afterwards whatever git printed. Exact commands: `HANDOVER_2026-09.md` §6.5, step 1.

### Housekeeping — 14 commits that exist only on this laptop

A **second local branch, `backup/all-work-28133ea`**, holds **14 commits that are on no remote at all**: `git log --branches --not --remotes --oneline --source` lists them, from `28133ea` ("refactor(ui): map exact-value hex literals onto design tokens") back to `97d0285` ("chore: check in pending working-tree changes from before this session"), all attributed to that branch. It is **unrelated to this session's work** and nothing in the deploy depends on it. **If this laptop is lost, that history is lost.** Recorded here as an open item for the owner to decide on; **do not push, merge or otherwise write to git to "fix" it** — that is the owner's call, not the next session's.

### Carried forward from 20-Sep — still true, do not repeat or re-open

- **Already done, do not repeat:** `state/owner-batch-13.md` and batch 14 are appended to `OWNER_DECISIONS_2026-09-14.md`. **Batches 1–14 are complete in that file.** Do not append them again.
- **Two sweep items remain open, both optional by their own instruction text, both waiting on the design owner:** `DESIGN-R3-G1-FU7` and `DESIGN-R3-G3-FU4`. **Neither is a defect** — FU7's actual defect is already fixed by the static toolbar, and FU4 was never asked for by the audit. **Ask the owner before closing either.**
- The **12 sweep refs routed into the final-check phase** are listed in `<this scratchpad>\RESUME.md`, section “IMPORTANT routing”. Carry them into whatever runs the rest of the final check.
- The 15 gap fixes were built in five file-disjoint groups (`GAPG1-payroll`, `GAPG2-stock`, `GAPG3-crm`, `GAPG4-shell`, `GAPG5-phone`) with progress notes in `<this scratchpad>\gap-progress-GAPG*.md`. Ranking: `state/gaps-ranked.json`; buildable items: `state/gap-work.json`. **Three of them the owner answered in batch 14: GAP-04, GAP-13 and GAP-15.**
- A breakage recorded on 20-Sep — `backend/test/crmRemainingPagination.test.js` tests 4 and 5 asserting a `LIMIT 10` that the GAP-04 fix removed — **is no longer present**: the 21-Sep full backend run covered all 154 files with **0 failures**. Do not go looking for it.

## 3b. Live state

> **READ THIS PART, NOT THE AUTO BLOCK BELOW IT.** A leftover copy of `live-state.mjs` from the **previous** session's scratchpad is still running on this machine and rewrites everything between the `LIVE-STATE` markers every few minutes, with the state of run `wf_86179c46-91b` — a run that belongs to the previous session and stopped mid-sweep on 20-Sep. It is stale by a whole phase and it cannot be edited in place: anything written inside those markers is overwritten. Nobody stopped it, because it was not this session's process to stop. The state below is hand-written and survives.

**Hand-written 2026-09-20, brought up to date 2026-09-21 evening IST, and corrected again 2026-09-22 after the push. Session `68e4b047-84c6-42e2-89cc-851f509d3289`. Committed as `f0246e5`, then `88a8cc3`, and pushed on 22-Sep to `origin/backup/2026-09-21-erp-rebuild` at the owner's request; `origin/main` untouched; nothing reverted, nothing deployed, nothing verified.**

**Phases (state at 21-Sep evening)**
- **Sweep**: FINISHED (sessions 1–3, four adversarial reviews, one fix round). Two optional items left with the design owner.
- **Gap hunt**: FINISHED — 27 findings raised, 12 refuted by an adversarial verifier, **15 survived**.
- **Gap fixes** (`wf_bc675a9c-d82`, five groups): **state not confirmable from here.** It was running on 20-Sep. **Read its journal before assuming anything about it** (§5) and treat anything unproven as unproven.
- **Deploy research and handover**: FINISHED in `wf_79e893f4-713`; `HANDOVER_2026-09.md` written 20-Sep and **corrected 21-Sep**.
- **Cleanup check**: not started as its own round (§3, open item 4). The full automated suite has since run green over the same code, which reduces the risk but is not the check itself.
- **The one full final check**: **COMPLETE and GREEN on 21-Sep.** Backend offline suite (full), web unit tests and `npx vite build` all passed; **80 of 80** database suites (1144 tests, 0 fail) and **115 of 115** browser fixtures (0 fail, 0 skipped) ran. **Nothing is outstanding.** The database run happened on a second disposable cluster on 55433 after the 55432 cluster wedged (§3 step 0).
- **Screenshots (7 screens)**: **CAPTURED** 21-Sep into `<this scratchpad>\design-qa\final\` — 8 PNGs counted at 18:15 IST. **Not yet compared against the canvas.**
- **Owner round OB-01 … OB-30**: not started as a round; **OB-23 is complete**.
- **Log / tracker / SCREEN_COVERAGE**: **partly done** — the final check is written up in all three; waves 7–11, the cleanup and the design QA are still unwritten (§3, open item 6).

**Re-measured in the tree on 21-Sep** (the 20-Sep figures are in brackets, so an older quote can be recognised rather than trusted): **154** `backend/test/*.test.js` files [144], of which **50** are `*.postgres.test.js` [45]; **72 + 5** web unit files [68 + 5]; **115** `web/test/*.browser.mjs` [109] — **all 115 are run by the runner**, which applies no baseline filter, so quote **115**, not the 114 [108] earlier notes reached by hand-excluding `training-session-protocol-baseline.browser.mjs`. `backend/db/migrate.js` applies **38** files [36]. **80** suites take a disposable database (the 50 `*.postgres.test.js` plus 30 more); `grep -l "_TEST_URL" backend/test/*.test.js` matches 82, two of which — `runTestsRunner.test.js` and `disposableDatabase.test.js` — only mention the variable name in string literals and need no database.

**Last full local run (21-Sep), complete and green:** backend offline suite **154 files, 1247 pass / 0 fail / 245 skip**, 0 blocked network attempts, 0 blocked `.env` reads, exit 0. Web unit **549 pass / 0 fail**. `npx vite build` exit 0. **Database suites 80 of 80, 1144 tests, 0 fail.** **Browser fixtures 115 of 115, 0 fail, 0 skipped**, about 43 minutes. All LOCAL, on disposable loopback PostgreSQL with fixture data. **The 20-Sep run (backend 1193 pass / 0 fail / 211 skip, web unit 494–510 pass) and the partial 21-Sep figures (1245 pass, 16 suites, 15 fixtures) are both superseded by this one.**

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
| `*-progress.md` | **one progress file per agent that worked on 21-Sep** — `check-progress.md`, `cohortfix-progress.md`, `docs1-progress.md`, `docs2-progress.md`, `final-progress.md`, `owner-progress-OBG*.md`, `owner-progress-covfix.md`, `shots-progress.md`, `sweep-progress.md`, `gap-progress-GAPG*.md`. **Read these to find out what an agent actually did when its run is not otherwise recorded** |
| `evidence-finalfix/` | **21-Sep**: the implementing agent's evidence for the CRM identity / relationship-owner / cohort work — browser JSON, `.out` logs and PNGs at 360 / 390 / 1440 |
| `evidence-review/` | **21-Sep**: the independent reviewer's own re-run of the same checks — `customer-directory`, `crm-registers` and `customer360-identity` |
| `design-qa/final/` | **21-Sep**: the 7 final canvas screenshots. **8 PNGs plus a `README.md`, counted at 18:15 IST.** They are a record only — **nobody has compared them against the approved canvas yet** |
| `evidence*/` (the rest) | per-run evidence the gap and owner-round agents wrote (`evidence-gapg*`, `evidence-obg3fix*`, `obg1-evidence*`, `obg5-evidence*`, `review-evidence*`, …) |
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
| `design-qa/<screen>/canvas.png`, `app.png` | canvas vs real screenshots per screen, from the **audit** rounds. **The FINAL screenshots are not here** — they go into this session's scratchpad, `design-qa/final/` (§4a) |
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
| `wf_bc675a9c-d82` | this one | the 15 gap fixes, five file-disjoint groups | was **running** on 20-Sep; **final state not confirmed** — read the journal |
| `wf_79e893f4-713` | this one | deploy research (migrations, config, post-deploy), two order verifiers, then this handover | finished |

The previous session's earlier runs (`wf_13ef9f5c-b9a`, `wf_32a7ed1b-91d`, `wf_4050df5a-a45`, `wf_4817d9db-476`, `wf_7d2c28a8-348`, `wf_8200709a-48e`, `wf_8f8f53fd-bfb`, `wf_968cdfe0-a6b`, `wf_9809bbc8-48f`) are the waves and earlier phases; their journals are under the previous session's id.

- **A workflow run belongs to the session that launched it.** A new session cannot resume it. Resume (`resumeFromRunId`) also only reuses an *unchanged prefix* of agent calls, and with parallel branches most finished agents re-run anyway — see the memory note `workflow-resume-is-prefix-only`.
- So in a new session, do **not** try to resume. Instead run the remaining phases (§3) as a **new, small workflow** (or as plain agents, one phase at a time). Copy the prompt bodies from `sunaar-cleanup-final.js`: `groupPrompt`, `groupReviewPrompt`, `integrateFast`, `integrateFull`, the screenshots agent, the log agent and the handover agent are all in there, along with the SAFETY / FACTS / OWNER preambles that every agent must get.
- Before relaunching anything, read the journal to see which phases already finished, so work is not repeated.
- If a phase's agent crashes, re-run it with "take stock first" instructions: the tree already holds its partial edits, and the snapshots show the pre-change state.

## 6. Open items (what the sweep and the checks must close)

**Four browser fixtures were deliberately red** because the design work changed what they assert: `web/test/dashboard.browser.mjs`, `web/test/dashboard-design-qa.browser.mjs`, `web/test/dashboard-definitions.browser.mjs`, `web/test/showroom-target-table.browser.mjs`. **Sweep session 3 repaired all four and reports them green — but nobody has independently re-run them.** The correctness reviewer could not: the port it needed was held by a process it was not allowed to kill, so it checked only by reading the diffs. Two of the four (`dashboard-definitions`, `showroom-target-table`) had already been re-pointed in the tree at 18:20–18:34 before that session started. **Treat all four as repaired-but-unconfirmed until the one full final check settles them**, and carry the 12 sweep refs routed into that phase (`RESUME.md`, "IMPORTANT routing"). Never weaken or delete a test.

**OPEN as of 21-Sep evening — MEDIUM, Customer Directory cohort.** The directory's cohort **filter** and the cohort **displayed on the row** use **two different identity computations** and can disagree for a **scope-limited viewer**. Another agent was working on it when this file was updated; **that outcome could not be seen from here, so it is recorded as open and may already have been resolved.** Verify in `backend/src/services/crmCustomer.service.js` before touching it.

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
- **A NEW database needs three migrations that were never on the list (GAP-12).** `migrations/2026_05_28_inventory_parity.sql`, `2026_05_28_stock_uk_branch_fix.sql` and `2026_05_28_analytics_ledger.sql` are now registered in `backend/db/migrate.js` (after `schema.sql`, the ledger file before `2026_09_23_ledger_sync_log_partial.sql`). They are `IF NOT EXISTS` inside `BEGIN/COMMIT`, so they are no-ops against the live database, which already has them. Without them a rebuilt database has no stock sync log, no system flags, no per-day sync, no branch heal queue and no ledger tables, and the stock import fails on its very first run, because `stockStorage.service.js` inserts against the WIDENED stock key `(snapshot_date, _tag_id, _branch_id)` that only the uk fix creates. `backend/test/migrationCoverage.test.js` fails if any `.sql` file stops being registered. The same deploy also creates `idx_stock_category_upper` on `inventory.stock_snapshots ((UPPER(BTRIM(_category))))` from `schema.sql`, which keeps the GAP-06 category delete/rename guard off a full scan of the largest table in the database while it holds the category row `FOR UPDATE`.
- The owner hand-edited the vendor-order files on 18-Sep (`vendorOrder.service.js`, `vendorOrder.api.js`, `NormOrderDrawer.jsx`, `VendorCartDrawer.jsx`, the dispatched migration, `vendors-schema.sql` and their tests). Treat that content as their intent; never revert it.
