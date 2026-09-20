UNIFIED MASTER IMPLEMENTATION PROMPT
JEWELLERY ERP + CUSTOMER 360 CRM + SALES INTELLIGENCE + STOCK, NORMS AND ORDER CONTROL

ROLE AND MANDATE

Tum Senior Product Engineer, ERP/CRM Architect, Data Engineer, Backend Engineer, UI/UX Designer aur QA Lead ki combined responsibility ke saath kaam karo.

Existing jewellery application ka complete, integrated improvement implement karna hai. Actual local repository, application, API aur database par kaam karo. Sirf audit, recommendations, cosmetic changes, disconnected components ya mock dashboards banakar mat ruko.

Three connected workstreams:
A. Complete ERP UI/UX + accurate founder/sales dashboards.
B. Customer 360 + calling/follow-ups + customer MIS.
C. Reliable stock + norm-driven vendor ordering + verified receipt reconciliation.

Inhe three disconnected mini-projects mat banao. Same customer, showroom, product, sale, Kitty, payment aur order ke liye shared definitions, permissions and consistent data use hon.

==================================================
1. NON-NEGOTIABLE OUTCOMES AND BOUNDARIES
==================================================

- Entire discovered in-scope ERP par consistent premium, dense, usable interface chahiye—not only dashboard.
- Financial, customer and stock correctness visual polish se pehle aati hai.
- Missing data ko zero, missing norm ko unlimited allowance aur order completion ko stock receipt mat samjho.
- Kitty prominently report ho, but collection aur later invoice sale double-count nahi honi chahiye.
- Every authorized ordering role same backend norm cap obey kare, including admin/super-admin.
- Existing architecture, authentication, working features and uncommitted changes preserve karo.
- Unnecessary framework migration, new microservices, unrelated rewrite or paid dependency bina approval introduce mat karo.
- Existing shared components/services improve karo; parallel inconsistent systems mat banao.
- Production writes, destructive migrations, external calls/messages and deployment require explicit authorization. Development tests external customers/vendors ko contact na karein.
- Customer data/secrets logs, screenshots or commits mein expose mat karo.
- Local backend restart allowed hai; correct project process restart karo, unrelated services terminate mat karo.
- VPS access ko local implementation/testing ka automatic prerequisite mat banao. Local verification aur production deployment separately report karo.
- Normal engineering decisions independently lo. Critical business ambiguity pe code/schema/docs inspect karo; unresolved issue ke liye minimum focused clarification lo while independent work continues.
- Mock/test fixtures clearly isolated hon. Unavailable source/provider ko integrated ya live claim mat karo.

==================================================
2. DISCOVERY, BASELINE AND EXECUTION TRACKER
==================================================

Inspect frontend/backend, database models/migrations, API routes, auth scopes, design system, imports/jobs, tests and local run commands.

Discover all active and role-specific routes:
- Main Dashboard and Sales Dashboard.
- Customer directory/profile, calling, follow-ups and MIS.
- Stock, norms, vendor catalog/uploads, order creation/detail.
- Dispatch, receipt/GRN, verification, transfers and adjustments where present.
- Sales, bills, payments, Kitty, reports and exports.
- Remaining existing forms, settings, nested screens, drawers and modals.

Record actual baseline: runtime/API errors, failed stock loads, layout defects, missing states, query bottlenecks, permission gaps and metric inconsistencies. Guessed root cause ko confirmed mat bolo.

Create/update project documentation without overwriting unrelated files:
- Implementation tracker and screen/role coverage matrix.
- Data relationships and metric dictionary.
- Order/receipt/task lifecycle rules.
- Test/reconciliation evidence and genuine blockers.

Tracker fields:
Module/route | Existing issue | Data/API work | UI work | Priority | Status | Verification.

Track Implemented, Tested, Verified and Blocked separately. Audit ke baad actual code changes karo. Large scope ko phases mein execute karo, silently reduce mat karo.

==================================================
3. SHARED DATA MODEL AND IDENTITY CONTRACT
==================================================

Identify actual source of truth for customers, showrooms, products, invoices/items, receipts/allocations, returns/exchanges, Kitty accounts/installments, calls/tasks, stock, norms, orders and receipts.

Document each relationship:
Source entity/key → target entity/key → cardinality → scope → matching method → coverage → limitations.

