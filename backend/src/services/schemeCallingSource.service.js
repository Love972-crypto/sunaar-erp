/* ───────────────────────────────────────────────────────────────────────────
   Active-scheme customer source pipeline.

   SP_SchemeCustomerActiveGroupReport_AllBranchsInHo is a full HO snapshot.
   This service normalizes its loose legacy column types, de-duplicates scheme
   lifecycles, atomically refreshes kitty.scheme_customer_accounts, creates the
   current month's CRM tasks, and persists roster coverage/heal signals.

   No BOID map exists here: branches are resolved exclusively through
   core.v_active_branches.  A source gap for an already-open roster branch is a
   partial sync, never a silent success.  Empty/non-actionable source results
   fail before the previous good snapshot is touched.
   ────────────────────────────────────────────────────────────────────────── */

import crypto from 'crypto';
import { pool } from '../config/db.js';
import { parseRso } from '../utils/rso.js';
import { schemeCustomerActiveGroupHo } from './reports.service.js';
import { ensureSchema as ensureKittySchema } from './kittyStorage.service.js';
import { ensureSchema as ensureCrmSchema } from './crmStorage.service.js';

const TZ = process.env.SALES_CRON_TZ || 'Asia/Kolkata';
const BATCH_SIZE = 400;

const ACCOUNT_COLUMNS = [
    'source_record_key', '_branch_id', 'branch_code', 'source_branch_id',
    'customer_id', 'customer_name', 'mobile_number', 'scheme_group_id',
    'scheme_account_no', 'scheme_type', 'scheme_amount', 'enrollment_date',
    'maturity_date', 'account_close_date', 'maturity_type', 'rso_id_raw',
    'rso_name_raw', 'rso_name', 'rso_emp_code', 'installment_amount',
    'total_installments', 'paid_installments', 'maturity_amount', 'draw_no',
    'draw_date', 'draw_status', 'group_status', 'last_payment_date',
    'pending_installments', 'is_actionable', 'seen_now', 'last_source', 'raw_row',
];

const MONTHS = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const realIsoDate = (year, month, day) => {
    const y = Number(year), m = Number(month), d = Number(day);
    if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)
        || m < 1 || m > 12 || d < 1) return null;
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    if (d > daysInMonth) return null;
    const iso = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return iso === '1900-01-01' ? null : iso;
};

/* A row is inspected ~25 times. Cache its lowercase-key map once; rebuilding
   it per field makes a 40k-row snapshot needlessly CPU-heavy. */
const rowKeyCache = new WeakMap();
const pickCi = (row, ...names) => {
    if (!row || typeof row !== 'object') return null;
    let byLower = rowKeyCache.get(row);
    if (!byLower) {
        byLower = new Map(Object.keys(row).map((key) => [key.toLowerCase(), key]));
        rowKeyCache.set(row, byLower);
    }
    for (const name of names) {
        const key = byLower.get(String(name).toLowerCase());
        if (key === undefined) continue;
        const value = row[key];
        if (value !== null && value !== undefined && String(value).trim() !== '') return value;
    }
    return null;
};

const cleanText = (value) => {
    if (value === null || value === undefined) return null;
    const text = String(value).trim();
    return text || null;
};

const upperText = (value) => cleanText(value)?.toUpperCase() || null;

const toNumber = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(typeof value === 'string' ? value.replace(/[,\s₹]/g, '') : value);
    return Number.isFinite(n) ? n : null;
};

const toInteger = (value) => {
    const n = toNumber(value);
    return n === null ? null : Math.trunc(n);
};

/** Parse all date shapes emitted by JewelDB into a PG-safe YYYY-MM-DD. */
export const parseSchemeDate = (value) => {
    if (!value) return null;
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        const iso = value.toISOString().slice(0, 10);
        return iso === '1900-01-01' ? null : iso;
    }
    const text = String(value).trim();
    let match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
        return realIsoDate(match[1], match[2], match[3]);
    }
    match = text.match(/^(\d{1,2})[\/-]([A-Za-z]+)[\/-](\d{4})$/);
    if (match) {
        const month = MONTHS[match[2].slice(0, 3).toLowerCase()];
        if (!month) return null;
        return realIsoDate(match[3], month, match[1]);
    }
    match = text.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
    if (!match) return null;
    return realIsoDate(match[3], match[2], match[1]);
};

/** Business rule: due count can never exceed the scheme's total count and
 * can never display as a negative number. */
