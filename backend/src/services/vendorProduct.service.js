/* ───────────────────────────────────────────────────────────────────────
   Vendor product service — CRUD + approval workflow + photo helpers.

   STATE MACHINE (Phase 2 rebuild — Nov 2026):
       draft       ──vendor submit──▶ submitted
       rejected    ──vendor submit──▶ submitted   (re-submit loop)
       submitted   ──staff approve──▶ approved
       submitted   ──staff reject ──▶ rejected    (with required reason)
       approved    ──vendor unpub ──▶ draft       (vendor pulls back)
       any active  ──staff delete ──▶ cancelled   (admin, with reason)

   AUDIT:
       Every transition writes a row to vendors.product_status_history
       in the SAME transaction as the products UPDATE. Reads happen via
       getProductHistory() — used by the Phase 3 timeline component.

   REALTIME:
       Post-commit, broadcastEvent() fans transitions out over SSE. See
       backend/src/realtime/eventBus.js. Per-vendor channel +
       staff:approval / staff:catalog channels.

   PERMISSIONS:
       Routes enforce role gates (APPROVAL_ROLES, VENDOR_PRODUCT_DELETE_ROLES,
       VENDOR_ONLY). Services trust the caller; they only validate STATE.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import xlsx from 'xlsx';
import { broadcastEvent } from '../realtime/eventBus.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import {
    saveVendorProductPhoto,
    deleteVendorProductPhoto,
    uploadUrlFor,
} from '../utils/imagePipeline.js';
import {
    MAIN_CATEGORIES,
    isValidProductName,
    listProductNames,
    validateBulkNames,
} from './masterProductNames.service.js';

/* Phase B (2026-05): legacy slugs (gold-plain / diamond / antique) have
   been retired. Canonical slugs come from masterProductNames.service so
   the catalog stays in lockstep with the DB CHECK constraint. */
const MASTER_CATEGORIES = new Set(MAIN_CATEGORIES.map((c) => c.slug));

const CATEGORY_DISPLAY = {
    'gold-plain':        'Gold Plain',
    'diamond-jewellery': 'Diamond Jewellery',
    'pjws':              'PJWS Jewellery',
    'others':            'Others',
};

const DIAMOND_COLORS  = new Set(['D','E','F','G','H','I','J','K','L','M']);
const DIAMOND_CLARITY = new Set(['FL','IF','VVS1','VVS2','VS1','VS2','SI1','SI2','I1','I2','I3']);

const EDITABLE_STATUSES = new Set(['draft', 'rejected']);
/* Photos can be added / removed on draft / rejected / submitted /
   under_review / approved — even once "Available", vendor often wants
   to upload better shots. Spec edits are still gated to
   EDITABLE_STATUSES. */
const PHOTO_EDITABLE_STATUSES = new Set(['draft', 'rejected', 'submitted', 'under_review', 'approved']);

const STATUS_DISPLAY = {
    draft:        'Draft',
    submitted:    'Pending Approval',
    under_review: 'Under Review',
    approved:     'Approved',
    rejected:     'Rejected',
    ordered:      'Ordered',
    cancelled:    'Cancelled',
};

/* Allowed status filter values per role (used by listAllVendorProducts). */
const STATUS_WHITELIST_BY_ROLE = {
    super_admin:   ['draft','submitted','under_review','approved','rejected','ordered','cancelled'],
    admin:         ['draft','submitted','under_review','approved','rejected','ordered','cancelled'],
    inventory:     ['draft','submitted','under_review','approved','rejected','ordered','cancelled'],
    manager:       ['approved','ordered'],
    branch_manager:['approved','ordered'],
};

const APPROVAL_ROLES = new Set(['super_admin', 'admin', 'inventory']);
const PRODUCT_DELETE_ROLES = new Set(['super_admin', 'admin']);
const PRODUCT_DELETE_LIMIT = 5000;
const activeOrderCountSql = `(SELECT COUNT(*)::int FROM vendors.order_items oi
    JOIN vendors.orders o ON o.id = oi.order_id
    WHERE oi.product_id = p.id
      AND o.status NOT IN ('cancelled_by_manager','rejected_by_vendor','rejected_by_approver','completed'))`;

const deletionCapability = (row, allowed) => {
    const reason = !allowed ? 'You do not have permission to delete this product.'
        : row.status === 'cancelled' ? 'Product is already deleted.'
        : Number(row.active_order_count) > 0 ? 'Product is part of an active order.'
        : row.active_order_count == null || !Number.isInteger(Number(row.active_order_count))
            ? 'Order availability is unavailable. Refresh the catalogue.'
        : !Object.hasOwn(STATUS_DISPLAY, row.status) ? 'Product status does not allow deletion.'
        : null;
    return { can_delete: reason === null, delete_blocked_reason: reason };
};

const fail = (status, message) => Object.assign(new Error(message), { status });

export const APPROVAL_BULK_LIMIT = 5000;

const splitFilterValues = (value) => (
    Array.isArray(value)
        ? value
        : String(value || '').split(',')
).map((item) => String(item).trim()).filter(Boolean);

const resolveStaffStatusScope = ({ status = '', actorRole = null } = {}) => {
    const role = String(actorRole || '').toLowerCase();
    const whitelist = STATUS_WHITELIST_BY_ROLE[role] || STATUS_WHITELIST_BY_ROLE.manager;
    const isApprover = APPROVAL_ROLES.has(role);
    const requested = splitFilterValues(status);

    if (!requested.length) return isApprover ? ['submitted'] : whitelist;

    const permitted = requested.filter((item) => whitelist.includes(item));
    return permitted.length ? permitted : (isApprover ? ['submitted'] : whitelist);
};

/**
 * Build the shared SQL predicate used by the staff catalog and the
 * approval-selection resolver. Callers normalize/validate the values for
 * their transport first; this helper keeps the actual database filtering
 * identical between the paginated list and a frozen bulk selection.
 */
/* A blank / malformed / negative bound means "no bound" rather than 0 —
   an empty range input must not silently filter the catalog down to
   weightless products. */
const rangeBound = (value) => {
    /* Only a number or a numeric string is a bound. Without the type gate
       Number([]) is 0 and Number(true) is 1, so a repeated or malformed query
       parameter would quietly become a real filter. */
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    if (typeof value === 'string' && value.trim() === '') return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
};

export const buildStaffProductFilter = ({
    q = '',
    productName = '',
    vendorIds = [],
    statuses = [],
    masterCategories = [],
    /* Net weight (grams) for gold-plain / PJWS, carat for diamond — the
       catalog shows whichever pair matches the selected category, but the
       filter accepts both and simply ANDs what it is given.
       A carat bound naturally excludes non-diamond rows: diamond_carat is
       NULL there, and NULL fails every comparison. */
    netWeightMin = null,
    netWeightMax = null,
    caratMin = null,
    caratMax = null,
    rangeMaxExclusive = false,
} = {}) => {
    const params = [];
    const where = [];
    const search = String(q || '');

    if (search) {
        params.push(`%${search}%`);
        const i = params.length;
        where.push(`(p.name ILIKE $${i} OR p.vendor_tag_id ILIKE $${i} OR v.vendor_name ILIKE $${i})`);
    }
    /* Norm rows use the same canonical product names as vendor uploads.
       Keep this separate from free-text search: a norm must never match a
       similarly named product, vendor, or tag. */
    if (typeof productName !== 'string') throw fail(400, 'product_name must be a string.');
    const exactName = productName.trim().toUpperCase();
    if (exactName) {
        params.push(exactName);
        where.push(`UPPER(TRIM(p.name)) = $${params.length}`);
    }
    if (vendorIds.length) {
        params.push(vendorIds);
        where.push(`p.vendor_id = ANY($${params.length})`);
    }

    params.push(statuses);
    where.push(`p.status = ANY($${params.length})`);

    if (masterCategories.length) {
        params.push(masterCategories);
        where.push(`p.master_category = ANY($${params.length})`);
    }

    /* Ordinary catalogue bounds remain inclusive. Norm slabs explicitly
       opt into [min, max); their top/point slab keeps the inclusive max. */
    const maxOperator = rangeMaxExclusive === true || rangeMaxExclusive === 'true' ? '<' : '<=';
    for (const [column, bound, operator] of [
        ['p.net_weight',    rangeBound(netWeightMin), '>='],
        ['p.net_weight',    rangeBound(netWeightMax), maxOperator],
        ['p.diamond_carat', rangeBound(caratMin),     '>='],
        ['p.diamond_carat', rangeBound(caratMax),     maxOperator],
    ]) {
        if (bound === null) continue;
        params.push(bound);
        where.push(`${column} ${operator} $${params.length}`);
    }

    return {
        params,
        whereSql: `WHERE ${where.join(' AND ')}`,
    };
};

const normalizeApprovalSelectionFilters = (filters = {}) => {
    if (filters == null) filters = {};
    if (typeof filters !== 'object' || Array.isArray(filters)) {
        throw fail(400, 'filters must be an object.');
    }

    const qValue = filters.q ?? '';
    if (typeof qValue !== 'string') throw fail(400, 'filters.q must be a string.');

    const normalizeIds = (value) => {
        if (value == null) return [];
        if (!Array.isArray(value)) throw fail(400, 'filters.vendorIds must be an array.');

        const ids = value.map((item) => Number(item));
        if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
            throw fail(400, 'filters.vendorIds must contain positive integer ids.');
        }
        return [...new Set(ids)];
    };

    const normalizeCategories = (value) => {
        if (value == null) return [];
        if (!Array.isArray(value)) {
            throw fail(400, 'filters.masterCategories must be an array.');
        }

        const categories = value.map((item) => (
            typeof item === 'string' ? item.trim() : ''
        ));
        if (categories.some((category) => !MASTER_CATEGORIES.has(category))) {
            throw fail(
                400,
                `filters.masterCategories must use: ${[...MASTER_CATEGORIES].join(', ')}.`,
            );
        }
        return [...new Set(categories)];
    };

    return {
        q: qValue.trim(),
        vendorIds: normalizeIds(filters.vendorIds),
        masterCategories: normalizeCategories(filters.masterCategories),
    };
};

/* Build a URL for a vendor product photo.

   Photos-to-DB migration (2026-05-26): new photos are stored as BYTEA
   on vendors.product_photos.file_data and served via /api/photos/:id.
   Legacy disk-only rows still serve via the same route — it falls back
   to the filesystem when file_data IS NULL.

   Always prefer the id-based URL when we have a photo row id. Fall back
   to the legacy `/api/uploads/<path>` only when we genuinely don't have
   an id (e.g. an order item snapshot that copied a file_path at order
   time but not the photo id — kept on the legacy URL on purpose; those
   are point-in-time snapshots, not live catalog photos). */
