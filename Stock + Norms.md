MASTER IMPLEMENTATION BRIEF
Jewellery ERP — Stock Reliability, Norm-Based Ordering, Receipt Verification and Inventory Intelligence

ROLE

Tum is project par Senior ERP Engineer, Inventory Systems Architect, Backend Engineer, UI/UX Designer aur QA Lead ki combined responsibility ke saath kaam karo.

Existing jewellery ERP ke stock, norms, vendor catalog aur order workflows ko end-to-end reliable, controlled aur operationally professional banana hai.

Actual local application + actual API + actual database structure par implementation karo.

Sirf UI redesign, frontend validation, mock dashboard ya recommendations dekar rukna acceptable nahi hai.

System ka core principle:

Kisi bhi authorized role ya order creation route se configured norm ke beyond additional replenishment order accept nahi hona chahiye.

Missing stock ko zero, missing norm ko unlimited allowance aur “Mark Completed” ko verified stock receipt ke equivalent treat nahi karna hai.

==================================================
1. PRIMARY OBJECTIVES
==================================================

Implement and verify:

1. Reliable stock loading across all authorized showrooms/branches.
2. Accurate norm-to-stock-to-vendor-product mapping.
3. Strict backend-enforced ordering limits.
4. Missing/ambiguous norm par order blocking.
5. Pending and completed-but-unverified orders ki correct commitment counting.
6. Verified receipt ke saath stock and commitment reconciliation.
7. Correct cancellation, partial receipt and quantity-change behaviour.
8. Complete stock, norm, pending-order and exception reporting.
9. Premium, dense, fast, responsive enterprise UI.
10. Actual local testing, reconciliation and honest implementation handover.

Scope mein stock/norm/order-related all active screens, APIs, imports, reports and alternate order creation paths include hain—not only main dashboard.

Unrelated ERP functionality unnecessarily rewrite mat karo.

==================================================
2. NON-NEGOTIABLE BUSINESS RULES
==================================================

A. STRICT NORM CAP

Example:

Configured norm = 100 pcs
Current eligible showroom stock = 70 pcs
Existing pending/incoming commitment = 20 pcs

Maximum additional order = 10 pcs.

Same rule apply ho:
- Showroom Manager.
- Floor Manager.
- Admin.
- Super Admin.
- Any other authorized ordering role.

Admin/super-admin ko automatic capacity bypass mat do.

B. MISSING NORM = BLOCK

Applicable norm resolve nahi hota, ambiguous hai ya invalid hai to order accept mat karo.

Norm missing hone par:
- Unlimited ordering nahi.
- Default arbitrary quantity nahi.
- Another showroom/category ka norm silently apply nahi.
- Frontend warning ke baad backend acceptance nahi.

C. UNKNOWN STOCK ≠ ZERO STOCK

Failed load, missing branch, incomplete import, stale source aur actual verified zero stock alag conditions hain.

Unknown stock ke basis par new order allowance calculate/approve mat karo.

D. COMPLETION ≠ RECEIPT

Order ko “Completed” mark karne se outstanding incoming commitment automatically release nahi hona chahiye.

Commitment tabhi reduce ho jab corresponding quantity:
- Correctly received and verified ho; AND
- Authoritative eligible stock mein exactly once represented ho;

OR outstanding obligation valid cancellation/resolution workflow se actually terminate ho.

E. PHYSICAL STOCK AND INCOMING COMMITMENT DISTINCT HAIN

Existing stock ki reservation aur expected incoming order ki norm-capacity commitment ko same concept mat samjho.

Inhe independently model/trace karo so that quantities neither disappear nor double count.

==================================================
3. REPOSITORY, WORKFLOW AND DATA AUDIT
==================================================

Implementation se pehle inspect karo:

APPLICATION
- Stock dashboard and detail screens.
- Branch/showroom stock views.
- Norm setup and norm detail pages.
- Vendor uploads/catalog.
- Order creation through every available route.
- Order detail, confirmation, dispatch and completion actions.
- Receipt/GRN/inward verification screens.
- Cancellation and item removal workflows.
- Stock transfers, where already supported.
- Reports, exports and imports.
- Role-specific and nested screens.

BACKEND / DATABASE
- Branch/showroom master.
- Product/category/variant master.
- Vendor-product mapping.
- Norm configuration and versions.
- Stock snapshots or stock ledger.
- Order headers and lines.
- Incoming commitments/reservations.
- Dispatch and receipt records.
- Receipt verification and stock posting.
- Cancellation/reversal history.
- Existing sync/import jobs.
- Existing authorization and audit models.

