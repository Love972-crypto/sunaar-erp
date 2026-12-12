import { pool } from '../config/db.js';
import { contactRestrictedSql } from './contactPrivacy.service.js';
import { isIsoDate, todayIST } from './customerPurchaseHistory.service.js';
import { operationalPagination } from '../utils/pagination.js';

const MANAGERS = new Set(['admin', 'super_admin', 'manager', 'branch_manager', 'floor_manager']);
const TYPES = new Set(['festival', 'showroom_event']);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function fail(status, message) {
    throw Object.assign(new Error(message), { status });
}

// Build the showroom/RSO map once per query. Match the first digit run as in
// utils/rso.empCodeNumber, including prefixed codes and leading zeroes.
export function occasionOwnerJoin(customerAlias = 'c', ownerAlias = 'occasion_owner') {
    return `JOIN (
        SELECT showroom_id, code, min(id) AS id, min(full_name) AS full_name
        FROM (
            SELECT e.id, e.full_name, showroom_id,
                ltrim(substring(e.emp_code FROM '[0-9]+'),'0') AS code
            FROM hr.employees e
            CROSS JOIN LATERAL (SELECT DISTINCT unnest(array_append(e.branch_ids,e.branch_id)) AS showroom_id) branches
            WHERE e.is_active IS TRUE AND e.role='user'
        ) members
        WHERE showroom_id IS NOT NULL AND code IS NOT NULL AND code<>''
        GROUP BY showroom_id,code HAVING count(*)=1
    ) ${ownerAlias} ON ${ownerAlias}.showroom_id=${customerAlias}.branch_id
        AND ${ownerAlias}.code=${customerAlias}.rso_emp_code::text`;
}

function managerBranches(user) {
    if (!MANAGERS.has(user?.role)) fail(403, 'Only showroom managers and administrators can manage events.');
    return ['admin', 'super_admin'].includes(user.role) ? null : (user.branch_ids || []).map(Number);
}

function selectedBranch(value, allowed) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) fail(400, 'Choose a showroom.');
    if (allowed && !allowed.includes(id)) fail(403, 'This showroom is outside your access.');
    return id;
}

const eligibleGuests = `FROM crm.customers c
    JOIN core.v_active_branches b ON b.id=c.branch_id AND b.is_active
    ${occasionOwnerJoin()}
    WHERE c.branch_id=$1 AND NOT ${contactRestrictedSql('c')}`;

export async function lookupEventGuests({ user, branchId, q }) {
    const branch = selectedBranch(branchId, managerBranches(user));
    const term = String(q ?? '').trim();
    if (term.length > 120) fail(400, 'Search by a shorter customer name or code.');
    const pattern = '%' + term.replace(/[\\%_]/g, '\\$&') + '%';
    const { rows } = await pool.query(`SELECT c.unique_customer_id AS id, c.name,
        c.cust_id AS "customerCode", occasion_owner.full_name AS "rsoName"
        ${eligibleGuests} AND (c.name ILIKE $2 OR c.cust_id ILIKE $2)
        ORDER BY c.name NULLS LAST, c.unique_customer_id LIMIT 50`, [branch, pattern]);
    return { rows };
}

export async function listManagerEvents({ user, branchId, page }) {
    const allowed = managerBranches(user);
    const branch = branchId == null || branchId === '' ? null : selectedBranch(branchId, allowed);
    const requested = operationalPagination({ page });
    const events = `WITH events AS (
        SELECT ce.branch_id,b.code AS branch_code,ce.celebration_date,
            ev->>'id' AS id,ev->>'title' AS title,ev->>'type' AS type,count(*)::integer AS guests
        FROM crm.celebrations ce JOIN core.v_active_branches b ON b.id=ce.branch_id AND b.is_active
        CROSS JOIN LATERAL jsonb_array_elements(ce.manager_events) ev
        WHERE ce.manager_events <> '[]'::jsonb AND ($1::int[] IS NULL OR ce.branch_id=ANY($1))
            AND ($2::int IS NULL OR ce.branch_id=$2)
        GROUP BY ce.branch_id,b.code,ce.celebration_date,ev->>'id',ev->>'title',ev->>'type'
    ), counted AS (SELECT count(*)::integer AS total FROM events),
    numbered AS (SELECT total, LEAST($3, GREATEST(1,ceil(total::numeric/$4)::int)) AS page FROM counted)
    SELECT n.total,n.page,
        COALESCE((SELECT jsonb_agg(to_jsonb(result)) FROM (
            SELECT id,title,type,to_char(celebration_date,'YYYY-MM-DD') AS "eventDate",branch_id AS "branchId",
                   branch_code AS "branchCode",guests AS "guestCount" FROM events
            ORDER BY celebration_date < (now() AT TIME ZONE 'Asia/Kolkata')::date,
                CASE WHEN celebration_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date THEN celebration_date END ASC,
                celebration_date DESC,branch_code,title,id
            LIMIT $4 OFFSET (n.page-1)*$4
        ) result),'[]'::jsonb) AS rows FROM numbered n`;
    const { rows: [result] } = await pool.query(events, [allowed, branch, requested.page, requested.perPage]);
    return { ...result, pages: Math.ceil(result.total / requested.perPage) };
}