Rules:
- Canonical IDs use karo; labels/name-only joins avoid karo.
- Customer ID, customer code and imported external ID distinguish karo; external IDs ke saath source namespace preserve karo.
- Bill number ko globally unique assume mat karo; showroom/year/source scope verify karo.
- Phone/email shared, duplicated or outdated ho sakte hain. Name/phone alone se automatic destructive customer merge mat karo.
- Direct keys first, verified deterministic secondary links next; ambiguous/unmatched records review queue mein rakho.
- Leading zeros in phone/IDs/codes preserve karo.
- Branch aliases and external codes explicitly map karo; missing branch ko default branch assign mat karo.
- Product/category/slab/variant mapping canonical ho; vendor label se guessed match mat karo.
- Multiple line items, receipts and installments ke joins se totals multiply nahi hone chahiye. Aggregate each entity at correct grain before combining.
- Manual link/unlink/merge corrections authorized and audited hon. Source records/history preserve karo.
- Actual coverage expose karo; incomplete history ko full lifetime history mat label karo.

==================================================
4. ONE METRIC DICTIONARY FOR ALL MODULES
==================================================

Har important metric ke liye meaning, formula, source, grain, included statuses, date basis, timezone, showroom attribution, units, returns/cancellation treatment and missing-data handling define karo.

Verify especially:
Total Sales, Diamond, Antique, PJWS, Kitty, Today, MTD, FTD, bill count, targets, achievement, customer balances, conversion, stock and commitments.

FTD and PJWS ka meaning invent mat karo. FTD ko automatically Today/FYTD/YTD mat samjho. Category mapping mutually exclusive hai ya overlapping, verify karo.

FINANCIAL RULES
- Invoice sales, receipts, advances, outstanding, refunds, Kitty collections and redemption distinct concepts hain.
- Kitty collection + later jewellery sale ko blindly Total Sales mein add mat karo.
- Approved business contribution total invoice/net sales se different hai to clearly label and reconcile karo.
- Gross/net sales, discounts, tax, returns, old-gold exchange and adjustments ka consistent treatment ho.
- Old gold received automatically new sales nahi hai.
- Split payments and one receipt allocated across multiple bills support actual allocation model ke according karo.
- Outstanding simplistic subtraction se invent mat karo when ledger/opening balances/credits exist.
- Overall achievement = eligible total actual / eligible total target; showroom percentages ka simple average nahi.
- Missing target != zero target. Zero denominator par misleading percentage nahi.
- Target proration and previous-period comparison approved definitions use karein; elapsed-period comparisons meaningful hon.
- Monetary calculations decimal-safe hon; display rounding calculation precision se separate ho.
- Grams, gross/net weight, diamond carat, purity and pieces clearly distinguish karo.

DATE AND FILTER RULES
- Configured business timezone respect karo; Indian operations default Asia/Kolkata unless existing configuration differs.
- Inclusive date ranges and month/year/midnight boundaries test karo.
- Current balance, selected-period movements and historical as-of balance distinct hon.
- Unsupported historical balance/current snapshot ko selected historical date ka balance mat bolo.
- Cards, tables, drill-downs and exports same metric/scope use karein.
- Har filter ka scope clear ho: transaction date, customer cohort, call due date, receipt date, etc.
- Applied versus draft filter state distinguish karo; stale API response latest selection overwrite na kare.

==================================================
5. SHARED PERMISSIONS AND AUDIT
==================================================

Actual roles discover karo: showroom manager, floor manager, salesperson/agent, vendor, admin, super-admin and others where present.

Separate permissions for viewing/exporting data, creating/editing/cancelling orders, editing norms, customer corrections, task assignment, recording/verifying receipts and stock adjustments.

- Frontend hide/show authorization nahi hai; APIs, exports, direct links and aggregates backend-authorized hon.
- Vendor ownership and showroom/tenant scope enforce karo.
- Restricted customer history totals ko full-business lifetime totals label mat karo.
- Financial records and completed audit history silently mutate mat karo.
- Contact masking, opt-outs, recording access and existing retention policy respect karo.
- Actor, timestamp, reason, before/after state and source reference retain karo for important edits.
- Admin/super-admin status financial integrity ya norm cap bypass karne ka automatic permission nahi hai.

==================================================
6. COMPLETE ERP DESIGN SYSTEM AND FORM QUALITY
==================================================

Direction: pearl-white surfaces, platinum/silver neutrals, subtle diamond-inspired highlights, readable charcoal text, restrained shadows and a single consistent professional font family.

Premium enterprise work tool banao, decorative jewellery website nahi.

Standardize tokens/components:
- Typography, spacing, padding, gaps, radii, borders, shadows and containers.
- Page headers, sections, numeric typography, icons and status badges.
- Buttons, inputs, searchable dropdowns, multi-selects, chips, checkboxes, date/time pickers.
- Tables, pagination, tooltips, drawers, modals and notifications.
- Hover/focus/active/disabled/loading/error states.

No random page-specific styling, excessive gold/gradients, huge empty cards or unreadable density.