export const calculatePendingInstallments = ({ drawNo, totalInstallments, paidInstallments } = {}) => {
    const parsedDraw = toInteger(drawNo);
    const totalRaw = toInteger(totalInstallments);
    const parsedPaid = toInteger(paidInstallments);
    if (parsedDraw === null || totalRaw === null || parsedPaid === null) return null;
    const draw = Math.max(0, parsedDraw);
    const total = Math.max(0, totalRaw);
    const paid = Math.max(0, parsedPaid);
    return Math.max(Math.min(draw, total) - paid, 0);
};

const sourceKeyFor = (parts) => crypto.createHash('sha256')
    .update(JSON.stringify(parts.map((part) => part ?? '')))
    .digest('hex');

/** One loose SP row -> stable scheme lifecycle. Branch resolution is applied
 * after de-duplication from the current roster. */
export const normalizeSchemeRow = (raw) => {
    const branchCode = upperText(pickCi(raw, 'Branch_Name'));
    const customerId = cleanText(pickCi(raw, 'Customer_ID'));
    const groupId = cleanText(pickCi(raw, 'SchemeGroupId'));
    const accountNo = cleanText(pickCi(raw, 'SCHEMEACNO'));
    if (!branchCode || !customerId || !groupId || !accountNo) return null;

    const schemeType = cleanText(pickCi(raw, 'Scheme_Type'));
    const enrollmentDate = parseSchemeDate(pickCi(raw, 'Enrollment_Date'));
    const accountCloseDate = parseSchemeDate(pickCi(raw, 'Acc_CloseDate'));
    const maturityType = cleanText(pickCi(raw, 'Maturity_Type'));
    const groupStatus = cleanText(pickCi(raw, 'GroupStatus'));
    const rsoNameRaw = cleanText(pickCi(raw, 'RSO_Name'));
    const parsedRso = parseRso(rsoNameRaw);
    const drawNo = toInteger(pickCi(raw, 'DRAWNO'));
    const totalInstallments = toInteger(pickCi(raw, 'Total_Installments'));
    const paidInstallments = toInteger(pickCi(raw, 'Paid_Installments'));
    const isActionable = upperText(groupStatus) === 'ACTIVE'
        && upperText(maturityType) === 'OPEN'
        && accountCloseDate === null;

    return {
        source_record_key: sourceKeyFor([
            branchCode, customerId, groupId, accountNo, enrollmentDate, upperText(schemeType),
        ]),
        _branch_id: null,
        branch_code: branchCode,
        source_branch_id: toInteger(pickCi(raw, 'Branch_ID')),
        customer_id: customerId,
        customer_name: cleanText(pickCi(raw, 'Customer_Name')),
        mobile_number: cleanText(pickCi(raw, 'Mobile_Number')),
        scheme_group_id: groupId,
        scheme_account_no: accountNo,
        scheme_type: schemeType,
        scheme_amount: toNumber(pickCi(raw, 'Scheme_Amount')),
        enrollment_date: enrollmentDate,
        maturity_date: parseSchemeDate(pickCi(raw, 'Maturity_Date')),
        account_close_date: accountCloseDate,
        maturity_type: maturityType,
        rso_id_raw: cleanText(pickCi(raw, 'RSO_ID')),
        rso_name_raw: rsoNameRaw,
        rso_name: parsedRso.name,
        rso_emp_code: parsedRso.emp_code,
        installment_amount: toNumber(pickCi(raw, 'Installment_Amount')),
        total_installments: totalInstallments,
        paid_installments: paidInstallments,
        maturity_amount: toNumber(pickCi(raw, 'Maturity_Amount')),
        draw_no: drawNo,
        draw_date: parseSchemeDate(pickCi(raw, 'DRAWDATE')),
        draw_status: cleanText(pickCi(raw, 'Drawstatus')),
        group_status: groupStatus,
        last_payment_date: parseSchemeDate(pickCi(raw, 'LastpaymentDate')),
        pending_installments: calculatePendingInstallments({ drawNo, totalInstallments, paidInstallments }),
        is_actionable: isActionable,
        seen_now: true,
        last_source: null,
        raw_row: raw,
    };
};

const rowRank = (row) => [
    row.is_actionable ? 1 : 0,
    upperText(row.group_status) === 'ACTIVE' ? 1 : 0,
    row.last_payment_date || '',
    row.draw_no ?? -1,
    row.paid_installments ?? -1,
];

