/* ───────────────────────────────────────────────────────────────────────
   Customer link overrides (W10-02, finding C360-07).

   A manual, audited correction of which customer record a bill or a Kitty
   account counts for. Storage: crm.customer_link_overrides (append-only) and
   crm.v_customer_link_current (latest event per record), from
   db/migrations/2026_09_21_customer_link_overrides.sql.

   Owner decisions (docs/implementation/OWNER_DECISIONS_2026-09-14.md):
     OQ-04  crm.customer_link_overrides (+ view) is approved.
     OQ-05  Who may link or unlink (owner decision, 19-Sep-2026, eighth
            batch U207, no longer provisional): super_admin and admin only,
            audited and reversible, no second approver, the same showroom
            only, and customer records are never merged. LINK_POLICY carries
            the label to the screen.

   Rules:
     - Source rows (payments.collections, sales.transactions,
       kitty.scheme_customer_accounts) and customer masters are never
       written. A link or unlink is one appended row.
     - Readers apply the current override AFTER the direct source link: a
       record with any override event no longer uses its source link; a
       current 'link' counts it for the chosen customer (link_method
       'manual'); a current 'unlink' counts it for nobody.
     - A record links only to a customer of its own showroom: customer IDs
       are per showroom, and every scope rule (managers, RSOs) is per
       showroom. Confirmed by the owner (OQ-05, 19-Sep-2026, U207).
     - Only bills with a payment document (payments.v_bill_net rows) can be
       linked; a sale without a document has no bill row for the customer
       readers to count.
     - Every write carries a requestKey. The same key and payload replays the
       stored result; the same key with a different payload is a 409.

   Readers in crmCustomer.service.js use the SQL fragments below inside
   withLinkOverrides(): on a database where the migration is not applied yet
   the read is retried once on source links only, and the response says
   link_overrides: 'storage_not_configured'.
   ─────────────────────────────────────────────────────────────────────── */

