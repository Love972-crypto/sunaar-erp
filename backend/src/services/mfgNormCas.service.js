import { pool } from '../config/db.js';
import { lockCapacityTx } from './orderCapacity.service.js';

const EDITORS = new Set(['admin', 'super_admin', 'branch_manager', 'inventory']);
const failure = (status, code, message, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });
export const mfgRevisionSql = alias => `to_char(${alias}.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
export const validMfgRevision = value => typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
const integer = (value, positive = false) => ['number', 'string'].includes(typeof value)
    && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value))
    && Number(value) >= (positive ? 1 : 0) && Number(value) <= 2147483647;
const cellKey = value => `${value.mfg_type_id}-${value.slab_id}-${value.branch_id}`;

/* ─── Norm change audit (W1-04) ─────────────────────────────────────────
   Every norm write records who changed what, why, and the before/after state
   in audit.stock_order_events inside the writer's own transaction, so a failed
   audit insert leaves the norm untouched. norm.service.js imports this module,
   so the shared helpers live here rather than there (no import cycle). */
export const NORM_REASON_MIN = 3;
export const NORM_REASON_MAX = 1000;
export const validNormReason = value => {
    const text = typeof value === 'string' ? value.trim() : '';
    return text.length >= NORM_REASON_MIN && text.length <= NORM_REASON_MAX ? text : null;
};
/* An audit row needs a real account behind it; a role string alone is not an actor. */
export const hasNormPrincipal = actor => ['admin', 'employee'].includes(actor?.account_type)
    && Number.isSafeInteger(Number(actor?.sub)) && Number(actor.sub) > 0;
export const normActorState = actor => ({ actor_name: actor?.full_name || null, actor_role: actor?.role || null });
/* The audit table ships with the approved 2026-09-13 capacity migration. Until it
   is applied, norm changes fail closed with a clear message instead of a 500. */
export const normAuditSchemaError = error => (error?.code === '42P01' || error?.code === '42703')
    ? failure(409, 'ORDER_CAPACITY_NOT_CONFIGURED', 'Norm change history is not configured. Ask an administrator to apply the approved capacity migration before changing norms.')
    : error;

/** One statement for any number of events; events keep their submitted order. */
export async function insertNormAuditEventsTx(client, actor, reason, events) {
    if (!events.length) return 0;
    const payload = JSON.stringify(events.map((event, ord) => ({ ord, event_type: event.event_type, scope_id: event.scope_id ?? null,
        before_state: event.before_state ?? null, after_state: event.after_state ?? null })));
    try {
        const result = await client.query(`INSERT INTO audit.stock_order_events
                (event_type, actor_type, actor_id, order_id, scope_id, reason, before_state, after_state)
            SELECT e.event_type, $2, $3, NULL, e.scope_id, $4, e.before_state, e.after_state
              FROM jsonb_to_recordset($1::jsonb) AS e(ord integer, event_type text, scope_id bigint, before_state jsonb, after_state jsonb)
             ORDER BY e.ord`, [payload, actor.account_type, Number(actor.sub), reason]);
        return result.rowCount;
    } catch (error) { throw normAuditSchemaError(error); }
}

export function validateMfgCasItems(items) {
    if (!Array.isArray(items) || !items.length || items.length > 10000) throw failure(422, 'MFG_INVALID_CELLS', 'Provide between 1 and 10,000 edited MFG cells.');
    const seen = new Set();
    return items.map(item => {
        if (!item || !['mfg_type_id', 'slab_id', 'branch_id'].every(key => integer(item[key], true)) || !integer(item.norm_pcs)) {
            throw failure(422, 'MFG_INVALID_CELLS', 'Every MFG cell needs valid identifiers and non-negative whole pieces.');
        }
        if (!Object.hasOwn(item, 'expected_revision')) throw failure(428, 'MFG_REVISION_REQUIRED', 'Reload this page before saving MFG norms. This page version cannot protect newer changes.');
        if (item.expected_revision !== null && !validMfgRevision(item.expected_revision)) throw failure(422, 'MFG_INVALID_REVISION', 'The saved MFG version is invalid. Reload the grid before saving.');
        const normalized = { mfg_type_id: Number(item.mfg_type_id), slab_id: Number(item.slab_id), branch_id: Number(item.branch_id),
            norm_pcs: Number(item.norm_pcs), expected_revision: item.expected_revision };
        const key = cellKey(normalized);
        if (seen.has(key)) throw failure(422, 'MFG_DUPLICATE_CELL', 'Each edited MFG cell must appear only once.');
        seen.add(key); return normalized;
    }).sort((a, b) => a.slab_id - b.slab_id || a.mfg_type_id - b.mfg_type_id || a.branch_id - b.branch_id);
}

export async function saveMfgNormValues(items, user, { reason } = {}) {
    if (!EDITORS.has(user?.role) || !hasNormPrincipal(user)) throw failure(403, 'MFG_EDIT_FORBIDDEN', 'This account cannot edit MFG norms.');
    const cells = validateMfgCasItems(items);
    const unrestricted = ['admin', 'super_admin'].includes(user.role);
    const allowed = new Set([...(Array.isArray(user.branch_ids) ? user.branch_ids : []), ...(user.branch_id ? [user.branch_id] : [])].map(String));
    if (!unrestricted && cells.some(cell => !allowed.has(String(cell.branch_id)))) throw failure(403, 'MFG_BRANCH_FORBIDDEN', 'You can edit MFG norms only for assigned showrooms.');
    const unique = key => [...new Set(cells.map(cell => cell[key]))].sort((a, b) => a - b);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        // Parent identities are read first, then rechecked under slab locks.
        const initialSlabs = (await client.query('SELECT id, product_id FROM inventory.stock_norm_slabs WHERE id = ANY($1::int[])', [unique('slab_id')])).rows;
        const productIds = [...new Set([...initialSlabs.map(slab => slab.product_id), ...unique('mfg_type_id')])].sort((a, b) => a - b);
        const products = (await client.query(`SELECT id, main_category, COALESCE(norm_type,'product') AS norm_type,
            parent_product_id, is_active FROM inventory.stock_norm_products WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE`, [productIds])).rows;
        const slabs = (await client.query('SELECT id,product_id FROM inventory.stock_norm_slabs WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE', [unique('slab_id')])).rows;
        const branches = (await client.query(`SELECT b.id FROM core.branches b JOIN core.v_active_branches roster ON roster.id=b.id
            WHERE b.id=ANY($1::int[]) AND roster.is_active=TRUE ORDER BY b.id FOR UPDATE OF b`, [unique('branch_id')])).rows;
        const productById = new Map(products.map(row => [row.id, row])), slabById = new Map(slabs.map(row => [row.id, row]));
        const branchIds = new Set(branches.map(row => row.id));
        for (const cell of cells) {
            const slab = slabById.get(cell.slab_id), parent = productById.get(slab?.product_id), mfg = productById.get(cell.mfg_type_id);
            if (!parent || !mfg || parent.is_active !== true || mfg.is_active !== true || parent.norm_type !== 'product'
                || mfg.norm_type !== 'mfg_type' || mfg.parent_product_id !== null || mfg.main_category !== parent.main_category) {
                throw failure(409, 'MFG_CONFIGURATION_CHANGED', 'The product, slab or MFG type has changed. Reload its configuration before saving.');
            }
            if (!branchIds.has(cell.branch_id)) throw failure(409, 'MFG_SHOWROOM_INACTIVE', 'A selected showroom is no longer active. Reload the grid before saving.');
        }
        const payload = JSON.stringify(cells);
        const locked = (await client.query(`SELECT v.slab_id,v.branch_id,v.mfg_type_id,v.norm_pcs,${mfgRevisionSql('v')} AS revision
            FROM inventory.stock_norm_mfg_values v JOIN jsonb_to_recordset($1::jsonb)
            AS requested(slab_id integer,branch_id integer,mfg_type_id integer)
            ON v.slab_id=requested.slab_id AND v.branch_id=requested.branch_id AND v.mfg_type_id=requested.mfg_type_id
            ORDER BY v.slab_id,v.mfg_type_id,v.branch_id FOR UPDATE OF v`, [payload])).rows;
        const byCell = new Map(locked.map(row => [cellKey(row), row]));
        const current = cells.map(cell => {
            const row = byCell.get(cellKey(cell));
            return { mfg_type_id: cell.mfg_type_id, slab_id: cell.slab_id, branch_id: cell.branch_id,
                norm_pcs: row?.norm_pcs ?? null, revision: row?.revision ?? null };
        });
        if (cells.some((cell, index) => cell.expected_revision !== current[index].revision)) {
            throw failure(409, 'MFG_NORM_CONFLICT', 'Saved MFG norms changed. Review the current values before saving your draft.', { current });
        }
        /* Only a cell whose pieces actually change is a norm change: it needs a
           reason and gets one audit row. Every submitted cell still advances its
           revision, because the editor confirms each cell by its new version. */
        const changed = cells.map((cell, index) => ({ cell, before: current[index] })).filter(({ cell, before }) => before.norm_pcs !== cell.norm_pcs);
        const note = changed.length ? validNormReason(reason) : null;
        if (changed.length && !note) throw failure(422, 'MFG_REASON_REQUIRED', 'Enter a reason between 3 and 1000 characters for this MFG norm change.');
        const saved = (await client.query(`INSERT INTO inventory.stock_norm_mfg_values AS existing (slab_id,branch_id,mfg_type_id,norm_pcs,updated_at)
                SELECT slab_id,branch_id,mfg_type_id,norm_pcs,clock_timestamp() FROM jsonb_to_recordset($1::jsonb)
                AS requested(slab_id integer,branch_id integer,mfg_type_id integer,norm_pcs integer)
                ORDER BY slab_id,mfg_type_id,branch_id ON CONFLICT (slab_id,branch_id,mfg_type_id) DO UPDATE
                SET norm_pcs=EXCLUDED.norm_pcs, updated_at=GREATEST(clock_timestamp(),existing.updated_at+INTERVAL '1 microsecond')
                RETURNING slab_id,branch_id,mfg_type_id,norm_pcs,${mfgRevisionSql('existing')} AS revision`,
        [payload])).rows;
        const savedByCell = new Map(saved.map(row => [cellKey(row), row]));
        await insertNormAuditEventsTx(client, user, note, changed.map(({ cell, before }) => {
            const after = savedByCell.get(cellKey(cell));
            const identity = { slab_id: cell.slab_id, branch_id: cell.branch_id, mfg_type_id: cell.mfg_type_id };
            return { event_type: 'mfg_norm_value_changed',
                before_state: { ...identity, norm_pcs: before.norm_pcs, revision: before.revision },
                after_state: { ...identity, norm_pcs: after?.norm_pcs ?? cell.norm_pcs, revision: after?.revision ?? null, ...normActorState(user) } };
        }));
        await client.query('COMMIT');
        return { saved: saved.length, cells: saved, changed: changed.length, unchanged: cells.length - changed.length };
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
}
