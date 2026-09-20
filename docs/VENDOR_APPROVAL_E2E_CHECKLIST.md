# Vendor Approval Workflow — E2E Manual Test Checklist

Comprehensive manual smoke for the new submit → review → approve / reject /
delete pipeline. Each step must pass before this build is signed off for
production.

## Prerequisites

Open **3 browser windows / sessions** (preferably 3 different profiles so
cookies / localStorage don't bleed):

- **Window A** — logged in as a **vendor** account
- **Window B** — logged in as an **inventory** user (or `manager`)
- **Window C** — logged in as an **admin** / **super_admin**

All 3 windows should have the sidebar visible. Keep the browser DevTools
**Network** tab open in at least one window so you can confirm the SSE
stream stays connected. Each window connects in two steps:

1. It first sends `POST /api/events/ticket` with the `Authorization: Bearer …`
   header and gets back a short-lived ticket (`{ ticket, expires_in: 60 }`).
2. It then opens `GET /api/events/stream?ticket=…`, which stays in pending
   state with `text/event-stream` content-type while the stream is connected.

If the stream never connects, look first for a missing or failed ticket
`POST` (for example a 401 or a network error): without a ticket the window
never opens the stream at all.

---

## Test 1 — Single product approval flow

- [ ] **A**: Go to "My Products" → click **+ New Product** → fill form
      (Design Code, Name, master category Gold Plain, Gross 10, Net 9.5,
      Stock 1) → **Save Draft**
- [ ] **A**: Product appears under the **Draft** tab; status pill = "Draft"
- [ ] **A**: Open the product → **Upload 1 photo** → photo thumbnail appears
- [ ] **A**: Click **Submit for Approval** → status flips to **Submitted** →
      product moves out of Draft tab into the **Submitted** tab; tab count
      Draft `N→N-1`, Submitted `M→M+1`
- [ ] **B**: Without refreshing — watch the sidebar. The **Approval Queue**
      badge increments **within ~2 seconds**. No page reload needed.
- [ ] **B**: Click **Approval Queue** → the new card is at the top of the
      list with vendor name, design code, and "submitted Xs ago"
- [ ] **B**: Click **Approve** on the card → card animates out (Framer
      Motion exit), KPI strip updates
- [ ] **A**: Without refreshing — within ~2s the product status flips from
      **Submitted** → **Approved**; a toast appears ("Approved by …")
- [ ] **A**: Open product timeline drawer → audit log shows
      `created → submitted → approved` rows with timestamps and the
      approver's name

## Test 2 — Reject flow with reason

- [ ] **A**: Create a 2nd product, upload a photo, submit → status
      `Submitted`
- [ ] **B**: Approval Queue badge increments → open queue → click
      **Reject** on this product
- [ ] **B**: ConfirmWithReasonDialog opens, **Confirm** button is disabled
      until reason is at least 3 chars; type a reason ("Photo too blurry,
      please reupload") → click **Reject**
- [ ] **A**: Product flips to **Rejected** tab within ~2s, toast appears
      with the reason text visible
- [ ] **A**: Open product → reason banner shows the admin's reject reason
- [ ] **A**: Edit the photo / details → click **Resubmit** → status flips
      back to **Submitted**
- [ ] **B**: Approval Queue receives it again → approve to close the loop

## Test 3 — Bulk submit

- [ ] **A**: In **Draft** tab, create 3 fresh products with photos, leave
      them as drafts
- [ ] **A**: Select all 3 via row checkboxes → **BulkActionBar** appears
      at the bottom with "3 selected"
- [ ] **A**: Click **Submit for Approval** in the bulk bar → confirmation
      dialog → confirm
- [ ] **A**: All 3 transition to **Submitted** in a single batch; counts
      update Draft −3, Submitted +3
- [ ] **B**: Approval Queue badge jumps by 3 within ~2s; queue page shows
      3 new cards at top

## Test 4 — Bulk approve

- [ ] **B**: Multi-select 2 cards in Approval Queue via checkboxes →
      BulkActionBar shows "2 selected"
- [ ] **B**: Click **Approve** in the bulk bar → confirm
- [ ] **B**: Both cards animate out; KPI strip + sidebar badge decrement
      by 2 within ~2s
- [ ] **A**: Both products move from **Submitted** → **Approved** without
      refresh; toast confirms

## Test 5 — Bulk reject with shared reason

- [ ] **A**: Submit 2 more products
- [ ] **B**: Multi-select both → bulk **Reject** → reason dialog ("Specs
      do not match brand standards") → confirm
- [ ] **B**: Both cards animate out; both flip to `rejected` in vendor view
      with the same reason captured

## Test 6 — Admin delete (soft)

- [ ] **C**: Open Approval Queue (or VendorProductReview catalog page)
- [ ] **C**: Confirm **Delete** button is visible (admins only — inventory
      role must NOT see it)
- [ ] **C**: Click **Delete** on an approved product → ConfirmWithReason
      dialog → reason ("Discontinued design") → confirm
- [ ] **C**: Product disappears from active lists
- [ ] **A**: Vendor sees the product flip to `Cancelled` in the cancelled
      tab (or hidden — depending on UI choice); reason banner shows the
      admin's note

## Test 7 — Active-order delete guard

- [ ] **C**: Find a vendor product that lives inside an active order
      (status `placed`, `confirmed`, `in_progress`, etc.)
- [ ] **C**: Try to delete it → expect a 409 error toast ("Product is part
      of active order …") — delete is BLOCKED

## Test 8 — Idempotency

- [ ] **B**: Try the bulk approve on a set that contains 1 already-approved
      product → expect graceful skip (no error toast, count reflects only
      the products that actually transitioned)
- [ ] **A**: Try to bulk-submit a set that includes a product already in
      `submitted` → expect skip with reason (UI surfaces "X skipped — see
      details") instead of an error

## Test 9 — Sidebar badges live across pages

- [ ] **B**: Navigate to a non-vendor page (e.g. Dashboard) → sidebar
      Approval Queue badge stays visible with current pending count
- [ ] **A**: Submit a new product
- [ ] **B**: Without changing pages — the badge increments within ~2s
- [ ] **A**: My Products tab counts (Pending / Approved / Rejected /
      Cancelled) auto-update via the same SSE stream — no manual refresh

## Test 10 — Bulk upload "Submit after import"

- [ ] **A**: My Products → **Bulk Upload** → drop the sample CSV
      (Download Template if needed) → on the import dialog enable the
      **Submit after import** checkbox → confirm
- [ ] **A**: All imported rows land directly in **Submitted** state (skip
      the Draft step). For rows without photos, they should fall back to
      Draft and a warning toast lists them.
- [ ] **B**: Approval Queue receives all the auto-submitted rows live

## Test 11 — Timeline drawer

- [ ] **A**: Open any product → click **Timeline / Activity** icon
- [ ] Drawer shows `<ProductActivityTimeline>` with rows for every
      `created`, `edited`, `submitted`, `approved`, `rejected`,
      `deleted_by_staff`, etc. — each row has actor name, role, time, and
      reason (if any)
- [ ] **B / C**: Same product opened in staff catalog page → same drawer
      renders the same audit trail

## Test 12 — SSE resilience

- [ ] **A**: Network DevTools → throttle to "Offline" for ~30 seconds →
      restore. Toast should not error; on reconnect, latest counts should
      sync back up.
- [ ] **A**: Reload the page → sidebar badges + tab counts hydrate
      correctly from `/api/vendor/products` (no flashing wrong counts).

## Test 13 — Dashboard tiles

- [ ] **A**: Open Vendor Dashboard → confirm **Pending**, **Rejected**,
      and **Activity** tiles render with **live pulse animation** when
      values change (e.g. an admin rejects → tile pulses + count
      increments within ~2s)

## Test 14 — Cross-page toast notifications (GlobalEventNotifier)

- [ ] **A**: Sit on the Vendor Dashboard (NOT My Products)
- [ ] **B**: Approve one of A's submitted products
- [ ] **A**: A toast appears on the dashboard within ~2s ("Product
      <name> approved") — proves global notifier works across routes

## Test 15 — Access control

- [ ] **A** (vendor): Try to visit `/vendors/approval-queue` directly →
      access denied / 403 / redirect
- [ ] **B** (inventory): Approval Queue page accessible; **Delete**
      buttons hidden / disabled on all cards
- [ ] **C** (admin): Approval Queue page accessible; **Delete** buttons
      visible and functional

---

## Sign-off

| # | Tester | Date | Pass / Fail | Notes |
|---|--------|------|-------------|-------|
|   |        |      |             |       |

Once all 15 tests are green in production, the workflow is live.