import { createHash } from 'node:crypto';
import { pool } from '../config/db.js';
import { operationalPagination, PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { contactMasked, maskMobile } from './contactPrivacy.service.js';
import { isCustomerKey } from './customerPurchaseHistory.service.js';
import { linkableMobileSql, linkableMobileValueSql } from './mobileIdentity.service.js';
import { readBillNetFreshness } from './paymentsStorage.service.js';

/* OB-23 (owner, 20-Sep-2026, batch 12): the third entity type. A
   'customer_identity' row is an admin's correction of WHICH PERSON a showroom
   customer record belongs to, on top of the automatic cross-showroom link that
   crmCustomer.linkedIdentity computes from the mobile number:
     entity_key = crm.customers.unique_customer_id of the showroom record
     'unlink'   it stands on its own whatever the mobile says
     'link'     it belongs with the named customer (a link the mobile does not
                give); deliberately NOT restricted to one showroom, unlike a
                bill or a Kitty account — linking across showrooms is the point.
   Storage is migrations/2026_09_25_customer_identity_links.sql, which only
   widens the approved crm.customer_link_overrides CHECK. */
export const IDENTITY_LINK_ENTITY = 'customer_identity';
export const LINK_ENTITY_TYPES = Object.freeze(['bill', 'kitty_account', IDENTITY_LINK_ENTITY]);
/* A record's own showroom binds a bill or a Kitty account (OQ-05), never an
   identity link. */
export const SAME_SHOWROOM_ENTITY_TYPES = Object.freeze(['bill', 'kitty_account']);
export const LINK_ACTIONS = Object.freeze(['link', 'unlink']);
/* OQ-05 (owner decision, 19-Sep-2026): who may link, unlink and open the
   review queue. Confirmed in the eighth batch (U207); role strings unchanged. */
export const LINK_OVERRIDE_ROLES = Object.freeze(['super_admin', 'admin']);
export const LINK_POLICY = Object.freeze({
    roles: LINK_OVERRIDE_ROLES,
    provisional: false,
    second_approver: false,
    merges: 'never',
    same_showroom_only: true,
    label: 'Super admins and admins may link or unlink. Every change is audited and reversible; customer records are never merged.',
});
export const LINK_REASON_MAX = 1000;
export const LINK_KEY_MAX = 300;
export const STORAGE_NOT_CONFIGURED = 'storage_not_configured';

/* Review queue: why a record is listed. 'source_linked' is a record the source
   links directly, listed only because an override now applies to it. */
export const REVIEW_REASONS = Object.freeze({
    bill: Object.freeze(['ambiguous', 'blank_customer', 'customer_not_in_master', 'source_linked']),
    kitty_account: Object.freeze(['customer_not_in_master', 'source_linked']),
    /* OB-23 (4): the admin review list of profiles the MOBILE auto-linked
       where the names differ clearly. A list only — nothing is split
       automatically, because a married name, an initial or a spelling is not
       proof of two people. 'name_differs' is the listed case; 'source_linked'
       keeps the shared meaning "listed only because an override applies". */
    [IDENTITY_LINK_ENTITY]: Object.freeze(['name_differs', 'source_linked']),
});
/* open = no override yet; resolved = a current link or unlink applies. */
export const REVIEW_STATES = Object.freeze(['open', 'resolved', 'all']);
export const REVIEW_MAX_SHOWROOMS = 100;

/* ─── OB-23: the linked identity of a WHOLE POPULATION, as SQL ────────────
   crmCustomer.linkedIdentity answers "who is this person?" for ONE profile,
   one row at a time. Two reads need the same answer for a whole population -
   the Customer MIS "New to Sunaar" basis (OB-22) and the Customer Directory's
   cohort column (OB-23 clause 5) - and a second copy of the rule is exactly
   what OB-23 set out to remove. This is the one copy; both callers build
   their CTEs from it.

   THE RULE, identical to crmCustomer.linkedIdentity:
     - a record with ANY identity override leaves the automatic mobile group;
     - 'link' joins the ANCHOR's group (the anchor's own mobile group, or the
       anchor alone when it has no linkable mobile);
     - 'unlink' stands alone;
     - otherwise a LINKABLE mobile groups the record, junk never does;
     - anything else stands alone.
   Deliberately ONE HOP: a manually linked member's own mobile group is never
   followed. Merging two real people is the catastrophic failure, so an
   overridden record is never a bridge.

   `where` narrows the POPULATION, never the rule: the Directory passes the
   viewer's own customer scope there, so a person's group can never contain a
   showroom record the viewer could not open on their own.

   `perRecordSql` is a SQL boolean that, when true, makes the person key the
   RECORD itself - the MIS "New to this showroom" basis. It is caller-built
   SQL (a placeholder comparison), never request text.

   Returns the two CTE bodies, comma-joined, WITHOUT a leading WITH. */
export const identityGroupCtes = ({
    baseName = 'identity_base', name = 'identity_group', source = 'crm.customers c',
    columns = [], where = null, perRecordSql = 'FALSE', linkOverrides = true,
    linkableMobileValue,
} = {}) => {
    const identifier = /^[a-z_][a-z0-9_]*$/;
    for (const [label, value] of [['baseName', baseName], ['name', name]]) {
        if (!identifier.test(String(value))) throw new Error(`identityGroupCtes: ${label} must be a CTE name.`);
    }
    for (const column of columns) {
        if (!identifier.test(String(column))) throw new Error('identityGroupCtes: columns must be column names.');
    }
    if (typeof linkableMobileValue !== 'function') throw new Error('identityGroupCtes: linkableMobileValue is required.');
    if (where !== null && typeof where !== 'string') throw new Error('identityGroupCtes: where must be SQL text or null.');
    if (typeof perRecordSql !== 'string' || !perRecordSql) throw new Error('identityGroupCtes: perRecordSql must be SQL text.');
    const carried = ['unique_customer_id', 'branch_id', ...columns];
    return `${baseName} AS (
        SELECT c.id, ${carried.map((column) => `c.${column}`).join(', ')},
            ${linkableMobileValue('c.mobile')} AS link_mobile${linkOverrides ? `,
            ov.action AS override_action, ov.customer_id AS anchor_id` : `,
            NULL::text AS override_action, NULL::bigint AS anchor_id`}
        FROM ${source}${linkOverrides ? `
        LEFT JOIN crm.v_customer_link_current ov
               ON ov.entity_type='${IDENTITY_LINK_ENTITY}' AND ov.entity_key=c.unique_customer_id` : ''}${where ? `
        WHERE ${where}` : ''}
    ), ${name} AS (
        SELECT b.id, ${carried.map((column) => `b.${column}`).join(', ')},
            CASE WHEN ${perRecordSql} THEN 'S:'||b.unique_customer_id
                 WHEN b.override_action='link' AND a.id IS NOT NULL
                     THEN COALESCE('M:'||a.link_mobile, 'C:'||a.id::text)
                 WHEN b.override_action IS NOT NULL THEN 'C:'||b.id::text
                 WHEN b.link_mobile IS NOT NULL THEN 'M:'||b.link_mobile
                 ELSE 'C:'||b.id::text END AS person_key
        FROM ${baseName} b LEFT JOIN ${baseName} a ON a.id = b.anchor_id
    )`;
};

const failure = (message, status = 400, extra = {}) => Object.assign(new Error(message), { status }, extra);
const fail = (message, status = 400, extra = {}) => { throw failure(message, status, extra); };

export const canManageLinks = (user) => LINK_OVERRIDE_ROLES.includes(String(user?.role ?? ''));
const assertLinkManager = (user) => {
    if (!canManageLinks(user)) fail('Only super administrators and administrators can review, link or unlink customer records.', 403, { errorCode: 'link_forbidden' });
};

/* ─── Readers: SQL fragments and the not-applied fallback ─────────────── */

const entityTypeLiteral = (entityType) => {
    if (!LINK_ENTITY_TYPES.includes(entityType)) throw new Error(`Unknown link entity type: ${entityType}`);
    return `'${entityType}'`;
};

/**
 * Boolean SQL: the record whose key is `keyExpr` (a trusted SQL expression)
 * has no override event, so its direct source link still applies.
 */
export const sourceLinkAppliesSql = (entityType, keyExpr) => `NOT EXISTS (SELECT 1 FROM crm.customer_link_overrides ov
                WHERE ov.entity_type = ${entityTypeLiteral(entityType)} AND ov.entity_key = ${keyExpr})`;

/** Boolean SQL on a crm.v_customer_link_current alias: a current manual link of this entity type. */
export const manualLinkSql = (entityType, alias = 'lo') => {
    if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error('alias must be a SQL identifier.');
    return `${alias}.entity_type = ${entityTypeLiteral(entityType)} AND ${alias}.action = 'link'`;
};

export const isMissingLinkOverrides = (error) => error?.code === '42P01'
    && /customer_link_overrides|v_customer_link_current/.test(String(error?.message ?? ''));

/* After a read finds the storage missing, readers use source links only for
   ten minutes before trying again. A successful link-table read or write
   (the review queue, history or a change) clears it at once, so applying the
   migration takes effect without a restart. */
const ABSENT_RECHECK_MS = 10 * 60_000;
let overridesAbsentUntil = 0;

/** Forget a remembered missing-storage result (tests, or after applying the migration by hand). */
export const resetLinkOverrideCache = () => { overridesAbsentUntil = 0; };

/**
 * Run `work(linkOverrides)`. When the override storage turns out to be
 * missing, run it once more with linkOverrides = false. `work` must be safe to
 * repeat (a read). Resolves to { value, linkOverrides }.
 * @template T
 * @param {(linkOverrides: boolean) => Promise<T>} work
 * @param {{now?: () => number}} [options] `now` is for tests only.
 * @returns {Promise<{value: T, linkOverrides: boolean}>}
 */
export const withLinkOverrides = async (work, { now = Date.now } = {}) => {
    const present = now() >= overridesAbsentUntil;
    try {
        return { value: await work(present), linkOverrides: present };
    } catch (error) {
        if (!present || !isMissingLinkOverrides(error)) throw error;
        overridesAbsentUntil = now() + ABSENT_RECHECK_MS;
        console.warn('[crm-links] crm.customer_link_overrides is not applied yet; customer readers use source links only until the migration is applied.');
        return { value: await work(false), linkOverrides: false };
    }
};

/** Response label for a reader. */
export const linkOverrideStatus = (linkOverrides) => (linkOverrides ? 'ok' : STORAGE_NOT_CONFIGURED);

/* ─── Profile summary basis ─────────────────────────────────────────── */

/* The Customer 360 profile summary (crmInsights: lifetime bills and value,
   eligible purchases, category mix, Kitty counts) applies the current manual
   links like the Bills and Kitty sections (U202). This counts, for one
   customer, the corrections the summary includes: bills and Kitty accounts a
   current manual link adds that the source does not link here, and
   source-linked ones a current override moved away or unlinked.
   $1 = unique_customer_id. */
const PROFILE_SUMMARY_CORRECTIONS_SQL = `
    WITH me AS (
        SELECT cu.id, cu.branch_id, cu.cust_id FROM crm.customers cu WHERE cu.unique_customer_id = $1
    )
    SELECT
        (SELECT COUNT(*)::int FROM crm.v_customer_link_current lo
           JOIN payments.v_bill_net b ON b.unique_bill_id = lo.entity_key
          WHERE ${manualLinkSql('bill', 'lo')} AND lo.unique_customer_id = $1
            AND b.linked_unique_customer_id IS DISTINCT FROM $1) AS bills_added,
        (SELECT COUNT(*)::int FROM payments.v_bill_net b
           JOIN crm.v_customer_link_current lo ON lo.entity_type = 'bill' AND lo.entity_key = b.unique_bill_id
          WHERE b.linked_unique_customer_id = $1 AND lo.unique_customer_id IS DISTINCT FROM $1) AS bills_removed,
        (SELECT COUNT(*)::int FROM me
           JOIN crm.v_customer_link_current lo ON ${manualLinkSql('kitty_account', 'lo')} AND lo.customer_id = me.id
           JOIN kitty.scheme_customer_accounts k ON k.source_record_key = lo.entity_key
          WHERE k._branch_id IS DISTINCT FROM me.branch_id OR k.customer_id IS DISTINCT FROM me.cust_id) AS kitty_accounts_added,
        (SELECT COUNT(*)::int FROM me
           JOIN kitty.scheme_customer_accounts k ON k._branch_id = me.branch_id AND k.customer_id = me.cust_id
           JOIN crm.v_customer_link_current lo ON lo.entity_type = 'kitty_account' AND lo.entity_key = k.source_record_key
          WHERE lo.customer_id IS DISTINCT FROM me.id) AS kitty_accounts_removed`;

/**
 * Label for the Customer 360 profile summary (U202). With the link storage
 * the summary applies current manual links: basis
 * 'source_links_then_current_manual_overrides', and `corrections` says how
 * many it includes (null when the count failed). Without the storage it
 * counts source links only (basis 'source_links_only'). Never throws: the
 * profile answers either way. Call only for a customer the viewer may open.
 * @param {string} uniqueCustomerId
 */
export const profileSummaryLinkBasis = async (uniqueCustomerId) => {
    const label = (linkOverrides, corrections = null) => (linkOverrides === STORAGE_NOT_CONFIGURED ? {
        basis: 'source_links_only',
        link_overrides: linkOverrides,
        corrections,
        note: 'Manual link corrections are not set up on this server, so the profile counts source links only.',
    } : {
        basis: 'source_links_then_current_manual_overrides',
        link_overrides: linkOverrides,
        corrections,
        note: 'The profile summary includes manual link corrections, like the Bills and Kitty sections.',
    });
    try {
        const { value, linkOverrides } = await withLinkOverrides(async (present) => (present
            ? (await pool.query(PROFILE_SUMMARY_CORRECTIONS_SQL, [uniqueCustomerId])).rows[0] ?? null
            : null));
        return linkOverrides ? label('ok', value) : label(STORAGE_NOT_CONFIGURED);
    } catch (error) {
        console.warn(`[crm-links] profile summary corrections unavailable: ${error.message}`);
        return label('unavailable');
    }
};

/* ─── Input ─────────────────────────────────────────────────────────── */

/* unique_bill_id of payments.v_bill_net: "<FY>/<branch_id>/<invoice>"; the
   invoice may contain '/'. The same shape as crmCustomer parseBillId. */
const BILL_KEY_RE = /^(\d{4})\/([1-9]\d{0,9})\/(.+)$/;
export const parseBillKey = (value) => {
    if (typeof value !== 'string' || value.length > LINK_KEY_MAX) return null;
    const match = BILL_KEY_RE.exec(value);
    if (!match || match[3].trim() !== match[3]) return null;
    const branchId = Number(match[2]);
    if (!Number.isSafeInteger(branchId) || branchId > 2147483647) return null;
    return { fy: Number(match[1]), branchId, invoiceNo: match[3] };
};

const oneOf = (value, allowed, fallback, message, field) => {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value !== 'string' || !allowed.includes(value)) fail(message, 400, { field });
    return value;
};

