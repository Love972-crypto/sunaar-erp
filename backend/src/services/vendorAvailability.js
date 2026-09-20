/* ───────────────────────────────────────────────────────────────────────
   Vendor availability (owner decision OQ-11) — dependency-free on purpose.

   vendorProduct.service.js (catalog lists), vendorOrder.service.js (order
   validation, through vendorProduct.service.js's re-export) and
   orderCapacity.service.js (the norm order drawer, U198) all count the pieces
   open orders hold with this one rule. vendorProduct.service.js already
   imports orderCapacity.service.js, so the rule lives here and imports
   nothing, which keeps the modules free of an import cycle.
   ─────────────────────────────────────────────────────────────────── */

/* Owner decision OQ-11 (sixth batch): a vendor catalog product is a QUANTITY
   SKU. Its stock_pcs is used up by the open lines (ordered less cancelled
   pieces) of orders in these statuses, across every showroom, so the same
   pieces are never ordered twice. vendorOrder.service.js
   validateCatalogProductsTx enforces it under the capacity gate; the catalog
   lists show available_pcs = stock_pcs − open_order_pcs. Draft carts hold
   nothing; dispatched, completed, cancelled and rejected orders release. */
export const VENDOR_AVAILABILITY_CONSUMING_STATUSES = Object.freeze(['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor']);

/* SQL: pieces of product `productExpr` held by consuming orders (constant
   statuses, never input). */
export const openOrderPcsSql = (productExpr) => `(SELECT COALESCE(SUM(held.quantity - held.cancelled_qty), 0)::int
                  FROM vendors.order_items held
                  JOIN vendors.orders held_order ON held_order.id = held.order_id
                 WHERE held.product_id = ${productExpr}
                   AND held_order.status IN (${VENDOR_AVAILABILITY_CONSUMING_STATUSES.map((status) => `'${status}'`).join(', ')}))`;
