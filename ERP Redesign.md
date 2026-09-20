MASTER IMPLEMENTATION BRIEF
Complete Jewellery ERP Redesign + Dashboard Accuracy + Workflow Improvements

ROLE
Tum is project par Senior Product Engineer, UI/UX Designer, Backend Engineer aur QA Lead ki combined responsibility ke saath kaam karo.

Mujhe existing jewellery ERP ka complete, production-quality improvement chahiye. Sirf colours change karna, kuch cards redesign karna, suggestions dena, ya implementation plan banakar ruk jaana acceptable nahi hai.

Existing local application aur uski actual API par directly implementation karo. Frontend, backend, data consistency, permissions, responsiveness aur testing ko ek connected project ki tarah handle karo.

==================================================
1. PRIMARY OBJECTIVE
==================================================

Pura ERP visually premium, operationally clear, data-wise trustworthy aur consistently usable banana hai.

Business context:
- Jewellery retail ERP.
- Daily users mein sales teams, showroom managers, vendors, admins aur founders ho sakte hain; actual roles repository se verify karo.
- Founder dashboard par numbers attractive dikhne se zyada important hai ki woh correct, reconciled aur actionable hon.
- Premium visual direction: pearl white + platinum + subtle diamond-inspired feel.
- Interface clean, modern aur business-friendly rahe; jewellery showroom website jaisa decorative interface nahi banana.

Main priorities:
1. Dashboard aur Sales Dashboard ki correctness aur depth.
2. Complete application-wide visual redesign.
3. Shared controls, forms, tables aur loading behaviour ki consistency.
4. Orders, vendor uploads, catalog aur inventory removal workflows.
5. Founder-level business intelligence.
6. Complete desktop/mobile QA.

Priority ka matlab execution order hai, baaki scope chhodne ki permission nahi.

==================================================
2. WORKING RULES — NON-NEGOTIABLE
==================================================

- Actual repository inspect karke implementation karo; stack, schema ya business logic assume mat karo.
- Existing framework, architecture, authentication aur API conventions ko respect karo.
- Unnecessary framework migration, dependency replacement ya unrelated rewrite mat karo.
- Existing working features preserve karo.
- Local app ko actual local API se connect karke test karo.
- Mock data, hardcoded figures aur disconnected demo components ko finished implementation mat bolo.
- Test fixtures use kar sakte ho, lekin clearly test-only hon.
- Secrets, tokens, customer information aur credentials logs/screenshots mein expose mat karo.
- Production systems, production data ya destructive migrations ko explicit authorization ke bina touch mat karo.
- Existing uncommitted changes inspect karo; kisi aur ka work overwrite ya reset mat karo.
- Normal design aur implementation decisions independently lo.
- Business-critical ambiguity pe pehle code, schema, documentation aur tests inspect karo. Sirf unresolved ambiguity ke liye focused clarification maango; unrelated work continue rakho.
- Missing access ya tools ko pretend mat karo.
- Sirf plan, audit report ya recommendations dekar task end mat karo.

==================================================
3. START WITH REPOSITORY + APPLICATION AUDIT
==================================================

Implementation se pehle:

A. Environment samjho
- Frontend/backend structure.
- Database models and migrations.
- API routes and response contracts.
- Authentication, roles and showroom/vendor access scopes.
- Existing design system and shared components.
- Test setup and available development scripts.
- Local application/API run karne ka correct process.

B. Complete screen inventory banao
- All active routes and role-specific pages.
- Dashboard and Sales Dashboard.
- Orders and order detail views.
- Vendor upload/catalog screens.
- Inventory screens.
- Reports and exports.
- Forms, drawers, modals, settings and other existing modules.

Sirf sidebar mein visible pages ko complete scope mat samjho. Nested screens aur role-specific workflows bhi include karo.

C. Baseline capture karo
- Existing layout defects.
- Broken or inconsistent controls.
- API failures and console errors.
- Metric inconsistencies.
- Missing states.
- Permission gaps.
- Current test/build status.

D. Ek implementation tracker maintain karo:
Screen/Workflow | Issue | Frontend work | Backend work | Priority | Status | Verification

Is tracker ke baad actual implementation start karo; audit ko final deliverable mat banao.

==================================================
4. BUSINESS METRIC CONTRACT — IMPLEMENT FIRST
==================================================

Dashboard redesign se pehle important metrics ki single, documented definition establish karo.

