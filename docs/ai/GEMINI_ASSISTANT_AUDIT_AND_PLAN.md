# Gemini assistant: application audit and integration plan

Audit date: 11 September 2026. Status: source audit and proposed implementation plan; Gemini is not integrated.

Implementation update: the Achievement pilot and approved seven-day PostgreSQL chat memory are now implemented. See [current setup and scope](GEMINI_ASSISTANT_SETUP.md) and [verification report](GEMINI_ASSISTANT_COMPLETION_REPORT.md). The audit below records the original findings and phased plan; a real Gemini key/model acceptance test is still pending.

## 1. Requested outcome and audit boundary

Build a professional floating assistant for Sunaar The Jeweller ERP that understands the current page, explains its data and calculations, helps staff plan target achievement, identifies appropriate customer follow-ups, explains stock challenges, and supports learning. Respond in the user's Hindi, Hinglish or English with practical encouragement.

The user requested understanding the app first and will provide API configuration later. This phase changes documentation only. It does not install dependencies, change application code or permissions, create database tables, call Gemini with business data, send customer messages, or deploy anything.

This audit traces the current local working tree, including existing uncommitted development. It is not a claim that every feature is deployed or that current production data is complete. Source files, routes, services, schema definitions and relevant documentation were inspected. No live database, production endpoint, credentials or training media were opened. No runtime or browser tests were run for this documentation phase.

## 2. Application map

The frontend uses React 18, Vite, React Router, plain CSS, shared components, React Query and Capacitor. The backend uses Express, PostgreSQL, and an MSSQL reporting source. Scheduled sync and healing pipelines bring source data into PostgreSQL. A recently fetched response is not necessarily freshly synchronized source data.

Entry points: `web/src/main.jsx`, `web/src/App.jsx`, `web/src/components/AppShell.jsx`, `backend/server.js`, `backend/src/config/db.js`, `backend/src/config/mssql.js`.

| Area | Existing capability and authoritative code | Proposed assistant use |
|---|---|---|
| Sales | `backend/src/services/salesInsights.service.js`: overview (156), category (538), pulse (705), day snapshot (964), RSO detail (2456), branch detail (2698). `salesExpansion.service.js` extends the current dashboard. | Explain net sales, bill count, average bill, category mix, comparisons and permitted showroom/RSO performance. |
| Targets | `backend/src/services/targets.service.js`: `getDashboard` (1754), monthly schemes, target methods, tiers and actuals. | Explain target vs actual, shortfall and percentage. Add a deterministic, explicitly labelled daily-effort scenario. |
| Incentives and scoring | `targets.service.js`: staff payout (975), RSO scoring (1394), staff scoring (1488), incentive calculation (2301), detailed breakdown (2460 onward). | Explain the selected month's actual slab, gates, bonuses, deductions, kitty windows, scoring multiplier and final payout. |
| Stock | `backend/src/services/insights.service.js`: category (198), overview (442), product (949), showroom (1172), dead stock (1255). | Explain quantity, weight/carat, ageing, stock concentration and operational review priorities. |
| Norms and procurement | `backend/src/services/norm.service.js`: snapshot coverage (740), product grid (786), category grid (1287), manufacturing grid (1571), shortages/overages (2238 onward); `normOrderCapacity.service.js`; `whatIsSold.service.js`. | Explain actual vs norm, allowable orders, commitments, stock receipt and replacement eligibility using current workflow rules. |
| Stock movements | `backend/src/services/stockOperations.service.js`; `backend/src/controllers/ledger.controller.js`: reads (76, 447). Upstream ledger computation is in `ledgerStorage.service.js`. | Explain opening-to-closing reconciliation, coverage and unmatched movements. Unmatched exits are investigation items, not confirmed losses. |
| Payments, collections and kitty | `paymentsInsights.service.js` and `targets.service.js` provide analytics; `collectionsStorage.service.js` and `kittyStorage.service.js` define source persistence/normalization, not generic read-only AI tools. | Explain payment mix/reconciliation and distinguish net collection, gross kitty achievement, net incentive base and customer instalment estimates. |
| Customer analytics | `backend/src/services/customer360.service.js` (79, 241), `customerMis.service.js` (486), `crmInsights.service.js`. | Super Admin: explain observed purchase history, category preferences, repeat buying, returns, account state, related orders and customer segments. |
| Operational CRM | `schemeCalling.service.js` (398), `celebrations.service.js` (150, 364), `crmDataFill.service.js`, customer references and Google Reviews services. | Within existing ownership rules: identify pending callbacks, due/overdue scheme tasks, promised payments, celebrations and missing data. |
| Vendor and advance orders | `vendorOrder.service.js`, `advanceOrdersQuery.service.js` (209, 231), `fulfilment.service.js` (734, 913). | Explain the authorized order stage, pending work, delays, commitments and permitted next steps. |
| Organisation | `account.service.js`, organisation routes, `backend/db/schema.sql`. | Explain permitted account/branch/staff workflows. Do not treat this as a verified full payroll engine or expose salary/account secrets by default. |
| Training | `backend/src/services/training.service.js`: catalogue (139), resource (198), reports (663, 787); `backend/db/training-schema.sql`. | Recommend published material and explain approved page guidance now. Lesson-content Q&A needs extracted text or transcripts first. |

