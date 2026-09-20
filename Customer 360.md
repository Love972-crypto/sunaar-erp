MASTER IMPLEMENTATION BRIEF
Jewellery Customer 360 CRM + Calling Workspace + Customer Sales Intelligence

ROLE

Tum is project par Senior Product Engineer, CRM Architect, Data Engineer, UI/UX Designer aur QA Lead ki combined responsibility ke saath kaam karo.

Existing jewellery ERP/application ke andar a complete, integrated Customer 360 CRM aur customer-level sales intelligence system implement karna hai.

Sirf customer details ka ek attractive page nahi banana. Customer ki identity, purchases, bills, payments, Kitty accounts, occasions, communication history aur follow-up actions ko accurately connect karke an operational CRM banana hai.

Existing local application + actual API + actual database structure par kaam karo.

Mujhe suggestions-only response, disconnected prototype, mock dashboard ya implementation plan dekar ruk jaana acceptable nahi hai.

==================================================
1. PRIMARY OBJECTIVE AND SCOPE
==================================================

System se business team ko ek customer ke baare mein clearly pata chalna chahiye:

- Customer kaun hai aur kis showroom/team se associated hai?
- Usne kab, kya aur kitna purchase kiya?
- Kitne valid bills hain?
- Payments kaise hui aur outstanding/advance kya hai?
- Kitty accounts, collections, installments aur maturity ka status kya hai?
- Last shopping kab hui?
- Birthday, anniversary ya next relevant occasion kab hai?
- Last call kisne ki, kya outcome tha aur next action kya hai?
- Customer ko ab contact karna chahiye, kis reason se aur kis agent ko?
- Customer new hai, existing hai, repeat buyer hai ya purchase-inactive hai?
- Customer-level activity ka showroom aur overall business performance par kya contribution hai?

Main deliverables:

1. Searchable Customer Directory.
2. Complete Customer 360 Profile.
3. Integrated CRM Calling and Follow-up Workspace.
4. Thank-you and event-driven task workflows.
5. Customer-level MIS and Sales Intelligence.
6. Reliable customer-to-transaction data linking.
7. Premium, dense, responsive enterprise UX.
8. Verified calculations, permissions and audit history.

Scope existing application mein integrated functionality hai.

Unrelated ERP modules ko unnecessarily rewrite mat karo. Existing shared design system available ho to usko reuse/improve karo, parallel inconsistent CRM theme mat banao.

==================================================
2. NON-NEGOTIABLE WORKING RULES
==================================================

- Existing repository, database schema, API contracts aur business rules inspect karke implement karo.
- Framework, database, table names, customer identifiers ya relationships assume mat karo.
- Actual local application aur API run karke integrated behaviour verify karo.
- Existing working features, authentication aur permissions preserve karo.
- Existing uncommitted changes inspect karo; unrelated work overwrite/reset mat karo.
- Production data, production services aur destructive operations ko explicit authorization ke bina touch mat karo.
- Customer financial records ko CRM numbers match karne ke liye silently modify mat karo.
- Hardcoded data aur mock APIs ko finished functionality mat bolo.
- New paid CRM, telephony, AI service ya recurring dependency bina approval add mat karo.
- Secrets, tokens aur sensitive customer data logs/screenshots mein expose mat karo.
- Normal implementation decisions independently lo.
- Business-critical ambiguity pe pehle code, schema, documentation aur existing behaviour inspect karo.
- Sirf genuinely unresolved business definition/access issue ke liye focused clarification maango; independent work continue rakho.
- Missing tools, inaccessible database ya unavailable provider ko pretend mat karo.
- “Implemented”, “tested” aur “verified” ko alag statuses samjho.

==================================================
3. REPOSITORY AND DATA DISCOVERY
==================================================

Sabse pehle actual system inventory banao:

APPLICATION
- Existing customer screens and routes.
- Existing CRM/calling screens.
- Customer search components.
- Sales and bill detail pages.
- Payment/receipt screens.
- Kitty/account/installment screens.
- Reception/visit records, if already available.
- Reports, exports and customer-related imports.
- Existing role-specific workflows.