const ENTITY_TYPE_MESSAGE = 'Choose bills, Kitty accounts or customer records.';
const entityTypeOf = (value, field = 'type') => oneOf(value, LINK_ENTITY_TYPES, null, ENTITY_TYPE_MESSAGE, field)
    ?? fail(ENTITY_TYPE_MESSAGE, 400, { field });

const KEY_MESSAGE = Object.freeze({
    bill: 'A valid bill reference is required.',
    kitty_account: 'A valid Kitty account reference is required.',
    [IDENTITY_LINK_ENTITY]: 'A valid customer record is required.',
});
const entityKeyOf = (entityType, value) => {
    if (typeof value !== 'string' || !value.length || value.length > LINK_KEY_MAX || value.trim() !== value) {
        fail(KEY_MESSAGE[entityType] ?? KEY_MESSAGE.bill, 400, { field: 'entityKey' });
    }
    if (entityType === 'bill' && !parseBillKey(value)) fail(KEY_MESSAGE.bill, 400, { field: 'entityKey' });
    /* An identity key is a customer key: '<branch_id>/<cust_id>'. */
    if (entityType === IDENTITY_LINK_ENTITY && !isCustomerKey(value)) fail(KEY_MESSAGE[IDENTITY_LINK_ENTITY], 400, { field: 'entityKey' });
    return value;
};

/** Showroom ids from "7,8" or [7, 8]; 400 for anything else. */
const parseShowroomIds = (source) => {
    if (source === undefined || source === null || source === '') return [];
    const raw = Array.isArray(source) ? source : String(source).split(',');
    const text = raw.map((value) => (typeof value === 'number' || typeof value === 'string' ? String(value).trim() : ''));
    if (text.some((value) => !/^[1-9]\d{0,9}$/.test(value))) fail('Choose valid showrooms.', 400, { field: 'branchIds' });
    const ids = [...new Set(text.map(Number))];
    if (ids.some((id) => id > 2147483647)) fail('Choose valid showrooms.', 400, { field: 'branchIds' });
    if (ids.length > REVIEW_MAX_SHOWROOMS) fail(`Choose at most ${REVIEW_MAX_SHOWROOMS} showrooms.`, 400, { field: 'branchIds' });
    return ids;
};

/** Normalised, whitelisted review filters. Throws 400 before any query. */
export const parseReviewFilters = (input = {}) => {
    const type = oneOf(input.type, LINK_ENTITY_TYPES, 'bill', ENTITY_TYPE_MESSAGE, 'type');
    if (input.q !== undefined && input.q !== null && typeof input.q !== 'string') fail('Search with text.', 400, { field: 'q' });
    return {
        type,
        state: oneOf(input.state, REVIEW_STATES, 'open', 'Choose open, resolved or all records.', 'state'),
        reason: oneOf(input.reason, ['all', ...REVIEW_REASONS[type]], 'all', 'Choose a supported review reason.', 'reason'),
        branchIds: parseShowroomIds(input.branchIds),
        q: String(input.q ?? '').trim().slice(0, 100),
    };
};

/* ─── Review queue ──────────────────────────────────────────────────── */

/* Roster read: the review queue is a working list, so only active showrooms
   (core.v_active_branches has no is_active filter of its own). */
const ROSTER_CTE = `roster AS (
        SELECT r.id, r.code, r.name FROM core.v_active_branches r
         WHERE r.is_active = TRUE AND (cardinality($1::int[]) = 0 OR r.id = ANY($1::int[]))
    )`;