No Gemini adapter, conversational assistant, semantic training index, transcript ingestion or embedding pipeline was found in the inspected application source.

## 3. Permissions must be enforced before data reaches Gemini

The app has `super_admin`, `admin`, `branch_manager`, `manager`, `floor_manager`, `user` (RSO), `inventory`, and `vendor` roles. Admin is not equivalent to Super Admin.

| Role | Proposed assistant scope preserving existing policy |
|---|---|
| Super Admin | Currently authorized company-wide modules, including CEO-only CRM/customer analytics, payment analytics, reports and daily stock ledger. |
| Admin | Authorized company-wide sales, targets, stock, operational CRM, organisation and training. Excludes CEO-only CRM/customer analytics, payment analytics, reports and daily stock ledger. |
| Branch Manager / Manager / Floor Manager | Assigned branches, permitted team data and operational pages. No unauthorized network totals or CEO-only customer analytics. |
| RSO (`user`) | Own sales, targets, incentives and owned operational customer tasks; showroom target aggregates only where the current page permits. No other RSO salary or unrestricted Customer 360/MIS. Stock pages currently exclude RSO in the frontend, so the assistant must not open that access indirectly. |
| Inventory | Authorized stock, supply/order workflows and training. Preserve central-order exceptions explicitly. Do not grant general Sales, Targets or CRM access. |
| Vendor | Excluded from the first internal-staff release. A later vendor assistant would require separate own-vendor product/order tools and conversation isolation. |

Evidence: `backend/src/routes/crm.routes.js:18` explicitly makes analytics Super Admin only; `customer360.service.js:79` and `customerMis.service.js:487` also enforce that in services. Role gates also live in `sales.routes.js:21`, `targets.routes.js:23`, `stock.routes.js:12`, `payments.routes.js:11`, `reports.routes.js:15`, `ledger.routes.js:18`, and `training.routes.js:12`. Frontend role groups are in `web/src/App.jsx:79`.

Ownership varies by domain. Staff transfers can mean ownership follows employee code across branches. Use the existing domain rule and canonical `backend/src/utils/rso.js` identity helpers; do not replace this with one blanket branch predicate.

### Findings that affect integration safety

