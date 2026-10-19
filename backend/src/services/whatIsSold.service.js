/*
 * What Is Sold — next-day replenishment queue.
 *
 * The source sales feed is mutable (closed dates are refreshed by replacing
 * rows), so eligibility is always recomputed from sales.transactions while
 * workflow transitions are retained as immutable snapshots in
 * sales.replenishment_action_log.
 */

import crypto from 'node:crypto';
import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { ensureSchema } from './salesStorage.service.js';
import { appendReportInfoSheet } from '../utils/exportMeta.js';
import {
    attachReplacementFailureItems,
    createAndSendReplacementOrderTx,
    notifyReplacementOrderSent,
    previewReplacementOrderCapacityTx,
} from './vendorOrder.service.js';
import {
    lockCapacityTx, beginOrderRequestTx, finishOrderBatchRequestTx, authorizeStockBranchTx, recordCapacityRejection,
    autoMapReplacementCodesTx,
} from './orderCapacity.service.js';

export const ELIGIBILITY_RULES = Object.freeze({
    'diamond-jewellery': Object.freeze({ minAge: 0, maxAge: 90, minAgeInHo: 0, maxAgeInHo: 90 }),
    pjws: Object.freeze({ minAge: 0, maxAge: 120, minAgeInHo: 0, maxAgeInHo: 120, includesAntique: true }),
});

const CATEGORY_LABELS = Object.freeze({
    'diamond-jewellery': 'Diamond Jewellery',
    pjws: 'PJWS Jewellery',
});
const PORTAL_ORDER_STATUS_LABELS = Object.freeze({
    draft_cart: 'Draft',
    /* Replacement orders are raised by inventory and go out directly, so they
       never enter approval — these two are cheap defence against a raw slug
       leaking into a chip if that ever changes. */
    pending_approval: 'Pending Approval',
    rejected_by_approver: 'Rejected',
    sent_to_vendor: 'Sent to Vendor',
    confirmed_by_vendor: 'Confirmed by Vendor',
    /* Owner decision (seventh batch): a vendor marks a confirmed order as
       dispatched; the pieces are in transit until received and completed. */
    dispatched: 'Dispatched by Vendor',
    rejected_by_vendor: 'Rejected by Vendor',
    cancelled_by_manager: 'Cancelled',
    completed: 'Completed',
});

const QUEUE_STATUS_SET = new Set([
    'ready', 'blocked', 'sent', 'confirmed', 'dispatched', 'rejected', 'cancelled',
    'completed', 'manual_ordered', 'skipped',
]);
const STATUS_SET = new Set([
    'open', 'pending', 'ordered', 'skipped', 'attention', 'all', ...QUEUE_STATUS_SET,
]);
const ACTION_SET = new Set(['pending', 'skipped']);
const SOURCE_VENDOR_SYSTEM = 'sales.transactions';
const SORT_SQL = Object.freeze({
    vendor:          'UPPER(COALESCE(vendor_name, \'\')) ASC, UPPER(branch_code) ASC, UPPER(tag_id) ASC',
    showroom:        'UPPER(COALESCE(showroom_name, branch_code)) ASC, UPPER(COALESCE(vendor_name, \'\')) ASC, UPPER(tag_id) ASC',
    branch:          'UPPER(COALESCE(showroom_name, branch_code)) ASC, UPPER(COALESCE(vendor_name, \'\')) ASC, UPPER(tag_id) ASC',
    sale_date_desc:  'source_sale_date DESC, UPPER(COALESCE(vendor_name, \'\')) ASC, UPPER(tag_id) ASC',
    date_desc:       'source_sale_date DESC, UPPER(COALESCE(vendor_name, \'\')) ASC, UPPER(tag_id) ASC',
    sale_date_asc:   'source_sale_date ASC, UPPER(COALESCE(vendor_name, \'\')) ASC, UPPER(tag_id) ASC',
    date_asc:        'source_sale_date ASC, UPPER(COALESCE(vendor_name, \'\')) ASC, UPPER(tag_id) ASC',
    age_desc:        'age DESC NULLS LAST, age_in_ho DESC NULLS LAST, source_sale_date DESC',
    age_asc:         'age ASC NULLS LAST, age_in_ho ASC NULLS LAST, source_sale_date DESC',
    ho_age_desc:     'age_in_ho DESC NULLS LAST, age DESC NULLS LAST, source_sale_date DESC',
    age_in_ho_desc:  'age_in_ho DESC NULLS LAST, age DESC NULLS LAST, source_sale_date DESC',
    ho_age_asc:      'age_in_ho ASC NULLS LAST, age ASC NULLS LAST, source_sale_date DESC',
    age_in_ho_asc:   'age_in_ho ASC NULLS LAST, age ASC NULLS LAST, source_sale_date DESC',
});

const errorWith = (status, message, code, extra = {}) => {
    const err = new Error(message);
    err.status = status;
    if (code) err.code = code;
    Object.assign(err, extra);
    return err;
};

const ymdPattern = /^\d{4}-\d{2}-\d{2}$/;

export const isRealYmd = (value) => {
    const text = String(value || '');
    if (!ymdPattern.test(text)) return false;
    const [year, month, day] = text.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year
        && date.getUTCMonth() + 1 === month
        && date.getUTCDate() === day;
};

const addDaysYmd = (value, days) => {
    const [year, month, day] = String(value).split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day) + days * 86_400_000);
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
};

export const todayIst = (now = new Date()) => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
}).format(now);

export const yesterdayIst = (now = new Date()) => addDaysYmd(todayIst(now), -1);

const cleanOptional = (value, maxLength, field) => {
    if (value === null || value === undefined) return null;
    const text = String(value).trim();
    if (!text) return null;
    if (text.length > maxLength) {
        throw errorWith(400, `${field} is too long.`, 'INVALID_INPUT');
    }
    return text;
};

export const isEligiblePiece = ({ category, age, ageInHo }) => {
    const rule = ELIGIBILITY_RULES[category];
    if (age === null || age === undefined || age === ''
        || ageInHo === null || ageInHo === undefined || ageInHo === '') return false;
    const normalizedAge = Number(age);
    const normalizedHoAge = Number(ageInHo);
    return Boolean(rule)
        && Number.isInteger(normalizedAge)
        && Number.isInteger(normalizedHoAge)
        && normalizedAge >= rule.minAge
        && normalizedHoAge >= rule.minAgeInHo
        && normalizedAge <= rule.maxAge
        && normalizedHoAge <= rule.maxAgeInHo;
};

export const normalizeWhatIsSoldFilters = (raw = {}, now = new Date()) => {
    const latestClosedDate = yesterdayIst(now);
    const from = String(raw.from ?? raw.fromDate ?? latestClosedDate).trim();
    const to = String(raw.to ?? raw.toDate ?? latestClosedDate).trim();
    if (!isRealYmd(from) || !isRealYmd(to)) {
        throw errorWith(400, 'from and to must be real dates in YYYY-MM-DD format.', 'INVALID_DATE_RANGE');
    }
    if (from > to) {
        throw errorWith(400, 'from cannot be after to.', 'INVALID_DATE_RANGE');
    }
    if (to > latestClosedDate) {
        throw errorWith(400, `to cannot be later than ${latestClosedDate}.`, 'OPEN_DATE_NOT_ALLOWED');
    }

    const categoryRaw = String(raw.category || 'all').trim().toLowerCase();
    const category = categoryRaw === 'all' || categoryRaw === '' ? null : categoryRaw;
    if (category && !Object.hasOwn(ELIGIBILITY_RULES, category)) {
        throw errorWith(400, 'category must be diamond-jewellery, pjws, or all.', 'INVALID_FILTER');
    }

    const requestedStatus = String(raw.status || 'open').trim().toLowerCase();
    const status = requestedStatus === 'pending' ? 'open' : requestedStatus;
    if (!STATUS_SET.has(status)) {
        throw errorWith(400, 'status must be open, a queue state, ordered, skipped, attention, or all.', 'INVALID_FILTER');
    }

    const sortByRaw = String(raw.sortBy || 'vendor').trim().toLowerCase();
    const sortBy = Object.hasOwn(SORT_SQL, sortByRaw) ? sortByRaw : 'vendor';
    const page = Math.max(1, Number.parseInt(raw.page, 10) || 1);
    const perPage = PAGINATION_PAGE_SIZE;

    return {
        from,
        to,
        category,
        branch: cleanOptional(raw.branch ?? raw.showroom, 80, 'branch')?.toUpperCase() || null,
        vendor: cleanOptional(raw.vendor, 240, 'vendor'),
        status,
        q: cleanOptional(raw.q, 200, 'q') || '',
        sortBy,
        page,
        perPage,
        latestClosedDate,
    };
};

const ELIGIBLE_CTES = `
WITH tag_day AS MATERIALIZED (
    SELECT UPPER(BTRIM(t.tagid)) AS normalized_tag_id,
           t.sale_date,
           SUM(COALESCE(t.qty, 0))::int AS net_qty
      FROM sales.transactions t
     WHERE t.tagid IS NOT NULL
       AND BTRIM(t.tagid) <> ''
     GROUP BY UPPER(BTRIM(t.tagid)), t.sale_date
),
latest_day AS (
    SELECT DISTINCT ON (normalized_tag_id)
           normalized_tag_id, sale_date, net_qty
      FROM tag_day
     WHERE net_qty <> 0
     ORDER BY normalized_tag_id, sale_date DESC
),
ranked_current_sales AS (
    SELECT t.*,
           ld.normalized_tag_id,
           ROW_NUMBER() OVER (
               PARTITION BY ld.normalized_tag_id
               ORDER BY t.synced_at DESC,
                        UPPER(BTRIM(t.code)) ASC,
                        BTRIM(t.invno) ASC,
                        BTRIM(t.tagid) ASC
           ) AS source_rank
      FROM latest_day ld
      JOIN sales.transactions t
        ON t.sale_date = ld.sale_date
       AND UPPER(BTRIM(t.tagid)) = ld.normalized_tag_id
     WHERE ld.net_qty > 0
       AND t.qty > 0
),
current_sales AS (
    SELECT *
      FROM ranked_current_sales
     WHERE source_rank = 1
),
eligible AS (
    SELECT s.sale_date AS source_sale_date,
           CASE
               WHEN a.action_status IN ('ordered', 'skipped') THEN COALESCE(a.source_branch_id, s._branch_id)
               ELSE s._branch_id
           END AS branch_id,
           UPPER(BTRIM(s.code)) AS branch_code,
           CASE
               WHEN a.action_status IN ('ordered', 'skipped')
                   THEN COALESCE(NULLIF(BTRIM(a.showroom_name), ''), NULLIF(BTRIM(b.name), ''), NULLIF(BTRIM(b.location), ''), UPPER(BTRIM(s.code)))
               ELSE COALESCE(NULLIF(BTRIM(b.name), ''), NULLIF(BTRIM(b.location), ''), UPPER(BTRIM(s.code)))
           END AS showroom_name,
           s._main_category AS category,
           CASE
               WHEN a.action_status IN ('ordered', 'skipped') THEN COALESCE(NULLIF(BTRIM(a.product_name), ''), NULLIF(BTRIM(s.cat), ''))
               ELSE NULLIF(BTRIM(s.cat), '')
           END AS product_name,
           CASE
               WHEN a.action_status IN ('ordered', 'skipped') THEN COALESCE(NULLIF(BTRIM(a.vendor_name), ''), NULLIF(BTRIM(s.vendorname), ''))
               ELSE NULLIF(BTRIM(s.vendorname), '')
           END AS vendor_name,
           BTRIM(s.invno) AS invoice_no,
           BTRIM(s.tagid) AS tag_id,
           CASE
               WHEN a.action_status IN ('ordered', 'skipped') THEN COALESCE(NULLIF(BTRIM(a.vendor_tag_id), ''), NULLIF(BTRIM(s.vendortagno), ''))
               ELSE NULLIF(BTRIM(s.vendortagno), '')
           END AS vendor_tag_id,
           CASE WHEN a.action_status IN ('ordered', 'skipped') THEN COALESCE(a.net_weight, s.nw) ELSE s.nw END AS net_weight,
           CASE WHEN a.action_status IN ('ordered', 'skipped') THEN COALESCE(a.gross_weight, s.gw) ELSE s.gw END AS gross_weight,
           CASE WHEN a.action_status IN ('ordered', 'skipped') THEN COALESCE(a.diamond_carat, s.dmdwt) ELSE s.dmdwt END AS diamond_carat,
           CASE WHEN a.action_status IN ('ordered', 'skipped') THEN COALESCE(a.age, s.age) ELSE s.age END AS age,
           CASE WHEN a.action_status IN ('ordered', 'skipped') THEN COALESCE(a.age_in_ho, s.age_in_ho) ELSE s.age_in_ho END AS age_in_ho,
           s.normalized_tag_id,
           COALESCE(a.action_status, 'pending') AS workflow_status,
           FALSE AS attention,
           NULL::text AS attention_reason,
           a.order_reference,
           a.skip_reason,
           a.note,
           a.actor_name,
           a.actor_role,
           a.acted_at,
           a.batch_id,
           a.portal_vendor_id AS portal_vendor_id_snapshot,
           a.portal_vendor_name AS portal_vendor_name_snapshot,
           a.vendor_order_id,
           a.vendor_order_no AS vendor_order_no_snapshot,
           a.portal_sent_at AS portal_sent_at_snapshot,
           a.vendor_instructions AS vendor_instructions_snapshot,
           TRUE AS current_eligible
      FROM current_sales s
      -- HISTORICAL: names the showroom that recorded this sale; not a roster read.
      LEFT JOIN core.branches b ON b.id = s._branch_id
      LEFT JOIN sales.replenishment_action_log a
        ON a.source_sale_date = s.sale_date
       AND a.source_branch_code = UPPER(BTRIM(s.code))
       AND a.source_invoice_no = BTRIM(s.invno)
       AND a.normalized_tag_id = s.normalized_tag_id
       AND a.is_current
     WHERE s.sale_date BETWEEN $1::date AND $2::date
       AND (
            (s._main_category = 'diamond-jewellery'
             AND s.age BETWEEN 0 AND 90
             AND s.age_in_ho BETWEEN 0 AND 90)
         OR (s._main_category = 'pjws'
             AND s.age BETWEEN 0 AND 120
             AND s.age_in_ho BETWEEN 0 AND 120)
       )
)
`;