BACKEND
- Customer master.
- Sales/invoices and line items.
- Orders and order items.
- Receipts, payments and payment allocations.
- Returns, refunds, credit notes and exchange records.
- Kitty accounts, plans, schedules, collections and redemptions.
- Call records, notes, tasks and callbacks.
- Showrooms, employees, owners and access scopes.
- Other genuinely existing customer-linked entities.

Har discovered entity ke liye verify karo:
- Primary key.
- Business/display identifier.
- Customer reference.
- Showroom/tenant scope.
- Relevant dates.
- Status lifecycle.
- Soft-delete/archive behaviour.
- Source of truth.
- Existing indexes and API coverage.

Agar expected table/entity exist nahi karti, clearly mark karo. Fictional schema assume karke frontend mat banao.

Maintain:
Module/Entity | Current state | Required work | Dependencies | Status | Verification

==================================================
4. CUSTOMER DATA-LINKING CONTRACT
==================================================

Customer 360 ki foundation reliable linking hai. Galat customer ke transactions attach karna, missing data dikhane se zyada serious defect hai.

Ek relationship map/document banao:

Source entity
→ Source key
→ Target entity/key
→ Relationship type
→ Scope
→ Matching method
→ Coverage
→ Known limitations

Examples only; actual schema verify karna mandatory hai:

Customer
→ Bills
→ Bill items
→ Payment allocations
→ Receipts

Customer
→ Kitty accounts
→ Installments
→ Collections
→ Redemption/closure events

Customer
→ Call records
→ Notes
→ Tasks
→ Callbacks

Customer
→ Orders / returns / exchange / visits
where such entities actually exist.

IDENTITY RULES

- Canonical customer identifier identify karo.
- Customer code, internal ID aur external/import ID ko distinguish karo.
- Multi-source IDs ke saath source namespace preserve karo.
- Bill number ko globally unique assume mat karo; showroom/financial-year/source scope inspect karo.
- IDs, phone numbers aur bill codes ke leading zeros preserve karo.

MATCHING PRIORITY

1. Explicit foreign keys / canonical IDs.
2. Verified deterministic secondary relationships.
3. Review-required candidate matches.

Customer name alone se transactions attach mat karo.

Phone/email ko automatically perfect identity key mat samjho:
- Shared family numbers ho sakte hain.
- Duplicate contacts ho sakte hain.
- Country-code/format differences ho sakte hain.
- Old/imported records incomplete ho sakte hain.

Normalize safely, but ambiguous records auto-merge mat karo.

MISSING / DUPLICATE LINKS

- Unmatched records count/report karo.
- Ambiguous matches ko review queue mein rakho.
- Conflicting identifiers surface karo.
- Incorrect relationships silently invent mat karo.
- Any manual link/unlink/merge action permission-controlled aur audited ho.
- Automatic destructive customer merge mat karo.
- Existing source IDs aur transaction history preserve karo.

Join cardinality validate karo. Multiple bill items aur payment rows ke join se invoice totals multiply nahi hone chahiye.

Coverage report mein show karo:
- Directly linked records.
- Verified secondary-linked records.
- Unmatched records.
- Ambiguous records.

Profile completeness ko actual source coverage ke according represent karo.

==================================================
5. CUSTOMER DIRECTORY AND QUICK LOOKUP
==================================================

Customer Directory daily operations ka starting point ho.

Search support, actual available fields ke according:
- Customer name.
- Customer ID/code.
- Phone.
- Email.
- Bill number.
- Kitty account number.

Bill/Kitty search se correct customer profile ya clear matching results open hon.

DIRECTORY COLUMNS

- Customer identity.
- Masked/permitted contact details.
- Associated showroom/owner.
- Last qualifying purchase date.
- Bill count.
- Sales amount, with defined scope.
- Kitty status.
- Purchase-inactivity bucket.
- Next callback.
- Last call outcome.
- Relevant occasion indicator.

FILTERS

- Showroom multi-select.
- Customer owner/assigned agent.
- New/existing/unknown classification.
- Purchase-inactivity bucket.
- Kitty status.
- Due/overdue callback.
- Call outcome.
- Birthday/anniversary window.
- Other verified useful attributes.

Implement:
- Server-side search/filter/sort/pagination.
- Debounced search.
- Predictable clear/reset.
- Clear applied-filter state.
- Empty versus failed result distinction.
- Preserve list state when returning from a profile.
- Stable row identity and predictable selection.

