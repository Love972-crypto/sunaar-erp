# Merch Norms (Stock → Merch Norms, `/stock/merch`)

The merch site (merch.sunaarthejeweller.tech) inside the ERP, on live data. Status: **built on the laptop only; not on the server.** It goes live only after the owner approves.

## What it shows
- Stock of one snapshot date, grouped Collection → Category (product × gender) → MFG × design → weight slab, per showroom.
- Every category tile shows Sale (1 year, pcs and net g) and Turn for the whole category, for the showroom picked above the tiles (All = the 8 showrooms).
- Inside a category (and in its full screen table):
  - **MFG type filter set** (owner, 2026-12-15): the table turns round. The header is the MFG type (· design, if one is picked). Under it are the weight slabs (no slab picked = all) and a Total, each with Norm · Actual · Diff · Sale · Turn. The rows are the 8 showrooms (scroll down), then Total · 8 showrooms and KHO (stock only, not in Total). Designs are never added up into rows.
  - **Only weight slabs picked, no MFG filter:** one column group per showroom (Norm · Actual · Diff · Sale · Turn); rows are MFG type / design.
  - **Neither:** the site's own table.
  - The header rows and the first column stay frozen while scrolling. The MFG name stays in view while the slabs scroll sideways.
- Loading: the page's API reads are retried if a reply stalls (no data for 2 s, or no answer in 25 s; 3 tries). On the laptop a reply sometimes stalled on page load.
  - With no slab picked, all slabs are added.
  - Diff = Actual − Norm, added over the slabs that have a norm. Minus (short) is red, plus (extra) is amber.