/* $1 showrooms, $2 exact search (NULL = none). */
const BILL_CANDIDATES_SQL = `WITH ${ROSTER_CTE}, candidates AS (
        SELECT b.unique_bill_id AS entity_key, b.fy_year, b._branch_id AS branch_id, r.code AS branch_code, r.name AS branch_name,
               b.invoice_no, b.bill_first_date, b.gross_invoice_amt, b.sales_return_value, b.customer_identity_count,
               cu.id AS direct_customer_id,
               CASE WHEN b.customer_identity_count > 1 THEN 'ambiguous'
                    WHEN b.customer_identity_count = 0 THEN 'blank_customer'
                    WHEN cu.id IS NULL THEN 'customer_not_in_master'
                    ELSE 'source_linked' END AS reason,
               lo.id AS override_id, lo.action AS override_action, lo.customer_id AS override_customer_id,
               lo.reason AS override_reason, lo.actor_name AS override_actor_name, lo.created_at AS override_at
          FROM payments.v_bill_net b
          JOIN roster r ON r.id = b._branch_id
          LEFT JOIN crm.customers cu ON cu.unique_customer_id = b.linked_unique_customer_id
          LEFT JOIN crm.v_customer_link_current lo ON lo.entity_type = 'bill' AND lo.entity_key = b.unique_bill_id
         WHERE ($2::text IS NULL OR b.invoice_no = $2::text OR b.unique_bill_id = $2::text)
    )`;

const KITTY_CANDIDATES_SQL = `WITH ${ROSTER_CTE}, candidates AS (
        SELECT k.source_record_key AS entity_key, k._branch_id AS branch_id, r.code AS branch_code, r.name AS branch_name,
               k.customer_id AS source_customer_code, k.customer_name AS source_customer_name, k.mobile_number AS source_mobile,
               k.scheme_group_id, k.scheme_account_no, k.enrollment_date, k.account_close_date, k.group_status, k.seen_now, k.is_actionable,
               cu.id AS direct_customer_id,
               CASE WHEN cu.id IS NULL THEN 'customer_not_in_master' ELSE 'source_linked' END AS reason,
               lo.id AS override_id, lo.action AS override_action, lo.customer_id AS override_customer_id,
               lo.reason AS override_reason, lo.actor_name AS override_actor_name, lo.created_at AS override_at
          FROM kitty.scheme_customer_accounts k
          JOIN roster r ON r.id = k._branch_id
          LEFT JOIN crm.customers cu ON cu.branch_id = k._branch_id AND cu.cust_id = k.customer_id
          LEFT JOIN crm.v_customer_link_current lo ON lo.entity_type = 'kitty_account' AND lo.entity_key = k.source_record_key
         WHERE ($2::text IS NULL OR k.scheme_account_no = $2::text OR k.source_record_key = $2::text)
    )`;

/* OB-23 (4): the admin review list of profiles the MOBILE auto-linked where
   the NAMES DIFFER CLEARLY. A list only — nothing is ever split
   automatically, because a married name, an initial or a different spelling
   is not proof of two people. "Clearly" means: after upper-casing and
   dropping everything but letters, two members are listed only when NEITHER
   name contains the other, so "VIPIN" beside "VIPIN KUMAR" is not listed
   while "VIPIN KUMAR" beside "ASHA DEVI" is. The mobile rule is the shared
   one (mobileIdentity.service.js), so a placeholder such as 9999999999 never
   forms a group at all. $1 showrooms, $2 exact search (NULL = none). */
const IDENTITY_NORM_NAME = "upper(regexp_replace(COALESCE(c.name, ''), '[^A-Za-z]', '', 'g'))";
/* `linkable` deliberately reads every customer: the list's question is "which
   MOBILES group two records", which no index answers — idx_customers_mobile_last10
   serves an equality lookup, not "starts 6-9 and is not junk". That is inherent
   to an admin review screen run on demand, and unlike the identity READ (which
   this same rule powers on every Customer 360 open, and which uses the indexed
   equality — see crmCustomer.linkedIdentitySql) it is not on any hot path. */
const IDENTITY_CANDIDATES_SQL = `WITH ${ROSTER_CTE}, linkable AS (
        SELECT c.id, c.unique_customer_id, c.branch_id, c.cust_id, c.name, c.mobile, c.created_date,
               ${linkableMobileValueSql('c.mobile')} AS link_mobile, ${IDENTITY_NORM_NAME} AS norm_name
          FROM crm.customers c
         WHERE ${linkableMobileSql('c.mobile')}
           AND NOT EXISTS (SELECT 1 FROM crm.v_customer_link_current lo
                            WHERE lo.entity_type = '${IDENTITY_LINK_ENTITY}' AND lo.entity_key = c.unique_customer_id)
    ), differing AS (
        SELECT DISTINCT a.link_mobile
          FROM linkable a
          JOIN linkable b ON b.link_mobile = a.link_mobile AND b.id > a.id
         WHERE a.norm_name <> '' AND b.norm_name <> ''
           AND position(a.norm_name IN b.norm_name) = 0
           AND position(b.norm_name IN a.norm_name) = 0
    ), candidates AS (
        SELECT c.unique_customer_id AS entity_key, c.branch_id, r.code AS branch_code, r.name AS branch_name,
               c.cust_id AS source_customer_code, c.name AS source_customer_name, c.mobile AS source_mobile,
               c.created_date, c.id AS direct_customer_id,
               /* How many records the mobile still groups. A RESOLVED record is
                  not in the linkable CTE at all (its override took it out), so
                  l.link_mobile is NULL there and a plain COUNT would read 0 —
                  a figure that does not exist, shown as a zero. NULL instead,
                  and the caller passes NULL through. */
               CASE WHEN l.link_mobile IS NOT NULL
                    THEN (SELECT COUNT(*)::int FROM linkable g WHERE g.link_mobile = l.link_mobile) END AS group_records,
               CASE WHEN d.link_mobile IS NOT NULL THEN 'name_differs' ELSE 'source_linked' END AS reason,
               lo.id AS override_id, lo.action AS override_action, lo.customer_id AS override_customer_id,
               lo.reason AS override_reason, lo.actor_name AS override_actor_name, lo.created_at AS override_at
          FROM crm.customers c
          JOIN roster r ON r.id = c.branch_id
          LEFT JOIN linkable l ON l.id = c.id
          LEFT JOIN differing d ON d.link_mobile = l.link_mobile
          LEFT JOIN crm.v_customer_link_current lo
                 ON lo.entity_type = '${IDENTITY_LINK_ENTITY}' AND lo.entity_key = c.unique_customer_id
         WHERE (d.link_mobile IS NOT NULL OR lo.id IS NOT NULL)
           AND ($2::text IS NULL OR c.cust_id = $2::text OR c.unique_customer_id = $2::text
                OR ${linkableMobileValueSql('c.mobile')} = right(regexp_replace($2::text, '\\D', '', 'g'), 10))
    )`;

/* Listed: every record the source does not link to a customer record, plus
   every record with a current override. */
const LISTED = "(c.reason <> 'source_linked' OR c.override_id IS NOT NULL)";

const SUMMARY_SQL = (candidates) => `${candidates}
    SELECT c.reason, (c.override_id IS NOT NULL) AS resolved, COUNT(*)::int AS records
      FROM candidates c
     WHERE ${LISTED}
     GROUP BY c.reason, (c.override_id IS NOT NULL)`;

/* $3 state, $4 reason, $5 limit, $6 offset. */
const PAGE_FILTER = `${LISTED}
       AND ($3::text = 'all' OR ($3::text = 'open') = (c.override_id IS NULL))
       AND ($4::text = 'all' OR c.reason = $4::text)`;