Unlinked invoices ko automatically separate new customers mat count karo.

==================================================
6. CUSTOMER 360 PROFILE — FIRST USABLE DELIVERABLE
==================================================

Customer Profile ko business workflow ke according structure karo.

A. IDENTITY HEADER

Show available, permitted information:
- Customer name.
- Customer ID/code.
- Primary and alternate contacts.
- Email.
- City/address at appropriate privacy level.
- Associated showroom(s).
- Assigned relationship owner/agent.
- Customer creation date.
- First qualifying purchase date.
- Last qualifying purchase date.
- Contact preference/opt-out state.
- Relevant status and segment labels.

Customer creation date aur first purchase date same assume mat karo.

Editable CRM fields aur source-system-owned fields clearly distinguish karo.

B. SUMMARY METRICS

Clearly labelled metrics:
- Eligible bill count.
- Sales amount on the verified gross/net basis.
- Returns/refunds separately.
- Average bill value.
- Last bill date and amount.
- Customer receivable/outstanding.
- Customer advance/unallocated credit.
- Kitty accounts and Kitty collection balance, separately.
- Next callback and overdue action count.

Lifetime, selected-period aur current/as-of metrics visually distinguish karo.

“All available history” ko “lifetime” mat bolo jab source incomplete ho.

C. PROFILE SECTIONS / TABS

Use sensible grouping such as:
- Overview.
- Bills and Purchases.
- Payments and Balances.
- Kitty.
- Calls and Follow-ups.
- Activity Timeline.
- Other Related Records, where available.

Har tab ko simultaneously heavy queries se load mat karo. Overview fast ho; deeper records progressively load hon.

D. BILLS AND PURCHASES

Show:
- Bill number and internal reference.
- Date.
- Showroom.
- Bill status.
- Amount.
- Relevant tax/discount/return context.
- Product/category details.
- Salesperson, where available.
- Payment summary.
- Linked return/exchange/order references.

Bill click karne par actual existing bill detail open ho.

Historical product descriptions invoice snapshots se preserve karo where supported; deleted/renamed catalog item se old bill context disappear nahi hona chahiye.

E. ACTIVITY TIMELINE

Actual linked events:
- Customer creation/update.
- Purchase.
- Payment/refund.
- Kitty opening/collection/redemption/maturity.
- Call attempt and outcome.
- Note.
- Callback/task.
- Relevant visit/order/return event.

Har event ke saath:
- Event date/time.
- Event type.
- Source/reference.
- Responsible user, where applicable.
- Relevant amount/status.
- Detail navigation.

Event date aur import date ko confuse mat karo.

==================================================
7. FINANCIAL AND KITTY METRIC CONTRACT
==================================================

Har monetary metric ke liye document karo:
- Source.
- Formula.
- Included/excluded statuses.
- Date basis.
- Currency.
- Showroom attribution.
- Return/cancellation treatment.
- Null/missing handling.
- Drill-down reconciliation.

A. SALES VERSUS PAYMENTS

These are different concepts:
- Invoice sales.
- Receipts/collections.
- Outstanding receivables.
- Advances/unallocated receipts.
- Refunds/credits.
- Kitty collections.
- Kitty redemption against a sale.

Inhe ek misleading “Total Amount” mein combine mat karo.

A receipt multiple bills mein allocated ho sakta hai.
Ek bill multiple receipts/payment modes se settled ho sakta hai.

Actual allocation model follow karo. Bill rows ke saath receipts blindly join/sum mat karo.

Outstanding ko simplistic formula se invent mat karo jab opening balances, credit notes, allocations ya adjustments exist karte hon.

Historical date range ke saath current balance ko “balance as of selected date” label mat karo. Historical balance tabhi calculate karo jab actual ledger/data support kare.

B. KITTY DETAILS

One customer ke multiple accounts support karo.

Per account:
- Account number.
- Plan name.
- Opening date.
- Status.
- Installment amount/schedule.
- Expected maturity date.
- Actual maturity/closure date, where available.
- Due, paid and overdue installments.
- Due, collected and overdue amounts.
- Individual payment dates and modes.
- Partial/advance payments.
- Adjustments/benefits, only if stored and applicable.
- Redemption and linked bill references.
- Account history.