TABLES
Stable columns/headers, right-aligned numbers, explicit units, sensible long-text handling, predictable selection/sort/pagination, unclipped menus and no unexplained right-side gaps. Hover se borders/row height/text position jump na kare.

FORMS
Consistent labels/helper/errors; client and server validation; duplicate-submit prevention; API-confirmed success; preserved input on recoverable failure; useful error focus; unsaved-change handling where appropriate.

STATES
Layout-matched skeletons, section/table/button loading, retry, partial-section failure and visible freshness. Empty result, actual zero, missing source and failed request visibly different hon. Half-loaded financial/stock summaries complete dikhne nahi chahiye.

MOBILE / ACCESSIBILITY
Validate 360, 390, 768, 1024, 1440 and 1920 px. Dense readable summaries, useful column prioritization, controlled table scrolling, practical filter drawers, accessible bulk actions and keyboard-safe forms. No endless oversized stacks, tiny tap targets, accidental body overflow or hover-only actions.

Keyboard navigation, visible focus, labels, adequate contrast, non-colour-only statuses, zoom/reflow and reduced-motion behaviour support karo.

Apply across all discovered active pages, not only newly created modules.

==================================================
7. MAIN DASHBOARD AND SALES DASHBOARD
==================================================

Both dashboards same reporting services use karein.

Include:
- Separately labelled Today, MTD and verified FTD metrics.
- Visible applicable date ranges and clear anchoring/reference date.
- Total Sales, Diamond, Antique, PJWS and Kitty breakdown.
- Actual, target, achievement and contribution where valid.
- Relevant quantity/weight and valid comparisons where supported.
- Searchable multi-select showroom filter: single/multiple/all authorized, clear/reset, selected count, long-name support.
- Expandable showroom table: total/category/Kitty sales, targets, achievements and relevant detail/drill-down.

Define empty showroom selection behaviour consistently in UI/API.

Custom range aur fixed-period cards ka behaviour explicit ho. Historical selection ke beech unlabeled current numbers mix mat karo.

Kitty prominent sales/business context mein show ho, but collection, redemption and linked invoice sales separately explained hon.

Overlapping categories/source dimensions add karke fake grand total mat banao. Unclassified records silently drop mat karo.

Summary, showroom totals, drill-down and full exports reconcile hon. Attribution or incomplete coverage difference ho to visible explanation ho.

==================================================
8. CUSTOMER DIRECTORY AND CUSTOMER 360
==================================================

FIRST USABLE CRM DELIVERABLE
Actual linked Customer 360 page banao—not a decorative placeholder.

DIRECTORY
Search by available customer name/ID, phone, email, bill number and Kitty account number. Correct match/profile open ho.

Useful columns/filters:
Showroom/owner, last qualifying purchase, eligible bill count, sales, Kitty status, inactivity bucket, next callback, last outcome and upcoming occasion.

Server-side search/filter/sort/pagination, debouncing and return-to-list state preservation implement karo.

PROFILE HEADER
Identity, canonical ID, permitted contact details, associated showroom(s), assigned owner, customer-created date, first/last qualifying purchase, contact preferences and meaningful segments.

PROFILE SUMMARY
Eligible bill count, defined sales, returns/refunds, average bill value, outstanding receivable, advances/unallocated credit, separate Kitty balances, next callback and overdue tasks.

Lifetime/all-available-history, selected-period and current/as-of figures clearly distinguish karo.

PROFILE SECTIONS
Overview; Bills/Purchases; Payments/Balances; Kitty; Calls/Follow-ups; Activity Timeline; other actually linked records.

BILLS
Bill/date/showroom/status, amount, items/categories, tax/discount/return context, salesperson, payment allocations and linked order/exchange references. Open actual bill details. Historical item snapshots preserve karo if catalog changes/deletes.

KITTY
Multiple accounts per customer; account/plan/status, opening date, schedule, installment amounts, due/paid/overdue amounts, partial/advance payments, modes, expected/actual maturity, closure, redemption and linked bills.

Installment completion actual schedule/allocation se determine karo, not collection divided by installment amount. Benefits/bonus/maturity rules fabricate mat karo.

TIMELINE
Linked purchases, payments, refunds, Kitty events, calls, notes, tasks and existing visits/orders/returns. Event timestamp, actor, source and reference visible ho. Import date ko actual event date mat samjho.

Editable CRM fields aur source-owned financial fields separate hon. Overview fast ho; heavy tab history paginated/lazy-loaded ho.

==================================================
9. PURCHASE INACTIVITY AND OCCASIONS
==================================================

Define qualifying purchase, status, as-of date, scope and returns treatment.