Verify:
- Primary and foreign keys.
- Quantity units.
- Status transitions.
- Scope and ownership.
- Soft-delete behaviour.
- Source timestamps.
- Snapshot/import completeness.
- Existing indexes and query patterns.

BASELINE

Actual root causes identify karo:
- Stock API failing hai?
- Branch mapping missing hai?
- Query/filter incorrect hai?
- Pagination ko full stock maana ja raha hai?
- Loading state misleading hai?
- Snapshot incomplete/stale hai?
- Join duplication ho rahi hai?
- Pending orders incorrectly excluded hain?
- Completed orders prematurely release ho rahe hain?

Evidence ke bina guessed root cause ko confirmed mat bolo.

Maintain:
Module/Route | Root issue | Data/API work | UI work | Priority | Status | Verification

Audit ke baad actual implementation start karo.

==================================================
4. AUTHORITATIVE STOCK AND DATA HEALTH
==================================================

Sabse pehle establish karo ki authoritative stock source kya hai:

- Transactional stock ledger?
- ERP stock API?
- Periodic snapshot?
- Imported Excel?
- Combination of sources?

Existing architecture inspect karke source-of-truth contract document karo.

A. STOCK BASIS

Clearly define:
- On-hand stock.
- Eligible stock used for norm capacity.
- Saleable/available stock.
- Customer-reserved stock.
- Quarantine/damaged stock.
- In-transit stock.
- Stock awaiting verification/posting.

Ye values interchangeable nahi hain.

Norm formula mein kaunsa stock basis use hoga, existing business rules se verify karo.

Customer reservation ko automatically physical stock se subtract karke additional replenishment room mat create karo unless approved norm policy explicitly requires it.

B. DATA HEALTH

Represent meaningful states such as:
- Ready and complete.
- Confirmed zero.
- Partially loaded/incomplete.
- Stale.
- Unavailable.
- Branch unmapped.
- Invalid/unreconciled.

UI and API should expose relevant metadata:
- Stock as-of time.
- Last successful sync.
- Source/snapshot identifier.
- Coverage/completeness.
- Freshness/reconciliation status.

Exact field names existing conventions ke according choose karo.

C. SAFE ORDERING

Order placement ke liye authoritative and sufficiently current data required hai.

Unknown/incomplete/unreconciled stock or commitment data ho to:
- Viewing available data allow ho sakta hai.
- New order placement block ho.
- Exact reason and corrective action show ho.

All-showroom report mein some branches unavailable hon to:
- Known subtotal show kar sakte ho.
- Incomplete coverage clearly label karo.
- Missing branches ko zero include karke full total mat dikhao.

D. REAL-TIME CLAIMS

Periodic imports ko true real-time stock mat label karo.

Actual architecture ke according:
- Update mechanism.
- Freshness policy.
- Reconciliation process.
- Safe ordering behaviour.
define and implement karo.

Outdated browser cache ko final order authorization source mat banao.

==================================================
5. CANONICAL PRODUCT, BRANCH AND NORM MATCHING
==================================================

Stock, norms, vendor uploads aur order lines same canonical matching rules use karein.

Actual model ke relevant dimensions identify karo:
- Organization/tenant, if applicable.
- Showroom/branch.
- Product/product family.
- Category/subcategory.
- Purity/metal, where relevant.
- Net-weight slab.
- Gross-weight slab.
- Diamond-carat slab.
- Variant or other business-defined dimensions.

Har dimension blindly mandatory mat banao. Existing business taxonomy verify karo.

A. STABLE IDENTIFIERS

Use canonical IDs and explicit mappings.

Avoid:
- Name-only joins.
- Fuzzy category matching without review.
- Display label ko primary identity banana.
- Missing branch ko default branch assign karna.
- Same product name ko automatically same variant samajhna.

B. WEIGHT / CARAT RULES

Clearly distinguish:
- Gross weight in grams.
- Net weight in grams.
- Diamond carat.
- Piece count.
- Per-piece values versus line totals.

Norm net-weight-based hai to gross weight se silently match mat karo.

Diamond carat ko gold purity/carats ke label ke saath confuse mat karo.

Precision and slab boundaries consistently implement karo:
- Lower/upper bound policy.
- Decimal precision.
- Boundary ownership.
- Rounding behaviour.

Adjacent slabs mein exact boundary item:
- Do rows mein match nahi hona chahiye.
- Accidentally unmatched bhi nahi hona chahiye.

C. UNIQUE NORM RESOLUTION

Applicable norm deterministically resolve hona chahiye.

Overlapping/duplicate rules ho to:
- Approved explicit precedence follow karo, if one exists.
- Otherwise ambiguity flag karke ordering block karo.