const isPreferred = (candidate, current) => {
    const a = rowRank(candidate);
    const b = rowRank(current);
    for (let i = 0; i < a.length; i += 1) {
        if (a[i] > b[i]) return true;
        if (a[i] < b[i]) return false;
    }
    return false;
};

/** Stable-key de-dup. Active+OPEN wins over the SP's duplicate inactive
 * projection of the same lifecycle. */
export const normalizeSchemeRows = (rows = []) => {
    const byKey = new Map();
    let skipped = 0;
    for (const raw of rows) {
        const next = normalizeSchemeRow(raw);
        if (!next) { skipped += 1; continue; }
        const current = byKey.get(next.source_record_key);
        if (!current || isPreferred(next, current)) byKey.set(next.source_record_key, next);
    }
    const normalized = [...byKey.values()];
    return {
        rows: normalized,
        skipped,
        duplicates: Math.max(0, rows.length - skipped - normalized.length),
        actionable: normalized.filter((row) => row.is_actionable).length,
    };
};

const jsonParam = (value) => JSON.stringify(value, (_key, item) => (
    typeof item === 'bigint' ? item.toString() : item
));

const valuesSql = (rowCount, columnCount) => {
    let index = 1;
    return Array.from({ length: rowCount }, () => (
        `(${Array.from({ length: columnCount }, () => `$${index++}`).join(',')})`
    )).join(',');
};

const writeAccounts = async (client, rows, source) => {
    let written = 0;
    for (let start = 0; start < rows.length; start += BATCH_SIZE) {
        const batch = rows.slice(start, start + BATCH_SIZE);
        const params = [];
        for (const row of batch) {
            for (const column of ACCOUNT_COLUMNS) {
                if (column === 'raw_row') params.push(jsonParam(row.raw_row || {}));
                else if (column === 'last_source') params.push(source);
                else params.push(row[column] ?? null);
            }
        }
        const updates = ACCOUNT_COLUMNS
            .filter((column) => !['source_record_key', 'first_seen_at'].includes(column))
            .map((column) => `${column}=EXCLUDED.${column}`)
            .join(',');
        const compared = ACCOUNT_COLUMNS.filter((column) => ![
            'source_record_key', 'seen_now', 'last_source',
        ].includes(column));
        const result = await client.query(`
            INSERT INTO kitty.scheme_customer_accounts AS existing (${ACCOUNT_COLUMNS.join(',')})
            VALUES ${valuesSql(batch.length, ACCOUNT_COLUMNS.length)}
            ON CONFLICT (source_record_key) DO UPDATE SET
                ${updates}, last_seen_at=NOW()
            WHERE existing.seen_now=FALSE
               OR ROW(${compared.map((column) => `existing.${column}`).join(',')})
                  IS DISTINCT FROM
                  ROW(${compared.map((column) => `EXCLUDED.${column}`).join(',')})`, params);
        written += result.rowCount;
    }
    return written;
};

