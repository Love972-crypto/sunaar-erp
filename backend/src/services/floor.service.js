/* Live showroom gate. The walking order lives in floorWheel.js.
   This file loads that snapshot, locks the showroom's pointer, and writes
   the result. Nothing is assigned unless someone taps. */

import { pool } from '../config/db.js';
import { emit } from '../realtime/eventBus.js';
import { linkableMobile } from './mobileIdentity.service.js';
import {
    EXCEPTION_CLOSE_ROLES, GATE_ROLES, WALKING_BAND_ROLES, applyExceptionClose, applyGive, applyPersonal,
    applyQueue, applyRsoClose, applyRsoDraft, applySendBack, gateNoteError, mineView, orderPeople,
    arrivedBefore, planGive, queueArrival, walkingCount,
} from './floorWheel.js';

const fail = (status, message, code) => Object.assign(new Error(message), { status, code });

const actorId = (user) => Number(user?.sub);
const actorName = (user) => {
    const name = String(user?.full_name || '').trim();
    if (name) return name;
    const email = String(user?.email || '').trim();
    return email || 'Staff';
};

export const assertShowroom = async (user, branchId, client = pool) => {
    const id = Number(branchId);
    if (!Number.isSafeInteger(id) || id <= 0) throw fail(422, 'Choose a showroom.', 'branch');
    if (!GATE_ROLES.includes(user?.role)) throw fail(403, 'You do not have permission to do that.', 'role');
    if (!['super_admin', 'admin'].includes(user.role)) {
        const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number) : [];
        if (!ids.includes(id)) throw fail(403, 'That showroom is not yours.', 'branch');
    }
    const { rows } = await client.query(
        `SELECT id, code, name
           FROM core.v_active_branches
          WHERE id = $1
            AND is_active = TRUE
            AND active_since IS NOT NULL
            AND active_since <= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
            AND sells = TRUE`, [id]);
    if (!rows.length) throw fail(404, 'That showroom is not on the active roster.', 'branch');
    return rows[0];
};

const withTx = async (fn) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch { /* the original error is the one to throw */ }
        throw error;
    } finally {
        client.release();
    }
};

const businessDay = async (client) => {
    const { rows } = await client.query(
        `SELECT to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day`);
    return rows[0].day;
};

const showroomsFor = async (user, client = pool) => {
    const head = ['super_admin', 'admin'].includes(user?.role);
    const ids = Array.isArray(user?.branch_ids) ? user.branch_ids.map(Number).filter((id) => id > 0) : [];
    if (!head && !ids.length) return [];
    const { rows } = await client.query(
        `SELECT id, code, name
           FROM core.v_active_branches
          WHERE is_active = TRUE
            AND active_since IS NOT NULL
            AND active_since <= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
            AND sells = TRUE
            AND ($1::boolean OR id = ANY($2::int[]))
          ORDER BY code`,
        [head, ids]);
    return rows;
};

const lockRotation = async (client, branchId) => {
    await client.query(
        `INSERT INTO crm.floor_rotation (branch_id) VALUES ($1) ON CONFLICT (branch_id) DO NOTHING`,
        [branchId]);
    const { rows } = await client.query(
        `SELECT last_employee_id, last_full_name, last_emp_code, last_visit_id, walking_band
           FROM crm.floor_rotation WHERE branch_id = $1 FOR UPDATE`,
        [branchId]);
    return rows[0];
};

/* Lock every showroom that may hand these RSOs a waiting personal customer,
   lowest branch id first. Two closes that each hold one showroom and then
   reach for the other cannot wait on each other. */
const lockHomeAndWaiters = async (client, homeBranchId, employeeId) => {
    const ids = (Array.isArray(employeeId) ? employeeId : [employeeId])
        .map(Number)
        .filter((id) => Number.isSafeInteger(id) && id > 0);
    const others = [];
    if (ids.length) {
        const { rows } = await client.query(
            `SELECT DISTINCT branch_id
               FROM crm.floor_visits
              WHERE requested_employee_id = ANY($1::int[])
                AND status = 'waiting_personal'
                AND branch_id <> $2`,
            [ids, homeBranchId]);
        for (const row of rows) {
            const id = Number(row.branch_id);
            if (Number.isSafeInteger(id) && id > 0) others.push(id);
        }
    }
    const branches = [...new Set([homeBranchId, ...others])].sort((left, right) => left - right);
    for (const id of branches) {
        await client.query(
            `INSERT INTO crm.floor_rotation (branch_id) VALUES ($1) ON CONFLICT (branch_id) DO NOTHING`,
            [id]);
    }
    if (branches.length) {
        await client.query(
            `SELECT branch_id FROM crm.floor_rotation WHERE branch_id = ANY($1::int[]) ORDER BY branch_id FOR UPDATE`,
            [branches]);
    }
    return lockRotation(client, homeBranchId);
};

/* Walking band entries still in force at this showroom, by RSO. The column
   keeps every change; an entry is in force until removed_at is filled. */
const activeBands = (rotation) => {
    const list = Array.isArray(rotation?.walking_band) ? rotation.walking_band : [];
    const bands = new Map();
    for (const entry of list) {
        const id = Number(entry?.employee_id);
        if (!Number.isSafeInteger(id) || id <= 0 || entry?.removed_at != null) continue;
        bands.set(id, {
            setById: entry.set_by == null ? null : Number(entry.set_by),
            setByName: entry.set_by_name || null,
            setAt: entry.set_at || null,
        });
    }
    return bands;
};

