# Vendor Categories + Master Names — Manual Test Checklist

> Smoke-run this after every deploy that touches `vendors.*`, the master
> catalog, or the vendor product flow. Aim for green on every line before
> handing off to users.

## Setup

- **Session A — Admin / Super Admin** (e.g. login as `admin@anvatrix.org`)
- **Session B — Vendor** (e.g. `amitdiamonds3@gmail.com` for vendor id=1)
- **Session C — Vendor with 0 categories** (create a throwaway via Session A first, or use a clean QA vendor)

Open both browsers side-by-side. All toasts / banners / dropdowns must
match the spec — no console errors.

---

## Test 1 — Admin: list page shows category chips

- [ ] A: Open `/vendors/list` → all vendor cards render
- [ ] A: Every vendor with assigned categories shows a row of category chips
      (one per slug, label like "Diamond Jewellery")
- [ ] A: Vendors with `main_categories = []` show the danger pill `No categories assigned`
- [ ] A: Toolbar shows a **Category** filter (multi-select or dropdown). Picking
      "Diamond Jewellery" narrows the grid to matching vendors only; clearing
      restores the full list

## Test 2 — Admin: assign categories on Edit

- [ ] A: Click **Edit** on Amit Diamonds → drawer opens
- [ ] A: Find the **Main Categories** field — multi-select chips showing
      "Diamond Jewellery" pre-selected
- [ ] A: Add "Gold Plain" → click **Save** → toast confirms success
- [ ] A: Reopen Edit → both `Diamond Jewellery` + `Gold Plain` selected
- [ ] A: List view card now shows both chips

## Test 3 — Admin: clear all categories warning

- [ ] A: Edit the same vendor → remove both categories → click **Save**
- [ ] A: A **confirm dialog** appears warning that the vendor will not be
      able to add products (or the empty-state banner shows inside the
      drawer before save)
- [ ] A: Cancel → form remains open, categories still empty (not yet saved)
- [ ] A: Reset to `Diamond Jewellery` only and save

## Test 4 — Admin: create new vendor with categories

- [ ] A: Click **New Vendor** → drawer opens
- [ ] A: Fill name/contact/email/mobile/password
- [ ] A: Pick two categories from the dropdown
- [ ] A: Save → toast → new vendor appears in list with the chosen chips

## Test 5 — Vendor with 0 categories: empty-state in My Products

- [ ] C: Login as the 0-cat vendor → open **My Products**
- [ ] C: A warning **banner** explains that no categories have been
      assigned yet and to contact admin
- [ ] C: The **+ Add Product** and **Bulk Upload** buttons are visibly
      disabled (greyed out + tooltip on hover explaining why)

## Test 6 — Vendor with 1 category: dropdown shows only that one

- [ ] B: Login as Amit Diamonds (1 category — Diamond Jewellery)
- [ ] B: Click **+ Add Product** → drawer opens
- [ ] B: **Main Category** dropdown contains only "Diamond Jewellery"
      (no Gold Plain / PJWS / Others)
- [ ] B: It is pre-selected (since only one option)

## Test 7 — Vendor with multiple categories: switching changes name list

- [ ] A: Add a second category to Amit Diamonds (e.g. Gold Plain), Save
- [ ] B: Refresh **My Products** → open Add Product
- [ ] B: **Main Category** dropdown now shows both Diamond Jewellery + Gold Plain
- [ ] B: Pick Diamond Jewellery → **Product Name** dropdown loads
      (searchable). It should show 15-30+ entries, all UPPERCASE
- [ ] B: Switch to Gold Plain → name dropdown refreshes to gold-plain names
- [ ] B: Switch back to Diamond Jewellery → name dropdown is instant
      (cached client-side)

## Test 8 — Vendor: product name searchable

- [ ] B: In the **Product Name** dropdown, type "ring" → list filters
      down to matching names (case-insensitive)
- [ ] B: Free-text typing that doesn't match any name should NOT allow
      submit (the field rejects non-master values, or the form shows an
      inline error on attempted save)
- [ ] B: Pick a valid name → save → product appears in **My Products**
      grid as Draft

## Test 9 — Vendor: backend validation error display

- [ ] B (or via API): Attempt to POST a product with a bogus name —
      simulate by clearing the dropdown selection client-side, or hand-
      crafted API call
- [ ] B: Inline error message includes the master-list example names
      ("Examples of valid names: BANGLE LADIES, FINGER RING LADIES, ...")
- [ ] B: Attempt to POST with a category NOT in the vendor's
      `main_categories` → error names the allowed categories explicitly

## Test 10 — Bulk template download is vendor-scoped

- [ ] B: My Products → **Download Template** (CSV)
- [ ] B: Open the CSV → header row + ONE sample row per allowed category
      (Amit Diamonds with 2 cats → 2 sample rows)
- [ ] B: After the sample rows: comment lines starting with `#` listing
      `Valid Main Category values` and `Valid Product Names for "Diamond Jewellery"`
- [ ] B: The product-name notes list 30 example names (semicolon-separated)
- [ ] A: Edit Amit Diamonds → keep only Diamond Jewellery → save
- [ ] B: Re-download template → now contains 1 sample row + 2 notes lines

## Test 11 — Bulk upload: per-row errors

- [ ] B: Build a CSV with 3 rows: one valid (`Diamond Jewellery` + a valid
      name), one with a disallowed category (`PJWS Jewellery`), one with
      a bogus product name
- [ ] B: Upload via **Bulk Upload** → modal/preview shows per-row results
- [ ] B: Row 1 = Success; Row 2 = error mentioning "not allowed for this
      vendor"; Row 3 = error mentioning "not in the master list"
- [ ] B: Confirm import (or dry-run mode) → only the valid row inserts

## Test 12 — Live updates (SSE) still fire

- [ ] B: Submit a draft product for review (with at least 1 photo)
- [ ] A: With the admin **Approval Queue** open in a second tab — the
      new submission should appear within a couple of seconds without a
      refresh (SSE channel `staff:approval`)
- [ ] A: Approve it → vendor's My Products instantly flips to "Approved"

## Test 13 — Vendor Dashboard KPI polish (Phase E)

- [ ] B: Open vendor dashboard → see 7 KPI tiles in a uniform strip
      (`kpi-card` class, not legacy `vd-kpi-card`)
- [ ] B: Status-mix bar renders below the strip as a single stacked bar
      with legend colors
- [ ] B: Activity feed + insight cards render without layout overlap

## Test 14 — My Products motion polish

- [ ] B: Toggle list filters / scroll My Products grid — product cards
      animate in/out smoothly via Framer Motion (no jank, no flash)

## Test 15 — Vendor Orders Dashboard

- [ ] B: Open **Orders Dashboard** → stat tiles use the unified
      `kpi-card` style (no legacy `vo-stat` blocks)

## Test 16 — Mobile responsive

- [ ] Open Chrome DevTools → toggle 375 × 812 (iPhone 13 mini)
- [ ] A: `/vendors/list` cards stack single-column; chips wrap
- [ ] A: Edit drawer fills width; multi-select chips wrap inside the drawer
- [ ] B: My Products grid → 1 column; Add Product drawer is full-screen
- [ ] B: Product Name dropdown is usable on touch (no zoom-out required)

---

## Regression spot-checks (5 min)

- [ ] A: Vendor approval flow (submit → approve / reject) still works
- [ ] A: Photo upload still works on draft/rejected
- [ ] B: Existing approved products still visible to managers/branch managers
- [ ] B: Vendor orders dashboard still loads counts / values

## Sign-off

| Tester | Date | Pass / Fail | Notes |
| --- | --- | --- | --- |
|  |  |  |  |
