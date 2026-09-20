/* ───────────────────────────────────────────────────────────────────────
   Vendor service — CRUD for vendors.accounts.

   Modelled on user.service.js: bcrypt password hashing, schema-qualified
   inserts, schema-aware DML via search_path. Password hashes are NEVER
   returned to clients — controllers use serializeVendor() to strip.

   Account governance (W2-06; owner decision OQ-17, 14-Sep-2026):
     - Only VENDOR_ACCOUNT_ROLES create vendors or change any vendor field,
       including the sign-in credentials (password, email), categories and
       status. The service enforces this itself, so a route or a future
       caller cannot bypass it.
     - Every write runs in one transaction: capacity gate, the account row
       FOR UPDATE, the change, and an audit.stock_order_events row with the
       non-secret before/after. A password is recorded only as
       `password_changed: true`.
     - A new password, a new email, changed categories or a deactivation
       bump session_version, so every token issued before the change is
       rejected by resolveSession. Reactivation never revives them.
     - Deactivation needs a reason. Open vendor orders and live advance
       fulfilments are listed back with 409 until the actor acknowledges
       them by id. An acknowledgement covers only the ids it names, so work
       that opened after the actor's review is listed back again rather than
       deactivated past. They are never cancelled here; they stay open for
       receipt.
     - Contact details (email, mobile) are returned only to
       VENDOR_CONTACT_ROLES, the same roles that may export the list.
   ─────────────────────────────────────────────────────────────────── */

import bcrypt from 'bcryptjs';
import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { appendReportInfoSheet, exportNumericId } from '../utils/exportMeta.js';
import { MAIN_CATEGORIES } from './masterProductNames.service.js';
import { lockCapacityTx, writeStockOrderEventTx } from './orderCapacity.service.js';

/* OQ-17: "Only admin and inventory manage vendor accounts." super_admin is
   the role above admin. Sign-in credentials, categories and status are part
   of managing the account, so the credential set is the same set. */
export const VENDOR_ACCOUNT_ROLES = Object.freeze(['super_admin', 'admin', 'inventory']);
export const VENDOR_CREDENTIAL_ROLES = VENDOR_ACCOUNT_ROLES;
/* Who sees vendor email and mobile. Kept equal to EXPORT_ROLES.vendors in
   middleware/exportPolicy.js, the roles of the vendor list screen and its
   XLSX export (export rights = view rights, OQ-17); exportPolicy.test.js
   checks the two stay equal, because exportVendorsXlsx writes contacts. */
export const VENDOR_CONTACT_ROLES = Object.freeze(['super_admin', 'admin', 'inventory']);
/* Read-only list/detail access (contacts omitted outside VENDOR_CONTACT_ROLES). */
export const VENDOR_READ_ROLES = Object.freeze(['super_admin', 'admin', 'branch_manager', 'inventory']);

/* Vendor orders that still bind the vendor: awaiting approval, with the
   vendor, or confirmed. A completed order is open while any of its
   commitments still has pieces outstanding (commercially complete, not yet
   fully received). */
export const OPEN_VENDOR_ORDER_STATUSES = Object.freeze(['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor']);
/* Orders the vendor has dispatched (seventh-batch "Dispatched" step): the
   pieces are in transit and still an incoming commitment until a receipt is
   verified, so the order is open work whether or not commitment rows exist
   (W5-02 finding: the deactivation review could not see them). A separate
   list because it is not a step the vendor still has to take. */
export const IN_TRANSIT_VENDOR_ORDER_STATUSES = Object.freeze(['dispatched']);
/* Constant statuses as a SQL array literal (never user input). */
const sqlStatusList = (statuses) => `ARRAY[${statuses.map((status) => `'${status}'`).join(', ')}]::text[]`;
/* Advance-order fulfilments the vendor still has to act on or deliver. */
export const OPEN_FULFILMENT_STAGES = Object.freeze(['sent_to_vendor', 'confirmed_by_vendor', 'dispatched']);

const REASON_MIN = 3;
const REASON_MAX = 1000;
/* Upper bound on the reviewed ids one acknowledgement may carry. */
const ACKNOWLEDGED_IDS_MAX = 5000;

const EMAIL_RE  = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MOBILE_RE = /^\+?[0-9\s\-()]{8,20}$/;  // permissive: spaces, hyphens, +country allowed

/* Canonical main-category slugs sourced from masterProductNames.service
   so vendor.service and the rest of the catalog stay in sync. */