const loadSnapshot = async (client, branchId, day, rotation) => {
    const bands = activeBands(rotation);
    const people = await client.query(
        `SELECT e.id, e.full_name, e.emp_code, COALESCE(r.present, FALSE) AS present,
                COALESCE(r.no_walking, FALSE) AS no_walking
           FROM hr.employees e
           JOIN core.v_active_branches b ON b.id = $1 AND b.is_active = TRUE AND b.sells = TRUE AND b.id = ANY(e.branch_ids)
           LEFT JOIN crm.floor_roster r
             ON r.employee_id = e.id AND r.branch_id = $1 AND r.roster_date = $2::date
          WHERE e.role = 'user' AND e.is_active = TRUE`,
        [branchId, day]);
    const visits = await client.query(
        `SELECT id, visit_date::text AS visit_date, token_no, status, visit_kind,
                requested_employee_id, assigned_employee_id, consent_to_switch,
                counts_as_walking, customer_name, customer_mobile, purchased,
                kitty_enrolled, source, source_detail, close_reason, closed_by,
                closed_by_name, closed_at, opened_at, created_by, send_back_from_id,
                skipped_employee_id, empty_form, not_purchased_reason, not_purchased_note
           FROM crm.floor_visits
          WHERE branch_id = $1
            AND (
              status IN ('waiting_gate', 'attending', 'waiting_personal')
              OR visit_date = $2::date
              OR (closed_at AT TIME ZONE 'Asia/Kolkata')::date = $2::date
            )
          ORDER BY id`,
        [branchId, day]);
    const ids = people.rows.map((row) => Number(row.id));
    const elsewhere = ids.length
        ? await client.query(
            `SELECT v.id, v.token_no, v.status, v.assigned_employee_id, v.requested_employee_id,
                    v.opened_at, v.consent_to_switch, a.full_name AS assigned_name
               FROM crm.floor_visits v
               LEFT JOIN hr.employees a ON a.id = v.assigned_employee_id
              WHERE v.branch_id <> $1
                AND v.status IN ('attending', 'waiting_personal')
                AND (v.assigned_employee_id = ANY($2::int[]) OR v.requested_employee_id = ANY($2::int[]))`,
            [branchId, ids])
        : { rows: [] };
    const roster = await client.query(
        `SELECT 1 FROM crm.floor_roster WHERE branch_id = $1 AND roster_date = $2::date LIMIT 1`,
        [branchId, day]);
    const mapped = visits.rows.map((row) => ({
        id: Number(row.id),
        status: row.status,
        kind: row.visit_kind,
        requestedId: row.requested_employee_id == null ? null : Number(row.requested_employee_id),
        assignedId: row.assigned_employee_id == null ? null : Number(row.assigned_employee_id),
        counts: row.counts_as_walking === true,
        empty: row.empty_form !== false,
        token: Number(row.token_no),
        openedAt: row.opened_at,
        consent: row.consent_to_switch === true,
        closeReason: row.close_reason,
        closedAt: row.closed_at,
        closedBy: row.closed_by == null ? null : Number(row.closed_by),
        closedByName: row.closed_by_name,
        customerName: row.customer_name,
        customerMobile: row.customer_mobile,
        purchased: row.purchased,
        kittyEnrolled: row.kitty_enrolled,
        source: row.source,
        sourceOther: row.source_detail,
        notPurchasedReason: row.not_purchased_reason || null,
        notPurchasedNote: row.not_purchased_note || null,
        sendBackFromId: row.send_back_from_id == null ? null : Number(row.send_back_from_id),
        skippedId: row.skipped_employee_id == null ? null : Number(row.skipped_employee_id),
        visitDate: row.visit_date,
        today: row.visit_date === day,
        db: row,
    }));
    const blocking = (personId) => mapped.filter((visit) => (
        (visit.status === 'attending' && visit.assignedId === personId)
        || (visit.status === 'waiting_personal' && visit.requestedId === personId)
    ));
    const otherFor = (personId) => elsewhere.rows.filter((row) => (
        (row.status === 'attending' && Number(row.assigned_employee_id) === personId)
        || (row.status === 'waiting_personal' && Number(row.requested_employee_id) === personId)
    ));
    const state = {
        people: people.rows.map((row) => {
            const personId = Number(row.id);
            const open = blocking(personId);
            const other = otherFor(personId);
            const remoteHold = elsewhere.rows.filter((item) => (
                item.status === 'attending' && item.consent_to_switch === true
                && Number(item.requested_employee_id) === personId
                && Number(item.assigned_employee_id) !== personId
            ));
            const awayRow = other.find((item) => item.status === 'attending') || null;
            const since = [...open.map((visit) => visit.openedAt), ...other.map((item) => item.opened_at)]
                .filter(Boolean).sort()[0] || null;
            return {
                id: personId,
                name: row.full_name,
                empCode: row.emp_code,
                present: row.present === true,
                noWalking: row.present === true && row.no_walking === true,
                band: bands.get(personId) || null,
                blocked: open.length > 0 || other.length > 0,
                heldElsewhere: remoteHold.length > 0,
                remoteMissed: remoteHold.map((item) => ({
                    id: Number(item.id),
                    token: Number(item.token_no),
                    assignedId: Number(item.assigned_employee_id),
                    assignedName: item.assigned_name || null,
                })),
                away: awayRow != null,
                awayToken: awayRow?.token_no == null ? null : Number(awayRow.token_no),
                awaySince: awayRow?.opened_at || null,
                remoteBlocked: other.length > 0,
                remoteWaiters: other
                    .filter((row) => row.status === 'waiting_personal'
                        && Number.isFinite(Number(row.id))
                        && Number.isFinite(Number(row.token_no)))
                    .map((row) => ({
                        id: Number(row.id),
                        token: Number(row.token_no),
                        openedAt: row.opened_at,
                        elsewhere: true,
                    })),
                openSince: since,
            };
        }),
        last: rotation?.last_employee_id == null ? null : {
            id: Number(rotation.last_employee_id),
            name: rotation.last_full_name || '',
            empCode: rotation.last_emp_code || '',
            visitId: rotation.last_visit_id == null ? null : Number(rotation.last_visit_id),
        },
        queue: mapped
            .filter((visit) => visit.status === 'waiting_gate')
            .map((visit) => ({ id: visit.id, at: queueArrival(visit) })),
        visits: mapped,
        seq: mapped.reduce((max, visit) => Math.max(max, visit.id), 0) + 1_000_000,
        rosterMarked: roster.rows.length > 0,
        day,
    };
    await savePointerName(client, branchId, state);
    return state;
};

/* A personal customer already waiting is handed over only for the named
   RSOs: someone just marked in, someone Give is about to skip because
   that customer is waiting, or the RSO a customer did not wait for once
   that form closes. In today, not with a customer here, and not with a
   customer at another showroom. The oldest waiter only. Opening the
   board does not assign anyone. */
const handoffReadyWaiters = async (client, branchId, state, onlyIds) => {
    const allow = new Set(onlyIds || []);
    for (const person of state.people) {
        if (!allow.has(person.id)) continue;
        if (state.deferLocalPromote === person.id || (state.deferLocalPromoteIds || []).includes(person.id)) continue;
        if (person.present !== true || person.away === true) continue;
        if (state.visits.some((visit) => visit.status === 'attending' && visit.assignedId === person.id)) continue;
        const oldest = state.visits
            .filter((visit) => visit.status === 'waiting_personal' && visit.requestedId === person.id)
            .sort((left, right) => queueArrival(left) - queueArrival(right) || left.id - right.id)[0];
        if (!oldest) continue;
        const updated = await client.query(
            `UPDATE crm.floor_visits
                SET status = 'attending', assigned_employee_id = $3
              WHERE id = $1 AND branch_id = $2 AND status = 'waiting_personal'
                AND NOT EXISTS (
                      SELECT 1 FROM crm.floor_visits a
                       WHERE a.assigned_employee_id = $3 AND a.status = 'attending' AND a.id <> $1
                    )`,
            [oldest.id, branchId, person.id]);
        if (!updated.rowCount) continue;
        oldest.status = 'attending';
        oldest.assignedId = person.id;
        person.blocked = true;
        if (!person.openSince) person.openSince = oldest.openedAt;
        state.handedOff = true;
    }
};

/* The walking order is recalculated from current names. While the person
   who last received a walking is still at this showroom, keep the stored
   name and employee code current, so a later departure does not put the
   pointer back where their old name used to sit. */
const savePointerName = async (client, branchId, state) => {
    if (!state.last?.id) return;
    const person = state.people.find((item) => item.id === state.last.id);
    if (!person) return;
    const name = person.name || '';
    const empCode = person.empCode || '';
    if ((state.last.name || '') === name && (state.last.empCode || '') === empCode) return;
    state.last.name = name;
    state.last.empCode = empCode;
    await client.query(
        `UPDATE crm.floor_rotation
            SET last_full_name = $2, last_emp_code = $3, updated_at = NOW()
          WHERE branch_id = $1
            AND last_employee_id = $4
            AND (last_full_name IS DISTINCT FROM $2 OR last_emp_code IS DISTINCT FROM $3)`,
        [branchId, name, empCode, state.last.id]);
};

const visitChanged = (before, after) => (
    before.status !== after.status
    || before.kind !== after.kind
    || before.assignedId !== after.assignedId
    || before.counts !== after.counts
    || before.empty !== after.empty
    || before.consent !== after.consent
    || before.closeReason !== after.closeReason
    || before.closedBy !== after.closedBy
    || (before.customerName || null) !== (after.customerName || null)
    || (before.customerMobile || null) !== (after.customerMobile || null)
    || before.purchased !== after.purchased
    || before.kittyEnrolled !== after.kittyEnrolled
    || (before.source || null) !== (after.source || null)
    || (before.sourceOther || null) !== (after.sourceOther || null)
    || (before.notPurchasedReason || null) !== (after.notPurchasedReason || null)
    || (before.notPurchasedNote || null) !== (after.notPurchasedNote || null)
);