const RESOLVED_WORK_ITEM_CTES = `${ELIGIBLE_CTES},
closed_snapshots AS (
    SELECT a.source_sale_date,
           COALESCE(a.source_branch_id, b.id) AS branch_id,
           a.source_branch_code AS branch_code,
           COALESCE(NULLIF(BTRIM(a.showroom_name), ''), NULLIF(BTRIM(b.name), ''), NULLIF(BTRIM(b.location), ''), a.source_branch_code) AS showroom_name,
           a.category,
           a.product_name,
           a.vendor_name,
           a.source_invoice_no AS invoice_no,
           a.source_tag_id AS tag_id,
           a.vendor_tag_id,
           a.net_weight,
           a.gross_weight,
           a.diamond_carat,
           a.age,
           a.age_in_ho,
           a.normalized_tag_id,
           a.action_status AS workflow_status,
           (a.action_status = 'ordered' AND EXISTS (
               SELECT 1
                 FROM tag_day td
                WHERE td.normalized_tag_id = a.normalized_tag_id
                  AND (
                       (td.sale_date = a.source_sale_date AND td.net_qty <= 0)
                    OR (td.sale_date > a.source_sale_date AND td.net_qty < 0)
                  )
           )) AS attention,
           CASE
               WHEN a.action_status = 'ordered' AND EXISTS (
                   SELECT 1
                     FROM tag_day td
                    WHERE td.normalized_tag_id = a.normalized_tag_id
                      AND (
                           (td.sale_date = a.source_sale_date AND td.net_qty <= 0)
                        OR (td.sale_date > a.source_sale_date AND td.net_qty < 0)
                      )
               ) THEN 'Returned after order'
               ELSE NULL
           END AS attention_reason,
           a.order_reference,
           a.skip_reason,
           a.note,
           a.actor_name,
           a.actor_role,
           a.acted_at,
           a.batch_id,
           a.portal_vendor_id AS portal_vendor_id_snapshot,
           a.portal_vendor_name AS portal_vendor_name_snapshot,
           a.vendor_order_id,
           a.vendor_order_no AS vendor_order_no_snapshot,
           a.portal_sent_at AS portal_sent_at_snapshot,
           a.vendor_instructions AS vendor_instructions_snapshot,
           FALSE AS current_eligible
      FROM sales.replenishment_action_log a
      -- HISTORICAL: resolves the showroom of a retained action snapshot; not a roster read.
      LEFT JOIN core.branches b ON UPPER(BTRIM(b.code)) = a.source_branch_code
     WHERE a.is_current
       AND a.action_status IN ('ordered', 'skipped')
       AND a.source_sale_date BETWEEN $1::date AND $2::date
       AND NOT EXISTS (
           SELECT 1
             FROM eligible e
            WHERE e.source_sale_date = a.source_sale_date
              AND e.branch_code = a.source_branch_code
              AND e.invoice_no = a.source_invoice_no
              AND e.normalized_tag_id = a.normalized_tag_id
       )
),
raw_work_items AS (
    SELECT * FROM eligible
    UNION ALL
    SELECT * FROM closed_snapshots
),
portal_resolved AS (
    SELECT w.*,
           CASE
               WHEN w.workflow_status IN ('ordered', 'skipped')
                    AND w.portal_vendor_id_snapshot IS NOT NULL
                   THEN w.portal_vendor_id_snapshot
               WHEN vm.id IS NOT NULL AND vm.is_active AND mapped_account.is_active
                   THEN mapped_account.id
               /* Owner decision 4-Oct-2026: a sales vendor with no saved mapping
                  goes to the one active portal account of exactly its name; a
                  send saves that mapping (persistExactNameMappings). */
               WHEN vm.id IS NULL AND exact_account.active_match_count = 1
                   THEN exact_account.active_vendor_id
               ELSE NULL
           END AS portal_vendor_id,
           CASE
               WHEN w.workflow_status IN ('ordered', 'skipped')
                    AND NULLIF(BTRIM(w.portal_vendor_name_snapshot), '') IS NOT NULL
                   THEN BTRIM(w.portal_vendor_name_snapshot)
               WHEN vm.id IS NOT NULL AND vm.is_active AND mapped_account.is_active
                   THEN mapped_account.vendor_name
               WHEN vm.id IS NULL AND exact_account.active_match_count = 1
                   THEN exact_account.active_vendor_name
               ELSE NULL
           END AS portal_vendor_name,
           CASE
               WHEN w.workflow_status IN ('ordered', 'skipped')
                    AND w.portal_vendor_id_snapshot IS NOT NULL THEN 'order_snapshot'
               WHEN vm.id IS NOT NULL AND vm.is_active AND mapped_account.is_active THEN 'explicit'
               WHEN vm.id IS NULL AND exact_account.active_match_count = 1 THEN 'exact_name'
               ELSE NULL
           END AS mapping_source,
           CASE
               WHEN NOT (vm.id IS NOT NULL AND vm.is_active AND mapped_account.is_active)
                    AND exact_account.active_match_count = 1
                   THEN exact_account.active_vendor_id
               ELSE NULL
           END AS suggested_portal_vendor_id,
           CASE
               WHEN NOT (vm.id IS NOT NULL AND vm.is_active AND mapped_account.is_active)
                    AND exact_account.active_match_count = 1
                   THEN exact_account.active_vendor_name
               ELSE NULL
           END AS suggested_portal_vendor_name,
           vm.id AS source_mapping_id,
           vm.is_active AS source_mapping_active,
           mapped_account.is_active AS mapped_account_active,
           COALESCE(exact_account.account_match_count, 0) AS exact_account_match_count,
           COALESCE(exact_account.active_match_count, 0) AS exact_active_match_count,
           COALESCE(portal_order.order_no, w.vendor_order_no_snapshot) AS vendor_order_no,
           portal_order.status AS portal_order_status,
           COALESCE(portal_order.vendor_instructions, w.vendor_instructions_snapshot, portal_order.manager_remarks) AS vendor_instructions,
           portal_order.vendor_remarks,
           COALESCE(w.portal_sent_at_snapshot, portal_order.sent_at) AS portal_sent_at,
           portal_order.confirmed_at AS portal_confirmed_at,
           portal_order.dispatched_at AS portal_dispatched_at,
           portal_order.dispatch_reference AS portal_dispatch_reference,
           portal_order.rejected_at AS portal_rejected_at,
           portal_order.cancelled_at AS portal_cancelled_at,
           portal_order.completed_at AS portal_completed_at
      FROM raw_work_items w
      LEFT JOIN vendors.source_vendor_mappings vm
        ON vm.source_system = '${SOURCE_VENDOR_SYSTEM}'
       AND vm.normalized_vendor_name = UPPER(BTRIM(COALESCE(w.vendor_name, '')))
      LEFT JOIN vendors.accounts mapped_account ON mapped_account.id = vm.vendor_id
      LEFT JOIN (
          SELECT ${vendorNameKeySql('va.vendor_name')} AS vendor_key,
                 COUNT(*)::int AS account_match_count,
                 COUNT(*) FILTER (WHERE va.is_active)::int AS active_match_count,
                 MIN(va.id) FILTER (WHERE va.is_active) AS active_vendor_id,
                 MIN(va.vendor_name) FILTER (WHERE va.is_active) AS active_vendor_name
            FROM vendors.accounts va
           GROUP BY 1
      ) exact_account ON exact_account.vendor_key = ${vendorNameKeySql('w.vendor_name')}
                     AND exact_account.vendor_key <> ''
      LEFT JOIN vendors.orders portal_order ON portal_order.id = w.vendor_order_id
),
readiness_items AS (
    SELECT p.*,
           CASE
               WHEN p.workflow_status <> 'pending' OR NOT p.current_eligible THEN NULL
               WHEN NULLIF(BTRIM(COALESCE(p.vendor_name, '')), '') IS NULL THEN 'MISSING_VENDOR_NAME'
               WHEN p.source_mapping_id IS NOT NULL AND NOT COALESCE(p.source_mapping_active, FALSE) THEN 'VENDOR_MAPPING_INACTIVE'
               WHEN p.source_mapping_id IS NOT NULL AND NOT COALESCE(p.mapped_account_active, FALSE) THEN 'VENDOR_ACCOUNT_INACTIVE'
               WHEN p.source_mapping_id IS NULL AND p.exact_active_match_count = 0 AND p.exact_account_match_count > 0 THEN 'VENDOR_ACCOUNT_INACTIVE'
               WHEN p.source_mapping_id IS NULL AND p.exact_active_match_count > 1 THEN 'VENDOR_MAPPING_AMBIGUOUS'
               WHEN p.source_mapping_id IS NULL AND p.exact_active_match_count <> 1 THEN 'VENDOR_NOT_MAPPED'
               WHEN p.portal_vendor_id IS NULL THEN 'VENDOR_NOT_MAPPED'
               WHEN NULLIF(BTRIM(COALESCE(p.vendor_tag_id, '')), '') IS NULL THEN 'MISSING_VENDOR_PRODUCT_CODE'
               WHEN CHAR_LENGTH(BTRIM(p.vendor_tag_id)) > 80 THEN 'INVALID_VENDOR_PRODUCT_CODE'
               WHEN p.branch_id IS NULL THEN 'MISSING_BRANCH_MAPPING'
               WHEN NULLIF(BTRIM(COALESCE(p.product_name, '')), '') IS NULL THEN 'MISSING_PRODUCT_NAME'
               WHEN CHAR_LENGTH(BTRIM(p.product_name)) > 180 THEN 'INVALID_PRODUCT_NAME'
               WHEN p.diamond_carat IS NOT NULL AND p.diamond_carat < 0 THEN 'INVALID_DIAMOND_SPEC'
               WHEN p.category = 'diamond-jewellery' AND (p.diamond_carat IS NULL OR p.diamond_carat <= 0) THEN 'INVALID_DIAMOND_SPEC'
               WHEN p.net_weight IS NULL OR p.gross_weight IS NULL
                    OR p.net_weight <= 0 OR p.gross_weight <= 0
                    OR p.net_weight > p.gross_weight THEN 'INVALID_PRODUCT_SPEC'
               ELSE NULL
           END AS block_reason_code,
           CASE
               WHEN p.workflow_status <> 'pending' OR NOT p.current_eligible THEN NULL
               WHEN NULLIF(BTRIM(COALESCE(p.vendor_name, '')), '') IS NULL THEN 'Sales data has no vendor name.'
               WHEN p.source_mapping_id IS NOT NULL AND NOT COALESCE(p.source_mapping_active, FALSE) THEN 'The source vendor mapping is inactive.'
               WHEN p.source_mapping_id IS NOT NULL AND NOT COALESCE(p.mapped_account_active, FALSE) THEN 'The mapped vendor portal account is inactive.'
               WHEN p.source_mapping_id IS NULL AND p.exact_active_match_count = 0 AND p.exact_account_match_count > 0 THEN 'The matching vendor portal account is inactive.'
               WHEN p.source_mapping_id IS NULL AND p.exact_active_match_count > 1 THEN 'Multiple active portal accounts have this name; select an explicit mapping.'
               WHEN p.source_mapping_id IS NULL AND p.exact_active_match_count <> 1 THEN 'Map this sales vendor to an active portal account.'
               WHEN p.portal_vendor_id IS NULL THEN 'Map this sales vendor to an active portal account.'
               WHEN NULLIF(BTRIM(COALESCE(p.vendor_tag_id, '')), '') IS NULL THEN 'Vendor Product Code is missing.'
               WHEN CHAR_LENGTH(BTRIM(p.vendor_tag_id)) > 80 THEN 'Vendor Product Code exceeds the portal limit of 80 characters.'
               WHEN p.branch_id IS NULL THEN 'The selling showroom is not mapped to a branch.'
               WHEN NULLIF(BTRIM(COALESCE(p.product_name, '')), '') IS NULL THEN 'Product name is missing.'
               WHEN CHAR_LENGTH(BTRIM(p.product_name)) > 180 THEN 'Product name exceeds the portal limit of 180 characters.'
               WHEN p.diamond_carat IS NOT NULL AND p.diamond_carat < 0 THEN 'Diamond carat cannot be negative.'
               WHEN p.category = 'diamond-jewellery' AND (p.diamond_carat IS NULL OR p.diamond_carat <= 0) THEN 'Diamond carat is missing or invalid.'
               WHEN p.net_weight IS NULL OR p.gross_weight IS NULL
                    OR p.net_weight <= 0 OR p.gross_weight <= 0
                    OR p.net_weight > p.gross_weight THEN 'Net or gross weight is missing or invalid, or net exceeds gross.'
               ELSE NULL
           END AS block_reason
      FROM portal_resolved p
),
work_items AS (
    SELECT r.*,
           CASE
               WHEN r.workflow_status = 'skipped' THEN 'skipped'
               WHEN r.workflow_status = 'ordered' AND r.vendor_order_id IS NULL THEN 'manual_ordered'
               WHEN r.workflow_status = 'ordered' AND r.portal_order_status = 'sent_to_vendor' THEN 'sent'
               WHEN r.workflow_status = 'ordered' AND r.portal_order_status = 'confirmed_by_vendor' THEN 'confirmed'
               WHEN r.workflow_status = 'ordered' AND r.portal_order_status = 'dispatched' THEN 'dispatched'
               WHEN r.workflow_status = 'ordered' AND r.portal_order_status = 'rejected_by_vendor' THEN 'rejected'
               WHEN r.workflow_status = 'ordered' AND r.portal_order_status = 'cancelled_by_manager' THEN 'cancelled'
               WHEN r.workflow_status = 'ordered' AND r.portal_order_status = 'completed' THEN 'completed'
               WHEN r.workflow_status = 'ordered' THEN 'blocked'
               WHEN r.block_reason_code IS NOT NULL THEN 'blocked'
               ELSE 'ready'
           END AS queue_status,
           (r.workflow_status = 'pending' AND r.current_eligible AND r.block_reason_code IS NULL) AS ready_to_send,
           (r.attention OR (r.workflow_status = 'ordered' AND r.portal_order_status = 'rejected_by_vendor')) AS needs_attention,
           CASE
               WHEN r.workflow_status = 'ordered' AND r.portal_order_status = 'rejected_by_vendor'
                   THEN 'Vendor rejected order'
               ELSE r.attention_reason
           END AS resolved_attention_reason
      FROM readiness_items r
)`;

/* The source_line_key buildReplacementLine computes for a piece (and so the
   key its What Is Sold photos are stored under), in SQL: the same four parts
   joined by the unit separator, sha256, first 32 hex digits upper-cased. */
const pieceSourceLineKeySql = (alias) => `'WIS-' || UPPER(SUBSTRING(ENCODE(SHA256(CONVERT_TO(CONCAT_WS(CHR(31),
               COALESCE(${alias}.source_sale_date::text, ''), COALESCE(${alias}.branch_code, ''),
               COALESCE(${alias}.invoice_no, ''), COALESCE(${alias}.normalized_tag_id, '')), 'UTF8')), 'hex') FROM 1 FOR 32))`;

/* Whether the piece has What Is Sold photos. The list and the send's
   findResolvedEligibleItems both use it, so they pick the same
   representative. */
const piecePhotoExistsSql = (alias) => `EXISTS (
               SELECT 1
                 FROM sales.what_is_sold_photos piece_photo
                WHERE piece_photo.source_line_key = ${pieceSourceLineKeySql(alias)}
           )`;

/* Whether an ordered piece is itself a line of its portal order (its key is
   that line's source_line_key; idx_voi_order_source_line). A sent design's
   row stays on its line's piece, so a photo added there reaches the vendor. */
const pieceIsOrderLineSql = (alias) => `CASE
               WHEN ${alias}.workflow_status = 'ordered' AND ${alias}.vendor_order_id IS NOT NULL THEN EXISTS (
                   SELECT 1
                     FROM vendors.order_items order_line
                    WHERE order_line.order_id = ${alias}.vendor_order_id
                      AND order_line.source_line_key = ${pieceSourceLineKeySql(alias)}
               )
               ELSE FALSE
           END`;