const CANONICAL_MAIN_CATEGORY_SLUGS = new Set(MAIN_CATEGORIES.map((c) => c.slug));
const MAIN_CATEGORY_LABELS = new Map(MAIN_CATEGORIES.map(({ slug, label }) => [slug, label]));
const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const IST_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
});
const IST_DATE_STAMP_FORMATTER = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
});

/**
 * Normalise an incoming main_categories payload to a clean string[].
 *
 * Accepts: undefined / null / [] / string[] of slugs.
 * Drops:   non-strings, unknown slugs (silently — logs a warning).
 * Returns: deduped, in canonical order. Empty array is valid (means
 *          "vendor not onboarded for any category yet").
 *
 * Returns null when the caller did not supply a value at all
 * (undefined) — used to distinguish "leave column alone" from
 * "set to empty" on UPDATE.
 */
const normaliseMainCategories = (raw) => {
    if (raw === undefined) return null;
    if (raw === null) return [];
    if (!Array.isArray(raw)) {
        throw Object.assign(new Error('main_categories must be an array of slugs.'), { status: 422 });
    }
    const cleaned = [];
    const dropped = [];
    for (const v of raw) {
        const s = String(v || '').trim().toLowerCase();
        if (!s) continue;
        if (CANONICAL_MAIN_CATEGORY_SLUGS.has(s)) {
            if (!cleaned.includes(s)) cleaned.push(s);
        } else {
            dropped.push(s);
        }
    }
    if (dropped.length) {
        console.warn('[vendor.service] dropping unknown main_categories slugs:', dropped);
    }
    /* Return in canonical order so DB rows are stable + diffable. */
    const canonical = MAIN_CATEGORIES.map((c) => c.slug).filter((s) => cleaned.includes(s));
    return canonical;
};

/** Strip password_hash before sending vendor row to client. */
export const serializeVendor = (v) => {
    if (!v) return null;
    const { password_hash: _pwd, ...rest } = v;
    return rest;
};

const validateVendorInput = (data, { isUpdate = false } = {}) => {
    const errors = [];
    if (!data.vendor_name || !String(data.vendor_name).trim())
        errors.push('Vendor Name is required.');
    if (!data.contact_person || !String(data.contact_person).trim())
        errors.push('Contact Person is required.');
    if (!data.email || !EMAIL_RE.test(String(data.email).trim()))
        errors.push('Valid Email is required.');
    if (!data.mobile || !MOBILE_RE.test(String(data.mobile).trim()))
        errors.push('Valid Mobile Number is required.');

    // Password is required on create; on update only if provided
    if (!isUpdate) {
        if (!data.password || String(data.password).length < 8)
            errors.push('Password must be at least 8 characters.');
    } else if (data.password) {
        if (String(data.password).length < 8)
            errors.push('Password must be at least 8 characters.');
    }
    if (data.password) {
        if (!/[A-Z]/.test(data.password)) errors.push('Password must include an uppercase letter.');
        if (!/[a-z]/.test(data.password)) errors.push('Password must include a lowercase letter.');
        if (!/[0-9]/.test(data.password)) errors.push('Password must include a number.');
    }
    return errors;
};

/** PG unique-violation (23505) → 409 with friendly message. */
const handleUniqueViolation = (err) => {
    if (err?.code !== '23505') return err;
    const detail = String(err.detail || '');
    if (detail.includes('(email)'))  return Object.assign(new Error('A vendor with this email already exists.'),  { status: 409 });
    if (detail.includes('(mobile)')) return Object.assign(new Error('A vendor with this mobile number already exists.'), { status: 409 });
    return Object.assign(new Error('Duplicate value not allowed.'), { status: 409 });
};

const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

/** True when this actor may see vendor email and mobile. Fails closed. */
export const canSeeVendorContacts = (actor) => VENDOR_CONTACT_ROLES.includes(actor?.role);

/* Staff accounts only; a vendor token never manages vendor accounts, even
   its own. Checked before any hashing or database work. */
const assertVendorAccountAdmin = (actor) => {
    if (!actor || !VENDOR_ACCOUNT_ROLES.includes(actor.role) || !['admin', 'employee'].includes(actor.account_type)) {
        throw httpError(403, 'Only an administrator or inventory user can change vendor accounts, sign-in, status or categories.', {
            code: 'VENDOR_ACCOUNT_PERMISSION_REQUIRED',
        });
    }
};

/* The approved capacity migration owns audit.stock_order_events and
   inventory.order_commitments. Without it a governed change cannot be
   audited, so the change is refused rather than made silently. */
