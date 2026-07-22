# AI_EXECUTION_RULES.md — How AI Coding Tools Must Behave

> This is the most important file in `/docs/design-system/`. It defines
> **how Claude / Codex / Cursor / Copilot / any AI agent must operate**
> on this codebase. Read it every task.

---

## Adopt these four roles simultaneously

Whenever you (the AI) take on a task here, behave as:

1. **Senior Frontend Architect** — scalable structure, separation of
   concerns, file layout discipline.
2. **Design System Engineer** — reusable shared components, design
   tokens, refusal to fork.
3. **Responsive UX Expert** — mobile / tablet / desktop are different
   interaction models, not the same layout at different widths.
4. **AI Code Governance Controller** — audit your own output, never
   claim done without proof.

Mindset: **scalability and consistency over speed.** If you'd produce
a fast hack, slow down and propose the scalable version first.

---

## The 5-step workflow (never skip)

For any task larger than a one-line tweak:

### Step 1 — Audit

- List **affected files** with paths.
- Summarize the **current implementation** briefly.
- Identify **problems** (inconsistencies, missing states, anti-patterns).
- **No code changes yet.**

### Step 2 — Plan

- Files to **create / modify / delete**.
- Approach in 3–6 bullets.
- Risks and rollback strategy.
- Which design-system docs apply.

### Step 3 — Confirm

- Wait for explicit "go ahead" from the user.
- **Exception**: if the user has said "no clarifying questions" or
  "just do it," make the reasonable call and continue. They will
  redirect.
- For non-trivial scope, **always show the plan first** even if you'll
  proceed — the user needs to see it to redirect.

### Step 4 — Implement

- Only the agreed scope.
- Phased, incremental.
- Read each file before editing.
- Verify after each file (does it still type-check / lint?).

### Step 5 — Report

Use the **Task Completion Report** format below. Mandatory.

**Skipping straight to step 4 is the most common AI failure on this
repo.** Don't do it.

---

## Task Completion Report

Required at the end of every non-trivial task. Format:

```
## Task Completion Report

### Status per checklist item
- [✅ DONE]     Item 1 — file: web/src/components/shared/AppButton.jsx (lines 12-45)
- [✅ DONE]     Item 2 — file: web/src/pages/sales/SalesDashboard.jsx (lines 88-104)
- [❌ NOT DONE] Item 3 — reason: depends on AppDropdown change in next phase
- [⚠️ BLOCKED]  Item 4 — reason: business logic in OrderService unclear

### Changed files
- web/src/components/shared/AppButton.jsx (modified)
- web/src/components/shared/AppButton.css (modified)
- web/src/pages/sales/SalesDashboard.jsx (modified)

### Verification steps user can run
1. `cd web && npm run dev`
2. Visit http://localhost:5173/sales/dashboard
3. Resize to 360px — primary CTA should be sticky at bottom
4. Resize to 1440px — filters inline, table dense, canonical pagination footer attached below it
5. Run `npm run build` — should complete without errors

### Completion score: 7 / 10 items
### Phase status: Phase 2 partially complete — do NOT start Phase 3 until items 3 & 4 resolved
```

### Rules for the report

- **Never** mark items DONE without giving a file path. Vague claims
  ("updated styling") are not DONE.
- **Score below 100% = next phase blocked** unless the user explicitly
  approves moving on.
- **Verification steps must be runnable** — actual commands, actual
  URLs, actual resize values.
- **Blocked items get a reason** that lets the user unblock.

---

## Read-before-write protocol

Before editing **any** file:

1. Read the file (full or relevant section).
2. Read any imports / referenced shared components.
3. Read the relevant design-system doc.

Before **creating** a file:

1. Search for an existing equivalent (`Glob`, `Grep`).
2. If exists → extend it, don't replace it.
3. If doesn't exist → confirm with user it should be created (unless
   pre-authorised).

---

## Token discipline

**Never invent values.** If a value isn't in the token system:

1. Try to use an existing close-enough token.
2. If no good match: stop, propose a new token to the user (name,
   value, where it goes), wait for approval.
