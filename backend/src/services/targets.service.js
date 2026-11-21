/* ───────────────────────────────────────────────────────────────────────
   Target vs Achievement — service (Phase 1)

   Design + locked decisions: /docs/target-vs-achievement.md

   Three layers, kept separate:
     · TARGETS      — targets.store_targets / rso_salary / rso_targets
     · ACHIEVEMENT  — computed live from sales.transactions
     · INCENTIVE    — Phase 2 (not here)

   A "Monthly Scheme" (targets.schemes) is the per-month container. Admin
   copies last month → tweaks → Locks. Everything reads the scheme for the
   chosen month.

   Heads = Sale / Diamond / Antique / Kitty. Diamond+Antique+Sale come from
   sales.transactions; Kitty achievement is pending its data source (owner
   to provide) — its TARGETS can still be entered now.

   Currency = FINALSALEPRICEWITHTAX. Returns already carry a NEGATIVE
   finalsalepricewithtax, so a plain SUM(finalsalepricewithtax) nets them out
   — exactly how salesInsights computes value (do NOT multiply by qty, that
   would flip returns back to positive and overstate the total).
   Branch scope: super_admin/admin → all; others → user.branch_ids.
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';
/* Written across lines on purpose: test/targetDashboardIntegrity.test.js
   re-imports this file after rewriting single-line package specifiers to file
   URLs, which cannot resolve a node: builtin. */
import {
    createHash,
} from 'node:crypto';
import { pool } from '../config/db.js';
import { parseRso, rsoKeyOf, empCodeKey as keyFromEmpCode } from '../utils/rso.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { buildStoreDashboardRows, dashboardNumber, kittySummaryOf, ratioTargetKey, storeEligibleForMonth, STORE_ACTUAL_SCOPE, STORE_ACTUAL_SCOPE_LABEL } from './targetDashboard.rules.js';
import * as crmDataFill from './crmDataFill.service.js';   // Phase-3 scoring: Data Fill Rate source
import { branchHeadActuals } from './salesInsights.service.js';
import { parseSaleOthersInput, saleCategoryKeySql, saleLineMasterSql, saleScopeApplies, saleScopeFilterSql, showroomSaleScope, SALE_SCOPE_FROM_MONTH } from './showroomSaleScope.rules.js';
import { reportingSelection as reportingSelectionAll, normalizeReportingBranches } from './reportingScope.service.js';

const reportingSelection = (user, branchCode, branchCodes, opts = {}) =>
    reportingSelectionAll(user, branchCode, branchCodes, { ...opts, sellingOnly: true });
import { withReportingSnapshot } from './reportingSnapshot.service.js';
import { loadReportCertifiedCoverage } from './reportCertifiedCoverage.service.js';
import { writeEntityChangeTx, requireEntityActor, isEntityAuditUnavailable } from './entityChange.service.js';
import { appendReportInfoSheet, REPORT_INFO_SHEET } from '../utils/exportMeta.js';
import { attachRsoWhatIf, attachStaffWhatIf } from './incentiveWhatIf.js';
import { legacyStaffGates, staffGateKey, staffGateNote, staffHeadPayout } from './incentiveGates.js';

/* ─── role / scope helpers ─────────────────────────────────────────── */
const ADMIN_ROLES = ['super_admin', 'admin'];
const SET_ROLES   = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'];

export const canSet     = (u) => SET_ROLES.includes(u?.role);
const seesAllBranches   = (u) => ADMIN_ROLES.includes(u?.role);

/** null → all branches; [] → none; [ids] → those branches. */
const allowedBranchIds = (user) => {
    if (seesAllBranches(user)) return null;
    return Array.isArray(user?.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];
};

/* ─── month / rso helpers ──────────────────────────────────────────── */
/** Accept 'YYYY-MM' or 'YYYY-MM-DD' → first-of-month 'YYYY-MM-01'. Anchored:
 *  month 01-12, day 01-31, year not 0000, and no trailing text. */
export const normMonth = (m) => {
    const mm = String(m ?? '').trim().match(/^(\d{4})-(0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?$/);
    if (!mm || mm[1] === '0000') throw Object.assign(new Error('Invalid month (expected YYYY-MM).'), { status: 400, code: 'INVALID_MONTH' });
    return `${mm[1]}-${mm[2]}-01`;
};

/* ─── saved-config input rules (UIA-06, owner decision OQ-16) ────────────
   BLANK keeps today's math: a blank target or salary counts as 0, and a blank
   slab or scorecard row is skipped as before. Every skipped row is now listed
   in the response's `skipped`, so the page can say which rows were not saved.
   Negative values, a showroom tier above 100% and weightages that do not
   total 100 still save (the page warns first). Refused with a 400 naming the
   row, BEFORE anything is deleted: a value that is not a number at all
   (it used to reach SQL as NaN or turn into a silent 0) and a value too large
   for its column (Postgres would have failed the whole save). */
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NUMERIC_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const textOf = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
/** Excel imports pass the sheet row; API rows are numbered from 1. */
const sourceRowOf = (r, index) => (Number.isSafeInteger(r?.source_row) && r.source_row > 0 ? r.source_row : index + 1);

/* Column bounds. A NUMERIC(precision, scale) column rounds the value to
   `scale` digits and then allows precision − scale integer digits; a plain
   number is the exclusive bound of a whole-number (SMALLINT / INTEGER) input. */
const numeric = (precision, scale) => ({ precision, scale });
const LIMITS = {
    storeParam: numeric(16, 4),    // targets.store_targets.param
    resolved: numeric(16, 2),      // store/rso resolved_value
    salary: numeric(14, 2),        // targets.rso_salary.salary
    multiple: numeric(12, 4),      // targets.rso_targets.multiple
    rsoParam: numeric(16, 4),      // targets.rso_targets.param
    threshold: numeric(14, 8),     // incentive_slabs/gates.threshold_pct
    rate: numeric(18, 8),          // incentive_slabs/special_tags.rate
    tagThreshold: numeric(14, 2),  // incentive_tag_bonuses.tag_threshold
    smallPct: numeric(12, 8),      // bonus_pct, kitty_negative_deduct_pct
    smallint: 32768,               // tiers, slabs_down, kitty_from_instalment SMALLINT
    scoreValue: numeric(20, 8),    // score_cards.target_value, score_manual.value
    scorePct: numeric(14, 8),      // weightage, up_to_pct, payout_pct
};

/** Would this number still fit its column once Postgres stores it? node-pg
 *  sends a JS number as String(n) and Postgres rounds that text half away
 *  from zero to the column scale, so 999999.999999999 into NUMERIC(14,8)
 *  becomes 1000000.00000000 and overflows although it is below 10^6. The
 *  check follows that decimal text, not the binary double. */
export const fitsColumn = (n, limit) => {
    if (typeof limit === 'number') return Math.abs(n) < limit;
    const integerDigits = limit.precision - limit.scale;
    const text = String(Math.abs(n));
    if (/e/i.test(text)) return Math.abs(n) < 1;          // e+ only from 1e21 up; e- is a fraction that rounds toward 0
    const [whole, fraction = ''] = text.split('.');
    const digits = whole === '0' ? 0 : whole.length;
    if (digits !== integerDigits) return digits < integerDigits;   // a carry adds at most one digit
    const roundsUp = fraction.length > limit.scale && fraction[limit.scale] >= '5';
    return !(roundsUp && /^9+$/.test(whole) && /^9*$/.test(fraction.slice(0, limit.scale)));
};

/** blank ('' / whitespace / null / undefined) → null · finite number or
 *  numeric text → Number · anything else (NaN, Infinity, 'abc', true, {}) → NaN. */
export const readConfigNumber = (value) => {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
    if (typeof value !== 'string') return NaN;
    const text = value.trim();
    if (text === '') return null;
    if (!NUMERIC_TEXT.test(text)) return NaN;
    const n = Number(text);
    return Number.isFinite(n) ? n : NaN;
};

/** One numeric input → number, `blank` when blank, or a 400 that names where
 *  it is. where = { label: 'Row 3 (showroom 5 · diamond)', details: {...} }. */
const numberInput = (value, { field, fieldLabel, where, blank = null, limit = null, integer = false }) => {
    const n = readConfigNumber(value);
    const reject = (problem) => httpError(400, `${where.label}: ${fieldLabel} ${problem}`,
        { code: 'INVALID_TARGET_INPUT', details: { ...where.details, field } });
    if (n === null) return blank;
    if (Number.isNaN(n)) throw reject('must be a number.');
    if (integer && !Number.isInteger(n)) throw reject('must be a whole number.');
    if (limit != null && !fitsColumn(n, limit)) throw reject('is too large.');
    return n;
};

/** ROLLBACK that never throws. It resolves to the rollback's own error, which
 *  the caller hands to client.release(err) so pg discards a connection that
 *  could not roll back instead of returning it to the pool. */
const rollback = (client) => client.query('ROLLBACK')
    .then(() => undefined, (rollbackError) => rollbackError || new Error('ROLLBACK failed'));

const configNotLoaded = () => httpError(422, 'Load the saved configuration before saving.', { code: 'CONFIG_NOT_LOADED' });

/* ─── change history (W9-01, SEC-08; owner decision OQ-04) ──────────────
   Every save of targets, incentive, scoring and payout snapshots writes one
   audit.entity_change_events row IN THE SAME TRANSACTION as the change, via
   the shared writer (entityChange.service.js): the actor, the time, the
   reason, the route, and the before/after state. The before-state is read
   inside the transaction with the rows locked FOR UPDATE (plus the advisory
   lock each config already takes), so it is exactly what the save replaced.
   A clear stores the deleted rows as its before-state. Without the approved
   audit migration the save fails with 409 ENTITY_AUDIT_NOT_CONFIGURED and
   changes nothing (fail loud, never an unrecorded payout change).

   Lock, unlock, copy and finalize are recorded under their own actions
   (U167): 'lock' / 'unlock' and 'copy' on the month's target_scheme,
   'finalize' on its incentive_config (RSO or staff payout snapshot). Each
   is always recorded, even when it changed no audited field; source_ref
   still names the route. Saves and clears stay 'update' / 'delete'.
   A Super admin's undo of a finalize is 'unfinalize' on the same
   incentive_config (owner 16-Oct-2026), with the removed snapshot as its
   before-state and a required reason.

   Reasons: required (3-500 characters, else 422 REASON_REQUIRED) to clear
   targets, unlock a month, copy a month, undo a finalize and hide or
   restore an RSO in the "no target set" alert (owner decision U165, entity
   'rso_alert_status'); optional on every other save. */
export const CHANGE_REASON_MIN = 3;
export const CHANGE_REASON_MAX = 500;

/** A reason the caller must give: trimmed text of 3-500 characters, else 422. */
export const requireChangeReason = (value, action) => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text.length < CHANGE_REASON_MIN) {
        throw httpError(422, `Give a reason to ${action} (at least ${CHANGE_REASON_MIN} characters).`, { code: 'REASON_REQUIRED' });
    }
    if (text.length > CHANGE_REASON_MAX) {
        throw httpError(422, `Keep the reason within ${CHANGE_REASON_MAX} characters.`, { code: 'REASON_TOO_LONG' });
    }
    return text;
};

/** An optional reason: null when absent or blank, else trimmed text up to 500 characters. */
export const optionalChangeReason = (value) => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw httpError(422, 'The reason must be text.', { code: 'REASON_INVALID' });
    const text = value.trim();
    if (text.length > CHANGE_REASON_MAX) {
        throw httpError(422, `Keep the reason within ${CHANGE_REASON_MAX} characters.`, { code: 'REASON_TOO_LONG' });
    }
    return text || null;
};

const FOR_UPDATE = ' FOR UPDATE';
const lockClause = (lock) => (lock ? FOR_UPDATE : '');

/** One audited change of a month's targets or config, in the caller's transaction. */
const writeTargetsChange = (client, { entityType, schemeId, action = 'update', user, before = null, after = null, reason = null, sourceRef = null }) =>
    writeEntityChangeTx(client, { entityType, entityId: schemeId, action, actor: user, before, after, reason, sourceRef });

/** The scheme header as audited: identity and lock state (updated_at moves on every save and is left out). */
const readSchemeState = async (client, schemeId, { lock = false } = {}) => {
    const { rows } = await client.query(
        `SELECT id, to_char(period_month, 'YYYY-MM') AS period_month, title, status, copied_from, locked_at, locked_by
           FROM targets.schemes WHERE id = $1${lockClause(lock)}`, [schemeId]);
    return rows[0] ?? null;
};

/** Showroom target rows of the given showrooms, whole, in a stable order. */
const readStoreTargetsState = async (client, schemeId, periodMonth, branchIds, { lock = false } = {}) => {
    const { rows } = await client.query(
        `SELECT branch_id, head_slug, tier, method, param, resolved_value, note
           FROM targets.store_targets
          WHERE scheme_id = $1 AND branch_id = ANY($2::int[])
          ORDER BY branch_id, head_slug, tier${lockClause(lock)}`, [schemeId, branchIds]);
    return { period_month: periodMonth, part: 'store_targets', branch_ids: branchIds, store_targets: rows };
};

/** RSO salary and per-head target rows of the given RSO keys, whole, in a stable order. */
const readRsoTargetsState = async (client, schemeId, periodMonth, rsoKeys, { lock = false } = {}) => {
    const salary = await client.query(
        `SELECT rso_key, branch_id, rso_name, emp_code, salary
           FROM targets.rso_salary
          WHERE scheme_id = $1 AND rso_key = ANY($2::text[])
          ORDER BY rso_key${lockClause(lock)}`, [schemeId, rsoKeys]);
    const targets = await client.query(
        `SELECT rso_key, head_slug, method, multiple, param, resolved_value, note
           FROM targets.rso_targets
          WHERE scheme_id = $1 AND rso_key = ANY($2::text[])
          ORDER BY rso_key, head_slug${lockClause(lock)}`, [schemeId, rsoKeys]);
    return { period_month: periodMonth, part: 'rso_targets', rso_keys: rsoKeys, rso_salary: salary.rows, rso_targets: targets.rows };
};

/* A config "version" is a digest of the saved rows a save would replace, read
   with the same SQL by GET and inside the save transaction. A page that sends
   back the config_version it loaded gets a 409 carrying the latest config
   instead of silently overwriting a newer save. It is a content digest, not a
   timestamp: the slab and scorecard tables keep no per-row update time. */
const digestRows = (kind, rows) => createHash('sha256').update(JSON.stringify([kind, rows])).digest('hex');
const cell = (v) => (v === null || v === undefined ? null : String(v));

/** Serialise concurrent saves of one config inside the caller's transaction. */
const lockConfig = (client, kind, schemeId) =>
    client.query('SELECT pg_advisory_xact_lock(hashtext($1), $2)', [kind, schemeId]);

const staleConfig = (latest) => httpError(409,
    'This configuration was changed after you loaded it. Reload to see the latest saved values, then save again.',
    { code: 'CONFIG_CHANGED', details: { latest } });

/* RSO identity helpers (parseRso / rsoKeyOf / keyFromEmpCode) are the shared
   canonical parser — see ../utils/rso.js. ONE rule across every page. */

/** Non-RSO/system names to drop from RSO data-quality alerts (e.g. 'ADMIN'). */
const EXCLUDED_RSO_NAMES = new Set(['ADMIN']);
const isExcludedRso = (name) => EXCLUDED_RSO_NAMES.has(String(name || '').trim().toUpperCase());

/** Chunked multi-row INSERT … ON CONFLICT — one round-trip per ~500 rows
 *  instead of one per row (imports of many RSOs were slow over the remote DB).
 *  `rows` is an array of value-arrays matching `cols`. */
const bulkUpsert = async (client, { table, cols, rows, conflict, update }) => {
    const CHUNK = 500;
    for (let i = 0; i < rows.length; i += CHUNK) {
        const slice = rows.slice(i, i + CHUNK);
        const params = [];
        const places = slice.map((row) => {
            const base = params.length;
            params.push(...row);
            return `(${cols.map((_, c) => `$${base + c + 1}`).join(',')})`;
        });
        await client.query(
            `INSERT INTO ${table} (${cols.join(', ')}) VALUES ${places.join(', ')}
             ON CONFLICT (${conflict}) DO UPDATE SET ${update}`,
            params,
        );
    }
};

/* ═══════════════════════════════════════════════════════════════════════
   SCHEMES
   ═══════════════════════════════════════════════════════════════════════ */

export const listSchemes = async () => {
    const { rows } = await pool.query(
        `SELECT id, period_month, title, status, copied_from, locked_at, locked_by, created_at
           FROM targets.schemes ORDER BY period_month DESC`,
    );
    return rows;
};

export const getScheme = async (month, client = pool) => {
    const { rows } = await client.query(
        `SELECT * FROM targets.schemes WHERE period_month = $1`, [normMonth(month)],
    );
    return rows[0] || null;
};

/** Create the scheme for a month if absent; returns the (existing or new) row. */
export const ensureScheme = async (month, user, client = pool) => {
    const pm = normMonth(month);
    const existing = await getScheme(pm, client);
    if (existing) return existing;
    const { rows } = await client.query(
        `INSERT INTO targets.schemes (period_month, created_by)
              VALUES ($1, $2)
         ON CONFLICT (period_month) DO UPDATE SET updated_at = NOW()
           RETURNING *`,
        [pm, user?.full_name || user?.email || 'system'],
    );
    return rows[0];
};

/* Self-seed the head config so the feature works even if the migration that
   adds a new head (e.g. 'collection') hasn't been re-run. Idempotent. */
const ensureHeads = async () => {
    await pool.query(
        `INSERT INTO targets.heads (slug, label, source, category_filter, value_basis, sort_order) VALUES
            ('sale',       'Sale',           'sales_transactions', NULL,                                            'net_sale',   1),
            ('diamond',    'Diamond',        'sales_transactions', '{"_main_category":"diamond-jewellery"}'::jsonb, 'net_sale',   2),
            ('antique',    'Antique / PJWS', 'sales_transactions', '{"_main_category":"pjws"}'::jsonb,              'net_sale',   3),
            ('kitty',      'Kitty',          'external',           NULL,                                            'collection', 4),
            ('collection', 'Collection',     'external',           NULL,                                            'collection', 5)
         ON CONFLICT (slug) DO UPDATE
            SET label = EXCLUDED.label, source = EXCLUDED.source,
                category_filter = EXCLUDED.category_filter, value_basis = EXCLUDED.value_basis,
                sort_order = EXCLUDED.sort_order`,
    );
};

/* Locked months are read-only for everyone EXCEPT super_admin/admin, who
   may amend submitted targets directly (owner request). */
const assertEditable = (scheme, user) => {
    if (scheme?.status === 'locked' && !ADMIN_ROLES.includes(user?.role))
        throw Object.assign(new Error('This month is locked. An admin can amend it, or unlock it first.'), { status: 409 });
};

/** Lock or unlock a month. Unlocking needs a reason (it reopens payout
 *  targets for editing); locking may carry one. Both are audited ('lock' or
 *  'unlock', U167) on the month's scheme with its before/after lock state. */
export const setLock = async (month, locked, user, { reason = null, sourceRef = null } = {}) => {
    const pm = normMonth(month);
    const why = locked ? optionalChangeReason(reason) : requireChangeReason(reason, 'unlock this month');
    let broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const found = await client.query(`SELECT id FROM targets.schemes WHERE period_month = $1${FOR_UPDATE}`, [pm]);
        if (!found.rows[0]) throw Object.assign(new Error('Scheme not found for that month.'), { status: 404 });
        const schemeId = found.rows[0].id;
        const before = await readSchemeState(client, schemeId);
        const { rows } = await client.query(
            `UPDATE targets.schemes
                SET status = $2,
                    locked_at = CASE WHEN $2 = 'locked' THEN NOW() ELSE NULL END,
                    locked_by = CASE WHEN $2 = 'locked' THEN $3 ELSE NULL END,
                    updated_at = NOW()
              WHERE id = $1
            RETURNING *`,
            [schemeId, locked ? 'locked' : 'draft', user?.full_name || user?.email || 'admin'],
        );
        await writeTargetsChange(client, {
            entityType: 'target_scheme', schemeId, action: locked ? 'lock' : 'unlock', user,
            before, after: await readSchemeState(client, schemeId),
            reason: why, sourceRef,
        });
        await client.query('COMMIT');
        return rows[0];
    } catch (e) {
        broken = await rollback(client);
        throw e;
    } finally {
        client.release(broken);
    }
};

/* ═══════════════════════════════════════════════════════════════════════
   SHOWROOM SALE SCOPE (from Nov 2026)
   Sale = Gold Plain + Diamond + Antique / PJWS, plus only the Others master
   categories a month includes (none by default). See showroomSaleScope.rules.js.
   ═══════════════════════════════════════════════════════════════════════ */

const readSaleScopeState = async (client, schemeId) => {
    const { rows } = await client.query(
        `SELECT id, to_char(period_month, 'YYYY-MM') AS period_month, sale_included_others
           FROM targets.schemes WHERE id = $1`, [schemeId]);
    return rows[0] ?? null;
};

/** The month's sale scope, read against the Categories master (core.categories):
 *  - options: the master's Others categories an admin can include, with
 *    what each sold in the 12 months up to the month (plus any included name
 *    no longer in the master, so it can be removed);
 *  - countedByMaster: sale lines the SP tagged Others whose category the
 *    master names Gold Plain / Diamond / Antique — they count in Sale;
 *  - notInMaster: sale lines whose category the master does not know at all
 *    (no main category) — they never count until added on Categories. */
export const getSaleScope = async ({ month }) => {
    const pm = normMonth(month);
    const applies = saleScopeApplies(pm);
    const scheme = await getScheme(pm);
    const included = showroomSaleScope(pm, scheme)?.others ?? [];
    const masterKey = saleCategoryKeySql('c.category_name');
    const lineKey = (field) => saleCategoryKeySql(`t.${field}`);
    const [master, sold] = await Promise.all([
        pool.query(
            `SELECT DISTINCT ON (${masterKey}) ${masterKey} AS key,
                    BTRIM(c.category_name, E' \\t\\r\\n') AS label, c.is_active
               FROM core.categories c
              WHERE c.main_category = 'others' AND ${masterKey} <> ''
              ORDER BY ${masterKey}, c.is_active DESC, c.id`),
        pool.query(
            `WITH lines AS (
                SELECT t.finalsalepricewithtax AS value,
                       NULLIF(${lineKey('mastercat')}, '') AS mc,
                       NULLIF(${lineKey('cat')}, '') AS ct,
                       NULLIF(${lineKey('productcat')}, '') AS pc,
                       ${saleLineMasterSql(`${masterKey}`, 't')} AS key,
                       ${saleLineMasterSql('c.main_category', 't')} AS main_category
                  FROM sales.transactions t
                 WHERE COALESCE(t._main_category, 'others') = 'others'
                   AND t.sale_date >= ($1::date - INTERVAL '11 months')
                   AND t.sale_date <  ($1::date + INTERVAL '1 month'))
             SELECT key, main_category,
                    CASE WHEN key IS NULL
                         THEN COALESCE(CASE WHEN mc NOT IN ('OTHERS', 'OTHER') THEN mc END, ct, pc, mc) END AS sold_name,
                    COUNT(*)::int AS lines, SUM(value)::float AS value
               FROM lines
              GROUP BY 1, 2, 3`, [pm]),
    ]);
    const soldByKey = new Map();
    const countedByMaster = [];
    const notInMaster = [];
    for (const row of sold.rows) {
        const figures = { lines: row.lines, value: row.value };
        if (row.key == null) notInMaster.push({ name: row.sold_name ?? null, ...figures });
        else if (row.main_category === 'others') soldByKey.set(row.key, figures);
        else countedByMaster.push({ name: row.key, mainCategory: row.main_category, ...figures });
    }
    const byValue = (a, b) => (b.value ?? 0) - (a.value ?? 0) || String(a.name ?? '').localeCompare(String(b.name ?? ''));
    const options = master.rows
        .filter((row) => row.is_active || included.includes(row.key))
        .map((row) => ({ name: row.key, label: row.label, inMaster: true, active: row.is_active,
            ...(soldByKey.get(row.key) ?? { lines: 0, value: 0 }) }));
    for (const name of included) {
        if (!options.some((option) => option.name === name))
            options.push({ name, label: name, inMaster: false, active: false, lines: 0, value: 0 });
    }
    options.sort((a, b) => a.label.localeCompare(b.label));
    return {
        month: pm.slice(0, 7), from: SALE_SCOPE_FROM_MONTH.slice(0, 7), applies,
        heads: ['gold_plain', 'diamond', 'pjws'], included, options,
        countedByMaster: countedByMaster.sort(byValue), notInMaster: notInMaster.sort(byValue),
        soldWindow: { months: 12, to: pm.slice(0, 7) },
        schemeStatus: scheme?.status ?? null,
    };
};
/** Save which Others master categories count in the month's showroom sale.
 *  Months before Nov 2026 keep the all-lines sale and cannot be changed.
 *  A locked month needs a reason (it moves payout figures). Audited. */
export const saveSaleScope = async ({ month, others, user, reason = null, sourceRef = null }) => {
    const pm = normMonth(month);
    if (!saleScopeApplies(pm)) {
        throw httpError(400, `Sale categories can be chosen from ${SALE_SCOPE_FROM_MONTH.slice(0, 7)}. Earlier months count every sale line.`,
            { code: 'SALE_SCOPE_NOT_APPLICABLE' });
    }
    const clean = parseSaleOthersInput(others);
    let broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const scheme = await ensureScheme(pm, user, client);
        assertEditable(scheme, user);
        await client.query(`SELECT id FROM targets.schemes WHERE id = $1${FOR_UPDATE}`, [scheme.id]);
        const why = scheme.status === 'locked'
            ? requireChangeReason(reason, 'change the sale categories of a locked month')
            : optionalChangeReason(reason);
        const before = await readSaleScopeState(client, scheme.id);
        const { rows: masterRows } = await client.query(
            `SELECT DISTINCT ${saleCategoryKeySql('category_name')} AS key
               FROM core.categories WHERE main_category = 'others' AND is_active`);
        const allowed = new Set([...masterRows.map((row) => row.key), ...(before?.sale_included_others ?? [])]);
        const unknown = clean.filter((name) => !allowed.has(name));
        if (unknown.length) {
            throw httpError(400, `Not an Others category in the Categories master: ${unknown.join(', ')}.`,
                { code: 'SALE_SCOPE_NOT_IN_MASTER' });
        }
        await client.query(
            `UPDATE targets.schemes SET sale_included_others = $2::text[], updated_at = NOW() WHERE id = $1`,
            [scheme.id, clean]);
        const after = await readSaleScopeState(client, scheme.id);
        await writeTargetsChange(client, {
            entityType: 'target_scheme', schemeId: scheme.id, action: 'update', user,
            before, after, reason: why, sourceRef,
        });
        await client.query('COMMIT');
    } catch (e) {
        broken = await rollback(client);
        throw e;
    } finally {
        client.release(broken);
    }
    return getSaleScope({ month: pm });
};

/* ═══════════════════════════════════════════════════════════════════════
   STORE TARGETS
   ═══════════════════════════════════════════════════════════════════════ */

export const getStoreTargets = async ({ month, user, scheme: schemeArg }) => {
    const scheme = schemeArg !== undefined ? schemeArg : await getScheme(month);
    if (!scheme) return { scheme: null, rows: [] };
    const allow = allowedBranchIds(user);
    const params = [scheme.id];
    let scopeSql = '';
    if (allow !== null) {
        if (!allow.length) return { scheme, rows: [] };
        params.push(allow);
        scopeSql = `AND st.branch_id = ANY($2::int[])`;
    }
    /* HISTORICAL: resolves the labels of a month's saved targets, which incentive
       and payout math also read, so a since-closed showroom's past targets stay.
       The dashboard lists only roster showrooms (buildStoreDashboardRows). */
    const { rows } = await pool.query(
        `SELECT st.id, st.branch_id, b.code AS branch_code, b.name AS branch_name,
                st.head_slug, st.tier, st.method, st.param, st.resolved_value, st.note
           FROM targets.store_targets st
           JOIN core.branches b ON b.id = st.branch_id
          WHERE st.scheme_id = $1 ${scopeSql}
          ORDER BY b.code, st.head_slug, st.tier`,
        params,
    );
    return { scheme, rows };
};

/** Recompute resolved_value for every store row of a branch within a scheme.
 *  absolute → param; ratio_of_total_sale → param% × that branch's sale target. */
const recomputeStoreResolved = async (client, schemeId, branchId) => {
    const saleRow = await client.query(
        `SELECT resolved_value FROM targets.store_targets
          WHERE scheme_id = $1 AND branch_id = $2 AND head_slug = 'sale'`,
        [schemeId, branchId],
    );
    const saleTarget = Number(saleRow.rows[0]?.resolved_value || 0);
    await client.query(
        `UPDATE targets.store_targets
            SET resolved_value = CASE
                    WHEN method = 'ratio_of_total_sale' THEN ROUND($3 * param / 100.0, 2)
                    ELSE param
                END,
                updated_at = NOW()
          WHERE scheme_id = $1 AND branch_id = $2`,
        [schemeId, branchId, saleTarget],
    );
};

/** Validate a store-target payload before any write. Returns the rows to
 *  insert, the branches to full-replace and the rows that were skipped (no
 *  showroom, out of the caller's scope, no head). A non-numeric param is a
 *  400 naming the row; blank stays 0 and negative values save (OQ-16). */
const validateStoreTargetRows = (rows, isAllowed) => {
    const inserts = [], skipped = [], touched = new Set();
    rows.forEach((r, index) => {
        const row = sourceRowOf(r, index);
        if (!isPlainObject(r))
            throw httpError(400, `Row ${row} is not a showroom target row.`, { code: 'INVALID_TARGET_INPUT', details: { row } });
        const branchId = Number(r.branch_id);
        const head = textOf(r.head_slug);
        if (!Number.isSafeInteger(branchId) || branchId <= 0) {
            skipped.push({ row, branch_id: r.branch_id ?? null, head_slug: head || null, reason: 'missing_showroom' });
            return;
        }
        if (!isAllowed(branchId)) {
            skipped.push({ row, branch_id: branchId, head_slug: head || null, reason: 'out_of_scope' });
            return;
        }
        touched.add(branchId);
        /* {branch_id, clear: true} replaces that showroom with no targets: it is
           wiped like every touched branch and nothing is inserted. A deliberate
           clear is not a row missing its head, so it is not reported as skipped. */
        if (r.clear === true) return;
        if (!head) {
            skipped.push({ row, branch_id: branchId, head_slug: null, reason: 'missing_head' });
            return;
        }
        const where = { label: `Row ${row} (showroom ${branchId} · ${head})`, details: { row, branch_id: branchId, head_slug: head } };
        const param = numberInput(r.param, { field: 'param', fieldLabel: 'target value', where, blank: 0, limit: LIMITS.storeParam });
        // sale is always ₹ (it's the base for the % heads)
        const method = head === 'sale' ? 'absolute'
                     : (r.method === 'ratio_of_total_sale' ? 'ratio_of_total_sale' : 'absolute');
        inserts.push({ row, branchId, head, method, param, note: r.note || null, where });
    });
    /* A % tier resolves against the branch's sale target in SQL; refuse one
       whose ₹ value could not be stored rather than failing the transaction. */
    const saleBase = new Map();
    for (const t of inserts) if (t.head === 'sale') saleBase.set(t.branchId, Math.max(saleBase.get(t.branchId) || 0, Math.abs(t.param)));
    for (const t of inserts) {
        if (t.method !== 'ratio_of_total_sale') continue;
        if (!fitsColumn(((saleBase.get(t.branchId) || 0) * t.param) / 100, LIMITS.resolved)) {
            throw httpError(400, `${t.where.label}: target value is too large for this showroom's sale target.`,
                { code: 'INVALID_TARGET_INPUT', details: { ...t.where.details, field: 'param' } });
        }
    }
    return { inserts, skipped, touched: [...touched] };
};

/** Replace store targets. rows: [{branch_id, head_slug, method, param, note}]
 *  A head may appear MULTIPLE times (tiers, e.g. diamond 9/10/12.5%).
 *  Strategy: full-replace every branch present in the payload, so adds,
 *  edits AND removals all take effect. Sale is forced to ₹ (absolute).
 *  Every row is validated before the first DELETE; the response lists the
 *  rows that were skipped. */
export const saveStoreTargets = async ({ month, rows, user, reason = null, sourceRef = null }) => {
    if (!Array.isArray(rows)) throw httpError(400, 'rows[] required.', { code: 'INVALID_TARGET_INPUT' });
    const periodMonth = normMonth(month).slice(0, 7);
    const allow = allowedBranchIds(user);
    const isAllowed = (bid) => allow === null || allow.includes(Number(bid));
    const { inserts, skipped, touched } = validateStoreTargetRows(rows, isAllowed);
    const why = optionalChangeReason(reason);

    const scheme = await ensureScheme(month, user);
    assertEditable(scheme, user);
    await ensureHeads();

    const branchIds = [...touched].sort((a, b) => a - b);
    let broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        /* One writer per month's showroom targets, then the rows this save
           replaces, locked: the audited before-state is exactly what is wiped. */
        await lockConfig(client, 'targets.store_targets', scheme.id);
        const before = await readStoreTargetsState(client, scheme.id, periodMonth, branchIds, { lock: true });
        // wipe the touched branches, then re-insert their rows with tier numbers
        for (const bid of touched) {
            await client.query(
                `DELETE FROM targets.store_targets WHERE scheme_id = $1 AND branch_id = $2`,
                [scheme.id, bid],
            );
        }
        const tierCounter = new Map();   // "branch|head" → next tier
        for (const { branchId, head, method, param, note } of inserts) {
            const tkey = `${branchId}|${head}`;
            const tier = (tierCounter.get(tkey) || 0) + 1;
            tierCounter.set(tkey, tier);
            await client.query(
                `INSERT INTO targets.store_targets
                       (scheme_id, branch_id, head_slug, tier, method, param, resolved_value, note)
                 VALUES ($1, $2, $3, $4, $5, $6, $6, $7)`,
                [scheme.id, branchId, head, tier, method, param, note],
            );
        }
        for (const bid of touched) await recomputeStoreResolved(client, scheme.id, bid);
        if (branchIds.length) {
            await writeTargetsChange(client, {
                entityType: 'target_scheme', schemeId: scheme.id, user, before,
                after: await readStoreTargetsState(client, scheme.id, periodMonth, branchIds),
                reason: why, sourceRef,
            });
        }
        await client.query('COMMIT');
    } catch (e) {
        broken = await rollback(client);
        throw e;
    } finally {
        client.release(broken);
    }
    return { ...(await getStoreTargets({ month, user })), skipped };
};

/* ═══════════════════════════════════════════════════════════════════════
   RSO SALARY + TARGETS
   ═══════════════════════════════════════════════════════════════════════ */

/* ─── Paid by the role held now, until the month is finalized ────────────
   Owner 1-Oct-2026: "role ke hisab se chale" — a person is paid under the
   role they hold, and changing someone's role moves their incentive by
   itself. An RSO made Other Staff or Floor Manager leaves the RSO side,
   target and all, and joins that role's payout; a Floor Manager made RSO
   leaves the Floor Manager payout. "Incentive finalize karne se pehle pehle
   hona chahiye, finalize ke baad hua to change nahi hoga": until a month is
   finalized its payout follows the roles as they are now, and a finalized
   month is a frozen snapshot that a later role change never touches (only an
   admin's Re-finalize recomputes it, with the roles of that moment). */
const RSO_ROLE = 'user';   // the RSO login role; role strings are payout maths, never rename one

/* hr.staff is kept once found (it is never dropped); a test database may not have it. */
let _staffTable = false;
const hasStaffTable = async () => {
    if (_staffTable) return true;
    const { rows } = await pool.query(`SELECT to_regclass('hr.staff') IS NOT NULL AS present`);
    _staffTable = rows[0]?.present === true;
    return _staffTable;
};

/** The role on record for each rso_key now: an active login account's role,
 *  else an active staff record's, else an inactive login account's. A key
 *  with none is an RSO imported by emp code who has no login yet. */
const currentRoles = async () => {
    const staff = await hasStaffTable();
    const { rows } = await pool.query(`SELECT emp_code, role, is_active, FALSE AS staff_record FROM hr.employees
        ${staff ? 'UNION ALL SELECT emp_code, staff_role, is_active, TRUE FROM hr.staff' : ''}`);
    const rank = (r) => (r.staff_record ? (r.is_active ? 2 : 0) : (r.is_active ? 3 : 1));
    const best = new Map();
    for (const r of rows) {
        const key = keyFromEmpCode(r.emp_code);
        const held = key ? best.get(key) : null;
        if (key && rank(r) > (held ? rank(held) : 0)) best.set(key, r);
    }
    return new Map([...best].map(([key, r]) => [key, r.role]));
};
/** True when a role is on record for the key and it is not RSO. */
const notAnRso = (roleOf, key) => { const role = roleOf.get(key); return Boolean(role) && role !== RSO_ROLE; };

/* Live maps for emp-code → RSO employee (role 'user') and branch id → branch.
   Branch is resolved LIVE from hr.employees so that importing a target by emp
   code first, then creating the user later, auto-fills the branch. */
let _branchMapsCache = null;
let _branchMapsAt = 0;
const BRANCH_MAPS_TTL_MS = 60 * 1000;   // employees/branches change rarely; 60s still feels live
const liveBranchMaps = async () => {
    if (_branchMapsCache && Date.now() - _branchMapsAt < BRANCH_MAPS_TTL_MS) return _branchMapsCache;
    const [emps, br] = await Promise.all([
        pool.query(`SELECT emp_code, full_name, branch_id FROM hr.employees WHERE is_active AND role = 'user'`),
        // HISTORICAL: id → label map for saved RSO rows, including since-closed showrooms.
        pool.query(`SELECT id, code, name FROM core.branches`),
    ]);
    const empByKey = new Map();
    for (const e of emps.rows) { const k = keyFromEmpCode(e.emp_code); if (k) empByKey.set(k, e); }
    const branchById = new Map(br.rows.map((b) => [b.id, b]));
    _branchMapsCache = { empByKey, branchById }; _branchMapsAt = Date.now();
    return _branchMapsCache;
};

/** Saved RSO salaries + targets for the month (for the dashboard). Branch is
 *  resolved LIVE from the employee record (emp code); non-admins are scoped
 *  by that resolved branch. A saved target counts only for someone who is an
 *  RSO now (currentRoles); the others come back in `not_rso` with their role,
 *  so a page can say why they are absent. byRole false skips that filter: a
 *  finalized snapshot is scoped by showroom only, never re-judged by role. */
export const getRsoSaved = async ({ month, user, scheme: schemeArg, byRole = true }) => {
    const scheme = schemeArg !== undefined ? schemeArg : await getScheme(month);
    if (!scheme) return { scheme: null, salaries: [], targets: [], not_rso: [] };
    const allow = allowedBranchIds(user);
    if (allow !== null && !allow.length) return { scheme, salaries: [], targets: [], not_rso: [] };

    const [{ empByKey, branchById }, sal, tgt, roleOf] = await Promise.all([
        liveBranchMaps(),
        pool.query(`SELECT rso_key, rso_name, emp_code, salary, branch_id FROM targets.rso_salary WHERE scheme_id = $1`, [scheme.id]),
        pool.query(`SELECT rso_key, head_slug, method, multiple, param, resolved_value FROM targets.rso_targets WHERE scheme_id = $1`, [scheme.id]),
        byRole ? currentRoles() : new Map(),
    ]);

    const salaries = [], notRso = [];
    for (const r of sal.rows) {
        const emp = empByKey.get(r.rso_key);
        const branchId = emp?.branch_id ?? r.branch_id ?? null;          // scoping branch (assigned ?? import)
        if (allow !== null && (branchId == null || !allow.includes(Number(branchId)))) continue;
        /* Paid by role (owner 1-Oct-2026). A key with no role on record at all
           is an RSO imported by emp code who has no login yet: still counted. */
        if (notAnRso(roleOf, r.rso_key)) {
            notRso.push({ rso_key: r.rso_key, emp_code: r.emp_code, rso_name: r.rso_name, role: roleOf.get(r.rso_key), branch_id: branchId });
            continue;
        }
        // DISPLAY showroom = only the created user's assigned branch (Org→Users); "—" otherwise
        const dispBr = emp?.branch_id != null ? branchById.get(Number(emp.branch_id)) : null;
        salaries.push({ branch_id: branchId, branch_code: dispBr?.code ?? null, branch_name: dispBr?.name ?? null,
            user_exists: !!emp,
            rso_key: r.rso_key, rso_name: emp?.full_name ?? r.rso_name, emp_code: r.emp_code, salary: r.salary });
    }
    const kept = new Set(salaries.map((s) => s.rso_key));
    return { scheme, salaries, targets: tgt.rows.filter((t) => kept.has(t.rso_key)), not_rso: notRso };
};

/** RSO grid for the Set-RSO page — driven by hr.employees (the created
 *  users), branch taken from the employee record, paginated. Saved salary +
 *  multiples (if any) are merged in. Employees without an emp code are
 *  flagged (no_emp_code) so the page can alert. */
export const getRsoGrid = async ({ month, user, page = 1, perPage = PAGINATION_PAGE_SIZE, q = '', unpaged = false }) => {
    const scheme = await getScheme(month);
    const allow = allowedBranchIds(user);
    if (allow !== null && !allow.length) return { scheme, rows: [], page: 1, perPage, total: 0 };
    const ownKey = user?.role === 'user' ? keyFromEmpCode(user.emp_code) : null;
    if (user?.role === 'user' && !ownKey) return { scheme, rows: [], page: 1, perPage, total: 0 };

    const [{ empByKey, branchById }, roleOf, removals] = await Promise.all([
        liveBranchMaps(),
        /* Display only (who is listed): a failed read lists everyone with a
           saved target rather than leaving the page empty. The payout's own
           read (getRsoSaved) is never softened like this. */
        currentRoles().catch((e) => {
            console.warn('[targets] roles unavailable for the RSO grid:', e.message);
            return new Map();
        }),
        getRsoRemovalMap(),
    ]);

    /* saved salary + targets (imported by emp code; may have no user yet) */
    const salByKey = new Map();
    const tgtMap = new Map();
    if (scheme) {
        const sal = await pool.query(
            `SELECT rso_key, rso_name, emp_code, salary, branch_id FROM targets.rso_salary WHERE scheme_id = $1`, [scheme.id]);
        for (const r of sal.rows) salByKey.set(r.rso_key, r);
        const tgt = await pool.query(
            `SELECT rso_key, head_slug, method, multiple, param FROM targets.rso_targets WHERE scheme_id = $1`, [scheme.id]);
        for (const r of tgt.rows) tgtMap.set(`${r.rso_key}|${r.head_slug}`, r);
    }

    /* grid = union of RSO employees (role user) + imported-target emp codes */
    const keys = new Set([...empByKey.keys(), ...salByKey.keys()]);
    const all = [];
    for (const key of keys) {
        if (rsoRemovedInMonth(removals.get(key), month)) continue;
        // This endpoint is callable by RSOs too: salary/target visibility is
        // own-only, including record counts and searches, before pagination.
        if (ownKey && key !== ownKey) continue;
        const emp = empByKey.get(key);
        const sal = salByKey.get(key);
        const branchId = emp?.branch_id ?? sal?.branch_id ?? null;        // used for branch scoping
        if (allow !== null && (branchId == null || !allow.includes(Number(branchId)))) continue;
        // DISPLAY showroom ONLY when a user account exists with a branch (Org→Users);
        // imported-only rows (user not added) show "—" until the user is created.
        const br = emp?.branch_id != null ? branchById.get(Number(emp.branch_id)) : null;
        const heads = {};
        for (const slug of ['sale', 'diamond', 'antique', 'kitty', 'collection']) {
            const t = tgtMap.get(`${key}|${slug}`);
            heads[slug] = t ? { method: t.method, multiple: t.multiple, param: t.param } : {};
        }
        /* Paid by role (owner 1-Oct-2026): someone who is no longer an RSO
           (made Other Staff, Floor Manager…) leaves the RSO list, target and
           all; the payout does not count a target they kept. */
        if (notAnRso(roleOf, key)) continue;
        all.push({
            emp_code: emp?.emp_code ?? sal?.emp_code ?? key.replace(/^E:/, ''),
            rso_key: key, no_emp_code: false, user_exists: !!emp,
            removal_version: rsoRemovalVersion(key, removals.get(key)),
            rso_name: emp?.full_name ?? sal?.rso_name ?? '',
            branch_id: branchId, branch_code: br?.code ?? null, branch_name: br?.name ?? null,
            salary: sal?.salary ?? '',
            heads,
        });
    }
    all.sort((a, b) => String(a.rso_name || a.emp_code).localeCompare(String(b.rso_name || b.emp_code)));

    const needle = String(q || '').trim().toLowerCase();
    const filtered = needle
        ? all.filter((r) => `${r.rso_name || ''} ${r.emp_code || ''} ${r.branch_code || ''}`.toLowerCase().includes(needle))
        : all;

    /* unpaged: the RSO targets template needs every RSO in scope. The page cap
       (200) is for the screen; applied to the template it silently dropped the
       201st RSO onward, leaving them no row to be given a target from. */
    if (unpaged) return { scheme, total: filtered.length, page: 1, perPage: filtered.length, rows: filtered };
    const p  = Math.max(1, Number(page) || 1);
    const pp = Math.max(1, Math.min(200, Number(perPage) || PAGINATION_PAGE_SIZE));
    return { scheme, total: filtered.length, page: p, perPage: pp,
             rows: filtered.slice((p - 1) * pp, (p - 1) * pp + pp) };
};

/** Save RSO salary + per-head multiples. IDENTITY = emp_code.
 *  rows: [{emp_code, rso_name, branch_id, salary, heads:[{head_slug,method,multiple,param} | {head_slug, clear: true}]}]
 *  A head the row does not name is left as saved (Excel imports rely on it).
 *  {head_slug, clear: true} is the Set RSO Targets page blanking a saved
 *  target: that (month, RSO, head) row is deleted in the same locked,
 *  audited transaction, so it no longer reappears or pays, and the payout
 *  reads it as a blank target counted as 0 (owner decision OQ-16). */
export const saveRsoTargets = async ({ month, rows, user, reason = null, sourceRef = null }) => {
    if (!Array.isArray(rows)) throw httpError(400, 'rows[] required.', { code: 'INVALID_TARGET_INPUT' });
    const periodMonth = normMonth(month).slice(0, 7);
    const why = optionalChangeReason(reason);
    const allow = allowedBranchIds(user);
    const { empByKey } = await liveBranchMaps();

    /* Validate every row and build de-duped value sets in JS BEFORE any write,
       then bulk-upsert (fast over remote DB). Blank salary stays ₹0 (OQ-16);
       a salary / multiple / amount that is not a number is a 400 naming the
       row and emp code. Rows that cannot be saved are listed in `skipped`. */
    const salByKey = new Map();              // rso_key → [branch, key, name, emp, salary]
    const tgtByKeyHead = new Map();          // "key|head" → [key, head, method, mult, param, resolved]
    const clearByKeyHead = new Map();        // "key|head" → [key, head]: a saved target the page blanked
    const skipped = [];
    /* Several rows for one emp code merge, as they always did: a later row
       overwrites the salary, showroom and name, and only the targets it names;
       an earlier row's other targets still save. The earlier row is reported
       with exactly which fields a later row overwrote. */
    const setBy = new Map();                 // "key" (salary) or "key|head" → payload row that last set it
    const merged = new Map();                // earlier payload index → its skipped entry
    const claim = (slot, fields, index, row, empCode) => {
        const earlier = setBy.get(slot);
        setBy.set(slot, { index, row, empCode });
        if (!earlier || earlier.index === index) return;
        let entry = merged.get(earlier.index);
        if (!entry) {
            entry = { row: earlier.row, emp_code: earlier.empCode, reason: 'merged_with_later_row', overwritten: [] };
            merged.set(earlier.index, entry);
            skipped.push(entry);
        }
        entry.overwritten.push(...fields.map((field) => ({ field, by_row: row })));
    };
    rows.forEach((r, index) => {
        const row = sourceRowOf(r, index);
        if (!isPlainObject(r))
            throw httpError(400, `Row ${row} is not an RSO target row.`, { code: 'INVALID_TARGET_INPUT', details: { row } });
        const key = keyFromEmpCode(r.emp_code);
        if (!key) { skipped.push({ row, emp_code: textOf(r.emp_code) || null, reason: 'missing_emp_code' }); return; }   // no emp code → cannot track
        const empCode = textOf(r.emp_code);
        const where = (head) => ({
            label: `Row ${row} (emp code ${empCode}${head ? ` · ${head}` : ''})`,
            details: { row, emp_code: empCode, ...(head ? { head_slug: head } : {}) },
        });
        let branchId = null;
        if (r.branch_id !== undefined && r.branch_id !== null && textOf(r.branch_id) !== '') {
            branchId = numberInput(r.branch_id, { field: 'branch_id', fieldLabel: 'showroom', where: where(), integer: true, limit: 2 ** 31 });
            if (branchId <= 0) {
                throw httpError(400, `${where().label}: showroom must be a valid showroom.`,
                    { code: 'INVALID_TARGET_INPUT', details: { ...where().details, field: 'branch_id' } });
            }
        }
        branchId = branchId ?? empByKey.get(key)?.branch_id ?? null;
        if (allow !== null && (branchId == null || !allow.includes(Number(branchId)))) {   // out-of-scope
            skipped.push({ row, emp_code: empCode, reason: 'out_of_scope' });
            return;
        }
        const salary = numberInput(r.salary, { field: 'salary', fieldLabel: 'salary', where: where(), blank: 0, limit: LIMITS.salary });
        if (r.heads !== undefined && r.heads !== null && !Array.isArray(r.heads)) {
            throw httpError(400, `${where().label}: heads must be a list.`,
                { code: 'INVALID_TARGET_INPUT', details: { ...where().details, field: 'heads' } });
        }
        const heads = [];
        (r.heads || []).forEach((h, headIndex) => {
            if (!isPlainObject(h)) {
                throw httpError(400, `${where().label}: target ${headIndex + 1} is not a target.`,
                    { code: 'INVALID_TARGET_INPUT', details: { ...where().details, field: 'heads' } });
            }
            const head = textOf(h.head_slug);
            if (!head) { skipped.push({ row, emp_code: empCode, head_index: headIndex + 1, reason: 'missing_head' }); return; }
            /* An explicit clear carries no value: it deletes that saved target. */
            if (h.clear === true) { heads.push({ head, clear: true }); return; }
            const method = h.method === 'absolute' ? 'absolute' : 'salary_multiple';
            /* null/absent stays null; a blank string is 0, exactly as Number('') was. */
            const optional = (value, field, fieldLabel, limit) => (value === null || value === undefined ? null
                : numberInput(value, { field, fieldLabel, where: where(head), blank: 0, limit }));
            const multiple = optional(h.multiple, 'multiple', 'multiple', LIMITS.multiple);
            const param    = optional(h.param, 'param', 'amount', LIMITS.rsoParam);
            const resolved = method === 'absolute' ? (param || 0) : Math.round((salary * (multiple || 0)) * 100) / 100;
            if (!fitsColumn(resolved, LIMITS.resolved)) {
                throw httpError(400, `${where(head).label}: target is too large.`,
                    { code: 'INVALID_TARGET_INPUT', details: { ...where(head).details, field: method === 'absolute' ? 'param' : 'multiple' } });
            }
            heads.push({ head, values: [key, head, method, multiple, param, resolved] });
        });
        claim(key, ['salary', 'branch_id', 'rso_name'], index, row, empCode);
        salByKey.set(key, [branchId, key, r.rso_name || key, r.emp_code ?? null, salary]);
        /* In payload order, so the last word on a head wins: a value or a clear. */
        for (const { head, clear, values } of heads) {
            const slot = `${key}|${head}`;
            claim(slot, [`heads.${head}`], index, row, empCode);
            if (clear) { tgtByKeyHead.delete(slot); clearByKeyHead.set(slot, [key, head]); }
            else { clearByKeyHead.delete(slot); tgtByKeyHead.set(slot, values); }
        }
    });
    if (!salByKey.size) return { ok: true, saved: 0, skipped };

    const scheme = await ensureScheme(month, user);
    assertEditable(scheme, user);
    await ensureHeads();

    const rsoKeys = [...salByKey.keys()].sort();
    await ensureRsoStatus();
    let broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        /* One writer per month's RSO targets; the rows this save overwrites are
           locked and kept as the audited before-state. */
        await lockRsoRemoval(client);
        const removals = await getRsoRemovalMap(client);
        const removedKeys = rsoKeys.filter((key) => rsoRemovedInMonth(removals.get(key), month));
        if (removedKeys.length) throw httpError(409,
            'An RSO in this save was removed from target entry. Reload the list; only a Super Admin can restore them.',
            { code: 'RSO_REMOVED_FROM_TARGETS', details: { rso_keys: removedKeys } });
        await lockConfig(client, 'targets.rso_targets', scheme.id);
        const before = await readRsoTargetsState(client, scheme.id, periodMonth, rsoKeys, { lock: true });
        /* Cleared targets: only (month, RSO, head) rows of RSOs in this save,
           each already scope-checked above. The locked before-state holds them
           and the after-state does not, so the audit records the removal. */
        if (clearByKeyHead.size) {
            const cleared = [...clearByKeyHead.values()];
            await client.query(
                `DELETE FROM targets.rso_targets t
                  USING unnest($2::text[], $3::text[]) AS c(rso_key, head_slug)
                  WHERE t.scheme_id = $1 AND t.rso_key = c.rso_key AND t.head_slug = c.head_slug`,
                [scheme.id, cleared.map(([key]) => key), cleared.map(([, head]) => head)],
            );
        }
        await bulkUpsert(client, {
            table: 'targets.rso_salary',
            cols: ['scheme_id', 'branch_id', 'rso_key', 'rso_name', 'emp_code', 'salary'],
            rows: [...salByKey.values()].map((values) => [scheme.id, ...values]),
            conflict: 'scheme_id, rso_key',
            update: 'branch_id = EXCLUDED.branch_id, rso_name = EXCLUDED.rso_name, emp_code = EXCLUDED.emp_code, salary = EXCLUDED.salary, updated_at = NOW()',
        });
        if (tgtByKeyHead.size) {
            await bulkUpsert(client, {
                table: 'targets.rso_targets',
                cols: ['scheme_id', 'rso_key', 'head_slug', 'method', 'multiple', 'param', 'resolved_value'],
                rows: [...tgtByKeyHead.values()].map((values) => [scheme.id, ...values]),
                conflict: 'scheme_id, rso_key, head_slug',
                update: 'method = EXCLUDED.method, multiple = EXCLUDED.multiple, param = EXCLUDED.param, resolved_value = EXCLUDED.resolved_value, updated_at = NOW()',
            });
        }
        await writeTargetsChange(client, {
            entityType: 'target_scheme', schemeId: scheme.id, user, before,
            after: await readRsoTargetsState(client, scheme.id, periodMonth, rsoKeys),
            reason: why, sourceRef,
        });
        await client.query('COMMIT');
    } catch (e) {
        broken = await rollback(client);
        throw e;
    } finally {
        client.release(broken);
    }
    return { ok: true, saved: salByKey.size, skipped };
};

/** Sales RSOs (this month, in scope) whose name carries NO emp code → these
 *  sales cannot be attributed to a tracked RSO. Surfaced as an alert so ops
 *  can fix the POS/sales rsoname. */
export const listRsosMissingEmpCode = async ({ month, user, page = 1, perPage = PAGINATION_PAGE_SIZE }) => {
    const pm = normMonth(month);
    const params = [pm];
    const scope = salesBranchScope(user, params);
    const { rows } = await pool.query(
        `SELECT _branch_id AS branch_id, rsoname,
                COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
           FROM sales.transactions
          WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month')
            AND rsoname IS NOT NULL AND TRIM(rsoname) <> ''
            ${scope}
          GROUP BY _branch_id, rsoname`,
        params,
    );
    const ordered = rows
        .filter((r) => rsoKeyOf(r.rsoname) == null && !isExcludedRso(r.rsoname))
        .map((r) => ({ branch_id: r.branch_id, rsoname: r.rsoname, value: Number(r.value || 0) }))
        .sort((a, b) => b.value - a.value);
    const p = Math.max(1, Number(page) || 1);
    const pp = Math.max(1, Number(perPage) || PAGINATION_PAGE_SIZE);
    const total = ordered.length;
    return {
        rows: ordered.slice((p - 1) * pp, p * pp),
        total,
        page: p,
        perPage: pp,
        pages: Math.max(1, Math.ceil(total / pp)),
    };
};

/* ── RSO active/inactive status (dismiss from the "no target" alert) ──
   Stored per emp-code rso_key in targets.rso_status; the table is created on
   demand so this works without a manual migrate. Inactive RSOs are hidden
   from the untargeted alert. */
let _rsoStatusReady = null;
const ensureRsoStatus = async () => {
    if (!_rsoStatusReady) {
        _rsoStatusReady = pool.query(`
            CREATE TABLE IF NOT EXISTS targets.rso_status (
                rso_key    TEXT PRIMARY KEY,
                is_active  BOOLEAN NOT NULL DEFAULT TRUE,
                rso_name   TEXT,
                updated_by TEXT,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
            ALTER TABLE targets.rso_status ADD COLUMN IF NOT EXISTS target_removed_from_month DATE;
            ALTER TABLE targets.rso_status ADD COLUMN IF NOT EXISTS target_removal_revision INTEGER NOT NULL DEFAULT 0;
        `).catch((e) => { _rsoStatusReady = null; throw e; });
    }
    return _rsoStatusReady;
};
const getRsoStatusMap = async () => {
    await ensureRsoStatus();
    const m = new Map();
    const { rows } = await pool.query(`SELECT rso_key, is_active FROM targets.rso_status`);
    for (const r of rows) m.set(r.rso_key, r.is_active);
    return m;
};

/* Target-list removal is intentionally separate from is_active, which remains
 * the manager-editable no-target alert setting. Saved pay and login state are
 * never changed here. A short shared writer lock prevents an in-flight save,
 * Excel import or copy from reintroducing an RSO after removal commits. */
const lockRsoRemoval = (client) => lockConfig(client, 'targets.rso_removal', 0);
const RSO_REMOVAL_SQL = `SELECT rso_key, rso_name,
    to_char(target_removed_from_month, 'YYYY-MM') AS removed_from_month,
    target_removal_revision AS removal_revision FROM targets.rso_status`;
const rsoRemovalVersion = (key, state) => digestRows('rso_target_removal',
    [key, state?.removed_from_month ?? null, Number(state?.removal_revision ?? 0)]);
const rsoRemovedInMonth = (state, month) => Boolean(state?.removed_from_month
    && state.removed_from_month <= normMonth(month).slice(0, 7));
const getRsoRemovalMap = async (db = pool) => {
    if (db === pool) await ensureRsoStatus();
    const { rows } = await db.query(RSO_REMOVAL_SQL);
    return new Map(rows.map((row) => [row.rso_key, row]));
};
const assertRsoRemovalAdmin = (user) => {
    if (user?.role !== 'super_admin') throw httpError(403, 'Only a Super Admin can remove or restore an RSO in target entry.');
};
const removalResult = (key, state, changed = false) => ({ ok: true, changed, rso_key: key,
    removed_from_month: state?.removed_from_month ?? null, removal_version: rsoRemovalVersion(key, state) });

/** The removed register does not depend on sales activity or saved targets. */
export const listRemovedRsos = async ({ month, user, page = 1, perPage = PAGINATION_PAGE_SIZE, q = '' }) => {
    assertRsoRemovalAdmin(user);
    const period = normMonth(month).slice(0, 7);
    const states = await getRsoRemovalMap();
    const needle = String(q || '').trim().toLowerCase();
    const rows = [...states.values()].filter((state) => rsoRemovedInMonth(state, period))
        .filter((state) => !needle || `${state.rso_name || ''} ${state.rso_key}`.toLowerCase().includes(needle))
        .sort((a, b) => String(a.rso_name || a.rso_key).localeCompare(String(b.rso_name || b.rso_key)))
        .map((state) => ({ rso_key: state.rso_key, emp_code: state.rso_key.slice(2), rso_name: state.rso_name || state.rso_key,
            removed_from_month: state.removed_from_month, removal_version: rsoRemovalVersion(state.rso_key, state) }));
    const pp = PAGINATION_PAGE_SIZE;
    const pages = Math.max(1, Math.ceil(rows.length / pp));
    const p = Math.max(1, Number(page) || 1);
    return { rows: rows.slice((p - 1) * pp, p * pp), total: rows.length, page: p, pages, perPage: pp };
};

export const setRsoTargetRemoval = async ({ month, user, rso_key, removed, expectedVersion, reason = null, sourceRef = null }) => {
    assertRsoRemovalAdmin(user);
    requireEntityActor(user);
    const period = normMonth(month).slice(0, 7);
    if (typeof rso_key !== 'string' || !/^E:\d+$/.test(rso_key)
        || !Number.isSafeInteger(Number(rso_key.slice(2))) || Number(rso_key.slice(2)) <= 0)
        throw httpError(400, 'Choose a valid RSO employee code.', { code: 'INVALID_RSO_KEY' });
    const key = keyFromEmpCode(rso_key.slice(2));
    if (typeof removed !== 'boolean') throw httpError(400, 'removed must be true or false.');
    if (typeof expectedVersion !== 'string' || !expectedVersion) throw configNotLoaded();
    const why = requireChangeReason(reason, removed ? 'remove this RSO from target entry' : 'restore this RSO to target entry');
    await ensureRsoStatus();
    const client = await pool.connect();
    let broken;
    try {
        await client.query('BEGIN');
        await lockRsoRemoval(client);
        const before = (await client.query(`${RSO_REMOVAL_SQL} WHERE rso_key = $1 FOR UPDATE`, [key])).rows[0] ?? null;
        if (expectedVersion !== rsoRemovalVersion(key, before)) throw staleConfig(removalResult(key, before));
        const fromMonth = removed ? (before?.removed_from_month && before.removed_from_month < period ? before.removed_from_month : period) : null;
        if ((before?.removed_from_month ?? null) === fromMonth) {
            await client.query('COMMIT');
            return removalResult(key, before);
        }
        const employee = (await client.query(`SELECT full_name FROM hr.employees
            WHERE substring(emp_code from '[0-9]+')::numeric = $1::numeric AND role = 'user'
            ORDER BY is_active DESC, id LIMIT 1`, [key.slice(2)])).rows[0];
        const saved = (await client.query(`SELECT rso_name FROM targets.rso_salary WHERE rso_key = $1 ORDER BY scheme_id DESC LIMIT 1`, [key])).rows[0];
        if (!employee && !saved && !before?.removed_from_month) throw httpError(404, 'This RSO is no longer in target entry. Reload the list.');
        const name = employee?.full_name || saved?.rso_name || before?.rso_name || key;
        await client.query(`INSERT INTO targets.rso_status (rso_key, rso_name, target_removed_from_month, target_removal_revision)
            VALUES ($1, $2, $3::date, 1)
            ON CONFLICT (rso_key) DO UPDATE SET rso_name = EXCLUDED.rso_name,
                target_removed_from_month = EXCLUDED.target_removed_from_month,
                target_removal_revision = targets.rso_status.target_removal_revision + 1`,
        [key, name, fromMonth ? `${fromMonth}-01` : null]);
        const after = (await client.query(`${RSO_REMOVAL_SQL} WHERE rso_key = $1`, [key])).rows[0];
        const scheme = await ensureScheme(period, user, client);
        await writeTargetsChange(client, { entityType: 'target_scheme', schemeId: scheme.id, user,
            before: { period_month: period, part: 'rso_target_removal', rso_key: key, removal: before },
            after: { period_month: period, part: 'rso_target_removal', rso_key: key, removal: after }, reason: why, sourceRef });
        await client.query('COMMIT');
        return removalResult(key, after, true);
    } catch (e) {
        broken = await rollback(client);
        throw e;
    } finally { client.release(broken); }
};
/* The audited state of one RSO's alert status. A missing row means active
   (the column default): the alert shows every RSO nobody has hidden. */
const RSO_STATUS_STATE_SQL = 'SELECT rso_key, is_active, rso_name FROM targets.rso_status WHERE rso_key = $1';

/** Hide an RSO from (is_active false) or restore them to (true) the
 *  "no target set" alert — admin and manager dismiss/restore.
 *
 *  Owner decision U165 (OWNER_DECISIONS_2026-09-14.md, eighth batch): each
 *  hide or restore is recorded permanently with who, when and why. A reason
 *  is required (3-500 characters, else 422 REASON_REQUIRED), and the change
 *  writes one audit.entity_change_events row (entity 'rso_alert_status',
 *  entity_id = the numeric emp code) in the same transaction, with the
 *  before-state read FOR UPDATE. Asking for the status the RSO already has
 *  (a missing row counts as active) writes nothing and records no event.
 *  Returns { rso_key, is_active, changed }. */
export const setRsoStatus = async ({ rso_key, is_active, rso_name = null, user = null, reason = null, sourceRef = null }) => {
    if (!canSet(user)) throw Object.assign(new Error('You cannot change RSO alert status.'), { status: 403 });
    if (typeof rso_key !== 'string' || !/^E:\d+$/.test(rso_key)
        || !Number.isSafeInteger(Number(rso_key.slice(2)))) {
        throw Object.assign(new Error('Invalid rso_key (expected "E:<emp_code>").'), { status: 400 });
    }
    if (typeof is_active !== 'boolean')
        throw Object.assign(new Error('is_active must be true or false.'), { status: 400 });
    const key = keyFromEmpCode(rso_key.slice(2));
    /* The audit row is keyed by the numeric emp code, which must be positive. */
    const empNumber = Number(key.slice(2));
    if (!Number.isSafeInteger(empNumber) || empNumber <= 0) {
        throw Object.assign(new Error('Invalid rso_key: emp code 0 is not an RSO.'), { status: 400 });
    }
    const why = requireChangeReason(reason, is_active ? 'restore this RSO to the alert' : 'hide this RSO from the no-target alert');
    requireEntityActor(user);   // a real signed-in account, before any database work
    const name = typeof rso_name === 'string' && rso_name.trim() ? rso_name.trim() : null;
    const updatedBy = user?.email || user?.id || null;
    await ensureRsoStatus();
    let broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        if (!seesAllBranches(user)) {
            // A status is global to the employee code, so historical sales in
            // one permitted branch do not authorize suppressing another RSO.
            // Lock the live identity then its roster row until the write commits.
            const employees = await client.query(`SELECT e.id, e.branch_id, e.role, e.is_active
                FROM hr.employees e
                WHERE substring(e.emp_code from '[0-9]+')::numeric = $1::numeric
                ORDER BY e.id FOR SHARE OF e`, [key.slice(2)]);
            const employee = employees.rows[0];
            if (employees.rows.length !== 1 || !employee.is_active || employee.role !== 'user')
                throw Object.assign(new Error('This RSO status requires an admin or an authorized showroom assignment.'), { status: 403 });
            const branch = await client.query(`SELECT id FROM core.v_active_branches
                WHERE is_active = TRUE AND id = $1 AND id = ANY($2::int[])
                FOR SHARE`, [employee.branch_id, allowedBranchIds(user)]);
            if (!branch.rows.length)
                throw Object.assign(new Error('This RSO status requires an admin or an authorized showroom assignment.'), { status: 403 });
        }
        /* Before-state under FOR UPDATE. When no row exists yet, a concurrent
           first write can still insert one: ON CONFLICT DO NOTHING waits for
           it, and the re-read then locks that row as the before-state. */
        let before = (await client.query(`${RSO_STATUS_STATE_SQL}${FOR_UPDATE}`, [key])).rows[0] ?? null;
        let after = null;
        if (!before) {
            if (is_active) {
                await client.query('COMMIT');   // no row is already active: nothing to restore
                return { rso_key: key, is_active, changed: false };
            }
            after = (await client.query(
                `INSERT INTO targets.rso_status (rso_key, is_active, rso_name, updated_by)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (rso_key) DO NOTHING
                 RETURNING rso_key, is_active, rso_name`,
                [key, is_active, name, updatedBy])).rows[0] ?? null;
            if (!after) before = (await client.query(`${RSO_STATUS_STATE_SQL}${FOR_UPDATE}`, [key])).rows[0] ?? null;
        }
        if (before) {
            if (before.is_active === is_active) {
                await client.query('COMMIT');   // already in that state: no write, no event
                return { rso_key: key, is_active, changed: false };
            }
            after = (await client.query(
                `UPDATE targets.rso_status
                    SET is_active = $2, rso_name = COALESCE($3, rso_name), updated_by = $4, updated_at = NOW()
                  WHERE rso_key = $1
              RETURNING rso_key, is_active, rso_name`,
                [key, is_active, name, updatedBy])).rows[0];
        }
        await writeEntityChangeTx(client, {
            entityType: 'rso_alert_status', entityId: empNumber, action: before ? 'update' : 'create',
            actor: user, before, after, reason: why, sourceRef,
        });
        await client.query('COMMIT');
    } catch (e) {
        broken = await rollback(client);   // a connection that could not roll back is discarded (W1-08)
        throw e;
    } finally { client.release(broken); }
    return { rso_key: key, is_active, changed: true };
};

/** RSOs (with an emp code) who have ACTIVITY this month — SALES or KITTY — but
 *  NO target set yet, so the owner doesn't miss assigning them a target.
 *  Excludes admin/system names; RSOs marked inactive are split out so the UI
 *  can hide (and restore) them. Each status queue is independently paged. */
export const listRsosSalesNoTarget = async ({ month, user, status: requestedStatus = 'active', page = 1, perPage = PAGINATION_PAGE_SIZE }) => {
    const pm = normMonth(month);
    const scheme = await getScheme(month);
    const byKey = new Map();   // rso_key → { rso_key, name, value, kitty, branches:Set }
    const normCode = (c) => String(c || '').toUpperCase().trim().replace(/^\d+\s*-\s*/, '');
    const add = (key, name, field, amt, branchCode) => {
        if (!key || isExcludedRso(name)) return;
        const cur = byKey.get(key) || { rso_key: key, name: name || key, value: 0, kitty: 0, branches: new Set() };
        cur[field] += Number(amt || 0);
        if (!cur.name && name) cur.name = name;
        const bc = normCode(branchCode);
        if (bc) cur.branches.add(bc);
        byKey.set(key, cur);
    };

    // SALES candidates (branch-scoped for non-admins)
    {
        const params = [pm];
        const scope = salesBranchScope(user, params);
        const { rows } = await pool.query(
            `SELECT rsoname, code, COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
               FROM sales.transactions
              WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month')
                AND rsoname IS NOT NULL AND TRIM(rsoname) <> '' ${scope}
              GROUP BY rsoname, code`, params);
        for (const r of rows) add(rsoKeyOf(r.rsoname), parseRso(r.rsoname).name, 'value', r.value, r.code);
    }

    // KITTY candidates (branch-scoped on kitty._branch_id; rso_key already parsed)
    try {
        const params = [pm];
        const allow = allowedBranchIds(user);
        let scope = '';
        if (allow !== null) {
            if (!allow.length) scope = 'AND 1=0';
            else { params.push(allow); scope = `AND _branch_id = ANY($${params.length}::int[])`; }
        }
        const { rows } = await pool.query(
            `SELECT rso_key, MAX(rso_name) AS rso_name, code, COALESCE(SUM(new_value_total), 0)::float AS kitty
               FROM kitty.monthly_performance
              WHERE period_month = $1 AND rso_key IS NOT NULL ${scope}
              GROUP BY rso_key, code`, params);
        for (const r of rows) add(r.rso_key, r.rso_name, 'kitty', r.kitty, r.code);
    } catch (e) { if (e.code !== '42P01') console.warn('[targets] untargeted kitty:', e.message); }

    // exclude RSOs that already have a target row this month
    const saved = new Set();
    if (scheme) {
        const s = await pool.query(`SELECT rso_key FROM targets.rso_salary WHERE scheme_id = $1`, [scheme.id]);
        for (const row of s.rows) saved.add(row.rso_key);
    }
    const status = await getRsoStatusMap();
    const removals = await getRsoRemovalMap();
    const rows = [], inactive = [];
    for (const x of byKey.values()) {
        if (rsoRemovedInMonth(removals.get(x.rso_key), month)) continue;
        if (saved.has(x.rso_key)) continue;
        if (x.value <= 0 && x.kitty <= 0) continue;     // no real activity this month → don't nag
        x.branch_codes = [...x.branches].sort();        // showroom(s) the RSO appeared in
        delete x.branches;
        (status.get(x.rso_key) === false ? inactive : rows).push(x);
    }
    const bySize = (a, b) => (b.value + b.kitty) - (a.value + a.kitty);
    rows.sort(bySize); inactive.sort(bySize);

    const statusKey = requestedStatus === 'inactive' ? 'inactive' : 'active';
    const selected = statusKey === 'inactive' ? inactive : rows;
    const p = Math.max(1, Number(page) || 1);
    const pp = Math.max(1, Number(perPage) || PAGINATION_PAGE_SIZE);
    const total = selected.length;
    return {
        status: statusKey,
        rows: selected.slice((p - 1) * pp, p * pp),
        total,
        page: p,
        perPage: pp,
        pages: Math.max(1, Math.ceil(total / pp)),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   INCENTIVE CONFIG (Phase 2 — RSO). Set/edit/lock/save per Monthly Scheme.
   Everything is data (slabs/bonuses/gates/settings change monthly). The
   per-RSO payout COMPUTATION is a separate later step.
   ═══════════════════════════════════════════════════════════════════════ */

const prevMonthKey = (month) => {
    const m = String(month || '').match(/^(\d{4})-(\d{2})/);
    if (!m) return null;
    let y = Number(m[1]), mo = Number(m[2]) - 1;
    if (mo < 1) { mo = 12; y -= 1; }
    return `${y}-${String(mo).padStart(2, '0')}`;
};

/* The owner's CURRENT spec (2026-06) — used ONLY as an editable starting
   template when a month has no saved config yet (and no previous month to
   copy). It is never silently written; the admin reviews + Saves it. */
const DEFAULT_INCENTIVE = {
    settings: { kitty_basis: 'net_after_refund', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' },
    slabs: {
        kitty:      [{ threshold_pct: 0, rate: 3, rate_type: 'pct' }, { threshold_pct: 100, rate: 5, rate_type: 'pct' }, { threshold_pct: 150, rate: 8, rate_type: 'pct' }, { threshold_pct: 350, rate: 9, rate_type: 'pct' }, { threshold_pct: 500, rate: 10, rate_type: 'pct' }],
        diamond:    [{ threshold_pct: 0, rate: 0.25, rate_type: 'pct' }, { threshold_pct: 50, rate: 0.5, rate_type: 'pct' }, { threshold_pct: 100, rate: 1, rate_type: 'pct' }],
        antique:    [{ threshold_pct: 0, rate: 0.10, rate_type: 'pct' }, { threshold_pct: 50, rate: 0.20, rate_type: 'pct' }, { threshold_pct: 100, rate: 0.35, rate_type: 'pct' }, { threshold_pct: 150, rate: 0.50, rate_type: 'pct' }],
        collection: [{ threshold_pct: 90, rate: 1000, rate_type: 'flat' }, { threshold_pct: 100, rate: 1500, rate_type: 'flat' }],
    },
    tagBonuses: [
        { head_slug: 'diamond', main_category: null, tag_threshold: 40000, bonus_pct: 0.50, min_tier: 2 },
        { head_slug: 'antique', main_category: null, tag_threshold: 40000, bonus_pct: 0.25, min_tier: 2 },
    ],
    /* direction: 'down' = metric < threshold → slabs down (penalty);
       'up' = metric ≥ threshold → slabs up (reward, owner 2026-07-05).
       slabs_down is the magnitude for BOTH directions. No up-rows are
       seeded — the owner adds them per month with his own thresholds. */
    gates: [
        { head_slug: 'diamond', gate_metric: 'store_total_sale',     gate_category: null, threshold_pct: 80, slabs_down: 1, direction: 'down' },
        { head_slug: 'antique', gate_metric: 'store_total_sale',     gate_category: null, threshold_pct: 80, slabs_down: 1, direction: 'down' },
        { head_slug: 'kitty',   gate_metric: 'kitty_vs_store_kitty', gate_category: null, threshold_pct: 80, slabs_down: 1, direction: 'down' },
        { head_slug: 'kitty',   gate_metric: 'collection',          gate_category: null, threshold_pct: 75, slabs_down: 1, direction: 'down' },
    ],
    specialTags: [],   // owner uploads these via CSV
};

/* Create the incentive tables on demand (so it works without a manual
   migrate); memoised so concurrent callers don't race. */
let _incentiveReady = null;
const ensureIncentive = async () => {
    if (!_incentiveReady) {
        _incentiveReady = pool.query(`
            /* A saved empty staff gate list must not become the legacy
               implicit gates again. The month already exists independently
               of RSO incentive_settings and its Kitty-period fallback. */
            ALTER TABLE targets.schemes ADD COLUMN IF NOT EXISTS staff_incentive_gates_configured TEXT[] NOT NULL DEFAULT '{}';
            ALTER TABLE targets.schemes ADD COLUMN IF NOT EXISTS sale_included_others TEXT[] NOT NULL DEFAULT '{}';
            CREATE TABLE IF NOT EXISTS targets.incentive_slabs (
                id SERIAL PRIMARY KEY,
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                head_slug TEXT NOT NULL, staff_class TEXT NOT NULL DEFAULT 'rso',
                tier SMALLINT NOT NULL, threshold_pct NUMERIC(14,8) NOT NULL,
                rate NUMERIC(18,8) NOT NULL, rate_type TEXT NOT NULL DEFAULT 'pct' CHECK (rate_type IN ('pct','flat')),
                note TEXT, UNIQUE (scheme_id, head_slug, staff_class, tier));
            /* What a Diamond / Antique slab threshold is measured on (owner
               9-Oct-2026): 'own_target' (every month before Oct-2026) or
               'showroom_share'. Same guarded add as db/targets-schema.sql. */
            ALTER TABLE targets.incentive_slabs ADD COLUMN IF NOT EXISTS basis TEXT NOT NULL DEFAULT 'own_target';
            CREATE TABLE IF NOT EXISTS targets.incentive_tag_bonuses (
                id SERIAL PRIMARY KEY,
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                head_slug TEXT NOT NULL, staff_class TEXT NOT NULL DEFAULT 'rso',
                main_category TEXT, tag_threshold NUMERIC(14,2) NOT NULL,
                bonus_pct NUMERIC(12,8) NOT NULL, min_tier SMALLINT NOT NULL DEFAULT 1, note TEXT);
            CREATE TABLE IF NOT EXISTS targets.incentive_gates (
                id SERIAL PRIMARY KEY,
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                head_slug TEXT NOT NULL, staff_class TEXT NOT NULL DEFAULT 'rso',
                gate_metric TEXT NOT NULL, gate_category TEXT,
                threshold_pct NUMERIC(14,8) NOT NULL, slabs_down SMALLINT NOT NULL DEFAULT 1, note TEXT);
            ALTER TABLE targets.incentive_gates ADD COLUMN IF NOT EXISTS direction TEXT NOT NULL DEFAULT 'down';
            CREATE TABLE IF NOT EXISTS targets.incentive_settings (
                scheme_id INTEGER PRIMARY KEY REFERENCES targets.schemes(id) ON DELETE CASCADE,
                kitty_basis TEXT NOT NULL DEFAULT 'net_after_refund' CHECK (kitty_basis IN ('net_after_refund','gross')),
                kitty_from_instalment SMALLINT NOT NULL DEFAULT 6,
                premature_on_net BOOLEAN NOT NULL DEFAULT TRUE,
                kitty_negative_deduct_pct NUMERIC(12,8) NOT NULL DEFAULT 0,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_by TEXT);
            ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS kitty_negative_deduct_pct NUMERIC(12,8) NOT NULL DEFAULT 0;
            ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS kitty_periods_count SMALLINT NOT NULL DEFAULT 1;
            ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS kitty_negative_basis TEXT NOT NULL DEFAULT 'fixed_pct';
            /* Its CHECK ('fixed_pct', 'prev_period_slab', 'carry_next_period',
               owner 16-Oct-2026) is db/targets-schema.sql's, widened on an
               older database by migrations/2026_10_16_kitty_carry_next_period.sql.
               Nothing here adds or drops one: the save writes only those three. */
            /* The month's "Kitty on bill" rule (owner 9-Oct-2026), whole, as
               the save normalised it. NULL = never set for this month. */
            ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS kitty_bill JSONB;
            CREATE TABLE IF NOT EXISTS targets.incentive_special_tags (
                id SERIAL PRIMARY KEY,
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL DEFAULT 'rso', main_category TEXT, tag_id TEXT NOT NULL,
                rate NUMERIC(18,8) NOT NULL, rate_type TEXT NOT NULL DEFAULT 'pct' CHECK (rate_type IN ('pct','flat')), note TEXT);
            CREATE INDEX IF NOT EXISTS idx_inc_special_scheme ON targets.incentive_special_tags (scheme_id);
            CREATE TABLE IF NOT EXISTS targets.incentive_payouts (
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                rso_key TEXT NOT NULL, emp_code TEXT, rso_name TEXT,
                branch_id INTEGER, branch_code TEXT,
                total NUMERIC(14,2) NOT NULL DEFAULT 0, breakdown JSONB,
                PRIMARY KEY (scheme_id, rso_key));
            ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS finalized_at TIMESTAMPTZ;
            ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS finalized_by TEXT;
            ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS grand_total NUMERIC(16,2);
            /* Staff (SM/FM/Other) payout snapshot — kept SEPARATE from the RSO
               incentive_payouts table so RSO finalize stays untouched. */
            CREATE TABLE IF NOT EXISTS targets.staff_payouts (
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL, subject_key TEXT NOT NULL,
                emp_code TEXT, name TEXT, branch_id INTEGER, branch_code TEXT,
                total NUMERIC(14,2) NOT NULL DEFAULT 0, breakdown JSONB,
                PRIMARY KEY (scheme_id, staff_class, subject_key));
            CREATE TABLE IF NOT EXISTS targets.staff_payout_runs (
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL, finalized_at TIMESTAMPTZ, finalized_by TEXT,
                grand_total NUMERIC(16,2), PRIMARY KEY (scheme_id, staff_class));
            /* Pre-2026-09-06 databases still carry the old low-scale rate and
               threshold columns, and CREATE TABLE IF NOT EXISTS above does NOT
               change an existing one, so Postgres would keep rounding a 0.00025
               slab rate to 0.0003 at Save. Same guarded widen as
               db/targets-schema.sql (no-op once applied). */
            DO $inc_rate_scale$
            DECLARE c RECORD;
            BEGIN
                FOR c IN SELECT * FROM (VALUES
                    ('incentive_slabs',        'rate',                      'NUMERIC(18,8)'),
                    ('incentive_special_tags', 'rate',                      'NUMERIC(18,8)'),
                    ('incentive_tag_bonuses',  'bonus_pct',                 'NUMERIC(12,8)'),
                    ('incentive_settings',     'kitty_negative_deduct_pct', 'NUMERIC(12,8)'),
                    ('incentive_slabs',        'threshold_pct',             'NUMERIC(14,8)'),
                    ('incentive_gates',        'threshold_pct',             'NUMERIC(14,8)')
                ) AS v(tbl, col, newtype)
                LOOP
                    IF EXISTS (SELECT 1 FROM information_schema.columns
                                WHERE table_schema='targets' AND table_name=c.tbl
                                  AND column_name=c.col AND numeric_scale < 8) THEN
                        EXECUTE format('ALTER TABLE targets.%I ALTER COLUMN %I TYPE %s', c.tbl, c.col, c.newtype);
                    END IF;
                END LOOP;
            END
            $inc_rate_scale$;
        `).catch((e) => { _incentiveReady = null; throw e; });
    }
    return _incentiveReady;
};

/* ─── Two per-month choices added on 9-Oct-2026 (owner-confirmed) ────────
   Both are saved data of the month and default to what every earlier month
   does, so a month that never chose them is worked out exactly as before.
     · "Slab picked by" (targets.incentive_slabs.basis), Diamond and Antique
       only: what the slab threshold is measured on.
     · "Kitty on bill" (targets.incentive_settings.kitty_bill): a flat amount
       per qualifying sale bill, paid at the rate of the bill's item mix. No
       amount, percentage, multiple, share or mix is a constant here: they
       are typed on the screen and stored. Which bills qualify is told by the
       shape the month's rule was saved in (KITTY_BILL_UPSELL below):
         - by upsell % (owner 10-Oct-2026 afternoon): the bill's upsell,
           (invoice amount − SLS amount paid on it) ÷ invoice amount, is a
           set percentage or more;
         - by upsell as a multiple (owner, that midday): the bill's invoice
           amount is a set multiple of the SLS amount paid on it, or more;
         - a rule saved before that midday names no method: its Kitty (SLS +
           Draw discount) is a set share of the bill value, or more. What the
           bill value is, is stored too (owner 10-Oct-2026 morning, "Bill
           value from"): the bill's MRP with tax, or its final sale price
           with tax. */
const SLAB_BASIS_HEADS = ['diamond', 'antique'];
const SLAB_BASES = ['own_target', 'showroom_share'];
const defaultSlabBasis = () => ({ diamond: 'own_target', antique: 'own_target' });
/** Each head's saved basis, read from its tier-1 slab row (every row of a
 *  head carries the same one). A head with no row of its own is own_target. */
const slabBasisOf = (slabRows) => {
    const basis = defaultSlabBasis(), lowestTier = {};
    for (const row of slabRows) {
        if (!SLAB_BASIS_HEADS.includes(row.head_slug)) continue;
        const tier = Number(row.tier);
        if (lowestTier[row.head_slug] !== undefined && tier >= lowestTier[row.head_slug]) continue;
        lowestTier[row.head_slug] = tier;
        basis[row.head_slug] = row.basis === 'showroom_share' ? 'showroom_share' : 'own_target';
    }
    return basis;
};
/* The three rates a bill can be paid at, in the order the rule lists its
   amounts; a mix key joins the main categories on a bill in a fixed order. */
const KITTY_BILL_CLASSES = ['gold_plain', 'antique', 'diamond'];
const KITTY_BILL_MIX_ORDER = ['gold_plain', 'diamond', 'antique'];
const KITTY_BILL_MIX_KEYS = ['gold_plain', 'diamond', 'antique', 'gold_plain+diamond', 'diamond+antique', 'gold_plain+antique', 'gold_plain+diamond+antique'];
const KITTY_BILL_LABELS = { gold_plain: 'Gold Plain', antique: 'Antique', diamond: 'Diamond' };
/* "Bill value from" (owner 10-Oct-2026: "muje aap option dedo UI me he
   Finalsales pricewithtxa se krna h ya MRPWITHTAX se"): what the rule's share
   is measured against, as the value ONE sale line counts for in the bill
   reader's SQL (kittyBills). The final sale price is what is left after the
   discount, so against it a discount of a third of the price already reads
   as 50%, and the owner's draw bill (Draw discount 70,000, final price
   10,336, MRP 80,335.85) reads 677%; against the MRP it reads 87%.
   A rule saved before 10-Oct-2026 has no `base` and is on the final sale
   price, as it has always been paid: a release must not move a saved month.
   On MRP a line counts at the greater of the two magnitudes, its MRP and its
   final sale price (builder decision, 10-Oct-2026). The MRP is the price
   before discounts, so one that is missing, 0 or below the final price is a
   gap in the data; read as it stands it would shrink the bill and let it
   qualify too easily. The line counts in the direction it counts on the
   final price: against the bill when it is a return (qty < 0, whichever sign
   the source gave it) or its price is negative. So a line with no MRP counts
   exactly what it counts on the final price, a negative line with a blank
   quantity (the sales sync stores it as 0) included.
   These two fixed texts are the only difference between the two statements
   and the only way the choice reaches SQL: the reader picks one by the
   checked value of the rule and never places anything the rule holds. */
const KITTY_BILL_LINE_VALUE = Object.freeze({
    final_price_with_tax: 'CASE WHEN qty < 0 THEN -ABS(COALESCE(finalsalepricewithtax, 0)) ELSE COALESCE(finalsalepricewithtax, 0) END',
    mrp_with_tax: '(CASE WHEN qty < 0 OR COALESCE(finalsalepricewithtax, 0) < 0 OR (COALESCE(finalsalepricewithtax, 0) = 0 AND COALESCE(mrpwithtax, 0) < 0) THEN -1 ELSE 1 END) * GREATEST(ABS(COALESCE(mrpwithtax, 0)), ABS(COALESCE(finalsalepricewithtax, 0)))',
});
const KITTY_BILL_BASES = Object.keys(KITTY_BILL_LINE_VALUE);
/** Was a rule's base sent, or stored? A rule saved before 10-Oct-2026 has
 *  none, and a page loaded before that release sends none. */
const kittyBillHasBase = (rule) => rule.base !== undefined;
/** The base a rule is on: its own, and the final sale price when it has none. */
const kittyBillBaseOf = (rule) => (kittyBillHasBase(rule) ? rule.base : 'final_price_with_tax');
/* How a bill qualifies, by upsell (owner 10-Oct-2026 midday: "agar 50000 sls
   value h or invoice amount 100000 ya usse jayda h to hum usko 25,50,100 wala
   incenitve denge ... invoice amount >= sls*2"). That redefined the rule. It
   was the Kitty DISCOUNT of the sale lines at a set share of the bill or
   MORE; it is the bill's INVOICE AMOUNT at `min_multiple` times the SLS
   amount PAID on it or more, both read from the Payment-Wise Collection data
   (kittyUpsellBills). The owner's own rows: SLS 40,000 on a bill of 84,930
   qualifies (2.12 times), SLS 54,321 on a bill of 54,321 does not.
   A rule on this method says so (`method`) and holds `min_multiple` in place
   of the share and the base. A rule saved before that has no `method`: it
   stays on the discount share, read, checked, compared, paid and shown as it
   always was, until a Super admin saves the rule again. A release must not
   move a saved month, and nothing is migrated.
   That afternoon the owner said it in the owner's own formula ("muje upsell
   pr dena h ab yaha (Invoice_Amt-SLS)/Invoice_Amt: if Value Get >=50% usko
   dena h 25,50,100 wala samjhe ab ye final h"). The rule is entered, stored,
   tested and shown as an upsell %: (invoice amount − SLS amount) ÷ invoice
   amount, at the month's `min_upsell_pct` or more. At the owner's 50 that is
   the test a multiple of 2 makes ((I − S) ÷ I ≥ 50% is I ≥ 2 × S for I > 0),
   so the same six of the owner's ten rows qualify and nobody's pay moves: SLS
   40,000 on a bill of 84,930 is an upsell of 52.90%, SLS 54,321 on a bill of
   54,321 one of 0%. The owner did not recognise the rule in a multiple.
   So a stored rule is one of three shapes, told by its keys:
     A  no `method`: the discount share, saved before that midday;
     B  `method` and no `min_upsell_pct`: by upsell as a multiple
        (`min_multiple`), saved by that midday's release, or since by a page
        loaded before the afternoon's, where no rule by upsell % is in effect;
     C  `method` and `min_upsell_pct`: by upsell %, with no multiple, share
        or base. A rule that holds both figures (no release stores one) is
        this shape.
   Each stays the shape it was saved in, with its own test, head and words,
   until a Super admin saves the rule again: the same reason, a release must
   not move a saved month. */
const KITTY_BILL_UPSELL = 'sls_upsell';
/** Was a rule's method sent, or stored? A rule saved before 10-Oct-2026
 *  midday has none, and a page loaded before that release sends none. */
const kittyBillHasMethod = (rule) => rule.method !== undefined;
/** Was a rule's minimum upsell % sent, or stored? A rule by upsell saved
 *  before 10-Oct-2026 afternoon has none (it holds a multiple), and a page
 *  loaded before that release sends none. */
const kittyBillHasUpsellPct = (rule) => rule.min_upsell_pct !== undefined;
/* What a bill by upsell is tested on and what its row shows for it, by the
   key the rule holds its minimum under, as the fixed texts of the reader's
   SQL (kittyUpsellBills). `i` is the bill's payment side: its invoice amount
   and the SLS amount paid on it, both NUMERIC, and $5 the month's minimum.
   Both tests are a multiplication against the minimum, never a division by
   it and never a figure worked out of it beforehand (no "100 − the %" in
   JavaScript: a double would move the boundary), so a bill at exactly the
   minimum is never lost: 1,00,000 on 50,000 is exactly 50%, and 1,50,000 on
   1,00,000 (33.3333…%) is in at 33.33 and out at 33.34. What the row shows
   is cut to 2 decimals and never rounded, so 49.99999% does not read as 50
   nor 1.999 times as 2. Its divisor is guarded although every bill returned
   has both amounts above 0: where a plan works a division out is the
   planner's choice.
   These fixed texts are the only difference between the two statements and
   the only way the rule's shape reaches SQL: the reader picks a pair by the
   checked rule and never places anything the rule holds. */
const KITTY_BILL_UPSELL_BY = Object.freeze({
    min_multiple: Object.freeze({
        qualifies: 'i.invoice_amount >= i.sls_amount * $5::numeric',
        shown: 'TRUNC(i.invoice_amount / NULLIF(i.sls_amount, 0), 2)::float AS multiple',
    }),
    min_upsell_pct: Object.freeze({
        qualifies: '(i.invoice_amount - i.sls_amount) * 100 >= i.invoice_amount * $5::numeric',
        shown: 'TRUNC((i.invoice_amount - i.sls_amount) * 100 / NULLIF(i.invoice_amount, 0), 2)::float AS upsell_pct',
    }),
});

/** Has a month a plan of its own? Only when it has a list row of its own: a
 *  slab, tag bonus, gate or special tag row (owner 9-Oct-2026, "Dono kar do").
 *  A settings row alone is not a plan. The RSO targets Excel import writes one
 *  to carry kitty_periods_count, and Finalize used to insert a bare one; such
 *  a month then read as saved and ran on the template ladders with no gates,
 *  no tag bonus and no bill rule, with nobody having chosen that. The read
 *  (getIncentiveConfig) and a save's "what does this month have now"
 *  (resolveIncentiveChoices) both ask this one question. */
const planHasRows = (...lists) => lists.some((rows) => rows.length > 0);

/** Load raw incentive rows for a scheme id. `db` is the pool, or the client
 *  of a save's transaction: the pool runs the five reads side by side, a
 *  client runs them one at a time (pg rejects overlapping queries on one
 *  client; readScoringRows follows the same rule). */
const loadIncentiveFor = async (schemeId, db = pool) => {
    const reads = [
        `SELECT head_slug, tier, threshold_pct, rate, rate_type, basis FROM targets.incentive_slabs WHERE scheme_id=$1 AND staff_class='rso' ORDER BY head_slug, tier`,
        `SELECT head_slug, main_category, tag_threshold, bonus_pct, min_tier FROM targets.incentive_tag_bonuses WHERE scheme_id=$1 ORDER BY head_slug`,
        `SELECT head_slug, gate_metric, gate_category, threshold_pct, slabs_down, direction FROM targets.incentive_gates WHERE scheme_id=$1 AND staff_class='rso' ORDER BY head_slug, id`,
        `SELECT kitty_basis, kitty_from_instalment, premature_on_net, kitty_negative_deduct_pct, kitty_periods_count, kitty_negative_basis, kitty_bill FROM targets.incentive_settings WHERE scheme_id=$1`,
        `SELECT main_category, tag_id, rate, rate_type FROM targets.incentive_special_tags WHERE scheme_id=$1 ORDER BY main_category, tag_id`,
    ];
    let results;
    if (db === pool) results = await Promise.all(reads.map((sql) => db.query(sql, [schemeId])));
    else {
        results = [];
        for (const sql of reads) results.push(await db.query(sql, [schemeId]));
    }
    const [slabs, bonuses, gates, settings, special] = results;
    const slabsByHead = {};
    for (const s of slabs.rows) {
        (slabsByHead[s.head_slug] ||= []).push({ threshold_pct: Number(s.threshold_pct), rate: Number(s.rate), rate_type: s.rate_type });
    }
    /* The bill rule travels beside the Kitty settings, never inside them: the
       settings object keeps the six keys every reader of it already knows. */
    const { kitty_bill: storedBillRule, ...settingsRow } = settings.rows[0] || {};
    return {
        hasRows: planHasRows(slabs.rows, bonuses.rows, gates.rows, special.rows),
        slabs: slabsByHead,
        slabBasis: slabBasisOf(slabs.rows),
        tagBonuses: bonuses.rows.map((b) => ({ head_slug: b.head_slug, main_category: b.main_category, tag_threshold: Number(b.tag_threshold), bonus_pct: Number(b.bonus_pct), min_tier: b.min_tier })),
        gates: gates.rows.map((g) => ({ head_slug: g.head_slug, gate_metric: g.gate_metric, gate_category: g.gate_category, threshold_pct: Number(g.threshold_pct), slabs_down: g.slabs_down, direction: g.direction === 'up' ? 'up' : 'down' })),
        specialTags: special.rows.map((s) => ({ main_category: s.main_category, tag_id: s.tag_id, rate: Number(s.rate), rate_type: s.rate_type })),
        settings: settings.rows[0] ? settingsRow : null,
        kittyBill: isPlainObject(storedBillRule) ? storedBillRule : null,
    };
};

/** Incentive config for a month. Falls back: this month's saved → last
 *  month's (copy-forward) → DEFAULT template (owner's spec). `source` says
 *  which one. Through the API only super_admin/admin read it (the route's
 *  allowAdmin; owner 9-Oct-2026: an RSO or manager login reads its payout,
 *  never the month's plan); the payout engine reads it here for whoever is
 *  looking at a payout. Saving is super_admin/admin too, and the Kitty on
 *  bill rule is a Super admin's alone (resolveIncentiveChoices).
 *  slabBasis and kittyBill (9-Oct-2026) travel with the lists and settings
 *  of whichever source is used; the DEFAULT template is own_target / null.
 *
 *  Owner 9-Oct-2026 ("Dono kar do"): the month is SAVED only when it has a
 *  list row of its own (planHasRows). A month with only a settings row takes
 *  the same fallback as a month with nothing and keeps ONE value of its own,
 *  kitty_periods_count: the only value those writers set, and the one the
 *  Kitty sync reads for that month (kitty.service.js), so the engine and the
 *  sync still split the month the same way. Every other setting, slabBasis
 *  and kittyBill come from the fallback. */
export const getIncentiveConfig = async ({ month }) => {
    await ensureIncentive();
    const scheme = await getScheme(month);
    const wrap = (raw, source) => ({
        scheme: scheme || null,
        locked: scheme?.status === 'locked',
        source,
        settings: raw.settings || { ...DEFAULT_INCENTIVE.settings },
        slabs: raw.slabs && Object.keys(raw.slabs).length ? raw.slabs : { ...DEFAULT_INCENTIVE.slabs },
        /* The basis belongs to the ladders this scheme saved. With no slab row
           of its own the template ladders above are used, and they are the old
           plan: measured on the RSO's own target. */
        slabBasis: raw.slabs && Object.keys(raw.slabs).length ? raw.slabBasis : defaultSlabBasis(),
        tagBonuses: raw.tagBonuses?.length ? raw.tagBonuses : (source === 'default' ? DEFAULT_INCENTIVE.tagBonuses : raw.tagBonuses || []),
        gates: raw.gates?.length ? raw.gates : (source === 'default' ? DEFAULT_INCENTIVE.gates : raw.gates || []),
        specialTags: raw.specialTags || [],
        kittyBill: raw.kittyBill ?? null,
    });

    /* The month's own settings row when the month has no plan of its own
       (null when it has no settings row either). */
    let ownSettings = null;
    if (scheme) {
        const raw = await loadIncentiveFor(scheme.id);
        if (raw.hasRows) return wrap(raw, 'saved');
        ownSettings = raw.settings;
    }
    const withOwnPeriods = (config) => (ownSettings === null ? config : { ...config,
        settings: { ...config.settings, kitty_periods_count: ownSettings.kitty_periods_count ?? config.settings.kitty_periods_count } });
    const prev = await getScheme(prevMonthKey(month));
    if (prev) {
        const raw = await loadIncentiveFor(prev.id);
        if (raw.hasRows) return withOwnPeriods(wrap(raw, 'last_month'));
    }
    return withOwnPeriods({
        scheme: scheme || null,
        locked: scheme?.status === 'locked',
        source: 'default',
        settings: { ...DEFAULT_INCENTIVE.settings },
        slabs: JSON.parse(JSON.stringify(DEFAULT_INCENTIVE.slabs)),
        slabBasis: defaultSlabBasis(),
        tagBonuses: JSON.parse(JSON.stringify(DEFAULT_INCENTIVE.tagBonuses)),
        gates: JSON.parse(JSON.stringify(DEFAULT_INCENTIVE.gates)),
        specialTags: [],
        kittyBill: null,
    });
};

const HEAD_NAMES = { sale: 'Sale', diamond: 'Diamond', antique: 'Antique', kitty: 'Kitty', collection: 'Collection' };
const headName = (slug) => HEAD_NAMES[slug] || String(slug);
const notAnEntry = (label, details) => httpError(400, `${label} is not a valid entry.`, { code: 'INVALID_TARGET_INPUT', details });

/** Owner decision (24-Sep-2026, "Sort slabs by threshold on save"): a ladder
 *  is stored in the order the payout engine applies it — ascending by its
 *  threshold, equal thresholds keeping their entry order — so Slab 1, 2, 3
 *  (and a tag bonus's "From slab") mean the same rung on every screen. The
 *  engine already sorts every ladder this way before it picks a rung
 *  (computeIncentive, computeStaffPayout, scoringConfigFor), and Array sort is
 *  stable, so the stored order changes and no payout does. `key` reads the
 *  threshold; null sorts last (a scoring tier with no "up to" is the top band). */
export const sortLadder = (rows, key) => rows
    .map((row, index) => ({ row, index, at: key(row) == null ? Infinity : Number(key(row)) }))
    .sort((a, b) => (a.at - b.at) || (a.index - b.index))
    .map(({ row }) => row);

/** One head's slab ladder → [head, tier, threshold, rate, rate_type] rows,
 *  numbered in ascending threshold order (sortLadder). A slab with a blank
 *  threshold or rate is skipped (as it always was) and reported; a value that
 *  is not a number is a 400 naming the slab by its position as sent. */
const collectSlabRows = (list, head, inserts, skipped) => {
    const ladder = [];
    list.forEach((r, index) => {
        const row = index + 1;
        const where = { label: `${headName(head)} slab ${row}`, details: { list: 'slabs', head_slug: head, row } };
        if (r === null || r === undefined) { skipped.push({ ...where.details, reason: 'empty_row' }); return; }
        if (!isPlainObject(r)) throw notAnEntry(where.label, where.details);
        const threshold = numberInput(r.threshold_pct, { field: 'threshold_pct', fieldLabel: 'threshold', where, limit: LIMITS.threshold });
        const rate = numberInput(r.rate, { field: 'rate', fieldLabel: 'rate', where, limit: LIMITS.rate });
        if (threshold === null || rate === null) {
            skipped.push({ ...where.details, reason: threshold === null ? 'blank_threshold' : 'blank_rate' });
            return;
        }
        ladder.push([threshold, rate, r.rate_type === 'flat' ? 'flat' : 'pct']);
    });
    sortLadder(ladder, ([threshold]) => threshold)
        .forEach(([threshold, rate, rateType], index) => inserts.push([head, index + 1, threshold, rate, rateType]));
};

/** "Slab picked by" as a save sent it: undefined when the payload does not
 *  carry it, else the basis of each head it names. A head it does not name
 *  stays undefined too. saveIncentiveConfig decides what an absent one means
 *  (unchanged, or 422); here only what was sent is checked. */
const slabBasisInput = (raw) => {
    if (raw === undefined) return undefined;
    const details = { list: 'slabBasis' };
    if (!isPlainObject(raw)) throw notAnEntry('Slab picked by', details);
    const basis = {};
    for (const [head, value] of Object.entries(raw)) {
        if (!SLAB_BASIS_HEADS.includes(head)) {
            throw httpError(400, 'Slab picked by: only Diamond and Antique have this choice.',
                { code: 'INVALID_TARGET_INPUT', details: { ...details, head_slug: head, field: 'head_slug' } });
        }
        if (value === undefined) continue;
        if (!SLAB_BASES.includes(value)) {
            throw httpError(400, `${headName(head)}: slab picked by must be own_target or showroom_share.`,
                { code: 'INVALID_TARGET_INPUT', details: { ...details, head_slug: head, field: 'basis' } });
        }
        basis[head] = value;
    }
    return basis;
};

/** The "Kitty on bill" rule as a save sent it: undefined when the payload
 *  does not carry it, null when it clears the rule, else the complete
 *  normalised rule, which is what is stored. It is checked the same whether
 *  the rule is on or off, so a stored rule can always be switched on as it
 *  stands. Blank is refused, unlike a blank slab row: there is no row to
 *  skip, and a rule without its share or an amount cannot be applied.
 *  `base` ("Bill value from", owner 10-Oct-2026) is the one part that may be
 *  missing: a rule without it is on the final sale price (kittyBillBaseOf),
 *  and the rule returned always says which, so what is stored is complete.
 *  A base that is sent must be one of the two.
 *  A rule that names its method (owner 10-Oct-2026 midday, KITTY_BILL_UPSELL)
 *  is a rule by upsell. The method must be that one, and with it comes the
 *  minimum multiple, a number above 0, in place of the share and the base:
 *  neither is asked for, and neither is stored if it is sent. A rule without
 *  a method is a discount-share rule, checked and stored exactly as it was
 *  before the method existed.
 *  A rule by upsell that holds a minimum upsell % (owner 10-Oct-2026
 *  afternoon: "(Invoice_Amt-SLS)/Invoice_Amt: if Value Get >=50%") is a rule
 *  by upsell %, even when the key is there with a blank or a null in it: the
 *  % must be a number above 0 and below 100 (an upsell of 100% cannot happen
 *  on a bill that has an SLS amount), and the multiple, like the share and
 *  the base, is neither asked for nor stored. A rule by upsell without that
 *  key is one by multiple, as a page loaded before that release sends it,
 *  and is checked and stored exactly as that release did. */
const kittyBillInput = (raw) => {
    if (raw === undefined || raw === null) return raw;
    const where = { label: 'Kitty on bill', details: { list: 'kittyBill' } };
    if (!isPlainObject(raw)) throw notAnEntry(where.label, where.details);
    const refuse = (field, problem, extra = {}) => httpError(400, `${where.label}: ${problem}`,
        { code: 'INVALID_TARGET_INPUT', details: { ...where.details, ...extra, field } });
    const number = (field, fieldLabel, limit) => {
        const n = numberInput(raw[field], { field, fieldLabel, where, limit });
        if (n === null) throw refuse(field, `${fieldLabel} must be a number.`);
        return n;
    };
    const byUpsell = kittyBillHasMethod(raw);
    const byUpsellPct = byUpsell && kittyBillHasUpsellPct(raw);
    let minShare, minMultiple, minUpsellPct;
    if (byUpsell) {
        if (raw.method !== KITTY_BILL_UPSELL) throw refuse('method', `the method must be ${KITTY_BILL_UPSELL}.`);
        if (byUpsellPct) {
            minUpsellPct = number('min_upsell_pct', 'minimum upsell %', LIMITS.threshold);
            if (!(minUpsellPct > 0)) throw refuse('min_upsell_pct', 'minimum upsell % must be more than 0.');
            if (!(minUpsellPct < 100)) throw refuse('min_upsell_pct', 'minimum upsell % must be less than 100.');
        } else {
            minMultiple = number('min_multiple', 'minimum bill ÷ SLS', LIMITS.threshold);
            if (!(minMultiple > 0)) throw refuse('min_multiple', 'minimum bill ÷ SLS must be more than 0.');
        }
    } else {
        minShare = number('min_share_pct', 'minimum Kitty share %', LIMITS.threshold);
        if (!(minShare > 0)) throw refuse('min_share_pct', 'minimum Kitty share % must be more than 0.');
    }
    const amounts = {};
    for (const cls of KITTY_BILL_CLASSES) {
        const field = `amount_${cls}`, fieldLabel = `${KITTY_BILL_LABELS[cls]} bill amount`;
        amounts[field] = number(field, fieldLabel, LIMITS.rate);
        if (amounts[field] < 0) throw refuse(field, `${fieldLabel} cannot be negative.`);
    }
    if (!isPlainObject(raw.mix)) throw refuse('mix', 'the table of which rate a bill gets is missing.');
    const mix = {};
    for (const key of KITTY_BILL_MIX_KEYS) {   // exactly the seven mixes; any other key sent is dropped
        if (!KITTY_BILL_CLASSES.includes(raw.mix[key])) {
            throw refuse('mix', `choose the rate for a ${key.split('+').map((cls) => KITTY_BILL_LABELS[cls]).join(' + ')} bill.`, { mix: key });
        }
        mix[key] = raw.mix[key];
    }
    if (raw.others_as !== 'ignore' && raw.others_as !== 'gold_plain') throw refuse('others_as', 'Others items must be ignore or gold_plain.');
    if (byUpsellPct) return { enabled: raw.enabled === true, method: KITTY_BILL_UPSELL, min_upsell_pct: minUpsellPct, ...amounts, mix, others_as: raw.others_as };
    if (byUpsell) return { enabled: raw.enabled === true, method: KITTY_BILL_UPSELL, min_multiple: minMultiple, ...amounts, mix, others_as: raw.others_as };
    const base = kittyBillBaseOf(raw);
    if (!KITTY_BILL_BASES.includes(base)) throw refuse('base', 'Bill value from must be final_price_with_tax or mrp_with_tax.');
    return { enabled: raw.enabled === true, min_share_pct: minShare, ...amounts, mix, others_as: raw.others_as, base };
};

/** Does the rule a save sent say what the stored rule says? `sent` is null or
 *  a rule as kittyBillInput returned it; `stored` is null or the rule as it
 *  was read. No rule equals only no rule. Two rules are compared field by
 *  field the way kittyBillInput reads them: on or off, numbers as numbers (50
 *  and '50' are one number), the seven mixes, the Others choice and the base
 *  (owner 10-Oct-2026). A stored rule without a base is on the final sale
 *  price, so a rule sent back on the final sale price is that same rule,
 *  whether or not the stored one names it. A stored value that is blank or
 *  not a number, or a stored base that is neither of the two, equals nothing
 *  that can be sent.
 *  Two rules are the same only when they are on the same method (owner
 *  10-Oct-2026 midday) and agree on what that method measures a bill by: the
 *  minimum multiple by upsell; the minimum share and the base on the
 *  discount share. A rule by upsell never equals a discount-share rule,
 *  whatever else the two share, and a stored method that is not the one
 *  there is equals nothing that can be sent.
 *  Nor does a rule by upsell % (owner 10-Oct-2026 afternoon) ever equal one
 *  by multiple, not even 50% against a multiple of 2, which pay the same
 *  bills: they are two shapes, and each is stored, shown and worded as its
 *  own. Two rules by upsell % agree on the minimum upsell %; a stored rule
 *  that holds both figures is one by upsell %, so its multiple is not
 *  compared. */
const sameKittyBillRule = (sent, stored) => {
    if (sent === null || stored === null) return sent === stored;
    const sameNumber = (field) => { const n = readConfigNumber(stored[field]); return n !== null && n === sent[field]; };
    const sameAmountsAndMix = () => KITTY_BILL_CLASSES.every((cls) => sameNumber(`amount_${cls}`))
        && isPlainObject(stored.mix) && KITTY_BILL_MIX_KEYS.every((key) => sent.mix[key] === stored.mix[key])
        && sent.others_as === stored.others_as;
    if (kittyBillHasMethod(sent) || kittyBillHasMethod(stored)) {
        const byUpsellPct = kittyBillHasUpsellPct(sent);
        return sent.method === stored.method && byUpsellPct === kittyBillHasUpsellPct(stored)
            && sent.enabled === (stored.enabled === true) && sameNumber(byUpsellPct ? 'min_upsell_pct' : 'min_multiple') && sameAmountsAndMix();
    }
    return sent.enabled === (stored.enabled === true) && sameNumber('min_share_pct')
        && sameAmountsAndMix()
        && sent.base === kittyBillBaseOf(stored);
};

/** Validate an RSO incentive payload before any write. Every list the save
 *  replaces must be present — a missing list used to delete that list.
 *  slabBasis and kittyBill (9-Oct-2026) may be absent: each comes back
 *  undefined then, so the save can tell "not sent" from an explicit value.
 *  The same goes for the bill rule's base (10-Oct-2026): a discount-share
 *  kittyBill always names one, and kittyBillBaseSent says whether the payload
 *  did. The rule's method (10-Oct-2026 midday) needs no such flag: kittyBill
 *  names a method only when the payload did. Nor does its minimum upsell %
 *  (10-Oct-2026 afternoon): kittyBill holds one only when the payload did.
 *  The Kitty "Negative cut basis" does need one (owner 16-Oct-2026): a page
 *  loaded before the third basis ('carry_next_period') existed sends
 *  'fixed_pct' for a month on it, so a page that knows the third basis lists it in
 *  kittyNegativeBases, and carryBasisKnown says whether the payload did. */
const validateRsoIncentivePayload = (payload) => {
    if (!isPlainObject(payload) || !isPlainObject(payload.slabs) || !isPlainObject(payload.settings)
        || !['tagBonuses', 'gates', 'specialTags'].every((key) => Array.isArray(payload[key]))
        || !Object.values(payload.slabs).every((list) => Array.isArray(list))) throw configNotLoaded();
    const slabs = [], tagBonuses = [], gates = [], specialTags = [], skipped = [];
    for (const [head, list] of Object.entries(payload.slabs)) collectSlabRows(list, head, slabs, skipped);

    payload.tagBonuses.forEach((b, index) => {
        const where = { label: `Tag bonus ${index + 1}`, details: { list: 'tagBonuses', row: index + 1 } };
        if (b === null || b === undefined) { skipped.push({ ...where.details, reason: 'empty_row' }); return; }
        if (!isPlainObject(b)) throw notAnEntry(where.label, where.details);
        const threshold = numberInput(b.tag_threshold, { field: 'tag_threshold', fieldLabel: 'tag number threshold', where, limit: LIMITS.tagThreshold });
        const bonus = numberInput(b.bonus_pct, { field: 'bonus_pct', fieldLabel: 'bonus %', where, limit: LIMITS.smallPct });
        const minTier = numberInput(b.min_tier, { field: 'min_tier', fieldLabel: 'from slab', where, blank: 1, integer: true, limit: LIMITS.smallint }) || 1;
        const head = textOf(b.head_slug);
        if (threshold === null || bonus === null || !head) {
            skipped.push({ ...where.details, reason: !head ? 'missing_head' : threshold === null ? 'blank_tag_threshold' : 'blank_bonus' });
            return;
        }
        tagBonuses.push([head, b.main_category || null, threshold, bonus, minTier]);
    });
    payload.gates.forEach((g, index) => {
        const where = { label: `Gate ${index + 1}`, details: { list: 'gates', row: index + 1 } };
        if (g === null || g === undefined) { skipped.push({ ...where.details, reason: 'empty_row' }); return; }
        if (!isPlainObject(g)) throw notAnEntry(where.label, where.details);
        const threshold = numberInput(g.threshold_pct, { field: 'threshold_pct', fieldLabel: 'threshold', where, limit: LIMITS.threshold });
        const slabsDown = numberInput(g.slabs_down, { field: 'slabs_down', fieldLabel: 'slabs moved', where, blank: 1, integer: true, limit: LIMITS.smallint }) || 1;
        const metric = textOf(g.gate_metric), head = textOf(g.head_slug);
        if (!metric || threshold === null || !head) {
            skipped.push({ ...where.details, reason: !metric ? 'missing_metric' : !head ? 'missing_head' : 'blank_threshold' });
            return;
        }
        gates.push([head, metric, g.gate_category || null, threshold, slabsDown, g.direction === 'up' ? 'up' : 'down']);
    });
    payload.specialTags.forEach((t, index) => {
        const where = { label: `Special tag ${index + 1}`, details: { list: 'specialTags', row: index + 1 } };
        if (t === null || t === undefined) { skipped.push({ ...where.details, reason: 'empty_row' }); return; }
        if (!isPlainObject(t)) throw notAnEntry(where.label, where.details);
        const rate = numberInput(t.rate, { field: 'rate', fieldLabel: 'rate', where, limit: LIMITS.rate });
        const tagId = textOf(t.tag_id);
        if (!tagId || rate === null) { skipped.push({ ...where.details, reason: !tagId ? 'missing_tag_id' : 'blank_rate' }); return; }
        specialTags.push([t.main_category || null, tagId, rate, t.rate_type === 'flat' ? 'flat' : 'pct']);
    });

    const s = payload.settings;
    const where = { label: 'Kitty settings', details: { list: 'settings' } };
    const settings = {
        kitty_basis: s.kitty_basis === 'gross' ? 'gross' : 'net_after_refund',
        kitty_from_instalment: numberInput(s.kitty_from_instalment, { field: 'kitty_from_instalment', fieldLabel: 'from instalment', where, blank: 6, integer: true, limit: LIMITS.smallint }) || 6,
        premature_on_net: s.premature_on_net !== false,
        kitty_negative_deduct_pct: numberInput(s.kitty_negative_deduct_pct, { field: 'kitty_negative_deduct_pct', fieldLabel: 'negative kitty cut %', where, blank: 0, limit: LIMITS.smallPct }) || 0,
        /* K clamp 1..10: 1 = monthly (legacy); a fat-fingered 31/999 would
           multiply SP sync calls — 10 is already far beyond the owner's 1-4. */
        kitty_periods_count: Math.min(10, Math.max(1, Math.trunc(numberInput(s.kitty_periods_count, { field: 'kitty_periods_count', fieldLabel: 'kitty periods', where, blank: 1 }) || 1))),
        /* 'carry_next_period' (owner 16-Oct-2026): a negative cycle carries
           to the next one, and only the last cycle's negative is cut at the
           Deduct % (kittyCarryWindows). Anything else is the default flat %. */
        kitty_negative_basis: ['prev_period_slab', 'carry_next_period'].includes(s.kitty_negative_basis) ? s.kitty_negative_basis : 'fixed_pct',
    };
    return { slabs, tagBonuses, gates, specialTags, settings, skipped,
        slabBasis: slabBasisInput(payload.slabBasis), kittyBill: kittyBillInput(payload.kittyBill),
        kittyBillBaseSent: isPlainObject(payload.kittyBill) && kittyBillHasBase(payload.kittyBill),
        carryBasisKnown: Array.isArray(payload.kittyNegativeBases) && payload.kittyNegativeBases.includes('carry_next_period') };
};

/** The RSO incentive config of a scheme as audited: every list a save
 *  replaces (tag bonuses, gates and special tags are replaced for the whole
 *  scheme, so every staff class of them is kept) and the Kitty settings.
 *  The finalize stamps and updated_by/at are left out: they are not config.
 *  Numerics stay as the database returns them. Each slab row carries its
 *  basis and the settings carry the Kitty on bill rule (9-Oct-2026): both
 *  move pay, so a change of either alone must be on record. */
const readRsoIncentiveState = async (client, schemeId, periodMonth, { lock = false } = {}) => {
    const locking = lockClause(lock);
    const slabs = await client.query(
        `SELECT head_slug, tier, threshold_pct, rate, rate_type, basis, note FROM targets.incentive_slabs
          WHERE scheme_id=$1 AND staff_class='rso' ORDER BY head_slug, tier${locking}`, [schemeId]);
    const tagBonuses = await client.query(
        `SELECT head_slug, staff_class, main_category, tag_threshold, bonus_pct, min_tier, note FROM targets.incentive_tag_bonuses
          WHERE scheme_id=$1 ORDER BY id${locking}`, [schemeId]);
    const gates = await client.query(
        `SELECT head_slug, staff_class, gate_metric, gate_category, threshold_pct, slabs_down, direction, note FROM targets.incentive_gates
          WHERE scheme_id=$1 AND staff_class='rso' ORDER BY id${locking}`, [schemeId]);
    const specialTags = await client.query(
        `SELECT staff_class, main_category, tag_id, rate, rate_type, note FROM targets.incentive_special_tags
          WHERE scheme_id=$1 ORDER BY id${locking}`, [schemeId]);
    const settings = await client.query(
        `SELECT kitty_basis, kitty_from_instalment, premature_on_net, kitty_negative_deduct_pct, kitty_periods_count, kitty_negative_basis, kitty_bill
           FROM targets.incentive_settings WHERE scheme_id=$1${locking}`, [schemeId]);
    return {
        period_month: periodMonth, staff_class: 'rso',
        settings: settings.rows[0] ?? null,
        slabs: slabs.rows, tag_bonuses: tagBonuses.rows, gates: gates.rows, special_tags: specialTags.rows,
    };
};

/** What a save writes for "Slab picked by" and "Kitty on bill" (9-Oct-2026).
 *  A part the payload carries is written as sent. A part it does not carry
 *  (a tab opened before the release, an older caller) means "leave it as it
 *  is", and a save replaces the whole config, so that is honoured only while
 *  the month's effective value is the default: writing the default over a
 *  showroom-share ladder or a saved bill rule would move pay with nobody
 *  having chosen to. Then the save is refused (422) before anything is
 *  written. Effective = the month's own stored config (the before-state this
 *  transaction holds locked), else last month's when the month has none and
 *  that fallback applies (exactly what GET showed), else the default. The
 *  month has a stored config only when it has a list row of its own
 *  (planHasRows, the one definition GET uses too): with nothing but a
 *  settings row, as the RSO targets import leaves it, it is still on last
 *  month's choices.
 *
 *  The bill rule's base ("Bill value from", owner 10-Oct-2026) is such a
 *  part inside the rule. A page loaded before that release sends the rule
 *  without it, and a rule without a base is on the final sale price. That is
 *  what the month is on already, unless its effective rule is on MRP: there
 *  the save would put the month back on the final sale price with nobody
 *  having chosen to, so it is refused (422) the same way, whoever sends it.
 *
 *  So is the rule's method (owner 10-Oct-2026 midday). A page loaded before
 *  that release sends the rule without one, and a rule without a method is
 *  on the discount share. Where the month's effective rule is by upsell,
 *  that save would put the month back on the discount share with nobody
 *  having chosen to: refused (422) too, whoever sends it. Such a page names
 *  its base, so the month's effective rule is now looked up for every rule
 *  that comes without a method, and with no plan of its own in the month
 *  that means reading last month. A rule by upsell has no base and is never
 *  "a rule sent without its base": it is how a Super admin moves a month
 *  off the discount share, from either base.
 *
 *  And so is the minimum upsell % (owner 10-Oct-2026 afternoon). A page
 *  loaded before that release sends a rule by upsell with its multiple and
 *  no upsell %. Where the month's effective rule is by upsell %, that save
 *  would put the month back on a multiple with nobody having chosen to:
 *  refused (422) too, whoever sends it, and before the 403 for the same
 *  reason as the two above. So the month's effective rule is now looked up
 *  for a rule by multiple as well, and only a rule by upsell % in a complete
 *  payload needs no look at it: there is nothing in that one that a page
 *  could have failed to load. A rule by multiple is still taken where no
 *  rule by upsell % is in effect: on the discount share, on a multiple, or
 *  with no rule.
 *
 *  And so is the Kitty "Negative cut basis" (owner 16-Oct-2026). A page
 *  loaded before the third basis ('carry_next_period') existed (a tab left
 *  open over the publish, or the installed app, which only a new APK
 *  updates) shows a month on it as "Fixed % (below)" and sends 'fixed_pct'
 *  back with any save, even of one slab: every negative cycle of the month
 *  would be cut again, with nobody having chosen to. A page that knows the third basis lists it
 *  in kittyNegativeBases. A payload that does not, and that does not send
 *  'carry_next_period' itself, is refused (422) wherever the month's
 *  effective basis is 'carry_next_period', whoever sends it and before the
 *  403. On a month on 'fixed_pct' or 'prev_period_slab' it saves as before.
 *
 *  Owner 9-Oct-2026 ("25,50,100 ye amount bhi m dal pau Super admin only",
 *  then "the whole Kitty on bill section"): only a Super admin sets,
 *  changes, switches on or off, or clears the bill rule. For anyone else the
 *  save keeps the month's effective rule exactly as it stands, so an admin's
 *  first save of a month carries last month's rule into it unchanged, and a
 *  payload whose rule says anything else is refused (403) before anything is
 *  written. Everything else on the config stays an admin's to change. */
const resolveIncentiveChoices = async (client, { input, before, month, user }) => {
    const sent = input.slabBasis || {};
    const ruleIsKept = user?.role !== 'super_admin';
    const methodNotSent = isPlainObject(input.kittyBill) && !kittyBillHasMethod(input.kittyBill);
    const baseNotSent = methodNotSent && !input.kittyBillBaseSent;
    const upsellPctNotSent = isPlainObject(input.kittyBill) && kittyBillHasMethod(input.kittyBill) && !kittyBillHasUpsellPct(input.kittyBill);
    const carryNotKnown = !input.carryBasisKnown && input.settings.kitty_negative_basis !== 'carry_next_period';
    let effective = null;
    if (ruleIsKept || input.kittyBill === undefined || methodNotSent || upsellPctNotSent || carryNotKnown || SLAB_BASIS_HEADS.some((head) => sent[head] === undefined)) {
        const stored = planHasRows(before.slabs, before.tag_bonuses, before.gates, before.special_tags);
        /* The basis as GET showed it: the plan's own settings, or the
           template's 'fixed_pct' when the plan has no settings row. */
        if (stored) effective = { slabBasis: slabBasisOf(before.slabs), kittyBill: before.settings?.kitty_bill ?? null,
            negativeBasis: before.settings?.kitty_negative_basis ?? 'fixed_pct' };
        else {
            const previous = await getScheme(prevMonthKey(month), client);
            const raw = previous ? await loadIncentiveFor(previous.id, client) : null;
            effective = raw?.hasRows ? { slabBasis: raw.slabBasis, kittyBill: raw.kittyBill, negativeBasis: raw.settings?.kitty_negative_basis ?? 'fixed_pct' }
                : { slabBasis: defaultSlabBasis(), kittyBill: null, negativeBasis: 'fixed_pct' };
        }
    }
    const slabBasis = {};
    for (const head of SLAB_BASIS_HEADS) {
        if (sent[head] === undefined && effective.slabBasis[head] !== 'own_target') throw configNotLoaded();
        slabBasis[head] = sent[head] ?? 'own_target';
    }
    if (input.kittyBill === undefined && effective.kittyBill !== null) throw configNotLoaded();
    /* Before the 403 below on purpose: an admin's page that never saw the
       method, the base, the upsell % or the third Negative cut basis must be
       told to load the configuration, not that it changed a rule. */
    if (methodNotSent && isPlainObject(effective.kittyBill) && effective.kittyBill.method === KITTY_BILL_UPSELL) throw configNotLoaded();
    if (baseNotSent && isPlainObject(effective.kittyBill) && effective.kittyBill.base === 'mrp_with_tax') throw configNotLoaded();
    if (upsellPctNotSent && isPlainObject(effective.kittyBill) && effective.kittyBill.method === KITTY_BILL_UPSELL
        && kittyBillHasUpsellPct(effective.kittyBill)) throw configNotLoaded();
    if (carryNotKnown && effective.negativeBasis === 'carry_next_period') throw configNotLoaded();
    if (!ruleIsKept) return { slabBasis, kittyBill: input.kittyBill ?? null };
    /* The rule GET showed this caller: an object, or none. */
    const kept = isPlainObject(effective.kittyBill) ? effective.kittyBill : null;
    if (input.kittyBill !== undefined && !sameKittyBillRule(input.kittyBill, kept)) {
        throw httpError(403, 'Only a Super admin can change the Kitty on bill rule.', { code: 'KITTY_BILL_SUPER_ADMIN_ONLY' });
    }
    return { slabBasis, kittyBill: kept };
};

/* The save writes only the three Negative cut bases (validateRsoIncentivePayload),
   so a violation of the column's CHECK means this database still has the
   older two-value one: migrations/2026_10_16_kitty_carry_next_period.sql has
   not run (owner 16-Oct-2026). The whole save is rolled back, and "Try again"
   would never help, so the admin is told what is missing. */
const NEGATIVE_BASIS_CHECK = 'incentive_settings_kitty_negative_basis_check';
const negativeBasisNotMigrated = () => httpError(409,
    '"Carry to next cycle, cut on last" cannot be saved yet: the database update for it has not been applied. Nothing was saved.',
    { code: 'STORAGE_NOT_CONFIGURED' });

/** Replace the whole incentive config for a month (admin). Creates the
 *  scheme if absent; admins may amend a locked scheme (assertEditable).
 *  The payload is validated in full before the first DELETE. The replaced
 *  config (locked FOR UPDATE) and the saved one are audited together.
 *  slabBasis and kittyBill are optional in the payload; see
 *  resolveIncentiveChoices for what a save without them does, and for who
 *  may change the bill rule. A database whose Negative cut basis CHECK
 *  predates 16-Oct-2026 answers a carry save with 409 STORAGE_NOT_CONFIGURED. */
export const saveIncentiveConfig = async ({ month, payload, user, reason = null, sourceRef = null }) => {
    const periodMonth = normMonth(month).slice(0, 7);
    const input = validateRsoIncentivePayload(payload);
    const why = optionalChangeReason(reason);
    await ensureIncentive();
    const scheme = await ensureScheme(month, user);
    assertEditable(scheme, user);
    let broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockConfig(client, 'targets.incentive:rso', scheme.id);
        const before = await readRsoIncentiveState(client, scheme.id, periodMonth, { lock: true });
        /* May refuse (422, or 403 for a bill rule only a Super admin may
           change): it runs before the first DELETE, and the catch below rolls
           the transaction back. */
        const choices = await resolveIncentiveChoices(client, { input, before, month, user });
        await client.query(`DELETE FROM targets.incentive_slabs        WHERE scheme_id=$1 AND staff_class='rso'`, [scheme.id]);
        await client.query(`DELETE FROM targets.incentive_tag_bonuses  WHERE scheme_id=$1`, [scheme.id]);
        await client.query(`DELETE FROM targets.incentive_gates        WHERE scheme_id=$1 AND staff_class='rso'`, [scheme.id]);
        await client.query(`DELETE FROM targets.incentive_special_tags WHERE scheme_id=$1`, [scheme.id]);

        for (const [head, tier, threshold, rate, rateType] of input.slabs) {
            /* The basis is the head's, so every row of the head carries it;
               Kitty and Collection have no such choice and stay own_target. */
            await client.query(
                `INSERT INTO targets.incentive_slabs (scheme_id, head_slug, staff_class, tier, threshold_pct, rate, rate_type, basis)
                 VALUES ($1,$2,'rso',$3,$4,$5,$6,$7)`,
                [scheme.id, head, tier, threshold, rate, rateType, SLAB_BASIS_HEADS.includes(head) ? choices.slabBasis[head] : 'own_target']);
        }
        for (const bonus of input.tagBonuses) {
            await client.query(
                `INSERT INTO targets.incentive_tag_bonuses (scheme_id, head_slug, main_category, tag_threshold, bonus_pct, min_tier)
                 VALUES ($1,$2,$3,$4,$5,$6)`,
                [scheme.id, ...bonus]);
        }
        for (const gate of input.gates) {
            await client.query(
                `INSERT INTO targets.incentive_gates (scheme_id, head_slug, gate_metric, gate_category, threshold_pct, slabs_down, direction)
                 VALUES ($1,$2,$3,$4,$5,$6,$7)`,
                [scheme.id, ...gate]);
        }
        for (const tag of input.specialTags) {
            await client.query(
                `INSERT INTO targets.incentive_special_tags (scheme_id, main_category, tag_id, rate, rate_type)
                 VALUES ($1,$2,$3,$4,$5)`,
                [scheme.id, ...tag]);
        }
        const s = input.settings;
        await client.query(
            `INSERT INTO targets.incentive_settings (scheme_id, kitty_basis, kitty_from_instalment, premature_on_net, kitty_negative_deduct_pct, kitty_periods_count, kitty_negative_basis, kitty_bill, updated_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
             ON CONFLICT (scheme_id) DO UPDATE
                SET kitty_basis=EXCLUDED.kitty_basis, kitty_from_instalment=EXCLUDED.kitty_from_instalment,
                    premature_on_net=EXCLUDED.premature_on_net, kitty_negative_deduct_pct=EXCLUDED.kitty_negative_deduct_pct,
                    kitty_periods_count=EXCLUDED.kitty_periods_count, kitty_negative_basis=EXCLUDED.kitty_negative_basis,
                    kitty_bill=EXCLUDED.kitty_bill,
                    updated_by=EXCLUDED.updated_by, updated_at=NOW()`,
            [scheme.id, s.kitty_basis, s.kitty_from_instalment, s.premature_on_net, s.kitty_negative_deduct_pct, s.kitty_periods_count, s.kitty_negative_basis,
                choices.kittyBill === null ? null : JSON.stringify(choices.kittyBill), user?.email || user?.id || null]);

        await writeTargetsChange(client, {
            entityType: 'incentive_config', schemeId: scheme.id, user, before,
            after: await readRsoIncentiveState(client, scheme.id, periodMonth),
            reason: why, sourceRef,
        });
        await client.query('COMMIT');
    } catch (e) {
        broken = await rollback(client);
        if (e?.code === '23514' && e?.constraint === NEGATIVE_BASIS_CHECK) throw negativeBasisNotMigrated();
        throw e;
    } finally {
        client.release(broken);
    }
    return { ...(await getIncentiveConfig({ month })), skipped: input.skipped };
};

/* ═══════════════════════════════════════════════════════════════════════
   STAFF (Showroom Manager / Floor Manager / Other Staff) incentive config.
   Store-level heads — Sale / Diamond / Antique / Kitty — each a slab ladder
   editable PER MONTH (owner: "har mahine change hota hai"). Stored in
   targets.incentive_slabs with staff_class. Threshold meaning per head:
     · sale    → store sale achievement %  (rate = flat ₹)
     · diamond → diamond as % of total sale (rate = flat ₹ OR % of diamond value)
     · antique → antique as % of total sale (rate = flat ₹ OR % of antique value)
     · kitty   → kitty achievement %        (rate = flat ₹ OR % of collection)
   Defaults below = owner's spec (2026-06-13), pre-filled so a fresh month
   opens ready to review + Save. Gates are editable independently per class;
   untouched plans keep sale < 80% → one slab down on diamond & antique.
   See /docs/scoring.md §5b.
   ─────────────────────────────────────────────────────────────────── */
export const STAFF_CLASSES = ['store_manager', 'floor_manager', 'other_staff'];
/* Login roles each staff class pays (store_manager = role 'manager', in its own
   roster query). Owner 1-Oct-2026: a greeter is paid as Other Staff. */
const STAFF_CLASS_LOGIN_ROLES = { floor_manager: ['floor_manager'], other_staff: ['other_staff', 'greeter'] };
/* An Other Staff login sees the Other Staff payout and, in it, only its own
   row (owner 1-Oct-2026: "Training + apna incentive"). Every other scope rule
   here reads "not an RSO" as a showroom manager, so this one is explicit. */
const OWN_ROW_ROLE = 'other_staff';
const isOwnRow = (user, row) =>
    String(row?.emp_code ?? '').trim().toUpperCase() === String(user?.emp_code ?? '').trim().toUpperCase()
    && String(user?.emp_code ?? '').trim() !== '';
export const STAFF_HEADS   = ['sale', 'diamond', 'antique', 'kitty'];

const sl = (threshold_pct, rate, rate_type) => ({ threshold_pct, rate, rate_type });
const STAFF_INCENTIVE_DEFAULTS = {
    store_manager: {
        sale:    [sl(80, 2000, 'flat'), sl(100, 4000, 'flat'), sl(125, 6000, 'flat')],
        diamond: [sl(9, 0.025, 'pct'), sl(10, 0.05, 'pct'), sl(11, 0.10, 'pct'), sl(12.5, 0.20, 'pct')],
        antique: [sl(27, 0.015, 'pct'), sl(28.5, 0.025, 'pct'), sl(30, 0.05, 'pct'), sl(33, 0.10, 'pct')],
        kitty:   [sl(80, 0.25, 'pct'), sl(100, 0.50, 'pct'), sl(125, 0.75, 'pct'), sl(150, 1.00, 'pct')],
    },
    floor_manager: {   // diamond/antique = ½ of store manager; sale/kitty = 1.5× of other staff
        sale:    [sl(80, 1500, 'flat'), sl(100, 3000, 'flat'), sl(125, 4500, 'flat')],
        diamond: [sl(9, 0.0125, 'pct'), sl(10, 0.025, 'pct'), sl(11, 0.05, 'pct'), sl(12.5, 0.10, 'pct')],
        antique: [sl(27, 0.0075, 'pct'), sl(28.5, 0.0125, 'pct'), sl(30, 0.025, 'pct'), sl(33, 0.05, 'pct')],
        kitty:   [sl(80, 1500, 'flat'), sl(100, 3000, 'flat'), sl(125, 4500, 'flat'), sl(150, 5250, 'flat')],
    },
    other_staff: {     // "Other than Sale Staff" base flat amounts
        sale:    [sl(80, 1000, 'flat'), sl(100, 2000, 'flat'), sl(125, 3000, 'flat')],
        diamond: [sl(9, 1000, 'flat'), sl(10, 2000, 'flat'), sl(12.5, 3000, 'flat')],
        antique: [sl(27, 700, 'flat'), sl(28.5, 1000, 'flat'), sl(30, 2000, 'flat')],
        kitty:   [sl(80, 1000, 'flat'), sl(100, 2000, 'flat'), sl(125, 3000, 'flat'), sl(150, 3500, 'flat')],
    },
};

/** Saved slab rows for one scheme + class, in tier order (numerics as text). */
const readStaffSlabRows = async (db, schemeId, staffClass, { lock = false } = {}) => (await db.query(
    `SELECT head_slug, tier, threshold_pct, rate, rate_type FROM targets.incentive_slabs
      WHERE scheme_id=$1 AND staff_class=$2 ORDER BY head_slug, tier${lockClause(lock)}`, [schemeId, staffClass])).rows;
const readStaffGateRows = async (db, schemeId, staffClass, { lock = false } = {}) => (await db.query(
    `SELECT head_slug, gate_metric, gate_category, threshold_pct, slabs_down, direction FROM targets.incentive_gates
      WHERE scheme_id=$1 AND staff_class=$2 ORDER BY id${lockClause(lock)}`, [schemeId, staffClass])).rows;
const staffGatesConfigured = (scheme, staffClass) => Array.isArray(scheme?.staff_incentive_gates_configured)
    && scheme.staff_incentive_gates_configured.includes(staffClass);
const readStaffConfigRows = async (db, scheme, staffClass, { lock = false } = {}) => {
    let current = scheme;
    if (lock) current = (await db.query(`SELECT staff_incentive_gates_configured FROM targets.schemes WHERE id=$1 FOR UPDATE`, [scheme.id])).rows[0];
    const slabs = await readStaffSlabRows(db, scheme.id, staffClass, { lock });
    const gates = await readStaffGateRows(db, scheme.id, staffClass, { lock });
    return { slabs, gates, configured: staffGatesConfigured(current, staffClass) };
};
const emptyStaffConfigRows = () => ({ slabs: [], gates: [], configured: false });
const hasStaffConfig = (state) => state.configured || state.slabs.length > 0 || state.gates.length > 0;
const effectiveStaffGates = (state) => state.configured || state.gates.length > 0 ? state.gates : legacyStaffGates();
const gateShape = (gate) => ({ head_slug: gate.head_slug, gate_metric: gate.gate_metric, gate_category: gate.gate_category || null,
    threshold_pct: Number(gate.threshold_pct), slabs_down: Number(gate.slabs_down), direction: gate.direction === 'up' ? 'up' : 'down' });
/** The same locked rows are used for the version and the audited state. */
const staffIncentiveState = (periodMonth, staffClass, state) => ({ period_month: periodMonth, staff_class: staffClass,
    slabs: state.slabs, gates: state.gates, gates_configured: state.configured });
const staffSlabVersion = (staffClass, state) => digestRows(`targets.staff_incentive:${staffClass}`, [
    state.slabs.map((r) => [r.head_slug, cell(r.tier), cell(r.threshold_pct), cell(r.rate), r.rate_type]),
    state.gates.map((r) => [r.head_slug, r.gate_metric, r.gate_category || null, cell(r.threshold_pct), cell(r.slabs_down), r.direction]),
    state.configured,
]);
const groupStaffSlabs = (rows) => {
    const byHead = {};
    for (const s of rows) (byHead[s.head_slug] ||= []).push({ threshold_pct: Number(s.threshold_pct), rate: Number(s.rate), rate_type: s.rate_type });
    return byHead;
};

/** A save must carry the class it was loaded for (GET returns staff_class). */
const assertLoadedClass = (payload, staffClass) => {
    if (payload.staff_class === staffClass) return;
    if (payload.staff_class === undefined || payload.staff_class === null || payload.staff_class === '') throw configNotLoaded();
    throw httpError(422, 'This configuration was loaded for a different staff class. Reload it before saving.', { code: 'STAFF_CLASS_MISMATCH' });
};

/** Validate a staff-incentive payload before any write: it must be the loaded
 *  config for this class with a slab list for every head. */
const validateStaffIncentivePayload = (payload, staffClass) => {
    if (!isPlainObject(payload)) throw configNotLoaded();
    assertLoadedClass(payload, staffClass);
    if (!isPlainObject(payload.slabs) || !STAFF_HEADS.every((head) => Array.isArray(payload.slabs[head]))) throw configNotLoaded();
    const inserts = [], skipped = [];
    for (const head of STAFF_HEADS) collectSlabRows(payload.slabs[head], head, inserts, skipped);
    const gates = Object.prototype.hasOwnProperty.call(payload, 'gates') ? validateStaffGateRows(payload.gates) : null;
    return { inserts, skipped, gates };
};

const validateStaffGateRows = (rows) => {
    if (!Array.isArray(rows)) throw configNotLoaded();
    const gates = [];
    rows.forEach((gate, index) => {
        const where = { label: `Gate ${index + 1}`, details: { list: 'gates', row: index + 1 } };
        const invalid = (field, message) => httpError(400, `${where.label}: ${message}`, { code: 'INVALID_TARGET_INPUT', details: { ...where.details, field } });
        if (gate == null) throw notAnEntry(where.label, where.details);
        if (!isPlainObject(gate)) throw notAnEntry(where.label, where.details);
        const head = textOf(gate.head_slug), metric = textOf(gate.gate_metric);
        if (!STAFF_HEADS.includes(head)) throw invalid('head_slug', 'choose a staff incentive head.');
        if (!['store_total_sale', 'store_category_sale', 'kitty_vs_store_kitty', 'collection'].includes(metric))
            throw invalid('gate_metric', 'choose a supported showroom measure.');
        const direction = gate.direction;
        if (!['up', 'down'].includes(direction)) throw invalid('direction', 'choose up or down.');
        const threshold = numberInput(gate.threshold_pct, { field: 'threshold_pct', fieldLabel: 'threshold', where, limit: LIMITS.threshold });
        if (threshold === null) throw invalid('threshold_pct', 'enter the threshold.');
        const count = numberInput(gate.slabs_down, { field: 'slabs_down', fieldLabel: 'slabs moved', where, integer: true, limit: LIMITS.smallint });
        if (count == null || count < 1) throw invalid('slabs_down', 'slabs moved must be at least 1.');
        let category = textOf(gate.gate_category) || null;
        if (metric === 'store_category_sale') {
            if (category && !['diamond-jewellery', 'pjws', 'diamond', 'antique', 'sale'].includes(category))
                throw invalid('gate_category', 'choose a category with a showroom target.');
            if (!category && !['sale', 'diamond', 'antique'].includes(head)) throw invalid('gate_category', 'choose the category whose showroom target is measured.');
        } else category = null;
        gates.push({ head_slug: head, gate_metric: metric, gate_category: category, threshold_pct: threshold, slabs_down: count, direction });
    });
    return gates;
};

/** Staff incentive config for a month + class. Fallback: saved → last month →
 *  default (owner spec). config_version covers THIS month's saved rows. */
export const getStaffIncentiveConfig = async ({ month, staffClass }) => {
    if (!STAFF_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    await ensureIncentive();
    return withReportingSnapshot(async (client) => {
        /* Marker, rows and copy-forward source must belong to one committed
           version; a concurrent save may replace both slabs and gate lists. */
        const scheme = await getScheme(month, client);
        let version = staffSlabVersion(staffClass, emptyStaffConfigRows());
        const shape = (slabs, gates, source) => ({
            scheme: scheme || null, locked: scheme?.status === 'locked', staff_class: staffClass, source,
            slabs: STAFF_HEADS.reduce((a, h) => { a[h] = (slabs[h] || []).map((r) => ({ ...r })); return a; }, {}),
            gates: gates.map(gateShape),
            config_version: version,
        });
        if (scheme) {
            const state = await readStaffConfigRows(client, scheme, staffClass);
            version = staffSlabVersion(staffClass, state);
            if (hasStaffConfig(state)) return shape(groupStaffSlabs(state.slabs), effectiveStaffGates(state), 'saved');
        }
        const prev = await getScheme(prevMonthKey(month), client);
        if (prev) {
            const state = await readStaffConfigRows(client, prev, staffClass);
            if (hasStaffConfig(state)) return shape(groupStaffSlabs(state.slabs), effectiveStaffGates(state), 'last_month');
        }
        return shape(JSON.parse(JSON.stringify(STAFF_INCENTIVE_DEFAULTS[staffClass])), legacyStaffGates(), 'default');
    });
};

/** Replace one class's slab ladders for a month (admin). Creates the scheme if
 *  absent; admins may amend a locked scheme (assertEditable). Validated before
 *  the DELETE; with expectedVersion, a newer save gives 409 + latest config. */
export const saveStaffIncentiveConfig = async ({ month, staffClass, payload, user, expectedVersion = null, reason = null, sourceRef = null }) => {
    if (!STAFF_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    const periodMonth = normMonth(month).slice(0, 7);
    const { inserts, skipped, gates } = validateStaffIncentivePayload(payload, staffClass);
    const why = optionalChangeReason(reason);
    await ensureIncentive();
    const scheme = await ensureScheme(month, user);
    assertEditable(scheme, user);
    let stale = false, broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockConfig(client, `targets.staff_incentive:${staffClass}`, scheme.id);
        /* The rows this save replaces, locked: the version check and the
           audited before-state read the same rows. */
        const beforeRows = await readStaffConfigRows(client, scheme, staffClass, { lock: true });
        if (expectedVersion != null && staffSlabVersion(staffClass, beforeRows) !== expectedVersion) {
            stale = true;
            broken = await rollback(client);   // only reads ran; a failed ROLLBACK just discards the connection
        } else {
            /* A caller opened before gates were editable must preserve the
               effective rules it did not send, including a saved empty list. */
            let savedGates = gates;
            let configureGates = gates !== null;
            if (savedGates === null) {
                let effective = beforeRows;
                if (!hasStaffConfig(effective)) {
                    const previous = await getScheme(prevMonthKey(month), client);
                    if (previous) {
                        const previousRows = await readStaffConfigRows(client, previous, staffClass, { lock: true });
                        if (hasStaffConfig(previousRows)) effective = previousRows;
                    }
                }
                configureGates = effective.configured || effective.gates.length > 0;
                /* A legacy slab-only save must not manufacture a configured
                   gate list. In particular clearing its last slab keeps the
                   old previous-month/default fallback. Only an explicit gate
                   choice (own or inherited) makes an empty plan intentional. */
                savedGates = configureGates ? effectiveStaffGates(effective).map(gateShape) : [];
            }
            await client.query(`DELETE FROM targets.incentive_slabs WHERE scheme_id=$1 AND staff_class=$2`, [scheme.id, staffClass]);
            await client.query(`DELETE FROM targets.incentive_gates WHERE scheme_id=$1 AND staff_class=$2`, [scheme.id, staffClass]);
            for (const [head, tier, threshold, rate, rateType] of inserts) {
                await client.query(
                    `INSERT INTO targets.incentive_slabs (scheme_id, head_slug, staff_class, tier, threshold_pct, rate, rate_type)
                     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
                    [scheme.id, head, staffClass, tier, threshold, rate, rateType]);
            }
            for (const gate of savedGates) await client.query(
                `INSERT INTO targets.incentive_gates (scheme_id, staff_class, head_slug, gate_metric, gate_category, threshold_pct, slabs_down, direction)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
                [scheme.id, staffClass, gate.head_slug, gate.gate_metric, gate.gate_category, gate.threshold_pct, gate.slabs_down, gate.direction]);
            if (configureGates) await client.query(`UPDATE targets.schemes SET staff_incentive_gates_configured = array_append(staff_incentive_gates_configured, $2::text)
                WHERE id=$1 AND NOT ($2::text = ANY(staff_incentive_gates_configured))`, [scheme.id, staffClass]);
            await writeTargetsChange(client, {
                entityType: 'incentive_config', schemeId: scheme.id, user,
                before: staffIncentiveState(periodMonth, staffClass, beforeRows),
                after: staffIncentiveState(periodMonth, staffClass, await readStaffConfigRows(client, scheme, staffClass, { lock: true })),
                reason: why, sourceRef,
            });
            await client.query('COMMIT');
        }
    } catch (e) { broken = await rollback(client); throw e; }
    finally { client.release(broken); }
    const latest = await getStaffIncentiveConfig({ month, staffClass });
    if (stale) throw staleConfig(latest);
    return { ...latest, skipped };
};

/** Store-level incentive payout for a non-RSO staff class (store_manager /
 *  floor_manager / other_staff). Each staff member earns from their SHOWROOM's
 *  performance × the class slab ladders (set on Set Staff Incentive). Heads:
 *    · sale    → flat ₹ by store sale achievement %
 *    · diamond → by diamond-as-%-of-total-sale; flat ₹ OR % of diamond value
 *    · antique → by antique-as-%-of-total-sale; flat ₹ OR % of antique value
 *    · kitty   → by kitty achievement %; flat ₹ OR % of collection
 *  Gates are the month's class-specific rules. An untouched legacy plan
 *  still uses store total sale < 80% → one slab DOWN on diamond & antique.
 *  Roster: store_manager = hr.employees role 'manager'; floor_manager lives in
 *  hr.employees too since it became a login role (2026-09); other_staff moved
 *  there as a role on 1-Oct-2026. See the roster query below for why it UNIONs both.
 *  Role-scoped: admin = all · branch_manager/manager = own branch(es) ·
 *  other_staff = own row of the Other Staff payout only · user (RSO) = none.
 *  Always live (no snapshot — RSO finalize is separate).
 *  `today` (IST, 'YYYY-MM-DD') is read only by the what-if (owner
 *  22-Oct-2026): what must be added to reach a slab is shown while the month
 *  is running on it. No payout figure reads it. `whatIf` false (the
 *  finalize) leaves the what-if out: a snapshot never stores it. */
export const computeStaffPayout = async ({ month, staffClass, user, today = istTodayYmd(), whatIf = true }) => {
    if (!STAFF_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    const cfg = await getStaffIncentiveConfig({ month, staffClass });
    const empty = () => ({ month: normMonth(month).slice(0, 7), scheme: cfg.scheme || null, locked: cfg.locked, staff_class: staffClass, grandTotal: 0, rows: [], finalized: false });
    if (user?.role === 'user') return empty();                 // RSOs have no staff payout
    if (user?.role === OWN_ROW_ROLE && (staffClass !== 'other_staff' || !String(user.emp_code ?? '').trim())) return empty();

    /* OWNER_DECISIONS batch 19: every synced source is read through
       incentiveSources() - a failed read refuses the payout (409, source
       named), a table absent by design (42P01) keeps today's 0. */
    const src = incentiveSources();
    const needsCollection = cfg.gates.some((gate) => gate.gate_metric === 'collection' && cfg.slabs[gate.head_slug]?.length);
    const [storeAct, storeTargets, kitty, kittyNetBranch, maps, collectionByBranch] = await Promise.all([
        src.read('store_sale', () => storeAchievement({ month, user }), { empty: new Map() }),
        src.read('store_targets', () => getStoreTargets({ month, user }), { empty: { rows: [] } }),
        src.read('kitty', () => kittyAchievement({ month }).then((k) => k.byBranch), { optional: true, empty: new Map() }),   // GROSS new → slab basis (= dashboard ach%)
        src.read('kitty_net_branch', () => kittyNetByBranch({ month }), { optional: true, empty: new Map() }),               // NET (new − pre-matured) → SM payout base
        liveBranchMaps(),
        needsCollection ? src.read('showroom_collection', async () => {
            const result = await pool.query(`SELECT _branch_id bid,
                (CASE WHEN COUNT(*) FILTER (WHERE collection_value IS NULL) > 0 THEN NULL ELSE SUM(collection_value) END)::float total
                FROM collections.daily_performance
                WHERE collection_date >= $1 AND collection_date < ($1::date + INTERVAL '1 month')
                  AND _branch_id IS NOT NULL GROUP BY _branch_id`, [normMonth(month)]);
            return new Map(result.rows.map((row) => [Number(row.bid), row.total == null ? null : Number(row.total)]));
        }, { optional: true, empty: new Map() }) : new Map(),
    ]);
    src.assertAllRead();

    const stTarget = new Map();
    for (const t of storeTargets.rows) { const m = stTarget.get(t.branch_id) || {}; m[t.head_slug] = Number(t.resolved_value || 0); stTarget.set(t.branch_id, m); }

    const ladders = {};
    for (const h of STAFF_HEADS) ladders[h] = [...(cfg.slabs[h] || [])].sort((a, b) => Number(a.threshold_pct) - Number(b.threshold_pct));

    /* roster (branch-scoped for non-admins): who holds this role now. Paid by
       role (owner 1-Oct-2026): an RSO made Floor Manager or Other Staff joins
       this roster by that change alone; a finalized month is a snapshot and
       does not move (see currentRoles). */
    const allow = allowedBranchIds(user);                      // null = all branches
    if (allow !== null && !allow.length) return empty();
    const params = [];
    let inner;
    if (staffClass === 'store_manager') {
        inner = `SELECT emp_code, full_name, branch_id FROM employees
                  WHERE role='manager' AND is_active=TRUE AND branch_id IS NOT NULL`;
    } else {
        /* floor_manager became a LOGIN role in 2026-09 and its people moved to
           hr.employees; other_staff never logs in and stays in hr.staff. Read
           BOTH so the roster never depends on which side a person currently
           sits on — a payout that silently returns an empty roster looks
           exactly like "nobody earned anything" and raises no error. UNION,
           not UNION ALL: a row present in both tables must be paid once. */
        params.push(STAFF_CLASS_LOGIN_ROLES[staffClass], staffClass);
        inner = `SELECT emp_code, full_name, branch_id FROM employees
                  WHERE role = ANY($1::text[]) AND is_active=TRUE AND branch_id IS NOT NULL
                 UNION
                 SELECT emp_code, full_name, branch_id FROM staff
                  WHERE staff_role=$2 AND is_active=TRUE`;
        /* "Count in Other Staff incentive" (owner 1-Oct-2026): an inventory or
           branch-manager login switched on for ONE of its showrooms is paid
           here as that showroom's Other Staff, and nowhere else. */
        if (staffClass === 'other_staff') {
            inner += `
                 UNION
                 SELECT emp_code, full_name, other_staff_branch_id FROM employees
                  WHERE other_staff_branch_id IS NOT NULL AND is_active=TRUE`;
        }
    }
    /* The branch filter wraps the UNION — appended with AND it would bind to
       the last SELECT only, quietly leaking other branches into the roster. */
    let sql = `SELECT emp_code, full_name, branch_id FROM (${inner}) roster`;
    const where = [];
    if (allow !== null) { params.push(allow); where.push(`branch_id = ANY($${params.length}::int[])`); }
    if (user?.role === OWN_ROW_ROLE) { params.push(String(user.emp_code ?? '').trim()); where.push(`UPPER(TRIM(emp_code)) = UPPER($${params.length})`); }
    if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
    const { rows: roster } = await pool.query(sql + ' ORDER BY full_name', params);

    const headPay = (head, thresholdVal, baseValue, measures) => {
        const paid = staffHeadPayout(ladders[head], thresholdVal, baseValue,
            cfg.gates.filter((gate) => gate.head_slug === head), (gate) => measures[staffGateKey(gate)] ?? null);
        if (!paid) return null;
        if (paid.idx < 0) return { achievement_pct: round1(thresholdVal), slab_pay: 0, slab_down: 0, total: 0 };
        return { achievement_pct: round1(thresholdVal), slab_rate: paid.rateType === 'pct' ? paid.rate : null,
            slab_pay: r2(paid.pay), slab_down: paid.down, ...(paid.up ? { slab_up: paid.up } : {}),
            gates: paid.down || paid.up ? paid.fired.map(staffGateNote) : [], total: r2(paid.pay) };
    };

    /* Owner 22-Oct-2026: the what-if's inputs (incentiveWhatIf.js), as in
       computeIncentive: a side Map, never on the row; a capture that throws
       leaves the what-if off, never the payout. */
    const whatIfInputs = new Map();
    let whatIfCaptureError = null;
    const captureWhatIf = (key, build) => {
        if (whatIfCaptureError) return;
        try { whatIfInputs.set(key, whatIfInputs.has(key) ? null : build()); }   // a key seen twice is nobody's
        catch (e) { whatIfCaptureError = e; }
    };

    const rows = roster.map((p) => {
        const bid = Number(p.branch_id);
        const sa = storeAct.get(bid) || { sale: 0, diamond: 0, antique: 0 };
        const tg = stTarget.get(bid) || {};
        const sale = Number(sa.sale || 0), diamond = Number(sa.diamond || 0), antique = Number(sa.antique || 0);
        const saleTarget = Number(tg.sale || 0), kittyTarget = Number(tg.kitty || 0);
        const kittyVal = Number(kitty.get(bid) || 0);            // GROSS new (dashboard achievement)
        const kittyNetVal = Number(kittyNetBranch.get(bid) || 0); // NET (new − pre-matured) = SM payout base
        const saleAch  = saleTarget > 0 ? (sale / saleTarget) * 100 : null;
        const diaPct   = sale > 0 ? (diamond / sale) * 100 : 0;
        const antPct   = sale > 0 ? (antique / sale) * 100 : 0;
        const kittyAch = kittyTarget > 0 ? (kittyVal / kittyTarget) * 100 : null;  // slab on GROSS
        const collectionVal = collectionByBranch.get(bid) ?? null;
        const collectionTarget = Number(tg.collection || 0);
        const measures = {
            sale: storeAct.has(bid) ? saleAch : null,
            diamond: storeAct.has(bid) && Number(tg.diamond) > 0 ? diamond / Number(tg.diamond) * 100 : null,
            antique: storeAct.has(bid) && Number(tg.antique) > 0 ? antique / Number(tg.antique) * 100 : null,
            kitty: kitty.has(bid) ? kittyAch : null,
            collection: collectionVal != null && collectionTarget > 0 ? collectionVal / collectionTarget * 100 : null,
        };

        const heads = {};
        let total = 0;
        const add = (key, h, extra) => { if (h) { heads[key] = { ...h, ...extra }; total += h.total; } };
        /* OQ-16: no saved showroom target keeps today's math (0); the flag only
           lets the payout label it. */
        const blankTarget = (head) => (Object.prototype.hasOwnProperty.call(tg, head) ? {} : { target_blank: true });
        add('sale',    headPay('sale',    saleAch, sale,    measures), { target: saleTarget, ...blankTarget('sale'), actual: sale });
        add('diamond', headPay('diamond', diaPct,  diamond, measures),  { actual: diamond });
        add('antique', headPay('antique', antPct,  antique, measures),  { actual: antique });
        // slab on GROSS ach% (matches dashboard); payout base = NET value (pct heads only — flat ₹ ignores base)
        add('kitty',   headPay('kitty',   kittyAch, kittyNetVal, measures), { target: kittyTarget, ...blankTarget('kitty'), actual: kittyVal, net_value: r2(kittyNetVal) });

        captureWhatIf(`${staffClass}:${p.emp_code || p.full_name}`, () => ({   // owner 22-Oct-2026: the what-if's inputs
            ladders, gates: cfg.gates, gateMeasures: measures, sale, diamond, antique, saleTarget, kittyTarget, kittyVal, kittyNetVal,
            diamondTarget: Number(tg.diamond || 0), antiqueTarget: Number(tg.antique || 0), collectionTarget, collectionVal,
            showroom: maps.branchById.get(bid)?.code || null }));
        return {
            rso_key: `${staffClass}:${p.emp_code || p.full_name}`,
            emp_code: p.emp_code, name: p.full_name,
            branch_code: maps.branchById.get(bid)?.code || null, branch_id: bid,
            total: r2(total), heads,
        };
    });

    /* Phase-3 SCORING (store-level) — attach each showroom's scorecard + apply
       payout% to the staff incentive (scored final = base incentive × payout%).
       A THROWN read means "the scorecard could not be read", NOT "the scorecard
       says 100%". Swallowing it paid — and finalized — the full un-scored
       rupees with nothing on screen to say so. An EMPTY scoring config is a
       different fact and is left exactly as it was: it yields payout 100%, so a
       month with no scorecard keeps paying and keeps finalizing. */
    let scoreByBranch = new Map();
    let scoringUnavailable = false;
    let scoringFailedSources = null;   // batch 19: WHICH source could not be read, when known
    try { scoreByBranch = await computeStaffScoring({ month, staffClass, user }); }
    catch (e) { scoringUnavailable = true; scoringFailedSources = e?.failedSources ?? null; console.warn('[staff-scoring] unavailable:', e.message); }
    for (const r of rows) {
        r.base_incentive = r.total;
        if (scoringUnavailable) {
            /* The scored payable is unknown, so none is shown: the pre-scoring
               ₹ stays on base_incentive and total is null — never ₹0, and never
               the un-scored figure dressed up as the amount to pay. */
            r.scoring_unavailable = true;
            r.scoring = scoringFailedSources ? { unavailable: true, failed_sources: scoringFailedSources } : { unavailable: true };
            r.total = null;
            continue;
        }
        const sc = scoreByBranch.get(Number(r.branch_id));
        if (sc && !sc.skipped) {
            r.scoring = { total_score_pct: sc.total_score_pct, payout_pct: sc.payout_pct, params: sc.params };
            r.payout_pct = sc.payout_pct;
            r.total = scoredTotal(r.base_incentive, sc.payout_pct);
            if (r.base_incentive < 0) r.scoring.payout_rate_applied = false;   // negative kept in full
        } else if (sc && sc.skipped) {
            r.scoring = { skipped: true };
        }
    }
    /* Owner 22-Oct-2026: each row's what-if, as computeIncentive attaches it,
       for every viewer of the row ("Everyone, RSO too"; the roster above is
       already scoped by role). */
    if (!scoringUnavailable && whatIf) {
        const scoreInputs = scoringWhatIfInputs.get(scoreByBranch) ?? null;
        attachStaffWhatIf({ rows, inputs: whatIfInputs, captureError: whatIfCaptureError, scoreOf: (r) => scoreByBranch.get(Number(r.branch_id)),
            tiers: scoringTiers.get(scoreByBranch) ?? null, scoreInputsOf: (r) => scoreInputs?.get(Number(r.branch_id)) ?? null,
            month: normMonth(month).slice(0, 7), today, primitives: WHAT_IF_PRIMITIVES });
    }

    rows.sort((a, b) => (b.total ?? 0) - (a.total ?? 0));
    return { month: normMonth(month).slice(0, 7), scheme: cfg.scheme || null, locked: cfg.locked, staff_class: staffClass,
        grandTotal: scoringUnavailable ? null : r2(rows.reduce((a, r) => a + r.total, 0)),
        ...(scoringUnavailable
            ? { scoring_unavailable: true, ...(scoringFailedSources ? { scoring_failed_sources: scoringFailedSources } : {}),
                base_grand_total: r2(rows.reduce((a, r) => a + (Number(r.base_incentive) || 0), 0)) }
            : {}),
        rows, finalized: false };
};

/* Finalize snapshot envelope (v2) — the FULL row detail (heads + scoring
   layer) so a saved month's UI + CSV round-trip identically to the live
   view. Legacy rows (bare heads object, pre-Jul-2026) unpack as heads-only;
   Re-finalize upgrades them. ONE pack + ONE unpack — used by both the RSO
   and the staff snapshot so the two can never drift. */
const packPayoutBreakdown = (r) => JSON.stringify(
    { v: 2, heads: r.heads || {}, base_incentive: r.base_incentive ?? null, payout_pct: r.payout_pct ?? null, scoring: r.scoring ?? null,
        ...(r.showrooms ? { showrooms: r.showrooms } : {}) });   // RSO who sold in 2+ showrooms that month
const unpackPayoutBreakdown = (breakdown) => {
    const bd = breakdown || {};
    const isV2 = bd && bd.v === 2;
    const out = { heads: isV2 ? (bd.heads || {}) : bd };
    if (isV2) {
        if (bd.base_incentive != null) out.base_incentive = Number(bd.base_incentive);
        if (bd.payout_pct != null) out.payout_pct = Number(bd.payout_pct);
        if (bd.scoring != null) out.scoring = bd.scoring;
        if (Array.isArray(bd.showrooms)) out.showrooms = bd.showrooms;
    }
    return out;
};

/** A staff class's finalized payout snapshot as audited: the run stamp and
 *  every snapshot row with its breakdown, so a re-finalize keeps what it replaced. */
const readStaffPayoutState = async (client, schemeId, periodMonth, staffClass, { lock = false } = {}) => {
    const locking = lockClause(lock);
    const run = await client.query(
        `SELECT finalized_at, finalized_by, grand_total FROM targets.staff_payout_runs
          WHERE scheme_id=$1 AND staff_class=$2${locking}`, [schemeId, staffClass]);
    const payouts = await client.query(
        `SELECT subject_key, emp_code, name, branch_id, branch_code, total, breakdown FROM targets.staff_payouts
          WHERE scheme_id=$1 AND staff_class=$2 ORDER BY subject_key${locking}`, [schemeId, staffClass]);
    return { period_month: periodMonth, part: 'staff_payout_snapshot', staff_class: staffClass, run: run.rows[0] ?? null, payouts: payouts.rows };
};

/* A finalize writes the official month-end snapshot. If the scorecard could
   not be READ, the scored payout cannot be worked out at all, so there is no
   figure to freeze — refuse rather than snapshot the un-scored rupees. An
   empty scoring config never sets this flag (it yields 100% legitimately), so
   a month with no scorecard still finalizes. */
const SCORING_UNAVAILABLE_MESSAGE =
    'The scorecard could not be read just now, so the scored payout cannot be worked out. '
    + 'Nothing was saved. Try finalizing again in a moment.';
const refuseIfScoringUnavailable = (computed) => {
    if (!computed?.scoring_unavailable) return;
    /* OWNER_DECISIONS batch 19: when a scoring SOURCE failed, say which one, so
       the admin knows what to fix before finalizing again. */
    const failed = Array.isArray(computed.scoring_failed_sources) ? computed.scoring_failed_sources : [];
    if (!failed.length) throw Object.assign(new Error(SCORING_UNAVAILABLE_MESSAGE), { status: 409, code: 'SCORING_UNAVAILABLE' });
    throw Object.assign(
        new Error(`${SCORING_UNAVAILABLE_MESSAGE} Could not read: ${failed.map((f) => f.label || f.source).join(', ')}.`),
        { status: 409, code: 'SCORING_UNAVAILABLE', details: { failed_sources: failed } });
};

/** Finalize a staff class's payout: compute (all, unscoped) → snapshot into
 *  targets.staff_payouts + stamp staff_payout_runs. Admin-only (route-guarded).
 *  Mirrors finalizeIncentive but for SM/FM/Other, in its own tables. */
export const finalizeStaffPayout = async ({ month, staffClass, user, reason = null, sourceRef = null }) => {
    if (!STAFF_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    const periodMonth = normMonth(month).slice(0, 7);
    const why = optionalChangeReason(reason);
    await ensureIncentive();
    const scheme = await ensureScheme(month, user);
    const computed = await computeStaffPayout({ month, staffClass, user: { role: 'super_admin' }, whatIf: false });   // a snapshot never stores the what-if
    refuseIfScoringUnavailable(computed);
    const cols = 9;
    const ph = [], vals = [];
    computed.rows.forEach((r, i) => {
        const b = i * cols;
        ph.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9})`);
        vals.push(scheme.id, staffClass, r.rso_key, r.emp_code ?? null, r.name ?? null, r.branch_id ?? null, r.branch_code ?? null, r.total, packPayoutBreakdown(r));
    });
    let broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockConfig(client, `targets.staff_payout:${staffClass}`, scheme.id);
        const before = await readStaffPayoutState(client, scheme.id, periodMonth, staffClass, { lock: true });
        await client.query('DELETE FROM targets.staff_payouts WHERE scheme_id=$1 AND staff_class=$2', [scheme.id, staffClass]);
        if (ph.length) {
            await client.query(
                `INSERT INTO targets.staff_payouts (scheme_id, staff_class, subject_key, emp_code, name, branch_id, branch_code, total, breakdown) VALUES ${ph.join(',')}`, vals);
        }
        await client.query(
            `INSERT INTO targets.staff_payout_runs (scheme_id, staff_class, finalized_at, finalized_by, grand_total)
             VALUES ($1,$2,NOW(),$3,$4)
             ON CONFLICT (scheme_id, staff_class) DO UPDATE
                SET finalized_at=NOW(), finalized_by=EXCLUDED.finalized_by, grand_total=EXCLUDED.grand_total`,
            [scheme.id, staffClass, user?.email || user?.name || 'admin', computed.grandTotal]);
        await writeTargetsChange(client, {
            entityType: 'incentive_config', schemeId: scheme.id, action: 'finalize', user, before,
            after: await readStaffPayoutState(client, scheme.id, periodMonth, staffClass),
            reason: why, sourceRef,
        });
        await client.query('COMMIT');
    } catch (e) {
        broken = await rollback(client);   // a connection that could not roll back is discarded (W1-08)
        throw e;
    } finally {
        client.release(broken);
    }
    return { finalized: true, count: computed.rows.length, grandTotal: computed.grandTotal };
};

/* ─── Undo finalize (owner 16-Oct-2026) ──────────────────────────────────
   "Super Admin ko Right chaiye ki incentive finalize hone ke baad wo unko
   undo kr paye": October's Showroom Manager payout was finalized by
   mistake, and a finalized month is read from its snapshot, never live
   again. A Super admin, and nobody else (the route is guarded as well),
   removes ONE class's snapshot of ONE month and gives a reason. In one
   transaction, under the lock that class's finalize takes, the snapshot
   is read as audited with its rows locked. A class that is not finalized
   is 409 NOT_FINALIZED and nothing is written. Otherwise the class's
   snapshot rows and its run stamp go, and one 'unfinalize' event keeps
   the whole removed snapshot as its before-state, so its figures stay in
   Change history. The month is then live for everyone, exactly as before
   its first finalize, and its next Finalize is a first one. Other classes
   of the month, its plan, targets, scores and lock are not touched; like
   finalize, the undo does not look at the month lock. */
const PAYOUT_CLASS_LABELS = Object.freeze({ rso: 'RSO', store_manager: 'Showroom Manager', floor_manager: 'Floor Manager', other_staff: 'Other Staff' });
const requireUnfinalizer = (user) => {
    if (user?.role !== 'super_admin') throw httpError(403, 'Only a Super admin can undo a finalize.', { code: 'SUPER_ADMIN_ONLY' });
    requireEntityActor(user);   // a real signed-in account, before any database work
};
const notFinalized = (staffClass) => httpError(409,
    `This month's ${PAYOUT_CLASS_LABELS[staffClass]} incentive is not finalized; there is nothing to undo.`, { code: 'NOT_FINALIZED' });
/* The writer's 409 (an audit CHECK without 'unfinalize': publish Step 5 not
   run), in words a Super admin can act on. The transaction has rolled back. */
const UNFINALIZE_AUDIT_MISSING = 'Undo finalize needs the database update of this release, which has not been applied yet. '
    + 'Nothing was changed: the month stays finalized.';

/** One class's undo in one transaction: lock → locked snapshot → refuse or
 *  remove → audit → commit. `readState(client, { lock })` is the class's
 *  audited snapshot reader, `remove(client)` deletes its rows and stamp.
 *  `refuse(client)`, when given, may throw a class's own refusal once the
 *  class is known to be finalized, before anything is removed. */
const runUnfinalize = async ({ lockKey, schemeId, staffClass, readState, refuse = null, remove, user, why, sourceRef }) => {
    let broken, before;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockConfig(client, lockKey, schemeId);
        before = await readState(client, { lock: true });
        if (!before.run) throw notFinalized(staffClass);
        if (refuse) await refuse(client);
        await remove(client);
        await writeTargetsChange(client, {
            entityType: 'incentive_config', schemeId, action: 'unfinalize', user, before,
            after: await readState(client),
            reason: why, sourceRef,
        });
        await client.query('COMMIT');
    } catch (e) {
        broken = await rollback(client);   // a connection that could not roll back is discarded (W1-08)
        if (isEntityAuditUnavailable(e)) throw httpError(409, UNFINALIZE_AUDIT_MISSING, { code: 'ENTITY_AUDIT_NOT_CONFIGURED' });
        throw e;
    } finally {
        client.release(broken);
    }
    return { unfinalized: true, staff_class: staffClass, count: before.payouts.length,
        grandTotal: before.run.grand_total == null ? null : Number(before.run.grand_total) };
};

/** Undo a staff class's finalize (Super admin, reason required): its
 *  staff_payouts rows and its staff_payout_runs row go; every other class
 *  keeps its snapshot. */
export const unfinalizeStaffPayout = async ({ month, staffClass, user, reason = null, sourceRef = null }) => {
    requireUnfinalizer(user);
    if (!STAFF_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    const periodMonth = normMonth(month).slice(0, 7);
    const why = requireChangeReason(reason, 'undo this finalize');
    await ensureIncentive();
    const scheme = await getScheme(month);
    if (!scheme) throw notFinalized(staffClass);   // no month row: nothing was ever finalized
    return runUnfinalize({
        lockKey: `targets.staff_payout:${staffClass}`, schemeId: scheme.id, staffClass, user, why, sourceRef,
        readState: (client, options) => readStaffPayoutState(client, scheme.id, periodMonth, staffClass, options),
        remove: async (client) => {
            await client.query('DELETE FROM targets.staff_payouts WHERE scheme_id=$1 AND staff_class=$2', [scheme.id, staffClass]);
            await client.query('DELETE FROM targets.staff_payout_runs WHERE scheme_id=$1 AND staff_class=$2', [scheme.id, staffClass]);
        },
    });
};

/** Staff payout for the page: saved (finalized) snapshot if it exists and the
 *  caller didn't ask for live — else a live compute. Both role-scoped. */
/* `whatIf`: as loadIncentivePayout's (owner 22-Oct-2026). */
export const loadStaffPayout = async ({ month, staffClass, user, live = false, whatIf = true }) => {
    if (!STAFF_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    await ensureIncentive();
    const scheme = await getScheme(month);
    const stampOf = async () => {
        const s = await pool.query('SELECT finalized_at FROM targets.staff_payout_runs WHERE scheme_id=$1 AND staff_class=$2', [scheme.id, staffClass]);
        return s.rows[0]?.finalized_at || null;
    };
    let finalizedAt = scheme ? await stampOf() : null;
    let snapshot = null;
    if (scheme && finalizedAt && !live) {
        ({ rows: snapshot } = await pool.query(
            'SELECT subject_key, emp_code, name, branch_id, branch_code, total, breakdown FROM targets.staff_payouts WHERE scheme_id=$1 AND staff_class=$2', [scheme.id, staffClass]));
        /* Undo finalize (owner 16-Oct-2026) removes the rows and the stamp in
           one commit, and the stamp and the rows are two reads here. A reader
           whose reads straddle that commit finds the stamp and no rows: an
           empty snapshot reads the stamp once more, and when it is gone the
           page gets the live payout, never a frozen ₹0. */
        if (!snapshot.length) finalizedAt = await stampOf();
    }
    if (snapshot && finalizedAt) {
        let mapped = snapshot.map((r) => ({
            rso_key: r.subject_key, emp_code: r.emp_code, name: r.name, branch_code: r.branch_code, branch_id: r.branch_id,
            total: Number(r.total), ...unpackPayoutBreakdown(r.breakdown),
        }));
        if (user?.role === 'user') mapped = [];                       // RSOs have no staff payout
        else if (user?.role === OWN_ROW_ROLE) mapped = staffClass === 'other_staff' ? mapped.filter((r) => isOwnRow(user, r)) : [];
        else if (!seesAllBranches(user)) {                            // BM/manager → own branch(es)
            const allow = allowedBranchIds(user);
            if (allow !== null) { const set = new Set(allow.map(Number)); mapped = mapped.filter((r) => set.has(Number(r.branch_id))); }
        }
        mapped.sort((a, b) => b.total - a.total);
        return { month: normMonth(month).slice(0, 7), scheme, locked: scheme.status === 'locked', staff_class: staffClass, finalized: true, finalized_at: finalizedAt, grandTotal: r2(mapped.reduce((a, r) => a + r.total, 0)), rows: mapped };
    }
    const liveData = await computeStaffPayout({ month, staffClass, user, whatIf });
    return { ...liveData, finalized: false, finalized_at: finalizedAt, computed_at: new Date().toISOString() };
};

/* ═══════════════════════════════════════════════════════════════════════
   SCORING (Phase 3) — monthly scorecard PARAMETER config per staff_class
   (rso / store_manager / floor_manager). Section 1 = %-based params, Section 2
   = value-based; each param: target, weightage, source (auto|manual), active.
   Plus a payout-slab ladder (TotalScore% → payout%). Params + weightages change
   monthly. CALCULATION is added later (owner will specify). Stored in
   targets.score_cards + targets.score_payout_slabs (score_applicability created
   for the per-param per-showroom step). See /docs/scoring.md. Tables on demand.
   ─────────────────────────────────────────────────────────────────── */
export const SCORE_CLASSES = ['rso', 'store_manager', 'floor_manager'];

let _scoringReady = null;
const ensureScoring = async () => {
    if (!_scoringReady) {
        _scoringReady = pool.query(`
            CREATE TABLE IF NOT EXISTS targets.score_cards (
                id SERIAL PRIMARY KEY,
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL, param_key TEXT NOT NULL, label TEXT NOT NULL,
                section SMALLINT NOT NULL DEFAULT 1, measure TEXT NOT NULL DEFAULT 'percent',
                source TEXT NOT NULL DEFAULT 'manual', source_key TEXT,
                target_value NUMERIC(20,8) DEFAULT 0, target_method TEXT NOT NULL DEFAULT 'pct',
                weightage NUMERIC(14,8) NOT NULL DEFAULT 0, is_active BOOLEAN NOT NULL DEFAULT TRUE,
                sort_order INTEGER NOT NULL DEFAULT 0,
                UNIQUE (scheme_id, staff_class, param_key));
            CREATE TABLE IF NOT EXISTS targets.score_payout_slabs (
                id SERIAL PRIMARY KEY,
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL, tier SMALLINT NOT NULL,
                up_to_pct NUMERIC(14,8), payout_pct NUMERIC(14,8) NOT NULL,
                UNIQUE (scheme_id, staff_class, tier));
            CREATE TABLE IF NOT EXISTS targets.score_applicability (
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL, param_key TEXT NOT NULL, branch_id INTEGER NOT NULL,
                is_applicable BOOLEAN NOT NULL DEFAULT TRUE,
                PRIMARY KEY (scheme_id, staff_class, param_key, branch_id));
            CREATE TABLE IF NOT EXISTS targets.score_manual (
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL, param_key TEXT NOT NULL, branch_id INTEGER NOT NULL,
                value NUMERIC(20,8),
                PRIMARY KEY (scheme_id, staff_class, param_key, branch_id));
            /* An admin's manual number for one parameter (owner 1-Oct-2026):
               subject '*' = everyone in the class, 'E:<emp code>' = one RSO,
               'B:<branch id>' = one showroom's Showroom/Floor Manager card. */
            CREATE TABLE IF NOT EXISTS targets.score_overrides (
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL, param_key TEXT NOT NULL, subject TEXT NOT NULL,
                score NUMERIC(14,8) NOT NULL, note TEXT,
                updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (scheme_id, staff_class, param_key, subject));
            /* Same silent-rounding fix as the incentive tables (see
               ensureIncentive above): these are all admin-typed monthly config,
               and at NUMERIC(_,2)/(_,4) Postgres quietly rounded anything finer
               at Save — a 0.005 weightage came back 0.01. CREATE TABLE IF NOT
               EXISTS does not retype an existing column, so widen explicitly;
               guarded on numeric_scale, so it is a no-op once applied. */
            DO $score_scale$
            DECLARE c RECORD;
            BEGIN
                FOR c IN SELECT * FROM (VALUES
                    ('score_cards',        'weightage',    'NUMERIC(14,8)'),
                    ('score_cards',        'target_value', 'NUMERIC(20,8)'),
                    ('score_payout_slabs', 'up_to_pct',    'NUMERIC(14,8)'),
                    ('score_payout_slabs', 'payout_pct',   'NUMERIC(14,8)'),
                    ('score_manual',       'value',        'NUMERIC(20,8)')
                ) AS v(tbl, col, newtype)
                LOOP
                    IF EXISTS (SELECT 1 FROM information_schema.columns
                                WHERE table_schema='targets' AND table_name=c.tbl
                                  AND column_name=c.col AND numeric_scale < 8) THEN
                        EXECUTE format('ALTER TABLE targets.%I ALTER COLUMN %I TYPE %s', c.tbl, c.col, c.newtype);
                    END IF;
                END LOOP;
            END
            $score_scale$;
        `).catch((e) => { _scoringReady = null; throw e; });
    }
    return _scoringReady;
};

/* Owner spec (2026-06-13) from the SM/FM + RSO SCORING sheets. */
const scoreParam = (param_key, label, section, opts = {}) => ({
    param_key, label, section,
    measure: opts.measure || (section === 1 ? 'percent' : 'count'),
    source: opts.source || 'manual', source_key: opts.source_key || null,
    target_value: opts.target ?? 0, target_method: opts.method || (section === 1 ? 'pct' : 'flat'),
    weightage: opts.w ?? 0, is_active: (opts.w ?? 0) > 0,
});

const defaultScoring = (staffClass) => {
    const rso = staffClass === 'rso';
    const method = rso ? 'flat' : 'per_rso_multiple';   // Sec-2: RSO flat target; SM/FM = × Total RSO
    const params = [
        scoreParam('application_payment_share', 'Application Payment Share',          1, { source: 'auto', source_key: 'app_payment', target: rso ? 50 : 45, w: 7.5 }),
        scoreParam('store_target',              'Store Target',                       1, { source: 'auto', source_key: 'store_sale',  target: 90, w: 40 }),
        scoreParam('kitty_value',               'Kitty Achievement In Value',         1, { source: 'auto', source_key: 'kitty_value', target: 90, w: 10 }),
        scoreParam('bill_vs_bandhan',           'Bill Vs Bandhan Achievement In %',   1, { target: 30, w: 0 }),
        scoreParam('gap_ratio',                 'Gap Ratio %',                        1, { target: rso ? 19 : 18, w: 0 }),
        scoreParam('kitty_upsell',              'Kitty Upsell',                       1, { target: 60, w: 0 }),
        scoreParam('mystery_audit',             'Mystery Audit',                      1, { target: 75, w: 15 }),
        scoreParam('data_fill_rate',            'Data Fill Rate',                     1, { source: 'auto', source_key: 'data_fill', target: rso ? 75 : 70, w: 7.5 }),
        scoreParam('reference',                 'Reference',                          2, { source: 'auto', source_key: 'reference',     target: rso ? 25 : 22, method, w: 3 }),
        scoreParam('google_review',             'Google Review In Value',             2, { source: 'auto', source_key: 'google_review', target: rso ? 25 : 22, method, w: 10 }),
        scoreParam('celebration',               'Celebration (Birthday & Anniversary)', 2, { source: 'auto', source_key: 'celebration', target: rso ? 5 : 3,  method, w: 7 }),
    ];
    const slabs = [
        { up_to_pct: 90,     payout_pct: 90 },
        { up_to_pct: 100.99, payout_pct: 100 },
        { up_to_pct: 124.99, payout_pct: 110 },
        { up_to_pct: null,   payout_pct: 120 },
    ];
    return { params, slabs };
};

/** Saved scorecard rows for one scheme + class (numerics as text), read in a
 *  fixed order so GET and the save transaction digest them identically. */
const SCORING_ROW_READS = [
    `SELECT param_key, label, section, measure, source, source_key, target_value, target_method, weightage, is_active
       FROM targets.score_cards WHERE scheme_id=$1 AND staff_class=$2 ORDER BY section, sort_order, id`,
    `SELECT up_to_pct, payout_pct FROM targets.score_payout_slabs WHERE scheme_id=$1 AND staff_class=$2 ORDER BY tier`,
    /* param_key '*' = whole-scorecard applicability per showroom; we store only the OFF branches. */
    `SELECT branch_id FROM targets.score_applicability WHERE scheme_id=$1 AND staff_class=$2 AND param_key='*' AND is_applicable=false ORDER BY branch_id`,
    `SELECT param_key, branch_id, value FROM targets.score_manual WHERE scheme_id=$1 AND staff_class=$2 ORDER BY param_key, branch_id`,
];
const readScoringRows = async (db, schemeId, staffClass, { lock = false } = {}) => {
    const values = [schemeId, staffClass];
    /* The pool runs the four reads concurrently (remote DB round-trips); a
       transaction client runs them one at a time — pg rejects overlapping
       queries on one client. `lock` (transactions only) adds FOR UPDATE, so
       the rows a save replaces are held until it commits. */
    let results;
    if (db === pool) results = await Promise.all(SCORING_ROW_READS.map((sql) => db.query(sql, values)));
    else {
        results = [];
        for (const sql of SCORING_ROW_READS) results.push(await db.query(`${sql}${lockClause(lock)}`, values));
    }
    const [pr, sl, ap, mn] = results;
    return { params: pr.rows, slabs: sl.rows, off: ap.rows, manual: mn.rows };
};
/** One class's scorecard config as audited: parameters, payout slabs, showrooms switched off and manual values. */
const scoringState = (periodMonth, staffClass, raw) => ({
    period_month: periodMonth, staff_class: staffClass,
    params: raw.params, slabs: raw.slabs, showroom_off: raw.off.map((r) => r.branch_id), manual: raw.manual,
});
const scoringVersion = (staffClass, raw) => digestRows(`targets.scoring:${staffClass}`, {
    params: raw.params.map((r) => [r.param_key, r.label, cell(r.section), r.measure, r.source, cell(r.source_key),
        cell(r.target_value), r.target_method, cell(r.weightage), cell(r.is_active)]),
    slabs: raw.slabs.map((s) => [cell(s.up_to_pct), cell(s.payout_pct)]),
    showroom_off: raw.off.map((r) => cell(r.branch_id)),
    manual: raw.manual.map((m) => [m.param_key, cell(m.branch_id), cell(m.value)]),
});
const NO_SCORING_ROWS = { params: [], slabs: [], off: [], manual: [] };

const loadScoringFor = async (schemeId, staffClass) => {
    const raw = await readScoringRows(pool, schemeId, staffClass);
    const manual = {};
    for (const m of raw.manual) { (manual[m.param_key] ||= {})[m.branch_id] = m.value == null ? null : Number(m.value); }
    return {
        hasRows: raw.params.length > 0,
        version: scoringVersion(staffClass, raw),
        params: raw.params.map((r) => ({
            param_key: r.param_key, label: r.label, section: r.section, measure: r.measure,
            source: r.source, source_key: r.source_key, target_value: Number(r.target_value),
            target_method: r.target_method, weightage: Number(r.weightage), is_active: r.is_active,
        })),
        slabs: raw.slabs.map((s) => ({ up_to_pct: s.up_to_pct == null ? null : Number(s.up_to_pct), payout_pct: Number(s.payout_pct) })),
        showroom_off: raw.off.map((r) => Number(r.branch_id)),
        manual,
    };
};

/** Scoring config for a month + class, UNSCOPED (every showroom's on/off and
 *  manual inputs) — internal, for the payout and scoring engines. Fallback:
 *  saved → last month → default (owner spec). config_version covers THIS
 *  month's saved rows. */
const scoringConfigFor = async ({ month, staffClass }) => {
    await ensureScoring();
    const scheme = await getScheme(month);
    let version = scoringVersion(staffClass, NO_SCORING_ROWS);
    const shape = (d, source) => ({
        scheme: scheme || null, locked: scheme?.status === 'locked', staff_class: staffClass, source,
        params: d.params, slabs: d.slabs,
        showroom_off: d.showroom_off || [],   // branch_ids where THIS class's scorecard is OFF
        manual: d.manual || {},                // { param_key: { branch_id: value } } for manual params
        config_version: version,
    });
    if (scheme) { const raw = await loadScoringFor(scheme.id, staffClass); version = raw.version; if (raw.hasRows) return shape(raw, 'saved'); }
    const prev = await getScheme(prevMonthKey(month));
    if (prev) { const raw = await loadScoringFor(prev.id, staffClass); if (raw.hasRows) return shape(raw, 'last_month'); }
    return shape(defaultScoring(staffClass), 'default');
};

/* ROSTER: the scoring page's showroom list. Selling showrooms only.
   Production's core.v_active_branches has no is_active or sells filter, so
   both are explicit. null = every selling showroom. */
const scoringShowrooms = async (branchIds) => {
    if (branchIds !== null && !branchIds.length) return [];
    const scoped = branchIds !== null;
    const { rows } = await pool.query(
        `SELECT id, code, name FROM core.v_active_branches
          WHERE is_active = TRUE AND sells = TRUE ${scoped ? 'AND id = ANY($1::int[])' : ''}
          ORDER BY code`, scoped ? [branchIds] : []);
    return rows;
};

/** Scoring config for the API, scoped by role (SEC-21; GET is open to every
 *  target-view role, not only admins):
 *   · super_admin / admin → every active showroom, all manual inputs and the
 *     config_version a save sends back;
 *   · branch_manager / manager / floor_manager → only their showrooms, with
 *     showroom on/off and manual inputs pruned to those showrooms;
 *   · anyone else (RSO 'user') → the scorecard definition only:
 *     { scheme, locked, staff_class, params, slabs }. */
export const getScoringConfig = async ({ month, staffClass, user }) => {
    if (!SCORE_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    if (seesAllBranches(user)) {
        const [cfg, branches] = await Promise.all([scoringConfigFor({ month, staffClass }), scoringShowrooms(null)]);
        return { ...cfg, branches };
    }
    const cfg = await scoringConfigFor({ month, staffClass });
    const definition = { scheme: cfg.scheme, locked: cfg.locked, staff_class: cfg.staff_class, params: cfg.params, slabs: cfg.slabs };
    if (!SET_ROLES.includes(user?.role)) return definition;
    const allow = allowedBranchIds(user);
    const allowed = new Set(allow);
    const manual = {};
    for (const [paramKey, byBranch] of Object.entries(cfg.manual)) {
        manual[paramKey] = Object.fromEntries(Object.entries(byBranch || {}).filter(([branchId]) => allowed.has(Number(branchId))));
    }
    return {
        ...definition,
        source: cfg.source,
        branches: await scoringShowrooms(allow),
        showroom_off: cfg.showroom_off.filter((branchId) => allowed.has(Number(branchId))),
        manual,
    };
};

/** Validate a scoring payload before any write: the loaded config for this
 *  class with params, slabs, showroom_off and manual all present. A blank
 *  label or blank payout % is skipped as before and reported; a non-numeric
 *  weightage / target / payout / manual value or a repeated key is a 400. */
const validateScoringPayload = (payload, staffClass) => {
    if (!isPlainObject(payload)) throw configNotLoaded();
    assertLoadedClass(payload, staffClass);
    if (!Array.isArray(payload.params) || !Array.isArray(payload.slabs)
        || !Array.isArray(payload.showroom_off) || !isPlainObject(payload.manual)) throw configNotLoaded();
    const params = [], slabs = [], off = [], manual = [], skipped = [];
    const entries = payload.params.map((r, index) => {
        const row = index + 1;
        const base = { list: 'params', row };
        if (r === null || r === undefined) { skipped.push({ ...base, reason: 'empty_row' }); return null; }
        if (!isPlainObject(r)) throw notAnEntry(`Parameter ${row}`, base);
        const label = textOf(r.label);
        const typedKey = textOf(r.param_key);
        const section = Number(r.section) === 2 ? 2 : 1;
        if (!label) { skipped.push({ ...base, section, param_key: typedKey || null, reason: 'blank_label' }); return null; }
        return { r, row, base, label, typedKey, section, where: { label: `Parameter ${row} (${label})`, details: { ...base, section, param_key: typedKey || null } } };
    }).filter(Boolean);
    /* Keys. Only a key that was actually typed twice is a 400. The page sends a
       new parameter with a blank key and has no way to edit it, so a blank key
       gets the lowest custom_N that no typed key, earlier generated key or
       manual value in this payload already uses. (Numbering by position could
       reuse a key still on the page: remove one parameter, add one, and the new
       one was named like an existing custom_N.) */
    const typedRows = new Map();
    for (const { typedKey, row, where } of entries) {
        if (!typedKey) continue;
        if (typedRows.has(typedKey)) {
            throw httpError(400, `${where.label}: key ${typedKey} is already used by parameter ${typedRows.get(typedKey)}.`,
                { code: 'INVALID_TARGET_INPUT', details: { ...where.details, field: 'param_key' } });
        }
        typedRows.set(typedKey, row);
    }
    const usedKeys = new Set([...typedRows.keys(), ...Object.keys(payload.manual)]);
    let nextCustom = 1;
    const generatedKey = () => {
        while (usedKeys.has(`custom_${nextCustom}`)) nextCustom++;
        usedKeys.add(`custom_${nextCustom}`);
        return `custom_${nextCustom}`;
    };
    for (const { r, label, typedKey, section, where } of entries) {
        const key = typedKey || generatedKey();
        const weightage = numberInput(r.weightage, { field: 'weightage', fieldLabel: 'weightage', where, blank: 0, limit: LIMITS.scorePct });
        const target = numberInput(r.target_value, { field: 'target_value', fieldLabel: 'target', where, blank: 0, limit: LIMITS.scoreValue });
        const active = r.is_active === undefined ? weightage > 0 : !!r.is_active;
        params.push([key, label, section, textOf(r.measure) || 'percent', r.source === 'auto' ? 'auto' : 'manual',
            textOf(r.source_key) || null, target, textOf(r.target_method) || 'pct', weightage, active, params.length]);
    }
    payload.slabs.forEach((s, index) => {
        const where = { label: `Payout slab ${index + 1}`, details: { list: 'slabs', row: index + 1 } };
        if (s === null || s === undefined) { skipped.push({ ...where.details, reason: 'empty_row' }); return; }
        if (!isPlainObject(s)) throw notAnEntry(where.label, where.details);
        const upTo = numberInput(s.up_to_pct, { field: 'up_to_pct', fieldLabel: 'score up to %', where, limit: LIMITS.scorePct });
        const payout = numberInput(s.payout_pct, { field: 'payout_pct', fieldLabel: 'payout %', where, limit: LIMITS.scorePct });
        if (payout === null) { skipped.push({ ...where.details, reason: 'blank_payout' }); return; }
        slabs.push([upTo, payout]);
    });
    payload.showroom_off.forEach((value, index) => {
        const branchId = readConfigNumber(value);
        if (!Number.isSafeInteger(branchId) || branchId <= 0) {
            throw httpError(400, `Showroom on/off entry ${index + 1} is not a showroom.`,
                { code: 'INVALID_TARGET_INPUT', details: { list: 'showroom_off', row: index + 1, field: 'branch_id' } });
        }
        if (!off.includes(branchId)) off.push(branchId);
    });
    /* A manual value is saved only against a parameter this save keeps. One
       keyed to no saved parameter (a removed parameter, a typo, or the blank key
       a new parameter has before its first save) would be an orphan row that
       later scoring could read; it is reported as unknown_param instead. */
    const savedKeys = new Set(params.map(([key]) => key));
    for (const [paramKey, byBranch] of Object.entries(payload.manual)) {
        if (byBranch === null || byBranch === undefined) continue;
        if (!isPlainObject(byBranch)) throw notAnEntry(`Manual values for ${paramKey}`, { list: 'manual', param_key: paramKey });
        const knownParam = paramKey.trim() !== '' && savedKeys.has(paramKey);
        for (const [branchKey, value] of Object.entries(byBranch)) {
            if (readConfigNumber(value) === null) continue;       // blank = nothing entered for that showroom
            const branchId = /^\d+$/.test(branchKey) ? Number(branchKey) : NaN;
            if (!knownParam) {
                skipped.push({ list: 'manual', param_key: paramKey,
                    branch_id: Number.isSafeInteger(branchId) && branchId > 0 ? branchId : branchKey, reason: 'unknown_param' });
                continue;
            }
            const where = {
                label: `Manual ${paramKey} value for showroom ${branchKey}`,
                details: { list: 'manual', param_key: paramKey, branch_id: Number.isSafeInteger(branchId) ? branchId : branchKey },
            };
            if (!Number.isSafeInteger(branchId) || branchId <= 0) {
                throw httpError(400, `${where.label}: showroom is not valid.`,
                    { code: 'INVALID_TARGET_INPUT', details: { ...where.details, field: 'branch_id' } });
            }
            manual.push([paramKey, branchId, numberInput(value, { field: 'value', fieldLabel: 'value', where, limit: LIMITS.scoreValue })]);
        }
    }
    return { params, slabs, off, manual, skipped };
};

/** Replace one class's scorecard params + payout slabs for a month (admin).
 *  Validated before the DELETEs; with expectedVersion, a newer save gives
 *  409 + the latest config and nothing is changed. */
export const saveScoringConfig = async ({ month, staffClass, payload, user, expectedVersion = null, reason = null, sourceRef = null }) => {
    if (!SCORE_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    const periodMonth = normMonth(month).slice(0, 7);
    const input = validateScoringPayload(payload, staffClass);
    const why = optionalChangeReason(reason);
    await ensureScoring();
    const scheme = await ensureScheme(month, user);
    assertEditable(scheme, user);
    let stale = false, broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockConfig(client, `targets.scoring:${staffClass}`, scheme.id);
        /* The rows this save replaces, locked: the version check and the
           audited before-state read the same rows. */
        const beforeRows = await readScoringRows(client, scheme.id, staffClass, { lock: true });
        if (expectedVersion != null && scoringVersion(staffClass, beforeRows) !== expectedVersion) {
            stale = true;
            broken = await rollback(client);   // only reads ran; a failed ROLLBACK just discards the connection
        } else {
            await client.query('DELETE FROM targets.score_cards        WHERE scheme_id=$1 AND staff_class=$2', [scheme.id, staffClass]);
            await client.query('DELETE FROM targets.score_payout_slabs WHERE scheme_id=$1 AND staff_class=$2', [scheme.id, staffClass]);
            await client.query(`DELETE FROM targets.score_applicability WHERE scheme_id=$1 AND staff_class=$2 AND param_key='*'`, [scheme.id, staffClass]);
            await client.query(`DELETE FROM targets.score_manual WHERE scheme_id=$1 AND staff_class=$2`, [scheme.id, staffClass]);
            for (const values of input.params) {
                await client.query(
                    `INSERT INTO targets.score_cards (scheme_id, staff_class, param_key, label, section, measure, source, source_key, target_value, target_method, weightage, is_active, sort_order)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
                     ON CONFLICT (scheme_id, staff_class, param_key) DO UPDATE SET
                        label=EXCLUDED.label, section=EXCLUDED.section, measure=EXCLUDED.measure, source=EXCLUDED.source, source_key=EXCLUDED.source_key,
                        target_value=EXCLUDED.target_value, target_method=EXCLUDED.target_method, weightage=EXCLUDED.weightage, is_active=EXCLUDED.is_active, sort_order=EXCLUDED.sort_order`,
                    [scheme.id, staffClass, ...values]);
            }
            /* Stored in the order payoutFor reads them: ascending "up to %", the top band last. */
            let tier = 1;
            for (const [upTo, payout] of sortLadder(input.slabs, ([upTo]) => upTo)) {
                await client.query(`INSERT INTO targets.score_payout_slabs (scheme_id, staff_class, tier, up_to_pct, payout_pct) VALUES ($1,$2,$3,$4,$5)`,
                    [scheme.id, staffClass, tier++, upTo, payout]);
            }
            /* Showroom on/off — store only the OFF branches (param_key '*'). */
            for (const branchId of input.off) {
                await client.query(
                    `INSERT INTO targets.score_applicability (scheme_id, staff_class, param_key, branch_id, is_applicable)
                     VALUES ($1,$2,'*',$3,false)
                     ON CONFLICT (scheme_id, staff_class, param_key, branch_id) DO UPDATE SET is_applicable=false`,
                    [scheme.id, staffClass, branchId]);
            }
            /* Manual achievements (e.g. Mystery Audit) — { param_key: { branch_id: value } }. */
            for (const [paramKey, branchId, value] of input.manual) {
                await client.query(
                    `INSERT INTO targets.score_manual (scheme_id, staff_class, param_key, branch_id, value)
                     VALUES ($1,$2,$3,$4,$5)
                     ON CONFLICT (scheme_id, staff_class, param_key, branch_id) DO UPDATE SET value=EXCLUDED.value`,
                    [scheme.id, staffClass, paramKey, branchId, value]);
            }
            await writeTargetsChange(client, {
                entityType: 'scoring_config', schemeId: scheme.id, user,
                before: scoringState(periodMonth, staffClass, beforeRows),
                after: scoringState(periodMonth, staffClass, await readScoringRows(client, scheme.id, staffClass)),
                reason: why, sourceRef,
            });
            await client.query('COMMIT');
        }
    } catch (e) { broken = await rollback(client); throw e; }
    finally { client.release(broken); }
    const latest = await getScoringConfig({ month, staffClass, user });
    if (stale) throw staleConfig(latest);
    return { ...latest, skipped: input.skipped };
};

/* ─── Manual scoring numbers (owner, 1-Oct-2026) ─────────────────────────
   "Koi scoring ka number manual dalna ho": an admin can type a parameter's
   number (its score, from 0 up to its weightage) for one RSO or for everyone
   at once; on the Showroom Manager and Floor Manager scorecards, which are
   per showroom, for one showroom or all of them. The use: a parameter stopped
   mid-month stays on the scorecard so the weightages still total 100, and the
   number it pays is typed in. Someone's own number beats the everyone number;
   removing it brings the calculated number back. Admins and super admins only
   (the route guard and this service both check); each change is audited on
   the month's scoring_config with its before and after. A month keeps its own
   numbers: nothing copies them forward. */
const MANUAL_NOTE_MAX = 300;

const assertScoringAdmin = (user) => {
    if (!ADMIN_ROLES.includes(user?.role)) throw httpError(403, 'Only an admin can set a manual scoring number.', { code: 'FORBIDDEN' });
};
const assertScoreClass = (staffClass) => {
    if (!SCORE_CLASSES.includes(staffClass)) throw httpError(400, 'Invalid staff class.', { code: 'INVALID_TARGET_INPUT' });
};

/** Who a class's manual number can be set for this month: everyone ('*'),
 *  each RSO on the month's list ('E:<emp code>') or each scoring showroom ('B:<id>'). */
const scoreSubjects = async ({ month, staffClass, user }) => {
    if (staffClass === 'rso') {
        const { salaries } = await getRsoSaved({ month, user });
        const people = salaries.map((s) => ({ subject: s.rso_key,
            label: `${s.rso_name || 'Name not recorded'} · ${s.emp_code || s.rso_key.slice(2)}${s.branch_code ? ` · ${s.branch_code}` : ''}` }));
        people.sort((a, b) => a.label.localeCompare(b.label));
        return [{ subject: SCORE_SUBJECT_ALL, label: 'Everyone (all RSOs)' }, ...people];
    }
    const showrooms = await scoringShowrooms(null);
    return [{ subject: SCORE_SUBJECT_ALL, label: 'Every showroom' },
        ...showrooms.map((b) => ({ subject: `B:${b.id}`, label: `${b.code}${b.name ? ` · ${b.name}` : ''}` }))];
};

const manualScoreProblem = (message, field) => httpError(400, message, { code: 'INVALID_TARGET_INPUT', details: { list: 'manual_scores', field } });

/** One manual number checked before any write, against the month's
 *  scorecard `params` and the `subjects` it can be set for. */
export const validateScoreOverride = ({ paramKey, subject, score, note }, { params, subjects }) => {
    const param = (params || []).find((p) => p.param_key === paramKey && p.is_active);
    if (!param) throw manualScoreProblem("Choose an active parameter of this month's scorecard.", 'param_key');
    if (!(subjects || []).some((s) => s.subject === subject)) throw manualScoreProblem('Choose who this number is for.', 'subject');
    const weight = Number(param.weightage) || 0;
    const value = readConfigNumber(score);
    if (value === null || Number.isNaN(value)) throw manualScoreProblem(`Enter the number for ${param.label}.`, 'score');
    if (value < 0 || value > weight) {
        throw manualScoreProblem(`The number for ${param.label} can be from 0 to its weightage, ${weight}.`, 'score');
    }
    if (note !== undefined && note !== null && typeof note !== 'string') throw manualScoreProblem('The note must be text.', 'note');
    const text = typeof note === 'string' ? note.trim() : '';
    if (text.length > MANUAL_NOTE_MAX) throw manualScoreProblem(`Keep the note within ${MANUAL_NOTE_MAX} characters.`, 'note');
    return { param, score: value, note: text || null };
};

/** The month's manual numbers for a class, with the active parameters and
 *  who each can be set for. Admin only. */
export const getScoreOverrides = async ({ month, staffClass, user }) => {
    assertScoringAdmin(user);
    assertScoreClass(staffClass);
    await ensureScoring();
    const [cfg, subjects] = await Promise.all([scoringConfigFor({ month, staffClass }), scoreSubjects({ month, staffClass, user })]);
    const rows = cfg.scheme ? await scoreOverrideRows(pool, cfg.scheme.id, staffClass) : [];
    const labelOf = new Map(subjects.map((s) => [s.subject, s.label]));
    const paramOf = new Map(cfg.params.map((p) => [p.param_key, p]));
    return {
        scheme: cfg.scheme, locked: cfg.locked, staff_class: staffClass,
        params: cfg.params.filter((p) => p.is_active)
            .map(({ param_key, label, section, weightage }) => ({ param_key, label, section, weightage })),
        subjects,
        overrides: rows.map((r) => ({
            param_key: r.param_key, param_label: paramOf.get(r.param_key)?.label ?? r.param_key,
            /* A number for a parameter no longer active on the scorecard counts for nothing. */
            param_active: Boolean(paramOf.get(r.param_key)?.is_active),
            subject: r.subject, subject_label: labelOf.get(r.subject) ?? r.subject,
            score: Number(r.score), note: r.note, updated_by: r.updated_by, updated_at: r.updated_at,
        })),
    };
};

/** One slot (class, parameter, subject) of a month's manual numbers as audited. */
const scoreOverrideState = (periodMonth, staffClass, paramKey, subject, row) => ({
    period_month: periodMonth, staff_class: staffClass, part: 'manual_score', param_key: paramKey, subject,
    score: row?.score ?? null, note: row?.note ?? null,
});

/** Change one slot in a transaction: locked before-state, the change, and the
 *  audit event of the month's scoring_config with the before and after. */
const changeScoreOverride = async ({ scheme, month, staffClass, paramKey, subject, user, reason, sourceRef, change }) => {
    const periodMonth = normMonth(month).slice(0, 7);
    const slot = [scheme.id, staffClass, paramKey, subject];
    const read = async (client, lock) => (await client.query(
        `SELECT score, note FROM targets.score_overrides
          WHERE scheme_id = $1 AND staff_class = $2 AND param_key = $3 AND subject = $4${lockClause(lock)}`, slot)).rows[0] ?? null;
    let broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockConfig(client, `targets.score_overrides:${staffClass}`, scheme.id);
        const before = await read(client, true);
        await change(client, slot);
        await writeTargetsChange(client, {
            entityType: 'scoring_config', schemeId: scheme.id, user,
            before: scoreOverrideState(periodMonth, staffClass, paramKey, subject, before),
            after: scoreOverrideState(periodMonth, staffClass, paramKey, subject, await read(client, false)),
            reason, sourceRef,
        });
        await client.query('COMMIT');
    } catch (e) { broken = await rollback(client); throw e; }
    finally { client.release(broken); }
};

/** Set one manual number (admin). subject '*' = everyone in the class. */
export const saveScoreOverride = async ({ month, staffClass, paramKey, subject, score, note = null, user, reason = null, sourceRef = null }) => {
    assertScoringAdmin(user);
    assertScoreClass(staffClass);
    const why = optionalChangeReason(reason);
    await ensureScoring();
    const [cfg, subjects] = await Promise.all([scoringConfigFor({ month, staffClass }), scoreSubjects({ month, staffClass, user })]);
    const input = validateScoreOverride({ paramKey, subject, score, note }, { params: cfg.params, subjects });
    const scheme = await ensureScheme(month, user);
    assertEditable(scheme, user);
    await changeScoreOverride({ scheme, month, staffClass, paramKey, subject, user, reason: why, sourceRef,
        change: (client, slot) => client.query(
            `INSERT INTO targets.score_overrides (scheme_id, staff_class, param_key, subject, score, note, updated_by, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
             ON CONFLICT (scheme_id, staff_class, param_key, subject) DO UPDATE
                SET score = EXCLUDED.score, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
            [...slot, input.score, input.note, user?.full_name || user?.email || 'admin']) });
    return getScoreOverrides({ month, staffClass, user });
};

/** Remove one manual number (admin): that slot goes back to the calculated
 *  number, or to the everyone number when one is set. */
export const clearScoreOverride = async ({ month, staffClass, paramKey, subject, user, reason = null, sourceRef = null }) => {
    assertScoringAdmin(user);
    assertScoreClass(staffClass);
    const why = optionalChangeReason(reason);
    if (typeof paramKey !== 'string' || !paramKey.trim()) throw manualScoreProblem('Choose the parameter to clear.', 'param_key');
    if (typeof subject !== 'string' || !subject.trim()) throw manualScoreProblem('Choose whose number to clear.', 'subject');
    await ensureScoring();
    const scheme = await getScheme(month);
    if (scheme) {
        assertEditable(scheme, user);
        await changeScoreOverride({ scheme, month, staffClass, paramKey, subject, user, reason: why, sourceRef,
            change: (client, slot) => client.query(
                'DELETE FROM targets.score_overrides WHERE scheme_id = $1 AND staff_class = $2 AND param_key = $3 AND subject = $4', slot) });
    }
    return getScoreOverrides({ month, staffClass, user });
};

/* Last calendar day of the month that `pm` (YYYY-MM-01) falls in → 'YYYY-MM-DD'. */
const monthEndStr = (pm) => {
    const [y, m] = String(pm).slice(0, 7).split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();          // day 0 of next month = last of this
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
};

/* SCORING SOURCES — a failed read is never a 0 (OWNER_DECISIONS batch 19,
   24-Sep-2026, "Rok do, 0 mat maano"). Every AUTO parameter source of the RSO
   and showroom scorecards is read through `scoringSources()`:
     - ABSENT BY DESIGN: the source's table does not exist in this deployment
       (PostgreSQL 42P01, undefined_table) on a source marked `optional` -
       that parameter's actual stays 0, exactly as before.
     - READ FAILED: anything else (connection lost, timeout, permission, a
       JavaScript error thrown inside a helper, or a 42P01 on a source that is
       NOT optional) - the source is recorded and, once every read has
       settled, the scorecard THROWS a SCORING_SOURCE_UNREADABLE error naming
       every failed source. computeIncentive / computeStaffPayout turn that
       into `scoring_unavailable` + `scoring_failed_sources` with no payable
       figure, and refuseIfScoringUnavailable makes both finalizes answer 409.
   Only 42P01 means "absent". 3F000 (undefined schema) is deliberately NOT
   included: every source here reads a schema-qualified TABLE, and PostgreSQL
   reports a missing schema on a FROM read as 42P01 (verified on PostgreSQL
   18); 3F000 only arises for a bare function reference, which would be a
   broken deployment, not an optional module. 42883 (undefined function, e.g.
   crm.valid_mobile) likewise means the table IS there but broken - a failure. */
const SCORING_SOURCE_LABELS = Object.freeze({
    rso_sales: 'RSO sales',
    category_split: 'Category sales and special tags',
    primary_branch: 'RSO selling showroom (from sales)',
    rso_showrooms: 'Showrooms an RSO sold in this month',
    score_overrides: 'Manual scoring numbers',
    kitty_net: 'Kitty net value',
    kitty_net_branch: 'Showroom kitty net value',
    kitty_period_windows: 'Kitty period windows',
    kitty_periods: 'Kitty period values',
    collection: 'Collection (App payment base)',
    app_collection: 'App payment collection',
    showroom_collection: 'Showroom collection',
    store_sale: 'Store sale',
    store_targets: 'Showroom targets',
    kitty: 'Kitty',
    data_fill: 'Customer data fill',
    reference: 'References',
    google_review: 'Google reviews',
    celebration: 'Celebrations',
    rso_count: 'Showroom RSO count',
    kitty_bills: 'Kitty on bill (sale lines)',
    kitty_bill_upsell: 'Kitty on bill (payment-wise collection and sale lines)',
});
const sourceReader = (tag) => {
    const failed = [];
    /* `load` is a thunk so a helper that throws synchronously is caught too. */
    const read = (source, load, { optional = false, empty = [] } = {}) =>
        Promise.resolve().then(load).catch((e) => {
            if (optional && e?.code === '42P01') return empty;          // absent by design: today's 0
            if (!failed.some((f) => f.source === source)) {
                failed.push({ source, label: SCORING_SOURCE_LABELS[source] || source, ...(e?.code ? { code: String(e.code) } : {}) });
            }
            console.warn(`[${tag}] source "${source}" could not be read:`, e?.message);
            return empty;
        });
    return { read, failed };
};
const scoringSources = () => {
    const { read, failed } = sourceReader('scoring');
    /* Call after Promise.all: never score on a partly-read scorecard. */
    const assertAllRead = () => {
        if (!failed.length) return;
        throw Object.assign(
            new Error(`Scoring source(s) could not be read: ${failed.map((f) => f.label).join(', ')}.`),
            { code: 'SCORING_SOURCE_UNREADABLE', failedSources: failed.map((f) => ({ ...f })) });
    };
    return { read, assertAllRead };
};
/* BASE incentive (OWNER_DECISIONS batch 19, extended 24-Sep-2026: the base
   collection and kitty heads ARE the incentive). Same two cases as scoring.
   A failed base read has no roster-level fallback - the heads themselves
   cannot be worked out - so the whole payout is refused with a 409 that names
   every failed source (the page shows the message; `details` carries the
   list). computeIncentive / computeStaffPayout throw it, so both finalizes,
   which compute first, refuse before anything is written. */
const INCENTIVE_UNAVAILABLE_MESSAGE =
    'The incentive cannot be worked out because some data could not be read just now. '
    + 'No figure is shown and nothing was saved. Try again in a moment.';
const incentiveSources = () => {
    const { read, failed } = sourceReader('incentive');
    const assertAllRead = () => {
        if (!failed.length) return;
        const list = failed.map((f) => ({ ...f }));
        throw Object.assign(
            new Error(`${INCENTIVE_UNAVAILABLE_MESSAGE} Could not read: ${list.map((f) => f.label).join(', ')}.`),
            { status: 409, code: 'INCENTIVE_UNAVAILABLE', failedSources: list,
                details: { incentive_unavailable: true, failed_sources: list } });
    };
    return { read, assertAllRead };
};

/* ─── Manual scoring numbers, as the engines read them ───────────────── */
const SCORE_SUBJECT_ALL = '*';

/** A month's manual numbers for one class, in a stable order. */
const scoreOverrideRows = async (db, schemeId, staffClass) => (await db.query(
    `SELECT param_key, subject, score, note, updated_by, updated_at FROM targets.score_overrides
      WHERE scheme_id = $1 AND staff_class = $2 ORDER BY param_key, subject`, [schemeId, staffClass])).rows;

/** Map(param_key → Map(subject → number)) for a scoring engine; empty with no scheme. */
const scoreOverrideMap = async (schemeId, staffClass) => {
    const map = new Map();
    if (!schemeId) return map;
    for (const r of await scoreOverrideRows(pool, schemeId, staffClass)) {
        if (!map.has(r.param_key)) map.set(r.param_key, new Map());
        map.get(r.param_key).set(r.subject, Number(r.score));
    }
    return map;
};

/** The manual number that applies to a subject: their own, else everyone's. */
const manualScoreOf = (overrides, paramKey, subject) => {
    const bySubject = overrides.get(paramKey);
    if (!bySubject) return undefined;
    return bySubject.has(subject) ? bySubject.get(subject) : bySubject.get(SCORE_SUBJECT_ALL);
};

/** A scorecard line whose number an admin typed: the typed number is the
 *  score, the achievement % follows from it, and the calculated score stays
 *  on the line (auto_score) so the page can show what it replaced. */
const withManualScore = (row, manual) => ({
    ...row, manual_score: true, auto_score: row.score, score: r2(manual),
    ach_pct: row.weightage > 0 ? round1((manual / row.weightage) * 100) : null,
});

/* Owner 22-Oct-2026 (the what-if): the payout tiers a scoring run read,
   keyed by the Map it returned, so the payout engines can show the
   incentive at every tier. A WeakMap beside the result, never inside it:
   what computeRsoScoring / computeStaffScoring return, and every r.scoring
   built from them field by field, stays exactly as it was. Beside the tiers,
   each subject's score as it was summed (scoringWhatIfPart, one per active
   parameter, in order), so rupees the what-if adds (store sale, Kitty New
   Value, collection) are scored as the scorecard would score them. */
const scoringTiers = new WeakMap();
const scoringWhatIfInputs = new WeakMap();
const rememberScoringTiers = (out, slabs) => {
    scoringTiers.set(out, slabs.map((s) => ({ up_to_pct: s.up_to_pct == null ? null : Number(s.up_to_pct), payout_pct: Number(s.payout_pct) })));
    const inputs = new Map();
    scoringWhatIfInputs.set(out, inputs);
    return inputs;
};
/** One parameter's part of a score, for the what-if: the addend the score
 *  summed, or — for the three parameters an added rupee moves, when no
 *  manual number replaced them — the figures it was worked out from. */
const SCORE_MOVES_WITH = new Set(['store_sale', 'kitty_value', 'app_payment']);
const scoringWhatIfPart = (p, figures, typed, addend) => (typed === undefined && figures && SCORE_MOVES_WITH.has(p.source_key)
    ? { kind: p.source_key, ...figures } : { add: typed === undefined ? addend : typed });

/** Phase-3 RSO SCORING — per-RSO scorecard for the month (owner spec
 *  2026-06-13). Reads the locked Scoring config (rso) + live actuals from each
 *  parameter's source, applies Score = (Actual ÷ (Base×Target%)) [Sec-1] or
 *  (Actual ÷ Target) [Sec-2] × Weightage; TotalScore% = Σ Score → payout slab.
 *  Showroom OFF (score_applicability '*') → that RSO is skipped. Store-level
 *  params (store sale / mystery audit) use the RSO's assigned showroom; an RSO
 *  who sold in two or more showrooms this month (workedIn, from
 *  rsoShowroomSpread) is scored on all of them that are ON — store sale
 *  pooled, manual values averaged — and is skipped only when every one is OFF.
 *  Returns Map(rso_key → { params[], total_score_pct, payout_pct } | {skipped}). */
export const computeRsoScoring = async ({ month, user, workedIn = null }) => {
    await ensureScoring();
    const cfg = await scoringConfigFor({ month, staffClass: 'rso' });   // unscoped: every showroom's inputs
    const params = (cfg.params || []).filter((p) => p.is_active);
    const slabs = [...(cfg.slabs || [])].sort((a, b) => (a.up_to_pct == null ? Infinity : Number(a.up_to_pct)) - (b.up_to_pct == null ? Infinity : Number(b.up_to_pct)));
    const payoutFor = (scorePct) => {
        for (const s of slabs) if (s.up_to_pct == null || scorePct <= Number(s.up_to_pct)) return Number(s.payout_pct);
        return slabs.length ? Number(slabs[slabs.length - 1].payout_pct) : 100;
    };
    const offSet = new Set((cfg.showroom_off || []).map(Number));
    const manual = cfg.manual || {};

    const pm = normMonth(month);
    const su = user?.role === 'user' ? { role: 'super_admin' } : user;
    const { salaries, targets } = await getRsoSaved({ month, user: su });
    /* per-RSO targets (rso_targets) — Kitty scores on the RSO's OWN kitty target,
       not the store's (owner 2026-06-14). */
    const rsoTgtMap = new Map();
    for (const t of targets) { const m = rsoTgtMap.get(t.rso_key) || {}; m[t.head_slug] = Number(t.resolved_value || 0); rsoTgtMap.set(t.rso_key, m); }

    /* The OPEN HAZARD once recorded here (GAP-02 follow-up, 21-Sep-2026) is
       CLOSED by OWNER_DECISIONS batch 19: no source is read with
       `.catch(() => [])` any more. A source whose table is absent by design
       (42P01, `optional`) scores 0 as before; ANY other failed read throws
       (assertAllRead), so the payout is marked scoring_unavailable, names the
       source, and cannot be finalized - nobody is paid less because a read
       failed. See scoringSources() above. */
    const src = scoringSources();
    /* Inputs are read for EVERY showroom, as in computeIncentive: a person's
       score must not depend on which showrooms the viewer can see. */
    const allShowrooms = { role: 'super_admin' };
    const [collAct, appRows, storeActMap, storeTargets, kittyByRso, fillRows, refRows, gRows, celRows, spread, overrides] = await Promise.all([
        /* App Payment BASE = the RSO's actual collection — computed the SAME way
           as the Collection achievement (SUM collection_value over the month),
           so a collection with NO collection-target still scores (owner rule). */
        src.read('collection', () => collectionAchievement({ month }), { optional: true, empty: new Map() }),
        src.read('app_collection', () => pool.query(`SELECT rso_key, COALESCE(SUM(COALESCE((raw_row->>'APPCOLLECTION')::numeric,0)),0)::float app
                      FROM collections.daily_performance
                     WHERE collection_date >= $1 AND collection_date < ($1::date + INTERVAL '1 month') AND rso_key IS NOT NULL
                     GROUP BY rso_key`, [pm]).then((r) => r.rows), { optional: true }),
        src.read('store_sale', () => storeAchievement({ month, user: allShowrooms }), { empty: new Map() }),
        src.read('store_targets', () => getStoreTargets({ month, user: allShowrooms }), { empty: { rows: [] } }),
        src.read('kitty', () => kittyAchievement({ month }).then((k) => k.byRso), { optional: true, empty: new Map() }),
        src.read('data_fill', () => crmDataFill.scoringActuals({ user: allShowrooms, from: pm, to: monthEndStr(pm) }).then((d) => d.byRso || []), { optional: true }),
        src.read('reference', () => pool.query(`SELECT rso_emp_code AS emp, COUNT(*)::int n FROM customer_reference.referrals WHERE ref_date>=$1 AND ref_date<($1::date + INTERVAL '1 month') GROUP BY rso_emp_code`, [pm]).then((r) => r.rows), { optional: true }),
        src.read('google_review', () => pool.query(`SELECT rso_emp_code AS emp, COUNT(*)::int n FROM google_reviews.reviews WHERE review_ts>=$1 AND review_ts<($1::date + INTERVAL '1 month') AND rso_emp_code IS NOT NULL GROUP BY rso_emp_code`, [pm]).then((r) => r.rows), { optional: true }),
        src.read('celebration', () => pool.query(`SELECT c.rso_emp_code AS emp, COUNT(*)::int n FROM crm.celebrations ce JOIN crm.customers c ON c.branch_id=ce.branch_id AND c.cust_id=ce.cust_id WHERE ce.celebrated=TRUE AND ce.photo_data IS NOT NULL AND ce.celebration_date>=$1 AND ce.celebration_date<($1::date + INTERVAL '1 month') GROUP BY c.rso_emp_code`, [pm]).then((r) => r.rows), { optional: true }),
        workedIn ?? src.read('rso_showrooms', () => rsoShowroomSpread({ month }), { empty: new Map() }),
        /* This month's own manual numbers only: a scorecard copied from last
           month never brings last month's numbers with it. */
        src.read('score_overrides', () => scoreOverrideMap(cfg.scheme?.id, 'rso'), { empty: new Map() }),
    ]);
    src.assertAllRead();

    const appByKey = new Map(appRows.map((r) => [r.rso_key, Number(r.app) || 0]));
    const stTarget = new Map();
    for (const t of storeTargets.rows) { const m = stTarget.get(t.branch_id) || {}; m[t.head_slug] = Number(t.resolved_value || 0); stTarget.set(t.branch_id, m); }
    const fillByEmp = new Map((fillRows || []).map((r) => [String(r.rso_emp_code), Number(r.fill_pct) || 0]));
    const refByEmp = new Map(refRows.map((r) => [String(r.emp), Number(r.n) || 0]));
    const gByEmp = new Map(gRows.map((r) => [String(r.emp), Number(r.n) || 0]));
    const celByEmp = new Map(celRows.map((r) => [String(r.emp), Number(r.n) || 0]));

    const out = new Map();
    const whatIfScoreInputs = rememberScoringTiers(out, slabs);   // owner 22-Oct-2026: the what-if's tiers and addends, beside the result
    for (const s of salaries) {
        const rk = s.rso_key;
        const emp = String(s.emp_code || '').trim();
        const bid = Number(s.branch_id);
        /* Showroom-level params read the RSO's own showroom, or — for an RSO
           who sold in 2+ showrooms this month — every one of those whose
           scorecard is ON. A param that read more than one says which. */
        const worked = spread.get(rk);
        const ids = (worked ? worked.map((b) => b.branch_id) : [bid]).filter((id) => !offSet.has(id));
        if (!ids.length) { out.set(rk, { skipped: true, reason: 'showroom_off' }); continue; }
        const pooledAt = worked ? { showrooms: worked.filter((b) => ids.includes(b.branch_id)).map((b) => b.code) } : {};
        const manualAt = (key) => showroomMean(ids, (id) => manual[key]?.[id]);
        const rsoTgt = rsoTgtMap.get(rk) || {};             // this RSO's own targets (Kitty uses own, not store)
        const collValue = Number(collAct.get(rk)) || 0;     // actual collection (identical to Collection achievement)
        const appColl   = appByKey.get(rk) || 0;            // APPCOLLECTION over the month

        const rows = [];
        let totalScore = 0;
        const whatIfParts = [];   // owner 22-Oct-2026: this score as summed, for the what-if
        for (const p of params) {
            const w = Number(p.weightage) || 0;
            let actual = 0, base = null, ach = null, atShowroom = false;
            let whatIfFigures = null;
            if (Number(p.section) === 2) {
                const target = Number(p.target_value) || 0;
                if (p.source_key === 'reference')        actual = refByEmp.get(emp) || 0;
                else if (p.source_key === 'google_review') actual = gByEmp.get(emp) || 0;
                else if (p.source_key === 'celebration')   actual = celByEmp.get(emp) || 0;
                else                                     { actual = manualAt(p.param_key); atShowroom = true; }
                ach = target > 0 ? (actual / target) * 100 : null;
                rows.push({ param_key: p.param_key, label: p.label, section: 2, weightage: w, target, actual: r2(actual), ach_pct: ach == null ? null : round1(ach), score: round1(((ach || 0) / 100) * w), source: p.source, ...(atShowroom ? pooledAt : {}) });
            } else {
                const tpct = Number(p.target_value) || 0;
                if (p.source_key === 'app_payment')      { base = collValue;                   actual = appColl; }
                else if (p.source_key === 'store_sale') {
                    ({ actual, target: base } = pooledShowrooms(ids, (id) => storeActMap.get(id)?.sale, (id) => stTarget.get(id)?.sale));
                    atShowroom = true;
                }
                else if (p.source_key === 'kitty_value') { base = Number(rsoTgt.kitty) || 0;   actual = Number(kittyByRso.get(rk)) || 0; }
                else if (p.source_key === 'data_fill')   { base = 100;                         actual = fillByEmp.get(emp) || 0; }
                else                                     { base = 100;                         actual = manualAt(p.param_key); atShowroom = true; }   // manual (e.g. Mystery Audit)
                const targetVal = base * tpct / 100;
                ach = targetVal > 0 ? (actual / targetVal) * 100 : null;
                rows.push({ param_key: p.param_key, label: p.label, section: 1, weightage: w, target_pct: tpct, base: r2(base), actual: r2(actual), ach_pct: ach == null ? null : round1(ach), score: round1(((ach || 0) / 100) * w), source: p.source, ...(atShowroom ? pooledAt : {}) });
                whatIfFigures = { w, tpct, actual, base };
            }
            /* An admin's manual number replaces the calculated one (owner 1-Oct-2026). */
            const typed = manualScoreOf(overrides, p.param_key, rk);
            if (typed === undefined) totalScore += ((ach || 0) / 100) * w;
            else { rows[rows.length - 1] = withManualScore(rows[rows.length - 1], typed); totalScore += typed; }
            whatIfParts.push(scoringWhatIfPart(p, whatIfFigures, typed, ((ach || 0) / 100) * w));
        }
        const total_score_pct = round1(totalScore);
        out.set(rk, { skipped: false, params: rows, total_score_pct, payout_pct: payoutFor(total_score_pct) });
        whatIfScoreInputs.set(rk, whatIfParts);
    }
    return out;
};

/** Phase-3 STAFF SCORING (store_manager / floor_manager) — store-level scorecard
 *  per showroom (the whole showroom's performance). Section-2 targets that use
 *  `per_rso_multiple` = (active RSO count in the showroom) × N ("Total RSO × 22").
 *  Returns Map(branch_id → { params[], total_score_pct, payout_pct } | {skipped}). */
export const computeStaffScoring = async ({ month, staffClass, user }) => {
    if (staffClass !== 'store_manager' && staffClass !== 'floor_manager') return new Map();
    await ensureScoring();
    const cfg = await scoringConfigFor({ month, staffClass });   // unscoped: every showroom's inputs
    const params = (cfg.params || []).filter((p) => p.is_active);
    const slabs = [...(cfg.slabs || [])].sort((a, b) => (a.up_to_pct == null ? Infinity : Number(a.up_to_pct)) - (b.up_to_pct == null ? Infinity : Number(b.up_to_pct)));
    const payoutFor = (s) => { for (const x of slabs) if (x.up_to_pct == null || s <= Number(x.up_to_pct)) return Number(x.payout_pct); return slabs.length ? Number(slabs[slabs.length - 1].payout_pct) : 100; };
    const offSet = new Set((cfg.showroom_off || []).map(Number));
    const manual = cfg.manual || {};
    const pm = normMonth(month);
    const su = user?.role === 'user' ? { role: 'super_admin' } : user;

    /* Same rule as computeRsoScoring (OWNER_DECISIONS batch 19 closes the
       OPEN HAZARD once recorded here): absent-by-design table (42P01 on an
       `optional` source) = 0 as before; any other failed read stops the
       scorecard, names the source, and blocks finalize. The showroom RSO count
       is NOT optional: `employees` is the staff roster itself, and a 0 there
       would silently zero every per_rso_multiple target. */
    const src = scoringSources();
    const [collRows, storeActMap, storeTargets, kittyBranch, fillShow, refRows, gRows, celRows, rsoCntRows, overrides] = await Promise.all([
        src.read('showroom_collection', () => pool.query(`SELECT _branch_id bid, COALESCE(SUM(collection_value),0)::float total, COALESCE(SUM(COALESCE((raw_row->>'APPCOLLECTION')::numeric,0)),0)::float app
                      FROM collections.daily_performance WHERE collection_date>=$1 AND collection_date<($1::date + INTERVAL '1 month') AND _branch_id IS NOT NULL GROUP BY _branch_id`, [pm]).then((r) => r.rows), { optional: true }),
        src.read('store_sale', () => storeAchievement({ month, user: su }), { empty: new Map() }),
        src.read('store_targets', () => getStoreTargets({ month, user: su }), { empty: { rows: [] } }),
        src.read('kitty', () => kittyAchievement({ month }).then((k) => k.byBranch), { optional: true, empty: new Map() }),
        src.read('data_fill', () => crmDataFill.scoringActuals({ user: su, from: pm, to: monthEndStr(pm) }).then((d) => d.byShowroom || []), { optional: true }),
        src.read('reference', () => pool.query(`SELECT branch_id bid, COUNT(*)::int n FROM customer_reference.referrals WHERE ref_date>=$1 AND ref_date<($1::date + INTERVAL '1 month') GROUP BY branch_id`, [pm]).then((r) => r.rows), { optional: true }),
        src.read('google_review', () => pool.query(`SELECT branch_id bid, COUNT(*)::int n FROM google_reviews.reviews WHERE review_ts>=$1 AND review_ts<($1::date + INTERVAL '1 month') GROUP BY branch_id`, [pm]).then((r) => r.rows), { optional: true }),
        src.read('celebration', () => pool.query(`SELECT c.branch_id bid, COUNT(*)::int n FROM crm.celebrations ce JOIN crm.customers c ON c.branch_id=ce.branch_id AND c.cust_id=ce.cust_id WHERE ce.celebrated=TRUE AND ce.photo_data IS NOT NULL AND ce.celebration_date>=$1 AND ce.celebration_date<($1::date + INTERVAL '1 month') GROUP BY c.branch_id`, [pm]).then((r) => r.rows), { optional: true }),
        src.read('rso_count', () => pool.query(`SELECT branch_id bid, COUNT(*)::int n FROM employees WHERE role='user' AND is_active=TRUE AND branch_id IS NOT NULL GROUP BY branch_id`).then((r) => r.rows)),
        src.read('score_overrides', () => scoreOverrideMap(cfg.scheme?.id, staffClass), { empty: new Map() }),
    ]);
    src.assertAllRead();
    const collByBranch = new Map(collRows.map((r) => [Number(r.bid), r]));
    const stTarget = new Map();
    for (const t of storeTargets.rows) { const m = stTarget.get(t.branch_id) || {}; m[t.head_slug] = Number(t.resolved_value || 0); stTarget.set(t.branch_id, m); }
    const fillByBranch = new Map((fillShow || []).map((r) => [Number(r.branch_id), Number(r.fill_pct) || 0]));
    const refByBranch = new Map(refRows.map((r) => [Number(r.bid), Number(r.n) || 0]));
    const gByBranch = new Map(gRows.map((r) => [Number(r.bid), Number(r.n) || 0]));
    const celByBranch = new Map(celRows.map((r) => [Number(r.bid), Number(r.n) || 0]));
    const rsoCntByBranch = new Map(rsoCntRows.map((r) => [Number(r.bid), Number(r.n) || 0]));

    const branchIds = new Set([...stTarget.keys(), ...collByBranch.keys(), ...storeActMap.keys(), ...rsoCntByBranch.keys()].map(Number));
    const out = new Map();
    const whatIfScoreInputs = rememberScoringTiers(out, slabs);   // owner 22-Oct-2026: the what-if's tiers and addends, beside the result
    for (const bid of branchIds) {
        if (!bid) continue;
        if (offSet.has(bid)) { out.set(bid, { skipped: true, reason: 'showroom_off' }); continue; }
        const sa = storeActMap.get(bid) || {};
        const tg = stTarget.get(bid) || {};
        const coll = collByBranch.get(bid) || { total: 0, app: 0 };
        const rsoCount = rsoCntByBranch.get(bid) || 0;
        const rows = [];
        let totalScore = 0;
        const whatIfParts = [];   // owner 22-Oct-2026: this score as summed, for the what-if
        for (const p of params) {
            const w = Number(p.weightage) || 0;
            let actual = 0, base = null, ach = null;
            let whatIfFigures = null;
            if (Number(p.section) === 2) {
                const target = p.target_method === 'per_rso_multiple' ? rsoCount * (Number(p.target_value) || 0) : (Number(p.target_value) || 0);
                if (p.source_key === 'reference')        actual = refByBranch.get(bid) || 0;
                else if (p.source_key === 'google_review') actual = gByBranch.get(bid) || 0;
                else if (p.source_key === 'celebration')   actual = celByBranch.get(bid) || 0;
                else                                       actual = manual[p.param_key]?.[bid] ?? 0;
                ach = target > 0 ? (actual / target) * 100 : null;
                rows.push({ param_key: p.param_key, label: p.label, section: 2, weightage: w, target, actual: r2(actual), ach_pct: ach == null ? null : round1(ach), score: round1(((ach || 0) / 100) * w), source: p.source });
            } else {
                const tpct = Number(p.target_value) || 0;
                if (p.source_key === 'app_payment')      { base = Number(coll.total) || 0;       actual = Number(coll.app) || 0; }
                else if (p.source_key === 'store_sale')  { base = Number(tg.sale) || 0;          actual = Number(sa.sale) || 0; }
                else if (p.source_key === 'kitty_value') { base = Number(tg.kitty) || 0;         actual = Number(kittyBranch.get(bid)) || 0; }
                else if (p.source_key === 'data_fill')   { base = 100;                           actual = fillByBranch.get(bid) || 0; }
                else                                     { base = 100;                           actual = manual[p.param_key]?.[bid] ?? 0; }
                const tv = base * tpct / 100;
                ach = tv > 0 ? (actual / tv) * 100 : null;
                rows.push({ param_key: p.param_key, label: p.label, section: 1, weightage: w, target_pct: tpct, base: r2(base), actual: r2(actual), ach_pct: ach == null ? null : round1(ach), score: round1(((ach || 0) / 100) * w), source: p.source });
                whatIfFigures = { w, tpct, actual, base };
            }
            /* An admin's manual number for this showroom (or every showroom) replaces the calculated one. */
            const typed = manualScoreOf(overrides, p.param_key, `B:${bid}`);
            if (typed === undefined) totalScore += ((ach || 0) / 100) * w;
            else { rows[rows.length - 1] = withManualScore(rows[rows.length - 1], typed); totalScore += typed; }
            whatIfParts.push(scoringWhatIfPart(p, whatIfFigures, typed, ((ach || 0) / 100) * w));
        }
        const total_score_pct = round1(totalScore);
        out.set(bid, { skipped: false, params: rows, total_score_pct, payout_pct: payoutFor(total_score_pct) });
        whatIfScoreInputs.set(bid, whatIfParts);
    }
    return out;
};

/* CSV template for special-tag upload (Main Category, Tag ID, Rate, Type). */
export const specialTagsTemplateCsv = () =>
    'Main Category,Tag ID,Rate,Type\n'
    + 'gold-plain,EXAMPLE-TAG-1,1,%\n'
    + 'diamond-jewellery,EXAMPLE-TAG-2,5000,₹\n'
    + 'pjws,EXAMPLE-TAG-3,2,%\n'
    + 'others,EXAMPLE-TAG-4,1.5,%\n';

const SPECIAL_TAG_ID_HEADERS = ['tag id', 'tag_id', 'tagid', 'tag'];

/** The special-tag table of a sheet as header-keyed records. The table starts
 *  at the first row that names a tag-id column: a plain template starts at
 *  row 1, and the page's "Download current" file (SEC-19) opens with a
 *  '# key,value' report block and a blank line first. A value the file wrote
 *  as a text literal (="00099") is read back as the text 00099 by SheetJS. */
const specialTagRecords = (sheet) => {
    const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false });
    const headerAt = grid.findIndex((cells) => !String(cells[0] ?? '').trim().startsWith('#')
        && cells.some((cell) => SPECIAL_TAG_ID_HEADERS.includes(String(cell).trim().toLowerCase())));
    if (headerAt < 0) return [];
    const header = grid[headerAt].map((cell) => String(cell));
    return grid.slice(headerAt + 1).map((cells) => {
        const record = {};
        header.forEach((name, index) => { if (!(name in record)) record[name] = cells[index] ?? ''; });   // a repeated heading keeps its first column
        return record;
    });
};

/* Parse an uploaded CSV/XLSX of special tags → [{main_category,tag_id,rate,rate_type}]. */
export const parseSpecialTags = (buffer) => {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const sheetName = wb.SheetNames.find((name) => name !== REPORT_INFO_SHEET) ?? wb.SheetNames[0];
    const data = specialTagRecords(wb.Sheets[sheetName]);
    const pick = (row, names) => {
        for (const k of Object.keys(row)) if (names.includes(k.trim().toLowerCase())) return row[k];
        return '';
    };
    const out = [];
    for (const row of data) {
        const tag_id = String(pick(row, ['tag id', 'tag_id', 'tagid', 'tag'])).trim();
        if (!tag_id) continue;
        const rateRaw = pick(row, ['rate', 'value', 'incentive', 'amount', 'percent', '%']);
        const rate = Number(String(rateRaw).replace(/[,₹%\s]/g, ''));
        if (!Number.isFinite(rate)) continue;
        const typeRaw = String(pick(row, ['type', 'rate_type'])).trim().toLowerCase();
        let rate_type;
        if (typeRaw) rate_type = (typeRaw.includes('flat') || typeRaw.includes('₹') || typeRaw.includes('rs') || typeRaw === 'value' || typeRaw === 'amount') ? 'flat' : 'pct';
        else rate_type = String(rateRaw).includes('₹') ? 'flat' : 'pct';
        const main_category = String(pick(row, ['main category', 'main_category', 'category', 'maincat'])).trim() || null;
        out.push({ main_category, tag_id, rate, rate_type });
    }
    return out;
};

/* ═══════════════════════════════════════════════════════════════════════
   ACHIEVEMENT + DASHBOARD
   ═══════════════════════════════════════════════════════════════════════ */

/* Category slugs for the achievement filters, read from heads config.
   diamond → _main_category='diamond-jewellery'; antique(=PJWS) → 'pjws'. */
let _headFiltersCache = null;
let _headFiltersAt = 0;
const HEAD_FILTERS_TTL_MS = 5 * 60 * 1000;   // heads config is near-static
const headFilters = async () => {
    if (_headFiltersCache && Date.now() - _headFiltersAt < HEAD_FILTERS_TTL_MS) return _headFiltersCache;
    const { rows } = await pool.query(`SELECT slug, category_filter FROM targets.heads`);
    const out = { diamondSlug: 'diamond-jewellery', antiqueSlug: 'pjws' };
    for (const h of rows) {
        const f = h.category_filter || {};
        if (h.slug === 'diamond' && f._main_category) out.diamondSlug = f._main_category;
        if (h.slug === 'antique' && f._main_category) out.antiqueSlug = f._main_category;
    }
    _headFiltersCache = out; _headFiltersAt = Date.now();
    return out;
};

/** branch-scope clause for a `sales.transactions` query (bare, no alias). */
const salesBranchScope = (user, params) => {
    const allow = allowedBranchIds(user);
    if (allow === null) return '';
    if (!allow.length) return 'AND 1=0';
    params.push(allow);
    return `AND _branch_id = ANY($${params.length}::int[])`;
};

/** Per-branch actuals for the month (sale / diamond / antique) for INCENTIVE
 *  and PAYOUT math: the whole calendar month, a NULL amount counts as 0, and
 *  no roster or opening-date filter. Payouts depend on this exact definition,
 *  so the achievement dashboard does not use it — getDashboard reads the
 *  shared null-strict branchHeadActuals instead. */
const storeAchievement = async ({ month, user }) => {
    const pm = normMonth(month);
    const { diamondSlug, antiqueSlug } = await headFilters();
    const params = [pm, diamondSlug, antiqueSlug];
    const scope = salesBranchScope(user, params);
    const sum = (filter = '') => `COALESCE(SUM(finalsalepricewithtax) ${filter}, 0)`;
    /* From Nov 2026 the showroom sale is Gold Plain + Diamond + Antique and
       only the Others categories the month's scheme includes. */
    const saleScope = showroomSaleScope(pm, saleScopeApplies(pm) ? await getScheme(pm) : null);
    let saleSql = sum();
    if (saleScope) {
        params.push(saleScope.others);
        saleSql = sum(`FILTER (WHERE ${saleScopeFilterSql(params.length)})`);
    }
    const { rows } = await pool.query(
        `SELECT _branch_id AS branch_id,
                (${saleSql})::float AS sale,
                (${sum('FILTER (WHERE _main_category = $2)')})::float AS diamond,
                (${sum('FILTER (WHERE _main_category = $3)')})::float AS antique
           FROM sales.transactions st
          WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month')
            ${scope}
          GROUP BY _branch_id`,
        params,
    );
    const map = new Map();
    for (const r of rows) map.set(Number(r.branch_id), r);
    return map; // branch_id → {sale, diamond, antique}
};

/** Per-RSO actuals for the month, keyed by emp-code rso_key ('E:<code>'),
 *  summed across ALL branches (owner rule: track by emp code, RSO may move
 *  showroom mid-month). NOT branch-scoped — row visibility is enforced later
 *  via the RSO's assigned branch. rsonames without an emp code are ignored
 *  here (surfaced separately via listRsosMissingEmpCode). */
const rsoAchievement = async ({ month, dashboard = false }) => {
    const pm = normMonth(month);
    const { diamondSlug, antiqueSlug } = await headFilters();
    /* Dashboard RSO heads are null-strict: one unknown amount in a head makes that
       head unknown (null), and a head with no line is a real 0. Incentive and
       payout inputs keep COALESCE(SUM) so payouts do not change. */
    const sum = (condition = '') => dashboard
        ? (condition
            ? `CASE WHEN COUNT(*) FILTER (WHERE (${condition}) AND finalsalepricewithtax IS NULL) > 0 THEN NULL ELSE COALESCE(SUM(finalsalepricewithtax) FILTER (WHERE ${condition}), 0) END`
            : 'CASE WHEN COUNT(*) FILTER (WHERE finalsalepricewithtax IS NULL) > 0 THEN NULL ELSE SUM(finalsalepricewithtax) END')
        : `COALESCE(SUM(finalsalepricewithtax) ${condition ? `FILTER (WHERE ${condition})` : ''}, 0)`;
    const { rows } = await pool.query(
        `SELECT rsoname,
                (${sum()})::float AS sale,
                (${sum('_main_category = $2')})::float AS diamond,
                (${sum('_main_category = $3')})::float AS antique
           FROM sales.transactions
          WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month')
            AND rsoname IS NOT NULL AND TRIM(rsoname) <> ''
          GROUP BY rsoname`,
        [pm, diamondSlug, antiqueSlug],
    );
    const map = new Map();
    for (const r of rows) {
        const key = rsoKeyOf(r.rsoname);
        if (!key) continue;                       // no emp code → skip (see alert)
        const cur = map.get(key) || { sale: 0, diamond: 0, antique: 0 };
        for (const slug of ['sale', 'diamond', 'antique']) {
            cur[slug] = dashboard && (cur[slug] == null || r[slug] == null)
                ? null : cur[slug] + Number(r[slug] || 0);
        }
        map.set(key, cur);
    }
    return map;
};

/** Collection actuals for the month by emp-code rso_key, summed across all
 *  branches (RSO may move). Source = collections.daily_performance (COLLECTION).
 *  Guarded: returns empty if the collections schema isn't migrated yet. */
const collectionAchievement = async ({ month, dashboard = false }) => {
    const pm = normMonth(month);
    const map = new Map();
    try {
        const { rows } = await pool.query(
            `SELECT rso_key, (${dashboard ? 'CASE WHEN COUNT(*) FILTER (WHERE collection_value IS NULL) > 0 THEN NULL ELSE SUM(collection_value) END' : 'COALESCE(SUM(collection_value), 0)'})::float AS v
               FROM collections.daily_performance
              WHERE collection_date >= $1 AND collection_date < ($1::date + INTERVAL '1 month')
                AND rso_key IS NOT NULL
              GROUP BY rso_key`,
            [pm],
        );
        for (const r of rows) map.set(r.rso_key, dashboard && r.v == null ? null : Number(r.v || 0));
    } catch (e) {
        /* OWNER_DECISIONS batch 19: only a missing table (42P01) is an empty
           answer; any other failure reaches the caller, never a silent 0. */
        if (dashboard || e.code !== '42P01') throw e;
    }
    return map;
};

/** Kitty actuals for the month = GROSS NEW value total (owner rule 2026-06-09).
 *  Source = kitty.monthly_performance (SP_RSO-Wise-New-AND-PreMatured-Reports_HO,
 *  scheme-wise New+Pre, per-scheme pre-matured cutoffs). Achievement uses
 *  new_value_total (gross NEW, cutoff-independent); pre-matured is stored for
 *  the incentive layer but does NOT reduce the achievement number.
 *  Returns byRso (emp-code key, across branches) and byBranch (showroom kitty).
 *  Falls back to the legacy collections.new_enrollment ONLY if the kitty
 *  schema isn't migrated yet (42P01), so nothing regresses pre-migration. */
const kittyAchievement = async ({ month, dashboard = false }) => {
    const pm = normMonth(month);
    const byRso = new Map(), byBranch = new Map();
    const accumulate = (rows) => {
        for (const r of rows) {
            const v = dashboard && r.v == null ? null : Number(r.v || 0);
            const add = (map, key) => map.set(key, dashboard && (v == null || (map.has(key) && map.get(key) == null))
                ? null : (map.get(key) || 0) + v);
            if (r.rso_key) add(byRso, r.rso_key);
            if (r._branch_id != null) add(byBranch, Number(r._branch_id));
        }
    };
    try {
        const { rows } = await pool.query(
            `SELECT rso_key, _branch_id, (${dashboard ? 'CASE WHEN COUNT(*) FILTER (WHERE new_value_total IS NULL) > 0 THEN NULL ELSE SUM(new_value_total) END' : 'COALESCE(SUM(new_value_total), 0)'})::float AS v
               FROM kitty.monthly_performance
              WHERE period_month = $1
              GROUP BY rso_key, _branch_id`,
            [pm],
        );
        accumulate(rows);
    } catch (e) {
        if (e.code === '42P01') {
            // kitty schema not migrated yet → legacy source so we don't regress.
            try {
                const { rows } = await pool.query(
                    `SELECT rso_key, _branch_id, (${dashboard ? 'CASE WHEN COUNT(*) FILTER (WHERE new_enrollment IS NULL) > 0 THEN NULL ELSE SUM(new_enrollment) END' : 'COALESCE(SUM(new_enrollment), 0)'})::float AS v
                       FROM collections.daily_performance
                      WHERE collection_date >= $1 AND collection_date < ($1::date + INTERVAL '1 month')
                      GROUP BY rso_key, _branch_id`,
                    [pm],
                );
                accumulate(rows);
            } catch (e2) {
                if (dashboard || e2.code !== '42P01') throw e2;   // batch 19: a failed read is not a 0
            }
        } else {
            throw e;                                         // batch 19: a failed read is not a 0
        }
    }
    return { byRso, byBranch };
};

const pct = (actual, target) => (target > 0 ? Math.round((actual / target) * 1000) / 10 : null);

/** Kitty and instalment collection for a target month, per selected showroom and
 *  for the whole selection (DASH-05). Dashboard path only; incentive and payout
 *  math keep their own readers. Every figure is a strict SQL sum: one unknown
 *  amount makes that figure unknown, and a showroom without rows has no figure.
 *  Only showrooms open in the month count, like the store rows. It runs on the
 *  caller's snapshot client, so table presence is read with to_regclass: a
 *  missing-table error would abort the whole snapshot transaction.
 *  Returns { status: {kitty, collection}, stores: Map(branch_id → summary), summary }. */
export const kittyBranchSummary = async ({ month, selection, client = pool, available = true, includeUnattributed = false }) => {
    const pm = normMonth(month);
    const ids = (selection?.selected || []).filter((branch) => storeEligibleForMonth(branch, pm)).map((branch) => Number(branch.id));
    const strict = (column) => `(CASE WHEN COUNT(*) FILTER (WHERE ${column} IS NULL) > 0 THEN NULL ELSE SUM(${column}) END)`;
    let status = available ? { kitty: 'ok', collection: 'ok' } : { kitty: 'month_not_started', collection: 'month_not_started' };
    let kittyRows = [], collectionRows = [];
    if (available && ids.length) {
        const presence = (await client.query(`SELECT to_regclass('kitty.monthly_performance') IS NOT NULL AS kitty,
                to_regclass('collections.daily_performance') IS NOT NULL AS collection`)).rows[0] || {};
        status = { kitty: presence.kitty === true ? 'ok' : 'storage_not_configured',
            collection: presence.collection === true ? 'ok' : 'storage_not_configured' };
        if (status.kitty === 'ok') kittyRows = (await client.query(
            `SELECT _branch_id AS branch_id, GROUPING(_branch_id)::int AS all_branches, COUNT(*)::int AS source_rows,
                    ${strict('new_value_total')}::float AS gross_new_value,
                    ${strict('new_acc_total')}::bigint AS new_accounts,
                    ${strict('pre_value_total')}::float AS pre_matured_value,
                    ${strict('pre_acc_total')}::bigint AS pre_matured_accounts,
                    ${strict('net_value_total')}::float AS net_value,
                    ${strict('net_acc_total')}::bigint AS net_accounts,
                    MAX(synced_at) AS synced_at${includeUnattributed ? `,
                    (SELECT COUNT(*) FROM kitty.monthly_performance unattributed
                      WHERE unattributed.period_month = $1 AND unattributed._branch_id IS NULL)::int AS unattributed_rows` : ''}
               FROM kitty.monthly_performance
              WHERE period_month = $1 AND _branch_id = ANY($2::int[])
              GROUP BY GROUPING SETS ((), (_branch_id))`, [pm, ids])).rows;
        if (status.collection === 'ok') collectionRows = (await client.query(
            `SELECT _branch_id AS branch_id, GROUPING(_branch_id)::int AS all_branches, COUNT(*)::int AS source_rows,
                    ${strict('collection_value')}::float AS collection_value,
                    MAX(synced_at) AS synced_at
               FROM collections.daily_performance
              WHERE collection_date >= $1::date AND collection_date < ($1::date + INTERVAL '1 month')
                AND _branch_id = ANY($2::int[])
              GROUP BY GROUPING SETS ((), (_branch_id))`, [pm, ids])).rows;
    }
    const grand = (rows) => rows.find((row) => Number(row.all_branches) === 1) || null;
    const perBranch = (rows) => new Map(rows.filter((row) => Number(row.all_branches) === 0 && row.branch_id != null)
        .map((row) => [Number(row.branch_id), row]));
    const kittyByBranch = perBranch(kittyRows), collectionByBranch = perBranch(collectionRows);
    const summaryOf = (kitty, collection) => kittySummaryOf({ kitty, collection, kittyStatus: status.kitty, collectionStatus: status.collection });
    const kittyGrand = grand(kittyRows);
    return {
        status,
        stores: new Map(ids.map((id) => [id, summaryOf(kittyByBranch.get(id), collectionByBranch.get(id))])),
        summary: {
            ...summaryOf(kittyGrand, grand(collectionRows)),
            month: pm.slice(0, 7), showrooms: ids.length,
            observedShowrooms: kittyByBranch.size, collectionObservedShowrooms: collectionByBranch.size,
            /* Rows whose store code resolved to no showroom belong to no selection;
               an all-showroom admin view counts them so they are never silent. */
            unattributedRows: includeUnattributed && kittyGrand ? Number(kittyGrand.unattributed_rows ?? 0) : null,
            basis: 'rows_attributed_to_selected_open_showrooms',
        },
    };
};

/** Ratio targets in SQL NUMERIC: ROUND(param × showroom sale actual ÷ 100, 0),
 *  from each showroom's exact sale total. Map(ratioTargetKey → ₹). A tier whose
 *  sale actual is unknown is absent, so its target stays unknown. */
const ratioTargetsInSql = async ({ targets, saleTotals, client = pool }) => {
    const pending = targets.filter((saved) => saved.method === 'ratio_of_total_sale'
        && dashboardNumber(saved.param) != null && saleTotals.get(Number(saved.branch_id)) != null);
    if (!pending.length) return new Map();
    const { rows } = await client.query(
        `SELECT ratio.key, ROUND(ratio.param * ratio.sale_total / 100, 0)::float AS target
           FROM unnest($1::text[], $2::numeric[], $3::numeric[]) AS ratio(key, param, sale_total)`,
        [pending.map((saved) => ratioTargetKey(saved.branch_id, saved.head_slug, saved.tier)),
            pending.map((saved) => String(saved.param)),
            pending.map((saved) => String(saleTotals.get(Number(saved.branch_id))))],
    );
    return new Map(rows.map((row) => [row.key, dashboardNumber(row.target)]));
};

/** Today's business date in IST, 'YYYY-MM-DD': the one "today" of this file,
 *  the same rule as kitty.service.js's istYmd. The dashboard's actuals
 *  window reads it, and so does the Kitty carry (owner 16-Oct-2026: a cycle
 *  that has not started is not computed, kittyCarryWindows). */
const istTodayYmd = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);

/** The sales window behind a target month's actuals: the 1st through the month
 *  end, or through today (IST) while the month is running. A month that has
 *  not started has no window and no actuals. The month end is built with
 *  setUTCFullYear because Date.UTC maps years 0-99 to 1900-1999. */
const dashboardActualWindow = (month, today = istTodayYmd()) => {
    const from = normMonth(month);
    const [year, monthNumber] = from.split('-').map(Number);
    const end = new Date(0);
    end.setUTCFullYear(year, monthNumber, 0);
    const monthEnd = end.toISOString().slice(0, 10);
    if (from > today) return { from, to: null, available: false };
    return { from, to: monthEnd < today ? monthEnd : today, available: true };
};

/** Target vs Achievement for a month, role-scoped.
 *  Store sale / diamond / antique actuals come from the shared null-strict
 *  reporting reader (branchHeadActuals) over [month-01, min(month-end, today
 *  IST)], read in one REPEATABLE READ snapshot together with the showroom
 *  selection. A showroom's sale actual therefore equals its Sales-dashboard
 *  showroom row and the pulse total for the same window, and an unknown
 *  amount makes it "No data" instead of a partial sum. branchCodes narrows
 *  stores (and RSO rows) exactly as /sales/* does; an unknown or disallowed
 *  code gives selection.valid=false and no stores. Incentive and payout math
 *  keep reading storeAchievement, so payouts do not change. */
export const getDashboard = async ({ month, user, branchCodes = null }) => {
    const monthStart = normMonth(month);
    const codes = normalizeReportingBranches(branchCodes);
    /* The scheme read goes first and alone: with the database down, the request
       fails with that read's own status before a snapshot connection is taken. */
    const scheme = await getScheme(monthStart);
    const actualWindow = dashboardActualWindow(monthStart);
    const { diamondSlug, antiqueSlug } = await headFilters();
    const saleScope = showroomSaleScope(monthStart, scheme);

    /* The snapshot (selection + store actuals) runs concurrently with the
       target, Kitty, RSO and collection reads: the DB is remote, so sequential
       round-trips dominate load time. `scheme` is passed down so the store/RSO
       loaders don't re-fetch it. */
    const [facts, storeT, kittyAct, rsoSaved, rsoAct, collAct] = await Promise.all([
        withReportingSnapshot(async (client) => {
            const selection = await reportingSelection(user, null, codes, { client });
            const actuals = actualWindow.available && selection.ids.length
                ? await branchHeadActuals({ user, from: actualWindow.from, to: actualWindow.to, selection, client,
                    diamondSlug, antiqueSlug, scope: STORE_ACTUAL_SCOPE, withBuckets: true, saleScope })
                : new Map();
            /* Kitty and instalment collection for the month on the same snapshot. */
            const kitty = await kittyBranchSummary({ month: monthStart, selection, client,
                available: actualWindow.available, includeUnattributed: seesAllBranches(user) && !codes });
            return { selection, actuals, kitty };
        }),
        getStoreTargets({ month: monthStart, user, scheme }),
        kittyAchievement({ month: monthStart, dashboard: true }),
        getRsoSaved({ month: monthStart, user, scheme }),
        rsoAchievement({ month: monthStart, dashboard: true }),
        collectionAchievement({ month: monthStart, dashboard: true }),
    ]);

    const storeActuals = new Map([...facts.actuals].map(([branchId, head]) =>
        [branchId, { sale: head.total, diamond: head.diamond, antique: head.antique,
            categories: head.categories, unclassified: head.unclassified, buckets: head.buckets }]));
    /* Ratio targets resolve in SQL NUMERIC from each showroom's exact sale actual. */
    const ratioTargets = await ratioTargetsInSql({ targets: storeT.rows,
        saleTotals: new Map([...facts.actuals].map(([branchId, head]) =>
            [branchId, head.totalExact ?? (head.total == null ? null : String(head.total))])) });
    /* The Kitty head reads the same strict monthly rows as the Kitty summary, so
       the head actual and grossNewValue are one number. The legacy source applies
       only while the Kitty table is not migrated (or the month has not started). */
    const kittyActuals = facts.kitty.status.kitty === 'ok'
        ? new Map([...facts.kitty.stores].filter(([, summary]) => summary.observed)
            .map(([branchId, summary]) => [branchId, summary.grossNewValue]))
        : kittyAct.byBranch;
    const stores = buildStoreDashboardRows({
        month: monthStart, roster: facts.selection.selected, targets: storeT.rows,
        storeActuals, kittyActuals, kittySummaries: facts.kitty.stores, kittyStatus: facts.kitty.status, ratioTargets,
    });

    /* ── RSOs (identity = emp code; achievement summed across branches) ──
       salaries/targets + rsoAct + collAct were fetched above in parallel. */
    const { salaries, targets } = rsoSaved;
    const tgtByRso = new Map();           // rso_key → { head: {…} }
    for (const t of targets) {
        const m = tgtByRso.get(t.rso_key) || {};
        m[t.head_slug] = t;
        tgtByRso.set(t.rso_key, m);
    }
    let rsoRows = salaries.map((s) => {
        const act = rsoAct.get(s.rso_key) || {};
        const heads = {};
        const headTargets = tgtByRso.get(s.rso_key) || {};
        for (const slug of ['sale', 'diamond', 'antique', 'kitty', 'collection']) {
            const t = headTargets[slug];
            if (!t) continue;
            const pending = false;                                       // kitty + collection both live now
            const actual =
                slug === 'collection' ? dashboardNumber(collAct.get(s.rso_key))
                : slug === 'kitty' ? dashboardNumber(kittyAct.byRso.get(s.rso_key))
                : dashboardNumber(act[slug]);
            const target = dashboardNumber(t.resolved_value);
            heads[slug] = {
                method: t.method, multiple: t.multiple == null ? null : Number(t.multiple),
                target, actual, achievement_pct: actual == null ? null : pct(actual, target),
                pending, actual_unit: 'INR', target_unit: 'INR',
                coverage: slug === 'collection' ? collAct.has(s.rso_key) : slug === 'kitty' ? kittyAct.byRso.has(s.rso_key) : rsoAct.has(s.rso_key),
            };
        }
        return {
            branch_id: s.branch_id, branch_code: s.branch_code, branch_name: s.branch_name,
            user_exists: s.user_exists,
            rso_key: s.rso_key, rso_name: s.rso_name, emp_code: s.emp_code,
            salary: Number(s.salary), heads,
        };
    });

    /* A showroom selection narrows RSO rows to RSOs whose scoping showroom is
       selected (an invalid selection selects none). */
    if (codes) {
        const selectedIds = new Set(facts.selection.ids);
        rsoRows = rsoRows.filter((r) => selectedIds.has(Number(r.branch_id)));
    }

    /* Manager / branch_manager → only salespeople ADDED as users (with a
       showroom assigned). Admin sees everyone (they do the adding). */
    if (!seesAllBranches(user)) {
        rsoRows = rsoRows.filter((r) => r.user_exists);
    }
    /* 'user' role → only their own RSO line (match by emp code). */
    if (user?.role === 'user') {
        const myKey = keyFromEmpCode(user.emp_code);
        rsoRows = myKey ? rsoRows.filter((r) => r.rso_key === myKey) : [];
    }

    /* 'user' role sees their OWN showroom's total (branch-scoped) + only their
     * own RSO line (rsoRows already filtered above). Owner decision OQ-13
     * (fifth batch): an RSO sees their own figures in full plus their
     * showroom's total, labelled; never another showroom or another RSO.
     * stores[].scope and storeScope say the target actuals are the whole
     * showroom, not the viewer's own sales. */
    return {
        scheme,
        stores,
        storeScope: { scope: STORE_ACTUAL_SCOPE, label: STORE_ACTUAL_SCOPE_LABEL,
            viewerSalesScope: user?.role === 'user' ? 'own_sales' : 'showroom_sales' },
        kittySummary: facts.kitty.summary,
        kittySyncedAt: facts.kitty.summary.syncedAt,
        coverage: { basis: 'observed_records', completeness: 'unverified', showrooms: stores.length,
            observedShowrooms: stores.filter((row) => row.coverage).length,
            registeredShowrooms: stores.filter((row) => row.coverage_state === 'registered').length,
            notOpenShowrooms: stores.filter((row) => row.coverage_state === 'not_open').length },
        rsos: rsoRows.sort((a, b) =>
            (a.branch_code || '').localeCompare(b.branch_code || '') || (a.rso_name || '').localeCompare(b.rso_name || '')),
        selection: facts.selection.public,
        actualWindow,
        metadata: {
            storeActualSource: 'sales.v_transactions', readConsistency: 'repeatable_read_request',
            storeActualBasis: 'null_strict_signed_source_line_amount', storeActualScope: STORE_ACTUAL_SCOPE,
            categoryActualWindow: 'actualWindow', overallAchievementTier: 'base_tier', baseTier: 'first_saved_tier',
            categoryBuckets: 'category_buckets_five_disjoint_unclassified_separate',
            rsoVisibility: 'own_rso_line_and_own_showroom_total_labelled',
            ratioTargetBasis: 'ROUND(param * showroom sale actual / 100, 0) in SQL NUMERIC',
            kittyHeadline: 'grossNewValue', kittyIncludedInTotalSales: false,
            rsoActualBasis: 'null_strict',
            storeSaleScope: { from: SALE_SCOPE_FROM_MONTH.slice(0, 7), applied: Boolean(saleScope),
                heads: saleScope ? ['gold_plain', 'diamond', 'pjws'] : 'all_lines',
                includedOthers: saleScope ? saleScope.others : null },
        },
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   COPY LAST MONTH  (targets + salaries + multiples → stored values retained)
   ═══════════════════════════════════════════════════════════════════════ */
/** A month's copied content as audited: the scheme header (copied_from) and
 *  every showroom target, RSO salary and RSO target row in the copy's scope. */
const readCopyState = async (client, schemeId, scopeVals) => {
    const scheme = await readSchemeState(client, schemeId);
    const values = scopeVals ? [schemeId, scopeVals] : [schemeId];
    const branchClause = scopeVals ? 'AND branch_id = ANY($2::int[])' : '';
    const store = await client.query(
        `SELECT branch_id, head_slug, tier, method, param, resolved_value, note FROM targets.store_targets
          WHERE scheme_id = $1 ${branchClause} ORDER BY branch_id, head_slug, tier`, values);
    const salary = await client.query(
        `SELECT rso_key, branch_id, rso_name, emp_code, salary FROM targets.rso_salary
          WHERE scheme_id = $1 ${branchClause} ORDER BY rso_key`, values);
    const targets = await client.query(
        `SELECT rt.rso_key, rt.head_slug, rt.method, rt.multiple, rt.param, rt.resolved_value, rt.note
           FROM targets.rso_targets rt
          WHERE rt.scheme_id = $1
            ${scopeVals ? `AND EXISTS (SELECT 1 FROM targets.rso_salary rs
                WHERE rs.scheme_id = rt.scheme_id AND rs.rso_key = rt.rso_key AND rs.branch_id = ANY($2::int[]))` : ''}
          ORDER BY rt.rso_key, rt.head_slug`, values);
    return {
        period_month: scheme?.period_month ?? null, part: 'copy',
        scope_branch_ids: scopeVals, scheme,
        store_targets: store.rows, rso_salary: salary.rows, rso_targets: targets.rows,
    };
};

/** Copy a month's targets into another month (admin). Needs a reason; the
 *  destination's content before and after the copy is audited ('copy', U167). */
export const copyScheme = async ({ fromMonth, toMonth, user, reason = null, sourceRef = null }) => {
    const sourceMonth = normMonth(fromMonth), destinationMonth = normMonth(toMonth);
    if (sourceMonth === destinationMonth)
        throw Object.assign(new Error('Source and destination months must be different.'), { status: 400 });
    const why = requireChangeReason(reason, 'copy targets into another month');
    const allow = allowedBranchIds(user);
    const scopeVals = allow === null ? null : (allow.length ? allow : [-1]);
    const roleOf = await currentRoles();
    const notRso = [...roleOf.keys()].filter((key) => notAnRso(roleOf, key));
    await ensureRsoStatus();

    let broken;
    let removalLockHeld = false;
    const client = await pool.connect();
    try {
        /* A repeatable-read transaction's first SELECT fixes its snapshot
           even when that SELECT waits for an advisory lock. Acquire the
           session lock before BEGIN, so a just-committed removal is visible. */
        await client.query('SELECT pg_advisory_lock(hashtext($1), $2)', ['targets.rso_removal', 0]);
        removalLockHeld = true;
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        const removals = await getRsoRemovalMap(client);
        for (const [key, state] of removals) if (rsoRemovedInMonth(state, destinationMonth)) notRso.push(key);
        const src = await getScheme(sourceMonth, client);
        if (!src) throw Object.assign(new Error('Source month has no scheme to copy.'), { status: 404 });
        const dest = await ensureScheme(destinationMonth, user, client);
        assertEditable(dest, user);
        /* The destination month is held until the copy commits; its content
           before the copy is the audited before-state. */
        await client.query(`SELECT id FROM targets.schemes WHERE id = $1${FOR_UPDATE}`, [dest.id]);
        const before = await readCopyState(client, dest.id, scopeVals);
        const copied = await client.query(`UPDATE targets.schemes SET copied_from = $2, updated_at = NOW() WHERE id = $1 RETURNING *`,
            [dest.id, src.id]);

        const branchClause = scopeVals ? `AND branch_id = ANY($3::int[])` : '';
        const p = scopeVals ? [dest.id, src.id, scopeVals] : [dest.id, src.id];
        /* Paid by role (owner 1-Oct-2026): someone who is not an RSO now (an
           RSO made Other Staff or Floor Manager) does not get last month's
           RSO salary and targets copied in. */
        const pr = [...p, notRso];
        const notRsoKeys = `$${pr.length}::text[]`;

        await client.query(
            `INSERT INTO targets.store_targets (scheme_id, branch_id, head_slug, tier, method, param, resolved_value, note)
             SELECT $1, branch_id, head_slug, tier, method, param, resolved_value, note
               FROM targets.store_targets WHERE scheme_id = $2 ${branchClause}
             ON CONFLICT (scheme_id, branch_id, head_slug, tier) DO NOTHING`, p);
        await client.query(
            `INSERT INTO targets.rso_salary (scheme_id, branch_id, rso_key, rso_name, emp_code, salary)
             SELECT $1, branch_id, rso_key, rso_name, emp_code, salary
               FROM targets.rso_salary WHERE scheme_id = $2 ${branchClause} AND rso_key <> ALL(${notRsoKeys})
             ON CONFLICT (scheme_id, rso_key) DO NOTHING`, pr);
        await client.query(
            `INSERT INTO targets.rso_targets (scheme_id, rso_key, head_slug, method, multiple, param, resolved_value, note)
             SELECT $1, rt.rso_key, rt.head_slug, rt.method, rt.multiple, rt.param, rt.resolved_value, rt.note
               FROM targets.rso_targets rt WHERE rt.scheme_id = $2 AND rt.rso_key <> ALL(${notRsoKeys})
               ${scopeVals ? `AND EXISTS (SELECT 1 FROM targets.rso_salary rs
                   WHERE rs.scheme_id = rt.scheme_id AND rs.rso_key = rt.rso_key AND rs.branch_id = ANY($3::int[]))` : ''}
             ON CONFLICT (scheme_id, rso_key, head_slug) DO NOTHING`, pr);

        await writeTargetsChange(client, {
            entityType: 'target_scheme', schemeId: dest.id, action: 'copy', user, before,
            after: await readCopyState(client, dest.id, scopeVals),
            reason: why, sourceRef,
        });
        await client.query('COMMIT');
        return copied.rows[0];
    } catch (e) {
        broken = await rollback(client);   // a connection that could not roll back is discarded (W1-08)
        throw e;
    } finally {
        if (removalLockHeld && !broken) {
            try { await client.query('SELECT pg_advisory_unlock(hashtext($1), $2)', ['targets.rso_removal', 0]); }
            catch (e) { broken = e; } // discard a connection that may still hold its session lock
        }
        client.release(broken);
    }
};

/** Admin: wipe a month's targets to start fresh. scope = 'rso' | 'store'.
 *  Needs a reason. The deleted rows are kept as the audited before-state
 *  (action 'delete'), in the same transaction as the delete. */
export const clearTargets = async ({ month, scope, user, reason = null, sourceRef = null }) => {
    if (!ADMIN_ROLES.includes(user?.role))
        throw Object.assign(new Error('Only an admin can clear targets.'), { status: 403 });
    if (scope !== 'rso' && scope !== 'store')
        throw Object.assign(new Error('Invalid scope (rso | store).'), { status: 400 });
    const periodMonth = normMonth(month).slice(0, 7);
    const why = requireChangeReason(reason, scope === 'rso' ? "clear this month's RSO targets" : "clear this month's showroom targets");
    const scheme = await getScheme(month);
    if (!scheme) return { cleared: 0 };
    let broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockConfig(client, scope === 'rso' ? 'targets.rso_targets' : 'targets.store_targets', scheme.id);
        let cleared, before;
        if (scope === 'rso') {
            const targets = await client.query(
                `DELETE FROM targets.rso_targets WHERE scheme_id = $1
                 RETURNING rso_key, head_slug, method, multiple, param, resolved_value, note`, [scheme.id]);
            const salary = await client.query(
                `DELETE FROM targets.rso_salary WHERE scheme_id = $1
                 RETURNING rso_key, branch_id, rso_name, emp_code, salary`, [scheme.id]);
            cleared = salary.rowCount;
            const byKey = (a, b) => String(a.rso_key).localeCompare(String(b.rso_key)) || String(a.head_slug ?? '').localeCompare(String(b.head_slug ?? ''));
            before = { period_month: periodMonth, part: 'rso_targets',
                rso_salary: [...salary.rows].sort(byKey), rso_targets: [...targets.rows].sort(byKey) };
            if (!salary.rowCount && !targets.rowCount) before = null;
        } else {
            const store = await client.query(
                `DELETE FROM targets.store_targets WHERE scheme_id = $1
                 RETURNING branch_id, head_slug, tier, method, param, resolved_value, note`, [scheme.id]);
            cleared = store.rowCount;
            const byRow = (a, b) => (Number(a.branch_id) - Number(b.branch_id))
                || String(a.head_slug).localeCompare(String(b.head_slug)) || (Number(a.tier) - Number(b.tier));
            before = store.rowCount ? { period_month: periodMonth, part: 'store_targets', store_targets: [...store.rows].sort(byRow) } : null;
        }
        // Nothing was deleted: nothing changed, so there is no event.
        if (before) {
            await writeTargetsChange(client, {
                entityType: 'target_scheme', schemeId: scheme.id, action: 'delete', user, before, after: null,
                reason: why, sourceRef,
            });
        }
        await client.query('COMMIT');
        return { cleared };
    } catch (e) {
        broken = await rollback(client);
        throw e;
    } finally {
        client.release(broken);
    }
};

export const listHeads = async () => {
    const { rows } = await pool.query(
        `SELECT slug, label, source, category_filter, value_basis, sort_order
           FROM targets.heads WHERE is_active ORDER BY sort_order`);
    return rows;
};

/** Branches the user may set/view targets for. Selling showrooms only —
 *  warehouses (sells = FALSE) are omitted, not listed as "Target not set".
 *  ROSTER: the canonical active roster view, with is_active = TRUE and
 *  sells = TRUE explicit because production's core.v_active_branches
 *  applies no filter of its own. */
export const listBranches = async (user) => {
    const allow = allowedBranchIds(user);
    const params = [];
    let where = 'WHERE is_active = TRUE AND sells = TRUE';
    if (allow !== null) {
        if (!allow.length) return [];
        params.push(allow);
        where += ` AND id = ANY($1::int[])`;
    }
    const { rows } = await pool.query(
        `SELECT id, code, name, sells FROM core.v_active_branches ${where} ORDER BY code`, params);
    return rows;
};

/* ═══════════════════════════════════════════════════════════════════════
   EXCEL — template download + import (both Showroom & RSO).
   Backend uses the `xlsx` dep (no new frontend dep). Imports route through
   the same saveStoreTargets / saveRsoTargets validators (scope, lock, etc.).
   ═══════════════════════════════════════════════════════════════════════ */

const HEAD_LABEL_TO_SLUG = {
    'sale': 'sale', 'diamond': 'diamond',
    'antique': 'antique', 'antique/pjws': 'antique', 'pjws': 'antique', 'kitty': 'kitty',
};
const slugFromLabel  = (s) => HEAD_LABEL_TO_SLUG[String(s || '').trim().toLowerCase()] || null;
const methodFromUnit = (u) => (String(u || '').includes('%') ? 'ratio_of_total_sale' : 'absolute');
/* The target templates are exports too (SEC-19): each workbook opens with the
   shared 'Report info' sheet (what it is, scope, IST generation time), and the
   data sheet the import reads comes after it. */
const STORE_TEMPLATE_SHEET = 'Showroom Targets';
const RSO_TEMPLATE_SHEET = 'RSO Targets';
const xlsxBuffer = (aoa, sheetName, info = null) => {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
    if (info) appendReportInfoSheet(wb, info);
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
};
/** The sheet an import reads: the template's named data sheet, else the first
 *  sheet that is not 'Report info' (a file saved from an older template, or a
 *  CSV, has only the one sheet). */
const templateSheet = (wb, name) => wb.Sheets[name]
    || wb.Sheets[wb.SheetNames.find((sheet) => sheet !== REPORT_INFO_SHEET) ?? wb.SheetNames[0]];
const targetScopeLabel = (user) => (seesAllBranches(user) ? 'All active showrooms' : 'Your assigned active showrooms');

export const buildStoreTemplate = async (user) => {
    const branches = await listBranches(user);
    const heads = [['Sale', '₹'], ['Diamond', '%'], ['Antique/PJWS', '%'], ['Kitty', '₹']];
    const aoa = [['Showroom Code', 'Showroom', 'Head', 'Unit (₹ or %)', 'Value']];
    for (const b of branches) for (const [label, unit] of heads) aoa.push([b.code, b.name || b.code, label, unit, '']);
    return xlsxBuffer(aoa, STORE_TEMPLATE_SHEET, {
        title: 'Showroom targets import template',
        scopeLabel: targetScopeLabel(user),
        dateBasis: 'Not month-specific: the month is the one chosen on Set Showroom Targets when the file is imported',
        asOf: 'Showroom list read when this file was generated',
        coverage: `${branches.length} active showroom${branches.length === 1 ? '' : 's'} × 4 heads (${aoa.length - 1} rows)`,
        details: [
            ['Data sheet', STORE_TEMPLATE_SHEET],
            ['How to use', `Fill the Value column on the '${STORE_TEMPLATE_SHEET}' sheet and import the file. A blank Value is skipped; this sheet is ignored on import.`],
        ],
    });
};

export const importStoreTemplate = async ({ month, buffer, user, reason = null, sourceRef = null }) => {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const data = XLSX.utils.sheet_to_json(templateSheet(wb, STORE_TEMPLATE_SHEET), { defval: '' });
    const branches = await listBranches(user);
    const byCode = new Map(branches.map((b) => [String(b.code).toUpperCase(), b.id]));
    const rows = [], skipped = [];
    data.forEach((r, index) => {
        const sheetRow = sheetRowOf(r, index);
        const branchId = byCode.get(String(r['Showroom Code'] || r['Showroom'] || '').trim().toUpperCase());
        const slug = slugFromLabel(r['Head']);
        const val = r['Value'];
        if (!branchId || !slug || val === '' || val == null) {
            skipped.push({ row: sheetRow, reason: !branchId ? 'unknown_showroom' : !slug ? 'unknown_head' : 'blank_value' });
            return;
        }
        // The raw cell goes to saveStoreTargets, so text that is not a number is a 400 naming this sheet row.
        rows.push({ source_row: sheetRow, branch_id: branchId, head_slug: slug,
            method: methodFromUnit(r['Unit (₹ or %)'] ?? r['Unit']), param: val });
    });
    if (!rows.length) throw Object.assign(new Error('No valid rows found in the file.'), { status: 400, details: { skipped } });
    const saved = await saveStoreTargets({ month, rows, user, reason, sourceRef });
    return { imported: rows.length - saved.skipped.length, skipped: [...skipped, ...saved.skipped] };
};

export const buildRsoTemplate = async ({ month, user }) => {
    const grid = await getRsoGrid({ month, user, unpaged: true });
    /* Kitty Periods = month-level setting (÷K), pre-filled on every row for
       visibility — the import reads the FIRST filled value. Same source the
       engine uses (saved → last month → default). */
    const cfg = await getIncentiveConfig({ month });
    const kPeriods = Math.max(1, Math.trunc(Number(cfg.settings?.kitty_periods_count) || 1));
    const aoa = [['Emp Code', 'RSO Name', 'Branch Code', 'Salary', 'Sale x', 'Diamond x', 'Antique/PJWS x', 'Kitty x', 'Collection (Rs)', 'Kitty Periods (1=month)']];
    for (const r of grid.rows) aoa.push([
        r.emp_code || '', r.rso_name || '', r.branch_code || '', r.salary || '',
        r.heads.sale?.multiple ?? '', r.heads.diamond?.multiple ?? '',
        r.heads.antique?.multiple ?? '', r.heads.kitty?.multiple ?? '', r.heads.collection?.param ?? '',
        kPeriods,
    ]);
    return xlsxBuffer(aoa, RSO_TEMPLATE_SHEET, {
        title: 'RSO targets import template',
        scopeLabel: targetScopeLabel(user),
        dateBasis: `Target month ${normMonth(month).slice(0, 7)}`,
        filters: [['Month', normMonth(month).slice(0, 7)]],
        asOf: 'Saved RSO salaries and targets read when this file was generated',
        coverage: `${grid.rows.length} RSO${grid.rows.length === 1 ? '' : 's'} on the RSO target list`,
        details: [
            ['Data sheet', RSO_TEMPLATE_SHEET],
            ['Kitty periods', `${kPeriods} (the import reads the first filled Kitty Periods cell)`],
            ['How to use', `Edit the '${RSO_TEMPLATE_SHEET}' sheet and import the file on Set RSO Targets. A blank salary counts as ₹0; a blank target cell leaves that RSO's saved target as it is (clear a target on Set RSO Targets); this sheet is ignored on import.`],
        ],
    });
};

export const importRsoTemplate = async ({ month, buffer, user, reason = null, sourceRef = null }) => {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const data = XLSX.utils.sheet_to_json(templateSheet(wb, RSO_TEMPLATE_SHEET), { defval: '' });
    const branches = await listBranches(user);
    const byCode = new Map(branches.map((b) => [String(b.code).toUpperCase(), b.id]));
    const m = (v) => (v === '' || v == null ? null : Number(v));
    /* Target cells go to saveRsoTargets as typed, so a cell that is not a
       number is a 400 naming the sheet row (it used to become NaN or ₹0). */
    const cellValue = (v) => (v === '' || v == null ? null : v);
    const rows = [], skipped = [];
    let kPeriods = null;   // month-level: first filled "Kitty Periods" cell wins
    data.forEach((r, index) => {
        const sheetRow = sheetRowOf(r, index);
        const kp = m(r['Kitty Periods (1=month)'] ?? r['Kitty Periods']);
        if (kPeriods == null && kp != null && Number.isFinite(kp) && kp >= 1) kPeriods = Math.min(10, Math.trunc(kp));
        const emp = r['Emp Code'];
        if (emp === '' || emp == null) { skipped.push({ row: sheetRow, reason: 'missing_emp_code' }); return; }
        const heads = [];
        if (cellValue(r['Sale x']) != null)         heads.push({ head_slug: 'sale',       method: 'salary_multiple', multiple: cellValue(r['Sale x']) });
        if (cellValue(r['Diamond x']) != null)      heads.push({ head_slug: 'diamond',    method: 'salary_multiple', multiple: cellValue(r['Diamond x']) });
        if (cellValue(r['Antique/PJWS x']) != null) heads.push({ head_slug: 'antique',    method: 'salary_multiple', multiple: cellValue(r['Antique/PJWS x']) });
        if (cellValue(r['Kitty x']) != null)        heads.push({ head_slug: 'kitty',      method: 'salary_multiple', multiple: cellValue(r['Kitty x']) });
        if (cellValue(r['Collection (Rs)']) != null) heads.push({ head_slug: 'collection', method: 'absolute',        param: cellValue(r['Collection (Rs)']) });
        rows.push({ source_row: sheetRow, emp_code: emp, rso_name: r['RSO Name'],
            branch_id: byCode.get(String(r['Branch Code'] || '').trim().toUpperCase()) ?? null,
            salary: cellValue(r['Salary']), heads });                    // blank salary → ₹0 in saveRsoTargets (OQ-16)
    });
    if (!rows.length) throw Object.assign(new Error('No valid rows found in the file.'), { status: 400, details: { skipped } });
    const why = optionalChangeReason(reason);
    const saved = await saveRsoTargets({ month, rows, user, reason: why, sourceRef });
    skipped.push(...saved.skipped);
    /* Month-level kitty periods rides the same upload (owner 2026-07-05:
       "CSV me bhi setup") — only the ONE settings column is touched. It is an
       incentive config change, so it is audited like a config save. */
    if (kPeriods != null) {
        await ensureIncentive();
        const scheme = await ensureScheme(month, user);
        const periodMonth = normMonth(month).slice(0, 7);
        let broken;
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await lockConfig(client, 'targets.incentive:rso', scheme.id);
            const before = await readRsoIncentiveState(client, scheme.id, periodMonth, { lock: true });
            await client.query(
                `INSERT INTO targets.incentive_settings (scheme_id, kitty_periods_count, updated_by)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (scheme_id) DO UPDATE
                    SET kitty_periods_count = EXCLUDED.kitty_periods_count,
                        updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
                [scheme.id, kPeriods, user?.email || user?.id || null]);
            await writeTargetsChange(client, {
                entityType: 'incentive_config', schemeId: scheme.id, user, before,
                after: await readRsoIncentiveState(client, scheme.id, periodMonth),
                reason: why, sourceRef,
            });
            await client.query('COMMIT');
        } catch (e) {
            broken = await rollback(client);
            throw e;
        } finally {
            client.release(broken);
        }
    }
    return { imported: saved.saved, skipped, kitty_periods: kPeriods };
};

/** 1-based spreadsheet row of a sheet_to_json record (SheetJS keeps the
 *  0-based source row on __rowNum__; blank rows are not returned). */
const sheetRowOf = (record, index) => (Number.isInteger(record?.__rowNum__) ? record.__rowNum__ + 1 : index + 2);

/* ═══════════════════════════════════════════════════════════════════════
   INCENTIVE PAYOUT — compute each RSO's ₹ incentive from config + actuals.
   Per RSO per head: achievement → slab; store gates drop slabs; special tags
   REPLACE the slab on their value; tag number ≤ threshold bonus adds %; kitty negative
   net is deducted. See /docs/target-vs-achievement.md §5.
   Per month, as saved (owner 9-Oct-2026): a Diamond / Antique slab may be
   picked by the showroom's share of its total sale instead of the RSO's own
   achievement (showroomShare), and a "Kitty on bill" head may pay a flat
   amount per qualifying sale bill, shared equally between the RSOs who sold
   on it (kittyBills, kittyBillShares, kittyBillHead). A month that saved
   neither is computed exactly as before. Which bills qualify is the month's
   rule: by upsell (owner 10-Oct-2026; as an upsell % since that afternoon,
   as a multiple in a month still on one; kittyUpsellBills), or, in a month
   whose rule was saved before that, by the discount share (kittyBills).
   ═══════════════════════════════════════════════════════════════════════ */
const HEAD_CAT = { diamond: 'diamond-jewellery', antique: 'pjws', 'gold-plain': 'gold-plain', others: 'others' };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

/** Kitty NET value (new − pre-matured) per emp-code rso_key — incentive base. */
const kittyNetByRso = async ({ month }) => {
    const pm = normMonth(month);
    const map = new Map();
    try {
        const { rows } = await pool.query(
            `SELECT rso_key, COALESCE(SUM(net_value_total), 0)::float AS v
               FROM kitty.monthly_performance WHERE period_month = $1 AND rso_key IS NOT NULL GROUP BY rso_key`, [pm]);
        for (const r of rows) map.set(r.rso_key, Number(r.v || 0));
    } catch (e) { if (e.code !== '42P01') throw e; }   // 42P01 = table absent by design; anything else is NOT a 0 (batch 19)
    return map;
};

/** Kitty NET value (new − pre-matured) per SHOWROOM (_branch_id) — store-manager
 *  incentive base (owner 2026-06-28: SM kitty paid on net, showroom-wise, like RSO). */
const kittyNetByBranch = async ({ month }) => {
    const pm = normMonth(month);
    const map = new Map();
    try {
        const { rows } = await pool.query(
            `SELECT _branch_id, COALESCE(SUM(net_value_total), 0)::float AS v
               FROM kitty.monthly_performance WHERE period_month = $1 AND _branch_id IS NOT NULL GROUP BY _branch_id`, [pm]);
        for (const r of rows) map.set(Number(r._branch_id), Number(r.v || 0));
    } catch (e) { if (e.code !== '42P01') throw e; }   // 42P01 = table absent by design; anything else is NOT a 0 (batch 19)
    return map;
};

/* ─── RSO kitty PERIODS (kitty.period_performance; K ≥ 2 months only) ───
   kitty_periods_count K splits the month into K day-windows; the sync
   pipeline (kitty.service.js) fills the table. The payout checks whether
   the table exists before reading period figures on its reporting snapshot. */

/** Pure twin of computePeriodWindows in kitty.service.js — keep identical.
 *  pm = 'YYYY-MM-01'. floor(days/K) per window, remainder days +1 on the
 *  LAST windows (July K=3 → 1-10, 11-20, 21-31). */
const kittyPeriodWindows = (pm, K) => {
    const ym = pm.slice(0, 7);
    const [y, m] = ym.split('-').map(Number);
    const totalDays = new Date(y, m, 0).getDate();
    const k = Math.max(1, Math.min(Math.trunc(Number(K) || 1), totalDays));
    const base = Math.floor(totalDays / k);
    const rem = totalDays - base * k;
    const windows = [];
    let day = 1;
    for (let i = 1; i <= k; i++) {
        const len = base + (i > k - rem ? 1 : 0);
        const from = day, to = Math.min(totalDays, day + len - 1);
        windows.push({ no: i, from, to, days: to - from + 1,
            start: `${ym}-${String(from).padStart(2, '0')}`, end: `${ym}-${String(to).padStart(2, '0')}` });
        day = to + 1;
    }
    return windows;
};

/** Window shape and the showrooms whose report has arrived. All rows must
 *  agree on the dates, including during a change to the month's split. */
const kittyStoredWindows = async (client, month) => {
    const { rows } = await client.query(
        `SELECT period_no, CASE WHEN MIN(period_start)=MAX(period_start) THEN MIN(period_start)::text END AS s,
                CASE WHEN MIN(period_end)=MAX(period_end) THEN MIN(period_end)::text END AS e, COUNT(*)::int AS n,
                ARRAY_AGG(DISTINCT _branch_id) FILTER (WHERE _branch_id IS NOT NULL) AS branch_ids
           FROM kitty.period_performance WHERE period_month = $1 AND period_no > 0 GROUP BY period_no`, [normMonth(month)]);
    return new Map(rows.map(r => [Number(r.period_no), {
        start: r.s, end: r.e, rows: Number(r.n), branches: new Set((r.branch_ids || []).map(Number)),
    }]));
};

/** Per-RSO per-period gross/net → Map(rso_key → Map(period_no → {gross, net})). */
const kittyPeriodsByRso = async (client, month) => {
    const { rows } = await client.query(
        `SELECT rso_key, period_no,
                CASE WHEN COUNT(new_value_total) = COUNT(*) THEN SUM(new_value_total)::float END AS gross,
                CASE WHEN COUNT(net_value_total) = COUNT(*) THEN SUM(net_value_total)::float END AS net
           FROM kitty.period_performance
          WHERE period_month = $1 AND period_no > 0 AND rso_key IS NOT NULL
          GROUP BY rso_key, period_no`, [normMonth(month)]);
    const map = new Map();
    for (const r of rows) {
        const periods = map.get(r.rso_key) || new Map();
        periods.set(Number(r.period_no), { gross: dashboardNumber(r.gross), net: dashboardNumber(r.net) });
        map.set(r.rso_key, periods);
    }
    return map;
};

/** Per (rso_key, main_category): total sale, special-tag sale + payout, and the
 *  non-special final-sale value of items whose TAG ID (numeric) <= the tag-bonus
 *  threshold (the tag-bonus pays bonus_pct of THIS value, per owner 2026-06-28). */
const categorySplit = async ({ month, schemeId, tagThresholds }) => {
    const pm = normMonth(month);
    const map = new Map();
    const { rows } = await pool.query(
        `WITH base AS (
            SELECT NULLIF(COALESCE((regexp_match(rsoname,'(\\d+)\\s*$'))[1],(regexp_match(rsoname,'^\\s*(\\d+)'))[1]),'')::int AS emp,
                   _main_category AS cat, finalsalepricewithtax AS amt, tagid
              FROM sales.transactions
             WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month')
               AND rsoname IS NOT NULL AND TRIM(rsoname) <> ''
         )
         SELECT 'E:'||b.emp AS rso_key, b.cat AS main_category,
                COALESCE(SUM(b.amt),0)::float AS total_sale,
                COALESCE(SUM(b.amt) FILTER (WHERE st.tag_id IS NOT NULL),0)::float AS special_sale,
                COALESCE(SUM(b.amt * st.rate/100.0) FILTER (WHERE st.tag_id IS NOT NULL AND st.rate_type='pct'),0)::float AS special_pct_pay,
                COALESCE(SUM(st.rate) FILTER (WHERE st.tag_id IS NOT NULL AND st.rate_type='flat'),0)::float AS special_flat_pay,
                COALESCE(SUM(b.amt) FILTER (WHERE st.tag_id IS NULL AND b.amt > 0 AND b.tagid ~ '^[0-9]+$' AND b.tagid::numeric <= COALESCE(($3::jsonb ->> b.cat)::numeric, 0)),0)::float AS sub_tag
           FROM base b
           LEFT JOIN targets.incentive_special_tags st
             ON st.scheme_id = $2 AND st.tag_id = b.tagid::text AND (st.main_category IS NULL OR st.main_category = b.cat)
          WHERE b.emp IS NOT NULL
          GROUP BY b.emp, b.cat`,
        [pm, schemeId || 0, JSON.stringify(tagThresholds || {})]);
    for (const r of rows) {
        if (!map.has(r.rso_key)) map.set(r.rso_key, {});
        map.get(r.rso_key)[r.main_category] = {
            total: Number(r.total_sale) || 0, special: Number(r.special_sale) || 0,
            specialPct: Number(r.special_pct_pay) || 0, specialFlat: Number(r.special_flat_pay) || 0,
            subTag: Number(r.sub_tag) || 0,
        };
    }
    return map;
};

/** "Kitty on bill" (owner 9-Oct-2026): the month's sale bills that earn the
 *  flat per-bill amount → [bill], each bill once, with the emp codes who sold
 *  on it. A bill is every line of one invno in one showroom (_branch_id, or
 *  the code where a line has none) in the month. Its value is Σ of what its
 *  lines count for on the rule's "Bill value from" (owner 10-Oct-2026,
 *  KITTY_BILL_LINE_VALUE): the final sale price with tax, or the MRP with
 *  tax. Its Kitty is Σ (SLS discount + Draw discount) on either. A return
 *  line (qty < 0) counts negative on both, whichever sign the source gave
 *  it, on its own figures: a returned piece nets out only as far as that line
 *  repeats the sale line's (on MRP, the MRP too). The bill qualifies when both
 *  are above 0 and Kitty × 100 ≥ value × the month's minimum share, compared
 *  in SQL on NUMERIC so a bill at exactly the share is never lost to a float.
 *  Everything read off the line value follows that choice: the bill's value
 *  and its share, which main categories are on it (a net value above 0) and
 *  who sold on it. So on MRP a piece whose whole price went into the discount
 *  (final sale price 0) still has its category and its seller; on the final
 *  sale price that bill has a value of 0 and is not a row.
 *  `sellers` are the emp codes (as rso_key, lowest first) whose line values
 *  on the bill add up to more than 0, a return counting negative as it does
 *  for the bill: lines without an emp code take no part, and an emp code that
 *  is on the bill only for a return, or whose pieces on it all came back, is
 *  not a seller. Who among them is paid, and how much, the caller works out
 *  against the month's RSO roster (kittyBillShares); a bill with no seller
 *  can pay nobody and is left out here. Lines with a blank bill number are
 *  left out: they are not one bill, and pooled they would read as one. Split
 *  bills are not detected (owner: ignore). One pass over the month's lines,
 *  grouped by bill and seller, then by bill: no view and no per-bill subquery.
 *  The saved rule is first checked the way a save checks it, so a rule a save
 *  would refuse stops the payout (409 through incentiveSources) and is never
 *  paid on a guess. The line value is the fixed text of that checked rule's
 *  base. On the final sale price, which a rule saved before 10-Oct-2026 (no
 *  `base`) is on too, the statement is the one those months were always read
 *  with, to the character. */
const kittyBills = async ({ month, rule }) => {
    const pm = normMonth(month);
    const { min_share_pct: minSharePct, base } = kittyBillInput(rule);
    const lineValue = KITTY_BILL_LINE_VALUE[base];
    const { rows } = await pool.query(
        `WITH line AS (
            SELECT _branch_id AS branch_id,
                   CASE WHEN _branch_id IS NULL THEN UPPER(TRIM(code)) END AS code_key,
                   UPPER(TRIM(code)) AS code, invno, sale_date,
                   NULLIF(COALESCE((regexp_match(rsoname,'(\\d+)\\s*$'))[1],(regexp_match(rsoname,'^\\s*(\\d+)'))[1]),'')::int AS emp,
                   ${lineValue} AS amt,
                   (ABS(COALESCE(slsdisc, 0)) + ABS(COALESCE(drawdisc, 0))) * (CASE WHEN qty < 0 THEN -1 ELSE 1 END) AS kitty,
                   CASE WHEN _main_category = $2 THEN 'gold_plain' WHEN _main_category = $3 THEN 'diamond'
                        WHEN _main_category = $4 THEN 'antique' ELSE 'others' END AS cls
              FROM sales.transactions
             WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month')
               AND invno IS NOT NULL AND TRIM(invno) <> ''
         ), seller AS (
            SELECT branch_id, code_key, invno, emp, MAX(code) AS code, MIN(sale_date) AS first_day,
                   SUM(amt) AS amt, SUM(kitty) AS kitty,
                   COALESCE(SUM(amt) FILTER (WHERE cls = 'gold_plain'), 0) AS gold_plain,
                   COALESCE(SUM(amt) FILTER (WHERE cls = 'diamond'), 0) AS diamond,
                   COALESCE(SUM(amt) FILTER (WHERE cls = 'antique'), 0) AS antique,
                   COALESCE(SUM(amt) FILTER (WHERE cls = 'others'), 0) AS others
              FROM line
             GROUP BY branch_id, code_key, invno, emp
         ), bill AS (
            SELECT branch_id, invno, MAX(code) AS code, MIN(first_day) AS first_day,
                   SUM(amt) AS bill_value, SUM(kitty) AS kitty_amount,
                   (SUM(gold_plain) > 0) AS has_gold_plain, (SUM(diamond) > 0) AS has_diamond,
                   (SUM(antique) > 0) AS has_antique, (SUM(others) > 0) AS has_others,
                   ARRAY_AGG('E:'||emp ORDER BY emp) FILTER (WHERE emp IS NOT NULL AND amt > 0) AS sellers
              FROM seller
             GROUP BY branch_id, code_key, invno
         )
         SELECT branch_id, code, invno, to_char(first_day, 'YYYY-MM-DD') AS bill_date,
                bill_value::float AS bill_value, kitty_amount::float AS kitty_amount,
                TRUNC(kitty_amount * 100 / bill_value, 2)::float AS share_pct,
                has_gold_plain, has_diamond, has_antique, has_others, sellers
           FROM bill
          WHERE sellers IS NOT NULL AND kitty_amount > 0 AND bill_value > 0
            AND kitty_amount * 100 >= bill_value * $5::numeric`,
        [pm, HEAD_CAT['gold-plain'], HEAD_CAT.diamond, HEAD_CAT.antique, minSharePct]);
    return rows.map((r) => {
        /* Every row has its sellers (the WHERE above). One without them is a
           read gone wrong, and a failed read stops the payout: it must never
           become a bill that pays nobody. */
        if (!Array.isArray(r.sellers)) throw new Error('Kitty on bill: a bill was read without its sellers.');
        return {
            invno: r.invno, branch_id: r.branch_id, code: r.code, date: r.bill_date,
            bill_value: Number(r.bill_value) || 0, kitty_amount: Number(r.kitty_amount) || 0, share_pct: Number(r.share_pct) || 0,
            present: { gold_plain: r.has_gold_plain === true, diamond: r.has_diamond === true, antique: r.has_antique === true, others: r.has_others === true },
            sellers: r.sellers.map(String),
        };
    });
};

/** "Kitty on bill" by upsell (owner 10-Oct-2026 midday: "invoice amount >=
 *  sls*2 ... kis catagory me ye hame tag wise sales report se pta chalega ...
 *  agar ek bill pr 2 rso h to 2no me bat jayega incentive"; and that
 *  afternoon: "(Invoice_Amt − SLS) ÷ Invoice_Amt ≥ 50% → ₹25 / ₹50 / ₹100.
 *  aap ye lgao or haa bill number or showroom code ko mila k ek unique id
 *  bnana fir calculation krna kyoki chk me bhi bill number 6085 hoga to dlk
 *  me bhi"): the month's bills whose upsell is the rule's minimum or more →
 *  [bill], each bill once, with the emp codes who sold on it.
 *  A bill is one showroom CODE + bill number in the month. That pair is its
 *  unique id, on its payment rows and on its sale lines alike. The showroom
 *  of a row is the code of the branch its _branch_id names, and the row's own
 *  code where that names none (the row is not resolved yet, or carries an id
 *  no branch has), trimmed and upper-cased. Each source is grouped by the
 *  pair, and the two meet where BOTH parts are equal. So bill 6085 of CHK and
 *  bill 6085 of DLK are two bills, each tested on its own amounts and paid to
 *  its own sellers: pooled on the number they would read 1,40,000 on 80,000
 *  and CHK's would not be paid, and with the sale lines crossed DLK's seller
 *  would be paid for CHK's bill. Until that afternoon the showroom was the
 *  branch id, and the code only where a row had none: a payment row that was
 *  not resolved never met the sale lines of its own showroom that were, nor
 *  the other way round, and rows of one bill, some resolved and some not,
 *  were two bills. Now they are one bill and their amounts add up. A row with
 *  no showroom at all (no branch, and a blank code) belongs to no bill, and
 *  two such rows never meet on the bill number alone. The same number in the
 *  next month is another bill.
 *    · its Payment-Wise Collection rows (payments.collections) say whether it
 *      qualifies. Its invoice amount is Σ invoice_amt and its SLS amount
 *      Σ sls over those rows, each as the data gives it: an invoice can have
 *      more than one row, a return among them. A bill with a row whose
 *      invoice amount is missing is left out, because a missing figure is
 *      never read as 0. It qualifies when both sums are above 0 and the
 *      rule's own test holds (KITTY_BILL_UPSELL_BY), made in SQL on NUMERIC
 *      so a bill at exactly the minimum is never lost to a float. By upsell
 *      %: (invoice amount − SLS amount) × 100 ≥ invoice amount × the month's
 *      minimum upsell %. By multiple, in a month whose rule is still on a
 *      multiple: invoice amount ≥ SLS amount × the month's multiple, as
 *      released. A bill with no SLS amount never qualifies: by the formula
 *      alone it would read 100%, and the owner was told it is not counted;
 *    · its sale lines (sales.transactions) say what was sold on it and by
 *      whom, read the way kittyBills reads them on the final sale price: the
 *      main categories with a net value above 0, and the emp codes whose line
 *      values add up to more than 0.
 *  A qualifying bill with no sale line in the month, or with no seller, has
 *  no category and nobody to pay: it is left out. So is a bill whose sale
 *  lines add up to nothing, or to less: every piece on it came back in the
 *  month, and nothing was sold on it. kittyBills has always left such a bill
 *  out (on the final sale price its bill value is that sum), and the owner
 *  kept every other condition as it was ("baki sab condetion same rakhegi");
 *  this one was kept on the review of 10-Oct-2026 and not asked of the owner
 *  by itself. Nothing else here would leave it out. Its payment rows are not
 *  known to change when a piece comes back. And a piece that comes back on a
 *  line under another name than its seller's, or under none, leaves that
 *  seller on a bill with no category, which would be paid at the Gold Plain
 *  rate. The sum decides nothing more: a bill only part of which came back
 *  is still tested and shown on its invoice amount, as its payment rows give
 *  it. Who among the sellers is paid, and how much, the caller works out as
 *  for any bill (kittyBillShares). Rows and lines with a blank bill number
 *  take no part, and the bill number is trimmed on both sides so that the
 *  two meet.
 *  For the screen a bill carries the figure its rule tests it on, cut to 2
 *  decimals and never rounded: by upsell % its `upsell_pct` (91.6980…% reads
 *  91.69, and 49.99999…% never reads as 50), by multiple its `multiple`
 *  (1.999 must not read as having reached 2). `code` is the showroom of its
 *  unique id, and `branch_id` the branch id its rows carry, its payment rows
 *  first and its sale lines where those carry none: the pages show the
 *  branch's own code for it (computeIncentive).
 *  One statement: each source is grouped by bill, and the two are joined on
 *  the bill. The saved rule is first checked the way a save checks it, so a
 *  rule a save would refuse stops the payout (409 through incentiveSources)
 *  and is never paid on a guess. The rule's minimum, a % or a multiple,
 *  reaches the statement as a parameter, never as text and never through a
 *  figure worked out here; which test it is put to is one of two fixed texts,
 *  picked by the key the checked rule holds it under. A rule that holds both
 *  keys is checked as one by upsell %, and is read as that. */
const kittyUpsellBills = async ({ month, rule }) => {
    const pm = normMonth(month);
    const checked = kittyBillInput(rule);
    const minimumKey = kittyBillHasUpsellPct(checked) ? 'min_upsell_pct' : 'min_multiple';
    const by = KITTY_BILL_UPSELL_BY[minimumKey];
    const { rows } = await pool.query(
        `WITH paid AS (
            SELECT UPPER(BTRIM(COALESCE(b.code, p.code))) AS showroom, p.branch_id, p.invno, p.invoice_date, p.invoice_amt, p.sls
              FROM (
                SELECT _branch_id AS branch_id, code, BTRIM(invoice_no) AS invno, invoice_date, invoice_amt, sls
                  FROM payments.collections
                 WHERE invoice_date >= $1 AND invoice_date < ($1::date + INTERVAL '1 month')
                   AND invoice_no IS NOT NULL AND BTRIM(invoice_no) <> ''
              ) p
              -- HISTORICAL: the code of the showroom a payment row of that month belongs to.
              LEFT JOIN core.branches b ON b.id = p.branch_id
         ), invoice AS (
            SELECT showroom, invno, MAX(branch_id) AS branch_id, MIN(invoice_date) AS first_day,
                   CASE WHEN COUNT(*) FILTER (WHERE invoice_amt IS NULL) > 0 THEN NULL ELSE SUM(invoice_amt) END AS invoice_amount,
                   SUM(COALESCE(sls, 0)) AS sls_amount
              FROM paid
             WHERE showroom <> ''
             GROUP BY showroom, invno
         ), line AS (
            SELECT UPPER(BTRIM(COALESCE(b.code, l.code))) AS showroom, l.branch_id, l.invno, l.emp, l.amt, l.cls
              FROM (
                SELECT _branch_id AS branch_id, code, BTRIM(invno) AS invno,
                       NULLIF(COALESCE((regexp_match(rsoname,'(\\d+)\\s*$'))[1],(regexp_match(rsoname,'^\\s*(\\d+)'))[1]),'')::int AS emp,
                       ${KITTY_BILL_LINE_VALUE.final_price_with_tax} AS amt,
                       CASE WHEN _main_category = $2 THEN 'gold_plain' WHEN _main_category = $3 THEN 'diamond'
                            WHEN _main_category = $4 THEN 'antique' ELSE 'others' END AS cls
                  FROM sales.transactions
                 WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month')
                   AND invno IS NOT NULL AND TRIM(invno) <> ''
              ) l
              -- HISTORICAL: the code of the showroom a sale line of that month was sold in.
              LEFT JOIN core.branches b ON b.id = l.branch_id
         ), seller AS (
            SELECT showroom, invno, emp, MAX(branch_id) AS branch_id, SUM(amt) AS amt,
                   COALESCE(SUM(amt) FILTER (WHERE cls = 'gold_plain'), 0) AS gold_plain,
                   COALESCE(SUM(amt) FILTER (WHERE cls = 'diamond'), 0) AS diamond,
                   COALESCE(SUM(amt) FILTER (WHERE cls = 'antique'), 0) AS antique,
                   COALESCE(SUM(amt) FILTER (WHERE cls = 'others'), 0) AS others
              FROM line
             WHERE showroom <> ''
             GROUP BY showroom, invno, emp
         ), sold AS (
            SELECT showroom, invno, MAX(branch_id) AS branch_id, SUM(amt) AS sale_value,
                   (SUM(gold_plain) > 0) AS has_gold_plain, (SUM(diamond) > 0) AS has_diamond,
                   (SUM(antique) > 0) AS has_antique, (SUM(others) > 0) AS has_others,
                   ARRAY_AGG('E:'||emp ORDER BY emp) FILTER (WHERE emp IS NOT NULL AND amt > 0) AS sellers
              FROM seller
             GROUP BY showroom, invno
         )
         SELECT COALESCE(i.branch_id, s.branch_id) AS branch_id, i.showroom AS code, i.invno, to_char(i.first_day, 'YYYY-MM-DD') AS bill_date,
                i.invoice_amount::float AS bill_value, i.sls_amount::float AS sls_amount,
                ${by.shown},
                s.has_gold_plain, s.has_diamond, s.has_antique, s.has_others, s.sellers
           FROM invoice i
           JOIN sold s ON s.showroom = i.showroom AND s.invno = i.invno
          WHERE s.sellers IS NOT NULL AND s.sale_value > 0
            AND i.sls_amount > 0 AND i.invoice_amount > 0
            AND ${by.qualifies}`,
        [pm, HEAD_CAT['gold-plain'], HEAD_CAT.diamond, HEAD_CAT.antique, checked[minimumKey]]);
    return rows.map((r) => {
        /* As in kittyBills: every row has its sellers (the WHERE above), and
           one without them is a read gone wrong, never a bill that pays nobody. */
        if (!Array.isArray(r.sellers)) throw new Error('Kitty on bill: a bill was read without its sellers.');
        return {
            invno: r.invno, branch_id: r.branch_id, code: r.code, date: r.bill_date,
            bill_value: Number(r.bill_value) || 0, sls_amount: Number(r.sls_amount) || 0,
            ...(minimumKey === 'min_upsell_pct' ? { upsell_pct: Number(r.upsell_pct) || 0 } : { multiple: Number(r.multiple) || 0 }),
            present: { gold_plain: r.has_gold_plain === true, diamond: r.has_diamond === true, antique: r.has_antique === true, others: r.has_others === true },
            sellers: r.sellers.map(String),
        };
    });
};

/** Each RSO's PRIMARY showroom this month = the branch where they sold the most
 *  (derived from sales, not a manual assignment), so store gates use the store
 *  they actually worked in. rso_key → { branch_id, code }. */
const rsoPrimaryBranch = async ({ month }) => {
    const pm = normMonth(month);
    const map = new Map();
    const { rows } = await pool.query(
        `SELECT DISTINCT ON (q.emp) 'E:'||q.emp AS rso_key, q._branch_id AS branch_id, COALESCE(b.code, q.code) AS code
           FROM (
             SELECT NULLIF(COALESCE((regexp_match(rsoname,'(\\d+)\\s*$'))[1],(regexp_match(rsoname,'^\\s*(\\d+)'))[1]),'')::int AS emp,
                    _branch_id, code, SUM(finalsalepricewithtax) AS v
               FROM sales.transactions
              WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month') AND rsoname IS NOT NULL AND TRIM(rsoname) <> ''
              GROUP BY emp, _branch_id, code
           ) q
           -- HISTORICAL: resolves the code of the showroom an RSO sold in that month.
           LEFT JOIN core.branches b ON b.id = q._branch_id
          WHERE q.emp IS NOT NULL
          ORDER BY q.emp, q.v DESC NULLS LAST`, [pm]);
    for (const r of rows) map.set(r.rso_key, { branch_id: r.branch_id, code: r.code });
    return map;
};

/** RSOs who SOLD in two or more showrooms this month (moved mid-month) →
 *  rso_key → [{ branch_id, code, from, to }] in the order they worked there.
 *  Owner 1-Oct-2026: such an RSO's showroom-level figures (store gates, the
 *  scorecard's store target and manual scores) combine every showroom, the
 *  same way their own sales, Kitty and collection already add up on the emp
 *  code. Sales alone decide it, and only lines that sold something: a return,
 *  a pre-matured Kitty or an instalment paid at an old showroom is the
 *  customer's doing, not a day the RSO worked there. */
const rsoShowroomSpread = async ({ month }) => {
    const pm = normMonth(month);
    const map = new Map();
    const { rows } = await pool.query(
        `SELECT rso_key, branch_id, code, first_day, last_day FROM (
             SELECT 'E:'||q.emp AS rso_key, q._branch_id AS branch_id, COALESCE(b.code, q.code) AS code,
                    q.first_day::text AS first_day, q.last_day::text AS last_day,
                    COUNT(*) OVER (PARTITION BY q.emp) AS showrooms
               FROM (
                 SELECT NULLIF(COALESCE((regexp_match(rsoname,'(\\d+)\\s*$'))[1],(regexp_match(rsoname,'^\\s*(\\d+)'))[1]),'')::int AS emp,
                        _branch_id, MAX(code) AS code, MIN(sale_date) AS first_day, MAX(sale_date) AS last_day
                   FROM sales.transactions
                  WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month') AND rsoname IS NOT NULL AND TRIM(rsoname) <> ''
                    AND _branch_id IS NOT NULL AND finalsalepricewithtax > 0
                  GROUP BY 1, _branch_id
               ) q
               -- HISTORICAL: the code of each showroom an RSO sold in that month.
               LEFT JOIN core.branches b ON b.id = q._branch_id
              WHERE q.emp IS NOT NULL
           ) s
          WHERE s.showrooms > 1
          ORDER BY rso_key, first_day, branch_id`, [pm]);
    for (const r of rows) {
        if (!map.has(r.rso_key)) map.set(r.rso_key, []);
        map.get(r.rso_key).push({ branch_id: Number(r.branch_id), code: r.code, from: r.first_day, to: r.last_day });
    }
    return map;
};

/** A showroom-level figure over the showrooms an RSO worked in. One showroom
 *  reads exactly as before. Two or more (an RSO who moved mid-month) are
 *  POOLED: actuals summed against targets summed. A showroom with no target
 *  for the figure has nothing to be measured against, so it is left out of
 *  both sides; when no showroom has one, target is 0 and actual is their sum,
 *  which is what a single showroom without a target has always read. */
const pooledShowrooms = (branchIds, actualOf, targetOf) => {
    let actual = 0, target = 0, untargeted = 0;
    for (const id of branchIds) {
        const a = Number(actualOf(id)) || 0;
        const t = Number(targetOf(id)) || 0;
        if (t > 0) { actual += a; target += t; } else untargeted += a;
    }
    return target > 0 ? { actual, target } : { actual: untargeted, target: 0 };
};

/** The showroom share that picks a Diamond / Antique slab in a month whose
 *  ladder is read on "showroom share" (owner 9-Oct-2026): the showroom's
 *  category sale ÷ its TOTAL sale, both actuals. Two or more showrooms (an
 *  RSO who moved) are pooled by pooledShowrooms with the total sale in the
 *  target's place, so a showroom that sold nothing (total ≤ 0) is left out of
 *  both sides. `share` is null when no showroom sold anything (the caller
 *  picks the slab with 0) and is never negative. It is worked out on whole
 *  paise, so a share that is exactly a threshold (28.5%) is not lost to a
 *  binary fraction. share_pct, for the screen, is cut to 2 decimals and never
 *  rounded: a share just under a threshold must not read as having reached it. */
const showroomShare = (branchIds, categorySaleOf, totalSaleOf) => {
    const { actual, target: total } = pooledShowrooms(branchIds, categorySaleOf, totalSaleOf);
    const paise = (rupees) => Math.round(rupees * 100);
    if (!(paise(total) > 0)) return { share: null, share_pct: null, actual, total };
    const part = Math.max(0, paise(actual));
    return { share: (part * 100) / paise(total), share_pct: Math.floor((part * 10000) / paise(total)) / 100, actual, total };
};

/** The rate one qualifying bill is paid at (owner 9-Oct-2026). `present` says
 *  which main categories have a net value above 0 on the bill. Others items
 *  count as Gold Plain only when the month's rule says so; otherwise they are
 *  not counted. The present ones, in a fixed order, make the mix key that the
 *  month's table maps to a rate. A bill of Others items alone has no key and
 *  is paid the Gold Plain (general) rate. `rule` is a rule kittyBillInput
 *  accepts, which is the only kind kittyBills lets through. */
const kittyBillClass = (present, rule) => {
    const has = { ...present, gold_plain: present.gold_plain === true || (rule.others_as === 'gold_plain' && present.others === true) };
    const mix = KITTY_BILL_MIX_ORDER.filter((cls) => has[cls] === true).join('+');
    return { mix, paid_as: mix === '' ? 'gold_plain' : rule.mix[mix] };
};

/** Who each qualifying bill pays (owner 9-Oct-2026, second round: "jitne RSO
 *  unme aadha aadha bat jaye ... 25/5 krke sab ko mil jaye", and of a bill a
 *  Floor Manager sold on too: "Sirf RSO me"). The bill's ONE amount is shared
 *  equally between the RSOs who sold on it. An RSO is a seller who is on the
 *  month's RSO payout roster; any other seller (a Floor Manager, an emp code
 *  with no payout row) is not counted, so a bill with no RSO on it pays
 *  nobody. → Map(rso_key → [bill, with `rsos`: how many RSOs share it]).
 *  `roster` must be the month's WHOLE roster, never one viewer's showroom:
 *  what an RSO is paid cannot depend on who is looking at the page. */
const kittyBillShares = (bills, roster) => {
    const byRso = new Map();
    for (const bill of bills) {
        const rsos = [...new Set(bill.sellers)].filter((key) => roster.has(key));
        for (const key of rsos) {
            if (!byRso.has(key)) byRso.set(key, []);
            byRso.get(key).push({ ...bill, rsos: rsos.length });
        }
    }
    return byRso;
};

/* How many of an RSO's bills a payout row lists. The head still counts and
   pays every one of them; list_more says how many are not listed. */
const KITTY_BILL_LIST_MAX = 100;

/** One RSO's "Kitty on bill" head from the bills they have a part in
 *  (kittyBillShares). Each bill has ONE flat amount, the rate of its mix
 *  (`rate`), and this RSO's part of it is rate ÷ the RSOs who share the bill
 *  (`amount`; `rsos` is on the row only when there is more than one). `pay`
 *  is the RSO's rupees by rate class and `total` all of them: the parts are
 *  added unrounded and rounded once, so three RSOs on a ₹25 bill get ₹8.33
 *  each (that bill pays ₹24.99 in all: builder decision B8 of batch 27, not yet asked of the owner).
 *  Bills are listed by date, then bill number. showroomOf gives the showroom code shown for a bill.
 *  In a month whose rule is on MRP the head says so (`base`, owner
 *  10-Oct-2026): each row's bill_value is then the bill's MRP and its
 *  share_pct the Kitty share of that, and the pages word the head by it. On
 *  the final sale price, which a rule with no base is on too, there is no
 *  such key: it is the head every month before 10-Oct-2026 has.
 *  In a month whose rule is by upsell (owner 10-Oct-2026 midday) the head
 *  names the method and its minimum multiple where the others name the
 *  share, and a row gives the SLS amount paid on the bill and how many times
 *  over the bill is (`multiple`) where the others give the Kitty discount
 *  and its share; bill_value is then the bill's invoice amount. It has no
 *  min_share_pct, base, kitty_amount or share_pct, and the pages word the
 *  head by that. Which rate, the split, the counts and the rounding are the
 *  same on every method.
 *  In a month whose rule is by upsell % (owner 10-Oct-2026 afternoon) the
 *  head holds the minimum upsell % where a rule by multiple holds its
 *  multiple, and a row the bill's upsell % (`upsell_pct`) where that one
 *  gives how many times over the bill is: the owner's formula, in the
 *  owner's units. It has no min_multiple and its rows no multiple. The head
 *  of a month still on a multiple, like the two on the discount share, is
 *  the head that month has always had, key for key. */
const kittyBillHead = (bills, rule, showroomOf = (bill) => bill.code) => {
    const byUpsell = rule.method === KITTY_BILL_UPSELL;
    const byUpsellPct = byUpsell && kittyBillHasUpsellPct(rule);
    const amounts = Object.fromEntries(KITTY_BILL_CLASSES.map((cls) => [cls, Number(rule[`amount_${cls}`]) || 0]));
    const counts = Object.fromEntries(KITTY_BILL_CLASSES.map((cls) => [cls, 0]));
    const parts = Object.fromEntries(KITTY_BILL_CLASSES.map((cls) => [cls, 0]));   // unrounded
    const list = [...bills]
        .sort((a, b) => String(a.date).localeCompare(String(b.date))
            || String(a.invno).localeCompare(String(b.invno), 'en', { numeric: true })
            || String(a.code).localeCompare(String(b.code)))
        .map((bill) => {
            const { mix, paid_as: paidAs } = kittyBillClass(bill.present, rule);
            const rsos = Math.max(1, Math.trunc(Number(bill.rsos)) || 1);
            const part = amounts[paidAs] / rsos;
            counts[paidAs] += 1;
            parts[paidAs] += part;
            /* What the bill was measured by, in the place the row has always had for it. */
            const measured = byUpsellPct
                ? { sls_amount: r2(bill.sls_amount), upsell_pct: bill.upsell_pct }
                : byUpsell
                    ? { sls_amount: r2(bill.sls_amount), multiple: bill.multiple }
                    : { kitty_amount: r2(bill.kitty_amount), share_pct: bill.share_pct };
            return { invno: bill.invno, showroom: showroomOf(bill), date: bill.date, bill_value: r2(bill.bill_value), ...measured,
                mix, paid_as: paidAs, rate: amounts[paidAs], ...(rsos > 1 ? { rsos } : {}), amount: r2(part) };
        });
    const pay = Object.fromEntries(KITTY_BILL_CLASSES.map((cls) => [cls, r2(parts[cls])]));
    const total = KITTY_BILL_CLASSES.reduce((sum, cls) => sum + parts[cls], 0);
    const measure = byUpsellPct
        ? { method: KITTY_BILL_UPSELL, min_upsell_pct: Number(rule.min_upsell_pct) }
        : byUpsell
            ? { method: KITTY_BILL_UPSELL, min_multiple: Number(rule.min_multiple) }
            : { min_share_pct: Number(rule.min_share_pct), ...(rule.base === 'mrp_with_tax' ? { base: 'mrp_with_tax' } : {}) };
    return { bills: list.length, ...measure,
        counts, amounts, pay, total: r2(total),
        list: list.slice(0, KITTY_BILL_LIST_MAX), ...(list.length > KITTY_BILL_LIST_MAX ? { list_more: list.length - KITTY_BILL_LIST_MAX } : {}) };
};

/** A per-showroom value an admin typed (a manual scoring parameter such as
 *  Mystery Audit), averaged over the showrooms an RSO worked in. A showroom
 *  with nothing entered is skipped; with none entered it reads 0, as a single
 *  showroom with nothing entered always has. */
const showroomMean = (branchIds, valueOf) => {
    const values = branchIds.map(valueOf).filter((v) => v !== null && v !== undefined).map(Number);
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
};

/** Scored payable from the base incentive and the scorecard's payout %.
 *  Owner 1-Oct-2026: the payout % scales only an incentive the person is
 *  owed. A NEGATIVE base (a Kitty claw-back bigger than everything earned)
 *  is recovered in full; scoring never shrinks or grows it. */
const scoredTotal = (base, payoutPct) => r2(base < 0 ? base : base * payoutPct / 100);

const uncalculatedKittyPeriod = ({ no, from, to, days, target }, state) => ({
    no, from, to, days, target, [state]: true,
    actual: null, net_value: null, achievement_pct: null, slab_rate: null,
    pay: null, negative_cut: null, total: null,
});

/** The RSO Kitty windows of a K ≥ 2 month whose "Negative cut basis" is
 *  "Carry to next cycle, cut on last" (kitty_negative_basis
 *  'carry_next_period', owner 16-Oct-2026, the second table of the owner's
 *  image). The windows run in order with a carry that starts at 0 for every
 *  RSO, never from last month. A window's Final Value is its NET (New Value −
 *  its own PreMature) plus what the window before it carried in ("Old Cycle
 *  Premature", 0 or negative). Below 0 (to the paisa) it pays 0 and is
 *  carried into the next window, cut nothing; 0 or more is paid Final Value ×
 *  the slab rate and carries nothing. The slab is still picked by the
 *  window's own New Value ÷ its target (owner's answer 1: "New Value ÷
 *  Target"), with the month's gate shift, the index clamped to the ladder and
 *  the rate floored at 0, exactly as the K ≥ 2 branch of computeIncentive
 *  picks it. The LAST window has no next cycle to carry into (owner
 *  16-Oct-2026, 09:05: "last wale me to cut krna he hame", "% cut hona
 *  chaiye"): below 0 it pays 0 and is cut `cutPct` (the month's "Deduct % of
 *  negative", as the settings hold it) of its whole Final Value, the negative
 *  it carried in included (the owner's −2,000 and −4,000 carried into a cycle
 *  of its own −3,000 is a Final Value of −9,000, cut 10% = −₹900). A Deduct %
 *  of 0 cuts nothing. That negative is still returned as `dropped`: it is
 *  what the cut was taken on, and it never crosses into next month, which
 *  starts from 0. A window that has not started is not computed (owner
 *  16-Oct-2026, 09:45: "jab tak cyce start na ho tab tak prematur value us
 *  cycle me mt dikana na he uski clauclation"): its start date (`from`) is
 *  after `today`, the IST date the caller passes as 'YYYY-MM-DD', and no
 *  window after it has started either. Such a window is `not_started`: no
 *  slab, no pay, no cut, nothing carried into it (carry_in 0) and no Final
 *  Value (null); its New Value, NET and PreMature are shown as the data
 *  holds them. The window before it still reads its own negative Final
 *  Value, and the month leaves nothing `dropped` until its last window has
 *  started; on the start day the carry applies at once, the last cycle's
 *  cut included. No `today` (or one that is not a 'YYYY-MM-DD') is a month
 *  whose every window has started, which is also what a past month is. The
 *  carry runs on raw numbers; only the window figures are rounded (the cut
 *  is taken in paise), gross, net and pay come back as raw sums and cut as
 *  the last window's cut. `windows` are [{ no, from, to, days, target,
 *  gross, net }] in order and `slabs` the Kitty ladder sorted by threshold. */
const kittyCarryWindows = (windows, slabs, { down = 0, up = 0, cutPct = 0, today = null } = {}) => {
    const cutRate = Number(cutPct) || 0;
    const asOf = typeof today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : null;
    let carry = 0;   // never from last month
    let gross = 0, net = 0, pay = 0, cut = 0, started = true;
    let awaitingCarry = false;
    const periods = windows.map((w, i) => {
        const wGross = Number(w.gross) || 0, wNet = Number(w.net) || 0;
        const ach = w.target > 0 ? (wGross / w.target) * 100 : 0;   // New Value ÷ Target, as pctOf
        /* Not started yet: the carry waits for the start day, and so does the
           last cycle's cut; the windows run in order, so none after it has
           started either. Its figures still count in gross and net, which the
           month table reconciles against. */
        if (started && asOf && String(w.from) > asOf) started = false;
        if (!started) {
            gross += wGross; net += wNet;
            return { no: w.no, from: w.from, to: w.to, days: w.days, target: w.target, actual: r2(wGross),
                net_value: r2(wNet), achievement_pct: round1(ach), slab_rate: null, pay: 0, negative_cut: 0,
                not_started: true, carry_in: 0, premature: r2(wGross - wNet), final_value: null, total: 0 };
        }
        if (w.not_trading) return { ...uncalculatedKittyPeriod(w, 'not_trading'), carry_in: null, premature: null, final_value: null };
        if (w.sync_pending || awaitingCarry) {
            awaitingCarry = true;   // later started cycles need this cycle's outgoing carry
            return { ...uncalculatedKittyPeriod(w, 'sync_pending'), carry_in: null, premature: null, final_value: null };
        }
        const carryIn = carry;
        const final = wNet + carryIn;
        /* Negative or not is read on the paise the window shows, never on the
           raw float: NETs are paise, and their sum can leave a Final Value that
           is ₹0 at about −1e-13 (−100.10, −750.45, +850.55). Such a window is a
           ₹0 one, paid at its slab like any other, carries nothing and is cut
           nothing, the last one included. */
        const finalValue = r2(final) || 0;   // −0 reads 0
        const cutOnLast = finalValue < 0 && i === windows.length - 1;
        let rate = null, wPay = 0, wCut = 0;
        if (finalValue < 0) {
            carry = final;
            /* No next cycle: cut at the Deduct %, in paise, so the window's
               total is exactly −its cut and the head's cut is this one. */
            if (cutOnLast) wCut = r2(Math.abs(final) * cutRate / 100);
        } else {
            let idx = -1;
            for (let k = 0; k < slabs.length; k++) if (ach >= Number(slabs[k].threshold_pct)) idx = k;   // as pickIdx
            const slab = slabs[Math.min(slabs.length - 1, Math.max(0, idx - down + up))] || slabs[0];
            rate = Math.max(0, Number(slab?.rate || 0));   // floored — a slab can never pay negative
            wPay = Math.max(0, final) * rate / 100;   // nor can a Final Value under half a paisa below 0
            carry = 0;
        }
        gross += wGross; net += wNet; pay += wPay; cut += wCut;
        return { no: w.no, from: w.from, to: w.to, days: w.days, target: w.target, actual: r2(wGross),
            net_value: r2(wNet), achievement_pct: round1(ach), slab_rate: rate, pay: r2(wPay), negative_cut: wCut,
            ...(cutOnLast ? { cut_rate: cutRate } : {}),
            carry_in: r2(carryIn), premature: r2(wGross - wNet), final_value: finalValue, total: r2(wPay - wCut) };
    });
    return { periods, gross, net, pay, cut, dropped: started && !awaitingCarry && !periods.at(-1)?.not_trading ? carry : 0 };
};

/* Owner 22-Oct-2026 (the what-if, incentiveWhatIf.js): the engine's own
   helpers the what-if re-runs a row with, so its Kitty carry, showroom share
   and scored total are worked out by this very code, never a copy. */
const WHAT_IF_PRIMITIVES = Object.freeze({ kittyCarryWindows, showroomShare, scoredTotal });

/** `today` is the IST date the Kitty carry reads to tell a cycle that has
 *  started from one that has not (owner 16-Oct-2026, kittyCarryWindows); it
 *  is the real IST date (istTodayYmd) unless a test passes one. Nothing else
 *  reads it: every other basis and head is computed as it always was.
 *  Owner 22-Oct-2026: the what-if (row.what_if, incentiveWhatIf.js) reads
 *  `today` too, and is worked out unless `whatIf` is false — the finalize
 *  passes false: a snapshot never stores it, so working it out there was
 *  only time spent. No payout figure reads either. */
export const computeIncentive = async ({ month, user, today = istTodayYmd(), whatIf = true }) => {
    const cfg = await getIncentiveConfig({ month });
    const schemeId = cfg.scheme?.id || null;
    /* Per-head tag-id threshold, keyed by the head's main_category — each rule
       carries its OWN cutoff (fully dynamic from the Set RSO Incentive config,
       never hardcoded). The SQL applies the right cutoff per category. */
    const tagThresholds = {};
    for (const b of (cfg.tagBonuses || [])) { const c = HEAD_CAT[b.head_slug]; if (c) tagThresholds[c] = Number(b.tag_threshold) || 0; }
    const tagThreshold = Number(cfg.tagBonuses?.[0]?.tag_threshold) || 40000;   // representative value (return payload only)
    /* "Kitty on bill" (owner 9-Oct-2026) exists only in a month whose rule
       is switched on: its own saved rule, or last month's while its own plan
       is not saved yet (getIncentiveConfig). Every other month reads exactly
       what it read before and gets no kitty_bill head. */
    const billRule = cfg.kittyBill?.enabled === true ? cfg.kittyBill : null;

    /* A plain 'user' sees only their OWN row regardless of branch — so compute
       unscoped, then filter to their emp code at the end (their salary row may
       carry no branch, which branch-scoping would otherwise drop). */
    const su = user?.role === 'user' ? { role: 'super_admin' } : user;

    /* OWNER_DECISIONS batch 19: every synced source is read through
       incentiveSources() - a failed read refuses the payout (409, source
       named, no head reported), a table absent by design (42P01, `optional`)
       keeps today's 0. The app's own saved targets and branch maps are not
       synced sources; they reject the request as they always did. */
    const src = incentiveSources();
    const emptyKitty = { byRso: new Map(), byBranch: new Map() };
    /* Store sale and showroom targets are read for EVERY showroom: they are
       inputs to a person's figure, not rows on the page. An RSO who moved is
       measured on both showrooms, and a manager who sees only one of them must
       still see the figure the admin sees and Finalize saves. */
    const allShowrooms = { role: 'super_admin' };
    const [saved, rsoAct, collAct, kittyNet, storeActMap, storeTargets, kittyGross, split, primary, spread, maps, bills, wholeRoster] = await Promise.all([
        getRsoSaved({ month, user: su }),
        src.read('rso_sales', () => rsoAchievement({ month }), { empty: new Map() }),
        src.read('collection', () => collectionAchievement({ month }), { optional: true, empty: new Map() }),
        src.read('kitty_net', () => kittyNetByRso({ month }), { optional: true, empty: new Map() }),
        src.read('store_sale', () => storeAchievement({ month, user: allShowrooms }), { empty: new Map() }),
        src.read('store_targets', () => getStoreTargets({ month, user: allShowrooms }), { empty: { rows: [] } }),
        src.read('kitty', () => kittyAchievement({ month }), { optional: true, empty: emptyKitty }),
        src.read('category_split', () => categorySplit({ month, schemeId, tagThresholds }), { empty: new Map() }),
        src.read('primary_branch', () => rsoPrimaryBranch({ month }), { empty: new Map() }),
        src.read('rso_showrooms', () => rsoShowroomSpread({ month }), { empty: new Map() }),
        liveBranchMaps(),
        /* Sale lines are a synced source and never optional: a failed read
           refuses the payout like the others above. With them goes the
           month's WHOLE RSO roster, which decides who shares a bill
           (kittyBillShares). `saved` above is that roster already, unless
           the viewer is a showroom manager: theirs holds their own showroom
           only, and a bill sold with an RSO of another showroom would read
           as theirs alone. Neither is read (both stay undefined) when the
           month has no rule switched on.
           Which bills qualify is read by the rule's method (owner
           10-Oct-2026 midday). A rule that names one is read by upsell, from
           the Payment-Wise Collection rows and the sale lines, as a source
           of its own: a payments table that cannot be read, or is not
           there, refuses the payout like any other failed read. That one
           reader serves a rule by upsell % (owner 10-Oct-2026 afternoon)
           and a rule still on a multiple alike. A rule that names no method
           is read exactly as before, with the one statement over the sale
           lines and nothing from the payment rows. */
        ...(billRule ? [
            kittyBillHasMethod(billRule)
                ? src.read('kitty_bill_upsell', () => kittyUpsellBills({ month, rule: billRule }), { empty: [] })
                : src.read('kitty_bills', () => kittyBills({ month, rule: billRule }), { empty: [] }),
            seesAllBranches(su) ? null : getRsoSaved({ month, user: allShowrooms }),
        ] : []),
    ]);
    src.assertAllRead();
    const { salaries, targets } = saved;
    const billsByRso = billRule ? kittyBillShares(bills, new Set((wholeRoster ?? saved).salaries.map((s) => s.rso_key))) : null;
    /* Kitty has TWO numbers: GROSS new value (= the achievement % shown on the
       dashboard, owner rule 2026-06-09) drives the SLAB; NET value (new −
       pre-matured) is the payout base. Slab on gross, pay on net — spec §5
       "incentive on net value at current slab". */
    const kittyBranch = kittyGross.byBranch;

    /* A new cycle may open before its first report arrives. Its missing rows
       do not invalidate matching periods already earned on their own slabs. */
    const kPeriods = Math.max(1, Math.trunc(Number(cfg.settings?.kitty_periods_count) || 1));
    /* "Carry to next cycle, cut on last" (owner 16-Oct-2026): a negative Kitty
       cycle is carried to the next one, and only the last cycle's negative is
       cut at the Deduct %. Every other basis reads as it always did. */
    const kittyCarry = cfg.settings?.kitty_negative_basis === 'carry_next_period';
    let periodWindows = null, periodData = new Map(), storedPeriods = new Map(), periodsStale = false;
    const unstartedNos = new Set(), certifiedEmpty = new Map(), openings = new Map();
    const asOf = typeof today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : null;
    const kittyBranchIds = (s, w) => {
        const worked = spread.get(s.rso_key)?.filter(b => b.from <= w.end && b.to >= w.start);
        if (worked?.length) return worked.map(b => b.branch_id);
        const assigned = s.branch_id ?? primary.get(s.rso_key)?.branch_id ?? maps.empByKey.get(s.rso_key)?.branch_id;
        return assigned == null ? [] : [Number(assigned)];
    };
    if (kPeriods > 1) {
        periodWindows = kittyPeriodWindows(normMonth(month), kPeriods);
        // Period publication replaces rows. Read the shape, figures and empty
        // proofs from one snapshot so two publications cannot produce a zero.
        await withReportingSnapshot(async client => {
            const presence = await client.query(`SELECT to_regclass('kitty.period_performance') IS NOT NULL AS has_kitty_periods`);
            if (presence.rows[0]?.has_kitty_periods) {
                storedPeriods = await src.read('kitty_period_windows', () => kittyStoredWindows(client, month));
                src.assertAllRead();
                periodData = await src.read('kitty_periods', () => kittyPeriodsByRso(client, month));
                src.assertAllRead();
            }
            periodsStale = [...storedPeriods].some(([no, stored]) => {
                const w = periodWindows[no - 1];
                return !w || stored.rows <= 0 || stored.start !== w.start || stored.end !== w.end;
            });
            if (periodsStale) return;
            const branchesToCheck = new Set();
            for (const s of salaries) {
                for (const w of periodWindows) {
                    if (asOf && w.start > asOf) {
                        if (!storedPeriods.has(w.no)) unstartedNos.add(w.no);
                        continue;
                    }
                    const ids = kittyBranchIds(s, w);
                    if (ids.length <= 1 && storedPeriods.has(w.no) && periodData.get(s.rso_key)?.has(w.no)) continue;
                    for (const id of ids) if (!storedPeriods.get(w.no)?.branches.has(id)) branchesToCheck.add(id);
                }
            }
            if (branchesToCheck.size) {
                const ids = [...branchesToCheck];
                const roster = await client.query(`SELECT id, active_since::text AS active_since
                    FROM core.v_active_branches WHERE is_active = TRUE AND sells = TRUE AND id = ANY($1::int[])`, [ids]);
                for (const b of roster.rows) openings.set(Number(b.id), b.active_since);
                const evidence = await src.read('kitty_period_windows', () => loadReportCertifiedCoverage(client, {
                    pipeline: 'kitty', branchIds: ids, from: periodWindows[0].start,
                    to: periodWindows.at(-1).end, today: asOf || istTodayYmd(),
                }));
                src.assertAllRead();
                for (const proof of evidence.windows) {
                    if (proof.windowKind !== 'period' || proof.expectedRowCount !== 0) continue;
                    if (!certifiedEmpty.has(proof.periodNo)) certifiedEmpty.set(proof.periodNo, new Set());
                    certifiedEmpty.get(proof.periodNo).add(proof.branchId);
                }
            }
            // Keep the historical monthly estimate when no split was ever
            // stored. Once any period is known it remains visible after close.
            if (!storedPeriods.size && !certifiedEmpty.size && (!asOf || asOf > periodWindows.at(-1).end)) periodsStale = true;
        });
    }

    const stMap = new Map();
    for (const t of storeTargets.rows) { const m = stMap.get(t.branch_id) || {}; m[t.head_slug] = Number(t.resolved_value || 0); stMap.set(t.branch_id, m); }
    const tgtMap = new Map();
    for (const t of targets) { const m = tgtMap.get(t.rso_key) || {}; m[t.head_slug] = Number(t.resolved_value || 0); tgtMap.set(t.rso_key, m); }

    const slabsSorted = {};
    for (const [h, arr] of Object.entries(cfg.slabs || {})) slabsSorted[h] = [...arr].sort((a, b) => a.threshold_pct - b.threshold_pct);
    /* Highest slab whose threshold the achievement meets; -1 if below the
       LOWEST threshold (e.g. collection's lowest is 90% → <90% earns nothing).
       Heads with a ≥0% floor slab always return ≥0 (the floor always applies). */
    const pickIdx = (slabs, ach) => { let i = -1; for (let k = 0; k < slabs.length; k++) if (ach >= Number(slabs[k].threshold_pct)) i = k; return i; };
    const pctOf = (a, t) => (t > 0 ? (a / t) * 100 : 0);

    /* Returns the metric's achievement %, or NULL when its target isn't set —
       a gate with no measurable target simply does NOT apply (no penalty).
       branchIds is the RSO's one showroom, or every showroom an RSO who moved
       mid-month sold in, pooled (pooledShowrooms). */
    const storeMetric = (branchIds, metric, head) => {
        const ids = branchIds.map(Number);
        const sa = (id) => storeActMap.get(id) || {};
        const st = (id) => stMap.get(id) || {};
        let pooled;
        if (metric === 'store_total_sale')     pooled = pooledShowrooms(ids, (id) => sa(id).sale, (id) => st(id).sale);
        else if (metric === 'kitty_vs_store_kitty') pooled = pooledShowrooms(ids, (id) => kittyBranch.get(id), (id) => st(id).kitty);
        else if (metric === 'store_category_sale') {
            const k = head === 'diamond' ? 'diamond' : head === 'antique' ? 'antique' : null;
            if (!k) return null;
            pooled = pooledShowrooms(ids, (id) => sa(id)[k], (id) => st(id)[k]);
        } else return null;
        return pooled.target > 0 ? (pooled.actual / pooled.target) * 100 : null;
    };

    /* Direction-aware gates for a head (owner 2026-07-05 — "1 slab up"):
       direction 'down' → metric < threshold → slabs DOWN (penalty, as always);
       direction 'up'   → metric ≥ threshold → slabs UP (reward). Each side
       takes the strongest single rule (max, not additive), mirroring the
       original down-only behaviour. metricOf(g) returns the gate's ach% or
       null (null = gate doesn't apply, no effect). */
    const gateShift = (head, metricOf) => {
        let down = 0, up = 0; const gateNotes = [];
        for (const g of (cfg.gates || [])) {
            if (g.head_slug !== head) continue;
            const m = metricOf(g);
            if (m == null) continue;
            if (g.direction === 'up') {
                if (m >= Number(g.threshold_pct)) { up = Math.max(up, Number(g.slabs_down) || 1); gateNotes.push(`${g.gate_metric} ≥ ${g.threshold_pct}% ↑${Number(g.slabs_down) || 1}`); }
            } else if (m < Number(g.threshold_pct)) {
                down = Math.max(down, Number(g.slabs_down) || 1); gateNotes.push(`${g.gate_metric} < ${g.threshold_pct}%`);
            }
        }
        return { down, up, gateNotes };
    };

    /* Owner 22-Oct-2026 ("agar store 80% kr leta to is value pr kitna earn
       hota"): the what-if (incentiveWhatIf.js). The inputs each row's heads
       are worked out from are kept here, in a side Map keyed by rso_key and
       never on the row, read from the figures loaded above: no query is
       added and nothing below is changed by it. A capture that throws leaves
       the what-if off for the whole payout, never the payout. storePool is
       the pooled actual and target storeMetric divides, for the what-if;
       storeMetric is unchanged. */
    const whatIfInputs = new Map();
    let whatIfCaptureError = null;
    const storePool = (branchIds, key) => {
        const ids = branchIds.map(Number);
        const st = (id) => stMap.get(id) || {};
        return key === 'kitty'
            ? pooledShowrooms(ids, (id) => kittyBranch.get(id), (id) => st(id).kitty)
            : pooledShowrooms(ids, (id) => (storeActMap.get(id) || {})[key], (id) => st(id)[key]);
    };
    const whatIfRowInputs = ({ rk, tgt, sp, gateBranches, worked, branchId, pb, heads }) => {
        const shareIds = gateBranches.filter((id) => id != null).map(Number);
        const shareOf = (head) => {
            const s = showroomShare(shareIds, (id) => storeActMap.get(id)?.[head], (id) => storeActMap.get(id)?.sale);
            return { actual: s.actual, total: s.total, ids: shareIds.length };
        };
        const noSplit = { total: 0, special: 0, specialPct: 0, specialFlat: 0, subTag: 0 };
        const gatesOf = (head) => (cfg.gates || []).filter((g) => g.head_slug === head);
        let otherSpecial = 0;
        for (const [cat, cs] of Object.entries(sp)) {
            if (cat === 'diamond-jewellery' || cat === 'pjws') continue;
            otherSpecial += (cs.specialPct || 0) + (cs.specialFlat || 0);
        }
        let kitty = null;
        if (slabsSorted.kitty?.length) {
            const target = Number(tgt.kitty || 0);
            const common = { slabs: slabsSorted.kitty, gates: gatesOf('kitty'), target, cutPct: Number(cfg.settings?.kitty_negative_deduct_pct || 0) };
            if (kPeriods > 1 && !periodsStale) {
                const perRso = periodData.get(rk);
                const baseTarget = r2(target / kPeriods);
                kitty = { ...common, mode: kittyCarry ? 'carry' : 'periods', prevSlab: cfg.settings?.kitty_negative_basis === 'prev_period_slab',
                    windows: periodWindows.map((w, i) => {
                        const d = perRso?.get(w.no) || { gross: 0, net: 0 };
                        return { no: w.no, from: w.start, to: w.end, days: w.days, gross: d.gross, net: d.net,
                            ...(heads.kitty?.periods?.[i]?.not_trading ? { not_trading: true } : {}),
                            target: i === periodWindows.length - 1 ? r2(target - baseTarget * (kPeriods - 1)) : baseTarget };
                    }) };
            } else kitty = { ...common, mode: 'monthly', gross: Number(kittyGross.byRso.get(rk) || 0), net: Number(kittyNet.get(rk) || 0) };
        }
        const codes = worked ? worked.map((b) => b.code) : [maps.branchById.get(Number(branchId))?.code ?? pb?.code ?? null];
        return {
            heads: ['diamond', 'antique'].filter((head) => slabsSorted[head]?.length).map((head) => {
                const cat = HEAD_CAT[head];
                return { head, basis: cfg.slabBasis?.[head] === 'showroom_share' ? 'showroom_share' : 'own_target', slabs: slabsSorted[head],
                    target: Number(tgt[head] || 0), cs: sp[cat] || noSplit, gates: gatesOf(head),
                    bonus: (cfg.tagBonuses || []).find((b) => b.head_slug === head && (!b.main_category || b.main_category === cat)) || null };
            }),
            otherSpecial,
            kitty,
            collection: slabsSorted.collection?.length && Number(tgt.collection) > 0
                ? { slabs: slabsSorted.collection, target: Number(tgt.collection), actual: Number(collAct.get(rk) || 0) } : null,
            kittyBill: heads.kitty_bill ? heads.kitty_bill.total : null,
            pools: { sale: storePool(gateBranches, 'sale'), diamond: storePool(gateBranches, 'diamond'), antique: storePool(gateBranches, 'antique'), kitty: storePool(gateBranches, 'kitty') },
            share: { diamond: shareOf('diamond'), antique: shareOf('antique') },
            coll: { actual: Number(collAct.get(rk) || 0), target: Number(tgt.collection) || 0 },
            showrooms: codes.filter(Boolean).length ? codes.filter(Boolean) : null,
        };
    };
    const captureWhatIf = (rk, row) => {
        if (whatIfCaptureError) return;
        try { whatIfInputs.set(rk, whatIfInputs.has(rk) ? null : whatIfRowInputs({ rk, ...row })); }   // a key seen twice is nobody's
        catch (e) { whatIfCaptureError = e; }
    };

    const rows = salaries.map((s) => {
        const rk = s.rso_key;
        const tgt = tgtMap.get(rk) || {};
        const sp = split.get(rk) || {};
        const pb = primary.get(rk);                        // sales store → used only for the store gates
        const branchId = pb?.branch_id ?? s.branch_id;
        const worked = spread.get(rk);                     // sold in 2+ showrooms this month → gates pool all of them
        const gateBranches = worked ? worked.map((b) => b.branch_id) : [branchId];
        // DISPLAY showroom: only the created user's assigned branch (Org→Users); else "—"
        const emp = maps.empByKey.get(rk);
        const branchCode = emp?.branch_id != null ? (maps.branchById.get(Number(emp.branch_id))?.code ?? null) : null;
        const heads = {};
        let total = 0;
        /* Owner decision OQ-16: a head with no saved target keeps today's math
           (its target counts as 0). target_blank only lets the payout say so —
           it changes nothing below. */
        const blankTarget = (head) => (Object.prototype.hasOwnProperty.call(tgt, head) ? {} : { target_blank: true });

        for (const head of ['diamond', 'antique']) {
            const slabs = slabsSorted[head]; if (!slabs?.length) continue;
            const cat = HEAD_CAT[head];
            if (cfg.slabBasis?.[head] === 'showroom_share') {
                /* Owner 9-Oct-2026: in a month whose ladder is saved on
                   "showroom share" the slab is picked by the showroom's
                   category sale ÷ its total sale, over the same showroom(s)
                   the store gates use, read from the store actuals already
                   loaded. The RSO's own target plays no part. Everything
                   after the pick is the own-target path below, step for
                   step: gates only when a slab was reached, strongest rule
                   per side, clamped to the ladder; the slab % on the RSO's
                   own category sale less special tags; tag bonus from its
                   slab up. That path is left exactly as it was, so a month
                   on the old basis pays what it always paid. */
                const cs = sp[cat] || { total: 0, special: 0, specialPct: 0, specialFlat: 0, subTag: 0 };
                /* A showroom is a branch on record. An RSO with none (the
                   showroom their sales point to has no branch, and none is
                   saved for them) has no showroom sale, so the share is
                   unknown (owner 9-Oct-2026). A missing id must not be read
                   as 0 here: the store actuals keep every sale line that
                   carries no branch under 0, and that pool of unregistered
                   codes is nobody's showroom. The gates below read
                   gateBranches as they always did. */
                const pooled = showroomShare(gateBranches.filter((id) => id != null).map(Number),
                    (id) => storeActMap.get(id)?.[head], (id) => storeActMap.get(id)?.sale);
                const idx = pickIdx(slabs, pooled.share ?? 0);
                const { down, up, gateNotes } = idx >= 0
                    ? gateShift(head, (g) => storeMetric(gateBranches, g.gate_metric, head))
                    : { down: 0, up: 0, gateNotes: [] };
                const effIdx = idx < 0 ? -1 : Math.min(slabs.length - 1, Math.max(0, idx - down + up));
                const slab = effIdx >= 0 ? slabs[effIdx] : null;
                const rate = Number(slab?.rate || 0);
                const base = Math.max(0, cs.total - cs.special);
                const slabPay = !slab ? 0 : (slab.rate_type === 'flat' ? rate : base * rate / 100);
                const bonus = (cfg.tagBonuses || []).find((b) => b.head_slug === head && (!b.main_category || b.main_category === cat));
                const bonusPay = (slab && bonus && (effIdx + 1) >= Number(bonus.min_tier || 1)) ? Math.max(0, cs.subTag) * Number(bonus.bonus_pct || 0) / 100 : 0;
                const specialPay = cs.specialPct + cs.specialFlat;
                const headTotal = slabPay + bonusPay + specialPay;
                total += headTotal;
                heads[head] = { basis: 'showroom_share', share_pct: pooled.share_pct, share_actual: r2(pooled.actual), share_total: r2(pooled.total),
                    actual: cs.total, slab_no: slab ? effIdx + 1 : null, slab_rate: rate, slab_down: down, ...(up ? { slab_up: up } : {}), gates: gateNotes,
                    slab_pay: r2(slabPay), tag_bonus_pay: r2(bonusPay), special_sale: r2(cs.special), special_pay: r2(specialPay), total: r2(headTotal) };
                continue;
            }
            const target = Number(tgt[head] || 0);
            const cs = sp[cat] || { total: 0, special: 0, specialPct: 0, specialFlat: 0, subTag: 0 };
            const ach = pctOf(cs.total, target);
            const idx = pickIdx(slabs, ach);
            const { down, up, gateNotes } = idx >= 0
                ? gateShift(head, (g) => storeMetric(gateBranches, g.gate_metric, head))
                : { down: 0, up: 0, gateNotes: [] };
            const effIdx = idx < 0 ? -1 : Math.min(slabs.length - 1, Math.max(0, idx - down + up));
            const slab = effIdx >= 0 ? slabs[effIdx] : null;
            const rate = Number(slab?.rate || 0);
            const base = Math.max(0, cs.total - cs.special);
            const slabPay = !slab ? 0 : (slab.rate_type === 'flat' ? rate : base * rate / 100);
            const bonus = (cfg.tagBonuses || []).find((b) => b.head_slug === head && (!b.main_category || b.main_category === cat));
            const bonusPay = (slab && bonus && (effIdx + 1) >= Number(bonus.min_tier || 1)) ? Math.max(0, cs.subTag) * Number(bonus.bonus_pct || 0) / 100 : 0;
            const specialPay = cs.specialPct + cs.specialFlat;
            const headTotal = slabPay + bonusPay + specialPay;
            total += headTotal;
            heads[head] = { target, ...blankTarget(head), actual: cs.total, achievement_pct: round1(ach), slab_rate: rate, slab_down: down, ...(up ? { slab_up: up } : {}), gates: gateNotes, slab_pay: r2(slabPay), tag_bonus_pay: r2(bonusPay), special_sale: r2(cs.special), special_pay: r2(specialPay), total: r2(headTotal) };
        }

        let otherSpecial = 0;
        for (const [cat, cs] of Object.entries(sp)) {
            if (cat === 'diamond-jewellery' || cat === 'pjws') continue;
            otherSpecial += (cs.specialPct || 0) + (cs.specialFlat || 0);
        }
        if (otherSpecial > 0) { total += otherSpecial; heads.special_other = { special_pay: r2(otherSpecial), total: r2(otherSpecial) }; }

        if (slabsSorted.kitty?.length) {
            const perRso = periodData.get(rk);
            const periodState = (w) => {
                const stored = storedPeriods.get(w.no);
                const credited = stored && perRso?.get(w.no);
                const incomplete = credited && (credited.gross == null || credited.net == null);
                if (asOf && w.start > asOf) return incomplete ? 'not_started' : null;
                if (incomplete) return 'sync_pending';
                const ids = kittyBranchIds(s, w);
                if (credited && ids.length <= 1) return null;
                const through = asOf && asOf < w.end ? asOf : w.end;
                const eligible = ids.filter(id => !openings.has(id) || (openings.get(id) && openings.get(id) <= through));
                if (ids.length && !eligible.length) return credited ? null : 'not_trading';
                if (!eligible.length || eligible.some(id => !stored?.branches.has(id) && !certifiedEmpty.get(w.no)?.has(id))) return 'sync_pending';
                return null;
            };
            if (kPeriods > 1 && !periodsStale && kittyCarry) {
                /* ── K ≥ 2 on "Carry to next cycle, cut on last" (owner
                   16-Oct-2026). The same windows, targets and month-level gates
                   as the branch below; the walk itself is kittyCarryWindows: a
                   negative Final Value pays 0 with no cut and carries into the
                   next window, the slab is still New Value ÷ Target (owner's
                   answer 1), and the LAST window's negative Final Value, the
                   carried negative included, is cut at the month's "Deduct % of
                   negative" (owner 16-Oct-2026, 09:05: "last wale me to cut krna
                   he hame"); it is never carried into next month. The head is
                   pay − that cut, uncapped like fixed_pct's. A cycle that has
                   not started by today (IST) is not computed and nothing is
                   carried into it or cut (owner 16-Oct-2026, 09:45: "jab tak
                   cyce start na ho"), so the head counts only the cycles that
                   have. net_value stays Σ window NET, so the self-check against
                   the month table is the same one. */
                const target = Number(tgt.kitty || 0);
                // collection gate only applies if the RSO HAS a collection target
                const { down, up, gateNotes } = gateShift('kitty', (g) => g.gate_metric === 'collection'
                    ? (Number(tgt.collection) > 0 ? pctOf(Number(collAct.get(rk) || 0), Number(tgt.collection)) : null)
                    : storeMetric(gateBranches, g.gate_metric, 'kitty'));
                const baseTarget = r2(target / kPeriods);
                const carried = kittyCarryWindows(periodWindows.map((w, i) => {
                    const d = perRso?.get(w.no) || { gross: 0, net: 0 };
                    const state = periodState(w);
                    return { no: w.no, from: w.start, to: w.end, days: w.days, gross: d.gross, net: d.net, ...(state ? { [state]: true } : {}),
                        target: i === periodWindows.length - 1 ? r2(target - baseTarget * (kPeriods - 1)) : baseTarget };
                }), slabsSorted.kitty, { down, up, cutPct: Number(cfg.settings?.kitty_negative_deduct_pct || 0), today });
                total += carried.pay - carried.cut;
                heads.kitty = { target, ...blankTarget('kitty'), actual: r2(carried.gross), net_value: r2(carried.net), achievement_pct: round1(pctOf(carried.gross, target)),
                    slab_down: down, ...(up ? { slab_up: up } : {}), gates: gateNotes, pay: r2(carried.pay), negative_cut: r2(carried.cut), total: r2(carried.pay - carried.cut),
                    negative_basis: 'carry_next_period', carry_dropped: r2(carried.dropped), periods_count: kPeriods, periods: carried.periods };
                const monthNet = Number(kittyNet.get(rk) || 0);
                if (Math.abs(carried.net - monthNet) > 1) heads.kitty.reconcile = { periods_net: r2(carried.net), month_net: r2(monthNet) };
            } else if (kPeriods > 1 && !periodsStale) {
                /* ── K ≥ 2: dynamic periods (owner 2026-07-05). Monthly target ÷ K
                   equal parts (last absorbs paise rounding so Σ = monthly); each
                   window's own GROSS ach% picks from the SAME ladder; the month-
                   level gates demote EVERY window by the same `down`; pay = window
                   NET × rate; a negative window pays 0 + the deduct% cut. */
                const target = Number(tgt.kitty || 0);
                // collection gate only applies if the RSO HAS a collection target
                const { down, up, gateNotes } = gateShift('kitty', (g) => g.gate_metric === 'collection'
                    ? (Number(tgt.collection) > 0 ? pctOf(Number(collAct.get(rk) || 0), Number(tgt.collection)) : null)
                    : storeMetric(gateBranches, g.gate_metric, 'kitty'));
                const baseTarget = r2(target / kPeriods);
                /* Negative-window cut basis (owner 2026-07-31, per month on Set RSO
                   Incentive). 'fixed_pct' = legacy flat %; 'prev_period_slab' = cut
                   at the rate of the nearest EARLIER window that actually PAID —
                   i.e. the slab he already earned gets taken back on the negative.
                   Rules he locked: the paid (gate-shifted) rate, not the raw ladder
                   one · a window that paid ₹0 (zero business / net 0) is NOT an
                   achieved slab, so keep walking back · nothing found (P1 negative,
                   or every earlier window zero/negative) → the admin-set fixed %
                   below · same month only, no carry from the previous month. */
                const fallbackCutPct = Number(cfg.settings?.kitty_negative_deduct_pct || 0);
                const cutOnPrevSlab = cfg.settings?.kitty_negative_basis === 'prev_period_slab';
                let lastPaid = null;   // { no, rate } — windows run in order, so one carry is enough
                let previousSlabUnknown = false;
                let sumGross = 0, sumNet = 0, sumPay = 0, sumCut = 0;
                const periods = periodWindows.map((w, i) => {
                    const pTarget = i === periodWindows.length - 1 ? r2(target - baseTarget * (kPeriods - 1)) : baseTarget;
                    /* Not started and not synced yet: only its target is known,
                       so nothing is worked out for it (as a carry cycle). */
                    if (unstartedNos.has(w.no)) {
                        return { no: w.no, from: w.start, to: w.end, days: w.days, target: pTarget, actual: 0, net_value: 0,
                            achievement_pct: 0, slab_rate: null, pay: 0, negative_cut: 0, not_started: true, total: 0 };
                    }
                    const d = perRso?.get(w.no) || { gross: 0, net: 0 };
                    const state = periodState(w) || (cutOnPrevSlab && previousSlabUnknown && d.net < 0 ? 'sync_pending' : null);
                    if (state) {
                        if (state === 'sync_pending') previousSlabUnknown = true;
                        return uncalculatedKittyPeriod({ no: w.no, from: w.start, to: w.end, days: w.days, target: pTarget }, state);
                    }
                    const pAch = pctOf(d.gross, pTarget);
                    let pPay = 0, pCut = 0, pRate = null, cutRate = null, cutFrom = null;
                    if (d.net < 0) {
                        const usePrev = cutOnPrevSlab && lastPaid;
                        cutRate = usePrev ? lastPaid.rate : fallbackCutPct;
                        if (usePrev) cutFrom = lastPaid.no;
                        pCut = Math.abs(d.net) * cutRate / 100;
                    } else {
                        const idx = pickIdx(slabsSorted.kitty, pAch);
                        const slab = slabsSorted.kitty[Math.min(slabsSorted.kitty.length - 1, Math.max(0, idx - down + up))] || slabsSorted.kitty[0];
                        pRate = Math.max(0, Number(slab?.rate || 0));   // floored — a slab can never pay negative
                        pPay = d.net * pRate / 100;
                        if (pPay > 0) {
                            lastPaid = { no: w.no, rate: pRate };   // ₹0 window carries no slab forward
                            previousSlabUnknown = false;
                        }
                    }
                    sumGross += d.gross; sumNet += d.net; sumPay += pPay; sumCut += pCut;
                    return { no: w.no, from: w.start, to: w.end, days: w.days, target: pTarget, actual: r2(d.gross),
                        net_value: r2(d.net), achievement_pct: round1(pAch), slab_rate: pRate, pay: r2(pPay),
                        negative_cut: r2(pCut), ...(d.net < 0 ? { cut_rate: cutRate, ...(cutFrom ? { cut_from_period: cutFrom } : {}) } : {}),
                        total: r2(pPay - pCut) };
                });
                total += sumPay - sumCut;
                heads.kitty = { target, ...blankTarget('kitty'), actual: r2(sumGross), net_value: r2(sumNet), achievement_pct: round1(pctOf(sumGross, target)),
                    slab_down: down, ...(up ? { slab_up: up } : {}), gates: gateNotes, pay: r2(sumPay), negative_cut: r2(sumCut), total: r2(sumPay - sumCut),
                    periods_count: kPeriods, periods };
                /* Self-check: Σ window NET should equal the month table's NET (the
                   SP is date-range aggregated — if premature values don't split
                   cleanly by window, this surfaces it instead of hiding it). */
                const monthNet = Number(kittyNet.get(rk) || 0);
                if (Math.abs(sumNet - monthNet) > 1) heads.kitty.reconcile = { periods_net: r2(sumNet), month_net: r2(monthNet) };
            } else {
            const target = Number(tgt.kitty || 0);
            const net = Number(kittyNet.get(rk) || 0);            // payout base (net of pre-matured)
            const gross = Number(kittyGross.byRso.get(rk) || 0);  // slab basis = dashboard achievement
            const ach = pctOf(gross, target);                    // GROSS ach % → drives slab (matches dashboard)
            let kittyPay = 0, negCut = 0, down = 0, up = 0; let gateNotes = [];
            if (net < 0) {
                /* On "Carry to next cycle, cut on last" (owner 16-Oct-2026,
                   09:05) the month is one cycle here (K = 1, or the monthly
                   fallback while the windows resync), and that cycle is the
                   last: a negative month is cut at the Deduct % exactly as
                   fixed_pct cuts it, and nothing crosses a month. That one
                   cycle starts on the 1st, so it has started once the month
                   has any figure: `today` is not read here. */
                negCut = Math.abs(net) * Number(cfg.settings?.kitty_negative_deduct_pct || 0) / 100;
            } else {
                const idx = pickIdx(slabsSorted.kitty, ach);
                // collection gate only applies if the RSO HAS a collection target
                const shift = gateShift('kitty', (g) => g.gate_metric === 'collection'
                    ? (Number(tgt.collection) > 0 ? pctOf(Number(collAct.get(rk) || 0), Number(tgt.collection)) : null)
                    : storeMetric(gateBranches, g.gate_metric, 'kitty'));
                down = shift.down; up = shift.up; gateNotes = shift.gateNotes;
                const slab = slabsSorted.kitty[Math.min(slabsSorted.kitty.length - 1, Math.max(0, idx - down + up))] || slabsSorted.kitty[0];
                kittyPay = net * Math.max(0, Number(slab?.rate || 0)) / 100;   // floor = identity for valid (≥0) rates — negative-leak rule
            }
            total += kittyPay - negCut;
            heads.kitty = { target, ...blankTarget('kitty'), actual: r2(gross), net_value: r2(net), achievement_pct: round1(ach), slab_down: down, ...(up ? { slab_up: up } : {}), gates: gateNotes, pay: r2(kittyPay), negative_cut: r2(negCut), total: r2(kittyPay - negCut),
                ...(kittyCarry ? { negative_basis: 'carry_next_period' } : {}) };
            if (kPeriods > 1 && periodsStale) heads.kitty.periods_stale = true;   // period data resyncing → monthly fallback shown
            }
            const kitty = heads.kitty;
            if (kitty.periods?.some(w => w.sync_pending)) {
                kitty.periods_pending = true;
                delete kitty.reconcile;   // a partial sum cannot reconcile to a monthly total yet
            }
            if (kitty.periods?.some(w => w.not_trading) && kitty.periods.every(w => w.not_trading || w.not_started)) {
                kitty.not_trading = true;
            }
            if ((kitty.periods_pending || kitty.not_trading) && !kitty.periods.some(w => !w.sync_pending && !w.not_started && !w.not_trading)) {
                Object.assign(kitty, { actual: null, net_value: null, achievement_pct: null, pay: null, negative_cut: null, total: null });
            }
        }

        if (slabsSorted.collection?.length && Number(tgt.collection) > 0) {   // only RSOs WITH a collection target
            const target = Number(tgt.collection);
            const actual = Number(collAct.get(rk) || 0);
            const ach = pctOf(actual, target);
            const idx = pickIdx(slabsSorted.collection, ach);
            const slab = idx >= 0 ? slabsSorted.collection[idx] : null;     // below lowest slab (e.g. <90%) → no incentive
            const pay = !slab ? 0 : (slab.rate_type === 'flat' ? Number(slab.rate || 0) : actual * Number(slab.rate || 0) / 100);
            total += pay;
            heads.collection = { target, actual, achievement_pct: round1(ach), pay: r2(pay), total: r2(pay) };
        }

        if (billRule) {
            /* Owner 9-Oct-2026: a head like any other, so it joins the base
               incentive here and is scaled by the scorecard payout % below.
               Every RSO of the month carries it, a ₹0 one included: "no
               qualifying bill" is then a statement, not a missing line. The
               bills are the ones this RSO has a part in, each shared equally
               between the RSOs who sold on it (kittyBillShares). The
               showroom shown is the branch's own code where the bill's rows
               resolved to a branch, else the code those rows carry (its sale
               lines; by upsell, the showroom code of the bill's unique id,
               which unresolved payment rows and sale lines share). */
            const head = kittyBillHead(billsByRso.get(rk) || [], billRule,
                (bill) => maps.branchById.get(Number(bill.branch_id))?.code ?? bill.code);
            total += head.total;
            heads.kitty_bill = head;
        }

        captureWhatIf(rk, { tgt, sp, gateBranches, worked, branchId, pb, heads });   // owner 22-Oct-2026: the what-if's inputs, never on the row
        return { rso_key: rk, emp_code: s.emp_code, name: s.rso_name, branch_code: branchCode, branch_id: branchId, total: r2(total), heads,
            ...(worked ? { showrooms: worked.map(({ code, from, to }) => ({ code, from, to })) } : {}) };
    });

    /* Phase-3 SCORING: attach each RSO's scorecard + apply payout% to the
       incentive (owner: scored final = base incentive × payout%). base_incentive
       keeps the pre-scoring ₹; total becomes the scored payable.
       A THROWN read means "the scorecard could not be read", NOT "the scorecard
       says 100%". Swallowing it paid — and finalized — the full un-scored
       rupees with nothing on screen to say so. An EMPTY scoring config is a
       different fact and is left exactly as it was: it yields payout 100%, so a
       month with no scorecard keeps paying and keeps finalizing. */
    let scoringMap = new Map();
    let scoringUnavailable = false;
    let scoringFailedSources = null;   // batch 19: WHICH source could not be read, when known
    try { scoringMap = await computeRsoScoring({ month, user: su, workedIn: spread }); }
    catch (e) { scoringUnavailable = true; scoringFailedSources = e?.failedSources ?? null; console.warn('[scoring] unavailable:', e.message); }
    for (const r of rows) {
        r.base_incentive = r.total;
        if (scoringUnavailable) {
            /* The scored payable is unknown, so none is shown: the pre-scoring
               ₹ stays on base_incentive and total is null — never ₹0, and never
               the un-scored figure dressed up as the amount to pay. */
            r.scoring_unavailable = true;
            r.scoring = scoringFailedSources ? { unavailable: true, failed_sources: scoringFailedSources } : { unavailable: true };
            r.total = null;
            continue;
        }
        const sc = scoringMap.get(r.rso_key);
        if (sc && !sc.skipped) {
            r.scoring = { total_score_pct: sc.total_score_pct, payout_pct: sc.payout_pct, params: sc.params };
            r.payout_pct = sc.payout_pct;
            r.total = scoredTotal(r.base_incentive, sc.payout_pct);
            if (r.base_incentive < 0) r.scoring.payout_rate_applied = false;   // negative kept in full
        } else if (sc && sc.skipped) {
            r.scoring = { skipped: true };               // showroom off → no scoring multiplier
        }
    }

    /* Role scope: a plain 'user' sees ONLY their own row (BM/manager already
       scoped to their branch via getRsoSaved; admins see all). */
    let scoped = rows;
    /* Saved RSO targets of people who were not RSOs when the month ended: not
       paid here (their role's own payout pays them), named so nobody vanishes
       from this page without a reason. */
    let notRso = saved.not_rso || [];
    if (user?.role === 'user') {
        const own = keyFromEmpCode(user?.emp_code);
        scoped = own ? rows.filter((r) => r.rso_key === own) : [];
        notRso = own ? notRso.filter((r) => r.rso_key === own) : [];
    }
    /* Owner 22-Oct-2026: each row's what-if (row.what_if), on a live payout
       whose scorecard was read, for every viewer of the row (11:05:
       "Everyone, RSO too"). Worked out on the rows this viewer is sent, after
       the role scope above, so an RSO login is given its own row's only.
       Every figure above is final by now and none is changed; a row whose
       figures the what-if cannot reproduce to the paisa gets none
       (incentiveWhatIf.js). */
    if (!scoringUnavailable && whatIf) {
        const scoreInputs = scoringWhatIfInputs.get(scoringMap) ?? null;
        attachRsoWhatIf({ rows: scoped, inputs: whatIfInputs, captureError: whatIfCaptureError, scoreOf: (r) => scoringMap.get(r.rso_key),
            tiers: scoringTiers.get(scoringMap) ?? null, scoreInputsOf: (r) => scoreInputs?.get(r.rso_key) ?? null,
            month: normMonth(month).slice(0, 7), today, primitives: WHAT_IF_PRIMITIVES });
    }
    scoped.sort((a, b) => (b.total ?? 0) - (a.total ?? 0));
    return { month: normMonth(month).slice(0, 7), scheme: cfg.scheme || null, locked: cfg.locked, tagThreshold, not_rso: notRso,
        /* Owner 9-Oct-2026 ("Dono kar do"): a month whose own plan is not
           saved is worked out on last month's plan (or the template) and
           says which, for the page's note; finalizeIncentive refuses it. A
           saved month carries no such key: its result is what it always was. */
        ...(cfg.source !== 'saved' ? { plan_source: cfg.source } : {}),
        grandTotal: scoringUnavailable ? null : r2(scoped.reduce((a, r) => a + r.total, 0)),
        ...(scoringUnavailable
            ? { scoring_unavailable: true, ...(scoringFailedSources ? { scoring_failed_sources: scoringFailedSources } : {}),
                base_grand_total: r2(scoped.reduce((a, r) => a + (Number(r.base_incentive) || 0), 0)) }
            : {}),
        rows: scoped };
};

/** The RSO finalized payout snapshot as audited: the run stamp on the
 *  settings row and every snapshot row with its breakdown. */
const readRsoPayoutState = async (client, schemeId, periodMonth, { lock = false } = {}) => {
    const locking = lockClause(lock);
    const run = await client.query(
        `SELECT finalized_at, finalized_by, grand_total FROM targets.incentive_settings WHERE scheme_id=$1${locking}`, [schemeId]);
    const payouts = await client.query(
        `SELECT rso_key, emp_code, rso_name, branch_id, branch_code, total, breakdown FROM targets.incentive_payouts
          WHERE scheme_id=$1 ORDER BY rso_key${locking}`, [schemeId]);
    const stamp = run.rows[0];
    return {
        period_month: periodMonth, part: 'rso_payout_snapshot',
        run: stamp && stamp.finalized_at != null ? stamp : null,
        payouts: payouts.rows,
    };
};

/* Owner 9-Oct-2026 ("Dono kar do"): Finalize needs the month's OWN saved
   plan. Until it is saved the month is worked out on last month's plan (or
   the template): right for a live estimate, wrong to freeze as the month-end
   payout with nothing on screen to say whose plan it was. */
const planNotSaved = (source) => httpError(409,
    `Save this month's plan on Set RSO Incentive before finalizing. It is still worked out on ${source === 'last_month' ? 'last month\'s plan' : 'the built-in template'}.`,
    { code: 'INCENTIVE_PLAN_NOT_SAVED' });

/** Finalize the month's incentive: compute (all RSOs) + snapshot to
 *  targets.incentive_payouts + stamp finalized_at. Admin-only (route-guarded).
 *  Works even when locked — finalizing a closed month is the whole point.
 *  Refused (409 INCENTIVE_PLAN_NOT_SAVED) while the month's own plan is not
 *  saved, a first Finalize and a Re-finalize alike. */
export const finalizeIncentive = async ({ month, user, reason = null, sourceRef = null }) => {
    const periodMonth = normMonth(month).slice(0, 7);
    const why = optionalChangeReason(reason);
    await ensureIncentive();
    /* Refused first: before the month's scheme row is ensured, before anything
       is computed, and so before the bare settings row below can be written. */
    const plan = await getIncentiveConfig({ month });
    if (plan.source !== 'saved') throw planNotSaved(plan.source);
    const scheme = await ensureScheme(month, user);
    const computed = await computeIncentive({ month, user: { role: 'super_admin' }, whatIf: false });   // all RSOs, unscoped; a snapshot never stores the what-if
    /* computeIncentive reads the plan again. Should a save have emptied it in
       between, what was computed is not the month's own plan either. */
    if (computed.plan_source) throw planNotSaved(computed.plan_source);
    if (computed.rows.some(row => row.heads?.kitty?.periods_pending || row.heads?.kitty?.periods_stale)) {
        throw httpError(409, 'Kitty period data is still syncing. Finalize after all started Kitty periods are available.',
            { code: 'KITTY_PERIODS_INCOMPLETE' });
    }
    refuseIfScoringUnavailable(computed);
    const cols = 8;
    const ph = [], vals = [];
    computed.rows.forEach((r, i) => {
        const b = i * cols;
        ph.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8})`);
        vals.push(scheme.id, r.rso_key, r.emp_code ?? null, r.name ?? null, r.branch_id ?? null, r.branch_code ?? null, r.total, packPayoutBreakdown(r));
    });
    /* Surface a loud signal when a re-finalize lands a different grand total
       than the stored run (e.g. data/config moved since) — admin sees it. */
    const prevRun = await pool.query('SELECT grand_total FROM targets.incentive_settings WHERE scheme_id=$1', [scheme.id]);
    const previousGrandTotal = prevRun.rows[0]?.grand_total == null ? null : Number(prevRun.rows[0].grand_total);
    let broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockConfig(client, 'targets.rso_payout', scheme.id);
        const before = await readRsoPayoutState(client, scheme.id, periodMonth, { lock: true });
        await client.query('DELETE FROM targets.incentive_payouts WHERE scheme_id=$1', [scheme.id]);
        if (ph.length) {
            await client.query(
                `INSERT INTO targets.incentive_payouts (scheme_id, rso_key, emp_code, rso_name, branch_id, branch_code, total, breakdown) VALUES ${ph.join(',')}`, vals);
        }
        await client.query('INSERT INTO targets.incentive_settings (scheme_id) VALUES ($1) ON CONFLICT (scheme_id) DO NOTHING', [scheme.id]);
        await client.query('UPDATE targets.incentive_settings SET finalized_at = NOW(), finalized_by = $2, grand_total = $3 WHERE scheme_id = $1',
            [scheme.id, user?.email || user?.name || 'admin', computed.grandTotal]);
        await writeTargetsChange(client, {
            entityType: 'incentive_config', schemeId: scheme.id, action: 'finalize', user, before,
            after: await readRsoPayoutState(client, scheme.id, periodMonth),
            reason: why, sourceRef,
        });
        await client.query('COMMIT');
    } catch (e) {
        broken = await rollback(client);   // a connection that could not roll back is discarded (W1-08)
        throw e;
    } finally {
        client.release(broken);
    }
    const changed = previousGrandTotal != null && Math.abs(previousGrandTotal - computed.grandTotal) > 0.5;
    return { finalized: true, count: computed.rows.length, grandTotal: computed.grandTotal, previousGrandTotal, grandTotalChanged: changed };
};

const UNFINALIZE_PLAN_MISSING = 'Save this month\'s plan on Set RSO Incentive before undoing its finalize: '
    + 'without its own plan the month could not be finalized again. Nothing was changed: the month stays finalized.';

/** Undo the RSO finalize (Super admin, reason required; owner 16-Oct-2026,
 *  see runUnfinalize): the incentive_payouts rows go and the stamp on the
 *  settings row is cleared. The settings row itself stays: it holds the
 *  month's plan settings. With grand_total cleared, the next Finalize has
 *  no previous total, as a first one.
 *  Refused (409 INCENTIVE_PLAN_NOT_SAVED) while the month has no plan of
 *  its own: Finalize refuses such a month (planNotSaved), so the undone
 *  month could never be frozen again, and its paid figures would be
 *  replaced by last month's plan or the template. A month finalized before
 *  the 9-Oct-2026 rule can have only a settings row. The snapshot stays
 *  until the plan is saved (owner 16-Oct-2026, review). */
export const unfinalizeIncentive = async ({ month, user, reason = null, sourceRef = null }) => {
    requireUnfinalizer(user);
    const periodMonth = normMonth(month).slice(0, 7);
    const why = requireChangeReason(reason, 'undo this finalize');
    await ensureIncentive();
    const scheme = await getScheme(month);
    if (!scheme) throw notFinalized('rso');   // no month row: nothing was ever finalized
    return runUnfinalize({
        lockKey: 'targets.rso_payout', schemeId: scheme.id, staffClass: 'rso', user, why, sourceRef,
        readState: (client, options) => readRsoPayoutState(client, scheme.id, periodMonth, options),
        /* getIncentiveConfig's own test for 'saved' (a list row of the month's
           own, planHasRows), read in this transaction once the stamp is found. */
        refuse: async (client) => {
            if (!(await loadIncentiveFor(scheme.id, client)).hasRows) throw httpError(409, UNFINALIZE_PLAN_MISSING, { code: 'INCENTIVE_PLAN_NOT_SAVED' });
        },
        remove: async (client) => {
            await client.query('DELETE FROM targets.incentive_payouts WHERE scheme_id=$1', [scheme.id]);
            await client.query('UPDATE targets.incentive_settings SET finalized_at = NULL, finalized_by = NULL, grand_total = NULL WHERE scheme_id = $1',
                [scheme.id]);
        },
    });
};

/** Payout for the page: the saved (finalized) snapshot if it exists and the
 *  caller didn't ask for live — else a live computation. Both role-scoped. */
/* `whatIf` (owner 22-Oct-2026): false leaves row.what_if out of a live payout
   (computeIncentive). The route does not pass it today, so every live payout
   carries it; it is here so the page can fetch the list without it and the
   what-if only when a row is opened or the Excel is built. */
export const loadIncentivePayout = async ({ month, user, live = false, whatIf = true }) => {
    await ensureIncentive();
    const scheme = await getScheme(month);
    const stampOf = async () => {
        const s = await pool.query('SELECT finalized_at FROM targets.incentive_settings WHERE scheme_id=$1', [scheme.id]);
        return s.rows[0]?.finalized_at || null;
    };
    let finalizedAt = scheme ? await stampOf() : null;
    let snapshot = null;
    if (scheme && finalizedAt && !live) {
        ({ rows: snapshot } = await pool.query(
            'SELECT rso_key, emp_code, rso_name, branch_id, branch_code, total, breakdown FROM targets.incentive_payouts WHERE scheme_id=$1', [scheme.id]));
        /* An undo that commits between the two reads: see loadStaffPayout. */
        if (!snapshot.length) finalizedAt = await stampOf();
    }
    if (snapshot && finalizedAt) {
        let mapped = snapshot.map((r) => ({
            rso_key: r.rso_key, emp_code: r.emp_code, name: r.rso_name, branch_code: r.branch_code, branch_id: r.branch_id,
            total: Number(r.total), ...unpackPayoutBreakdown(r.breakdown),
        }));
        if (user?.role === 'user') {                                   // own row only (by emp code, any branch)
            const own = keyFromEmpCode(user?.emp_code);
            mapped = own ? mapped.filter((r) => r.rso_key === own) : [];
        } else if (!seesAllBranches(user)) {                           // BM/manager → their branch (same as live)
            /* Showroom scope only: a frozen snapshot is never re-judged by today's roles. */
            const { salaries } = await getRsoSaved({ month, user, byRole: false });
            const allowed = new Set(salaries.map((s) => s.rso_key));
            mapped = mapped.filter((r) => allowed.has(r.rso_key));
        }
        mapped.sort((a, b) => b.total - a.total);
        return { month: normMonth(month).slice(0, 7), scheme, locked: scheme.status === 'locked', finalized: true, finalized_at: finalizedAt, grandTotal: r2(mapped.reduce((a, r) => a + r.total, 0)), rows: mapped };
    }
    /* computed_at: when this live estimate was computed, so the page states the
       engine's own time rather than when the browser last fetched it. */
    const liveData = await computeIncentive({ month, user, whatIf });
    return { ...liveData, finalized: false, finalized_at: finalizedAt, computed_at: new Date().toISOString() };
};