export async function listInvitedGuests({ user, id, page }) {
    const allowed = managerBranches(user);
    if (typeof id !== 'string' || !UUID.test(id)) fail(404, 'Event not found.');
    const requested = operationalPagination({ page });
    // Reopen the original guest list, even if today's assignment or contact
    // preference changed. It discloses no contact details and cannot queue a call.
    const { rows: [result] } = await pool.query(`WITH invited AS (
        SELECT ce.branch_id, ce.cust_id, c.name, c.rso_name
        FROM crm.celebrations ce JOIN core.v_active_branches b ON b.id=ce.branch_id AND b.is_active
        LEFT JOIN crm.customers c ON c.branch_id=ce.branch_id AND c.cust_id=ce.cust_id
        WHERE ce.manager_events <> '[]'::jsonb AND ce.manager_events @> $1::jsonb
            AND ($2::int[] IS NULL OR ce.branch_id=ANY($2))
    ), counted AS (SELECT count(*)::integer AS total FROM invited),
    numbered AS (SELECT total, LEAST($3, GREATEST(1,ceil(total::numeric/$4)::int)) AS page FROM counted)
    SELECT n.total, n.page, COALESCE((SELECT jsonb_agg(to_jsonb(result)) FROM (
        SELECT branch_id::text||'/'||cust_id AS id,name,cust_id AS "customerCode",rso_name AS "rsoName"
        FROM invited ORDER BY name NULLS LAST,cust_id LIMIT $4 OFFSET (n.page-1)*$4
    ) result),'[]'::jsonb) AS rows FROM numbered n`,
    [JSON.stringify([{ id: id.toLowerCase() }]), allowed, requested.page, requested.perPage]);
    if (!result.total) fail(404, 'Event not found.');
    return { ...result, pages: Math.ceil(result.total / requested.perPage) };
}

export async function createManagerEvent({ user, branchId, title, type, eventDate, guestIds, requestKey }) {
    const branch = selectedBranch(branchId, managerBranches(user));
    const actorId = Number(user.sub ?? user.id);
    if (!Number.isSafeInteger(actorId) || actorId < 1 || !['admin','employee'].includes(user.account_type)) {
        fail(403, 'Sign in again before creating an event.');
    }
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 120) fail(400, 'Enter an event name of 1 to 120 characters.');
    if (!TYPES.has(type)) fail(400, 'Choose Festival or Showroom event.');
    if (typeof eventDate !== 'string' || !isIsoDate(eventDate)) fail(400, 'Choose a valid event date.');
    if (typeof requestKey !== 'string' || !UUID.test(requestKey)) fail(400, 'A valid event request ID is required.');
    if (!Array.isArray(guestIds) || !guestIds.length || guestIds.length > 1000 ||
        guestIds.some(id => typeof id !== 'string' || id.length > 250 || !id.startsWith(branch + '/') || id.length === String(branch).length + 1)) {
        fail(400, 'Select between 1 and 1,000 ERP guests from this showroom.');
    }
    const ids = [...new Set(guestIds)].sort();
    const id = requestKey.toLowerCase();
    const name = title.trim();
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // The client's UUID is stable across retries. Serialize matching keys
        // before looking up existing invitations, including on two devices.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['crm.event:' + id]);
        const { rows: [store] } = await client.query('SELECT code FROM core.v_active_branches WHERE id=$1 AND is_active AND active_since<=$2::date', [branch, eventDate]);
        if (!store) fail(422, 'Choose an active showroom and an event date on or after its opening.');
        const event = { id, title: name, type, eventDate, branchId: branch, branchCode: store.code, guestCount: ids.length };
        const { rows: saved } = await client.query(`SELECT ce.branch_id, ce.branch_id::text||'/'||ce.cust_id AS guest,
            to_char(ce.celebration_date,'YYYY-MM-DD') AS day, ev AS invitation
            FROM crm.celebrations ce CROSS JOIN LATERAL jsonb_array_elements(ce.manager_events) ev
            WHERE ce.manager_events<>'[]'::jsonb AND ev->>'id'=$1`, [id]);
        if (saved.length) {
            const guests = new Set(ids);
            const matches = saved.length === ids.length && saved.every(row =>
                guests.has(row.guest) && row.branch_id === branch && row.day === eventDate &&
                row.invitation.title === name && row.invitation.type === type &&
                row.invitation.actorId === actorId && row.invitation.actorType === user.account_type);
            if (!matches) fail(409, 'This request was already used for a different event.');
        } else {
            if (eventDate < todayIST()) fail(422, 'Choose today or a future event date.');
            // Lock customer rows in one order before writing shared customer/day
            // rows so concurrent events with overlapping guest lists compose.
            const { rows } = await client.query(`SELECT c.cust_id ${eligibleGuests}
                AND c.unique_customer_id=ANY($2::text[]) ORDER BY c.id FOR SHARE OF c`, [branch, ids]);
            if (rows.length !== ids.length) fail(422, 'Every guest must be contactable and have one active RSO in this showroom. Refresh the guest selection.');
            const invitation = JSON.stringify([{ id, title: name, type, actorId, actorType: user.account_type, createdAt: new Date().toISOString() }]);
            await client.query(`INSERT INTO crm.celebrations(branch_id,cust_id,celebration_date,manager_events)
                SELECT $1, guest, $2::date, $3::jsonb FROM unnest($4::text[]) guest ORDER BY guest
                ON CONFLICT (branch_id,cust_id,celebration_date) DO UPDATE
                SET manager_events=crm.celebrations.manager_events || EXCLUDED.manager_events,
                    updated_at=now()`, [branch, eventDate, invitation, rows.map(row=>row.cust_id)]);
        }
        await client.query('COMMIT');
        return { event };
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}