Installment completion actual schedule/allocation se determine karo, sirf total collection divide karke nahi.

C. DOUBLE-COUNTING PREVENTION

Kitty collection aur later Kitty-funded jewellery purchase ko automatically same sales total mein add mat karo.

Clearly separate:
- Kitty collections.
- Kitty-linked invoice sales.
- Kitty redemption.
- Any approved business contribution metric.

Account balance customer advance/liability hai ya koi business-defined balance—actual contract verify karo.

Maturity rules, benefits, interest, bonus ya discounts invent mat karo.

D. PRESENTATION

- Currency and units explicit hon.
- Calculation precision aur display rounding separate hon.
- Missing data = “Unavailable”/“—”, not fake zero.
- Zero denominator par misleading percentage mat dikhao.
- Gross/net weight, grams, diamond carats and purity distinguish karo wherever shown.

==================================================
8. PURCHASE-INACTIVITY AND OCCASION INTELLIGENCE
==================================================

A. “NO-SHOPPING” TRACKING

3, 6 and 12 calendar-month thresholds support karo.

Define:
- Qualifying purchase event.
- Relevant purchase status.
- Reference/as-of date.
- Organisation/showroom scope.
- Return/cancellation treatment.

Useful non-overlapping buckets:
- Purchased within 3 months.
- 3 to less than 6 months inactive.
- 6 to less than 12 months inactive.
- 12 months or more inactive.
- Never purchased.
- Purchase history unknown.

Threshold boundaries explicitly implement and test karo.

Calendar months ko blindly 90/180/365 days mat samjho.

Kitty installment, call, profile edit ya return entry se “last shopping” reset nahi honi chahiye unless an explicitly approved definition says otherwise.

“Never purchased” ko “12 months inactive” mat mark karo.

Insufficient imported history ho to confidently dormant/new classification mat fabricate karo.

B. OCCASIONS

Support existing:
- Birthday.
- Anniversary.
- Other manually recorded relevant occasions.

Implement:
- Upcoming occasion filters.
- Next occurrence.
- Optional internal follow-up task.
- Customer timezone/business timezone behaviour.
- Leap-day handling.
- Missing/partial date support where appropriate.

Only day/month available ho to fake birth year mat add karo.

Occasion source aur manual edits traceable hon.

==================================================
9. INTEGRATED CRM CALLING WORKSPACE
==================================================

Calling workflow app ke andar operationally complete hona chahiye.

Agent ko repeatedly customer list, profile, notes aur separate calling page ke beech context lose nahi karna chahiye.

A. CALL QUEUES

Support:
- Due callbacks.
- Overdue callbacks.
- Thank-you calls.
- Purchase-inactivity follow-ups.
- Birthday/anniversary calls.
- Relevant Kitty follow-ups.
- Assigned customers/tasks.

Filters:
- Agent/owner.
- Showroom.
- Queue/workflow.
- Due date.
- Task status.
- Call outcome.
- Contact eligibility.

B. CALL ACTION PANEL

Provide:
- Customer quick summary.
- Reason for contact.
- Permitted contact number.
- Previous remarks/calls.
- Relevant bill/Kitty context.
- Call outcome.
- Structured business disposition.
- Remarks.
- Callback date/time.
- Next action.
- Assignment/escalation where permitted.

Profile se saved action call workspace mein immediately reflect ho, aur vice versa.

C. SEPARATE THREE DIFFERENT STATES

1. Telephony state:
   Initiated, ringing, connected, ended, failed—only when provider evidence exists.

2. Business outcome:
   Interested, follow-up needed, not interested, issue reported, etc.

3. Task state:
   Open, assigned, in progress, completed, snoozed, cancelled, etc.

Inhe ek overloaded “Status” field mein merge mat karo.

Actual allowed states existing conventions ke according define karo.

D. CALL HISTORY

Store:
- Customer.
- Agent.
- Direction.
- Attempt timestamp.
- Provider call ID, if available.
- Actual duration, if available.
- Technical call state.
- Business outcome.
- Remarks.
- Related bill/Kitty/task reference.
- Callback/next action.

Each attempt separate record ho. New note se previous remark overwrite mat karo.

Authorized corrections audit trail retain karein.

E. CALLBACKS

