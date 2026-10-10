# Release notes — October 2026

Plain-language notes for the owner and staff about what changes on screen. Nothing here has been deployed; deployment still needs its own approval. Nothing here has been checked on real data yet: it was tested with invented data only.

**Note of 10-Oct-2026.** The paragraph above was written before the publishes. Since then the owner has published the sections that follow, down to and including "RSO incentive: the October 2026 plan", which went out on the evening of 9-Oct-2026. The AI published nothing. The last part of these notes, dated 10-Oct-2026, is not published yet.

**Note of 10-Oct-2026, afternoon.** These notes now end with two parts dated 10-Oct-2026. The owner committed the first of them, "10-Oct-2026: Kitty on bill, a choice of what the 50% is measured on", as `5c6769d` and pushed it at about midday. The last part, "10-Oct-2026 (second publish): Kitty on bill by upsell", is not published yet. It changes which bill earns the Kitty on bill amount, so the lines above it that describe the 50% rule carry a note pointing to it.

**Note of 10-Oct-2026, late afternoon.** These notes now end with three parts dated 10-Oct-2026. The owner committed the second of them, "10-Oct-2026 (second publish): Kitty on bill by upsell", as `faca49e` and pushed it at about 15:00 IST. The last part, "10-Oct-2026 (third publish): Kitty on bill, the rule as an upsell %, and a bill is one showroom code + bill number", is not published yet. It pays the same bills as the second part at the owner's 50%; it changes how the rule is written and how a bill is identified. The owner had asked why bill 6802 of showroom CHK was not in the list: the reason is not known, and the last part is not a known fix for it.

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

- **Implemented:** yes, on 10-Oct-2026, on the laptop. It has not been committed or sent to the server.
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
