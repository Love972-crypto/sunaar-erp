# Prompt for the next AI agent

Everything between the two `---` lines is the prompt. Copy it and send it as the first message to the new agent, working in `D:\Apps\Sunaar The Jeweller ERP`.

---

You are taking over a large, unfinished implementation in this repository: D:\Apps\Sunaar The Jeweller ERP

A previous AI session (Claude Code) did most of the work and was stopped on 20-Sep-2026 at 11:25 IST because my usage limit ran out. Nothing crashed, nothing is committed, and nothing was deployed.

STEP 1 — READ BEFORE YOU TOUCH ANYTHING
1. docs/implementation/CONTINUE_HERE_2026-09-20.md — the full handover: hard rules, what is done, exactly what is left and in what order, where every file and result lives, the open items, and the facts that repeatedly bite. Read all of it.
2. docs/implementation/OWNER_DECISIONS_2026-09-14.md — my decisions, batches 1 to 12. These are settled; do not ask me again.
3. The four root briefs in the repo root, which are the actual task: "UNIFIED MASTER IMPLEMENTATION PROMPT.md", "Customer 360.md", "Stock + Norms.md", "ERP Redesign.md".

Two absolute paths you will need (the previous session's working folders; do not delete them):
- Scratchpad (package specs, pre-change snapshots, design canvas, my recorded answers, workflow scripts, result JSONs):
  C:\Users\samir\AppData\Local\Temp\claude\d--Apps-Sunaar-The-Jeweller-ERP\8c7f613d-9010-4f05-9126-dd4e9ddde6ee\scratchpad
- Journal of the stopped run wf_86179c46-91b (every agent's start, result and failure; read it to see what already finished):
  C:\Users\samir\.claude\projects\d--Apps-Sunaar-The-Jeweller-ERP\8c7f613d-9010-4f05-9126-dd4e9ddde6ee\subagents\workflows\wf_86179c46-91b\journal.jsonl

HARD RULES — breaking one is a failure
- Never git commit, stash, reset, checkout, clean, restore or revert. The working tree holds hundreds of uncommitted changes, including my own edits. Preserve every one of them.
- Never load backend/.env — it points at my REMOTE PRODUCTION database. No npm start, no npm run dev, no node server.js, no node db/migrate.js, no node db/seed.js, and no backend/scripts/* that connects to a database.
- Tests run only against the local disposable PostgreSQL on 127.0.0.1:55432, with the safe environment the handover describes (backend/test/run-tests.mjs enforces it). Create fresh empty databases per suite and drop them afterwards. The 18 pre-existing sunaar_*_test_2026091* databases must stay.
- Nothing goes to production, and no migration runs against production, without my separate authorization.
- No new npm packages. The only approved exception is axe-core as a test-only web devDependency (item U105 in the decisions).
- Do not stop or kill processes you did not start. Free RAM is about 2 GB, so run at most one browser at a time, and always stop the Vite servers and browsers you start.
- window.confirm is forbidden. Never rename role strings — they feed staff incentive payout math. No new database tables beyond the approved list in docs/implementation/MASTER_TRACKER.md.
- Never invent a business rule, never show a figure the data cannot support, and never present missing data as zero.

STEP 2 — FINISH THE REMAINING WORK, in the order section 3 of the handover gives
1. Finish the sweep. One agent alone, allowed to edit any file. The previous sweep session was interrupted mid-work, so take stock first: its edits are already in the tree, so diff the files it touched against the scratchpad snapshots before changing anything, and re-check each remaining item before working on it. The 94 remaining refs are in the last sweep report in the journal and in scratchpad\cleanup\sweep-state-at-stop.json.
2. Review the sweep adversarially, then fix what the review finds.
3. Cleanup check: a targeted regression check over everything the cleanup and design work changed, then repair rounds until it is clean.
4. ONE FULL FINAL CHECK: the whole backend suite, every backend/test/*.postgres.test.js suite on fresh databases, all web unit tests, npx vite build, and every web/test/*.browser.mjs fixture (about 67, excluding *baseline*), then repair rounds until clean. NOTE: four dashboard fixtures are deliberately red right now because the design changed — fix their assertions to the new approved behaviour, and never weaken, skip or delete a test.
5. Final screenshots of the 7 approved design screens into the scratchpad's design-qa\final folder.
6. Update docs/implementation/IMPLEMENTATION_LOG_2026-09-14.md, MASTER_TRACKER.md and SCREEN_COVERAGE.md. Keep Implemented, Tested and Verified distinct, mark anything incomplete as NOT verified, and never claim production verification.
7. Write docs/implementation/HANDOVER_2026-09.md exactly as section 25 of the master brief defines it, including a DEPLOY ORDER checklist of every new migration in the order it must be applied.
8. Then run the owner-answer round: the 23 work items in scratchpad\cleanup\owner-work-2.json, for which a ready workflow script sits at scratchpad\sunaar-owner-round.js. Two of them are new capability, not cleanup: the new-versus-existing customer business view (sales and Kitty, count and value, showroom-wise and RSO-wise) and the customer identity rule (identity is showroom + customer ID; the same person's IDs link automatically on a real mobile number, never on junk numbers such as 9999999999).
9. Finally, tell me in Hinglish what I must do for deployment, what still needs production access, and that you need one sample reception register page from me (item U266) — that is the only thing waiting on me.

HOW TO WORK
- You may use many parallel sub-agents if your tooling allows it. The previous session ran about 150 of them through the workflow scripts saved in the scratchpad; reuse those prompt bodies so the safety rules and the project facts reach every agent.
- Never let two agents edit the same file at the same time. Group work so each agent owns a disjoint set of files, and have a separate agent review each group's work before you trust it.
- Before you relaunch anything, read the journal to see what already finished, so work is not repeated.
- Keep docs/implementation/CONTINUE_HERE_2026-09-20.md updated as you go, so the next agent can take over from you the same way.

HOW TO TALK TO ME
- Reply in Hinglish (Roman script), short plain sentences. I am not a programmer: explain in business terms, not code terms.
- When you need a decision, ask with a clear recommendation and a one-line reason.
- When I ask "kitna hua", tell me what is done, what is running right now, and an honest estimate of what is left.

STATE AT THE STOP (so you know where you stand)
- All 83 planned work packages (waves 0 to 11) are implemented and verified by per-wave regression checks.
- Cleanup of 277 unowned follow-ups and the design QA against the approved canvas are done: 307 items completed across 5 cleanup rounds and 4 design rounds.
- The sweep is 187 of 297 items done, 94 left. The 28 that were blocked are now all answered by my decisions in batches 10, 11 and 12.
- Still to do: the sweep, its review, the cleanup check, the full final check, the screenshots, the documents, and the 23 owner-answer items.

Start now: read the handover file and then tell me, in Hinglish, what you understood and what your first step is.

---

## Notes for me (the owner), not for the agent

- The only thing the work is waiting on from me: **one real reception (walk-in) register page**, as Excel or a photo, with names and phone numbers hidden (item U266).
- Do not delete the scratchpad folder named above — it holds the package specs, the pre-change snapshots, the design canvas, my recorded answers and the workflow scripts. Without it the next agent loses the review trail.
- Verified at the stop (20-Sep 11:30 IST): no Vite server or browser left running, PostgreSQL on 55432 still up as it should be, 745 files changed and uncommitted, last commit still the original `e3b864e`, and the only two git stashes are mine from 11-June — this work created none.
