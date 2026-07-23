/* ───────────────────────────────────────────────────────────────────────
   Vendor service — CRUD for vendors.accounts.

   Modelled on user.service.js: bcrypt password hashing, schema-qualified
   inserts, schema-aware DML via search_path. Password hashes are NEVER
   returned to clients — controllers use serializeVendor() to strip.
   ─────────────────────────────────────────────────────────────────── */

import bcrypt from 'bcryptjs';
import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { MAIN_CATEGORIES } from './masterProductNames.service.js';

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

/**
 * Keep the operational list and XLSX export on one filter definition.
 * Params deliberately contain only filter values; callers append paging
 * values when needed.
 */
const buildVendorFilters = ({
    q = '',
    is_active = '',
    main_categories = '',
} = {}) => {
    const params = [];
    const where = [];

    if (q) {
        params.push(`%${q}%`);
        const p = `$${params.length}`;
        where.push(`(vendor_name ILIKE ${p} OR contact_person ILIKE ${p} OR email ILIKE ${p} OR mobile ILIKE ${p})`);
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
 */
export const listVendors = async ({
    q = '', is_active = '', main_categories = '',
    limit = PAGINATION_PAGE_SIZE, offset = 0,
} = {}) => {
    const { params, whereSql } = buildVendorFilters({ q, is_active, main_categories });

    const countSql = `SELECT COUNT(*)::int AS total FROM vendors.accounts ${whereSql}`;
    const dataSql  = `
        SELECT id, vendor_name, contact_person, email, mobile, is_active,
               main_categories,
               last_login_at, created_at, updated_at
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
 * Only explicitly selected non-secret columns are written.
 */
export const exportVendorsXlsx = async ({
    q = '',
    is_active = '',
    main_categories = '',
} = {}) => {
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
        row.id,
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

    return {
        buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
        filename: `vendor-list-${formatIstDateStamp(new Date())}.xlsx`,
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

/** Single vendor by id (admin-side detail view). */
export const findVendorById = async (id) => {
    const r = await pool.query(
        `SELECT id, vendor_name, contact_person, email, mobile, is_active,
                main_categories,
                last_login_at, created_at, updated_at
           FROM vendors.accounts
          WHERE id = $1
          LIMIT 1`,
        [id],
    );
    return r.rows[0] || null;
};

/** Create a vendor. `actor` = { account_type, sub } from req.user. */
export const createVendor = async (data, actor) => {
    const errs = validateVendorInput(data);
    if (errs.length) throw Object.assign(new Error(errs.join(' ')), { status: 422, errors: errs });

    /* main_categories is optional on create — an empty list means the
       vendor exists but cannot create products until admin assigns. */
    const mainCategories = normaliseMainCategories(data.main_categories) || [];

    const hash = await bcrypt.hash(data.password, 12);
    try {
        const { rows } = await pool.query(
            `INSERT INTO vendors.accounts
                 (vendor_name, contact_person, email, mobile, password_hash,
                  is_active, main_categories,
                  created_by_type, created_by_id,
                  updated_by_type, updated_by_id)
             VALUES ($1, $2, LOWER($3), $4, $5, $6, $7, $8, $9, $8, $9)
             RETURNING id, vendor_name, contact_person, email, mobile, is_active,
                       main_categories,
                       last_login_at, created_at, updated_at`,
            [
                String(data.vendor_name).trim(),
                String(data.contact_person).trim(),
                String(data.email).trim(),
                String(data.mobile).trim(),
                hash,
                data.is_active !== false,
                mainCategories,
                actor?.account_type || null,
                actor?.sub || null,
            ],
        );
        return rows[0];
    } catch (err) {
        throw handleUniqueViolation(err);
    }
};

/** Update vendor fields. Password change is optional (only if provided). */
export const updateVendor = async (id, data, actor) => {
    const errs = validateVendorInput(data, { isUpdate: true });
    if (errs.length) throw Object.assign(new Error(errs.join(' ')), { status: 422, errors: errs });

    const passwordHash = data.password ? await bcrypt.hash(data.password, 12) : null;
    /* `null` means "caller didn't send main_categories at all" → keep
       the existing column. Any non-null value (incl. []) overwrites. */
    const mainCategories = normaliseMainCategories(data.main_categories);

    try {
        const { rows } = await pool.query(
            `UPDATE vendors.accounts SET
                 vendor_name     = $1,
                 contact_person  = $2,
                 email           = LOWER($3),
                 mobile          = $4,
                 is_active       = COALESCE($5, is_active),
                 password_hash   = COALESCE($6, password_hash),
                 main_categories = COALESCE($7, main_categories),
                 updated_by_type = $8,
                 updated_by_id   = $9,
                 updated_at      = NOW()
              WHERE id = $10
          RETURNING id, vendor_name, contact_person, email, mobile, is_active,
                    main_categories,
                    last_login_at, created_at, updated_at`,
            [
                String(data.vendor_name).trim(),
                String(data.contact_person).trim(),
                String(data.email).trim(),
                String(data.mobile).trim(),
                data.is_active,
                passwordHash,
                mainCategories,
                actor?.account_type || null,
                actor?.sub || null,
                id,
            ],
        );
        return rows[0] || null;
    } catch (err) {
        throw handleUniqueViolation(err);
    }
};

/** Soft-deactivate (preserves history). Hard-delete is not exposed. */
export const setVendorActive = async (id, isActive, actor) => {
    const { rows } = await pool.query(
        `UPDATE vendors.accounts SET
             is_active       = $1,
             updated_by_type = $2,
             updated_by_id   = $3,
             updated_at      = NOW()
          WHERE id = $4
      RETURNING id, vendor_name, contact_person, email, mobile, is_active,
                main_categories,
                last_login_at, created_at, updated_at`,
        [!!isActive, actor?.account_type || null, actor?.sub || null, id],
    );
    return rows[0] || null;
};