const governanceSchemaError = (error) => {
    if (error?.code === '42P01' || error?.code === '42703') {
        return httpError(409, 'Vendor account controls are not configured. Ask an administrator to apply the approved capacity migration.', {
            code: 'ORDER_CAPACITY_NOT_CONFIGURED',
        });
    }
    return error;
};

const CONTACT_COLUMNS = `id, vendor_name, contact_person, email, mobile, is_active,
                main_categories,
                last_login_at, created_at, updated_at`;
const MASKED_COLUMNS = `id, vendor_name, contact_person, is_active,
                main_categories,
                last_login_at, created_at, updated_at`;
const vendorColumns = (includeContacts) => (includeContacts ? CONTACT_COLUMNS : MASKED_COLUMNS);

/* Non-secret fields recorded in the audit before/after. */
const AUDITED_FIELDS = Object.freeze(['vendor_name', 'contact_person', 'email', 'mobile', 'is_active', 'main_categories']);
/* A change to any of these ends the vendor's existing sessions. */
const SESSION_FIELDS = new Set(['email', 'main_categories']);

/* Categories compare as a set, exactly as resolveSession compares a vendor
   token's categories with the account's. A legacy row stored in another
   order is not a change, so saving it neither audits nor signs out. */
const categorySetKey = (value) => [...new Set((Array.isArray(value) ? value : [])
    .map((category) => String(category).trim()).filter(Boolean))].sort().join(',');

const sameFieldValue = (field, left, right) => {
    if (field === 'main_categories') return categorySetKey(left) === categorySetKey(right);
    if (field === 'email') return String(left ?? '').trim().toLowerCase() === String(right ?? '').trim().toLowerCase();
    if (field === 'is_active') return Boolean(left) === Boolean(right);
    return String(left ?? '') === String(right ?? '');
};

const pickFields = (row, fields) => Object.fromEntries(fields.map((field) => [field, row?.[field] ?? null]));

/**
 * Reason for a status change. Required (3-1000 characters after trimming)
 * when deactivating; optional but still bounded when reactivating.
 */
const normaliseStatusReason = (value, { required }) => {
    const text = value === undefined || value === null ? '' : String(value).trim();
    if (!text && !required) return null;
    if (text.length < REASON_MIN || text.length > REASON_MAX) {
        throw httpError(422, `Give a reason between ${REASON_MIN} and ${REASON_MAX} characters for ${required ? 'deactivating' : 'reactivating'} this vendor.`, {
            code: 'VENDOR_STATUS_REASON_REQUIRED',
        });
    }
    return text;
};

/**
 * Ids of the open orders or fulfilments the actor reviewed before
 * acknowledging. Absent means nothing was reviewed. Ids compare as text, so
 * an id sent back as a number or as a digit string matches either way.
 */
const normaliseAcknowledgedIds = (value, field) => {
    if (value === undefined || value === null) return new Set();
    const valid = Array.isArray(value)
        && value.length <= ACKNOWLEDGED_IDS_MAX
        && value.every((id) => (typeof id === 'number' || typeof id === 'string') && /^[1-9][0-9]{0,18}$/.test(String(id)));
    if (!valid) {
        throw httpError(422, `${field} must list the ids of the open work you reviewed.`, {
            code: 'VENDOR_STATUS_ACK_INVALID',
        });
    }
    return new Set(value.map(String));
};

const rollbackQuietly = async (client) => {
    try { await client.query('ROLLBACK'); } catch { /* the connection may already be gone */ }
};

/**
 * Keep the operational list and XLSX export on one filter definition.
 * Params deliberately contain only filter values; callers append paging
 * values when needed.
 */