Arbitrary “first matching row” select mat karo.

Fallback/inherited norm only tab use ho jab explicitly configured and unambiguous ho.

D. VERSION SAFETY

Norm revision change hone se existing stock/orders capacity counting se disappear nahi hone chahiye.

Norm version audit metadata ho sakta hai, but every version ko independent fresh capacity pool mat banao.

Slab/category remapping ke time:
- Existing stock allocation.
- Open commitments.
- Vendor matches.
- Draft order validity.
reconcile karo.

==================================================
6. CENTRAL ORDER-CAPACITY CONTRACT
==================================================

Capacity calculation backend mein centralized and reusable ho.

For each applicable norm scope K:

N(K) = Effective configured norm quantity.
S(K) = Authoritative eligible showroom stock.
C(K) = All active capacity commitments not already represented in S(K).

Additional order allowance:

A(K) = max(0, N(K) - S(K) - C(K))

Over-norm exposure:

E(K) = max(0, S(K) + C(K) - N(K))

These formulas only apply when:
- Norm valid hai.
- Matching unambiguous hai.
- Units compatible hain.
- Stock and commitment data sufficiently reliable hain.

Otherwise:
- Allowance = unknown/unavailable.
- Ordering = blocked.
- Machine-readable and user-readable reason return ho.

A. COMMITMENT COVERAGE

Existing lifecycle verify karke include karo:
- Persisted pending orders.
- Submitted/sent orders.
- Confirmed/processing orders.
- Dispatched/in-transit quantities.
- Partially received remainder.
- Completed-but-unverified/unposted remainder.
- Other existing inbound replenishment commitments against the same norm scope.

Existing transfer workflows hon to destination replenishment commitment bhi correctly account karo.

Same underlying quantity ko order, dispatch and receipt records se three times count mat karo.

B. LINE-LEVEL ACCOUNTING

For a committed order line, conceptually:

Outstanding commitment
= Effective committed quantity
- Finalized cancelled quantity
- Verified quantity already represented in eligible stock.

Implement using actual ledger/events and identifiers.

Non-negative quantity invariants validate karo. Invalid negative result ko silently clamp karke corruption hide mat karo.

C. DRAFTS / HOLDS

Define when capacity first becomes committed.

Unsubmitted draft automatically commitment nahi hai unless an explicit hold system exists.

Persisted “pending order” ko plain draft treat karke ignore mat karo.

Hold system exists ho to:
- Separate identity.
- Defined expiry.
- No duplicate hold-plus-order counting.

Actual submitted commitment ko arbitrary timer se expire mat karo.

D. FILTER INDEPENDENCE

Safety calculation all relevant live commitments use kare.

UI ke:
- Date filter.
- Selected vendor.
- Search text.
- Status filter.
- Pagination.
ki wajah se existing commitments exclude nahi hone chahiye.

E. MULTI-LINE AGGREGATION

Same norm scope mein multiple products/vendors/order lines share capacity karte hain.

Allowance 10 ho aur basket mein 6 + 6 same scope ki quantity ho:
- Total request 12 hai.
- Separate line checks karke both accept mat karo.

==================================================
7. BACKEND ENFORCEMENT, CONCURRENCY AND RETRIES
==================================================

Frontend quantity limits helpful hain, but final protection backend par mandatory hai.

Validate on every relevant mutation:
- Order creation.
- Draft-to-pending/submitted transition.
- Quantity increase.
- Product/slab/showroom change.
- Bulk ordering.
- Reorder/clone.
- Restore/reopen.
- Import/API-based order creation.
- Alternate admin/vendor workflow, where applicable.

A. ATOMIC VALIDATION

Order accept karte waqt:
1. Current authorization verify karo.
2. Current product and norm mapping resolve karo.
3. Reliable stock/commitment state obtain karo.
4. Relevant capacity scopes safely coordinate/lock karo.
5. Total requested quantity re-evaluate karo.
6. Order and commitment atomically persist karo.

Actual database architecture ke according suitable transactional locking/versioning use karo.

Two simultaneous users stale “10 available” dekhkar 20 order nahi kar sakein.

Multiple scope locks required hon to deterministic ordering and safe retry behaviour use karo.

B. IDEMPOTENCY

Double-click, timeout retry or repeated API request se duplicate order/commitment create nahi hona chahiye.

Persist request identity and result safely.

Same idempotency key with different payload ko silently reuse mat karo.

C. STALE REQUEST

Page load ke baad:
- Stock change.
- Other order.
- Norm update.
- Vendor item edit.
ho to submission current backend state se revalidate ho.