const persist = async (client, branchId, day, before, after, actor) => {
    const prior = new Map(before.visits.map((visit) => [visit.id, visit]));
    const idMap = new Map();
    let nextToken = null;
    const tokenFor = async () => {
        if (nextToken == null) {
            const { rows } = await client.query(
                `SELECT COALESCE(MAX(token_no), 0) + 1 AS token
                   FROM crm.floor_visits WHERE branch_id = $1`,
                [branchId]);
            nextToken = Number(rows[0].token);
        }
        const token = nextToken;
        nextToken += 1;
        return token;
    };
    /* A waiting row can have a lower id than the visit being closed.
       Write the close first, or the one-customer index refuses the handoff. */
    const writeOrder = [...after.visits].sort((left, right) => {
        const rank = (visit) => {
            const previous = prior.get(visit.id)?.status;
            if (previous === 'attending' && visit.status !== 'attending') return 0;
            if (visit.status === 'attending' && previous !== 'attending') return 2;
            return 1;
        };
        return rank(left) - rank(right) || left.id - right.id;
    });
    for (const visit of writeOrder) {
        const old = prior.get(visit.id);
        if (!old) {
            const keepToken = visit.sendBackFromId != null && visit.token != null && Number(visit.token) !== Number(visit.id);
            const token = keepToken ? Number(visit.token) : await tokenFor();
            const { rows } = await client.query(
                `INSERT INTO crm.floor_visits (
                    branch_id, visit_date, token_no, status, visit_kind,
                    requested_employee_id, assigned_employee_id, consent_to_switch,
                    counts_as_walking, customer_name, customer_mobile, purchased,
                    kitty_enrolled, source, source_detail, close_reason, closed_by,
                    closed_by_name, opened_at, created_by, send_back_from_id,
                    skipped_employee_id, empty_form, not_purchased_reason, not_purchased_note
                 ) VALUES (
                    $1, $2::date, $3, $4, $5,
                    $6, $7, $8,
                    $9, $10, $11, $12,
                    $13, $14, $15, $16, $17,
                    $18, COALESCE($19::timestamptz, NOW()), $20, $21,
                    $22, $23, $24, $25
                 ) RETURNING id, token_no`,
                [
                    branchId, day, token, visit.status, visit.kind,
                    visit.requestedId, visit.assignedId, visit.consent === true,
                    visit.counts === true, visit.customerName || null, visit.customerMobile || null, visit.purchased ?? null,
                    visit.kittyEnrolled ?? null, visit.source || null, visit.sourceOther || null, visit.closeReason || null, visit.closedBy ?? null,
                    visit.closedByName || null, visit.openedAt || null, actorId(actor), visit.sendBackFromId ?? null,
                    visit.skippedId ?? null, visit.empty !== false,
                    visit.notPurchasedReason || null, visit.notPurchasedNote || null,
                ]);
            idMap.set(visit.id, Number(rows[0].id));
            visit.id = Number(rows[0].id);
            visit.token = Number(rows[0].token_no);
            visit.today = true;
        } else if (visitChanged(old, visit)) {
            await client.query(
                `UPDATE crm.floor_visits
                    SET status = $2, visit_kind = $3, requested_employee_id = $4,
                        assigned_employee_id = $5, consent_to_switch = $6,
                        counts_as_walking = $7, customer_name = $8, customer_mobile = $9,
                        purchased = $10, kitty_enrolled = $11, source = $12,
                        source_detail = $13, close_reason = $14, closed_by = $15,
                        closed_by_name = $16,
                        closed_at = CASE WHEN $2 IN ('closed', 'void') THEN COALESCE($17::timestamptz, NOW()) ELSE closed_at END,
                        send_back_from_id = $18, skipped_employee_id = $19, empty_form = $20,
                        visit_date = $22::date,
                        not_purchased_reason = $23, not_purchased_note = $24
                  WHERE id = $1 AND branch_id = $21`,
                [
                    visit.id, visit.status, visit.kind, visit.requestedId,
                    visit.assignedId, visit.consent === true,
                    visit.counts === true, visit.customerName || null, visit.customerMobile || null,
                    visit.purchased ?? null, visit.kittyEnrolled ?? null, visit.source || null,
                    visit.sourceOther || null, visit.closeReason || null, visit.closedBy ?? null,
                    visit.status === 'closed' ? (visit.closedByName || actorName(actor)) : (old.closedByName || null),
                    (visit.status === 'closed' || visit.status === 'void') ? (visit.closedAt || null) : null,
                    visit.sendBackFromId ?? null, visit.skippedId ?? null, visit.empty !== false,
                    branchId, visit.visitDate || day,
                    visit.notPurchasedReason || null, visit.notPurchasedNote || null,
                ]);
        }
    }
    /* A new gate row takes its id from the insert. The turn notice looks
       that customer up by the queue id, so the queue has to follow. */
    for (const item of after.queue || []) {
        const mapped = idMap.get(item.id);
        if (mapped != null) item.id = mapped;
    }
    const last = after.last;
    const lastVisitId = last?.visitId == null ? null : (idMap.get(last.visitId) ?? last.visitId);
    if (last) last.visitId = lastVisitId;
    const same = (before.last?.id ?? null) === (last?.id ?? null)
        && (before.last?.visitId ?? null) === (lastVisitId ?? null);
    if (!same) {
        await client.query(
            `UPDATE crm.floor_rotation
                SET last_employee_id = $2, last_full_name = $3, last_emp_code = $4,
                    last_visit_id = $5, updated_at = NOW()
              WHERE branch_id = $1`,
            [branchId, last?.id ?? null, last?.name ?? null, last?.empCode ?? null, lastVisitId]);
    }
};

/* The form that made this RSO free may have been at another showroom.
   The oldest personal customer already waiting there is handed over once
   this RSO is not attending anyone. The walking order at that showroom
   stays where it is. */
/* The oldest personal customer waiting at another showroom, even when this
   RSO is not marked in there yet. A later customer here must not jump ahead.
   Handing that customer over still requires them to be in at that showroom. */
const oldestWaitingElsewhere = async (client, employeeId, homeBranchId) => {
    const { rows } = await client.query(
        `SELECT v.id, v.branch_id, v.token_no, v.opened_at
           FROM crm.floor_visits v
          WHERE v.requested_employee_id = $1
            AND v.status = 'waiting_personal'
            AND v.branch_id <> $2
          ORDER BY v.opened_at, v.id
          LIMIT 1`,
        [employeeId, homeBranchId]);
    return rows[0] || null;
};

const preferOlderRemoteWaiter = async (client, state, employeeId, homeBranchId) => {
    if (!Number.isSafeInteger(employeeId) || employeeId <= 0) return;
    const local = state.visits
        .filter((visit) => visit.status === 'waiting_personal' && visit.requestedId === employeeId)
        .sort((left, right) => queueArrival(left) - queueArrival(right) || left.id - right.id)[0];
    if (!local) return;
    const remote = await oldestWaitingElsewhere(client, employeeId, homeBranchId);
    if (!remote) return;
    const remoteVisit = { openedAt: remote.opened_at, id: Number(remote.id) };
    if (arrivedBefore(remoteVisit, local)) {
        state.deferLocalPromote = employeeId;
        state.deferLocalPromoteIds = [...new Set([...(state.deferLocalPromoteIds || []), employeeId])];
    }
};

const oldestPersonalElsewhere = async (client, employeeId, homeBranchId) => {
    const { rows } = await client.query(
        `SELECT v.id, v.branch_id, v.token_no, v.opened_at
           FROM crm.floor_visits v
          WHERE v.requested_employee_id = $1
            AND v.status = 'waiting_personal'
            AND v.branch_id <> $2
            AND EXISTS (
                  SELECT 1 FROM crm.floor_roster r
                   WHERE r.branch_id = v.branch_id AND r.employee_id = $1
                     AND r.roster_date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                     AND r.present = TRUE
                )
            AND NOT EXISTS (
                  SELECT 1 FROM crm.floor_visits a
                   WHERE a.assigned_employee_id = $1 AND a.status = 'attending'
                )
          ORDER BY v.opened_at, v.id
          LIMIT 1`,
        [employeeId, homeBranchId]);
    return rows[0] || null;
};