const buildVendorFilters = ({
    q = '',
    is_active = '',
    main_categories = '',
} = {}, { includeContacts = true } = {}) => {
    const params = [];
    const where = [];

    if (q) {
        params.push(`%${q}%`);
        const p = `$${params.length}`;
        /* A role that cannot see contacts cannot search by them either:
           matching on a hidden email or mobile would reveal it one query
           at a time. */
        where.push(includeContacts
            ? `(vendor_name ILIKE ${p} OR contact_person ILIKE ${p} OR email ILIKE ${p} OR mobile ILIKE ${p})`
            : `(vendor_name ILIKE ${p} OR contact_person ILIKE ${p})`);
    }

    const actives = String(is_active || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (actives.length === 1) {
        params.push(actives[0] === 'true');
        where.push(`is_active = $${params.length}`);
    }

    const categories = String(main_categories || '')
        .split(',')
        .map((value) => value.trim().toLowerCase())
        .filter((value, index, values) => (
            CANONICAL_MAIN_CATEGORY_SLUGS.has(value) && values.indexOf(value) === index
        ));
    if (categories.length) {
        params.push(categories);
        where.push(`main_categories && $${params.length}::text[]`);
    }

    return {
        params,
        whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
    };
};

/**
 * Paginated vendor list.
 * Filters (all optional):
 *   q          — free text on vendor_name / contact_person / email / mobile
 *   is_active  — 'true' | 'false' | both/neither = no filter
 *   main_categories — comma-separated canonical slugs; matches any selected
 *
 * `actor` is req.user. Email and mobile are selected, searched and returned
 * only for VENDOR_CONTACT_ROLES; any other actor, or none, gets rows
 * without those keys.
 */
export const listVendors = async ({
    q = '', is_active = '', main_categories = '',
    limit = PAGINATION_PAGE_SIZE, offset = 0,
} = {}, actor = null) => {
    const includeContacts = canSeeVendorContacts(actor);
    const { params, whereSql } = buildVendorFilters({ q, is_active, main_categories }, { includeContacts });

    const countSql = `SELECT COUNT(*)::int AS total FROM vendors.accounts ${whereSql}`;
    const dataSql  = `
        SELECT ${vendorColumns(includeContacts)}
          FROM vendors.accounts
          ${whereSql}
         ORDER BY created_at DESC, id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;

    const [c, r] = await Promise.all([
        pool.query(countSql, params),
        pool.query(dataSql,  [...params, limit, offset]),
    ]);

    return { rows: r.rows, total: c.rows[0].total };
};

const safeSheetText = (value) => {
    const text = String(value ?? '');
    return /^[\u0000-\u0020]*[=+\-@]/.test(text) ? `'${text}` : text;
};

const istDateParts = (value) => {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return Object.fromEntries(
        IST_DATE_TIME_FORMATTER.formatToParts(date)
            .filter(({ type }) => type !== 'literal')
            .map(({ type, value: partValue }) => [type, partValue]),
    );
};

const formatIstDateStamp = (value) => {
    const date = value instanceof Date ? value : new Date(value);
    const parts = Object.fromEntries(
        IST_DATE_STAMP_FORMATTER.formatToParts(date)
            .filter(({ type }) => type !== 'literal')
            .map(({ type, value: partValue }) => [type, partValue]),
    );
    return `${parts.year}-${parts.month}-${parts.day}`;
};

const formatIstDateTime = (value) => {
    if (value === null || value === undefined || value === '') return '';
    const parts = istDateParts(value);
    if (!parts) return safeSheetText(value);
    return `${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}:${parts.second} IST`;
};

const formatMainCategoryLabels = (categories) => (
    (Array.isArray(categories) ? categories : [])
        .map((slug) => MAIN_CATEGORY_LABELS.get(slug) || slug)
        .filter(Boolean)
        .join(', ')
);

/**
 * Unpaginated XLSX export for the staff-created vendor master list.
 * Only explicitly selected non-secret columns are written. A 'Report info'
 * sheet comes first (SEC-19). Vendor ID is a number cell so the column
 * sorts 1, 2, 10 (owner decision U139); Mobile stays a text cell.
 */
export const exportVendorsXlsx = async ({
    q = '',
    is_active = '',
    main_categories = '',
} = {}, { generatedAt = new Date() } = {}) => {
    const { params, whereSql } = buildVendorFilters({ q, is_active, main_categories });
    const { rows } = await pool.query(
        `SELECT id, vendor_name, contact_person, email, mobile, is_active,
                main_categories, last_login_at, created_at, updated_at
           FROM vendors.accounts
           ${whereSql}
          ORDER BY created_at DESC, id DESC`,
        params,
    );

    const headers = [
        'Vendor ID',
        'Vendor Name',
        'Contact Person',
        'Email',
        'Mobile',
        'Main Categories',
        'Status',
        'Last Login',
        'Created At',
        'Updated At',
    ];
    const sheetRows = rows.map((row) => [
        /* A number cell, so the column sorts 1, 2, 10 (owner decision U139). */
        exportNumericId(row.id),
        safeSheetText(row.vendor_name),
        safeSheetText(row.contact_person),
        safeSheetText(row.email),
        safeSheetText(row.mobile),
        safeSheetText(formatMainCategoryLabels(row.main_categories)),
        row.is_active ? 'Active' : 'Inactive',
        formatIstDateTime(row.last_login_at),
        formatIstDateTime(row.created_at),
        formatIstDateTime(row.updated_at),
    ]);

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.aoa_to_sheet([headers, ...sheetRows]);
    worksheet['!cols'] = [
        { wch: 12 },
        { wch: 30 },
        { wch: 26 },
        { wch: 34 },
        { wch: 20 },
        { wch: 38 },
        { wch: 12 },
        { wch: 24 },
        { wch: 24 },
        { wch: 24 },
    ];
    worksheet['!autofilter'] = { ref: `A1:J${Math.max(1, sheetRows.length + 1)}` };
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Vendor List');

    /* The same normalisation buildVendorFilters applies, in words. */
    const search = String(q || '').trim();
    const actives = String(is_active || '').split(',').map((value) => value.trim()).filter(Boolean);
    const categories = String(main_categories || '').split(',')
        .map((value) => value.trim().toLowerCase())
        .filter((value, index, values) => CANONICAL_MAIN_CATEGORY_SLUGS.has(value) && values.indexOf(value) === index);
    appendReportInfoSheet(workbook, {
        title: 'Vendor List',
        generatedAt,
        scopeLabel: 'All vendor accounts (the vendor master is shared by every showroom)',
        dateBasis: 'No date filter. Last login, created and updated times are in IST.',
        asOf: [['Data as of', 'Live vendor master at the time of generation']],
        filters: [
            ['Showroom', 'Not applicable: vendor accounts are not showroom-specific'],
            ['Search', search || 'None'],
            ['Status', actives.length === 1 ? (actives[0] === 'true' ? 'Active' : 'Inactive') : 'Active and inactive'],
            ['Main categories', categories.length ? formatMainCategoryLabels(categories) : 'All categories'],
        ],
        coverage: 'Every matching vendor account, unpaged. Passwords and audit user IDs are never exported.',
        details: [['Vendors exported', sheetRows.length]],
    });

    return {
        buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
        filename: `vendor-list-${formatIstDateStamp(generatedAt)}.xlsx`,
        contentType: XLSX_CONTENT_TYPE,
    };
};

/** Minimal unpaginated vendor records for staff filters and selectors. */
export const listVendorOptions = async () => {
    const { rows } = await pool.query(`
        SELECT id, vendor_name, is_active, main_categories
          FROM vendors.accounts
         ORDER BY is_active DESC, LOWER(vendor_name) ASC, id ASC
    `);
    return rows;
};

/** Single vendor by id. Contacts are omitted outside VENDOR_CONTACT_ROLES. */
export const findVendorById = async (id, actor = null) => {
    const r = await pool.query(
        `SELECT ${vendorColumns(canSeeVendorContacts(actor))}
           FROM vendors.accounts
          WHERE id = $1
          LIMIT 1`,
        [id],
    );
    return r.rows[0] || null;
};

/* Runs `work` inside BEGIN → capacity gate → COMMIT on one client.
   vendors.accounts carries the capacity write-gate trigger, and every other
   writer takes the same advisory lock before its row locks. Taking it first
   here keeps that lock order, so an account write can never deadlock with an
   order transition. Errors roll the whole change back, audit row included. */
const withVendorAccountTx = async (work) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (err) {
        await rollbackQuietly(client);
        throw err;
    } finally {
        client.release();
    }
};