- Callback structured date/time field ho, sirf free-text remark nahi.
- Local time/timezone clear ho.
- Past-date mistakes validate karo.
- Due/overdue status actual due time se derive ho.
- Completed callback remaining overdue queue mein na rahe.
- Reassignment/rescheduling history retain ho.
- Simultaneous agents ek task ko unknowingly duplicate-handle na karein.

F. TELEPHONY INTEGRATION BOUNDARY

Core requirement:
Integrated call management, outcomes, remarks, history and callbacks.

Actual live dialling:
Existing connected provider/SDK/API available ho to integrate karo.

Provider absent ho:
- Honest manual call logging support karo.
- Device dial action available ho to clearly label karo.
- Provider integration seam/adapter prepare karo where useful.
- Browser dial intent ko “connected call” mat mark karo.
- Call duration, recording ya success fabricate mat karo.
- Manual logging ko completed live telephony integration mat bolo.

Provider integration ho to:
- Webhook authenticity.
- Duplicate/out-of-order events.
- Retry behaviour.
- Customer/call mapping.
- Recording access controls.
- Provider failure states.
- Idempotent processing.
verify karo.

==================================================
10. THANK-YOU AND EVENT-DRIVEN FOLLOW-UP WORKFLOWS
==================================================

Implement durable, configurable internal tasks.

A. SALES THANK-YOU CALL

Trigger actual approved sale event se ho:
- Valid finalized/posted sale, according to existing lifecycle.
- Not draft creation.
- Not every invoice edit.
- Not every dashboard refresh.

Task should include:
- Customer.
- Source bill.
- Showroom.
- Assigned agent/team.
- Reason.
- Due date based on configured SLA.
- Completion/outcome history.

B. NEW KITTY THANK-YOU CALL

“New Kitty close karwana” ka business meaning verify karo.

It may refer to:
- Successfully enrolling/opening a new account.
- Completing a conversion/deal.
- Account maturity/closure.

In meanings ko silently interchange mat karo.

Approved trigger ko correctly named workflow se connect karo.

C. TASK INTEGRITY

- Same source event ke retries se duplicate task na bane.
- Reliable event identifier/deduplication key use karo.
- Task generation atomic/durable ho where needed.
- Reversed/cancelled transaction se linked pending task cancel/review ho according to policy.
- Completed task history erase mat karo.
- Historical data import se automatically thousands of old thank-you tasks create mat karo.
- Historical backfill explicit, previewable and separately controlled ho.
- Contact opt-out/restrictions respect karo.
- Multiple queues mein same customer ke overlapping tasks clearly surface karo.

Internal task creation ka matlab automatic external call/message authorization nahi hai.

Actual calls/messages only explicitly configured and authorized workflow se initiate hon.

==================================================
11. CUSTOMER-LEVEL MIS AND SALES INTELLIGENCE
==================================================

Separate Customer MIS area implement karo, with drill-downs.

A. NEW VERSUS EXISTING CUSTOMER SALES

Definition first establish karo.

Recommended reporting model, subject to verified business rules:

- New-in-period customer:
  First qualifying purchase selected period mein hui.

- Existing customer:
  First qualifying purchase period start se pehle hui.

- Unknown:
  Available history se confidently classify nahi kar sakte.

Customer master creation date ko first purchase ka substitute mat banao.

Clearly distinguish:
- New to business.
- New to selected showroom.

Selected date filter lagane se pehle first purchase history determine karo; otherwise old buyers incorrectly “new” ban sakte hain.

Define whether:
- Period cohort ke customer ki all period sales new/existing bucket mein jayengi,
or
- Only first bill versus repeat bills classify honge.

Customer cohort aur bill type ko confuse mat karo. UI labels selected method accurately explain karein.

Reports include:
- Distinct purchasing customers.
- New/existing/unknown customers.
- Bill counts.
- Sales amounts.
- Average bill value.
- Repeat purchase behaviour.
- Showroom breakdown.

Reconciliation:
New + Existing + Unknown/Unlinked eligible sales = scoped eligible sales total.

Unlinked bill ko automatically unique new customer mat count karo.

B. KITTY MIS

Where source supports:
- New accounts opened.
- Active accounts.
- Collections.
- Due/overdue installments and amounts.
- Upcoming maturities.
- Matured/closed accounts.
- Redemptions.
- Linked jewellery sales.
- Showroom/customer/agent breakdown.

