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
       staff:approval / staff:catalog channels. Bulk events are split:
       staff channels get the batch (with by_vendor), and each vendor
       channel gets an event naming only that vendor's own products.
       Catalog events carry no showroom, so the bus delivers their staff
       copy to super_admin / admin / inventory only (fail closed).

   PERMISSIONS:
       Routes enforce role gates (APPROVAL_ROLES, VENDOR_PRODUCT_DELETE_ROLES,
       VENDOR_ONLY). Services trust the caller; they only validate STATE.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { legacyLineDisposedSql, lockCapacityTx, orderCountsForBranchSql, warehouseBranchSql } from './orderCapacity.service.js';
import {
    PHOTO_URL_MIN_LIFETIME_SECONDS, PHOTO_URL_SCOPES, parsePhotoId, photoUrlForRow, signPrivatePhotoQuery, verifyPrivatePhotoSignature,
} from './productPhotoLinks.js';
import { VENDOR_AVAILABILITY_CONSUMING_STATUSES, openOrderPcsSql } from './vendorAvailability.js';
import { catalogNumber, catalogPieces } from './vendorProduct.rules.js';
import xlsx from 'xlsx';
import { broadcastEvent } from '../realtime/eventBus.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import {
    saveVendorProductPhoto,
    deleteVendorProductPhoto,
    deleteVendorProductDir,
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

/* Catalog photos of these product statuses are the ones every catalog viewer
   (showroom roles included) may see. Owner decision OQ-17: they too require
   sign-in (U244), so they are never served without a valid signed link or a
   bearer token. /api/photos/:id and the legacy /uploads mounts still serve
   only these statuses, and only with a valid signed link. Every other status
   — draft, submitted, under_review, rejected, cancelled — is reachable only
   through the staff or vendor photo routes. */
export const PUBLIC_PHOTO_STATUSES = Object.freeze(['approved', 'ordered']);

/* The availability rule (VENDOR_AVAILABILITY_CONSUMING_STATUSES, openOrderPcsSql)
   lives in vendorAvailability.js; re-exported here for existing importers
   (vendorOrder.service.js reads the statuses from this module). */
export { VENDOR_AVAILABILITY_CONSUMING_STATUSES, openOrderPcsSql };

/* A catalog row with its availability. Unknown stays null, never 0: a
   product without a vendor count, or a row read without the open figure. */
const withAvailability = (row) => {
    const stock = row.stock_pcs == null || row.stock_pcs === '' ? null : Number(row.stock_pcs);
    const open = row.open_order_pcs == null ? null : Number(row.open_order_pcs);
    const known = stock != null && Number.isFinite(stock) && open != null && Number.isFinite(open);
    return {
        ...row,
        open_order_pcs: open != null && Number.isFinite(open) ? open : null,
        available_pcs: known ? Math.max(0, stock - open) : null,
    };
};

/* The statuses a staff role may read on detail, history and photo routes.
   null means "any status" (approval roles). An unknown role falls back to
   the manager list, the most restrictive staff whitelist. */
export const staffStatusWhitelist = (actorRole) => {
    const role = String(actorRole || '').toLowerCase();
    if (APPROVAL_ROLES.has(role)) return null;
    return [...(STATUS_WHITELIST_BY_ROLE[role] || STATUS_WHITELIST_BY_ROLE.manager)];
};

const fail = (status, message) => Object.assign(new Error(message), { status });

/* A bulk transition → one staff event (the whole batch, by_vendor included)
   plus one event per vendor channel carrying only that vendor's id, its own
   product ids and the shared reason. No vendor learns another vendor's id. */
const broadcastBulkProductEvent = (staffChannels, type, { byVendor, productIds, reason = null }) => {
    const reasonField = reason != null ? { reason } : {};
    broadcastEvent(staffChannels, {
        type,
        payload: {
            count:       productIds.length,
            product_ids: productIds,
            ...reasonField,
            by_vendor:   Object.fromEntries(byVendor),
        },
    });
    for (const [rawVendorId, ids] of byVendor) {
        const vendorId = Number(rawVendorId);
        if (!Number.isSafeInteger(vendorId) || vendorId <= 0 || !ids?.length) continue;
        broadcastEvent([`vendor:${vendorId}`], {
            type,
            payload: {
                vendor_id:   vendorId,
                count:       ids.length,
                product_ids: [...ids],
                ...reasonField,
            },
        });
    }
};

const productIdValue = (value) => {
    const id = catalogPieces(value);
    if (!Number.isFinite(id) || id <= 0) throw fail(422, 'Product ids must be positive whole numbers.');
    return id;
};
const productIdList = (values) => {
    if (!Array.isArray(values) || !values.length) throw fail(422, 'At least one product id is required.');
    if (values.length > APPROVAL_BULK_LIMIT) throw fail(422, `Cannot change more than ${APPROVAL_BULK_LIMIT} products at once.`);
    return [...new Set(values.map(productIdValue))];
};
const assertStaffProductRole = (actor, roles = APPROVAL_ROLES) => {
    if (!['admin', 'employee'].includes(actor?.account_type) || !roles.has(actor?.role)
        || !Number.isFinite(catalogPieces(actor?.sub)) || Number(actor.sub) <= 0) {
        throw fail(403, 'You do not have permission to change this product.');
    }
};
// The caller takes the capacity gate first, before any row lock or eligibility read.
const lockedProductTx = async (client, productId, { vendorId } = {}) => {
    const id = productIdValue(productId);
    const ownerId = vendorId == null ? null : productIdValue(vendorId);
    const { rows } = await client.query(`SELECT p.*, v.vendor_name, v.is_active AS vendor_is_active,
        v.main_categories AS vendor_main_categories FROM vendors.products p
        JOIN vendors.accounts v ON v.id=p.vendor_id
        WHERE p.id=$1 AND ($2::int IS NULL OR p.vendor_id=$2) FOR UPDATE OF p,v`, [id, ownerId]);
    if (!rows.length) throw fail(404, 'Product not found.');
    if (ownerId != null && rows[0].vendor_is_active !== true) throw fail(409, 'Vendor account is inactive.');
    const photos = await client.query('SELECT * FROM vendors.product_photos WHERE product_id=$1 ORDER BY sort_order,id', [id]);
    return decorate(rows[0], photos.rows, { audience: ownerId != null ? 'vendor' : 'staff' });
};
const assertProductData = (product) => {
    const errors = validateProductInput(product);
    if (product.vendor_is_active !== true) errors.push('Vendor account is inactive.');
    if (!Array.isArray(product.vendor_main_categories) || !product.vendor_main_categories.includes(product.master_category)) {
        errors.push('The product category is not assigned to this vendor.');
    }
    if (errors.length) throw Object.assign(fail(422, errors.join(' ')), { errors });
};
const assertAvailableDesignCodeTx = async (client, vendorId, code, excludeId = null) => {
    const result = await client.query(`SELECT id FROM vendors.products WHERE vendor_id=$1
        AND LOWER(BTRIM(vendor_tag_id))=LOWER(BTRIM($2)) AND ($3::int IS NULL OR id<>$3) LIMIT 1`,
        [vendorId,String(code).trim(),excludeId]);
    if (result.rows.length) throw fail(409, 'This Design Code is already in use for your account.');
};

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

/* Staff list sort orders. They order the whole filtered set before LIMIT /
   OFFSET; the id tiebreak keeps paging stable. Only these keys are accepted.
   Without a sort the list keeps its historical created_at DESC order. */
const STAFF_PRODUCT_SORTS = Object.freeze({
    oldest: 'p.submitted_at ASC NULLS LAST, p.id ASC',
    newest: 'p.submitted_at DESC NULLS LAST, p.id DESC',
    vendor: 'v.vendor_name ASC, p.id ASC',
    pieces: 'p.stock_pcs DESC NULLS LAST, p.id ASC',
});
const DEFAULT_STAFF_PRODUCT_ORDER = 'p.created_at DESC, p.id DESC';
export const STAFF_PRODUCT_SORT_KEYS = Object.freeze(Object.keys(STAFF_PRODUCT_SORTS));

/* "Submitted today" is the Indian business day, never the server's zone. */
const BUSINESS_TIME_ZONE = 'Asia/Kolkata';