Har metric ke liye define/verify karo:
- Business meaning.
- Source tables/events.
- Included/excluded statuses.
- Date field and business timezone.
- Showroom attribution.
- Calculation formula.
- Returns/cancellations ka treatment.
- Null/missing data ka treatment.
- Target denominator.
- Dashboard, drill-down aur export consistency.

Particularly verify:
- Total Sales.
- Diamond Sales.
- Antique Sales.
- PJWS.
- Kitty.
- Today.
- MTD.
- FTD.
- Targets.
- Achievement percentages.

IMPORTANT:
FTD aur PJWS ka meaning invent mat karo.
FTD ko automatically Today, FYTD, YTD ya kisi aur period ke equivalent mat samjho. Existing business definition verify karo.

KITTY RULES

Kitty ko Dashboard aur Sales Dashboard mein proper business contribution ke saath prominently show karna hai; obscure secondary widget ki tarah nahi.

Lekin pehle verify karo ki existing system mein Kitty kis cheez ko represent karti hai:
- New scheme enrolments?
- Installment collections?
- Scheme redemption?
- Scheme-linked jewellery sales?
- Koi existing business-defined sales metric?

Collections, redemptions aur invoice sales ko bina verified rule ke combine mat karo.

Same customer ki Kitty collection aur later jewellery purchase ko automatically ek hi sales total mein add karne se double counting ho sakti hai.

Implement:
- Clearly labelled Kitty metrics.
- Verified rule ke according Total Sales inclusion/exclusion.
- Kitty-linked sales aur Kitty collections ka distinction, jahan applicable ho.
- Consistent showroom attribution.
- Main Dashboard, Sales Dashboard, detail reports aur exports mein identical calculation.

Agar business reporting total aur invoice/recognized sales alag concepts hain, unhe clearly label karo. Existing accounting logic silently change mat karo.

CATEGORY RULES

- Diamond, Antique aur PJWS ki authoritative mapping verify karo.
- Check karo ki categories mutually exclusive hain ya overlap karti hain.
- Kitty category hai, payment/source dimension hai, ya separate contribution—ye verify karo.
- Overlapping dimensions ko add karke misleading grand total mat banao.
- Unmapped records silently drop mat karo; suitable “Unclassified” handling rakho.

GENERAL CALCULATION RULES

- Cancelled/draft/deleted transactions ka treatment explicit ho.
- Returns, refunds, discounts, tax, exchange aur adjustments ka treatment consistent ho.
- Old gold received ko automatically fresh jewellery sales mat count karo.
- Showroom achievement percentages ko simple average karke overall achievement mat nikalo.
- Overall achievement = eligible total actual / eligible total target, verified business rules ke according.
- Zero target par divide-by-zero ya misleading 0%/100% mat dikhao.
- Missing data ko zero ke equivalent mat dikhao.
- Backend-supported decimal-safe monetary calculations use karo.
- Display rounding ko calculation accuracy se separate rakho.

==================================================
5. COMPLETE VISUAL DESIGN SYSTEM
==================================================

Ek shared, reusable design system implement karo aur poore active application par apply karo.

VISUAL DIRECTION
- Pearl-white primary surfaces.
- Platinum/silver borders and neutral layers.
- Readable charcoal text.
- Restrained, subtle diamond-inspired highlights.
- Minimal shadows and controlled elevation.
- Clear visual hierarchy.
- Luxury feel without visual clutter.

Avoid:
- Excessive gold.
- Heavy gradients.
- Decorative effects that reduce readability.
- Oversized cards with wasted space.
- Random colours on every module.
- Excessive glass/transparency.
- Unnecessary animation.

STANDARDIZE
- One consistent professional font family.
- Heading, body, label, helper text and numeric typography.
- Spacing and padding tokens.
- Border radius.
- Borders, shadows and surface hierarchy.
- Icon sizes.
- Button/input heights.
- Table density.
- Page headers.
- Section containers.
- Status badges.
- Focus, hover, active, disabled, error and loading states.

Numbers ke liye aligned/tabular presentation use karo jahan appropriate ho.

Hover ke time:
- Border thickness se layout shift na ho.
- Text/icon position na badle.
- Row height na jump kare.
- Clipping ya overlap na ho.
- Interactions visually stable rahen.

Shared components fix karo; har page par duplicate CSS patches mat banao.

==================================================
6. DASHBOARD + SALES DASHBOARD — TOP PRIORITY
==================================================