const BILL_PAGE_SQL = `${BILL_CANDIDATES_SQL}
    SELECT c.entity_key, c.fy_year, c.branch_id, c.branch_code, c.branch_name, c.invoice_no, c.bill_first_date::text AS bill_first_date,
           c.gross_invoice_amt AS gross_amt, c.sales_return_value AS return_amt, (c.gross_invoice_amt - c.sales_return_value) AS net_amt,
           c.customer_identity_count, c.reason,
           dc.unique_customer_id AS direct_unique_customer_id, dc.cust_id AS direct_customer_code, dc.name AS direct_customer_name,
           c.override_id, c.override_action, c.override_reason, c.override_actor_name, c.override_at,
           oc.unique_customer_id AS override_unique_customer_id, oc.cust_id AS override_customer_code, oc.name AS override_customer_name
      FROM candidates c
      LEFT JOIN crm.customers dc ON dc.id = c.direct_customer_id
      LEFT JOIN crm.customers oc ON oc.id = c.override_customer_id
     WHERE ${PAGE_FILTER}
     ORDER BY c.bill_first_date DESC NULLS LAST, c.entity_key DESC
     LIMIT $5 OFFSET $6`;

const KITTY_PAGE_SQL = `${KITTY_CANDIDATES_SQL}
    SELECT c.entity_key, c.branch_id, c.branch_code, c.branch_name, c.source_customer_code, c.source_customer_name, c.source_mobile,
           c.scheme_group_id, c.scheme_account_no, c.enrollment_date::text AS enrollment_date, c.account_close_date::text AS account_close_date,
           c.group_status, c.seen_now, c.is_actionable, c.reason,
           dc.unique_customer_id AS direct_unique_customer_id, dc.cust_id AS direct_customer_code, dc.name AS direct_customer_name,
           c.override_id, c.override_action, c.override_reason, c.override_actor_name, c.override_at,
           oc.unique_customer_id AS override_unique_customer_id, oc.cust_id AS override_customer_code, oc.name AS override_customer_name
      FROM candidates c
      LEFT JOIN crm.customers dc ON dc.id = c.direct_customer_id
      LEFT JOIN crm.customers oc ON oc.id = c.override_customer_id
     WHERE ${PAGE_FILTER}
     ORDER BY c.enrollment_date DESC NULLS LAST, c.entity_key DESC
     LIMIT $5 OFFSET $6`;

const IDENTITY_PAGE_SQL = `${IDENTITY_CANDIDATES_SQL}
    SELECT c.entity_key, c.branch_id, c.branch_code, c.branch_name, c.source_customer_code, c.source_customer_name,
           c.source_mobile, c.created_date::text AS created_date, c.group_records, c.reason,
           dc.unique_customer_id AS direct_unique_customer_id, dc.cust_id AS direct_customer_code, dc.name AS direct_customer_name,
           c.override_id, c.override_action, c.override_reason, c.override_actor_name, c.override_at,
           oc.unique_customer_id AS override_unique_customer_id, oc.cust_id AS override_customer_code, oc.name AS override_customer_name
      FROM candidates c
      LEFT JOIN crm.customers dc ON dc.id = c.direct_customer_id
      LEFT JOIN crm.customers oc ON oc.id = c.override_customer_id
     WHERE ${PAGE_FILTER}
     ORDER BY c.source_mobile, c.created_date NULLS LAST, c.entity_key
     LIMIT $5 OFFSET $6`;

/* The customer IDs on each listed bill's payment documents, read by branch +
   invoice (indexed) and then the bill key: the candidates a reviewer chooses
   from. in_master is false for an ID the customer master does not hold. */
const BILL_CANDIDATE_KEYS_SQL = `
    SELECT pb.unique_bill_id, p.unique_customer_id, MIN(p.customer_id) AS customer_code,
           cu.name AS customer_name, (cu.id IS NOT NULL) AS in_master,
           COUNT(*)::int AS documents, SUM(p.invoice_amt)::numeric(18,2) AS document_amount
      FROM unnest($1::text[], $2::int[], $3::text[]) AS pb(unique_bill_id, branch_id, invoice_no)
      JOIN payments.v_collections p ON p._branch_id = pb.branch_id AND p.invoice_no = pb.invoice_no
       AND p.unique_bill_id = pb.unique_bill_id
      LEFT JOIN crm.customers cu ON cu.unique_customer_id = p.unique_customer_id
     WHERE NULLIF(TRIM(p.customer_id), '') IS NOT NULL
     GROUP BY pb.unique_bill_id, p.unique_customer_id, cu.id, cu.name
     ORDER BY pb.unique_bill_id, p.unique_customer_id`;

const clampPage = (total, requested) => Math.min(requested, Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE)));

const customerRef = (key, code, name) => (key ? { unique_customer_id: key, customer_id: code ?? null, customer_name: name ?? null } : null);

/** Where the record counts now, from its source link and its current override. */
const effectiveLinkOf = (row) => {
    if (row.override_id) {
        return row.override_action === 'link'
            ? { link_method: 'manual', customer: customerRef(row.override_unique_customer_id, row.override_customer_code, row.override_customer_name) }
            : { link_method: 'unlinked', customer: null };
    }
    return row.direct_unique_customer_id
        ? { link_method: 'direct', customer: customerRef(row.direct_unique_customer_id, row.direct_customer_code, row.direct_customer_name) }
        : { link_method: 'none', customer: null };
};

const overrideOf = (row) => (row.override_id ? {
    id: String(row.override_id),
    action: row.override_action,
    reason: row.override_reason,
    actor_name: row.override_actor_name,
    created_at: row.override_at,
} : null);

const summaryOf = (rows, type) => {
    const open = Object.fromEntries(REVIEW_REASONS[type].filter((reason) => reason !== 'source_linked').map((reason) => [reason, 0]));
    const resolved = Object.fromEntries(REVIEW_REASONS[type].map((reason) => [reason, 0]));
    for (const row of rows) {
        if (row.resolved) resolved[row.reason] = (resolved[row.reason] || 0) + Number(row.records);
        else if (Object.hasOwn(open, row.reason)) open[row.reason] += Number(row.records);
    }
    const sum = (values) => Object.values(values).reduce((total, value) => total + value, 0);
    return { open, resolved, open_total: sum(open), resolved_total: sum(resolved) };
};

const totalFor = (summary, { state, reason }) => {
    const pick = (bucket) => (reason === 'all' ? Object.values(bucket).reduce((total, value) => total + value, 0) : Number(bucket[reason] || 0));
    if (state === 'open') return pick(summary.open);
    if (state === 'resolved') return pick(summary.resolved);
    return pick(summary.open) + pick(summary.resolved);
};

/**
 * GET /api/crm/customers/link-review. The records a reviewer may link or
 * unlink, fixed 15 per page: bills whose payment documents name several
 * customers (ambiguous), no customer or a customer ID missing from the master,
 * and Kitty accounts whose customer ID is missing from the master; plus every
 * record with a current override (state 'resolved'). Active showrooms only.
 */
