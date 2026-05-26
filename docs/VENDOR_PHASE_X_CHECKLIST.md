# Vendor Workflow — Phase X Bug Fixes + Polish Checklist

Phases X1–X5 ship four changes that together close out the vendor catalog
+ orders polish round. This document is the manual-QA gate before
promoting to production.

## Setup

- Browser **A**: Vendor account (suggested: **Amit Diamonds id=1** —
  has a single allowed category `diamond-jewellery` so scope tests are
  unambiguous)
- Browser **B**: Admin / Super Admin account (separate session, NOT
  another tab in Browser A — we need two independent SSE channels)
- Both browsers on the same backend (`pm2 logs sunaar-erp-api` tailing
  for live event verification)

---

## Test 1 — Product Name dropdown (X1: stuck-on-"Loading…" bug fix)

- [ ] **A** opens `/vendor/products` → clicks **Add Product**
- [ ] **A** picks Main Category **Diamond Jewellery** → Product Name
      dropdown shows **"Loading master list…"** then loads within 2 s
- [ ] **A** opens the dropdown → sees ≥20 UPPERCASE names
- [ ] **A** types **RING** → list filters to RING-related names
- [ ] **A** picks a name → field accepts it, no errors
- [ ] **A** changes Main Category to a different slug → Product Name
      clears and a new master list loads
- [ ] **A** changes Main Category back to **Diamond Jewellery** → Product
      Name dropdown is **instant** (cache hit, no spinner)
- [ ] **A** closes drawer → reopens **Add Product** → first pick of
      Diamond Jewellery still cached (within the drawer lifetime)
- [ ] DevTools Network tab: confirm `/api/master/product-names?slug=…`
      fires **once per slug per drawer open**, not in a loop

> Regression target: prior to X1 the dropdown was stuck on "Loading
> master list…" forever because the `useEffect` dep array included a
> state-backed cache object, which re-fired the effect on every
> `setCache`. Fix is `useRef`-backed cache + deps `[categorySlug]` only.

---

## Test 2 — Multi-sheet XLSX template (X2)

- [ ] **A** opens `/vendor/products` → clicks **Bulk Upload** → clicks
      **Download Template**
- [ ] Downloaded file has extension `.xlsx` (NOT `.csv`)
- [ ] Open in Excel / LibreOffice → bottom tabs show **3 sheets**:
      `Products`, `Categories`, `Product Names`
- [ ] **Products** tab: 12 columns (Design Code, Product Name, Main
      Category, Gross Weight, Net Weight, Stock Pieces, Diamond Carat,
      Diamond Color, Diamond Clarity, Diamond Pieces, Color Stones
      Carat, Stone Weight) + one sample row per allowed category
- [ ] **Categories** tab: only lists the vendor's own allowed categories
      (Amit Diamonds → only "Diamond Jewellery", NOT all 4)
- [ ] **Product Names** tab: ≥10 UPPERCASE names tagged with the
      category, all valid in the master list
- [ ] Copy a name from the **Product Names** tab into a new row on the
      **Products** tab → upload → row accepted
- [ ] Type a fake name (e.g. `XYZ MADE UP RING`) → upload → row
      rejected with `"name" must be one of the master values`

---

## Test 3 — MyProducts visual polish (X3)

- [ ] **A** opens `/vendor/products` with at least 4 products in
      different statuses (draft / submitted / approved / rejected)
- [ ] Cards have a **1:1 photo** (square, not stretched)
- [ ] Hover a card → it **lifts** (subtle translateY), shadow deepens,
      gold border appears, photo zooms a touch
- [ ] Status overlay sits **top-right** of the photo with a frosted
      glass backdrop (readable on any photo)
- [ ] Each card has **one primary status-aware action** (e.g. Submit,
      Resubmit, Unpublish) and a tray of icon-only secondary actions
- [ ] Switch tabs (All / Draft / Submitted / Approved / Rejected) →
      empty tabs show a per-tab empty state (not the generic one)
- [ ] Tabs are **bold** with a **gold underline** on the active tab;
      count pills next to each tab are tone-coloured (red for rejected,
      green for approved, etc.)
