# Owner decisions — 14 September 2026

These answers came from the owner during implementation of the four root briefs. They settle questions that code and documents could not. They supersede "pending owner clarification" notes in `MASTER_TRACKER.md` and the matching open questions in `GAP_PLAN_2026-09-14.md`.

| Plan question | Decision | Unblocks |
|---|---|---|
| OQ-01 FTD | **FTD = "For The Day"**: one selectable business date in IST, shown beside Today and MTD. It is not FYTD or YTD. | W8-06 (FTD part) |
| OQ-02 Thank-you trigger | Thank-you calls are generated for a **new Kitty account opened** and a **new purchase** (finalized sale) only. They are not generated for maturity, closure or redemption. | W9-05 |
| OQ-02 SLA / assignee | Each task is assigned to the **RSO on the bill or Kitty enrolment** and is **due 24 hours** after the event. Tasks are created only for events from go-live forward. Any backfill is admin-only and must be previewed before it runs. | W9-05, W11-02 (backfill part) |
| OQ-05 Customer 360 access | Access is **role-scoped**. super_admin and admin see all customers. branch_manager, manager and floor_manager see customers of their authorized showrooms. RSO/user roles see only customers they own or have an assigned task for. Phone and email are masked below manager, except on the RSO's own assigned tasks. | W8-04 |
| OQ-04 Walk-in tables | The owner approves **`crm.walkin_visits`** and **`crm.walkin_import_batches`**. Approval covers local implementation; applying the migration in production needs separate deployment authorization. Other proposed tables (`audit.entity_change_events`, link overrides, contact preferences, celebration events) are **not** approved yet. | W11-01 (storage) |
| OQ-08 Ordering gate | **Per-showroom interim completeness.** A showroom may order when its own stock fetch succeeded today with rows, labelled "interim completeness" everywhere. Showrooms without such a fetch stay blocked. The latest same-day fetch replaces earlier fetches for that showroom. | W8-03 |
| OQ-07 Legacy vendor orders | **Reviewer cutover.** An admin or inventory reviewer may mark old completed orders "represented in stock", giving an audited reason. Orders with no branch need a reviewer to attribute one before they count. Lines with no pieces norm (for example Others) are outside capacity. | W8-01 |
| OQ-13 Kitty headline | The headline is **gross new Kitty value**: enrolment value in the period, the same basis as Kitty achievement. Collections and redemptions are shown separately and are never added to Total Sales. | W8-06 (Kitty part) |

## Third batch (same day)