export const refreshCurrentTasks = async (client, cycleMonth, presentBranchIds, today) => {
    const { rowCount } = await client.query(`
        INSERT INTO crm.scheme_call_tasks AS existing (
            cycle_month, scheme_account_key, branch_id, customer_id,
            customer_name, mobile_number, scheme_group_id, scheme_account_no,
            scheme_type, scheme_amount, enrollment_date, maturity_date,
            rso_name, rso_emp_code, installment_amount, total_installments,
            paid_installments, maturity_amount, last_payment_date, draw_no,
            draw_date, pending_installments, source_active, source_synced_at
        )
        SELECT $1::date, a.source_record_key, a._branch_id, a.customer_id,
               customer_name, mobile_number, scheme_group_id, scheme_account_no,
               scheme_type, scheme_amount, enrollment_date, maturity_date,
               rso_name, rso_emp_code, installment_amount, total_installments,
               paid_installments, maturity_amount, last_payment_date, draw_no,
               draw_date, pending_installments, TRUE, last_seen_at
          FROM kitty.scheme_customer_accounts a
          JOIN core.v_active_branches roster ON roster.id=a._branch_id
         WHERE a.seen_now=TRUE AND a.is_actionable=TRUE AND a._branch_id IS NOT NULL
           AND roster.is_active=TRUE
           AND roster.active_since IS NOT NULL
           AND roster.active_since <= $2::date
        ON CONFLICT (cycle_month, scheme_account_key) DO UPDATE SET
            branch_id=EXCLUDED.branch_id,
            customer_id=EXCLUDED.customer_id,
            customer_name=EXCLUDED.customer_name,
            mobile_number=EXCLUDED.mobile_number,
            scheme_group_id=EXCLUDED.scheme_group_id,
            scheme_account_no=EXCLUDED.scheme_account_no,
            scheme_type=EXCLUDED.scheme_type,
            scheme_amount=EXCLUDED.scheme_amount,
            enrollment_date=EXCLUDED.enrollment_date,
            maturity_date=EXCLUDED.maturity_date,
            rso_name=EXCLUDED.rso_name,
            rso_emp_code=EXCLUDED.rso_emp_code,
            installment_amount=EXCLUDED.installment_amount,
            total_installments=EXCLUDED.total_installments,
            paid_installments=EXCLUDED.paid_installments,
            maturity_amount=EXCLUDED.maturity_amount,
            last_payment_date=EXCLUDED.last_payment_date,
            draw_no=EXCLUDED.draw_no,
            draw_date=EXCLUDED.draw_date,
            pending_installments=EXCLUDED.pending_installments,
            source_active=TRUE,
            source_synced_at=EXCLUDED.source_synced_at,
            updated_at=NOW()
        WHERE existing.source_active=FALSE
           OR ROW(
               existing.branch_id, existing.customer_id, existing.customer_name,
               existing.mobile_number, existing.scheme_group_id,
               existing.scheme_account_no, existing.scheme_type,
               existing.scheme_amount, existing.enrollment_date,
               existing.maturity_date, existing.rso_name, existing.rso_emp_code,
               existing.installment_amount, existing.total_installments,
               existing.paid_installments, existing.maturity_amount,
               existing.last_payment_date, existing.draw_no, existing.draw_date,
               existing.pending_installments
           ) IS DISTINCT FROM ROW(
               EXCLUDED.branch_id, EXCLUDED.customer_id, EXCLUDED.customer_name,
               EXCLUDED.mobile_number, EXCLUDED.scheme_group_id,
               EXCLUDED.scheme_account_no, EXCLUDED.scheme_type,
               EXCLUDED.scheme_amount, EXCLUDED.enrollment_date,
               EXCLUDED.maturity_date, EXCLUDED.rso_name, EXCLUDED.rso_emp_code,
               EXCLUDED.installment_amount, EXCLUDED.total_installments,
               EXCLUDED.paid_installments, EXCLUDED.maturity_amount,
               EXCLUDED.last_payment_date, EXCLUDED.draw_no, EXCLUDED.draw_date,
               EXCLUDED.pending_installments
           )`, [cycleMonth, today]);

    /* Retire only tasks whose branch was actually present in this snapshot
       and whose lifecycle is no longer Active+OPEN. Missing branches keep
       their last-known-good tasks and are flagged through coverage instead. */
    if (presentBranchIds.length) {
        await client.query(`
            UPDATE crm.scheme_call_tasks t
               SET source_active=FALSE, updated_at=NOW()
             WHERE t.cycle_month=$1 AND t.branch_id=ANY($2::int[])
               AND t.source_active=TRUE
               AND NOT EXISTS (
                   SELECT 1
                     FROM kitty.scheme_customer_accounts a
                     JOIN core.v_active_branches roster ON roster.id=a._branch_id
                    WHERE a.source_record_key=t.scheme_account_key
                      AND a.seen_now=TRUE AND a.is_actionable=TRUE
                      AND roster.is_active=TRUE
                      AND roster.active_since IS NOT NULL
                      AND roster.active_since <= $3::date
               )`, [cycleMonth, presentBranchIds, today]);
    }
    /* Rule 29 is absolute: stray source rows must never create or preserve a
       task before a showroom starts trading (NULL is registered/not trading).
       ROSTER (W2-10): the same holds once a showroom leaves the active roster,
       so its current-cycle tasks stop being callable. Earlier cycles are
       history and are never touched here. */
    await client.query(`
        UPDATE crm.scheme_call_tasks t
           SET source_active=FALSE, updated_at=NOW()
          FROM core.v_active_branches roster
         WHERE t.cycle_month=$1 AND roster.id=t.branch_id
           AND (roster.is_active IS NOT TRUE
                OR roster.active_since IS NULL OR roster.active_since > $2::date)
           AND t.source_active=TRUE`, [cycleMonth, today]);
    return rowCount;
};

const dateInZone = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(date);

/** Exact branch scope that a snapshot is allowed to retire/reconcile. Exported
 * for the NEVER DROP regression test. */