/** The queue summary costs a second filtered scan, so it is computed only when
 *  asked (?summary=1 from the approval queue). Blank, 0 or false → off;
 *  1 or true → on; anything else (including a repeated parameter) → 400. */
export const resolveSummaryFlag = (value) => {
    if (value === undefined || value === null) return false;
    if (typeof value !== 'string') throw fail(400, 'summary must be 1 or 0.');
    const flag = value.trim().toLowerCase();
    if (flag === '' || flag === '0' || flag === 'false') return false;
    if (flag === '1' || flag === 'true') return true;
    throw fail(400, 'summary must be 1 or 0.');
};

/** Blank → null (default order). A known key → that key. Anything else → 400. */
export const resolveStaffProductSort = (sort) => {
    if (sort === undefined || sort === null) return null;
    const message = `sort must be one of: ${STAFF_PRODUCT_SORT_KEYS.join(', ')}.`;
    if (typeof sort !== 'string') throw fail(400, message);
    const key = sort.trim().toLowerCase();
    if (!key) return null;
    if (!Object.hasOwn(STAFF_PRODUCT_SORTS, key)) throw fail(400, message);
    return key;
};

/* Summary values are never invented: a value the database did not return
   stays null so the page can show "—" instead of a false zero. */
const countOrNull = (value) => {
    if (value === null || value === undefined) return null;
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
};
const finiteOrNull = (value) => {
    if (value === null || value === undefined) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
};
const topVendorOrNull = (value) => {
    if (!value || typeof value !== 'object') return null;
    const count = countOrNull(value.count);
    const vendorId = countOrNull(value.vendor_id);
    if (!count || !vendorId) return null;
    return { vendor_id: vendorId, name: value.name ?? null, count };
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
} = {}) => {
    const params = [];
    const where = [];
    const search = String(q || '');

    if (search) {
        params.push(`%${search}%`);
        const i = params.length;
        where.push(`(p.name ILIKE $${i} OR p.vendor_tag_id ILIKE $${i} OR v.vendor_name ILIKE $${i})`);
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

    for (const [column, bound, operator] of [
        ['p.net_weight',    rangeBound(netWeightMin), '>='],
        ['p.net_weight',    rangeBound(netWeightMax), '<='],
        ['p.diamond_carat', rangeBound(caratMin),     '>='],
        ['p.diamond_carat', rangeBound(caratMax),     '<='],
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

/* Signed photo links and photoUrlForRow live in productPhotoLinks.js (no
   imports, so orderCapacity.service.js can use them too); re-exported here. */
export {
    PHOTO_URL_MIN_LIFETIME_SECONDS, PHOTO_URL_SCOPES, parsePhotoId, photoUrlForRow, signPrivatePhotoQuery, verifyPrivatePhotoSignature,
};

/* The photo URL a vendor ORDER screen (line or cover thumb) shows for the
   product's current first photo (W6-03 → W9-06). Built by photoUrlForRow, so
   the catalog's sign-in rule (OQ-17, U244: every photo is a signed link)
   applies to order screens too:
     the order vendor  → signed vendor link  (/api/vendor/products/photos/:id)
     any staff viewer  → signed staff link   (/api/vendors/products/photos/:id)
   The open owner question here is answered — U254(b): an OLD ORDER keeps the
   photo of a product that has since left the catalog, with sign-in still
   required. So the product's current status no longer decides whether a link
   is issued; it did until then, which meant a showroom role lost the thumbnail
   on a historical order the moment its product was cancelled.

   This is not a hole in the catalog's status whitelist. The link is
   photo-scoped and short-lived (PHOTO_URL_MIN_LIFETIME_SECONDS), it is handed
   out only inside an order response the viewer is already authorised to read,
   and it opens exactly that one photo on that one route
   (findSignedLinkProductPhoto verifies the signature and the photo id, and
   checks no status). Browsing the catalog is still gated: findStaffProductPhoto
   keeps the approved / ordered whitelist for showroom roles on the signed-in
   route, and the catalog lists never offer a link to a product outside it. */
export const orderPhotoUrl = (photoId, { productStatus = null, viewer = 'staff' } = {}) => {
    if (!photoId) return null;
    const audience = viewer === 'vendor' ? 'vendor' : 'staff';
    return photoUrlForRow({ id: photoId }, { status: productStatus, audience });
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
    const gw = catalogNumber(data.gross_weight);
    const nw = catalogNumber(data.net_weight);
    if (!Number.isFinite(gw) || gw <= 0) errors.push('Gross Weight must be a positive number.');
    if (!Number.isFinite(nw) || nw <= 0) errors.push('Net Weight must be a positive number.');
    if (Number.isFinite(gw) && Number.isFinite(nw) && nw > gw)
        errors.push('Net Weight cannot exceed Gross Weight.');
    if (data.master_category === 'diamond-jewellery') {
        const dc = catalogNumber(data.diamond_carat);
        if (!Number.isFinite(dc) || dc <= 0)
            errors.push('Diamond Carat is required for Diamond Jewellery products.');
        if (data.diamond_color && !DIAMOND_COLORS.has(String(data.diamond_color).toUpperCase()))
            errors.push('Diamond Color must be one of D–M.');
        if (data.diamond_clarity && !DIAMOND_CLARITY.has(String(data.diamond_clarity).toUpperCase()))
            errors.push('Diamond Clarity must be one of FL, IF, VVS1, VVS2, VS1, VS2, SI1, SI2, I1, I2, I3.');
        if (data.diamond_pcs !== undefined && data.diamond_pcs !== null && data.diamond_pcs !== '') {
            const dp = catalogPieces(data.diamond_pcs);
            if (!Number.isInteger(dp) || dp <= 0)
                errors.push('Diamond pieces must be a positive whole number.');
        }
        if (data.color_stones_carat !== undefined && data.color_stones_carat !== null && data.color_stones_carat !== '') {
            const csc = catalogNumber(data.color_stones_carat);
            if (!Number.isFinite(csc) || csc <= 0)
                errors.push('Color Stones Carat must be a positive number.');
        }
    }
    if (data.master_category === 'pjws') {
        if (data.stone_weight !== undefined && data.stone_weight !== null && data.stone_weight !== '') {
            const sw = catalogNumber(data.stone_weight);
            if (!Number.isFinite(sw) || sw <= 0)
                errors.push('Stone Weight must be a positive number.');
        }
    }
    if (!Number.isFinite(catalogPieces(data.stock_pcs)))
        errors.push('Stock pieces are required and must be a whole number from 0 to 2,147,483,647. Enter 0 when out of stock.');
    return errors;
};

/* ─── VENDOR-SCOPED VALIDATION (Phase B) ────────────────────────────── */

/** Fetch the vendor's allowed main_categories. Throws 404 if vendor
 *  not found, 400 if vendor has none assigned. */
const fetchVendorMainCategories = async (vendorId, client = pool) => {
    productIdValue(vendorId);
    const { rows } = await client.query(
        `SELECT main_categories, is_active FROM vendors.accounts WHERE id = $1 LIMIT 1`,
        [vendorId],
    );
    if (!rows.length) throw fail(404, 'Vendor not found.');
    if (rows[0].is_active !== true) throw fail(409, 'Vendor account is inactive.');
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

/** Augment a product row with computed display fields + photo URLs.
 *  `audience` ('vendor' | 'staff') picks the private photo route used when
 *  the product's status is not publicly servable. */
const decorate = (row, photos = [], { audience = 'staff' } = {}) => {
    if (!row) return null;
    const visiblePhotos = photos
        .map((p) => ({ ...p, url: photoUrlForRow(p, { status: row.status, audience }) }))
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
               (SELECT COUNT(*)::int FROM vendors.order_items oi
                  JOIN vendors.orders o ON o.id = oi.order_id
                 WHERE oi.product_id = p.id
                   AND o.status NOT IN ('cancelled_by_manager','rejected_by_vendor',
                                        'rejected_by_approver')) AS active_order_count,
               ${openOrderPcsSql('p.id')} AS open_order_pcs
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

    /* The vendor sees how many of its pieces open orders already hold. */
    const rows = r.rows.map((row) => withAvailability({
        ...row,
        status_display:   STATUS_DISPLAY[row.status] || row.status,
        category_display: CATEGORY_DISPLAY[row.master_category] || row.master_category,
        is_editable:      EDITABLE_STATUSES.has(row.status),
        primary_photo_url: photoUrlForRow(
            { id: row.primary_photo_id, file_path: row.primary_photo },
            { status: row.status, audience: 'vendor' },
        ),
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
 *
 *  `sort` (optional) is one of STAFF_PRODUCT_SORT_KEYS and orders the WHOLE
 *  filtered set before paging, so "oldest" page 1 really is the oldest 15.
 *  Omitted, the historical created_at DESC order is kept for other callers.
 *
 *  `summary` (only with `includeSummary`, otherwise null) is computed over
 *  the whole filtered set (every page) in the same statement as `total`:
 *  submitted_today (IST calendar day), avg_wait_seconds (null when no row
 *  has a submission time) and top_vendor ({ vendor_id, name, count } or
 *  null when the set is empty). Callers that only need the count — the
 *  sidebar badge poll, the manager catalog — get a plain COUNT(*).
 */
export const listAllVendorProducts = async ({
    q = '', vendor_id = '', status = '', master_category = '',
    net_weight_min = '', net_weight_max = '', carat_min = '', carat_max = '',
    limit = PAGINATION_PAGE_SIZE, offset = 0, actorRole = null, sort = null,
    includeSummary = false,
}) => {
    const sortKey = resolveStaffProductSort(sort);
    const orderSql = sortKey ? STAFF_PRODUCT_SORTS[sortKey] : DEFAULT_STAFF_PRODUCT_ORDER;
    const statuses = resolveStaffStatusScope({ status, actorRole });
    const vendorIds = splitFilterValues(vendor_id).map(Number).filter(Boolean);
    const masterCategories = splitFilterValues(master_category);
    const { params, whereSql: w } = buildStaffProductFilter({
        q,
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
               ${openOrderPcsSql('p.id')} AS open_order_pcs
          FROM vendors.products p
          JOIN vendors.accounts v ON v.id = p.vendor_id
          ${w}
         ORDER BY ${orderSql}
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    /* Total and summary in ONE statement, so they share a snapshot. The top
       vendor subquery re-declares p / v, so the same ${w} (and the same $n
       parameters) filter it identically. Without a summary request the
       statement is the plain count. */
    const countSql = !includeSummary
        ? `SELECT COUNT(*)::int AS total
          FROM vendors.products p JOIN vendors.accounts v ON v.id = p.vendor_id
          ${w}`
        : `SELECT COUNT(*)::int AS total,
               COUNT(*) FILTER (
                   WHERE (p.submitted_at AT TIME ZONE '${BUSINESS_TIME_ZONE}')::date
                       = (NOW() AT TIME ZONE '${BUSINESS_TIME_ZONE}')::date
               )::int AS submitted_today,
               COUNT(p.submitted_at)::int AS with_submitted_at,
               EXTRACT(EPOCH FROM AVG(GREATEST(NOW() - p.submitted_at, INTERVAL '0 seconds'))
                   FILTER (WHERE p.submitted_at IS NOT NULL))::float8 AS avg_wait_seconds,
               (SELECT json_build_object('vendor_id', tv.vendor_id, 'name', tv.vendor_name, 'count', tv.product_count)
                  FROM (SELECT p.vendor_id, v.vendor_name, COUNT(*)::int AS product_count
                          FROM vendors.products p
                          JOIN vendors.accounts v ON v.id = p.vendor_id
                          ${w}
                         GROUP BY p.vendor_id, v.vendor_name
                         ORDER BY product_count DESC, v.vendor_name ASC, p.vendor_id ASC
                         LIMIT 1) tv) AS top_vendor,
               NOW() AS as_of
          FROM vendors.products p JOIN vendors.accounts v ON v.id = p.vendor_id
          ${w}`;

    const [c, r] = await Promise.all([
        pool.query(countSql, params),
        pool.query(dataSql,  [...params, limit, offset]),
    ]);

    /* available_pcs: what a showroom can still order across every showroom's
       open orders (OQ-11), the same figure ordering enforces. */
    const rows = r.rows.map((row) => withAvailability({
        ...row,
        status_display:   STATUS_DISPLAY[row.status] || row.status,
        category_display: CATEGORY_DISPLAY[row.master_category] || row.master_category,
        is_editable:      EDITABLE_STATUSES.has(row.status),
        primary_photo_url: photoUrlForRow(
            { id: row.primary_photo_id, file_path: row.primary_photo },
            { status: row.status, audience: 'staff' },
        ),
    }));
    const head = c.rows[0] || {};
    return {
        rows,
        total: head.total,
        applied_statuses: statuses,
        applied_sort: sortKey,
        summary: !includeSummary ? null : {
            total:             countOrNull(head.total),
            submitted_today:   countOrNull(head.submitted_today),
            with_submitted_at: countOrNull(head.with_submitted_at),
            avg_wait_seconds:  finiteOrNull(head.avg_wait_seconds),
            top_vendor:        topVendorOrNull(head.top_vendor),
            as_of:             head.as_of ? new Date(head.as_of).toISOString() : null,
            time_zone:         BUSINESS_TIME_ZONE,
        },
    };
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

/** Fetch single product + all photos.
 *
 *  - `vendorId` set      → vendor self-service: only that vendor's product.
 *  - `actorRole` passed  → staff detail (pass req.user.role, even when null).
 *      Roles outside APPROVAL_ROLES see only their STATUS_WHITELIST_BY_ROLE
 *      statuses (unknown roles: the manager list), and the vendor's email
 *      and mobile are never selected for them. A product outside the
 *      whitelist is not found — the same answer as a missing id.
 *  - neither             → internal callers: full row.
 */
export const getVendorProduct = async (id, { vendorId, actorRole } = {}) => {
    const params = [id];
    let where = 'p.id = $1';
    if (vendorId) {
        params.push(vendorId);
        where += ` AND p.vendor_id = $${params.length}`;
    }
    const whitelist = !vendorId && actorRole !== undefined ? staffStatusWhitelist(actorRole) : null;
    if (whitelist) {
        params.push(whitelist);
        where += ` AND p.status = ANY($${params.length}::text[])`;
    }
    const contactColumns = whitelist ? '' : ', v.email AS vendor_email, v.mobile AS vendor_mobile';
    const r = await pool.query(`
        SELECT p.*, v.vendor_name, v.contact_person${contactColumns},
               ${openOrderPcsSql('p.id')} AS open_order_pcs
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
    return withAvailability(decorate(r.rows[0], photos.rows, { audience: vendorId ? 'vendor' : 'staff' }));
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
        await lockCapacityTx(client);
        const currentCategories = await fetchVendorMainCategories(vendorId, client);
        if (!currentCategories.includes(data.master_category)) throw fail(409, 'Vendor categories changed. Refresh before saving.');
        await assertAvailableDesignCodeTx(client,vendorId,data.vendor_tag_id);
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
                catalogPieces(data.stock_pcs),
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
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const existing = await lockedProductTx(client, id, { vendorId });
        if (!existing) throw fail(404, 'Product not found.');
        if (!EDITABLE_STATUSES.has(existing.status))
            throw fail(409, `Cannot edit a product in "${STATUS_DISPLAY[existing.status]}" status.`);

        const merged = { ...existing, ...data };
        const errs = validateProductInput(merged);
        if (errs.length) throw Object.assign(fail(422, errs.join(' ')), { errors: errs });

        /* Phase B: enforce vendor-scope + master-name on edits too. */
        const normName = await validateProductForVendor(merged, vendorId, existing.vendor_main_categories);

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
        const mappingChanged = changed.some(field => ['vendor_tag_id','name','master_category',
            'gross_weight','net_weight','diamond_carat'].includes(field));
        if (changed.includes('vendor_tag_id')) await assertAvailableDesignCodeTx(client,vendorId,merged.vendor_tag_id,id);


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
              WHERE id = $13 AND vendor_id = $14 AND status IN ('draft','rejected')
          RETURNING *`,
            [
                String(data.vendor_tag_id ?? existing.vendor_tag_id).trim(),
                normName,
                cat,
                Number(data.gross_weight ?? existing.gross_weight),
                Number(data.net_weight ?? existing.net_weight),
                isDiamond ? Number(data.diamond_carat ?? existing.diamond_carat) : null,
                catalogPieces(merged.stock_pcs),
                dColor   ? String(dColor).toUpperCase()   : null,
                dClarity ? String(dClarity).toUpperCase() : null,
                dPcs,
                sWt,
                csCt,
                id, vendorId,
            ],
        );
        if (mappingChanged) await client.query(`UPDATE inventory.vendor_product_norm_mappings
            SET is_active=FALSE WHERE vendor_product_id=$1 AND is_active=TRUE`, [id]);
        await insertProductHistory(client, {
            productId: id,
            eventType: 'edited',
            fromStatus: existing.status,
            toStatus:   existing.status,
            actor:      actor || { account_type: 'vendor', sub: vendorId, role: 'vendor' },
            metadata:   { changed_fields: changed, norm_mapping_review_required: mappingChanged },
        });
        await client.query('COMMIT');
        return decorate(rows[0], existing.photos, { audience: 'vendor' });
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
    const sp = catalogPieces(stockPcs);
    if (!Number.isFinite(sp)) throw fail(422, 'Stock pieces are required and must be a whole number from 0 to 2,147,483,647.');
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const existing = await lockedProductTx(client, id, { vendorId });
        if (existing.status === 'cancelled') throw fail(409, 'Cannot update stock on a cancelled product.');
        const { rows } = await client.query(
            `UPDATE vendors.products SET stock_pcs=$1,updated_at=NOW() WHERE id=$2 AND vendor_id=$3 RETURNING *`,
            [sp, id, vendorId]);
        await insertProductHistory(client, { productId:id,eventType:'edited',fromStatus:existing.status,
            toStatus:existing.status,actor:{account_type:'vendor',sub:vendorId,role:'vendor'},
            metadata:{changed_fields:['stock_pcs'],old_stock_pcs:existing.stock_pcs,new_stock_pcs:sp} });
        await client.query('COMMIT');
        return decorate(rows[0], existing.photos, { audience: 'vendor' });
    } catch (err) { await client.query('ROLLBACK'); throw err; }
    finally { client.release(); }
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
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const existing = await lockedProductTx(client, id, { vendorId });
        if (!existing) throw fail(404, 'Product not found.');
        if (!['draft', 'rejected'].includes(existing.status))
            throw fail(409, `Cannot submit a product in "${STATUS_DISPLAY[existing.status]}" status.`);
        if (!existing.photos?.length)
            throw fail(422, 'Add at least one product photo before submitting.');

        assertProductData(existing);
        const fromStatus = existing.status;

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
        return decorate(rows[0], existing.photos, { audience: 'vendor' });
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
    const ids = productIdList(productIds);
    if (!ids.length) throw fail(422, 'At least one product id is required.');

    /* Pre-fetch eligible rows + photo counts. We resolve everything in
       app-code so we can return a clean per-id breakdown of why each
       id was skipped (vs. an opaque single-row failure). */

    const submitted = [];
    const skipped   = [];
    const submittedRows = [];
    let vendorName = null;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
    const { rows: fetched } = await client.query(
        `SELECT p.*, v.is_active AS vendor_is_active, v.main_categories AS vendor_main_categories,
                (SELECT COUNT(*)::int FROM vendors.product_photos
                  WHERE product_id = p.id) AS photo_count,
                v.vendor_name
           FROM vendors.products p
           JOIN vendors.accounts v ON v.id = p.vendor_id
          WHERE p.id = ANY($1::int[]) ORDER BY p.id FOR UPDATE OF p,v`,
        [ids],
    );
    const byId = new Map(fetched.map((r) => [r.id, r]));
        vendorName = fetched[0]?.vendor_name || null;

        for (const id of ids) {
            const row = byId.get(id);
            if (!row)                       { skipped.push({ id, reason: 'not_found' });      continue; }
            if (row.vendor_id !== vendorId) { skipped.push({ id, reason: 'wrong_vendor' });   continue; }
            if (!['draft','rejected'].includes(row.status))
                                            { skipped.push({ id, reason: 'invalid_status' }); continue; }
            try { assertProductData(row); } catch (error) { skipped.push({id,reason:'invalid_product',message:error.message}); continue; }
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
    assertStaffProductRole(actor);
    const id = productIdValue(productId);
    if (!Number.isFinite(id) || id <= 0) throw fail(400, 'Invalid product id.');

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const existing = await lockedProductTx(client, id);
        if (!existing) throw fail(404, 'Product not found.');
        if (existing.status !== 'submitted')
            throw fail(409, `Cannot approve a product in "${STATUS_DISPLAY[existing.status]}" status.`);

        assertProductData(existing);
        const reviewerType = actor?.account_type === 'admin' ? 'admin' : 'employee';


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
    assertStaffProductRole(actor);
    const ids = productIdList(productIds);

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
        await lockCapacityTx(client);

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
                    AND p.stock_pcs >= 0 AND p.gross_weight > 0 AND p.net_weight > 0 AND p.net_weight <= p.gross_weight
                    AND (p.master_category <> 'diamond-jewellery' OR p.diamond_carat > 0)
                    AND EXISTS (SELECT 1 FROM vendors.accounts v WHERE v.id=p.vendor_id AND v.is_active=TRUE
                                AND p.master_category=ANY(v.main_categories))
              RETURNING p.id, p.vendor_id
             )
             SELECT r.id,
                    u.vendor_id,
                    CASE
                        WHEN u.id IS NOT NULL THEN 'approved'
                        WHEN existing.id IS NULL THEN 'not_found'
                        WHEN existing.status='submitted' THEN 'invalid_product'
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
        broadcastBulkProductEvent(['staff:catalog'], 'product.bulk.approved', {
            byVendor,
            productIds: approved,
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
    assertStaffProductRole(actor);
    const id = productIdValue(productId);
    if (!Number.isFinite(id) || id <= 0) throw fail(400, 'Invalid product id.');
    const cleanReason = validateReason(reason, 'Rejection reason');

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const existing = await lockedProductTx(client, id);
        if (!existing) throw fail(404, 'Product not found.');
        if (existing.status !== 'submitted')
            throw fail(409, `Cannot reject a product in "${STATUS_DISPLAY[existing.status]}" status.`);

        const reviewerType = actor?.account_type === 'admin' ? 'admin' : 'employee';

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

/** Bulk reject — shared reason for the entire batch.
 *
 *  Set-based, like bulk approve and bulk delete (W5-05): after the capacity
 *  gate, one locking read classifies the selection, one UPDATE (still
 *  predicated on status='submitted') rejects every eligible product and one
 *  INSERT writes their history rows — a bounded number of queries however
 *  large the selection, so a frozen "all matching" snapshot (up to
 *  APPROVAL_BULK_LIMIT) can be rejected too. */
export const bulkRejectVendorProducts = async (productIds, { reason, actor }) => {
    assertStaffProductRole(actor, APPROVAL_ROLES);
    const ids = productIdList(productIds);
    if (!ids.length) throw fail(422, 'At least one product id is required.');
    const cleanReason = validateReason(reason, 'Rejection reason');

    const reviewerType = actor?.account_type === 'admin' ? 'admin' : 'employee';

    const rejected = [];
    const skipped  = [];
    const byVendor = new Map();

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const { rows: fetched } = await client.query(
            `SELECT id, vendor_id, status FROM vendors.products WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`,
            [ids],
        );
        const byId = new Map(fetched.map((r) => [Number(r.id), r]));
        const eligible = [];
        for (const id of ids) {
            const row = byId.get(id);
            if (!row)                       { skipped.push({ id, reason: 'not_found' });      continue; }
            if (row.status !== 'submitted') { skipped.push({ id, reason: 'invalid_status' }); continue; }
            eligible.push(id);
        }

        if (eligible.length) {
            const { rows: updated } = await client.query(
                `UPDATE vendors.products SET
                     status='rejected', review_reason=$2, status_reason=$2,
                     reviewed_at=NOW(), reviewed_by_type=$3, reviewed_by_id=$4, updated_at=NOW()
                  WHERE id = ANY($1::int[]) AND status='submitted'
              RETURNING id, vendor_id`,
                [eligible, cleanReason, reviewerType, actor?.sub || null],
            );
            const vendorOf = new Map(updated.map((row) => [Number(row.id), Number(row.vendor_id)]));
            for (const id of eligible) {
                if (!vendorOf.has(id)) { skipped.push({ id, reason: 'invalid_status' }); continue; }
                rejected.push(id);
                const vendorId = vendorOf.get(id);
                const list = byVendor.get(vendorId) || [];
                list.push(id);
                byVendor.set(vendorId, list);
            }
            if (rejected.length) {
                await client.query(
                    `INSERT INTO vendors.product_status_history
                         (product_id, event_type, from_status, to_status,
                          actor_type, actor_id, actor_name, actor_role,
                          reason, metadata_json)
                     SELECT input.id, 'rejected', 'submitted', 'rejected',
                            $2, $3, $4, $5, $6, $7::jsonb
                       FROM unnest($1::int[]) AS input(id)`,
                    [
                        rejected,
                        actor?.account_type || 'system',
                        actor?.sub          || null,
                        actor?.full_name    || null,
                        actor?.role         || null,
                        cleanReason,
                        JSON.stringify({ bulk: true }),
                    ],
                );
            }
        }
        await client.query('COMMIT');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }

    if (rejected.length) {
        broadcastBulkProductEvent(['staff:approval'], 'product.bulk.rejected', {
            byVendor,
            productIds: rejected,
            reason: cleanReason,
        });
    }
    return { rejected, skipped };
};

/* ─── UNPUBLISH (vendor) ────────────────────────────────────────────── */

/**
 * Vendor pulls an approved product back to draft (e.g. to update photos
 * or specs). Only allowed when it is NOT inside an active order.
 */
export const unpublishVendorProduct = async (id, { vendorId, actor } = {}) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const existing = await lockedProductTx(client, id, { vendorId });
        if (!existing) throw fail(404, 'Product not found.');
        if (existing.status === 'draft') { await client.query('COMMIT'); return existing; }
        if (!['approved','submitted','under_review','rejected'].includes(existing.status))
            throw fail(409, 'A cancelled or ordered product cannot be moved back to draft.');
        await assertNotInActiveOrder(client, id);

        const fromStatus = existing.status;

        const { rows } = await client.query(
            `UPDATE vendors.products SET
                 status='draft',
                 status_reason=NULL,
                 review_reason=NULL,
                 updated_at=NOW()
              WHERE id=$1 AND vendor_id=$2
          RETURNING *`,
            [id, vendorId],
        );
        if (!rows.length) {
            await client.query('ROLLBACK');
            throw fail(404, 'Product not found.');
        }
        await insertProductHistory(client, {
            productId: id,
            eventType: 'unpublished',
            fromStatus,
            toStatus:   'draft',
            actor:     actor || { account_type: 'vendor', sub: vendorId, role: 'vendor' },
        });
        await client.query('COMMIT');

        broadcastEvent([`vendor:${rows[0].vendor_id}`, 'staff:catalog'], {
            type:    'product.unpublished',
            payload: {
                product_id:  rows[0].id,
                vendor_id:   rows[0].vendor_id,
                name:        rows[0].name,
                vendor_tag_id: rows[0].vendor_tag_id,
            },
        });
        return decorate(rows[0], existing.photos, { audience: 'vendor' });
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }
};

/* ─── DELETE (staff, soft) ──────────────────────────────────────────── */

/* One predicate for "this order line still blocks removing its product":
   the order is still open, or a commitment still expects pieces, or a
   completed order has no commitment proving its pieces arrived — unless a
   reviewer disposed that line outside capacity or as represented in stock
   (OQ-07, W8-01: legacyLineDisposedSql), which closes its obligation. A
   completed order of a warehouse (core.branches.sells = FALSE, its own or
   attributed showroom) never gets a commitment by design (owner rule
   1-Oct-2026), so its completion closes the line here; an open warehouse
   order still blocks. Both the
   single-product guard and the grouped selection query use this text, so
   the preview and the delete can never disagree. Needs `oi` and `o`. */
const ACTIVE_ORDER_LINE_PREDICATE = `(o.status NOT IN ('cancelled_by_manager','rejected_by_vendor','rejected_by_approver','completed')
                 OR EXISTS (SELECT 1 FROM inventory.order_commitments c WHERE c.order_line_id=oi.id
                            AND c.committed_pcs>c.cancelled_pcs+c.reflected_pcs)
                 OR (o.status='completed' AND NOT EXISTS
                     (SELECT 1 FROM inventory.order_commitments c WHERE c.order_line_id=oi.id)
                     AND NOT ${legacyLineDisposedSql('o.id', 'oi.id')}
                     AND NOT ${warehouseBranchSql(orderCountsForBranchSql('o'))}))`;

/** Completed headers still block removal until their incoming obligation is proven closed. */
const assertNotInActiveOrder = async (client, productId) => {
    const { rows } = await client.query(
        `SELECT o.id, o.order_no, o.status
           FROM vendors.order_items oi
           JOIN vendors.orders o ON o.id = oi.order_id
          WHERE oi.product_id = $1
            AND ${ACTIVE_ORDER_LINE_PREDICATE}
          LIMIT 1`,
        [productId],
    );
    if (rows.length) {
        throw fail(409, `Product is linked to an active or unreceived order ${rows[0].order_no}. Resolve its remaining receipt or cancellation before removal.`);
    }
};

/**
 * Admin soft-deletes a product → status='cancelled' with a required
 * reason. Hard-blocks if the product is inside an active order
 * (anything not cancelled / rejected / completed).
 */
export const deleteVendorProductByStaff = async (productId, { reason, actor }) => {
    assertStaffProductRole(actor, new Set(['super_admin','admin']));
    const id = productIdValue(productId);
    if (!Number.isFinite(id) || id <= 0) throw fail(400, 'Invalid product id.');
    const cleanReason = validateReason(reason, 'Deletion reason');

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const existing = await lockedProductTx(client, id);
        if (!existing) throw fail(404, 'Product not found.');
        if (existing.status === 'cancelled')
            throw fail(409, 'Product is already cancelled.');

        const fromStatus = existing.status;

        await assertNotInActiveOrder(client, id);
        const { rows } = await client.query(
            `UPDATE vendors.products SET
                 status='cancelled',
                 status_reason=$2,
                 review_reason=$2,
                 updated_at=NOW()
              WHERE id=$1
          RETURNING *`,
            [id, cleanReason],
        );
        await insertProductHistory(client, {
            productId: id,
            eventType: 'deleted_by_staff',
            fromStatus,
            toStatus:   'cancelled',
            actor,
            reason:     cleanReason,
        });
        await client.query('COMMIT');

        broadcastEvent([`vendor:${rows[0].vendor_id}`, 'staff:approval', 'staff:catalog'], {
            type:    'product.deleted_by_staff',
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

/* Staff removal eligibility for a set of products, in request order.
     eligible   { id, name, vendor_tag_id, status, vendor_id, vendor_name }
     ineligible { id, reason: 'not_found' }
                { id, name, vendor_tag_id, status, vendor_id, vendor_name,
                  reason: 'already_cancelled' }
                { id, name, vendor_tag_id, status, vendor_id, vendor_name,
                  reason: 'active_or_unreceived_order', order_no, order_nos }
   ONE statement: the requested ids, their products and every blocking order
   grouped per product (order_items ⋈ orders with the commitment predicate of
   assertNotInActiveOrder). Inside a transaction pass its client, after the
   rows are locked, so the answer is the one the delete acts on. */
const STAFF_DELETE_ELIGIBILITY_SQL = `
    WITH requested AS (
        SELECT id, MIN(ord) AS ord
          FROM unnest($1::int[]) WITH ORDINALITY AS input(id, ord)
         GROUP BY id
    ),
    blockers AS (
        SELECT oi.product_id,
               array_agg(DISTINCT o.order_no ORDER BY o.order_no) AS order_nos
          FROM vendors.order_items oi
          JOIN vendors.orders o ON o.id = oi.order_id
         WHERE oi.product_id = ANY($1::int[])
           AND ${ACTIVE_ORDER_LINE_PREDICATE}
         GROUP BY oi.product_id
    )
    SELECT r.id, p.id AS product_id, p.name, p.vendor_tag_id, p.status, p.vendor_id,
           v.vendor_name, b.order_nos
      FROM requested r
      LEFT JOIN vendors.products p ON p.id = r.id
      LEFT JOIN vendors.accounts v ON v.id = p.vendor_id
      LEFT JOIN blockers b ON b.product_id = r.id
     ORDER BY r.ord`;

const classifyStaffDeleteRows = (rows) => {
    const eligible = [];
    const ineligible = [];
    for (const row of rows) {
        const id = Number(row.id);
        if (row.product_id == null) { ineligible.push({ id, reason: 'not_found' }); continue; }
        const item = {
            id,
            name:          row.name,
            vendor_tag_id: row.vendor_tag_id,
            status:        row.status,
            vendor_id:     row.vendor_id == null ? null : Number(row.vendor_id),
            vendor_name:   row.vendor_name ?? null,
        };
        if (row.status === 'cancelled') { ineligible.push({ ...item, reason: 'already_cancelled' }); continue; }
        const orderNos = Array.isArray(row.order_nos) ? row.order_nos.filter(Boolean) : [];
        if (orderNos.length) {
            ineligible.push({ ...item, reason: 'active_or_unreceived_order', order_no: orderNos[0], order_nos: orderNos });
            continue;
        }
        eligible.push(item);
    }
    return { eligible, ineligible };
};

/**
 * Preview a staff delete: which selected products can be removed now and
 * why the others cannot (every blocking order number, not just the first).
 * Read-only; the delete revalidates under the capacity gate and row locks.
 */
export const resolveStaffDeleteSelection = async (productIds, { actor } = {}) => {
    assertStaffProductRole(actor, new Set(['super_admin','admin']));
    const ids = productIdList(productIds);
    const { rows } = await pool.query(STAFF_DELETE_ELIGIBILITY_SQL, [ids]);
    const { eligible, ineligible } = classifyStaffDeleteRows(rows);
    return {
        requested:  ids.length,
        eligible,
        ineligible,
        checkedAt:  new Date().toISOString(),
    };
};

export const STAFF_DELETE_MODES = Object.freeze(['all_or_nothing', 'skip_ineligible']);

/** Bulk soft-delete with a shared reason.
 *
 *  mode 'all_or_nothing' (default): any ineligible product — not found,
 *    already cancelled, or on an active / unreceived order — rejects the
 *    whole batch with 409 and details.ineligible listing EVERY blocker.
 *    Nothing changes.
 *  mode 'skip_ineligible': eligible products are cancelled; the rest come
 *    back in `skipped` with their reason and blocking order numbers.
 *
 *  Eligibility is decided after the capacity gate and the row locks, in one
 *  grouped query, and applied with one set-based UPDATE and one history
 *  INSERT, so a large frozen selection costs a bounded number of queries. */
export const bulkDeleteVendorProductsByStaff = async (productIds, { reason, actor, mode = 'all_or_nothing' } = {}) => {
    assertStaffProductRole(actor, new Set(['super_admin','admin']));
    const deleteMode = mode == null || mode === '' ? 'all_or_nothing' : mode;
    if (!STAFF_DELETE_MODES.includes(deleteMode)) {
        throw fail(400, `mode must be one of: ${STAFF_DELETE_MODES.join(', ')}.`);
    }
    const ids = productIdList(productIds);
    const cleanReason = validateReason(reason, 'Deletion reason');

    const deleted = [];
    let skipped = [];
    const byVendor = new Map();

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        await client.query(
            `SELECT id FROM vendors.products WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`,
            [ids],
        );
        const { rows } = await client.query(STAFF_DELETE_ELIGIBILITY_SQL, [ids]);
        const { eligible, ineligible } = classifyStaffDeleteRows(rows);

        if (deleteMode === 'all_or_nothing' && ineligible.length) {
            const blocked = ineligible.filter((item) => item.reason === 'active_or_unreceived_order').length;
            throw Object.assign(
                fail(409, blocked
                    ? `${blocked} of ${ids.length} selected products are linked to active or unreceived orders. Nothing was deleted.`
                    : `${ineligible.length} of ${ids.length} selected products cannot be deleted. Nothing was deleted.`),
                { code: 'DELETE_SELECTION_INELIGIBLE', details: { ineligible } },
            );
        }
        skipped = ineligible.map(({ id, reason: skipReason, name, vendor_tag_id: tag, order_no: orderNo, order_nos: orderNos }) => ({
            id,
            reason: skipReason,
            ...(name !== undefined ? { name, vendor_tag_id: tag } : {}),
            ...(orderNo ? { order_no: orderNo, order_nos: orderNos } : {}),
        }));

        if (eligible.length) {
            const fromStatus = new Map(eligible.map((item) => [item.id, item.status]));
            const { rows: updated } = await client.query(
                `UPDATE vendors.products SET
                     status='cancelled', status_reason=$2, review_reason=$2, updated_at=NOW()
                  WHERE id = ANY($1::int[]) AND status <> 'cancelled'
              RETURNING id, vendor_id`,
                [eligible.map((item) => item.id), cleanReason],
            );
            const updatedIds = new Set(updated.map((row) => Number(row.id)));
            const vendorOf = new Map(updated.map((row) => [Number(row.id), Number(row.vendor_id)]));
            for (const item of eligible) {
                if (!updatedIds.has(item.id)) { skipped.push({ id: item.id, reason: 'already_cancelled' }); continue; }
                deleted.push(item.id);
                const vendorId = vendorOf.get(item.id);
                const list = byVendor.get(vendorId) || [];
                list.push(item.id);
                byVendor.set(vendorId, list);
            }
            if (deleted.length) {
                await client.query(
                    `INSERT INTO vendors.product_status_history
                         (product_id, event_type, from_status, to_status,
                          actor_type, actor_id, actor_name, actor_role,
                          reason, metadata_json)
                     SELECT input.id, 'deleted_by_staff', input.from_status, 'cancelled',
                            $3, $4, $5, $6, $7, $8::jsonb
                       FROM unnest($1::int[], $2::text[]) AS input(id, from_status)`,
                    [
                        deleted,
                        deleted.map((id) => fromStatus.get(id)),
                        actor?.account_type || 'system',
                        actor?.sub          || null,
                        actor?.full_name    || null,
                        actor?.role         || null,
                        cleanReason,
                        JSON.stringify({ bulk: true, mode: deleteMode }),
                    ],
                );
            }
        }
        await client.query('COMMIT');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }

    if (deleted.length) {
        broadcastBulkProductEvent(['staff:approval', 'staff:catalog'], 'product.bulk.deleted', {
            byVendor,
            productIds: deleted,
            reason: cleanReason,
        });
    }
    return { mode: deleteMode, requested: ids.length, deleted, skipped };
};

/* ─── HISTORY READ ──────────────────────────────────────────────────── */

/**
 * Return the audit trail for a product (DESC by created_at). A vendor
 * may only read their own products at any status; another vendor's product
 * is 404 'Product not found.', exactly like a missing id, so ids cannot be
 * probed. Approval roles may read any product; other staff roles only
 * products inside their status whitelist (the same rule as the detail
 * endpoint) — anything else is 404, so rejection reasons of draft or
 * rejected products cannot be read by guessing ids.
 *
 * Returns: [{ id, event_type, from_status, to_status,
 *             actor_type, actor_id, actor_name, actor_role,
 *             reason, metadata, created_at }]
 */
export const getProductHistory = async (productId, { user }) => {
    const id = Number(productId);
    if (!Number.isFinite(id) || id <= 0) throw fail(400, 'Invalid product id.');

    const isVendor = user?.account_type === 'vendor';
    const whitelist = isVendor ? null : staffStatusWhitelist(user?.role);
    const { rows: pRows } = await pool.query(
        `SELECT id, vendor_id FROM vendors.products
          WHERE id = $1
            AND ($2::text[] IS NULL OR status = ANY($2::text[]))
          LIMIT 1`,
        [id, whitelist],
    );
    /* Missing, outside the staff whitelist, or another vendor's product:
       all three answer the same 404, so a vendor cannot tell whether an id
       exists. */
    if (!pRows.length) throw fail(404, 'Product not found.');
    if (isVendor && pRows[0].vendor_id !== user?.sub) throw fail(404, 'Product not found.');

    const { rows } = await pool.query(
        `SELECT id, event_type, from_status, to_status,
                actor_type, actor_id, actor_name, actor_role,
                reason, metadata_json AS metadata, created_at
           FROM vendors.product_status_history
          WHERE product_id = $1
          ORDER BY created_at DESC, id DESC`,
        [id],
    );
    return rows;
};

/* ─── VENDOR DRAFT DELETE (existing) ────────────────────────────────── */

/** Vendor-side delete (HARD delete — only for drafts). */
export const cancelVendorProduct = async (id, { vendorId }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN'); await lockCapacityTx(client);
        const existing = await lockedProductTx(client, id, { vendorId });
        if (existing.status !== 'draft') throw fail(409, 'Only draft products can be deleted.');
        await assertNotInActiveOrder(client,id);
        const linked = await client.query(`SELECT EXISTS (SELECT 1 FROM vendors.order_items WHERE product_id=$1)
            OR EXISTS (SELECT 1 FROM inventory.vendor_product_norm_mappings WHERE vendor_product_id=$1) AS linked`, [id]);
        if (linked.rows[0]?.linked) throw fail(409, 'This product has order or reviewed mapping history. Ask an administrator to deactivate it instead of deleting its history.');
        await client.query(`DELETE FROM vendors.products WHERE id=$1 AND vendor_id=$2 AND status='draft'`, [id,vendorId]);
        await client.query('COMMIT');
    } catch (err) { await client.query('ROLLBACK'); throw err; }
    finally { client.release(); }
    await deleteVendorProductDir(vendorId, id);
    return { ok: true };
};

/* ─── VENDOR DRAFT DELETE (multi / all eligible) ────────────────────── */

export const VENDOR_DRAFT_DELETE_LIMIT = 500;

const vendorIdValue = (vendorId) => {
    const id = Number(vendorId);
    if (!Number.isSafeInteger(id) || id <= 0) throw fail(403, 'This endpoint is for vendors only.');
    return id;
};

const draftIdList = (values) => {
    if (!Array.isArray(values) || !values.length) throw fail(422, 'At least one product id is required.');
    if (values.length > VENDOR_DRAFT_DELETE_LIMIT) {
        throw fail(422, `Cannot delete more than ${VENDOR_DRAFT_DELETE_LIMIT} drafts at once.`);
    }
    return [...new Set(values.map(productIdValue))];
};

/**
 * "Select all drafts in this tab": the vendor's own draft ids across EVERY
 * page of the current search / category filter (the list itself is fixed at
 * 15 per page). Capped at the delete limit; `total` is the full match count
 * so the page can say when the selection is not everything.
 */
export const resolveVendorDraftSelection = async ({ vendorId, q = '', master_category = '' } = {}) => {
    const owner = vendorIdValue(vendorId);
    if (typeof q !== 'string') throw fail(400, 'q must be a string.');
    const params = [owner];
    const where = [`p.vendor_id = $1`, `p.status = 'draft'`];
    const search = q.trim();
    if (search) {
        params.push(`%${search}%`);
        where.push(`(p.name ILIKE $${params.length} OR p.vendor_tag_id ILIKE $${params.length})`);
    }
    const categories = splitFilterValues(master_category);
    if (categories.length) {
        params.push(categories);
        where.push(`p.master_category = ANY($${params.length})`);
    }
    const { rows } = await pool.query(
        `SELECT p.id, p.name, p.vendor_tag_id, COUNT(*) OVER ()::int AS total
           FROM vendors.products p
          WHERE ${where.join(' AND ')}
          ORDER BY p.created_at DESC, p.id DESC
          LIMIT $${params.length + 1}`,
        [...params, VENDOR_DRAFT_DELETE_LIMIT],
    );
    return {
        products:   rows.map((row) => ({ id: Number(row.id), name: row.name, vendor_tag_id: row.vendor_tag_id })),
        total:      rows.length ? Number(rows[0].total) : 0,
        limit:      VENDOR_DRAFT_DELETE_LIMIT,
        resolvedAt: new Date().toISOString(),
    };
};

/**
 * Vendor deletes several of its own wrong draft uploads (HARD delete, like
 * cancelVendorProduct). Every id is decided under the capacity gate and the
 * locked rows; nothing is guessed from the client:
 *   not_found    no such product for THIS vendor — another vendor's id is
 *                indistinguishable from a missing one
 *   not_draft    the product has moved on (submitted, approved, …)
 *   has_history  an order line or a reviewed norm mapping references it;
 *                that history is kept, so the draft is kept too
 * Eligible drafts are deleted in one statement. Photo folders are removed
 * after COMMIT; the vendor's own channel hears product.bulk.draft_deleted.
 * Returns { deleted: [ids], skipped: [{ id, reason, name?, vendor_tag_id? }] }.
 */
export const bulkDeleteVendorDrafts = async (productIds, { vendorId } = {}) => {
    const owner = vendorIdValue(vendorId);
    const ids = draftIdList(productIds);
    const deleted = [];
    const skipped = [];

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const account = await client.query(
            `SELECT is_active FROM vendors.accounts WHERE id = $1 FOR UPDATE`,
            [owner],
        );
        if (account.rows[0]?.is_active !== true) throw fail(409, 'Vendor account is inactive.');
        const { rows: locked } = await client.query(
            `SELECT p.id, p.status, p.name, p.vendor_tag_id,
                    (EXISTS (SELECT 1 FROM vendors.order_items oi WHERE oi.product_id = p.id)
                     OR EXISTS (SELECT 1 FROM inventory.vendor_product_norm_mappings m
                                 WHERE m.vendor_product_id = p.id)) AS has_history
               FROM vendors.products p
              WHERE p.id = ANY($1::int[]) AND p.vendor_id = $2
              ORDER BY p.id
                FOR UPDATE OF p`,
            [ids, owner],
        );
        const byId = new Map(locked.map((row) => [Number(row.id), row]));
        const eligible = [];
        for (const id of ids) {
            const row = byId.get(id);
            if (!row) { skipped.push({ id, reason: 'not_found' }); continue; }
            const own = { name: row.name, vendor_tag_id: row.vendor_tag_id };
            if (row.status !== 'draft') { skipped.push({ id, reason: 'not_draft', status: row.status, ...own }); continue; }
            if (row.has_history) { skipped.push({ id, reason: 'has_history', ...own }); continue; }
            eligible.push(id);
        }
        if (eligible.length) {
            const { rows: removed } = await client.query(
                `DELETE FROM vendors.products
                  WHERE id = ANY($1::int[]) AND vendor_id = $2 AND status = 'draft'
              RETURNING id`,
                [eligible, owner],
            );
            const removedIds = new Set(removed.map((row) => Number(row.id)));
            for (const id of eligible) {
                if (removedIds.has(id)) deleted.push(id);
                else skipped.push({ id, reason: 'not_draft', ...{ name: byId.get(id).name, vendor_tag_id: byId.get(id).vendor_tag_id } });
            }
        }
        await client.query('COMMIT');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }

    for (const id of deleted) await deleteVendorProductDir(owner, id);
    if (deleted.length) {
        broadcastEvent([`vendor:${owner}`], {
            type:    'product.bulk.draft_deleted',
            payload: { vendor_id: owner, count: deleted.length, product_ids: [...deleted] },
        });
    }
    return { deleted, skipped };
};

/* ─── PHOTOS ────────────────────────────────────────────────────────── */

/* One query behind every photo serve route. Status and owner predicates live
   in SQL, so a photo the viewer may not see is simply not found (404) —
   never "forbidden", which would confirm the id exists. */
const findProductPhotoRow = async (photoId, { statuses = null, vendorId = null } = {}) => {
    const id = parsePhotoId(photoId);
    if (id === null) return null;
    const { rows } = await pool.query(
        `SELECT pp.id, pp.file_data, pp.mime_type, pp.file_path
           FROM vendors.product_photos pp
           JOIN vendors.products p ON p.id = pp.product_id
          WHERE pp.id = $1
            AND ($2::text[] IS NULL OR p.status = ANY($2::text[]))
            AND ($3::int IS NULL OR p.vendor_id = $3::int)
          LIMIT 1`,
        [id, statuses, vendorId],
    );
    return rows[0] || null;
};

/** No sign-in: only photos of approved or ordered products. */
export const findPublicProductPhoto = (photoId) =>
    findProductPhotoRow(photoId, { statuses: [...PUBLIC_PHOTO_STATUSES] });

/** Staff: approval roles see every status; other roles their status whitelist. */
export const findStaffProductPhoto = (photoId, { actorRole = null } = {}) =>
    findProductPhotoRow(photoId, { statuses: staffStatusWhitelist(actorRole) });

/** Vendor: only photos of the vendor's own products, any status. */
export const findVendorProductPhoto = async (photoId, { vendorId } = {}) => {
    const owner = parsePhotoId(vendorId);
    if (owner === null) return null;              // never an unscoped read
    return findProductPhotoRow(photoId, { vendorId: owner });
};

/** A photo behind a verified signed link (verifyPrivatePhotoSignature). The
 *  link was issued only inside a response allowed to show this photo, so no
 *  status or owner predicate is re-applied. Never call it unverified. */
export const findSignedLinkProductPhoto = (photoId) => findProductPhotoRow(photoId);

/** Legacy on-disk photo vendor-products/<vendorId>/<productId>/…: an approved
 *  or ordered product of that vendor. The legacy mounts no longer serve on
 *  this alone (OQ-17): they need a signed link, see findPublicUploadPhotoId. */
export const isPublicUploadProduct = async ({ vendorId, productId } = {}) => {
    const vendor = parsePhotoId(vendorId);
    const product = parsePhotoId(productId);
    if (vendor === null || product === null) return false;
    const { rows } = await pool.query(
        `SELECT 1
           FROM vendors.products
          WHERE id = $1 AND vendor_id = $2 AND status = ANY($3::text[])
          LIMIT 1`,
        [product, vendor, [...PUBLIC_PHOTO_STATUSES]],
    );
    return rows.length > 0;
};

/** The photo id of the legacy on-disk upload at `rel` (its file_path under
 *  UPLOAD_ROOT) when it belongs to that vendor's approved or ordered product,
 *  else null. The /api/uploads and /uploads mounts verify the request's
 *  signed link against this id (OQ-17, U244), the same check the signed
 *  staff and vendor photo routes use. */
export const findPublicUploadPhotoId = async ({ rel, vendorId, productId } = {}) => {
    const vendor = parsePhotoId(vendorId);
    const product = parsePhotoId(productId);
    if (vendor === null || product === null || typeof rel !== 'string' || !rel) return null;
    const { rows } = await pool.query(
        `SELECT pp.id
           FROM vendors.product_photos pp
           JOIN vendors.products p ON p.id = pp.product_id
          WHERE pp.file_path = $1 AND p.id = $2 AND p.vendor_id = $3 AND p.status = ANY($4::text[])
          ORDER BY pp.id
          LIMIT 1`,
        [rel, product, vendor, [...PUBLIC_PHOTO_STATUSES]],
    );
    return rows[0] ? Number(rows[0].id) : null;
};

/** Insert a DB-backed photo row once, even when overlapping retries arrive. */
const insertVendorProductPhotoRow = async ({ productId, saved, sortOrder }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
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
        out.push({
            ...row,
            url: photoUrlForRow(row, { status: existing.status, audience: 'vendor' }),
            duplicate,
        });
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

    const gw = catalogNumber(row.gross_weight ?? row.gross ?? '');
    const nw = catalogNumber(row.net_weight   ?? row.net   ?? '');
    if (!Number.isFinite(gw) || gw <= 0) errors.push('Gross Weight must be a positive number.');
    if (!Number.isFinite(nw) || nw <= 0) errors.push('Net Weight must be a positive number.');
    if (Number.isFinite(gw) && Number.isFinite(nw) && nw > gw)
        errors.push('Net Weight cannot exceed Gross Weight.');

    const sp = catalogPieces(row.stock_pcs ?? row.stock_pieces ?? row.stock ?? row.pcs);
    if (!Number.isFinite(sp)) errors.push('Stock Pieces are required and must be a whole number from 0 to 2,147,483,647. Enter 0 when out of stock.');

    let dc = null, dColor = null, dClarity = null, dPcs = null, csCt = null;
    if (catNorm === 'diamond-jewellery') {
        dc = catalogNumber(row.diamond_carat ?? row.carat ?? '');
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
            const n = catalogPieces(dPcsRaw);
            if (!Number.isInteger(n) || n <= 0) errors.push('Diamond Pieces must be a positive whole number.');
            else dPcs = n;
        }
        const csCtRaw = row.color_stones_carat ?? row.color_stones ?? row.colour_stones_carat ?? '';
        if (String(csCtRaw).trim() !== '') {
            const n = catalogNumber(csCtRaw);
            if (!Number.isFinite(n) || n <= 0) errors.push('Color Stones Carat must be a positive number.');
            else csCt = n;
        }
    }

    let stoneWt = null;
    if (catNorm === 'pjws') {
        const swRaw = row.stone_weight ?? row.stone ?? '';
        if (String(swRaw).trim() !== '') {
            const n = catalogNumber(swRaw);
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

export const bulkInsertVendorProducts = async (rows, { vendorId, fileName, dryRun = false }) => {
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw fail(422, 'Upload rows must be records.');
    if (rows.length > APPROVAL_BULK_LIMIT) throw fail(422, `Upload at most ${APPROVAL_BULK_LIMIT} rows at a time.`);
    const result = {
        totalRows: rows.length,
        successRows: 0,
        failedRows: 0,
        errors: [],
        dryRun,
        importedProductIds: [],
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
        const rowNum = Number.isSafeInteger(row.__sourceRow) && row.__sourceRow >= 2 ? row.__sourceRow : i + 2;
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
        await lockCapacityTx(client);
        const currentCategories = await fetchVendorMainCategories(vendorId, client);
        const currentProducts = await client.query('SELECT vendor_tag_id FROM vendors.products WHERE vendor_id=$1', [vendorId]);
        const currentTags = new Set(currentProducts.rows.map(row => String(row.vendor_tag_id).trim().toLowerCase()));
        for (const { data, rowNum } of validatedWithRow) {
            if (!currentCategories.includes(data.master_category) || currentTags.has(data.vendor_tag_id.toLowerCase())) {
                result.errors.push({row:rowNum,message:currentTags.has(data.vendor_tag_id.toLowerCase())
                    ? 'Design Code already exists in your account. The existing product was kept.' : 'Vendor category assignment changed. Refresh before importing.'});
                result.failedRows += 1; continue;
            }
            await client.query('SAVEPOINT vendor_import_row');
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
                        catalogPieces(data.stock_pcs),
                        data.diamond_color, data.diamond_clarity,
                        data.diamond_pcs, data.stone_weight,
                        data.color_stones_carat,
                    ],
                );
                await insertProductHistory(client, {productId:inserted.rows[0].id,eventType:'created',toStatus:'draft',
                    actor:{account_type:'vendor',sub:vendorId,role:'vendor'},metadata:{bulk:true,source_row:rowNum}});
                await client.query('RELEASE SAVEPOINT vendor_import_row');
                currentTags.add(data.vendor_tag_id.toLowerCase());
                result.importedProductIds.push(inserted.rows[0].id);
                result.successRows += 1;
            } catch (err) {
                await client.query('ROLLBACK TO SAVEPOINT vendor_import_row');
                await client.query('RELEASE SAVEPOINT vendor_import_row');
                if (!['23505','23514','22003','22001'].includes(err?.code)) throw err;
                result.errors.push({ row:rowNum, message:err.code==='23505'
                    ? 'Design Code already exists in your account. The existing product was kept.'
                    : 'Row values exceed the catalog field limits or do not meet its constraints. Correct this row and retry.' });
                result.failedRows += 1;
            }
        }
        const log = await client.query(
            `INSERT INTO vendors.bulk_upload_logs
                 (vendor_id, file_name, total_rows, success_rows, failed_rows, errors_json)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id`,
            [vendorId, String(fileName || 'upload').slice(0, 250),
             result.totalRows, result.successRows, result.failedRows,
             JSON.stringify(result.errors)],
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