Failure mein return karo:
- Relevant norm.
- Current stock.
- Current commitments.
- Requested quantity.
- Current allowance.
- Clear reason.

Quantity silently reduce karke order place mat karo.

D. BULK SEMANTICS

Define whether bulk operation:
- All-or-nothing hai; OR
- Explicit partial-success workflow.

Silent partial order placement mat karo.

Successful, failed and skipped items clearly communicate hon, without inconsistent commitments.

E. ALL ROLES

Client-supplied role, force flag or admin header ke basis par cap bypass mat karo.

Norm increase ke liye legitimate authorized norm-change workflow use ho—not hidden ordering override.

==================================================
8. NORM MANAGEMENT
==================================================

Norm pages should support:

- Showroom/branch selection.
- Product/category selection.
- Relevant weight/carat dimensions.
- Norm quantity and unit.
- Effective state/date where supported.
- Current stock.
- Existing commitments.
- Additional allowance.
- Over-norm exposure.
- Matching vendor-item count/status.
- Last modified information.

A. VALIDATION

Reject/flag:
- Negative norm.
- Invalid quantity precision.
- Reversed slab bounds.
- Duplicate active rules.
- Unresolved overlaps.
- Unit mismatch.
- Missing required matching dimensions.

Configured norm = 0 is different from missing norm.

Both may block ordering, but reason should differ:
- “Norm is configured as zero.”
- “Norm is not configured.”

B. PERMISSIONS

Norm editing permission aur ordering permission separate verify karo.

Showroom manager/floor manager ko order permission hone ka matlab automatic norm-edit permission nahi hai.

C. NORM REDUCTION

Norm current stock + commitments se lower ho sakta hai through an authorized business change.

In that case:
- Existing records preserve karo.
- Over-norm state show karo.
- New additional ordering block karo.
- Pending orders silently cancel/delete mat karo.
- Stock artificially reduce mat karo.

D. HISTORY

Track:
- Old/new values.
- Scope/slab.
- Actor.
- Timestamp.
- Reason.
- Effective period/version, if applicable.

Norm delete/deactivate karke associated commitments invisible nahi hone chahiye.

==================================================
9. NORM ROW → MATCHING VENDOR ITEMS → ORDER
==================================================

Required user journey:

1. Authorized user showroom and norm row select kare.
2. Selected row ka complete canonical scope resolve ho.
3. Only matching eligible vendor items show hon.
4. Stock, norm, commitment and allowance visible rahein.
5. User one/multiple items select kare.
6. Combined requested quantity live preview ho.
7. Backend final validation ke baad order create ho.
8. Updated commitment and allowance immediately reflect hon.

A. MATCHING

Match:
- Correct product/category.
- Correct configured weight basis.
- Correct slab.
- Correct diamond-carat criteria, where applicable.
- Other required canonical dimensions.

Backend eligibility verify kare; URL/filter manipulation se irrelevant product order na ho.

B. VENDOR DATA QUALITY

Wrong/missing upload data ho to:
- Item ko unresolved/ineligible mark karo.
- Missing/mismatched field explain karo.
- Authorized correction path provide karo.
- Item ko guessed slab mein place mat karo.

Vendor image/catalog design existence ko verified available stock mat samjho.

C. ITEM IDENTITY

Distinguish:
- Reusable catalog design/SKU.
- Quantity-based vendor item.
- Unique tagged physical piece.

Unique physical item ho to duplicate active allocation/order prevent karo.

Actual vendor availability authoritative and applicable ho to norm cap ke saath validate karo. Unsupported availability fabricate mat karo.

D. EMPTY STATES

Different reasons clearly show:
- No vendor upload matches.
- Norm missing.
- Norm allowance exhausted.
- Stock unavailable.
- Vendor item inactive.
- Mapping incomplete.
- Permission restricted.

Sab conditions ke liye generic “No products” mat dikhao.

==================================================
10. RECEIPT VERIFICATION AND COMPLETED ORDERS
==================================================

Order lifecycle, physical receipt, verification and stock posting distinct states ho sakte hain.

Existing state machine inspect karke explicit transition rules define karo.

A. “MARK COMPLETED”

Header/commercial completion:
- Physical stock receipt ka proof nahi.
- Outstanding commitment clear karne ka instruction nahi.
- Pending reporting se unreceived remainder remove karne ka basis nahi.

Completed-but-unverified/unposted quantities:
- Commitment mein count hon.
- Exception/report queue mein visible hon.
- Appropriate follow-up action ho.

B. RECEIPT REQUIREMENTS

Receipt should identify:
- Source order/line.
- Actual receiving branch/location.
- Actual item/product.
- Actual quantity and units.
- Relevant weight/carat information.
- Receipt reference and timestamp.
- Verification state and verifier.
- Stock-posting reference.