Dono dashboards ek consistent reporting foundation use karein.

A. PERIOD METRICS
Today, MTD aur verified FTD metrics separately aur clearly visible hon.

Har metric ke saath:
- Correct label.
- Applicable date range.
- Value and unit.
- Relevant target.
- Achievement percentage.
- Comparison, only where valid data exists.
- Calculation tooltip/help where useful.

Date controls aur card definitions ek doosre se conflict nahi karne chahiye.

Clearly define:
- Selected date/range kis section ko control karti hai.
- Today/MTD/FTD kis reporting date par anchored hain.
- Custom range ke time cards ka behaviour kya hai.

Aaj ke numbers aur historical selected period ko bina label ke mix mat karo.

B. CATEGORY BREAKUP
Include verified breakdown for:
- Diamond.
- Antique.
- PJWS.
- Kitty.
- Total Sales.

Jahan applicable ho:
- Actual.
- Target.
- Achievement.
- Contribution percentage.
- Relevant quantity/weight.

Unavailable target ko fabricated value se fill mat karo.

C. SHOWROOM-WISE EXPANDABLE BREAKDOWN
Showroom list/table mein:
- Showroom name.
- Total Sales.
- Diamond Sales.
- Antique Sales.
- PJWS.
- Kitty.
- Targets.
- Achievements.
- Relevant additional verified metrics.

Expand karne par:
- Category detail.
- Period detail where useful.
- Target versus actual.
- Kitty contribution.
- Relevant transaction/report drill-down.

Expansion se column alignment ya surrounding layout break na ho.

Summary aur showroom totals reconcile hone chahiye. Attribution rules ki wajah se difference ho to explicitly explain karo.

D. SHOWROOM FILTER
Implement:
- Searchable multi-select.
- Single, multiple and all authorized showrooms.
- Clear selection.
- Selected count.
- Long-name handling.
- Loading and empty states.
- Accessible keyboard behaviour.
- Correct all-showrooms aggregate.

Define karo ki empty selection “all showrooms” hai ya “no showrooms”; UI aur API dono same rule use karein.

Unauthorized showrooms options, API responses aur exports mein visible nahi hone chahiye.

E. DATE/PERIOD FILTERS
Standardize:
- Today.
- This Month / MTD, with clear distinction where relevant.
- Custom date range.
- Existing valid presets.

Business timezone configuration respect karo; Indian operations ke liye Asia/Kolkata use karo unless existing business configuration differs.

Month boundaries, midnight boundaries aur inclusive date ranges correctly handle karo.

Previous-period comparison equivalent elapsed period se ho; partial month ko full previous month se misleadingly compare mat karo.

F. FILTER BEHAVIOUR
- Applied filters visibly show hon.
- Reset predictable ho.
- Relevant navigation ke across state preserve ho.
- Rapid filter changes mein older response newer selection overwrite na kare.
- Charts/cards/tables/export ek hi applied filter state use karein.
- Draft filter selection ko applied data ke label ke saath mix mat karo.

G. EXPORTS
Actual functional reporting/export support implement karo.

Export:
- Same showroom/date/category scope follow kare.
- UI totals se reconcile ho.
- Report title, date range, timezone and generation timestamp include kare.
- Units and column labels clear hon.
- Authorized data hi include kare.
- Full filtered dataset export kare, sirf visible pagination page nahi.
- Empty data aur failure states handle kare.
- Existing export conventions preserve kare; unsupported buttons mat dikhao.

==================================================
7. FOUNDER-LEVEL BUSINESS INTELLIGENCE
==================================================

Founder view sirf sales cards ka collection nahi hona chahiye.

Available and reliable data ke basis par meaningful insights implement karo:

A. WALK-INS
Confirmed source: Reception register / Excel.

Existing register/import flow aur available sample inspect karo.

Define actual source contract:
- Visit ID or reliable deduplication key.
- Visit date/time.
- Showroom.
- Customer/reference identifier, where available and permitted.
- Visit outcome.
- Linked invoice/order/Kitty enrolment, where available.
- Import source/batch reference.

Excel ingestion required ho to:
- Upload validation.
- Column mapping where needed.
- Preview before import.
- Row-level errors.
- Duplicate/re-upload handling.
- Imported/rejected counts.
- Import history.
- Role permissions.

Same file dobara upload hone par visits double count nahi honi chahiye.

