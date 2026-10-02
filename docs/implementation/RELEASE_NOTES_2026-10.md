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