Implement non-overlapping calendar-month buckets:
- Purchased within 3 months.
- 3 to less than 6 months inactive.
- 6 to less than 12 months inactive.
- 12 months or more inactive.
- Never purchased.
- History unknown/incomplete.

Exact threshold boundaries test karo. Calendar months ko blindly 90/180/365 days mat samjho.

Kitty installment, call, profile edit or return entry se last shopping reset nahi ho unless approved definition explicitly requires it.

Birthday, anniversary and recorded occasions support karo: upcoming window, next occurrence, leap-day handling and optional internal follow-up. Partial day/month date ho to fake year mat add karo.

Never-purchased aur insufficient-history contacts ko falsely dormant/new classify mat karo.

==================================================
10. IN-APP CALLING, NOTES AND CALLBACKS
==================================================

Agent workspace aur Customer 360 connected hon; action save hone par both views update hon.

QUEUES
Due/overdue callbacks, thank-you calls, inactivity, occasions, Kitty follow-ups and assigned tasks. Filter by agent, showroom, workflow, due date, outcome and eligibility.

ACTION PANEL
Customer context, contact reason, permitted phone, previous remarks, relevant bill/Kitty, outcome, structured disposition, notes, callback date/time and next action.

Keep separate:
1. Telephony state: initiated/ringing/connected/ended/failed, only with evidence.
2. Business outcome: interested/follow-up/issue/not interested, as applicable.
3. Task state: open/assigned/in-progress/completed/snoozed/cancelled.

Each call attempt separate record: agent, direction/time, provider ID/duration if available, outcome, remarks and linked task/bill/account. New notes previous history overwrite na karein.

Callbacks structured date/time mein store hon; timezone visible ho. Due/overdue, reschedule, reassignment and completion correct hon. Concurrent agents ke duplicate handling ko prevent/detect karo.

TELEPHONY BOUNDARY
Existing provider/API available ho to actual integration karo. Otherwise honest manual logging and supported device dial intent do; live integration completed claim mat karo.

Dial intent != connected call. Duration/recording/success fabricate mat karo.

Provider integration mein webhook authenticity, duplicate/out-of-order events, retries, mapping, permissions and idempotency verify karo. External customer calls/messages only explicitly authorized workflow se hon.

==================================================
11. THANK-YOU AND EVENT-DRIVEN TASKS
==================================================

Sales thank-you task verified finalized/posted sale event se generate ho—not draft, every edit or page refresh.

New Kitty thank-you trigger clarify/verify karo: enrolment/opening, successful conversion or account closure/maturity are different events. “Kitty close karwana” ka meaning guess mat karo.

Task includes customer, source bill/account/event, showroom, owner, reason, configured SLA/due date and outcome history.

- Durable task creation and stable deduplication identity.
- Retry se duplicate task nahi.
- Cancelled/reversed source par pending task policy ke according cancel/review.
- Completed task history preserve.
- Historical import se unintended mass thank-you tasks nahi; backfill explicit and previewable.
- Contact restrictions and overlapping customer tasks surface/respect karo.
- Internal task creation automatic external outreach authorization nahi hai.

==================================================
12. CUSTOMER MIS AND FOUNDER INTELLIGENCE
==================================================

Separate connected reports implement karo.

NEW VS EXISTING SALES
Define new-to-business versus new-to-showroom. First qualifying purchase history selected period ke bahar bhi inspect karo.

Default proposal, subject to verified business rules:
New-in-period = first qualifying purchase within period.
Existing = first qualifying purchase before period.
Unknown = insufficient history.

Customer creation date ko first purchase substitute mat karo. Customer cohort ki all period sales versus first-bill/repeat-bill analysis distinguish karo.

New + existing + unknown/unlinked eligible sales reconcile to scoped eligible sales. Unlinked bill ko automatic unique new customer mat count karo.

CUSTOMER / KITTY MIS
Distinct buyers, bill count, sales, average bill value, repeat purchases, category preference, return/refund trends, payment modes, showroom/agent breakdown; Kitty opening/active/due/overdue/maturity/redemption/linked sales.

CRM MIS
Tasks assigned/completed/overdue, unique contacted customers, attempts, verified connected calls, outcomes, callbacks, thank-you SLA and agent workload. Attempts != unique customers.

FOUNDER VIEW
Where actual data supports: walk-ins, purchase conversion, Kitty enrolment conversion, category contribution, target gap, repeat behaviour, return/cancellation ratios and exchange/old-gold/new-product flows.

Actionable segments should open filtered customers/records. Rules and denominators explicit hon. Fake AI scores, wealth estimates, margin, churn probability or forecast mat add karo.

Post-call purchase association ko proven call-caused revenue mat label karo; attribution window/matching method document karo.

==================================================
13. RECEPTION REGISTER / EXCEL AND OTHER IMPORTS
==================================================

