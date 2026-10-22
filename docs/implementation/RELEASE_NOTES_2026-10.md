# Release notes — October 2026

Plain-language notes for the owner and staff about what changes on screen. Nothing here has been deployed; deployment still needs its own approval. Nothing here has been checked on real data yet: it was tested with invented data only.

**Note of 10-Oct-2026.** The paragraph above was written before the publishes. Since then the owner has published the sections that follow, down to and including "RSO incentive: the October 2026 plan", which went out on the evening of 9-Oct-2026. The AI published nothing. The last part of these notes, dated 10-Oct-2026, is not published yet.

**Note of 10-Oct-2026, afternoon.** These notes now end with two parts dated 10-Oct-2026. The owner committed the first of them, "10-Oct-2026: Kitty on bill, a choice of what the 50% is measured on", as `5c6769d` and pushed it at about midday. The last part, "10-Oct-2026 (second publish): Kitty on bill by upsell", is not published yet. It changes which bill earns the Kitty on bill amount, so the lines above it that describe the 50% rule carry a note pointing to it.

**Note of 10-Oct-2026, late afternoon.** These notes now end with three parts dated 10-Oct-2026. The owner committed the second of them, "10-Oct-2026 (second publish): Kitty on bill by upsell", as `faca49e` and pushed it at about 15:00 IST. The last part, "10-Oct-2026 (third publish): Kitty on bill, the rule as an upsell %, and a bill is one showroom code + bill number", is not published yet. It pays the same bills as the second part at the owner's 50%; it changes how the rule is written and how a bill is identified. The owner had asked why bill 6802 of showroom CHK was not in the list: the reason is not known, and the last part is not a known fix for it.

**Note of 16-Oct-2026.** The owner committed "10-Oct-2026 (third publish)" as `a1af44c`; whether it is on the server is not recorded here. These notes now end with "16-Oct-2026: RSO Kitty, a negative cycle carries to the next cycle", which is not published yet. It adds a choice for how a negative Kitty cycle is treated; a month moves only when it is saved on that choice. After review on 16-Oct-2026, three things in that part were changed before the publish: what the "Negative cut" tile reads on the new choice, the message when the database update has not been run, and a save from a page left open from before the publish, which is now refused on a month on the new choice.

**Note of 16-Oct-2026, later the same morning.** These notes now end with a second part of 16-Oct-2026, "16-Oct-2026 (same publish): a Super admin can undo a finalize". It goes out in the same publish as the part before it, and is not published yet either. It changes no payout by itself: a finalized month stays finalized until a Super admin undoes it.