const lockVendorRowTx = async (client, id) => {
    const { rows } = await client.query(
        `SELECT ${CONTACT_COLUMNS}
           FROM vendors.accounts
          WHERE id = $1
          FOR UPDATE`,
        [id],
    );
    return rows[0] || null;
};

/**
 * Open work a vendor still holds, read inside the caller's transaction.
 *
 * orders: vendor orders pending approval, sent, confirmed or dispatched (in
 *   transit), plus completed orders whose commitments still have pieces
 *   outstanding.
 *   outstanding_pcs is null when the order has no commitment rows at all
 *   (for example an order raised before capacity tracking) — unknown, never 0.
 * fulfilments: advance-order fulfilments sent to, confirmed by, or
 *   dispatched by the vendor.
 */
const openVendorWorkTx = async (client, vendorId) => {
    try {
        const orders = await client.query(
            `WITH vendor_orders AS (
                 SELECT id, order_no, status, order_type, branch_id, created_at
                   FROM vendors.orders
                  WHERE vendor_id = $1
             ),
             outstanding AS (
                 SELECT c.order_id,
                        SUM(c.committed_pcs - c.cancelled_pcs - c.reflected_pcs)::int AS outstanding_pcs
                   FROM inventory.order_commitments c
                   JOIN vendor_orders vo ON vo.id = c.order_id
                  GROUP BY c.order_id
             )
             SELECT vo.id, vo.order_no, vo.status, vo.order_type,
                    b.code AS branch_code,
                    o.outstanding_pcs
               FROM vendor_orders vo
               LEFT JOIN outstanding o ON o.order_id = vo.id
               /* Historical join: names the showroom that raised each order,
                  including a showroom deactivated since. Not a roster read,
                  so no is_active filter. */
               LEFT JOIN core.branches b ON b.id = vo.branch_id
              WHERE vo.status = ANY($2::text[])
                 OR vo.status = ANY(${sqlStatusList(IN_TRANSIT_VENDOR_ORDER_STATUSES)})
                 OR (vo.status = 'completed' AND o.outstanding_pcs > 0)
              ORDER BY vo.created_at ASC, vo.id ASC`,
            [vendorId, OPEN_VENDOR_ORDER_STATUSES],
        );
        const fulfilments = await client.query(
            `SELECT f.id, f.order_no, f.stage, f.branch_code
               FROM orders.advance_fulfilment f
              WHERE f.vendor_id = $1
                AND f.stage = ANY($2::text[])
              ORDER BY f.created_at ASC, f.id ASC`,
            [vendorId, OPEN_FULFILMENT_STAGES],
        );
        const orderRows = orders.rows.map((row) => ({
            id: row.id,
            order_no: row.order_no,
            status: row.status,
            order_type: row.order_type,
            branch_code: row.branch_code ?? null,
            outstanding_pcs: row.outstanding_pcs === null || row.outstanding_pcs === undefined
                ? null : Number(row.outstanding_pcs),
        }));
        const fulfilmentRows = fulfilments.rows.map((row) => ({
            id: row.id,
            order_no: row.order_no ?? null,
            stage: row.stage,
            branch_code: row.branch_code ?? null,
        }));
        return {
            orders: orderRows,
            fulfilments: fulfilmentRows,
            order_count: orderRows.length,
            fulfilment_count: fulfilmentRows.length,
        };
    } catch (err) {
        throw governanceSchemaError(err);
    }
};