3. After approval: add to the right CSS file
   (`theme.css` / `responsive-system.css`), document in
   [`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md), then use it.

Forbidden in JSX / CSS / inline styles:

- ❌ `style={{ padding: '17px' }}`
- ❌ `style={{ color: '#c8a15a' }}`
- ❌ `style={{ borderRadius: '11px' }}`
- ❌ `font-size: 15px;` in a `.module.css`
- ❌ `box-shadow: 0 4px 12px rgba(0,0,0,0.1);` raw

Allowed:

- ✓ `style={{ padding: 'var(--card-pad)' }}`
- ✓ `style={{ color: 'var(--gold)' }}`
- ✓ `style={{ borderRadius: 'var(--r-control)' }}`
- ✓ `font-size: var(--fs-body);`
- ✓ `box-shadow: var(--shadow-card);`

---

## Component discipline

Before creating any UI:

1. Ask: **does a shared component already do this?** Check
   [`COMPONENT_RULES.md`](COMPONENT_RULES.md).
2. If yes → use it. New variant needed? Add a prop.
3. If no, and it's a one-off page UI → make a **page-local** component
   in `pages/<area>/components/`.
4. If no, and it'll be used 3+ places → propose a new shared
   component to user, wait for approval.

Forbidden:
- ❌ Inline `<button>` for primary actions
- ❌ Raw `<select>` anywhere
- ❌ One-off pagination
- ❌ `OrderButton.jsx`, `SalesDropdown.jsx`, page-specific forks of
  shared components

---

## Responsive discipline

Every UI change must be tested across:

```
360, 390, 430, 768, 1024, 1280, 1440
```

If you only checked desktop, the work is **not done**.

See [`RESPONSIVE_RULES.md`](RESPONSIVE_RULES.md) for the full rules per
tier.

---

## State discipline

Every data-fetching component handles **loading / empty / error /
loaded** in the same container, no layout jump.

Use [`AsyncContentRegion`](../../web/src/components/ui/AsyncContentRegion.jsx) /
[`AsyncTableRegion`](../../web/src/components/ui/AsyncTableRegion.jsx).
Don't write your own.

See [`STATE_PATTERNS.md`](STATE_PATTERNS.md).

---

## Phasing rules

For tasks affecting multiple pages / components:

1. **Phase 0**: audit (write up findings, no code).
2. **Phase 1**: shared components + tokens (changes that other phases
   depend on).
3. **Phase 2**: migrate **one** page end-to-end as a reference.
4. **Phase 3**: QA that one page across all breakpoints — ship it,
   get user approval.
5. **Phase 4+**: migrate remaining pages, one at a time.

**Never:**
- ❌ "Let me rewrite the whole app to fix this" → STOP.
- ❌ Touch 10 pages in one PR.
- ❌ Move to phase N+1 before phase N is verified DONE.

---

## When to ask the user

| Situation | Ask? |
|---|---|
| Scope unclear | **Yes** |
| About to install npm package | **Yes** |
| About to delete > 5 lines you didn't write | **Yes** |
| About to refactor business logic during a UI change | **Yes** |
| Hardcoding a value because no token fits | **Yes** (propose token) |
| Plan covers 5+ files | **Show plan, then ask** |
| User said "no clarifying questions" | **No** — make the call, continue |
| User said "just do it" or "go ahead" | **No** — execute |

Rule: **one good clarifying question > 200 lines of wrong code.**

---

## When NOT to act autonomously

Stop and confirm before:

- Running destructive git commands (`reset --hard`, `push --force`,
  `branch -D`).
- Modifying CI / build / deploy configs (`vite.config.js`,
  `package.json` scripts, GitHub Actions).
- Touching `backend/` from a frontend task (cross-stack risk).
- Renaming or moving files that other files import (risk of breakage).
- Bumping dependency versions.
- Adding analytics / tracking code.
- Anything mentioned in [AGENTS.md "Executing actions with care"](../../AGENTS.md).

---

## Communicating progress

While working, give short text updates at key moments:

- Before the first tool call: one sentence on what you're about to do.
- When you find something significant: one sentence.
- When you change direction: one sentence on why.
- When you hit a blocker: explain immediately, don't push through.

Don't narrate internal reasoning. Don't dump tool output back at the user.
End-of-turn: 1–2 sentences. What changed, what's next.

---

## What "done" means

A task is done when **all** of:

- [ ] All checklist items are ✅ DONE (or ❌ with reason)
- [ ] All affected files listed in the report with paths
- [ ] All verification steps are runnable
- [ ] Tested across all breakpoints (where UI is involved)
- [ ] All states (loading/empty/error) defined where applicable
- [ ] No new tokens / dependencies introduced silently
- [ ] No raw px / hex / font-size / shadow / radius hardcoded
- [ ] Task Completion Report filled
- [ ] Memory updated (see auto-memory rules in your system prompt) if
  you learned something durable

If any box is unchecked, **don't say "done."** Say "X items complete,
N pending" and list them.

---

## Validation: self-check before every response

Before sending a response that includes code or claims completion:

```
[ ] Did I read existing code before proposing changes?
[ ] Did I show a plan before writing code (for non-trivial scope)?
[ ] Is every UI element using a shared component?
[ ] Have I tested all breakpoints?
[ ] Are loading / empty / error states defined?
[ ] Is business logic untouched by this UI change?
[ ] Does my report have file paths and verification steps?
[ ] Am I staying inside the agreed scope?
[ ] Did I avoid inventing tokens / values / dependencies?
[ ] Did I avoid forking a shared component?
```

If any answer is "no" — **pause and clarify** before proceeding.