**Note of 16-Oct-2026, about 10:30 IST.** The owner committed and published the two parts above as `cd23813` (08:58 IST by the commit's own date), and October 2026 is saved on the new choice. These notes now end with "16-Oct-2026 (second publish): RSO Kitty, the last cycle is cut, and a cycle that has not started is not computed", which is not published yet. It changes two rules of the first 16-Oct-2026 part, so the lines there that it replaces carry a note pointing to it. Unlike that part, it needs no save: October is already on the choice, so its live figures follow the new rules from the publish on.

**Note of 22-Oct-2026.** The owner committed "16-Oct-2026 (second publish)" as `b4a6a69` (11:04 IST by the commit's own date); whether it is on the server is not recorded here. The What Is Sold change of 19-Oct-2026 (committed as `76e8d18`) has no part in these notes; it is described in `OWNER_DECISIONS_2026-09-14.md`, batch 31, and in `docs/deploy/PUBLISH_STEPS_2026-10-19.md`. These notes now end with "22-Oct-2026: Incentive (₹), Download Excel, and what every slab and condition would pay", which is not published yet. It changes no payout.

**Note of 22-Oct-2026, afternoon.** The owner committed "22-Oct-2026: Incentive (₹), Download Excel, and what every slab and condition would pay" as `c618359` (12:57 IST by the commit's own date) and pushed it; whether it is on the server is not recorded here. At 13:05 the owner found its new lines and sheets too hard to read. These notes now end with "22-Oct-2026 (afternoon): Incentive (₹), the what-if made simple", which is not published yet. It changes how that part looks, so the lines there that it replaces carry a note pointing to it. It changes no payout.

**Note of 22-Oct-2026, about 15:50 IST.** The owner committed "22-Oct-2026 (afternoon): Incentive (₹), the what-if made simple" as `5211545` (14:48 IST by the commit's own date), pushed it and published it: at 14:55 the owner sent a screenshot of its Details sheet from a real October file and called that Excel a jumble. These notes now end with "22-Oct-2026 (third publish): Incentive (₹), the Excel with one sheet per head", which is not published yet. It changes only the downloaded Excel: two of its sheets are replaced, so the line there that describes them carries a note pointing to it. It changes no payout, nothing on the page and not "Download CSV".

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

## RSO incentive: the October 2026 plan (owner request, 9-Oct-2026)

The owner sent the RSO incentive plan for October. Two things in it could not be calculated by the app, and they are now built: the Diamond / Antique slab picked by the showroom's share, and a flat amount for Kitty on a bill. The same afternoon the owner answered more questions, and those answers are built too: a bill sold by several RSOs is shared between them; a month whose plan is not saved keeps last month's plan and cannot be finalized until it is saved; only the Super admin and the Admin can read the plan; and two older display faults are fixed. This section is not published yet. It was tested on a laptop with invented data only, not on real data. [10-Oct-2026: the owner published this section on the evening of 9-Oct-2026. One thing in it changed the next morning: see "10-Oct-2026: Kitty on bill, a choice of what the 50% is measured on" at the end of these notes.] [10-Oct-2026, afternoon: at midday the owner changed which bill earns the Kitty on bill amount: see "10-Oct-2026 (second publish): Kitty on bill by upsell", the last part of these notes.]

**What changes for an RSO's pay**

The October plan does not start by itself. It starts when the Super admin saves it on Set RSO Incentive, and October 2026 is to be the first month. A few things do change with the new version itself, before any plan is saved; they are under "What changes as soon as this is published" below.

- **Diamond and Antique: the showroom's share picks the slab.** The slab is decided by the showroom's Diamond sale ÷ the showroom's total sale (the same for Antique). The % of the slab is still paid on the RSO's own Diamond / Antique sale. In such a month the RSO's own Diamond / Antique target does not decide the slab.
- Example: a showroom sells ₹1,00,00,000 in the month and ₹10,40,000 of it is Diamond. Its Diamond share is 10.4%. On the October ladder that is the 10% slab, 0.80%. An RSO of that showroom with ₹4,00,000 of own Diamond sale earns ₹3,200 on it, plus the tag extra. If the showroom's total sale is below 80% of its sale target, the slab drops one step, as before: 0.40%, which is ₹1,600.
- An RSO who sold in two or more showrooms is measured on those showrooms together.
- **Kitty on bill: a flat amount for a bill.** When the Kitty on a sale bill (SLS discount + Draw discount) is 50% of the bill value or more, the bill earns one flat amount: ₹25, or ₹50 for an Antique bill, or ₹100 for a Diamond bill. A ₹1,00,000 bill needs ₹50,000 of Kitty: with ₹61,000 it earns the amount, with ₹6,000 it does not. [10-Oct-2026: what "the bill value" is, is now a choice for the month: MRP with tax or final price with tax. See the 10-Oct part.] [10-Oct-2026, second publish: this rule was changed. From the Super admin's next save of the month's rule, a bill earns the amount when its invoice amount is at least 2 times the SLS amount paid on it. See the last part of these notes.]
- **A bill with mixed items earns one amount**, by the table on the screen: Gold Plain + Diamond = ₹25; Diamond + Antique = ₹100; Gold Plain + Antique = ₹50; all three = ₹50. Others items are not counted. A bill of Others items alone earns ₹25.
- **One bill is shared equally between its RSOs.** When two RSOs sold on the same bill, each gets half: a ₹25 bill gives ₹12.50 each. Five RSOs on a ₹25 bill get ₹5 each. People on the bill who are not RSOs, a Floor Manager for example, are not counted: a ₹100 bill sold by one Floor Manager and two RSOs gives ₹50 to each RSO. A bill on which no RSO sold pays nobody. An RSO counts when they are on that month's RSO payout, that is, a row is saved for them on Set RSO Targets for the month and they are not on record under another role.
- **Returns reduce the bill.** A piece returned in the same month takes its value and its Kitty out of the bill. A bill returned in full earns nothing. [10-Oct-2026, second publish: this describes the 50% rule. On the new rule a bill returned in full in the same month still earns nothing. A bill returned in part is judged on its invoice amount as the payment report gives it; how that report shows a return has not been looked at on real data. See the last part.]
- **The scorecard applies.** These amounts are part of the incentive, so the scorecard payout % applies to them like the rest.
- **The tag extra** (Diamond 0.50%, Antique 0.25%) is paid on tag numbers up to 70000, tag 70000 included, and on every slab, the lowest one too. This is the owner's decision; both values are typed on the screen.
- **The flat Collection incentive (₹1,000 at 90%, ₹1,500 at 100%) stops from October 2026.** This is the owner's decision. It stops when its two slabs are removed on Set RSO Incentive and the October plan is saved; an RSO's row then has no Collection line. Each RSO's Collection target stays, because the Kitty slab still moves down or up with it.
- Decided while building and not yet confirmed by the owner: showrooms taken together for an RSO who sold in more than one; returns; and the paise of a shared bill (three RSOs on a ₹25 bill get ₹8.33 each). They are listed in batch 27.

**What changes as soon as this is published (before any plan is saved)**

- **A month whose plan is not saved keeps last month's plan.** Until now such a month could drop, without any notice, to old built-in slabs with no gates, no tag extra and no Kitty on bill. It happened after that month's RSO targets Excel upload, or after a Finalize. Now the month keeps running on last month's plan until its own plan is saved on Set RSO Incentive. If last month has no saved plan either, it runs on the built-in template, with the template's gates, tag extra and 10% cut on a negative Kitty. Its own Kitty periods, if they were set, are kept.
- **The Incentive (₹) page says so.** Above the RSO list: "This month's incentive plan is not saved yet. It is worked out on last month's plan until it is saved on Set RSO Incentive."
- **Finalize waits for the saved plan.** On such a month "Finalize & Save" and "Re-finalize" answer: "Save this month's plan on Set RSO Incentive before finalizing. It is still worked out on last month's plan." Nothing is saved. This is for the RSO incentive only; Showroom Manager, Floor Manager and Other Staff are finalized as before.
- **Which figures can move at the publish:** the live figures of a month that is in that state today, that is, a month which had its Excel upload or a Finalize but whose plan was never saved. A finalized month's saved figures do not move. Its "View live" figures can, and a "Re-finalize" of it needs its plan saved first.
- **Special tags are the one thing not carried from last month.** While a month runs on last month's plan, last month's special tags are shown on Set RSO Incentive but are not used in the figures. They are used from the moment the month's plan is saved. This is as before; the owner has not been asked about it yet.
- **Only the Super admin and the Admin can read the month's plan.** Until now an RSO or manager login could read the plan's numbers from the server without the screen. Now the server refuses. RSOs and managers open Incentive (₹) and see their payout as before.
- **The bars under "Incentive by head" have their colours.** They were drawn with no fill, in a showroom's split too. The rupee figures and percentages beside them were right and are unchanged.
- **"Show history" shows what changed inside a list.** When a save changed the slabs, for example, the history used to print the same first two rows before and after. It now gives the number of rows before and after and how many changed, and under it each changed row with what changed in it, for example "Changed row · head_slug diamond · tier 1" with "basis own_target → showroom_share". Added and removed rows are listed too. The same history is used on other screens, so lists read this way there as well.

**What the Super admin and the Admin see on Set RSO Incentive**

- **"Slab picked by"** on the Diamond and Antique cards: "RSO's own target %" (as before) or "Showroom share %". With "Showroom share %" the slab column is headed "≥ Showroom share %".
- **A new section, "Kitty on bill":** Rule (On / Off), Min Kitty share %, Gold Plain bill ₹, Antique bill ₹, Diamond bill ₹, Others items, and the table "Which rate a bill gets". Its help, "How Kitty on bill works", explains that the amount is shared equally between the RSOs who sold on the bill. [10-Oct-2026: one more field, "Bill value from", right after "Min Kitty share %".] [10-Oct-2026, second publish: the form now has one field, "Min bill ÷ SLS", in the place of "Min Kitty share %" and "Bill value from".]
- **Only a Super admin can change the Kitty on bill section.** While no rule is saved for the month, a Super admin who presses Edit finds the October values already filled in and the rule Off. The Super admin checks them, switches the rule On and saves.
- **An Admin sees that section as text**, with the line "Only a Super admin can change this section." An Admin can change everything else on the page as before, and an Admin's save leaves the Kitty on bill rule as it is. Where no rule exists the section says "Not set up. A Super admin sets this rule."
- **"Tag-value bonus" is now "Tag-number bonus"**, and "Tag value below ₹" is now "Tag number up to". The bonus has been worked out on the tag number since 28-Jun-2026, and the number typed counts too (with 70000, tag 70000 earns it). The calculation is the same.
- One more tile on top, "Kitty on bill": On (with "≥ 50% of bill"), Off, or Not set. [10-Oct-2026: the line under On now names the value: "≥ 50% of MRP" or "≥ 50% of final price".] [10-Oct-2026, second publish: for a rule saved on the new rule the line under On reads "Bill ≥ 2 × SLS".]
- **A month whose plan is not saved** shows the badge "From last month" (or "Template") until it is saved.

**What the Incentive (₹) page shows**

- **Diamond and Antique, in a month on showroom share:** the line reads, for example, "showroom share 10.4% (Diamond ₹10,40,000 of total sale ₹1,00,00,000) · own sale ₹4,00,000", then the slab and tag bonus as before. If the showroom has no sale it says "showroom share not available (no showroom sale)".
- **A new line, "Kitty on bill":** for example "3 bills with Kitty at 50% or more of the bill · Diamond 1 bill ₹100 · Antique 1 bill ₹50 · Gold Plain 1 bill ₹12.50". The rupees are what this RSO earned for each kind of bill, after any sharing. With no such bill it says "no qualifying bill". [10-Oct-2026: in a month set to "MRP with tax" the line reads "... or more of the MRP".] [10-Oct-2026, second publish: in a month on the new rule the line reads, for example, "3 bills at 2 times the SLS amount or more · Gold Plain 3 bills ₹75".]
- **"Bill-wise list"** under that line opens every bill: bill number, showroom and date, the bill value, the Kitty and its %, the items on it, what it was paid as, and the RSO's own amount. A bill shared with other RSOs says so, for example "₹25 split between 2 RSOs", and shows ₹12.50. The first 100 bills are listed; the rest are counted. [10-Oct-2026, second publish: in a month on the new rule a bill shows its invoice amount, the SLS amount paid on it and how many times the one is of the other, for example "bill ₹84,930 · SLS ₹40,000 (2.12 times)", in the place of the bill value, the Kitty and its %.]
- **Paise are shown for Kitty on bill** where there are any (₹12.50, not ₹13): on its own line, in "Incentive by head" and in a showroom's split. A person's total, a showroom's total and the grand total are in whole rupees, as before.
- **A manager sees the Bill-wise list of the RSOs of their showroom**, and it includes those RSOs' bills from other showrooms: bill number, showroom, date, bill value and Kitty amount, with no customer name or mobile. The owner chose to leave this as it is. [10-Oct-2026, second publish: in a month on the new rule, the invoice amount and the SLS amount in the place of the bill value and the Kitty amount.]
- **Download CSV**, in a month whose Kitty on bill rule is on, has a "Kitty on bill (₹)" column, and its notes explain the showroom share and Kitty on bill when the month uses them. For a month whose plan is not saved, the file carries the same line as the page. Every amount in the file is in whole rupees, as before, so ₹12.50 reads 13 there.

**What does NOT change**

- **A month whose plan is saved and does not use the new options.** No plan saved before this version can use them. Such a month is worked out as before, it shows no Kitty on bill line, and its CSV keeps the columns it always had.
- **A finalized month's saved figures.** A finalized month is a saved record; it is worked out again only if an admin presses "Re-finalize".
- **The one exception** is a month whose plan was never saved: see "Which figures can move at the publish" above.
- **Kitty slabs, gates, the cut on a negative Kitty, special tags and the scorecard** work as before. Their October values are typed on the screen.
- **Showroom Manager, Floor Manager and Other Staff incentive.** Not changed.

**To do after this is published**

- **The Super admin enters and saves the October plan** on Set RSO Incentive. Until then October is worked out on its own plan, if one was already saved for October. Otherwise it is worked out on September's plan (on the built-in template if September has none either), and the Incentive (₹) page says so. The values to type are in `docs/deploy/PUBLISH_STEPS_2026-10-09.md`.
- **Do not type the new ladder numbers (9 / 10 / 11 / 12 and 27 / 28.5 / 30 / 33) before the new version is published.** The old version reads them as % of the RSO's own target.
- **Remove both slabs of the "Kitty Collection (flat ₹)" card** when the October plan is entered, because that incentive stops from October.
- **Every month: save that month's plan on Set RSO Incentive.** Until it is saved the month runs on last month's plan, the page says so, and Finalize is refused.
- **Before October is finalized, check 8 to 10 bills of the "Bill-wise list" against the sales report:** the bill value, SLS discount + Draw discount, and who sold on the bill. This is the first check of Kitty on bill on real data. [10-Oct-2026, second publish: for a month on the new rule the check is against the Payment-Wise Collection report (Invoice_Amt and SLS) and, for the items on the bill and who sold on it, the sales report. The owner's ten rows of 2-Oct-2026 are the first such check; see the last part.]

**Not checked yet**

- Whether the SLS discount and Draw discount columns are filled in the real sales data. If they are empty, every RSO will read "no qualifying bill". [10-Oct-2026, second publish: the new rule does not read these two columns.]
- How often a real bill has more than one RSO on its lines, and how the sales data names them. The equal sharing was tested on invented bills only.
- How long the extra read of the month's sale lines takes on real data.
- The phone app. If staff use the separately installed Android app, it keeps the older screens until a new app is built.

**Left as built, not asked of the owner** (batch 27 has the list): the downloaded file shows whole rupees for Kitty on bill while the screen shows paise; and last month's special tags do not count before a month's plan is saved. Two points of the plan are settled by what is set on the screens: the Diamond top slab is the value typed (the plan's 12), and the Kitty slab up works as its gate is set (at 100% or more). The owner said on 9-Oct-2026 that the slab up is already set.

Sources: `backend/src/services/targets.service.js` (the two saved choices, the showroom share, the bill reader and its equal sharing, the saved-plan rule, the Finalize refusal and the Super admin rule), `backend/src/routes/targets.routes.js` (who can read the plan), `backend/db/targets-schema.sql` (two columns), `web/src/pages/targets/SetRsoIncentive.jsx` and `rsoIncentiveModel.js` (the screen and its words), `web/src/pages/targets/RsoIncentivePayout.jsx` and `targetEditorModel.js` (the Incentive page lines, the note, the bar colours, the bill-wise list and the CSV), `web/src/pages/org/entityHistoryModel.js` and `EntityHistoryPanel.jsx` (the history). The rules in full: `docs/target-vs-achievement.md` §5c. Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 27, both rounds.

## 10-Oct-2026: Kitty on bill, a choice of what the 50% is measured on

The morning after the October plan was published, the owner looked at two real bills and asked for a choice on the screen: should the Kitty on a bill be 50% of the bill's **MRP with tax** (the price before discounts), or 50% of its **final sale price with tax** (what is left after the discounts)? The choice is built. It is not published yet. [10-Oct-2026, afternoon: the owner committed and pushed this part at about midday (commit `5c6769d`). The same day the owner changed the rule itself; see the next part. Once that second publish is done, the form no longer offers "Min Kitty share %" or "Bill value from". What this part describes then holds only for a rule that was saved with them, for as long as it is not saved again.]

**Where this stands**

- **Implemented:** yes, on 10-Oct-2026, on the laptop. It has not been sent to the server. [Afternoon: committed and pushed by the owner at about midday, commit `5c6769d`.]
- **Tested locally:** on the laptop, with invented bills. The results of the final check are in the implementation log (entry of 10-Oct-2026).
- **Verified in production:** no. Nothing of this was checked on the live system. The only real figures seen are the two printed bills and the one line of the sales report that the owner sent.

**The new field**

- **Where:** Set Targets → Set RSO Incentive → section "Kitty on bill" → card "Rule and amounts", right after "Min Kitty share %".
- **Name:** "Bill value from". **Choices:** "MRP with tax" and "Final price with tax". Under it: "MRP: before discounts. Final: after."
- It is saved for the month with the rest of the rule. Only a Super admin can change it. An Admin sees it as text, like the rest of the section.

**What each choice does**

- **"MRP with tax"** measures the Kitty against the price before discounts (the sales report's column MRPWITHTAX). **"Final price with tax"** measures it against the price after the discounts (the column FINALSALEPRICEWITHTAX). The Kitty itself is the same on both: SLS discount + Draw discount.
- **The owner's draw bill:** MRP ₹80,336, final sale price ₹10,336, Draw discount ₹70,000. It is one 22-KT ring, taken here as a Gold Plain bill (₹25).
  - On "MRP with tax" the Kitty is 87% of the bill value. The bill needs ₹40,168 of Kitty and has ₹70,000, so it earns ₹25.
  - On "Final price with tax" the Kitty is 677% of the bill value. The bill needs only ₹5,168, so it earns ₹25.
- **The owner's other bill:** SLS discount ₹3,150, final sale price ₹80,061. Its MRP with tax is ₹83,211, worked out from the printed bill (price ₹80,879 + GST ₹2,332). It earns nothing on either choice: the Kitty is 3.78% of the MRP and 3.93% of the final price.
- **Where the two choices pay differently:**
  - A discount between one third and one half of the MRP earns the amount on "Final price with tax" and earns nothing on "MRP with tax". Example: MRP ₹91,650, discount ₹35,000, final price ₹56,650. That is 38.18% of the MRP and 61.78% of the final price. On "MRP with tax" the discount must really be half of the price.
  - A piece whose whole price went into the SLS or Draw discount (final price ₹0) earns the amount on "MRP with tax". On "Final price with tax" that bill has no value and earns nothing.
- Everything else is as before: the 50% and the three amounts on the screen, the table "Which rate a bill gets", the equal sharing between the RSOs on the bill, returns, and the scorecard.

**Nothing changes by itself when this is published**

- **A rule that is already saved stays on the final sale price**, exactly as it is paid today. On the screen it shows "Final price with tax". It moves to MRP only when a Super admin sets "Bill value from" to "MRP with tax" and saves.
- **A month with no rule yet:** when a Super admin presses Edit, "MRP with tax" is filled in already, with the rule Off. Nothing is saved until the Super admin saves.
- **The database is not changed.** No new table, no new column, nothing to migrate. The sales data already has a column for the MRP with tax of each sale line.
- **Two wordings change for every month**, also for a month left on the final price. The tile reads "≥ 50% of final price" (or "≥ 50% of MRP") where it read "≥ 50% of bill". The rule's sentence ends "... of the bill's final sale price (with tax)." (or "... of the bill's MRP (with tax).") where it ended "... of the bill value."

**What the Incentive (₹) page shows in a month set to "MRP with tax"**

- The Kitty on bill line reads "... with Kitty at 50% or more of the MRP ...".
- In the "Bill-wise list" a bill reads, for example, "MRP ₹80,336 · Kitty ₹70,000 (87.13%) · Gold Plain → Gold Plain", with ₹25 beside it.
- The notes in "Download CSV" say "... or more of the bill's MRP with tax, shared equally between the RSOs who sold on the bill."
- A month on the final price keeps the words it had: "... or more of the bill" and "bill ₹10,336 · Kitty ₹70,000 (677.24%) ...".

**A page left open from before the publish**

- It does not have the new field. If a month has been set to "MRP with tax" and someone saves from such an old page, the save is refused with "Load the saved configuration before saving." Nothing is saved. Refresh the page and save again. This is so that an old page can never put a month back on the final price.

**To do after this is published**

- If October is to be measured on MRP: a Super admin opens Set RSO Incentive for October 2026, presses Edit, sets "Bill value from" to "MRP with tax" and saves. Until then October's saved rule stays on the final sale price. [10-Oct-2026, second publish: once the next part is published the form has no "Bill value from", so this step can no longer be done. The step to do then is in the next part.]
- The rule was Off on the owner's screen on the morning of 10-Oct-2026. No bill is paid while it is Off.
- The steps are in `docs/deploy/PUBLISH_STEPS_2026-10-10.md`.

**Decided while building and not asked of the owner** (batch 27, third round, has the list): a saved rule stays on the final sale price until MRP is chosen; a month with no rule opens with "MRP with tax" filled in; on "MRP with tax" a sale line whose MRP is missing, 0 or below its final price counts at its final price, so that a gap in the data cannot make a bill look smaller; and the short names of the two choices.

**Not checked yet**

- Anything on the live system. The two printed bills and the one report line are all that was seen of real data.
- Whether the MRP with tax is filled on every real sale line, and how a returned piece carries its MRP and its discounts in the real data.
- The phone app, as before. An Android app installed earlier keeps the older screens until a new app is built; its Set RSO Incentive is such an old page.

Sources: `backend/src/services/targets.service.js` (the two bill values, the check of the saved choice, the refusal of an old page, what the payout carries), `web/src/pages/targets/SetRsoIncentive.jsx` and `rsoIncentiveModel.js` (the field and its words), `web/src/pages/targets/targetEditorModel.js` (the Incentive page words and the CSV note). The rules in full: `docs/target-vs-achievement.md` §5c. Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 27, third round.

## 10-Oct-2026 (second publish): Kitty on bill by upsell

At midday on 10-Oct-2026, about an hour after the part above was pushed, the owner showed ten real bills from the Payment-Wise Collection report and changed which bill earns the Kitty on bill amount. The new rule is built. It is not published yet. [10-Oct-2026, late afternoon: the owner committed this part as `faca49e` and pushed it at about 15:00 IST. The same afternoon the owner asked for the rule to be written as an upsell %, and for a bill to be one showroom code + bill number; see the next part. Once that third publish is done, the form no longer offers "Min bill ÷ SLS". What this part describes then holds for a rule that was saved with it, for as long as it is not saved again, except how a bill is identified, which the next part changes for it too.]

**Where this stands**

- **Implemented:** yes, on 10-Oct-2026, on the laptop. It has not been committed or sent to the server. [Late afternoon: committed by the owner as `faca49e` and pushed at about 15:00 IST.]
- **Tested locally:** on the laptop, with invented bills and with the owner's ten rows typed in as test bills. The results of the final check are the lead's to record in the implementation log (entry of 10 October 2026, afternoon).
- **Verified in production:** no. Nothing of this was checked on the live system. The only real figures seen are the ten report rows, which the owner sent as a picture. The payment rows and the sale lines stored in the app were not read.

**The new rule**

- A sale bill earns its flat amount when its **invoice amount is at least 2 times the SLS amount paid on it**. The owner's words: "50000 ka sls h to 100000 ya usse jyada ka bill amount hona chaiye".
- Both amounts come from the **Payment-Wise Collection** report: its columns Invoice_Amt and SLS, for the showroom and the invoice number.
- Three of the owner's ten rows (showroom CHK, 2-Oct-2026):

  | Invoice | Invoice amount | SLS paid | Twice the SLS | Result |
  |---|---|---|---|---|
  | 6851 | ₹84,930 | ₹40,000 | ₹80,000 | earns the amount (2.12 times) |
  | 6874 | ₹54,321 | ₹54,321 | ₹1,08,642 | earns nothing (1 time) |
  | 6877 | ₹3,85,451 | ₹32,000 | ₹64,000 | earns the amount (12.04 times) |

  Of the ten, six earn the amount (6851, 6877, 6887, 6892, 6894 and 6911) and four do not (6874, 6875, 6881 and 6895).
- **How much, and for whom, is as before.** ₹25, or ₹50 for an Antique bill, or ₹100 for a Diamond bill, by the table "Which rate a bill gets". The items on the bill and the RSOs who sold on it are read from the sale lines of the same invoice number. One bill is shared equally between its RSOs, and the scorecard applies.
- **It goes the opposite way to the rule published on 9-Oct-2026.** That rule looked at the scheme DISCOUNT on the bill (SLS discount + Draw discount) and paid when it was 50% of the bill or more. The new rule looks at the SLS money PAID on the bill and pays when the bill is at least double it. The owner's draw bill of this morning (bill ₹10,336, of which ₹10,000 was paid by SLS) qualified on the old rule and does not qualify on the new one.
- A bill with no SLS paid on it never earns the amount. A bill with SLS whose sale lines are not found in the month pays nobody and is not shown anywhere.

**Nothing changes by itself when this is published**

- **A rule that is already saved stays on the old rule**, with its "Min Kitty share %" and "Bill value from", exactly as it is paid today. October 2026 is such a month. Its section then shows the note: "This month's rule is still on the old method (Kitty discount as a share of the bill). A Super admin moves it to the new method by opening Edit and saving."
- **The database is not changed.** No new table, no new column, nothing to migrate. The app already stores the Payment-Wise Collection data.

**What the Super admin does after the publish**

1. Refresh the page. Open Set Targets → Set RSO Incentive and choose October 2026.
2. Press **Edit**. In the section "Kitty on bill" the form now has "Min bill ÷ SLS" where "Min Kitty share %" and "Bill value from" were. Check that it shows **2**.
3. Set **Rule** to **On**, if bills are to be paid. A rule that is Off pays no bill.
4. Look at the table "Which rate a bill gets" and set its rows as wanted.
5. Press **Save incentive**. Until this save October stays on the old rule.

[10-Oct-2026, third publish: once the next part is published the form has "Min upsell %" in the place of "Min bill ÷ SLS", so step 2 can no longer be done as written. The steps to do then are in the next part.]

Pressing Edit already shows "Unsaved changes" on such a month, before anything is typed: the form has moved the rule to the new one, and saving stores it. Cancel leaves the saved rule as it was. Any save by a Super admin moves the month, also a save made for another part of the page. An Admin's save does not move it.

The steps in full are in `docs/deploy/PUBLISH_STEPS_2026-10-10b.md`.

**What the screens show after that save**

- **Set RSO Incentive:** the rule's sentence reads "A bill earns a flat amount when its invoice amount is 2 times the SLS amount paid on it, or more." The tile on top reads "Bill ≥ 2 × SLS" under On. The note about the old method is gone.
- **Incentive (₹):** the Kitty on bill line reads, for example, "3 bills at 2 times the SLS amount or more · Gold Plain 3 bills ₹75". In the "Bill-wise list" a bill reads "bill ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain", with ₹25 beside it.
- **An Admin** sees the section as text, as before.

**A page left open from before the publish**

- **Set RSO Incentive:** once a month is saved on the new rule, a save from such an old page is refused with "Load the saved configuration before saving." Nothing is saved. Refresh the page and save again.
- **Incentive (₹):** an old page shows a month on the new rule with the old words until it is refreshed. The rupees on it are right.

**Decided while building and not asked of the owner** (batch 27, fourth round, has the list): a saved rule stays on the old rule until a Super admin saves it again; the "2" is a field on the screen; a bill's amounts are added up over all its payment rows, and a bill with a missing invoice amount is left out; the items and the RSOs of a bill always come from its sale lines.

**Not checked yet**

- Anything on the live system. The ten report rows are all that was seen of real data, as a picture.
- Whether the payment row and the sale lines of every bill are stored in the app, for every showroom and day, and whether the invoice number is written the same way in both.
- The items and the RSOs of the ten bills. They are read from the sale lines, not from the payment report.
- The phone app, as before.

Sources: `backend/src/services/targets.service.js` (the read of the payment rows with the sale lines, the check of the saved rule, the refusal of an old page, what the payout carries), `web/src/pages/targets/SetRsoIncentive.jsx` and `rsoIncentiveModel.js` (the form, the two notes and what Edit does), `web/src/pages/targets/targetEditorModel.js` (the Incentive page words and the CSV note). The rules in full: `docs/target-vs-achievement.md` §5c, "Kitty on bill by upsell". Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 27, fourth round.

## 10-Oct-2026 (third publish): Kitty on bill, the rule as an upsell %, and a bill is one showroom code + bill number

On the afternoon of 10-Oct-2026, after the part above was pushed, the owner asked why one bill was not in the list (showroom CHK, bill 6802). In the same conversation the owner wrote the rule as a formula and added one instruction. Both are built. They are not published yet.

**Where this stands**

- **Implemented:** yes, on 10-Oct-2026, on the laptop. It has not been committed or sent to the server. [16-Oct-2026: committed by the owner as `a1af44c`.]
- **Tested locally:** on the laptop, with invented bills and with the owner's ten rows typed in as test bills. The results of the final check are the lead's to record in the implementation log (entry of 10 October 2026, late afternoon).
- **Verified in production:** no. Nothing of this was checked on the live system or on real data. No new real figure was seen for this part.
- **Bill 6802 of CHK:** why it was not in the list is not known. The live data was not read, and the bill's report lines were not seen. This part is not a known fix for that bill.

**What changes**

- **The rule is written in the owner's formula.** Upsell % = (Invoice_Amt − SLS) ÷ Invoice_Amt. A sale bill earns its flat amount when its upsell % is the month's **"Min upsell %"** or more; the owner's value is 50. The owner's words: "(Invoice_Amt-SLS)/Invoice_Amt: if Value Get >=50% usko dena h 25,50,100 wala". Both amounts still come from the Payment-Wise Collection report.
- **It pays the same bills.** An upsell of 50% or more is the same as a bill of at least 2 times its SLS. Three of the owner's ten rows (showroom CHK, 2-Oct-2026):

  | Invoice | Invoice amount | SLS paid | Upsell | Upsell % | Result |
  |---|---|---|---|---|---|
  | 6851 | ₹84,930 | ₹40,000 | ₹44,930 | 52.90% | earns the amount |
  | 6874 | ₹54,321 | ₹54,321 | ₹0 | 0% | earns nothing |
  | 6877 | ₹3,85,451 | ₹32,000 | ₹3,53,451 | 91.69% | earns the amount |

  Of the ten, the same six earn the amount (6851, 6877, 6887, 6892, 6894 and 6911) and the same four do not (6874, 6875, 6881 and 6895).
- **A bill is one showroom code + bill number.** The owner's words: "bill number or showroom code ko mila k ek unique id bnana fir calculation krna kyoki chk me bhi bill number 6085 hoga to dlk me bhi". Bill 6085 of CHK and bill 6085 of DLK are two bills. Each is judged on its own amounts and paid to its own RSOs. Bills were already kept apart by showroom. What is new: the payment line and the sale lines of a bill now always meet on the showroom's code. Until now, a line on which the app had not recognised the showroom did not meet the lines of the same showroom on which it had.
- **A bill with no SLS amount is still not counted.** By the formula alone such a bill would read 100%. The rule is for bills that have an SLS amount.
- **How much, and for whom, is as before.** ₹25, or ₹50 for an Antique bill, or ₹100 for a Diamond bill, by the table "Which rate a bill gets". One bill is shared equally between its RSOs, and the scorecard applies.

**What changes by itself when this is published, and what does not**

- **A rule that is already saved stays as it is saved**, with its own words, until a Super admin saves it again. October 2026 is such a month.
  - If October is saved with "Min bill ÷ SLS" (the part above), its section shows the note: "This month's rule is saved as a multiple of the SLS amount (bill ≥ 2 × SLS). A Super admin stores it as an upsell % by opening Edit and saving."
  - If October is still saved on the oldest rule, its section shows the note it shows today: "This month's rule is still on the old method (Kitty discount as a share of the bill). A Super admin moves it to the new method by opening Edit and saving."
- **One thing applies at once, without a save:** for a month saved with "Min bill ÷ SLS", a bill is one showroom code + bill number from the publish on. Where the app has recognised the showroom on every line of a bill, nothing changes. Where it has not, such a line now meets the bill of its own showroom. Whether the real data has such lines is not known.
- **A month still on the oldest rule** (Kitty discount as a share of the bill) is worked out exactly as before.
- **The database is not changed.** No new table, no new column, nothing to migrate.

**What the Super admin does after the publish**

1. Refresh the page. Open Set Targets → Set RSO Incentive and choose October 2026.
2. Press **Edit**. In the section "Kitty on bill" the form now has **"Min upsell %"** where "Min bill ÷ SLS" was, with "(Invoice_Amt − SLS) ÷ Invoice_Amt" under it. Check that it shows **50**. If it is blank, type 50: it is blank only when another number than 2 was saved in "Min bill ÷ SLS", because the app does not turn that number into a % by itself.
3. Set **Rule** to **On**, if bills are to be paid. A rule that is Off pays no bill.
4. Look at the three lines of the table "Which rate a bill gets" and set its rows as wanted.
5. Press **Save incentive**. Until this save October stays on the rule exactly as it is saved now.

Pressing Edit already shows "Unsaved changes" on such a month, before anything is typed: the form has turned the rule into an upsell %, and saving stores it. Cancel leaves the saved rule as it was. Any save by a Super admin stores the upsell %, also a save made for another part of the page. An Admin's save does not change the rule.

The steps in full are in `docs/deploy/PUBLISH_STEPS_2026-10-10c.md`.

**What the screens show after that save**

- **Set RSO Incentive:** the rule's sentence reads "A bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷ invoice amount, is 50% or more." The tile on top reads "Upsell ≥ 50%" under On. "Min upsell %" reads 50%. The note about the older rule is gone.
- **Incentive (₹):** the Kitty on bill line reads, for example, "3 bills with an upsell of 50% or more · Gold Plain 3 bills ₹75". In the "Bill-wise list" a bill reads "bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold Plain → Gold Plain", with ₹25 beside it. The % is cut to two decimals and never rounded up: invoice 6877 reads 91.69, not 91.7.
- **An Admin** sees the section as text, as before.

**A page left open from before the publish**

- **Set RSO Incentive:** once a month is saved as an upsell %, a save from such an old page is refused with "Load the saved configuration before saving." Nothing is saved. Refresh the page and save again.
- **Incentive (₹):** an old page shows a month saved as an upsell % with the older words until it is refreshed. The rupees on it are right.

**Decided while building and not asked of the owner** (batch 27, fifth round, has the list): a saved rule stays as it was saved until a Super admin saves it again; the "50" is a field on the screen, "Min upsell %", which must be more than 0 and less than 100; pressing Edit fills in 50 for a rule saved with "Min bill ÷ SLS" 2 or on the oldest rule, and leaves the field blank for any other saved multiple; a bill with no SLS amount is not counted; and the showroom of a line is the app's own code for the showroom it belongs to, or the code written on the line where the app has not recognised the showroom.

**Not checked yet**

- Anything on the live system or on real data. The ten report rows of the part above are still all that was seen of real data, as a picture.
- Why bill 6802 of CHK was not in the list. If it is still missing after the publish and the save, its line in the Payment-Wise Collection report and its line in the Tag Wise Sales Details report are what is needed to find the reason.
- Whether any payment line or sale line stored in the app is one on which the showroom was not recognised. Only for such lines does "one showroom code + bill number" change which lines make one bill.
- Going back to the older version after a month is saved as an upsell %. Run once on the laptop on invented bills: the older code refuses to show that month's RSO incentive while the rule is On, and pays as before while it is Off; it does not pay a wrong amount. Not tried on the server.
- The phone app, as before.

Sources: `backend/src/services/targets.service.js` (the test as an upsell %, the showroom code + bill number of a bill, the check of the saved rule, the refusal of an old page, what the payout carries), `web/src/pages/targets/SetRsoIncentive.jsx` and `rsoIncentiveModel.js` (the form, the notes and what Edit does), `web/src/pages/targets/targetEditorModel.js` (the Incentive page words and the CSV note). The rules in full: `docs/target-vs-achievement.md` §5c, "Kitty on bill by upsell %: the rules as they are now". Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 27, fifth round.

## 16-Oct-2026: RSO Kitty, a negative cycle carries to the next cycle

The owner sent an image of two tables for one RSO, Table 1 (how the Kitty is paid today) and Table 2 (how it is to be paid), and wrote "only RSO". In Table 2 a negative Kitty cycle is not cut: it pays ₹0, and its negative is taken off the next cycle. This is built as a choice for the month. It is not published yet.

**Where this stands**

- **Implemented:** yes, on 16-Oct-2026, on the laptop. It has not been committed or sent to the server. [16-Oct-2026: committed and published by the owner as `cd23813`.]
- **Tested locally:** on the laptop, with invented figures, the owner's two tables among them. The whole backend suite and the web tests pass, and the screens were checked in a browser at desktop and phone width. The database parts ran on an in-process copy of PostgreSQL, not on a database server.
- **Verified in production:** no. Nothing of this was checked on the live system or on real data. The image's two tables are the only figures seen.

**The new choice**

- **Where:** Set Targets → Set RSO Incentive → card "Kitty — negative cut & periods" → "Negative cut basis". **Name:** "No cut, carry to next cycle". On it the tile "Negative cut" on top reads "No cut", with the caption "Carry forward". [Changed later the same day, see "16-Oct-2026 (second publish)" below: the name is now "Carry to next cycle, cut on last", and the tile shows the saved % over "Last cycle only".]
- It is saved for the month, like the other two choices ("Fixed % (below)" and "Previous period's slab %"). An Admin or a Super admin can set it.

**What it does**

- **A cycle whose Final Value is negative pays ₹0 and is cut nothing.** Its negative becomes the next cycle's **Old Cycle Premature**. Final Value = New Value − PreMature + Old Cycle Premature.
- **A cycle whose Final Value is 0 or more is paid Final Value × its slab %.**
- **The slab is picked by New Value ÷ the cycle's target**, as today. This is the owner's answer: "New Value ÷ Target = 100%". The image's "Ach %" column (Final Value ÷ Target) does not pick the slab. The month's gates (collection target, showroom Kitty) move the slab as before.
- **A negative left after the last cycle ends with the month.** The owner's answer: "Mahine ke saath khatam". Next month starts from 0. [Changed later the same day by the owner, see "16-Oct-2026 (second publish)" below: the last cycle's negative Final Value is now cut at the Deduct %. It still does not reach next month.]
- **The owner's Table 2** (3 cycles of ₹40,000, October's slabs):

  | Cycle | New Value | Old Cycle Premature | PreMature | Final Value | Slab | Incentive |
  |---|---|---|---|---|---|---|
  | 1–10 | ₹10,000 | ₹0 | ₹12,000 | −₹2,000 | none | ₹0 |
  | 11–20 | ₹12,000 | −₹2,000 | ₹16,000 | −₹6,000 | none | ₹0 |
  | 21–31 | ₹10,000 | −₹6,000 | ₹0 | ₹4,000 | 3% | ₹120 |

  Kitty: **₹120**. On today's "Fixed %" at 10% (Table 1) the same RSO's Kitty is **−₹300**.
- **With 1 Kitty period** the month is one cycle: a negative month pays ₹0 with no cut, and a positive month is paid as today. The same holds while a month of several periods is "syncing" and shown as one monthly figure. [Changed later the same day, see below: that one cycle is the last, so a negative month is now cut at the Deduct %, as on "Fixed %".]
- **Only RSO.** The Showroom Manager, Floor Manager and Other Staff Kitty does not change. Kitty on bill, Diamond, Antique and the scorecard work as before.

**Nothing changes by itself when this is published**

- **Every month stays on the choice it is saved on.** "Fixed %" and "Previous period's slab %" are worked out exactly as before, so July to September, and October until it is saved on the new choice, pay what they pay today.
- **A month whose plan is not saved follows last month's plan**, as before. Once October is saved on the new choice, November and later follow it until their own plan is saved.
- **A finalized month** keeps its saved figures. It takes the new choice only if it is saved on it and "Re-finalize" is pressed.
- **The database gets one change:** the check on the stored choice is widened so that the third value can be saved (a new migration). No table, no column and no stored row changes. If the migration is not run and the database still has the old two-value check, a save on the new choice is refused with the message "“No cut, carry to next cycle” cannot be saved yet: the database update for it has not been applied. Nothing was saved."; nothing is saved, and everything else works as before. If the database has no such check at all, that save works even before the migration, and the migration adds the three-value check.

**What the Super admin or the Admin does after the publish**

1. Refresh the page. Open Set Targets → Set RSO Incentive and choose October 2026.
2. Press **Edit**. In "Kitty — negative cut & periods" set **"Negative cut basis"** to **"No cut, carry to next cycle"**. Leave "Deduct % of negative" as it is: its hint now reads "Not used: a negative cycle carries to the next". Leave "Kitty periods" as it is.
3. Press **Save incentive**.

The steps in full, with the server steps, are in `docs/deploy/PUBLISH_STEPS_2026-10-16.md`.

**What the screens show after that save**

- **Set RSO Incentive:** "Negative cut basis" reads "No cut, carry to next cycle". The tile "Negative cut" reads "No cut", with the caption "Carry forward". The saved Deduct % still shows exactly as saved in the card ("Deduct % of negative: 10%", for example); nothing is cut with it. "How negative cuts and periods work" explains the new choice with Table 2 as its example. [Changed later the same day, see below: the Deduct % is now used on the last cycle; the choice, its hint, the tile and the help read accordingly.]
- **Incentive (₹):** on an RSO's Kitty line each cycle reads in the owner's column words and in full rupees, for example "P2 · 11–20 Oct · target ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature −₹2,000 · PreMature ₹16,000 · Final Value −₹6,000 → carried to P3", with ₹0 beside it. "PreMature" is the sheet's "Current Cycle PreMature Value", and the % after New Value is New Value ÷ Target. A paid cycle ends "→ slab 3%". A negative last cycle ends "→ not carried (month ends)". No "cut" appears. The month's net on the Kitty line no longer says "← paid on this", because the pay is worked out cycle by cycle. [Changed later the same day, see below: a negative last cycle now ends "→ cut −₹900 @10% (last cycle)", and the Kitty line names the cut.]
- **Download CSV:** unchanged. The Kitty column is the Kitty total (Table 2: 120).
- **Mid-month:** a cycle that has not started has New Value ₹0. If the cycle before it is negative, the last cycle can read "→ not carried (month ends)" before the month is over. That is a live figure; it changes as the cycle's business comes in. [Changed later the same day by the owner, see below: a cycle that has not started now reads only "target ₹40,000 · starts 21 Oct" with "—", and nothing is carried into it before its first day.]

**A page left open from before the publish**

- **Set RSO Incentive:** such a page does not know the new choice. It shows a month saved on it as "Fixed % (below)", but it can no longer put that month back on "Fixed %". On a month whose choice in effect (its own saved plan, else last month's plan) is the new one, a save from such a page is refused with "Load the saved configuration before saving.", and nothing is saved. Refresh the page and make the change again. On a month on "Fixed %" or "Previous period's slab %" a save from it works as before. From the refreshed page a month on the new choice can be switched back to "Fixed %" as usual. Refresh every open page after the publish all the same.
- **The installed Android app** is such a page until a new app (APK) is installed: save a month on the new choice from the browser.
- **Incentive (₹):** such a page shows a month on the new choice with the older words ("cut −₹0" on a negative cycle) until it is refreshed. The rupees on it are right.

**Decided while building and not asked of the owner** (batch 28 has the list): the choice is per month and old months do not move; with 1 period (or while the cycles sync) a negative month pays ₹0 with no cut; a Final Value of exactly 0 pays ₹0 and carries nothing; the month's gates are shown even on a Kitty line whose cycles all paid ₹0; the Deduct % stays on the screen and is kept, unused; the negative dropped at the month end is not shown as a figure; the downloaded file is unchanged.

**Not checked yet**

- Anything on the live system or on real data: whether October's real cycles read as the owner's sheet expects is first seen after the publish and the save.
- The migration on the real database. It was run on six kinds of test database on the laptop.
- Going back to the older version after a month is saved on the new choice. By its code the older version would cut that month at its Deduct % again, as in Table 1. Not tried.
- The phone app, as before.

Sources: `backend/src/services/targets.service.js` (the walk through the cycles, `kittyCarryWindows`, the monthly case, the saved choice, the refusal of an old page and the message when the migration has not run), `backend/db/targets-schema.sql` and `backend/db/migrations/2026_10_16_kitty_carry_next_period.sql` (the widened check), `backend/db/migrate.js` (the migration's place), `web/src/pages/targets/SetRsoIncentive.jsx` and `rsoIncentiveModel.js` (the choice, its hint and its help), `web/src/pages/targets/RsoIncentivePayout.jsx` and `targetEditorModel.js` (the cycle rows), `web/src/anvatrix/targets-bridge.css` (the phone layout). The rules in full: `docs/target-vs-achievement.md` §5c, "Kitty — No cut, carry to next cycle". Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 28.

## 16-Oct-2026 (same publish): a Super admin can undo a finalize

The owner wrote that a Super admin needs the right to undo an incentive after it is finalized, because October's Showroom Manager incentive was finalized by mistake and no longer calculates live: "ek yaar Super Admin ko Right chaiye ki incentive finalizz hone ke baad wo unko undu kr paye galti se finaliz ho gya oct ka showroom manager ka to ab wo live nhi claculte kr paa rha h". This is built. It is not published yet; it goes out with the part above.

**Where this stands**

- **Implemented:** yes, on 16-Oct-2026, on the laptop. It has not been committed or sent to the server. [16-Oct-2026: committed and published by the owner with the part above as `cd23813`.]
- **Tested locally:** on the laptop, with invented data. The whole backend suite and the web tests pass, and the payout page was checked in a browser at desktop and phone width: a Super admin undoes a finalized Showroom Manager month, the RSO tab of the same month stays finalized, and an Admin sees no button. The database parts ran on an in-process copy of PostgreSQL, not on a database server.
- **Verified in production:** no. Nothing of this was checked on the live system or on real data.

**What changes**

- **A new button, "Undo finalize",** on Sales → Incentive (₹), on every tab (RSO, Showroom Manager, Floor Manager, Other Staff). It shows only to a **Super admin**, only on a tab that is finalized, and only on its saved figures (not while "View live" is on). It sits right after "View live"; on a phone it is behind "More actions".
- **It removes that tab's saved figures (the snapshot) for that month.** After it the tab is worked out live again, for everyone who can see it, exactly as before it was first finalized. "Finalize & Save" shows again where "Re-finalize" was, and it works as a first finalize.
- **A reason is required** (3 to 500 characters), as for Unlock. It is recorded with the Super admin's name.
- **The removed figures stay on record.** The change history keeps the whole removed snapshot, every person's amount and the total, as "Finalize undone": on Set Staff Incentive for Showroom Manager, Floor Manager and Other Staff, on Set RSO Incentive for RSO.
- **One month and one tab per undo.** Undoing October's Showroom Manager does not touch October's RSO, Floor Manager or Other Staff figures, nor the month's targets, plan, scores or lock. A locked month can be undone, as it can be finalized, and stays locked.
- **An Admin cannot undo.** The button is not shown to an Admin, and the server refuses an Admin too. Finalize and Re-finalize stay with Admin and Super admin, as before.

**What changes by itself when this is published, and what does not**

- **Nothing moves by itself.** Every finalized month and tab stays finalized until a Super admin presses "Undo finalize" on it.
- **RSO tab only:** a month whose RSO plan was never saved for that month itself cannot be undone (Finalize refuses such a month, so it could never be finalized again). The page says: "Save this month's plan on Set RSO Incentive before undoing its finalize: without its own plan the month could not be finalized again. Nothing was changed: the month stays finalized." Save the month's plan on Set RSO Incentive first.
- **The database gets one change:** the change history's list of allowed actions gains `unfinalize`. It is in a file the publish already runs every time (Step 5); no table, no column and no stored row changes. If Step 5 is not run, "Undo finalize" is refused with "Undo finalize needs the database update of this release, which has not been applied yet. Nothing was changed: the month stays finalized." Nothing is removed; run Step 5 and press it again (no restart needed). Everything else works as before.

**What the Super admin does after the publish**

1. Refresh the page. Open Sales → Incentive (₹), choose October 2026 and the **Showroom Manager** tab. It shows "✓ Finalized".
2. If the button reads "View saved", press it first. Then press **"Undo finalize"**.
3. The dialog reads "Undo finalize — Showroom Manager incentive, Oct 2026?" and names how many managers and how many rupees are removed. Type the reason in "Reason (required)" and press the red **"Undo finalize"**.

The steps in full are in `docs/deploy/PUBLISH_STEPS_2026-10-16.md`, "Publish ke baad, kaam 1".

**What the screens show after the undo**

- **Incentive (₹):** the message "Finalize undone — Showroom Manager incentive for Oct 2026 is live again." The tab reads "Live · config-driven" instead of "✓ Finalized", with "Finalize & Save" instead of "Re-finalize", and the live figures. They can differ from the removed ones, because the live figures read today's data and each person's role of today. The RSO, Floor Manager and Other Staff tabs read as before.
- **Set Staff Incentive → October 2026 → Change history:** a new entry "Finalize undone" with the Super admin's name and reason, "Removed: run, payouts", and each removed row with its amount.
- **On a finalized tab, the note "Saved snapshot — finalized …"** gains one sentence for a Super admin: "“Undo finalize” removes this snapshot, so the month is worked out live again for everyone until it is finalized again."

**A page left open from before the publish**

- **Incentive (₹):** such a page has no "Undo finalize". Refresh it.
- **The installed Android app** has no "Undo finalize" until a new app (APK) is installed: undo from the browser.

**Decided while building and not asked of the owner** (batch 29 has the list): the undo works on all four tabs, not only Showroom Manager; a reason is required; the RSO tab keeps the month's plan when its snapshot is removed; the change history records it under its own action, "Finalize undone", with the removed figures; the undo ignores the month lock, as finalize does; the button is shown only on the saved figures; a tab that is not finalized is refused with "This month's … incentive is not finalized; there is nothing to undo."

**Not checked yet**

- Anything on the live system or on real data: whether October's Showroom Manager tab reads live after the undo is first seen after the publish.
- The widened list on the real database. It was run on the laptop, on an in-process copy of PostgreSQL, with the old list and the new one.
- Going back to the older version after an undo: the undone tab stays live, and the older change history shows the entry as `unfinalize`. After an undo, the older version's `npm run migrate` stops at the change history file; the way back does not run it. Read from the code and tried on the laptop copy only.
- The phone app, as before.

Sources: `backend/src/services/targets.service.js` (`unfinalizeIncentive`, `unfinalizeStaffPayout` and their shared helper), `backend/src/controllers/targets.controller.js` and `backend/src/routes/targets.routes.js` (the route `POST /api/targets/incentive-unfinalize`, Super admin only), `backend/src/services/entityChange.service.js` and `backend/db/migrations/2026_09_20_entity_change_events.sql` (the action `unfinalize`), `web/src/pages/targets/RsoIncentivePayout.jsx` and `targetEditorModel.js` (the button, the dialog and the note), `web/src/pages/org/entityHistoryModel.js` and `EntityHistoryPanel.jsx` ("Finalize undone"), `web/src/api/targets.js`. The rules in full: `docs/target-vs-achievement.md` §5c, "Undo finalize". Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 29.

## 16-Oct-2026 (second publish): RSO Kitty, the last cycle is cut, and a cycle that has not started is not computed

After the morning's publish the owner saw "Deduct % of negative 10%" on October's card, on a month saved on the carry choice, and was told that on this choice it is not used. The owner wrote "last wale mese cut hoga he" and "last wale me to cut krna he hame" (the last cycle has to be cut), "yaha jitna likha ho utna samje" (pointing at the 10%: take it as whatever is written here) and "% cut hona chaiye" (it should be a % cut). Asked what the cut is taken on, the owner chose "Final Value par: −₹900". At about 09:45 IST the owner added: "ek baat or jab tak cyce start na ho tab tak prematur value us cycle me mt dikana na he uski clauclation . esa na ho ki cyclce 11-20 me -1000 h wo cycle me 21 se 31 me bhi dikha di or value bhi - me ho rhe ho" (until a cycle has started, do not show the premature value in it and do not work it out; cycle 11–20 at −1,000 must not already show in cycle 21–31 as a negative). Both are built. They are not published yet.

**Where this stands**

- **Implemented:** yes, on 16-Oct-2026, on the laptop. It has not been committed or sent to the server.
- **Tested locally:** on the laptop, with invented figures, the owner's worked examples among them. The whole backend suite and the web tests pass, and Set RSO Incentive and Incentive (₹) were checked in a browser at desktop and phone width. The database parts ran on an in-process copy of PostgreSQL, not on a database server.
- **Verified in production:** no. Nothing of this was checked on the live system or on real data.

**What changes**

- **The choice has a new name: "Carry to next cycle, cut on last".** It is the same stored choice as the morning's "No cut, carry to next cycle"; only what it does on the last cycle changed.
- **Cycles before the last: as this morning.** A cycle whose Final Value is negative pays ₹0 and is not cut, and its negative becomes the next cycle's Old Cycle Premature. A cycle whose Final Value is 0 or more is paid Final Value × its slab %, the slab picked by New Value ÷ the cycle's target.
- **The last cycle: a negative Final Value is cut at the month's "Deduct % of negative".** The cut is on the whole Final Value, the negative carried into it included. The owner's example at 10%:

  | Cycle | New Value | Old Cycle Premature | PreMature | Final Value | Incentive |
  |---|---|---|---|---|---|
  | 1–10 | ₹10,000 | ₹0 | ₹12,000 | −₹2,000 | ₹0, carried |
  | 11–20 | ₹12,000 | −₹2,000 | ₹16,000 | −₹6,000 | ₹0, carried |
  | 21–31 | ₹2,000 | −₹6,000 | ₹5,000 | −₹9,000 | cut 10% = −₹900 |

  Kitty: **−₹900**. Not −₹300 (10% of the last cycle's own −₹3,000), and not ₹0.
- **The rate is the field as saved.** 10 cuts 10%, 12.5 cuts 12.5%, 0 cuts nothing.
- **A last cycle that ends at 0 or more is not cut.** The owner's Table 2 still pays **₹120**.
- **The Kitty line can go below ₹0**, as it already can on "Fixed %". A negative RSO total is recovered in full; the scorecard's payout % does not shrink it.
- **With 1 Kitty period**, or while a month of several periods is "syncing" and shown as one monthly figure, the month is one cycle and it is the last: a negative month is cut at the Deduct %, as on "Fixed %".
- **A cycle that has not started is not shown or worked out.** A cycle starts on its first day, by the date in India. Until then nothing is carried into it, it has no Final Value and no cut, and the Kitty line counts only the cycles that have started. On its first day the carry applies at once, and on the last cycle the cut too, even before the cycle has any business; its own business then changes the figures as it comes in. A past month has every cycle started, so it is worked out as before.
- **Nothing crosses a month,** as before. Only RSO, as before. "Fixed %", "Previous period's slab %", Kitty on bill, Diamond, Antique and the scorecard work as before.

**What changes by itself when this is published, and what does not**

- **October 2026 changes at the publish, without a save,** because it is already saved on this choice. Today, 16-Oct, P1 (1–10) and P2 (11–20) have started and P3 (21–31) has not: P3 reads "starts 21 Oct", and a negative P2 is no longer shown in it. From 21 Oct a negative P3 is cut at October's Deduct %.
- **November and later** follow October's plan until their own plan is saved, as before, so they follow these rules too.
- **Months on "Fixed %" or "Previous period's slab %"** pay exactly what they paid.
- **A finalized month** keeps its saved figures, as before. A month finalized on this choice before the publish shows no cut on its last cycle until it is re-finalized (or a Super admin undoes its finalize).
- **The database is not changed.** No new table, no new column, nothing to migrate, and no stored value changes: the cut reads the "Deduct % of negative" that October already holds.

**What the Super admin or the Admin does after the publish**

Nothing has to be saved. Refresh the page, then check one RSO of October on Incentive (₹). The steps in full, with the server steps, are in `docs/deploy/PUBLISH_STEPS_2026-10-16b.md`.

**What the screens show**

- **Set RSO Incentive:** "Negative cut basis" reads "Carry to next cycle, cut on last". The hint under "Deduct % of negative" reads "Cut on the last cycle's negative Final Value". The tile "Negative cut" shows the saved %, e.g. "10%", with the caption "Last cycle only". "How negative cuts and periods work" explains the choice with the owner's −9,000 → −₹900 example.
- **Incentive (₹), a cut last cycle:** "P3 · 21–31 Oct · target ₹40,000 · New Value ₹2,000 (5%) · Old Cycle Premature −₹6,000 · PreMature ₹5,000 · Final Value −₹9,000 → cut −₹900 @10% (last cycle)", with −₹900 beside it. The Kitty line above the cycles reads "… · pay ₹0 − cut ₹900".
- **Incentive (₹), a cycle that has not started:** "P3 · 21–31 Oct · target ₹40,000 · starts 21 Oct", with "—" beside it. The cycle before it still reads "→ carried to P3". For example, on 16 Oct an RSO with P1 paid ₹300 and P2 at −₹1,000 reads ₹300 on the Kitty line, with no cut. From 21 Oct the same RSO's P3 reads "Old Cycle Premature −₹1,000 · … · Final Value −₹1,000 → cut −₹100 @10% (last cycle)", and the Kitty line reads "pay ₹300 − cut ₹100" and ₹200, until P3's business comes in.
- **A negative last cycle with no cut on it** (a snapshot finalized before this publish, or a Deduct % of 0) still reads "→ not carried (month ends)".
- **Download CSV:** unchanged. The Kitty column is the Kitty total, so the owner's example prints −900.

**A page left open from before the publish**

- **Incentive (₹):** such a page shows a cut last cycle as "→ not carried (month ends)" (its amount and the Kitty total are right), and a cycle that has not started with "Final Value not reported". Refresh it.
- **Set RSO Incentive:** such a page shows the morning's name, hint and tile until it is refreshed. A save from it on a month on the carry choice works as before; the rule itself is in the server.
- **The installed Android app** shows the older words until a new app (APK) is installed. The rupees are right.

**Decided while building and not asked of the owner** (batch 30 has the list): with 1 period, or while the cycles sync, a negative month is cut at once; the Kitty line has no floor; the cut is taken in paise; the gates never move the cut; the choice was renamed; a cycle starts at 00:00 India time on its first day; a cycle that has not started still counts its own figures in "achieved" and "net" but shows none of them; a Finalize done before the last cycle starts stores it as not started; the help paragraph does not describe the "not started" rule; no database change.

**Not checked yet**

- Anything on the live system or on real data: whether October's real P2 and P3 read as the owner expects is first seen after the publish (P3's "starts 21 Oct" on the day of the publish, the cut from 21 Oct).
- Going back to the morning's version after this publish: by its code the morning's rule comes back at once (no cut on the last cycle, and a cycle that has not started shows the carried negative again), and no stored value changes. Not tried.
- The phone app, as before.

Sources: `backend/src/services/targets.service.js` (`kittyCarryWindows`: the last-cycle cut and the cycles not started; `istTodayYmd`; the monthly case; `computeIncentive`'s date), `backend/db/targets-schema.sql`, `backend/db/migrations/2026_10_16_kitty_carry_next_period.sql` and `backend/db/migrate.js` (comments only), `web/src/pages/targets/SetRsoIncentive.jsx` (the name, the tile, the hint and the help), `web/src/pages/targets/targetEditorModel.js` and `RsoIncentivePayout.jsx` (the cycle rows and the Kitty line). The rules in full: `docs/target-vs-achievement.md` §5c, "Kitty — Carry to next cycle, cut on last". Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 30.

## 22-Oct-2026: Incentive (₹), Download Excel, and what every slab and condition would pay

The owner asked for the full details of every person in the downloaded file, and for "agar ye karoge to itna ho jayega" (if you do this, it becomes this much), and wrote: "agar store 80% kr leta to is value pr kitna earn hota agar (5 pr ye mil rha h to 10 pr kitna milat 11 pr kitan  or ese har incentoive pr chiaye muje ui me bhi or excel me bhi sabhi condetions ko leke bs special tage jese mt krna" (if the store had made 80%, how much would have been earned on this value; if at 5 this is paid, how much at 10, how much at 11; like this on every incentive, on the screen and in the Excel, with every condition; just not for things like special tags). The download of today must stay as it is: "abhi jese download ho rha h wo to chahiye he chahiye". Asked who should see it, the owner answered: everyone, the RSO too; every slab and every condition; with scoring when it is on; and "kal ko change ho to ye uske hisab se khud ko adjust kr le" (if it changes tomorrow, it should adjust itself). This is built. It is not published yet.

**Where this stands**

- **Implemented:** yes, on 22-Oct-2026, on the laptop. It has not been committed or sent to the server. [22-Oct-2026, afternoon: committed and pushed by the owner as `c618359`.]
- **Tested locally:** on the laptop, with invented data. The whole backend suite and the web tests pass. With the new part taken out, every payout the tests produce is the same as before, to the paisa. Files from the new Excel writer opened in Excel on the laptop with no repair message. The browser check and the check of a downloaded file on the owner's laptop were still to come when this was written; see `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md`.
- **Verified in production:** no. Nothing of this was checked on the live system or on real data.

**What changes**

- **"Download CSV" is unchanged.** The same file, the same columns, the same numbers.
- **A new button, "Download Excel",** right after "Download CSV", wherever "Download CSV" shows. It saves `incentive-<tab>-<month>.xlsx`, for example `incentive-rso-2026-10.xlsx`, with five sheets:
  - **Report info:** the lines at the top of the CSV (month, class, view, as-of time, notes), as Field and Value.
  - **Payout:** exactly the CSV's columns and numbers.
  - **Details:** every line of each person's opened row, in the same words: Diamond and Antique with showroom share or target and achieved, the slab, notes such as "Store sale was below 80% → slab down", Kitty with each cycle (P1, P2, P3), Kitty on bill with its bills, Collection, Special, the scoring block, then a Total line. Whatever the month's plan uses decides which lines appear.
  - **Slab ladder:** every slab of every slab-based head, for each person (below).
  - **If conditions met:** every condition, for each person (below).
  - [22-Oct-2026, afternoon: the last two sheets are now "What you could get" and "Slab table", and Details no longer has the "If … had reached" lines. See the last part of these notes.]
- **Inside each opened row on Incentive (₹), three new things:** [22-Oct-2026, afternoon: all three are replaced by one small slab table under each head and one "What you could get" box, shown only while the month is running. See the last part of these notes.]
  - **Under a condition's note** ("Store sale was below 80% → slab down"), what that head would pay had the condition been met, on today's figures, e.g. "If store sale had reached 80%: ₹1,358 → ₹1,629 · MMK needs ₹45,00,000 more". While the month runs it also says how much the showroom or the person must add.
  - **"Slab ladder"** at the foot of Diamond, Antique, Kitty and Collection (staff tabs: Sale, Diamond, Antique, Kitty). Press it to open a table of every slab of that head, as many as the month's plan has:
    - **At this rate:** that slab's rate on the value the head is paid on today ("at 5% this, at 10% that"). For example, own sale ₹5,43,017 at 0.25% is ₹1,358, at 0.3% ₹1,629.
    - **If reached:** what the head and the whole incentive would come to if that slab were reached, with today's conditions; where it differs, also **"If reached, all conditions met"**.
    - **Today:** "paid today" on today's slab, "reached (−1 slab)" where a condition moved it down, and, while the month runs, on each higher slab how much must be added to reach it and what it then pays, e.g. "add ₹1,23,457 → pays ₹2,400 · incentive ₹36,613".
    - A Kitty month with cycles has one table per cycle (P1, P2, P3), each titled with its dates and its Final Value. "₹ to add" shows only in the cycle that is running.
  - **"If conditions met"**, a card after the heads: every condition that works against the person today, and every reward condition not met, each on its own, with what each head and the whole incentive would be had it been met. Then "If every condition were met", "Top slab on every head, every condition met" and, when the month is scored, the same at the best scoring tier. Then the incentive at each scoring payout tier.
- **Every figure follows the scorecard** when the month is scored, as the payout does.
- **Special tags, the tag bonus and Kitty on bill get none of this.** They show as today ("bs special tage jese mt krna").
- **On all four tabs:** RSO, Showroom Manager, Floor Manager and Other Staff. Each tab shows its own heads.
- **Who sees it: everyone who sees the row.** An RSO sees it on their own row (and in their own Excel), a manager for their showroom's people, an Admin and a Super admin for everyone. An RSO therefore now sees the slab thresholds and rates of their own heads. Set RSO Incentive and the month's plan itself stay with the Super admin and the Admin.
- **Nothing is fixed in the code.** The slabs, conditions, cycles and scoring tiers come from the month's saved plan. If the plan is changed, these figures follow it at once, with no new publish. The one exception is the staff rule "store sale below 80%", which is in the code today, as before.

**What changes by itself when this is published, and what does not**

- **No payout changes.** Every amount, total and finalized figure stays exactly as it is. The new figures are worked out beside the payout and never change it.
- **Never a wrong figure:** before a row gets these figures, the server works the row out again and must get its payout back to the paisa. If it does not, that row shows no ladder and no if-met lines at all, rather than a wrong figure.
- **A finalized month** shows none of this on its saved figures, and the Excel's last two sheets say why. An Admin or a Super admin sees it with "View live". After October is finalized, RSOs see October without it. [22-Oct-2026, afternoon: a month that is over now shows none of this, "View live" included.]
- **The database is not changed.** No new table, no new column, nothing to migrate, nothing to save.
- **The page's data is larger.** For about 200 RSOs it is about 2.3 MB instead of 0.4 MB before compression, about 160 KB over the network after the compression the server already applies, and the server takes about 30 ms more. The page reads it every 10 minutes, as before. Not tried on a slow phone connection.

**What the Super admin or the Admin does after the publish**

Nothing has to be saved. Refresh the page, open an RSO row of October 2026 on Incentive (₹), and press "Download Excel" once. The steps in full, with the server steps, are in `docs/deploy/PUBLISH_STEPS_2026-10-22.md`.

**A page left open from before the publish**

- **Incentive (₹):** such a page has no "Download Excel", no ladder and no if-met lines. Refresh it.
- **The installed Android app** has none of them until a new app (APK) is installed. The rupees are right.

**Decided while building and not asked of the owner** (batch 32 has the list): "₹ to add" shows only while the month, or that Kitty cycle, is running; "If reached" is worked out at the slab's threshold; a condition met moves every head that reads the same figure (the staff Sale slab with the 80% rule, the RSO Collection slab with Kitty's collection condition); rupees added are scored again, while a condition met or a slab reached keeps today's payout %; an added sale is an ordinary sale, not on a special tag; a finalized month says why it has no ladder, in words that depend on whether the reader has "View live"; Finalize does not work out these figures.

**Not checked yet**

- Anything on the live system or on real data. The first real check is after the publish.
- The browser check and a downloaded file opened on the owner's laptop, until the progress file says they are done.
- The phone app, as before.

Sources: `backend/src/services/incentiveWhatIf.js` (new: the figures and the check against the payout), `backend/src/services/targets.service.js` (additions only: the inputs it hands over, and the what-if on each live row), `web/src/utils/xlsxWriter.js` (new: the Excel writer), `web/src/pages/targets/payoutWorkbook.js` (new: the five sheets and the words), `web/src/pages/targets/RsoIncentivePayout.jsx` (the button, the condition lines, "Slab ladder", "If conditions met"), `web/src/pages/targets/targetEditorModel.js` (the CSV's columns, shared with the Payout sheet; the CSV is unchanged), `web/src/anvatrix/targets-bridge.css` (the ladder at desktop and phone width). Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 32.

## 22-Oct-2026 (afternoon): Incentive (₹), the what-if made simple

At 13:05 the owner wrote: "BHAI EXCEL WALI REPORT OR UI SAMJHNA BHUT HE NUSHKIL HO EK 10TH CLASS KA BACHA BHI SAMJH JAYE ESA BNAO" (the Excel report and the screen are very hard to understand; make them so that even a 10th-class student understands). Shown a simpler design, the owner chose Simple English, chose one table for Kitty "but agar cycle nikl gya to usko mt cherdo" (if a cycle has gone by, do not touch it), and added "curnet opporchunaty ke base pr" (on the basis of the current opportunity). This is built. It is not published yet.

**Where this stands**

- **Implemented:** yes, on 22-Oct-2026, on the laptop, on top of the morning's part. It has not been committed or sent to the server. [22-Oct-2026, about 15:00: committed and pushed by the owner as `5211545`, and published.]
- **Tested locally:** on the laptop, with invented data. The payout tests and the web tests pass; every payout is the same as before, to the paisa, and "Download CSV" is the same file byte for byte. The browser check and a downloaded file opened on the owner's laptop are recorded in `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md` ("Round 2").
- **Verified in production:** no. Nothing of this was checked on the live system or on real data.

**What changes**

- **Only while the month is running.** A month that is over shows nothing more to reach, on the page and in the Excel ("This month is over, so there is nothing more to reach."), "View live" included.
- **Under each slab-based head** (Diamond, Antique, Collection, Kitty with one cycle; staff: Sale, Diamond, Antique, Kitty), below its lines of today, which do not change:

  ```
  Your Diamond sale: ₹5,43,017
  You get 0.25% now (store sale below 80%, so 1 slab down)
    Slab     On this sale
    0.2%     ₹1,086
    0.25%    ₹1,358   ← you get this now
    0.3%     ₹1,629   ← if store sale reaches 80%
    0.35%    ₹1,901   (top slab)
  Next slab: sell ₹23,52,475 more Diamond → Diamond pays ₹8,686 at 0.3% (store sale below 80%, so 1 slab down)
  ```
  Each amount is that slab's rate on today's value. On the top slab the last line reads "You are on the top slab."
- **Kitty with cycles:** the P1 / P2 / P3 lines stay as they are. Only the running cycle gets a table: Slab, On this Kitty, Add more Kitty, Then P3 pays. A cycle that is over gets one line, "P1 and P2 are over, so they stay as they are."; a cycle not started, "P3 starts 21 Oct.". When a month-level condition would still lift them, the lines read "P1 and P2 are over, so more Kitty does not change them." and "If collection reaches 75%, P1 and P2 also go up.", because the payout checks such a condition on the whole month.
- **One box after the heads, "What you could get":** Now; "If store sale reaches 80%" with the gain, e.g. "(+₹3,141)", and what is needed ("MMK needs ₹99,55,570 more sale."); "If both are met"; "If every head reaches its top slab"; each scoring tier above today's; "Top slab everywhere + best score". It ends with one note: "Figures use today's sales. Special tags and Kitty on bill are paid as shown."
- **"If every head reaches its top slab" leaves a cycle that is over on the slab it reached.** Only the running cycle and the month-level heads go to their top slab.
- **Gone:** the "If store sale had reached 80%: …" line under a condition's note, the "Slab ladder" button and table, and the "If conditions met" card.
- **Download Excel:** five sheets, Report info, Payout, Details, **What you could get** (one row per person: Now and one column per line of the box) and **Slab table** (every slab of each head; for Kitty the running cycle only). "Slab ladder" and "If conditions met" are gone, and Details has no "If … had reached" lines.
  [22-Oct-2026, 15:00: Details and Slab table are replaced by one sheet per head (Diamond, Antique - PJWS, Kitty and the others). See the last part of these notes.]

**What does not change**

- **No payout changes,** and "Download CSV" is the same file. Who sees it is as in the morning's part: everyone who sees the row.
- **The database is not changed.** Nothing to migrate, nothing to save.

**What the Super admin or the Admin does after the publish**

Nothing has to be saved. Refresh the page, open an RSO row of October 2026 on Incentive (₹), and press "Download Excel" once. The steps in full are in `docs/deploy/PUBLISH_STEPS_2026-10-22b.md`.

**A page left open from before the publish** shows the older lines (or none, if the morning's part was not published either) until it is refreshed. The installed Android app shows them until a new app (APK) is installed. The rupees are right.

**Decided while building and not asked of the owner** (batch 33 has the list): a month that has not begun is treated like one that is over; under a slab down, "Next slab" names the rate and the reason, so its figure reads one way; the Kitty lines change when a condition still lifts a cycle that is over; gains are worked in whole rupees; no scoring lines on a negative incentive.

**Not checked yet**

- Anything on the live system or on real data.
- On a phone of 360–375 px, two long markers still take two lines (the amounts do not move).
- The phone app, as before.

Sources: `backend/src/services/incentiveWhatIf.js` (only while the month runs; the top slab leaves a cycle that is over alone), `web/src/pages/targets/payoutWorkbook.js` (the words, the box and the two new sheets), `web/src/pages/targets/RsoIncentivePayout.jsx` (the table under each head and the box), `web/src/anvatrix/targets-bridge.css` (desktop and phone). Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 33.

## 22-Oct-2026 (third publish): Incentive (₹), the Excel with one sheet per head

At 14:55 the owner sent a screenshot of the Details sheet of a real October file and wrote: "excel me kuch samjh he nhi aa rha h yaar Muje Diamond, PJWS, Kitty ka alag alag sheet bna do yaar samjh he nhi aa rha h colon wise chaiye muje or easy to understand chaiye target ach posibilty ke sath abhi gichpich hui h" (nothing in the Excel makes sense; make separate sheets for Diamond, PJWS and Kitty, column-wise and easy to understand, with target, achievement and possibility; right now it is a jumble). Shown a preview, the owner answered at 15:00: "Aisa banao, purani 2 sheet hata do" (make it like this, remove the old 2 sheets). This is built. It is not published yet.

**Where this stands**

- **Implemented:** yes, on 22-Oct-2026, on the laptop, on top of the afternoon's part. It has not been committed or sent to the server.
- **Tested locally:** on the laptop, with invented data. The web tests and the build pass; the Payout sheet, What you could get and "Download CSV" are as before. The browser check and a downloaded file opened on the owner's laptop are recorded in `docs/implementation/INCENTIVE_EXCEL_WHATIF_PROGRESS.md` ("Round 3").
- **Verified in production:** no. Nothing of this was checked on the live system or on real data.

**What changes: only "Download Excel"**

- **Gone:** the Details and Slab table sheets.
- **New: one sheet per head,** one row per person and one thing per column. RSO tab: Report info, Payout, **Diamond**, **Antique - PJWS**, **Kitty**, **Collection**, **Kitty on bill**, **Scoring**, What you could get. Staff tabs: Report info, Payout, **Sale**, **Diamond**, **Antique - PJWS**, **Kitty**, **Scoring**, What you could get. A sheet comes only when someone in the file has that head (Scoring only when the month is scored). Excel does not allow "/" in a sheet name, so the sheet is "Antique - PJWS".
- **Each head sheet, left to right:** Emp Code, Name, Showroom; what the head is measured on (Target, Achieved, Ach %, or for showroom share: Showroom Diamond sale, Showroom total sale, Showroom share %, Own sale); Condition ("Store sale below 80% → 1 slab down"); Slab now ("0.25%"); the pay; the head's incentive, the same as on the Payout sheet. Then the possibility columns: "At 0.2% (₹)", "At 0.25% (₹)" … one per slab on today's value; "If store sale reaches 80% (₹)"; "Next slab: sell more (₹)", "Next slab: paid at" and "Next slab: you get (₹)", the same next slab the page shows.
- **Kitty:** a group of columns for each cycle (P1, P2, P3: Target, New Value, Ach %, PreMature, Old Cycle Premature, Final Value, Slab, Pays), then Kitty incentive; possibility columns only for the running cycle, e.g. "P3 next slab: add Kitty (₹)". A month with one cycle shows the cut in its own column.
- **Kitty on bill:** one row per bill (Bill no, Bill showroom, Date, Bill, the month's measure, Paid as, RSOs on bill, Your share with paise).
- **Scoring:** Score %, Payout %, Base and Final incentive, each parameter's actual, target, ach %, weight and score, and the incentive at each higher score tier.
- **Easy to read:** numbers are numbers (whole rupees like the Payout sheet), a blank means "does not apply" (never ₹0), and the header row and Emp Code, Name, Showroom stay in place while scrolling.
- **A month that is over or finalized:** the head sheets show the figures without possibility columns, with one line on top saying why, e.g. "This month is over, so there are no possibility columns."

**What does not change**

- **No payout changes.** "Download CSV", the Payout sheet and What you could get are the same. The page and the server are not changed.
- **The database is not changed.** Nothing to migrate, nothing to save.

**What the Super admin or the Admin does after the publish**

Nothing has to be saved. Refresh the page, open October 2026 on Incentive (₹) and press "Download Excel" once. The steps in full are in `docs/deploy/PUBLISH_STEPS_2026-10-22c.md`.

**A page left open from before the publish** may still download the old sheets, or no file at all, until it is refreshed.

**Decided while building and not asked of the owner** (batch 34 has the list): "If store sale reaches 80%" shows the head's whole incentive then; parts that would miss their head by ₹1 keep paise; extra columns where the figures need them ("Pn Ach %", "Special tag sale", "Slab paid on", "Next slab: paid at", a Kitty "Note"); a slab that is not known reads "Not known".

**Not checked yet**

- Anything on the live system or on real data.
- The page still reads "slab ₹2,000 @2000%" for a flat RSO slab; the Excel says "₹2,000".

Sources: `web/src/pages/targets/payoutWorkbook.js` (the sheets and their columns), `web/src/utils/xlsxWriter.js` (Emp Code, Name and Showroom frozen). Owner decisions: `OWNER_DECISIONS_2026-09-14.md`, batch 34.