/*
 * Unique vendor tag id (owner decision 18-Oct-2026, "hame vendor tag id
 * unique leni h yaha"): the pieces of one showroom, one recipient and one
 * vendor tag id in one queue bucket are ONE row, and the other pieces are not
 * shown. The showroom is the branch (its code only when no branch is mapped),
 * as orders are; the recipient is the portal vendor when resolved, else the
 * sales vendor name; the bucket keeps pending, skipped and each portal order
 * apart. A piece with no vendor tag id is never grouped. replenishmentGroupKey
 * is the same key in JS.
 *
 * The row is its representative piece (representativeOrder in JS is the same
 * rule): ready to send first, then still eligible (a returned piece never
 * hides its design's Reopen), then the piece that is its portal order's line,
 * then a piece with What Is Sold photos, then the earliest sale date, invoice
 * no and tag id. Every filter but the date range
 * keeps a group when ANY of its pieces matches, and a group always carries
 * all of its pieces in the range, so a filter never splits one. The photo
 * rule needs sales.what_is_sold_photos; before its migration it is skipped.
 * The counts never read piece_keys, so they leave it out (pieceKeys: false).
 */
const groupedWorkItemCtes = ({ photos = true, pieceKeys = true } = {}) => `${RESOLVED_WORK_ITEM_CTES},
keyed_items AS (
    SELECT w.*,
           CASE
               WHEN NULLIF(BTRIM(COALESCE(w.vendor_tag_id, '')), '') IS NULL
                   THEN CONCAT_WS(CHR(31), 'piece', w.source_sale_date::text, w.branch_code, w.invoice_no, w.normalized_tag_id)
               ELSE CONCAT_WS(CHR(31), 'design', COALESCE(w.branch_id::text, 'code:' || w.branch_code),
                        CASE
                            WHEN w.portal_vendor_id IS NOT NULL THEN 'portal:' || w.portal_vendor_id::text
                            ELSE 'sales:' || UPPER(BTRIM(COALESCE(w.vendor_name, '')))
                        END,
                        UPPER(BTRIM(w.vendor_tag_id)),
                        w.workflow_status,
                        CASE WHEN w.workflow_status = 'ordered' THEN COALESCE(w.vendor_order_id::text, '') ELSE '' END)
           END AS group_key,
           ${photos ? piecePhotoExistsSql('w') : 'FALSE'} AS has_piece_photos,
           ${pieceIsOrderLineSql('w')} AS is_order_line,
           (    ($3::text IS NULL OR w.category = $3::text)
            AND ($4::text IS NULL OR w.branch_code = UPPER($4::text))
            AND ($5::text IS NULL OR UPPER(COALESCE(w.vendor_name, '')) = UPPER($5::text))
            AND (
                 NULLIF($6::text, '') IS NULL
              OR w.tag_id ILIKE ('%' || $6::text || '%')
              OR COALESCE(w.vendor_tag_id, '') ILIKE ('%' || $6::text || '%')
              OR w.invoice_no ILIKE ('%' || $6::text || '%')
              OR COALESCE(w.product_name, '') ILIKE ('%' || $6::text || '%')
              OR COALESCE(w.vendor_name, '') ILIKE ('%' || $6::text || '%')
              OR COALESCE(w.portal_vendor_name, '') ILIKE ('%' || $6::text || '%')
              OR COALESCE(w.vendor_order_no, '') ILIKE ('%' || $6::text || '%')
            )
           ) AS matches_filters
      FROM work_items w
),
/* Every fact of a group is a window aggregate over its pieces in
   representative order, in the one pass that ranks them. A join of the
   pieces to a grouped copy of themselves is planned as a nested loop (the
   eligibility CTEs are estimated at one row) and re-aggregates the pieces
   once per row; this never does. */
ranked_items AS (
    SELECT k.*,
           ROW_NUMBER() OVER design_pieces AS group_rank,
           COALESCE(BOOL_OR(k.matches_filters) OVER design_pieces, FALSE) AS group_matches_filters,
           COALESCE(BOOL_OR(k.needs_attention) OVER design_pieces, FALSE) AS group_needs_attention,
           (ARRAY_AGG(k.resolved_attention_reason) FILTER (WHERE k.needs_attention) OVER design_pieces)[1] AS group_attention_reason,
           ${pieceKeys ? `JSONB_AGG(JSONB_BUILD_OBJECT(
               'saleDate', k.source_sale_date::text,
               'branchCode', k.branch_code,
               'invoiceNo', k.invoice_no,
               'tagId', k.tag_id
           )) OVER design_pieces` : 'NULL::jsonb'} AS piece_keys,
           (COUNT(*) OVER design_pieces)::int AS piece_count
      FROM keyed_items k
    WINDOW design_pieces AS (
        PARTITION BY k.group_key COLLATE "C"
        ORDER BY k.ready_to_send DESC, k.current_eligible DESC, k.is_order_line DESC, k.has_piece_photos DESC, k.source_sale_date ASC,
                 k.invoice_no COLLATE "C" ASC, k.tag_id COLLATE "C" ASC, k.normalized_tag_id COLLATE "C" ASC
        ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
    )
),
work_groups AS (
    SELECT *
      FROM ranked_items
     WHERE group_rank = 1
),
base_filtered AS (
    SELECT *
      FROM work_groups
     WHERE group_matches_filters
),
status_filtered AS (
    SELECT *
      FROM base_filtered
      WHERE $7::text = 'all'
         OR ($7::text = 'attention' AND group_needs_attention)
         OR ($7::text = 'open' AND queue_status IN ('ready', 'blocked') AND workflow_status = 'pending')
         OR ($7::text = 'ordered' AND workflow_status = 'ordered')
         OR ($7::text = 'skipped' AND queue_status = 'skipped')
         OR ($7::text = queue_status)
)`;

const filtersToParams = (filters) => [
    filters.from,
    filters.to,
    filters.category,
    filters.branch,
    filters.vendor,
    filters.q,
    filters.status,
];

const rowSelect = `
    source_sale_date::text AS source_sale_date,
    branch_id,
    branch_code,
    showroom_name,
    category,
    product_name,
    vendor_name,
    invoice_no,
    tag_id,
    vendor_tag_id,
    net_weight,
    gross_weight,
    diamond_carat,
    age,
    age_in_ho,
    workflow_status,
    group_needs_attention AS attention,
    group_attention_reason AS attention_reason,
    order_reference,
    skip_reason,
    note,
    actor_name,
    actor_role,
    acted_at,
    batch_id,
    current_eligible,
    portal_vendor_id,
    portal_vendor_name,
    mapping_source,
    suggested_portal_vendor_id,
    suggested_portal_vendor_name,
    vendor_order_id,
    vendor_order_no,
    portal_order_status,
    vendor_instructions,
    vendor_remarks,
    portal_sent_at,
    portal_confirmed_at,
    portal_dispatched_at,
    portal_dispatch_reference,
    portal_rejected_at,
    portal_cancelled_at,
    portal_completed_at,
    queue_status,
    ready_to_send,
    block_reason_code,
    block_reason,
    piece_keys,
    piece_count`;

/* A sort can tie (two rows of one tag id); the representative's piece key
   breaks the tie, so a page, and "Select all ready", never shows a row twice
   or skips one. */
const listOrderSql = (filters) => `${SORT_SQL[filters.sortBy] || SORT_SQL.vendor},
                  source_sale_date ASC, branch_code ASC, invoice_no ASC, normalized_tag_id ASC`;

/* One row per group (unique vendor tag id); `photos: false` only before the
   photo migration (piecePhotoTableExists). */
export const buildWhatIsSoldRowsQuery = (filters, { paginate = true, photos = true } = {}) => {
    const orderSql = listOrderSql(filters);
    const params = filtersToParams(filters);
    let text = `${groupedWorkItemCtes({ photos })}
        SELECT ${rowSelect}
          FROM status_filtered
         ORDER BY ${orderSql}`;
    if (paginate) {
        text += ' LIMIT $8::int OFFSET $9::int';
        params.push(filters.perPage, (filters.page - 1) * filters.perPage);
    }
    return { text, params };
};

/* "Select all ready" reads every Ready row of the current filters, across
   pages, up to this many. */
export const READY_ROWS_LIMIT = 1000;

/* Every Ready group of the filters (status and page do not apply), in the
   list's sort, at most READY_ROWS_LIMIT; ready_total counts them all. */
/* filters.portalVendorId (optional) keeps one portal vendor's rows, before
   the limit: a row's "Send order" brings in all of that vendor's designs. */
export const buildWhatIsSoldReadyRowsQuery = (filters, { photos = true } = {}) => {
    const orderSql = listOrderSql(filters);
    const params = [
        ...filtersToParams({ ...filters, status: 'all' }),
        READY_ROWS_LIMIT,
        filters.portalVendorId ?? null,
    ];
    const text = `${groupedWorkItemCtes({ photos })}
        SELECT ${rowSelect},
               COUNT(*) OVER ()::int AS ready_total
          FROM base_filtered
         WHERE ready_to_send
           AND ($9::int IS NULL OR portal_vendor_id = $9::int)
         ORDER BY ${orderSql}
         LIMIT $8::int`;
    return { text, params };
};

/* The ready-rows portalVendorId: absent or a positive whole number. */
export const normalizeReadyRowsPortalVendor = (value) => {
    const text = String(value ?? '').trim();
    if (!text) return null;
    if (!/^\d+$/.test(text) || Number(text) <= 0 || !Number.isSafeInteger(Number(text))) {
        throw errorWith(400, 'portalVendorId must be a positive whole number.', 'INVALID_FILTER');
    }
    return Number(text);
};

const metadataQueryText = ({ photos = true } = {}) => `${groupedWorkItemCtes({ photos, pieceKeys: false })}
SELECT
    (SELECT COUNT(*)::int FROM base_filtered WHERE current_eligible) AS eligible_count,
    (SELECT COUNT(*)::int FROM base_filtered WHERE current_eligible AND workflow_status = 'pending') AS pending_count,
    (SELECT COUNT(*)::int FROM base_filtered WHERE workflow_status = 'ordered') AS ordered_count,
    (SELECT COUNT(*)::int FROM base_filtered WHERE workflow_status = 'skipped') AS skipped_count,
    (SELECT COUNT(*)::int FROM base_filtered WHERE group_needs_attention) AS attention_count,
    (SELECT COUNT(*)::int FROM base_filtered WHERE queue_status = 'ready') AS ready_count,
    (SELECT COUNT(*)::int FROM base_filtered WHERE queue_status = 'blocked') AS blocked_count,
    (SELECT COUNT(*)::int FROM base_filtered WHERE queue_status = 'sent') AS sent_count,
    (SELECT COUNT(*)::int FROM base_filtered WHERE queue_status = 'confirmed') AS confirmed_count,
    (SELECT COUNT(*)::int FROM base_filtered WHERE queue_status = 'dispatched') AS dispatched_count,
    (SELECT COUNT(*)::int FROM base_filtered WHERE queue_status = 'rejected') AS rejected_count,
    (SELECT COUNT(*)::int FROM base_filtered WHERE queue_status = 'cancelled') AS cancelled_count,
    (SELECT COUNT(*)::int FROM base_filtered WHERE queue_status = 'completed') AS completed_count,
    (SELECT COUNT(*)::int FROM base_filtered WHERE queue_status = 'manual_ordered') AS manual_ordered_count,
    (SELECT COUNT(*)::int FROM status_filtered) AS filtered_count,
    (
        SELECT COUNT(*)::int
          FROM current_sales q
          -- HISTORICAL: sale rows of any showroom, active or not; not a roster read.
          LEFT JOIN core.branches qb ON qb.id = q._branch_id
         WHERE q.sale_date BETWEEN $1::date AND $2::date
           AND q._main_category IN ('diamond-jewellery', 'pjws')
           AND (q.age IS NULL OR q.age_in_ho IS NULL OR q.age < 0 OR q.age_in_ho < 0)
           AND ($3::text IS NULL OR q._main_category = $3::text)
           AND ($4::text IS NULL OR UPPER(BTRIM(q.code)) = UPPER($4::text))
           AND ($5::text IS NULL OR UPPER(COALESCE(q.vendorname, '')) = UPPER($5::text))
           AND (
                NULLIF($6::text, '') IS NULL
             OR q.tagid ILIKE ('%' || $6::text || '%')
             OR COALESCE(q.vendortagno, '') ILIKE ('%' || $6::text || '%')
             OR q.invno ILIKE ('%' || $6::text || '%')
             OR COALESCE(q.cat, '') ILIKE ('%' || $6::text || '%')
             OR COALESCE(q.vendorname, '') ILIKE ('%' || $6::text || '%')
           )
    ) AS invalid_age_count,
    COALESCE((
        SELECT jsonb_agg(showroom ORDER BY showroom->>'name')
          FROM (
              SELECT DISTINCT jsonb_build_object('code', branch_code, 'name', showroom_name) AS showroom
                FROM work_items
               WHERE ($3::text IS NULL OR category = $3::text)
          ) showroom_rows
    ), '[]'::jsonb) AS showrooms,
    COALESCE((
        SELECT jsonb_agg(vendor_name ORDER BY vendor_name)
          FROM (
              SELECT DISTINCT vendor_name
                FROM work_items
               WHERE vendor_name IS NOT NULL
                 AND BTRIM(vendor_name) <> ''
                 AND ($3::text IS NULL OR category = $3::text)
          ) vendor_rows
    ), '[]'::jsonb) AS vendors,
    COALESCE((
        SELECT jsonb_agg(
                   jsonb_build_object('id', vendor_account.id, 'name', vendor_account.vendor_name)
                   ORDER BY vendor_account.vendor_name, vendor_account.id
               )
          FROM vendors.accounts vendor_account
         WHERE vendor_account.is_active
    ), '[]'::jsonb) AS portal_vendors`;

/* Every count is of groups (rows of the list), never of pieces. */
export const buildWhatIsSoldMetadataQuery = (filters, { photos = true } = {}) => ({
    text: metadataQueryText({ photos }),
    params: filtersToParams(filters),
});

const numericOrNull = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

export const deriveQueueStatus = ({ workflowStatus, portalOrderId, portalOrderStatus, blocked = false }) => {
    if (workflowStatus === 'skipped') return 'skipped';
    if (workflowStatus === 'ordered' && !portalOrderId) return 'manual_ordered';
    if (workflowStatus === 'ordered') {
        return ({
            sent_to_vendor: 'sent',
            confirmed_by_vendor: 'confirmed',
            dispatched: 'dispatched',
            rejected_by_vendor: 'rejected',
            cancelled_by_manager: 'cancelled',
            completed: 'completed',
        })[portalOrderStatus] || 'blocked';
    }
    return blocked ? 'blocked' : 'ready';
};

export const isPortalOrderReopenable = (portalOrderStatus) => (
    portalOrderStatus === 'rejected_by_vendor' || portalOrderStatus === 'cancelled_by_manager'
);

const mapPieceKey = (key) => ({
    saleDate: String(key?.saleDate ?? ''),
    branchCode: String(key?.branchCode ?? ''),
    invoiceNo: String(key?.invoiceNo ?? ''),
    tagId: String(key?.tagId ?? ''),
});

/* pieceKeys: every piece of the row's group, representative first. A send,
   preview or action names all of them; the screen never shows the count. */
const rowPieceKeys = (row, sourceKey) => {
    const keys = typeof row.piece_keys === 'string' ? JSON.parse(row.piece_keys) : row.piece_keys;
    if (!Array.isArray(keys) || !keys.length) return [sourceKey];
    const own = mapPieceKey(sourceKey);
    const isOwn = (key) => key.saleDate === own.saleDate && key.branchCode === own.branchCode
        && key.invoiceNo === own.invoiceNo && key.tagId === own.tagId;
    const mapped = keys.map(mapPieceKey);
    return [...mapped.filter(isOwn), ...mapped.filter((key) => !isOwn(key))];
};

