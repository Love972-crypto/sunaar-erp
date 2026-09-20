# Release notes — September 2026

Plain-language notes for the owner about behaviour that changes for staff. Nothing here has been deployed; deployment still needs its own approval.

## Who can open which screens

- **Stock lists are closed to the RSO login.** The RSO role (`user`) never had a stock screen in the menu. The server now also refuses the stock list screens and their data to that role. Showroom managers, inventory and admin keep their access as before.
- **Vendor Turn is for admin only.** The Vendor Turn page, its breakdown and its Excel download are open to admin and super admin only. Other roles are refused by the server, not only hidden in the menu.

No role was renamed. Role names feed the incentive payout, so they stay exactly as they were.

## Downloads

- **The stock piece list (tag) Excel download has a size limit.** One download holds at most 500,000 cells. That is about 31,250 pieces with the usual 16 columns, or about 11,111 pieces with all 45 columns. A larger request is refused with a message instead of producing a partial file. The old in-browser CSV had no limit. The owner chose to keep this limit (owner decision U248, 19-Sep-2026).
- **A stock download stops when nobody is waiting for it.** If the browser tab is closed, or the connection times out on the way, the server stops building the file. Before, it kept working on a file nobody would receive.

Sources: `backend/src/routes/stock.routes.js` and `backend/src/routes/sales.routes.js` (role checks), `backend/src/middleware/exportPolicy.js` (Vendor Turn export roles), `backend/src/controllers/stock.controller.js` (`STOCK_TAG_EXPORT_CELL_LIMIT` and export cancellation). Cleanup item U256.