Actual source/sample unavailable ho to contract proposal clearly mark karo. Integration live hone ka claim mat karo.

B. CONVERSION
Clearly distinguish:
- Walk-in to purchase conversion.
- Walk-in to Kitty enrolment conversion.
- Existing Kitty customer ki installment payment.
- Same-day versus later conversion, where supported.

Denominator, identity matching aur attribution window define karo.

Visit count aur unique-customer count ko interchangeably use mat karo.

C. PRODUCT / RETURN / EXCHANGE FLOWS
Business taxonomy ke according separately explain karo:
- New jewellery sales.
- Customer returns/refunds.
- Old gold received.
- Exchange-linked sales.
- Relevant inventory movements.

In sab ko ek ambiguous “return” metric mein merge mat karo.

D. ACTIONABLE INSIGHTS
Reliable data ho to include:
- Showroom-wise conversion.
- Average bill value.
- Category contribution.
- Target shortfall.
- Comparable-period trends.
- Kitty enrolment/collection/redemption funnel.
- Return/cancellation ratios with explicit denominators.

Unsupported margin, conversion, profitability ya forecast figures fabricate mat karo.

Missing source par “Data not available” / “Source not configured” dikhana fake zero se better hai.

==================================================
8. APPLICATION-WIDE CONTROLS, TABLES AND FORMS
==================================================

Shared behaviour implement karo for:
- Dropdowns.
- Searchable selects.
- Multi-selects.
- Date pickers.
- Chips.
- Buttons.
- Checkboxes.
- Tooltips.
- Modals and drawers.
- Tables.
- Pagination.
- Notifications.
- Loading, empty and error states.

TABLES
- Proper numeric alignment.
- Stable headers and column widths.
- Long-text handling.
- Clear sorting and filter state.
- Row selection and indeterminate select-all.
- Predictable pagination.
- No clipped menus/tooltips.
- No unexplained right-side gaps.
- No accidental page-wide horizontal overflow.
- Weight and currency units visible.

Jewellery fields mein gross/net weight, grams, diamond carats aur purity labels clearly distinguish karo, actual data model ke according.

FORMS
- Consistent label/helper/error spacing.
- Client and server validation.
- Clear required/optional fields.
- Duplicate-submit prevention.
- Submitting state.
- Correct success handling.
- User input preserved on recoverable error.
- Focus moved to useful error context.
- Unsaved-change protection where needed.
- No silent rejection or success before API confirmation.

LOADING
- Initial load ke liye layout-matched skeletons.
- Table-level loading for table actions.
- Button-level loading for submissions.
- Existing useful data ko every filter change par unnecessarily blank mat karo.
- Refreshing/previous data state clearly label karo.
- Independent sections ko one failure se unnecessarily block mat karo.
- Retry and recovery behaviour implement karo.
- Missing data, empty result and network failure visibly different hon.

==================================================
9. ORDER / VENDOR / CATALOG REMOVAL WORKFLOWS
==================================================

Required operations:
- Single-item remove.
- Multiple selected items remove.
- Eligible all-items remove.
- Wrong vendor-uploaded entries remove.
- Authorized admin/super-admin removal.

Pehle distinguish karo:
1. Catalog product deactivation/removal.
2. Vendor-uploaded draft entry removal.
3. Order line cancellation/removal.
4. Inventory stock adjustment.

Ye same operation nahi hain. Ek generic delete endpoint se sab handle mat karo.

PERMISSION RULES
- Vendor sirf permitted own records modify kare.
- Admin/super-admin verified business rules ke according act kare.
- Role, showroom, tenant and record ownership checks backend par enforce hon.
- Frontend button hide karna authorization nahi hai.
- Super-admin status financial/history integrity bypass karne ka automatic permission nahi hai.

ORDER STATUS RULES
- Vendor confirmation se pehle eligible removal/cancellation allow ho.
- Confirmation ke baad existing approved rules/state machine follow ho.
- Invoiced, fulfilled, stock-posted, payment-linked or otherwise locked records par destructive deletion mat karo.
- Required case mein proper cancellation/reversal workflow use karo.
- Request process hote waqt current status dobara validate karo.

SINGLE / BULK BEHAVIOUR
- Selection count clear ho.
- “Visible page selected” aur “all matching selected” ka difference explicit ho.
- Confirmation mein affected records/count dikhe.
- Ineligible records and reasons explain hon.
- Bulk result mein succeeded/failed/skipped status clear ho.
- Failed operation par UI false success na dikhaye.
- Cross-page selection predictable ho.