const photoUrlForRow = (photoRow) => {
    if (!photoRow) return null;
    if (photoRow.id) return `/api/photos/${photoRow.id}`;
    if (photoRow.file_path) return uploadUrlFor(photoRow.file_path);
    return null;
};

const BULK_PHOTO_MATCH_SEPARATORS = new Set(['.', '-', '_', ' ']);

const findBulkPhotoProductMatch = (baseName, productsByTag) => {
    const exact = productsByTag.get(baseName);
    if (exact) return exact;

    for (let i = baseName.length - 1; i > 0; i--) {
        if (!BULK_PHOTO_MATCH_SEPARATORS.has(baseName[i])) continue;
        const candidate = baseName.slice(0, i);
        const match = productsByTag.get(candidate);
        if (match) return match;
    }

    return null;
};

const validateProductInput = (data) => {
    const errors = [];
    if (!data.name || !String(data.name).trim())
        errors.push('Product name is required.');
    if (!data.vendor_tag_id || !String(data.vendor_tag_id).trim())
        errors.push('Design Code is required.');
    if (!data.master_category || !MASTER_CATEGORIES.has(data.master_category))
        errors.push('Main Category must be Gold Plain, Diamond Jewellery, PJWS Jewellery or Others.');
    const gw = Number(data.gross_weight);
    const nw = Number(data.net_weight);
    if (!Number.isFinite(gw) || gw <= 0) errors.push('Gross Weight must be a positive number.');
    if (!Number.isFinite(nw) || nw <= 0) errors.push('Net Weight must be a positive number.');
    if (Number.isFinite(gw) && Number.isFinite(nw) && nw > gw)
        errors.push('Net Weight cannot exceed Gross Weight.');
    if (data.master_category === 'diamond-jewellery') {
        const dc = Number(data.diamond_carat);
        if (!Number.isFinite(dc) || dc <= 0)
            errors.push('Diamond Carat is required for Diamond Jewellery products.');
        if (data.diamond_color && !DIAMOND_COLORS.has(String(data.diamond_color).toUpperCase()))
            errors.push('Diamond Color must be one of D–M.');
        if (data.diamond_clarity && !DIAMOND_CLARITY.has(String(data.diamond_clarity).toUpperCase()))
            errors.push('Diamond Clarity must be one of FL, IF, VVS1, VVS2, VS1, VS2, SI1, SI2, I1, I2, I3.');
        if (data.diamond_pcs !== undefined && data.diamond_pcs !== null && data.diamond_pcs !== '') {
            const dp = Number(data.diamond_pcs);
            if (!Number.isInteger(dp) || dp <= 0)
                errors.push('Diamond pieces must be a positive whole number.');
        }
        if (data.color_stones_carat !== undefined && data.color_stones_carat !== null && data.color_stones_carat !== '') {
            const csc = Number(data.color_stones_carat);
            if (!Number.isFinite(csc) || csc <= 0)
                errors.push('Color Stones Carat must be a positive number.');
        }
    }
    if (data.master_category === 'pjws') {
        if (data.stone_weight !== undefined && data.stone_weight !== null && data.stone_weight !== '') {
            const sw = Number(data.stone_weight);
            if (!Number.isFinite(sw) || sw <= 0)
                errors.push('Stone Weight must be a positive number.');
        }
    }
    if (data.stock_pcs !== undefined && data.stock_pcs !== null && data.stock_pcs !== '') {
        const sp = Number(data.stock_pcs);
        if (!Number.isInteger(sp) || sp <= 0)
            errors.push('Stock pieces must be a positive whole number.');
    }
    return errors;
};

/* ─── VENDOR-SCOPED VALIDATION (Phase B) ────────────────────────────── */

/** Fetch the vendor's allowed main_categories. Throws 404 if vendor
 *  not found, 400 if vendor has none assigned. */
const fetchVendorMainCategories = async (vendorId) => {
    if (!Number.isFinite(Number(vendorId)) || Number(vendorId) <= 0)
        throw fail(400, 'Invalid vendor id.');
    const { rows } = await pool.query(
        `SELECT main_categories FROM vendors.accounts WHERE id = $1 LIMIT 1`,
        [vendorId],
    );
    if (!rows.length) throw fail(404, 'Vendor not found.');
    const allowed = Array.isArray(rows[0].main_categories) ? rows[0].main_categories : [];
    if (allowed.length === 0)
        throw fail(400, 'This vendor has no main categories assigned. Ask admin to assign first.');
    return allowed;
};

/** Validate that the input.master_category is one of the vendor's
 *  allowed categories AND that input.name is in the master product
 *  list for that category. Returns the normalised (UPPER + trimmed)
 *  name so caller can save it that way. */
const validateProductForVendor = async (input, vendorId, allowedCategories = null) => {
    const allowed = allowedCategories || await fetchVendorMainCategories(vendorId);
    if (!allowed.includes(input.master_category)) {
        const allowedLabels = allowed.map((s) => CATEGORY_DISPLAY[s] || s).join(', ');
        throw fail(
            400,
            `Main category "${CATEGORY_DISPLAY[input.master_category] || input.master_category}" is not allowed for this vendor. Allowed: ${allowedLabels}.`,
        );
    }

    const normName = String(input.name || '').trim().toUpperCase();
    const nameOk = await isValidProductName(input.master_category, normName);
    if (!nameOk) {
        const sample = (await listProductNames(input.master_category)).slice(0, 5);
        const examples = sample.length ? sample.join(', ') : '(no products yet in master list)';
        throw fail(
            400,
            `Product name "${input.name}" is not in the master list for ${CATEGORY_DISPLAY[input.master_category]}. Examples of valid names: ${examples}, ...`,
        );
    }
    return normName;
};

/** Augment a product row with computed display fields + photo URLs. */
const decorate = (row, photos = []) => {
    if (!row) return null;
    const visiblePhotos = photos
        .map((p) => ({ ...p, url: photoUrlForRow(p) }))
        .filter((p) => p.url);
    return {
        ...row,
        status_display:   STATUS_DISPLAY[row.status] || row.status,
        category_display: CATEGORY_DISPLAY[row.master_category] || row.master_category,
        is_editable:      EDITABLE_STATUSES.has(row.status),
        photos: visiblePhotos.map((p) => ({
            id:        p.id,
            url:       p.url,
            file_path: p.file_path,
            mime_type: p.mime_type,
            file_size: p.file_size,
            sort_order: p.sort_order,
        })),
    };
};

/* ─── HISTORY HELPER ────────────────────────────────────────────────── */

/**
 * Insert one row into vendors.product_status_history. MUST be called
 * with the same client used for the main UPDATE so the audit row
 * commits/rollbacks atomically.
 *
 * actor = req.user shape: { sub, account_type, role, full_name }
 * metadata = optional object; will be JSON.stringified
 */