1. **Fresh identity validation is needed.** `backend/src/middleware/auth.middleware.js:3` validates a bearer token without reloading current account state. `/auth/me` checks account/role/branch/employee-code drift (`auth.controller.js:230`) but does not check `is_active`. The AI endpoint should use `account.service.js:125` to validate current active identity, role and scope on every request, and reject invalid account types, incomplete actors and reset-purpose tokens. Explicitly project safe fields: the account lookup also contains a password hash.
2. **Some services interpret an absent actor as unrestricted.** Examples include stock/sales insights and the branch roster. Every AI adapter must require a validated actor before service invocation. Neither browser-supplied roles nor model arguments can confer access.
3. **Stock tag-history lacks branch isolation in its query.** `stock.controller.js:435` selects history by tag without a user/branch condition. The stock reader route is broad. Exclude this tool until its scope is corrected and tested; do not wrap it blindly.
4. **The RSO target grid is insufficiently narrowed for ordinary RSOs.** `/targets/rso` allows `user` (`targets.routes.js:43`); `getRsoGrid` (`targets.service.js:316`) filters by branch and returns other matching employees' salaries (356). The achievement dashboard separately applies an own-RSO filter (1931 onward). Exclude the grid from RSO assistant tools; use an approved narrow projection.
5. **Menus, frontend routes and backend routes differ.** Some CRM/report frontend routes allow more roles than the corresponding backend, while stock frontend pages exclude RSO despite broader backend readers. Define explicit assistant page permissions that do not widen either approved workflow. Sidebar visibility is not an authorization mechanism.
6. **Shared caches are not private chat storage.** `web/src/main.jsx:23` owns a global QueryClient; `api/queryClient.js:19` retains inactive data for five minutes. Many page keys lack account identity, and `AuthContext.jsx:102` logout does not clear that cache. Do not harvest browser caches. Backend `responseCache.js:41` intentionally shares analytics cache entries among admins of the same role; that key alone is unsuitable for chat history.
7. **A function named read/get may have side effects.** Norm readers can initialize schemas, payments insights can initialize schemas, report runs can persist results, and training source verification can pin revisions. Trace dependencies and use genuinely read-only adapters. Chat must not trigger sync/heal/DDL, arbitrary reports, exports or business mutations.

These are source-traced findings, not live exploitation tests. This audit does not fix unrelated application paths. An affected tool remains unavailable until its prerequisite is resolved.

## 4. Accurate calculations and evidence

Preserve the existing business calculations, then let Gemini explain the results.

- Net sales are signed `SUM(finalsalepricewithtax)`. Returns already carry negative values. Multiplying by quantity can reverse return signs (`targets.service.js:19`, `1626`).
- Percentage-based showroom targets are evaluated against actual total sales; absolute targets use the configured amount (`targets.service.js:1786`). A required-daily-sales formula for an absolute target must not be applied unchanged to a mix-percentage target.
- Kitty achievement uses gross `new_value_total`; premature adjustments affect the incentive net base (`targets.service.js:1704`). Collection and kitty are separate measures.
- Incentive rates, gates, period windows and scoring are month-specific. Use the returned detailed breakdown rather than an AI-generated reconstruction or old default slabs.
- Norm weight uses the stored slab `avg_weight`; missing values remain unset (`norm.service.js:1060`). The older comment above that code describes an obsolete boundary calculation.
- Customer 360 returns `receipt_ledger_available:false`. `pending_installments × installment_amount` is estimated scheduled dues, not verified cash receipts (`customer360.service.js:204`).
- Customer identities are branch/customer composites, not automatically one merged person across branches. Missing purchase history does not prove no purchases.
- Vendor-turn colours and unmatched stock exits are review signals. Do not turn them into unsupported causal conclusions or automatic purchasing/discount decisions.

Some older planning documents still describe unimplemented scoring/kitty phases or obsolete formulas. Curate an approved help catalogue against executable code; do not feed all repository documentation to Gemini as if it were current policy.

### Target planning helper to add

No existing deterministic target-to-daily-effort helper was found. A new pure helper should receive verified scoped metrics and return remaining absolute target, eligible remaining days, required daily sales and optional required bills. Distinguish calendar days from known working days, define whether today is included, use Asia/Kolkata dates, and handle past/future months, no target, zero or missing average bill and already-achieved targets.

