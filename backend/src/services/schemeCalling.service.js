/* CRM monthly scheme-calling register.
   - task owner = scheme-origin RSO employee code
   - admin: all; manager: assigned branches; user: own scheme RSO code
   - operational lists are fixed at 15 rows
   - events are append-only and prior months are read-only */

import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { coverageFor, rosterFor } from './branchRoster.service.js';
import { customerProfile } from './crmInsights.service.js';

export const CALL_STATUSES = [
    'pending',
    'payment_promised',
    'paid_resolved',
    'follow_up',
    'no_answer',
    'busy',
    'wrong_number',
    'refused',
];
export const DUE_STATUSES = ['all', 'pending', 'clear', 'overdue', 'due_soon'];

const CALL_STATUS_SET = new Set(CALL_STATUSES);
const DUE_STATUS_SET = new Set(DUE_STATUSES);
const CYCLE_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const YMD_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TZ = process.env.CRM_CRON_TZ || process.env.SALES_CRON_TZ || 'Asia/Kolkata';

const fail = (message, status = 400) => {
    const error = new Error(message);
    error.status = status;
    throw error;
};

const todayInZone = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
export const currentCycleMonth = () => todayInZone().slice(0, 7);

export const coverageCutoffFor = (cycle) => {
    if (cycle === currentCycleMonth()) return todayInZone();
    const [year, month] = cycle.split('-').map(Number);
    const day = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return `${cycle}-${String(day).padStart(2, '0')}`;
};

const parseCycle = (value) => {
    const cycle = String(value || currentCycleMonth()).trim();
    if (!CYCLE_RE.test(cycle)) fail('cycleMonth must be YYYY-MM.');
    return cycle;
};

const positiveId = (value, label) => {
    if (value === null || value === undefined || value === '') return null;
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) fail(`${label} must be a positive integer.`);
    return id;
};

const isRealYmd = (value) => {
    const text = String(value || '');
    if (!YMD_RE.test(text)) return false;
    const [year, month, day] = text.split('-').map(Number);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return day <= daysInMonth;
};

const parseRso = (value) => {
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    if (raw === 'unassigned') return raw;
    return positiveId(raw, 'rso');
};

const parseCallStatus = (value) => {
    const status = String(value ?? '').trim();
    if (!status) return null;
    if (!CALL_STATUS_SET.has(status)) fail('Invalid callStatus.');
    return status;
};

const parseDueStatus = (value) => {
    const status = String(value || 'all').trim();
    if (!DUE_STATUS_SET.has(status)) fail('Invalid dueStatus.');
    return status;
};

/** Scope predicate for an arbitrary task alias. */
const scopeFor = (user, alias, startIndex) => {
    if (user && ['super_admin', 'admin'].includes(user.role)) {
        return { sql: '', params: [], nextIndex: startIndex };
    }
    if (user && ['branch_manager', 'manager', 'floor_manager'].includes(user.role)) {
        const branchIds = Array.isArray(user.branch_ids)
            ? user.branch_ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)
            : [];
        if (!branchIds.length) return { sql: 'AND 1=0', params: [], nextIndex: startIndex };
        return {
            sql: `AND ${alias}.branch_id=ANY($${startIndex}::int[])`,
            params: [branchIds],
            nextIndex: startIndex + 1,
        };
    }
    if (user?.role === 'user') {
        const empCode = Number(user.emp_code);
        if (!Number.isSafeInteger(empCode) || empCode <= 0) {
            return { sql: 'AND 1=0', params: [], nextIndex: startIndex };
        }
        return {
            sql: `AND ${alias}.rso_emp_code=$${startIndex}`,
            params: [empCode],
            nextIndex: startIndex + 1,
        };
    }
    return { sql: 'AND 1=0', params: [], nextIndex: startIndex };
};

