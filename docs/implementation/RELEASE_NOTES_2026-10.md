# Release notes — October 2026

Plain-language notes for the owner and staff about what changes on screen. Nothing here has been deployed; deployment still needs its own approval. Nothing here has been checked on real data yet: it was tested with invented data only.

## Scheme Calling is simpler (owner request, 2-Oct-2026)

Staff said the Scheme Calling screen was too complex for calling. It now shows only what a caller needs.

**What callers will see**

- **Only accounts to call.** The list shows this month's open accounts that have a pending installment, and nothing else. The month filter and the installment-status filter are gone.
- **The list is in calling order.** Callbacks due come first, then accounts not called yet, then "try again" (no answer, busy, switched off), then callbacks for a later date, then accounts that are done for this month. The next account to call is always at the top.
- **Each row shows the pending amount.** For example, 2 installments of ₹5,000 show ₹10,000. This amount is calculated by the app (pending installments × installment amount); it is not a figure from JewelDB.
- **The call form opens first.** Open an account and the form is at the top: tap the call result (Connected, No answer, Busy, Switched off, Wrong number, or No call for a payment at the showroom). After Connected, tap the customer's answer (Kitty payment promised, Callback requested, Paid / resolved, Not interested, Do not contact). Nothing is chosen in advance. Press "Save call".
- **After saving, the account closes** and moves to its place in the list.
- **Less to read in an opened account.** The purchases block, the bill count and "customer since" line, the scheme history and the maturity amount are no longer here. They are on Customer 360, and an "Open Customer 360" link is there for those who may open it.
- **A customer with more than one pending account:** the opened account lists the other accounts and their total. A call is still saved on each account.
- **Four numbers on top:** Pending accounts, Pending amount, Not called yet, Callbacks due. On a phone they sit below the list.

**What managers and admin will see**

- **Two new tabs on the same page: Showroom-wise and RSO-wise.** Each row shows pending accounts, pending amount, how many pending accounts were called this month, and the collection of each month (newest month first; the current month is marked "so far").
- **Collection (JewelDB)** is the collection figure as recorded in JewelDB, the same figure the Sales dashboard shows for a showroom.
- **Tap a showroom name** to see its RSOs. **Tap an RSO name** to open the calling list for that RSO.
- **"No data" is not zero.** A showroom whose data has not come in shows "No data". A month before a showroom opened shows a dash. A showroom showing older figures is marked "Last refresh".
- **Export CSV** downloads the tab that is on screen.

**What an RSO will see**

- **Calling list** with their own accounts, and **My summary** with their own pending figures and their own collection by month. They do not see other RSOs or a showroom total.

**Still to be decided by the owner:** one call entry for a customer with several accounts; whether a payment promise must have a date; Hindi labels; a faster export; past months on screen; a showroom total for RSOs; and one word for accounts that have no RSO (the screen says "Unassigned" in one place and "No RSO on the account" in another).

## Set Scoring: "Numbers set this month"

- **Long names no longer run into the next column.** The two cards under Manual numbers now take the full width, a long parameter or RSO name wraps inside its own column, and "Set by" shows the name with the date and time on a second line.

Sources: `web/src/pages/crm/SchemeCalling.jsx`, `web/src/pages/crm/schemeCallingModel.js`, `web/src/pages/crm/components/SchemeCallPanel.jsx` and `SchemeSummaryTable.jsx` (the screen and its words), `backend/src/services/schemeCalling.service.js` and `backend/src/routes/crm.routes.js` (the list, the summary and the opened-account reads), `web/src/pages/targets/ManualScores.jsx` and `web/src/anvatrix/set-targets-bridge.css` (the Manual numbers table). Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 22.

## Scheme Calling: call by draw date (owner request, 4-Oct-2026)

Staff call the accounts of one draw at a time: first the 10-Oct draw, then the 13-Oct draw. The Calling list now has a filter for that.

**What callers will see**

- **A new "Draw date" filter** in the filter row of the Calling list, after Call status. It is a calendar. Until a date is chosen it reads "All draw dates". On a phone it is inside "Filters" with the other filters.
- **The calendar marks the dates that have accounts.** A marked date has a dot under it, and the line under the calendar says "Marked dates have accounts in this list." The calendar opens on the month of the next draw date.
- **Choose a date and the list shows only that draw.** The four numbers on top (Pending accounts, Pending amount, Not called yet, Callbacks due) and Export CSV follow the chosen date too. Inside the date the accounts stay in calling order.
- **Removing the date.** Tap the ✕ on the "Draw date: 10-Oct-2026" chip, or open the calendar and tap "All draw dates", or tap "Clear all".
- **A date with no account** says so and names the nearest draw dates that do have accounts.
- **An unsaved call note is safe.** Changing the draw date asks first, like every other filter.