const insertProductHistory = async (client, {
    productId, eventType, fromStatus, toStatus, actor, reason, metadata,
}) => {
    await client.query(
        `INSERT INTO vendors.product_status_history
             (product_id, event_type, from_status, to_status,
              actor_type, actor_id, actor_name, actor_role,
              reason, metadata_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
            productId,
            eventType,
            fromStatus || null,
            toStatus   || null,
            actor?.account_type || 'system',
            actor?.sub          || null,
            actor?.full_name    || null,
            actor?.role         || null,
            reason || null,
            metadata ? JSON.stringify(metadata) : null,
        ],
    );
};

/* ─── LISTS ─────────────────────────────────────────────────────────── */

/** Vendor-side list. By default exclude `ordered` + `cancelled` from the
 *  vendor's "My Products" page — those are noise (visible elsewhere).
 *  Returns counts by status so Phase 4 can render tabs without a second
 *  round-trip. */
export const listVendorProducts = async ({
    vendorId, q = '', status = '', master_category = '',
    limit = PAGINATION_PAGE_SIZE, offset = 0,
}) => {
    const params = [vendorId];
    const where  = ['p.vendor_id = $1'];

    if (q) {
        params.push(`%${q}%`);
        const i = params.length;
        where.push(`(p.name ILIKE $${i} OR p.vendor_tag_id ILIKE $${i})`);
    }
    const statuses = String(status || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (statuses.length) {
        params.push(statuses);
        where.push(`p.status = ANY($${params.length})`);
    } else {
        /* Vendors see the whole approval pipeline by default: drafts,
           submissions awaiting review, approved (live), and rejected
           ones they need to act on. Ordered + cancelled stay hidden. */
        where.push(`p.status IN ('draft','submitted','approved','rejected')`);
    }
    const cats = String(master_category || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (cats.length) {
        params.push(cats);
        where.push(`p.master_category = ANY($${params.length})`);
    }
    const w = `WHERE ${where.join(' AND ')}`;

    const dataSql = `
        SELECT p.id, p.vendor_id, p.vendor_tag_id, p.name, p.master_category,
               p.gross_weight, p.net_weight, p.diamond_carat, p.stock_pcs,
               p.diamond_color, p.diamond_clarity, p.diamond_pcs, p.stone_weight, p.color_stones_carat,
               p.status, p.status_reason, p.review_reason, p.submitted_at, p.reviewed_at,
               p.created_at, p.updated_at,
               (SELECT id        FROM vendors.product_photos
                 WHERE product_id = p.id ORDER BY sort_order, id LIMIT 1) AS primary_photo_id,
               (SELECT file_path FROM vendors.product_photos
                 WHERE product_id = p.id ORDER BY sort_order, id LIMIT 1) AS primary_photo,
                ${activeOrderCountSql} AS active_order_count
          FROM vendors.products p
          ${w}
         ORDER BY p.created_at DESC, p.id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    const countSql = `SELECT COUNT(*)::int AS total FROM vendors.products p ${w}`;

    /* Counts by status — across ALL of the vendor's products (independent
       of the current filter). Used to render tab badges. */
    const countsSql = `
        SELECT status, COUNT(*)::int AS n
          FROM vendors.products
         WHERE vendor_id = $1
         GROUP BY status`;

    const [c, r, cb] = await Promise.all([
        pool.query(countSql, params),
        pool.query(dataSql,  [...params, limit, offset]),
        pool.query(countsSql, [vendorId]),
    ]);

    const rows = r.rows.map((row) => ({
        ...row,
        ...deletionCapability(row, true),
        status_display:   STATUS_DISPLAY[row.status] || row.status,
        category_display: CATEGORY_DISPLAY[row.master_category] || row.master_category,
        is_editable:      EDITABLE_STATUSES.has(row.status),
        primary_photo_url: photoUrlForRow({ id: row.primary_photo_id, file_path: row.primary_photo }),
    }));

    const counts = { draft: 0, submitted: 0, approved: 0, rejected: 0, ordered: 0, cancelled: 0, under_review: 0 };
    for (const cr of cb.rows) counts[cr.status] = cr.n;

    return { rows, total: c.rows[0].total, counts };
};

/** Staff-side list with role-aware defaults.
 *
 *  Behaviour by role:
 *  - super_admin / admin / inventory : if no `status` passed, default
 *      to the approval queue (`['submitted']`) so the user lands on
 *      pending items. Otherwise honor the requested status (whitelisted).
 *  - manager / branch_manager : FORCED to ['approved','ordered'] —
 *      they cannot see drafts / rejected / cancelled. Any requested
 *      status is intersected with the whitelist.
 *
 *  `actorRole` MUST be passed (req.user.role). If not recognised,
 *  treated as a manager (most restrictive).
 */
const STAFF_PRODUCT_SORT_SQL = new Map([
    ['oldest', 'COALESCE(p.submitted_at, p.created_at) ASC, p.id ASC'],
    ['newest', 'COALESCE(p.submitted_at, p.created_at) DESC, p.id DESC'],
    ['vendor', "LOWER(COALESCE(v.vendor_name, '')) ASC, p.id ASC"],
    ['pieces', 'COALESCE(p.stock_pcs, 0) DESC, p.id DESC'],
]);

export const listAllVendorProducts = async ({
    q = '', vendor_id = '', status = '', master_category = '', sort = '',
    product_name = '', range_max_exclusive = false,
    net_weight_min = '', net_weight_max = '', carat_min = '', carat_max = '',
    limit = PAGINATION_PAGE_SIZE, offset = 0, actorRole = null,
}) => {
    const statuses = resolveStaffStatusScope({ status, actorRole });
    // Sort the complete filtered set before paging; never interpolate user SQL.
    // Other catalogue callers keep their existing newest-created default.
    const orderBy = STAFF_PRODUCT_SORT_SQL.get(sort) || 'p.created_at DESC, p.id DESC';
    const vendorIds = splitFilterValues(vendor_id).map(Number).filter(Boolean);
    const masterCategories = splitFilterValues(master_category);
    const { params, whereSql: w } = buildStaffProductFilter({
        q,
        productName: product_name,
        rangeMaxExclusive: range_max_exclusive,
        vendorIds,
        statuses,
        masterCategories,
        netWeightMin: net_weight_min,
        netWeightMax: net_weight_max,
        caratMin: carat_min,
        caratMax: carat_max,
    });

    const dataSql = `
        SELECT p.id, p.vendor_id, p.vendor_tag_id, p.name, p.master_category,
               p.gross_weight, p.net_weight, p.diamond_carat, p.stock_pcs,
               p.diamond_color, p.diamond_clarity, p.diamond_pcs, p.stone_weight, p.color_stones_carat,
               p.status, p.status_reason, p.review_reason, p.submitted_at, p.reviewed_at,
               p.created_at, p.updated_at,
               v.vendor_name, v.contact_person,
               (SELECT id        FROM vendors.product_photos
                 WHERE product_id = p.id ORDER BY sort_order, id LIMIT 1) AS primary_photo_id,
               (SELECT file_path FROM vendors.product_photos
                  WHERE product_id = p.id ORDER BY sort_order, id LIMIT 1) AS primary_photo,
                ${activeOrderCountSql} AS active_order_count
          FROM vendors.products p
          JOIN vendors.accounts v ON v.id = p.vendor_id
          ${w}
         ORDER BY ${orderBy}
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    const countSql = `SELECT COUNT(*)::int AS total
                        FROM vendors.products p JOIN vendors.accounts v ON v.id = p.vendor_id
                        ${w}`;

    const [c, r] = await Promise.all([
        pool.query(countSql, params),
        pool.query(dataSql,  [...params, limit, offset]),
    ]);

    const rows = r.rows.map((row) => ({
        ...row,
        ...deletionCapability(row, PRODUCT_DELETE_ROLES.has(actorRole)),
        status_display:   STATUS_DISPLAY[row.status] || row.status,
        category_display: CATEGORY_DISPLAY[row.master_category] || row.master_category,
        is_editable:      EDITABLE_STATUSES.has(row.status),
        primary_photo_url: photoUrlForRow({ id: row.primary_photo_id, file_path: row.primary_photo }),
    }));
    return { rows, total: c.rows[0].total, applied_statuses: statuses };
};

/**
 * Resolve an exact, frozen set of products for "select all matching".
 * Status is deliberately hard-coded to submitted; a client-supplied
 * status can never broaden this approval-only scope.
 */
export const resolveApprovalSelection = async (filters = {}) => {
    const normalized = normalizeApprovalSelectionFilters(filters);
    const { params, whereSql } = buildStaffProductFilter({
        ...normalized,
        statuses: ['submitted'],
    });
    const selectionLimit = APPROVAL_BULK_LIMIT + 1;
    const result = await pool.query(
        `SELECT p.id
           FROM vendors.products p
           JOIN vendors.accounts v ON v.id = p.vendor_id
           ${whereSql}
          ORDER BY p.created_at DESC, p.id DESC
          LIMIT $${params.length + 1}`,
        [...params, selectionLimit],
    );

    if (result.rows.length > APPROVAL_BULK_LIMIT) {
        throw fail(
            422,
            `Selection exceeds the ${APPROVAL_BULK_LIMIT}-product limit. Narrow the filters and try again.`,
        );
    }

    const productIds = result.rows.map((row) => Number(row.id));
    return {
        productIds,
        count: productIds.length,
        resolvedAt: new Date().toISOString(),
    };
};

/** Fetch single product + all photos. `vendorId` enforces vendor-scope when set. */
export const getVendorProduct = async (id, { vendorId, actorRole } = {}) => {
    const params = [id];
    let where = 'p.id = $1';
    if (vendorId) {
        params.push(vendorId);
        where += ' AND p.vendor_id = $2';
    }
    const r = await pool.query(`
        SELECT p.*, v.vendor_name, v.contact_person, v.email AS vendor_email, v.mobile AS vendor_mobile,
               ${activeOrderCountSql} AS active_order_count
          FROM vendors.products p
          JOIN vendors.accounts v ON v.id = p.vendor_id
         WHERE ${where}
         LIMIT 1`, params);
    if (!r.rowCount) return null;

    const photos = await pool.query(
        `SELECT id, file_path, mime_type, file_size, sort_order
           FROM vendors.product_photos
          WHERE product_id = $1
          ORDER BY sort_order, id`,
        [id],
    );
    return {
        ...decorate(r.rows[0], photos.rows),
        ...deletionCapability(r.rows[0], Boolean(vendorId) || PRODUCT_DELETE_ROLES.has(actorRole)),
    };
};

/* ─── CREATE / UPDATE ───────────────────────────────────────────────── */

export const createVendorProduct = async (data, { vendorId, actor } = {}) => {
    const errs = validateProductInput(data);
    if (errs.length) throw Object.assign(fail(422, errs.join(' ')), { errors: errs });

    /* Phase B: vendor-scope + master-name validation. Throws 400 if
       the master_category is outside the vendor's allowed list or the
       name is not in the catalog for that category. */
    const normName = await validateProductForVendor(data, vendorId);

    const isDiamond = data.master_category === 'diamond-jewellery';
    const isPjws    = data.master_category === 'pjws';
    const dPcs = isDiamond && data.diamond_pcs !== '' && data.diamond_pcs != null
        ? Number(data.diamond_pcs) : null;
    const sWeight = isPjws && data.stone_weight !== '' && data.stone_weight != null
        ? Number(data.stone_weight) : null;
    const csCarat = isDiamond && data.color_stones_carat !== '' && data.color_stones_carat != null
        ? Number(data.color_stones_carat) : null;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query(
            `INSERT INTO vendors.products
                 (vendor_id, vendor_tag_id, name, master_category,
                  gross_weight, net_weight, diamond_carat, stock_pcs,
                  diamond_color, diamond_clarity, diamond_pcs, stone_weight, color_stones_carat,
                  status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'draft')
             RETURNING *`,
            [
                vendorId,
                String(data.vendor_tag_id).trim(),
                normName,
                data.master_category,
                Number(data.gross_weight),
                Number(data.net_weight),
                isDiamond ? Number(data.diamond_carat) : null,
                Math.max(1, Number(data.stock_pcs) || 1),
                isDiamond && data.diamond_color   ? String(data.diamond_color).toUpperCase()   : null,
                isDiamond && data.diamond_clarity ? String(data.diamond_clarity).toUpperCase() : null,
                dPcs,
                sWeight,
                csCarat,
            ],
        );
        const product = rows[0];
        await insertProductHistory(client, {
            productId: product.id,
            eventType: 'created',
            fromStatus: null,
            toStatus:   'draft',
            actor:      actor || { account_type: 'vendor', sub: vendorId, role: 'vendor' },
        });
        await client.query('COMMIT');
        return decorate(product, []);
    } catch (err) {
        await client.query('ROLLBACK');
        if (err?.code === '23505') {
            throw fail(409, 'This Design Code is already in use for your account.');
        }
        throw err;
    } finally {
        client.release();
    }
};

export const updateVendorProduct = async (id, data, { vendorId, actor } = {}) => {
    const existing = await getVendorProduct(id, { vendorId });
    if (!existing) throw fail(404, 'Product not found.');
    if (!EDITABLE_STATUSES.has(existing.status))
        throw fail(409, `Cannot edit a product in "${STATUS_DISPLAY[existing.status]}" status.`);

    const merged = { ...existing, ...data };
    const errs = validateProductInput(merged);
    if (errs.length) throw Object.assign(fail(422, errs.join(' ')), { errors: errs });

    /* Phase B: enforce vendor-scope + master-name on edits too. */
    const normName = await validateProductForVendor(merged, vendorId);

    const cat = data.master_category ?? existing.master_category;
    const isDiamond = cat === 'diamond-jewellery';
    const isPjws    = cat === 'pjws';
    const dColor   = isDiamond ? (data.diamond_color   ?? existing.diamond_color)   : null;
    const dClarity = isDiamond ? (data.diamond_clarity ?? existing.diamond_clarity) : null;
    const dPcsRaw  = isDiamond ? (data.diamond_pcs     ?? existing.diamond_pcs)     : null;
    const sWtRaw   = isPjws    ? (data.stone_weight    ?? existing.stone_weight)    : null;
    const csRaw    = isDiamond ? (data.color_stones_carat ?? existing.color_stones_carat) : null;
    const dPcs = dPcsRaw === '' || dPcsRaw == null ? null : Number(dPcsRaw);
    const sWt  = sWtRaw  === '' || sWtRaw  == null ? null : Number(sWtRaw);
    const csCt = csRaw   === '' || csRaw   == null ? null : Number(csRaw);

    /* Lightweight diff — capture which fields actually changed so the
       audit log shows what the edit touched (no full payload bloat). */
    const trackedFields = [
        'vendor_tag_id','name','master_category','gross_weight','net_weight',
        'diamond_carat','stock_pcs','diamond_color','diamond_clarity',
        'diamond_pcs','stone_weight','color_stones_carat',
    ];
    const changed = trackedFields.filter((f) =>
        data[f] !== undefined && String(data[f] ?? '') !== String(existing[f] ?? ''));

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query(
            `UPDATE vendors.products SET
                 vendor_tag_id      = $1,
                 name               = $2,
                 master_category    = $3,
                 gross_weight       = $4,
                 net_weight         = $5,
                 diamond_carat      = $6,
                 stock_pcs          = $7,
                 diamond_color      = $8,
                 diamond_clarity    = $9,
                 diamond_pcs        = $10,
                 stone_weight       = $11,
                 color_stones_carat = $12,
                 updated_at         = NOW()
              WHERE id = $13
          RETURNING *`,
            [
                String(data.vendor_tag_id ?? existing.vendor_tag_id).trim(),
                normName,
                cat,
                Number(data.gross_weight ?? existing.gross_weight),
                Number(data.net_weight ?? existing.net_weight),
                isDiamond ? Number(data.diamond_carat ?? existing.diamond_carat) : null,
                Math.max(1, Number(data.stock_pcs ?? existing.stock_pcs ?? 1)),
                dColor   ? String(dColor).toUpperCase()   : null,
                dClarity ? String(dClarity).toUpperCase() : null,
                dPcs,
                sWt,
                csCt,
                id,
            ],
        );
        await insertProductHistory(client, {
            productId: id,
            eventType: 'edited',
            fromStatus: existing.status,
            toStatus:   existing.status,
            actor:      actor || { account_type: 'vendor', sub: vendorId, role: 'vendor' },
            metadata:   { changed_fields: changed },
        });
        await client.query('COMMIT');
        return decorate(rows[0], existing.photos);
    } catch (err) {
        await client.query('ROLLBACK');
        if (err?.code === '23505')
            throw fail(409, 'This Design Code is already in use for your account.');
        throw err;
    } finally {
        client.release();
    }
};

/**
 * Update ONLY stock pieces. Allowed on any non-cancelled product —
 * stock is an inventory count, not a spec, so vendor can adjust it
 * even while the product is Available in the catalog.
 */
export const updateStockPcs = async (id, stockPcs, { vendorId }) => {
    const sp = Number(stockPcs);
    if (!Number.isInteger(sp) || sp <= 0)
        throw fail(422, 'Stock pieces must be a positive whole number.');
    const existing = await getVendorProduct(id, { vendorId });
    if (!existing) throw fail(404, 'Product not found.');
    if (existing.status === 'cancelled')
        throw fail(409, 'Cannot update stock on a cancelled product.');

    const { rows } = await pool.query(
        `UPDATE vendors.products SET stock_pcs = $1, updated_at = NOW()
          WHERE id = $2 RETURNING *`,
        [sp, id],
    );
    return decorate(rows[0], existing.photos);
};

/* ─── SUBMIT (vendor) ───────────────────────────────────────────────── */

/**
 * Vendor submits a draft or rejected product for staff review.
 * Old behaviour ("publish straight to Available") is now governed by
 * the approval workflow — staff must approve before it appears in the
 * catalog.
 *
 * Validates: ≥1 photo, vendor owns it, status IN ('draft','rejected').
 * Atomic UPDATE + history INSERT, then broadcasts to approval channel.
 *
 * Returns the updated product row.
 */
export const publishVendorProduct = async (id, { vendorId, actor } = {}) => {
    const existing = await getVendorProduct(id, { vendorId });
    if (!existing) throw fail(404, 'Product not found.');
    if (!['draft', 'rejected'].includes(existing.status))
        throw fail(409, `Cannot submit a product in "${STATUS_DISPLAY[existing.status]}" status.`);
    if (!existing.photos?.length)
        throw fail(422, 'Add at least one product photo before submitting.');

    const fromStatus = existing.status;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query(
            `UPDATE vendors.products SET
                 status        = 'submitted',
                 status_reason = NULL,
                 review_reason = NULL,
                 submitted_at  = NOW(),
                 updated_at    = NOW()
              WHERE id = $1
                AND vendor_id = $2
                AND status IN ('draft','rejected')
          RETURNING *`,
            [id, vendorId],
        );
        if (!rows.length) {
            await client.query('ROLLBACK');
            throw fail(409, 'Product status changed — please refresh.');
        }
        await insertProductHistory(client, {
            productId: id,
            eventType: 'submitted',
            fromStatus,
            toStatus:  'submitted',
            actor:     actor || { account_type: 'vendor', sub: vendorId, role: 'vendor' },
        });
        await client.query('COMMIT');

        broadcastEvent(['staff:approval', `vendor:${rows[0].vendor_id}`], {
            type:    'product.submitted',
            payload: {
                product_id:  rows[0].id,
                vendor_id:   rows[0].vendor_id,
                vendor_name: existing.vendor_name,
                name:        rows[0].name,
                vendor_tag_id: rows[0].vendor_tag_id,
            },
        });
        return decorate(rows[0], existing.photos);
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }
};

/** Back-compat alias — kept so older callers (legacy /submit route) keep working. */
export const submitVendorProduct = publishVendorProduct;

/* ─── BULK SUBMIT (vendor) ──────────────────────────────────────────── */

/**
 * Vendor submits multiple products in one call. Atomic per-product:
 * each valid id is UPDATEd + history-inserted inside the same
 * transaction; invalid ids accumulate skip reasons.
 *
 * Skip reasons: 'not_found' | 'wrong_vendor' | 'invalid_status' | 'no_photo'
 * Returns: { submitted: [ids], skipped: [{id, reason}], submittedRows: [...] }
 */
export const bulkSubmitVendorProducts = async (productIds, { vendorId, actor } = {}) => {
    const ids = [...new Set((productIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0))];
    if (!ids.length) throw fail(422, 'At least one product id is required.');

    /* Pre-fetch eligible rows + photo counts. We resolve everything in
       app-code so we can return a clean per-id breakdown of why each
       id was skipped (vs. an opaque single-row failure). */
    const { rows: fetched } = await pool.query(
        `SELECT p.id, p.vendor_id, p.status, p.name, p.vendor_tag_id,
                (SELECT COUNT(*)::int FROM vendors.product_photos
                  WHERE product_id = p.id) AS photo_count,
                v.vendor_name
           FROM vendors.products p
           JOIN vendors.accounts v ON v.id = p.vendor_id
          WHERE p.id = ANY($1::int[])`,
        [ids],
    );
    const byId = new Map(fetched.map((r) => [r.id, r]));

    const submitted = [];
    const skipped   = [];
    const submittedRows = [];
    const vendorName = fetched[0]?.vendor_name || null;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        for (const id of ids) {
            const row = byId.get(id);
            if (!row)                       { skipped.push({ id, reason: 'not_found' });      continue; }
            if (row.vendor_id !== vendorId) { skipped.push({ id, reason: 'wrong_vendor' });   continue; }
            if (!['draft','rejected'].includes(row.status))
                                            { skipped.push({ id, reason: 'invalid_status' }); continue; }
            if (!row.photo_count)           { skipped.push({ id, reason: 'no_photo' });       continue; }

            const upd = await client.query(
                `UPDATE vendors.products SET
                     status='submitted', status_reason=NULL, review_reason=NULL,
                     submitted_at=NOW(), updated_at=NOW()
                  WHERE id=$1 AND vendor_id=$2 AND status IN ('draft','rejected')
              RETURNING *`,
                [id, vendorId],
            );
            if (!upd.rowCount) { skipped.push({ id, reason: 'invalid_status' }); continue; }

            await insertProductHistory(client, {
                productId: id,
                eventType: 'submitted',
                fromStatus: row.status,
                toStatus:   'submitted',
                actor:      actor || { account_type: 'vendor', sub: vendorId, role: 'vendor' },
                metadata:   { bulk: true },
            });
            submitted.push(id);
            submittedRows.push(upd.rows[0]);
        }
        await client.query('COMMIT');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }

    if (submitted.length) {
        broadcastEvent(['staff:approval', `vendor:${vendorId}`], {
            type:    'product.bulk.submitted',
            payload: {
                vendor_id:   vendorId,
                vendor_name: vendorName,
                count:       submitted.length,
                product_ids: submitted,
            },
        });
    }
    return { submitted, skipped, submittedRows };
};

/* ─── APPROVE (staff) ───────────────────────────────────────────────── */

/**
 * Staff approves a submitted product → status='approved'. Trusts the
 * caller (route enforces APPROVAL_ROLES). Validates current status.
 */
export const approveVendorProduct = async (productId, { actor }) => {
    const id = Number(productId);
    if (!Number.isFinite(id) || id <= 0) throw fail(400, 'Invalid product id.');

    const existing = await getVendorProduct(id);
    if (!existing) throw fail(404, 'Product not found.');
    if (existing.status !== 'submitted')
        throw fail(409, `Cannot approve a product in "${STATUS_DISPLAY[existing.status]}" status.`);

    const reviewerType = actor?.account_type === 'admin' ? 'admin' : 'employee';

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query(
            `UPDATE vendors.products SET
                 status='approved',
                 review_reason=NULL,
                 status_reason=NULL,
                 reviewed_at=NOW(),
                 reviewed_by_type=$2,
                 reviewed_by_id=$3,
                 updated_at=NOW()
              WHERE id=$1 AND status='submitted'
          RETURNING *`,
            [id, reviewerType, actor?.sub || null],
        );
        if (!rows.length) {
            await client.query('ROLLBACK');
            throw fail(409, 'Product status changed — please refresh.');
        }
        await insertProductHistory(client, {
            productId: id,
            eventType: 'approved',
            fromStatus: 'submitted',
            toStatus:   'approved',
            actor,
        });
        await client.query('COMMIT');

        broadcastEvent(['staff:catalog', `vendor:${rows[0].vendor_id}`], {
            type:    'product.approved',
            payload: {
                product_id:  rows[0].id,
                vendor_id:   rows[0].vendor_id,
                name:        rows[0].name,
                vendor_tag_id: rows[0].vendor_tag_id,
            },
        });
        return decorate(rows[0], existing.photos);
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }
};

/**
 * Bulk approve with a bounded number of database queries, regardless of
 * selection size. The status predicate lives in the set-based UPDATE so
 * concurrent reviewers cannot approve the same product twice.
 */
export const bulkApproveVendorProducts = async (
    productIds,
    { actor, operationId = null } = {},
) => {
    if (Array.isArray(productIds) && productIds.length > APPROVAL_BULK_LIMIT) {
        throw fail(422, `Cannot approve more than ${APPROVAL_BULK_LIMIT} products at once.`);
    }

    const ids = [...new Set(
        (productIds || [])
            .map(Number)
            .filter((id) => Number.isSafeInteger(id) && id > 0),
    )];
    if (!ids.length) throw fail(422, 'At least one product id is required.');

    let normalizedOperationId = null;
    if (operationId != null && operationId !== '') {
        if (typeof operationId !== 'string' || operationId.trim().length > 128) {
            throw fail(400, 'operationId must be a string of at most 128 characters.');
        }
        normalizedOperationId = operationId.trim() || null;
    }

    const reviewerType = actor?.account_type === 'admin' ? 'admin' : 'employee';
    const approved = [];
    const skipped  = [];
    const metadata = {
        bulk: true,
        ...(normalizedOperationId ? { operationId: normalizedOperationId } : {}),
    };
    const byVendor = new Map(); // vendor_id → [product_id]

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const { rows: outcomes } = await client.query(
            `WITH requested AS (
                 SELECT id, ord
                   FROM unnest($1::int[]) WITH ORDINALITY AS input(id, ord)
             ),
             updated AS (
                 UPDATE vendors.products p SET
                        status='approved',
                        review_reason=NULL,
                        status_reason=NULL,
                        reviewed_at=NOW(),
                        reviewed_by_type=$2,
                        reviewed_by_id=$3,
                        updated_at=NOW()
                   FROM requested r
                  WHERE p.id = r.id
                    AND p.status = 'submitted'
              RETURNING p.id, p.vendor_id
             )
             SELECT r.id,
                    u.vendor_id,
                    CASE
                        WHEN u.id IS NOT NULL THEN 'approved'
                        WHEN existing.id IS NULL THEN 'not_found'
                        ELSE 'invalid_status'
                    END AS outcome
               FROM requested r
               LEFT JOIN updated u ON u.id = r.id
               LEFT JOIN vendors.products existing ON existing.id = r.id
              ORDER BY r.ord`,
            [ids, reviewerType, actor?.sub || null],
        );

        for (const row of outcomes) {
            const id = Number(row.id);
            if (row.outcome !== 'approved') {
                skipped.push({ id, reason: row.outcome });
                continue;
            }

            approved.push(id);
            const vendorId = Number(row.vendor_id);
            const list = byVendor.get(vendorId) || [];
            list.push(id);
            byVendor.set(vendorId, list);
        }

        if (approved.length) {
            await client.query(
                `INSERT INTO vendors.product_status_history
                     (product_id, event_type, from_status, to_status,
                      actor_type, actor_id, actor_name, actor_role,
                      reason, metadata_json)
                 SELECT input.id, 'approved', 'submitted', 'approved',
                        $2, $3, $4, $5, NULL, $6::jsonb
                   FROM unnest($1::int[]) AS input(id)`,
                [
                    approved,
                    actor?.account_type || 'system',
                    actor?.sub          || null,
                    actor?.full_name    || null,
                    actor?.role         || null,
                    JSON.stringify(metadata),
                ],
            );
        }

        await client.query('COMMIT');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }

    if (approved.length) {
        const vendorChannels = [...byVendor.keys()].map((vid) => `vendor:${vid}`);
        broadcastEvent(['staff:catalog', ...vendorChannels], {
            type:    'product.bulk.approved',
            payload: {
                count:       approved.length,
                product_ids: approved,
                by_vendor:   Object.fromEntries(byVendor),
            },
        });
    }
    return {
        ...(normalizedOperationId ? { operationId: normalizedOperationId } : {}),
        requested: ids.length,
        approved,
        skipped,
    };
};

/* ─── REJECT (staff) ────────────────────────────────────────────────── */

const validateReason = (reason, label = 'Reason') => {
    const s = String(reason || '').trim();
    if (s.length < 3)    throw fail(400, `${label} is required (minimum 3 characters).`);
    if (s.length > 1000) throw fail(400, `${label} cannot exceed 1000 characters.`);
    return s;
};

/**
 * Staff rejects a submitted product with a required reason. The reason
 * lands BOTH on the product row (review_reason) and in the history row.
 */
export const rejectVendorProduct = async (productId, { reason, actor }) => {
    const id = Number(productId);
    if (!Number.isFinite(id) || id <= 0) throw fail(400, 'Invalid product id.');
    const cleanReason = validateReason(reason, 'Rejection reason');

    const existing = await getVendorProduct(id);
    if (!existing) throw fail(404, 'Product not found.');
    if (existing.status !== 'submitted')
        throw fail(409, `Cannot reject a product in "${STATUS_DISPLAY[existing.status]}" status.`);

    const reviewerType = actor?.account_type === 'admin' ? 'admin' : 'employee';
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query(
            `UPDATE vendors.products SET
                 status='rejected',
                 review_reason=$2,
                 status_reason=$2,
                 reviewed_at=NOW(),
                 reviewed_by_type=$3,
                 reviewed_by_id=$4,
                 updated_at=NOW()
              WHERE id=$1 AND status='submitted'
          RETURNING *`,
            [id, cleanReason, reviewerType, actor?.sub || null],
        );
        if (!rows.length) {
            await client.query('ROLLBACK');
            throw fail(409, 'Product status changed — please refresh.');
        }
        await insertProductHistory(client, {
            productId: id,
            eventType: 'rejected',
            fromStatus: 'submitted',
            toStatus:   'rejected',
            actor,
            reason:     cleanReason,
        });
        await client.query('COMMIT');

        broadcastEvent([`vendor:${rows[0].vendor_id}`, 'staff:approval'], {
            type:    'product.rejected',
            payload: {
                product_id:  rows[0].id,
                vendor_id:   rows[0].vendor_id,
                name:        rows[0].name,
                vendor_tag_id: rows[0].vendor_tag_id,
                reason:      cleanReason,
            },
        });
        return decorate(rows[0], existing.photos);
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }
};

/** Bulk reject — shared reason for the entire batch. */
export const bulkRejectVendorProducts = async (productIds, { reason, actor }) => {
    const ids = [...new Set((productIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0))];
    if (!ids.length) throw fail(422, 'At least one product id is required.');
    const cleanReason = validateReason(reason, 'Rejection reason');

    const reviewerType = actor?.account_type === 'admin' ? 'admin' : 'employee';
    const { rows: fetched } = await pool.query(
        `SELECT id, vendor_id, status FROM vendors.products WHERE id = ANY($1::int[])`,
        [ids],
    );
    const byId = new Map(fetched.map((r) => [r.id, r]));

    const rejected = [];
    const skipped  = [];
    const byVendor = new Map();

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        for (const id of ids) {
            const row = byId.get(id);
            if (!row)                       { skipped.push({ id, reason: 'not_found' });      continue; }
            if (row.status !== 'submitted') { skipped.push({ id, reason: 'invalid_status' }); continue; }
            const upd = await client.query(
                `UPDATE vendors.products SET
                     status='rejected', review_reason=$2, status_reason=$2,
                     reviewed_at=NOW(), reviewed_by_type=$3, reviewed_by_id=$4, updated_at=NOW()
                  WHERE id=$1 AND status='submitted'
              RETURNING id, vendor_id`,
                [id, cleanReason, reviewerType, actor?.sub || null],
            );
            if (!upd.rowCount) { skipped.push({ id, reason: 'invalid_status' }); continue; }
            await insertProductHistory(client, {
                productId: id,
                eventType: 'rejected',
                fromStatus: 'submitted',
                toStatus:   'rejected',
                actor,
                reason:    cleanReason,
                metadata:  { bulk: true },
            });
            rejected.push(id);
            const list = byVendor.get(row.vendor_id) || [];
            list.push(id);
            byVendor.set(row.vendor_id, list);
        }
        await client.query('COMMIT');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }

    if (rejected.length) {
        const vendorChannels = [...byVendor.keys()].map((vid) => `vendor:${vid}`);
        broadcastEvent(['staff:approval', ...vendorChannels], {
            type:    'product.bulk.rejected',
            payload: {
                count:       rejected.length,
                product_ids: rejected,
                reason:      cleanReason,
                by_vendor:   Object.fromEntries(byVendor),
            },
        });
    }
    return { rejected, skipped };
};

/* ─── CATALOGUE CORRECTIONS ─────────────────────────────────────────── */

/** Strict IDs prevent a malformed selection from silently deleting a subset. */
const deletionIds = (input) => {
    if (!Array.isArray(input) || !input.length || input.length > PRODUCT_DELETE_LIMIT
        || input.some((id) => typeof id !== 'number' || !Number.isInteger(id) || id <= 0 || id > 2147483647)
        || new Set(input).size !== input.length) {
        throw fail(400, `Choose between 1 and ${PRODUCT_DELETE_LIMIT} unique positive integer product IDs.`);
    }
    return [...input].sort((a, b) => a - b);
};

const assertVendorCorrectionActor = (vendorId, actor) => {
    if (!Number.isInteger(Number(vendorId)) || Number(vendorId) <= 0
        || actor?.account_type !== 'vendor' || actor?.role !== 'vendor'
        || Number(actor.sub) !== Number(vendorId)) {
        throw fail(403, 'You can only change your own catalogue products.');
    }
};

/** Caller holds these product row locks before checking order dependencies.
 * createCartForVendor takes the same locks before validating/inserting its
 * lines, so an order cannot be created from a stale approved-product read. */
const assertNotInActiveOrder = async (client, productIds) => {
    const { rows } = await client.query(
        `SELECT o.id, o.order_no, o.status
           FROM vendors.order_items oi
           JOIN vendors.orders o ON o.id = oi.order_id
          WHERE oi.product_id = ANY($1::int[])
            AND o.status NOT IN ('cancelled_by_manager','rejected_by_vendor',
                                 'rejected_by_approver','completed')
          LIMIT 1`,
        [productIds],
    );
    if (rows.length) throw fail(409, `Product is part of active order ${rows[0].order_no}. Refresh the catalogue and try again.`);
};

/** Vendor withdrawal preserves the legitimate approval pipeline, but cannot
 * restore deleted products or withdraw products linked to a live order. */
export const unpublishVendorProduct = async (id, { vendorId, actor } = {}) => {
    deletionIds([id]);
    assertVendorCorrectionActor(vendorId, actor);
    const client = await pool.connect();
    let row, changed = false, photos = [];
    try {
        await client.query('BEGIN');
        const locked = await client.query(
            'SELECT * FROM vendors.products WHERE id = $1 AND vendor_id = $2 FOR UPDATE',
            [id, vendorId],
        );
        row = locked.rows[0];
        if (!row) throw fail(404, 'Product not found.');
        if (!['draft', 'submitted', 'under_review', 'approved', 'rejected'].includes(row.status))
            throw fail(409, 'This product cannot be unpublished. Deleted products cannot be restored.');
        await assertNotInActiveOrder(client, [id]);
        photos = (await client.query(
            'SELECT id, file_path, mime_type, file_size, sort_order FROM vendors.product_photos WHERE product_id = $1 ORDER BY sort_order, id',
            [id],
        )).rows;
        if (row.status !== 'draft') {
            const fromStatus = row.status;
            const updated = await client.query(
                `UPDATE vendors.products SET status='draft', status_reason=NULL,
                     review_reason=NULL, updated_at=NOW()
                  WHERE id=$1 AND vendor_id=$2 RETURNING *`,
                [id, vendorId],
            );
            row = updated.rows[0];
            await insertProductHistory(client, {
                productId: id, eventType: 'unpublished', fromStatus, toStatus: 'draft', actor,
            });
            changed = true;
        }
        await client.query('COMMIT');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }
    if (changed) {
        const identity = { product_id: row.id, vendor_id: row.vendor_id };
        broadcastEvent([`vendor:${row.vendor_id}`, 'staff:approval'], {
            type: 'product.unpublished',
            payload: { ...identity, name: row.name, vendor_tag_id: row.vendor_tag_id },
        });
        broadcastEvent(['staff:catalog'], { type: 'product.unpublished', payload: identity });
    }
    return { ...decorate(row, photos), active_order_count: 0, ...deletionCapability({ ...row, active_order_count: 0 }, true) };
};

/** Keep catalogue rows, photos and historical order references intact.
 * Vendor selections are all-or-nothing. Staff bulk keeps its existing skip
 * contract for missing/already-deleted records; any active order aborts all.
 * Stable sorted locks serialize deletion, approval, withdrawal and cart reads. */
const softDeleteProducts = async (productIds, { vendorId, reason, actor, bulk = false } = {}) => {
    const isVendor = vendorId !== undefined;
    if (isVendor) assertVendorCorrectionActor(vendorId, actor);
    else if (actor?.account_type === 'vendor' || !PRODUCT_DELETE_ROLES.has(actor?.role))
        throw fail(403, 'Only authorised catalogue staff can delete products.');
    const ids = deletionIds(productIds);
    if (typeof reason !== 'string') throw fail(400, 'Deletion reason must be text.');
    const cleanReason = validateReason(reason, 'Deletion reason');
    const eventType = isVendor ? 'deleted_by_vendor' : 'deleted_by_staff';
    const client = await pool.connect();
    const deleted = [], skipped = [], changedRows = [];
    const photosByProduct = new Map();
    try {
        await client.query('BEGIN');
        const locked = await client.query(
            `SELECT * FROM vendors.products WHERE id = ANY($1::int[])
             ${isVendor ? 'AND vendor_id = $2' : ''}
             ORDER BY id FOR UPDATE`,
            isVendor ? [ids, vendorId] : [ids],
        );
        const byId = new Map(locked.rows.map((row) => [Number(row.id), row]));
        const eligible = [];
        for (const id of ids) {
            const row = byId.get(id);
            if (!row) {
                if (isVendor || !bulk) throw fail(404, 'One or more products were not found.');
                skipped.push({ id, reason: 'not_found' });
                continue;
            }
            if (row.status === 'cancelled') {
                if (isVendor || !bulk) throw fail(409, 'Product is already deleted. Refresh the catalogue and try again.');
                skipped.push({ id, reason: 'invalid_status' });
                continue;
            }
            if (!Object.hasOwn(STATUS_DISPLAY, row.status)) throw fail(409, 'Product status does not allow deletion.');
            eligible.push(row);
        }
        if (eligible.length) {
            await assertNotInActiveOrder(client, eligible.map((row) => row.id));
            const photos = await client.query(
                'SELECT id, product_id, file_path, mime_type, file_size, sort_order FROM vendors.product_photos WHERE product_id = ANY($1::int[]) ORDER BY product_id, sort_order, id',
                [eligible.map((row) => row.id)],
            );
            for (const photo of photos.rows) {
                const list = photosByProduct.get(Number(photo.product_id)) || [];
                list.push(photo);
                photosByProduct.set(Number(photo.product_id), list);
            }
        }
        for (const row of eligible) {
            const updated = await client.query(
                `UPDATE vendors.products SET status='cancelled',
                     status_reason=$2, review_reason=$2, updated_at=NOW()
                  WHERE id=$1 AND status <> 'cancelled' RETURNING *`,
                [row.id, cleanReason],
            );
            if (!updated.rows.length) throw fail(409, 'Product changed. Refresh the catalogue and try again.');
            await insertProductHistory(client, {
                productId: row.id, eventType, fromStatus: row.status, toStatus: 'cancelled',
                actor, reason: cleanReason,
                metadata: { bulk, snapshot: row, photos: photosByProduct.get(Number(row.id)) || [] },
            });
            deleted.push(Number(row.id));
            changedRows.push(updated.rows[0]);
        }
        await client.query('COMMIT');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }

    if (deleted.length) {
        const byVendor = {};
        for (const row of changedRows) (byVendor[row.vendor_id] ||= []).push(Number(row.id));
        if (bulk) {
            const payload = { count: deleted.length, product_ids: deleted, reason: cleanReason, by_vendor: byVendor };
            broadcastEvent(['staff:approval'], { type: 'product.bulk.deleted', payload });
            // Catalogue-only staff cannot read draft details or private deletion reasons.
            broadcastEvent(['staff:catalog'], {
                type: 'product.bulk.deleted', payload: { count: deleted.length, product_ids: deleted },
            });
            // A vendor receives only its own IDs, even for a cross-vendor staff batch.
            for (const [vid, ownIds] of Object.entries(byVendor)) broadcastEvent([`vendor:${vid}`], {
                type: 'product.bulk.deleted',
                payload: { ...payload, count: ownIds.length, product_ids: ownIds, by_vendor: { [vid]: ownIds } },
            });
        } else {
            const row = changedRows[0];
            broadcastEvent([`vendor:${row.vendor_id}`, 'staff:approval'], {
                type: `product.${eventType}`,
                payload: { product_id: row.id, vendor_id: row.vendor_id, name: row.name, vendor_tag_id: row.vendor_tag_id, reason: cleanReason },
            });
            broadcastEvent(['staff:catalog'], {
                type: `product.${eventType}`, payload: { product_id: row.id, vendor_id: row.vendor_id },
            });
        }
    }
    return {
        deleted, skipped,
        rows: changedRows.map((row) => ({
            ...decorate(row, photosByProduct.get(Number(row.id)) || []),
            active_order_count: 0, ...deletionCapability(row, true),
        })),
    };
};

export const deleteVendorProductByStaff = async (id, options) => {
    const result = await softDeleteProducts([id], options);
    return result.rows[0];
};

export const bulkDeleteVendorProductsByStaff = async (productIds, options) => {
    const { deleted, skipped } = await softDeleteProducts(productIds, { ...options, bulk: true });
    return { deleted, skipped };
};

export const bulkDeleteVendorProducts = async (productIds, options) => {
    assertVendorCorrectionActor(options?.vendorId, options?.actor);
    const { deleted, skipped } = await softDeleteProducts(productIds, { ...options, bulk: true });
    return { deleted, skipped };
};

/* ─── HISTORY READ ──────────────────────────────────────────────────── */

/**
 * Return the audit trail for a product (DESC by created_at). Vendor
 * may only read their own products; staff may read any.
 *
 * Returns: [{ id, event_type, from_status, to_status,
 *             actor_type, actor_id, actor_name, actor_role,
 *             reason, metadata, created_at }]
 */
export const getProductHistory = async (productId, { user }) => {
    const id = Number(productId);
    if (!Number.isFinite(id) || id <= 0) throw fail(400, 'Invalid product id.');

    /* Permission gate: vendors are scoped to their own; staff = any. */
    const { rows: pRows } = await pool.query(
        `SELECT id, vendor_id FROM vendors.products WHERE id = $1 LIMIT 1`,
        [id],
    );
    if (!pRows.length) throw fail(404, 'Product not found.');
    if (user?.account_type === 'vendor' && pRows[0].vendor_id !== user?.sub) {
        throw fail(403, 'You can only view your own product history.');
    }

    const { rows } = await pool.query(
        `SELECT id, event_type, from_status, to_status,
                actor_type, actor_id, actor_name, actor_role,
                reason, metadata_json AS metadata, created_at
           FROM vendors.product_status_history
          WHERE product_id = $1
          ORDER BY created_at DESC, id DESC`,
        [id],
    );
    return rows.map((row) => ({
        ...row,
        ...(['deleted_by_vendor', 'deleted_by_staff'].includes(row.event_type)
            ? { event_display: row.event_type === 'deleted_by_vendor' ? 'Deleted by vendor' : 'Deleted by staff' }
            : {}),
    }));
};

/** Legacy vendor DELETE route now retains its catalogue/audit history. */
export const cancelVendorProduct = async (id, options) => {
    assertVendorCorrectionActor(options?.vendorId, options?.actor);
    await softDeleteProducts([id], options);
    return { ok: true };
};

/* ─── PHOTOS ────────────────────────────────────────────────────────── */

/** Insert a DB-backed photo row once, even when overlapping retries arrive. */
const insertVendorProductPhotoRow = async ({ productId, saved, sortOrder }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(
            `SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`,
            [`vendor_photo:${productId}:${saved.relPath}`],
        );

        const existing = await client.query(
            `SELECT id, file_path, mime_type, file_size, sort_order
               FROM vendors.product_photos
              WHERE product_id = $1
                AND file_path = $2
              LIMIT 1`,
            [productId, saved.relPath],
        );
        if (existing.rowCount) {
            await client.query('COMMIT');
            return { row: existing.rows[0], duplicate: true };
        }

        const { rows } = await client.query(
            `INSERT INTO vendors.product_photos
                 (product_id, file_path, mime_type, file_size,
                  sort_order, file_data, file_size_bytes)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
          RETURNING id, file_path, mime_type, file_size, sort_order`,
            [
                productId, saved.relPath, saved.mimeType, saved.sizeBytes,
                sortOrder, saved.buffer, saved.sizeBytes,
            ],
        );
        await client.query('COMMIT');
        return { row: rows[0], duplicate: false };
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }
};

export const addVendorProductPhotos = async (productId, files, { vendorId }) => {
    const existing = await getVendorProduct(productId, { vendorId });
    if (!existing) throw fail(404, 'Product not found.');
    if (!PHOTO_EDITABLE_STATUSES.has(existing.status))
        throw fail(409, `Cannot add photos to a product in "${STATUS_DISPLAY[existing.status]}" status.`);

    const already = existing.photos.length;
    const out = [];
    let nextSort = already;
    for (let i = 0; i < files.length; i++) {
        const saved = await saveVendorProductPhoto({
            buffer:    files[i].buffer,
            vendorId,
            productId,
            index:     Date.now() + i,
        });
        /* Retry-safe insert: the logical path is based on the source image
           hash, so a client timeout + retry does not create duplicates. */
        const { row, duplicate } = await insertVendorProductPhotoRow({
            productId,
            saved,
            sortOrder: nextSort,
        });
        if (!duplicate) nextSort += 1;
        out.push({ ...row, url: photoUrlForRow(row), duplicate });
    }
    return out;
};

/**
 * Bulk photo upload — see original implementation, behaviour unchanged.
 */
export const bulkUploadPhotos = async (files, { vendorId }) => {
    const result = {
        totalFiles:  files.length,
        attached:    0,
        alreadyAttached: 0,
        skipped:     0,
        unmatched:   [],
        attachedByTag: {},
    };
    if (!files.length) return result;

    const { rows: products } = await pool.query(
        `SELECT p.id, p.vendor_tag_id, p.status, p.vendor_id,
                (SELECT COUNT(*)::int FROM vendors.product_photos pp WHERE pp.product_id = p.id) AS photo_count
           FROM vendors.products p
          WHERE p.vendor_id = $1`,
        [vendorId],
    );

    const productsByTag = new Map();
    for (const product of products) {
        const tagLc = String(product.vendor_tag_id || '').toLowerCase().trim();
        if (tagLc && !productsByTag.has(tagLc)) productsByTag.set(tagLc, product);
    }

    const liveCounts = new Map(products.map((p) => [p.id, p.photo_count]));

    for (const file of files) {
        const base = String(file.originalname || '')
            .replace(/\.(jpe?g|png|webp)$/i, '')
            .toLowerCase()
            .trim();
        if (!base) {
            result.skipped += 1;
            result.unmatched.push({ filename: file.originalname, reason: 'Empty filename.' });
            continue;
        }

        const match = findBulkPhotoProductMatch(base, productsByTag);

        if (!match) {
            result.skipped += 1;
            result.unmatched.push({
                filename: file.originalname,
                reason:   `No product matches "${file.originalname.replace(/\.[^.]+$/, '')}".`,
            });
            continue;
        }
        if (!PHOTO_EDITABLE_STATUSES.has(match.status)) {
            result.skipped += 1;
            result.unmatched.push({
                filename: file.originalname,
                reason:   `"${match.vendor_tag_id}" is ${STATUS_DISPLAY[match.status] || match.status} — photos locked.`,
            });
            continue;
        }
        const have = liveCounts.get(match.id) ?? 0;

        try {
            const saved = await saveVendorProductPhoto({
                buffer:    file.buffer,
                vendorId,
                productId: match.id,
                index:     Date.now() + result.attached,
            });
            const { duplicate } = await insertVendorProductPhotoRow({
                productId: match.id,
                saved,
                sortOrder: have,
            });
            if (duplicate) {
                result.alreadyAttached += 1;
            } else {
                liveCounts.set(match.id, have + 1);
                result.attached += 1;
            }
            result.attachedByTag[match.vendor_tag_id] = (result.attachedByTag[match.vendor_tag_id] || 0) + 1;
        } catch (err) {
            result.skipped += 1;
            result.unmatched.push({
                filename: file.originalname,
                reason:   `Save failed: ${err.message || 'unknown error'}.`,
            });
        }
    }

    return result;
};

export const deletePhoto = async (photoId, { vendorId }) => {
    const r = await pool.query(
        `SELECT pp.*, p.vendor_id, p.status
           FROM vendors.product_photos pp
           JOIN vendors.products p ON p.id = pp.product_id
          WHERE pp.id = $1
          LIMIT 1`,
        [photoId],
    );
    if (!r.rowCount) throw fail(404, 'Photo not found.');
    const row = r.rows[0];
    if (row.vendor_id !== vendorId) throw fail(403, 'You can only manage your own photos.');
    if (!PHOTO_EDITABLE_STATUSES.has(row.status))
        throw fail(409, `Cannot edit photos in "${STATUS_DISPLAY[row.status]}" status.`);

    await pool.query(`DELETE FROM vendors.product_photos WHERE id = $1`, [photoId]);
    await deleteVendorProductPhoto(row.file_path);
    return { ok: true };
};

/* ─── BULK IMPORT (Excel/CSV) ───────────────────────────────────────── */

/* Normalise a free-text main_category cell from a spreadsheet to a
   canonical slug. Accepts the canonical slugs themselves AND a handful
   of common label variants users might type. Returns null on no match. */
const normaliseBulkCategory = (raw) => {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return null;
    if (['gold-plain', 'gold plain', 'gold'].includes(s)) return 'gold-plain';
    if ([
        'diamond-jewellery', 'diamond jewellery', 'diamond jewelry',
        'diamond', 'diamonds',
    ].includes(s)) return 'diamond-jewellery';
    if ([
        'pjws', 'pjws jewellery', 'pjws jewelry',
        'antique', 'antique jewellery',
    ].includes(s)) return 'pjws';
    if (['others', 'other'].includes(s)) return 'others';
    return null;
};

/* `allowedCategories` is the vendor's main_categories[] array. When
   provided, the row is also rejected if its category is not in that
   list — error message names the allowed labels so the vendor can fix
   their CSV without leaving the page. */
const validateBulkRow = (row, allowedCategories = null) => {
    const errors = [];
    const catRaw = row.master_category || row.category || row.main_category || '';
    const catNorm = normaliseBulkCategory(catRaw);
    if (!catNorm) {
        errors.push('Main Category must be "Gold Plain", "Diamond Jewellery", "PJWS Jewellery" or "Others".');
    } else if (allowedCategories && !allowedCategories.includes(catNorm)) {
        const allowedLabels = allowedCategories.map((s) => CATEGORY_DISPLAY[s] || s).join(', ');
        errors.push(`Main Category "${CATEGORY_DISPLAY[catNorm]}" is not allowed for this vendor. Allowed: ${allowedLabels}.`);
    }

    const name = String(row.product_name || row.name || '').trim();
    if (!name) errors.push('Product Name is required.');

    const tag = String(row.design_code || row.vendor_tag_id || row.tag_id || '').trim();
    if (!tag) errors.push('Design Code is required.');

    const gw = Number(row.gross_weight ?? row.gross ?? '');
    const nw = Number(row.net_weight   ?? row.net   ?? '');
    if (!Number.isFinite(gw) || gw <= 0) errors.push('Gross Weight must be a positive number.');
    if (!Number.isFinite(nw) || nw <= 0) errors.push('Net Weight must be a positive number.');
    if (Number.isFinite(gw) && Number.isFinite(nw) && nw > gw)
        errors.push('Net Weight cannot exceed Gross Weight.');

    let sp = 1;
    const spRaw = row.stock_pcs ?? row.stock ?? row.pcs ?? '';
    if (String(spRaw).trim() !== '') {
        sp = Number(spRaw);
        if (!Number.isInteger(sp) || sp <= 0) errors.push('Stock Pieces must be a positive whole number.');
    }

    let dc = null, dColor = null, dClarity = null, dPcs = null, csCt = null;
    if (catNorm === 'diamond-jewellery') {
        dc = Number(row.diamond_carat ?? row.carat ?? '');
        if (!Number.isFinite(dc) || dc <= 0) errors.push('Diamond Carat is required for Diamond Jewellery products.');

        const colorRaw = String(row.diamond_color ?? row.color ?? '').trim().toUpperCase();
        if (colorRaw) {
            if (!DIAMOND_COLORS.has(colorRaw)) errors.push('Diamond Color must be one of D–M.');
            else dColor = colorRaw;
        }
        const clarityRaw = String(row.diamond_clarity ?? row.clarity ?? '').trim().toUpperCase();
        if (clarityRaw) {
            if (!DIAMOND_CLARITY.has(clarityRaw))
                errors.push('Diamond Clarity must be one of FL, IF, VVS1, VVS2, VS1, VS2, SI1, SI2, I1, I2, I3.');
            else dClarity = clarityRaw;
        }
        const dPcsRaw = row.diamond_pcs ?? row.diamond_pieces ?? '';
        if (String(dPcsRaw).trim() !== '') {
            const n = Number(dPcsRaw);
            if (!Number.isInteger(n) || n <= 0) errors.push('Diamond Pieces must be a positive whole number.');
            else dPcs = n;
        }
        const csCtRaw = row.color_stones_carat ?? row.color_stones ?? row.colour_stones_carat ?? '';
        if (String(csCtRaw).trim() !== '') {
            const n = Number(csCtRaw);
            if (!Number.isFinite(n) || n <= 0) errors.push('Color Stones Carat must be a positive number.');
            else csCt = n;
        }
    }

    let stoneWt = null;
    if (catNorm === 'pjws') {
        const swRaw = row.stone_weight ?? row.stone ?? '';
        if (String(swRaw).trim() !== '') {
            const n = Number(swRaw);
            if (!Number.isFinite(n) || n <= 0) errors.push('Stone Weight must be a positive number.');
            else stoneWt = n;
        }
    }

    if (errors.length) return { ok: false, errors };
    return {
        ok: true,
        data: {
            /* Name normalised to UPPER(TRIM) so it lines up with the
               master list (which is also UPPER). Master-name check
               happens after the per-row pass, in bulkInsertVendorProducts. */
            name: name.toUpperCase(),
            vendor_tag_id: tag,
            master_category: catNorm,
            gross_weight: gw, net_weight: nw, stock_pcs: sp,
            diamond_carat:      catNorm === 'diamond-jewellery' ? dc       : null,
            diamond_color:      catNorm === 'diamond-jewellery' ? dColor   : null,
            diamond_clarity:    catNorm === 'diamond-jewellery' ? dClarity : null,
            diamond_pcs:        catNorm === 'diamond-jewellery' ? dPcs     : null,
            color_stones_carat: catNorm === 'diamond-jewellery' ? csCt     : null,
            stone_weight:       catNorm === 'pjws'              ? stoneWt  : null,
        },
    };
};

export const bulkInsertVendorProducts = async (rows, { vendorId, fileName, dryRun = false, actor }) => {
    const result = {
        totalRows: rows.length,
        successRows: 0,
        failedRows: 0,
        errors: [],
        importedIds: [],
        dryRun,
    };
    if (!rows.length) return result;

    /* Phase B: fetch the vendor's allowed main_categories ONCE before
       the row loop so per-row vendor-scope checks are cheap. */
    const allowedCategories = await fetchVendorMainCategories(vendorId);

    const existing = await pool.query(
        `SELECT vendor_tag_id FROM vendors.products WHERE vendor_id = $1`,
        [vendorId],
    );
    const existingTags = new Set(existing.rows.map((r) => String(r.vendor_tag_id).toLowerCase()));

    const validated = [];
    /* Track validated rows alongside their original 2-based row number
       so master-name errors can be reported with row context. */
    const validatedWithRow = [];
    const inFileTags = new Set();
    rows.forEach((row, i) => {
        const rowNum = i + 2;
        const check = validateBulkRow(row, allowedCategories);
        if (!check.ok) {
            result.errors.push({ row: rowNum, message: check.errors.join(' ') });
            result.failedRows += 1;
            return;
        }
        const tagLc = check.data.vendor_tag_id.toLowerCase();
        if (existingTags.has(tagLc)) {
            result.errors.push({ row: rowNum, message: `Design Code "${check.data.vendor_tag_id}" already exists in your account.` });
            result.failedRows += 1;
            return;
        }
        if (inFileTags.has(tagLc)) {
            result.errors.push({ row: rowNum, message: `Duplicate Design Code "${check.data.vendor_tag_id}" appears earlier in this file.` });
            result.failedRows += 1;
            return;
        }
        inFileTags.add(tagLc);
        validated.push(check.data);
        validatedWithRow.push({ data: check.data, rowNum });
    });

    /* Phase B: batch-validate product names per main_category. Names
       NOT in the master list are dropped from `validated` with a per-
       row error so the vendor sees exactly which line to fix. */
    const byCategory = new Map(); // slug -> [{ data, rowNum }]
    for (const item of validatedWithRow) {
        const list = byCategory.get(item.data.master_category) || [];
        list.push(item);
        byCategory.set(item.data.master_category, list);
    }
    const invalidRowNums = new Set();
    for (const [slug, items] of byCategory) {
        const namesByRow = new Map(items.map((it) => [it.rowNum, it.data.name]));
        const { invalid } = await validateBulkNames(slug, [...namesByRow.values()]);
        const invalidSet = new Set(invalid);
        const sample = (await listProductNames(slug)).slice(0, 5);
        const examples = sample.length ? sample.join(', ') : '(no products yet)';
        for (const [rowNum, name] of namesByRow) {
            if (invalidSet.has(name)) {
                result.errors.push({
                    row: rowNum,
                    message: `Product name "${name}" is not in the master list for ${CATEGORY_DISPLAY[slug]}. Examples: ${examples}.`,
                });
                result.failedRows += 1;
                invalidRowNums.add(rowNum);
            }
        }
    }
    /* Strip the bad-name rows from `validated` (preserving original
       order). validated and validatedWithRow are in sync. */
    if (invalidRowNums.size) {
        for (let i = validatedWithRow.length - 1; i >= 0; i--) {
            if (invalidRowNums.has(validatedWithRow[i].rowNum)) {
                validated.splice(i, 1);
                validatedWithRow.splice(i, 1);
            }
        }
    }

    if (dryRun) {
        result.successRows = validated.length;
        return result;
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        for (const { data, rowNum } of validatedWithRow) {
            await client.query('SAVEPOINT catalogue_import_row');
            try {
                const inserted = await client.query(
                    `INSERT INTO vendors.products
                         (vendor_id, vendor_tag_id, name, master_category,
                          gross_weight, net_weight, diamond_carat, stock_pcs,
                          diamond_color, diamond_clarity, diamond_pcs, stone_weight, color_stones_carat,
                          status)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'draft') RETURNING id`,
                    [
                        vendorId, data.vendor_tag_id, data.name, data.master_category,
                        data.gross_weight, data.net_weight, data.diamond_carat,
                        Math.max(1, Number(data.stock_pcs) || 1),
                        data.diamond_color, data.diamond_clarity,
                        data.diamond_pcs, data.stone_weight,
                        data.color_stones_carat,
                    ],
                );
                const id = Number(inserted.rows[0].id);
                await insertProductHistory(client, {
                    productId: id, eventType: 'created', fromStatus: null, toStatus: 'draft',
                    actor: actor || { account_type: 'vendor', sub: vendorId, role: 'vendor' },
                    metadata: { imported: true, row: rowNum, file_name: String(fileName || 'upload').slice(0, 250) },
                });
                await client.query('RELEASE SAVEPOINT catalogue_import_row');
                result.importedIds.push(id);
                result.successRows += 1;
            } catch (err) {
                await client.query('ROLLBACK TO SAVEPOINT catalogue_import_row');
                await client.query('RELEASE SAVEPOINT catalogue_import_row');
                result.errors.push({ row: rowNum, message: err.code === '23505'
                    ? `Design Code "${data.vendor_tag_id}" already exists in your account.`
                    : 'This row could not be imported. Check the values and try again.' });
                result.failedRows += 1;
            }
        }
        const log = await client.query(
            `INSERT INTO vendors.bulk_upload_logs
                 (vendor_id, file_name, total_rows, success_rows, failed_rows, errors_json)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [vendorId, String(fileName || 'upload').slice(0, 250),
             result.totalRows, result.successRows, result.failedRows, JSON.stringify(result.errors)],
        );
        result.log_id = log.rows[0].id;
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    return result;
};