const handoffOtherShowroom = async (client, employeeId, homeBranchId) => {
    if (!employeeId) return [];
    const peek = await oldestPersonalElsewhere(client, employeeId, homeBranchId);
    if (!peek) return [];
    await lockRotation(client, Number(peek.branch_id));
    const row = await oldestPersonalElsewhere(client, employeeId, homeBranchId);
    if (!row || Number(row.branch_id) !== Number(peek.branch_id)) return [];
    const updated = await client.query(
        `UPDATE crm.floor_visits
            SET status = 'attending', assigned_employee_id = $3
          WHERE id = $1 AND branch_id = $2 AND status = 'waiting_personal'
            AND NOT EXISTS (
                  SELECT 1 FROM crm.floor_visits a
                   WHERE a.assigned_employee_id = $3 AND a.status = 'attending' AND a.id <> $1
                )`,
        [row.id, row.branch_id, employeeId]);
    if (!updated.rowCount) return [];
    return [{
        branchId: Number(row.branch_id),
        employeeId,
        token: Number(row.token_no),
        visitId: Number(row.id),
        openedAt: row.opened_at,
    }];
};

const freeEmployee = (state, employeeId) => {
    if (!employeeId) return null;
    const busy = state.visits.some((visit) => visit.status === 'attending' && visit.assignedId === employeeId);
    return busy ? null : employeeId;
};

/* The other showroom's row is already attending. The board built from this
   snapshot must not offer the same RSO a walking here. */
const markHandedAway = (state, handed) => {
    for (const item of handed || []) {
        const person = state.people.find((row) => row.id === item.employeeId);
        if (!person) continue;
        person.blocked = true;
        person.away = true;
        person.awayToken = item.token;
        person.awaySince = item.openedAt;
        if (!person.openSince) person.openSince = item.openedAt;
        person.remoteWaiters = (person.remoteWaiters || []).filter((visit) => visit.id !== item.visitId);
    }
};

const publishElsewhere = (handed) => {
    for (const item of handed || []) {
        emit('staff:floor', 'floor.board', { branch_id: item.branchId }, { branchId: item.branchId });
        emit('staff:floor', 'floor.turn', {
            branch_id: item.branchId,
            employee_id: item.employeeId,
            turn: 'yours',
            token: item.token,
            visit_id: item.visitId,
            opened_at: item.openedAt,
        }, { branchId: item.branchId });
    }
};

const publish = (branchId, state) => {
    emit('staff:floor', 'floor.board', { branch_id: branchId }, { branchId });
    for (const person of state.people) {
        const view = mineView(state, person.id);
        if (view.yours) {
            emit('staff:floor', 'floor.turn', {
                branch_id: branchId, employee_id: person.id, turn: 'yours',
                token: view.yours.token, visit_id: view.yours.id, opened_at: view.yours.openedAt,
            }, { branchId });
        }
        if (view.nextTurn) {
            emit('staff:floor', 'floor.turn', {
                branch_id: branchId, employee_id: person.id, turn: 'next',
                token: view.nextTurn.token, visit_id: view.nextTurn.id, opened_at: view.nextTurn.openedAt,
            }, { branchId });
        }
        if (view.gateNext) {
            emit('staff:floor', 'floor.turn', {
                branch_id: branchId, employee_id: person.id, turn: 'gate',
                token: view.gateNext.token, visit_id: view.gateNext.id, opened_at: view.gateNext.openedAt,
            }, { branchId });
        }
        for (const line of view.missed) {
            emit('staff:floor', 'floor.turn', {
                branch_id: branchId, employee_id: person.id, turn: 'missed',
                token: line.token, visit_id: line.id,
            }, { branchId });
        }
    }
};

const nameOf = (state, id) => state.people.find((person) => person.id === id)?.name || null;

/* Names on today's tokens stay readable after that RSO leaves the showroom.
   The walking order itself still uses only the people assigned here now. */
const employeeNames = async (client, ids) => {
    const wanted = [...new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0))];
    if (!wanted.length) return new Map();
    const { rows } = await client.query(
        `SELECT id, full_name FROM hr.employees WHERE id = ANY($1::int[])`,
        [wanted]);
    return new Map(rows.map((row) => [Number(row.id), row.full_name]));
};

const named = (state, names, id) => nameOf(state, id) || names.get(id) || null;

const boardFrom = async (client, branchId, state) => {
    const notes = await client.query(
        `SELECT n.id, n.customer_name, n.customer_mobile, n.requested_employee_id,
                n.recorded_by_name, n.recorded_at, e.full_name AS requested_name
           FROM crm.floor_gate_notes n
           JOIN hr.employees e ON e.id = n.requested_employee_id
          WHERE n.branch_id = $1 AND n.note_date = $2::date
          ORDER BY n.id`,
        [branchId, state.day]);
    const plan = planGive(state);
    const ordered = plan.ordered || orderPeople(state.people);
    const names = await employeeNames(client, state.visits.flatMap((visit) => (
        [visit.assignedId, visit.requestedId, visit.sendBackFromId, visit.skippedId]
    )));
    return {
        branchId,
        date: state.day,
        rosterMarked: state.rosterMarked === true,
        lastVisitId: state.last?.visitId ?? null,
        giveEnabled: state.rosterMarked === true && plan.giveEnabled === true,
        due: plan.due ? { id: plan.due.id, name: plan.due.name, empCode: plan.due.empCode } : null,
        receiver: plan.receiver ? { id: plan.receiver.id, name: plan.receiver.name, empCode: plan.receiver.empCode } : null,
        skipped: plan.skipped === true,
        waiting: plan.ok === true && !plan.receiver,
        noTaker: plan.noTaker === true,
        message: plan.message || null,
        people: ordered.map((person) => {
            const attending = state.visits.find((visit) => visit.status === 'attending' && visit.assignedId === person.id) || null;
            const remoteWait = [...(person.remoteWaiters || [])]
                .sort((left, right) => queueArrival(left) - queueArrival(right) || left.id - right.id)[0] || null;
            const localWait = state.visits
                .filter((visit) => visit.status === 'waiting_personal' && visit.requestedId === person.id)
                .sort((left, right) => queueArrival(left) - queueArrival(right) || left.id - right.id)[0] || null;
            const remoteFirst = remoteWait && (!localWait || arrivedBefore(remoteWait, localWait));
            const waitingElsewhere = remoteFirst ? remoteWait : null;
            const waitingHere = !attending && !remoteFirst ? localWait : null;
            return {
                id: person.id,
                name: person.name,
                empCode: person.empCode,
                present: person.present === true,
                noWalking: person.noWalking === true,
                walkingBand: person.band ? { setByName: person.band.setByName, setAt: person.band.setAt } : null,
                blocked: person.blocked === true,
                held: person.held === true,
                away: person.away === true,
                awayToken: person.awayToken ?? null,
                awaySince: person.awaySince || null,
                waitingElsewhere: Boolean(waitingElsewhere),
                waitingElsewhereToken: waitingElsewhere?.token ?? null,
                waitingElsewhereSince: waitingElsewhere?.openedAt || null,
                waitingToken: waitingHere?.token ?? null,
                waitingSince: waitingHere?.openedAt || null,
                openSince: person.openSince,
                walkingCount: walkingCount(state, person.id),
                attending: attending ? {
                    id: attending.id, token: attending.token, kind: attending.kind, openedAt: attending.openedAt,
                } : null,
            };
        }),
        queue: state.visits
            .filter((visit) => visit.status === 'waiting_gate')
            .slice()
            .sort((left, right) => queueArrival(left) - queueArrival(right) || left.id - right.id)
            .map((visit) => ({ id: visit.id, token: visit.token, openedAt: visit.openedAt })),
        visits: [...state.visits]
            .sort((left, right) => queueArrival(left) - queueArrival(right) || left.id - right.id)
            .map((visit) => ({
                id: visit.id,
                token: visit.token,
                status: visit.status,
                kind: visit.kind,
                assignedName: named(state, names, visit.assignedId),
                assignedId: visit.assignedId,
                requestedId: visit.requestedId,
                requestedName: named(state, names, visit.requestedId),
                counts: visit.counts === true,
                empty: visit.empty !== false,
                consent: visit.consent === true,
                requestedPresent: state.people.some((person) => (
                    person.id === visit.requestedId && (
                        person.present === true
                        || state.visits.some((item) => item.status === 'attending' && item.assignedId === person.id)
                    )
                )),
                openedAt: visit.openedAt,
                closeReason: visit.closeReason || null,
                closedAt: visit.closedAt || null,
                closedByName: visit.closedByName || null,
                sendBackFromName: named(state, names, visit.sendBackFromId),
                skippedName: named(state, names, visit.skippedId),
            })),
        notes: notes.rows.map((row) => ({
            id: Number(row.id),
            customerName: row.customer_name,
            customerMobile: row.customer_mobile,
            requestedName: row.requested_name,
            recordedByName: row.recorded_by_name,
            recordedAt: row.recorded_at,
        })),
    };
};