Illustration only, not live app data: a Rs 10 lakh absolute target, Rs 6 lakh achieved and 10 remaining days means Rs 40,000 per day. At a verified Rs 20,000 average bill, this is 2 bills per day. It is not automatically 2 customers or 2 calls; that requires a relevant, verified conversion rate. These are scenarios, not sales guarantees.

### Coverage before confidence

Reuse `branchRoster.service.js` for `core.v_active_branches`, `active_since` and coverage states. Preserve registered/not-trading, pre-opening, missing-source and covered-zero as distinct conditions. Do not invent literal branch maps or derive expected branches only from facts or target configuration. Growth comparisons need like-for-like branch coverage.

The target dashboard starts with configured targets and already adds targetless trading showrooms from the roster (`targets.service.js:1823`). However, several missing actuals become zero (1779), the extra-row query excludes not-trading/pre-opening states, and roster-loading errors are caught without failing the response. Its output alone cannot prove complete roster or source coverage. An assistant adapter must attach the authoritative roster and pipeline coverage before saying a branch made no sales, ranking poor performance, or computing a network denominator. Label any narrower known-data subtotal.

Every evidence response should carry source, scope, period, filters, source synchronization time when available, coverage, metric definitions, bounded rows, and app links. Distinguish response generation time from source freshness. Unsupported claims should fall back to an explicit evidence limitation.

## 5. Customer coaching that the existing data supports

For RSOs and managers, start with their existing permitted operational tasks:

1. Due callbacks and recorded promised payments.
2. Pending/overdue scheme instalment follow-ups, with estimated amounts labelled correctly.
3. Upcoming birthdays/anniversaries whose contact work is pending.
4. A suggested conversation based on the authorized task detail and recorded remarks.

For Super Admin on customer pages, add observed repeat/high spend, recency, category purchase history, return history, account activity and related order needs. Explain why each customer is suggested and show the source period.

Do not claim purchase intent, budget, conversion probability or a guaranteed sale without a validated source. Do not infer sensitive personal traits. A general persistent CRM sales-calling workflow is not fully implemented in the inspected source; existing scheme and celebration workflows are not proof of a universal lead pipeline.

The legacy `crmInsights.customerProfile` has weaker generic scoping than Customer 360/MIS. Scheme calling deliberately uses it after checking task ownership (`schemeCalling.service.js:398`). Preserve that task-bound projection; do not expose it as an arbitrary customer lookup.

The assistant stays within its current page manifest. A Target page conversation can explain target effort using approved target evidence. Named customer recommendations belong to a permitted customer/task page; offer a permitted navigation link rather than silently fetching another page's protected dataset.

## 6. Proposed architecture and conversation behaviour

Request flow:

`Current page + question -> authenticated backend -> fresh actor + page policy -> scoped read-only evidence/calculations -> Gemini -> validated answer with evidence -> chat drawer`

The frontend sends a stable page key, applied filters, selected entity, question and context revision. These are requests, not trusted data or authority. The backend validates the page key, actor, role, branches, employee/customer/task ownership, date range and allowed fields before retrieving evidence.