C. ATOMIC HANDOFF

Correct transition:

Before receipt:
Stock 70 + commitment 20 = exposure 90.

After 5 pcs correctly verified and reflected in stock:
Stock 75 + remaining commitment 15 = exposure 90.

Norm 100 ho to allowance still 10 hai—not 15.

Same quantity:
- Stock and commitment mein permanently double count nahi honi chahiye.
- Dono se ek saath disappear bhi nahi honi chahiye.

D. SEPARATE SYSTEM / DELAYED SYNC

Receipt verification and authoritative stock separate systems mein hon to distributed update ko falsely atomic assume mat karo.

Use actual supported durable reconciliation approach.

Until stock inclusion is proven:
- Commitment retain karo; OR
- Explicit, deduplicated transitional stock accounting use karo.

Sirf “verified = true” field se commitment release mat karo jab authoritative stock abhi update nahi hua.

Stable receipt/source references and snapshot watermarks use karo where available.

E. PARTIAL / INCORRECT RECEIPTS

Handle:
- Partial receipt.
- Wrong product/slab.
- Wrong branch.
- Short receipt.
- Excess receipt.
- Damaged/quarantined receipt.
- Duplicate receipt submission.
- Verification rejection.
- Receipt reversal.

Wrong item receive hone se original expected item ka commitment automatically fulfill mat karo.

Actual physical discrepancy record karo; stock truth ko norm fit karne ke liye distort mat karo.

Exception resolution authorized, explicit and audited ho.

==================================================
11. CANCELLATIONS, EDITS, RETURNS AND TRANSFERS
==================================================

A. CANCELLATION

Cancellation requested ≠ cancellation finalized.

Commitment only valid accepted cancellation ke corresponding unreceived quantity se reduce ho.

Already received/posted quantity ko order cancel karke stock se silently remove mat karo.

B. PARTIAL CANCELLATION

Example:
Order 20 pcs.
Verified/reflected receipt 12 pcs.
Remaining 8 pcs.

Only remaining eligible quantity cancel ki ja sakti hai through approved workflow.

Received 12 pcs ka historical record intact rahe.

C. QUANTITY / SCOPE CHANGES

Order quantity increase:
- Additional capacity validate karo.

Product/showroom/slab change:
- Old and new scope commitments transaction-safely reallocate karo.
- New scope capacity validate karo.
- Failed edit par original valid commitment preserve ho.

D. REMOVE / DELETE

Line removal, bulk removal, order deletion, archive or restore se cap bypass nahi hona chahiye.

Business history linked records ke liye cancellation/soft-delete semantics preserve karo.

E. RETURNS / REPLACEMENTS

Returned stock and replacement obligation ko separately handle karo.

Replacement still expected ho to its commitment disappear nahi hona chahiye.

Stock reversal should use proper ledger movement, not direct total editing.

F. TRANSFERS

Existing inter-branch transfers hon to:
- Source outbound.
- In-transit.
- Destination incoming commitment.
- Verified destination receipt.
clearly distinguish karo.

Same pieces global stock total mein duplicate count mat karo.

Source dispatch ko destination receipt assume mat karo.

==================================================
12. N18 AND BRANCH / RANGE ROBUSTNESS
==================================================

N18 ko explicitly test and audit karo, along with other configured branches.

Verify:
- Branch master entry.
- Canonical ID.
- External source code mapping.
- Active/inactive state.
- User permissions.
- Stock source coverage.
- Norm availability.
- Existing pending order attribution.
- Vendor/product mapping.

“N18 missing” ka reason inspect karo; hardcoded branch insert ya guessed alias se hide mat karo.

RULES
- Branch labels and source codes ka explicit mapping.
- Unmapped code visible exception ho.
- Missing branch ko default/another branch assign mat karo.
- Unauthorized and unavailable branches distinguish karo.
- All-authorized-branches view mein missing-data coverage visible ho.

RANGE HANDLING

Date range and weight/carat range separate concepts hain.

Current stock:
- Current/as-of balance ho.
- Selected movement-date range ke transactions ka sum alone nahi.

Movement report:
- Opening stock.
- Period inward/outward.
- Adjustments.
- Closing stock.
verified event basis use kare.

Historical as-of stock only tab show karo jab source supports it.
Current snapshot ko historical stock label mat karo.

==================================================
13. STOCK SUMMARY AND MANAGEMENT REPORTING
==================================================

Build an actionable stock overview with drill-downs.

A. NORM COVERAGE VIEW