/**
 * Read-only preview of a vendor's open orders and fulfilments, for the
 * deactivation dialog. Account-admin roles only. Resolves null when the
 * vendor does not exist. The PATCH /status check remains the authority.
 */
export const listVendorOpenWork = async (id, actor) => {
    assertVendorAccountAdmin(actor);
    const client = await pool.connect();
    try {
        /* One snapshot for the existence check and both lists. */
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const vendor = await client.query(
            'SELECT id, vendor_name, is_active FROM vendors.accounts WHERE id = $1',
            [id],
        );
        if (!vendor.rows.length) {
            await client.query('COMMIT');
            return null;
        }
        const work = await openVendorWorkTx(client, id);
        await client.query('COMMIT');
        return {
            vendor_id: vendor.rows[0].id,
            vendor_name: vendor.rows[0].vendor_name,
            is_active: vendor.rows[0].is_active,
            ...work,
        };
    } catch (err) {
        await rollbackQuietly(client);
        throw err;
    } finally {
        client.release();
    }
};

/** Create a vendor. `actor` = req.user; only VENDOR_ACCOUNT_ROLES may create. */
export const createVendor = async (data, actor) => {
    assertVendorAccountAdmin(actor);
    const errs = validateVendorInput(data);
    if (errs.length) throw Object.assign(new Error(errs.join(' ')), { status: 422, errors: errs });

    /* main_categories is optional on create — an empty list means the
       vendor exists but cannot create products until admin assigns. */
    const mainCategories = normaliseMainCategories(data.main_categories) || [];

    const hash = await bcrypt.hash(data.password, 12);
    try {
        return await withVendorAccountTx(async (client) => {
            const { rows } = await client.query(
                `INSERT INTO vendors.accounts
                     (vendor_name, contact_person, email, mobile, password_hash,
                      is_active, main_categories,
                      created_by_type, created_by_id,
                      updated_by_type, updated_by_id)
                 VALUES ($1, $2, LOWER($3), $4, $5, $6, $7, $8, $9, $8, $9)
                 RETURNING ${CONTACT_COLUMNS}`,
                [
                    String(data.vendor_name).trim(),
                    String(data.contact_person).trim(),
                    String(data.email).trim(),
                    String(data.mobile).trim(),
                    hash,
                    data.is_active !== false,
                    mainCategories,
                    actor.account_type,
                    actor.sub,
                ],
            );
            const row = rows[0];
            await writeStockOrderEventTx(client, {
                event: 'vendor_account_created',
                actor,
                after: { vendor_id: row.id, ...pickFields(row, AUDITED_FIELDS), password_set: true },
            });
            return row;
        });
    } catch (err) {
        throw governanceSchemaError(handleUniqueViolation(err));
    }
};