/* A list row is its group's representative piece (unique vendor tag id). */
export const mapWhatIsSoldRow = (row) => {
    const sourceKey = {
        saleDate: row.source_sale_date,
        branchCode: row.branch_code,
        invoiceNo: row.invoice_no,
        tagId: row.tag_id,
    };
    const pieceKeys = rowPieceKeys(row, sourceKey);
    return { sourceKey, pieceKeys, pieceCount: pieceKeys.length, ...representativeFields(row) };
};

function representativeFields(row) {
    return {
        saleDate: row.source_sale_date,
        branchId: numericOrNull(row.branch_id),
        branchCode: row.branch_code,
        showroomName: row.showroom_name || row.branch_code,
        category: row.category,
        categoryLabel: CATEGORY_LABELS[row.category] || row.category,
        productName: row.product_name || '',
        vendorName: row.vendor_name || '',
        invoiceNo: row.invoice_no,
        tagId: row.tag_id,
        vendorTagId: row.vendor_tag_id || '',
        vendorProductCode: row.vendor_tag_id || '',
        netWeight: numericOrNull(row.net_weight),
        grossWeight: numericOrNull(row.gross_weight),
        diamondCarat: numericOrNull(row.diamond_carat),
        age: numericOrNull(row.age),
        ageInHo: numericOrNull(row.age_in_ho),
        status: row.workflow_status,
        queueStatus: row.queue_status || deriveQueueStatus({
            workflowStatus: row.workflow_status,
            portalOrderId: row.vendor_order_id,
            portalOrderStatus: row.portal_order_status,
            blocked: Boolean(row.block_reason_code),
        }),
        readyToSend: Boolean(row.ready_to_send),
        blockReasonCode: row.block_reason_code || null,
        blockReason: row.block_reason || null,
        currentEligible: Boolean(row.current_eligible),
        attention: Boolean(row.attention),
        attentionReason: row.attention_reason || null,
        orderReference: row.order_reference || null,
        reason: row.skip_reason || null,
        note: row.note || null,
        actorName: row.actor_name || null,
        actorRole: row.actor_role || null,
        actedAt: row.acted_at || null,
        batchId: row.batch_id || null,
        portalVendorId: numericOrNull(row.portal_vendor_id),
        portalVendorName: row.portal_vendor_name || '',
        mappingSource: row.mapping_source || null,
        suggestedPortalVendorId: numericOrNull(row.suggested_portal_vendor_id),
        suggestedPortalVendorName: row.suggested_portal_vendor_name || '',
        portalOrderId: numericOrNull(row.vendor_order_id),
        portalOrderNo: row.vendor_order_no || null,
        portalOrderStatus: row.portal_order_status || null,
        portalOrderStatusLabel: PORTAL_ORDER_STATUS_LABELS[row.portal_order_status] || null,
        vendorInstructions: row.vendor_instructions || null,
        vendorRemarks: row.vendor_remarks || null,
        portalSentAt: row.portal_sent_at || null,
        portalConfirmedAt: row.portal_confirmed_at || null,
        portalDispatchedAt: row.portal_dispatched_at || null,
        portalDispatchReference: row.portal_dispatch_reference || null,
        portalRejectedAt: row.portal_rejected_at || null,
        portalCancelledAt: row.portal_cancelled_at || null,
        portalCompletedAt: row.portal_completed_at || null,
    };
}

const monthRequirements = (from, to) => {
    const requirements = [];
    const [fromYear, fromMonth] = from.split('-').map(Number);
    const [toYear, toMonth] = to.split('-').map(Number);
    let year = fromYear;
    let month = fromMonth;
    while (year < toYear || (year === toYear && month <= toMonth)) {
        const monthKey = `${year}-${String(month).padStart(2, '0')}`;
        const nextMonth = month === 12
            ? `${year + 1}-01-01`
            : `${year}-${String(month + 1).padStart(2, '0')}-01`;
        const lastDay = addDaysYmd(nextMonth, -1);
        requirements.push({
            monthKey,
            requiredThrough: lastDay < to ? lastDay : to,
        });
        month += 1;
        if (month > 12) {
            month = 1;
            year += 1;
        }
    }
    return requirements;
};

export const getSyncFreshness = async (from, to, executor = pool, now = new Date()) => {
    const latestClosedDate = yesterdayIst(now);
    const requirements = monthRequirements(from, to);
    const monthKeys = requirements.map((item) => item.monthKey);
    const { rows } = await executor.query(`
        SELECT month_key,
               target_date::text AS target_date,
               sync_kind,
               source,
               started_at,
               finished_at
          FROM sales.sync_log
         WHERE month_key = ANY($1::text[])
           AND status = 'success'
           AND COALESCE(sync_kind, 'month') = 'month'
         ORDER BY COALESCE(finished_at, started_at) DESC
    `, [monthKeys]);

    let lastSuccessfulSyncAt = null;
    const missingMonths = [];
    for (const requirement of requirements) {
        const accepted = rows.find((row) => {
            if (row.month_key !== requirement.monthKey) return false;
            if (requirement.requiredThrough === latestClosedDate) {
                return row.target_date === latestClosedDate
                    && ['midnight-cron', 'midnight-cron-retry'].includes(row.source);
            }
            return row.target_date === null || row.target_date >= requirement.requiredThrough;
        });
        if (!accepted) {
            missingMonths.push(requirement);
            continue;
        }
        const stamp = accepted.finished_at || accepted.started_at;
        if (stamp && (!lastSuccessfulSyncAt || new Date(stamp) > new Date(lastSuccessfulSyncAt))) {
            lastSuccessfulSyncAt = stamp;
        }
    }

    return {
        ready: missingMonths.length === 0,
        generatedAt: now.toISOString(),
        latestClosedDate,
        selectedThrough: to,
        lastSuccessfulSyncAt,
        missingMonths,
    };
};

/* sales.what_is_sold_photos comes with its own migration (2026_10_04). Until
   it exists a group's representative skips the photo rule, so the queue keeps
   working; once seen it never goes away, so a found table is remembered. */
let piecePhotoTableSeen = false;
export const piecePhotoTableExists = async (executor = pool) => {
    if (piecePhotoTableSeen) return true;
    const { rows } = await executor.query(
        `SELECT to_regclass('sales.what_is_sold_photos') IS NOT NULL AS present`,
    );
    piecePhotoTableSeen = rows?.[0]?.present === true;
    return piecePhotoTableSeen;
};

const getMetadata = async (filters, executor = pool, { photos = true } = {}) => {
    const query = buildWhatIsSoldMetadataQuery(filters, { photos });
    const { rows } = await executor.query(query.text, query.params);
    const row = rows[0] || {};
    return {
        summary: {
            eligible: Number(row.eligible_count) || 0,
            pending: Number(row.pending_count) || 0,
            ordered: Number(row.ordered_count) || 0,
            skipped: Number(row.skipped_count) || 0,
            attention: Number(row.attention_count) || 0,
            ready: Number(row.ready_count) || 0,
            blocked: Number(row.blocked_count) || 0,
            sent: Number(row.sent_count) || 0,
            confirmed: Number(row.confirmed_count) || 0,
            dispatched: Number(row.dispatched_count) || 0,
            rejected: Number(row.rejected_count) || 0,
            cancelled: Number(row.cancelled_count) || 0,
            completed: Number(row.completed_count) || 0,
            manualOrdered: Number(row.manual_ordered_count) || 0,
        },
        total: Number(row.filtered_count) || 0,
        dataQuality: { invalidAgeCount: Number(row.invalid_age_count) || 0 },
        facets: {
            showrooms: Array.isArray(row.showrooms) ? row.showrooms : [],
            vendors: Array.isArray(row.vendors) ? row.vendors : [],
            portalVendors: Array.isArray(row.portal_vendors) ? row.portal_vendors : [],
        },
    };
};

const getRows = async (filters, { paginate = true, executor = pool, photos = true } = {}) => {
    const query = buildWhatIsSoldRowsQuery(filters, { paginate, photos });
    const { rows } = await executor.query(query.text, query.params);
    return rows.map(mapWhatIsSoldRow);
};

const publicRules = () => ({
    diamondJewellery: { ...ELIGIBILITY_RULES['diamond-jewellery'] },
    pjws: { ...ELIGIBILITY_RULES.pjws },
});

export const listWhatIsSold = async (rawFilters = {}) => {
    await ensureSchema();
    const filters = normalizeWhatIsSoldFilters(rawFilters);
    const photos = await piecePhotoTableExists();
    const [metadata, rows, freshness] = await Promise.all([
        getMetadata(filters, pool, { photos }),
        getRows(filters, { photos }),
        getSyncFreshness(filters.from, filters.to),
    ]);
    return {
        rules: publicRules(),
        summary: metadata.summary,
        freshness,
        dataQuality: metadata.dataQuality,
        facets: metadata.facets,
        rows,
        pagination: {
            page: filters.page,
            perPage: filters.perPage,
            total: metadata.total,
            pages: Math.max(1, Math.ceil(metadata.total / filters.perPage)),
        },
    };
};

/**
 * Every Ready row of the list's filters across all pages, for "Select all
 * ready" and a vendor's one-click send (owner decision 18-Oct-2026: one
 * vendor's designs go together). Same rows, fields and sort as the list;
 * status and page do not apply, and an optional portalVendorId keeps one
 * portal vendor's rows. Returns { rows, total, truncated, limit }: total
 * counts every Ready row, rows stop at READY_ROWS_LIMIT.
 */
export const listWhatIsSoldReadyRows = async (rawFilters = {}) => {
    await ensureSchema();
    const filters = {
        ...normalizeWhatIsSoldFilters({ ...rawFilters, status: 'all', page: 1 }),
        portalVendorId: normalizeReadyRowsPortalVendor(rawFilters.portalVendorId),
    };
    const photos = await piecePhotoTableExists();
    const query = buildWhatIsSoldReadyRowsQuery(filters, { photos });
    const { rows } = await pool.query(query.text, query.params);
    const total = Number(rows[0]?.ready_total) || 0;
    return {
        rows: rows.map(mapWhatIsSoldRow),
        total,
        truncated: total > rows.length,
        limit: READY_ROWS_LIMIT,
    };
};

const normalizeSourceItem = (raw) => {
    const saleDate = String(raw?.saleDate ?? raw?.sourceSaleDate ?? '').trim();
    const branchCode = String(raw?.branchCode ?? raw?.sourceBranchCode ?? '').trim().toUpperCase();
    const invoiceNo = String(raw?.invoiceNo ?? raw?.sourceInvoiceNo ?? '').trim();
    const tagId = String(raw?.tagId ?? raw?.sourceTagId ?? '').trim();
    if (!isRealYmd(saleDate) || !branchCode || !invoiceNo || !tagId) {
        throw errorWith(400, 'Each item requires a real saleDate plus branchCode, invoiceNo, and tagId.', 'INVALID_ITEMS');
    }
    return {
        saleDate,
        branchCode,
        invoiceNo,
        tagId,
        normalizedTagId: tagId.toUpperCase(),
    };
};

const keyOf = (item) => [item.saleDate, item.branchCode, item.invoiceNo, item.normalizedTagId].join('\u001f');

const publicKey = (item) => ({
    saleDate: item.saleDate,
    branchCode: item.branchCode,
    invoiceNo: item.invoiceNo,
    tagId: item.tagId,
});

/* A request names every piece of each selected row (pieceKeys), so it may
   carry more pieces than an order has lines; an order stays at most
   MAX_ORDER_LINES lines (vendorOrder.service.js). */
export const MAX_REQUEST_PIECES = 2000;
export const MAX_ORDER_LINES = 500;

const normalizeRequestedItems = (body, now, { requireExpectedPortalVendor = false } = {}) => {
    if (!Array.isArray(body.items) || body.items.length === 0) {
        throw errorWith(400, 'Select at least one item.', 'INVALID_ITEMS');
    }
    if (body.items.length > MAX_REQUEST_PIECES) {
        throw errorWith(400, `A maximum of ${MAX_REQUEST_PIECES} pieces can be updated at once.`, 'TOO_MANY_ITEMS');
    }

    const unique = new Map();
    for (const raw of body.items) {
        const item = normalizeSourceItem(raw);
        if (requireExpectedPortalVendor) {
            const expectedPortalVendorId = Number(raw?.expectedPortalVendorId);
            if (!Number.isInteger(expectedPortalVendorId) || expectedPortalVendorId <= 0) {
                throw errorWith(
                    400,
                    'Each send item requires a positive expectedPortalVendorId from the current Ready row.',
                    'INVALID_EXPECTED_PORTAL_VENDOR',
                );
            }
            item.expectedPortalVendorId = expectedPortalVendorId;
        }
        const existing = unique.get(keyOf(item));
        if (
            requireExpectedPortalVendor
            && existing
            && existing.expectedPortalVendorId !== item.expectedPortalVendorId
        ) {
            throw errorWith(
                400,
                'Duplicate send items cannot contain different expected portal vendors.',
                'INVALID_EXPECTED_PORTAL_VENDOR',
            );
        }
        unique.set(keyOf(item), item);
    }
    const items = [...unique.values()].sort((left, right) => keyOf(left).localeCompare(keyOf(right)));
    const latestClosedDate = yesterdayIst(now);
    if (items.some((item) => item.saleDate > latestClosedDate)) {
        throw errorWith(400, 'Open-date sales cannot be actioned.', 'OPEN_DATE_NOT_ALLOWED');
    }
    return items;
};

export const normalizeActionRequest = (body = {}, now = new Date()) => {
    const action = String(body.action || '').trim().toLowerCase();
    if (action === 'ordered') {
        throw errorWith(
            409,
            'Manual Ordered is disabled. Use Send to Vendor so a real portal order is created.',
            'PORTAL_SEND_REQUIRED',
        );
    }
    if (!ACTION_SET.has(action)) {
        throw errorWith(400, 'action must be skipped or pending.', 'INVALID_ACTION');
    }
    const items = normalizeRequestedItems(body, now);

    const reason = action === 'skipped'
        ? cleanOptional(body.reason ?? body.skipReason, 1000, 'reason')
        : null;
    if (action === 'skipped' && !reason) {
        throw errorWith(400, 'A reason is required when an item is skipped.', 'SKIP_REASON_REQUIRED');
    }

    return {
        action,
        items,
        orderReference: null,
        reason,
        note: cleanOptional(body.note, 2000, 'note'),
    };
};

export const normalizeSendToVendorRequest = (body = {}, now = new Date()) => {
    const vendorInstructions = cleanOptional(
        body.vendorInstructions ?? body.vendorRemarks,
        2000,
        'vendorInstructions',
    );
    if (!vendorInstructions) {
        throw errorWith(400, 'Vendor instructions are required before sending an order.', 'VENDOR_INSTRUCTIONS_REQUIRED');
    }
    return {
        items: normalizeRequestedItems(body, now, { requireExpectedPortalVendor: true }),
        vendorInstructions,
        internalNote: cleanOptional(body.internalNote ?? body.note, 2000, 'internalNote'),
    };
};

/* The preview checks exactly what a send would: the same Ready rows and the
   same expected portal recipients. Vendor instructions are not needed. */
export const normalizeCapacityPreviewRequest = (body = {}, now = new Date()) => ({
    items: normalizeRequestedItems(body, now, { requireExpectedPortalVendor: true }),
});

