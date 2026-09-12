import { pool } from '../config/db.js';
import { lockNormOrderCapacity } from './normOrderCapacity.service.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const adminRoles = new Set(['admin', 'super_admin']);
const receiptRoles = new Set(['admin', 'super_admin', 'inventory']);
const todayYMD = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const canonical = (value) => String(value ?? '').trim().toUpperCase();
const quote = (name) => `"${String(name).replace(/"/g, '""')}"`;

/* The stock feed and the order line do not spell categories the same way.
   inventory.stock_snapshots leaves `_main_category` NULL for anything
   outside the three primary buckets (see insights.service.js `isOther`),
   while vendors.products stores that same bucket as the literal 'others' —
   so a raw `!==` can never match an honest "others" piece. Order lines
   written before the 2026-05-26 Phase A alignment can also still carry
   'gold_plain' / 'diamond' / 'antique'.

   Getting this wrong is not a cosmetic mismatch: the receipt 409s with
   "does not match the ordered product and weights" (blaming the operator
   for scanning the right piece), the commitment never releases, and the
   order keeps consuming that branch's norm budget permanently. Canonicalise
   BOTH sides to the four slugs before comparing. */
const CATEGORY_ALIASES = new Map([
    ['GOLD-PLAIN', 'gold-plain'], ['GOLD_PLAIN', 'gold-plain'],
    ['GOLD PLAIN', 'gold-plain'], ['PLAIN GOLD', 'gold-plain'],
    ['DIAMOND-JEWELLERY', 'diamond-jewellery'], ['DIAMOND_JEWELLERY', 'diamond-jewellery'],
    ['DIAMOND JEWELLERY', 'diamond-jewellery'], ['DIAMOND', 'diamond-jewellery'],
    ['PJWS', 'pjws'], ['ANTIQUE', 'pjws'], ['ANTIQUE JEWELLERY', 'pjws'],
    ['PRECIOUS JEWEL WITH STONE', 'pjws'],
]);
const canonicalCategory = (value) => CATEGORY_ALIASES.get(canonical(value)) || 'others';

const history = (client, order, actor, remarks) => client.query(
    `INSERT INTO vendors.order_status_history
         (order_id, from_status, to_status, actor_type, actor_id, actor_name, remarks)
     VALUES ($1, $2, $2, $3, $4, $5, $6)`,
    [order.id, order.status, actor?.account_type || 'system', actor?.sub || null, actor?.full_name || null, remarks],
);

const normalizedReceipt = (input) => {
    if (!Array.isArray(input) || !input.length || input.length > 500) throw fail(422, 'Enter received stock tags for every order item.');
    const seenItems = new Set(), seenTags = new Set();
    return input.map((line) => {
        const itemId = Number(line?.order_item_id);
        if (!Number.isInteger(itemId) || itemId <= 0 || seenItems.has(itemId)) throw fail(422, 'Each order item must appear exactly once.');
        seenItems.add(itemId);
        if (!Array.isArray(line?.tag_ids) || !line.tag_ids.length) throw fail(422, 'Enter a stock tag for every received piece.');
        const tagIds = line.tag_ids.map((raw) => {
            const tag = String(raw ?? '').trim();
            if (!tag || tag.length > 120 || seenTags.has(canonical(tag))) throw fail(422, 'Stock tags must be present and unique across the receipt.');
            seenTags.add(canonical(tag));
            return tag;
        });
        return { orderItemId: itemId, tagIds };
    });
};

const matchesWeight = (actual, expected) => actual != null && expected != null
    && Number.isFinite(Number(actual)) && Number.isFinite(Number(expected))
    && Math.round(Number(actual) * 1000) === Math.round(Number(expected) * 1000);

/** A completed flag never proves receipt. Only current, matching physical
 * tags can release an order's remaining commitment. No partial receipts. */