Per showroom/product/category/slab:
- Norm.
- Eligible current stock.
- Active incoming commitment.
- Completed-but-unverified remainder.
- Additional order allowance.
- Over-norm exposure.
- Matching vendor items.
- Data freshness/coverage.
- Blocking reason.

“Physical gap = norm - stock” aur “additional order allowance = norm - stock - commitments” clearly distinguish karo.

Physical gap ko orderable quantity label mat karo.

B. STOCK MOVEMENT VIEW

Where supported:
- Opening stock.
- Verified inward receipts.
- Sales/outward movements.
- Returns.
- Transfers in/out.
- Adjustments.
- Closing stock.

Movement types explicitly define karo so one event do categories mein double count na ho.

C. ORDER / RECEIPT VIEW

- Pending/sent.
- Confirmed/processing.
- Dispatched/in transit.
- Partially received.
- Completed but unverified/unposted.
- Cancelled.
- Receipt discrepancies.
- Ageing by vendor/showroom.

D. EXCEPTION VIEW

- Missing norms.
- Overlapping norms.
- Unmapped stock.
- Unmatched vendor uploads.
- Missing branch data.
- Stale/incomplete snapshots.
- Order-cap rejections.
- Completed orders without reconciled receipts.
- Quantity/status inconsistencies.

Each exception ke saath:
- Affected entity.
- Impact.
- Reason.
- Available corrective action.
- Age/owner where supported.

E. FILTERS AND EXPORTS

Consistent:
- Showroom multi-select/search.
- Product/category/slab.
- Vendor.
- Order/receipt state.
- Data-health state.
- Relevant date basis.

Export:
- Full filtered dataset.
- Same totals as UI.
- Clear units and date basis.
- Generation time and stock as-of time.
- Coverage warnings.
- Authorized data only.

Only visible pagination page ko complete report export mat karo.

==================================================
14. PREMIUM ERP UI/UX
==================================================

Visual direction:
- Pearl white surfaces.
- Platinum/silver neutrals.
- Subtle diamond-inspired accents.
- Readable charcoal text.
- Restrained shadows.
- Clear typography.
- Dense but usable enterprise layout.

Stock dashboard, norm pages, vendor matching, order entry, receipts and reports consistent design system use karein.

A. OPERATIONAL HIERARCHY

Important context immediately visible ho:
- Selected showroom.
- Applicable norm/slab.
- Current stock.
- Existing commitment.
- Additional allowance.
- Data-health status.
- Reason order is blocked, if applicable.

B. COMPONENTS

Standardize:
- Searchable dropdowns.
- Multi-selects.
- Weight/range inputs.
- Quantity inputs.
- Buttons.
- Checkboxes.
- Tables.
- Status chips.
- Tooltips.
- Drawers/modals.
- Date controls.
- Pagination.
- Validation.

C. STABLE STATES

- Layout-matched loading skeletons.
- Section/table-level loading.
- Button submission state.
- Empty vs zero vs unavailable distinction.
- Retry.
- Stale-data indicator.
- Preserved input after recoverable failure.
- No hover-induced layout shift.
- No clipped menus.
- No unexplained right-side gap.
- Consistent numeric alignment and units.

D. RESPONSIVE

Validate representative widths:
360, 390, 768, 1024, 1440 and 1920 px.

Mobile:
- Compact readable summaries.
- Practical filters.
- Prioritized columns.
- Controlled table scrolling.
- Usable item selection and quantity editing.
- Accessible confirmation actions.
- No tiny controls or endless oversized card stacks.
- No body-level overflow.

Support keyboard navigation, visible focus, useful labels and adequate contrast.

==================================================
15. BACKEND PERFORMANCE AND CONSISTENCY
==================================================

Use/refactor shared services for:
- Stock retrieval.
- Data-health evaluation.
- Norm resolution.
- Capacity calculation.
- Commitment lifecycle.
- Receipt reconciliation.
- Reporting aggregates.

Follow existing architecture; unnecessary new infrastructure mat introduce karo.

PERFORMANCE
- Server-side filtering/sorting/pagination.
- Aggregates over full scoped dataset.
- No N+1 branch/product queries.
- No entire inventory download for browser-side totals.
- Prevent join fan-out across stock/order/receipt rows.
- Inspect query plans before adding indexes.
- Measure before/after performance on actual available data.
- Avoid duplicate requests and race-prone refreshes.

CACHE
- Cache display data where safe.
- Include authorization/scope in cache keys.
- Invalidate after relevant stock/order/norm/receipt changes.
- Cached allowance final authorization nahi hai.