const taskProjection = (taskAlias = 't', eventAlias = 'ev') => `
    ${taskAlias}.id AS task_id,
    to_char(${taskAlias}.cycle_month,'YYYY-MM') AS cycle_month,
    ${taskAlias}.branch_id, b.code AS showroom_code,
    ${taskAlias}.customer_id, ${taskAlias}.customer_name,
    ${taskAlias}.mobile_number AS mobile,
    ${taskAlias}.scheme_group_id,
    ${taskAlias}.scheme_account_no AS account_number,
    ${taskAlias}.scheme_type, ${taskAlias}.scheme_amount,
    to_char(${taskAlias}.enrollment_date,'YYYY-MM-DD') AS enrollment_date,
    to_char(${taskAlias}.maturity_date,'YYYY-MM-DD') AS maturity_date,
    ${taskAlias}.rso_name, ${taskAlias}.rso_emp_code,
    ${taskAlias}.installment_amount, ${taskAlias}.total_installments,
    ${taskAlias}.paid_installments, ${taskAlias}.maturity_amount,
    to_char(${taskAlias}.last_payment_date,'YYYY-MM-DD') AS last_payment_date,
    ${taskAlias}.draw_no,
    to_char(${taskAlias}.draw_date,'YYYY-MM-DD') AS draw_date,
    ${taskAlias}.pending_installments,
    CASE WHEN ${taskAlias}.pending_installments IS NULL THEN NULL
         ELSE ${taskAlias}.pending_installments > 0 END AS has_pending,
    COALESCE(${eventAlias}.call_status,'pending') AS call_status,
    ${eventAlias}.remark,
    to_char(${eventAlias}.follow_up_date,'YYYY-MM-DD') AS follow_up_date,
    ${eventAlias}.actor_name AS last_called_by,
    ${eventAlias}.actor_role AS last_called_by_role,
    ${eventAlias}.created_at AS last_called_at,
    ${taskAlias}.source_synced_at,
    ${taskAlias}.source_active`;

const latestEventCte = `
    WITH latest_event AS (
        SELECT DISTINCT ON (task_id)
               id, task_id, call_status, remark, follow_up_date,
               actor_id, actor_name, actor_role, actor_emp_code, created_at
          FROM crm.scheme_call_events
         ORDER BY task_id, created_at DESC, id DESC
    )`;

const numberOrNull = (value) => value === null || value === undefined ? null : Number(value);
const normalizeTask = (row) => {
    if (!row) return null;
    const out = { ...row };
    for (const field of [
        'task_id', 'branch_id', 'rso_emp_code', 'total_installments',
        'paid_installments', 'draw_no', 'pending_installments',
    ]) out[field] = numberOrNull(out[field]);
    for (const field of [
        'scheme_amount', 'installment_amount', 'maturity_amount',
    ]) out[field] = numberOrNull(out[field]);
    return out;
};

const buildListQuery = ({ user, cycle, branchId, rso, callStatus, dueStatus, q }) => {
    const params = [`${cycle}-01`, coverageCutoffFor(cycle)];
    let index = 3;
    const scope = scopeFor(user, 't', index);
    params.push(...scope.params);
    index = scope.nextIndex;
    const predicates = ['t.cycle_month=$1::date'];
    /* Current register follows live source state; a past register is an audit
       of every task that existed during that cycle, including accounts that
       subsequently closed before month-end. */
    if (cycle === currentCycleMonth()) predicates.push('t.source_active=TRUE');

    if (branchId !== null) {
        predicates.push(`t.branch_id=$${index}`);
        params.push(branchId);
        index += 1;
    }
    if (rso === 'unassigned') predicates.push('t.rso_emp_code IS NULL');
    else if (rso !== null) {
        predicates.push(`t.rso_emp_code=$${index}`);
        params.push(rso);
        index += 1;
    }
    if (callStatus) {
        predicates.push(`COALESCE(ev.call_status,'pending')=$${index}`);
        params.push(callStatus);
        index += 1;
    }
    if (dueStatus === 'pending') predicates.push('t.pending_installments > 0');
    if (dueStatus === 'clear') predicates.push('t.pending_installments = 0');
    if (dueStatus === 'overdue') predicates.push('t.pending_installments > 0 AND t.draw_date < $2::date');
    if (dueStatus === 'due_soon') {
        predicates.push("t.pending_installments > 0 AND t.draw_date BETWEEN $2::date AND ($2::date + INTERVAL '7 days')::date");
    }
    if (q) {
        predicates.push(`(
            t.customer_name ILIKE $${index} OR t.mobile_number ILIKE $${index}
            OR t.customer_id ILIKE $${index} OR t.scheme_group_id ILIKE $${index}
            OR t.scheme_account_no ILIKE $${index}
        )`);
        params.push(`%${q}%`);
        index += 1;
    }
    return {
        params,
        nextIndex: index,
        where: `${predicates.join(' AND ')} ${scope.sql}`,
    };
};