export const normalizeVendorMappingRequest = (body = {}) => {
    const sourceVendorName = cleanOptional(body.sourceVendorName, 240, 'sourceVendorName');
    const vendorAccountId = Number(body.vendorAccountId);
    if (!sourceVendorName) {
        throw errorWith(400, 'sourceVendorName is required.', 'SOURCE_VENDOR_REQUIRED');
    }
    if (!Number.isInteger(vendorAccountId) || vendorAccountId <= 0) {
        throw errorWith(400, 'vendorAccountId must be a positive integer.', 'INVALID_VENDOR_ACCOUNT');
    }
    return { sourceVendorName, vendorAccountId };
};

const valuesSql = (rowCount, columnCount, startAt = 1) => {
    let parameter = startAt;
    return Array.from({ length: rowCount }, () => {
        const cells = Array.from({ length: columnCount }, () => `$${parameter++}`);
        return `(${cells.join(', ')})`;
    }).join(', ');
};

const sourceKeyParams = (items) => items.flatMap((item) => [
    item.saleDate,
    item.branchCode,
    item.invoiceNo,
    item.normalizedTagId,
]);

const normalizedSourceVendor = (value) => String(value || '').trim().toUpperCase();

/* The name an exact-name match compares (owner request 4-Oct-2026): case,
   spaces and punctuation do not count, so the sales vendor "Vipin Pvt.
   jewellrs" finds the portal account "VIPIN PVT JEWELLRS" and "S.K.
   JEWELLERS" finds "SK JEWELLERS". A different spelling still finds
   nothing, letters outside A-Z drop out, and an empty name never matches. A
   saved mapping still keys on normalizedSourceVendor. The dropdown of
   WhatIsSold.jsx counts look-alike account names with the same rule. */
function vendorNameKeySql(expr) {
    return `REGEXP_REPLACE(UPPER(COALESCE(${expr}, '')), '[^A-Z0-9]+', '', 'g')`;
}

const lockSalesTransactionsForDecision = (client) => (
    client.query('LOCK TABLE sales.transactions IN SHARE MODE')
);

const lockSourceVendorNames = async (client, vendorNames) => {
    const normalizedNames = [...new Set(vendorNames.map(normalizedSourceVendor).filter(Boolean))].sort();
    if (!normalizedNames.length) return;
    const valueList = valuesSql(normalizedNames.length, 1);
    await client.query(`
        WITH source_vendors(normalized_vendor_name) AS (
            VALUES ${valueList}
        )
        SELECT pg_advisory_xact_lock(
                   hashtextextended('what-is-sold:vendor:' || normalized_vendor_name, 1)
               )
          FROM source_vendors
         ORDER BY normalized_vendor_name
    `, normalizedNames);
};

const lockVendorResolutionRows = async (client, vendorNames) => {
    const normalizedNames = [...new Set(vendorNames.map(normalizedSourceVendor).filter(Boolean))].sort();
    if (!normalizedNames.length) return;
    await client.query(`
        SELECT mapping.id
          FROM vendors.source_vendor_mappings mapping
         WHERE mapping.source_system = $1
           AND mapping.normalized_vendor_name = ANY($2::text[])
         ORDER BY mapping.id
         FOR SHARE
    `, [SOURCE_VENDOR_SYSTEM, normalizedNames]);
    await client.query(`
        SELECT account.id
          FROM vendors.accounts account
         WHERE ${vendorNameKeySql('account.vendor_name')} IN (
                SELECT ${vendorNameKeySql('source.name')}
                  FROM unnest($1::text[]) AS source(name)
            )
            OR account.id IN (
                SELECT mapping.vendor_id
                  FROM vendors.source_vendor_mappings mapping
                 WHERE mapping.source_system = $2
                   AND mapping.normalized_vendor_name = ANY($1::text[])
            )
         ORDER BY account.id
         FOR SHARE
    `, [normalizedNames, SOURCE_VENDOR_SYSTEM]);
};

const lockRequestedItems = async (client, items) => {
    const valueList = valuesSql(items.length, 4);
    await client.query(`
        WITH requested(source_sale_date, branch_code, invoice_no, normalized_tag_id) AS (
            VALUES ${valueList}
        )
        SELECT pg_advisory_xact_lock(
                   hashtextextended(
                       CONCAT_WS(E'\\x1f', source_sale_date, branch_code, invoice_no, normalized_tag_id),
                       0
                   )
               )
          FROM requested
         ORDER BY source_sale_date, branch_code, invoice_no, normalized_tag_id
    `, sourceKeyParams(items));
};

const lockCurrentActions = async (client, items) => {
    const valueList = valuesSql(items.length, 4);
    await client.query(`
        WITH requested(source_sale_date, branch_code, invoice_no, normalized_tag_id) AS (
            VALUES ${valueList}
        )
        SELECT a.id
          FROM sales.replenishment_action_log a
          JOIN requested r
            ON a.source_sale_date = r.source_sale_date::date
           AND a.source_branch_code = r.branch_code
           AND a.source_invoice_no = r.invoice_no
           AND a.normalized_tag_id = r.normalized_tag_id
         WHERE a.is_current
         ORDER BY a.source_sale_date, a.source_branch_code, a.source_invoice_no, a.normalized_tag_id
         FOR UPDATE OF a
    `, sourceKeyParams(items));
};

const findEligibleItems = async (client, items) => {
    const from = items[0].saleDate;
    const to = items[items.length - 1].saleDate;
    const valueList = valuesSql(items.length, 4, 3);
    const params = [from, to, ...sourceKeyParams(items)];
    const { rows } = await client.query(`${ELIGIBLE_CTES},
requested(source_sale_date, branch_code, invoice_no, normalized_tag_id) AS (
    VALUES ${valueList}
)
SELECT e.*,
       e.source_sale_date::text AS source_sale_date_text,
       portal_order.status AS portal_order_status
  FROM eligible e
  LEFT JOIN vendors.orders portal_order ON portal_order.id = e.vendor_order_id
  JOIN requested r
    ON e.source_sale_date = r.source_sale_date::date
   AND e.branch_code = r.branch_code
   AND e.invoice_no = r.invoice_no
   AND e.normalized_tag_id = r.normalized_tag_id
 ORDER BY e.source_sale_date, e.branch_code, e.invoice_no, e.normalized_tag_id`, params);
    return rows;
};

/* One row per requested piece (never grouped): the send and the preview group
   them themselves with the list's rule (groupWhatIsSoldDesigns), and
   has_piece_photos is the list's photo test, so both pick the list's
   representative. */
const findResolvedItems = async (client, items, { eligibleOnly = true } = {}) => {
    const from = items[0].saleDate;
    const to = items[items.length - 1].saleDate;
    const valueList = valuesSql(items.length, 4, 3);
    const params = [from, to, ...sourceKeyParams(items)];
    const photos = await piecePhotoTableExists(client);
    const { rows } = await client.query(`${RESOLVED_WORK_ITEM_CTES},
requested(source_sale_date, branch_code, invoice_no, normalized_tag_id) AS (
    VALUES ${valueList}
)
SELECT w.*,
       w.source_sale_date::text AS source_sale_date_text,
       ${photos ? piecePhotoExistsSql('w') : 'FALSE'} AS has_piece_photos,
       ${pieceIsOrderLineSql('w')} AS is_order_line
  FROM work_items w
  JOIN requested r
    ON w.source_sale_date = r.source_sale_date::date
   AND w.branch_code = r.branch_code
   AND w.invoice_no = r.invoice_no
   AND w.normalized_tag_id = r.normalized_tag_id
 ${eligibleOnly ? 'WHERE w.current_eligible' : ''}
 ORDER BY w.source_sale_date, w.branch_code, w.invoice_no, w.normalized_tag_id`, params);
    return rows;
};

const findResolvedEligibleItems = (client, items) => findResolvedItems(client, items);

/* Every requested piece the list shows, a returned (no longer eligible)
   piece's retained snapshot too: an action reads its design from it. */
const findResolvedWorkItems = (client, items) => findResolvedItems(client, items, { eligibleOnly: false });

const staleKeysFor = (requested, eligibleRows) => {
    const found = new Set(eligibleRows.map((row) => keyOf({
        saleDate: row.source_sale_date_text,
        branchCode: row.branch_code,
        invoiceNo: row.invoice_no,
        normalizedTagId: row.normalized_tag_id,
    })));
    return requested.filter((item) => !found.has(keyOf(item))).map(publicKey);
};

const retireCurrentRows = async (client, items) => {
    const valueList = valuesSql(items.length, 4);
    await client.query(`
        WITH requested(source_sale_date, branch_code, invoice_no, normalized_tag_id) AS (
            VALUES ${valueList}
        )
        UPDATE sales.replenishment_action_log a
           SET is_current = FALSE
          FROM requested r
         WHERE a.is_current
           AND a.source_sale_date = r.source_sale_date::date
           AND a.source_branch_code = r.branch_code
           AND a.source_invoice_no = r.invoice_no
           AND a.normalized_tag_id = r.normalized_tag_id
    `, sourceKeyParams(items));
};

const replacementGroupKey = (row) => `${Number(row.portal_vendor_id)}\u001f${Number(row.branch_id)}`;

const normalizePortalOrder = (order) => ({
    id: Number(order?.id),
    orderNo: order?.order_no || order?.orderNo || null,
    vendorId: Number(order?.vendor_id ?? order?.vendorId),
    vendorName: order?.vendor_name || order?.vendorName || null,
    branchId: Number(order?.branch_id ?? order?.branchId),
    status: order?.status || null,
    sentAt: order?.sent_at || order?.sentAt || null,
});

/* A request may carry MAX_REQUEST_PIECES pieces; at 32 columns a row, one
   INSERT of them all would come near PostgreSQL's 65535-parameter limit. */
const TRANSITION_INSERT_CHUNK = 500;

/* ordersByRow: rowKeyOf(piece) → the portal order the piece went out in. A
   duplicate piece of a design gets the order of its design's one line. */
const insertTransitions = async (client, rows, request, actor, batchId, ordersByRow = new Map()) => {
    const columns = [
        'batch_id', 'source_sale_date', 'source_branch_id', 'source_branch_code', 'source_invoice_no',
        'source_tag_id', 'normalized_tag_id', 'category', 'product_name', 'showroom_name',
        'vendor_name', 'vendor_tag_id', 'gross_weight', 'net_weight',
        'diamond_carat', 'age', 'age_in_ho', 'action_status', 'order_reference',
        'skip_reason', 'note', 'portal_vendor_id', 'portal_vendor_name',
        'vendor_order_id', 'vendor_order_no', 'portal_sent_at', 'vendor_instructions',
        'actor_account_type', 'actor_id', 'actor_name',
        'actor_role', 'is_current',
    ];
    const actorName = actor?.full_name || actor?.email || actor?.emp_code || actor?.role || 'Unknown user';
    let rowCount = 0;
    for (let start = 0; start < rows.length; start += TRANSITION_INSERT_CHUNK) {
        const chunk = rows.slice(start, start + TRANSITION_INSERT_CHUNK);
        const params = [];
        for (const row of chunk) {
            const portalOrder = ordersByRow.get(rowKeyOf(row)) || null;
            const normalizedOrder = portalOrder ? normalizePortalOrder(portalOrder) : null;
            params.push(
                batchId,
                row.source_sale_date_text,
                row.branch_id || null,
                row.branch_code,
                row.invoice_no,
                row.tag_id,
                row.normalized_tag_id,
                row.category,
                row.product_name || null,
                row.showroom_name,
                row.vendor_name || null,
                row.vendor_tag_id || null,
                row.gross_weight,
                row.net_weight,
                row.diamond_carat,
                row.age,
                row.age_in_ho,
                request.action,
                normalizedOrder?.orderNo || request.orderReference || null,
                request.reason,
                request.note,
                normalizedOrder?.vendorId || null,
                normalizedOrder?.vendorName || row.portal_vendor_name || null,
                normalizedOrder?.id || null,
                normalizedOrder?.orderNo || null,
                normalizedOrder?.sentAt || null,
                request.vendorInstructions || null,
                actor?.account_type || null,
                actor?.sub === null || actor?.sub === undefined ? null : String(actor.sub),
                actorName,
                actor?.role || 'unknown',
                true,
            );
        }
        const valueList = valuesSql(chunk.length, columns.length);
        const result = await client.query(`
            INSERT INTO sales.replenishment_action_log (${columns.join(', ')})
            VALUES ${valueList}
        `, params);
        rowCount += result.rowCount;
    }
    return { rowCount };
};

const defaultActionDependencies = Object.freeze({
    ensureSchema,
    connect: () => pool.connect(),
    getSyncFreshness,
    lockSalesTransactionsForDecision,
    lockRequestedItems,
    lockCurrentActions,
    findEligibleItems,
    findResolvedWorkItems,
    retireCurrentRows,
    insertTransitions,
    createBatchId: () => crypto.randomUUID(),
});

/* A requested piece an action leaves as it is (see applyWhatIsSoldActions). */
const unchangedPiece = (item) => ({
    ...publicKey(item),
    code: 'NO_LONGER_ELIGIBLE',
    message: 'This piece was returned after its order, so it is left as it is.',
});

/**
 * Skip or reopen requested pieces (the screen names every piece of each
 * row). A row can hold a piece returned after its order: its retained
 * snapshot is no longer eligible. Such a piece is left as it is, and listed
 * in `unchanged`, while another requested piece of its design is eligible,
 * so it never blocks its design's action and is never reopened itself; a
 * piece with no eligible piece of its design is still STALE_ITEMS. The
 * pieces must go to one recipient (pieceRecipientKey), as one row's do.
 */