Collections aur invoice sales separately label karo.

C. BILL AND PURCHASE ANALYTICS

- Eligible sales and bill count.
- Distinct purchasing customers.
- Average bill value.
- Repeat-purchase frequency.
- Category preference based on actual purchases.
- Return/refund trends.
- Payment-mode analysis.
- Showroom and salesperson breakdown where reliable.

Category contribution overlap rules verify karo.

D. CRM OPERATIONS MIS

- Assigned tasks.
- Completed and overdue tasks.
- Unique customers contacted.
- Call attempts.
- Connected calls, only with trustworthy evidence.
- Outcomes.
- Callbacks scheduled/completed.
- Thank-you task SLA completion.
- Agent workload.
- Queue-wise performance.

Attempt count aur unique customers contacted ko same metric mat bolo.

E. ACTIONABLE CUSTOMER SEGMENTS

Verified data ke basis par:
- Purchase-inactive customers.
- Repeat buyers.
- High purchase-value customers using a transparent rule.
- Never-purchased contacts.
- Kitty accounts needing follow-up.
- Upcoming occasions.
- Missed/overdue callbacks.

Har segment se actual filtered customer list open ho.

Opaque “AI score”, predicted wealth, fake churn probability ya unsupported lifetime-value forecast mat add karo.

Post-call sale ko automatically “call caused revenue” mat label karo.
Attribution window and matching method documented hon; association aur proven causal uplift distinguish karo.

==================================================
12. FILTERS, DRILL-DOWNS AND EXPORTS
==================================================

Consistent reporting controls:
- Date range/presets.
- Showroom multi-select with search.
- Customer classification.
- Agent/owner.
- Kitty state.
- Call/task state.
- Relevant category filters.

Define whether filters apply to:
- Transactions.
- Customer cohort.
- Calls/tasks.
- Profile history.

Ek filter silently unrelated date field par apply mat karo.

BEHAVIOUR
- Applied filters visible hon.
- Reset predictable ho.
- Filter state relevant navigation ke across preserve ho.
- Rapid changes par stale API response latest data overwrite na kare.
- Cards, charts, tables and exports same applied scope use karein.
- Metric click corresponding records khole.

EXPORTS
- Actual functional export implement karo.
- Full filtered dataset export ho, only visible page nahi.
- UI and export totals reconcile hon.
- Report name, filters, date basis, timezone and generated timestamp include hon.
- Numbers numeric cells/values rahen where format supports.
- IDs/phones ka formatting preserve ho.
- Sensitive fields permission-controlled hon.
- Spreadsheet formula injection handle karo.
- Large exports supported architecture ke according process hon.
- Failure/empty states clear hon.

==================================================
13. PREMIUM ENTERPRISE UI/UX
==================================================

Visual direction:
- Pearl white.
- Platinum/silver neutrals.
- Subtle diamond-inspired accents.
- Clear charcoal text.
- Restrained shadows.
- Consistent professional typography.
- Compact, readable operational density.

Jewellery luxury website nahi; premium enterprise work tool banana hai.

CUSTOMER PROFILE LAYOUT
- Clear identity header.
- Compact summary strip.
- Obvious primary actions.
- Well-grouped tabs/sections.
- Transaction detail without clutter.
- Important balances and next action immediately visible.

Avoid:
- Huge empty cards.
- Too many competing colours.
- Tiny text.
- Deeply nested modals.
- Decorative animation.
- Long mobile stacks of redundant cards.

STANDARDIZE
- Inputs and searchable dropdowns.
- Multi-selects and chips.
- Date/time pickers.
- Buttons and menus.
- Tables/pagination.
- Checkboxes.
- Tooltips.
- Drawers/modals.
- Validation and notifications.

STATES
- Layout-matched loading skeletons.
- Section-level retry.
- Table-level refresh state.
- Submission loading.
- Empty versus missing-source versus error states.
- Stale/refreshed data indication where needed.

Do not show half-loaded financial summaries as complete.

RESPONSIVE
Validate representative widths:
360, 390, 768, 1024, 1440 and 1920 px.