export const linkReview = async ({ user, page: requestedPage, ...input } = {}) => {
    assertLinkManager(user);
    const filters = parseReviewFilters(input);
    const bill = filters.type === 'bill';
    /* OB-23 (4): the auto-linked-by-mobile review list, a list only. */
    const identity = filters.type === IDENTITY_LINK_ENTITY;
    const candidatesSql = bill ? BILL_CANDIDATES_SQL : (identity ? IDENTITY_CANDIDATES_SQL : KITTY_CANDIDATES_SQL);
    const pageSql = bill ? BILL_PAGE_SQL : (identity ? IDENTITY_PAGE_SQL : KITTY_PAGE_SQL);
    const base = [filters.branchIds, filters.q || null];
    if (filters.branchIds.length) {
        const { rows } = await pool.query(`SELECT id FROM core.v_active_branches
             WHERE is_active = TRUE AND id = ANY($1::int[])`, [filters.branchIds]);
        if (rows.length !== filters.branchIds.length) fail('Choose active showrooms only.', 400, { field: 'branchIds' });
    }
    const { rows: summaryRows } = await pool.query(SUMMARY_SQL(candidatesSql), base);
    resetLinkOverrideCache();
    const summary = summaryOf(summaryRows, filters.type);
    const total = totalFor(summary, filters);
    const page = clampPage(total, operationalPagination({ page: requestedPage }).page);
    const { rows } = total
        ? await pool.query(pageSql,
            [...base, filters.state, filters.reason, PAGINATION_PAGE_SIZE, (page - 1) * PAGINATION_PAGE_SIZE])
        : { rows: [] };

    let candidateState = 'ok';
    const candidates = new Map();
    if (bill && rows.length) {
        try {
            const { rows: keys } = await pool.query(BILL_CANDIDATE_KEYS_SQL,
                [rows.map((row) => row.entity_key), rows.map((row) => Number(row.branch_id)), rows.map((row) => row.invoice_no)]);
            for (const key of keys) {
                if (!candidates.has(key.unique_bill_id)) candidates.set(key.unique_bill_id, []);
                candidates.get(key.unique_bill_id).push({
                    unique_customer_id: key.unique_customer_id,
                    customer_id: key.customer_code,
                    customer_name: key.customer_name ?? null,
                    in_master: key.in_master,
                    documents: key.documents,
                    document_amount: key.document_amount,
                });
            }
        } catch (error) {
            console.warn(`[crm-links] candidate customer IDs unavailable: ${error.message}`);
            candidateState = 'failed';
        }
    }
    const masked = contactMasked(user);
    const shaped = rows.map((row) => {
        const common = {
            entity_type: filters.type,
            entity_key: row.entity_key,
            branch_id: Number(row.branch_id),
            branch_code: row.branch_code,
            branch_name: row.branch_name,
            reason: row.reason,
            current: effectiveLinkOf(row),
            override: overrideOf(row),
        };
        if (identity) {
            /* One showroom customer record in an auto-linked group whose names
               differ. The mobile is masked for a masked viewer, exactly as in
               the Kitty queue; nothing here is split automatically. */
            return {
                ...common,
                source_customer: {
                    unique_customer_id: row.entity_key,
                    customer_id: row.source_customer_code,
                    customer_name: row.source_customer_name ?? null,
                    mobile: masked ? maskMobile(row.source_mobile) : (row.source_mobile ?? null),
                    created_date: row.created_date ?? null,
                    in_master: true,
                },
                group_records: row.group_records === null || row.group_records === undefined ? null : Number(row.group_records),
                link_method: row.override_id ? 'manual' : 'mobile',
                candidates: [],
            };
        }
        if (bill) {
            return {
                ...common,
                fy_year: row.fy_year,
                invoice_no: row.invoice_no,
                bill_first_date: row.bill_first_date,
                gross_amt: row.gross_amt,
                return_amt: row.return_amt,
                net_amt: row.net_amt,
                customer_identity_count: row.customer_identity_count,
                candidates: candidateState === 'ok' ? (candidates.get(row.entity_key) || []) : null,
            };
        }
        const sourceKey = `${row.branch_id}/${row.source_customer_code}`;
        return {
            ...common,
            scheme_account_no: row.scheme_account_no,
            scheme_group_id: row.scheme_group_id,
            enrollment_date: row.enrollment_date,
            account_close_date: row.account_close_date,
            group_status: row.group_status,
            seen_now: row.seen_now,
            is_actionable: row.is_actionable,
            source_customer: {
                unique_customer_id: sourceKey,
                customer_id: row.source_customer_code,
                customer_name: row.source_customer_name ?? null,
                mobile: masked ? maskMobile(row.source_mobile) : (row.source_mobile ?? null),
                in_master: row.reason === 'source_linked',
            },
            candidates: [{ unique_customer_id: sourceKey, customer_id: row.source_customer_code, customer_name: row.source_customer_name ?? null,
                in_master: row.reason === 'source_linked' }],
        };
    });
    const freshness = bill ? await readBillNetFreshness().catch(() => ({ bills_as_of: null, stale: true, stale_reason: 'unavailable' })) : {};
    return {
        rows: shaped,
        total,
        page,
        perPage: PAGINATION_PAGE_SIZE,
        pages: Math.ceil(total / PAGINATION_PAGE_SIZE),
        type: filters.type,
        filters: { state: filters.state, reason: filters.reason, branchIds: filters.branchIds, q: filters.q },
        summary,
        sections: { candidates: bill ? candidateState : 'ok' },
        policy: LINK_POLICY,
        roster_basis: 'active_showrooms_only',
        contact_masked: masked,
        ...freshness,
    };
};

/* ─── History ───────────────────────────────────────────────────────── */

const HISTORY_SQL = `
    SELECT o.id::text AS id, o.entity_type, o.entity_key, o.action, o.reason, o.actor_type, o.actor_name, o.actor_role, o.created_at,
           o.previous_link_method,
           c.unique_customer_id, c.cust_id AS customer_code, c.name AS customer_name,
           pc.unique_customer_id AS previous_unique_customer_id, pc.cust_id AS previous_customer_code, pc.name AS previous_customer_name
      FROM crm.customer_link_overrides o
      LEFT JOIN crm.customers c ON c.id = o.customer_id
      LEFT JOIN crm.customers pc ON pc.id = o.previous_customer_id
     WHERE o.entity_type = $1 AND o.entity_key = $2
     -- Lock order, as crm.v_customer_link_current: the id is taken under the record lock.
     ORDER BY o.id DESC
     LIMIT $3 OFFSET $4`;

const historyRow = (row) => ({
    id: row.id,
    entity_type: row.entity_type,
    entity_key: row.entity_key,
    action: row.action,
    customer: customerRef(row.unique_customer_id, row.customer_code, row.customer_name),
    previous: {
        link_method: row.previous_link_method,
        customer: customerRef(row.previous_unique_customer_id, row.previous_customer_code, row.previous_customer_name),
    },
    reason: row.reason,
    actor_type: row.actor_type,
    actor_name: row.actor_name,
    actor_role: row.actor_role,
    created_at: row.created_at,
});