export const list = async ({
    user,
    cycleMonth,
    branchId: rawBranchId,
    rso: rawRso,
    callStatus: rawCallStatus,
    dueStatus: rawDueStatus,
    q: rawQ,
    page = 1,
} = {}) => {
    const cycle = parseCycle(cycleMonth);
    const branchId = positiveId(rawBranchId, 'branchId');
    const rso = parseRso(rawRso);
    const callStatus = parseCallStatus(rawCallStatus);
    const dueStatus = parseDueStatus(rawDueStatus);
    const q = String(rawQ || '').trim().slice(0, 100);
    const safePage = Math.max(1, Math.trunc(Number(page) || 1));
    const offset = (safePage - 1) * PAGINATION_PAGE_SIZE;
    const built = buildListQuery({ user, cycle, branchId, rso, callStatus, dueStatus, q });
    const limitIndex = built.nextIndex;
    const offsetIndex = limitIndex + 1;
    const fromSql = `FROM crm.scheme_call_tasks t
        JOIN core.branches b ON b.id=t.branch_id
        LEFT JOIN latest_event ev ON ev.task_id=t.id
        WHERE ${built.where}`;

    const [summaryResult, rowsResult, roster, syncResult] = await Promise.all([
        pool.query(`
            ${latestEventCte}
            SELECT COUNT(*)::int AS total,
                   COUNT(*) FILTER (WHERE t.pending_installments > 0)::int AS accounts_with_pending,
                   COALESCE(SUM(t.pending_installments) FILTER (WHERE t.pending_installments IS NOT NULL),0)::int AS pending_installments,
                   COUNT(*) FILTER (WHERE t.pending_installments > 0 AND t.draw_date < $2::date)::int AS overdue,
                   COUNT(*) FILTER (WHERE t.pending_installments > 0 AND t.draw_date BETWEEN $2::date AND ($2::date + INTERVAL '7 days')::date)::int AS due_soon,
                   COUNT(*) FILTER (WHERE ev.id IS NOT NULL)::int AS contacted,
                   COUNT(*) FILTER (WHERE ev.id IS NULL)::int AS untouched
              FROM crm.scheme_call_tasks t
              LEFT JOIN latest_event ev ON ev.task_id=t.id
             WHERE ${built.where}`, built.params),
        pool.query(`
            ${latestEventCte}
            SELECT ${taskProjection('t', 'ev')}
            ${fromSql}
            ORDER BY (t.pending_installments > 0) DESC,
                     (t.pending_installments > 0 AND t.draw_date < $2::date) DESC NULLS LAST,
                     t.draw_date ASC NULLS LAST, t.customer_name ASC NULLS LAST, t.id
            LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
        [...built.params, PAGINATION_PAGE_SIZE, offset]),
        rosterFor(user),
        pool.query(`
            SELECT status, started_at, finished_at, raw_rows, normalized_rows,
                   actionable_rows, missing_branch_ids, error
              FROM kitty.scheme_calling_sync_log
             ORDER BY started_at DESC LIMIT 1`),
    ]);

    const presentIds = new Set();
    if (roster.length) {
        if (cycle === currentCycleMonth()) {
            const { rows: coverageRows } = await pool.query(`
                SELECT branch_id FROM kitty.scheme_calling_branch_sync
                 WHERE branch_id=ANY($1::int[]) AND coverage_state='covered'`,
            [roster.map((branch) => branch.id)]);
            coverageRows.forEach((row) => presentIds.add(Number(row.branch_id)));
        } else {
            const coverageScope = scopeFor(user, 't', 2);
            const { rows: historicalRows } = await pool.query(`
                SELECT DISTINCT t.branch_id
                  FROM crm.scheme_call_tasks t
                 WHERE t.cycle_month=$1::date ${coverageScope.sql}`,
            [`${cycle}-01`, ...coverageScope.params]);
            historicalRows.forEach((row) => presentIds.add(Number(row.branch_id)));
        }
    }
    const summary = summaryResult.rows[0] || {};
    const total = Number(summary.total) || 0;
    return {
        rows: rowsResult.rows.map(normalizeTask),
        total,
        page: safePage,
        perPage: PAGINATION_PAGE_SIZE,
        pages: Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE)),
        cycleMonth: cycle,
        editable: cycle === currentCycleMonth(),
        kpis: {
            total,
            accounts_with_pending: Number(summary.accounts_with_pending) || 0,
            pending_installments: Number(summary.pending_installments) || 0,
            overdue: Number(summary.overdue) || 0,
            due_soon: Number(summary.due_soon) || 0,
            contacted: Number(summary.contacted) || 0,
            untouched: Number(summary.untouched) || 0,
        },
        coverage: coverageFor(roster, presentIds, coverageCutoffFor(cycle)),
        sync: syncResult.rows[0] || null,
    };
};

export const filterOptions = async ({ user, cycleMonth } = {}) => {
    const cycle = parseCycle(cycleMonth);
    const roster = await rosterFor(user);
    const ids = roster.map((branch) => Number(branch.id));
    const isCurrentCycle = cycle === currentCycleMonth();
    let stateByBranch = new Map();
    if (ids.length && isCurrentCycle) {
        const coverageRows = (await pool.query(`
            SELECT branch_id, coverage_state
              FROM kitty.scheme_calling_branch_sync
             WHERE branch_id=ANY($1::int[])`, [ids])).rows;
        stateByBranch = new Map(coverageRows.map((row) => [Number(row.branch_id), row.coverage_state]));
    } else if (ids.length) {
        const historicalScope = scopeFor(user, 't', 2);
        const historicalRows = (await pool.query(`
            SELECT DISTINCT t.branch_id
              FROM crm.scheme_call_tasks t
             WHERE t.cycle_month=$1::date ${historicalScope.sql}`,
        [`${cycle}-01`, ...historicalScope.params])).rows;
        stateByBranch = new Map(historicalRows.map((row) => [Number(row.branch_id), 'covered']));
    }

    const params = [`${cycle}-01`];
    const scope = scopeFor(user, 't', 2);
    params.push(...scope.params);
    const cycleScope = scopeFor(user, 't', 1);
    const [rsoResult, cyclesResult] = await Promise.all([
        pool.query(`
            SELECT t.branch_id, b.code AS showroom_code, t.rso_emp_code,
                   MAX(t.rso_name) AS rso_name
              FROM crm.scheme_call_tasks t
              JOIN core.branches b ON b.id=t.branch_id
             WHERE t.cycle_month=$1::date
               ${isCurrentCycle ? 'AND t.source_active=TRUE' : ''}
               AND t.rso_emp_code IS NOT NULL ${scope.sql}
             GROUP BY t.branch_id, b.code, t.rso_emp_code
             ORDER BY MAX(t.rso_name) NULLS LAST, t.rso_emp_code, b.code`, params),
        pool.query(`
            SELECT DISTINCT to_char(t.cycle_month,'YYYY-MM') AS cycle_month
              FROM crm.scheme_call_tasks t
             WHERE TRUE ${cycleScope.sql}
             ORDER BY cycle_month DESC`, cycleScope.params),
    ]);
    return {
        cycleMonth: cycle,
        showrooms: roster.map((branch) => {
            const cutoff = coverageCutoffFor(cycle);
            let coverageState;
            if (!branch.activeSince) coverageState = 'not_trading';
            else if (branch.activeSince > cutoff) coverageState = 'not_yet_open';
            else coverageState = stateByBranch.get(Number(branch.id)) || 'missing';
            return {
                branch_id: branch.id,
                showroom_code: branch.code,
                name: branch.name,
                active_since: branch.activeSince,
                coverage_state: coverageState,
            };
        }),
        rsos: rsoResult.rows,
        cycles: cyclesResult.rows.map((row) => row.cycle_month),
        callStatuses: CALL_STATUSES,
        dueStatuses: DUE_STATUSES,
    };
};

const taskByIdInScope = async (user, taskId, { activeOnly = false } = {}) => {
    const id = positiveId(taskId, 'taskId');
    const scope = scopeFor(user, 't', 2);
    const { rows } = await pool.query(`
        ${latestEventCte}
        SELECT ${taskProjection('t', 'ev')}
          FROM crm.scheme_call_tasks t
          JOIN core.branches b ON b.id=t.branch_id
          LEFT JOIN latest_event ev ON ev.task_id=t.id
         WHERE t.id=$1 ${activeOnly ? 'AND t.source_active=TRUE' : ''} ${scope.sql}
         LIMIT 1`, [id, ...scope.params]);
    if (!rows[0]) fail('Scheme calling task not found or outside your access.', 404);
    return normalizeTask(rows[0]);
};

export const detail = async ({ user, taskId } = {}) => {
    const task = await taskByIdInScope(user, taskId);
    const historyScope = scopeFor(user, 'ht', 3);
    const profilePromise = customerProfile({
        user,
        uniqueCustomerId: `${task.branch_id}/${task.customer_id}`,
    }).catch((error) => {
        /* Source SP customers can precede crm.customers/payments ingestion, and
           an RSO can own a historical scheme outside their current branch.
           Scheme detail still works; Customer360 is an optional envelope. */
        if (error?.status !== 403) {
            console.warn(`[scheme-calling] Customer360 unavailable for task ${task.task_id}: ${error.message}`);
        }
        return null;
    });
    const [accountsResult, callsResult, customerProfileResult] = await Promise.all([
        pool.query(`
            SELECT source_record_key, branch_code, customer_id, customer_name,
                   mobile_number AS mobile, scheme_group_id,
                   scheme_account_no AS account_number, scheme_type, scheme_amount,
                   to_char(enrollment_date,'YYYY-MM-DD') AS enrollment_date,
                   to_char(maturity_date,'YYYY-MM-DD') AS maturity_date,
                   to_char(account_close_date,'YYYY-MM-DD') AS account_close_date,
                   maturity_type, rso_name, rso_emp_code, installment_amount,
                   total_installments, paid_installments, maturity_amount,
                   draw_no, to_char(draw_date,'YYYY-MM-DD') AS draw_date,
                   draw_status, group_status,
                   to_char(last_payment_date,'YYYY-MM-DD') AS last_payment_date,
                   pending_installments, is_actionable, seen_now, last_seen_at
              FROM kitty.scheme_customer_accounts
             WHERE _branch_id=$1 AND customer_id=$2
             ORDER BY is_actionable DESC, seen_now DESC,
                      enrollment_date DESC NULLS LAST, source_record_key`,
        [task.branch_id, task.customer_id]),
        pool.query(`
            SELECT e.id AS event_id, e.task_id,
                   to_char(ht.cycle_month,'YYYY-MM') AS cycle_month,
                   ht.scheme_account_no AS account_number,
                   ht.scheme_group_id, e.call_status, e.remark,
                   to_char(e.follow_up_date,'YYYY-MM-DD') AS follow_up_date,
                   e.actor_id, e.actor_name, e.actor_role, e.actor_emp_code,
                   e.created_at
              FROM crm.scheme_call_events e
              JOIN crm.scheme_call_tasks ht ON ht.id=e.task_id
             WHERE ht.branch_id=$1 AND ht.customer_id=$2 ${historyScope.sql}
             ORDER BY e.created_at DESC, e.id DESC`,
        [task.branch_id, task.customer_id, ...historyScope.params]),
        profilePromise,
    ]);
    return {
        task,
        accounts: accountsResult.rows.map((row) => normalizeTask({ ...row, task_id: null, branch_id: task.branch_id })),
        call_history: callsResult.rows,
        customer_profile: customerProfileResult,
        editable: task.cycle_month === currentCycleMonth() && task.source_active === true,
    };
};

export const appendCall = async ({
    user,
    taskId,
    status: rawStatus,
    remark: rawRemark,
    followUpDate: rawFollowUpDate,
    idempotencyKey: rawIdempotencyKey,
} = {}) => {
    const status = parseCallStatus(rawStatus);
    if (!status) fail('status is required.');
    /* Optional so an older client keeps working, but validated when sent: the
       column is indexed, and a junk key would silently defeat the guard. */
    const idempotencyKey = rawIdempotencyKey == null || rawIdempotencyKey === ''
        ? null : String(rawIdempotencyKey);
    if (idempotencyKey !== null && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(idempotencyKey)) {
        fail('idempotencyKey must be a non-empty token of at most 128 characters.');
    }
    const remarkText = rawRemark == null ? '' : String(rawRemark).trim();
    if (remarkText.length > 2000) fail('remark must be 2000 characters or fewer.');
    const followUpDate = rawFollowUpDate == null || rawFollowUpDate === ''
        ? null : String(rawFollowUpDate).trim();
    if (followUpDate && !isRealYmd(followUpDate)) fail('followUpDate must be a valid YYYY-MM-DD date.');

    const task = await taskByIdInScope(user, taskId, { activeOnly: true });
    if (task.cycle_month !== currentCycleMonth()) {
        fail('Previous-month scheme calling records are read-only.', 403);
    }
    const actorId = Number(user?.id ?? user?.sub);
    const actorEmpCode = Number(user?.emp_code);
    const actorName = user?.name || user?.full_name || user?.username || user?.email || null;

    /* The scope read above is a separate statement, so the month boundary and
       a source retirement could both move between it and the insert. Lock the
       task and re-assert the guard inside the SAME transaction, then read the
       persisted latest event back rather than reporting an assumed state. */
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const locked = await client.query(`
            SELECT id, to_char(cycle_month,'YYYY-MM') AS cycle_month, source_active
              FROM crm.scheme_call_tasks WHERE id=$1 FOR UPDATE`, [task.task_id]);
        const current = locked.rows[0];
        if (!current) fail('Scheme calling task not found.', 404);
        if (current.cycle_month !== currentCycleMonth()) {
            fail('Previous-month scheme calling records are read-only.', 403);
        }
        if (current.source_active !== true) {
            fail('This scheme account is no longer active in the source. Refresh the list.', 409);
        }
        /* A retry must return the first event, not append a second. The unique
           index is the real guard — this lookup only avoids relying on an
           error path for the common case. */
        const EVENT_COLUMNS = `id AS event_id, task_id, call_status, remark,
                      to_char(follow_up_date,'YYYY-MM-DD') AS follow_up_date,
                      actor_id, actor_name, actor_role, actor_emp_code, created_at`;
        let rows;
        if (idempotencyKey) {
            const replay = await client.query(
                `SELECT ${EVENT_COLUMNS} FROM crm.scheme_call_events
                  WHERE task_id=$1 AND idempotency_key=$2`, [task.task_id, idempotencyKey]);
            if (replay.rows[0]) rows = replay.rows;
        }
        if (!rows) {
            try {
                ({ rows } = await client.query(`
                    INSERT INTO crm.scheme_call_events (
                        task_id, call_status, remark, follow_up_date,
                        actor_id, actor_name, actor_role, actor_emp_code, idempotency_key
                    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
                    RETURNING ${EVENT_COLUMNS}`, [
                    task.task_id, status, remarkText || null, followUpDate,
                    Number.isSafeInteger(actorId) && actorId > 0 ? actorId : null,
                    actorName, user?.role || null,
                    Number.isSafeInteger(actorEmpCode) && actorEmpCode > 0 ? actorEmpCode : null,
                    idempotencyKey,
                ]));
            } catch (error) {
                // Two identical submits raced past the lookup; the loser reads
                // the winner's row rather than failing the operator.
                if (error?.code !== '23505' || !idempotencyKey) throw error;
                const won = await client.query(
                    `SELECT ${EVENT_COLUMNS} FROM crm.scheme_call_events
                      WHERE task_id=$1 AND idempotency_key=$2`, [task.task_id, idempotencyKey]);
                if (!won.rows[0]) throw error;
                rows = won.rows;
            }
        }
        /* Latest-event-wins is the register's contract. Reading it back means a
           concurrent save cannot leave the caller showing a status that is not
           actually current. */
        const latest = await client.query(`
            SELECT call_status, remark, to_char(follow_up_date,'YYYY-MM-DD') AS follow_up_date,
                   created_at, actor_name
              FROM crm.scheme_call_events
             WHERE task_id=$1 ORDER BY created_at DESC, id DESC LIMIT 1`, [task.task_id]);
        await client.query('COMMIT');
        const state = latest.rows[0] || {};
        return {
            event: rows[0],
            task: {
                task_id: task.task_id,
                call_status: state.call_status ?? status,
                remark: state.remark ?? (remarkText || null),
                follow_up_date: state.follow_up_date ?? followUpDate,
                last_called_at: state.created_at ?? rows[0].created_at,
                last_called_by: state.actor_name ?? actorName,
            },
        };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
};