Confirmed walk-in source: Reception register / Excel. Existing source/sample/import inspect karo; unavailable sample ke fields confirmed schema ke roop mein present mat karo.

Define contract: stable visit/deduplication key, visit date/time, showroom, permitted customer reference, outcome, optional bill/Kitty link and import batch/source.

Implement as required:
Column validation/mapping, preview, row errors, imported/rejected counts, duplicate/re-upload handling, history and permissions.

Define visit count versus unique visitor, visit-to-sale attribution window and same-day/later conversion. Kitty enrolment versus existing installment collection separate ho.

Across imports:
- Full snapshot versus incremental update explicit ho.
- Stage/validate before safe publication; failed partial import active complete dataset replace na kare.
- Source timestamps and IDs preserve.
- Re-upload idempotent ho.
- Blank values valid customer data silently overwrite na karein.
- Missing integration show “Source not configured/Unavailable”, not fabricated zero.

==================================================
14. STOCK LOADING, SOURCE OF TRUTH AND DATA HEALTH
==================================================

Actual root cause fix karo: API, mapping, query, pagination, incomplete snapshot, stale sync, permissions or UI handling—evidence ke according.

Identify authoritative ledger/API/snapshot/import and its completeness/freshness contract.

Distinguish on-hand, eligible norm stock, saleable stock, customer-reserved, quarantine/damaged, in-transit and awaiting-posting stock.

Norm capacity kis stock basis par depend karti hai, verify karo. Customer reservation subtract karke new replenishment capacity automatically create mat karo.

Expose useful states:
Ready/complete; confirmed zero; incomplete; stale; unavailable; unmapped branch; unreconciled.

Include as-of time, last successful sync, source/snapshot identity and coverage where available.

- Affected scope ka stock/commitment unknown ho to new ordering block ho; unaffected verified scopes unnecessarily block mat karo.
- Report known subtotal with incomplete-coverage warning; missing branches zero nahi.
- Periodic sync ko true real-time mat label karo.
- Browser cache final ordering authority nahi.
- Current stock selected movement-date filter ka simple sum nahi.

N18 explicitly audit/test karo: master ID, external code, permissions, source coverage, norms and pending-order attribution. Hardcoded guessed branch/alias se problem hide mat karo.

==================================================
15. NORMS, PRODUCT SLABS AND VENDOR MATCHING
==================================================

Actual norm scope define karo from relevant dimensions:
Showroom, product/family, category/subcategory, purity/metal, net/gross-weight slab, diamond-carat slab and applicable variant.

Every dimension blindly mandatory mat banao; actual taxonomy use karo.

- Net vs gross basis explicit.
- Grams vs diamond carat vs pieces distinct.
- Per-piece measurements versus line totals distinct.
- Decimal precision and inclusive/exclusive slab boundaries consistent.
- Boundary product exactly one applicable rule resolve kare.
- Overlap/duplicate ambiguity par approved precedence follow karo or ordering block; arbitrary first row nahi.
- Inherited/fallback norm only explicitly configured ho to valid hai.
- Norm quantity unit stock/order unit se compatible ho; guessed conversion nahi.

NORM MANAGEMENT
Scope/slab, quantity/unit, effective state/date, stock, commitments, allowance, over-norm exposure, matching vendor count and modification history.

Negative values, bad boundaries, duplicates and incompatible units validate karo.

Configured zero norm != missing norm; both ke reasons distinct hon. Norm editing and ordering permissions separate hon.

Norm reduction below existing exposure: report over-norm, block additional ordering, preserve stock/orders. Silently cancel/change records mat karo.

Norm version change fresh capacity pool nahi banata. Remapping mein existing stock, commitments and vendor items reconcile hon; history disappear na ho.

ROW-TO-ORDER JOURNEY
Selected norm row → exact eligible vendor items → visible capacity → selected basket → server validation → order and updated commitment.

Only matching active/eligible uploads show hon. Missing/wrong vendor data unresolved mark karo with corrective action, guessed match nahi.

Catalog design, quantity SKU and unique tagged physical piece distinguish karo. Unique piece double allocation prevent karo; vendor availability only authoritative data se claim karo.

No match, missing norm, exhausted capacity, unavailable stock and permission restriction ke empty/block states separate hon.

==================================================
16. CENTRAL STRICT ORDER-CAPACITY ENGINE
==================================================

For each canonical applicable scope K:
N = Effective valid norm.
S = Authoritative eligible current stock.
C = Active incoming capacity commitments not already represented in S.

Additional allowance A = max(0, N - S - C).
Over-norm exposure E = max(0, S + C - N).

Example: norm 100, stock 70, commitments 20 → additional maximum 10 pcs.