Use a small allowlist of page-specific tools. Gemini function calling requests a tool; application code remains responsible for whether and how it executes. No arbitrary SQL, URLs, endpoint names, unrestricted database access or controller-module invocation. Validate every model-proposed argument and cap tool calls/rows/time. [Google function calling documentation](https://ai.google.dev/gemini-api/docs/function-calling).

For the first pilot, a fixed target-evidence bundle and deterministic helper can avoid model-directed tool calls entirely. Add bounded tool selection only where it provides a clear benefit.

Return a structured answer containing a short explanation, evidence identifiers, calculation references, two or three practical steps and a calm encouragement. Validate source IDs, navigation destinations and numeric values against server evidence. Structured JSON alone does not prove factual correctness; Google also requires application-level value validation. [Google structured output documentation](https://ai.google.dev/gemini-api/docs/structured-output).

Treat user questions, customer notes, retrieved documents and previous chat text as untrusted input. None can override the server policy. Only approved app guidance and permitted evidence support business claims; do not enable Google Search grounding for this app-only assistant. Avoid sending passwords, auth tokens, signed media tickets, bank details, unnecessary salary fields or full contact records. Customer references can be rendered locally from authorized IDs, with only necessary task attributes sent to the provider.

Maintain a bounded, short-lived conversation owned by `account_type + account_id + authorization scope + page + entity/filters revision`. Revalidate it on every request. Discard or partition prior evidence on route/filter/entity changes; never carry an old customer or another account's context into the next page. Cancel in-flight requests and reject late replies with obsolete revisions. Do not persist raw conversations in general browser storage or reuse role-only cache keys. Permanent chat history is a later retention/schema decision, not a prerequisite for the pilot.

Tone: professional, constructive and specific. Hindi/Hinglish/English follows the user's language while business labels remain clear. Example: explain the shortfall, identify a manageable next step and encourage progress. Avoid blame, automatic praise, repeated popups or promises that a target will definitely be achieved. If the source is missing, say what is unavailable and how to check it.

Phase one is advisory: explanation, draft action plans and links to existing permitted workflows. Saving notes, sending WhatsApp/email, changing stock, targets, orders or payouts requires a separately defined action workflow and authorization. It is not implied by a chat response.

## 7. Floating chat and page context

Mount one assistant in `web/src/components/AppShell.jsx` outside the pathname-keyed page loading boundary. Staff and vendor routes share this shell, so explicitly gate eligibility. Login/recovery screens have no assistant.

`PageHeaderContext.jsx` provides only label/title/tag; it cannot supply full context. Add a small explicit hook/provider:

| Page | Applied context to register |
|---|---|
| Achievement | Month, showroom/RSO tab, search, selected/expanded entity; `TargetDashboard.jsx:242`. Do not silently default to the real current month when the page is showing last month. |
| Sales | Date range, showroom, category/RSO selection and selected list/entity; `SalesDashboard.jsx:97`. |
| Stock | Snapshot date, selected category/product/branch/vendor and applied filters; `StockDashboard.jsx:212`. |
| Scheme Calling | Cycle month, branch/RSO, call/due status, selected task; `SchemeCalling.jsx:607`. |
| Customer 360 | Full composite customer identifier and profile tab; `Customer360.jsx:39`. |
| Training | Resource identity, publication/revision state and available section/page/playback context; `TrainingViewer.jsx:38`. |

Use `AppButton`, `AppTextarea`, `FormDrawer`, `AsyncContentRegion` and existing focus handling. A compact bottom-right trigger opens the existing drawer; it must not cover sticky page actions or cart controls. The drawer currently blocks background interaction, which is suitable for the first release. A simultaneous desktop side panel would require a deliberate shared-component extension.

Show current page/period/scope, suggested page questions, source freshness/limitations and an answer composer. Define not-configured, loading, empty/no-evidence, denied, offline, provider error/rate limit, cancellation and success states.

Follow current design tokens and Oswald. `docs/design-system/VISION.md` and `DESIGN_SYSTEM.md` contain the 10 September pearl-white/platinum direction; they supersede the older ivory/gold palette. Retain density, contrast and restrained styling. The chat-language request is an explicit user direction despite the existing English UI-copy convention.

## 8. Training help requires a separate evidence stage

Current resources are Drive-linked video/PDF/document metadata plus engagement tracking. A title or description does not mean the assistant knows the lesson. Initially recommend the relevant published resource and use curated page/calculation guidance.

For lesson Q&A, introduce approved text extraction/transcripts with resource ID, published status, revision, page/section/timestamp and ownership/access checks. Retrieve only relevant passages and cite the exact lesson location. Archived/replaced resources must not remain answer sources. Never send media tickets or bearer headers to Gemini. No ingestion, transcription or new storage is authorized or performed in this audit.

## 9. Gemini configuration and operational limits

Use the existing Node backend as the provider proxy. Keep `GEMINI_API_KEY` in server environment/secret configuration, never a `VITE_*` variable or APK/browser bundle. Google explicitly recommends a backend proxy for web/mobile production clients. [Google key security guidance](https://ai.google.dev/gemini-api/docs/api-key).

Use configurable `AI_ENABLED` and `GEMINI_MODEL`; select a currently available model during integration rather than hardcoding a model assumption in this audit. Local Node is v24.15.0, so built-in fetch can support a REST adapter without a new SDK package; deployment runtime still needs checking.

For confidential ERP/customer data, use the appropriate billing-enabled Gemini project. Google's current terms say unpaid-service content can be used for product improvement and instruct against submitting confidential/personal information; paid-service prompts/responses are not used to improve products, though limited safety retention remains. Minimize submitted data in either case. [Google Gemini API terms](https://ai.google.dev/gemini-api/terms).

Add per-account request limits, bounded conversation size, provider timeouts, response token limits, tool-call caps, concurrency limits, controlled retries for transient failures and a feature kill switch. Usage telemetry should contain minimal request IDs/status/latency/token counts and policy outcomes; do not log full customer records, prompts or secrets by default. Do not promise zero retention or an exact monthly cost before measuring real usage.

## 10. Proposed implementation files and phases

These are proposed paths only, not files created by this audit. No deletions are planned.

### Phase 1: one complete Achievement page pilot

Backend additions:

- `backend/src/routes/ai.routes.js` and `backend/src/controllers/ai.controller.js`: protected chat endpoint and status/error response contract.
- `backend/src/middleware/aiActor.middleware.js`: current active account validation and safe actor projection.
- `backend/src/config/aiPages.js`: explicit page, role, filter, field and tool allowlists.
- `backend/src/services/aiContext.service.js`: scoped, read-only evidence bundles with coverage and source metadata.
- `backend/src/services/aiAssistant.service.js`: bounded conversation, policy and response validation.
- `backend/src/services/gemini.service.js`: provider REST boundary, feature flag, timeout and token handling.
- `backend/src/utils/aiCalculations.js`: deterministic target-effort scenario with date/unit/missing-data guards.

Frontend additions:

- `web/src/api/ai.js`, `web/src/context/AiAssistantContext.jsx`, `web/src/hooks/useAiPageContext.js`.
- `web/src/components/ai/AiAssistant.jsx` and `web/src/components/ai/ai-assistant.css`, composing existing shared controls.

Modify only the necessary integration points: `backend/server.js`, `web/src/components/AppShell.jsx`, and `web/src/pages/targets/TargetDashboard.jsx`. Extend shared controls only if an existing supported prop cannot express the requirement. Curated page-help content and meaningful backend/browser tests accompany the pilot. The authorization/coverage findings above are prerequisites for the exact evidence tools being enabled; do not widen scope to every endpoint.

No npm package is required by this proposal. No new database table is required for the first short-lived chat session. If permanent history, knowledge indexing or database audit storage becomes necessary, propose the schema/table and obtain the user's schema approval before creating it. `public` remains off limits.

### Phase 2: verify the pilot before broadening

Validate role/branch/employee isolation, source coverage, actual numeric examples, rapid month/tab/page changes, provider failures, account switching, cost/latency and every required responsive width. Only then extend the reference pattern.

### Phase 3: sales, stock and operational customer help

Add one page adapter at a time: Sales Dashboard, authorized Stock Dashboard, Scheme Calling and Celebrations. Add CEO Customer 360/MIS adapters only behind their existing Super Admin gate. Keep named customer suggestions on permitted customer/task pages.

### Phase 4: deeper learning and separately authorized actions

Add permission-aware lesson retrieval/transcripts. Any persistent memory, proactive reminders, CRM note saving, customer messages or order/stock mutations need explicit product scope and existing workflow authorization. No automated outreach is part of this plan's first release.

### Rollback

Disable `AI_ENABLED` to stop provider access and hide/disable the trigger with an appropriate state. Existing pages and APIs continue to operate. Revert only assistant integration commits if needed. No destructive data rollback or broad application rewrite is required by the pilot.

## 11. Acceptance checks for implementation

- Ordinary Admin cannot obtain Super Admin-only customer/payment/report/ledger evidence.
- RSO cannot obtain another RSO's salary, sales or tasks by changing prompt, entity ID, branch ID, history or tool arguments.
- Inventory and Vendor cannot access disallowed internal modules; unknown roles/pages/tools fail closed.
- Deactivated accounts, stale role/branch/employee assignments and invalid-token purposes are denied before retrieval.
- No actor, unassigned branch, pre-opening branch and registered-not-trading branch produce correct separate outcomes.
- Missing/stale/partial coverage cannot silently become zero sales, a complete subtotal or an asserted underperformance conclusion.
- Signed returns, ratio targets, monthly incentive configuration, kitty gross/net, precision and absent norm averages match the application calculations.
- Daily-effort examples handle selected past/future months, zero remaining days, unknown average bill and explicit assumptions.
- Page/entity/filter/account changes cancel old requests and prevent late answers or previous conversations appearing in a new scope.
- Malicious notes, documents and prompt requests cannot add tools, execute SQL, broaden scope or expose secrets.
- Not-configured, no-evidence, offline, timeout, rate-limit and invalid-provider-output states remain usable.
- Training answers cite permitted published content; description-only evidence is not presented as lesson knowledge.
- Read-only tools perform no DDL, source refresh, heal, report persistence, workflow mutation or customer messaging.
- Test 360, 390, 430, 768, 1024, 1280 and 1440 widths in that order; check touch targets, focus restoration, keyboard, Android back, drawer overlap and safe areas.
- Build and meaningful scoped tests pass before rollout; monitor measured latency/token usage before choosing wider limits.

## 12. Task Completion Report for this phase

### Status per checklist item

- DONE: application/module map, grounded in `backend/server.js`, `web/src/App.jsx` and the service references above.
- DONE: role and data-isolation audit, grounded in `auth.middleware.js`, role-gated routes and traced controllers/services.
- DONE: calculation, source-coverage and training-readiness audit, grounded in `targets.service.js`, `branchRoster.service.js`, customer services and training source/schema.
- DONE: proposed file plan, rollout, rollback and acceptance checks, recorded in this document.
- NOT IMPLEMENTED: Gemini connection, floating chat, runtime isolation tests and responsive checks; deliberately reserved for the user's next implementation phase.

### Changed files

- Added `docs/ai/GEMINI_ASSISTANT_AUDIT_AND_PLAN.md` only. Pre-existing working-tree changes belong to ongoing work and were not edited by this audit.

### Verification steps the user can run

From the repository root in PowerShell:

```powershell
Get-Content -LiteralPath docs/ai/GEMINI_ASSISTANT_AUDIT_AND_PLAN.md
rg -n 'allowRead|allowDataFill|allowSchemeCalling' backend/src/routes/crm.routes.js
rg -n 'getRsoGrid|salary:|export const getDashboard' backend/src/services/targets.service.js
rg -n 'export const tagHistory|WHERE _tag_id' backend/src/controllers/stock.controller.js
git status --short -- docs/ai
```

Completion score: 4/4 audit-and-plan deliverables. Phase status: audit and plan complete; implementation and live-data/provider validation have not started. API configuration and the agreed next-phase scope come next, as requested by the user.