export const applyWhatIsSoldActions = async (body, actor, overrides = {}) => {
    const dependencies = { ...defaultActionDependencies, ...overrides };
    const request = normalizeActionRequest(body);
    await dependencies.ensureSchema();
    const client = await dependencies.connect();
    try {
        await client.query('BEGIN');

        const from = request.items.reduce((value, item) => item.saleDate < value ? item.saleDate : value, request.items[0].saleDate);
        const to = request.items.reduce((value, item) => item.saleDate > value ? item.saleDate : value, request.items[0].saleDate);
        const freshness = await dependencies.getSyncFreshness(from, to, client);
        if (!freshness.ready) {
            throw errorWith(409, 'The selected closed-date sales sync is not ready yet.', 'SYNC_NOT_READY', { freshness });
        }

        await dependencies.lockSalesTransactionsForDecision(client);
        await dependencies.lockRequestedItems(client, request.items);
        await dependencies.lockCurrentActions(client, request.items);
        const eligibleRows = await dependencies.findEligibleItems(client, request.items);
        const eligibleKeys = new Set(eligibleRows.map(rowKeyOf));
        const resolvedRows = await dependencies.findResolvedWorkItems(client, request.items);
        const resolvedByKey = new Map(resolvedRows.map((row) => [rowKeyOf(row), row]));
        const eligibleDesigns = new Set(resolvedRows
            .filter((row) => eligibleKeys.has(rowKeyOf(row)))
            .map(replenishmentGroupKey));
        const staleKeys = [];
        const unchanged = [];
        for (const item of request.items) {
            if (eligibleKeys.has(keyOf(item))) continue;
            const snapshot = resolvedByKey.get(keyOf(item));
            if (snapshot && !snapshot.current_eligible && eligibleDesigns.has(replenishmentGroupKey(snapshot))) {
                unchanged.push(unchangedPiece(item));
            } else {
                staleKeys.push(publicKey(item));
            }
        }
        if (staleKeys.length) {
            throw errorWith(409, 'Some selected pieces are no longer eligible. Refresh and try again.', 'STALE_ITEMS', { staleKeys });
        }

        if (eligibleRows.length > 1) {
            /* One recipient, not one spelling: "S.K. Jewellers" and "SK
               JEWELLERS" of one portal account are one row of the list. */
            const recipients = new Set(eligibleRows.map((row) => pieceRecipientKey(resolvedByKey.get(rowKeyOf(row)) || row)));
            if (recipients.has('') || recipients.size !== 1) {
                throw errorWith(400, 'Bulk actions can contain pieces from one non-empty vendor only.', 'MIXED_VENDOR_BULK');
            }
        }

        const linkedPortalOrders = request.action === 'pending'
            ? eligibleRows.filter((row) => (
                row.workflow_status === 'ordered'
                && row.vendor_order_id
                && !isPortalOrderReopenable(row.portal_order_status)
            ))
            : [];
        if (linkedPortalOrders.length) {
            throw errorWith(
                409,
                'A portal-linked order cannot be reopened from this queue. Manage the real vendor order first.',
                'PORTAL_ORDER_REOPEN_NOT_ALLOWED',
                {
                    items: linkedPortalOrders.map((row) => ({
                        saleDate: row.source_sale_date_text,
                        branchCode: row.branch_code,
                        invoiceNo: row.invoice_no,
                        tagId: row.tag_id,
                        portalOrderId: row.vendor_order_id,
                        portalOrderNo: row.vendor_order_no_snapshot || null,
                    })),
                },
            );
        }

        const invalidTransitions = eligibleRows.filter((row) => {
            if (request.action === 'pending') return !['ordered', 'skipped'].includes(row.workflow_status);
            return row.workflow_status !== 'pending';
        });
        if (invalidTransitions.length) {
            throw errorWith(409, 'One or more items changed status. Refresh and try again.', 'INVALID_TRANSITION', {
                items: invalidTransitions.map((row) => ({
                    saleDate: row.source_sale_date_text,
                    branchCode: row.branch_code,
                    invoiceNo: row.invoice_no,
                    tagId: row.tag_id,
                    currentStatus: row.workflow_status,
                })),
            });
        }

        const batchId = dependencies.createBatchId();
        /* Only the pieces that change: a returned piece keeps its snapshot. */
        await dependencies.retireCurrentRows(client, request.items.filter((item) => eligibleKeys.has(keyOf(item))));
        const inserted = await dependencies.insertTransitions(client, eligibleRows, request, actor, batchId);
        await client.query('COMMIT');
        return {
            batchId,
            action: request.action,
            updated: inserted.rowCount,
            items: eligibleRows.map((row) => ({
                saleDate: row.source_sale_date_text,
                branchCode: row.branch_code,
                invoiceNo: row.invoice_no,
                tagId: row.tag_id,
            })),
            unchanged,
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (err?.code === '23505') {
            throw errorWith(409, 'Some selected pieces changed while the action was being saved. Refresh and try again.', 'STALE_ITEMS', {
                staleKeys: request.items.map(publicKey),
            });
        }
        throw err;
    } finally {
        client.release();
    }
};

export const buildReplacementLine = (row) => {
    const sourceOccurrence = [
        row.source_sale_date_text || row.source_sale_date,
        row.branch_code,
        row.invoice_no,
        row.normalized_tag_id || String(row.tag_id || '').trim().toUpperCase(),
    ].join('\u001f');
    return {
        sourceLineKey: `WIS-${crypto.createHash('sha256').update(sourceOccurrence).digest('hex').slice(0, 32).toUpperCase()}`,
        vendorProductCode: String(row.vendor_tag_id || '').trim(),
        productName: String(row.product_name || '').trim(),
        category: row.category,
        grossWeight: numericOrNull(row.gross_weight),
        netWeight: numericOrNull(row.net_weight),
        diamondCarat: numericOrNull(row.diamond_carat),
        quantity: 1,
    };
};

const rowKeyOf = (row) => keyOf({
    saleDate: row.source_sale_date_text,
    branchCode: row.branch_code,
    invoiceNo: row.invoice_no,
    normalizedTagId: row.normalized_tag_id,
});

const rowPublicKey = (row) => ({
    saleDate: row.source_sale_date_text,
    branchCode: row.branch_code,
    invoiceNo: row.invoice_no,
    tagId: row.tag_id,
});

/** sourceLineKey → the sold piece behind each line of one replacement group
 * (a design's representative). group.rows and group.lines are built in the
 * same order. */
export const replacementSourceItems = (group) => new Map(
    group.rows.map((row, index) => [group.lines[index].sourceLineKey, rowPublicKey(row)]),
);

/* The unit separator keyOf joins a key's parts with. */
const KEY_PART_SEPARATOR = String.fromCharCode(31);

/* PostgreSQL's BTRIM: spaces only. */
const btrim = (value) => String(value ?? '').replace(/^ +| +$/g, '');

/**
 * The list row a piece belongs to (owner decision 18-Oct-2026, unique vendor
 * tag id), the same key as keyed_items.group_key in the list SQL: one
 * showroom (the branch, as an order has; its code only when unmapped), one
 * recipient (pieceRecipientKey), one vendor tag id and one queue bucket
 * (pending, skipped, each portal order). A piece with no vendor tag id is a
 * row of its own.
 */
export const replenishmentGroupKey = (row) => {
    const vendorTag = btrim(row.vendor_tag_id);
    if (!vendorTag) {
        return ['piece', row.source_sale_date_text || row.source_sale_date, row.branch_code, row.invoice_no, row.normalized_tag_id]
            .join(KEY_PART_SEPARATOR);
    }
    const branchId = numericOrNull(row.branch_id);
    return [
        'design',
        branchId === null ? `code:${row.branch_code}` : String(branchId),
        pieceRecipientKey(row) || 'sales:',
        vendorTag.toUpperCase(),
        row.workflow_status,
        row.workflow_status === 'ordered' ? String(row.vendor_order_id ?? '') : '',
    ].join(KEY_PART_SEPARATOR);
};

/* Who a piece goes to: its portal vendor when resolved, else its sales vendor
   name (the recipient part of the list's group key). '' when it has neither. */
export function pieceRecipientKey(row) {
    const portalVendorId = numericOrNull(row.portal_vendor_id);
    if (portalVendorId !== null) return `portal:${portalVendorId}`;
    const name = btrim(row.vendor_name).toUpperCase();
    return name ? `sales:${name}` : '';
}

/* Plain code-unit order, as COLLATE "C" compares the list's keys. */
const compareText = (left, right) => {
    const a = String(left ?? '');
    const b = String(right ?? '');
    if (a < b) return -1;
    return a > b ? 1 : 0;
};

/**
 * The representative of a row's pieces comes first (ranked_items in the list
 * SQL is the same rule): ready to send, then still eligible, then its portal
 * order's line (is_order_line), then with What Is Sold photos
 * (has_piece_photos), then the earliest sale date, invoice no and tag id. Its
 * fields are the row's, its key the row's key and its line the order line.
 */
export const representativeOrder = (left, right) => (
    Number(Boolean(right.ready_to_send)) - Number(Boolean(left.ready_to_send))
    || Number(Boolean(right.current_eligible)) - Number(Boolean(left.current_eligible))
    || Number(Boolean(right.is_order_line)) - Number(Boolean(left.is_order_line))
    || Number(Boolean(right.has_piece_photos)) - Number(Boolean(left.has_piece_photos))
    || compareText(left.source_sale_date_text || left.source_sale_date, right.source_sale_date_text || right.source_sale_date)
    || compareText(left.invoice_no, right.invoice_no)
    || compareText(left.tag_id, right.tag_id)
    || compareText(left.normalized_tag_id, right.normalized_tag_id)
);

/**
 * Requested pieces as the list's rows ("designs"): { key, representative,
 * pieces } with the pieces in representativeOrder, in the order each
 * design's first piece comes.
 */
export const groupWhatIsSoldDesigns = (rows) => {
    const designs = new Map();
    for (const row of rows) {
        const key = replenishmentGroupKey(row);
        if (!designs.has(key)) designs.set(key, []);
        designs.get(key).push(row);
    }
    return [...designs.entries()].map(([key, pieces]) => {
        const ordered = [...pieces].sort(representativeOrder);
        return { key, representative: ordered[0], pieces: ordered };
    });
};

/* A piece blocked only by its own details goes with its design's ready
   representative as a covered duplicate (its own line is never made). */
const PIECE_SPEC_BLOCK_CODES = new Set([
    'MISSING_PRODUCT_NAME', 'INVALID_PRODUCT_NAME', 'INVALID_DIAMOND_SPEC', 'INVALID_PRODUCT_SPEC',
]);

/* The pieces that stop a design from being sent: all of them when none is
   ready, else the pieces blocked for more than their own details. */
const designBlockingPieces = (design) => (design.representative.ready_to_send
    ? design.pieces.filter((row) => !row.ready_to_send && !PIECE_SPEC_BLOCK_CODES.has(row.block_reason_code))
    : design.pieces);

/*
 * One replacement order per portal vendor and showroom (owner decision
 * 18-Oct-2026: one vendor's designs go together, like a catalog order), one
 * line of quantity 1 per design from its representative. group.rows[i] is the
 * representative behind group.lines[i], group.designs[i] every piece of that
 * line, and group.pieces every piece the order covers.
 */
const replacementOrdersFromDesigns = (designs) => {
    const groups = new Map();
    for (const design of designs) {
        const row = design.representative;
        const key = replacementGroupKey(row);
        const group = groups.get(key) || {
            key,
            vendorId: Number(row.portal_vendor_id),
            vendorName: row.portal_vendor_name || '',
            branchId: Number(row.branch_id),
            rows: [],
            lines: [],
            designs: [],
            pieces: [],
        };
        group.rows.push(row);
        group.lines.push(buildReplacementLine(row));
        group.designs.push(design.pieces);
        group.pieces.push(...design.pieces);
        groups.set(key, group);
    }
    return [...groups.values()].sort((left, right) => (
        left.vendorId - right.vendorId || left.branchId - right.branchId
    ));
};

/** The replacement orders of sendable pieces: one line per design (groupWhatIsSoldDesigns). */
export const groupReplacementRows = (rows) => replacementOrdersFromDesigns(groupWhatIsSoldDesigns(rows));

/* An order holds at most MAX_ORDER_LINES lines (vendorOrder.service.js). */
const tooManyOrderLinesMessage = (group) => {
    const showroom = group.rows[0]?.showroom_name || group.rows[0]?.branch_code || 'one showroom';
    return `A vendor order holds at most ${MAX_ORDER_LINES} designs. ${group.vendorName || 'One vendor'} has `
        + `${group.lines.length} for ${showroom} in this send; send fewer at once.`;
};

/* A send keeps the recipient it resolved by exact name (owner decision
   4-Oct-2026) as a saved mapping, so a later account of the same name or a
   rename cannot move this vendor's next pieces. A mapping saved meanwhile
   is left as it is. */
const persistExactNameMappings = async (client, rows, actor) => {
    const byVendor = new Map();
    for (const row of rows) {
        const name = String(row.vendor_name || '').trim();
        if (row.mapping_source !== 'exact_name' || !name || numericOrNull(row.portal_vendor_id) === null) continue;
        if (!byVendor.has(name.toUpperCase())) byVendor.set(name.toUpperCase(), { name, vendorId: Number(row.portal_vendor_id) });
    }
    if (!byVendor.size) return;
    const actorType = ['admin', 'employee'].includes(actor?.account_type) ? actor.account_type : null;
    const actorId = Number.isInteger(Number(actor?.sub)) ? Number(actor.sub) : null;
    const actorName = actor?.full_name || actor?.email || actor?.emp_code || actor?.role || 'Unknown user';
    for (const { name, vendorId } of byVendor.values()) {
        await client.query(`
            INSERT INTO vendors.source_vendor_mappings
                (source_system, raw_vendor_name, normalized_vendor_name, vendor_id, is_active,
                 created_by_type, created_by_id, created_by_name,
                 updated_by_type, updated_by_id, updated_by_name)
            VALUES ($1, $2, UPPER(BTRIM($2)), $3, TRUE, $4, $5, $6, $4, $5, $6)
            ON CONFLICT (source_system, normalized_vendor_name) DO NOTHING
        `, [SOURCE_VENDOR_SYSTEM, name, vendorId, actorType, actorId, actorName]);
    }
};

export const setWhatIsSoldVendorMapping = async (body, actor) => {
    const request = normalizeVendorMappingRequest(body);
    await ensureSchema();
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockSourceVendorNames(client, [request.sourceVendorName]);
        const accountResult = await client.query(`
            SELECT id, vendor_name, is_active
              FROM vendors.accounts
             WHERE id = $1
             FOR SHARE
        `, [request.vendorAccountId]);
        const account = accountResult.rows[0];
        if (!account) {
            throw errorWith(404, 'Vendor portal account was not found.', 'VENDOR_ACCOUNT_NOT_FOUND');
        }
        if (!account.is_active) {
            throw errorWith(409, 'The selected vendor portal account is inactive.', 'VENDOR_ACCOUNT_INACTIVE');
        }

        const actorType = ['admin', 'employee'].includes(actor?.account_type) ? actor.account_type : null;
        const actorId = Number.isInteger(Number(actor?.sub)) ? Number(actor.sub) : null;
        const actorName = actor?.full_name || actor?.email || actor?.emp_code || actor?.role || 'Unknown user';
        const result = await client.query(`
            INSERT INTO vendors.source_vendor_mappings
                (source_system, raw_vendor_name, normalized_vendor_name, vendor_id, is_active,
                 created_by_type, created_by_id, created_by_name,
                 updated_by_type, updated_by_id, updated_by_name)
            VALUES ($1, $2, UPPER(BTRIM($2)), $3, TRUE, $4, $5, $6, $4, $5, $6)
            ON CONFLICT (source_system, normalized_vendor_name)
            DO UPDATE SET
                raw_vendor_name = EXCLUDED.raw_vendor_name,
                vendor_id = EXCLUDED.vendor_id,
                is_active = TRUE,
                updated_by_type = EXCLUDED.updated_by_type,
                updated_by_id = EXCLUDED.updated_by_id,
                updated_by_name = EXCLUDED.updated_by_name,
                updated_at = NOW()
            RETURNING id, source_system, raw_vendor_name, normalized_vendor_name,
                      vendor_id, is_active, updated_at
        `, [
            SOURCE_VENDOR_SYSTEM,
            request.sourceVendorName,
            request.vendorAccountId,
            actorType,
            actorId,
            actorName,
        ]);
        await client.query('COMMIT');
        const mapping = result.rows[0];
        return {
            mapping: {
                id: Number(mapping.id),
                sourceSystem: mapping.source_system,
                sourceVendorName: mapping.raw_vendor_name,
                normalizedVendorName: mapping.normalized_vendor_name,
                vendorAccountId: Number(mapping.vendor_id),
                portalVendorName: account.vendor_name,
                active: Boolean(mapping.is_active),
                updatedAt: mapping.updated_at,
            },
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
};

const defaultSendDependencies = Object.freeze({
    ensureSchema,
    connect: () => pool.connect(),
    getSyncFreshness,
    lockSalesTransactionsForDecision,
    lockRequestedItems,
    lockCurrentActions,
    lockSourceVendorNames,
    lockVendorResolutionRows,
    findResolvedEligibleItems,
    retireCurrentRows,
    insertTransitions,
    createOrder: createAndSendReplacementOrderTx,
    notifyOrder: notifyReplacementOrderSent,
    createBatchId: () => crypto.randomUUID(),
    lockCapacityTx,
    beginOrderRequestTx,
    finishOrderBatchRequestTx,
    authorizeStockBranchTx,
    recordCapacityRejection,
});

/* Queue decisions made by this service before any order is attempted. They
   are not capacity rejections and are not written to the capacity audit. */
const QUEUE_DECISION_CODES = new Set([
    'SYNC_NOT_READY', 'STALE_ITEMS', 'VENDOR_MAPPING_CHANGED', 'INVALID_TRANSITION', 'ORDER_BLOCKED',
    'TOO_MANY_ORDER_LINES',
]);

export const sendWhatIsSoldToVendors = async (body, actor, overrides = {}) => {
    const dependencies = { ...defaultSendDependencies, ...overrides };
    const request = normalizeSendToVendorRequest(body);
    await dependencies.ensureSchema();
    const client = await dependencies.connect();
    let createdOrders = [];
    let response;
    try {
        await client.query('BEGIN');
        // Use the same lock order as catalog/norm/stock writers. Read the durable
        // result before checking mutable sales eligibility on a repeated send.
        await dependencies.lockCapacityTx(client);
        const identity = await dependencies.beginOrderRequestTx(client, {
            actor, key: body.requestKey,
            payload: { operation: 'replacement-send', ...request,
                items: [...request.items].sort((a, b) => keyOf(a).localeCompare(keyOf(b))) },
        });
        if (identity.response) {
            for (const branchId of new Set(identity.response.orders.map(order => order.branchId))) {
                await dependencies.authorizeStockBranchTx(client, branchId, actor);
            }
            await client.query('COMMIT');
            return { ...identity.response, replayed: true, notificationFailures: null };
        }
        const from = request.items.reduce((value, item) => item.saleDate < value ? item.saleDate : value, request.items[0].saleDate);
        const to = request.items.reduce((value, item) => item.saleDate > value ? item.saleDate : value, request.items[0].saleDate);
        const freshness = await dependencies.getSyncFreshness(from, to, client);
        if (!freshness.ready) {
            throw errorWith(409, 'The selected closed-date sales sync is not ready yet.', 'SYNC_NOT_READY', { freshness });
        }

        await dependencies.lockSalesTransactionsForDecision(client);
        await dependencies.lockRequestedItems(client, request.items);
        await dependencies.lockCurrentActions(client, request.items);
        let eligibleRows = await dependencies.findResolvedEligibleItems(client, request.items);
        const staleKeys = staleKeysFor(request.items, eligibleRows);
        if (staleKeys.length) {
            throw errorWith(409, 'Some selected pieces are no longer eligible. Nothing was sent.', 'STALE_ITEMS', { staleKeys });
        }

        const initialVendorByKey = new Map(eligibleRows.map((row) => [
            keyOf({
                saleDate: row.source_sale_date_text,
                branchCode: row.branch_code,
                invoiceNo: row.invoice_no,
                normalizedTagId: row.normalized_tag_id,
            }),
            normalizedSourceVendor(row.vendor_name),
        ]));
        const initialPortalVendorByKey = new Map(eligibleRows.map((row) => [
            keyOf({
                saleDate: row.source_sale_date_text,
                branchCode: row.branch_code,
                invoiceNo: row.invoice_no,
                normalizedTagId: row.normalized_tag_id,
            }),
            numericOrNull(row.portal_vendor_id),
        ]));
        const expectedPortalVendorByKey = new Map(request.items.map((item) => [
            keyOf(item),
            item.expectedPortalVendorId,
        ]));
        const sourceVendorNames = eligibleRows.map((row) => row.vendor_name);
        await dependencies.lockSourceVendorNames(client, sourceVendorNames);
        await dependencies.lockVendorResolutionRows(client, sourceVendorNames);

        /* Re-resolve only after both the shared vendor-name advisory locks and
         * mapping/account row locks are held.  A concurrent explicit remap can
         * therefore never route this request using a stale portal account. */
        eligibleRows = await dependencies.findResolvedEligibleItems(client, request.items);
        const refreshedStaleKeys = staleKeysFor(request.items, eligibleRows);
        if (refreshedStaleKeys.length) {
            throw errorWith(409, 'Some selected pieces changed while vendor mapping was being locked. Nothing was sent.', 'STALE_ITEMS', {
                staleKeys: refreshedStaleKeys,
            });
        }
        const changedVendorRows = eligibleRows.filter((row) => initialVendorByKey.get(keyOf({
            saleDate: row.source_sale_date_text,
            branchCode: row.branch_code,
            invoiceNo: row.invoice_no,
            normalizedTagId: row.normalized_tag_id,
        })) !== normalizedSourceVendor(row.vendor_name));
        if (changedVendorRows.length) {
            throw errorWith(409, 'The sales vendor changed while the order was being prepared. Refresh and try again.', 'STALE_ITEMS', {
                staleKeys: changedVendorRows.map((row) => ({
                    saleDate: row.source_sale_date_text,
                    branchCode: row.branch_code,
                    invoiceNo: row.invoice_no,
                    tagId: row.tag_id,
                })),
            });
        }

        const changedMappingRows = eligibleRows.filter((row) => {
            const itemKey = keyOf({
                saleDate: row.source_sale_date_text,
                branchCode: row.branch_code,
                invoiceNo: row.invoice_no,
                normalizedTagId: row.normalized_tag_id,
            });
            const initialPortalVendorId = initialPortalVendorByKey.get(itemKey);
            const lockedPortalVendorId = numericOrNull(row.portal_vendor_id);
            const expectedPortalVendorId = expectedPortalVendorByKey.get(itemKey);
            return lockedPortalVendorId !== expectedPortalVendorId
                || initialPortalVendorId !== lockedPortalVendorId;
        });
        if (changedMappingRows.length) {
            const items = changedMappingRows.map((row) => {
                const itemKey = keyOf({
                    saleDate: row.source_sale_date_text,
                    branchCode: row.branch_code,
                    invoiceNo: row.invoice_no,
                    normalizedTagId: row.normalized_tag_id,
                });
                return {
                    saleDate: row.source_sale_date_text,
                    branchCode: row.branch_code,
                    invoiceNo: row.invoice_no,
                    tagId: row.tag_id,
                    expectedPortalVendorId: expectedPortalVendorByKey.get(itemKey),
                    currentPortalVendorId: numericOrNull(row.portal_vendor_id),
                };
            });
            throw errorWith(
                409,
                'Vendor mapping changed while the order was being prepared. Refresh before sending.',
                'VENDOR_MAPPING_CHANGED',
                { items, details: { items } },
            );
        }

        const changedItems = eligibleRows.filter((row) => row.workflow_status !== 'pending');
        if (changedItems.length) {
            throw errorWith(409, 'One or more pieces were already actioned. Nothing was sent.', 'INVALID_TRANSITION', {
                items: changedItems.map((row) => ({
                    ...publicKey({
                        saleDate: row.source_sale_date_text,
                        branchCode: row.branch_code,
                        invoiceNo: row.invoice_no,
                        tagId: row.tag_id,
                    }),
                    currentStatus: row.workflow_status,
                    queueStatus: row.queue_status,
                })),
            });
        }

        /* A row of the list is one design (owner decision 18-Oct-2026): its
           representative becomes the order line and its other pieces go with
           it. A design with no ready piece is refused, as one piece was. */
        const designs = groupWhatIsSoldDesigns(eligibleRows);
        const blockedItems = designs.flatMap(designBlockingPieces);
        if (blockedItems.length) {
            const items = blockedItems.map((row) => ({
                saleDate: row.source_sale_date_text,
                branchCode: row.branch_code,
                invoiceNo: row.invoice_no,
                tagId: row.tag_id,
                blockReasonCode: row.block_reason_code || 'ORDER_BLOCKED',
                blockReason: row.block_reason || 'This piece is not ready to send.',
            }));
            throw errorWith(409, 'Some selected pieces are blocked. Nothing was sent.', 'ORDER_BLOCKED', {
                items,
                details: { blockedItems: items },
            });
        }

        const groups = replacementOrdersFromDesigns(designs);
        const oversized = groups.find((group) => group.lines.length > MAX_ORDER_LINES);
        if (oversized) {
            throw errorWith(400, tooManyOrderLinesMessage(oversized), 'TOO_MANY_ORDER_LINES');
        }
        /* No norm mapping is needed: a What Is Sold order is not limited by the
           norm (owner decision 4-Oct-2026, OWNER_DECISIONS batch 25). */
        await persistExactNameMappings(client, eligibleRows, actor);
        const batchId = dependencies.createBatchId();
        /* Every piece, the covered duplicates too, is marked ordered with the
           order its design's line went out in. */
        const ordersByRow = new Map();
        for (const group of groups) {
            const sourceItems = replacementSourceItems(group);
            let order;
            try {
                order = await dependencies.createOrder(client, {
                    vendorId: group.vendorId,
                    branchId: group.branchId,
                    lines: group.lines,
                    actor,
                    vendorInstructions: request.vendorInstructions,
                    sourceBatchId: batchId,
                    sourceItems,
                });
            } catch (error) {
                /* The order lines a capacity failure refers to are rolled back
                   with the batch; name the sold pieces instead. */
                throw attachReplacementFailureItems(error, sourceItems);
            }
            createdOrders.push(order);
            for (const piece of group.pieces) ordersByRow.set(rowKeyOf(piece), order);
        }

        await dependencies.retireCurrentRows(client, request.items);
        const inserted = await dependencies.insertTransitions(
            client,
            eligibleRows,
            {
                action: 'ordered',
                orderReference: null,
                reason: null,
                note: request.internalNote,
                vendorInstructions: request.vendorInstructions,
            },
            actor,
            batchId,
            ordersByRow,
        );
        response = {
            batchId,
            action: 'sent_to_vendor',
            updated: inserted.rowCount,
            orders: createdOrders.map(normalizePortalOrder),
            items: eligibleRows.map((row) => ({
                saleDate: row.source_sale_date_text,
                branchCode: row.branch_code,
                invoiceNo: row.invoice_no,
                tagId: row.tag_id,
            })),
        };
        await dependencies.finishOrderBatchRequestTx(client, identity.requestId, response);
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (err?.code === '23505') {
            throw errorWith(409, 'Some selected pieces changed while the order was being saved. Nothing was sent.', 'STALE_ITEMS', {
                staleKeys: request.items.map(publicKey),
            });
        }
        if (!QUEUE_DECISION_CODES.has(err?.code)) {
            /* After ROLLBACK: every order in the batch is gone, so the rejection
               has no order id. It is written outside the failed transaction and
               only records errors that carry a code and status. */
            try {
                await dependencies.recordCapacityRejection(actor, null, err);
            } catch { /* The audit write must never replace the refusal itself. */ }
        }
        throw err;
    } finally {
        client.release();
    }

    const notifications = await Promise.allSettled(
        createdOrders.map((order) => Promise.resolve().then(() => dependencies.notifyOrder(order))),
    );
    const failedNotifications = notifications.filter((item) => (
        item.status === 'rejected' || (item.status === 'fulfilled' && item.value === false)
    ));
    if (failedNotifications.length) {
        console.warn(`[what-is-sold] ${failedNotifications.length} vendor order notification(s) failed after commit.`);
    }
    return { ...response, notificationFailures: failedNotifications.length };
};

const defaultPreviewDependencies = Object.freeze({
    ensureSchema,
    connect: () => pool.connect(),
    getSyncFreshness,
    findResolvedEligibleItems,
    autoMapCodes: autoMapReplacementCodesTx,
    previewCapacity: previewReplacementOrderCapacityTx,
});

/* The queue checks sendWhatIsSoldToVendors makes on each piece alone before
   creating any order, reported per piece instead of failing the whole batch. */
const previewQueueBlock = (item, row) => {
    if (!row) {
        return { code: 'STALE_ITEMS', message: 'This piece is no longer eligible. Refresh the queue before sending.' };
    }
    if (row.workflow_status !== 'pending') {
        return { code: 'INVALID_TRANSITION', message: 'This piece was already actioned. Refresh the queue before sending.' };
    }
    if (numericOrNull(row.portal_vendor_id) !== item.expectedPortalVendorId) {
        return { code: 'VENDOR_MAPPING_CHANGED', message: 'The portal recipient changed after the queue loaded. Refresh before sending.' };
    }
    return null;
};

const previewReadinessBlock = (row) => ({
    code: row.block_reason_code || 'ORDER_BLOCKED',
    message: row.block_reason || 'This piece is not ready to send.',
});

/**
 * Send preview for What Is Sold: a dry run that is always rolled back and
 * never takes the capacity gate or a lock. It reports, per piece, whether
 * the send would accept it (ready, code, message: the queue and showroom
 * checks the send makes) and the piece's norm figures for information only,
 * because a What Is Sold order is not limited by the norm (owner decision
 * 4-Oct-2026, OWNER_DECISIONS batch 25): normCode and normMessage say why
 * figures are missing or that the piece is over its norm, and never block.
 *
 * For the figures it maps a design code with no norm mapping to the norm
 * product of the same name (autoMapReplacementCodesTx), so its transaction
 * is not READ ONLY; the rollback discards that mapping with everything else.
 * It resolves the selected pieces exactly as a send does, groups them into
 * designs (one line each) and the designs by portal vendor and showroom, and
 * reads capacity over lines that are never inserted. Pieces of one norm
 * scope are summed across vendor groups. Each requested piece reports
 * { saleDate, branchCode, invoiceNo, tagId, ready, code, message, normCode,
 * normMessage, norm, stock, commitments, requested, allowance }; a design's
 * other pieces repeat its representative's answer.
 */
export const previewWhatIsSoldCapacity = async (body, actor, overrides = {}) => {
    const dependencies = { ...defaultPreviewDependencies, ...overrides };
    const request = normalizeCapacityPreviewRequest(body);
    await dependencies.ensureSchema();
    const client = await dependencies.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        const from = request.items.reduce((value, item) => item.saleDate < value ? item.saleDate : value, request.items[0].saleDate);
        const to = request.items.reduce((value, item) => item.saleDate > value ? item.saleDate : value, request.items[0].saleDate);
        const freshness = await dependencies.getSyncFreshness(from, to, client);
        if (!freshness.ready) {
            throw errorWith(409, 'The selected closed-date sales sync is not ready yet.', 'SYNC_NOT_READY', { freshness });
        }

        const rows = await dependencies.findResolvedEligibleItems(client, request.items);
        const rowByKey = new Map(rows.map((row) => [rowKeyOf(row), row]));
        const outcomes = new Map();
        const candidates = [];
        for (const item of request.items) {
            const row = rowByKey.get(keyOf(item)) || null;
            const block = previewQueueBlock(item, row);
            if (block) outcomes.set(keyOf(item), { row, ...block });
            else candidates.push(row);
        }

        /* One staged line per design, as the send makes it. Every other
           piece of a design carries its representative's outcome, except a
           piece the send would refuse on its own (designBlockingPieces). */
        const sendableDesigns = [];
        for (const design of groupWhatIsSoldDesigns(candidates)) {
            const ready = Boolean(design.representative.ready_to_send);
            const representativeBlock = ready ? null : previewReadinessBlock(design.representative);
            for (const piece of designBlockingPieces(design)) {
                outcomes.set(rowKeyOf(piece), { row: piece, ...(representativeBlock || previewReadinessBlock(piece)) });
            }
            if (ready) sendableDesigns.push(design);
        }
        const groups = [];
        for (const group of replacementOrdersFromDesigns(sendableDesigns)) {
            if (group.lines.length <= MAX_ORDER_LINES) {
                groups.push(group);
                continue;
            }
            const block = { code: 'TOO_MANY_ORDER_LINES', message: tooManyOrderLinesMessage(group) };
            for (const piece of group.pieces) {
                if (!outcomes.has(rowKeyOf(piece))) outcomes.set(rowKeyOf(piece), { row: piece, ...block });
            }
        }
        if (groups.length) await dependencies.autoMapCodes(client, groups, actor);
        const capacity = groups.length
            ? await dependencies.previewCapacity(client, {
                groups: groups.map(({ vendorId, branchId, lines }) => ({ vendorId, branchId, lines })),
                actor,
            })
            : { lines: [], scopes: [] };
        const lineByKey = new Map((capacity.lines || []).map((line) => [line.sourceLineKey, line]));
        for (const group of groups) {
            group.designs.forEach((pieces, index) => {
                const line = lineByKey.get(group.lines[index].sourceLineKey);
                if (!line) throw new Error('The capacity preview did not return a decision for every piece.');
                for (const piece of pieces) {
                    if (!outcomes.has(rowKeyOf(piece))) outcomes.set(rowKeyOf(piece), { row: piece, ...line });
                }
            });
        }

        const items = request.items.map((item) => {
            const outcome = outcomes.get(keyOf(item));
            return {
                ...publicKey(item),
                portalVendorId: numericOrNull(outcome.row?.portal_vendor_id),
                branchId: numericOrNull(outcome.row?.branch_id),
                ready: !outcome.code,
                code: outcome.code || null,
                message: outcome.message || null,
                normCode: outcome.normCode || null,
                normMessage: outcome.normMessage || null,
                scopeId: numericOrNull(outcome.scopeId),
                norm: numericOrNull(outcome.norm),
                stock: numericOrNull(outcome.stock),
                commitments: numericOrNull(outcome.commitments),
                requested: numericOrNull(outcome.requested),
                allowance: numericOrNull(outcome.allowance),
            };
        });
        const blocked = items.filter((item) => !item.ready).length;
        return {
            ready: blocked === 0,
            normLimit: false,
            checkedAt: new Date().toISOString(),
            summary: { pieces: items.length, ready: items.length - blocked, blocked },
            items,
            scopes: capacity.scopes || [],
        };
    } finally {
        /* A preview never commits, whatever happened. */
        await client.query('ROLLBACK').catch(() => {});
        client.release();
    }
};

export const getWhatIsSoldHistory = async (rawKey = {}) => {
    await ensureSchema();
    const key = normalizeSourceItem(rawKey);
    const { rows } = await pool.query(`
        SELECT a.id,
               a.batch_id,
               a.source_branch_id,
               a.product_name,
               a.vendor_name,
               a.vendor_tag_id,
               a.action_status,
               a.order_reference,
               a.skip_reason,
               a.note,
               a.portal_vendor_id,
               a.portal_vendor_name,
               a.vendor_order_id,
               COALESCE(o.order_no, a.vendor_order_no) AS vendor_order_no,
               o.status AS portal_order_status,
               COALESCE(o.vendor_instructions, a.vendor_instructions, o.manager_remarks) AS vendor_instructions,
               o.vendor_remarks,
               COALESCE(a.portal_sent_at, o.sent_at) AS portal_sent_at,
               o.confirmed_at AS portal_confirmed_at,
               o.dispatched_at AS portal_dispatched_at,
               o.dispatch_reference AS portal_dispatch_reference,
               o.rejected_at AS portal_rejected_at,
               o.cancelled_at AS portal_cancelled_at,
               o.completed_at AS portal_completed_at,
               a.actor_account_type,
               a.actor_id,
               a.actor_name,
               a.actor_role,
               a.acted_at,
               a.is_current
          FROM sales.replenishment_action_log a
          LEFT JOIN vendors.orders o ON o.id = a.vendor_order_id
         WHERE a.source_sale_date = $1::date
           AND a.source_branch_code = $2
           AND a.source_invoice_no = $3
           AND a.normalized_tag_id = $4
         ORDER BY a.acted_at DESC, a.id DESC
    `, [key.saleDate, key.branchCode, key.invoiceNo, key.normalizedTagId]);
    return {
        sourceKey: publicKey(key),
        history: rows.map((row) => ({
            id: row.id,
            batchId: row.batch_id,
            status: row.action_status,
            queueStatus: deriveQueueStatus({
                workflowStatus: row.action_status,
                portalOrderId: row.vendor_order_id,
                portalOrderStatus: row.portal_order_status,
            }),
            branchId: numericOrNull(row.source_branch_id),
            productName: row.product_name || '',
            sourceVendorName: row.vendor_name || '',
            vendorProductCode: row.vendor_tag_id || '',
            orderReference: row.order_reference || null,
            reason: row.skip_reason || null,
            note: row.note || null,
            portalVendorId: numericOrNull(row.portal_vendor_id),
            portalVendorName: row.portal_vendor_name || '',
            portalOrderId: numericOrNull(row.vendor_order_id),
            portalOrderNo: row.vendor_order_no || null,
            portalOrderStatus: row.portal_order_status || null,
            portalOrderStatusLabel: PORTAL_ORDER_STATUS_LABELS[row.portal_order_status] || null,
            vendorInstructions: row.vendor_instructions || null,
            vendorRemarks: row.vendor_remarks || null,
            portalSentAt: row.portal_sent_at || null,
            portalConfirmedAt: row.portal_confirmed_at || null,
            portalDispatchedAt: row.portal_dispatched_at || null,
            portalDispatchReference: row.portal_dispatch_reference || null,
            portalRejectedAt: row.portal_rejected_at || null,
            portalCancelledAt: row.portal_cancelled_at || null,
            portalCompletedAt: row.portal_completed_at || null,
            actorAccountType: row.actor_account_type || null,
            actorId: row.actor_id || null,
            actorName: row.actor_name || null,
            actorRole: row.actor_role || null,
            actedAt: row.acted_at,
            isCurrent: Boolean(row.is_current),
        })),
    };
};

const formatDateTimeIst = (value) => value
    ? new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
    : '';

const addAutoFilter = (sheet, rowCount, columnCount) => {
    if (rowCount < 1 || columnCount < 1) return;
    sheet['!autofilter'] = {
        ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rowCount, c: columnCount - 1 } }),
    };
};