**Good to know**

- The draw date is the one the showroom software (JewelDB) sends for each account. If JewelDB shows the next draw date only after that draw is entered, that date will have no accounts until then; the marks in the calendar always show which dates the data holds.
- The marks do not follow the Call status filter. With "Not called yet" chosen, a marked date can be empty once all of its accounts have been called.
- The Showroom-wise and RSO-wise tabs are unchanged.

Sources: `web/src/pages/crm/SchemeCalling.jsx` and `web/src/pages/crm/schemeCallingModel.js` (the filter and its words), `web/src/anvatrix/Fields.jsx` (the calendar marks and the "All draw dates" button), `backend/src/services/schemeCalling.service.js` (the `drawDate` filter and the draw dates of the list). Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 23.

## What Is Sold: orders go through, vendor by name, photos (owner request, 4-Oct-2026)

- **Orders no longer stop at "norm-product mapping".** A sold design is now counted under the norm product of the same name in its category, automatically. The norm check itself is unchanged: if the norm is full, the screen says so.
- **The vendor is found by name.** When the sales vendor's name matches exactly one active vendor portal account, that account is the recipient without "Save vendor mapping"; the recipient line says "matched by name". The first order saves it.
- **"Change vendor"** is on every piece still to be sent, not only on blocked ones.
- **VENDOR TAG ID** is shown in the opened piece, beside the internal tag.
- **Photos:** open a piece and choose "Add photos" to add up to 5. The vendor sees them on the order (and the first one in the order PDF). A photo can be removed; the screen asks first.

Sources: `web/src/pages/sales/WhatIsSold.jsx` and `components/WhatIsSoldPhotos.jsx`, `backend/src/services/whatIsSold.service.js`, `orderCapacity.service.js`, `whatIsSoldPhotos.service.js`, `vendorOrder.service.js`. Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 24.

## What Is Sold: no norm limit, cleaner send screen (owner request, 4-Oct-2026 evening)

- **The norm no longer stops a What Is Sold order.** Pieces over the norm, or with no norm set up, are sent. Their norm figures (Norm, Stock, Incoming, Allowance) are shown beside each piece for information only.
- **Send screen:** the yellow notices per showroom are gone. One line says the norm limit does not apply. If a piece cannot be sent, one red line appears, and "See why" opens the reasons in a window.
- **Each piece:** left side, what is ordered; right side, its norm figures. A diamond piece shows its carat first, a PJWS piece its net weight first, on the send screen and in the piece details.
- **Vendor name:** capital or small letters, extra spaces and dots no longer stop the vendor being found: "Vipin Pvt jewellrs" finds "VIPIN PVT JEWELLRS", and "S.K. Jewellers" finds "SK JEWELLERS". A different spelling is still not matched.
- **No account numbers** ("Account #72") on What Is Sold, including the Change vendor list.
- **Checkboxes:** the tick sits in the middle of the box on every page.
- To know: these orders are not counted as "Incoming" on the norm screens or in the "Open pieces by vendor and age" card, and receiving them by stock receipt is not available yet (as for warehouse orders).

Sources: `web/src/pages/sales/WhatIsSold.jsx`, `web/src/anvatrix/layer.css`, `backend/src/services/orderCapacity.service.js`, `vendorOrder.service.js`, `whatIsSold.service.js`. Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 25.

## Category Norms: totals add up (owner request, 5-Oct-2026)

- **In every TOTAL, DIFFERENCE = ACTUAL − AUTO NORM.** A total now counts only the products and showrooms that show a difference (both a norm and an actual, a selling showroom that is trading, a complete stock source).
- Products with no norm, the warehouse (KHO) and showrooms not yet trading no longer add to the totals. Their own column or row still shows its plain sums, with no difference.
- All four pages (Gold Plain, Diamond, PJWS, Others), both tabs, and the phone view.
- Totals print in full ("1,40,996.500 g"), never "1.41L g".
- A row's TOTAL TURN SALES and TURN WEIGHT are the sum of what its showrooms show.
- The MFG Type Norms tab now shows AUTO NORM wherever an MFG target is set (it was "Not available" almost everywhere).

Sources: `web/src/pages/stock/categoryNormModel.js`, `StockCategoryNorms.jsx`. Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 26.