/**
 * GET /api/crm/customers/link-history?type&key. Every link and unlink of one
 * record, newest first, fixed 15 per page. Append-only: nothing is removed.
 */
export const linkHistory = async ({ user, type, key, page: requestedPage } = {}) => {
    assertLinkManager(user);
    const entityType = entityTypeOf(type);
    const entityKey = entityKeyOf(entityType, key);
    const { rows: counts } = await pool.query(`SELECT COUNT(*)::int AS total FROM crm.customer_link_overrides
         WHERE entity_type = $1 AND entity_key = $2`, [entityType, entityKey]);
    resetLinkOverrideCache();
    const total = Number(counts[0]?.total || 0);
    const page = clampPage(total, operationalPagination({ page: requestedPage }).page);
    const { rows } = total
        ? await pool.query(HISTORY_SQL, [entityType, entityKey, PAGINATION_PAGE_SIZE, (page - 1) * PAGINATION_PAGE_SIZE])
        : { rows: [] };
    return {
        rows: rows.map(historyRow),
        total,
        page,
        perPage: PAGINATION_PAGE_SIZE,
        pages: Math.ceil(total / PAGINATION_PAGE_SIZE),
        entity_type: entityType,
        entity_key: entityKey,
        basis: 'append_only_history',
    };
};

/* ─── The only writer ───────────────────────────────────────────────── */

const REQUEST_KEY_RE = /^[A-Za-z0-9_-]{16,100}$/;

const actorOf = (user) => {
    const id = Number(user?.sub ?? user?.id);
    if (!['admin', 'employee'].includes(user?.account_type) || !Number.isSafeInteger(id) || id <= 0 || id > 2147483647) {
        fail('Sign in again to link or unlink customer records.', 401);
    }
    const text = (value) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : null);
    return { type: user.account_type, id, name: text(user.full_name) ?? text(user.name), role: text(user.role) };
};

/** Validated change request: { entityType, entityKey, action, customerKey, reason, requestKey }. */
export const parseLinkChange = (payload = {}) => {
    const entityType = entityTypeOf(payload.entityType, 'entityType');
    const entityKey = entityKeyOf(entityType, payload.entityKey);
    const action = oneOf(payload.action, LINK_ACTIONS, null, 'Choose link or unlink.', 'action') ?? fail('Choose link or unlink.', 400, { field: 'action' });
    let customerKey = null;
    if (action === 'link') {
        customerKey = typeof payload.customerId === 'string' ? payload.customerId.trim() : '';
        if (!isCustomerKey(customerKey)) fail('Choose the customer to link this record to.', 400, { field: 'customerId' });
    } else if (payload.customerId !== undefined && payload.customerId !== null && payload.customerId !== '') {
        fail('An unlink names no customer.', 400, { field: 'customerId' });
    }
    if (payload.reason !== undefined && payload.reason !== null && typeof payload.reason !== 'string') {
        fail(`Enter why, in 1 to ${LINK_REASON_MAX} characters.`, 400, { field: 'reason' });
    }
    const reason = String(payload.reason ?? '').trim();
    if (!reason || reason.length > LINK_REASON_MAX) fail(`Enter why, in 1 to ${LINK_REASON_MAX} characters.`, 400, { field: 'reason' });
    const requestKey = typeof payload.requestKey === 'string' ? payload.requestKey.trim() : '';
    if (!REQUEST_KEY_RE.test(requestKey)) fail('A valid request identifier is required.', 400, { field: 'requestKey' });
    return { entityType, entityKey, action, customerKey, reason, requestKey };
};

const fingerprintOf = (actor, change) => createHash('sha256').update(JSON.stringify([
    actor.type, actor.id, 'customer_link',
    { action: change.action, customerKey: change.customerKey, entityKey: change.entityKey, entityType: change.entityType, reason: change.reason },
])).digest('hex');

/* The record and its direct (source) customer, if the master holds one. */
const BILL_RECORD_SQL = `
    SELECT b.unique_bill_id AS entity_key, b._branch_id AS branch_id, r.code AS branch_code, b.invoice_no,
           b.customer_identity_count, cu.id AS direct_customer_id
      FROM payments.v_bill_net b
      -- HISTORICAL lookup (no is_active filter): a closed showroom's bill still names its showroom.
      LEFT JOIN core.v_active_branches r ON r.id = b._branch_id
      LEFT JOIN crm.customers cu ON cu.unique_customer_id = b.linked_unique_customer_id
     WHERE b.unique_bill_id = $1`;
const KITTY_RECORD_SQL = `
    SELECT k.source_record_key AS entity_key, k._branch_id AS branch_id, r.code AS branch_code, k.scheme_account_no,
           cu.id AS direct_customer_id
      FROM kitty.scheme_customer_accounts k
      -- HISTORICAL lookup (no is_active filter).
      LEFT JOIN core.v_active_branches r ON r.id = k._branch_id
      LEFT JOIN crm.customers cu ON cu.branch_id = k._branch_id AND cu.cust_id = k.customer_id
     WHERE k.source_record_key = $1`;

/* OB-23: the customer record an identity override is recorded on, plus the
   automatic link it would replace — the OLDEST OTHER showroom record with the
   same linkable mobile and no override of its own. That record is the
   `direct` previous link the append-only row must name, and it is also why an
   unlink of a record that is not auto-linked to anybody is refused as
   "nothing to unlink" rather than written as an empty change. */
const IDENTITY_RECORD_SQL = `
    SELECT c.unique_customer_id AS entity_key, c.branch_id, r.code AS branch_code, c.id AS record_customer_id,
           (SELECT o.id FROM crm.customers o
             WHERE o.id <> c.id
               AND ${linkableMobileValueSql('o.mobile')} IS NOT NULL
               AND ${linkableMobileValueSql('o.mobile')} = ${linkableMobileValueSql('c.mobile')}
               AND NOT EXISTS (SELECT 1 FROM crm.v_customer_link_current lo
                                WHERE lo.entity_type = '${IDENTITY_LINK_ENTITY}' AND lo.entity_key = o.unique_customer_id)
             ORDER BY o.created_date NULLS LAST, o.id
             LIMIT 1) AS direct_customer_id
      FROM crm.customers c
      -- HISTORICAL lookup (no is_active filter): a closed showroom's customer record still names its showroom.
      LEFT JOIN core.v_active_branches r ON r.id = c.branch_id
     WHERE c.unique_customer_id = $1`;

const RECORD_SQL = Object.freeze({
    bill: BILL_RECORD_SQL,
    kitty_account: KITTY_RECORD_SQL,
    [IDENTITY_LINK_ENTITY]: IDENTITY_RECORD_SQL,
});
const RECORD_NOT_FOUND = Object.freeze({
    bill: 'Bill not found. Only a bill with a payment document can be linked; a new bill appears after the next bill refresh.',
    kitty_account: 'Kitty account not found.',
    [IDENTITY_LINK_ENTITY]: 'Customer record not found.',
});
const RECORD_WITHOUT_SHOWROOM = Object.freeze({
    bill: 'This bill has no mapped showroom, so it cannot be linked to a customer record.',
    kitty_account: 'This Kitty account has no mapped showroom, so it cannot be linked to a customer record.',
    [IDENTITY_LINK_ENTITY]: 'This customer record has no mapped showroom, so its identity cannot be corrected.',
});