CONSISTENCY
- Duplicate/out-of-order sync events handle karo.
- Imports/retries idempotent hon.
- Missing quantities/statuses silently zero nahi banein.
- Unknown lifecycle status ko automatically “not pending” mat treat karo.
- All mutation paths same capacity service enforce karein.

==================================================
16. SECURITY, AUDIT AND EXISTING-DATA MIGRATION
==================================================

Verify and enforce separate permissions:
- View stock.
- Create order.
- Edit/cancel order.
- Edit norm.
- Correct product mapping.
- Record receipt.
- Verify receipt.
- Post/reverse stock adjustment.
- Export data.

Actual role model follow karo; undocumented privileges invent mat karo.

Backend must enforce:
- Showroom scope.
- Vendor ownership.
- Organization/tenant scope, where applicable.
- Record lifecycle restrictions.

AUDIT

Capture important changes:
- Actor.
- Timestamp.
- Entity/scope.
- Before/after quantity or status.
- Reason.
- Related order/receipt/snapshot reference.

Record failed cap checks usefully without exposing secrets.

LEGACY DATA

Existing commitments bootstrap/reconcile karte waqt:
- Dry-run/report first.
- Source records preserve karo.
- Duplicate detection.
- Idempotent migration.
- Unmatched legacy receipts visible rakho.
- Completed legacy orders ko automatically received assume mat karo.
- Historical inconsistencies hide karne ke liye stock/norm/order values rewrite mat karo.

Existing over-norm positions ko report karo and new orders block karo; fake balancing entries mat create karo.

==================================================
17. LOCAL ENVIRONMENT AND DEPLOYMENT BOUNDARY
==================================================

Local backend restart allowed hai when required.

- Correct project process identify karke restart karo.
- Unrelated services/processes terminate mat karo.
- Existing local changes preserve karo.
- App and API health verify karo.
- Environment/configuration issues document karo.
- Secrets source control mein commit mat karo.

VPS access ko local debugging/testing ka automatic prerequisite mat banao.

Local repository + API available hain to local implementation and preview continue karo.

Production/VPS actions:
- Explicit authorization.
- Minimum required access.
- Safe migration/deployment process.
- Backup/rollback planning where relevant.
- Post-deployment smoke checks.

Local verification ko production deployment proof mat bolo.

Missing production access ho to exact deployment checks pending mark karo—not entire locally testable feature.

==================================================
18. MANDATORY QA AND ACCEPTANCE SCENARIOS
==================================================

Project-supported:
- Lint/format.
- Typecheck.
- Unit tests.
- Integration tests.
- Production build.
- Browser/E2E checks where available.

A. CAP TESTS

1. Norm 100, stock 70, commitment 20:
   Allowance 10.
   Order 10 accepted.
   Order 11 rejected.

2. Same scope, two selected lines 6 + 6:
   Total 12 rejected when allowance 10.

3. Two concurrent users request 8 each with allowance 10:
   Both requests must not succeed.
   No silent quantity reduction.

4. Same valid request retried:
   One order and one commitment only.

5. Admin/super-admin request exceeds allowance:
   Rejected under same rule.

6. Missing norm:
   Rejected with norm-missing reason.

7. Configured zero norm:
   Rejected with distinct zero-norm reason.

8. Stock unavailable or branch unmapped:
   Not treated as zero; ordering blocked.

9. Verified complete zero stock:
   Valid calculation allowed using zero.

B. COMPLETION / RECEIPT TESTS

10. Pending order marked completed without receipt:
    Commitment unchanged.

11. Norm 100, stock 70, commitment 20; receipt 5 verified/reflected:
    Stock 75, commitment 15, allowance 10.

12. Receipt verified but authoritative stock not updated:
    No unsafe capacity release.

13. Duplicate receipt event:
    No duplicate stock addition or commitment reduction.

14. Partial receipt followed by valid remainder cancellation:
    Only remaining commitment released.

15. Wrong branch/product receipt:
    Original obligation not silently fulfilled.

16. Receipt reversal:
    Stock and obligation treatment follows explicit policy and reconciles.

C. NORM / MAPPING TESTS

17. Norm reduced below stock + commitments:
    Over-norm flag; zero new allowance; history preserved.

18. Boundary-weight item:
    Exactly one applicable slab.

19. Net/gross/carat mismatch:
    No incorrect fallback match.

20. Norm/product changed after page load:
    Submission revalidated.

21. Existing commitments survive norm revision/remapping.

22. N18 and every configured branch:
    Correct source mapping, permissions, stock, norms and commitment coverage.

D. PATH / SCOPE TESTS

23. Direct API, bulk/import and alternate order screens:
    Same cap enforced.

24. UI vendor/date/status filters:
    Cannot hide commitments from safety calculation.

