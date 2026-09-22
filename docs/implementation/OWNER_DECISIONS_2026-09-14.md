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