/* Per-category sample row used by buildBulkTemplate. Picks a master
   product name when available so the vendor sees a row that would
   actually pass the catalog check. */
const SAMPLE_BY_CATEGORY = {
    'gold-plain':        ['AG-001', 'BANGLE LADIES',      'Gold Plain',        8.250,  8.100, 5, '',    '',  '',    '',  '',    ''],
    'diamond-jewellery': ['AG-002', 'FINGER RING LADIES', 'Diamond Jewellery', 3.500,  3.400, 2, 0.580, 'G', 'VS1', 12,  0.250, ''],
    'pjws':              ['AG-003', 'NECKLINE',           'PJWS Jewellery',    18.000, 14.500, 1, '',    '',  '',    '',  '',    4.200],
    'others':            ['AG-004', 'OTHER',              'Others',            5.000,  4.800, 1, '',    '',  '',    '',  '',    ''],
};

/**
 * Build a vendor-aware bulk-upload template (XLSX bytes).
 *
 * Accepts a vendor object (or null for the legacy unscoped template).
 * Returns a multi-sheet workbook:
 *   1. "Products"       — header row + one sample row per allowed
 *                         main category (the actual data-entry sheet)
 *   2. "Categories"     — the canonical slug + display label for every
 *                         category the vendor is allowed to use
 *   3. "Product Names"  — full list of valid product names per category
 *                         sourced from the master product names service
 *
 * When vendor.main_categories is empty (or vendor is null), falls back
 * to all four canonical slugs so the template is still a useful
 * reference for admin onboarding flows.
 *
 * Returns a Promise<Buffer> — async because it fetches master product
 * names per category.
 */