Mobile mein:
- Usable compact summary.
- Practical filters.
- Prioritized columns.
- Controlled table scrolling.
- Accessible call/remark/callback actions.
- Keyboard-safe forms.
- No accidental body overflow.
- No hover-only critical interaction.

Accessibility:
- Keyboard navigation.
- Visible focus.
- Labels.
- Adequate contrast.
- Non-colour status indicators.
- Readable zoom/reflow.
- Suitable touch targets.

==================================================
14. BACKEND, PERFORMANCE AND DATA FRESHNESS
==================================================

Actual architecture ke according:
- Customer summary/detail endpoints.
- Paginated related-record endpoints.
- Centralized metric services.
- Call/task mutation endpoints.
- Filtered MIS aggregates.
- Export endpoints/jobs where appropriate.

Names/examples ko existing route conventions ke saath adapt karo.

RULES
- Full dataset aggregates backend par calculate karo.
- Table page ko total business figure mat banao.
- Different entities ko separately aggregate karke combine karo to avoid join fan-out.
- Profile ke all tabs eagerly fetch mat karo.
- N+1 queries avoid karo.
- Search and filtering suitable indexes/query plans use karein.
- Existing caching invalidation strategy respect karo.
- Cache key mein relevant tenant/access scope/filter dimensions hon.
- New sale/payment/Kitty/call update ke baad affected data refresh ho.
- Read models/pre-aggregates use karo to freshness timestamp and refresh behaviour clear ho.
- Slow sections entire profile unnecessarily block na karein.

Actual dataset/environment par performance measure karo.
Unsupported speed or scale claims mat karo.

Imports existing hon to:
- Stable identifiers.
- Deduplication.
- Row-level validation.
- Re-upload safety.
- Reconciliation.
- Source timestamp preservation.
- No blank-field overwrite of valid customer data without an approved rule.
verify karo.

==================================================
15. SECURITY, PRIVACY AND RECORD INTEGRITY
==================================================

Existing role model verify karke enforce karo.

- Agent only permitted customers/tasks access kare.
- Manager authorized showroom/team scope access kare.
- Founder/admin scope actual permissions se derive ho.
- Frontend hide/show alone authorization nahi hai.
- APIs, exports, direct links and aggregates sab backend-authorized hon.
- Unauthorized related transactions timeline/profile totals se leak na hon.
- Restricted-scope total ko full-business lifetime total label mat karo.
- Phone/email masking role/configuration ke according ho.
- Notes and recordings access-controlled hon.
- Contact preferences/opt-outs maintained hon.
- Sensitive financial/profile edits separately permission-controlled hon.
- Customer linking/merge corrections audited hon.
- Existing retention/privacy policies follow hon.

CRM feature ke liye unnecessary identity documents, card details ya unrelated sensitive attributes collect mat karo.

Profile/CRM edits se finalized bills, payment ledgers ya Kitty financial history silently mutate nahi honi chahiye.

==================================================
16. TESTING AND ACCEPTANCE CASES
==================================================

Project-supported lint, typecheck, unit, integration, build and browser tests run karo.

At minimum verify:

IDENTITY / LINKING
- One customer, multiple bills and Kitty accounts.
- Shared phone number across two customers.
- Duplicate customer names.
- Missing customer foreign key.
- Repeated bill number across different scopes.
- Unmatched and ambiguous imports.
- Cross-showroom access restrictions.

FINANCIAL
- Multiple bill lines and payments without inflated bill count/sales.
- Split payment modes.
- One receipt allocated to multiple bills.
- Unallocated advance.
- Returns/refunds/credits.
- Cancelled/draft exclusion.
- Kitty collection versus redemption versus invoice sale.
- Partial/advance installments.
- Missing versus zero balances.

INACTIVITY / COHORTS
- Exact 3/6/12 calendar-month boundaries.
- Never-purchased customers.
- Incomplete history.
- Customer created recently but imported purchases are older.
- Existing business customer first buying at a different showroom.
- Historical as-of filtering.

CALLING / TASKS
- Save outcome and remarks.
- Schedule/reschedule callback.
- Due/overdue/completed transitions.
- Multiple call attempts.
- Reassignment.
- Simultaneous agent actions.
- Provider absent/manual logging.
- Duplicate/out-of-order provider events, where integrated.
- Restricted contact handling.
- Duplicate thank-you event prevention.
- Historical import does not trigger unintended mass tasks.

