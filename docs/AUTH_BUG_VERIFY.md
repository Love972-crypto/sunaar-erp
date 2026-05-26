# Auth Role-Switch Bug — Manual Verification

**Bug class:** an inventory / admin / super_admin user gets silently
switched to the `vendor` role after clicking a card or link in the UI.

**Date opened:** 2026-05-26.
**Fix shipped:** `web/src/context/AuthContext.jsx` +
`backend/src/controllers/auth.controller.js` (defensive role-drift guard
on both the frontend `/me` consumer and the backend `/me` producer).

---

## Why the fix is paranoid, not "find the click"

After a full sweep of the codebase (Auth flow, routes, sidebar,
GlobalEventNotifier, every `/vendor/*` link, every `localStorage.setItem`,
the backend `/me` and login controllers), there is no code path that
mutates `localStorage.sunaar.token` or calls `setUser(vendorAccount)`
outside the legitimate Login form. The role can only change if either:

1. The cached `sunaar.user` in localStorage gets overwritten by `/me`
   returning a different account (id collision, cache poisoning,
   cross-tab pollution, or a future backend bug).
2. The cached `sunaar.user` was already stale from a previous vendor
   session that the logout cleanup missed.

The fix closes both holes:

- **Frontend** (`AuthContext.jsx`): before accepting any `/me`
  response, compare its `account_type` + `role` to the previously
  cached user. If they differ, treat it as hostile, wipe local state,
  and hard-redirect to `/login` (bypassing React Router so every
  in-memory context — cart, live events, page header — is torn down).
- **Backend** (`auth.controller.js`): in `/me`, compare the DB row's
  `account_type` + `role` to the JWT's claims. If they drift, refuse
  with 401 so the client triggers its own cleanup.

Together these mean: even if some future code path attempts a silent
role swap, the user is bounced back to /login instead of being silently
re-classified.

---

## Manual checklist — run after every deploy

1. **Sign in as an Inventory user** (`role = 'inventory'`).
   Open DevTools → Application → Local Storage → confirm
   `sunaar.user` contains `"role":"inventory"` and `"account_type":"employee"`.

2. **Navigate to the Vendor Approval Queue** (`/vendors/approval-queue`).
   Confirm the topbar role chip still reads "Inventory" and the
   sidebar still shows the INVENTORY_NAV (Stock + Vendors only).

3. **Click every interactive card / button on the page** —
   each pending approval card, the bulk action bar, the timeline
   drawer, the photo lightbox, the CSV download. After EACH click,
   re-read `localStorage.sunaar.user` and confirm
   `role` is still `inventory` and `account_type` is still `employee`.

4. **Repeat the click sweep on these pages:**
   - `/vendors/list` (vendor cards — Edit, Activate / Deactivate)
   - `/vendors/products` (catalog cards — Details, Add to cart, qty stepper)
   - `/vendors/dashboard` (every KPI tile)
   - `/vendors/orders` (every order card → opens peek drawer)
   - `/vendors/orders/:id` (Back button, action buttons)

5. **Repeat the full sweep as `admin`, `super_admin`, and `manager`.**
   None of them should ever see `localStorage.sunaar.user.role`
   change to `vendor` from a click.

6. **Cross-tab regression check:**
   - Tab A: signed in as Inventory.
   - Tab B: open `/login` and sign in as a real Vendor.
   - Tab A: navigate to any new page (forces a `/me` refetch).
     Expected: Tab A's role-drift guard fires, hard-redirects Tab A
     to `/login` (because Tab B replaced `sunaar.token` with the
     vendor's token). The console shows
     `[auth] hard reset: role/account_type drift: employee/inventory → vendor/vendor`.

7. **Backend drift smoke (optional):**
   Manually mint a JWT for an admin with `role: "vendor"` claim, hit
   `/api/auth/me` with it. The backend should respond
   `401 { message: "Session is stale. Please sign in again." }` and log
   `[auth /me] account/JWT drift detected — refusing response.`