export const buildBulkTemplate = async (vendor = null) => {
    /* Resolve which categories to include. Vendor with no assigned
       categories falls back to all canonical slugs — the upload itself
       will fail at vendor-scope validation, but the template is still
       useful documentation. */
    const allowedSlugs = (Array.isArray(vendor?.main_categories) && vendor.main_categories.length
        ? vendor.main_categories
        : MAIN_CATEGORIES.map((c) => c.slug)
    ).filter((slug) => MASTER_CATEGORIES.has(slug));

    const wb = xlsx.utils.book_new();

    /* SHEET 1: Products — the actual data-entry sheet. */
    const productHeaders = [
        'Design Code', 'Product Name', 'Main Category',
        'Gross Weight', 'Net Weight', 'Stock Pieces',
        'Diamond Carat', 'Diamond Color', 'Diamond Clarity',
        'Diamond Pieces', 'Color Stones Carat', 'Stone Weight',
    ];
    const sampleRows = allowedSlugs
        .map((slug) => SAMPLE_BY_CATEGORY[slug])
        .filter((row) => Array.isArray(row) && row.length);

    const productsSheet = xlsx.utils.aoa_to_sheet([productHeaders, ...sampleRows]);
    productsSheet['!cols'] = [
        { wch: 16 }, // Design Code
        { wch: 28 }, // Product Name
        { wch: 20 }, // Main Category
        { wch: 12 }, // Gross Weight
        { wch: 12 }, // Net Weight
        { wch: 12 }, // Stock Pieces
        { wch: 12 }, // Diamond Carat
        { wch: 12 }, // Diamond Color
        { wch: 14 }, // Diamond Clarity
        { wch: 12 }, // Diamond Pieces
        { wch: 16 }, // Color Stones Carat
        { wch: 12 }, // Stone Weight
    ];
    xlsx.utils.book_append_sheet(wb, productsSheet, 'Products');

    /* SHEET 2: Categories — list of valid main_category values. The
       canonical slug is what the bulk-upload parser expects, but we
       also show the human label so the vendor can copy whichever they
       prefer (the parser normalises both). */
    const catHeaders = ['Main Category (use this value)', 'Display Label'];
    const catRows = allowedSlugs.map((slug) => [
        CATEGORY_DISPLAY[slug] || slug, // human label — preferred for the Products sheet
        CATEGORY_DISPLAY[slug] || slug,
    ]);
    const categoriesSheet = xlsx.utils.aoa_to_sheet([
        ['Use one of the values below in the "Main Category" column on the Products sheet.'],
        [''],
        catHeaders,
        ...catRows,
    ]);
    categoriesSheet['!cols'] = [{ wch: 32 }, { wch: 28 }];
    xlsx.utils.book_append_sheet(wb, categoriesSheet, 'Categories');

    /* SHEET 3: Product Names — long list of valid product names per
       allowed category. Vendors copy/paste these into the Products
       sheet to avoid typos that would fail the master-name check. */
    const nameHeaders = ['Main Category', 'Product Name (use exact value)'];
    const nameRows = [];
    for (const slug of allowedSlugs) {
        const label = CATEGORY_DISPLAY[slug] || slug;
        try {
            // eslint-disable-next-line no-await-in-loop
            const names = await listProductNames(slug);
            if (!names.length) {
                nameRows.push([label, '(no product names yet — contact admin)']);
            } else {
                for (const name of names) nameRows.push([label, name]);
            }
        } catch (_err) {
            nameRows.push([label, '(failed to load — contact admin)']);
        }
    }
    const productNamesSheet = xlsx.utils.aoa_to_sheet([
        ['These are the only valid Product Name values. Copy/paste them as-is into the Products sheet.'],
        [''],
        nameHeaders,
        ...nameRows,
    ]);
    productNamesSheet['!cols'] = [{ wch: 22 }, { wch: 38 }];
    /* Freeze the three header rows so the list stays scannable. xlsx
       v0.18 may not respect this on every reader, but it's harmless. */
    productNamesSheet['!freeze'] = { xSplit: 0, ySplit: 3 };
    xlsx.utils.book_append_sheet(wb, productNamesSheet, 'Product Names');

    return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
};

export { CATEGORY_DISPLAY, DIAMOND_COLORS, DIAMOND_CLARITY };
export { STATUS_DISPLAY, MASTER_CATEGORIES, EDITABLE_STATUSES };