| Plan question | Decision | Unblocks |
|---|---|---|
| OQ-18 Palette | **"Pearl & Platinum" is adopted app-wide.** It uses platinum neutrals (canvas `#f7f7f5`, border `#e3e5e8`, text `#1c2024`, muted `#656c75`). Gold (`#94681e`) is kept for actions only. Ice-blue (`#48688f` / `#eef3f8`) marks provenance, scope and as-of labels. Table text is 13px. The category colour for Others becomes `#6d5bb0`, because the old `#5e4269` failed the colour-validation checks. Reference: [design canvas](https://claude.ai/code/artifact/2cef3ac7-72e9-4bda-a9f9-d7ec79065fa0). | W7-02, W7-03, W10-05 (palette part) |
| OQ-10 Cancellation after vendor confirmation | **Inventory or admin finalises** the cancellation with a vendor reference and reason; no vendor acceptance step. Only the unreceived remainder is released, and received history stays intact. Returns default to "replacement expected". Only admin may write off. | W8-02, W10-01 (part) |
| OQ-09 Norm stock basis | **Norm stock S counts all on-hand tags.** NW (grams) is authoritative for gold, PJWS and others; Carat is authoritative for diamond. Reserved and in-transit pieces are shown separately but still counted. | W9-03 (part) |
| OQ-04 Further tables | The owner approves **`audit.entity_change_events`**, **`crm.customer_link_overrides`** and **opt-out columns on `crm.customers`**. Hard delete of employees, branches and staff **becomes deactivation**. As before, approval covers local implementation only. | W8-05, W9-01, W9-02, W10-02 |

Provisional defaults are labelled wherever they are used. They apply only where an answer is still missing: who may set opt-outs, who may link or unlink records, receipt tolerance, untagged deliveries, excess receipts, the source-reversal task policy, and the walk-in register's column meanings.

## Fourth batch (same day)

| Plan question | Decision | Unblocks |
|---|---|---|
| OQ-11 Advance orders | Customer advance orders **sit outside incoming commitments** and never use showroom replenishment allowance. Their pieces count in stock only after they arrive, like any on-hand tag, and they are listed separately. | W9-06 (advance-order part) |
| OQ-12 Norm rights | **Norm increases need approval.** A branch manager proposes; inventory or admin approves before the allowance grows. Decreases apply immediately. Every change is audited. | W9-04 (rights part) |
| OQ-14 New customer | **There is no history-length rule.** A customer is "New" when their first qualifying purchase in all available data falls in the period. It is always labelled "new within available history", with the history start date shown. Customers or bills that cannot be linked stay Unknown/Unlinked. | W10-03 (new/existing part) |
| OQ-16 Blank inputs | Blank target, incentive and salary inputs **keep the current ₹0 treatment**. Payout math does not change. The editor warns before saving and names each blank field that will count as 0. | W10-04 (blank-input part) |

## Seventh batch (after Waves 0-1)

These questions came up during Wave 0–1 implementation (see `IMPLEMENTATION_LOG_2026-09-14.md`, "Carried forward after Waves 0-1"). The owner chose the recommended option on each one.

| Question | Decision |
|---|---|
| Sign-out scope (W1-01) | Signing out, resetting a password, or an admin changing a password **ends every session on every device**. This keeps the current implementation, and no new table is needed. |
| Who sees linked-bill totals (W1-06) | Linked-bill totals **follow the Customer 360 role scope**. Admins see all customers. Managers see their showrooms' customers. RSOs see only customers they own or have a task for. |
| Deactivated showrooms in past MIS (W1-05) | **Past periods keep the showroom's customers and sales, labelled "Closed showroom"**, so historical totals stay unchanged. Deactivated showrooms are excluded only from selectors and new work. This reverses the W1-05 behaviour, which removed them. |
| Invalid Kitty cut-off (W1-08/W1-09) | The page **shows a warning, then saves**, consistent with the targets decision. It does not block saving. |
| Vendor dispatch step (W1-02) | **Add a vendor "Dispatched" step** with a dispatch date and reference, for catalog and replacement orders. Dispatched quantity shows as in transit, and it still holds norm capacity until a receipt is verified. |
| Cart submission and retries (W1-02) | Showroom staff **submit draft carts for approval**; inventory or admin then send them to the vendor. On a retry, **empty and missing remarks count as the same request**. |

## Design approval

On 14-Sep-2026 the owner reviewed the [design canvas](https://claude.ai/code/artifact/2cef3ac7-72e9-4bda-a9f9-d7ec79065fa0) and approved all eight screens: Main Dashboard (desktop and mobile), Pearl & Platinum tokens, Customer 360, Calling workspace (desktop and mobile), Norm coverage → order, and Order exceptions. UI packages must use the canvas as the reference for structure, states and copy, and must build it with the app's shared components.

## Fifth batch (same day)

| Plan question | Decision | Unblocks |
|---|---|---|
| OQ-13 RSO visibility | An RSO (user role) sees **their own figures in full plus their showroom's total**, labelled "Showroom total". They never see other showrooms or other RSOs. | W8-06 (RSO part) |
| OQ-17 Export rights | **Export rights are the same as view rights.** An export covers exactly the viewer's authorized scope and filters, with the same contact masking as the screen. This is enforced on the server. | W7-06, W10-07 (export part) |
| OQ-06 Do-not-contact | **Any staff member can set it** (for example during a call) and must give a reason. **Only a branch manager or above can clear it**, for their showrooms. Every change is audited. | W9-02 |
| OQ-15 Reversal and backdating | When a source bill is fully returned or reversed, its pending thank-you task **moves to "needs review"** with the reason. It is never auto-cancelled or deleted. **Manual call logs can be backdated by up to 24 hours**; the attempt time is stored separately from the entry time. | W9-05, W11-02, W5-01 |

## Sixth batch (same day)

The owner asked for recommendations and accepted the recommended option on every question.

| Plan question | Decision | Unblocks |
|---|---|---|
| OQ-10b Over-norm approval | An order that was already submitted, and so already counted, **may be approved after a norm reduction**. The approver must give a reason, which is audited. Any quantity increase stays capped. | W9-03 |
| OQ-11 Catalog identity | A vendor catalog product is a **quantity SKU**. Open orders in pending, sent and confirmed states use up its piece count across all showrooms, so the same pieces can never be ordered twice. | W9-06 |
| OQ-11 Advance order closure | Cancelling after dispatch **requires a disposition**: returned to vendor, kept at HO, or moved to showroom stock. Admin can mark an order done **only with a receipt reference**. | W9-06 |
| OQ-12 Norm rules | **Strict.** Exact-weight (zero-width) slabs are rejected. Product names found in stock appear as "not configured" suggestions. MFG and category norms are for monitoring only and do not cap ordering. | W9-04 |
| OQ-13 Target tier and founder BI | Overall achievement uses the **base (first) target tier**. "Old gold received" comes from the **payments GEP mode** and is never counted as new sales. Walk-in conversion is visible to admin and above. | W8-06 |
| OQ-14 Bills and occasions | **Only real sale bills count as bills.** Advance and booking payments appear under Payments only. A 29-Feb occasion reminds on **28-Feb** in non-leap years. No invoice-to-advance link is guessed. | W10-03 |
| OQ-15 Dispositions and call records | The standard disposition list is: Satisfied, Interested in more, Callback requested, Visiting showroom, Kitty payment promised, Issue reported, Not interested, Do not contact. Admin can extend it. Celebration calls use the **same call/task history**. Scheme call status **splits** into call result and customer outcome. | W11-02, W5-01 |
| OQ-16 Payout rows | The incentive report shows **every showroom even at ₹0**, plus an **"Unassigned"** row, so totals reconcile. | W10-04 |
| OQ-17 Vendor administration and SLAs | Only **admin and inventory** manage vendor accounts. Approved catalog photos **require sign-in**. Deactivating a vendor keeps their open orders open for receipt. An order is overdue when it is not **confirmed within 2 days, delivered within 15 days, or verified within 2 days** of arrival. | W10-07, W5-02, W6-02 |
| OQ-03 Walk-in visits | One visit is **showroom + visit date + mobile number**, using the register serial number when the sheet has one. Branch managers and above upload for their own showrooms. Same-day and 7-day conversion are reported separately. | W11-01 |
| OQ-03 Walk-in label | Until reception register visits are imported, legacy CRM figures that count customer-ID creation are **renamed "Customer IDs registered"**. Once visits are imported, a real "Walk-ins" figure from those visits appears alongside it. The two are never mixed. | W10-06 |
| OQ-18 Brand and loading | **Remove the Anvatrix logo** from the loader and **replace the gem, sparkle and ring category icons** with neutral line icons. Dashboard sections **load independently**. Training video captions are optional. | W10-05, W7-02, W4-01, W4-02, W3-06 |

Still open: only two points. The meaning of some Kitty amount fields: the app shows them under their JewelDB source names until confirmed. The reception register's exact column meanings: the import uses a column-mapping step until a sample sheet is shared. Every other planned package is unblocked.

## Eighth batch (19-Sep-2026, cleanup triage)

The cleanup triage found 29 questions the earlier batches did not settle. The owner accepted the recommended answer on 27 of them. They approved one exception to the no-new-packages rule (U105), and one item (U266) waits for a sample register page from the owner. Refs are the cleanup item ids (U###).

| Ref | Decision | Change needed |
|---|---|---|
| U017 | Showroom managers see vendor catalog approvals and removals **on refresh**. No live feed. | None |
| U044 | Everyday body text goes **from 12px to 13px** on desktop and tablet, and from 11.5px to **12px on phones**. Tables are already 13px. | Yes |
| U067 | The sales-mix short label stays **"PJWS"**. The full "Antique / PJWS" is shown beside it. | None |
| U071 | Removable active-filter chips show **on computers too**, not only on phones. | Yes |
| U075 | If the replacement pre-check cannot run, **Send stays allowed with a warning**. The send re-checks every piece and sends nothing if any piece is refused. | None |
| U078 | Re-assigning a follow-up to the **same employee** who holds the claim goes through quietly: the claim is kept, with no take-over prompt and no take-over audit entry. | Yes |
| U091 | "Pending Send" queue priority: **vendor-rejected first**, then orders unsent for more than 24h, then the rest, oldest first. | None |
| U093 | Customer References and Google Reviews show **one error with one "Try again"**. The other sections show "Unavailable". | Yes |
| U105 | **Exception approved:** install **axe-core** as a test-only web devDependency for automated accessibility checks on the vendor-orders and incentive screens. It never ships in the app. | Yes |
| U113 | Order exceptions keep the **handling team (Inventory / Admin)**. There is no per-person assignment and no "Assigned to" filter. | Yes (remove filter) |
| U114 | Follow-up MIS stays **a tab** on Customer Follow-ups, with no separate menu entry. | None |
| U139 | In Excel exports, **Vendor ID and Training Session ID are numbers**, so they sort 1, 2, 10. Codes stay text. | Yes |
| U158 | Month comparison stays as is. A finished month is compared with the **whole previous month**. A month in progress is compared with the **same days**. | None |
| U160 | Dashboard rupee amounts stay **ordinary JSON numbers**. They are exact to the paisa for realistic totals. | None |
| U165 | Hiding an RSO from the "no target set" alert, or restoring them, is **recorded permanently**: who, when and why. | Yes |
| U172 | "In-transit" means **vendor-dispatched pieces not yet received**. | Comment only |
| U180 | Old exact-weight norm slabs **keep counting** until inventory widens them. MFG and category norms, which are monitoring only, may be saved directly by a branch manager, with the change recorded. Norm changes are logged in the stock-order history. | None |
| U186 | The six thank-you task working rules are **accepted as implemented**. They are no longer provisional. | Labels only |
| U200 | Vendor delivery rules: (a) a delivery first seen at KHO **counts for the showroom**; (b) an old order may be attributed to a closed showroom **for history only**; (c) an admin's send remark of at least 3 characters **is the over-norm reason**; (d) a separate **"represented in stock"** receipt state; (e) a visible **"legacy"** mark. All temporary defaults are confirmed. | Yes |
| U207 | Bill and Kitty link corrections stay **admin-only**, with no second approver, the same showroom only and no merges. They are no longer provisional. | Labels only |
| U214 | The Customer purchase report gets **"Never purchased"** and **"History unknown"** filters. "Never purchased" is enabled only once the sales-history start date is set. | Yes |
| U223 | KHO keeps showing at **₹0** on the payout page. | None |
| U229 | **No training-video subtitles** for now. | None |
| U240 | Vendor Turn filter buttons **stay visible**. The unused animated **Anvatrix intro is deleted**. | Yes |
| U248 | The stock piece-list download **keeps its limit** (about 31,000 pieces). | None |
| U254 | (a) The **CRM Dashboard and its export open to admin**. (b) Removed catalog products **keep their photo on old orders**, and sign-in is still required. | Yes |
| U263 | **No per-showroom "keeps a reception register" setting** for now. The "has made a sale" rule stays. | None |
| U266 | **Waiting on the owner:** one real reception register page (Excel or photo, with names and phones hidden) to fix the column meanings. Until it arrives, uploads use the column-matching step, labelled provisional. | Blocked on sample |
| U272 | Birthday and anniversary tasks are **history only**, kept out of to-do lists and task totals. Kitty "Paid / resolved" is allowed for do-not-contact customers. An RSO **cannot** create a follow-up for another RSO's customer; a manager can. | None |

## Ninth batch (19-Sep-2026, design QA and late triage)

The design audit compared the built screens with the approved canvas. Where the canvas conflicted with an earlier decision or with what the data can support, the owner decided as follows. The owner took the recommended option except where marked.

| Topic | Decision |
|---|---|
| Main Dashboard "Sales by head" | Build the canvas card: Total sales plus Gold plain, Diamond, Antique / PJWS and Others. **Gold plain and Others show sales with "Target not set"**; the target heads stay sale, diamond, antique and kitty. Business Insights stays below Showroom performance, for admin and above. |
| MTD window | **MTD stays live through today**, including today's sales so far, the same as the Achievement page and targets. It is labelled "includes today till HH:MM". It does not switch to complete days only. |
| Kitty amounts | Build the canvas Kitty layout (gross new value as the headline, new accounts, collections, linked sales), but **keep the JewelDB source field names** on amounts until the owner confirms what they mean. Customer 360 shows no paid-to-date, due, overdue or redeemed figures until then. |
| Calling: call log steps | **Two steps as on the canvas.** (1) Did the call connect: Connected / No answer / Busy / Switched off / Wrong number. (2) What the customer said: the OQ-15 dispositions. Nothing is pre-selected. The MIS shows staff-logged connected calls separately from calls confirmed by a calling system. |
| Calling: step 3 (**owner chose the canvas, not the recommendation**) | "Complete and schedule a callback" **completes the task and creates a new linked callback task**. The **assigned RSO may hand a task over** to another staff member in their showroom scope, with a reason, audited. This moves the task only, never customer ownership. Managers keep their reassign rights. |
| Calling: queue tabs | Due today / Overdue / Thank-you / All active, with live counts and a "Customer, phone or bill" search. There are no No-purchase, Occasions or Kitty tabs. |
| Calling: screen name | Stays **"Customer Follow-ups"**. |
| U027 "Last saved by" on incentive and scorecard setup | **Not now.** The existing overwrite protection covers the risk. |
| U219 Customer MIS summary table | **Not now.** First time the report on the live system; add the table only if staff find it slow. |
| Norm cart over the cap | The cart **blocks Send** for a vendor group when a norm scope's selected pieces exceed its allowance, and says how many to remove. The norm drawer uses the canvas copy: "Order from norm · product slab", with the category and the net-weight basis. The owner's 18-Sep hand edits are kept. |
| Order exceptions: ageing table | Add "Open pieces by vendor and age". **Age = days since the order was sent to the vendor**, one rule for every open state. Undated pieces have their own column. Pieces waiting for stock proof count as open. |
| Order exceptions: tab names | Canvas names: No verified receipt, Receipt issues (receipt exceptions plus receipts awaiting verification), Waiting for stock fetch, Old orders to review, Mapping issues, Cap rejections. **Plus two tabs: Advance orders and Cancellation requests.** |
| Order exceptions: columns | "Product · slab" and "Effect" are added **only on order-line rows**. Receipt and order rows are unchanged, so every count stays the same. |

### How the ninth-batch calling decisions were built (DESIGN-R2-G3-FU4)

Recorded here so the decision and its implementation stay in one place. Codes, not copy, so a later
rename cannot silently change the meaning.

- **"Complete and schedule a callback"** is next state `completed_callback`: it closes the task
  (stored state `completed`) AND creates a new task with workflow `callback` for the same customer and
  the same assignee, due at the chosen time, linked to the closed task through
  `source_event_key` = `callback:<task id>:v<version>`
  (`backend/src/services/customerWorkflow.service.js`, `CALL_NEXT_STATES`, `CALLBACK_WORKFLOW`,
  `callbackEventKey`).
- **Hand over** is next state `handed_over`: the task moves (stored state stays `in_progress`) to
  another team member inside the task’s showroom scope, with a reason, and writes the audit event
  `task_hand_over`. Customer ownership never moves.
- **The MIS field** for staff-logged connected calls, kept apart from calls a calling system confirmed,
  is `connected_logged_calls`.
- **Older business outcome codes** (interested, follow_up, …) are still accepted from an older client
  and count as reached, so they read as Connected in step 1 and may carry a disposition.

## Tenth batch (20-Sep-2026, the 28 blocked cleanup items)

The cleanup left 28 items blocked: 5 need a production deployment and 23 needed the owner. The owner settled all 23.

| Topic | Decision |
|---|---|
| 11 small visual and label choices | All as recommended: daily-ledger label gap uses the page's own 4/8px; Customer Directory shows the linked-bill count with the amount beneath; the Scheme Calling block is "Purchases and linked records"; standalone text buttons get side padding (inline Retry-style buttons unchanged); norm coverage "is-high" stays ink; the coverage note speaks for the applied filter window; the shared date control is platinum, not white; `.pill-danger` and `.pill-info` move onto tokens; the phone picker gets a scrim; one shared viewport hook serves the three fixtures; typing a password marks a drawer dirty. |
| Receipt settlement vs a pending cancel request | When a receipt settlement closes an order as cancelled_by_manager, the **pending post-confirmation cancellation request is cleared automatically, with an audit event**. |
| Closed showroom in the Daily Ledger | A closed showroom with historical rows **stays in the Showroom dropdown for past dates**, labelled "Closed showroom" (the same rule as Customer MIS). |
| Dead photo subquery in vendorOrder.service.js | **Remove** the unused cover_photo_path subquery. Every other 18-Sep owner edit in that file stays untouched. |
| "Open N MTD bills" drill link | **Add a bills section to the existing Showroom detail page** (server-side filters, fixed 15 rows, export = view), then wire the dashboard link to it. |
| Home quick-access tiles | **Remove** the 9-tile grid at the bottom of the Home dashboard. The sidebar already carries every link and the canvas has none. |
| Unused npm packages and tooling | **Remove the unused `three` dependency.** No eslint / vitest / React Testing Library / hosted CI for now. |
| Kitty "paid to date" | **Installment amount × paid installments**, labelled as calculated from installments. |
| "Customer since" and the relationship owner | **Customer since = the date that showroom's customer ID was created** (their first visit). Customer IDs are per showroom, so when IDs are linked the oldest date leads and each showroom's own ID and date is listed below. **Relationship owner = the RSO of the most recent sale or Kitty**, shown as "name · since &lt;that bill's date&gt;", because the RSO can change from bill to bill. |
| WhatsApp consent | **Assume every customer consents.** Staff can set "No" for a customer who objects, and the existing do-not-contact rule still blocks contact. |
| CRM Overview walk-in column | **Add** the Walk-ins column to the showroom table (it also stays in the expanded row). |
| Founder figures (old gold, Customer ID conversion) | **Give them their own API endpoint**, separate from the dashboard's main call. |
| The 5 deployment items | Written into the handover's DEPLOY ORDER checklist, in the order they must run: the three migrations, the nginx `/uploads` confirmation, and **keeping ALLOW_SSE_QUERY_TOKEN on for exactly one release** before the old token path is deleted. Nothing touches production until the owner authorizes a deployment. |

## Eleventh batch (20-Sep-2026, new vs existing customer business)

The owner asked for a new capability: how much of a month's sales and Kitty came from NEW customers and how much from EXISTING ones, as count and value, showroom-wise and RSO-wise.

| Point | Decision |
|---|---|
| Where it appears | **All three:** a Sales Dashboard card (Sales and Kitty separately, count and value), a column in the showroom table, and a new Customer MIS tab with the full showroom-wise and RSO-wise table, filters and Excel export (export rights = view rights). |
| What "new" means | **Both, with a toggle:** "New to Sunaar" (the customer's first purchase anywhere, using linked customer IDs, so nobody is counted twice) and "New to this showroom" (first purchase at that showroom). The card states which basis is selected, and warns that the per-showroom basis does not add up to the company total. |
| Kitty | A Kitty enrolment counts as "new customer" only when the customer had **no earlier bill and no earlier Kitty account**. |
| Customers with missing history | A **third bucket, "History unknown"**, for customers whose earlier bills fall before the available sales history. They are never counted as new. Every view states which window the history covers. |
| Basis | Only real sale bills count as bills (OQ-14). Kitty value is the gross new Kitty value, reported beside sales and never inside them. Figures follow the C360 role scope and masking. |

## Twelfth batch (20-Sep-2026, customer identity)

The owner explained how customer IDs really work, and settled how identity is decided.

| Point | Decision |
|---|---|
| Customer ID is not unique on its own | A customer ID repeats across showrooms: CHK can have "1" and MMK can have "1", and they are different people. **Identity is showroom code + customer ID.** (The code already does this: `crm.customers` is `UNIQUE (branch_id, cust_id)` with a stored `unique_customer_id` of `branch_id/cust_id`, and the reception-register lookup filters by branch. Verified 20-Sep.) |
| Inside one showroom | **One person has one customer ID per showroom.** Duplicates inside a showroom are not expected. |
| Every bill has a customer ID | Bills always carry a customer ID, so new + existing + history-unknown covers the whole sales figure. |
| Linking the same person across showrooms | **Link automatically on the mobile number alone** (the owner chose this over the safer name check). A number links only when it is exactly 10 digits, starts with 6-9, and is not a junk placeholder. Junk, owner-confirmed: any all-same-digit number (**9999999999** especially, which staff use as a placeholder, plus 0000000000 and the rest), straight runs such as 1234567890 or 9876543210, and anything blank or shorter than 10 digits. Those customers never auto-link. Each link records that it was made automatically from the mobile number, Customer 360 says so on the profile, and an admin can unlink — a shared family number can put two people in one profile until they do. |
| Effect | The linked profile is what "New to Sunaar", Customer 360 totals, the C360 role scope and masking all use. |

## Thirteenth batch (20-Sep-2026, the five items the sweep stock-take could not settle)

The read-only stock-take of the 87 remaining sweep items found five that no file in the repository could settle. The owner answered four; the fifth needs production access, not a decision.

| Topic | Decision |
|---|---|
| Vendor Orders list export (CLEANUP-R4-G1-FU1) | **Add the Download XLSX button** to `/vendors/orders` for `branch_manager`, `manager` and `floor_manager`. The server already grants them this export under OQ-17 (`exportPolicy.js` `VENDOR_ORDER_VIEW`); only the button was missing. The sheet carries exactly the filters applied on screen. No role list changes. |
| Month control on the eight target pages (CLEANUP-R4-G3-FU7) | **Keep the current U225 behaviour** — inline field from 768px, phone filter drawer where a pick is a draft until "Apply month". No revert. |
| Sales Dashboard layout (DESIGN-R2-G1-FU10) | **Re-lay the Sales Dashboard to match the Main Dashboard**: the "Sales by head" `[data-head-col]` grid replaces the `TargetHeadKpi` strip, and `KittyMtd` ("Kitty · MTD", gross new Kitty value) replaces `KittyOverview`. Both pages must share ONE implementation lifted into `web/src/components/sales/DashboardParts.jsx`, never copied markup, so the same figure can never read differently on the two pages. Update `dashboard-definitions.browser.mjs` accordingly. The owner's reason: one figure shown two ways confuses staff. |
| Focus ring colour (CLEANUP-R2-G7-FU5) | **Switch the 12 legacy `:focus-visible` rules in `shared.css` to the `--color-focus` / `--color-focus-ring` pair** (gold-600 `#94681e` with a 34% halo). Only those `:focus-visible` rules change; every other `var(--gold)` use — fills, borders, gradients, `is-active`, payment-method colours — stays. Update `ACCESSIBILITY.md` so the aliases are no longer grandfathered for these. |
| nginx `/uploads` passthrough (CLEANUP-R2-G1-FU4, OQ-17) | **NOT a decision — it needs production access.** See the assessment below. |

### OQ-17 follow-up: what the legacy `/uploads` exposure actually is (assessed 20-Sep)

Read from the code, not assumed:

- **Not exposed.** Every photo uploaded since 26-May-2026 is stored as BYTEA in `vendors.product_photos.file_data`; `imagePipeline.js` writes nothing to disk for new uploads. Customer photos, training media and every other attachment also live in the database. None of these can be reached through a web-server path at all.
- **Exposed only if nginx is misconfigured:** the pre-May-2026 vendor product photos that still sit on disk at `<UPLOAD_ROOT>/vendor-products/<vendor_id>/<product_id>/img-<n>.webp`. The app guards them — `photo.routes.js createLegacyUploadsRouter` answers 404 without a valid signed link, before any database read — but an nginx `location /uploads { root … }` block would serve those files straight from disk and never reach the app. `server.js` mounts the guarded router at both `/api/uploads` (safe: nginx already proxies `/api`) and `/uploads` (the one that depends on the nginx rule).
- **No nginx configuration exists anywhere in this repository**, so whether such a block exists cannot be answered here. The repository holds no deployment configuration at all.

**Permanent fix that needs no server access (offered, and the owner deferred it on 20-Sep):** backfill the remaining on-disk photos into `file_data` and then remove the disk copies. The read path already prefers `file_data` and only falls back to disk when it is NULL (`vendorProduct.controller.js:468-475`), so the backfill is transparent and loses no photo. Once the files are gone, an nginx passthrough has nothing to serve and the guard no longer depends on a server setting.

| Point | Decision |
|---|---|
| Backfill the legacy photos now? | **Owner (20-Sep): not now — leave it.** Finish the remaining implementation work first. This stays an OPEN ITEM in the handover, with the assessment above, so the owner can decide later. |
| What must still happen before or at deployment | Confirm in writing that production nginx has **no** `location /uploads` block serving the directory from disk, and that `/uploads` and `/api/photos` are proxied to the Node app so the signed-link check runs. If nginx does serve it from disk, that is a live access-control gap for the legacy vendor photos and needs its own remediation item (remove the passthrough, then verify that an unauthorised viewer gets 404 for a signed-photo path). |
| Meanwhile | The prose warnings in `imagePipeline.js` and `photo.routes.js` stay exactly as they are. No code change was made for this item. |

### The three items sweep session 1 reported blocked (answered 20-Sep, after the outage)

| Topic | Decision |
|---|---|
| Change history panel (CLEANUP-R3-G3-FU3) | **Build it now.** The backend half is already live and unconsumed (`GET /org/history`, `entityChange.service.js`), and `web/src/api/org.js` has no history client. Add the client and a History panel to the Organization and Target screens so staff can see who changed what and when. The owner chose this over deferring. |
| Table state heading case (DESIGN-R2-G5-FU8) | **Sentence case for every shared table state heading, error AND empty** — "No admins yet", "Could not load records". Nothing in UI_CHECKLIST.md, DESIGN.md, DESIGN_SYSTEM.md or the approved canvas stated a case rule, so this batch sets it. Wording and meaning do not change, only the case. Apply it in one pass so no screen is left mixed. |
| Calling workspace meta line (DESIGN-R3-G2-FU7) | **Add the richer meta line.** Both figures already exist: the eligible-bill count is in the detail payload and already rendered elsewhere, and "customer since" has its definition in OWNER_DECISIONS batch 10 (the date that showroom's customer ID was created; with linked IDs the oldest date leads). Show them under the customer name so staff calling a customer can see at a glance whether they are new or long-standing. Missing data is shown as "Not available", never as zero or a blank. |

## Fourteenth batch (20-Sep-2026, the verified gap hunt)

A read-only hunt ran ten lenses over the four briefs, the twelve decision batches and the code, and every finding was put to an adversarial verifier before it survived. Fifteen real gaps remained; three needed the owner.

What the hunt found to be SOUND, and therefore must not be "fixed" later by someone who has not read this: order-capacity maths, customer identity and linking, contact masking, roster scoping, export provenance, the Today/FTD/MTD separation, the walk-in register, and every owner decision from OQ-01 to batch 13 - all implemented as recorded. Route guards, session integrity, export policy and cross-showroom scoping all held; every permission suspicion was refuted on inspection.

| Topic | Decision |
|---|---|
| CRM salesperson table capped at 10 (GAP-04) | **List every salesperson with a true company total underneath.** The Top 10 cap with a full-width "Total" row understated the business and hid everyone below tenth, while a second card on the same screen showed a different, larger total. Also count a shopper billed by several salespeople ONCE, and apply the same correction to the top-50 cap on the returns page. |
| Purchase-inactivity call queue (GAP-13) | **Build it - raise a call task automatically at 3, 6 and 12 months of no purchase**, as the brief asks. The owner accepted that this creates a fixed amount of new calling work each month. Use the existing `crm.customer_tasks` table and the existing inactivity query; no new table. It must be idempotent (re-running on the same day never duplicates a task) and must respect do-not-contact and the C360 role scope. |
| Customer Directory export (GAP-15) | **Add a Download button** so a filtered segment (Kitty status, salesperson, any on-screen filter) can leave the screen as a file. Export rights = view rights, same masking, standard Report-info preamble naming the filters and the history window. |

## Fifteenth batch (21-Sep-2026, the two partial gap fixes)

Relayed to the gap-fix phase on 21-Sep-2026. Recorded here because the code now depends on it; the wording is the brief's, not a transcript of the owner's own words.

| Topic | Decision |
|---|---|
| Stock-proof deadline (GAP-01 part 2) | **`receipt_awaiting_stock_proof` gets an SLA of 2 days, measured from `verified_at`** — the moment the receipt was verified, **not** the date the order was sent. It must **not** be added to `ORDER_AGEING_SLA_DAYS`: the ageing grid's single `sent_at` rule is the 19-Sep owner answer and keeps its three stages. It lives in the local `STOCK_PROOF_SLA_DAYS` in `backend/src/services/orderExceptions.service.js`. The ground for two days is mechanical, not an owner ageing figure: the stock fetch runs daily, so two days means at least two fetches have passed without the tag appearing. The tab name "Waiting for stock fetch" is unchanged (line 136 above). |

## OPEN QUESTIONS for the owner (raised 21-Sep-2026 - NOT decided, nothing above depends on them)

These two are **not decisions**. They are the two places where OB-22 as built
deviates from the owner's own batch-11 wording. Both deviations are disclosed on
screen and in `docs/implementation/customer-mis-contract.md`; neither can be
resolved without the owner, and no code was changed on a guess.

| Question | What the owner wrote | What is built, and why | What is needed |
|---|---|---|---|
| Kitty VALUE per bucket | "Kitty value is the gross new Kitty value" (batch 11). | The per-bucket Kitty value is `kitty.scheme_customer_accounts.scheme_amount`, the per-account scheme amount, named as such on both screens and in `metadata.kittyValueBasis`. The company gross new Kitty value, `kitty.monthly_performance.new_value_total`, is a per (month, showroom, RSO) figure with **no customer column at all**, so it cannot be split into new and existing customers. As written the instruction is not computable from the source. A consequence the owner should see: the Sales Dashboard now shows two different Kitty values on one page - `#sov-kitty` is the gross new Kitty value, `#sov-new-vs-existing` is the per-account scheme amount. | Either **confirm `scheme_amount`** as the per-customer Kitty value (and, if the two should tie, that it sums to `new_value_total`), or have JewelDB give the monthly new value a customer key. |
| Customer MIS export format | "plus an Excel export whose rights and scope equal the view, opening with the Report info sheet" (batch 11). | The section downloads a **CSV** opening with the project's `# ...` Report info preamble, built in the browser from the same view endpoint, so export rights equal view rights by construction. This is the project's other sanctioned export form and matches the rest of Customer MIS. A real server XLSX needs a route registered in `backend/src/middleware/exportPolicy.js` and its `POLICY` entry in `backend/test/exportPolicy.test.js`. | Either **confirm the CSV preamble**, or approve adding `{ router: 'sales', path: '/new-vs-existing/export.xlsx', dataset: 'sales', roles: SHOWROOM_VIEW }` to the export policy plus a server XLSX route behind `requireExport`. |

A third item needs no answer unless the owner wants it changed: an RSO (`user`
role) is **refused** this report rather than shown a partial one, because their
C360 scope is `own_and_assigned_customers`, which cannot produce an honest
showroom-wide new-versus-existing figure.

## Sixteenth batch (22-Sep-2026, who may create a user account)

Asked during the first production deployment. Today `POST /org/users` is gated by
`allowUserCreate` in `backend/src/routes/org.routes.js:21`, which admits **only**
`admin` and `super_admin` (and `super_admin` alone when the role being created is
`admin` or `super_admin`). A branch manager, manager or floor manager cannot
create a user at all.

| Topic | Decision |
|---|---|
| May a showroom-level role create user accounts? | **Yes — but only downwards, and only inside their own showrooms.** The owner approved this ladder exactly: **branch_manager** may create `manager`, `floor_manager`, `user`; **manager** may create `floor_manager`, `user`; **floor_manager** may create `user`. |
| Which roles stay out of reach | **`admin`, `super_admin`, `inventory` and `vendor` remain creatable by `admin`/`super_admin` only**, exactly as today (`admin`/`super_admin` still need `super_admin`). Nobody below `admin` may create any of them, and no creator may ever create their own role or above. |
| Branch scope | The new account's branches must be a **subset of the creator's own branches**, enforced **server side** in the controller, not by hiding fields on the screen. A creator with no branch of their own creates nobody. |
| Edit and delete | **SUPERSEDED the same day — see the seventeenth batch below.** As recorded here: **Unchanged — "baki sab phele jesa" (owner, 22-Sep).** `PUT /org/users/:accountType/:id` and `DELETE` keep `allowUserAccountMutation` as it is: `admin`/`super_admin`, and `super_admin` for admin accounts. The three showroom roles may **create only**; they may not change or remove an account, nor change anyone's role or branches afterwards. |
| Audit | Every creation records who created whom and when, through the existing account audit path. No new table. |
| Role strings | **Never renamed.** They feed staff incentive payout maths. The ladder is expressed as a permitted-set lookup over the existing strings. |

**The reason the ladder matters, recorded so it is not "simplified" later:** if a
branch manager could create another `branch_manager`, they could grant that
account any showroom — including showrooms they cannot see themselves — and the
whole branch scoping becomes decorative. The ladder means an account can only
ever be created at a level below its creator and inside the creator's own
showrooms, so no path widens access.

**Not yet built.** Recorded on 22-Sep during the deployment; the code, its tests
and a separate deployment still follow. It is NOT part of the 22-Sep release.

## Seventeenth batch (22-Sep-2026, an hour later: what those three rungs may SEE and CHANGE)

The sixteenth batch shipped as a **create-only** screen: the three showroom rungs
got an "Add user" form and nothing else, and `GET /org/users` was not even
requested. Within the hour the owner hit the consequence themselves. A **manager**
signed in, opened Organisation → Users, and reported: *"yaha uske showroom ke
Employee show nahi ho rahe hain"* — the employees of their own showroom are not
shown. Without the list they cannot tell whether a person already has an account,
so they would create duplicates.

The owner then widened the decision in one sentence: **"dekh bhi paye, edit bhi
kr paye, bs delete na kr paye"** — they may see, they may edit, they just may not
delete.

| Topic | Decision |
|---|---|
| What they SEE | **The SHOWROOM accounts of their own showrooms, and nothing else.** Two rules, both of which must hold. *Whose showroom:* the account's `branch_ids` must **overlap** theirs; an account with no showroom at all appears for nobody. *What kind of account:* the account's role must itself be a **showroom role** — `branch_manager`, `manager`, `floor_manager`, `user`. Every head-office role — `admin`, `super_admin`, `inventory`, `vendor` — appears in **no row, no count and no total**, and no filter reaches one. (Amended the same day; see the answered question below.) |
| What they may CHANGE | **Only an account they could have CREATED** — the same `ACCOUNT_CREATE_LADDER` rung, read through `rolesCreatableBy`. A `manager` may change a `floor_manager` or a `user`; never a peer, never anyone above, never `inventory`, `admin`, `super_admin` or `vendor`. Any **new** role must also be on that rung, so an edit can never promote past the ladder. |
| Showroom scope on a change | The account's **current** showrooms must all be inside the editor's own, and any **new** list must be a subset of them, refused **whole** and never trimmed. Both read from the session (`branchScopeSet`), never from request input, through the same `normaliseBranchIds` the write uses. |
| Delete | **Still refused**, at the server. `DELETE /org/users/:accountType/:id` keeps `allowUserAccountMutation` unchanged, and `org.controller.deleteUser` refuses a showroom rung again on its own. |
| Export, bulk import, user template, change history | **Still administrator-only**, untouched (`requireExport('org')` and `allow`). A showroom rung is offered none of them. |
| `admin` and `super_admin` | **Unchanged in every respect** — same rows, same counts, same filters, same actions — and asserted explicitly so a later change cannot quietly narrow it. |

**Two narrower readings were taken deliberately, because the decision did not
cover them and the narrower option reveals or permits less. Both need the owner's
word before they are treated as settled:**

1. **Setting the password of an existing account is refused** for the three rungs
   (they still set the first password when they create an account). A password is
   a credential, not a detail: setting one hands over that person's identity and
   ends every session they hold. *Owner still owes: may a manager reset a staff
   member's password, or does that stay with an administrator?*
2. **An account that reaches outside their showrooms is visible but read-only.**
   A `[7, 8]` account is listed for a holder of showroom 7 — it overlaps — but
   cannot be changed by them, because every change must keep the showrooms inside
   their own, so the only edit available would silently remove that person from
   showroom 8. *Owner still owes: should a branch manager of one showroom be able
   to edit a person who also works in another?*

**Three more were raised with the first two; one of them (number 3) the owner
has since answered, and it is recorded in place below. The rest are still owed**,
each currently handled by the option that reveals or permits less:

3. ~~An **`inventory`** account assigned to a showroom **is listed** there (it is
   an employee account whose showrooms overlap) but is on nobody's rung, so it
   cannot be changed. Should showroom staff see stock accounts at all?~~
   **ANSWERED by the owner, 22-Sep-2026, the same day.** They opened the screen
   as a showroom rung and found three `inventory` accounts in the list —
   Sudheesh (601), Himanshu (156) and Sheetal (575) — each assigned to nearly
   every showroom (DLK, MMK, JMI, KHO, PRA, DRG, N18, CHK, GZA, MC3), which is
   why a showroom-overlap test alone let them through. The owner's words:
   **"invantry wale show nhi hone chaiye."** The reason: **they are head-office
   stock staff, not showroom staff, and do not belong in a showroom's people
   list.**

   **What is built:** the rule is now stated positively and once — a showroom
   rung sees only accounts whose role is itself a **showroom role**. That single
   sentence covers `admin` and `super_admin` as well, so `inventory` is not a
   second special case beside them. The permitted set is **derived** from
   `ACCOUNT_CREATE_LADDER` (the rungs that may create, plus everything those
   rungs may create), so it can never drift into a fourth hand-written list of
   role strings; today it is exactly `branch_manager`, `manager`,
   `floor_manager`, `user`. A head-office account is absent from the rows, the
   count and the total, and a request naming one (`role=inventory`,
   `role=vendor`, `include_admins=1`, any page size or page walk) answers
   nothing rather than something. `admin` and `super_admin` listings are
   unchanged: they still see every account, `inventory` included. Editing such
   an account was already impossible — it is on nobody's rung — and still
   answers the same `404 User not found.` that does not distinguish "absent"
   from "not yours".
4. **Deactivating** an account is treated as an edit, so the three rungs may mark
   one of their own showroom's accounts inactive. It is reversible and audited,
   unlike a delete. Should it instead stay with an administrator?
5. An employee account with **no showroom at all** is invisible to every showroom
   rung and changeable by none. Should such an account be shown to anyone but an
   administrator?

## Eighteenth batch (24-Sep-2026, the owner's own new UI/UX)

The owner rebuilt the application's look with the Cursor editor: a new component layer in `web/src/anvatrix/`, new tokens and fonts, about 25 bridge stylesheets, and roughly 100 reworked pages. A repair agent then re-applied the old Pearl & Platinum rules to it. The owner stopped that, in their own words: **"ui change kiya h them and other unko mt chedna aap"** (I changed the UI, the theme and the rest - do not touch them), and **"cursor se mene new ui ux bnaya tha"** (I built the new UI/UX with Cursor).

| Topic | Decision |
|---|---|
| The look of the application | **The new anvatrix UI/UX is the owner's own and is APPROVED. It replaces Pearl & Platinum** (OQ-18, the canvas at `claude.ai/code/artifact/2cef3ac7...`, and the design rules that followed it). |
| What that settles | The palette (teal / orange / violet instead of gold, ice-blue and platinum), the font (**Roboto Condensed** instead of Oswald), the category and stock-age colours, 44px touch targets on touch screens only, and the page layouts as built - including the removed "Sales data as of" strip on the Main Dashboard and the removed Customer 360 category swatch. |
| Rule for every agent from now on | **Do not change the owner's theme, colours, fonts, layout or component look.** The committed anvatrix design is the specification. A design test that enforces the old Pearl & Platinum look is superseded by this batch; update it to the owner's current design, citing this batch - never change the design to satisfy an old test. |
| What still applies, because it is not about the look | No hex colour literals in page code (colours come from tokens); one font family; light and dark themes both defined; `window.confirm` forbidden; sentence-case table state headings; missing data never shown as zero; an error never wears a success icon. |
| Kept from the repair, because they fix defects rather than change the look | An error banner no longer shows a success tick (the owner reported it); saved-theme reads cannot crash a private window; no `document` access while rendering; record-list rows name the region they open (screen readers only). |
| Not settled by this batch - Cursor did these on its own, and they are not "the look" | The bulk capacity reviews written to production; uncapped warehouse ordering; the floor greeter role, its four tables and its turn broadcasts; the norm-total calculation; the removal of the "vs last month" and "vs last year" comparisons from the dashboards; the page-size value. Each is listed separately for the owner. |

## Nineteenth batch (24-Sep-2026, incentive when a data source fails, and the .env read)

| Topic | Decision |
|---|---|
| RSO and showroom incentive scoring when an AUTO source read FAILS | **Stop, never treat it as zero** (owner, 24-Sep, "Rok do, 0 mat maano"). Closes the OPEN HAZARD recorded in `computeRsoScoring` and the showroom scoring beside it (`targets.service.js`, GAP-02 follow-up, 21-Sep-2026). Until now every AUTO parameter source was read with `.catch(() => [])`, so one failed read silently made that parameter's actual 0, lowered TotalScore, picked a lower payout slab and UNDER-paid everyone in the class - with `scoring_unavailable` never set and the page showing an ordinary, finalizable payout. Now a failed read marks scoring **unavailable**: the page says the incentive cannot be worked out yet because a data source could not be read, and the payout **cannot be finalized** until it can. Nobody is ever paid less because of a network blip. |
| The one exception, so payouts are not blocked for ever | A source that is **absent by design** in a deployment - its table does not exist (PostgreSQL `42P01`, undefined table) - is not a failure. That parameter keeps today's behaviour. "Table not there" and "read failed" must be told apart exactly; only the second blocks. |
| The owner's reason | A wrong, lower payout reaches a real person's pay and is hard to claw back or even notice. A blocked payout is visible and is fixed by re-running once the read succeeds. |
| Scope of the rule (clarified 24-Sep-2026) | The owner's question was about **any** data the incentive reads ("koi data padhne mein fail ho jaye"). So the rule covers the **base** incentive heads - collection and Kitty (`collectionAchievement`, `kittyAchievement`, `kittyNetByRso`, `kittyNetByBranch`, `kittyStoredWindows`, `kittyPeriodsByRso`) - exactly as it covers the scorecard. A failed read of any of them makes the month's incentive unavailable and unfinalizable; it is never read as 0. |
| `backend/.env` read by a repair agent (24-Sep) | A repair agent ran one short `node -e` import without `DOTENV_CONFIG_PATH=NUL`, so `dotenv` parsed `backend/.env` in that process. No database connection was opened (the pool is lazy and issued no query), nothing was printed, logged or sent. **Owner decision: do not rotate the database password** ("Nahi badlo"). Recorded so the event is on file. The standing rule - never load `backend/.env` - is unchanged. |

## Twentieth batch (24-Sep-2026, what Cursor built on its own)

The owner asked Cursor for a new UI/UX (batch 18). Cursor also did several things on its own. The owner reviewed each, one at a time.

| Topic | Decision |
|---|---|
| The 48,260 vendor-product-to-norm mappings Cursor wrote to production by exact-name match, signed as reviewed by the first active admin (`review_reason` = "Bulk review: vendor product name matches the norm product.") | **Deferred** ("abhi chhod do ise"). Leave them in place for now; ordering depends on them. Not to be changed or reversed until the owner decides. The rows remain identifiable by their `review_reason`. |
| Why they exist (explained to the owner) | Without a reviewed mapping the order-capacity gate cannot tell which of the owner's categories a vendor product belongs to, so it refused every vendor order ("PRODUCT_MAPPING_MISSING"). The bulk mapping unblocked ordering. The risk: a same-name product in a different weight slab or category is checked against the wrong norm. |
| Floor Greeter (Cursor's new feature: greeter role, `crm.floor_roster`, `floor_rotation`, `floor_visits`, `floor_gate_notes`, the turn broadcast) | **Keep it** ("ye chahiye"). The four tables and the `greeter` role are approved. |
| Floor Greeter analysis | **Weak - build a proper MIS with good UI/UX** ("iski analysis bahut kamzor hai, uska MIS UI/UX achhe banao"). Built in the owner's own anvatrix design (batch 18): no theme, colour or font change. |
| Month-on-month and year-on-year sales comparison on the Main and Sales dashboards (removed by Cursor's rebuild) | **Bring it back** ("haan, wapas lao"), inside the owner's new design, without changing its look. The old "30 days against 31" day-count honesty applies: a comparison between periods of different length must say so or compare like with like. |
| Uncapped warehouse ordering | **Approved - the owner's own request** ("maine wo kiya tha": KHO could not order; now it can order any quantity). Recorded here so it is not reversed. **Widened 1-Oct-2026:** "Sells jisme Warehouse ho usme order kitne bhi kr kste ho. yaha norm km ho ya jayada iska koi farak nhi pdna chiaye" (a Warehouse branch may order any quantity; whether its norm is low or high must make no difference). The norm drawer, cart, norm coverage, norm grid, readiness, Capacity Review and Order Exceptions now never block, cap or flag a warehouse. Receiving and post-confirmation cancellation of warehouse lines is phase 2 and waits on owner answers. See HANDOVER_2026-09.md §4a "Warehouse". |

## Twenty-first batch (24-Sep-2026, Floor Greeter: who gets walk-ins, and what an RSO may see)

| Topic | Decision |
|---|---|
| Keeping an RSO out of the walking rotation ("kisi RSO ko walking nahi deni ho to uske liye option") | **Both kinds** (owner chose the recommended option). (1) **For today only**: in "Who is in" an RSO can be marked *In · no walking*. The RSO is on the floor but the rotation skips them. It resets on its own the next day. (2) **Until removed**: a floor manager, manager or admin can set *Walking band* for an RSO at a showroom. It stays until one of them removes it. Who set it, and when, is recorded. |
| A customer who asks for a salesman by name ("naam se walking") | Still goes to that salesman, even when the salesman is kept out of the rotation (either kind). A by-name customer never moves the walking pointer (unchanged). |
| All present RSOs are kept out | The gate is told plainly that no RSO is taking walk-ins. No silent failure. |
| What an RSO sees in the Floor MIS | **Everything, names and mobiles included** ("Sab kuch, number ke saath"). The owner chose this over the privacy-safe options: "own showroom, counts only" and "all showrooms, counts only". An RSO opens the full Floor MIS: all showrooms, every salesman's figures, and customer names and mobiles. The RSO's own walkings are shown first. This applies to the Floor MIS only; no other page's contact-privacy rule changes. |
| "My customer" page (RSO) | Redesign it for a clear view: the RSO's place in the walking queue, today's status, today's own numbers, the open customer, today's own walkings, and a link to the Floor MIS. It stays in the owner's anvatrix design. |
| Who may set Walking band (asked 24-Sep-2026) | **Floor manager too** (owner chose the recommended option). The roles are floor_manager, manager, branch_manager, admin and super_admin, and each may act only at their own showroom. Every set and every removal is recorded with the person's name, role and time. |
| Every RSO who is in is kept out of the rotation (asked 24-Sep-2026) | **The customer can still wait** (owner chose the recommended option). Give stays refused. "Customer is waiting" still works and makes a waiting token, so no visit is lost. The customer goes to the first RSO who becomes free to take walk-ins. |
| Phone "More" menu (24-Sep-2026) | "Everything in the sidebar must be in More" ("side bar me jo hai wo sab More me dikhana hai"), for each role. More is now built from the role's own sidebar. It was a hand-written list that had drifted, so an RSO could not reach Incentive on a phone. No role gained a page it did not already have. |
| RSO Floor MIS with names and mobiles | The owner chose this in a question ("Sab kuch, number ke saath"). The tooling refused to apply it on a relayed instruction, so it is **on hold until the owner confirms it directly**. Until then, RSOs have no Floor MIS link and /floor/report still refuses role user. |
| Kitty in the showroom card (asked 24-Sep-2026) | **Gross new Kitty**, the same figure Home's Kitty block shows. It is on its own line and is never part of the sale total or the category shares. |
| Month-to-date MoM/YoY and today's unfinished day (asked 24-Sep-2026) | **Today is counted** ("aaj bhi gino"). The figure carries the label "includes today so far". |
| A showroom that opened partway through the previous period (asked 24-Sep-2026) | **It is left out, and named** on the figure, e.g. "N18 opened 15-Aug-2026 · left out". Otherwise its few days in August would show as growth. |
| Reason a customer did not buy (asked 24-Sep-2026) | **Required, picked from a list** (owner chose the recommended option). When an RSO closes a customer who did not purchase, they must pick one reason: Rate zyada, Design pasand nahi, Sirf dekhne aaye, Baad me aayenge, Stock nahi tha, or Other (Other needs a written note). It is stored on the visit (`crm.floor_visits.not_purchased_reason` / `not_purchased_note`, migration 2026_09_30). A manager's close-incomplete reason stays separate. Visits closed before this show as "No reason recorded" in the Floor MIS; they are never dropped or merged into a reason. |
| Turn fairness in the Floor MIS (asked 24-Sep-2026) | **Only RSOs taking walk-ins share the turns** (owner chose the recommended option). Each marked day's walking turns are split evenly among RSOs who were In and taking walk-ins that day. An RSO on no walking that day, or with a walking band in force at any time that day, is left out of the split. Personal (asked-by-name) visits are not turns. Each RSO's actual walkings are compared with that fair share. |
| Vendor Turn page ("is no fun to use", asked 24-Sep-2026) | **Decision first — verdict buckets on top** (owner chose the recommended option, 24-Sep-2026). The page opens on clickable buckets built from its own verdicts: All, Fast, OK, Slow, each with its vendor count and ₹ stuck (a verdict's own ₹ shows once its list has been opened, because the API sends no ₹ total per verdict; it is never shown as ₹0). A click filters the list; a second click, or All, clears it. Under them sits one line with freshness (sales live, stock = latest nightly snapshot) and the active filters. The list has one row per vendor: name, a turn bar measured against the best vendor on screen and labelled with the real value, ₹ stuck, sell-through, rotation days and the verdict. Received, Sold, Stock, Months, Dead %, Window ₹, the category breakdown and the aging sit in the expanded detail. The formula, the verdict rules and the API calls are unchanged; presentation only, in the owner's anvatrix design. The owner also named a "Dead" bucket. Dead is not one of the page's verdicts (25% or more dead stock is one of the three Slow triggers), so it has no bucket until the owner decides. |
| Slab order in incentive and scoring ladders (asked 24-Sep-2026) | **Sort slabs by threshold on save** (owner chose the recommended option). Every RSO incentive slab ladder, staff incentive slab ladder and scoring payout tier list is stored in ascending threshold order (scoring: ascending "up to %", the blank top band last); equal thresholds keep their entry order. The save sorts on the server (`sortLadder` in targets.service.js, so API saves are covered too) and the editor puts its draft in the same order when Save is pressed. Payouts do not change: the engine already sorted every ladder before picking a rung, so Slab 1, 2, 3 and a tag bonus's "From slab" now mean the same rung on every screen (proved in backend/test/rsoIncentiveMath.test.js). Showroom target tiers are not re-ordered: they are targets, not thresholds, and tier 1 stays the base tier. |
| Kitty for one day (FTD) (asked 24-Sep-2026) | The stored data is monthly and per period only (P1..PK), so a one-day Kitty figure cannot be shown truthfully. The owner chose the recommended option, **record Kitty daily from now on** ("Haan, roz ka record lo"). The sync also stores today and yesterday (IST) as day windows. FTD shows the real day figure when that day exists; otherwise it shows "No data" or the covering period, never an estimate. The day sync reaches production only with the deploy, and only with the owner's separate permission. |
| A Kitty or collection total with a showroom missing | It follows the owner's rule "the total is the plain sum of what is shown". The sum is labelled with coverage, e.g. "2 of 3 showrooms", never presented as complete. |
| Vendor Turn "Dead" bucket (asked 24-Sep-2026) | **A separate Dead bucket** (owner chose the recommended option). It uses the existing rule only: a vendor whose "dead stock ≥ 25% (365+ days)" Slow trigger fires. No new threshold. The buckets Fast / OK / Slow / Dead do not overlap, and together they make All. The page, the Excel export and the printable guide use the same four names. Every bucket shows its vendor count and ₹ stuck at the same time. |
| Vendor Turn figures the server did not have | The page must show "Not reported", never 0. The server used to turn missing stock value, sell-through, turn and dead % into 0. Fixing this at the source follows the standing rule that missing data is never shown as zero. |
| Features the Cursor UI dropped (asked 25-Sep-2026) | **Restore them all, in the new design** (owner chose the recommended option: "Sab wapas lao, naye design me"). Every feature, figure, control, drill-down or export that the new UI lost comes back in the owner's anvatrix design. Examples: the Sales Dashboard "New vs Existing" card, Customer Directory filter chips with "Clear all", the applied Customer MIS segment chip, parts of Sales Audit, Showrooms and Reporting, parts of the target dashboard, and visible selected tabs. Only rules that were purely the old look stay retired (batch 18: colours, fonts, body text size). The owner receives the full list of restored items before the commit. |
| Phone layouts (25-Sep-2026) | "Mobile me UI achhe se align nahi hai ... bariki se sahi karo." The whole app is to be fixed on phones (360–430px): nothing cut off or overlapping, no sideways page scroll, one top edge and height per control row, floating buttons never cover content, and touch targets of 44px. A layout probe in the browser fixtures checks this. |
| Incentive payout "Actual" when the scorecard cannot be read (PAY-01, asked 25-Sep-2026) | **Show "—", as before** (owner chose the recommended option), with a plain note that the scorecard could not be read and the payout is on hold. The ₹ figure from before scoring is never shown as "Actual". This follows batch 19 ("Rok do, 0 mat maano"). |
| Sales Dashboard "New vs Existing customers" card (SD-01, asked 25-Sep-2026) | **Back for every role that sees the Sales Dashboard** (owner chose the recommended option), each within its own scope, as before the Cursor UI. |
| Smaller restore choices (SH-03, C360-02/FU-01/FU-02, CEL-04, SKD-01, "/" search) | These are decided under the 25-Sep "restore everything, in the new design" decision, without a separate question. The side navigation between 905 and 1239px gets an expand control, so labels can be reached. Selected tabs and chosen answers are visibly selected, using the new design's own selected style (not the old ink fill). "Correct date" works on past-month rows where the server allows it, as before. The stock drill-down order buttons are visible without expanding each card, as before. The "/" search shortcut comes back. |
| Vendor Turn verdicts for vendors with blank figures | Unchanged for now. A vendor with nothing received on net stays Slow. A sold-out vendor with no first-arrival date stays Fast: the verdict uses a hidden 1-month basis, while its turn now reads "Not reported". This is listed for the owner's review; the verdict rules were not changed. |
| Who sees what in the Sales Dashboard "New vs Existing customers" card (asked directly, 25-Sep-2026) | **As per the hierarchy** ("Yes As per Heracy"). An RSO sees it for **their own customers**, labelled "My customers": the customers on the bills that carry one of their sales lines in the period (matched by the emp code in the RSO name, the same rule as their own sales and achievement), and their own Kitty enrolments. A bill shared with another RSO is on both RSOs' cards, but each counts only the value of their own lines on it, exactly as their own sales and achievement already do, so the card never shows more than the sales beside it. New, Existing or History unknown is still decided by every earlier purchase in their showrooms, not only their own. A manager, floor manager or branch manager sees their showroom(s) and an admin sees all, exactly as before. An RSO with no bills in the period sees a real zero; an RSO account without an employee code is told its customers cannot be identified, never shown zeros. |

## Twenty-second batch (2-Oct-2026, Scheme Calling made simple, and the Manual numbers table)

The owner's request, word for word: **"Schemen calling me Employee ka khna h ki calling ke liye bhut he jyada complex hain. to ek baar dekho hum UI me kya kya dikha rhe h. hame sirf Open Account dikhana h jiski Installment Pending h yaha. showroom wise kitna amount pending hain rso wise bhi yaha alag page nhi lena hame tab bna lenge sath he kis month me kitna payemnt aaya wo bhi pta chal jaye abhi bhut he jyada complex bta rha h employee"** (staff say Scheme Calling is far too complex for calling. Look at what the screen shows. Show only open accounts that have a pending installment. Show how much is pending showroom-wise and RSO-wise; not on a separate page, make tabs. Also show how much payment came in which month.)

The owner gave the request, not the nine rows below. D1 to D9 are the decisions taken from those words to build the screen. Where the words did not settle a point, the narrower reading was built and the point is listed under "Still open" for the owner.

| Topic | Decision |
|---|---|
| D1. What the list shows | **Only this month's open accounts that have a pending installment.** The Calling Month and Installment Status filters are removed. One exception is kept: a link from Customer 360 or the work queue for one customer shows every open account of that customer, including accounts with nothing pending, under a banner that says so. |
| D2. One page with tabs, no new page | The route stays `/crm/scheme-calling`, with no new menu entry. Tabs: **Calling list**, **Showroom-wise**, **RSO-wise**. An RSO login sees **Calling list** and **My summary**. |
| D3. Pending amount | **Pending installments × installment amount.** It is a calculation, not a figure from JewelDB, and the screen says "calculated". When some accounts have no installment amount the figure says how many it covers ("n of m accounts"); an account without an installment amount adds nothing and is not counted as zero. |
| D4. "Which month, how much payment came" | Month columns headed **Collection (JewelDB)** beside the pending figures on the two summary tabs. The figure is `collection_value` (collection less new enrolment) summed per calendar month, newest month first, the current month marked "so far". A showroom's figure is the same Collection figure the Sales dashboard shows. An RSO's row is per showroom, so it can differ from that RSO's Achievement figure, which adds all showrooms. |
| D5. What was removed from an opened account | The "Purchases and linked records" block, the meta line under the customer name (eligible bills, customer since), "Scheme account history", "Maturity amount (JewelDB)", and the repeated identity and summary facts. An "Open Customer 360" link stays for anyone who may open that customer. |
| D6. The call form | The owner's two steps stay (batch 9, "Calling: call log steps": did the call connect, then what the customer said), as one-tap choice buttons with nothing pre-selected. The form is the first thing in an opened account. "Paid / resolved" is also offered after Connected. |
| D7. Calling order | The list is in the order to call: callbacks due, not called yet, try again, call on a later date, done for this month. A do-not-contact customer is "done". After a save the account closes and moves to its group, so the next account to call is the top row. |
| D8. What an RSO sees on the summary | **Only their own figures.** This is the narrower reading of OQ-13 (batch 5), which was written for the target and Kitty dashboards. A "Showroom total (all RSOs)" line is not shown; whether to add it is the owner's call. |
| D9. Warehouse | A warehouse (branch flag `sells = FALSE`) is never a "missing showroom" on this page. It is found by the flag, never by a branch code (owner rule of 1-Oct-2026, batch 20). |

**What these decisions replace, on this screen only.**

| Earlier decision | What changes |
|---|---|
| Batch 10, "11 small visual and label choices": the Scheme Calling block is "Purchases and linked records" | The block is no longer on Scheme Calling (D5). The same information is still on Customer 360, which the opened account links to. |
| Batch 13, "Calling workspace meta line (DESIGN-R3-G2-FU7)": show the eligible-bill count and "customer since" under the customer name | The meta line is no longer on Scheme Calling (D5). The decision still stands for the Customer Follow-ups workspace. |
| Batch 9, "Kitty amounts", and batch 10, "Kitty 'paid to date'": no due, overdue or redeemed figures until the owner confirms the JewelDB fields | The hold is lifted **only for the calculated pending amount** of D3. Every other held figure stays held: Customer 360 still shows no due, overdue or redeemed amount, and the JewelDB collection figure keeps its source name. |

**Still open - for the owner.** None of these is built.

| Question | Why it is asked |
|---|---|
| One call entry for a customer with several pending accounts | On 2-Oct-2026 the current register held 9,648 pending accounts belonging to 6,259 customers (counted once, by a read-only query of the production database made while planning this work; see the implementation log). Today a call is saved on each account; the opened account lists the customer's other pending accounts and says "Save the call on each account." |
| Must "Kitty payment promised" carry a date? | Today the payment date is optional. A promise with no date goes to "Try again". |
| The confirmed meaning of JewelDB's collection figure | The screen shows it under its source name, "Collection (JewelDB)", as the dashboards do. |
| Hindi labels | The screen is in English, like the rest of the application. |
| A faster export | The Calling list CSV reads the list 50 accounts at a time. |
| Past months' registers on screen | The screen shows the current month only. Past months stay in the database and are no longer selectable here. |
| "Showroom total (all RSOs)" for an RSO login | See D8. |
| One word for accounts without an RSO | The RSO-wise tab says "Unassigned"; the Calling list's RSO filter says "No RSO on the account". The review left the choice of one word to the owner. |

Nothing in this batch was checked on real data, and nothing was deployed.

**Numbers set this month (Set Scoring), same day.** The owner sent a screenshot of the "Numbers set this month" table on Set Scoring → Manual numbers with the words: "ek ye bhi thorda thik krna Numbers set this month wala ui sa". In the screenshot the parameter name ran over the next column and the "Set by" date broke in the middle.

| Topic | Decision |
|---|---|
| Long names in the table | A long parameter or RSO name wraps inside its own column. It no longer runs into the next column. |
| Width of the two cards | "Set a number" and "Numbers set this month" each take the full width of the section, one under the other. The four fields of "Set a number" sit on one line on a computer, two by two on a tablet and one per line on a phone. |
| "Set by" | Two lines: the name, then the date and time on a line of its own that never breaks. |

## Twenty-third batch (4-Oct-2026, Scheme Calling: call by draw date)

The owner's request, word for word: **"Schemen Calling me ek calling List me esa kuch option chaiye jaha hum Draw Date ke hisab se calling kr paye jese 18 Sep ki draw date nikal gyi ab 10 Oct ko Draw aayega to 10 Oct walo ko call kre oaye fir uske baad 13 Oct ko Drwa h to 13 ko call kr paye. ab yaha date picker le skte h ki jo date selet kre us date me jiska drwa h uska list show ho"** (in the Calling list of Scheme Calling we need a way to call by draw date. The 18 Sep draw has passed; the next draw comes on 10 Oct, so we should be able to call the 10 Oct accounts, and after that the 13 Oct ones. A date picker can go here: whichever date is selected, the list shows the accounts whose draw is on that date.)

The owner gave the request and named the control (a date picker). D1 to D8 are the decisions taken from those words to build it.

| Topic | Decision |
|---|---|
| D1. The control | A calendar date picker named **Draw date**, in the filter row of the Calling list after Call status, for every login (admin, manager, RSO). With no date chosen it reads "All draw dates". On a phone it is in the Filters sheet with the other filters. |
| D2. What a chosen date does | The list shows only the accounts whose draw date is that date. The draw date is the one JewelDB sends for the account (`DRAWDATE`), printed as stored. The four tiles, the pager and Export CSV follow the chosen date, as they follow Showroom and RSO. A chip "Draw date: 10-Oct-2026" shows it; the chip, "All draw dates" in the calendar and "Clear all" each remove it. |
| D3. Which dates have accounts | The calendar marks every date that has accounts in the list (a dot; the day's tooltip says how many) and says "Marked dates have accounts in this list." It opens on the month of the next draw date. Any date can still be chosen. |
| D4. Marks and Call status | The marks count the list without the Call status filter, as the tiles do. A marked date can therefore be empty under a Call status. |
| D5. A date with no account | "No pending account has its draw on 13-Oct-2026.", then the nearest draw dates that have accounts, and a "Clear filters" button. The nearest dates are left out when the chosen date itself has accounts and it is the Call status that leaves the list empty. |
| D6. Order | Unchanged. Inside a chosen draw date the accounts are in calling order. |
| D7. An unsaved call note | Changing the draw date asks before it discards an unsaved call note, as every other filter does. |
| D8. What was not built | The filter is not on the Showroom-wise and RSO-wise tabs. No link opens the list on a draw date. One date at a time, not a range. |

**Still open - for the owner.** None of these is built.

| Question | Why it is asked |
|---|---|
| Does JewelDB show the coming draw date before the draw happens? | The filter reads the draw date JewelDB sends for each account. If JewelDB moves an account to the next draw date only after that draw is entered, choosing 10-Oct before that finds nothing, and the calendar will show only the dates the data holds. This was not checked on real data. |
| A list in place of the calendar | The same dates could be offered as a list ("10-Oct-2026 · 312 accounts"). The owner asked for a date picker, so the calendar was built. |

Nothing in this batch was checked on real data, and nothing was deployed.

## Twenty-fourth batch (4-Oct-2026, What Is Sold: orders blocked, vendor mapping, photos)

The owner could not send a What Is Sold order: the send drawer refused the piece with PRODUCT_MAPPING_MISSING ("The order item needs an explicit reviewed norm-product mapping"). The owner's words, in order: **"yaha dekho ye kyo aa rha h error order nhi lga paa rha hu"**, **"yaha muje vendor tag id bhi chaiye"**, **"ek yaha photo upload ka bhi option dedo sath he vendor ko phot bhi dikhe"**, **"yaha Vendor apne aap he map ho jaye menual map na krna pde sath he vedor change krne ka bhi option mil jaye"**. Asked how the block should be removed, the owner chose the name match over a new mapping screen and over removing the capacity check.

| Topic | Decision |
|---|---|
| D1. Why the orders were blocked | Every What Is Sold piece is checked against the showroom norm, and that needs a norm mapping for the vendor's design code. No screen could make one for a sold design code (Capacity Review maps catalogue products only), so every unmapped code was refused. |
| D2. Norm mapping by name | **A design code with no mapping is mapped by name**: to the active PCS norm product whose name is the piece's product name, in the piece's category (the lowest id if two share both). This is the rule of the 24-Sep bulk review of catalogue products. A code that already has a mapping row, active or retired, is left alone; a name with no norm product stays blocked as before. The mapping is recorded as reviewed by the person sending, with the reason "Auto review: the sold design name matches the norm product (What Is Sold)." The capacity check itself is unchanged. |
| D3. Vendor mapped by name | **A sales vendor with no saved mapping goes to the one active portal account of exactly its name** (spaces and letter case ignored), without a manual save. The first send saves that mapping. Two active accounts of the name, or only an inactive one, still stop the piece. This replaces the earlier rule, set while building the screen and never an owner decision, that an exact-name account was only a suggestion. The owner confirmed that AMIT DIAMONDS' portal account is #72 ("test"). |
| D4. Change vendor | **"Change vendor" is offered on every piece still to be sent** that has a recipient, not only on blocked ones. Saving it changes the mapping of that sales vendor for its future pieces, as before. |
| D5. Vendor Tag ID | The opened piece shows **VENDOR TAG ID** (the vendor's product code) beside the internal tag. |
| D6. Photos | **Up to 5 photos per sold piece**, uploaded on What Is Sold, shown to the vendor in the portal order. The owner approved **one new table** for them ("Haan, bana do"), created by a migration. |

Nothing in this batch was checked on real data. The orders that now pass the name match still face the real capacity check (norm, stock, incoming).

## Twenty-fifth batch (4-Oct-2026, evening: What Is Sold is not limited by the norm)

After batch 24 the owner opened the send drawer again. The owner's words, in order:

1. **"yaha dekho ek galti ki h Diamond ko Carat se krte h na Gold and PJWS ko net weight se NW, sath he yaha se hum order kre to norm ki limit ka asar na pde, sathe he vendor name samll me ho ya caps me wo map ho jaye jo vendor ki spelling ya is ystem ke vendor list me nhi h unko map na kre koi issue nhi h but jese VIPIN PVT JEWELLRS yha alikha h but sales data me Vipin Pvt jewellrs ese likha ho match ho jaye apne aap. urget or jaldi ise fix kro"**
2. With a screenshot of the drawer full of "Incoming pieces for JMI are a lower bound until existing orders are reconciled." notices: **"ye dekho faltu me intni warring dikha di jiska koi mtlb he nhi h kitna scroll krna hota h ek modal me ye dikha skte h agar error h to"**
3. **"image 2 me dkeho left side me kay order kr rhe uski details aa jaye right side me norms se details aa jaye"**
4. With a screenshot of "Account #22": **"ye na dikhe dropdown me bhi ese dikhata h"**
5. **"ek ye check box center me ni aata"**, then **"kahi bi kisi bhi page me check box ko dekho center me aata he ni"**

| Topic | Decision |
|---|---|
| D1. No norm limit | **A What Is Sold order is never refused or capped by the norm** (N - S - C), whatever the norm, stock, incoming pieces or norm mapping. As for a warehouse (owner rule 1-Oct-2026), the order holds no commitment, and the uncapped decision is written to the stock-order audit (`order_capacity_committed`, `replacement: true`). A piece is still stopped by the queue checks (it changed, it was already actioned, its recipient changed, a required detail is missing) and by the showroom checks. |
| D2. What follows from D1 | Accepted as for the warehouse: (a) these pieces are not counted as Incoming in the norm drawer, the cart or the capacity map, so a norm order for the same design can still be suggested; (b) receiving them with a stock receipt, and cancelling one line after the vendor confirms, are refused as for warehouse lines (phase 2, not built; no stock receipt has been recorded yet); (c) a What Is Sold order without a commitment is no longer an "old order to review" (Capacity Review, Order Exceptions, readiness), no longer holds up other orders' norm check, and a legacy review of one is refused (LEGACY_REPLACEMENT_ORDER_UNCAPPED); (d) the "Open pieces by vendor and age" card counts committed lines only, so these pieces are not in it; the order still shows in the stages and the overdue lists. |
| D3. Norm figures stay, for information | In the send drawer each piece shows its Norm, Stock, Incoming and Allowance on the right, and "Above norm. It is still ordered." when the pieces of its norm are more than the allowance. A piece without figures says why in plain words. The name-based norm mapping of batch 24 (D2) now only feeds these figures: the preview maps inside its rolled-back check, and a send writes no norm mapping. |
| D4. Carat and net weight | Diamond is measured in carat, PJWS and gold in net weight. The norm already measured diamond by carat; the screen led with net weight. The send drawer and the piece card now show the carat first for a diamond piece and the net weight first for PJWS. |
| D5. Vendor name | A sales vendor goes to the one active portal account whose name reads the same **ignoring capital and small letters, spaces and punctuation** (dots, commas, hyphens): "Vipin Pvt jewellrs" = "VIPIN PVT JEWELLRS" = "Vipin Pvt. Jewellrs", and "S.K. Jewellers" = "SK JEWELLERS". A different spelling ("Jewellers" for "Jewellrs"), a vendor not in the portal list, or a name two active accounts share is not matched, as the owner said. A saved mapping is still exact. |
| D6. Fewer notices | The send drawer no longer shows the per-showroom ordering-readiness notices: they are about the norm, which no longer applies here. One line says the norm limit does not apply. If a piece cannot be sent, one red line says "N of M pieces cannot be sent" and **"See why" opens a dialog** with the reasons. |
| D7. Order line layout | Each piece in the send drawer: **left, what is ordered** (product, Vendor Product Code, quantity, weights); **right, its norm figures**. On a phone the norm figures go under the piece. |
| D8. No account numbers | "Account #72" is no longer shown on What Is Sold: not on the order group, the recipient, the Change vendor dropdown or the history. The dropdown adds "(#22)" only when two accounts read the same (by the D5 rule), so the right one can still be chosen. |
| D9. Checkbox | The tick of the shared checkbox (`label.ax-check`, on What Is Sold, Celebrations, Categories, Stock Norms, Set Scoring, Capacity Review and Order Receipts) is drawn in the middle of its box. It was the "✓" character, which most fonts draw low and to the right. |

Nothing in this batch was checked on real data, and nothing was deployed by the AI.

## Twenty-sixth batch (5-Oct-2026, Category Norms totals)

The owner's words: **"Category Norms WALE JITNE BHI PAGE H IN SABKE TOTAL ME GADBAD H ISKO FIX KRO ABHI"**. Asked what was wrong, the owner chose **"Diff ≠ Actual − Norm"**: in a TOTAL the DIFFERENCE did not equal ACTUAL minus AUTO NORM. Shown both ways to fix it on the owner's own Gold Plain grand total of 24-Sep (AUTO NORM 1,60,996.500 g, ACTUAL 1,38,496.028 g, DIFFERENCE -6,382.777 g), the owner chose **"Sirf jahan dono hain"**.

| Topic | Decision |
|---|---|
| D1. What a total counts | **Only the cells that show a DIFFERENCE**: a selling, trading showroom with a complete stock source, where the product has both an AUTO NORM and an ACTUAL. A product with no norm, the warehouse (KHO), a showroom not yet trading, and a stock source that is not complete add nothing to it. |
| D2. The three figures | AUTO NORM = the sum of those cells' norms, ACTUAL = the sum of their actuals, **DIFFERENCE = ACTUAL − AUTO NORM** (always the same number as the sum of their differences). On the 24-Sep Gold Plain figures the grand total reads 1,40,996.500 g, 1,34,613.723 g and -6,382.777 g. |
| D3. A total with nothing to compare | The warehouse column, a showroom not yet trading or not complete, and a product with no norm anywhere show **the plain sums of their own cells and no Difference** ("KHO column ka apna total alag dikhega, par Difference wahan nahi"). They are not part of the grand total. |
| D4. Where | Every Category Norms page (Gold Plain, Diamond, PJWS, Others), both tabs (Product Norms and MFG Type Norms), the TOTAL column, the TOTAL row, the grand total and the per-showroom total of the phone view. The cells and the sales figures of a total are unchanged. |
| D5. What it replaces | The 24-Sep-2026 rule ("every total is the plain sum of every shown number, each field on its own"), under which a row with stock but no norm added to ACTUAL and not to DIFFERENCE. |

Also fixed on the same pages, because each made a total wrong (found by an audit of the totals the same day; not separately asked):

| Topic | What changed |
|---|---|
| F1. Full figures | A total of 1,00,000 or more printed as lakh shorthand ("1.41L g"), rounded to 100 g, so the grand total could not be checked. Totals now print in full ("1,40,996.500 g"); only a figure of 100 crore or more is shortened. |
| F2. TURN in a row TOTAL | The TOTAL column worked TURN SALES out again from the summed sales: seven cells of 3 pcs read 18, not 21. It is now the sum of the TURN SALES and TURN WEIGHT/CARAT its cells show. |
| F3. MFG Type Norms tab | An MFG type's AUTO NORM was "Not available" unless it had a target on every slab of every product of the category, so the tab's totals were empty. It now adds the slabs that have its target, as the Product Norms tab does. |
| F4. Hidden characters in a POS name | A product name ending in a tab or no-break space was keyed one way in the database and another in the app: its stock was lost and the clean product's stock was counted twice. Such a name now keeps its own row. |

Found and left for the owner (not changed): the Product Pcs's Norms pages count the warehouse's stock as surplus in their DIFFERENCE totals and count stock in slabs without a norm; the stock page "Above Product Norm" counts the warehouse's stock as over norm; a deactivated product's stock is not shown on Category Norms; unconfigured rows show no FY sales; one bill line naming two products blanks both products' sales; two products whose names differ only in capitals are allowed.

Nothing in this batch was checked on real data, and nothing was deployed by the AI.

## Twenty-seventh batch (9-Oct-2026, RSO incentive plan for October 2026)

The owner sent this month's RSO incentive plan and asked whether the code can calculate it. The owner's words: **"is baar RSO ke liye ye incentive plan kiya h iski calculation code me check kro h ki nahi agar nhi h to fir hum ise code me apply krenge koi sawal h to puch lena. but galti nhi ."** (this time this is the incentive plan for the RSOs; check whether its calculation is in the code or not; if it is not, we will then put it in the code; ask if there is a question; but no mistakes.)

The plan as sent, word for word:

```
kitty incentive

Below  target 3 %
100%  target 5 %
175 % target  8.50 %
300 % target 10%
( if  Kitty target achieve less than 80% of your store kitty target than Rso incentive will down one slab )
(If Kitty target achieve more than 100% of your store target than Rso incentive will up one slab )

After premature - net value incentive will issue your current slab

If your 75 % collection target not achieve than your kitty incentive one slab down

If your 90 % collection target achieve than your kitty incentive one slab up

net value after refund select (all saving schemes   )(6th instalment )

If your kitty achievement is in negative amount than  deduction is flat 10 %

If the kitty amount on the bill is 50% then you will get Rs. 25

If the kitty amount on the bill is 50% (only antique )then you will get Rs 50

If the kitty amount on the bill  is 50 % ( only diamond) then you will get Rs 100
all bold communication incentives  considering when bill is not splitting

RSO TARGET

 Salary*2 ( for 10 days )

Diamond  target

.50 % extra if tag less than 70000

Flat without condition get .25%
Achieve 9% of diamond share in store target get .40%
Achieve 10 % of diamond share in store target get .80 %
Achieve 11 % of diamond share in store target get 1%
Achieve 12 % of diamond share in store target get 1.25%
( if store total sale  target achieve less than 80 % - you will get one slab down in your diamonds incentive )
Antique target

.25 % extra if less than 70000

Flat without condition get .10 %
 Achieve 27 % of store target get .20 %
Achieve 28.5 % of store target get  .35 %
Achieve 30 % of your store target get .50 %
Achieve 33 % of your store target get .60 %
( if store total sale target achieve less than 80 % - you will get one slab down in your antique incentive )
```

The owner then named what is new this month: **"sab amost h but jo main change hue h"** [the Diamond target and Antique target sections] **"---------"** [the three Kitty-on-bill lines] **"ye h main change kitty and all sab thik h."** (almost all of it is as before; these are the main changes; Kitty and the rest are fine.)

The check of the plan against the code found two things the code could not do, and they were built: picking the Diamond / Antique slab by the showroom's share, and the flat amount for Kitty on the bill. Everything else in the plan is a value typed on Set RSO Incentive for the month (row D10). The rules as built are in `docs/target-vs-achievement.md` §5c.

**This batch has two rounds, both on 9-Oct-2026.** The first round is recorded first, as it stood when it was reported to the owner at 13:35 IST. The owner then answered questions 11 to 23, and that second round is recorded after row 13 below. Where the second round changed a first-round row, a note in that row says so, and the first-round wording is kept as the record. The second round was built the same afternoon; like the first, it is not published.

**Added on 10-Oct-2026.** The paragraph above was written on 9-Oct-2026. The owner published both rounds that evening (commit `86e945a`). **A third round followed on the morning of 10-Oct-2026** and is recorded after the second round. It changes one thing: what the bill value of "Kitty on bill" is measured on. Rows D3 and D4 carry a note that says so, and their first-round wording is kept as the record. Row D5 carries a note about something seen on the live screen the same morning, which is not a decision. The third round is built and, as this is written, not published.

**Added on 10-Oct-2026, afternoon.** The owner committed the third round as `5c6769d` and pushed it at about midday. About an hour later the owner redefined which bill earns the Kitty on bill amount. That is **a fourth round**, recorded after the third. It replaces the rule of rows D3, D4 and D22 for every rule that is saved once the fourth round is published: a bill then qualifies when its invoice amount is at least twice the SLS amount paid on it, both read from the Payment-Wise Collection data. The rows that define the old rule carry a note that says so, and their wording is kept as the record of what was decided then. The fourth round is built and, as this is written, not published.

**Added on 10-Oct-2026, late afternoon.** The owner committed the fourth round as `faca49e` (14:48 IST by the commit's own date) and pushed it at about 15:00 IST. The owner then asked why one bill, CHK 6802, was not in the list, and in the same conversation restated the rule as a formula and added one instruction. That is **a fifth round**, recorded after the fourth. Two things change: the rule is entered, stored, tested and shown as an upsell %, (Invoice_Amt − SLS) ÷ Invoice_Amt at the month's "Min upsell %" (50) or more, and a bill is one showroom code + bill number on both sides. At 50% the first pays exactly the bills the fourth round pays at 2 times. The rows of the fourth round that it rewords or replaces carry a note that says so, and their wording is kept as the record. **Why bill 6802 was not listed is not known, and the fifth round is not a known fix for it.** The fifth round is built and, as this is written, not published.

**The questions asked and the owner's answers, in order.** The answers are copied from the session record as they stand, spelling included.

| # | Asked | The owner's answer |
|---|---|---|
| 1 | Which share picks the Diamond / Antique slab? (the showroom's share of its total sale / the RSO's own share / the showroom's share of its sale TARGET) | Chose **"Showroom ka share"**: the showroom's diamond sale ÷ the showroom's total sale, the same way the Showroom Manager, Floor Manager and Other Staff incentive already works. The % stays on the RSO's own diamond / antique sale. |
| 2 | What does "Kitty amount on the bill is 50%" mean? | Typed: **"jaha se sales data nikta h waha apko sls discount dikhega ab sala discount jese 50000 ka h to bill ki value 100000 honi chiaye final sales price with tax jo hna wo yaha main catagory dekh lena"** |
| 3 | What is a split bill ("when bill is not splitting")? | Typed: **"ye aap ignore kro "** |
| 4 | From which month? | Chose **"October 2026 se"**: September and earlier months stay on the old rule. |
| 5 | Is it "bill double the SLS discount or more", or "double or less"? | Typed: **"Bill ki value 10000 h to sls discount 10000/2 krke jo value aayegi wo hona chiaye"** (so the Kitty amount must be half the bill value or more; see the worked example in answer 7). |
| 6 | Are the ₹25 / ₹50 / ₹100 multiplied by the scorecard payout % or paid in full? | Chose **"Baaki incentive jaisa"**: inside the RSO's incentive and scaled by the scorecard payout %, like Kitty, Diamond and Collection. |
| 7 | May a read-only query be run on real data to see how the SLS discount sits on the bill lines? | Did not allow a query; explained instead: **"yaha m samjhata hu apko / sabse pheli baar "Tag Wise Sales Details (HO) Wali Report se ye niklega "MasterCat" And "INVNO" yaha ek "INVNO" me alag alag "MasterCat" ho skti h to hame "INVNO" KA sum krke hoga or "slsdisc"+"Drawdisc" ko plus krne pr jo value aayegi us bill me wo total kitni h. jese manlo ek bill h 100000 ka jisme 3 item h gold plan (20000) ka, diamond (40000) ka antiqe (40000) ka invno number 1015 h to ab jese diamond ke item me slsdisc 1000 ka or drawdisc 5000 ka h to total sls ho gya 6000 to 100000/2 krke 50000 aaya but sls 6000 ka h to isko nhi milega but gara yaha jese diamond me slsdisc 1000 h or drawdisc antique me 60000 h to total sls ho gya 61000 ka to value 50000 se jayda aa gyi hna to usko incentive milega. / 25 milega, 50 ya 100 ye / Gold Plain + Diamond : Gold Plain / Diamond + Antique: Diamond / Gold Plain + Antique: Antique / Gold+Diamond+Antique: Antique / ese h. ho skta h aage change krna pde jese Gold Plain + Diamond : Gold Plain likha h but yaha baad me diamond krna pde to wo bhi dekh lena UI ko ese he bnana or haa ui ux ka ache se dhyan rakhna h apko."** |
| 8 | The sales data also has a MasterCat "Others", which the list does not mention. How are Others items counted? | Chose **"Others ko mat ginein"**: the rate is decided by Gold Plain / Diamond / Antique only; Diamond + Others = Diamond; a bill of Others alone = ₹25. It stays a setting on the screen. |
| 9 | (not asked; the owner added this) | **"25,50,100 ye amount bhi m dal pau Super admin only"** |
| 10 | Does "Super admin only" cover just the three amounts, or the whole Kitty on bill section? | Chose **"Poora Kitty on bill hissa"**: amounts, On/Off, the 50%, the mixed-bill table and the Others setting are all Super admin only; an Admin sees the section read-only and keeps every other right on Set RSO Incentive. |

| Topic | Decision |
|---|---|
| D1. What picks the Diamond / Antique slab | **The showroom's share** (answer 1): the showroom's Diamond sale ÷ the showroom's total sale, and the same for Antique. Both are actual sales of the month, not targets. The slab's % is still paid on the RSO's own Diamond / Antique sale. In such a month the RSO's own Diamond / Antique target plays no part in the slab. On Set RSO Incentive it is the choice **"Slab picked by"** on the Diamond and Antique cards: "RSO's own target %" (the old rule, and the default) or "Showroom share %". |
| D2. From which month | **October 2026** (answer 4). September and earlier months stay on the old rule. No date is written in the code: each month follows what was saved for that month, and a month that never chose the new options is worked out as before. **Second round:** for a month whose own plan was never saved, see D11. |
| D3. What the Kitty amount and the bill value are | Both come from the sales data (the owner: the "Tag Wise Sales Details (HO)" report) and are added up over every line of one bill (INVNO), because one INVNO can hold more than one MasterCat. **Kitty amount = SLS discount + Draw discount** (`slsdisc` + `drawdisc`). **Bill value = final sale price with tax.** **Third round (10-Oct-2026):** the bill value is now a choice on the screen for each month, the bill's MRP with tax or its final sale price with tax (D22). The Kitty amount is unchanged. A rule saved before the choice existed stays on the final sale price (B13). **Fourth round (10-Oct-2026, midday):** the rule was redefined. On the new method neither this Kitty amount nor this bill value is read: the bill's invoice amount is compared with the SLS amount paid on it, both from the Payment-Wise Collection data (D23). This row still holds for a rule saved before that, until a Super admin saves it again (B21). |
| D4. When a bill qualifies | **When the Kitty amount is half of the bill value or more** (answers 2, 5 and 7). The half (50%) is a value on the screen. The owner's example: bill number 1015 of ₹1,00,000 with three items, Gold Plain ₹20,000, Diamond ₹40,000 and Antique ₹40,000. Half of the bill is ₹50,000. If the Diamond item has SLS discount ₹1,000 and Draw discount ₹5,000, the Kitty amount is ₹6,000: no incentive. If the Diamond item has SLS discount ₹1,000 and the Antique item has Draw discount ₹60,000, the Kitty amount is ₹61,000, more than ₹50,000: the bill earns the incentive. **Third round (10-Oct-2026):** "the bill value" in this row is the value chosen in D22. This example was given on the final sale price. On "MRP with tax" the same bill is measured against its MRP, which is higher by the discount, so it needs more Kitty to qualify. **Fourth round (10-Oct-2026, midday):** redefined, in the opposite direction and on a different amount. A bill now qualifies when its invoice amount is at least twice the SLS amount PAID on it (D23). The example in this row is the rule of 9-Oct-2026; the fourth round sets it beside the owner's example of 10-Oct-2026. |
| D5. How much, and the mixed-bill table | **One flat amount for each qualifying bill**, by the main category on it: Gold Plain ₹25, Antique ₹50, Diamond ₹100. For a bill with more than one main category the owner gave this table (answer 7): Gold Plain + Diamond = Gold Plain; Diamond + Antique = Diamond; Gold Plain + Antique = Antique; Gold Plain + Diamond + Antique = Antique. The owner said the table may change later (Gold Plain + Diamond may have to become Diamond), so every row is a choice on the screen, and the three amounts are values on the screen. **Third round (10-Oct-2026):** on the live screen three rows of this table were saved differently from what is written here. It is recorded in the third round as an observation, not as a decision; what is saved on the screen is what is paid. |
| D6. Others items | **Not counted** (answer 8). The rate is decided by Gold Plain, Diamond and Antique only: Diamond + Others = Diamond, and a bill of Others alone = ₹25. It stays a setting on the screen ("Others items": "Not counted" or "Count as Gold Plain"). |
| D7. Split bills | **Ignored** (answer 3). The plan's line "all bold communication incentives  considering when bill is not splitting" is not applied by the code: a split bill is not detected, and each bill number is judged on its own. |
| D8. Scorecard | **Like the rest of the incentive** (answer 6). The per-bill amount is inside the RSO's incentive and is multiplied by the scorecard payout %, like Kitty, Diamond and Collection. |
| D9. Who may change Kitty on bill | **Super admin only, the whole section** (answers 9 and 10). The three amounts, On / Off, the 50%, the mixed-bill table and the Others setting can be changed by a Super admin only. An Admin sees the section read-only and keeps every other right on Set RSO Incentive. No role was renamed or added. **Fourth round (10-Oct-2026, midday):** unchanged. On the new method "Min bill ÷ SLS" stands where the 50% stood, and it is the Super admin's alone like the rest of the section (B22). **Fifth round (10-Oct-2026, afternoon):** unchanged. "Min upsell %" now stands where "Min bill ÷ SLS" stood, and it is the Super admin's alone in the same way (B31). |
| D10. What stays a value on the screen and needs no code | Everything else in the plan is typed on Set RSO Incentive for the month, with what the screen could already do: the Kitty slabs (3%, 5% from 100%, 8.5% from 175%, 10% from 300%); the Kitty gates (below 80% of the store Kitty target one slab down, 100% one slab up; collection target below 75% one slab down, 90% one slab up); the flat 10% deduction on a negative Kitty; the tag extra (Diamond 0.50%, Antique 0.25%, tag 70000); and "store total sale below 80% of its target: one slab down" for Diamond and Antique. The new Diamond and Antique ladders are typed too (Diamond 0.25% flat, 0.40% from 9%, 0.80% from 10%, 1% from 11%, 1.25% from 12%; Antique 0.10% flat, 0.20% from 27%, 0.35% from 28.5%, 0.50% from 30%, 0.60% from 33%), with "Slab picked by" set to "Showroom share %". None of these numbers is in the code. **They must not be typed before the new version is published:** the released version would read 9 / 10 / 11 / 12 and 27 / 28.5 / 30 / 33 as % of the RSO's own target. |

**Decided by the builder without asking.** The owner was told these on 9-Oct-2026. No objection is on record yet; none of them is an owner decision. **Second round:** B1 is withdrawn, and the owner's rule (D12 and D13) replaces it. B2 to B7 were not asked again and stand as built.

| Topic | What was built |
|---|---|
| B1. A bill with two RSOs | ~~It is credited to the one who sold the most on it (the thank-you-call rule of 19-Sep-2026). A tie goes to the lower emp code.~~ **WITHDRAWN, 9-Oct-2026 (second round).** Replaced by the owner's rule: the bill's one amount is shared equally between the RSOs who sold on it, and people on the bill who are not RSOs are not counted (answers 14 and 15; D12 and D13). The withdrawn rule was built in the morning and was never published. |
| B2. Returns | A piece returned in the same month takes its value and its Kitty amount back out of the bill. A bill returned in full earns nothing. A return in a later month does not take back an amount already paid. **Fourth round (10-Oct-2026, midday):** this is the old method. On the new method the bill's two amounts are its payment rows as the data gives them, a return row included (B23), and its categories and sellers are still read from its sale lines, where a return line counts negative (B24). A bill returned in full in the month still earns nothing; a bill returned in part is judged on its invoice amount as the payment rows give it. Not asked. |
| B3. A bill of Others items alone | It is paid the Gold Plain amount (₹25 in the October plan). It has no amount of its own. |
| B4. Lines that are not a bill, and bills nobody sold | Lines with no bill number are not a bill. An emp code that is on a bill only for a return is never credited. A bill on which nobody with an emp code sold is credited to nobody. **Second round:** these stand. In the words of the new rule, a seller of a bill is an emp code whose line values on that bill add up to more than 0, a return line counting negative. So a person who is on a bill only for a return, or whose pieces on it all came back in the same month, is not one of its sellers and takes no part in the split. This is the builder's reading of "the RSOs who sold on the bill" and was not asked; it differs from "anyone with a sale line on the bill" only when a person's own returns on the bill are at least what they sold on it. A bill with no RSO among its sellers pays nobody (D13). |
| B5. An RSO with no showroom on record | There is no showroom share for them. The screen says "showroom share not available (no showroom sale)" and the slab is picked with 0, which is the flat slab of the October ladders. |
| B6. An RSO who sold in two or more showrooms | They are measured on the pooled share of those showrooms: the showrooms' category sale added up ÷ their total sale added up (the 1-Oct-2026 rule for showroom checks). |
| B7. The tag bonus wording | On Set RSO Incentive "Tag value below ₹" now reads "Tag number up to", because the engine has compared the tag NUMBER since 28-Jun-2026. The calculation did not change. |

**Not asked of the owner in the first round; left as typed values on the screen.** V1, V2, V4 and V5 were asked in the second round, and the answer is noted in each row. V3 was not asked. V6 was put to the owner after the hand-over on 9-Oct-2026 and is closed (see its row).

| Point in the plan | How it stands |
|---|---|
| V1. Tag extra: from which slab | The plan states no slab condition. It is the admin's value to type: "From slab number" 1 pays the extra on the flat slab too; 2 pays it only from the 9% / 27% slab. **Decided in the second round (answer 16, "Haan, sabko"):** on every slab, the flat one included, so "From slab number" 1 is typed for Diamond and for Antique (D14). No code. |
| V2. "tag less than 70000" | The engine pays the extra on tag numbers up to and including the number typed. With 70000 typed, tag 70000 itself counts; 69999 gives strictly "less than 70000". **Decided in the second round (answer 17, "Haan, 70000 bhi"):** tag 70000 itself earns the extra, so 70000 is typed (D15). No code. |
| V3. Diamond top step | The plan's top step is 12%. The Showroom Manager ladder uses 12.5%. The screen accepts whatever is typed. Not asked: it is a value the owner types, and the publish steps give the plan's 12. Not a question for the owner (see V6). |
| V4. "RSO TARGET Salary*2 ( for 10 days )" | The owner did not define it, and nothing was built for it. If it is the Kitty target, it is entered as Kitty × 6 with Kitty periods 3. **Answered in the second round (answer 19):** the owner says it is already set, so nothing is built (D17). The answer does not say which target it is, and no value on the real screens was read to check it, so the first-round guess in this row (Kitty × 6 with Kitty periods 3) is not confirmed. |
| V5. The flat Collection incentive (₹1,000 / ₹1,500) | It is not in the new plan. It keeps paying while its slab rows are saved. **Decided in the second round (answer 18, "Nahi, band karo"):** it stops from October 2026 (D16). No code was changed for it: both slabs of the "Kitty Collection (flat ₹)" card are removed when the October plan is saved. Until they are removed and the plan is saved, it keeps paying. |
| V6. Kitty slab up: "more than 100%" | The plan says "more than 100%" of the store Kitty target. An Up gate applies at its % or more (the rule of 5-Jul-2026), so with 100 typed, exactly 100% also moves one slab up. Put to the owner after the hand-over, on 9-Oct-2026 at about 19:00 IST ("at exactly 100%, should the RSO move one slab up?"). The owner: **"ek slab up ka already set h bhai kyo faltu ka sawal kr rhe h"** (the one slab up is already set; why ask a pointless question). Closed: the Up gate stays as the owner has it set on the screen, at 100% or more. Not to be asked again. |

**Found in the first round and left for the owner (not changed then).** Each is older behaviour, and each needed the owner's decision. **Second round:** row 1 was decided and built (D11). Rows 2 to 6 were not asked and are not changed; where the second round touches one of them, a note in the row says how.

1. **A month's plan must be saved for that month.** **Second round: decided by the owner (answer 11, "Dono kar do") and built; D11 says what holds now.** The rest of this row is the first-round finding. It is still how the released version behaves, until the new version is published. A month that has only a settings row counts as "saved". The RSO targets Excel import (its Kitty Periods column) and Finalize each create such a row. From then on the month no longer follows last month's plan: it reads the built-in June-2026 ladders with no gates, no tag bonus, a 0% negative cut and no Kitty on bill rule. For the new plan this means that a month which only inherited October's plan pays on it at its first Finalize, but the live view and a Re-finalize afterwards drop it. ~~So the plan must be saved on Set RSO Incentive for every month, before that month's Excel import or Finalize. Recommended and not built: refuse Finalize until the month's plan is saved.~~
2. In a month that inherits last month's config, last month's special tags are shown but not applied. **Second round: not asked, not changed, and it now covers more months.** Since D11 a month with only a settings row also runs on last month's plan. In every month that runs on last month's plan, last month's special tags are shown on Set RSO Incentive but are not used in the live figures; they are used from the moment the month's own plan is saved. A special tag replaces the slab on its piece, so the live figure can be lower or higher than it becomes after the save. A finalized payout is not affected, because Finalize now needs the saved plan (D11). The question for the owner is in the list at the end of the second round.
3. One sale line whose RSO name ends in a run of digits longer than a 32-bit number (a phone number, for example) makes the whole month's RSO payout refuse with 409. The released code does this too.
4. The Showroom Manager, Floor Manager and Other Staff incentive works its share out with a plain float, so a showroom exactly on 28.5% can read 28.499999999999996 and miss that slab. It was not touched. The RSO showroom share is worked out on whole paise, so a showroom exactly on a threshold reaches it.
5. `kitty_basis`, `kitty_from_instalment` and `premature_on_net` are stored, but no calculation reads them. The plan's "6th instalment" is the per-month cut-off on the Kitty Schemes screen.
6. A refused save (422 or 403) on a month that has no scheme row yet leaves an empty row in `targets.schemes`. No config row is written. Every other save of this service does the same. **Second round:** not changed. The refused Finalize of D11 does not add to it: by the order of the code it is refused before the month's scheme row is created.

**Found by the last check of the first round and left for the owner (not changed then).** These come with the new head or were seen beside it; none moves a rupee that the rules above do not already describe. **Second round:** rows 7, 9, 10 and 11 were decided and built, row 8 was decided and left as built, and rows 12 and 13 are not changed. The status is noted in each row, and the first-round wording is kept.

7. **A qualifying bill can pay nobody, and the page does not say so.** **Second round: the rule itself changed (answers 12 to 15) and the new rule is built; see D12 and D13.** First-round finding: The bill is credited to the emp code that sold the most on it (B1). If that person is not on the month's RSO payout (a Floor Manager, an Other Staff member, an RSO with no salary row for the month), nobody is paid for the bill, including an RSO who sold the smaller part of it, and no count of such bills is shown. Possible and not built: show how many qualifying bills were credited to nobody on the payout, or credit the RSO who sold the most among the RSOs on the bill. **What holds now:** every RSO on the bill gets an equal part, so an RSO who sold the smaller part is paid, and a Floor Manager on the same bill takes nothing away from them. Still true: a qualifying bill with no RSO among its sellers pays nobody, and the page shows no count of such bills. The owner decided who is paid ("Sirf RSO me"); a count of the bills that paid nobody was not asked for and is not built. **Fourth round (10-Oct-2026, midday):** on the new method there is one more way for a qualifying bill to pay nobody: its sale lines are not found in the month (B24). No count of those bills is shown either.
8. **A manager sees an RSO's bills from other showrooms.** **Second round: decided by the owner (answer 20, "Theek hai, dikhne do"). Left as built; see D18.** A branch manager, manager or floor manager sees the rows of the RSOs of their showroom, and the Bill-wise list of an RSO who also sold elsewhere shows those bills too: bill number, showroom code, date, bill value and Kitty amount. No customer name or mobile is in the list. Until now such a viewer saw that RSO's totals only.
9. **Reading is open, changing is not.** **Second round: decided by the owner (answer 21, "Haan, band karo") and built; see D19.** First-round finding: `GET /api/targets/incentive` answers every login that may view targets, an RSO login included, so the month's ladders and the Kitty on bill amounts can be read through the API by staff. The Set RSO Incentive screen itself is shown to Super admin and Admin only, and only a Super admin can change the Kitty on bill rule. The route guard was not changed (answer 10 was about changing). **What holds now:** `GET /api/targets/incentive` answers a Super admin or an Admin only; every other login is refused (403). Not asked and not changed: the Showroom Manager / Floor Manager / Other Staff plan (`GET /api/targets/staff-incentive`) and the scorecard (`GET /api/targets/scoring`) still answer every login that may view targets. Also not asked and not changed: the RSO targets Excel template (`GET /api/targets/rso/template`) prints the month's Kitty periods, which is one value of the plan, and the server gives that file to a showroom manager or floor manager login as well. No slab, rate or amount of the plan is in it.
10. **The change history shows a list by its first two rows.** **Second round: decided by the owner (answer 23, "Haan, theek karo") and built; see D21.** First-round finding: A save that changes only Diamond's "Slab picked by" is recorded correctly, but "Show history" prints the same two (Antique) rows before and after, so the change cannot be read there. Older limit of the panel; any change to a Diamond or Kitty slab reads the same way.
11. **The bars under "Incentive by head" paint no fill** on Incentive (₹), in the released version too: their colours point at tokens that do not exist. The rupee figures and percentages beside them are right. The new head inherits it. **Second round: decided by the owner (answer 22, "Haan, theek karo") and built; see D20.**
12. **Three older database tests carry stale totals.** `incentiveBaseSourceFailure.postgres.test.js` still expects -180 where the 1-Oct-2026 rule (a negative incentive is not scaled by the scorecard) gives -200. They skip on this laptop, so nothing shows them failing.
13. **A phone app built from an older version keeps the older screens.** If the Android app is in use, it shows the old Incentive page until a new app is built: the total would then include Kitty on bill with no line for it.

### Second round of the twenty-seventh batch (9-Oct-2026, afternoon)

The first round was reported to the owner at 13:35 IST, with its open points. The owner wrote: **"JO KAMI H EK EK KRKE PUCHO AASAN BHASAH ME"** (ask me about the shortcomings one by one, in simple language). The points were then asked one at a time. The answers are copied from the session record as they stand, spelling included. Questions 12 to 15 are about one point: who is paid when several people sold on one bill.

| # | Asked | The owner's answer |
|---|---|---|
| 11 | A month whose plan was never saved on Set RSO Incentive, after that month's RSO targets Excel upload or a Finalize, silently runs on the old June ladders (no gates, no tag bonus, no Kitty on bill). How should it be? (both: keep following last month's plan AND refuse Finalize until the plan is saved / only refuse Finalize / leave it) | Chose **"Dono kar do"**: until the new month's plan is saved, last month's plan keeps running; and Finalize is refused until that month's plan is saved. |
| 12 | A bill sold by a Floor Manager (Rs 60,000) and an RSO (Rs 40,000) qualifies. The amount goes to whoever sold most, and the Floor Manager is not an RSO, so nobody is paid. What should happen? | Typed: **"YAHA US TIME PR DENE JO ITEM KA ROS H JESE MANLO KI EK BILL PR 6 ITEM H JO 4 LOGO NE BECTHA BUT SLSDISC OR DRAWDISC 2 ITEM PR HE LGA TO US ITEM PR JO RSO H SIRF USKO DENA H"** (first idea: pay the RSO of the items that carry the discount). Superseded by answer 14. |
| 13 | If the discount sits on the items of two different RSOs (A Rs 40,000, B Rs 20,000) and the bill's amount is Rs 50, who gets it? | Typed: **"AGAR ALAG ALAG RSO H TO US RSO KA COUNT KARNEGE INDUSARL WALA KYOKI YE GALAT H AGAR BILL VALUE/2 KRKE EK KA 50% YA USSE JAYADA H USKO DENEGE JISKA NHI H USKO NHI DENGE AGAR 2 RSO H TO OR YE SORF RSO KE LIYE HE H "** (second idea: judge each RSO on their own; and: this is for RSOs only). Superseded by answer 14, except "only for RSOs", which stands. |
| 14 | Is each RSO's 50% taken of their own items or of the whole bill? | Typed: **"ISE HUM SIMOLE KRTE H JITNE RSO UNTE ME AADHA AADHA BAT JAYE .** / **PHELE WALE KO CHORDO JESE MALO 5 RSO H AB GOLD PLAN KA DE RHE H 25 RS TO 25/5 KRKE SAB KO MIL JAYE YE SABSE SAHI FESLA H"** (make it simple: split it equally between however many RSOs there are; drop the earlier ideas; five RSOs and Gold Plain's Rs 25 means 25/5 each; this is the best decision). **This is the rule that was built.** |
| 15 | A bill sold by one Floor Manager and two RSOs with Rs 100: split between the RSOs only, or between all three sellers? | Chose **"Sirf RSO me"**: the Floor Manager is not counted; the two RSOs get Rs 50 each. |
| 16 | Does the tag extra (tag numbers up to 70000) also apply on the lowest slab? | Chose **"Haan, sabko"**: yes, on every slab ("From slab number" 1). |
| 17 | Does tag number 70000 itself earn the extra? | Chose **"Haan, 70000 bhi"**: yes (type 70000). |
| 18 | The flat Collection incentive (Rs 1,000 at 90%, Rs 1,500 at 100%) is not in the new plan. Pay it in October? | Chose **"Nahi, band karo"**: stop it from October. |
| 19 | What target is "RSO TARGET: Salary*2 (for 10 days)"? | Typed: **"YE ALREADY SET H YE KYO PUCH RHE HO "** (it is already set; nothing to build). |
| 20 | A showroom manager sees, in an RSO's Bill-wise list, that RSO's bills from other showrooms (no customer name or mobile). Is that fine? | Chose **"Theek hai, dikhne do"**: leave it. |
| 21 | Any RSO or manager login can read the month's plan numbers without the screen. Stop that? | Chose **"Haan, band karo"**: only Super admin and Admin may read the plan. |
| 22 | The bars under "Incentive by head" paint no colour (older flaw). Fix? | Chose **"Haan, theek karo"**. |
| 23 | "Show history" prints the same text before and after when only a Diamond slab or "Slab picked by" changed. Fix? | Chose **"Haan, theek karo"**. |

| Topic | Decision |
|---|---|
| D11. A month whose plan is not saved | **Both** (answer 11, "Dono kar do"): until a month's own plan is saved on Set RSO Incentive, last month's plan keeps running for it; and Finalize is refused until that month's plan is saved. As built: a month's plan counts as saved only when the month has at least one row of its own on Set RSO Incentive, which is a slab, a tag bonus, a gate or a special tag. A settings row alone is not a plan. The RSO targets Excel import leaves such a row (for its Kitty Periods column), and so did a Finalize of the released version. A month with only that row now follows last month's plan, like a month with nothing saved, and keeps one value of its own: its Kitty periods (B10). If last month has no plan either, the built-in template is used. One part of last month's plan is not carried: its special tags (row 2 above, still open). While a month is in this state, Incentive (₹) says above the RSO list: "This month's incentive plan is not saved yet. It is worked out on last month's plan until it is saved on Set RSO Incentive." (or "... on the built-in template ..."), and Set RSO Incentive shows the badge "From last month" (or "Template"). "Finalize & Save" and "Re-finalize" are refused with: "Save this month's plan on Set RSO Incentive before finalizing. It is still worked out on last month's plan." (or "... on the built-in template."). A refused Finalize saves nothing. A finalized month is a stored record and does not move. Finalize for Showroom Manager, Floor Manager and Other Staff is not affected. **What changes at the publish for a month that is in this state today:** its live figures stop reading the built-in June-2026 ladders and follow last month's plan instead (row 1 above). |
| D12. One bill sold by several RSOs | **The bill's one amount is shared equally between the RSOs who sold on it** (answer 14). Answers 12 and 13 were earlier ideas, and the owner set them aside in answer 14 ("PHELE WALE KO CHORDO"). The owner's example: five RSOs on a Gold Plain bill of ₹25 get 25 ÷ 5 = ₹5 each. Two RSOs get ₹12.50 each. The bill is still judged as a whole, as in D3 to D6: its value, its Kitty amount, the 50% test and its one amount are unchanged. Only who receives the amount changed. This replaces builder decision B1. **Fourth round (10-Oct-2026, midday):** the equal sharing stands, and the owner said it again ("agar ek bill pr 2 rso h to 2no me bat jayega incentive"). What the bill is judged on changed (D23). |
| D13. People on the bill who are not RSOs | **Not counted** (answer 15, "Sirf RSO me"; the owner had also written in answer 13 that this is for RSOs only). A bill with ₹100 sold by one Floor Manager and two RSOs pays ₹50 to each RSO. A bill sold by one Floor Manager and one RSO pays the RSO the full amount. A bill on which no RSO sold pays nobody. As built, an RSO of a bill is a seller who is on that month's RSO payout (B9). |
| D14. Tag extra: from which slab | **Every slab, the flat one included** (answer 16, "Haan, sabko"). "From slab number" 1 is typed for the Diamond bonus and for the Antique bonus. No code. |
| D15. Tag number 70000 itself | **It earns the extra** (answer 17, "Haan, 70000 bhi"). 70000 is typed in "Tag number up to". No code. |
| D16. The flat Collection incentive (₹1,000 at 90%, ₹1,500 at 100%) | **It stops from October 2026** (answer 18, "Nahi, band karo"). No code was changed for it: when the October plan is saved, both slabs of the "Kitty Collection (flat ₹)" card are removed, and an RSO's row on Incentive (₹) then has no Collection line. Each RSO's Collection target on Set RSO Targets stays, because the Kitty gates read it (collection target below 75%: one slab down; 90%: one slab up). |
| D17. "RSO TARGET Salary*2 ( for 10 days )" | **Already set**, the owner says (answer 19). Nothing is built for it. The answer does not say which target it is, and no value on the real screens was read (V4). |
| D18. A manager seeing an RSO's bills of other showrooms | **Left as it is** (answer 20, "Theek hai, dikhne do"). A showroom manager sees, in the Bill-wise list of an RSO of their showroom, that RSO's bills from other showrooms too: bill number, showroom, date, bill value and Kitty amount. No customer name or mobile is in the list. **Fourth round (10-Oct-2026, midday):** in a month on the new method the list shows a bill's invoice amount and the SLS amount paid on it where it showed the bill value and the Kitty amount (B26). |
| D19. Who can read the month's plan | **Super admin and Admin only** (answer 21, "Haan, band karo"). The server now gives the month's RSO plan (`GET /api/targets/incentive`) to a Super admin or an Admin only, and refuses every other login. The Set RSO Incentive screen was already shown to those two roles only. An RSO or manager login still opens Incentive (₹) and reads its own payout there. That payout still shows what explains the pay on it: the slab % paid, the share % of the Kitty on bill rule and the amount of each bill; the reply behind the page also carries the month's three bill amounts. **Fourth round (10-Oct-2026, midday):** in a month on the new method it shows the month's "Min bill ÷ SLS" where it showed the share % (B26). **Fifth round (10-Oct-2026, afternoon):** in a month saved as an upsell % it shows the month's "Min upsell %" there, and each bill's upsell % (B35). |
| D20. The bars under "Incentive by head" | **Fixed** (answer 22, "Haan, theek karo"). On Incentive (₹) each head's bar now has its own colour, in "Incentive by head" and in a showroom's split under "Incentive by showroom". The colours are the app's existing theme colours. The rupee figures and percentages beside the bars were right before and did not change. |
| D21. "Show history" | **Fixed** (answer 23, "Haan, theek karo"). When a save changed a list (the slabs of a plan, for example), the history now gives the number of rows before and after and how many changed, and under it each row that differs with what changed in it, for example "Changed row · head_slug diamond · tier 1" with "basis own_target → showroom_share". Rows that were added or removed are listed too. The same history panel is used on other screens, so a changed list reads this way there as well. |

**Decided by the builder in the second round, without asking.** None of them is an owner decision, and no answer to them is on record.

| Topic | What was built |
|---|---|
| B8. Paise when a bill is shared | An RSO's part of a bill is worked out to the paisa. Three RSOs sharing ₹25 get ₹8.33 each, so that bill pays ₹24.99 in all and one paisa is not paid. An RSO's parts of several bills are added first and rounded once, so an RSO with three such bills gets ₹25.00. The examples on record (the owner's 25 ÷ 5 in answer 14, and the ₹100 between two RSOs of question 15) divide evenly; answers 11 to 23 hold no question about a bill that does not. The comment above `kittyBillHead` in the code says the same: builder decision B8, not yet asked of the owner. |
| B9. Who is "an RSO" on a bill | A seller of the bill who is on that month's RSO payout: a person with an RSO row for the month on Set RSO Targets who is not on record under another role (the paid-by-role rule of 1-Oct-2026). The whole month's list is used, the same for every viewer, so what an RSO is paid does not depend on who opens the page. It follows that an RSO who sold on a bill but has no RSO row for that month is not counted and gets nothing from it; the same person earns nothing under any other head that month either. |
| B10. Kitty periods of a month that has only a settings row | When such a month follows last month's plan (D11), one value still comes from its own row: the Kitty periods count. It is the only value the RSO targets Excel import sets, and the Kitty sync reads it for that month, so the payout and the sync split the month the same way. Every other setting, the slabs, the tag bonuses, the gates, "Slab picked by" and the Kitty on bill rule come from last month's plan. |
| B11. Finalize is refused for older months too | The refusal of D11 applies to a first Finalize and to a Re-finalize, of any month. A month that was finalized earlier without a saved plan keeps its saved figures. Its "View live" figures can differ from them (row 1), and "Re-finalize" on it is refused until its plan is saved. |
| B12. Where paise are shown | On Incentive (₹) the Kitty on bill figure keeps its paise on its own line, in "Incentive by head" and in a showroom's split: ₹12.50, not ₹13. A person's total, a showroom's total, the grand total and the downloaded file stay in whole rupees, as before (row 14). |

**Found in the second round and left for the owner (not changed).**

14. **The downloaded file shows Kitty on bill in whole rupees.** An RSO who shared a ₹25 bill with one other RSO sees ₹12.50 on the page. In "Download CSV" every amount is in whole rupees, so each of the two reads 13 in the "Kitty on bill (₹)" column, and 13 + 13 = 26. A person's total, a showroom's total and the grand total are in whole rupees on the page and in the file, as they always were. Not asked yet.
15. **A plan saved with every list empty is still "not saved".** If a plan is saved with no slab, no tag bonus, no gate and no special tag at all, the save is accepted, but the month has no row of its own. It then goes on following last month's plan (or the template): of what was just saved only the Kitty periods count is read (B10); the other Kitty settings and the Kitty on bill rule are not, and Finalize stays refused. It follows from D11 as built. Nobody was asked whether a plan with no row at all can be meant.

**A question the owner asked while the second round was being built (14:30 IST). It is not a decision.** The owner wrote: **"ek rso ka diamond or antique target showroom ki sales pr depand krta h to set kese hoga"** (an RSO's Diamond or Antique target depends on the showroom's sales, so how will it be set?). The answer given in the session, from the code as built in the first round:

- Nothing is set for each RSO. On Set RSO Incentive the Diamond card and the Antique card each have "Slab picked by". Choosing "Showroom share %" and typing the ladder is all that is saved, once for the month.
- The share is worked out by the system from the sale data: the showroom's Diamond (or Antique) sale ÷ the showroom's total sale. No number is typed for it. It moves through the month with the sales and is fixed when the month is finalized.
- Every RSO of the showroom gets the same slab, and the slab % is paid on each RSO's own Diamond (or Antique) sale. Example: showroom total sale ₹1,00,00,000, Diamond ₹10,40,000, share 10.40%, slab 0.80%; an RSO who sold Diamond ₹4,00,000 earns ₹3,200. (An RSO who sold in two or more showrooms is measured on those showrooms together, B6.)
- "Store total sale below 80%: one slab down" needs the showroom's Total Sale target, on Set Showroom Targets as before.
- Under this option the RSO's own Diamond / Antique target on Set RSO Targets plays no part in picking the slab.

The owner was asked to write an example if something else was meant (for instance the RSO's own Diamond sale ÷ the RSO's own total sale). No reply to that is on record, so D1 stands as answered in question 1.

**Still open after the second round.**

- **V3 and V6 are closed.** After the hand-over the owner was asked about V6 and answered **"ek slab up ka already set h bhai kyo faltu ka sawal kr rhe h"**. What is set on a screen is the owner's and is not to be asked about: the Kitty slab up works as the gate is set (at 100% or more), and the Diamond top step is the value the owner types (the plan says 12). After this answer the lead put no further question to the owner. The points below stay as built and are on record here in case the owner raises one.
- **The builder's decisions B2 to B12.** No owner answer to them is on record.
- **Row 2, special tags while a month runs on last month's plan.** The question to ask, with an example and no leaning: September's plan has a special 2% on tag 777. October's plan is not saved yet, so October runs on September's plan. An RSO sells a ₹1,00,000 piece with tag 777 in October. Before October's plan is saved, should Incentive (₹) show for that piece (A) September's special 2%, which is ₹2,000, or (B) no special, only the normal slab, with the special starting when October's plan is saved? Today it is (B). In both cases the final payout is made only after the plan is saved.
- **Row 14, paise in the downloaded file.** The question to ask: two RSOs sold one bill that earns ₹25. On the screen each sees ₹12.50. In the downloaded file every amount is in whole rupees, so each reads 13 there (13 + 13 = 26). Should the "Kitty on bill (₹)" column of the file show paise (12.50), or are whole rupees fine?
- **Row 15**, a plan saved with no row at all.
- **What is left of rows 7 and 9:** no count is shown of qualifying bills that paid nobody; the staff plan and the scorecard can still be read by every login that may view targets.
- **Rows 3, 4, 5, 6, 12 and 13**, unchanged.
- **Whether the owner meant something else by the 14:30 question** (no reply on record).

### Third round of the twenty-seventh batch (10-Oct-2026, morning)

The owner committed the first two rounds as `86e945a` and published them on the evening of 9-Oct-2026. The next morning the owner looked at real bills and wrote the five messages below. Each came with a screenshot, and what the screenshot showed is written under the message. The messages are copied from the session record as they stand, spelling included. As this is written (10-Oct-2026), the third round is built and not published.

**Message 1. A bill on which nothing was paid, and the owner's question.**

```
yaha apne kuch nhi kiya ye kitty bill schemen ak kyoki mene apko kya bola tha  "FINALSALEPRICEWITHTAX" me jo value h usko FINALSALEPRICEWITHTAX/2 kro jo value aa rhi h wo ye krne pr us value se agar slsdisc+Drawdisc jo jodne pr jo value aa rhi h or jodi value badi ya equal h to rso ko pese denge

--------------------
Example:
FINALSALEPRICEWITHTAX: 1000000
slsdisc:400000
drawdisc:300000

1000000/2:= 500000
SLSDISC+DRAWDISC: 400000+300000: 700000

500000 se badi value h 700000 to usko 50,100,25 as per cat hum pesa denge agar 500000 se kam pr nhi dete.

--------------------------------------
ab mera main sawal ye h ki finalsalespricewithtax discount ko hta k bnata h to muje lgta h ki hame "MRPWITHTAX"/2 krke krna chiaye na ki FINALSALEPRICEWITHOUTTAX/2
aap kya bolte ho
```

(In English: you did nothing here in this Kitty bill scheme. What I had told you was: take the value in "FINALSALEPRICEWITHTAX" and halve it; if slsdisc + Drawdisc added together is bigger than or equal to that half, we pay the RSO. Example: FINALSALEPRICEWITHTAX 10,00,000, slsdisc 4,00,000, drawdisc 3,00,000. Half is 5,00,000, and the two discounts add up to 7,00,000, which is bigger, so we pay 50, 100 or 25 by category; below 5,00,000 we do not pay. Now my main question: FINALSALEPRICEWITHTAX is made after the discount is taken off, so I think we should work on "MRPWITHTAX"/2 and not on FINALSALEPRICEWITHOUTTAX/2. What do you say? The owner wrote FINALSALEPRICEWITHOUTTAX in that last line and FINALSALEPRICEWITHTAX everywhere else.)

The screenshot was a printed invoice: one piece, 22-KT finger ring gents, price 80,879.00, discount 3,150.00, value after discount 77,729.00, GST 2,332.00, net 80,061.00. Its summary read "SLS Discount 3150.00", "Total Discount Value 3150.00", "Net Invoice Value 80061.00". Payment: mode CN, Doc. No. 75522, Ref. SLS-1488, 80,061.00. By: MINAKSHEE-157.

**What the AI answered to message 1. It was wrong, and it was withdrawn after message 3.** It said that measuring against MRP would only make the rule stricter; that "a discount never reaches 50% of a bill", so the rule would pay almost nobody; and that the Kitty amount should perhaps be the scheme money paid on the bill (the CN) instead of the discount. It asked the owner whether the Kitty amount on this bill is 3,150 or 80,061.

**Message 2. The owner's second bill.** **"iske bare me kya bolge fir kyoki yaha discount diya to bill value km ho gyi"** (then what will you say about this one, because here a discount was given, so the bill value went down).

The screenshot was a printed invoice: one piece, 22-KT finger ring ladies, price 80,035.00, "Scheme Discount (Rs.)" 70,000.00, product value 10,035.00, GST 301.00, net 10,336.00. Its summary read "Loyalty Discount 70000.00", "Total Discount Value 70000.00", "Value After Discount 10035.00", "Net Invoice Value 10336.00". Payment: Cash 336.00, and CN, Doc. No. 74704, Ref. SLS-74704, 10,000.00. By: RAHUL-159.

**Message 3. The report row of that second bill.** **"ye dekho"** (look at this).

The screenshot was the HO report in Excel, one row: a column ending "…SC" 0, LOYALTYDISC 0, DRAWDISC 70000, DISCVOUCHER 0, TOTALDISCOUNT 70000, TAXAMOUNT 301, MRPWITHOUTTAX 80034.85, MRPWITHTAX 80335.85, FINALSALEPRICEWITHOUTTAX 10035, FINALSALEPRICEWITHTAX 10336.

What this row settled. It is the only production row anyone on this work has seen.

- The 70,000 is in **DRAWDISC**, which the rule already counts. The printed invoice calls it "Loyalty Discount"; that is only the print's label.
- MRPWITHTAX = MRPWITHOUTTAX + TAXAMOUNT (80,034.85 + 301): the tax actually charged, not 3% of the MRP.
- The final sale price is the MRP less the discount (80,034.85 − 70,000 ≈ 10,035).

**What the AI answered to message 3.** The owner is right and the first answer was wrong; the idea of counting the payment on the bill was withdrawn. On the two bills both ways of measuring give the same result: the first bill does not qualify and the second does. But measured against the final sale price the second bill reads 677%, and a discount of one third of the price already passes 50%. Measured against MRP it reads 87%, and the discount must really be half. The AI said it would use MRPWITHTAX, as the owner said. **The owner was told what measuring against MRP does:**

1. A bill whose discount is between one third and one half of the price no longer qualifies.
2. The owner's own example in message 1 no longer qualifies either: a final price of 10,00,000 with discounts of 7,00,000 means an MRP of 17,00,000, and the discount is 41% of it.
3. A bill whose whole price went into the discount (final sale price 0) is dropped today and will count.
4. MRPWITHTAX includes the tax actually charged. On the second bill half of it is 40,168, against 40,017 without the tax: a small difference.

**Message 4. The go-ahead.** **"kar do"** (do it), sent with a picture of the report's column header MRPWITHTAX.

**Message 5. A few minutes later, when the work had just started.** **"muje aap option dedo UI me he Finalsales pricewithtxa se krna h ya MRPWITHTAX se"** (give me the option in the UI itself: whether to do it on FINALSALEPRICEWITHTAX or on MRPWITHTAX). The work that had started on "MRP for every month, fixed in the code" was stopped within minutes, before any file was changed, and started again on the option.

| Topic | Decision |
|---|---|
| D22. What the 50% of Kitty on bill is measured against | **An option on the screen** (messages 4 and 5): the bill's **MRP with tax** (the report's column MRPWITHTAX) or its **final sale price with tax** (FINALSALEPRICEWITHTAX). It is saved for each month with the rest of the Kitty on bill rule. Like the rest of the rule it is for the Super admin only: that follows from D9, where the owner chose the whole Kitty on bill section, and was not asked again. Everything else about the rule stays: the Kitty amount (SLS discount + Draw discount), the 50% on the screen, the three amounts, the mixed-bill table, the Others setting, the equal sharing between the bill's RSOs, and the scorecard. On Set RSO Incentive it is the field **"Bill value from"** in the Kitty on bill section, card "Rule and amounts", directly after "Min Kitty share %", with the choices "MRP with tax" and "Final price with tax". D3's "Bill value = final sale price with tax" is now one of the two choices. **Fourth round (10-Oct-2026, midday):** this choice belongs to the old method. The form no longer offers "Min Kitty share %" or "Bill value from". A rule saved with them keeps them, shown as text, until a Super admin saves the rule again; that save moves it to the new method (D23, B21). |

**Decided by the builder in the third round, without asking.** None of them is an owner decision, and no answer to them is on record. **Fourth round (10-Oct-2026, midday):** B13 to B20 describe the old method, the discount share, and still hold for a rule that is saved on it. Two of them changed for what happens next. The form no longer offers "Bill value from", so the only save a Super admin can now make moves the rule to the new method (B21, in place of B13's "until a Super admin chooses MRP with tax"). And the pre-fill of a month with no rule is the new method (B22, in place of B14).

| Topic | What was built |
|---|---|
| B13. A rule that is already saved | It keeps being paid on the final sale price until a Super admin chooses "MRP with tax" on the screen and saves. A rule saved before this version says nothing about the bill value, and such a rule is read as "final sale price with tax", which is how every one of them has been paid. Nothing is converted at the publish; the choice is written into the rule the next time the rule is saved. On the screen such a rule shows "Final price with tax". Why: a new version must not move a saved month by itself. |
| B14. A month that has no rule at all | For a Super admin the screen pre-fills "MRP with tax", the owner's "MRPWITHTAX kar do", with the other October values and the rule Off. It is a pre-fill only: nothing is saved until the Super admin saves, an untouched pre-fill is still saved as "no rule", and the payout never reads it. |
| B15. What a line counts for on "MRP with tax" | The greater of two amounts of the line, its MRP with tax and its final sale price with tax, each taken without its sign. It counts in the direction the line counts on the final sale price: against the bill when the line is a return or its price is negative, for the bill otherwise. So a line with no MRP (blank or 0) counts exactly what it counts on the final sale price, and a returned piece takes its value back out as before. Why: MRP with tax is the price before discounts, so on a real line it is never below the final sale price. A line whose MRP is missing, 0 or below its final sale price is a gap in the data. Read as it stands, it would shrink the bill and let the bill qualify too easily, so such a line counts at its final sale price. On every normal line this changes nothing. |
| B16. The bill's categories and sellers follow the choice | On "MRP with tax" the main categories on a bill (a category whose lines add up to more than 0) and its sellers (an emp code whose lines add up to more than 0) are read on the MRP values too. Why: so that a piece whose whole price went into the discount (final sale price 0) still has its category and its RSO. On the final sale price that bill has a value of 0, no category and no seller, and it is dropped. |
| B17. What the payout carries | An RSO's Kitty on bill figures carry `base: "mrp_with_tax"` only in a month whose rule is on MRP. Each listed bill's value is then its value on MRP, and its % is the Kitty share of that. In a month on the final sale price, and in every month paid before this version, the figures are exactly as they were, with nothing added. Why: old months and finalized records must not change, and the Incentive (₹) page words its lines from this ("... or more of the MRP", "MRP ₹80,336 · Kitty ₹70,000 (87.13%)"). |
| B18. A page that was opened before this version | It does not know the option and sends the rule without it. Its save is refused with "Load the saved configuration before saving." (422 `CONFIG_NOT_LOADED`), for every role and with nothing written, when the rule the month is running on (its own, or last month's while the month follows last month's plan) is on MRP. Otherwise that save would put the month back on the final sale price with nobody having chosen it. When that rule is on the final sale price, the same save is accepted. |
| B19. A rule sent without the choice | It is read as "final sale price with tax" and stored with that written out (`base: "final_price_with_tax"`), so a rule is complete from its next save on. A choice that is sent must be one of the two; anything else is refused before anything is written (400, field `base`: "Kitty on bill: Bill value from must be final_price_with_tax or mrp_with_tax."). An Admin's save still keeps the stored rule exactly as it is (D9): the choice is neither added to it nor changed, and an Admin who sends a different choice gets "Only a Super admin can change the Kitty on bill rule." (403). |
| B20. The names of the two choices | "MRP with tax" and "Final price with tax". The screen was first built with the report's column names in the choices: "MRP with tax (MRPWITHTAX)" and "Final sale price with tax (FINALSALEPRICEWITHTAX)". The longer one is about 291 px wide, and by the builder's measurement the closed field on a phone would cut it with "…" (no browser had been started). So the lead shortened both and gave the field one short help line: "MRP: before discounts. Final: after." The two column names are named once, in the help "How Kitty on bill works". The field is one ordinary cell of its card, like the card's other fields. |

**Seen the same morning on the live screen. It is an observation, not a decision.** The owner sent the live "Kitty on bill" section and asked **"yaha kya kru?"** (what do I do here?). It showed the rule Off with its values saved (50%, ₹25 / ₹50 / ₹100, Others not counted), and three rows of "Which rate a bill gets" that differ from the table the owner dictated on 9-Oct-2026 (answer 7, D5):

| Items on the bill | Paid as, on the live screen (10-Oct-2026) | Paid as, dictated on 9-Oct-2026 |
|---|---|---|
| Diamond + Antique | Antique · ₹50 | Diamond |
| Gold Plain + Antique | Gold Plain · ₹25 | Antique |
| Gold Plain + Diamond + Antique | Gold Plain · ₹25 | Antique |

The owner was shown the three rows and told that what is saved on the screen is what is paid. It is a screen setting and the owner's to choose. No reply about it is on record, and by the owner's answer of 9-Oct-2026 (V6) a value set on a screen is not asked about.

**A question the owner asked the same morning. It is not a decision.** The owner sent the RSO targets Excel template (columns Emp Code, RSO Name, Branch Code, Salary, Sale x, Diamond x, Antique/PJWS x, Kitty x, Collection (Rs), Kitty Periods; Kitty x 6 and Kitty Periods 3 filled, the rest blank) and asked: **"ab code me kuch change mt krna bs ye btao ki ye rso ka target tamplate h yaha oct ka target kese dalu diamond or antique ka"** (do not change anything in the code now, just tell me: this is the RSO target template, how do I enter October's Diamond and Antique target here?). The answer given: under "Showroom share %" nothing is entered there for Diamond or Antique; those two columns stay blank, and the ladder goes on Set RSO Incentive.

**Still open after the third round.**

- **The builder's decisions B13 to B20.** No owner answer to them is on record.
- **Real data.** The one report row and the two printed invoices above are all that was seen. How a return line carries its MRP and its discounts in the real data is not known, and neither is whether MRPWITHTAX is filled on every real sale line. A line without it counts at its final sale price (B15).
- **A piece sold and returned on the same bill, on "MRP with tax" (found by this round's review; left as built by the lead, not asked).** Each line is valued on its own columns. If a return line does not carry the piece's MRP, the return takes back only its final sale price, so the bill keeps the piece's discount as value. With no discount on the return line such a bill can still be paid its flat amount for a piece that came back; with the discount repeated on it, a bill that should qualify on its other pieces can fall below 50%. On "Final price with tax" neither happens. No real return line has been seen, and a sales return may be a separate document in the POS and never share a bill number with the sale. One real return line should be looked at before a month that has such bills is relied on; that needs the owner's yes for a read of the data.
- **The three rows of "Which rate a bill gets"** on the live screen are the owner's to set.
- **Everything listed as still open after the second round** stays open.

### Fourth round of the twenty-seventh batch (10-Oct-2026, midday)

The owner committed the third round as `5c6769d` on 10-Oct-2026 (11:09 IST by the commit's own date) and pushed it. About an hour later the owner wrote the two messages below, with two screenshots. The messages are copied from the session record as they stand, spelling included. As this is written (10-Oct-2026, afternoon), the fourth round is built and not published.

**Message 1. The issue, and the new rule.**

```
EK ISSUE MILA H HAME. SLS KO LEKE
HAME CHNAGE KRNA HOGA. AB M APKO SAMJHATA HU HAME KYA KRNA H.
Step 1: Payment Wise Collection Report me apko Showroom code milga, date milegi, Invoice_No, and Invoice_Amt milega ab us invoice me amount kese kese aaya h wo bhi milega aap, chash, sls and all image 2 me dekh lena.
yaha se hame pta chale jayega ki sls ke agins me kitna upsell hua h invoice amount. agar 50000 sls value h or invoice amount 100000 ya usse jayda h to hum usko 25,50,100 wala incenitve denge. sls value * 2 krke jo value aayegi wo value invoice amount >= sls*2 krke aani value honic chaiye. ab hum ye pesa denge kis catagory me ye hame tag wise sales report se pta chalega. payment wise collection me hame invoice number coman milega jo tagwise sales report me hoga usse hum dekh lenege ki Gold Plain h ya diamond h ya antique hain. baki sab condetion same rakhegi jese examole agar ek bill pr 2 rso h to 2no me bat jayega incentive.
```

(In English: we have found an issue, about SLS, and we will have to change it. Now I explain what we have to do. Step 1: in the Payment Wise Collection Report you get the showroom code, the date, Invoice_No and Invoice_Amt, and also how the amount of that invoice came in: cash, SLS and the rest; see image 2. From this we will know how much upsell there was on the invoice amount against the SLS. If the SLS value is 50,000 and the invoice amount is 1,00,000 or more, we give it the 25 / 50 / 100 incentive: the invoice amount must be the SLS value times 2, or more. In which category we pay it, we will know from the tag-wise sales report. The invoice number is common to the Payment Wise Collection and the tag-wise sales report, and from it we will see whether the bill is Gold Plain, Diamond or Antique. All the other conditions stay the same; for example, if one bill has 2 RSOs, the incentive is divided between the two.)

Screenshot 1 was the app's own Reports page: the report "Payment-Wise Collection" for 01-Oct-2026 to 09-Oct-2026, "1,888 returned records · 25 columns".

Screenshot 2 was that report in Excel, filtered to showroom CHK, 02-Oct-26, rows with an SLS amount. Its columns: RowNumber, Branch, Cut_Name, CUSTOMERID, Rso_name, Invoice_Date, Invoice_No, Invoice_Amt, APP, Cash, CC, Cheque, CN, Credit, NEFT, UPI, ADV, BOK, COA, GEP, GRN, IBT, SEP, SLS, Doc_Id. It showed the ten rows below. Every other payment column of a row was 0 unless it is named. The last column is not in the screenshot: it is the test worked out for each row, with twice the SLS in brackets, as it was shown back to the owner.

| Invoice_No | Rso_name | Invoice_Amt | SLS | Other payments on the row | Invoice_Amt ≥ SLS × 2 ? |
|---|---|---|---|---|---|
| 6851 | RENU VERMA-177 | 84930 | 40000 | Cash 19, CC 44623, GRN 288 | yes (80000) |
| 6874 | KABITA ROY-194 | 54321 | 54321 | none | no (108642) |
| 6875 | KABITA ROY-194 | 47554 | 47554 | none | no (95108) |
| 6877 | MONIKA MEHTA-164 | 385451 | 32000 | CC 1238, COA 352213 | yes (64000) |
| 6881 | RENU VERMA-177 | 62254 | 62254 | none | no (124508) |
| 6887 | RENU VERMA-177 | 299681 | 54000 | Cash 92000, CC 80147, GEP 73534 | yes (108000) |
| 6892 | ASHOK KUMAR-175 | 115179 | 48000 | Cash 48000, CC 19179 | yes (96000) |
| 6894 | RENU VERMA-177 | 119284 | 16000 | Cash 97162, CC 6122 | yes (32000) |
| 6895 | RAHUL-159 | 120522 | 120000 | CC 522 | no (240000) |
| 6911 | POONAM-158 | 82489 | 40000 | CC 42489 | yes (80000) |

What the ten rows show, and no more than this:

- On every row Invoice_Amt is the sum of the row's payment columns.
- The CN column is 0 on all ten: in this report the scheme money is in the SLS column. (The two printed invoices of the third round print the same kind of payment as mode "CN" with a reference that starts "SLS-".)
- Each of the ten invoice numbers stands once. The picture was filtered to rows with an SLS amount, so a second payment row of one of these invoices with no SLS on it, if there is one, would not be in it.
- They are a picture of the report. The rows the app itself has stored from this report were not read.

**Message 2. A few minutes later.**

```
SLS value ka 50% ya usse jyada ka upsell hona chaiye bs 50000 ka sls h to 100000 ya usse jyada ka bill amount hona chaiye
```

(In English: there should be an upsell of 50% of the SLS value or more, that is all; if the SLS is 50,000, the bill amount should be 1,00,000 or more.)

How message 2 was read. Taken alone, "an upsell of 50% of the SLS value" could also mean a bill of 75,000 on an SLS of 50,000. The example in the same sentence says 1,00,000 or more, and so does message 1 ("invoice amount >= sls*2"). So it was read as the same test as message 1: the invoice amount is twice the SLS amount or more, that is, the SLS amount is 50% of the bill or less. The ten rows were shown back to the owner on that test.

**What was said back to the owner, before the build.**

- It is the opposite direction to the rule built on 9-Oct-2026 from the owner's example of that day. That rule took the Kitty DISCOUNT (SLS discount + Draw discount of the sale lines) at 50% of the bill or MORE. The new one takes the SLS PAYMENT at 50% of the bill or LESS.
- The owner's draw bill of this morning (Draw discount 70,000, bill 10,336, SLS payment 10,000) no longer qualifies: 10,336 is less than 20,000.
- On the screen "Min Kitty share %" and "Bill value from" give way to one field, "Min bill ÷ SLS", pre-filled with 2.
- After the publish the Super admin must open Edit and Save once, so that October's saved rule moves to the new method.
- The ten rows above were shown back with the yes / no column, and the owner was asked to say at once if any line is wrong. No reply about them is on record as this is written.

**The rule of 9-Oct-2026 beside the rule of 10-Oct-2026.** The two look at different amounts and go opposite ways.

| | The rule of 9-Oct-2026 (D3, D4; third round D22) | The rule of 10-Oct-2026, midday (D23) |
|---|---|---|
| The amount it looks at | The Kitty DISCOUNT on the bill: SLS discount + Draw discount, from the sale lines (the tag-wise sales report) | The SLS PAYMENT on the bill: the SLS column of the Payment-Wise Collection report |
| Measured against | The bill value from the sale lines: its final sale price with tax, or its MRP with tax (D22) | The bill's invoice amount: Invoice_Amt of the same report |
| A bill qualifies when | the discount is 50% of the bill value or MORE | the invoice amount is 2 times the SLS paid or MORE, that is, the SLS paid is 50% of the bill or LESS |
| The owner's own example | Answer 7: a bill of ₹1,00,000, half is ₹50,000. SLS discount + Draw discount of ₹6,000: no incentive. Of ₹61,000: incentive. | Messages 1 and 2: an SLS of 50,000 needs a bill amount of 1,00,000 or more. |
| The owner's draw bill of the third round | qualified: Draw discount 70,000 against a final sale price of 10,336, or against an MRP of 80,335.85 | does not qualify: bill 10,336 with 10,000 paid by SLS (as printed on the invoice); twice the SLS is 20,000 |

In plain words: on the rule of 9-Oct-2026 a bill qualified when the scheme discount was large beside the bill. On the rule of 10-Oct-2026 a bill qualifies when the customer's bill is at least double the SLS money paid on it, so the part of the bill that was not paid by SLS is at least as large as the SLS amount.

| Topic | Decision |
|---|---|
| D23. Which bill earns the Kitty on bill amount | **Redefined (messages 1 and 2): a sale bill earns its flat amount when its invoice amount is at least twice the SLS amount paid on it.** Both amounts are read from the Payment-Wise Collection data, its columns Invoice_Amt and SLS, for the showroom and the invoice number. The owner's example: an SLS of 50,000 needs a bill amount of 1,00,000 or more. Which amount the bill earns is decided as before, from the tag-wise sale lines of the same invoice number: Gold Plain ₹25, Antique ₹50, Diamond ₹100, and the saved table for a bill with more than one main category (D5, D6). Everything else stays, in the owner's words "baki sab condetion same rakhegi": one amount for a bill, shared equally between the RSOs who sold on it (D12, D13). As built, the scorecard (D8) and "Super admin only" (D9) stay as well. For a rule saved on the new method this replaces D3, D4 and D22. A rule saved before it stays as it was until it is saved again (B21). **Fifth round (10-Oct-2026, afternoon):** the owner restated this rule as a formula. It is now entered, stored, tested and shown as an upsell %, (Invoice_Amt − SLS) ÷ Invoice_Amt at the month's "Min upsell %" or more (D24); at 50% that pays the same bills as "at least twice". And "the showroom and the invoice number" is now one showroom CODE + bill number on both sides (D25). A rule saved by the fourth-round version keeps its multiple and its words until a Super admin saves it again (B30). |

**Decided by the builder in the fourth round, without asking.** None of them is an owner decision, and no answer to them is on record. The owner does not want to be asked about what a screen can set (V6).

| Topic | What was built |
|---|---|
| B21. A rule that is already saved | It stays on the method it was saved on, the discount share with its "Min Kitty share %" and "Bill value from", until a Super admin saves the rule again. Nothing is converted at the publish. The screen offers only the new method. When a Super admin presses Edit on such a month, the form opens on the new method: the rule's switch, its three amounts, its rate table and its Others setting are kept, and "Min bill ÷ SLS" is 2. From that moment the page says "Unsaved changes", although nothing was typed, because saving does change the rule. Save stores the new method; Cancel leaves the stored rule as it was. So any save by a Super admin moves such a month to the new method, also a save made only to change a slab. An Admin's save never moves it (D9). Until it is saved again the section shows the stored rule as it always did, under the note "This month's rule is still on the old method (Kitty discount as a share of the bill). A Super admin moves it to the new method by opening Edit and saving." Why: a new version must not move a saved month by itself (the reason of B13). For October 2026 it means that after the publish October stays on the discount share, as saved, until a Super admin presses Edit and saves. **Fifth round (10-Oct-2026, afternoon):** this still holds for a rule on the discount share, with one change: the form now stores an upsell %, so Edit turns the draft into a rule with "Min upsell %" 50, not "Min bill ÷ SLS" 2, and the note a Super admin reads while editing is reworded (B30, B37). The note quoted in this row, for whoever reads the section as text, is unchanged. |
| B22. The "2" is a value on the screen | The owner said "sls*2". It was built as a field of the month's rule, "Min bill ÷ SLS", with the help line "Invoice amount ÷ SLS paid". It is pre-filled with 2, takes a number above 0, is saved with the rule and is the Super admin's alone like the rest of the section (D9). A field was not asked for. For a month that has no rule at all, a Super admin's screen now pre-fills the new method: the rule Off, "Min bill ÷ SLS" 2, ₹25 / ₹50 / ₹100, the table dictated on 9-Oct-2026 and Others not counted. This replaces the "MRP with tax" pre-fill of B14. It is a pre-fill only: an untouched pre-fill is still saved as "no rule", and the payout never reads it. **Fifth round (10-Oct-2026, afternoon):** the field of the form is now "Min upsell %", pre-filled with 50, and the pre-fill of a month with no rule is the upsell % (B31). "Min bill ÷ SLS" is no longer in the form. A rule that was saved with it keeps it, shown as text, until a Super admin saves the rule again (B30). |
| B23. The bill's two amounts | A bill is one showroom and one invoice number in the month. Its invoice amount is the sum of Invoice_Amt over its payment rows, and its SLS amount is the sum of SLS over them; a blank SLS counts as 0. A return row counts as the data gives it. A bill with any payment row whose Invoice_Amt is missing is left out whole: a missing figure is never read as 0. A bill with no SLS paid on it never qualifies, whatever its amount. The test is made on the exact figures, so a bill at exactly twice qualifies (1,00,000 on an SLS of 50,000) and a bill one paisa short does not (99,999.99). Two rows on one invoice, 1,00,000 with SLS 40,000 and a second row of −30,000 with no SLS, make 70,000 on 40,000: 1.75 times, no. With a second row of −10,000 they make 90,000: 2.25 times, yes. Not asked. Among the ten rows no invoice number stands twice. |
| B24. The rate and the RSOs | They come from the bill's sale lines, read as before and always on the final sale price with tax. A main category is on the bill when its lines there add up to more than 0. A seller is an emp code whose lines there add up to more than 0, a return line counting negative (B4). The mixed-bill table, the Others setting, the equal sharing and the paise are as in D5, D6, D12, D13 and B8. "MRP with tax", the SLS discount and the Draw discount play no part on the new method. A bill that passes the test on its payment rows but has no sale line in the month, or no seller with an emp code on its lines, has no category and no RSO: it pays nobody and stands in no list. No count of such bills is shown. A bill whose sale lines add up to nothing, or to less, because every piece on it came back in the month, pays nobody either, whichever name the return line carries. The old method has always left such a bill out (B2: "A bill returned in full earns nothing"); the same condition was added here on the review of the round and was not asked on its own. A bill only part of which came back is still judged on its invoice amount as its payment rows give it (B23): its sale lines do not reduce that amount. The Rso_name column of the payment report is not read: who sold on a bill is taken from its sale lines. |
| B25. How the two reports meet | On the showroom and the invoice number, the invoice number with any spaces around it removed on both sides. A payment row belongs to the month by its Invoice_Date, a sale line by its sale date. The same invoice number in another showroom, or in the next month, is a separate bill. Where a row did not resolve to one of the app's showrooms, its showroom code is used instead (trimmed, in capitals), the same way on both sides; such a payment row meets only sale lines that did not resolve either. A bill whose payment row resolved to a showroom while its sale lines did not, or the other way round, does not meet, and is then a bill without sale lines (B24). That mixed case is the builder's reading, and no test pins it. **Fifth round (10-Oct-2026, afternoon): the showroom part of this row is REPLACED by the owner's instruction (D25, B34).** The showroom of a row is now always a showroom CODE, on both sides, so a payment row that did not resolve to a showroom does meet the sale lines of the same showroom and bill number that did, and the other way round. What this row says about the invoice number, the dates, another showroom and the next month stands. |
| B26. What the payout carries and shows | In a month on the new method an RSO's Kitty on bill figures name the method and the month's "Min bill ÷ SLS". Each listed bill carries its invoice amount, the SLS amount paid on it and how many times the first is of the second, cut to 2 decimals and never rounded up: bill 6892, 1,15,179 on 48,000, reads 2.39. Such a bill has no Kitty amount and no share %. On Incentive (₹) the line reads, for example, "3 bills at 2 times the SLS amount or more · Gold Plain 3 bills ₹75", and a row of the Bill-wise list "bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain". A bill at exactly once reads "(1 time)"; that can only show in a month whose "Min bill ÷ SLS" is 1 or less. A month on the old method, and every month paid before, keeps its figures and its words exactly. **Fifth round (10-Oct-2026, afternoon):** this row now describes a month whose rule is still saved as a multiple. A month saved as an upsell % carries and shows the upsell % instead (B35). |
| B27. A page that was opened before this version | Set RSO Incentive: such a page does not know the new method and sends the rule without it. Its save is refused with "Load the saved configuration before saving." (422 `CONFIG_NOT_LOADED`), for every role and with nothing written, when the rule the month is running on (its own, or last month's while the month follows last month's plan) is on the new method. Otherwise that save would put the month back on the discount share with nobody having chosen it. It is the guard of B18, now for the method too. Incentive (₹): a page left open from before the publish words a month on the new method with the old words ("... with Kitty at the set share or more of the bill", and "Kitty not reported" on each bill) until it is reloaded. The rupees on it are right. **Fifth round (10-Oct-2026, afternoon):** the same guard now also stops a page that does not know "Min upsell %" from putting a month back on a multiple (B36). |
| B28. When the data cannot be read | The payment rows and the sale lines are read together, as one required source named "Kitty on bill (payment-wise collection and sale lines)". If that read fails, a missing payments table included, the RSO payout is refused (409) and names the source; nothing is shown as ₹0 (batch 19). It is read only in a month whose rule is On and on the new method. A month on the old method reads the sale lines as before and nothing from the payment rows. The payout uses the payment rows the app has stored and does not check how recent they are: a bill whose payment row is not stored yet is simply not there, and nothing on the page says so. |
| B29. The words on Set RSO Incentive | The form of the card "Rule and amounts" has six fields: Rule, "Min bill ÷ SLS", Gold Plain bill ₹, Antique bill ₹, Diamond bill ₹ and Others items. "Min Kitty share %" and "Bill value from" are no longer in the form; a rule saved with them still shows them as text. A rule on the new method reads "A bill earns a flat amount when its invoice amount is 2 times the SLS amount paid on it, or more.", and the tile on top reads "Bill ≥ 2 × SLS" under On. While a Super admin edits a month whose saved rule is on the old method, the note reads "Saving moves this month's rule to the new method: the bill must be at least "Min bill ÷ SLS" times the SLS amount paid on it." The help "How Kitty on bill works" is rewritten for the new method, with the owner's invoices 6851 and 6874 as its example. It says that the RSOs who sold on a bill come from its sale lines, "not from the report's Rso_name column". For a month whose saved rule is still on the old method the help explains the new method all the same, and says so in its first line while the section is shown as text: "This explains the new method. This month's rule is still on the old one (see the note above)." **Fifth round (10-Oct-2026, afternoon):** the second field of the form is now "Min upsell %", and the sentence, the tile, the editing note and the help are reworded for the upsell % (B37). The words quoted in this row for a rule by multiple are still what a month saved as a multiple shows, as text. |

**Still open after the fourth round.**

- **The builder's decisions B21 to B29.** No owner answer to them is on record.
- **The ten rows.** No reply to the yes / no column is on record as this is written.
- **Real data.** The ten report rows are all that was seen, as a picture. The app's own stored payment rows and its sale lines were not read. So these are not known:
  - whether the invoice number is written the same way in the stored payment rows and in the sale lines, in every showroom;
  - whether both resolve to the same showroom;
  - whether the payment rows of every showroom and every day of the month are stored;
  - whether one invoice number can belong to two kinds of document in one showroom in one month (their payment rows would be added up as one bill);
  - how a return shows in the payment rows. If the payment rows of a bill do not change when a piece comes back, a bill returned in part is still judged on its full invoice amount (B24);
  - the category and the RSOs of the ten bills. The Rso_name of the payment report is not what the rule reads (B24).
- **A bill with SLS whose sale lines are not found** pays nobody and is shown nowhere, and nothing counts such bills (B24).
- **A bill returned in part** is still judged on its invoice amount as its payment rows give it; its sale lines do not reduce that amount (B24). Whether the owner wants such a bill judged otherwise was not asked.
- **The payout does not check how recent the stored payment rows are** (B28).
- **Months saved on the old method.** The code for the discount share stays for them. What the third round left open about it (a returned piece on "MRP with tax", for example) now matters only for a month that is left on the old method.
- **The three rows of "Which rate a bill gets"** on the live screen are still the owner's to set.
- **Everything listed as still open after the second and third rounds** stays open.

### Fifth round of the twenty-seventh batch (10-Oct-2026, afternoon)

The owner committed the fourth round as `faca49e` on 10-Oct-2026 (14:48 IST by the commit's own date) and pushed it at about 15:00 IST. The owner then asked why one bill was not in the list, and in the same conversation restated the rule and added one instruction. The messages are copied from the session record as they stand, spelling included. As this is written (10-Oct-2026, late afternoon), the fifth round is built and not published.

**Message 1. The question that started it (about 15:00 IST).**

```
showroom code chk me bill number 6802" ye h isme kyo nhi gya btaoge
```

(In English: in showroom code CHK there is bill number 6802; why did it not go in, will you tell me?)

**Why bill 6802 is not listed is NOT known.** The lead could not look at the live data: a read-only look that the owner allowed was refused by the tool's own safety setting, so nothing was read and nothing was changed. The owner has not sent the bill's report rows. **Nothing in this round is a known fix for that bill**, and nothing here says that the bill will be listed after the publish. The owner was told so, and was told three things that keep a bill out of a list while the formula is right: the month's rule is not saved on the upsell rule, or is Off; the RSO who sold the bill is not on October's RSO list (the RSO is read from the tag-wise sale lines, not from the payment report); or the bill was looked for in the wrong place (a bill stands only inside its own RSO's line). The owner was asked for two screenshots if the bill is still missing: its row in the Payment-Wise Collection report and its line in the Tag Wise Sales Details report.

**Messages 2 to 4. The rule, restated (about 15:10 to 15:20 IST).**

Message 2, sent while the lead was working:

```
sls amount/invoice amount jo value aayegi wo agar 50% se jayda h 50% h usko milega ye final h koi faltu ki calculation nhi
```

(In English: SLS amount / invoice amount, whatever value comes out, if it is more than 50%, or is 50%, that one gets it; this is final; no pointless calculation.)

Message 3, interrupting:

```
muje upsell pr dena h ab yaha "(Invoice_Amt-SLS)/Invoice_Amt: if Value Get >=50% usko dena h 25,50,100 wala samjhe ab ye final h
```

(In English: I want to give it on the upsell. Now here: (Invoice_Amt-SLS)/Invoice_Amt; if the value got is >= 50%, that one is to be given the 25 / 50 / 100. Understood? Now this is final.)

How message 2 was read. Its direction is the reverse of an upsell: SLS ÷ invoice at 50% or more would pay the bills that were paid mostly by SLS. Message 3 came as an interruption a few minutes later, gives the upsell formula and says "ab ye final h", and message 4 repeats it. So message 2 was taken as a slip and message 3 as the rule. The owner was told that the first message was the reverse and that the second was taken as final.

What the lead answered to message 3: this is the same rule as the one that is live, because an upsell of 50% or more IS a bill of at least twice its SLS; the owner's ten rows in the owner's formula (below; the same six qualify); the live screen writes it as "Min bill ÷ SLS = 2"; a bill with no SLS at all is not counted; and an offer to write the screen in the owner's words. The owner replied, quoting the lead's line:

Message 4:

```
(Invoice_Amt − SLS) ÷ Invoice_Amt ≥ 50% → ₹25 / ₹50 / ₹100.

aap ye lgao or haa bill number or showroom code ko mila k ek unique id bnana fir calculation krna kyoki chk me bhi bill number 6085 hoga to dlk me bhi
```

(In English: [the lead's line, quoted]. Put this in. And yes: join the bill number and the showroom code into one unique id and then do the calculation, because bill number 6085 will be in CHK and in DLK too.)

**The owner's ten rows in the owner's formula.** They are the ten rows of the fourth round (showroom CHK, 02-Oct-2026, from the Payment-Wise Collection report). The last three columns are worked out here; the first three are as the report showed them.

| Invoice_No | Invoice_Amt | SLS | Upsell (Invoice − SLS) | Upsell % | ≥ 50% ? |
|---|---|---|---|---|---|
| 6851 | 84930 | 40000 | 44930 | 52.90 | yes |
| 6874 | 54321 | 54321 | 0 | 0 | no |
| 6875 | 47554 | 47554 | 0 | 0 | no |
| 6877 | 385451 | 32000 | 353451 | 91.69 | yes |
| 6881 | 62254 | 62254 | 0 | 0 | no |
| 6887 | 299681 | 54000 | 245681 | 81.98 | yes |
| 6892 | 115179 | 48000 | 67179 | 58.32 | yes |
| 6894 | 119284 | 16000 | 103284 | 86.58 | yes |
| 6895 | 120522 | 120000 | 522 | 0.43 | no |
| 6911 | 82489 | 40000 | 42489 | 51.50 | yes |

Percentages are cut to two decimals, never rounded up: 91.6980… reads 91.69. The six that qualify are the six that qualify at "Invoice_Amt ≥ SLS × 2" in the fourth round's table.

| Topic | Decision |
|---|---|
| D24. The rule is written in the owner's formula | **The rule is entered, stored, tested and shown as an upsell %** (messages 3 and 4). Upsell % = (Invoice_Amt − SLS) ÷ Invoice_Amt, both amounts from the Payment-Wise Collection data, for each bill. A bill earns its flat amount when its upsell % is the month's "Min upsell %" or more; the owner's value is 50. **At 50% it is the same test as D23 at 2 times:** (Invoice − SLS) ÷ Invoice ≥ 50% holds exactly when Invoice ≥ 2 × SLS. The same six of the ten rows qualify, so nobody's pay moves because of this decision. Everything else of D23 stays: the flat amounts ₹25 / ₹50 / ₹100 by the saved table (D5, D6), the rate from the bill's tag-wise sale lines, the equal sharing between the bill's RSOs (D12, D13), the scorecard (D8) and "Super admin only" (D9). A rule saved before this version stays as it was saved until a Super admin saves it again (B30). |
| D25. A bill is one showroom code + bill number | **The showroom code and the bill number together are the bill's unique id** (message 4: "bill number or showroom code ko mila k ek unique id bnana fir calculation krna kyoki chk me bhi bill number 6085 hoga to dlk me bhi"). It is the id of the bill on its payment rows and on its sale lines, and the two sides meet on it. Bill 6085 of CHK and bill 6085 of DLK are two bills, each judged on its own amounts and paid to its own sellers. Bills were already kept apart by showroom in the fourth round (B25): by the showroom the row had resolved to, or by its code where it had not. What changes is that the showroom is now always its CODE, on both sides, so a row that has not resolved to a showroom still meets the rows of the same showroom and bill number that have (B34). |

**What does not change.** Who is paid: the RSOs who sold on the bill, taken on the month's whole RSO list, with the equal sharing and its paise (D12, D13, B8). The three amounts and the table "Which rate a bill gets" (D5, D6). The Bill-wise list and its limit of 100 bills. That a failed read of the data refuses the payout and never shows ₹0 (B28). "Super admin only" (D9). That a month's plan must be saved before Finalize (D11). The scorecard (D8). And the discount-share rule of a month that is still saved on it, which is read exactly as it was. No new table, no new column, nothing to migrate.

**What this is and is not, as said to the owner.**

- It is the rule that is live, in the owner's own words and units. The owner did not recognise the rule in "Min bill ÷ SLS = 2" and "2.12 times" on the screens.
- A bill with no SLS amount at all is not counted, as before: by the formula alone it would read 100%. The owner was told this as a fact on 10-Oct-2026 and did not object (B33).
- After the publish a Super admin must open Kitty on bill for the month, press Edit and Save once, and switch the rule On if it is Off: a saved rule stays exactly as it was saved, because a new version never moves a saved month.
- Why bill 6802 of CHK was not listed is not known, and this round is not a known fix for it (message 1).

**Decided by the builder in the fifth round, without asking.** None of them is an owner decision, and no answer to them is on record. The owner does not want to be asked about what a screen can set (V6).

| Topic | What was built |
|---|---|
| B30. A rule that is already saved | A stored rule is now one of three kinds, and each stays what it was saved as until a Super admin saves the rule again. Nothing is converted at the publish. (1) A rule saved before the fourth round: the discount share, with its "Min Kitty share %" and "Bill value from". (2) A rule saved by the fourth-round version: by upsell as a multiple, with its "Min bill ÷ SLS". It keeps its own test (invoice amount at least that many times the SLS amount), its figures and its words on every screen. (3) A rule saved by this version: by upsell %, with its "Min upsell %". The screen offers only the third kind. When a Super admin presses Edit, the form opens on the upsell %: the rule's switch, its three amounts, its rate table and its Others setting are always kept. "Min upsell %" is then **50 for a rule on the discount share**, **50 for a rule saved as a multiple of exactly 2**, and **blank for a rule saved at any other multiple**, which the Super admin must then type; the saved % for a rule already saved as one. A multiple is never turned into a % by arithmetic: that would put a figure nobody chose into a pay rule. Where the saved rule is of the first or second kind the page says "Unsaved changes" from that moment, although nothing was typed, because saving does change what is stored. Save stores the upsell %; Cancel leaves the stored rule as it was. So any save by a Super admin moves such a month, also one made only to change a slab. An Admin's save never moves it (D9). Why: a new version must not move a saved month by itself (the reason of B13 and B21). |
| B31. The "50" is a value on the screen | The owner said "≥ 50%". It was built as a field of the month's rule, **"Min upsell %"**, with the owner's formula as its help line: "(Invoice_Amt − SLS) ÷ Invoice_Amt". It is pre-filled with 50, is saved with the rule and is the Super admin's alone like the rest of the section (D9). It must be a number above 0 and below 100. At 0 a bill with no upsell at all would be paid; an upsell of 100% cannot happen on a bill that has an SLS amount. A blank value, 0 or less, and 100 or more are refused on the field before anything is sent ("Enter a number.", "Enter more than 0.", "Enter less than 100."), and by the server before anything is written ("Kitty on bill: minimum upsell % must be a number.", "... must be more than 0.", "... must be less than 100."). For a month that has no rule at all, a Super admin's screen pre-fills the upsell %: the rule Off, "Min upsell %" 50, ₹25 / ₹50 / ₹100, the table dictated on 9-Oct-2026 and Others not counted. This replaces the "Min bill ÷ SLS" 2 pre-fill of B22. It is a pre-fill only: an untouched pre-fill is still saved as "no rule", and the payout never reads it. A field was not asked for, and neither were its two limits. |
| B32. The test is exact | A bill qualifies when its SLS amount is above 0, its invoice amount is above 0, and (invoice amount − SLS amount) × 100 is at least invoice amount × "Min upsell %". It is worked out on the exact figures, by multiplying and never by dividing, so a bill exactly on the % is in: 1,00,000 on an SLS of 50,000 is exactly 50% and qualifies, and 99,999.99 on 50,000 does not. A bill of 1,50,000 on an SLS of 1,00,000 (33.3333…%) qualifies at "Min upsell %" 33.33 and not at 33.34. The bill's two amounts are added up over its payment rows as in B23, which stands: two rows of 1,00,000 with SLS 40,000 and −30,000 with no SLS make 70,000 on 40,000, 42.85%, no; with −10,000 they make 90,000, 55.55%, yes. A bill with more SLS than its invoice amount (30,000 on an SLS of 40,000) does not qualify. With "Min upsell %" at 60 only 6877, 6887 and 6894 of the ten rows qualify. Not asked. |
| B33. A bill with no SLS amount | It never qualifies, whatever its invoice amount, exactly as in the fourth round (B23). By the formula alone such a bill would read 100%; the rule is for bills that have an SLS amount. The owner was told this as a fact and did not object; it was not put as a question. |
| B34. The unique id, in full | **The showroom of a row** is the code of the app's showroom the row resolved to; where the row did not resolve to one, it is the row's own showroom code. Either way it is trimmed and in capitals. **A bill** is that showroom + the bill number with the spaces around it removed, in the month. The payment rows are grouped by that pair, the sale lines are grouped by that pair, and the two meet only where both parts are equal. Against the fourth round's key (B25) three things change. (1) A payment row that did not resolve and sale lines that did (or the other way round), of the same showroom and bill number, are now ONE bill; before, they did not meet and the bill paid nobody. (2) Rows of one showroom and bill number, some resolved and some not, are ONE bill and their amounts add up; before, they were two bills. (3) A row with no showroom at all (it did not resolve and its code is blank) belongs to no bill, and two such rows no longer meet on the bill number alone. Unchanged: the same bill number in two showrooms is two bills, and the same number in the next month is another bill. A row that resolved to a showroom carries that showroom's code as the app holds it, also where the row itself was written with another code (a showroom whose code was corrected), so it meets the rows that carry the app's code. **It is used by the upsell reader for both kinds of upsell rule,** so for a month saved by the fourth-round version it applies from the publish on, without a save: such a month's rule and words do not move, but which rows make one bill does, wherever a row had not resolved. A month on the discount share is read exactly as it was: its reader was not touched. Whether any stored payment row or sale line is unresolved in the real data is not known. "Showroom code" was read as the app's own code for the showroom; that reading was not asked. |
| B35. What the payout carries and shows | In a month saved as an upsell % an RSO's Kitty on bill figures name the month's "Min upsell %" where a month saved as a multiple names its "Min bill ÷ SLS". Each listed bill carries its invoice amount, the SLS amount paid on it and its upsell %, cut to 2 decimals and never rounded up: bill 6877, 3,85,451 on 32,000, reads 91.69. On Incentive (₹) the line reads, for example, "3 bills with an upsell of 50% or more · Gold Plain 3 bills ₹75", and a row of the Bill-wise list "bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain". The % is printed as it was worked out, so 52.90 reads 52.9 and 51.50 reads 51.5. The note in the downloaded file reads "A flat amount for each sale bill whose upsell, (invoice amount − SLS paid) ÷ invoice amount, is 50% or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill." A month still saved as a multiple, a month on the discount share and every month paid before keep their figures and their words exactly. |
| B36. A page that was opened before this version | Set RSO Incentive: such a page does not know "Min upsell %" and sends the rule with its multiple and without the %. Its save is refused with "Load the saved configuration before saving." (422 `CONFIG_NOT_LOADED`), for every role and with nothing written, when the rule the month is running on (its own, or last month's while the month follows last month's plan) is saved as an upsell %. Otherwise that save would put the month back on a multiple with nobody having chosen it. It is the guard of B18 and B27, now for the % too. Where no rule by upsell % is in effect, that save is taken as before. Incentive (₹): a page left open from before the publish words a month saved as an upsell % with the older words ("... at the set multiple of the SLS amount or more", and no figure in brackets on a bill) until it is reloaded. The rupees on it are right. |
| B37. The words on Set RSO Incentive | The form of the card "Rule and amounts" still has six fields: Rule, **"Min upsell %"**, Gold Plain bill ₹, Antique bill ₹, Diamond bill ₹ and Others items. "Min bill ÷ SLS" is no longer in the form; a rule saved with it still shows it as text. A rule saved as an upsell % reads "A bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷ invoice amount, is 50% or more.", and the tile on top reads "Upsell ≥ 50%" under On. A month whose rule is saved as a multiple reads exactly as the fourth-round version shows it, under one new note: "This month's rule is saved as a multiple of the SLS amount (bill ≥ 2 × SLS). A Super admin stores it as an upsell % by opening Edit and saving." A month on the discount share reads as before, under its note of B21. While a Super admin edits a month of either older kind, the note reads "Saving stores this month's rule as an upsell %: (Invoice_Amt − SLS) ÷ Invoice_Amt must be at least "Min upsell %"." The help "How Kitty on bill works" is rewritten for the upsell %, with the owner's invoices 6851 and 6874 as its example ("SLS ₹40,000 on a bill of ₹84,930 is an upsell of ₹44,930, 52.90%, and qualifies; SLS ₹54,321 on a bill of ₹54,321 is 0% and does not"), and says "A bill is one showroom + bill number, so the same number in two showrooms is two bills." and "A bill with no SLS amount is not counted." For a month whose saved rule is of an older kind it says so in its first line while the section is shown as text: for a rule saved as a multiple, "This explains the rule as an upsell %. This month's rule is still saved as a multiple of the SLS amount (see the note above)." |
| B38. Two rules are the same only when they are of the same kind | A rule by upsell % and a rule by multiple are never "the same rule", not even 50% against 2 times, which pay the same bills. It matters for "Super admin only" (D9): an Admin's save that returns the rule exactly as it was loaded keeps it, whatever its kind. An Admin's save that carries an upsell % while the month's rule is saved as a multiple or on the discount share, or that carries another %, is refused ("Only a Super admin can change the Kitty on bill rule.", 403). A save that carries the rule in an OLDER kind than the month's is refused earlier, as a page that was not loaded (B27, B36). Last month's rule travels to the next month whole, in the kind it was saved in. |

**Still open after the fifth round.**

- **Bill 6802 of CHK.** Why it was not listed is not known. The live data was not read and the bill's report rows were not seen. This round is not a known fix for it. If it is still missing after the publish and the save, its row in the Payment-Wise Collection report and its line in the Tag Wise Sales Details report are what is needed to find the reason.
- **The builder's decisions B30 to B38.** No owner answer to them is on record.
- **Real data.** Nothing of this round was checked on real data. The ten report rows of the fourth round are still all that was seen, as a picture. So these are not known:
  - whether any stored payment row or sale line has not resolved to a showroom, which is the only case where D25 changes which rows make one bill;
  - whether the showroom code is written the same way in the stored payment rows and in the sale lines of every showroom;
  - everything listed as not known after the fourth round.
- **A month saved by the fourth-round version** takes the unique id of D25 from the publish on, without a save (B34). If any of its rows had not resolved, its list of bills can differ after the publish. Nothing on a page says so.
- **Everything listed as still open after the second, third and fourth rounds** stays open.

The owner did not allow a query on real data and explained the data instead (answer 7). So it was not checked whether the SLS discount and Draw discount columns are filled on the real sale lines, how a return line carries its signs, how many bills qualify, or how often one bill carries more than one RSO. If those columns are empty in the real data, every RSO's Kitty on bill line will read "no qualifying bill". **Third round (10-Oct-2026):** the owner sent two printed invoices and one row of the HO report (above). That row shows DRAWDISC 70000 and MRPWITHTAX 80335.85 for one bill, in the report. The app's own sale lines were still not read, and the other points of this paragraph are still not checked. **Fourth round (10-Oct-2026, midday):** a rule on the new method does not read the SLS discount or the Draw discount, so for a month on it it no longer matters whether those two columns are filled. How a return line carries its signs, and how often one bill carries more than one RSO, still matter on the new method and are still not checked. What else is not checked for it is listed under "Still open after the fourth round": the ten report rows were seen as a picture, and the app's stored payment rows and its sale lines were not read. **Fifth round (10-Oct-2026, afternoon):** nothing more was seen of real data. A read-only look at the live data, which the owner had allowed, was refused by the tool's own safety setting; nothing was read. So it is still not known how the stored payment rows and sale lines carry their showroom, and why bill 6802 of CHK was not listed is not known either.

Nothing in this batch was checked on real data, and nothing was deployed by the AI. **Third round (10-Oct-2026):** the two printed invoices and the one report row are the only real figures seen in this batch; the owner sent them, and no query was run. The owner published the first two rounds on the evening of 9-Oct-2026 (commit `86e945a`). The third round is not published as this is written. **Fourth round (10-Oct-2026, midday):** the owner committed the third round as `5c6769d` and pushed it at about midday on 10-Oct-2026. In the fourth round the ten rows of the Payment-Wise Collection report are the only real figures seen; the owner sent them, and no query was run. The fourth round is not published as this is written. **Fifth round (10-Oct-2026, afternoon):** the owner committed the fourth round as `faca49e` (14:48 IST by the commit's own date) and pushed it at about 15:00 IST. In the fifth round no new real figure was seen and no query was run: its tests use the same ten rows, typed in as invented bills, and made-up rows. The fifth round is built and tested locally on synthetic rows only; nothing of it is verified on production data, and it is not published as this is written.

## Twenty-eighth batch (16-Oct-2026, RSO Kitty: a negative cycle carries to the next)

The owner committed the fifth round of batch 27 as `a1af44c` (10-Oct-2026, 17:45 IST by the commit's own date). On 16-Oct-2026 the owner sent an image of two tables and wrote: **"is image me dekho abhi hum 1 jese incentive de rhe h RSO ko but ab haum 2 ke jese denege koi bhi sawal ho puch lena koi galti nhi krna. only RSO"** (look at this image: right now we give the RSO incentive like table 1, but from now we will give it like table 2; ask any question; make no mistake. Only RSO.) As this is written (16-Oct-2026), the batch is built and not published. [16-Oct-2026: committed and published by the owner with batch 29 as `cd23813`. Later the same morning the owner changed answer 2 and added a rule for a cycle that has not started; see batch 30.]

The image, as the session transcribed it (the image itself is not in the repository). One RSO: salary 20,000, Kitty target 1,20,000, 3 cycles, each cycle's target 40,000.

Table 1, how the Kitty is paid today ("Negative cut basis" Fixed %, Deduct % of negative 10):

| Cycle | Target | New Value | PreMature | Final Value | Ach % | Slab | Incentive |
|---|---|---|---|---|---|---|---|
| Day 1–10 | 40000 | 10000 | 12000 | −2000 | −5% | −10% | −200 |
| Day 11–20 | 40000 | 12000 | 16000 | −4000 | −10% | −10% | −400 |
| Day 21–31 | 40000 | 10000 | 0 | 10000 | 25% | 3% | 300 |
| Total | | 32000 | 28000 | 4000 | | | **−300** |

Table 2, how it is to be paid:

| Cycle | Target | New Value | Old Cycle Premature | Current Cycle PreMature Value | Final Value | Ach % | Slab | Incentive |
|---|---|---|---|---|---|---|---|---|
| Day 1–10 | 40000 | 10000 | 0 | 12000 | −2000 | −5% | 0% | 0 |
| Day 11–20 | 40000 | 12000 | −2000 | 16000 | −6000 | −15% | 0% | 0 |
| Day 21–31 | 40000 | 10000 | −6000 | 0 | 4000 | 10% | 3% | 120 |
| Total | | 32000 | | 28000 | −4000 | | | **120** |

What the two tables differ in: in Table 2 a negative cycle is not cut; it pays 0, and its Final Value is taken off the next cycle as "Old Cycle Premature". The image left two things open, and both were asked.

**The questions asked and the owner's answers.** The questions are recorded in substance, each with the worked example that separates the readings (the same figures are the acceptance tests of this batch). The owner's choices are copied as they stand.

| # | Asked | The owner's answer |
|---|---|---|
| 1 | Which Ach % picks a cycle's slab: New Value ÷ Target, as the code does today, or the image's Ach % column, Final Value ÷ Target? On Table 2 both give 3% in the third cycle (25% and 10%, both below target), so the image does not decide it. Worked example: P1 ends at −30,000 and is carried; P2 has New Value 40,000 and no PreMature, so its Final Value is 10,000. On New Value ÷ Target P2 stands at 100% → 5% → ₹500; on Final Value ÷ Target at 25% → 3% → ₹300. | Chose **"New Value ÷ Target = 100%"**: the slab is picked by New Value ÷ Target, as today. The incentive is paid on the Final Value. |
| 2 | A negative still left after the last cycle of the month: carry it into next month, or let it end with the month? Worked example: P1 +10,000 is paid; P2 −5,000 is carried; P3 has a net of 3,000, so its Final Value is −2,000. | **Changed on 16-Oct-2026 by the owner, see batch 30:** the last cycle's negative Final Value, the carried negative included, is now cut at the month's "Deduct % of negative" ("last wale me to cut krna he hame"; chosen "Final Value par: −₹900"). It still does not cross into next month. In this row's example P3's −2,000 is cut 10% = ₹200, and the month pays ₹300 − ₹200 = ₹100. The rest of this row is the answer as first given. Chose **"Mahine ke saath khatam"**: it ends with the month; next month starts from 0. |

| Topic | Decision |
|---|---|
| D1. The rule | **Changed on 16-Oct-2026 (batch 30):** the choice is now named **"Carry to next cycle, cut on last"**, and on it the tile "Negative cut" shows the saved Deduct % over "Last cycle only"; the cycles before the last are worked out as below, and the last cycle's negative Final Value is cut at the Deduct %. Table 2 still pays ₹120. The rest of this row is as first written. **Table 2** (the owner's message and image). A cycle whose Final Value is negative pays ₹0 and is cut nothing, and that negative becomes the next cycle's "Old Cycle Premature". Final Value = New Value − Current Cycle PreMature Value + Old Cycle Premature. A Final Value of 0 or more is paid Final Value × the cycle's slab %. Built as a third choice of the existing per-month "Negative cut basis" on Set RSO Incentive: **"No cut, carry to next cycle"** (`carry_next_period`; on it the summary tile "Negative cut" reads "No cut" with the caption "Carry forward", B5). The owner's Table 2 is paid ₹0 + ₹0 + ₹120 = **₹120**, where Table 1 ("Fixed %" at 10%) gives **−₹300**. For a month saved on it, this replaces the October plan's line "If your kitty achievement is in negative amount than  deduction is flat 10 %" (batch 27, D10). |
| D2. Which Ach % picks the slab | **New Value ÷ Target** (answer 1): the cycle's own New Value ÷ the cycle's target, exactly as today, with the month's gates shifting it as today. The image's Ach % column (Final Value ÷ Target: −5%, −15%, 10%) does not pick the slab and is not shown. In the example of question 1, P2 is paid ₹500. |
| D3. The month end | **Changed on 16-Oct-2026 by the owner, see batch 30 (D1 to D3 there):** what is still negative after the last cycle is cut at the Deduct % on the whole Final Value, and is still not carried into next month. The rest of this row is as first written. **Dropped** (answer 2, "Mahine ke saath khatam"). Nothing crosses a month in either direction: every month's first cycle starts from 0, and what is still negative after the last cycle is neither cut nor carried. In the example of question 2 the −2,000 is dropped, and the month pays P1's incentive only. |
| D4. Only RSO | **RSO only** ("only RSO"). Showroom Manager, Floor Manager and Other Staff Kitty is not changed and does not read this choice or the Deduct %. |

The rule as built, with its fields, is in `docs/target-vs-achievement.md` §5c, "Kitty — No cut, carry to next cycle".

**Decided by the builder without asking.** None of them is an owner decision, and no answer to them is on record. The owner does not want to be asked about what a screen can set (batch 27, V6).

| Topic | What was built |
|---|---|
| B1. A per-month choice; old months do not move | The owner wrote "ab" (from now) and named no month. It was built as a third value of the per-month "Negative cut basis", so nothing moves until a month is saved on it. "Fixed % (below)" stays the default, and "Fixed %" and "Previous period's slab %" are worked out exactly as before: 224 of 224 old-basis cases gave the same payout rows as the released engine. The publish steps save October 2026 on the new choice. A later month whose plan is not saved follows last month's plan (batch 27, D11), so November and later follow October's choice until their own plan is saved. A finalized month keeps its stored figures until it is re-finalized. |
| B2. One period (K = 1), or windows still syncing | **Changed on 16-Oct-2026 (batch 30, B1):** the one cycle is the last cycle, so a negative month is now cut at the Deduct % exactly as "Fixed %" cuts it. The rest of this row is as first written. The month is one cycle and has no next cycle inside it, and nothing crosses a month (D3). So on this choice a negative month pays 0 with **no cut**, and a positive month is paid exactly as today. The same holds while a month of 2 or more periods falls back to the monthly figure because its stored windows do not match yet ("Period data is syncing"). Not asked separately. |
| B3. A Final Value of exactly 0 | It pays 0, carries nothing, and still shows its slab ("→ slab 3%" beside ₹0), as a window with a net of 0 reads today. Only a Final Value below 0 is "carried". |
| B4. Gates on a month with no paid cycle | The gates stay month-level and shift every paid cycle together, as today. They are worked out for every RSO, so "−1 slab" and the gate notes can show on a Kitty line whose cycles were all negative and paid ₹0. |
| B5. The Deduct % stays | **Changed on 16-Oct-2026 by the owner (batch 30):** the Deduct % is now used, as the cut rate of the last cycle ("yaha jitna likha ho utna samje"). Its hint reads "Cut on the last cycle's negative Final Value", and the tile shows the saved % (e.g. "10%") over "Last cycle only". The rest of this row is as first written. "Deduct % of negative" stays on the screen, required as before, and keeps its saved value, so a switch back to a cut finds it. Under the new choice its hint reads "Not used: a negative cycle carries to the next", and nothing is cut with it. The tile "Negative cut" reads **"No cut"** with the caption **"Carry forward"**; the saved % still shows exactly as saved in the card below ("Deduct % of negative: 10%"). Under "Fixed %" and "Previous period's slab %" the tile is unchanged: the % with the caption "Fixed %" or "Previous slab %". **Changed on 16-Oct-2026, after review** (row 5 below): the first build showed the saved % on the tile under a caption that said no cut. |
| B6. What Incentive (₹) shows | **Changed on 16-Oct-2026 (batch 30, D4 and B5):** a cut last cycle ends "→ cut −₹900 @10% (last cycle)" with −₹900 beside it, and the Kitty line names the cut ("pay ₹0 − cut ₹900"); a cycle that has not started reads only "target ₹40,000 · starts 21 Oct" with "—". "→ not carried (month ends)" now shows only on a negative last cycle that holds no cut. The rest of this row is as first written. Each cycle reads in the owner's column words and in full rupees, so it can be laid beside the sheet: "P2 · 11–20 Oct · target ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature −₹2,000 · PreMature ₹16,000 · Final Value −₹6,000 → carried to P3", with ₹0 beside it. "PreMature" is the sheet's "Current Cycle PreMature Value"; the % after New Value is New Value ÷ Target, which picks the slab (D2). P1 shows "Old Cycle Premature ₹0", as Table 2 does. A paid cycle ends "→ slab 3%", and a negative last cycle "→ not carried (month ends)". No cut is named. The Kitty line above the cycles drops "← paid on this" after the month's net when it has cycles, because the pay is worked out per cycle on its Final Value; with one period, or while the windows sync, it keeps it. On a phone each column word stays with its figure, and below 600px the cycle's name has a line of its own. |
| B7. What is not shown | **Changed on 16-Oct-2026 (batch 30):** the negative left after the last cycle is now what the cut is taken on, and the last cycle's row names the cut instead of "not carried"; `carry_dropped` is still not shown as a figure. The rest of this row is as first written. The image's Ach % column (Final ÷ Target) and its total Final Value (−4,000) are not worked out or shown. The Kitty line shows the month's net as before (Table 2: 32,000 − 28,000 = ₹4k). The negative dropped at the month end is carried in the payout data (`carry_dropped`) but is not shown; the last cycle's row says it is not carried. |
| B8. The downloaded file | **Changed on 16-Oct-2026 (batch 30):** the Kitty total can now be a cut (the owner's −9,000 example prints −900); the file itself is unchanged and still has no cut column. The rest of this row is as first written. Unchanged. It prints only the Kitty total, which on the new choice is never a cut: Table 2 prints 120. It has no cut column. |
| B9. The database | **Changed on 16-Oct-2026 (batch 30):** the refusal now names the choice by its new name, "“Carry to next cycle, cut on last” cannot be saved yet: the database update for it has not been applied. Nothing was saved."; batch 30 needs no database change. The rest of this row is as first written. The existing check on the stored value allowed only "Fixed %" and "Previous period's slab %". A new migration, `backend/db/migrations/2026_10_16_kitty_carry_next_period.sql`, widens it to the three values on a database built before 16-Oct-2026; it changes no row, and a re-run changes nothing. Until it is applied on a database that still has the two-value check, a save on the new choice is refused with 409 `STORAGE_NOT_CONFIGURED`, "“No cut, carry to next cycle” cannot be saved yet: the database update for it has not been applied. Nothing was saved.", and nothing is written; every other save and every payout read work as before. A database whose column was added by the app's own runtime `ALTER` has no check on that column at all: there a save on the new choice works even before the migration, and the migration adds the three-value check, which every stored row already passes because a save writes only those three values. A value the server does not know is saved as "Fixed %", without an error, as before. |
| B10. How the old choices were kept apart | The new choice has its own branch in the engine, placed before the existing one, and a separate helper for the walk through the cycles; not one line of the "Fixed %" or "Previous period's slab %" calculation changed. The helper repeats the slab pick's formulas of today, and tests pin them: the lowest slab applies below its threshold, a negative rate is floored at 0, and a gate shift stops at the ends of the ladder. |

**Found while building and left for the owner (not changed).** **After review (16-Oct-2026):** rows 1, 2 and 5 were changed before the publish. A note in each of them says how, and the first wording is kept.

1. **The migration must run before the first save on the new choice.** **Changed on 16-Oct-2026, after review: the refusal now says what is missing (B9).** Where the database still has the two-value check, the save is refused with 409 `STORAGE_NOT_CONFIGURED`, "“No cut, carry to next cycle” cannot be saved yet: the database update for it has not been applied. Nothing was saved.", not with the 500 "Targets operation failed. Try again." Nothing is stored, and every other save works. Where the column has no check at all (added by the app's runtime `ALTER`), the save works even before the migration, and the migration adds the three-value check. The rest of this row is the finding as first written. Without it the save is refused by the database. The screen shows an error (by the code, "Targets operation failed. Try again.") and nothing is saved. The publish steps of 16-Oct-2026 run it.
2. **A Set RSO Incentive page opened before the publish puts a month back on "Fixed %" without a word.** **Changed on 16-Oct-2026, after review: such a save is now refused.** The new page sends a marker, `kittyNegativeBases`, with every save. A save without it, on a month whose basis in effect (its own saved plan, else last month's plan) is "No cut, carry to next cycle", is refused with 422 `CONFIG_NOT_LOADED` ("Load the saved configuration before saving."), whoever sends it and before the Kitty on bill 403, and nothing is saved. That covers a tab left open over the publish and the installed Android app, which keeps the old screens until a new APK is installed; the fix is to refresh the page, or to use the browser instead of the old app. On a month on "Fixed %" or "Previous period's slab %" a save from an old page works as before, and the new page switches a month from the new choice back to "Fixed %" normally. The rest of this row is the finding as first written. Such a page does not know the third choice: it shows a month saved on it as "Fixed % (below)", and a save from it stores "Fixed %". There is no "Load the saved configuration before saving." refusal for this choice, as there is for Kitty on bill (batch 27, B36). Whether to add one was not asked. Until then, every open Set RSO Incentive page is to be refreshed after the publish, and after any save the tile caption is to read "Carry, no cut".
3. **An Incentive (₹) page opened before the publish** shows a month on the new choice in the older words ("net −₹2k · cut −₹0" on a negative cycle, and no Old Cycle Premature or Final Value) until it is refreshed. The rupees on it are right. This is read from the released code and was not tried in a browser.
4. **Changed on 16-Oct-2026 by the owner, see batch 30 (D4 and D5):** a cycle that has not started is no longer shown or computed: until its first day it reads only "target ₹40,000 · starts 21 Oct" with "—", with no carried negative in it. The rest of this row is the finding as first written. **Mid-month, the last cycle can read "not carried (month ends)" before it has started.** A cycle with no business yet has New Value 0 and PreMature 0, so its Final Value is only what it carried in. On 16-Oct-2026 P3 (21–31) is such a cycle: if P2 is negative, P3 shows that negative and "→ not carried (month ends)" until P3's business comes in. Only what is left when the month is over is dropped.
5. **"Negative cut 10%" beside "Carry, no cut".** **Changed on 16-Oct-2026, after review; done (B5).** Under the new choice the tile now reads "No cut" with the caption "Carry forward", and the saved % shows only in the card below, exactly as saved. The rest of this row is the finding as first written. The tile shows the saved Deduct % under a caption that says no cut (B5). Changing it is a one-line change to the tile.
6. **Going back to the released code after a month is saved on the new choice.** The released engine reads every value other than "Previous period's slab %" as "Fixed %", so that month would be cut at its Deduct % again, as in Table 1. The widened check does not trouble the old code. Read from the code, not run.
7. **There is still no local PostgreSQL server.** The database tests skip in the normal run. They were run on PGlite (PostgreSQL 17 inside the test process) in one session: the new end-to-end test passed, and two older database tests fail there in the released code and in the new code alike, because PGlite has no second session and the fixture lacks a table they need.

**Still open after this batch.**

- **The builder's decisions B1 to B10.** No owner answer to them is on record.
- ~~**Rows 2 and 5 above**, the old-page save and the tile wording.~~ Both were changed on 16-Oct-2026, after review: the old-page save on such a month is refused, and the tile reads "No cut" / "Carry forward" (see the rows).
- **Real data.** Nothing of this batch was checked on real data: the image's two tables are the only figures, and the tests use them as invented cycles. Whether October's real cycles, their New Value and PreMature, read as the owner's sheet expects is first seen after the publish and the save.
- **Everything listed as still open after batch 27** stays open.

Tested locally on 16-Oct-2026: the whole backend suite (1954 tests: 1646 pass, 0 fail, 308 skipped because there is no local PostgreSQL), the web tests (970 of 970 pass), the web build, the browser checks of Set RSO Incentive and Incentive (₹) at desktop and phone width, and the migration on PGlite on six kinds of database. Nothing in this batch was checked on real data, and nothing was deployed by the AI.

The counts above were taken before the changes of rows 1, 2 and 5; the lead's final runs are recorded in `docs/implementation/RSO_KITTY_CARRY_PROGRESS.md`.

## Twenty-ninth batch (16-Oct-2026, a Super admin may undo a finalize)

On 16-Oct-2026, at about 07:50 IST, while batch 28 was being finished, the owner wrote: **"ek yaar Super Admin ko Right chaiye ki incentive finalizz hone ke baad wo unko undu kr paye galti se finaliz ho gya oct ka showroom manager ka to ab wo live nhi claculte kr paa rha h"** (one more thing: the Super Admin needs the right to undo an incentive after it has been finalized; October's Showroom Manager incentive was finalized by mistake, so now it cannot be calculated live.) No question was asked. As this is written (16-Oct-2026), the batch is built and not published. It goes out in the same publish as batch 28 (`docs/deploy/PUBLISH_STEPS_2026-10-16.md`). [16-Oct-2026: committed and published by the owner with batch 28 as `cd23813`.]

What the code did until now: Sales → Incentive (₹) has four tabs, RSO, Showroom Manager, Floor Manager and Other Staff. "Finalize & Save" (Admin and Super admin) stores the tab's payout for the month as a snapshot. From then on every reader gets that snapshot. Only an Admin or a Super admin can see the live figures, with "View live", and only for themselves. "Re-finalize" stores a new snapshot. There was no way back to live.

| Topic | Decision |
|---|---|
| D1. Who | **The Super admin** ("Super Admin ko Right chaiye"). |
| D2. What | **A finalize can be undone after it is done** ("finalize hone ke baad wo unko undo kr paye"), so the month is **calculated live again** ("ab wo live nhi calculate kr paa rha h" is the problem the undo solves). |
| D3. The case at hand | **October 2026, Showroom Manager**, finalized by mistake. The publish steps of 16-Oct-2026 undo it ("Publish ke baad, kaam 1"); the Super admin does it from the screen, nothing is changed in the database by hand. |

The feature as built, with its fields, is in `docs/target-vs-achievement.md` §5c, "Undo finalize".

**Decided by the builder without asking.** None of them is an owner decision, and no answer to them is on record.

| Topic | What was built |
|---|---|
| B1. A Super admin only | The button **"Undo finalize"** shows only to a Super admin. The server allows only a Super admin as well: the route is guarded (`requireRole('super_admin')`), and the service checks the role again. An Admin gets 403 and never sees the button. "Finalize & Save" and "Re-finalize" stay with Admin and Super admin, as before. |
| B2. Every tab, one month and one tab at a time | The owner named the Showroom Manager tab. The undo works on all four tabs (RSO, Showroom Manager, Floor Manager, Other Staff), one month and one tab per undo, so a mistake on any of them can be undone the same way. Undoing October's Showroom Manager leaves October's RSO, Floor Manager and Other Staff snapshots exactly as they are. |
| B3. A reason is required | 3 to 500 characters, the same rule as Unlock (else 422 `REASON_REQUIRED` / `REASON_TOO_LONG`). It is stored with the Super admin's name in the change history. |
| B4. What is removed, and what is kept | The tab's snapshot rows and its finalize stamp. Showroom Manager, Floor Manager and Other Staff: that class's `targets.staff_payouts` rows and its `targets.staff_payout_runs` row. RSO: the month's `targets.incentive_payouts` rows, and the stamp (`finalized_at`, `finalized_by`, `grand_total`) on `targets.incentive_settings` is cleared. That settings row itself stays, because it holds the month's plan. The month's targets, plan, scores and lock are not touched. Finalize does not look at the month lock, so the undo does not either: a locked month can be undone and stays locked. |
| B5. The removed snapshot stays in the change history | One audit event per undo, with the new action **`unfinalize`** (not `delete`), on the month's `incentive_config`. Its before-state is the whole removed snapshot (every person's row and total, and the stamp); its after-state has no stamp and no rows. Change history shows it as **"Finalize undone"**, summary "Removed: run, payouts", with each removed row and its total. It is on Set Staff Incentive for the three staff tabs and on Set RSO Incentive for the RSO tab. Every other action still reads as stored. |
| B6. The audit list in the database | `unfinalize` is added to the action list in the code and in the CHECK of `backend/db/migrations/2026_09_20_entity_change_events.sql`. `migrate.js` re-applies that file on every `npm run migrate`, and the file drops and re-adds the CHECK, so publish Step 5 widens it; no row changes. Until Step 5 has run, an undo is refused with 409 `ENTITY_AUDIT_NOT_CONFIGURED`, "Undo finalize needs the database update of this release, which has not been applied yet. Nothing was changed: the month stays finalized.", and nothing is removed. The fix is Step 5 and a second click; no restart is needed. This was run on PGlite with the old CHECK and the widened one. |
| B7. After the undo | The tab is live for everyone who can see it (the Super admin, an Admin, the managers and the Showroom Manager, each seeing what they saw before), exactly as before its first finalize. "Finalize & Save" shows again, and the next finalize is a first one: for RSO there is no previous total, so no "grand total changed" notice. The RSO Finalize still needs the month's plan saved (batch 27), as any first Finalize does. The live figures read today's data and each person's role of today (the owner's rule of 1-Oct-2026, "Paid by role" in `docs/target-vs-achievement.md`), so they can differ from the removed snapshot. |
| B8. Nothing to undo | A tab that is not finalized is refused with 409 `NOT_FINALIZED`, "This month's Showroom Manager incentive is not finalized; there is nothing to undo." (with the tab's name), and nothing is written. A month with no month row at all gets the same answer and no row is created. On the screen the page then reads the payout again, so a page that still showed the snapshot catches up. |
| B9. The month must be named | An undo names its month (`YYYY-MM`); a missing month is 400 `INVALID_MONTH` and never falls back to the current month. No class, or `rso`, means the RSO tab; any other value must be one of the three staff classes, so a blank class is refused rather than read as RSO. |
| B10. One transaction, the finalize's lock | Each undo runs in one transaction under the same lock its tab's finalize takes, and reads the snapshot with its rows locked, so an undo and a finalize of the same tab cannot cross. RSO and staff share one helper, so the two cannot drift apart. |
| B11. Where the button is | In the payout toolbar, right after "View live", as a quiet ("ghost") button; on a phone it is behind "More actions". It shows only on the saved snapshot, not while "View live" is on, so the people and the ₹ in the dialog are always those of the snapshot that is removed. Every control of the toolbar row has the same top and height at 1440, 768, 390 and 360 px. |
| B12. The dialog and the words | The existing reason dialog, in red (danger), because rows are deleted. Title "Undo finalize — Showroom Manager incentive, Oct 2026?"; message "The saved Showroom Manager snapshot for Oct 2026 (N managers, ₹total) is removed. Everyone sees the live figures again until it is finalized again. The removed snapshot stays in the Change history on Set Staff Incentive."; field "Reason (required)"; confirm "Undo finalize". On success the toast "Finalize undone — Showroom Manager incentive for Oct 2026 is live again.", the tab reads live, and focus moves to "Finalize & Save". For a Super admin the snapshot note gains: "“Undo finalize” removes this snapshot, so the month is worked out live again for everyone until it is finalized again." |
| B13. No cache to clear | Finalize clears no dashboard cache and the payout read is not cached, so the undo clears none either. |
| B14. An RSO month without its own plan is not undone (added after review) | Finalize refuses an RSO month whose plan was never saved for that month (batch 27, `INCENTIVE_PLAN_NOT_SAVED`), so undoing such a month would leave it impossible to finalize again, paid live on last month's plan or the template. The RSO undo of such a month is refused with 409 `INCENTIVE_PLAN_NOT_SAVED`, "Save this month's plan on Set RSO Incentive before undoing its finalize: without its own plan the month could not be finalized again. Nothing was changed: the month stays finalized.", inside the transaction before anything is removed. The three staff tabs have no such rule. |
| B15. A read that crosses an undo (added after review) | The payout read takes the stamp and the snapshot rows in two statements. If an undo commits between them, the read used to show a finalized ₹0; now an empty snapshot makes it read the stamp again and, when it is gone, answer live. |

**Found while building and left for the owner (not changed).**

1. **Going back to an older version after an undo.** Once an undo has been done, the change history holds an `unfinalize` row. Re-running an older copy of `2026_09_20_entity_change_events.sql` then fails, and `npm run migrate` stops at that file with "✗ Migration failed". On PGlite the failed file rolled itself back and the widened CHECK stayed. Rolling back the code alone is fine, and the publish steps' way back does not run migrate; the steps of 16-Oct-2026 say not to run it after going back.
2. **Phone touch size.** On a phone every button of the payout toolbar is 28 px high, below the 44 px the targets pages aim for. This was already so for Re-finalize, Refresh and the others; the new button only matches its row.
3. **The Android app** has no "Undo finalize" until a new APK is installed. Until then the undo is done from the browser.
4. **One wording in the change history.** The removed stamp of an undo reads "run {…} → Not recorded", the same way the empty side of every other event reads (a first finalize reads "Not recorded → {…}"). A wording such as "no snapshot" would read better, but it would change how every such event reads, so it was left as it is.
5. **Proof that the other tabs are untouched.** The browser check proves it for RSO beside Showroom Manager. Showroom Manager beside Floor Manager is proved by the database test (on PGlite), not in the browser, because the browser check serves one staff payout for all three staff tabs.
6. **There is still no local PostgreSQL server.** The database tests skip in the normal run. The new database test ran on PGlite and passed. Three PGlite-only failures are older and not from this batch: the role-change test (a table the fixture lacks), the Kitty cut-offs test and a row-lock test (both need a second session; the row-lock test fails the same way on the released code).

**Still open after this batch.**

- **The builder's decisions B1 to B13.** No owner answer to them is on record. B2 (every tab, not only Showroom Manager) is the one that does most beyond the message.
- **Real data.** Nothing of this batch was checked on real data or on the live database. Whether October's Showroom Manager tab reads live after the undo is first seen after the publish.
- **Everything listed as still open after batches 27 and 28** stays open.

Tested locally on 16-Oct-2026, on invented data: the whole backend suite (1965 tests: 1656 pass, 0 fail, 309 skipped because there is no local PostgreSQL; the new database test is one of the skipped and passed on PGlite), the web tests (974 of 974 pass), the web build, and the browser checks of the payout page (a Super admin undoes a finalized Showroom Manager month, the RSO tab stays finalized, an Admin sees no button) and of the change history panel. A scratch run broke the undo code seven ways on a copy, and each break made a test fail. Nothing in this batch was checked on real data, and nothing was deployed by the AI. The lead's final runs are recorded in `docs/implementation/RSO_KITTY_CARRY_PROGRESS.md`.

## Thirtieth batch (16-Oct-2026, RSO Kitty: the last cycle is cut, and a cycle that has not started is not computed)

The owner committed batches 28 and 29 as `cd23813` (08:58 IST by the commit's own date) and published them, and October 2026 was saved on "No cut, carry to next cycle". The owner then saw "Deduct % of negative 10%" on that month's card and was told that on this choice it is not used. The owner's words, in order:

- **"last wale mese cut hoga he"** and **"last wale me to cut krna he hame"** (the last one is to be cut; in the last one we do have to cut). This was at about 09:05 IST.
- Pointing at "Deduct % of negative 10%": **"yaha jitna likha ho utna samje"** (take it as whatever is written here), and **"% cut hona chaiye"** (it should be a % cut).
- At about 09:45 IST, while the cut was being built: **"ek baat or jab tak cyce start na ho tab tak prematur value us cycle me mt dikana na he uski clauclation . esa na ho ki cyclce 11-20 me -1000 h wo cycle me 21 se 31 me bhi dikha di or value bhi - me ho rhe ho"** (one more thing: until a cycle has started, do not show the premature value in that cycle, and do not work it out either. It must not happen that cycle 11–20 is −1,000 and it is already shown in cycle 21 to 31 too, with the value there going negative.)

This batch **replaces batch 28's answer 2** ("Mahine ke saath khatam": the last cycle's negative paid ₹0 and was dropped, uncut). Batch 28's question row 2, D1, D3, B2, B5 to B9 and found row 4 now carry a "Changed on 16-Oct-2026" note and keep their first wording. Batch 28's answer 1 (the slab by New Value ÷ Target) is unchanged, and nothing crosses a month. As this is written (16-Oct-2026, about 10:30 IST), the batch is built and not published (`docs/deploy/PUBLISH_STEPS_2026-10-16b.md`).

**The question asked and the owner's answer.** Asked in substance, with the worked example that separates the readings (the same figures are the acceptance test of this batch). The owner's choice is copied as it stands.

| # | Asked | The owner's answer |
|---|---|---|
| 1 | What is the last cycle's negative cut on? Worked example at 10%: P1 −2,000 and P2 −4,000 are carried, so P3's Old Cycle Premature is −6,000; P3 has New Value 2,000 and PreMature 5,000, its own −3,000, so its Final Value is −9,000. On the Final Value the cut is −₹900 (the carried negative is cut too); on P3's own −3,000 only it is −₹300; or no cut at all. | Chose **"Final Value par: −₹900"**. |

The rate was not asked: the owner had already said it ("yaha jitna likha ho utna samje", "% cut hona chaiye"). The "not started" rule is the owner's own message; no question was asked about it.

| Topic | Decision |
|---|---|
| D1. The last cycle is cut | **On "Carry to next cycle, cut on last", the last cycle's negative Final Value is cut** ("last wale me to cut krna he hame"). That cycle pays ₹0 and its amount is minus the cut. The cycles before it are worked out as in batch 28: a negative Final Value pays ₹0, is not cut and becomes the next cycle's Old Cycle Premature. A last cycle whose Final Value is 0 or more is paid at its slab as before and is cut nothing, so the owner's Table 2 still pays **₹120**. |
| D2. What the cut is taken on | **The whole Final Value of the last cycle**, the negative carried into it included (the answer above, "Final Value par: −₹900"). In the worked example: 10% × 9,000 = **−₹900**, and the Kitty line is ₹0 + ₹0 − ₹900 = **−₹900**. Not P3's own −3,000 (−₹300), and not "no cut". |
| D3. The rate | **The month's "Deduct % of negative", as saved** ("yaha jitna likha ho utna samje", "% cut hona chaiye"). 10 cuts 10%, 12.5 cuts 12.5% (the worked example: −₹1,125), and 0 cuts nothing. |
| D4. A cycle that has not started | **It is not shown and not worked out** ("jab tak cyce start na ho tab tak prematur value us cycle me mt dikana na he uski clauclation"). Until its first day nothing is carried into it, it has no Final Value and no cut, and the screen shows only "P3 · 21–31 Oct · target ₹40,000 · starts 21 Oct" with "—" as its amount. The owner's example: on 16 Oct, cycle 11–20 at −1,000 reads "Final Value −₹1,000 → carried to P3" with ₹0, and that −1,000 does **not** show in cycle 21–31, which is not negative and is not cut ("esa na ho ki cyclce 11-20 me -1000 h wo cycle me 21 se 31 me bhi dikha di or value bhi - me ho rhe ho"). The Kitty line counts only the cycles that have started. |
| D5. When it starts | **On its first day, and then at once:** from 21 Oct the carried −1,000 is P3's Old Cycle Premature and Final Value and, P3 being the last cycle, it is cut (10% → −₹100), even before P3 has business ("jab tak start na ho"). P3's own business then changes it as it comes in. |
| D6. Unchanged | The slab by New Value ÷ Target (batch 28, answer 1); nothing crosses a month (every month's P1 starts from 0, and the last cycle's negative is not carried into next month); RSO only (Showroom Manager, Floor Manager and Other Staff Kitty do not read the choice); "Fixed %" and "Previous period's slab %" are worked out exactly as before; Kitty on bill, the other heads and the scorecard are untouched. |

The rules as built, with their fields, are in `docs/target-vs-achievement.md` §5c, "Kitty — Carry to next cycle, cut on last".

**Decided by the builder without asking.** None of them is an owner decision, and no answer to them is on record. The owner does not want to be asked about what a screen can set (batch 27, V6).

| Topic | What was built |
|---|---|
| B1. One period, or windows still syncing | With 1 Kitty period, or while a month of 2 or more periods falls back to the monthly figure ("Period data is syncing"), the month is one cycle and that cycle is the last: a negative month is cut at the Deduct % exactly as "Fixed %" cuts it, and nothing is carried. That one cycle starts on the 1st, so the date is not read there. While the windows resync this can cut a negative month before its last window has started; the 10-minute sync puts the cycles back. |
| B2. No floor on the Kitty line | The Kitty line is the cycles' pay − the last cycle's cut, and it may go below ₹0, as a "Fixed %" Kitty line already can (the owner's Table 1 is −₹300). A negative RSO total is recovered in full, and the scorecard's payout % does not shrink it (owner 1-Oct-2026). |
| B3. Paise | Negative or not is read on the Final Value in paise, as in batch 28: a Final Value that is ₹0 at about −1e-13 after paise NETs is cut nothing. The cut is taken in paise (e.g. 120.075 → ₹120.08). |
| B4. The gates do not move the cut | The month's gates shift the slab of every paid cycle, as before. The cut is the Deduct % on the Final Value, whatever the gates do. |
| B5. The name and the words | The choice was renamed **"Carry to next cycle, cut on last"**, because "No cut" was no longer true. It fits the select on a phone (360 px), so the shorter fallback "Carry, cut on last cycle" was not needed. The tile "Negative cut" shows the saved % (e.g. "10%") over **"Last cycle only"**; the hint under "Deduct % of negative" reads **"Cut on the last cycle's negative Final Value"** (one line, like the other hints); "How negative cuts and periods work" is rewritten in the owner's words with the −9,000 → −₹900 example. On Incentive (₹) a cut last cycle reads "… · Final Value −₹9,000 → cut −₹900 @10% (last cycle)" with **−₹900** as its amount, and the Kitty line shows "pay ₹X − cut ₹Y", as every other cut Kitty line does. The refusal shown before the database update of batch 28 now uses the new name. |
| B6. "Started" is today's date in IST | A cycle has started when its first day is on or before today's date in India time (Asia/Kolkata), the same rule the app already uses for the dashboard and Kitty dates. 21 Oct starts at 00:00 IST. A past month has every cycle started, so it reads exactly as without the rule; a month still ahead has none, and its Kitty line is ₹0. |
| B7. What a cycle that has not started still holds | Its own New Value, NET and PreMature (normally 0) still count in the Kitty line's "achieved" and "net", so the self-check against the month table is the same; they never count in pay or cut. The screen shows none of its figures, not even a sale entered early. |
| B8. The cycle before it | It keeps "→ carried to P3": that is where its negative goes, and its own figures are right. |
| B9. Only the live figures read the date | The date is read when the payout is worked out. A Finalize done before the last cycle starts stores that cycle as not started; Finalize is meant for after the month ends, and a Re-finalize then replaces it. No request can set the date. |
| B10. Snapshots | A month finalized on this choice before the publish keeps its snapshot as stored (no cut on its last cycle, and a cycle that had not started then may show a carried negative) until it is re-finalized, or until a Super admin undoes its finalize (batch 29). A cycle row without the new mark reads exactly as before. |
| B11. The help paragraph | It explains how the month's pay is worked out and does not mention the "not started" rule, which shows on the payout card. |
| B12. No database change | The stored choice stays `carry_next_period`, and the cut reads the "Deduct % of negative" every month already holds, so no migration is needed and October needs no new save. `targets-schema.sql`, the migration of 16-Oct-2026 and `migrate.js` changed only in comments (checked with the comments stripped against `cd23813`). |

**Found while building and left for the owner (not changed).**

1. **October changes at the publish, without a save.** October is already saved on this choice, so from the publish its live figures follow this batch: P3 (21–31) reads "starts 21 Oct" until the 21st, and from the 21st a negative P3 is cut at October's Deduct % (10% when this was written). An RSO whose P3 ends negative is paid less than on the morning's rule, and his Kitty line can go below ₹0. This is the owner's rule; it is listed because no save marks the moment.
2. **On 21 Oct the cut shows before P3 has any business.** From 00:00 IST on the 21st a negative P2 shows as P3's Old Cycle Premature and Final Value and is cut at once (e.g. −₹1,000 → −₹100). It changes as P3's business comes in. That is the owner's "jab tak start na ho"; it may look surprising on the morning of the 21st.
3. **A Finalize before the last cycle starts** stores it as not started (B9). The October RSO tab is to be finalized after the month ends, as usual.
4. **Going back to `cd23813` after this publish.** The morning's rule returns at once: no cut on the last cycle, and a cycle that has not started shows the carried negative again. No stored value changes either way. Read from the code, not run.
5. **An Incentive (₹) page opened before the publish** shows a cut last cycle as "→ not carried (month ends)", with ₹-900 as its amount and no cut on the Kitty line, and a cycle that has not started as "New Value ₹0 (0%) · … · Final Value not reported → not carried (month ends)" with ₹0, until it is refreshed. The rupees on it are right. Read from the released code, not tried in a browser. The installed Android app is such a page until a new APK is installed.
6. **There is still no local PostgreSQL server.** The database tests skip in the normal run; they ran on PGlite (PostgreSQL 17 inside the test process). Two PGlite-only failures are older and not from this batch: the role-change test (a table the fixture lacks) and the Kitty cut-offs test (it needs a second session).

**Still open after this batch.**

- **The builder's decisions B1 to B12.** No owner answer to them is on record. B1 (a month on one period, or syncing, is cut at once) and B9 (a Finalize before the last cycle starts) are the ones that reach furthest beyond the messages.
- **Whether "How negative cuts and periods work" should also say that a cycle not yet started shows nothing until its first day** (B11).
- **Real data.** Nothing of this batch was checked on real data: the owner's worked examples are the only figures, and the tests use them as invented cycles. Whether October's real P2 and P3 read as the owner expects is first seen after the publish (on 16 Oct for P3's "starts 21 Oct", from 21 Oct for the cut).
- **Everything listed as still open after batches 27, 28 and 29** stays open.

Tested locally on 16-Oct-2026, on invented data: the whole backend suite (1978 tests: 1668 pass, 0 fail, 310 skipped because there is no local PostgreSQL); the Kitty tests on PGlite (37 of 37, among them the database end-to-end test, which reads the carry month as on the 16th, last cycle not started, and as on the 21st, the same as at month end); the web tests (976 of 976 pass); the web build; and the browser check of Set RSO Incentive and Incentive (₹) at 1440 and 360 px (the owner's −9,000 example, and a mid-month RSO whose P3 has not started). A scratch run broke the new code 17 ways on a copy (10 for the "not started" rule, 7 for the last-cycle cut), and each break made a test fail. Nothing in this batch was checked on real data, and nothing was deployed by the AI. The lead's final runs are recorded in `docs/implementation/RSO_KITTY_CARRY_PROGRESS.md`.

## Thirty-first batch (18-Oct-2026, What Is Sold: one vendor tag id once, no weights for the vendor)

The owner sent a screenshot of What Is Sold (17-Oct-2026, 59 eligible, 58 ready). The owner's words, in order:

1. **"yaha se hum jo order krte h usme vendor ko na to gross waight jaye na he net waight. or abhi tak jo jaa chuke h unmese bhi muje remove krna h vendor ko nhi dikhana."** (In what we order from here, the vendor should get neither gross weight nor net weight. And from the orders already sent I also want it removed: do not show it to the vendor.)
2. **"sath he manlo ek vedor ko 10 pcs ka order gya to 10 pcs alag alag na jaye ek sath 10 lag ajye. same wese jese unke catlog se order lgta h wese pdf and all sab same chaiye."** (Also, if a vendor gets an order of 10 pcs, the 10 pcs should not go separately; all 10 should be placed together, the same way an order from their catalog is placed. The PDF and everything else should be the same.)
3. **"ek or baat manlo ek vendor tag id 10 bar aa rhi h to wo ek baar he count ho yaha mtlb duplicate vendor tag id nhi chaiye hame ."** (One more thing: if one vendor tag id comes 10 times, it should be counted only once here. We do not want duplicate vendor tag ids.)
4. After the answers below: **"yaha bhi mt dikaho bhai ye manlo ki hame vendor tag id unique leni h yaha"** (Do not show them here either. Take it that we want the vendor tag id unique here.)

**The questions asked and the owner's answers.** Each was asked with a worked example; the answers are copied as chosen.

| # | Asked | The owner's answer |
|---|---|---|
| 1 | A vendor tag id (e.g. AB-101) sold 10 times: what goes to the vendor? "One line, Qty 10" (the vendor makes 10) or "One line, Qty 1" (the vendor makes 1; the other 9 pieces are also marked Sent and leave the queue). | **"Ek line, Qty 1"** |
| 2 | On the What Is Sold cards (Eligible 59, Ready 58), how many times is that design counted? Once per tag id (one row per tag id) or 10 times (pieces, as today)? | **"1 baar (tag id)"**, and then message 4: the duplicates are not shown at all. |
| 3 | The same tag id sold at Lajpat Nagar and at Karol Bagh: once per showroom (catalog-like: each showroom's own order, AB-101 x1 in each) or once on the whole screen (only the showroom where it sold first)? | **"Har showroom 1 baar (Recommended)"** |

| Topic | Decision |
|---|---|
| D1. No weights for the vendor | **A vendor never sees the gross weight or net weight of a What Is Sold order**, new or already sent (message 1): not on the vendor's order page or peek drawer, not in the order PDF, item PDF, items ZIP or the vendor Excel, not in any vendor reply (confirm, reject, dispatch). It is hidden when the order is read, so orders already sent show no weights from their next view or download. Nothing stored changes. A PDF or Excel a vendor downloaded before the publish cannot be recalled. Diamond carat stays: the owner named only gross and net. Catalog orders are unchanged; their weights are the vendor's own catalog figures. |
| D2. One vendor tag id, once | **Pieces of one showroom, one vendor and one vendor tag id are one row on What Is Sold** (answers 2 and 3, message 4). The other pieces are not shown anywhere on the screen, and every card and count counts these rows (designs), not pieces. A piece with no vendor tag id is never grouped. |
| D3. Qty 1 | **Sending such a row puts one line, quantity 1, in the vendor's order** (answer 1). Every other piece of that row is marked ordered with the same order and leaves the queue. Skip and reopen also act on every piece of the row. |
| D4. Per showroom | **The same tag id at two showrooms is two rows and two lines**, each in that showroom's own order (answer 3), as catalog orders are one order per vendor and showroom. |
| D5. Together | **One vendor's designs go together**: one order per vendor and showroom per send (message 2). |

**Decided by the builder without asking.** None of them is an owner decision.

| Topic | What was built |
|---|---|
| B1. Documents hide weights for everyone | The order PDF, item PDF and items ZIP of a What Is Sold order print no gross or net weight for staff either, because staff forward these files to vendors. The staff order screen still shows the weights. |
| B2. Old orders keep their lines | Lines of orders already sent are not merged or rewritten: an old order whose pieces of one tag went as several lines keeps them, without weights. |
| B3. What makes "the same" | Showroom + recipient (the portal vendor account, or the sales vendor name while unmapped) + vendor tag id ignoring capital/small letters and outer spaces + its queue state (open, skipped, or one portal order). Pieces in two different portal orders stay two rows. |
| B4. Which piece stands for the row | A piece that can be sent first, then one that has What Is Sold photos, then the earliest sale (date, invoice, tag). Its key becomes the order line, so its photos go to the vendor. |
| B5. Filters do not split a row | Search, category and vendor filters keep a row whole when any of its pieces matches; only the date range limits which pieces belong to it. |
| B6. Select all ready, vendor send | "Select all ready (N)" selects every ready row of the current filters across all pages (up to 1,000), not only the 50 on screen. A row's "Send order" opens the send drawer with all ready rows of that row's vendor, so one click sends them together (one order per showroom). The drawer still lists them before sending. |
| B7. Catalog photo | A What Is Sold line with no piece photo shows the vendor's own catalog photo of the same design (same vendor, same vendor tag id, an approved or ordered product), on the order screens and in the PDF, as a catalog order does. Piece photos always win. |
| B8. Wording | Counts say "designs": "59 designs in current filters", "Rule-matched designs", "N designs → M portal orders". The send drawer's vendor box lists only what is sent and says gross and net weight are not sent. The staff Excel sheet is "Sold Designs". |
| B9. Limits | One request takes up to 2,000 pieces; one vendor and showroom take up to 500 designs in one send, and more is refused before any order is made (not split into two orders). |

**Found while building and left for the owner (not changed).**

1. **Photos already on a hidden duplicate.** A row shows the piece that has photos first (B4), so photos added before this change still lead. A photo on a second duplicate of the same row is not shown on the screen and does not go to the vendor.
2. **The order list thumbnail** of a What Is Sold order is still the plain box icon (the list only reads catalog product photos). The order page and PDF do show the photo (B7).
3. **Photos may show the price tag.** If a staff photo of the sold piece shows the shop tag with its printed weight, the vendor can read it off the photo. Code cannot hide that.
4. **The vendor still sees the staff member's name** in the order timeline ("sent by …"), and a catalog send carries it in the live notice. This was not part of this request.
5. **"Once" is per showroom on the screen's dates**, as asked ("yaha"). A tag sold again on a later day is a new row on that day and is ordered again (Qty 1). A piece of the same tag from a day outside the dates on screen is not marked with today's send: if 6-Sep's piece was never sent and staff send 7-Sep's, then viewing 6–7 Sep shows the 6-Sep piece as its own Ready row, and sending it puts the tag in a second order. Widening the dates before sending makes it one row.
6. **A returned piece of a rejected order.** "Reopen" on such a design reopens its other pieces. The returned piece is left as it is, with the code NO_LONGER_ELIGIBLE, and stays in its own row under Attention.

**Still open after this batch:** the builder's decisions B1 to B9 (no owner answer to them is on record), items 1 to 6 above, and real data. Nothing was checked on real data. The first real send after the publish is the first real check (`docs/deploy/PUBLISH_STEPS_2026-10-19.md`, "Publish ke baad: pehla asli send").

Tested locally on 19-Oct-2026, on invented data:
- the whole backend suite: 2005 tests, 1695 pass, 0 fail, 310 skipped because there is no local PostgreSQL;
- the What Is Sold and catalog-photo SQL on PGlite: the list 29/29 checks, the reviewer's cases 12/12, `whatIsSold.postgres.test.js` 2/2, and the photo SQL on a 60,000-product catalog;
- the web tests: 976 of 976;
- the web build;
- 15 browser fixtures, among them `what-is-sold-designs` (also 5 runs in a row), `what-is-sold-photos`, `replacement-retry`, `vendor-replacement-weights` and `vendor-order-detail`.

Three independent reviewers tried to break it. Their 5 major and 11 minor findings were fixed, except the date-range reading (item 5 above) and the list thumbnail (item 2). No database change, no migration. Nothing was deployed by the AI.

## Thirty-second batch (22-Oct-2026, Incentive (₹): Download Excel, and what every slab and condition would pay)

The owner committed batch 31 as `76e8d18` (19-Oct-2026, 06:38 IST by the commit's own date). On 22-Oct-2026 the owner sent three messages about Sales → Incentive (₹). As of 22-Oct-2026, 12:40 IST, the batch is built, reviewed and checked: three browser fixtures pass (the new payout-excel-what-if, rso-incentive, payout-scoring-unavailable), three sample workbooks opened in Excel 16 on the owner's laptop with no repair (five sheets each), and the lead's own runs gave backend 2,032 tests / 1,721 pass / 0 fail / 311 skipped (PostgreSQL suites, no local cluster), web 1,018 / 1,018, build clean. It is not committed or published (`docs/deploy/PUBLISH_STEPS_2026-10-22.md`). [22-Oct-2026, afternoon: the owner committed this batch as `c618359` (12:57 IST by the commit's own date) and pushed it. At 13:05 the owner found it too hard to read; batch 33 replaces how the what-if is shown (D3, B1, B9, B10, B11) and shows it only while the month is running (D12).]

1. **10:30 IST,** as written, with three screenshots (the payout page, the CSV in Excel, Nimra's expanded row): **"Incenitve Se Jab m Download krta hu Muje Image 2 jesa data mil jata h yaha muje ek or sheet mil jaye jaha Image 3 dekho puri details bhi mil jaye. agar scoring h to scoing ke sath ye daymanic rhe as per incentive condections muje wese he report mile. Sathe he main yaha ye bhi chata hu ki incentive agar ye krloge to itna ho jayega page pr bhi or excel me bhi jo new sheet muje doge or haa abhi jese donload ho rha h wo to chiaye he chiaye."** (When I download from Incentive I get data like image 2; here I want one more sheet where, see image 3, the full details come too. If there is scoring, with scoring; it should be dynamic as per the incentive conditions, that is how I want the report. I also want here "if you do this, the incentive becomes this much", on the page and in the Excel's new sheet. And yes, the download as it is today I definitely still want.)
2. **10:50 IST,** as written: **"aap samjhe na m yaha ye bhi chata hu ki agar store 80% kr leta to is value pr kitna earn hota agar (5 pr ye mil rha h to 10 pr kitna milat 11 pr kitan  or ese har incentoive pr chiaye muje ui me bhi or excel me bhi sabhi condetions ko leke bs special tage jese mt krna haa agar usne bescha h to dikhn to rha h or report me abhi aa jaye sb joki already h"** (you understand: here I also want this: if the store had made 80%, how much would have been earned on this value; if at 5 this is paid, how much at 10, how much at 11; and like this on every incentive, on the screen and in the Excel, with every condition; just do not do it for things like special tags: if he sold one, it is already shown; and everything that is already there should come into the report now).
3. **11:05 IST,** asked by the lead who should see the ladder (choices: Super admin + Admin only / also managers / everyone, RSO too). The owner chose "Everyone, RSO too" and wrote, as written: **"EveryoneRSO too but ese nhi ki store taget he hamne jis jis ka incneotve dena h us uske incenive me jitne bhi slab h jitni bhi condetion h wo sab full fill hoti h to kitna banega incentive agar scoing active h to yaha scoing bhi aa jayegi. sabhi posibility ke sath or haa kal ko change hoto ye uske hisab se khud ko aduject krle. same muje excel me bhi chiaye samjhe"** (everyone, the RSO too, but not like that, not only the store target: for everyone we pay incentive to, in their incentive, all the slabs there are and all the conditions there are, if they are all fulfilled how much the incentive becomes; if scoring is active, scoring comes here too; with every possibility; and if it changes tomorrow, it should adjust itself to that. The same in the Excel, understood?).

No other question was asked. Rows marked "(lead, not asked)" were decided by the lead before the build began; no owner answer to them is on record.

| Topic | Decision |
|---|---|
| D1. Download CSV | **Unchanged, byte for byte** ("abhi jese download ho rha h wo to chahiye he chahiye"): the same columns, values, report block and file name. |
| D2. Download Excel | **A new button, "Download Excel",** beside "Download CSV" and shown whenever it is. It saves `incentive-<tab>-<month>.xlsx` with five sheets, in this order: **Report info** (the CSV's report block as Field / Value), **Payout** (exactly the CSV's columns and values), **Details** (every line of each person's expanded row, in the row's order and words), **Slab ladder** and **If conditions met**. The Details lines follow whatever the month's plan uses: showroom share or own target, Kitty cycles or monthly, the carry choice, conditions, scoring or not ("report me abhi aa jaye sb joki already h"). |
| D3. On the screen too | **The same figures on the expanded row** ("ui me bhi or excel me bhi"): under each condition's note, what that head would pay had the condition been met; a "Slab ladder" on each slab-based head; and an "If conditions met" card. |
| D4. Worked out on the server, on today's values | **"is value pr":** every figure is on the value the head is paid on today: own sale less special-tag sale, Kitty net or a cycle's Final Value, collection, and for staff the showroom's figures. (lead, not asked) The payout engine on the server works it out by running its own maths again with one change, because only the server has the plan's ladders and conditions, and an RSO login is never sent the plan. |
| D5. Every slab of every slab-based head | **"5 pr ye mil rha h to 10 pr kitna milat 11 pr kitan", "har incentoive pr", and at 11:05 every slab and every condition.** RSO: Diamond, Antique, Kitty (each cycle on its own) and Collection; staff: Sale, Diamond, Antique and Kitty. For every slab: its own rate on today's value; what the head and the whole incentive come to if that slab is reached, with today's conditions and again with every condition met; and, while the month or that Kitty cycle is running, the rupees to add to reach it and what it then pays. |
| D6. Each condition on its own | **"agar store 80% kr leta to is value pr kitna earn hota".** Every condition that works against the person today, and every up-condition not met, on its own: what each head and the whole incentive would be on today's values had it been met, and, while the month runs, how much the showroom or the person must add to meet it. A condition that gains nothing (a head already on its top slab) is still listed, with its ₹0. |
| D7. Everything fulfilled | **"With every possibility" (11:05).** Three figures for the person: every condition met; every head (and every Kitty cycle that has started) on its top slab with every condition met; and that again at the scorecard's best payout tier, when the month is scored. |
| D8. Scoring | **"If scoring is active, scoring comes here too" (11:05).** Every incentive figure is scored as the engine scores, and the scorecard's tiers are listed: the incentive on today's base at each payout tier. |
| D9. Special tags and Kitty on bill | **No what-if** ("bs special tage jese mt krna haa agar usne bescha h to dikhn to rha h"). Special-tag pay, the tag bonus and Kitty on bill's per-bill amounts are shown as today, nothing more. |
| D10. Who sees it | **Everyone who can see the row** (11:05, "everyone, the RSO too"): an RSO login its own row, a manager their showroom's people, an Admin and a Super admin everyone, on all four tabs (RSO, Showroom Manager, Floor Manager, Other Staff). The rows were already limited by role, and the what-if goes with the row. This knowingly shows an RSO the slab thresholds and rates of their own row's heads, which batch 27, D19 ("Haan, band karo") had closed by keeping the month's plan to a Super admin and an Admin. The plan itself, `GET /api/targets/incentive` and Set RSO Incentive, stays with those two. |
| D11. Nothing hard-coded | **"kal ko change ho to ye uske hisab se khud ko adjust kr le".** Every ladder, condition, head, Kitty cycle and scoring tier is read from the month's saved plan when the payout is worked out, and the page and the file show as many as arrive. A plan edit changes the what-if with no code change. The one exception is the staff rule "store sale below 80%", which is in the payout engine's code today, not in the plan (B8). |
| D12. Never in a finalized snapshot | (lead, not asked) The what-if is worked out on live figures only, for any month, past or running. Finalize does not store it, and the snapshot is exactly as before. A finalized month shows it only through "View live" (Admin, Super admin). |
| D13. Never a wrong figure | (lead, not asked) **No payout figure changes.** Before a row gets its what-if, the server works the row out again with nothing changed, and must get every head, every Kitty cycle, the base and the total back to the paisa, and the scorecard back to its score and payout %. A row that does not match gets **no what-if at all** rather than a wrong figure, and the server log gets one line per computation with the count of such rows (never names). |
| D14. The Excel is the screen | (lead, not asked) The file is built in the browser from the payout already on screen, the same data the CSV uses, so it always equals the screen. No new package: the app has its own small Excel writer, loaded only when "Download Excel" is first pressed. |

**Decided by the builder without asking.** None of them is an owner decision, and no answer to them is on record. The owner does not want to be asked about what a screen can set (batch 27, V6).

| Topic | What was built |
|---|---|
| B1. "₹ to add" only while it is running | The rupees to add, and what they then pay, show only while the month has started and not ended by the date in India, and for a Kitty cycle only while that cycle runs. A past month, a month not yet started and a Kitty cycle that has ended show the ladder and the if-reached figures, without "₹ to add". On 22 Oct October's P1 and P2 show none; P3 (21–31) does. |
| B2. "If reached" is at the slab's threshold | "If reached" puts the measure (ach % or share %) on that slab's own threshold, or keeps today's when today's already picks that slab. The value the head is paid on does not move. A slab that shares its threshold with a later one can never be reached, and its if-reached figures read "—". |
| B3. "All conditions met" on a slab is that head's own conditions | Kitty's conditions are month-level, so meeting them lifts every cycle. A condition whose measure has no target does not apply, so it is not counted as met. |
| B4. One measure is one number (after review) | The staff Sale head's slab and the rule "store sale below 80%" read the same store sale %; the RSO Collection head and Kitty's collection condition read the same collection %. So "if the store had made 80%" also puts the Sale head on its 80% slab, and meeting the collection condition moves the Collection slab. Likewise, meeting Diamond's store-sale condition also lifts Antique when Antique has the same condition. The first build moved only one of the two; review found the totals impossible, among them on the owner's own "agar store 80% kr leta", and it was fixed. |
| B5. Scoring | Rupees added are scored again, as the engine would: store sale counts in "Store Target", Kitty New Value in "Kitty Achievement In Value", and the RSO's collection in the App Payment Share base. A condition met, a slab reached and the three "everything" figures add no rupee, so they keep today's payout %; the best-tier figure uses the highest payout % in the tier list. A negative base is kept in full at every tier (owner 1-Oct-2026). The first build kept today's payout % for rupees added too; review found it and it was fixed. |
| B6. What an added sale is | An ordinary sale, not on a special tag or a tag-bonus tag, so special pay and the tag-bonus base do not grow. An RSO's added Diamond or Antique is also a sale of their showroom (both showrooms together for an RSO who moved): the category sale and the total sale both grow, so the share and every store condition are read again. Added Kitty New Value raises the gross and the net (a new enrolment), per cycle, or for the month with one period. A staff "Sale" figure assumes the showroom sells more of other categories, so its Diamond and Antique shares fall; the incentive figure shows that. |
| B7. Kitty cycles on the carry choice | "If reached" picks the slab with a New Value that reaches it; the Final Value the cycle is paid on does not move. A cycle below zero has no "At this rate" ("—"), and a cycle that has not started shows "—" everywhere (batch 30, D4). |
| B8. The staff 80% rule | It is the one fixed number: it is in `computeStaffPayout`'s own code, not in the plan, as it is today. Its line is listed where Diamond or Antique reached a slab. |
| B9. The page | Under a condition's note ("Store sale was below 80% → slab down"), one line for that head, e.g. "If store sale had reached 80%: ₹1,358 → ₹1,629 · MMK needs ₹45,00,000 more" (the rupees needed only while the month runs). Only a condition working against the person today gets such a line, matched on its exact threshold; an up-condition not met is in the card. "Slab ladder" opens under each slab-based head like "Bill-wise list" (built only while open): Slab, Needs, Rate, At this rate, If reached, "If reached, all conditions met" (only where it differs somewhere on that head) and Today ("paid today", "reached (−1 slab)", "add ₹… → pays ₹… · incentive ₹…"). A Kitty month with cycles has one table per cycle, titled like "P1 · 1–10 Oct · Final Value ₹99,000", the tables lined up column for column. The "If conditions met" card comes after the heads and before scoring. On a phone (up to 767 px) each slab stacks into a small block. |
| B10. The words | When a condition moves the slab paid, "If reached" names it ("pays ₹1,358 at Slab 2 (0.25%)"). A gain is said in words ("+₹3,141"); colour only sits on top. A tag bonus or a cut that moves is named ("tag bonus ₹450 → ₹900", "cut ₹500 → ₹0"). A flat ₹ slab is never written as a %. A missing figure is "—", never ₹0. A scored row's result also gives the figure before scoring. |
| B11. The sheets | Details carries every line the page shows, the "If … had reached" line under each condition's note included, but not the ladder or the card, which have their own sheets. Slab ladder ends each person with the scoring tiers ("Scoring payout"). Where no row has a what-if, the last two sheets say why: for a finalized month an Admin reads "Worked out on live figures only: use View live on the page.", everyone else "Worked out on live figures only, and this month is finalized." |
| B12. Finalize | Finalize does not work out the what-if at all (it would not be stored), so it costs Finalize nothing. |
| B13. The self-check's log lines | "[what-if] N row(s) did not reproduce the payout exactly and are shown without the what-if." when rows fail D13, and "[what-if] not worked out; the payout is unchanged: …" if the what-if fails for the whole computation. The payout is sent as before in both cases. |

**Found while building and left for the owner (not changed).**

1. **An RSO now reads their own slab thresholds and rates** (D10), on the page and in their own Excel. This is the owner's 11:05 answer; it is listed because it reopens what batch 27, D19 closed.
2. **The payout read is bigger.** For 200 RSOs it is about 2.3 MB before compression against 0.4 MB, about 160 KB after the compression the server already applies, and about 30 ms more on the server. The page reads it every 10 minutes. Sending the what-if only when a row is opened or the Excel is built would need a change to the server's route and the page; it was not done.
3. **A finalized month shows no ladder** and no if-met lines, except to an Admin or a Super admin through "View live" (D12). Once October is finalized, RSOs see October without them.
4. **The staff 80% rule is in the code** (B8). Changing that rule is a code change, as it is today.
5. **"At this rate" and "If reached" can differ on the same slab.** "At this rate" is the slab's own rate on today's value, ignoring conditions, as asked ("10 pr kitna"); "If reached" applies today's conditions, so under a slab down it pays the slab below. Both are on screen side by side.
6. **A page opened before the publish** has no "Download Excel", ladder or if-met lines until it is refreshed. The installed Android app has none until a new APK is installed.
7. **There is still no local PostgreSQL server.** The database halves of the payout tests skip in the normal run and were not run for this batch.

**Still open after this batch.**

- **The builder's decisions B1 to B13.** No owner answer to them is on record. B4 and B5 (how a met condition and added rupees move other figures) reach furthest beyond the messages.
- **The browser check, the Excel check on the owner's laptop and the lead's final runs** (rows 4, 6 and 8 of `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md`).
- **Real data.** Nothing was checked on real data. The first real check is after the publish (`docs/deploy/PUBLISH_STEPS_2026-10-22.md`, "Publish ke baad").
- **Everything listed as still open after batches 27 to 31** stays open.

Tested locally on 22-Oct-2026, on invented data, before the lead's final runs:
- the whole backend suite: 2032 tests, 1721 pass, 0 fail, 311 skipped because there is no local PostgreSQL; the new `incentiveWhatIf.test.js` has 27 tests, 26 pass and 1 skipped (it writes a sample file only when asked to);
- **no payout figure changed:** with the what-if taken out, the payouts of 312 engine runs (among them a 200-RSO month with RSOs who moved, special tags and carried Kitty cycles, and a finalized month) are identical to those of the engine of `b4a6a69`, the last version without the what-if;
- about 2,600 what-if figures were checked against the real engine run with the same change. After the fixes of B4 and B5 they agree to the paisa; the few checks that still differ assumed the middle of a slab (B2) or worked each head out on its own, without B4;
- an RSO login receives only its own row's what-if, and a manager only their showroom's;
- the web tests: 1018 of 1018, with the CSV checked byte for byte against the released one on 8 kinds of month;
- the web build;
- Excel files from the new writer opened in Excel 16 on the laptop with no repair message, and read back cleanly with SheetJS.

Three reviewers tried to break the server figures, the Excel writer and the page. Their findings were fixed (B4, B5, a capital `_X0041_` that another reader turned into "A", a condition line shown under the wrong condition, "use View live" told to people who have no such button, and Kitty cycle tables not lined up), except the size of the payout read (found item 2). No database change, no migration. Nothing was deployed by the AI. The lead's final runs are recorded in `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md`.

## Thirty-third batch (22-Oct-2026, 13:05–13:40, Incentive (₹): the what-if made simple)

The owner committed batch 32 as `c618359` (12:57 IST by the commit's own date) and pushed it to `main` and `backup/2026-09-21-erp-rebuild`; whether it is on the server is not recorded here. Eight minutes later the owner wrote that the new Excel and the new lines on the page are too hard to understand. The lead showed a simpler design and asked two questions; the rules below were written at 13:40 and built on top of `c618359`. As of 22-Oct-2026, about 14:30 IST, the round is built and reviewed. The browser check, the Excel check on the owner's laptop and the lead's final runs are recorded in `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md` ("Round 2"). It is not committed or published (`docs/deploy/PUBLISH_STEPS_2026-10-22b.md`). [22-Oct-2026, afternoon: the owner committed this batch as `5211545` (14:48 IST by the commit's own date), pushed it to `main` and `backup/2026-09-21-erp-rebuild` and published it: at 14:55 the owner sent a screenshot of its Details sheet from a real October file. In the same message the owner called that Excel a jumble; batch 34 replaces its Details and Slab table sheets (D9) with one sheet per head. The page of this batch is unchanged.]

The owner's four messages, and the one answer, in order:

1. **13:05,** as written: **"BHAI EXCEL WALI REPORT OR UI SAMJHNA BHUT HE NUSHKIL HO EK 10TH CLASS KA BACHA BHI SAMJH JAYE ESA BNAO"** (Brother, the Excel report and the screen are very hard to understand; make it so that even a 10th-class student understands it.)
2. **13:15,** asked in which language (Hinglish / Simple English / Hindi), after being shown this design of Nimra's Diamond line, the box under the heads and the first new sheet: **Simple English.**
```
Diamond                            ₹1,358
Your Diamond sale: ₹5,43,017
You get 0.25% now
(store sale below 80%, so 1 slab down)

  Slab     On this sale
  0.20%    ₹1,086
  0.25%    ₹1,358  ← you get this now
  0.30%    ₹1,629  ← if store sale was 80%
  0.35%    ₹1,901  (top slab)

Next slab: sell ₹23,52,475 more Diamond
→ Diamond pays ₹8,686

What you could get            Incentive
Now                           ₹36,071
If store sale was 80%         ₹39,212  (+₹3,141)
If collection was 75%         ₹40,136  (+₹4,065)
If both were met              ₹43,277  (+₹7,206)
If every head at top slab     ₹46,418  (+₹10,347)

Name  | Now    | Store 80% | Collection 75% | Both met | All top slab
Nimra | 36,071 | 39,212    | 40,136         | 43,277   | 46,418
```
3. **13:25,** as written: **"kitty wala bhi dikhao"** (show the Kitty one too). The lead showed two Kitty layouts.
4. **13:35,** chose the **one-table** layout and wrote: **"but agar cycle nikl gya to usko mt cherdo"** (but if a cycle has gone by, do not touch it).
5. **13:37,** as written: **"curnet opporchunaty ke base pr"** (on the basis of the current opportunity).

No other question was asked. Rows marked "(lead, not asked)" were decided by the lead before the build began; no owner answer to them is on record.

| Topic | Decision |
|---|---|
| D1. Simple English | **The owner's 13:15 choice.** Short sentences, the page's own words ("slab", "Final Value", "showroom share"), full rupees with Indian grouping (₹5,43,017), paise rounded to whole rupees on the screen. A thing still possible says "reaches" (not "was"), because of 13:37. |
| D2. One small table per head | **Each slab-based head** (Diamond, Antique, Collection, Kitty when the month has one cycle; staff: Sale, Diamond, Antique, Kitty) keeps its lines exactly as today and gets under them: what it is paid on ("Your Diamond sale: ₹5,43,017"), "You get 0.25% now (store sale below 80%, so 1 slab down)", a two-column table "Slab / On this sale" with one marker per row ("← you get this now", "← if store sale reaches 80%", "(top slab)"), and one line "Next slab: sell ₹23,52,475 more Diamond → Diamond pays ₹8,686" (or "You are on the top slab."). This replaces batch 32's "If store sale had reached 80%: …" line under a condition's note and the "Slab ladder" table (D3, B9, B10). |
| D3. Kitty: one table, the running cycle only | **13:35, the one-table layout.** The P1 / P2 / P3 lines stay exactly as today. Only the cycle that is running gets a table, because its value is still being built: "P3 · 21–31 Oct · running · Final Value so far ₹0", then Slab, On this Kitty, Add more Kitty, Then P3 pays. |
| D4. A cycle that is over is not touched | **"agar cycle nikl gya to usko mt cherdo".** A cycle that is over gets no table and one line: "P1 and P2 are over, so they stay as they are." A cycle not started gets "P3 starts 21 Oct.". "If every head reaches its top slab" (and "Top slab everywhere + best score") puts only the running cycle and the month-level heads on their top slab; a cycle that is over keeps the slab it reached, and a cycle not started stays as it is. On invented data: a row whose P1 ended on its 5% slab now reads ₹37,918 there instead of ₹39,318 (batch 32 had moved P1 to 10%); Nimra's ₹46,418 is unchanged, because her P1 and P2 had already reached the top slab. |
| D5. Current opportunity only | **"curnet opporchunaty ke base pr".** The what-if is shown only while the month is running, by the date in India. A month that is over shows none, on the page and in the Excel, whose two what-if sheets read "This month is over, so there is nothing more to reach." "View live" on such a month shows none either. This replaces batch 32's D12 ("for any month, past or running") and B1. |
| D6. Kept on purpose: a month-level condition still lifts the cycles that are over | (lead, not asked) **Money truth.** A month-level condition (collection 75%, store sale 80%, showroom Kitty …) is still a current opportunity, and under today's payout rule it re-prices every cycle of the month, the ones that are over too: the engine applies the month's slab shift to every cycle. So "If collection reaches 75%" stays exactly what the payout would pay (+₹4,065 on Nimra's row, all of it from P1 and P2), with one plain sentence under it: "P1 and P2 also go up: collection is checked on the whole month." Leaving P1 and P2 out would show a figure the payout would never pay. This is the only way a cycle that is over still moves in the what-if, and only because the payout itself moves it. |
| D7. One box: "What you could get" | **After the heads, before scoring,** only when it has a line besides "Now": Now; one line per condition, "If store sale reaches 80%" with its gain "(+₹3,141)" and one line of what is needed ("MMK needs ₹99,55,570 more sale." / "You need ₹75,000 more collection."); "If both are met" (2 conditions) or "If all 3 are met"; "If every head reaches its top slab"; each scoring tier above today's, "If score reaches 101% (payout 110%)"; "Top slab everywhere + best score". This replaces batch 32's "If conditions met" card. |
| D8. The hard parts removed | No "If reached" or "If reached, all conditions met" columns, no "pays ₹X at Slab Y" phrases, no long notes. One note only: "Figures use today's sales. Special tags and Kitty on bill are paid as shown." |
| D9. The Excel | Five sheets, in this order: **Report info**, **Payout** (= the CSV, unchanged), **Details** (batch 32's, without the "If … had reached" lines), **What you could get** (one row per person: Emp Code, Name, Showroom, Now, then one column per line of the box, whole rupees; the note and "As of 22 Oct 2026" on top) and **Slab table** (Emp Code, Name, Showroom, Head, Cycle, Slab, On today's value, Note, Add more to reach, Then pays; every slab of a month-level head, and for Kitty the running cycle's slabs only). They replace "Slab ladder" and "If conditions met". |
| D10. What does not change | (lead, not asked) Every payout figure and "Download CSV", byte for byte. Who sees it (batch 32, D10), nothing hard-coded (D11), never in a finalized snapshot, the self-check that withholds a row's what-if rather than show a wrong figure (D13), and the Excel built in the browser from the screen's data (D14). |

**Decided by the builders without asking.** None of them is an owner decision, and no answer to them is on record.

| Topic | What was built |
|---|---|
| B1. A month that has not begun | Treated like a month that is over: no what-if. The month filter offers no later month; opened by a link, its Excel reads "Not worked out for this payout. Refresh to try again.", because the "month is over" sentence is chosen only for a month before the current one. |
| B2. A fault in a month not running | Nothing is worked out, so nothing is logged. In a running month a fault still gives the one "[what-if] not worked out; the payout is unchanged: …" line and no what-if, as in batch 32. |
| B3. The data the page gets | Same shape as batch 32. `running` stays and is now always true when the what-if is there. |
| B4. A "Next slab" figure that is itself one slab down (after review) | Under a condition that moves the slab down, the pay after adding is one slab lower too: ₹8,686 is 0.3% of ₹28,95,492, not 0.35%. Review found that "Next slab: … → Diamond pays ₹8,686" reads two ways. The line now ends "→ Diamond pays ₹8,686 at 0.3% (store sale below 80%, so 1 slab down)"; Kitty adds one line under the table, "Collection is below 75%, so P3 pays 1 slab down.", or "₹600 at 3%" in a cell when only some rows are down; the Slab table's Note reads "Top slab · Then pays at 0.3% (store sale below 80%, so 1 slab down)". The words are added only when one slab's rate gives the server's figure. It names a rate, not a slab number, but it is longer than D8 asked. |
| B5. Cycles that are over, when a condition can still lift them (after review) | The page said "P1 and P2 … stay as they are" while the box on the same row said they go up (D6). In that case the Kitty lines now read "P1 and P2 are over, so more Kitty does not change them." and "If collection reaches 75%, P1 and P2 also go up."; with no such condition, "they stay as they are" as designed. |
| B6. Words the design did not have | Staff Kitty: "On the store's Kitty" and "Next slab: {Showroom} adds ₹X more Kitty". A value of an unknown kind: "{Head} value: ₹X". A negative value: "Below zero, so no slab pays now". "(…, so 1 slab down)" only when the slab paid really moved. |
| B7. Gains in whole rupees | A gain is the rounded figure less the rounded Now, so the box adds up on the screen. A loss reads "(−₹1,761)", with no colour. |
| B8. No score lines on a negative incentive | A negative incentive is kept in full at every score (owner 1-Oct-2026), so every tier would equal Now. |
| B9. Excel columns and empty rows | Columns are grouped by kind: conditions in the order first met, all met, top slab, scoring tiers by score %, best. A person with no what-if among others has one row "Not worked out for this person." in both sheets; "No head on this RSO payout has slabs." when none has slabs. The Slab table also carries the note and "As of" on top. |
| B10. Month over before finalized | A month that is over and finalized reads "This month is over, so there is nothing more to reach.", for an Admin too. A month that is over shows nothing new on the page; that sentence is only in the Excel. |
| B11. Phone | The slab table fills the card and its figure columns shrink to their figures, so Nimra's markers stay on one line at 360 px. Below 600 px the running Kitty table stacks one line per slab: "5% · ₹0 · add ₹20,500 → P3 pays ₹615". |

**Found while building and left for the owner (not changed).**

1. **Two lines still wrap on a narrow phone (360–375 px):** the staff marker "← if store sale reaches 80% (top slab)" and the stacked top Kitty line. The amounts do not move, but that row is taller than the others (the owner's rule: rows the same height). A full fix needs shorter phone words.
2. **"Next slab … at 0.3% (store sale below 80%, so 1 slab down)"** (B4) is longer than the design. Without it the figure reads as if it were the top slab's.
3. **A month that has not begun** (B1) says "Not worked out … Refresh to try again." in its Excel, which is true but not the reason.
4. **Batch 32's found items, as they now stand:** an RSO still reads their own slab thresholds and rates (item 1). The bigger payout read (item 2) is now only for the running month; a month that is over is read at its old size. Once October is over, nobody sees its what-if, "View live" included (item 3 now applies to everyone).

**Still open after this batch.**

- **The builders' decisions B1 to B11.** No owner answer to them is on record. B4 and B5 changed the design's words after review.
- **The browser check, the Excel check on the owner's laptop and the lead's final runs** ("Round 2" in `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md`). The browser test was rewritten to this round's words and had not been run when this was written.
- **Real data.** Nothing was checked on real data. The first real check is after the publish (`docs/deploy/PUBLISH_STEPS_2026-10-22b.md`, "Publish ke baad").
- **Everything listed as still open after batches 27 to 32** stays open.

Tested locally on 22-Oct-2026, on invented data, before the lead's final runs:
- `incentiveWhatIf.test.js` 29 of 29 (with the sample file written), `otherStaffRole.test.js` 13 of 13, `rsoIncentiveMath.test.js` 58 pass and 28 skipped because there is no local PostgreSQL;
- **no payout figure changed:** the payouts-unchanged test still compares with the engine of `b4a6a69`, the last version without the what-if; compared with `c618359`, every payout and every what-if figure except the two top-slab figures is identical;
- the top-slab and best-score figures checked against the real engine to the paisa in 9 hand-built cases and 150 seeded Kitty-cycle cases (2 or 3 cycles, all three negative choices, dates in every cycle);
- the web tests: 1,022 of 1,022, with the CSV checked byte for byte against `b4a6a69`'s on 10 kinds of month;
- the web build.

Two reviewers tried to break it. The server review found nothing. The page review found five things: the browser test still on batch 32's words, B4, B5, the phone wraps (fixed in part, item 1 above) and two jargon lines in the Excel ("re-checked to the paisa", "slab-based"), now plain. No database change, no migration. Nothing was deployed by the AI.

## Thirty-fourth batch (22-Oct-2026, 14:55–15:00, Incentive (₹): the Excel, one sheet per head)

The owner committed batch 33 as `5211545` (14:48 IST by the commit's own date), pushed it to `main` and `backup/2026-09-21-erp-rebuild` and published it: it is live, and at 14:55 the owner downloaded a real October file from it. The lead showed a preview of one sheet per head; the owner approved it at 15:00, and the rules below were written then and built on top of `5211545`. **Only the Excel changes.** The page, the server, every payout figure and "Download CSV" stay as they are. As of 22-Oct-2026, about 15:50 IST, the round is built, reviewed and fixed. The browser test, the Excel check on the owner's laptop and the lead's final runs are recorded in `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md` ("Round 3"). It is not committed or published (`docs/deploy/PUBLISH_STEPS_2026-10-22c.md`).

The owner's two messages, in order:

1. **14:55,** with a screenshot of the live Details sheet (long "Line" / "Detail" text such as "showroom share 7.93% (Diamond ₹75,33,345 of total sale ₹9,49,62,207) · own sale ₹5,43,017 · slab ₹1,358 @0.25%"), as written: **"excel me kuch samjh he nhi aa rha h yaar Muje Diamond, PJWS, Kitty ka alag alag sheet bna do yaar samjh he nhi aa rha h colon wise chaiye muje or easy to understand chaiye target ach posibilty ke sath abhi gichpich hui h"** (Nothing in the Excel makes sense; make me separate sheets for Diamond, PJWS and Kitty; I want it column-wise and easy to understand, with target, achievement and possibility; right now it is a jumble.)
2. **15:00,** shown a preview of this design, as written: **"Aisa banao, purani 2 sheet hata do"** (Make it like this; remove the old 2 sheets), that is, Details and Slab table.

Rows marked "(lead, not asked)" were written by the lead into the design; no owner answer to them is on record.

| Topic | Decision |
|---|---|
| D1. Only the Excel | (lead, not asked) **The page, the server, every payout figure and "Download CSV" do not change.** In the Excel, Report info (except its "Sheets" line), Payout (= the CSV, cell for cell) and What you could get (batch 33, D9) are exactly as in `5211545`. |
| D2. One sheet per head | **"Diamond, PJWS, Kitty ka alag alag sheet".** Sheets, in this order. RSO tab: **Report info · Payout · Diamond · Antique - PJWS · Kitty · Collection · Kitty on bill · Scoring · What you could get.** Staff tabs (Showroom Manager, Floor Manager, Other Staff): **Report info · Payout · Sale · Diamond · Antique - PJWS · Kitty · Scoring · What you could get.** A head's sheet is written only when someone in the download has that head, Scoring only when someone is scored. Special tags (other) get no sheet: they are in Payout and paid as shown (batch 32, D9). Report info's "Sheets" line lists the sheets written. |
| D3. Details and Slab table removed | **"purani 2 sheet hata do".** This replaces batch 33, D9 (Details and Slab table) and with it batch 32, D2's Details sheet. |
| D4. Column-wise: target, achievement, possibility | **"colon wise", "target ach posibilty ke sath".** One row per person, in the payout's order, and one thing per column. Each head sheet starts with Emp Code · Name · Showroom, then what the head is measured on (Target · Achieved · Ach %, or for a showroom-share head Showroom {Head} sale · Showroom total sale · Showroom share % · Own sale), then **Condition** ("Store sale below 80% → 1 slab down"), **Slab now**, the pay, and **{Head} incentive (₹)**, which equals that head's column on the Payout sheet. Then the possibility columns: **At {rate} (₹)** for every slab of the ladder, on today's value; **If {condition} reaches {t}% (₹)** for each condition; **Next slab: sell more (₹)** and **Next slab: you get (₹)**, the same next slab the page shows. |
| D5. Kitty | Month target · New Value · Ach % · Net · Condition, then each cycle's own group of columns, as many cycles as the month has: **P1 Target · P1 New Value · P1 PreMature · P1 Old Cycle Premature · P1 Final Value** (carry months; **P1 Net** on the other choices) **· P1 Slab · P1 Pays**, then P2, P3. Then Kitty incentive. Possibility columns only for the **running** cycle (batch 33, D4: "agar cycle nikl gya to usko mt cherdo"), e.g. "P3 next slab: add Kitty (₹)" and "P3 next slab: you get (₹)". A month with one cycle has Slab now · Kitty pay · **Cut** · Kitty incentive, so a cut shows in its own column (Mansi sharma's live row: pay ₹960, cut ₹100). |
| D6. Kitty on bill | **One row per bill.** Bill no · Bill showroom · Date · Bill (₹), then the month's measure columns (by upsell %: SLS · Upsell %; by multiple: SLS · Times; by Kitty share: Kitty · Kitty share %), then Paid as · RSOs on bill · Your share (₹) with paise kept. A person with more bills than listed gets one row "+ N more bills". |
| D7. Scoring | Score % · Payout % · Base incentive · Final incentive, then for each parameter its actual, target, ach %, weight and score (and "set by admin" when someone has a typed score), then **If score reaches {x}% (payout {y}%) (₹)** for each tier above that person's today. |
| D8. Easy to read | (lead, not asked) **"easy to understand chaiye".** Short headers. Numbers stay numbers: rupees whole like the Payout sheet (Kitty on bill keeps paise), a % as a number with "%" in the header, a slab as text ("0.25%", or "₹2,000" for a flat slab). A figure that does not apply or is not known is blank, never ₹0. The header row and Emp Code · Name · Showroom stay in place while scrolling. At most one short row above the header, only where a sheet needs to say why something is blank. |
| D9. A person without the head | (lead, not asked) **Left out of that head's sheet.** The Payout sheet still lists everyone. |
| D10. Nothing hard-coded | **As in batch 32, D11 ("kal ko change ho to …").** The count of slab, cycle, condition, parameter and tier columns comes from the data of the download, so a plan edit changes the columns with no code change. |

**Decided by the builders without asking.** None of them is an owner decision, and no answer to them is on record.

| Topic | What was built |
|---|---|
| B1. "Antique - PJWS" | Excel does not allow "/" in a sheet name, so the sheet is "Antique - PJWS", and the "Sheets" line uses the same name. The columns inside keep "Antique / PJWS". |
| B2. What "If {condition} reaches" shows (after review) | The head's incentive then: today's head plus that condition's change (slab pay, cut, tag bonus), on every head sheet, Kitty included; today's head where the condition does not move that head. The first build showed only the slab pay on Diamond and Antique, which read lower than today's incentive for anyone with a tag bonus or special tags. "Next slab: you get" stays the slab pay then, as the page's "Diamond pays ₹8,686". |
| B3. Rounding (after review) | Each head's incentive, the base and the final incentive are rounded like the Payout sheet, so the two sheets agree. Other figures are rounded like the page. A head's parts (Slab pay + Tag bonus + Special tags; Kitty pay + Cut; each cycle's Pays) stay whole rupees when they add up to the head, and keep paise for a person whose whole rupees would miss it by ₹1. |
| B4. Columns the design did not list | "Pn Ach %" in each cycle (it picks the cycle's slab). On Diamond and Antique, "Special tag sale (₹)" and "Slab paid on (₹)" (the page's "Your Diamond sale"), each only when it differs for someone, because the slabs are paid on the own sale less the special-tag sale. "Next slab: paid at" ("0.3% (1 slab down)") between "sell more" and "you get", the same words the page added in batch 33, B4. On Kitty a "Note" column for "Period data syncing: monthly figure for now" or "Period net ₹X ≠ month net ₹Y: check before finalizing", which were only in the removed Details sheet. Each was added after review. |
| B5. Kitty cycles | PreMature only on carry months (the other months do not send it, and it is not worked out by subtraction). A cycle not started keeps its Target, the rest blank, Slab "Starts 21 Oct". A cut is a minus number, so Kitty pay + Cut = Kitty incentive. A negative cycle's Slab reads "Carried to P2", "Not carried (month ends)", "Cut 10%", "Cut 2.5% (P1 slab)" or "No slab". |
| B6. Slab now (after review) | A flat slab reads "₹2,000" (the first build wrote "2000%" for an RSO in a month that is over or finalized). Collection and one-cycle Kitty carry no slab of their own, so with no what-if (a month that is over, a finalized month) their slab is not known: the column is left out when nobody's is known, and reads "Not known" beside people whose slab is known. |
| B7. Condition words | Conditions on one side are joined with one slab count, because the engine applies only the strongest: "Store sale below 80% · Showroom Kitty below 75% → 1 slab down". Always a column on Diamond, Antique and Kitty; on the other sheets only when someone has a condition. |
| B8. When there is no possibility | With no what-if for anyone, a head sheet has no possibility columns (only the ladder can name them) and one row above the header: "This month is over, so there are no possibility columns."; for a finalized month "Possibility columns are worked out on live figures only: use View live on the page." (Admin, Super admin) or "… only, and this month is finalized." (everyone else); "The scorecard could not be read, so no possibility is worked out. Refresh to try again."; otherwise "Possibility columns are not worked out for this payout. Refresh to try again.". Some people with and some without: "Blank possibility columns: not worked out for that person.". Kitty on bill with no bill: "No bill qualified this month.". Scoring with an unreadable scorecard: "Scorecard could not be read, so the payout is on hold. Refresh to try again." and no rows. |
| B9. Small choices | Staff "Store total sale" is the store sale of the row's Sale head (the figure the engine divides by), blank without a Sale head. Kitty on bill: "RSOs on bill" is 1 when the engine names no split; the date is text, "3 Oct 2026"; the bill reads "MRP (₹)" in a month measured on MRP. The scoring rupee target is base × target % ÷ 100, as the panel shows. A head the page does not know gets a plain sheet (Target · Achieved · Ach % · Slab now · incentive · possibility). |
| B10. Freeze | The Excel writer can now freeze columns too, written the way Excel saves a frozen pane; a sheet without it is written byte for byte as before. Every head sheet freezes its header row(s) and Emp Code · Name · Showroom; Report info, Payout and What you could get keep their row freeze. |

**Found while building and left for the owner (not changed).**

1. **The page still reads "slab ₹2,000 @2000%"** on a flat RSO Diamond or Antique slab in its own head line. The Excel now says "₹2,000" (B6); the page was not part of this round.
2. **"Slab paid on (₹)" needs a live what-if,** so in a month that is over or finalized only "Special tag sale (₹)" shows.
3. **"If {condition} reaches" and "Next slab: you get" measure different things** (B2): the first is the whole head, the second the slab pay. They differ only for someone with a tag bonus or special tags.
4. **Batch 33's found items stay as they were;** this round does not touch the page or the server.

**Still open after this batch.**

- **The builders' decisions B1 to B10.** No owner answer to them is on record.
- **The browser test** `web/test/payout-excel-what-if.browser.mjs` expected Details and Slab table. The fixer wrote a corrected copy outside the repo, and at about 15:53 the test in the repo was rewritten to the new sheets; its browser run is recorded in the progress file ("Round 3"). Four comments still name the old sheets (`RsoIncentivePayout.jsx`, near lines 95, 293, 398 and 1065 as of 15:55, and the top of `xlsxWriter.js`); they change nothing on screen or in the file.
- **The Excel check on the owner's laptop and the lead's final runs** ("Round 3" in `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md`).
- **Real data.** Nothing was checked on real data. The first real check is after the publish (`docs/deploy/PUBLISH_STEPS_2026-10-22c.md`, "Publish ke baad").
- **Everything listed as still open after batches 27 to 33** stays open.

Tested locally on 22-Oct-2026, on invented data, before the lead's final runs:
- the web tests: 1,031 of 1,031 after the fixes (1,027 of 1,027 before them); the workbook and Excel-writer tests 55 of 55, with the files read back by SheetJS;
- the web build;
- the CSV: its code (`targetEditorModel.js`, `csv.js`) is identical to `5211545`, and the byte-for-byte CSV test is kept;
- Payout, What you could get and Report info (except its "Sheets" line) cell for cell as `5211545` writes them, on 7 test payouts (among them live, staff, month over, finalized and scorecard unread);
- against the page, on 4 sets of test data: the "At …" columns, "Slab now" and both "Next slab" figures equal the page's slab table, "You get … now" and Next slab line; the running Kitty cycle's next slab equals the page's (₹20,500 → ₹615).

One reviewer tried to break it and found eight things. Seven were fixed (B2, B3, B4, B6), and the eighth is the browser test above, which sits in a file the fixer was not given. The server, the page and the database were not changed. Nothing was deployed by the AI.