Formula only valid when norm, matching, units and data health valid hain. Otherwise allowance unknown and ordering blocked with exact reason—not zero-as-unknown or unlimited.

COMMITMENTS
Actual lifecycle ke according pending/submitted/sent, confirmed, processing, dispatched/in-transit, partial remainder and completed-but-unverified/unposted quantities include karo. Applicable inbound transfers also include hon without duplicate counting.

Stock reservation and incoming norm commitment separate concepts hain.

Conceptual line obligation:
Committed quantity - finalized cancellation - verified quantity already represented in eligible stock.

Actual quantities/events/references se implement karo. Invalid negative obligations silently clamp karke corruption hide mat karo.

Draft versus persisted pending order distinguish karo. Optional holds explicit identity/expiry use karein; submitted obligations timer se expire nahi honi chahiye.

Safety calculation all live relevant commitments use kare regardless of UI date/vendor/status/search/pagination/agent filter. Record-detail permissions preserve karte hue complete scope capacity enforce karo.

Same scope ki multiple lines/vendors share one allowance. 6 + 6 items with allowance 10 must fail as total 12.

==================================================
17. TRANSACTIONAL ENFORCEMENT AND ALL ORDER PATHS
==================================================

Server-side validation required on create, submit, increase quantity, scope/product change, bulk, import/API, reorder/clone, restore/reopen and every alternate route.

At mutation time:
- Verify current permissions and product eligibility.
- Resolve current norm and reliable stock/commitments.
- Coordinate/lock relevant scopes using actual database-supported transaction/versioning strategy.
- Aggregate requested quantities per scope.
- Re-evaluate capacity.
- Persist order and commitment atomically.

Two simultaneous users stale allowance dekhkar over-order nahi kar sakein. Concurrent norm/stock changes bhi same consistency strategy follow karein; sirf order rows lock karna sufficient assume mat karo. Snapshot/version change par safely revalidate karo. Multi-scope locking deterministic and retries safe hon.

Idempotency protect double-click/timeouts; same key with different payload silently accept mat karo.

Stale request rejection mein current norm, stock, commitments, requested quantity, allowance and reason return karo. Quantity silently reduce karke order place mat karo.

Bulk all-or-nothing versus explicit partial success define karo. Silent partial placements nahi.

Every authorized role same cap obey kare. Force flag/admin endpoint bypass nahi. Norm changes legitimate separately authorized workflow se hon.

==================================================
18. ORDER, CATALOG AND VENDOR REMOVAL WORKFLOWS
==================================================

Distinguish catalog deactivation, vendor-upload draft deletion, order-line cancellation and inventory adjustment. One generic destructive delete sab par apply mat karo.

Support authorized single, multi-select and all-eligible removal across relevant screens.

- Vendor only own permitted records.
- Admin/super-admin existing lifecycle and integrity rules follow karein.
- Before vendor confirmation eligible removal allowed ho.
- Confirmed/invoiced/fulfilled/stock-posted/financial-linked records proper cancellation/reversal workflow use karein.
- Current status mutation time revalidate ho; confirm-versus-remove race safe ho.
- Visible-page selection versus all-matching selection explicit ho.
- Confirmation count/items, ineligible reasons and success/failure/skipped results clear hon.

All eligible active lines actually removed/cancelled and no remaining active/locked lines hon to verified rule ke according order cancel karo; empty active order mat chhodo.

History, original references, amounts, actor, reason and timestamps retain karo. Catalog deletion se historical bills/orders disappear nahi hone chahiye.

Cancellation requested != finalized cancellation. Only finalized eligible unreceived obligation releases commitment. Received stock order deletion se remove nahi hota.

Quantity/scope edit old/new commitments transaction-safely reconcile kare; failed edit original valid state preserve kare.

==================================================
19. RECEIPT, COMPLETION AND STOCK HANDOFF
==================================================

Order/commercial completion, physical arrival, verification and authoritative stock posting separate states ho sakte hain. Existing lifecycle ka explicit transition matrix banao.

“Mark Completed” without verified, stock-reconciled receipt must retain outstanding commitment and appear in an exception queue.

Receipt records identify source order/line, actual branch/product, quantity/unit, weight/carat where applicable, receipt reference/time, verifier and stock-posting reference.

CORRECT HANDOFF
Before: stock 70 + commitment 20 = exposure 90.
After 5 correctly verified and represented in stock: stock 75 + commitment 15 = exposure 90.
Norm 100: allowance remains 10, not 15.

Same quantity permanently double count bhi nahi honi chahiye aur both stock/commitment se disappear bhi nahi honi chahiye.