export const verifyOrderStockReceipt = async (id, { actor, items, remarks } = {}) => {
    if (!receiptRoles.has(actor?.role)) throw fail(403, 'Only inventory or admin users can verify stock receipts.');
    if (!Number.isInteger(Number(id)) || Number(id) <= 0 || Number(id) > 2_147_483_647) throw fail(422, 'Invalid order id.');
    const receipt = normalizedReceipt(items);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockNormOrderCapacity(client, []);
        const current = await client.query('SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE', [id]);
        const order = current.rows[0];
        if (!order) throw fail(404, 'Order not found.');
        if (order.status !== 'completed') throw fail(409, 'Mark the received order completed before verifying its stock receipt.');
        if (!order.branch_id) throw fail(409, 'Assign this legacy order to its showroom before verifying receipt.');
        const branchIds = Array.isArray(actor?.branch_ids) ? actor.branch_ids.map(Number) : [];
        if (!adminRoles.has(actor?.role) && order.order_type !== 'replacement' && !order.submitted_at
            && !branchIds.includes(Number(order.branch_id))) throw fail(404, 'Order not found.');
        if (order.stock_receipt_verified_at) throw fail(409, 'This order already has a verified stock receipt.');
        if (!order.sent_at) throw fail(409, 'The order has no sent date; its stock receipt needs investigation.');

        const schema = await client.query(
            `SELECT column_name FROM information_schema.columns
              WHERE table_schema = 'vendors' AND table_name = 'orders'
                AND column_name IN ('stock_receipt_verified_at', 'stock_receipt_evidence')`,
        );
        if (schema.rows.length !== 2) throw fail(503, 'Stock receipt verification is awaiting the vendor schema update.');
        const stored = await client.query(
            'SELECT * FROM vendors.order_items WHERE order_id = $1 ORDER BY id FOR UPDATE', [id],
        );
        const byItem = new Map(stored.rows.map((line) => [Number(line.id), line]));
        if (receipt.length !== stored.rows.length || !stored.rows.length) throw fail(422, 'Verify every order item together; partial receipts are not supported.');
        for (const line of receipt) {
            const item = byItem.get(line.orderItemId);
            if (!item || line.tagIds.length !== Number(item.quantity)) throw fail(422, 'Received tag count must exactly match each ordered quantity.');
        }
        const tags = receipt.flatMap((line) => line.tagIds.map(canonical));
        const used = await client.query(
            `SELECT o.order_no
               FROM vendors.orders o
              WHERE o.id <> $1 AND o.stock_receipt_verified_at IS NOT NULL
                AND EXISTS (
                    SELECT 1 FROM jsonb_array_elements(o.stock_receipt_evidence->'items') line,
                                  jsonb_array_elements_text(line->'tagIds') AS received(tag)
                     WHERE UPPER(TRIM(tag)) = ANY($2::text[])
                ) LIMIT 1`,
            [id, tags],
        );
        if (used.rowCount) throw fail(409, `One or more stock tags already verify order ${used.rows[0].order_no}.`);

        const columns = await client.query(
            `SELECT column_name FROM information_schema.columns
              WHERE table_schema = 'inventory' AND table_name = 'stock_snapshots'`,
        );
        const names = columns.rows.map((row) => row.column_name);
        const find = (candidates) => candidates.map((candidate) => names.find((name) => canonical(name) === canonical(candidate))).find(Boolean);
        const productColumn = find(['Product']);
        const weightColumn = find(['NW', 'NetWt', 'Net_Weight', 'NetWeight']);
        const caratColumn = find(['Carat', 'CTS', 'DMDWT']);
        if (!productColumn || !weightColumn || (stored.rows.some((line) => canonicalCategory(line.snapshot_master_category) === 'diamond-jewellery') && !caratColumn)) {
            throw fail(409, 'The current stock feed lacks fields required to verify these pieces.');
        }
        const date = todayYMD();
        const stock = await client.query(
            `SELECT ss._tag_id AS tag_id, ss._main_category AS main_category,
                    ss.${quote(productColumn)}::text AS product_name,
                    ss.${quote(weightColumn)}::text AS net_weight,
                    ${caratColumn ? `ss.${quote(caratColumn)}::text` : 'NULL::text'} AS diamond_carat
               FROM inventory.stock_snapshots ss
              WHERE ss.snapshot_date = $1::date AND ss._branch_id = $2
                AND UPPER(TRIM(ss._tag_id)) = ANY($3::text[])`,
            [date, order.branch_id, tags],
        );
        // Check all branches in one historical pass. A showroom transfer
        // cannot turn an old tag into proof of a new vendor delivery.
        const firstSeen = await client.query(
            `SELECT UPPER(TRIM(_tag_id)) AS tag_id,
                    MIN(snapshot_date)::text AS first_snapshot_date,
                    MIN(created_at) AS first_captured_at
               FROM inventory.stock_snapshots
              WHERE UPPER(TRIM(_tag_id)) = ANY($1::text[])
              GROUP BY UPPER(TRIM(_tag_id))`,
            [tags],
        );
        const firstSeenByTag = new Map(firstSeen.rows.map((row) => [canonical(row.tag_id), row]));
        const byTag = new Map();
        for (const row of stock.rows) {
            const key = canonical(row.tag_id);
            if (byTag.has(key)) throw fail(409, 'A scanned stock tag is ambiguous in the snapshot. Investigate it before verification.');
            byTag.set(key, { ...row, ...firstSeenByTag.get(key) });
        }
        const sentDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(order.sent_at));
        for (const received of receipt) {
            const item = byItem.get(received.orderItemId);
            for (const tag of received.tagIds) {
                const row = byTag.get(canonical(tag));
                if (!row) throw fail(409, `Stock tag ${tag} is not in this showroom's current snapshot.`);
                if (canonical(row.product_name) !== canonical(item.snapshot_name)
                    || canonicalCategory(row.main_category) !== canonicalCategory(item.snapshot_master_category)
                    || !matchesWeight(row.net_weight, item.snapshot_net_weight)
                    || (canonicalCategory(item.snapshot_master_category) === 'diamond-jewellery'
                        && !matchesWeight(row.diamond_carat, item.snapshot_diamond_carat))) {
                    throw fail(409, `Stock tag ${tag} does not match the ordered product and weights.`);
                }
                if (!row.first_snapshot_date || row.first_snapshot_date < sentDate
                    || !row.first_captured_at || new Date(row.first_captured_at) < new Date(order.sent_at)) {
                    throw fail(409, `Stock tag ${tag} was already recorded before this order was sent.`);
                }
            }
        }
        const evidence = {
            version: 1, snapshotDate: date, branchId: Number(order.branch_id),
            items: receipt,
            verifiedBy: { accountType: actor.account_type, id: actor.sub, name: actor.full_name, role: actor.role },
            remarks: String(remarks || '').trim().slice(0, 1000) || null,
        };
        await client.query(
            `UPDATE vendors.orders SET stock_receipt_verified_at = NOW(),
                    stock_receipt_evidence = $2::jsonb, updated_at = NOW() WHERE id = $1`,
            [id, JSON.stringify(evidence)],
        );
        await history(client, order, actor, `Stock receipt verified against ${date}: ${tags.length} matched showroom tags.`);
        await client.query('COMMIT');
        return { id: order.id };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally { client.release(); }
};