- Norms (since 2026-12-15) come from the owner's "CATEGORY UPDATE" Google Sheet: one tab per collection × showroom (GOLD PLAIN NORMS - CHK, PJWS NORMS - MMK, …). They are kept in `config/norms.json`, a local file (no database).
  - Make it: download the sheet as .xlsx, then run `python tools/merch-norms/norms-sheet.py "<file>.xlsx" --apply`. The model rebuilds by itself, because norms.json is part of the config stamp.
  - The sheet has names only. Each row's NAME-CODE comes from the coded Excel tree (`config/excel/*-codes.json`); this is the owner's choice. A row whose names are not in the tree goes under `unmatched` and is not used (Not set). The build then joins it by code → master ID.
  - A level the tree does not have is looked up in the owner's code list (2026-12-15, "N18 Gold Plain - Codes to Fill" Excel: its MFG TYPE / DESIGN master sheets plus codes filled in on its first sheet). Save it once with `--codes "<file>.xlsx"` → `config/excel/name-codes.json`. Exact names only, and a name with two codes is not used.
  - The coded tree in `config/excel/*-codes.json` comes from the owner's "NEW CATEGORY UPDATE" Excel (latest: (14), 2026-12-16), made with `tools/merch-norms/excel-tree.py`. When the Excel's code disagrees with the SP master, the SP master wins (owner): HALF-HF became HALF-HS, because HF is HANDMADE in the master.
  - `aliases.json` `rows`: owner-approved joins of one stock row (product + MFG + design codes) to another MFG and/or design, for example ER RB/BN → RI, 1P BO/FK → FN, TK BO/TA → BF, MC BO/77 → PN, MC BO/FP → FE. Every code is checked against the SP master.
  - Single sheet rows the owner placed by hand are in name-codes.json `rows` (collection + the sheet's four names → the code for one or more levels). 2026-12-15: the last 7 Gold rows (SINGAPURI, ELECTRO FORMING, MACHINE RODUM, O SHAPE, CALCUTTA HANGING, NATH CULCUTTA). After that no sheet row is unmatched. If two sheet rows land on one code, their norms add up.
  - Sheet spellings the owner said are the same name are in name-codes.json `sameAs` (2026-12-15: gender LEDIES = LADIES, product ERRING = EARRING, MFG ANTIQE = ANTIQUE, MFG KOLKATTA = KOLKATA, design JHUMKA = JHUMKI, design DROPS = HANGING, design SHORT WITH PENDANT = SHORT CHAIN WITH PENDAN, design JHALLAR = JHALLER, design FANCY RHOUDIUM = FANCY RHODIUM, design LONG/RANIHAR = LONG; PJWS only, `sameAs.pjws`: the six necklace "… SET …" designs = the PJWS coded Excel names, e.g. LONG SET WITH STONE = LONG WITH STONE, HERITAGE SET = HERITAGE, JHALLER = JHALAR and NAVRATAN = NAVRATTAN). They are applied before any lookup. Add more only when the owner says so.
  - Each run writes two Excels to `stock-mapping/` (not committed): `Norms - lag gaye <date>` (what was used, and where its code came from) and `Norms - naam nahi mile <date>` (rows still left, with a code column per level: green = known, yellow = for the owner to fill, plus a Master codes sheet). Read the filled file back with `--fill "<file>.xlsx"`. Codes are checked against the SP master and kept per row in name-codes.json ("rows").
  - Weight slabs follow the sheet where they differ (owner's choice). The script rewrites only those divisions in `divisions.json`. On 2026-12-15 it changed Gold Plain BANGLE GENTS, EARRING and both FINGER RINGs (5 g slabs), and PJWS BANGLE LADIES, MANGALSUTAR and PENDANT SET.
  - Each showroom has its own norms. The build puts them on the category as `branchNorms`, and `local-patch.mjs` patches the site's `comparison.js` so each showroom reads its own. "All" is the sum of the 8 showrooms.
  - The site's Edit norms still works in the browser. It puts one set over all showrooms for that category.

## Mapping (owner's rule: code → ID only)
- A stock field reads `NAME-CODE`. The code after the last `-` is looked up in `dbo.SP_GET_PRODUCT_MAPPING_MASTERS` to get the master ID.
- Names are shown from the master and never matched.
- Category Group is the only text join: stock `Categary` is matched to the SP's group master NAME.
- A tag with no code is hidden. It appears by itself once it gets a code.
- Code joins are in `backend/src/services/merchNorms/config/aliases.json`. Ask the owner before adding one.
- The tree is dynamic:
  - A product × gender pair that is not in `divisions.json` becomes a division of its own, marked "· auto".
  - MFG × design pairs that are not in the owner's Excel are marked "· not in Excel".

## Stock turn
- Window: (stock date − 1 year, stock date], so it moves with the date picker.
- Sales have no codes. Each sold tag is traced by tag ID to its last stock snapshot row, and that row's codes are used. Coverage grows as coded stock ages: codes appear in snapshots only from mid-November 2026.
- Turn = Sale ÷ turn number. The turn number is set per division as `turn`, or per collection as `defaultTurn`, in `divisions.json`.
  - The numbers are the ERP's own stock turn divisors (Stock → Norms, `inventory.stock_norm_products.stock_turn_divisor`). Every product that has one uses the same value: Gold Plain 5, PJWS 3, Diamond 2. They are set as `defaultTurn`: Gold Plain 5, PJWS 3. Diamond is not mapped yet.
  - Divided straight (owner, 2026-12-15): every figure (cell, row, total, tile) is its own Sale ÷ number. Pieces are rounded up once at the end: 141 ÷ 3 = 47, 28 ÷ 5 = 5.6 → 6. A total is never the sum of the cells' turns.
  - Weight is not rounded.
  - Returns subtract.
  - With no turn number, Turn = Sale. 

## Stock photos and What is sold (owner request 2026-12-16)
- A switch in the page's top bar: **Norms | Stock photos | What is sold**. The page opens on Norms as before. The other two views load their code (`gallery.js`, `gallery.css`) and their data only when one is opened. The view is kept in the address (`#photos`, `#sold`).
- Data: `/api/stock/merch/catalog`. It lists the Gold Plain / PJWS pieces still in stock, and a year of sold pieces traced like Sale/Turn.
  - Stock photos shows only current stock (owner 2026-12-16). The snapshot is taken in the morning, so a tag whose year of sales nets to sold (sold and not returned) is left out. A piece that was sold and then returned stays in.
  - Stock tags without a code are shown, under the category **No code** with the tag's own text (owner 2026-12-16). On 2026-12-16 there were 22,064 pieces, 653 of them without a code. Each text is sent once (about 0.3 MB gzip). It is built with the model (`build.js` `catalogOf`).
- Photos: `/api/stock/merch/photo/thumb|full/<tag>`.
  - A photo is fetched only when its card comes near the screen, a few at a time, with the ERP sign-in. The big photo loads when a card is clicked.
  - The server reads it from JewelDB with `SP_GetStockImages` (READ ONLY) and turns it into WebP once: 480 px for the card, 1600 px for the big view. It is kept under the cache folder's `photos/`.
  - A tag without a photo is not asked again for a day. Sold tags have photos too.
- Filters are as on the live stock site: search, Showroom, Collection, Category, Product, Weight, MFG type, Design.
  - What is sold also has the period: 7 days, 30 days (the default), 3 months or 1 year, ending on the stock date. Returns are marked.
  - It also has its own **From – To** dates (owner 2026-12-16): any days inside the year of sales that ends on the stock date. For an older day, pick an older stock date in the bar. Picking a period chip clears them.
  - **Analysis** at the top of What is sold (owner 2026-12-16): what sold, how much and whose product, made from the same lines as the cards. It changes with the period, the From – To dates, every filter and the search.
    - Tiles: pieces sold (net), net weight (g a piece), returned, vendors (and showrooms).
    - Sales by day (by week past 62 days, by month past 200) and Day of week. Hover shows pcs, g, lines and returns. Clicking a column shows only those days, or (Day of week) turns that day's filter on or off.
    - Rankings: What sold (Category / Product / MFG / Design / Collection), Vendors, Showrooms, with a bar and share. Clicking a row turns that filter on or off. Hovering a vendor or showroom shows its top 3 categories.
    - A Pieces / Net g switch picks the measure. Pieces are net (a return is −1).
  - **Vendor** of a sold line is the sales report's own `vendorname` (`sales.transactions`), known for every line, so No code and No name lines have it too (owner 2026-12-16: the analysis shows each vendor). Sold cards and the big view show it; Vendor and Day of week are filters of What is sold. Stock photos still never send a vendor.
  - Checked 2026-12-16 for 17 Nov – 16 Dec: 71 vendors; SHINE SHILPI 1,972 pcs, UNIQUE CHAIN 1,558, PALAK 1,530; best day 22 Nov, 561 pcs. All the same as `sales.transactions`. The page had one line less than the server: a PJWS sale of 16 Dec that came after the model's last read (the next read, within 30 min, adds it).
  - **Diamond** is in Stock photos and What is sold too (owner 2026-12-16, "Diamond jodo"), but not in the norms. It is a `photoOnly` collection in `config/divisions.json`: Category Group IDs 2 DIAMOND JEWELLERY, 12 STUDED SOLITARE and 13 LOOSE SOLITARE (`build.js` `photoOnly`).
    - Same rules as Gold Plain / PJWS: stock = not net sold; No code; No name (by the sales report's main category `diamond-jewellery`).
    - A coded tag's category is its product master name × gender master name, found by code → ID (gender NA left out). A code not in the SP master reads "Code not in master".
    - Checked 2026-12-16: a year's sales 9,975 lines / 9,261 pcs net, the same as `sales.transactions`. One day: 08-12 had 40 lines, 10-12 had 24. Stock 15,607 of the snapshot's 15,614 tags (7 already sold).
- Cards show the photo, Tag ID, Showroom, net weight, Category, MFG, Design and Size. Sold cards also show the sale date. Vendor, age and cost are never sent.
- Size of sold tags: the tag index keeps Size since file version 2. An older index file is built again whole, once (about 20 s from the laptop).
- Tags sold before the re-coding (about mid-November 2026) mostly have no code on their last stock row. The owner chose (2026-12-16) to show them in What is sold anyway. They come under the category **No code**, with a "No code" badge and the tag's own product, MFG and design text. The norms still leave no-code tags out.
  - Sold pieces never seen in a stock snapshot have no name. The owner says this is because the stock backend changed. They are shown too (owner 2026-12-16), under the category **No name**. Their collection comes from the sales report's own main category. The card shows the Tag ID, showroom, date, weight and photo.
  - Example: a year's 63,091 Gold Plain + PJWS sale lines on 2026-12-15 were 10,501 with codes, 27,794 with no code and 24,796 with no name. All of them are shown.

## Order list (owner request 2026-12-16)
- An **Order list** button after Transfer: what to buy.
- **To buy** = norm − stock − pieces coming by Transfer, per norm cell (category · MFG · design · weight slab) and showroom.
  - The Transfer pairing is the same, with the same "same zone first / anywhere" switch.
  - Gold Plain and PJWS (the sheet's norms).
- Each line also shows:
  - **Sold 30d**: that showroom's net pieces in that cell.
  - **Top vendors**: the cell's top 3 vendors by net pieces sold in 90 days, all showrooms.
- Group by showroom, by vendor or by category. Filter "Only what sells" (lines whose showroom sold in the cell in 30 days). Search, collection, showroom, and Download Excel.
- Data: the Transfer payload now holds **every cell with a showroom below its norm**, not only cells with a showroom above it. Each cell carries `sold30` {branch: pcs} and `vendors90` [[vendor, pcs]], made in `build.js` from the cell's sales.
- Checked 2026-12-16:
  - 14,132 pcs to buy (3,941 lines, 584 cells), the same as Transfer's "Still to buy".
  - Short before transfer 15,693 pcs; 1,561 come by transfer.
  - Only 280 lines sold in their showroom in 30 days. 8,585 pcs to buy are in cells with no sale at all in 90 days, so their norms may be worth a second look.

## Sale value ₹ (owner request 2026-12-16)
- Owner: "Sirf jod". Σ `finalsalepricewithtax` (with tax; a return is negative) is added to `/sales-sums` as a ninth column. A tag's price never reaches the page.
- What is sold → Analysis gets a **Sale value** tile:
  - ₹ a piece.
  - With Compare with: ▲/▼ against the compare days.
- The Vendor scorecard gets a **Sale ₹** column.
- Only the Showroom, Collection, Vendor and Day filters apply. With another filter or a search, the tile asks to clear it.
- Checked 2026-12-16: 30 days ₹104.11 Cr = the server sum (₹1,04,10,42,863). Last year's same days: ₹29.73 Cr.

## Excel and PDF (owner request 2026-12-16)
- **Export CSV** (owner 2026-12-16: first "har ek chez k pass ek download to exel and csv vala option", then "jaha jaha pe excel / csv hai vo hata do ar export to csv rehn do jse pehle tha" and "hr jgh asa he krdo"). No Excel / CSV pairs anywhere. One **Export CSV** button (UTF-8 CSV that opens in Excel; plain numbers; a cell starting with = + - @ gets a leading ' so Excel does not run it), only where a download was before:
  - Norms view: its own Export CSV / Export overview buttons, as the site made them (no bar above the tables).
  - Transfer: the moves list. Order list: the list.
  - Stock overview: the table, the "What went up, what went down" product table, Pending, Diamond by product.
  - Stock value: the table.
  - Stock photos: the filtered pieces (no vendor). What is sold: the filtered sale lines (with vendor), Vendor scorecard.
  - `tools/merch-norms/download.js` (`window.MerchDL.pair`) makes the button; its `xlsx()` writer stays unused, in case Excel is wanted again.
- **Print / PDF** in the bar prints the open view without the switch, filters and buttons; the browser's "Save as PDF" makes the PDF.
- Phone: the view switch no longer wraps; it scrolls sideways on its own line and keeps the open view in sight.

## Norm products joined by code (owner 2026-12-16: "Haan, code se jodo")
- **ERP Weight / Carat Norm page** (`categoryNormRead.service.js`, laptop only, not deployed):
  - Before, it matched stock to a norm product by NAME. After the re-coding, stock reads "BANGLE LADIES-VL" and the norm product "BANGLE LADIES", so ACTUAL was about 0.
  - Now a norm product takes the code of the SP master entry of its own name (`normMasterCodes.service.js`, the rule is `masterCodeLists` in `merchNorms/source.js`):
    - Product norms use the master's product list.
    - MFG Type norms use its MFG list.
    - A stock row is keyed by the text after its last "-" when the master lists that code.
    - A name with two active codes (MFG "KERLA") gets no code. "OTHER" takes the active OH, not the inactive OT.
  - JewelDB not reachable: the old name match, with a warning. Stock rows with no code come up as unconfigured "… · no code" rows.
  - Sales (last FY) still match by name: sales `cat` has no code.
  - Checked read only on the server, 2026-12-16:
    - Diamond product ACTUAL went from 355 to 15,091 pcs (8,397.6 ct).
    - Gold Plain MFG went from 283 to 12,996 pcs; PJWS MFG from 330 to 4,829 pcs.
  - Still not in the master (matched by name): MANGALSUTAR, PANDENT 1, SET, COIN GOLD; MFG ANTIQUE STONE PJWS (stock "-AS" is ANTIQUE STUDS in the master).
  - Gold Plain / PJWS stock in the new products has no norm product: RING-RG, BANGLE-BE, NECKLACE SET-2P, BRACELET-BT, MANGALSUTAR-MC (e.g. Gold Plain BANGLE-BE 34,184 g). The owner decides: new norm products in the ERP, or which old one each joins.
- **Merch Stock overview → Diamond by product**:
  - Each ERP diamond norm product, with stock ct by its code, norm ct (auto norm), difference and pieces.
  - Pick All showrooms or one showroom; Download Excel.
  - `/overview` now also sends `diamond`: stock per showroom × product code (sums) and the master's name → code.
  - 2026-12-16: norm total 9,220.475 ct = the overview's diamond norm. KHO holds the 374 no-code pcs (267.8 ct).

## Pending: waiting for a code (owner 2026-12-16: "inko pending mai daldo jb codes update hoge vo lgjaye gai")
- Stock overview has a **Pending** section (between the showroom table and Diamond by product), with Download Excel. Nothing is joined by hand.
- `/overview` → `pending`, made again on every read (`readPending` in `merchNorms/source.js`), so a line leaves by itself:
  - **names**: active, shown ERP norm products (product and MFG type; Gold Plain, PJWS, Diamond) whose name the SP master does not list, or lists with two codes. They join when the master has the name.
  - **stock**: coded stock whose product code no shown product norm of that collection has. Pieces, net g (diamond: ct) and locations, all sums. Why:
    - "no norm product": joins when a norm product of the master's name is made in the ERP.
    - "hidden in ERP: NAME": the norm product exists but is hidden on the ERP page, so it is not counted there.
- 2026-12-16: 39 lines. 11 names (MANGALSUTAR, PANDENT 1, SET, COIN GOLD, CHAIN UNISEX with two codes, MFG ANTIQUE STONE PJWS). 28 stock lines (e.g. Gold Plain BANGLE-BE 34,184 g, no norm product; CHAIN-CH 23,471 g, hidden in ERP).

## Speed and the 3D tray (owner 2026-12-16: "unique sa eyecatching 3d design ... interface ko fast krdo")
- **Speed**
  - The loader (`export-erp.mjs`) loads the Norms view's data (/base, /site-data, /current, about 2.3 MB) only when Norms is opened.
  - Any other view opens right after /dates. Measured on the laptop, cold, at #transfer: 37.8 s before, 0.18 s after.
  - Transfer pairing is kept per cell and mode (`paired` in gallery.js), so a filter click does not pair every cell again (23–70 ms a click).
- **Transfer tray** ("Where the extra pieces go")
  - A velvet tray. Each showroom is a coin, grouped by zone. A gold coin sends more than it gets; a pearl coin gets more.
  - The 12 biggest routes are arcs: above = left → right, below = right → left, thicker = more pieces, gold = same zone.
  - Click a coin to see only that showroom's routes (`tr.focus`).
- **Order list tray** ("What each showroom has to buy")
  - A 3D bar per showroom. Garnet = to buy, gold cap = coming by Transfer. Click a bar to pick the showroom.
  - 2026-12-16: the bars add up to 14,132 to buy and 1,561 coming.
- Plain HTML/CSS/SVG, no library. The rise plays once and is off when the system asks for reduced motion. On a phone the tray scrolls sideways.

## Open with the owner (2026-12-16)
- The missing codes and norm products: owner said keep them in Pending until the codes are updated (see above).
- **Dead stock**: needs each tag's age on the page. The owner has not said yes, so it is not built.
- Mangalsutar Pendant (Gold Plain) and Couple Band were checked read only. They really sold out: 231 and 59 sold in 30 days, with 3 and 1 left without a code. Not a data error.

## Compare with (owner request 2026-12-16)
- In What is sold, under From–To: **Compare with** None / Previous period (the same number of days just before) / Last year (the same days a year before; 29 Feb → 28 Feb) / Own dates (two more date boxes).
- With a compare picked, the Analysis shows:
  - A note naming the compare days.
  - A ▲/▼ % on each headline tile, with the old number. For Returned, up is red.
  - A thin amber line on the day and weekday charts, with the compare values in the tips.
  - **Biggest changes**: rose most and fell most, by vendor, showroom, collection, category, product, MFG or design.
  - A % on each ranking row.
  - A **Change** column in the Vendor scorecard.
- Data:
  - **Inside the page's year of sale lines** the compare uses those lines, with every filter and the search.
  - **Older days** come from `/api/stock/merch/sales-sums?from=&to=` (`source.js` `readSalesSums`, READ ONLY). It holds sales of `sales.transactions` summed per day × showroom × vendor × main category (Gold Plain, PJWS, Diamond): lines, pcs, net g, returned. No tag, category or price.
    - At most 400 days.
    - Kept 10 min per span (`overview.js` `createSalesSumsCache`).
    - On the laptop: `pull.mjs` `pullSalesSums`; the bridge answer is padded like the other big answers.
  - With old sums only the Showroom, Collection, Vendor and Day filters apply. With any other filter or a search, the note asks to clear it and no compare is shown.
- Codes came in mid-November 2026. When under 80% of the compare period's sales have a category, the note warns that Category, Product, MFG and Design changes are not like for like (e.g. 18 Oct → 16 Nov: 20%).
- Checked 2026-12-16, 30 days (17 Nov → 16 Dec, 9,953 pcs):
  - Previous period (18 Oct → 16 Nov): 11,507 pcs, ▼14%.
  - Last year (17 Nov → 16 Dec 2025): 2,738 pcs, the same as a direct read-only sum on the server.
  - Server sums of the current 30 days: 9,956 pcs, against 9,953 on the page; the 3 pcs are sales synced after the model read.
- Sales in the ERP grow a lot by month (e.g. Dec 2025: 3,294 lines; Nov 2026: 12,140), so last year's numbers are much smaller. The owner confirmed (2026-12-16) that the older sales data is complete: the growth is real, not missing data.

## Vendor scorecard (owner request 2026-12-16)
- It is in **What is sold → Analysis**, under the rankings (owner chose: inside Analysis, not a new button).
- Owner's choices:
  - Measures: **sale + stock**.
  - Follows the **From–To** dates and the period chips.
  - **No grade**, only columns to sort.
- Columns per vendor:
  - Sold pcs (net) and sold net g in the picked days.
  - Returned (pcs and % of sale lines; red at 5% or more).
  - In stock pcs and stock net g on the bar's stock date.
  - **Sell-through** = sold ÷ (sold + in stock).
- Behaviour:
  - Click a heading to sort.
  - Click a vendor to pick it (the Vendor filter).
  - Hover a row for its showrooms and top categories.
  - The foot row gives all vendors.
- Stock per vendor comes as **sums only**: catalog `vendorStock` = [collection, vendor, branch, category, pcs, nw]. A stock line itself carries no vendor; age and cost are still never sent.
  - Stock follows the Collection, Showroom, Category and Vendor picks.
  - Product, MFG, Design, Weight, Day and the search narrow only the sales, and the card says so.
- Vendor name: the stock snapshot's `VENDERNAME` (`source.js` stock read). Sales use `sales.transactions.vendorname`, upper-cased on the page.
- Checked 2026-12-16 (read only):
  - All 8,851 tags sold in 30 days carry the same vendor in sales as in their stock row of the day before.
  - The 37,624 pieces in stock all have a vendor, and the vendor sums equal the stock lines for every collection.
  - 30 days: 83 vendors, 9,953 pcs sold, 21% sell-through.
  - A vendor's stock is a little under a plain snapshot count (e.g. SHINE SHILPI 3,401 against 3,413) because pieces already net sold are left out, as in Stock photos.

## Laptop bridge: big answers
- `/api/stock/merch/*` payloads are sent plain (not gzip), with 256 KB of spaces after the JSON. Through the Vite proxy the last tens of KB of a big body sometimes never arrive (the 5.8 MB catalog failed). The spaces take that place. Laptop only; the live API is unchanged.
- A Stock cover view (days of stock at the last 30 days' sale) was built and then removed on the owner's word (2026-12-16).

## Transfer (owner request 2026-12-16)
- A **Transfer** button in the switch, after Norms. It suggests which pieces to send from a showroom that is above its norm to one that is below it, before buying new.
- Data: `/api/stock/merch/transfer`, built with the model (`build.js`). It lists every norm cell (category × MFG × design × weight slab) where one showroom is above its own norm and another is below it. Each cell carries every showroom's norm and stock, and the extra showroom's pieces still in stock.
- Owner's rules (2026-12-16):
  - Match only the **same cell** (category + MFG + design + slab).
  - Only pieces **above a showroom's norm** move, so no showroom goes under its norm. A showroom whose norm is Not set takes no part. KHO is not a source.
  - **Both pairings**, picked with a switch: "Same zone first" (zones in `config/divisions.json` `zones`: Chandigarh CHK, MMK · Delhi-NCR DLK, DRG, PRA, N18, GBA · Jaipur JMI) or "Anywhere". The showroom short by most is filled first, from the showroom with the most extra.
  - Show the **pieces with photos**. The suggested pieces are the lowest tag numbers first (the older tags); "All N extra" shows every extra piece of that cell.
- Page: tiles (pieces to move and grams, shortage filled, still to buy, same-zone share), a From × To route grid (click a box or a showroom), and routes biggest first. Each route lists its cells and their pieces. Search, collection, From, To, and **Download list** (CSV with the suggested tag IDs).
- Norms are the sheet's (`config/norms.json`), as the Norms view loads them. A norm changed only in the page's own edit is not used.
- Checked 2026-12-16: every cell's stock and norm (1,872 showroom cells) equal the Norms view's data. In both pairings no showroom sends more than its extra or gets more than its shortage, and the most possible moves: 1,561 pcs of 15,693 short (Gold Plain 141 cells, PJWS 93). Same zone first keeps 1,167 pcs inside their zone; Anywhere keeps 686.

## Stock overview and Stock value (owner request 2026-12-16)
- The switch is now **Norms | Stock overview | Stock value | Stock photos | What is sold**. The two new views load their code (`overview.js`, `overview.css`) and data only when one is opened (`#overview`, `#value`). They follow the stock date box.
- Stock: `/api/stock/merch/overview`. The day's whole stock snapshot, summed in the database per main category × location: pieces, net g (`NW`), diamond ct (`Carat`) and value (`Stock_Value`). Every tag counts, coded or not. Only the sums are sent; one tag's value never leaves the server.
  - Diamond stock includes studded and loose solitaires (they are in `diamond-jewellery`). Others (gold coins) count only in the totals.
- **Stock overview:** for each showroom, Diamond in ct, Gold Plain in net g, PJWS in net g, each as Stock | Norm | Difference (stock − norm).
  - Owner: "carat" means diamond carat; gold is always net weight. The norm is the ERP's own **Weight / Carat Norm** (owner 2026-12-16).
  - The page reads `/api/org/cat-norms/<main>?date=&norm_type=product` with the user's sign-in. It totals it with the ERP page's own code (`web/src/pages/stock/categoryNormModel.js` `categoryNormTotals`, bundled in by esbuild). A showroom's norm is that page's TOTAL for the showroom: Σ norm pcs × slab average weight. `*` = part norm (some slabs lack pcs or an average), as the ERP marks it.
  - KHO is a warehouse: stock only, no norm, not in the difference. The total difference counts only showrooms with a norm.
  - Checked 2026-12-16: each showroom's norm equals the ERP Weight / Carat Norm page for Gold Plain, PJWS and Diamond. All 36 stock cells equal a tag-by-tag sum.
- **Stock value:** Gold Plain | PJWS | Diamond | Others (coins) | Total per showroom, and each one's share. Value = the sum of each tag's `Stock_Value` from the JewelDB stock report (the daily snapshot). On 2026-12-16 the total was ₹ 553.43 Cr.

## Diamond in Transfer and Order list (owner request 2026-12-16)
"Order list mai b dimond daal do ar jaha jha missing h vaha b daldo".
- **Norms:** the ERP Weight / Carat Norm. These are the diamond products that are active, not a child and not hidden (`inventory.stock_norm_products`), with their carat slabs (`stock_norm_slabs`) and norm pcs per showroom (`stock_norm_values` joined to `core.branches`). `source.js diamondNormsOf` reads them read-only, alongside the stock (`readFresh`, `readStockAndSales`).
- **Join:** by code only. A norm product's name gets its SP master code (`masterCodeLists`: active entry first, and a name with two codes gets none). A stock tag uses the code after the last "-" of its Product. Products not in the master wait in Pending.
- **Slab:** a piece's "Carat" stock column, with min ≤ ct < max. The top slab also takes its max. This is the ERP rule.
- **Cell:** product × carat slab, through the same Transfer pairing and Order list as gold. Sold 30 d and vendors 90 d come from diamond sales: the traced tag's product code, with the slab picked by the sale's `dmdwt`.
- **Payload:** `build.js diamondTransfer` adds the collection `diamond` (unit ct). Pieces carry a 5th value, carat. The page shows "Code FL · 0.5–0.6 ct" in place of MFG · design, and shows ct next to g.
- **Checked 2026-12-16:** short 3,205 pcs, which matches a direct SQL count over the same norms and stock (979 showroom × slab cells, 16 products). Transfer moves 362 pcs (264.67 ct) and 2,843 are still to buy.

## 3D design on every view (owner request 2026-12-16)
Transfer and Order list use a velvet tray (`gallery.css` `.st-*`). The other views now use the same look; Norms stays exactly as on the merch site.
- **Stock overview:** a tray titled "How full each showroom is". For each showroom there are three 3D bars, stock as % of its own norm (top at 160%), with a dashed gold norm line. A red number means below norm.
- **Stock value:** a tray titled "Where the stock value sits". Each location gets one stacked ingot (Gold Plain / PJWS / Diamond / Others) with its height relative to the biggest location.
- **On both trays:** clicking a showroom picks its row in the table, and clicking a row does the same.
- **Metal colours** (`overview.js METAL`): Gold Plain #c08e1a, PJWS #e5728c, Diamond #4aa8d4, Others #b0703a. They were checked on the velvet with the dataviz validator; there are 2px gaps between segments.
- **Stock photos:** each photo sits in a velvet box on an ivory card with a pressed edge.
- **What is sold:** the Analysis panel is the tray, and its tiles and charts are ivory slabs with gold bars.
- **Fonts:** Manrope for numbers, DM Sans for text. Motion runs once on first open and respects reduced motion.

## Colour scheme v2 and motion (owner request 2026-12-16)
"achi colour scheme choose krro" … "ye hr ek cheez pe apply krro … sbi pr" … "3d and dinamic look hona chaiye".
- **Scheme:** midnight navy trays (#16233f / #0c1529) with a champagne rim, a soft pearl page (#f3f2ee), white slabs and a navy top bar with a gold pick.
  - Data uses jewel tones: Gold Plain gold #c4912a, PJWS emerald #1fae8a, Diamond sapphire #5b8ff0, Others coral #ec6f6f.
  - These were validated on the navy, adjacent pairs only, with 2px gaps between segments.
  - "To buy" is ruby #d9485a.
- **Norms view:** `norms-theme.mjs recolor()` turns every forest/olive colour of the merch site's stylesheet to navy at export. `site-original` is not changed.
  - Golds, reds and creams keep their colours.
  - Status colours are the site's own, as they were at the start (owner 2026-12-16: "jaise starting me tha jo colour coding pehle me the vaisi hi krdo norms k part me jaha km jaha jayaada"): **green = below norm (kam), red = above norm (zyada), yellow = at norm**. Category cards, the Actual tile, badges, legend and the detail table cells all use them. `recolor()` leaves every rule whose selector names below / above / equal, and every `--stock-below-*` / `--stock-above-*` / `--stock-equal-*` property, untouched. This replaced the earlier navy "below" tint ("Haan, badal do").
- **Motion** (`motion.js` + `motion.css`, on every view):
  - Trays and cards lean toward the mouse: trays 2.5°, cards 7°, at 60% of that when Windows asks for reduced motion.
  - What stays still (owner 2026-12-16: "what is sold mai analysis vala dropdown zyda move krrha hai hover krne pr"): What is sold's analysis box (about 3,600 px tall, so 2.5° moved its edges by about 80 px and the "What sold, by" dropdown jumped); any tray taller than 1,200 px; and anything while the mouse is on a dropdown, text box, label or Export CSV button. The analysis box's KPI tiles still lean.
  - A soft light follows the mouse on our own trays and cards.
  - Headline numbers count up for 0.75 s when a view opens. This only happens in the first 2.5 s after the view opens, so filter clicks never wait.
- **Reduced motion:** this laptop's Windows reports "reduce motion". The owner asked for motion, so the entrance animations now run shorter rather than off.

## What went up, what went down (owner request 2026-12-16)
"kya chez increase huve h ar decrese huvi h vo b show krvado". The owner chose both stock and sale, and a picker for the compare day.
- **Stock overview** (`overview.js renderChanges`): the stock date compared with Yesterday, 7 days ago (default), 30 days ago or an own date.
  - Showroom chips: all locations or one.
  - Three tiles: Diamond ct, Gold Plain net g and PJWS net g, now against then, with ▲/▼, %, and pcs. Click a tile to pick its collection.
  - A tray of the 8 biggest product rises and falls. 3D bars: gold up, ruby down (`changes.css`).
  - The full product table, with Download Excel.
  - **Data:** `/overview?date=` of both days. `readOverview` now also sends `products`: stock per main × product code × location (pcs, net g, ct), with master names. This is sums only and read-only, about 2 s per day.
  - **Re-coding:** JewelDB was re-coded in December 2026, so tags moved from old product codes to new ones.
    - The bars use only codes with stock on both days. Rows with a code on only one day are marked "old code" / "new code".
    - When more than 3% of the stock is under such codes, a note says product rows are not like for like for those days. For example, 9 → 16 Dec has 11% of Gold Plain under such codes. The collection tiles are not affected.
  - **Checked 2026-12-16:** product sums equal the collection totals on both days (Gold Plain 1,31,539.921 g on 9 Dec, 1,32,626.504 g now; Diamond 8,712.393 → 8,745.241 ct).
- **What is sold** (`gallery.js moves`): "What went up, what went down" now sits right under the tiles, on the tray.
  - It shows the 8 biggest rises and falls by Vendor / Showroom / Collection / Category / Product / MFG type / Design, using the same 3D bars. Click a row to pick it as a filter.
  - Compare with now starts at **Previous period**, so the changes show at once. The Compare chips pick the days.
  - **Checked:** UNIQUE CHAIN PVT LTD went from 2,109 to 1,569 pcs and DAGINA JEWELLERS from 0 to 451 pcs; both match `sales.transactions`.

## New showrooms come in by themselves (owner request 2026-12-16)
"joh b new branch aaye gi vo automatically add hone chaiye ar us k norms mmk jse hone chaiye".
- **Showroom list:** taken from the ERP branch master (`core.branches`, read only): every active branch with `sells = true`, in the ERP's order. The warehouse KHO (`sells = false`) stays stock only. `source.js branchListOf` → `build.js showroomsOf`. If no list is to hand (an old cached model), the old eight are used.
  - This reaches every view: Norms (via `window.MERCH_BRANCHES` in the site data, plus the comparison.js patch; the "8 showrooms" texts now show the real count), Transfer, Order list, Stock overview, What is sold.
  - Today this adds **MC3** (Mohali City Centre 3, selling since 2026-09-01). It was left out before.
- **Norms of a new showroom = MMK's** (`normBase.from` in divisions.json), per collection, only where it has none of its own. Showrooms in `normBase.skip` never borrow:
  - Gold Plain / PJWS (norms sheet): no tab for the showroom → MMK's tab. When the sheet gets a tab such as "GOLD PLAIN NORMS - MC3", `norms-sheet.py` reads it and that tab wins.
  - Diamond (ERP diamond carat norms): no value at all for the showroom → MMK's values.
  - Stock overview (ERP Weight / Carat Norm): no norm for the showroom → MMK's, shown as "(as MMK)" with a note.
  - Transfer and Order list say which showroom uses MMK's norms.
- **Zone:** the owner's `zones`, else the ERP city through `cityZones` (divisions.json; Mohali = Chandigarh), else the city itself.
- **Picked up by itself, within about 10 minutes** (owner 2026-12-16: "backend se apne aap uth jaye sari cheze jb naya showroom aaye"): the engine's 10-minute check (`stockDateRange`) also reads the selling showrooms of `core.branches` (code:city). When they differ from the list the model was built with (a new showroom, one closed, or a city change), the model is rebuilt in the background (about 4 s on the laptop). Nothing to do by hand, no restart.
  - What a new showroom gets: a place in every view (Norms, Transfer, Order list, Stock overview, Stock value, Stock photos, What is sold, all downloads), a zone from its city, and MMK's norms where it has none of its own (not if it is in `normBase.skip`).
  - Its stock and sales show as soon as the daily stock snapshot and the sales report carry its code.
  - A branch set inactive, or `sells = false`, leaves the showroom list.
  - Only by hand: a new city outside `cityZones` becomes its own zone (add it to `cityZones` to join a zone); own sheet norms need a tab in the norms workbook ("GOLD PLAIN NORMS - <code>"), read by `norms-sheet.py`.
  - Checked 2026-12-16 with a test showroom "ZRK" (Zirakpur) on the real data: it joined every list, zone Chandigarh, MMK's norms in all three collections (Gold Plain 2,068, PJWS 756, Diamond 1,265 norm pcs, the same as MMK), MC3 kept its own, and an inactive test branch stayed out. The engine test saw no rebuild while the list stayed the same and a rebuild once a showroom was added.
- **MC3 keeps its own norms** (owner 2026-12-16: "mc 3 pr nhi lagana norm jsa tha vsa he rehne do usse"): `normBase.skip = ["MC3"]`. MC3 shows in every view, but with its own norms only: Gold Plain and PJWS "Not set" / 0, Diamond its own ERP norms (about 400 ct). Nothing is moved to MC3 for Gold Plain or PJWS; it can send diamond pieces above its own norm.

## Data check (owner request 2026-12-16, "sara data check krro ki every output that is displayed correctly")
Stock date 2026-12-16, server read in a READ ONLY transaction:
- **Stock overview / Stock value:** all 36 cells (location × collection: pcs, net g, ct, ₹ value) equal the SQL sums of `inventory.stock_snapshots`.
- **Norms (Stock overview):** all 30 cells (showroom × Diamond / Gold Plain / PJWS) equal the ERP Weight / Carat Norm TOTAL (Σ autoNorms over products that are not hidden). MC3 shows its own (Diamond 399.995 ct, Gold Plain 0, PJWS 0).
- **What is sold, 30 days:** 10,654 lines, 10,056 pcs, 82,459 g, 299 returned, 71 vendors, ₹105.62 Cr, and every showroom's pcs equal `sales.transactions` for the three collections. The 29 "others" pcs (coins) are not in this view by design.
- **Stock photos:** 37,539 pieces = 37,742 in stock − 154 sold on the stock date (the snapshot is taken in the morning) − 49 "others" (not a photo group).
- **Transfer:** each route row adds up to its Sends; Sends total = Gets total.
- **Order list:** 4,561 lines; To buy = max(0, Norm − Stock − Transfer in) on every line.
- Fixed while checking: the Showrooms card in What is sold showed only the top 8, so MC3 (the 9th) was hidden behind "Show all". It now shows every showroom. Five more "8 showrooms" / "× 8" texts in the Norms view now show the real count.

## Speed (owner request 2026-12-16, "isko fast load krvado without changing anything")
- **Page open:** on the laptop the dev proxy held back the end of `/current`, so the loader waited 2 s, tried again, waited 2 s more, and only then got it (about 4.2 s lost). The bridge now sends `X-Json-Bytes`, and the loader and `gallery.js get` stop reading when the JSON is complete. Norms view: data in about 70 ms, page drawn at about 0.2 s. The live server sends no such header and is not affected.
- **Stock overview:** the stock, the ERP norms and the default compare day are now read side by side; before, each waited for the one before it. First open: about 3.3 s (was about 6.3 s, plus 2.2 s for the compare). The ERP norm answers (about 4 s) are kept in the tab's sessionStorage for 10 minutes, so opening it again takes about 0.1 s. An ERP norm edit shows within 10 minutes, or at once in a new tab.

## Code
| Part | File |
|---|---|
| API (read only, roles super_admin/admin/inventory) | `backend/src/routes/merchNorms.routes.js` → `/api/stock/merch/{site-data,current,history,dates,catalog,overview,photo/:size/:tag}` |
| Service (wires the reads to the engine) | `backend/src/services/merchNorms.service.js` |
| Keeps the model ready (memory + files, background refresh) | `backend/src/services/merchNorms/engine.js` |
| Sold tag → last stock row, grown one day at a time | `backend/src/services/merchNorms/tagIndex.js` |
| Reads (SP + READ ONLY transactions) | `backend/src/services/merchNorms/source.js` |
| Mapping + build (pure) | `backend/src/services/merchNorms/mapping.js`, `build.js` |
| Piece photos (SP_GetStockImages → WebP files) | `backend/src/services/merchNorms/photos.js`; on the laptop over one ssh session: `tools/merch-norms/photo-pull.mjs` |
| Stock photos / What is sold views | `tools/merch-norms/gallery.js`, `gallery.css` (exported with hashed names) |
| Transfer view | `tools/merch-norms/gallery.js` (`transferView`, `pairCell`); data `build.js` (`transfer`), `/api/stock/merch/transfer` |
| Stock overview / Stock value views | `tools/merch-norms/overview.js` (bundled with the ERP norm model), `overview.css`; sums: `source.js` `readOverview`, cache `merchNorms/overview.js`; laptop: `pull.mjs` `pullOverview` |
| Owner config | `backend/src/services/merchNorms/config/` |
| Page | `web/src/pages/stock/StockMerchNorms.jsx`: checks the sign-in with the API, then opens `web/public/merch` full screen |
| Merch app files | `web/public/merch/`, generated by `node tools/merch-norms/export-erp.mjs`. Do not edit by hand. |

- The app is the merch site's build plus `tools/merch-norms/local-patch.mjs` (showroom columns, MFG/Design filter, Diff, Sale/Turn on the table and tiles) and `local-fixes.css`.
- Sign-in is required. `/stock/merch` is a ProtectedRoute: with no sign-in it goes to /login and comes back. `web/public/merch` holds only code and photos. All data comes from the API, which needs the sign-in and the role: `/base` is the site's data.js and `/workbook` is norms.xlsx, both in `config/`.
  - If `/merch/` is opened without a sign-in, or the API answers 401, the page goes to `/stock/merch`, which asks for the login. A 403 goes to `/unauthorized`.
- Speed: a page open never waits for the database. It is served from the kept model; on the laptop the page is complete in about 0.1–0.6 s.
  - The slow part used to be tracing a year's sold tags to their last stock row in one query: it scans every snapshot (6 M+ rows, 7–15 s on the server). The tag index replaces it. It is built once (the whole index in monthly pieces, about 13 s on the server) and then grows one snapshot day at a time (about 0.3 s).
  - A fresh read (masters, stock, sales lines, the new day of the index) takes about 2 s on the server and 3 s from the laptop. It runs in the background every 30 min, and as soon as a new snapshot day is seen (checked every 10 min).
  - The model and the index are kept as files (`backend/var/merch-cache/` on the API, `MERCH_CACHE_DIR` to move it; `tools/merch-norms/data/cache/` on the laptop), so a restart opens at once.
  - Answers are turned into JSON and gzip once per model.
  - An older date picked in the date box uses the one-query trace: about 15 s the first time, then kept for 3 h.
  - `check.mjs` checks that the tag index traces sales exactly as the one-query trace (same day, line by line).
  - The loader asks for `/current` together with its own calls and reads the body at once. A body left unread held up the browser's other calls to the same host.
- nginx caches `.js`/`.css` for 30 days, so every file name carries a content hash. The page opens `index.html?v=<version>` from `merchBuild.json`.

## Laptop run (no database login on the laptop)
- Run `node --use-system-ca tools/merch-norms/erp-dev.mjs`, or the `.claude/launch.json` entry `erp-merch`. Open http://localhost:5175 and sign in.
- `/api/stock/merch/*` is answered on the laptop by the same engine. Its reads run on the server over ssh (compressed), READ ONLY.
- Every other `/api` call goes to the live API for reading only. Only sign-in and sign-out may write; everything else is blocked with 403.
- `--use-system-ca` is needed because Avast scans HTTPS on this laptop.
- Photos on the laptop: one ssh session stays open while photos are asked for, and closes after 2 min idle. The server runs the SP and the WebP conversion, so the laptop needs no `sharp`. The first photo takes about 2.5 s; after that each takes about 0.2 s. They are kept in `tools/merch-norms/data/cache/photos/`.
- The stand-alone copy is still at http://localhost:5190 (`server.mjs`). Refresh it with `refresh.mjs`.

## Going live (only with the owner's approval)
1. Deploy the backend files and mount `/api/stock/merch` in `server.js`. This needs a restart of `sunaar-erp-api`. That restart also switches on the server's own uncommitted changes, so deal with those first.
2. Web: build and swap, as in the normal web deploy.
3. Norm storage needs new tables. None of the existing tables change.
   - Edit norms saves only in the browser, and Add weight slab writes `config/local-slabs.json`. Today's page therefore needs no tables.
   - `merchNorms.routes.js` now has `POST /slabs` too, the same as the laptop bridge. The live API needs it because its catch-all route refuses writes.
   - Server checked read-only on 2026-12-19:
     - The server's own uncommitted floor NP-lead files are already running: they were written 2 s before the API started on 4 Dec.
     - `sharp` and `mssql` are installed.
     - No merch files are there yet.
   - The owner stopped the go-live the same day ("sb kch local host pe rehn do").
4. The API writes its cache files to `backend/var/merch-cache/` (ignored by git), photos included. The first start builds the whole tag index once (about 13 s, in the background, a minute after the start). This also happens after the index file version changes, as it did when Size was added.

## No top banner on the Norms view (owner, 2026-12-17)
The site's top banner ("The merchandising edit", "Stock, in perfect balance.", the
collection photo and its Source workbook / Upload stock sheet / Export overview
buttons) is hidden by `.atelier-hero { display: none }` in `local-fixes.css`.
The per-table Export CSV buttons below it stay.
The "Uploaded stock" notice under it (date, file name, Head Office line, Source
report NW) is hidden too: `.stock-source-notice:not(.stock-source-compact)`. The
small one inside the category dialog stays.
The top strip ("Workspace / Merchandising" and the "Uploaded stock" tag) is hidden
as well: `.workspace > .topbar`.

## Showroom checklist, top left of the Norms view (owner, 2026-12-17)
"all showroom ka drop down dedo top left pe with checklist", Norms view only ("bki jsa hai vsa rehn do").
`SxShowroomPick` (local-patch.mjs) sits first in `main` and replaces the one-showroom SHOWROOM select of
the control bar. Tick any showrooms; "All showrooms" ticks / unticks all; at least one stays picked.
The value is still the site's branch string: `all`, one code, or codes joined by `,` in master order.
Engine patches read such a list as the sum of those showrooms: the comparison `getAggregate(…, ids)`,
the stock layer `ge(Q, se, ids)` and `SxPart` (pending rows), the norm layer (edits × list length,
weight estimate over the list). The category dialog's Showroom select shows the list as one option.
Checked on the localhost copy: CHK 980/872 + MMK 756/714 = CHK,MMK 1,736/1,586; DLK + PRA tiles and
weights add up line by line (Bangle 144 + 178 = 322 pcs, 4,319.890 + 5,340.174 = 9,660.064 g);
All again = 6,272 / 5,813, as before.

## No left sidebar on the Norms view (owner, 2026-12-17)
`.app > .sidebar` is hidden and `.workspace` takes the full width (`local-fixes.css`). The collection
switch, Norm history and the showroom checklist stay on the page.

## No Include Head Office / Weight basis in the control bar (owner, 2026-12-17)
Both are taken out of the Norms view's control bar (local-patch.mjs). They keep the site's defaults:
Head Office (KHO) stock is added once when there is any, Weight basis = Average (min + max) / 2.
The category dialog keeps its own Include Head Office and Weight basis.

## Norm history: a button beside the showroom checklist (owner, 2026-12-17)
The wide "Norm pieces can be edited inside a category · shared across all N showrooms" bar with its
Norm history button is gone; the same Norm history button (with its version count) sits next to the
showroom checklist, top left (`.sx-top`).

## Weight note at the end of the Norms page (owner, 2026-12-17)
The line "Estimated Norm weight · Average (min + max) / 2 · Partial totals include configured norms
only. · Actual stock weight stays fixed." moved from under the control bar to the end of the page,
just above the footer (local-patch.mjs).

## No scope line and no Mapping pending box on the Norms page (owner, 2026-12-17)
`.main > .scope-strip` ("All N showrooms + KHO head office · Norm × N · Actual …") and the page's
"Mapping pending" box (`.stock-mapping-pending`, not the one inside the category dialog) are hidden
in `local-fixes.css`. Pending pcs are still counted the same way; only the box is not shown.

## No Product categories tile; category cards at half size (owner, 2026-12-17)
- The fourth KPI tile ("Product categories · N categories · M with configured norms") is taken out
  (local-patch.mjs); the three left fill the row.
- Category cards: twice as many in a row (6, then 5 / 4 / 2 on smaller screens), smaller padding and
  type, and no "Estimated Norm weight", "Actual stock weight", "… pcs · Design/slab mapping pending" or
  Sale / Turn block on the card (`local-fixes.css`). The category dialog still shows all of them.

## Collection as a "Product category" dropdown above the heading (owner, 2026-12-17)
"isko dropdown mai rkho", then "collection pjws k upar ho ar us ka naam product category ho": the
Diamond / PJWS / Gold Plain switch is a dropdown labelled PRODUCT CATEGORY (`SxCollectionPick`,
local-patch.mjs), right above the collection heading (PJWS · 27) in place of its "THE COLLECTION"
eyebrow. The control bar, which had nothing else left in it, is gone. The top row is Showroom
checklist · Norm history.

## Transfer view, compact (owner, 2026-12-17)
"jitna chota ar less scrolling basic understanding interface ho utna acha hai, norms ki color scheme
match krna". The page went from about 5,500 px to about 920 px (1440 × 900 screen, data of 2026-12-17):
- One filter row: Search · Product category · From · To · Pairing (Same zone first / Anywhere) · Export CSV.
- Three tiles as on the Norms page, the first navy: Pieces to move (g · ct · routes · % same zone),
  Shortage filled, Still to buy.
- A two-line showroom strip: Sends (extra) in the Norms "above norm" red, Gets (short) in its "below
  norm" green. Click a showroom to see only its routes.
- Routes as one-line rows (From in red → To in green, zone, pcs, weight, lines), the 10 biggest first,
  "Show all N routes" for the rest. A row opens its lines and the suggested pieces (smaller photos).
- The note sits at the end. The 3D coin tray and the 10 × 10 route grid are gone (the strip and the rows
  carry the same numbers: Σ Sends = Σ Gets = Pieces to move, checked: 2,255 = 2,255 = 2,255).
- gallery.js transferView (pairing unchanged), gallery.css "Transfer, compact" block (scoped to #transfer).

## Category dialog: same parts out as on the page (owner, 2026-12-17)
Out of the category dialog (local-patch.mjs, local-fixes.css): Include Head Office and Weight basis
(defaults kept), the "All N showrooms + KHO head office · Norm = …" line (still shown while editing
norms and on the source workbook), the "Uploaded stock" box and the "Estimate basis" line. Showroom,
Weight slab, MFG type, Search, Edit norms, Export CSV, the tabs and the three tiles stay.
Then (owner, same day, on Bangle Ladies: "joh joh paste krra hai sb kch pending mapping k bgair, pending
mapping ko pahe k bottom mai show krdo"): the dialog also loses its tabs, the whole filter row (Showroom,
Weight slab, MFG type, Search, Edit norms, Export CSV), the three tiles and the "† Design-row …" note
(`local-fixes.css`, every category). It follows the page's showroom checklist. The Mapping pending box
moves to the very bottom, after the table and its footer. With no Weight slab / MFG filter the
showroom-column and MFG tables of local-patch.mjs no longer open from the dialog (the code stays).

### SP master audit (owner 2026-12-17)
"dbo.SP_GET_PRODUCT_MAPPING_MASTERS is sp hr ek chez hmare ismai aarhe hai ya nhi, joh nhi aarhi hai uski tag id dedo".
`node --use-system-ca tools/merch-norms/audit-sp.mjs <out.json>` reads the SP master and the latest stock over ssh
(read only), runs build.js unchanged (a temp copy with counting hooks) and gives every stock tag a status. Then
`python tools/merch-norms/audit-sp.py <out.json> tools/merch-norms/data/SP-master-audit-<date>.xlsx` writes the
Excel (Saar / Tag ID (page pe nahi) / SP master). Diamond counts as on the page when it reaches Transfer / Order list
(ERP Weight / Carat Norm product with a carat slab); every Diamond tag is in Stock photos anyway.
2026-12-17: 38,879 tags, 34,766 on the page. Not on it: KHO 1,209 (no "-CODE" in any field), Diamond PENDANT 1 /
EARRING 1 / EARRING 2 2,514 (ERP norm has no carat slabs), Diamond products not in the ERP norm 301, NOSE PIN above
the top slab 6, weight outside the slabs 34, GOLD COINS group 49. 177 of 422 SP master rows have no tag in stock.

### Category dialog table: Actual + Deficit (owner 2026-12-17)
"actual mapped ki jgh actual krro ar ek ar coloum add krdo deficit ki ar is k neche only deficit and plus".
Header "Actual · mapped" now reads "Actual". Each slab and the total band get a third column "Deficit" =
Actual − Norm with its sign ("−87" short, "+39" extra, "0"), "—" while the norm is not set, coloured like the
page (below green, above red, equal yellow). The cell ci draws it, so the design rows, the subtotal and the
Category stock row all have it; Pieces and Weight both (local-patch.mjs PATCHES, SxDef). Checked on Bangle
Ladies: every Deficit cell = Actual − Norm (0 mismatches).
Then ("Haan, hata do"): the † mark next to Actual is hidden too (`.stock-partial-marker` in the dialog table, local-fixes.css).

Showroom table header (owner 2026-12-17): "all weight slabs", the "Sale … → … · Turn = Sale ÷ 3, pcs rounded up once" line and the "Sale found by code: … pcs this year" line are hidden (`.showroom-matrix-slabs`, `.showroom-matrix-turn`); the corner cell reads only Showroom / Product / MFG type / Design.
Then ("deficet ki jagah difference krdo"): the column header reads "Difference".

### "Difference only" table under the dialog table (owner 2026-12-17)
"is k neche ek hidden table sa add krdo joh click kr k open hojaye and only difference show krre". A closed bar
"Difference only · Actual − Norm" sits between the table and the footer; a click opens a table with the same rows
and slabs but only Difference (Actual − Norm, signed, coloured, "—" with no norm), plus Total and the subtotal /
Category stock rows. Pieces and Weight both. local-patch.mjs: SxDiffTable (COMPONENT) + one PATCHES entry before
the dialog footer; it shows only where the plain table (Yb) shows. Checked: every category of PJWS (27), Gold
Plain (43) and Diamond (25) opens, and its Difference cells equal the main table's.

### Norm | Actual | Difference everywhere (owner 2026-12-17)
"jaha jaha b asa format hai usko uploaded image format mai convert krdo" (the Bangle Ladies table). Now in that format:
- Stock overview, showroom table: per collection Norm | Actual | Difference (was Stock | Norm | Difference); Norm on pale
  blue, Difference signed ("−", "+", "0"), below norm green, above red, at norm yellow, "—" without a norm; the CSV
  follows the same order (overview.js nadTone / nadSigned, overview.css .mo-nad).
- Stock overview, Diamond by product: Norm ct | Actual ct | Difference, same colours.
- Dialog showroom / MFG tables: "Diff" → "Difference", the same cells as the category table (cell-deficit + the site's
  cell-below / above / equal; fmtD signs "−" / "+" / "0", "—" without a norm). Sale / Turn columns stay.
Not changed: the Stock overview cards and the "How full" bars keep their own colours (red = below norm); the Order list
(Norm, Stock, Transfer in, To buy) has no difference column.
Then ("Haan, kar do"): the Stock overview cards (left edge) and the "How full" percentages take the same colours — below norm green, above red, at norm yellow; the card Difference reads "−" / "+" / "0" (overview.js cardTone).

Manufacturer / Design without codes (owner 2026-12-17: "in manufactoring/design remove - and every code after it"): the labels of the category table, the Difference-only table, the norm edit table and the showroom / MFG tables read the master name only ("ANTIQUE-AE" → "ANTIQUE", "OTHERS-O · not in Excel" → "OTHERS · not in Excel"; local-patch.mjs SxName). Display only: rows are still matched code → master ID.

Easy to read (owner 2026-12-17: "easy to read ar understand interface bna ho joh joh edit krre h vo vo"), local-fixes.css only, no numbers or words changed: category cards lose the running number (01, 02 …) and get bigger text (name 12.5px, numbers 19px, labels and badges 10–10.5px, nothing under 10px); the category table has shorter rows (8px padding), a 230px name column that does not wrap, 13.5px numbers (Difference 14px), quiet grey "Not set" and a row hover; the "Difference only" bar has a gold edge. Bangle Ladies: all 11 design rows now fit on one 900px screen.
Then ("Haan, hata do"): the Actual − Norm box shows only the pieces difference; its weight line (Actual − estimated norm weight … net g) is hidden (`.stat-weight-variance`).

### Dialog table and cards, easier (owner 2026-12-17: "2 aur 3 karo")
- Category table: rows with no norm in any slab fold under one row "N rows without a norm · Show" (click to show /
  hide); subtotal and totals still count every row. The Difference-only table lists only rows with a norm.
- Weight slab columns empty in every row and in the Category stock row (no norm or 0, no stock) are left out
  (SxTrim cuts every per-slab array of the matrix, rows and category result the same way); totals do not change.
  The footer still names the category's slab count.
- Cards: Actual − Norm is the big number ("−292 pcs vs norm", coloured like the card; "—" norm not set), Norm /
  Actual pcs under it; cards run biggest shortage first, then above norm, "Norm not set" last (SxSortCards).
- A "Norm not set · N" strip above the cards names those categories, most stock first; a name opens it (SxNotSet).
Checked on the 5190 copy: all 95 categories (PJWS 27, Gold Plain 43, Diamond 25) open; each table's last total row
equals its card's Norm / Actual; 53 tables lose empty slab columns, 27 fold rows without a norm; NATH in Weight
shows 2 of 7 slabs and its Difference-only rows match.
Then ("hata do"): the "Norm not set · N" strip above the cards is removed; those categories stay as cards at the end.

### Dialog filters back (owner 2026-12-19: "showroom ka filter … slab ka filter … vapis laga do, functioning b same")
- The dialog's filter row shows again, with only Showroom and Weight slab; Search, MFG type / Design, Edit norms,
  Restore original and Export CSV stay hidden (local-fixes.css).
- Working as before: the Showroom select is the page's own showroom (changing it in the dialog changes the page);
  picking slabs turns the table into the showroom-column table and shows "N of M weight slabs · Show all slabs".
Checked on the 5190 copy: EARRING all 793 / 501 / −292, CHK 121 / 58 / −63; one slab → showroom table (Pieces and
Weight); Show all slabs → back to the category table with the Difference-only table; no console errors.
Then (owner 2026-12-19: "mfg type ka filter … table ulta hojata tha"): the MFG type / Design filter is back in the row.
Picking an MFG type turns the table round (SxMfgMatrix: showroom rows CHK … GBA, Total, KHO; header = MFG type · design,
then the weight slabs); All brings back the category table. Its options show names without the code (SxName).
Checked: EARRING → ANTIQUE STUDS → FANCY WITH STONE gives the turned table (8 showroom rows); All → back; no errors.

### Edit norms back (owner 2026-12-19: "edit ka option … norm edit krne ka")
- Edit norms and Restore original are back in the dialog's filter row (class sx-keep); Export CSV and Search stay hidden.
- The site keeps edits in this browser only (localStorage key sunaar.merch.norm-history.v1, with Norm history
  versions); saving sends no request, so the ERP Weight / Carat Norm and the database do not change.
- Caveat found on the 5190 copy (EARRING): the site's edit sets ONE norm for all 8 showrooms. CHK has its own norm
  (121 pcs; the other seven 96 each, all 793); the edit table opened with CHK's numbers, and saving one cell 0→1 gave
  976 = 122 × 8, so the other showrooms' own norms were overwritten. Restore original brought back 793. Asked the
  owner how editing should treat showrooms with their own norm.

### Add weight slab in Edit norms (owner 2026-12-19: "naya weight slab dal na ho toh")
- Edit norms shows "+ Add weight slab" (Gold Plain and PJWS; Diamond's carat slabs come from the ERP's Weight /
  Carat Norm, so not there). From / To in grams; the form says what happens before saving:
  - a range in a gap or outside the slabs becomes a new slab;
  - a range inside one slab splits it (20–50 g + 30–40 g → 20–30 · 30–40 · 40–50 g); a norm set for the old slab
    is not split up, so its norms are checked again after the reload;
  - a range across two slabs, or an existing slab, is refused with the reason.
- Saved by the laptop bridge (POST /api/stock/merch/slabs, ERP sign-in and merch roles) into
  backend/src/services/merchNorms/config/local-slabs.json, keyed by division id (collection:p<product id>-g<gender id>):
  { slabs, base }. readConfig / configStamp read it, so the model is built again; build.js uses "slabs" in place of the
  divisions.json ones and marks new ones addedLocally. "Undo slab changes" drops the category's entry. Nothing goes to
  the server or the database; the live backend route has no /slabs yet (laptop only).
- New slabs start as Not set; their norms are entered in Edit norms like any other (browser localStorage).
Checked with one read-only stock read (2026-12-19), building twice: BANGLE LADIES + 60–70 g split 60–1000 g into
60–70 (0 pcs) and 70–1000 (2 pcs); + 10–15 g took 13 of the 25 slab-pending tags; category and other categories'
pcs unchanged (1207; 20250). EARRING + 50–60 g: new slab, 0 pcs. Form on the 5190 copy: inside / gap / across / same
messages right; the 5190 copy refuses the save (read-only), as it should.

## Diamond on the Norms view from SP codes (owner 2026-12-19, laptop only)
- The owner asked: "ab sp se diamond jewellery ka b mapping krdo, norms m bad me dunga apko, diamond jewellery vale option me sara live stock krdo diamond ka real".
- `divisions.json` gets a `diamond` collection: `groupIds` 2 DIAMOND JEWELLERY, 12 STUDED SOLITARE and 13 LOOSE SOLITARE. It also has `weight: "carat"`, `unit: "ct"`, `erpSlabs`, `normsOnly`, `autoLabel: false` and `salesMain: "diamond-jewellery"`.
- **Categories and rows**
  - A category is product × gender by code. Rows are MFG type × design by code.
  - A group other than the first one carries its name in front, e.g. "STUDED SOLITARE · RING LADIES", with the id `diamond:c12-p79-g127`.
  - Tags without a code stay hidden.
- **Slabs and units**
  - Slabs, weights and sums use the tag's diamond ct (stock `Carat`).
  - A product's slabs are the ERP Weight / Carat Norm slabs, joined by the SP master code of the ERP product name (for example NOSE PIN 0–0.3, NECKLINE / PENDANT 0–0.5…5–10).
  - Any other product takes defaultSlabs: 0–0.1 … 1.4–1.5, 1.5–100 ct.
- **Norms** are Not set until the owner gives them.
- **Other views stay as they were:** Stock photos, What is sold, Transfer and Order list use their own diamond lines (`photoOnly`, `diamondTransfer`).
- **What changed on the page:** this import replaces the old workbook Diamond group, which had 25 categories matched by name and no live stock.
- **Build check on the real pull of 2026-12-19**
  - 39 categories.
  - Every showroom's pcs and ct equal the stock rows. For example, CHK has 2,284 pcs and 1,273.683 ct; all branches together have 15,607 pcs and 8,610 ct.
  - Gold Plain, PJWS, Transfer, catalog and showrooms are byte-equal to the build before the change.
  - Pending by slab: 6 pcs (NOSE PIN LADIES above 0.3 ct, the ERP's top slab).
- **Local check copy:** `build-data.mjs` and `check.mjs` leave Diamond out when `data/stock-raw.json` has no Carat column (the 2026-12-15 pull).
- Add weight slab is still only for Gold Plain and PJWS.
- **ERP norms and slabs (owner 2026-12-19: "norms b erp k lga do, and slabs bhi")**
  - Category = product only (owner: "Sirf product"), with the stock's own product code.
  - `productAliases: false`: the gold aliases FL→RG, ES/EH/ED→ER and VL→BE are not applied to Diamond. Diamond's FL, FG, ES, EH, ED, VL, BO, BL… are the ERP's own norm products.
  - `erpNorms`: the ERP's norm pcs per carat slab and showroom go on the category as branchNorms slabs. Rows (MFG × design) stay Not set, because the ERP has no row split.
  - MC3 keeps its own norms; a showroom without norms takes MMK's.
  - `erpCodes` joins the two ERP products without an SP code: PANDENT 1 → 1T and MANGALSUTAR → MC. The owner said "krdo jaise tumhe lagta hai galat nahi hoga".
  - Hidden ERP products are left out.
  - STUDED SOLITARE keeps the product's ERP slabs, with norms Not set. The ERP norms are for its Diamond Jewellery stock only.
  - **Check:** the page's norm total is 13,353 pcs, the same as the ERP's shown products. 26 categories; 15 of them carry ERP norms.
  - Carat is read from the stock `Carat` column, as the ERP does. DW = ct ÷ 5 in g.
- **Page patches (local-patch.mjs)**
  - The saved-stock check accepts `diamond` as well as pjws and gold-plain.
  - `SxCatNorm`: when no MFG × design row of a category has a norm, the table's total row, and the Difference-only total, take the category's own slab norms. In Weight these are the estimated norm ct.
  - Checked on 5175 with the owner's sign-in, FINGER RING LADIES, 0–0.1 ct, all showrooms:
    - Pieces: norm 200 / actual 133.
    - Weight: norm est. 10.000 ct / actual 8.723 ct.

## Gold Plain: one card per product (owner 2026-12-19, laptop only)
- The owner asked: "product ka ek he card rahe us k andr uski categories k diff cards show hojaye … pehle ye sb bs gold plain k liye krro".
- **Data:** `build.js` gives each category `productId`, `productName` (SP master product) and `genderName`.
- **Outer grid:** `local-patch.mjs` SxGrid, used for Gold Plain only, shows one card per product.
  - Its chips are the gender categories.
  - The difference and the Norm / Actual pcs count only the categories that have a norm, so the three numbers add up.
  - Pieces in categories without a norm are named in a note ("+N pcs in M categories without a norm").
  - Order: biggest shortage first, then products with no norm.
- **Opening a product** shows "← All products" and that product's category cards (the site's own cards). A category card opens the dialog as before.
- **A product with one category** opens its dialog at once.
- **Search, status and showroom filters** apply to the categories first; the products are made from what is left.
- "Showing N of M" still counts categories.
- PJWS got the same the same day (owner: "Haan, PJWS mein bhi"). Diamond is unchanged.
- **Checked on the 5190 copy:**
  - 20 product cards.
  - RING: LADIES −426, GENTS +218, BABY / NA / UNESEX not set.
  - The dialog opens; back works; no console errors.
- **Diamond**: product cards were built on 2026-12-19 (with EARRING 1 joined to EARRING), then the owner said "dimond ka jse pehle tha vsa he krdo" the same day. Diamond is back to one card per category; the card-family code, `cardFamilies` and the build.js fields were taken out.
## Projection, WIP and the new Difference (owner 2026-12-19, laptop only)
- Owner: "norm, actual, projection, wip, diff · diff should be calculated by norm − actual + projection − wip"; "uska source mai provide krru ga tum bs feild add krro ar jb mai data provide krru sb automatically calculate ho".
- Every table of the category dialog now has five columns per slab and in the total band: **Norm | Actual | Projection | WIP | Difference**.
  - The plain table (Yb), the "Difference only" table, the showroom table (slabs picked) and the MFG type table.
  - **Difference = Norm − Actual + Projection − WIP.** Plus = to make up (green, like "below norm"), minus = extra (red), 0 = yellow; "—" while the norm is not set.
  - This flips the sign from the old Actual − Norm. The category cards and the stat boxes on the page still show Actual − Norm ("pcs vs norm").
- **Data:** the page reads `window.LOCAL_PW` (local-patch.mjs `SxPW`), set from `body.pw` of `/site-data` (engine.js passes `m.pw`) and, on the 5190 copy, from `result.pw` in build-data.mjs. There is no source yet, so both columns show "—" and count 0.
  - Shape: `{collections:{[collectionId]:{categories:{[categoryId]:{cells:[[branch,"MANUFACTURER|DESIGN",slab,projPcs,wipPcs,projWt,wipWt],…]}}}}}`. The row key is the row's manufacturer and design text (with the -CODE); the slab is the slab as the table has it ("0–5 g").
  - When the owner gives the source, build.js only has to fill `model.pw` in this shape; the tables then add it up by showroom, row and slab on their own.
- Checked on 5190 with test numbers put in the browser only (nothing saved): EARRING (PJWS) ANTIQUE STUDS · FANCY WITH STONE, 0–5 g: 0 − 10 + 5 − 2 = −7; row, column and grand totals agree; the MFG type and showroom tables agree (CHK +2, MMK +19).
- The "Difference only" table was removed the same day (owner: "difference only hata do").
- Owner 2026-12-20 ("match gold category here Gold Plain 43" → "Cards ki ginti dikhao"): for Gold Plain and PJWS the heading count and "Showing N of M" now count product cards (`SxProdN`), e.g. Gold Plain 20, PJWS 17 on the 5190 copy; Diamond still counts categories (25).

## Live (owner 2026-12-23: "isko push krdo host krdo hostinger pr")
- Live at https://erp.anvatrix.cloud/stock/merch on the Hostinger VPS (srv1501150.hstgr.cloud), behind the ERP sign-in; the menu item "Merch Norms" shows for super_admin, admin and inventory.
- Only the merch files were copied: `backend/src/routes/merchNorms.routes.js`, `backend/src/services/merchNorms.service.js`, `backend/src/services/merchNorms/`, `web/public/merch/`, `web/src/pages/stock/StockMerchNorms.jsx`, `web/src/pages/stock/merchBuild.json`. None existed on the server before.
- In the server's own `backend/server.js`, `web/src/App.jsx` and `web/src/components/Sidebar.jsx` only the merch lines were added (import + mount; route + roles; menu item). Backups: `/opt/sunaar-erp-backup-merch-20261223-104508`.
- Web built into `dist-new` and swapped; `sunaar-erp-api` restarted (its other uncommitted files were already running). First read on the server: 18.7 s (whole tag index, 86,698 rows), model built in 3.1 s.
- Checked: `/stock/merch` and `/merch/index.html` 200; `/api/stock/merch/dates` and `/site-data` 401 without sign-in; `/api/health` 200.
- Not pushed to GitHub: the laptop branch carries ~150 unrelated uncommitted files.
- Fix the same day: the live page said "Saved stock could not be loaded: Stock reports are restricted to the configured Sunaar website or localhost". The merch site lets stock load only on `merch.sunaarthejeweller.tech` and localhost (bundle `F1` and `Tb`). Two patches in `local-patch.mjs` allow `erp.anvatrix.cloud` and `erpmobile.anvatrix.cloud` too; the data still needs the ERP sign-in. Page files only (version a41fe1e731), web build + swap, no API restart.