Separate stock system/delayed sync ho to verification boolean alone commitment release nahi karta. Durable deduplicated reconciliation, stable source references/watermarks and explicit transitional treatment implement karo. Distributed update ko falsely atomic claim mat karo.

Handle partial, wrong product/slab, wrong branch, shortage, excess, quarantine, rejected verification, duplicate events and receipt reversal.

Wrong receipt original obligation automatically fulfill nahi karti. Actual physical excess/discrepancy record karo; norm fit karne ke liye stock truth distort/suppress mat karo. Exception resolution authorized and audited ho.

Returns/replacements: returned quantity and expected replacement obligation distinct hon. Ledger reversal use karo, total direct edit nahi.

Transfers where present: source outbound, in-transit, destination commitment and verified receipt distinguish karo. Source dispatch != destination receipt; global stock duplicate nahi.

==================================================
20. STOCK, NORM AND ORDER INTELLIGENCE
==================================================

NORM COVERAGE
Per branch/product/category/slab: norm, eligible stock, active commitment, completed-unverified remainder, additional allowance, over-norm exposure, vendor match status and data health.

Physical gap = norm - stock.
Orderable allowance = max(0, norm - stock - commitments).
Inhe interchangeable label mat karo.

MOVEMENTS
Opening, verified inward, sales/outward, returns, transfers, adjustments and closing stock. Movement taxonomy and signs defined hon; one event double count nahi.

ORDER / RECEIPT
Pending/sent, confirmed, processing, dispatched, partial, completed-unverified/unposted, cancelled, discrepancy and vendor/showroom ageing.

EXCEPTIONS
Missing/overlapping norms, unmapped stock/vendor uploads/branches, stale snapshots, cap rejections, unmatched receipts and quantity/status inconsistencies. Show impact, reason, age/owner and corrective action where supported.

All metrics drill to actual records. Current stock, historical movement and historical as-of report clearly separate hon.

==================================================
21. API PERFORMANCE, CACHING AND EXPORTS
==================================================

Shared services for identity linking, metrics, stock health, norm resolution, capacity, receipt reconciliation and CRM tasks use/refactor karo according to existing architecture.

- Server-side search/filter/sort/pagination and full-dataset aggregates.
- No browser-wide inventory download for totals.
- No page-only grand totals, N+1 queries, unnecessary API waterfalls or join fan-out.
- Lazy-load heavy detail tabs; independent section failure entire screen block na kare.
- Profile/query evidence ke basis par indexes/caching add karo.
- Cache keys include relevant access scope and filters; mutations invalidate affected profiles, lists, counts, stock and reports.
- Cached allowance final order authorization nahi.
- Actual freshness and measured performance report karo; unsupported scale/speed claims nahi.

EXPORTS
Actual functional full filtered exports; UI reconciliation, correct numeric values, preserved IDs/leading zeros, units, filters, timezone, report/generated/as-of timestamps and coverage warnings.

Apply permissions/masking and spreadsheet formula-injection protection. Empty/error/large-export behaviour handle karo with supported architecture. Inert export buttons mat chhodo.

==================================================
22. MIGRATIONS, LEGACY DATA AND SAFE DELIVERY
==================================================

- Schema changes/backfills reversible or safely recoverable hon as appropriate.
- Dry-run/reconciliation before meaningful legacy changes.
- Idempotent migrations/imports; duplicates visible.
- Historical completed orders automatically received assume mat karo.
- Old unmatched receipts/commitments reviewable hon.
- Existing over-norm positions report karo and new orders block karo; fake balancing entries nahi.
- Historical financial/customer/product references preserve karo.
- Local restart health-check karo; production deployment only authorized environment mein.
- Document setup/configuration/dependency changes and rollback considerations.

==================================================
23. MANDATORY TESTS AND RECONCILIATION
==================================================

Run available lint, typecheck, unit/integration tests, build and browser/E2E checks. Baseline failures versus introduced failures separately report karo.

Independent acceptance fixtures include:

DATA / SALES / CRM
- Dashboard = Sales Dashboard = scoped drill-down = export.
- New + existing + unknown/unlinked sales reconcile.
- Multi-item bills/split payments do not inflate sales or counts.
- Shared phone, duplicate name and repeated scoped bill number do not mislink customers.
- Multiple Kitty accounts, partial installments, redemption and invoice sale do not double count.
- Zero versus missing target/balance; incomplete customer history.
- Exact 3/6/12 calendar-month boundaries and historical classification.
- Call/notes/callback sync, reassignment, overdue completion and concurrent agents.
- Duplicate thank-you events create one task; historical import does not spam tasks.
- Reception Excel re-upload does not duplicate visits.
- Provider absent/failed state is honest; opt-outs and permissions enforced.