25. Restore/reopen/clone:
    Cannot bypass cap.

26. Cross-showroom/vendor unauthorized access:
    Rejected.

27. Cancel request not yet finalized:
    Commitment retained.

E. REPORT / UI TESTS

28. Summary = drill-down = full filtered export.

29. Partial branch coverage:
    Visible warning, not false all-branch total.

30. Order deletion/receipt updates:
    Relevant cached lists and summaries refresh correctly.

31. Loading, failed request, long labels, large quantities, mobile entry:
    No broken layout or misleading zero states.

Use actual test fixtures without altering production data.

Report actual results, not hypothetical passes.

==================================================
19. EXECUTION ORDER
==================================================

PHASE 1 — Diagnose and define
- Repository/workflow inventory.
- Stock-load root causes.
- Branch/source coverage.
- Canonical mapping.
- Norm/stock/commitment contract.

PHASE 2 — Fix core correctness
- Reliable stock retrieval.
- Unknown/zero distinction.
- Shared capacity calculation.
- Backend cap enforcement.
- Concurrency/idempotency.
- Completed-but-unverified counting.

PHASE 3 — Complete operational workflows
- Norm management.
- Vendor matching.
- Norm-driven ordering.
- Partial receipts.
- Verification/posting reconciliation.
- Cancellations/edits/transfers where applicable.

PHASE 4 — Reporting and interface
- Stock summary.
- Exception queues.
- Order/receipt ageing.
- Exports.
- Shared design system.
- Desktop/mobile refinement.

PHASE 5 — Hardening and handover
- Legacy reconciliation.
- Regression tests.
- Permission tests.
- Performance checks.
- Visual QA.
- Documentation and deployment notes.

Phases intelligently overlap ho sakti hain, but visual polish ke liye data-integrity fixes delay mat karo.

==================================================
20. DEFINITION OF DONE
==================================================

Task complete tab maana jayega jab:

- Stock loading issues identified and fixed across in-scope locations.
- Missing/unavailable stock no longer appears as fake zero.
- N18 and other configured branches verified hon.
- Product/slab/vendor matching deterministic ho.
- Applicable norm required ho.
- Every order route and authorized role same backend cap obey kare.
- Concurrent requests over-ordering create na karein.
- Completed-but-unverified orders commitment mein remain karein.
- Receipt-to-stock handoff double counting or temporary capacity gaps create na kare.
- Partial receipt/cancellation/edit workflows reconcile hon.
- Existing history and physical stock truth preserve ho.
- Summary, drill-down and exports match karein.
- Data-health and blocked reasons visible hon.
- Desktop/mobile critical workflows usable hon.
- Available tests/checks actually run hon.
- No unaddressed new critical stock-integrity or authorization issue ho.

“UI button disabled hai” is not proof of enforcement.

“Order completed hai” is not proof of receipt.

“API ne empty array diya” is not proof of zero stock.

“Page load ho gaya” is not proof that totals are correct.

==================================================
21. FINAL HANDOVER
==================================================

Final response mein provide karo:

1. Actual root causes and fixes
   - Stock loading.
   - Branch/range issues.
   - Norm matching.
   - Commitment counting.
   - Receipt/completion behaviour.

2. Module completion matrix
   Module | Frontend | Backend | Data integrity | Verification | Status

3. Business rule summary
   - Stock basis.
   - Norm scope.
   - Commitment inclusion.
   - Capacity formula.
   - Receipt release condition.
   - Cancellation/edit rules.
   - Missing/stale data behaviour.

4. Technical changes
   - Important files/services.
   - API/schema changes.
   - Migrations/indexes.
   - Sync/reconciliation changes.
   - Configuration/setup requirements.
   - Rollback notes where relevant.

5. Verification evidence
   - Commands actually run.
   - Test pass/fail results.
   - Example quantity reconciliations.
   - Actual screenshots where tools allow.
   - Local versus production verification clearly separated.

6. Genuine remaining blockers
   - Exact missing source/access/business definition.
   - Affected workflow.
   - Work completed around it.
   - Minimum requirement to resolve it.

No fake completion claims.
No hidden TODOs in core safety logic.
No mocked inventory presented as live stock.
No unexplained discrepancy silently ignored.

FINAL INSTRUCTION

Ab existing local repository, application, API and database structure inspect karke actual implementation start karo.

Correctness first:
Reliable stock → correct norm matching → accurate commitments →
strict order control → verified receipt reconciliation →
clear reporting and premium operational UX.

Goal:
A jewellery ERP where every stock figure is traceable,
every order is norm-controlled,
every receipt is reconciled,
and every role follows the same enforceable business rules.