/* Rows are the screen's rows (one per design), so the counts are designs. */
const aggregateRows = (rows, keyFor) => {
    const map = new Map();
    for (const row of rows) {
        const keyParts = keyFor(row);
        const key = keyParts.join(KEY_PART_SEPARATOR);
        const existing = map.get(key) || {
            keyParts,
            designs: 0,
            netWeight: 0,
            grossWeight: 0,
            diamondCarat: 0,
        };
        existing.designs += 1;
        existing.netWeight += row.netWeight || 0;
        existing.grossWeight += row.grossWeight || 0;
        existing.diamondCarat += row.diamondCarat || 0;
        map.set(key, existing);
    }
    return [...map.values()].sort((left, right) => left.keyParts.join('|').localeCompare(right.keyParts.join('|')));
};

export const buildWhatIsSoldWorkbook = ({ filters, freshness, metadata, rows }) => {
    const workbook = XLSX.utils.book_new();

    /* Filters, generation time and sync freshness live on the standard
       'Report info' sheet (SEC-19), added first below; Summary keeps the
       title, the eligibility rules and the counts. */
    const summaryRows = [
        ['What Is Sold — Replenishment Report', ''],
        ['Diamond rule', 'Age 0–90 and Age in HO 0–90'],
        ['PJWS rule', 'Age 0–120 and Age in HO 0–120 (Antique included)'],
        ['Eligible', metadata.summary.eligible],
        ['Pending', metadata.summary.pending],
        ['Ordered', metadata.summary.ordered],
        ['Skipped', metadata.summary.skipped],
        ['Attention', metadata.summary.attention],
        ['Ready to send', metadata.summary.ready || 0],
        ['Blocked', metadata.summary.blocked || 0],
        ['Sent to vendor', metadata.summary.sent || 0],
        ['Confirmed by vendor', metadata.summary.confirmed || 0],
        ['Dispatched by vendor', metadata.summary.dispatched || 0],
        ['Rejected by vendor', metadata.summary.rejected || 0],
        ['Cancelled', metadata.summary.cancelled || 0],
        ['Completed', metadata.summary.completed || 0],
        ['Legacy manual orders', metadata.summary.manualOrdered || 0],
        ['Exported rows', rows.length],
        ['Invalid age records excluded', metadata.dataQuality.invalidAgeCount],
    ];
    const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
    summarySheet['!cols'] = [{ wch: 30 }, { wch: 42 }];
    XLSX.utils.book_append_sheet(workbook, summarySheet, 'Summary');

    const soldHeaders = [
        'Sale Date', 'Showroom', 'Branch ID', 'Branch Code', 'Category', 'Product Name',
        'Source Vendor', 'Portal Vendor ID', 'Portal Vendor Name', 'Mapping Source', 'Invoice',
        'Tag ID', 'Vendor Product Code', 'Age', 'Age in HO', 'Net Weight', 'Gross Weight',
        'Diamond Carat', 'Workflow Status', 'Queue Status', 'Ready to Send',
        'Block Reason Code', 'Block Reason', 'Current Eligibility', 'Attention',
        'Portal Order ID', 'Portal Order No', 'Portal Order Status', 'Portal Sent At',
        'Portal Confirmed At', 'Portal Dispatched At', 'Dispatch Reference', 'Portal Rejected At', 'Portal Cancelled At', 'Portal Completed At',
        'Vendor Instructions', 'Vendor Remarks', 'Order Reference', 'Skip Reason', 'Internal Note',
        'Action By', 'Actor Role', 'Action At', 'Batch ID',
    ];
    const soldRows = rows.map((row) => [
        row.saleDate,
        row.showroomName,
        row.branchId ?? '',
        row.branchCode,
        row.categoryLabel,
        row.productName,
        row.vendorName,
        row.portalVendorId ?? '',
        row.portalVendorName || '',
        row.mappingSource || '',
        row.invoiceNo,
        row.tagId,
        row.vendorProductCode,
        row.age ?? '',
        row.ageInHo ?? '',
        row.netWeight ?? '',
        row.grossWeight ?? '',
        row.diamondCarat ?? '',
        row.status,
        row.queueStatus,
        row.readyToSend ? 'Yes' : 'No',
        row.blockReasonCode || '',
        row.blockReason || '',
        row.currentEligible ? 'Eligible' : 'No longer eligible',
        row.attention ? row.attentionReason || 'Yes' : 'No',
        row.portalOrderId ?? '',
        row.portalOrderNo || '',
        row.portalOrderStatus || '',
        formatDateTimeIst(row.portalSentAt),
        formatDateTimeIst(row.portalConfirmedAt),
        formatDateTimeIst(row.portalDispatchedAt),
        row.portalDispatchReference || '',
        formatDateTimeIst(row.portalRejectedAt),
        formatDateTimeIst(row.portalCancelledAt),
        formatDateTimeIst(row.portalCompletedAt),
        row.vendorInstructions || '',
        row.vendorRemarks || '',
        row.orderReference || '',
        row.reason || '',
        row.note || '',
        row.actorName || '',
        row.actorRole || '',
        formatDateTimeIst(row.actedAt),
        row.batchId || '',
    ]);
    const soldSheet = XLSX.utils.aoa_to_sheet([soldHeaders, ...soldRows]);
    soldSheet['!cols'] = soldHeaders.map((header) => ({
        wch: Math.min(32, Math.max(10, header.length + 2)),
    }));
    addAutoFilter(soldSheet, soldRows.length, soldHeaders.length);
    XLSX.utils.book_append_sheet(workbook, soldSheet, 'Sold Designs');

    const showroomHeaders = ['Showroom', 'Branch Code', 'Category', 'Queue Status', 'Designs', 'Net Weight', 'Gross Weight', 'Diamond Carat'];
    const showroomRows = aggregateRows(rows, (row) => [row.showroomName, row.branchCode, row.categoryLabel, row.queueStatus])
        .map((row) => [...row.keyParts, row.designs, row.netWeight, row.grossWeight, row.diamondCarat]);
    const showroomSheet = XLSX.utils.aoa_to_sheet([showroomHeaders, ...showroomRows]);
    showroomSheet['!cols'] = [{ wch: 24 }, { wch: 14 }, { wch: 22 }, { wch: 12 }, { wch: 10 }, { wch: 14 }, { wch: 14 }, { wch: 15 }];
    addAutoFilter(showroomSheet, showroomRows.length, showroomHeaders.length);
    XLSX.utils.book_append_sheet(workbook, showroomSheet, 'By Showroom');

    const vendorHeaders = ['Vendor', 'Category', 'Queue Status', 'Designs', 'Net Weight', 'Gross Weight', 'Diamond Carat'];
    const vendorRows = aggregateRows(rows, (row) => [row.portalVendorName || row.vendorName || 'Unspecified', row.categoryLabel, row.queueStatus])
        .map((row) => [...row.keyParts, row.designs, row.netWeight, row.grossWeight, row.diamondCarat]);
    const vendorSheet = XLSX.utils.aoa_to_sheet([vendorHeaders, ...vendorRows]);
    vendorSheet['!cols'] = [{ wch: 30 }, { wch: 22 }, { wch: 12 }, { wch: 10 }, { wch: 14 }, { wch: 14 }, { wch: 15 }];
    addAutoFilter(vendorSheet, vendorRows.length, vendorHeaders.length);
    XLSX.utils.book_append_sheet(workbook, vendorSheet, 'By Vendor');

    appendReportInfoSheet(workbook, {
        title: 'What Is Sold — Replenishment Report',
        filters: [
            ['From', filters.from],
            ['To', filters.to],
            ['Category', filters.category ? (CATEGORY_LABELS[filters.category] || filters.category) : 'All'],
            ['Showroom', filters.branch || 'All'],
            ['Vendor', filters.vendor || 'All'],
            ['Status', filters.status],
            ['Search', filters.q || null],
        ],
        dateBasis: `Closed sale date ${filters.from} to ${filters.to}`,
        generatedAt: freshness?.generatedAt ?? new Date(),
        asOf: [['Authoritative sync', freshness.lastSuccessfulSyncAt]],
        /* requireExport('whatIsSold') admits only the replenishment roles
           (super_admin, admin, inventory), who read every showroom. */
        scopeLabel: 'All showrooms (replenishment roles)',
        details: [['Exported rows', rows.length]],
    });

    return workbook;
};

export const exportWhatIsSoldXlsx = async (rawFilters = {}) => {
    await ensureSchema();
    const filters = normalizeWhatIsSoldFilters(rawFilters);
    const client = await pool.connect();
    let freshness;
    let metadata;
    let rows;
    try {
        /* Keep summary totals and exported detail rows on one database
         * snapshot even if a team member records an action mid-export. */
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        freshness = await getSyncFreshness(filters.from, filters.to, client);
        if (!freshness.ready) {
            throw errorWith(409, 'The selected closed-date sales sync is not ready yet.', 'SYNC_NOT_READY', { freshness });
        }
        const photos = await piecePhotoTableExists(client);
        metadata = await getMetadata(filters, client, { photos });
        rows = await getRows(filters, { paginate: false, executor: client, photos });
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
    const workbook = buildWhatIsSoldWorkbook({ filters, freshness, metadata, rows });

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    const rangeStamp = filters.from === filters.to ? filters.from : `${filters.from}_to_${filters.to}`;
    return {
        buffer,
        filename: `what-is-sold-${rangeStamp}.xlsx`,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
};