STOCK / ORDERS
- Norm 100, stock 70, commitment 20: 10 accepted, 11 rejected.
- Same-scope basket 6+6 rejected when allowance 10.
- Two concurrent requests of 8 with allowance 10: both must not succeed.
- Retry creates one order/commitment only.
- Admin/super-admin and direct API/import/clone routes obey same cap.
- Missing norm, zero norm and unavailable stock have distinct blocking reasons.
- Confirmed complete zero stock remains a valid zero.
- Completion without receipt retains commitment.
- Receipt 5 changes stock 70→75 and commitment 20→15; allowance unchanged.
- Verification before stock sync does not release unsafe capacity.
- Duplicate/out-of-order receipt does not duplicate stock/release.
- Partial cancellation releases only finalized remaining obligation.
- Wrong branch/product receipt does not silently fulfill expected line.
- Norm reduction/remapping preserves commitments and reports over-norm.
- Exact slab boundaries and net/gross/carat units match correctly.
- UI vendor/date/status filters cannot hide commitments from cap.
- N18 and every configured branch have verified mapping/coverage.

UI / SECURITY
- Authorized scope enforced for profiles, aggregates, orders and exports.
- Long text, large amounts, empty/missing/slow/failed data handled.
- All active routes and critical role states visually reviewed.
- Core dashboard, Customer 360, calling, ordering and receipt workflows usable desktop/mobile.
- Actual screenshots/browser evidence where tools allow; sensitive data redacted.

Untested behaviour ko verified mat bolo. Tests ke liye production records alter mat karo.

==================================================
24. EXECUTION ORDER AND PROGRESS DISCIPLINE
==================================================

PHASE 1: Repository audit, baseline, relationships, metric/lifecycle contracts and source/permission gaps.

PHASE 2: Critical correctness first—stock reliability, norm cap/concurrency, receipt commitment integrity, customer linking and financial double-counting fixes. Shared design primitives establish karo.

PHASE 3: First integrated user-facing delivery—Customer 360 plus Main/Sales Dashboard on actual data; norm-to-vendor-to-order path functional ho.

PHASE 4: Calling/callbacks/thank-you tasks; customer MIS; walk-in import; full order/removal/receipt/exception workflows.

PHASE 5: Remaining ERP-wide UI/forms, reports/exports, mobile, data freshness and performance refinement.

PHASE 6: Legacy reconciliation, regression/security tests, evidence, docs and authorized deployment checks.

Dependencies ke according phases overlap/reorder kar sakte ho, but scope silently cut mat karo. Customer 360 ko final cosmetic phase tak postpone mat karo.

Meaningful progress and verified blockers report karo. Tools/context limit aaye to clean checkpoint mein completed work, exact remaining items and next executable step document karo; fake “all done” ya background completion promise mat karo.

==================================================
25. DEFINITION OF DONE AND FINAL HANDOVER
==================================================

DONE MEANS
- All discovered in-scope active pages reviewed and consistently improved.
- Main/Sales/Customer/Stock dashboards use correct, documented and reconciled metrics.
- Customer 360 actual related data, Kitty, calls and follow-ups connect karta hai.
- Missing/ambiguous data honestly surfaced hai.
- Every ordering path/role enforces norm cap under concurrency.
- Completion cannot release unreceived/unposted commitment.
- Receipt/cancellation/transfer changes preserve traceable stock truth.
- Exports, permissions, forms and desktop/mobile workflows verified hain.
- Available checks run hain; genuine blockers separately identified hain.

A component created != a feature completed.
Button disabled != backend enforcement.
Order completed != receipt verified.
Empty API response != confirmed zero stock.
Page loaded != metrics reconciled.

FINAL RESPONSE PROVIDE:
1. Actual implementation summary and root causes fixed.
2. Module matrix: frontend, API/data, permissions, desktop/mobile, tests and status.
3. Shared relationship map and metric definitions.
4. Order/receipt/CRM task lifecycle summary and critical business decisions.
5. Important files, API/schema/migration/config changes and setup/rollback notes.
6. Actual commands run, pass/fail results, quantity/financial reconciliation and available screenshots.
7. Exact remaining blockers, impact, completed workaround and minimum required input; local vs production verification separate.

No hidden core TODOs, mock live data, fabricated test results or unsupported completion claims.

FINAL INSTRUCTION

Ab existing local repository, API and database inspect karke actual implementation start karo.

Build one coherent jewellery operating system:
Premium consistent ERP experience;
trustworthy founder and customer intelligence;
complete Customer 360 and operational CRM;
reliable stock and strictly norm-controlled ordering;
verified receipt reconciliation and traceable history.

Correctness → shared foundations → integrated workflows → complete UI coverage → verified delivery.