- [ ] Enter bulk-select mode → click a few cards → each selected card
      gets a **gold ring** around its border
- [ ] Click **Add Product** → drawer is **wider** (~680 px) with **4
      grouped sections** (Identity, Weights, Diamond, Other)
- [ ] Refresh while loading → skeleton cards match the **real card
      layout** (square photo placeholder, status pill placeholder)

---

## Test 4 — Orders Received peek drawer (X4 — UI half)

- [ ] **A** opens `/vendor/orders` with at least one order in each of
      the states `sent_to_vendor`, `confirmed`, `rejected`, `completed`
- [ ] Cards use the new `vol-card` class (NOT the old EntityCard) —
      visually tighter, status pill prominent
- [ ] Click a card → a **540 px side drawer** opens (page does NOT
      navigate away)
- [ ] Drawer shows: header with order # + status, vendor block, items
      list with photos + qty, remarks blocks, **mini timeline** of
      status events, contextual action buttons
- [ ] For a `sent_to_vendor` order: drawer shows **Confirm** + **Reject**
      buttons; for `confirmed`: shows no destructive action; for
      `completed`: read-only
- [ ] Confirm in drawer → drawer updates without close, status pill
      flips to "Confirmed", timeline appends a new row
- [ ] Close drawer → list reflects the new status (no full reload
      needed)
- [ ] Drawer is keyboard-closable (Esc) and click-outside-closable

---

## Test 5 — Live order events across browsers (X4 — backend half)

- [ ] **A** (vendor) sits on `/vendor/orders`
- [ ] **B** (admin) sends a new order from `/orders/cart` → **A**
      receives a **toast** within ~2 s and the order appears in their
      list **without a manual refresh**
- [ ] **A**'s **sidebar badge** on "Orders Received" bumps by +1
- [ ] **A** opens the order in the peek drawer → clicks **Confirm**
- [ ] **B** receives a toast within ~2 s; the order on **B**'s screen
      flips to "Confirmed by Vendor" without refresh
- [ ] **B** clicks **Complete** → **A** sees the order flip to
      "Completed" + toast
- [ ] **A** receives no events for orders belonging to OTHER vendors
      (channel scoping correct)
- [ ] **B** with role `admin` / `super_admin` / `manager` /
      `branch_manager` all receive `staff:orders` events; users with
      other roles do NOT
- [ ] `pm2 logs sunaar-erp-api` shows the events being broadcast (one
      log line per transition: `order.sent_to_vendor`,
      `order.confirmed_by_vendor`, etc.)

---

## Test 6 — Sidebar badges live-updating

- [ ] **A** (vendor) on any page → "Orders Received" sidebar item has a
      badge with the count of pending orders
- [ ] **B** sends a new order → **A**'s badge bumps **without refresh**
- [ ] **A** confirms the order → badge decrements
- [ ] **B** (admin) on any page → "Orders" sidebar item has a badge
      with the count of orders awaiting their action
- [ ] **A** confirms an order → **B**'s badge updates accordingly
- [ ] Logging out / back in shows the correct steady-state badge value
      (not a stale cached count)

---

## Cross-cutting regression checks

- [ ] **Auth**: vendor account cannot read or mutate orders from a
      different vendor (try the API directly with a forged `vendor_id`)
- [ ] **Branch scope**: branch_manager cannot see orders from branches
      they don't own
- [ ] **Status guards**: an order in `completed` rejects further
      transitions with a 409
- [ ] **Refresh resilience**: hard-refresh both browsers mid-flow → SSE
      reconnects and live events resume within ~5 s
- [ ] **Browser back/forward**: navigating away and back to the orders
      page rebuilds the subscription cleanly (no duplicate toasts)

---

## Sign-off

| Test block | Pass | Notes |
|------------|------|-------|
| Test 1 — X1 dropdown |  |  |
| Test 2 — X2 template |  |  |
| Test 3 — X3 polish |  |  |
| Test 4 — X4 drawer |  |  |
| Test 5 — X4 live events |  |  |
| Test 6 — Sidebar badges |  |  |
| Cross-cutting |  |  |

Tester: ___________ &nbsp;&nbsp;&nbsp;&nbsp; Date: ___________