/* Names Give will pass before the RSO who actually receives this walking.
   A personal customer waiting for one of those names is handed over first. */
/* Names the pointer moves past when a walking is sent back, not including
   the RSO it was taken from or the RSO who receives it. */
const passedBetween = (state, fromId, toId) => {
    if (!toId) return [];
    const ordered = orderPeople(state.people);
    const start = ordered.findIndex((person) => person.id === fromId);
    if (start < 0) return [];
    const ids = [];
    for (let step = 1; step < ordered.length; step += 1) {
        const person = ordered[(start + step) % ordered.length];
        if (person.id === toId) break;
        ids.push(person.id);
    }
    return ids;
};

const skippedBeforeReceiver = (state) => {
    const plan = planGive(state);
    if (!plan.receiver || !plan.ordered?.length) return [];
    const start = plan.start ?? 0;
    const ids = [];
    for (let step = 0; step < plan.ordered.length; step += 1) {
        const person = plan.ordered[(start + step) % plan.ordered.length];
        if (person.id === plan.receiver.id) break;
        ids.push(person.id);
    }
    return ids;
};

const lockShowrooms = async (client, branchIds) => {
    const ids = [...new Set(branchIds.map(Number))]
        .filter((id) => Number.isSafeInteger(id) && id > 0)
        .sort((left, right) => left - right);
    for (const id of ids) {
        await client.query(
            `INSERT INTO crm.floor_rotation (branch_id) VALUES ($1) ON CONFLICT (branch_id) DO NOTHING`,
            [id]);
    }
    if (!ids.length) return;
    await client.query(
        `SELECT branch_id FROM crm.floor_rotation WHERE branch_id = ANY($1::int[]) ORDER BY branch_id FOR UPDATE`,
        [ids]);
};

/* Branches where a personal customer is already waiting for one of these RSOs.
   Locked with this showroom, lowest id first, before anyone is handed over. */
const remoteWaiterBranches = async (client, branchId, employeeIds) => {
    const ids = (employeeIds || []).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);
    const { rows } = ids.length
        ? await client.query(
            `SELECT DISTINCT branch_id
               FROM crm.floor_visits
              WHERE status = 'waiting_personal'
                AND branch_id <> $2
                AND requested_employee_id = ANY($1::int[])`,
            [ids, branchId])
        : await client.query(
            `SELECT DISTINCT v.branch_id
               FROM crm.floor_visits v
               JOIN hr.employees e ON e.id = v.requested_employee_id
              WHERE v.status = 'waiting_personal'
                AND v.branch_id <> $1
                AND e.role = 'user'
                AND e.is_active = TRUE
                AND $1 = ANY(e.branch_ids)`,
            [branchId]);
    return rows.map((row) => Number(row.branch_id)).filter((id) => Number.isSafeInteger(id) && id > 0);
};

const handRemoteWaiters = async (client, branchId, state, employeeIds) => {
    const handed = [];
    for (const employeeId of employeeIds) {
        const person = state.people.find((item) => item.id === employeeId);
        if (!person || person.present !== true || person.away === true) continue;
        if (state.visits.some((visit) => visit.status === 'attending' && visit.assignedId === employeeId)) continue;
        const rows = await handoffOtherShowroom(client, employeeId, branchId);
        if (!rows.length) continue;
        markHandedAway(state, rows);
        handed.push(...rows);
    }
    return handed;
};

const runWheel = async (user, branchId, apply, { handoff = false, beforeLock, beforeApply, afterApply } = {}) => withTx(async (client) => {
    await assertShowroom(user, branchId, client);
    const day = await businessDay(client);
    if (beforeLock) await beforeLock(client, branchId);
    const rotation = await lockRotation(client, branchId);
    const before = await loadSnapshot(client, branchId, day, rotation);
    if (beforeApply) await beforeApply(client, before);
    let handedElsewhere = [];
    if (handoff) {
        const skipped = skippedBeforeReceiver(before);
        for (const employeeId of skipped) await preferOlderRemoteWaiter(client, before, employeeId, branchId);
        await handoffReadyWaiters(client, branchId, before, skipped);
        handedElsewhere = await handRemoteWaiters(client, branchId, before, skipped);
    }
    const result = apply(before);
    if (!result.ok) throw fail(409, result.message, result.code);
    if (result.visit && result.visit.closedBy && !result.visit.closedByName) result.visit.closedByName = actorName(user);
    if (afterApply) handedElsewhere = handedElsewhere.concat(await afterApply(client, result.state) || []);
    await persist(client, branchId, day, before, result.state, user);
    const board = await boardFrom(client, branchId, result.state);
    return { board, state: result.state, handedElsewhere };
});

const afterWheel = (branchId, outcome) => {
    publish(branchId, outcome.state);
    return outcome.board;
};

export const listShowrooms = async (user) => {
    if (!GATE_ROLES.includes(user?.role) && user?.role !== 'user') throw fail(403, 'You do not have permission to do that.', 'role');
    return { showrooms: await showroomsFor(user) };
};

export const getBoard = async (user, branchId) => {
    const showroom = await assertShowroom(user, branchId);
    const client = await pool.connect();
    try {
        const day = await businessDay(client);
        const rotation = await client.query(
            `SELECT last_employee_id, last_full_name, last_emp_code, last_visit_id, walking_band
               FROM crm.floor_rotation WHERE branch_id = $1`, [showroom.id]);
        const state = await loadSnapshot(client, showroom.id, day, rotation.rows[0] || null);
        return boardFrom(client, showroom.id, state);
    } finally {
        client.release();
    }
};

/* "In · no walking" is today's choice and is saved with who is in. A save
   that does not send the list keeps today's marks for whoever stays in. */