ALL ITEMS REMOVED
Agar order ke sab eligible active items remove ho jayein:
- Order ko verified rules ke according cancelled state mein le jao.
- Empty active order mat chhodo.
- Kisi locked/remaining active line ko ignore karke order cancel mat karo.
- Amounts, reservations and related counters correctly reconcile karo.
- Original order and complete history retain karo.

AUDIT / INTEGRITY
Prefer soft deletion/cancellation where records have business history.

Retain:
- Actor.
- Timestamp.
- Reason.
- Original record reference.
- Before/after state.
- Relevant quantities and amounts.

Referenced transactions ka history-preserving treatment mandatory hai.

Atomicity and concurrency:
- Related line/status/stock changes transaction-safe hon.
- Confirm-versus-remove race handle ho.
- Retry/double-click duplicate stock or financial adjustment na kare.
- Bulk all-or-nothing versus partial-success semantics explicitly define karo.
- Partial failure ki wajah se totals/status inconsistent na hon.

Removal ke baad affected lists, details, dashboard counts and cached reports refresh/invalidate hon.

==================================================
10. BACKEND / API REQUIREMENTS
==================================================

Frontend polish ke peeche broken API logic mat chhupao.

Implement/refactor as required:
- Shared reporting calculations.
- Server-side authorization.
- Consistent validation and useful errors.
- Server-side filtering, sorting and pagination.
- Aggregate totals over full eligible dataset.
- Stable identifiers.
- Correct date boundaries.
- Consistent null/zero handling.
- Decimal-safe values and unit contracts.
- Cache invalidation.
- Transaction-safe workflow changes.
- Safe, documented migrations where necessary.

Avoid:
- Entire production-scale dataset browser mein download karke totals calculate karna.
- Current table page ko grand total banana.
- N+1 queries.
- Per-showroom API waterfalls where a safe aggregate endpoint is appropriate.
- Frontend/backend formula duplication that can diverge.
- Client-supplied ownership/role ko trust karna.

Performance optimization query/profile evidence se karo. Indexes ya caching blindly add mat karo.

==================================================
11. MOBILE + RESPONSIVE BEHAVIOUR
==================================================

Mobile requirement:
Dense aur operationally usable ERP layout chahiye—not oversized stacked cards and endless scrolling.

Lekin density ke naam par unreadable text aur tiny tap targets mat banao.

Implement:
- Compact, readable summaries.
- Useful column prioritization.
- Controlled horizontal scrolling inside wide tables.
- No accidental body-level overflow.
- Practical mobile filter drawer/sheet.
- Accessible bulk actions.
- Proper modal/drawer sizing.
- On-screen keyboard ke saath usable forms.
- Long showroom/product names ka safe handling.
- Touch interaction without hover dependence.

Validate representative widths:
360, 390, 768, 1024, 1440 and 1920 px.

Shared shell/components har breakpoint par verify karo; critical workflows desktop aur mobile dono par end-to-end test karo.

Accessibility:
- Keyboard navigation.
- Visible focus.
- Labels and accessible names.
- Adequate contrast.
- Status information colour-only na ho.
- Zoom/reflow checks.
- Reduced-motion support where animation exists.

==================================================
12. QA — PROVE THE IMPLEMENTATION
==================================================

Testing ko last-minute formality mat samjho.

A. ENGINEERING CHECKS
Project-supported:
- Formatting/lint.
- Type checking.
- Unit tests.
- Integration tests.
- Production build.
- Browser/E2E checks where available.

Existing baseline failures aur newly introduced failures separately report karo.

B. DASHBOARD RECONCILIATION
Verify:
- Main Dashboard = Sales Dashboard for identical metric/scope.
- Summary = eligible showroom breakdown.
- Drill-down = parent metric.
- Export = UI filtered totals.
- Category totals follow verified overlap rules.
- Kitty collection/redemption double counting absent.
- Combined achievement uses correct denominator.
- Full dataset aggregates, not page-only totals.

C. EDGE CASES
Test:
- No records.
- Zero/missing targets.
- Null/missing source data.
- Single/multiple/all showrooms.
- Unauthorized showroom requests.
- Month/year boundaries.
- Custom ranges.
- Returns/cancellations.
- Rapid filter changes.
- Slow/failed requests.
- Large values and long text.
- Empty last pagination page after deletion.