/**
 * Update vendor fields. Password change is optional (only if provided).
 *
 * Only VENDOR_ACCOUNT_ROLES reach the database; anyone else gets 403 before
 * any hashing, lock or UPDATE. The row is locked FOR UPDATE and compared
 * with the request, so an unchanged save writes nothing. Deactivation is
 * refused here: it must go through setVendorActive, which checks open orders
 * and records a reason. Resolves to the saved row plus `sessions_revoked`,
 * or null when the vendor does not exist.
 */
export const updateVendor = async (id, data, actor) => {
    assertVendorAccountAdmin(actor);
    const errs = validateVendorInput(data, { isUpdate: true });
    if (errs.length) throw Object.assign(new Error(errs.join(' ')), { status: 422, errors: errs });

    const passwordHash = data.password ? await bcrypt.hash(data.password, 12) : null;
    /* `null` means "caller didn't send main_categories at all" → keep
       the existing column. Any non-null value (incl. []) overwrites. */
    const mainCategories = normaliseMainCategories(data.main_categories);

    try {
        return await withVendorAccountTx(async (client) => {
            const current = await lockVendorRowTx(client, id);
            if (!current) return null;

            const next = {
                vendor_name:     String(data.vendor_name).trim(),
                contact_person:  String(data.contact_person).trim(),
                email:           String(data.email).trim().toLowerCase(),
                mobile:          String(data.mobile).trim(),
                is_active:       typeof data.is_active === 'boolean' ? data.is_active : current.is_active,
                main_categories: mainCategories ?? (Array.isArray(current.main_categories) ? current.main_categories : []),
            };

            if (current.is_active && next.is_active === false) {
                throw httpError(409, 'Deactivate this vendor from the vendor list, so their open orders are reviewed and a reason is recorded.', {
                    code: 'VENDOR_DEACTIVATION_REVIEW_REQUIRED',
                });
            }

            const changed = AUDITED_FIELDS.filter((field) => !sameFieldValue(field, current[field], next[field]));
            const passwordChanged = Boolean(passwordHash);
            if (!changed.length && !passwordChanged) {
                return { ...current, sessions_revoked: false };
            }
            const revokeSessions = passwordChanged || changed.some((field) => SESSION_FIELDS.has(field));

            const { rows } = await client.query(
                `UPDATE vendors.accounts SET
                     vendor_name     = $1,
                     contact_person  = $2,
                     email           = LOWER($3),
                     mobile          = $4,
                     is_active       = $5,
                     password_hash   = COALESCE($6, password_hash),
                     main_categories = $7::text[],
                     session_version = session_version + $8::int,
                     updated_by_type = $9,
                     updated_by_id   = $10,
                     updated_at      = NOW()
                  WHERE id = $11
              RETURNING ${CONTACT_COLUMNS}`,
                [
                    next.vendor_name,
                    next.contact_person,
                    next.email,
                    next.mobile,
                    next.is_active,
                    passwordHash,
                    next.main_categories,
                    revokeSessions ? 1 : 0,
                    actor.account_type,
                    actor.sub,
                    id,
                ],
            );
            const updated = rows[0];
            await writeStockOrderEventTx(client, {
                event: 'vendor_account_changed',
                actor,
                before: { vendor_id: current.id, ...pickFields(current, changed) },
                after: {
                    vendor_id: updated.id,
                    ...pickFields(updated, changed),
                    ...(passwordChanged ? { password_changed: true } : {}),
                    sessions_revoked: revokeSessions,
                },
            });
            return { ...updated, sessions_revoked: revokeSessions };
        });
    } catch (err) {
        throw governanceSchemaError(handleUniqueViolation(err));
    }
};