export const saveRoster = async (user, branchId, presentIds, noWalkingIds) => {
    const ids = [...new Set((Array.isArray(presentIds) ? presentIds : []).map(Number))];
    if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw fail(422, 'Choose the people who are in.', 'roster');
    const sentOff = noWalkingIds !== undefined && noWalkingIds !== null;
    if (sentOff && !Array.isArray(noWalkingIds)) throw fail(422, 'Choose who is in but not taking walkings.', 'no_walking');
    const offIds = sentOff ? [...new Set(noWalkingIds.map(Number))] : [];
    if (offIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw fail(422, 'Choose who is in but not taking walkings.', 'no_walking');
    if (offIds.some((id) => !ids.includes(id))) throw fail(422, 'Only someone who is in can be marked no walking.', 'no_walking');
    const outcome = await withTx(async (client) => {
        await assertShowroom(user, branchId, client);
        const day = await businessDay(client);
        const waiterBranches = await remoteWaiterBranches(client, branchId, ids);
        await lockShowrooms(client, [branchId, ...waiterBranches]);
        const rotation = await lockRotation(client, branchId);
        const state = await loadSnapshot(client, branchId, day, rotation);
        const known = new Set(state.people.map((person) => person.id));
        if (ids.some((id) => !known.has(id))) throw fail(422, 'Only an active RSO of this showroom can be marked in.', 'roster');
        const openHere = new Set(state.visits
            .filter((visit) => visit.status === 'attending' && visit.assignedId)
            .map((visit) => visit.assignedId));
        const leaving = state.people.filter((person) => {
            const keep = openHere.has(person.id) || (person.present && (person.blocked || person.away));
            return keep && !ids.includes(person.id);
        });
        if (leaving.length) {
            throw fail(409, `${leaving[0].name} still has an open visit and stays on the floor.`, 'open_visit');
        }
        const arrived = [];
        for (const person of state.people) {
            const present = ids.includes(person.id);
            const noWalking = present && (sentOff ? offIds.includes(person.id) : person.noWalking === true);
            if (present && person.present !== true) arrived.push(person.id);
            await client.query(
                `INSERT INTO crm.floor_roster (branch_id, roster_date, employee_id, present, no_walking, marked_by)
                 VALUES ($1, $2::date, $3, $4, $5, $6)
                 ON CONFLICT (branch_id, roster_date, employee_id)
                 DO UPDATE SET present = EXCLUDED.present, no_walking = EXCLUDED.no_walking,
                               marked_by = EXCLUDED.marked_by, marked_at = NOW()`,
                [branchId, day, person.id, present, noWalking, actorId(user)]);
            person.present = present;
            person.noWalking = noWalking;
        }
        state.rosterMarked = true;
        for (const employeeId of arrived) await preferOlderRemoteWaiter(client, state, employeeId, branchId);
        await handoffReadyWaiters(client, branchId, state, arrived);
        const handedElsewhere = await handRemoteWaiters(client, branchId, state, arrived);
        const board = await boardFrom(client, branchId, state);
        return { board, state, handedElsewhere };
    });
    publishElsewhere(outcome.handedElsewhere);
    return afterWheel(Number(branchId), outcome);
};

/* Walking band: this RSO is skipped by the walking order at this showroom
   until it is removed. Written under the showroom's rotation lock, so it
   cannot land between a Give reading the floor and writing it. Each change
   is kept on the row with who made it and when. */
export const setWalkingBand = async (user, branchId, employeeId, band) => {
    if (!WALKING_BAND_ROLES.includes(user?.role)) {
        throw fail(403, 'A manager sets or removes a walking band.', 'role');
    }
    if (band !== true && band !== false) throw fail(422, 'Say whether the walking band is on or off.', 'band');
    const id = Number(employeeId);
    if (!Number.isSafeInteger(id) || id <= 0) throw fail(422, 'Choose an RSO.', 'unknown_rso');
    const outcome = await withTx(async (client) => {
        await assertShowroom(user, branchId, client);
        const day = await businessDay(client);
        const rotation = await lockRotation(client, branchId);
        const before = await loadSnapshot(client, branchId, day, rotation);
        const person = before.people.find((item) => item.id === id);
        if (band && !person) throw fail(422, 'Only an active RSO of this showroom can be given a walking band.', 'unknown_rso');
        const active = activeBands(rotation).has(id);
        let saved = rotation;
        if (band && !active) {
            const { rows } = await client.query(
                `UPDATE crm.floor_rotation
                    SET walking_band = walking_band || jsonb_build_array(jsonb_build_object(
                            'employee_id', $2::int, 'set_by', $3::int, 'set_by_name', $4::text,
                            'set_by_role', $5::text, 'set_at', NOW(),
                            'removed_by', NULL, 'removed_by_name', NULL, 'removed_at', NULL))
                  WHERE branch_id = $1
              RETURNING last_employee_id, last_full_name, last_emp_code, last_visit_id, walking_band`,
                [branchId, id, actorId(user), actorName(user), user.role]);
            saved = rows[0];
        } else if (!band && active) {
            const { rows } = await client.query(
                `UPDATE crm.floor_rotation r
                    SET walking_band = (
                        SELECT COALESCE(jsonb_agg(
                                   CASE WHEN (t.e->>'employee_id')::int = $2 AND t.e->>'removed_at' IS NULL
                                        THEN t.e || jsonb_build_object('removed_by', $3::int, 'removed_by_name', $4::text,
                                                                       'removed_by_role', $5::text, 'removed_at', NOW())
                                        ELSE t.e END
                                   ORDER BY t.n), '[]'::jsonb)
                          FROM jsonb_array_elements(r.walking_band) WITH ORDINALITY AS t(e, n))
                  WHERE branch_id = $1
              RETURNING last_employee_id, last_full_name, last_emp_code, last_visit_id, walking_band`,
                [branchId, id, actorId(user), actorName(user), user.role]);
            saved = rows[0];
        }
        const state = await loadSnapshot(client, branchId, day, saved);
        return { state, board: await boardFrom(client, branchId, state) };
    });
    return afterWheel(Number(branchId), outcome);
};

export const giveWalking = async (user, branchId) => {
    const outcome = await runWheel(user, branchId, (state) => {
        if (!state.rosterMarked) return { ok: false, code: 'roster_empty', message: 'Mark who is in before giving a walking.' };
        return applyGive(state);
    }, {
        handoff: true,
        beforeLock: async (client, id) => {
            const waiterBranches = await remoteWaiterBranches(client, id);
            await lockShowrooms(client, [id, ...waiterBranches]);
        },
    });
    publishElsewhere(outcome.handedElsewhere);
    return afterWheel(Number(branchId), outcome);
};

export const queueWalking = async (user, branchId) => {
    const outcome = await runWheel(user, branchId, (state) => {
        if (!state.rosterMarked) return { ok: false, code: 'roster_empty', message: 'Mark who is in before a customer can wait.' };
        return applyQueue(state);
    });
    return afterWheel(Number(branchId), outcome);
};

export const handPersonal = async (user, branchId, requestedId, choice) => {
    const employeeId = Number(requestedId);
    const outcome = await runWheel(user, branchId, (state) => {
        if (!state.rosterMarked) return { ok: false, code: 'roster_empty', message: 'Mark who is in before handing over a customer.' };
        return applyPersonal(state, { requestedId: employeeId, choice });
    }, choice === 'wait' ? {
        beforeLock: async (client, id) => {
            const extra = await remoteWaiterBranches(client, id, [employeeId]);
            await lockShowrooms(client, [id, ...extra]);
        },
        beforeApply: async (client, state) => {
            await preferOlderRemoteWaiter(client, state, employeeId, branchId);
        },
        afterApply: (client, state) => handRemoteWaiters(client, branchId, state, [employeeId]),
    } : {});
    publishElsewhere(outcome.handedElsewhere);
    return afterWheel(Number(branchId), outcome);
};

export const saveGateNote = async (user, branchId, body) => {
    const mobile = linkableMobile(body?.customer_mobile);
    const message = gateNoteError({ name: body?.customer_name, mobile });
    if (message) throw fail(422, message, 'note');
    const requestedId = Number(body?.requested_employee_id);
    const outcome = await withTx(async (client) => {
        await assertShowroom(user, branchId, client);
        const day = await businessDay(client);
        const rotation = await lockRotation(client, branchId);
        const state = await loadSnapshot(client, branchId, day, rotation);
        if (!state.rosterMarked) throw fail(409, 'Mark who is in before handing over a customer.', 'roster_empty');
        const requested = state.people.find((person) => person.id === requestedId);
        if (!requested) throw fail(422, 'That RSO is not on this showroom.', 'unknown_rso');
        if (state.visits.some((visit) => visit.status === 'attending' && visit.assignedId === requestedId)) {
            throw fail(409, 'That RSO is still with a customer.', 'busy');
        }
        if (requested.present) throw fail(409, 'That RSO is in. Hand the customer over instead of writing a left note.', 'present');
        await client.query(
            `INSERT INTO crm.floor_gate_notes (
                branch_id, note_date, customer_name, customer_mobile,
                requested_employee_id, recorded_by, recorded_by_name
             ) VALUES ($1, $2::date, $3, $4, $5, $6, $7)`,
            [branchId, day, String(body.customer_name).trim(), mobile, requestedId, actorId(user), actorName(user)]);
        return { state, board: await boardFrom(client, branchId, state) };
    });
    publish(Number(branchId), outcome.state);
    return outcome.board;
};

export const sendBack = async (user, visitId) => {
    const id = Number(visitId);
    if (!Number.isSafeInteger(id) || id <= 0) throw fail(422, 'That walking could not be found.', 'visit');
    const outcome = await withTx(async (client) => {
        const found = await client.query(`SELECT branch_id, assigned_employee_id FROM crm.floor_visits WHERE id = $1`, [id]);
        if (!found.rows.length) throw fail(404, 'That walking could not be found.', 'visit');
        const branchId = Number(found.rows[0].branch_id);
        await assertShowroom(user, branchId, client);
        const day = await businessDay(client);
        const assignee = Number(found.rows[0].assigned_employee_id);
        const waiterBranches = await remoteWaiterBranches(client, branchId);
        await lockShowrooms(client, [branchId, ...waiterBranches]);
        const rotation = await lockHomeAndWaiters(client, branchId, assignee);
        const before = await loadSnapshot(client, branchId, day, rotation);
        await preferOlderRemoteWaiter(client, before, assignee, branchId);
        const result = applySendBack(before, { visitId: id });
        if (!result.ok) throw fail(409, result.message, result.code);
        const passed = passedBetween(result.state, result.skippedId, result.receiver?.id);
        for (const employeeId of passed) await preferOlderRemoteWaiter(client, result.state, employeeId, branchId);
        await handoffReadyWaiters(client, branchId, result.state, passed);
        const passedHanded = await handRemoteWaiters(client, branchId, result.state, passed);
        await persist(client, branchId, day, before, result.state, user);
        const freed = freeEmployee(result.state, result.skippedId);
        const handedElsewhere = passedHanded.concat(freed ? await handoffOtherShowroom(client, freed, branchId) : []);
        markHandedAway(result.state, handedElsewhere);
        return { branchId, board: await boardFrom(client, branchId, result.state), state: result.state, handedElsewhere };
    });
    publish(outcome.branchId, outcome.state);
    publishElsewhere(outcome.handedElsewhere);
    return outcome.board;
};

export const saveRsoDraft = async (user, visitId, fields) => {
    if (user?.role !== 'user') throw fail(403, 'An RSO updates their own form.', 'role');
    const id = Number(visitId);
    if (!Number.isSafeInteger(id) || id <= 0) throw fail(422, 'That visit could not be found.', 'visit');
    const yesNo = (value) => (value === true ? true : value === false ? false : null);
    const outcome = await withTx(async (client) => {
        const found = await client.query(`SELECT branch_id, assigned_employee_id FROM crm.floor_visits WHERE id = $1`, [id]);
        if (!found.rows.length) throw fail(404, 'That visit could not be found.', 'visit');
        const branchId = Number(found.rows[0].branch_id);
        const day = await businessDay(client);
        const rotation = await lockRotation(client, branchId);
        const before = await loadSnapshot(client, branchId, day, rotation);
        const result = applyRsoDraft(before, {
            visitId: id,
            employeeId: actorId(user),
            fields: {
                customerName: fields?.customer_name,
                customerMobile: fields?.customer_mobile,
                purchased: yesNo(fields?.purchased),
                kittyEnrolled: yesNo(fields?.kitty_enrolled),
                source: fields?.source,
                sourceOther: fields?.source_detail,
                notPurchasedReason: fields?.not_purchased_reason,
                notPurchasedNote: fields?.not_purchased_note,
            },
        });
        if (!result.ok) throw fail(409, result.message, result.code);
        await persist(client, branchId, day, before, result.state, user);
        return { branchId, state: result.state };
    });
    publish(outcome.branchId, outcome.state);
    return { ok: true };
};

/* The RSO a customer did not wait for becomes free when that form closes.
   Their oldest personal customer here is handed over then, unless an older
   customer is already waiting at another showroom. */
const closeLockIds = (row) => {
    const assignee = Number(row?.assigned_employee_id);
    const asked = row?.consent_to_switch === true ? Number(row.requested_employee_id) : null;
    const ids = [];
    if (Number.isSafeInteger(assignee) && assignee > 0) ids.push(assignee);
    if (Number.isSafeInteger(asked) && asked > 0 && asked !== assignee) ids.push(asked);
    return ids;
};

const handFreedAsker = async (client, state, branchId, visit) => {
    const asked = Number(visit?.requestedId);
    if (visit?.consent !== true || !Number.isSafeInteger(asked) || asked <= 0 || asked === Number(visit.assignedId)) {
        return [];
    }
    await preferOlderRemoteWaiter(client, state, asked, branchId);
    await handoffReadyWaiters(client, branchId, state, [asked]);
    return handRemoteWaiters(client, branchId, state, [asked]);
};

/* What closing this consent form will hand the RSO they asked for.
   Only a customer already waiting here, and only when that RSO is free
   to take them. An older customer at another showroom stays ahead, and
   this preview does not claim that handoff. */
const consentAskerHand = (state, visit) => {
    const asked = Number(visit?.requestedId);
    if (!visit || visit.status !== 'attending' || visit.consent !== true) return null;
    if (!Number.isSafeInteger(asked) || asked <= 0 || asked === Number(visit.assignedId)) return null;
    const person = state.people.find((item) => item.id === asked);
    if (!person || person.present !== true || person.away === true) return null;
    if (state.visits.some((item) => item.status === 'attending' && item.assignedId === asked)) return null;
    const local = state.visits
        .filter((item) => item.status === 'waiting_personal' && item.requestedId === asked)
        .sort((left, right) => queueArrival(left) - queueArrival(right) || left.id - right.id)[0];
    if (!local) return null;
    const remote = [...(person.remoteWaiters || [])]
        .sort((left, right) => queueArrival(left) - queueArrival(right) || left.id - right.id)[0] || null;
    if (remote && arrivedBefore(remote, local)) return null;
    return { name: person.name, token: local.token };
};

export const closeAsRso = async (user, visitId, fields) => {
    if (user?.role !== 'user') throw fail(403, 'An RSO closes their own complete form.', 'role');
    const mobile = linkableMobile(fields?.customer_mobile);
    if (!mobile) throw fail(422, 'A valid mobile number is required.', 'mobile');
    const id = Number(visitId);
    const outcome = await withTx(async (client) => {
        const found = await client.query(
            `SELECT branch_id, assigned_employee_id, requested_employee_id, consent_to_switch
               FROM crm.floor_visits WHERE id = $1`,
            [id]);
        if (!found.rows.length) throw fail(404, 'That visit could not be found.', 'visit');
        const branchId = Number(found.rows[0].branch_id);
        const day = await businessDay(client);
        const assignee = Number(found.rows[0].assigned_employee_id);
        const rotation = await lockHomeAndWaiters(client, branchId, closeLockIds(found.rows[0]));
        const before = await loadSnapshot(client, branchId, day, rotation);
        await preferOlderRemoteWaiter(client, before, assignee, branchId);
        const result = applyRsoClose(before, {
            visitId: id,
            employeeId: actorId(user),
            fields: {
                customerName: fields?.customer_name,
                customerMobile: mobile,
                purchased: fields?.purchased,
                kittyEnrolled: fields?.kitty_enrolled,
                source: fields?.source,
                sourceOther: fields?.source_detail,
                notPurchasedReason: fields?.not_purchased_reason,
                notPurchasedNote: fields?.not_purchased_note,
            },
        });
        if (!result.ok) throw fail(result.code === 'not_purchased_reason' || result.code === 'not_purchased_note' ? 422 : 409, result.message, result.code);
        result.visit.closedByName = actorName(user);
        const askedElsewhere = await handFreedAsker(client, result.state, branchId, result.visit);
        await persist(client, branchId, day, before, result.state, user);
        if (result.visit.purchased === false) {
            await client.query(
                `INSERT INTO crm.floor_np_lead_outbox (visit_id)
                 VALUES ($1)
                 ON CONFLICT (visit_id) DO NOTHING`,
                [id],
            );
        }
        const freed = freeEmployee(result.state, result.visit.assignedId);
        const handedElsewhere = askedElsewhere.concat(freed ? await handoffOtherShowroom(client, freed, branchId) : []);
        markHandedAway(result.state, handedElsewhere);
        return { branchId, board: await boardFrom(client, branchId, result.state), state: result.state, handedElsewhere };
    });
    publish(outcome.branchId, outcome.state);
    publishElsewhere(outcome.handedElsewhere);
    return { ok: true };
};

export const closeAsException = async (user, visitId, reason) => {
    if (!EXCEPTION_CLOSE_ROLES.includes(user?.role)) {
        throw fail(403, 'A manager closes an incomplete form, and writes why.', 'role');
    }
    const id = Number(visitId);
    const outcome = await withTx(async (client) => {
        const found = await client.query(
            `SELECT branch_id, assigned_employee_id, requested_employee_id, consent_to_switch
               FROM crm.floor_visits WHERE id = $1`,
            [id]);
        if (!found.rows.length) throw fail(404, 'That visit could not be found.', 'visit');
        const branchId = Number(found.rows[0].branch_id);
        await assertShowroom(user, branchId, client);
        const day = await businessDay(client);
        const assignee = Number(found.rows[0].assigned_employee_id);
        const rotation = await lockHomeAndWaiters(client, branchId, closeLockIds(found.rows[0]));
        const before = await loadSnapshot(client, branchId, day, rotation);
        await preferOlderRemoteWaiter(client, before, assignee, branchId);
        const result = applyExceptionClose(before, { visitId: id, closedBy: actorId(user), reason });
        if (!result.ok) throw fail(409, result.message, result.code);
        result.visit.closedByName = actorName(user);
        const askedElsewhere = await handFreedAsker(client, result.state, branchId, result.visit);
        await persist(client, branchId, day, before, result.state, user);
        const freed = freeEmployee(result.state, result.visit.assignedId);
        const handedElsewhere = askedElsewhere.concat(freed ? await handoffOtherShowroom(client, freed, branchId) : []);
        markHandedAway(result.state, handedElsewhere);
        return { branchId, board: await boardFrom(client, branchId, result.state), state: result.state, handedElsewhere };
    });
    publish(outcome.branchId, outcome.state);
    publishElsewhere(outcome.handedElsewhere);
    return outcome.board;
};

const branchForEmployee = async (user, client, day) => {
    const employeeId = actorId(user);
    if (!Number.isSafeInteger(employeeId) || employeeId <= 0) return null;
    const open = await client.query(
        `SELECT branch_id FROM crm.floor_visits
          WHERE assigned_employee_id = $1 AND status = 'attending'
          ORDER BY opened_at, id
          LIMIT 1`,
        [employeeId]);
    if (open.rows[0]?.branch_id != null) return Number(open.rows[0].branch_id);
    const ids = Array.isArray(user?.branch_ids) ? user.branch_ids.map(Number).filter((id) => id > 0) : [];
    if (!ids.length) return null;
    const { rows } = await client.query(
        `SELECT b.id
           FROM core.v_active_branches b
           LEFT JOIN crm.floor_roster r
             ON r.branch_id = b.id AND r.employee_id = $2
            AND r.roster_date = $3::date AND r.present = TRUE
          WHERE b.id = ANY($1::int[])
            AND b.is_active = TRUE
            AND b.active_since IS NOT NULL
            AND b.active_since <= $3::date
            AND b.sells = TRUE
          ORDER BY (r.employee_id IS NOT NULL) DESC, b.code`,
        [ids, employeeId, day]);
    return rows[0] ? Number(rows[0].id) : null;
};

/* The RSO's own customers at this showroom today, oldest first: every
   token they were handed, including one sent back and one still open from
   an earlier day. A customer still waiting for them is a notice, not a row. */
const myVisitsToday = (state, employeeId) => state.visits
    .filter((visit) => visit.assignedId === employeeId
        && ['attending', 'closed', 'void'].includes(visit.status)
        && (visit.today || visit.status === 'attending'))
    .sort((left, right) => queueArrival(left) - queueArrival(right) || left.id - right.id);

export const myFloor = async (user) => {
    if (user?.role !== 'user') throw fail(403, 'You do not have permission to do that.', 'role');
    const client = await pool.connect();
    try {
        const day = await businessDay(client);
        const branchId = await branchForEmployee(user, client, day);
        if (!branchId) return { branchId: null, rosterMarked: false, nextName: null, ahead: null, walkingCount: 0, yours: null, nextTurn: null, gateNext: null, missed: [], openVisit: null, askedHand: null, today: [] };
        const rotation = await client.query(
            `SELECT last_employee_id, last_full_name, last_emp_code, last_visit_id, walking_band
               FROM crm.floor_rotation WHERE branch_id = $1`, [branchId]);
        const state = await loadSnapshot(client, branchId, day, rotation.rows[0] || null);
        const view = mineView(state, actorId(user));
        const open = state.visits.find((visit) => visit.status === 'attending' && visit.assignedId === actorId(user)) || null;
        const names = new Map(state.people.map((person) => [person.id, person.name]));
        const today = myVisitsToday(state, actorId(user));
        const extra = await employeeNames(client, [
            ...view.missed.map((line) => line.assignedId),
            ...today.map((visit) => visit.requestedId),
        ]);
        for (const [id, fullName] of extra) if (!names.has(id)) names.set(id, fullName);
        return {
            branchId,
            rosterMarked: state.rosterMarked === true,
            anyonePresent: view.anyonePresent === true,
            nextName: view.nextName,
            present: view.present,
            noWalking: view.noWalking,
            walkingBand: view.walkingBand,
            noTaker: view.noTaker,
            ahead: view.ahead,
            walkingCount: view.walkingCount,
            inVisit: view.inVisit,
            yours: view.yours,
            nextTurn: view.nextTurn,
            gateNext: view.gateNext,
            missed: view.missed.map((line) => ({
                token: line.token,
                assignedName: line.assignedName || names.get(line.assignedId) || 'another RSO',
            })),
            openVisit: open ? {
                id: open.id,
                token: open.token,
                kind: open.kind,
                openedAt: open.openedAt,
                customerName: open.customerName || '',
                customerMobile: open.customerMobile || '',
                purchased: open.purchased,
                kittyEnrolled: open.kittyEnrolled,
                source: open.source || '',
                sourceDetail: open.sourceOther || '',
                notPurchasedReason: open.notPurchasedReason || '',
                notPurchasedNote: open.notPurchasedNote || '',
            } : null,
            askedHand: consentAskerHand(state, open),
            today: today.map((visit) => ({
                id: visit.id,
                token: visit.token,
                kind: visit.kind,
                status: visit.status,
                counts: visit.counts === true,
                openedAt: visit.openedAt || null,
                closedAt: visit.closedAt || null,
                customerName: visit.customerName || null,
                customerMobile: visit.customerMobile || null,
                purchased: typeof visit.purchased === 'boolean' ? visit.purchased : null,
                kittyEnrolled: typeof visit.kittyEnrolled === 'boolean' ? visit.kittyEnrolled : null,
                notPurchasedReason: visit.notPurchasedReason || null,
                notPurchasedNote: visit.notPurchasedNote || null,
                closeReason: visit.closeReason || null,
                closedByName: visit.closeReason ? (visit.closedByName || null) : null,
                askedForName: visit.requestedId && visit.requestedId !== actorId(user)
                    ? (names.get(visit.requestedId) || null)
                    : null,
            })),
        };
    } finally {
        client.release();
    }
};