D. ORDER / CATALOG TESTS
Test:
- Vendor own versus another vendor’s record.
- Admin/super-admin rules.
- Single eligible removal.
- Mixed-eligibility bulk removal.
- All eligible items removed.
- Confirmed/locked record rejection.
- Concurrent confirmation/removal.
- Retry/double-click.
- Audit history retention.
- Stock/order/dashboard consistency.

E. VISUAL CHECKS
Inspect actual running app:
- All discovered active pages.
- Major role-specific states.
- Forms/modals/drawers.
- Hover/focus/disabled states.
- Loading/empty/error states.
- Table overflow.
- Desktop/mobile layouts.

Browser tools available hon to real screenshots capture karo. Generated mockups ko implemented screenshots mat bolo.

==================================================
13. EXECUTION ORDER
==================================================

Phase 1:
Repository audit, baseline, route inventory and metric contracts.

Phase 2:
Dashboard/API correctness, permissions and order lifecycle integrity.

Phase 3:
Shared design system and common component improvements.

Phase 4:
Complete Dashboard and Sales Dashboard implementation.

Phase 5:
Orders, vendor uploads, catalog and inventory workflows.

Phase 6:
Remaining active modules, forms and responsive refinement.

Phase 7:
Founder BI and verified reception/Excel integration work.

Phase 8:
Full regression, reconciliation, performance checks and visual QA.

Phases interconnected hon to intelligently reorder kar sakte ho, but scope silently reduce mat karo.

Normal issues discover hone par fix karo. Major new business functionality jo stated scope se unrelated ho, uske liye uncontrolled scope expansion mat karo.

Maintain a concise progress tracker and share meaningful progress, verified findings and genuine blockers—not constant low-level narration.

==================================================
14. DEFINITION OF DONE
==================================================

Task complete tab maana jayega jab:

- All discovered in-scope active pages reviewed and updated hon.
- Shared visual system consistently applied ho.
- Main Dashboard and Sales Dashboard accurate and reconciled hon.
- Kitty properly represented ho without unsupported/double-counted totals.
- Today/MTD/FTD definitions verified and consistently implemented hon.
- Showroom search, multi-select and expandable breakdown functional hon.
- Exports actual filters, permissions and totals match karein.
- Vendor/admin item removal and bulk workflows verified hon.
- Order status/history/inventory integrity preserved ho.
- Forms and loading/error/empty states consistent hon.
- Desktop/mobile critical workflows usable hon.
- Available automated checks run hon and results honestly reported hon.
- No new unaddressed critical console/runtime/authorization errors hon.
- Changed business/API contracts and migrations documented hon.

“Component ban gaya” ka matlab “feature complete” nahi hai.
Feature complete tab hai jab actual page par integrated, actual API se connected, authorized and verified ho.

==================================================
15. FINAL HANDOVER
==================================================

Final response mein provide karo:

1. Implementation summary
   - Kya actually change hua.
   - Important design and workflow decisions.

2. Module-by-module completion matrix
   - Module.
   - Implemented changes.
   - Frontend/API coverage.
   - Desktop/mobile verification.
   - Status.

3. Metric definition summary
   - Total Sales.
   - Kitty.
   - Today/MTD/FTD.
   - Category mappings.
   - Targets/achievements.
   - Conversion and returns, where implemented.

4. Technical changes
   - Important files/components.
   - API/schema changes.
   - Dependencies, if any.
   - Migration/setup steps.
   - Rollback notes for meaningful data changes.

5. Verification evidence
   - Commands actually run.
   - Pass/fail results.
   - Reconciliation checks.
   - Actual screenshots, where tools allow.
   - Tests/checks not run, clearly labelled.

6. Remaining blockers, only if genuinely present
   - Exact missing dependency/access/business definition.
   - Affected feature.
   - Work completed around it.
   - Minimum input needed to resolve it.

“Everything completed” tabhi bolo jab evidence support karta ho.
Missing data, inaccessible environment ya unverified behaviour ko complete mark mat karo.

FINAL INSTRUCTION

Ab existing repository inspect karke actual implementation start karo.

Mujhe recommendations-only response, cosmetic patch, disconnected mockup ya half-finished redesign nahi chahiye.

Goal hai:
A coherent premium jewellery ERP, trustworthy founder dashboards, reliable workflows, consistent controls, and verified desktop/mobile usability—implemented in the existing local app and API.