export const reconciliationScopeFor = (rows = []) => ({
    branchCodes: [...new Set(rows.map((row) => upperText(row.branch_code)).filter(Boolean))].sort(),
    branchIds: [...new Set(rows.map((row) => Number(row._branch_id))
        .filter((id) => Number.isSafeInteger(id) && id > 0))].sort((a, b) => a - b),
});

const rosterState = (branch, present, today) => {
    if (present) return 'covered';
    if (!branch.active_since) return 'not_trading';
    const active = parseSchemeDate(branch.active_since);
    return active && active <= today ? 'missing' : 'not_yet_open';
};

const persistCoverage = async (client, { roster, countsByCode, actionableByCode, source, today }) => {
    const missing = [];
    for (const branch of roster) {
        const code = upperText(branch.code);
        const present = (countsByCode.get(code) || 0) > 0;
        const state = rosterState(branch, present, today);
        const activeSince = parseSchemeDate(branch.active_since);
        /* Covered with zero actionable accounts is a real zero. Only an
           absent branch is "no data" (null). */
        const rowCount = countsByCode.has(code) ? countsByCode.get(code) : null;
        const actionableCount = countsByCode.has(code)
            ? (actionableByCode.get(code) || 0)
            : null;
        await client.query(`
            INSERT INTO kitty.scheme_calling_branch_sync (
                branch_id, branch_code, active_since, coverage_state,
                source_row_count, actionable_count, last_sync_at, last_source, last_error
            ) VALUES ($1,$2,$3,$4,$5,$6,NOW(),$7,$8)
            ON CONFLICT (branch_id) DO UPDATE SET
                branch_code=EXCLUDED.branch_code,
                active_since=EXCLUDED.active_since,
                coverage_state=EXCLUDED.coverage_state,
                source_row_count=EXCLUDED.source_row_count,
                actionable_count=EXCLUDED.actionable_count,
                last_sync_at=NOW(), last_source=EXCLUDED.last_source,
                last_error=EXCLUDED.last_error`,
            [branch.id, code, activeSince, state, rowCount, actionableCount, source,
                state === 'missing' ? 'No rows returned for an open roster branch.' : null]);

        if (state === 'missing') {
            missing.push({ id: Number(branch.id), code });
            await client.query(`
                INSERT INTO kitty.scheme_calling_heal_queue (branch_id, branch_code)
                VALUES ($1,$2)
                ON CONFLICT (branch_id) DO UPDATE SET
                    branch_code=EXCLUDED.branch_code,
                    status=CASE WHEN kitty.scheme_calling_heal_queue.status='healed' THEN 'pending'
                                ELSE kitty.scheme_calling_heal_queue.status END,
                    next_attempt_at=CASE WHEN kitty.scheme_calling_heal_queue.status='healed' THEN NOW()
                                         ELSE kitty.scheme_calling_heal_queue.next_attempt_at END,
                    last_error='Still absent from latest full source snapshot'`,
                [branch.id, code]);
        } else if (state === 'covered') {
            await client.query(`
                UPDATE kitty.scheme_calling_heal_queue
                   SET status='healed', healed_at=NOW(), last_error=NULL
                 WHERE branch_id=$1 AND status <> 'healed'`, [branch.id]);
        }
    }
    return missing;
};

let syncInFlight = null;

/** Run and persist the full snapshot. `fetchRows` + `now` are injectable for
 * deterministic tests; production uses the live report service. */