/**
 * Activate or deactivate a vendor (soft; history is kept, hard delete is
 * not exposed).
 *
 * Deactivating requires a 3-1000 character reason. When the vendor still
 * has open orders or fulfilments, the call fails with 409
 * VENDOR_HAS_OPEN_ORDERS and lists them, unless acknowledge_open_orders is
 * exactly true AND acknowledged_order_ids / acknowledged_fulfilment_ids name
 * every order and fulfilment open at commit time. The ids are the list the
 * actor reviewed: anything open outside them (it opened after the preview,
 * or the preview failed) gets the same 409 with the current list. An
 * acknowledged id that has closed since needs nothing. Those orders are
 * never cancelled or otherwise touched; they stay open for receipt (OQ-17).
 * A deactivation also ends every vendor session. Resolves to the row plus
 * `status_changed`, or null when the vendor does not exist.
 */
export const setVendorActive = async (id, isActive, actor, {
    reason,
    acknowledge_open_orders: acknowledgeOpenOrders,
    acknowledged_order_ids: acknowledgedOrderIds,
    acknowledged_fulfilment_ids: acknowledgedFulfilmentIds,
} = {}) => {
    assertVendorAccountAdmin(actor);
    const activate = isActive === true;
    const note = normaliseStatusReason(reason, { required: !activate });
    const reviewedOrderIds = activate ? new Set() : normaliseAcknowledgedIds(acknowledgedOrderIds, 'acknowledged_order_ids');
    const reviewedFulfilmentIds = activate ? new Set() : normaliseAcknowledgedIds(acknowledgedFulfilmentIds, 'acknowledged_fulfilment_ids');

    return withVendorAccountTx(async (client) => {
        const current = await lockVendorRowTx(client, id);
        if (!current) return null;
        if (Boolean(current.is_active) === activate) {
            return { ...current, status_changed: false };
        }

        if (activate) {
            const { rows } = await client.query(
                `UPDATE vendors.accounts SET
                     is_active       = TRUE,
                     updated_by_type = $1,
                     updated_by_id   = $2,
                     updated_at      = NOW()
                  WHERE id = $3
              RETURNING ${CONTACT_COLUMNS}`,
                [actor.account_type, actor.sub, id],
            );
            await writeStockOrderEventTx(client, {
                event: 'vendor_activated',
                actor,
                reason: note,
                before: { vendor_id: current.id, is_active: false },
                after: { vendor_id: current.id, is_active: true },
            });
            return { ...rows[0], status_changed: true };
        }

        const work = await openVendorWorkTx(client, id);
        const hasOpenWork = work.order_count > 0 || work.fulfilment_count > 0;
        /* The acknowledgement covers only what the actor reviewed. */
        const unreviewed = work.orders.some((order) => !reviewedOrderIds.has(String(order.id)))
            || work.fulfilments.some((fulfilment) => !reviewedFulfilmentIds.has(String(fulfilment.id)));
        if (hasOpenWork && (acknowledgeOpenOrders !== true || unreviewed)) {
            const parts = [];
            if (work.order_count) parts.push(`${work.order_count} open order${work.order_count === 1 ? '' : 's'}`);
            if (work.fulfilment_count) parts.push(`${work.fulfilment_count} open advance-order fulfilment${work.fulfilment_count === 1 ? '' : 's'}`);
            const message = acknowledgeOpenOrders === true
                ? `${current.vendor_name} now has ${parts.join(' and ')}, including work that was not in the list you reviewed. Review the updated list and confirm again.`
                : `${current.vendor_name} still has ${parts.join(' and ')}. Review them and confirm that they stay open before deactivating.`;
            throw httpError(409, message, {
                code: 'VENDOR_HAS_OPEN_ORDERS',
                details: work,
            });
        }

        const { rows } = await client.query(
            `UPDATE vendors.accounts SET
                 is_active       = FALSE,
                 session_version = session_version + 1,
                 updated_by_type = $1,
                 updated_by_id   = $2,
                 updated_at      = NOW()
              WHERE id = $3
          RETURNING ${CONTACT_COLUMNS}`,
            [actor.account_type, actor.sub, id],
        );
        await writeStockOrderEventTx(client, {
            event: 'vendor_deactivated',
            actor,
            reason: note,
            before: { vendor_id: current.id, is_active: true },
            after: {
                vendor_id: current.id,
                is_active: false,
                sessions_revoked: true,
                acknowledged_open_orders: hasOpenWork,
                open_orders: work.orders,
                open_fulfilments: work.fulfilments,
            },
        });
        return { ...rows[0], status_changed: true };
    }).catch((err) => { throw governanceSchemaError(err); });
};