export const assignLegacyOrderBranch = async (id, { actor, branchId, reason } = {}) => {
    if (!adminRoles.has(actor?.role)) throw fail(403, 'Only admin users can assign a legacy order showroom.');
    if (!Number.isInteger(Number(id)) || Number(id) <= 0 || Number(id) > 2_147_483_647) throw fail(422, 'Invalid order id.');
    const branch = Number(branchId), note = String(reason || '').trim();
    if (!Number.isInteger(branch) || branch <= 0) throw fail(422, 'Select a valid showroom.');
    if (note.length < 3 || note.length > 1000) throw fail(422, 'Enter an assignment reason between 3 and 1000 characters.');
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockNormOrderCapacity(client, []);
        const current = await client.query('SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE', [id]);
        const order = current.rows[0];
        if (!order) throw fail(404, 'Order not found.');
        if (order.branch_id) throw fail(409, 'This order already belongs to a showroom; reassignment is not allowed.');
        const roster = await client.query('SELECT id, code FROM core.v_active_branches WHERE id = $1 AND is_active = TRUE', [branch]);
        if (!roster.rowCount) throw fail(422, 'Select an active showroom.');
        await client.query('UPDATE vendors.orders SET branch_id = $2, updated_at = NOW() WHERE id = $1', [id, branch]);
        await history(client, order, actor, `Legacy order assigned to ${roster.rows[0].code}. Reason: ${note}`);
        await client.query('COMMIT');
        return { id: order.id };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally { client.release(); }
};