export const syncSchemeCallingSource = async ({
    source = 'manual',
    fetchRows = null,
    now = new Date(),
} = {}) => {
    if (syncInFlight) return syncInFlight;
    syncInFlight = (async () => {
        await ensureKittySchema();
        await ensureCrmSchema();
        const start = await pool.query(`
            INSERT INTO kitty.scheme_calling_sync_log (source, status)
            VALUES ($1,'running') RETURNING id`, [source]);
        const logId = start.rows[0].id;
        let failureCounts = { raw: null, normalized: null, actionable: null };

        try {
            const fetched = fetchRows
                ? await fetchRows()
                : await schemeCustomerActiveGroupHo();
            const rawRows = Array.isArray(fetched) ? fetched : (fetched?.recordset || []);
            const normalized = normalizeSchemeRows(rawRows);
            failureCounts = {
                raw: rawRows.length,
                normalized: normalized.rows.length,
                actionable: normalized.actionable,
            };
            if (!rawRows.length || !normalized.rows.length || !normalized.actionable) {
                const error = new Error(
                    `Scheme source empty guard: raw=${rawRows.length}, normalized=${normalized.rows.length}, actionable=${normalized.actionable}. Previous snapshot kept.`,
                );
                error.code = 'SCHEME_SOURCE_EMPTY_GUARD';
                throw error;
            }

            /* ROSTER (W2-10): the expected set for coverage, heal queueing and
               task creation. The view does not filter, so it is explicit. */
            const { rows: roster } = await pool.query(`
                SELECT id, code, name, city, active_since
                  FROM core.v_active_branches
                 WHERE is_active=TRUE
                 ORDER BY code`);
            /* HISTORICAL (W2-10): a source row keeps the branch it belongs to
               after that showroom closes, so Customer 360 still finds its Kitty
               accounts and relinkBranch is not undone by the next refresh.
               An active roster code wins if two branches share a code. */
            const { rows: registered } = await pool.query(`
                SELECT id, code FROM core.branches WHERE code IS NOT NULL ORDER BY id`);
            const rosterByCode = new Map(roster.map((branch) => [upperText(branch.code), Number(branch.id)]));
            const branchByCode = new Map(registered.map((branch) => [upperText(branch.code), Number(branch.id)]));
            const countsByCode = new Map();
            const actionableByCode = new Map();
            for (const row of normalized.rows) {
                row._branch_id = rosterByCode.get(row.branch_code) || branchByCode.get(row.branch_code) || null;
                countsByCode.set(row.branch_code, (countsByCode.get(row.branch_code) || 0) + 1);
                if (row.is_actionable) {
                    actionableByCode.set(row.branch_code, (actionableByCode.get(row.branch_code) || 0) + 1);
                }
            }

            const today = dateInZone(now);
            const cycleMonth = `${today.slice(0, 7)}-01`;
            const reconcileScope = reconciliationScopeFor(normalized.rows);
            const client = await pool.connect();
            let written;
            let tasks;
            let missing;
            try {
                await client.query('BEGIN');
                written = await writeAccounts(client, normalized.rows, source);
                /* NEVER DROP: retire rows only within branches explicitly
                   returned by this run. Do it after upsert so unchanged rows
                   avoid a false->true write on every ten-minute refresh. */
                await client.query(`
                    UPDATE kitty.scheme_customer_accounts
                       SET seen_now=FALSE
                     WHERE seen_now=TRUE
                       AND branch_code=ANY($1::text[])
                       AND NOT (source_record_key=ANY($2::text[]))`, [
                    reconcileScope.branchCodes,
                    normalized.rows.map((row) => row.source_record_key),
                ]);
                missing = await persistCoverage(client, {
                    roster, countsByCode, actionableByCode, source, today,
                });
                tasks = await refreshCurrentTasks(
                    client, cycleMonth, reconcileScope.branchIds, today,
                );
                await client.query('COMMIT');
            } catch (error) {
                await client.query('ROLLBACK').catch(() => {});
                throw error;
            } finally {
                client.release();
            }

            const status = missing.length ? 'partial' : 'success';
            const detail = missing.length
                ? `Missing open roster branches: ${missing.map((branch) => branch.code).join(', ')}`
                : null;
            await pool.query(`
                UPDATE kitty.scheme_calling_sync_log
                   SET finished_at=NOW(), raw_rows=$2, normalized_rows=$3,
                       actionable_rows=$4, source_branch_codes=$5::jsonb,
                       missing_branch_ids=$6::jsonb, status=$7, error=$8
                 WHERE id=$1`, [
                logId, rawRows.length, normalized.rows.length, normalized.actionable,
                jsonParam([...countsByCode.keys()].sort()),
                jsonParam(missing.map((branch) => branch.id)), status, detail,
            ]);
            return {
                status,
                rawRows: rawRows.length,
                normalizedRows: normalized.rows.length,
                actionableRows: normalized.actionable,
                duplicates: normalized.duplicates,
                skipped: normalized.skipped,
                written,
                tasks,
                missingBranches: missing,
                cycleMonth: today.slice(0, 7),
            };
        } catch (error) {
            await pool.query(`
                UPDATE kitty.scheme_calling_sync_log
                   SET finished_at=NOW(), status='failed', error=$2,
                       raw_rows=$3, normalized_rows=$4, actionable_rows=$5
                 WHERE id=$1`, [
                logId,
                String(error?.message || error).slice(0, 4000),
                failureCounts.raw,
                failureCounts.normalized,
                failureCounts.actionable,
            ]).catch(() => {});
            throw error;
        }
    })().finally(() => { syncInFlight = null; });
    return syncInFlight;
};