const CURRENT_SQL = `SELECT id, action, customer_id FROM crm.v_customer_link_current WHERE entity_type = $1 AND entity_key = $2`;

/* The event id and time are taken first so the stored result (what a replay
   returns) already names them; the row is never updated afterwards. Both are
   taken while the record lock is held: the id orders the events per record
   (the current view and the history), and clock_timestamp() is the time of
   this statement. NOW() would be the transaction start, taken before the
   lock, so a writer that waited would record a time earlier than the change
   it replaced. */
const NEXT_EVENT_SQL = `SELECT nextval(pg_get_serial_sequence('crm.customer_link_overrides', 'id'))::text AS id, clock_timestamp() AS at`;
const INSERT_SQL = `INSERT INTO crm.customer_link_overrides
        (id, created_at, entity_type, entity_key, action, customer_id, previous_customer_id, previous_link_method, reason,
         actor_type, actor_id, actor_name, actor_role, request_key, request_fingerprint, result)
    VALUES ($1::bigint, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb)`;

const transaction = async (work) => {
    const db = await pool.connect();
    let discard;
    try {
        await db.query('BEGIN');
        const result = await work(db);
        await db.query('COMMIT');
        return result;
    } catch (error) {
        try { await db.query('ROLLBACK'); } catch (rollbackError) { discard = rollbackError; }
        throw error;
    } finally {
        db.release(discard);
    }
};

const customerKeyById = async (db, id) => {
    if (id === null || id === undefined) return null;
    const { rows } = await db.query('SELECT unique_customer_id FROM crm.customers WHERE id = $1', [id]);
    return rows[0]?.unique_customer_id ?? null;
};

/**
 * POST /api/crm/customers/links. Link a bill or Kitty account to a customer
 * record of its own showroom, or unlink it, with a mandatory reason. One row
 * is appended; nothing else is written. The same requestKey and payload
 * replays the stored result (replayed: true); the same key with different
 * data is a 409. A change that would leave the record where it already
 * counts is a 409 and writes nothing.
 */
export const changeLink = async ({ user, ...payload } = {}) => {
    assertLinkManager(user);
    const actor = actorOf(user);
    const change = parseLinkChange(payload);
    const fingerprint = fingerprintOf(actor, change);
    const outcome = await transaction(async (db) => {
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`crm-link-request:${change.requestKey}`]);
        const { rows: prior } = await db.query(
            'SELECT request_fingerprint, result FROM crm.customer_link_overrides WHERE request_key = $1', [change.requestKey]);
        if (prior[0]) {
            if (prior[0].request_fingerprint !== fingerprint) {
                fail('This request identifier was already used for different data.', 409, { errorCode: 'request_key_reused' });
            }
            return { ...prior[0].result, replayed: true };
        }
        /* One writer per record at a time: the before-state is exactly the one this change replaces. */
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`crm-link:${change.entityType}:${change.entityKey}`]);
        const { rows: records } = await db.query(RECORD_SQL[change.entityType], [change.entityKey]);
        const record = records[0];
        if (!record) fail(RECORD_NOT_FOUND[change.entityType], 404, { errorCode: 'record_not_found' });
        if (record.branch_id === null || record.branch_id === undefined) {
            fail(RECORD_WITHOUT_SHOWROOM[change.entityType], 409, { errorCode: 'record_without_showroom' });
        }
        const { rows: currentRows } = await db.query(CURRENT_SQL, [change.entityType, change.entityKey]);
        const current = currentRows[0] ?? null;
        let previousMethod;
        let previousCustomerId;
        if (current) {
            previousMethod = current.action === 'link' ? 'manual' : 'none';
            previousCustomerId = current.action === 'link' ? current.customer_id : null;
        } else {
            previousMethod = record.direct_customer_id ? 'direct' : 'none';
            previousCustomerId = record.direct_customer_id ?? null;
        }
        let target = null;
        if (change.action === 'link') {
            const { rows: customers } = await db.query(`SELECT id, unique_customer_id, branch_id, cust_id
                  FROM crm.customers WHERE unique_customer_id = $1`, [change.customerKey]);
            target = customers[0];
            if (!target) fail('Customer not found. Choose a customer record from the directory.', 404, { errorCode: 'customer_not_found', field: 'customerId' });
            /* OB-23: a record is never linked to itself — that is not a
               correction. The rule is here, not a CHECK, because it compares
               the entity key with crm.customers.unique_customer_id. */
            if (change.entityType === IDENTITY_LINK_ENTITY && String(target.unique_customer_id) === String(change.entityKey)) {
                fail('A customer record cannot be linked to itself.', 409, { errorCode: 'identity_self_link', field: 'customerId' });
            }
            /* Only a bill or a Kitty account is bound to its own showroom
               (OQ-05). Linking a customer record ACROSS showrooms is the whole
               purpose of an identity link, so the rule does not apply to it. */
            if (SAME_SHOWROOM_ENTITY_TYPES.includes(change.entityType) && Number(target.branch_id) !== Number(record.branch_id)) {
                fail(`Link this record only to a customer of its own showroom (${record.branch_code || `showroom ${record.branch_id}`}). Customer IDs are per showroom.`,
                    409, { errorCode: 'customer_other_showroom', field: 'customerId' });
            }
            if (previousCustomerId !== null && String(previousCustomerId) === String(target.id)) {
                fail('This record already counts for that customer. Nothing was changed.', 409, { errorCode: 'link_unchanged' });
            }
        } else if (previousCustomerId === null) {
            fail(change.entityType === IDENTITY_LINK_ENTITY
                ? 'This customer record is not linked to any other showroom record, so there is nothing to unlink.'
                : 'This record does not count for any customer, so there is nothing to unlink.', 409, { errorCode: 'link_unchanged' });
        }
        const previousKey = await customerKeyById(db, previousCustomerId);
        const { rows: next } = await db.query(NEXT_EVENT_SQL);
        const at = next[0].at instanceof Date ? next[0].at : new Date(next[0].at);
        const result = {
            event: { id: next[0].id, created_at: at.toISOString() },
            entity_type: change.entityType,
            entity_key: change.entityKey,
            action: change.action,
            link_method: change.action === 'link' ? 'manual' : 'unlinked',
            unique_customer_id: target ? target.unique_customer_id : null,
            previous: { link_method: previousMethod, unique_customer_id: previousKey },
            requestKey: change.requestKey,
        };
        await db.query(INSERT_SQL, [
            next[0].id, at, change.entityType, change.entityKey, change.action, target ? target.id : null, previousCustomerId, previousMethod,
            change.reason, actor.type, actor.id, actor.name, actor.role, change.requestKey, fingerprint, JSON.stringify(result),
        ]);
        return { ...result, replayed: false };
    });
    resetLinkOverrideCache();
    return outcome;
};