REPORTING
- Profile = linked transaction details.
- MIS = filtered drill-down.
- Export = full filtered dataset.
- New/existing/unknown reconciliation.
- Unique customer counts versus call/bill counts.
- Same metric and same scope produce consistent totals.

UI
- Long names/IDs.
- Large amounts.
- Empty customer history.
- Slow/failed requests.
- Stale filter response.
- All major profile tabs.
- Desktop/mobile calling workflow.
- Form validation and unsaved input preservation.

Actual screenshots/browser evidence available ho to capture karo.
Untested behaviour ko verified mat bolo.

==================================================
17. EXECUTION ORDER
==================================================

PHASE 1 — Discovery and contracts
- Repository/data audit.
- Relationship map.
- Metric definitions.
- Existing permissions and source gaps.

PHASE 2 — First working Customer 360 slice
- Directory/search.
- Identity header.
- Real linked bills.
- Payments/balances.
- Kitty detail.
- Correct summaries and drill-downs.

PHASE 3 — Operational CRM
- Call records.
- Remarks/history.
- Callback/task workflow.
- Profile and calling workspace integration.
- Thank-you event workflows.

PHASE 4 — Customer intelligence
- Purchase inactivity.
- Occasions.
- New/existing customer reporting.
- Kitty MIS.
- Customer/calling analytics.
- Exports.

PHASE 5 — Hardening
- Responsive refinement.
- Performance.
- Security.
- Reconciliation.
- Regression tests.
- Documentation.

Shared UI/backend work naturally parallel ho sakta hai.

Pehla goal actual data se working Customer 360 deliver karna hai—not weeks of abstract architecture or disconnected components.

==================================================
18. DEFINITION OF DONE
==================================================

Task complete tab maana jayega jab:

- Customer search se correct profile open hoti ho.
- All discovered in-scope customer relationships mapped hon.
- Supported related data profile mein accessible ho.
- Unmatched/ambiguous data honestly surfaced ho.
- Bills, payments, balances and Kitty totals reconciled hon.
- Call actions profile and workspace dono mein consistent hon.
- Callback scheduling and due queues functional hon.
- Thank-you tasks correct event se, without duplicates, generate hon.
- Inactivity and occasions rules correctly implemented hon.
- New/existing customer MIS verified history and clear definitions use kare.
- Filters, drill-downs and exports same scope follow karein.
- Roles, showroom scopes and contact restrictions enforced hon.
- Desktop/mobile core workflows usable hon.
- Available automated/manual checks run hon.
- No unaddressed new critical data-integrity or authorization defect ho.

“Component created” is not “feature completed”.

Feature complete means:
Integrated into the real application,
connected to the actual API/data,
permission-controlled,
and verified against acceptance cases.

==================================================
19. FINAL HANDOVER
==================================================

Final response mein provide karo:

1. Actual implementation summary.

2. Module completion matrix:
   Module | Frontend | Backend | Data linkage | Verification | Status

3. Customer relationship map:
   Linked entities, keys, cardinality and unresolved gaps.

4. Metric dictionary:
   Sales, bill count, payments, outstanding, advances, Kitty,
   inactivity, new/existing customers, call/task metrics.

5. Workflow summary:
   Call actions, callbacks, thank-you triggers,
   assignment, deduplication and cancellation behaviour.

6. Technical changes:
   Important files/components, API changes, migrations,
   indexes/dependencies, setup and rollback notes where relevant.

7. Verification evidence:
   Actual commands run, pass/fail results,
   reconciliation checks and real screenshots where available.

8. Genuine remaining blockers:
   Exact missing data/access/definition,
   affected feature,
   completed work around the blocker,
   minimum input required to resolve it.

Do not claim “everything completed” without supporting evidence.

FINAL INSTRUCTION

Ab existing repository, API aur database structure inspect karke actual implementation start karo.

Pehle customer identity aur transaction-linking ki correctness establish karo.
Phir Customer 360, calling workflows aur customer MIS ko connected functionality ki tarah implement karo.

Goal:
A trustworthy customer record,
a usable CRM calling workspace,
accurate customer sales intelligence,
and a premium enterprise experience—
inside the existing jewellery application.