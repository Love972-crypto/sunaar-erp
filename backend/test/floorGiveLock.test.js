/* Two taps on Give must lock the showroom pointer and then read it again.
   The second tap therefore names the next RSO. No database is used: the
   pool is replaced with a recorder that keeps the rotation row. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pool } from '../src/config/db.js';
import { addClient, removeClient } from '../src/realtime/eventBus.js';
import { give } from '../src/controllers/floor.controller.js';
import { closeAsException, closeAsRso, getBoard, giveWalking, handPersonal, listShowrooms, myFloor, queueWalking, saveGateNote, saveRoster, saveRsoDraft, sendBack } from '../src/services/floor.service.js';
import { rememberFloorPointer } from '../src/services/user.service.js';

const greeter = { sub: 9, role: 'greeter', full_name: 'Gate', branch_ids: [7] };
const manager = { sub: 8, role: 'manager', full_name: 'Mina', branch_ids: [7] };
const day = '2026-09-22';

const personRow = (id, name, present = true) => ({ id, full_name: name, emp_code: `E${id}`, present });

const withFloor = async (run, options = {}) => {
    const connect = pool.connect;
    const directQuery = pool.query;
    const rotation = options.rotation || { last_employee_id: null, last_full_name: null, last_emp_code: null, last_visit_id: null };
    const people = options.people || [personRow(1, 'Farhan'), personRow(2, 'Firoz')];
    const visits = options.visits || [];
    const notes = [];
    const writes = [];
    const outbox = [];
    const connects = { n: 0 };
    let nextId = 100;
    const transactions = [];
    let current = null;
    pool.connect = async () => {
        connects.n += 1;
        return {
        release() {},
        query: async (sql, params = []) => {
            const text = String(sql);
            if (text === 'BEGIN') { current = []; transactions.push(current); return { rows: [] }; }
            if (text === 'COMMIT' || text === 'ROLLBACK') return { rows: [] };
            if (!current) { current = []; transactions.push(current); }
            current.push(text);
            if (text.includes('crm.floor_visits') && (text.includes('UPDATE') || text.includes('INSERT'))) {
                writes.push({ sql: text, params: [...params] });
            }
            if (text.includes('INSERT INTO crm.floor_np_lead_outbox')) {
                outbox.push([...params]);
                return { rows: [] };
            }
            if (text.includes('v_active_branches') && text.includes('WHERE id = $1')) {
                if (options.showrooms) {
                    const id = Number(params[0]);
                    const row = options.showrooms.find((item) => Number(item.id) === id && item.sells !== false);
                    return { rows: row ? [{ id: row.id, code: row.code, name: row.name }] : [] };
                }
                return { rows: [{ id: 7, code: 'TST', name: 'Test showroom' }] };
            }
            if (text.includes('MAX(token_no)')) return { rows: [{ token: visits.reduce((max, visit) => Math.max(max, visit.token_no), 0) + 1 }] };
            if (text.includes('assigned_employee_id = $1') && text.includes("status = 'attending'") && text.includes('ORDER BY opened_at')) {
                const open = visits.find((visit) => visit.status === 'attending' && Number(visit.assigned_employee_id) === Number(params[0]));
                return { rows: open ? [{ branch_id: options.openBranch ?? 7 }] : [] };
            }
            if (text.includes('SELECT branch_id') && text.includes('FROM crm.floor_visits') && text.includes('WHERE id = $1')) {
                const visit = visits.find((item) => item.id === params[0]);
                return { rows: visit ? [{
                    branch_id: visit.branch_id ?? 7,
                    assigned_employee_id: visit.assigned_employee_id,
                    requested_employee_id: visit.requested_employee_id,
                    consent_to_switch: visit.consent_to_switch,
                }] : [] };
            }
            if (text.includes('requested_employee_id = $1') && text.includes('token_no') && text.includes('branch_id <>')) {
                const source = text.includes('r.present = TRUE')
                    ? (options.otherWaiters || [])
                    : (options.peekWaiters || options.otherWaiters || []);
                const rows = source.map((row) => ({ ...row }));
                if (text.includes('ORDER BY v.opened_at')) {
                    rows.sort((left, right) => String(left.opened_at).localeCompare(String(right.opened_at)) || left.id - right.id);
                }
                return { rows };
            }
            if (text.includes('branch_id <>') && text.includes('crm.floor_visits')) {
                return { rows: (options.elsewhere || []).map((row) => ({ ...row })) };
            }
            if (text.includes('FROM crm.floor_visits') && !text.includes('UPDATE crm.floor_visits')) return { rows: visits.map((visit) => ({ ...visit })) };
            if (text.includes('FROM core.v_active_branches') && text.includes('ORDER BY code') && !text.includes('WHERE id = $1')) {
                const head = params[0] === true;
                const allowed = new Set((params[1] || []).map(Number));
                const rows = (options.showrooms || [{ id: 7, code: 'TST', name: 'Test showroom', sells: true }]).filter((row) => {
                    if (text.includes('sells = TRUE') && row.sells === false) return false;
                    if (!head && !allowed.has(Number(row.id))) return false;
                    return true;
                });
                return { rows: rows.map((row) => ({ id: row.id, code: row.code, name: row.name })) };
            }
            if (text.includes('Asia/Kolkata')) return { rows: [{ day }] };
            if (text.includes('INSERT INTO crm.floor_rotation')) return { rows: [] };
            if (text.includes('FOR UPDATE')) return { rows: [{ ...rotation }] };
            if (text.includes('FROM crm.floor_rotation') && text.includes('last_employee_id')) return { rows: rotation.last_employee_id == null ? [] : [{ ...rotation }] };
            if (text.includes('FROM hr.employees') && text.includes('v_active_branches')) {
                return { rows: people.map((person) => ({ ...person })) };
            }
            if (text.includes('FROM hr.employees')) {
                return { rows: [...people, ...(options.former || [])].map((person) => ({ ...person })) };
            }
            if (text.includes('v_active_branches') && text.includes('floor_roster')) {
                let rows = options.homeBranches || [{ id: 7 }];
                if (text.includes('sells = TRUE')) rows = rows.filter((row) => row.sells !== false);
                return { rows };
            }
            if (text.includes('INSERT INTO crm.floor_roster')) return { rows: [] };
            if (text.includes('FROM crm.floor_roster')) return { rows: options.rosterMarked === false ? [] : [{ ok: 1 }] };
            if (text.includes('INSERT INTO crm.floor_visits')) {
                const id = nextId;
                nextId += 1;
                visits.push({
                    id, visit_date: '2026-09-22', token_no: params[2], status: params[3], visit_kind: params[4],
                    requested_employee_id: params[5], assigned_employee_id: params[6], consent_to_switch: params[7],
                    counts_as_walking: params[8], customer_name: params[9], customer_mobile: params[10],
                    purchased: params[11], kitty_enrolled: params[12], source: params[13], source_detail: params[14],
                    close_reason: params[15], closed_by: params[16], closed_by_name: params[17], closed_at: null,
                    opened_at: params[18], created_by: params[19], send_back_from_id: params[20],
                    skipped_employee_id: params[21], empty_form: params[22],
                });
                return { rows: [{ id, token_no: params[2] }] };
            }
            if (text.includes('UPDATE crm.floor_visits') && text.includes("status = 'waiting_personal'")) {
                const visit = visits.find((item) => item.id === params[0]);
                if (visit && visit.status === 'waiting_personal') {
                    visit.status = 'attending';
                    visit.assigned_employee_id = params[2];
                    return { rows: [], rowCount: 1 };
                }
                const remote = (options.otherWaiters || []).find((item) => item.id === params[0] && item.branch_id === params[1]);
                if (remote) {
                    remote.status = 'attending';
                    remote.assigned_employee_id = params[2];
                    return { rows: [], rowCount: 1 };
                }
                return { rows: [], rowCount: 0 };
            }
            if (text.includes('UPDATE crm.floor_visits')) {
                const visit = visits.find((item) => item.id === params[0]);
                if (visit) {
                    visit.status = params[1];
                    visit.visit_kind = params[2];
                    visit.assigned_employee_id = params[4];
                    visit.counts_as_walking = params[6];
                    visit.customer_name = params[7];
                    visit.customer_mobile = params[8];
                    visit.purchased = params[9];
                    visit.kitty_enrolled = params[10];
                    visit.source = params[11];
                    visit.source_detail = params[12];
                    visit.close_reason = params[13];
                    visit.closed_by = params[14];
                    visit.closed_by_name = params[15];
                    visit.closed_at = params[1] === 'closed' || params[1] === 'void' ? (params[16] || '2026-09-22T10:00:00.000Z') : visit.closed_at;
                    visit.skipped_employee_id = params[18];
                    visit.empty_form = params[19];
                    if (params[21]) visit.visit_date = params[21];
                }
                return { rows: [] };
            }
            if (text.includes('UPDATE crm.floor_rotation') && text.includes('IS DISTINCT FROM')) {
                if (text.includes('WHERE branch_id')) {
                    rotation.last_full_name = params[1];
                    rotation.last_emp_code = params[2];
                }
                return { rows: [] };
            }
            if (text.includes('UPDATE crm.floor_rotation')) {
                rotation.last_employee_id = params[1];
                rotation.last_full_name = params[2];
                rotation.last_emp_code = params[3];
                rotation.last_visit_id = params[4];
                return { rows: [] };
            }
            if (text.includes('INSERT INTO crm.floor_gate_notes')) {
                notes.push({
                    customer_name: params[2], customer_mobile: params[3], requested_employee_id: params[4],
                    recorded_by_name: params[6],
                });
                return { rows: [] };
            }
            if (text.includes('floor_gate_notes')) return { rows: notes.map((note) => ({ ...note, id: 1, requested_name: 'Farhan', recorded_by_name: 'Gate', recorded_at: '2026-09-22T10:00:00.000Z' })) };
            throw new Error(`Unexpected SQL: ${text.slice(0, 180)}`);
        },
    };
    };
    /* Reads such as the floor board call pool.query. The stub answers those
       through the same client, without opening a database connection. */
    pool.query = async (sql, params) => {
        const client = await pool.connect();
        try {
            return await client.query(sql, params);
        } finally {
            client.release();
        }
    };
    try {
        return await run({ transactions, visits, rotation, notes, connects, writes, outbox });
    } finally {
        pool.connect = connect;
        pool.query = directQuery;
    }
};

test('a later walking cannot be taken back from the earlier RSO', async () => {
    await withFloor(async ({ visits }) => {
        const first = await giveWalking(greeter, 7);
        const earlier = first.visits.find((visit) => visit.assignedName === 'Farhan' && visit.status === 'attending');
        const second = await giveWalking(greeter, 7);
        const later = second.visits.find((visit) => visit.assignedName === 'Firoz' && visit.status === 'attending');
        assert.ok(earlier);
        assert.ok(later);
        await assert.rejects(() => sendBack(greeter, earlier.id), /later walking/i);
        assert.equal(visits.find((visit) => visit.id === earlier.id).status, 'attending');
        assert.equal(visits.find((visit) => visit.id === later.id).status, 'attending');
    });
});

test('two Give taps lock the pointer and the second names the next RSO', async () => {
    await withFloor(async ({ transactions, visits }) => {
        const first = await giveWalking(greeter, 7);
        const second = await giveWalking(greeter, 7);
        assert.equal(visits[0].assigned_employee_id, 1);
        assert.equal(visits[0].counts_as_walking, true);
        assert.equal(visits[1].assigned_employee_id, 2);
        assert.equal(first.receiver.name, 'Firoz');
        assert.equal(second.receiver, null);
        assert.equal(second.giveEnabled, false);
        for (const statements of transactions) {
            const locked = statements.findIndex((sql) => sql.includes('FOR UPDATE'));
            const wrote = statements.findIndex((sql) => sql.includes('INSERT INTO crm.floor_visits'));
            assert.ok(locked >= 0 && wrote > locked, 'the pointer is locked before a walking is written');
        }
    });
});

const walking = (over = {}) => ({
    id: 10, visit_date: day, token_no: 1, status: 'attending', visit_kind: 'walking',
    requested_employee_id: null, assigned_employee_id: 1, consent_to_switch: false,
    counts_as_walking: true, customer_name: null, customer_mobile: null,
    purchased: null, kitty_enrolled: null, source: null, source_detail: null,
    close_reason: null, closed_by: null, closed_by_name: null, closed_at: null,
    opened_at: '2026-09-22T04:00:00.000Z', created_by: 9, send_back_from_id: null, empty_form: true,
    ...over,
});

test('an absent due name is skipped and the token names who was skipped', async () => {
    await withFloor(async ({ visits }) => {
        const board = await giveWalking(greeter, 7);
        const given = board.visits.find((visit) => visit.assignedName === 'Firoz');
        assert.equal(given.skippedName, 'Farhan');
        assert.equal(visits[0].assigned_employee_id, 2);
        assert.equal(visits[0].skipped_employee_id, 1);
        assert.equal(visits[0].counts_as_walking, true);
    }, { people: [personRow(1, 'Farhan', false), personRow(2, 'Firoz')] });
});

test('Give stays off until today\'s floor is marked', async () => {
    await withFloor(async ({ visits }) => {
        await assert.rejects(() => giveWalking(greeter, 7), /Mark who is in/i);
        assert.equal(visits.length, 0);
    }, { rosterMarked: false });
});

test('an open visit at another showroom keeps that RSO off this walking', async () => {
    await withFloor(async ({ visits }) => {
        const board = await giveWalking(greeter, 7);
        assert.equal(visits[0].assigned_employee_id, 2);
        const farhan = board.people.find((person) => person.name === 'Farhan');
        assert.equal(farhan.blocked, true);
        assert.equal(farhan.away, true);
        assert.equal(farhan.awaySince, '2026-09-22T04:00:00.000Z');
        assert.equal(farhan.walkingCount, 0);
        assert.equal(farhan.openSince, '2026-09-22T04:00:00.000Z');
        await assert.rejects(() => saveRoster(greeter, 7, [2]), /open visit/i);
    }, {
        elsewhere: [{
            status: 'attending', assigned_employee_id: 1, requested_employee_id: null,
            opened_at: '2026-09-22T04:00:00.000Z',
        }],
    });
});

test('a customer who did not wait at another showroom keeps that RSO off this walking', async () => {
    const rso = { sub: 1, role: 'user', full_name: 'Farhan', branch_ids: [7] };
    await withFloor(async ({ visits }) => {
        const board = await giveWalking(greeter, 7);
        assert.equal(visits[0].assigned_employee_id, 2);
        const farhan = board.people.find((person) => person.name === 'Farhan');
        assert.equal(farhan.held, true);
        assert.equal(farhan.away, false);
        assert.equal(farhan.blocked, false);
        const mine = await myFloor(rso);
        assert.equal(mine.missed.length, 1);
        assert.equal(mine.missed[0].token, 3);
        assert.equal(mine.missed[0].assignedName, 'Geeta');
    }, {
        elsewhere: [{
            id: 30, token_no: 3, status: 'attending', consent_to_switch: true,
            assigned_employee_id: 9, requested_employee_id: 1,
            assigned_name: 'Geeta', opened_at: '2026-09-22T04:00:00.000Z',
        }],
    });
});

test('a name with an open visit cannot be taken off the floor', async () => {
    await withFloor(async ({ visits }) => {
        await assert.rejects(() => saveRoster(greeter, 7, []), /open visit/i);
        assert.equal(visits[0].status, 'attending');
    }, { visits: [walking()] });
});

test('a form left open yesterday cannot be left off today\'s floor', async () => {
    const open = walking({ visit_date: '2026-09-21', opened_at: '2026-09-21T08:30:00.000Z' });
    await withFloor(async () => {
        await assert.rejects(() => saveRoster(greeter, 7, []), /open visit/i);
        const board = await saveRoster(greeter, 7, [1]);
        assert.equal(board.people.find((person) => person.name === 'Farhan').present, true);
    }, { people: [personRow(1, 'Farhan', false)], visits: [open] });
});

test('a customer waiting since yesterday counts when they are given today', async () => {
    const waiting = walking({
        id: 40, visit_date: '2026-09-21', status: 'waiting_gate', assigned_employee_id: null,
        counts_as_walking: false, token_no: 4, opened_at: '2026-09-21T12:00:00.000Z',
    });
    await withFloor(async ({ visits }) => {
        const board = await giveWalking(greeter, 7);
        assert.equal(visits.length, 1);
        assert.equal(visits[0].assigned_employee_id, 1);
        assert.equal(visits[0].counts_as_walking, true);
        assert.equal(visits[0].visit_date, day);
        assert.equal(visits[0].token_no, 4);
        assert.equal(board.people.find((person) => person.name === 'Farhan').walkingCount, 1);
    }, { people: [personRow(1, 'Farhan')], visits: [waiting] });
});

test('a token still open from yesterday is not issued again today', async () => {
    await withFloor(async ({ transactions, visits }) => {
        const board = await giveWalking(greeter, 7);
        const sql = transactions.flat().find((text) => text.includes('MAX(token_no)'));
        assert.match(sql, /FROM crm\.floor_visits WHERE branch_id = \$1$/);
        assert.equal(sql.includes('visit_date'), false);
        const given = board.visits.find((visit) => visit.assignedName === 'Firoz' && visit.status === 'attending');
        assert.equal(given.token, 5);
        assert.equal(visits.filter((visit) => visit.token_no === 4).length, 1);
    }, {
        people: [personRow(1, 'Farhan', false), personRow(2, 'Firoz')],
        visits: [{
            id: 4, visit_date: '2026-09-21', token_no: 4, status: 'attending', visit_kind: 'walking',
            requested_employee_id: null, assigned_employee_id: 1, consent_to_switch: false,
            counts_as_walking: true, customer_name: null, customer_mobile: null, purchased: null,
            kitty_enrolled: null, source: null, source_detail: null, close_reason: null,
            closed_by: null, closed_by_name: null, closed_at: null, opened_at: '2026-09-21T08:30:00.000Z',
            created_by: 9, send_back_from_id: null, skipped_employee_id: null, empty_form: true,
        }],
    });
});

test('a form left open yesterday keeps that RSO off today\'s walking and stays on the board', async () => {
    const yesterday = walking({ id: 50, visit_date: '2026-09-21', opened_at: '2026-09-21T08:30:00.000Z' });
    await withFloor(async ({ visits, rotation: saved }) => {
        const board = await giveWalking(greeter, 7);
        const farhan = board.people.find((person) => person.name === 'Farhan');
        assert.equal(farhan.blocked, true);
        assert.equal(farhan.openSince, '2026-09-21T08:30:00.000Z');
        assert.equal(farhan.walkingCount, 0);
        assert.equal(board.visits.find((visit) => visit.id === 50).status, 'attending');
        assert.equal(visits.find((visit) => visit.id !== 50).assigned_employee_id, 2);
        const closed = await closeAsException(manager, 50, 'Customer left before the details');
        const row = closed.visits.find((visit) => visit.id === 50);
        assert.equal(row.status, 'closed');
        assert.equal(row.closedByName, 'Mina');
        assert.equal(row.closeReason, 'Customer left before the details');
        assert.ok(row.closedAt);
        assert.equal(visits.find((visit) => visit.id === 50).counts_as_walking, true);
        assert.equal(closed.people.find((person) => person.name === 'Farhan').walkingCount, 0);
        assert.equal(saved.last_employee_id, 2);
    }, { visits: [yesterday] });
});

test('a walking opened yesterday and sent back today stays on the board', async () => {
    const yesterday = walking({
        id: 60, visit_date: '2026-09-21', token_no: 3, opened_at: '2026-09-21T08:30:00.000Z',
    });
    const rotation = { last_employee_id: 1, last_full_name: 'Farhan', last_emp_code: 'E1', last_visit_id: 60 };
    await withFloor(async ({ visits }) => {
        const board = await sendBack(greeter, 60);
        const original = visits.find((visit) => visit.id === 60);
        assert.equal(original.status, 'void');
        assert.equal(original.counts_as_walking, false);
        assert.equal(original.visit_date, '2026-09-21');
        assert.ok(original.closed_at);
        assert.equal(board.visits.some((visit) => visit.id === 60 && visit.status === 'void'), true);
        const queued = visits.find((visit) => visit.status === 'waiting_gate');
        assert.equal(queued.token_no, 3);
        assert.equal(queued.visit_date, day);
        assert.equal(queued.opened_at, '2026-09-21T08:30:00.000Z');
    }, {
        people: [personRow(1, 'Farhan')],
        visits: [yesterday],
        rotation,
    });
});

test('send-back hands a personal customer waiting for a name the pointer passes', async () => {
    const latest = walking({ id: 10, assigned_employee_id: 1, empty_form: true });
    const waiting = walking({
        id: 20, token_no: 4, status: 'waiting_personal', visit_kind: 'personal',
        requested_employee_id: 2, assigned_employee_id: null, counts_as_walking: false,
    });
    const rotation = { last_employee_id: 1, last_full_name: 'Farhan', last_emp_code: 'E1', last_visit_id: 10 };
    await withFloor(async ({ visits, rotation: saved }) => {
        await sendBack(greeter, 10);
        assert.equal(visits.find((visit) => visit.id === 10).status, 'void');
        assert.equal(visits.find((visit) => visit.id === 10).counts_as_walking, false);
        assert.equal(visits.find((visit) => visit.id === 20).status, 'attending');
        assert.equal(visits.find((visit) => visit.id === 20).assigned_employee_id, 2);
        assert.equal(visits.find((visit) => visit.id === 20).counts_as_walking, false);
        const handed = visits.find((visit) => visit.id !== 10 && visit.id !== 20 && visit.status === 'attending');
        assert.equal(handed.assigned_employee_id, 3);
        assert.equal(handed.counts_as_walking, true);
        assert.equal(saved.last_employee_id, 3);
    }, {
        people: [personRow(1, 'Farhan'), personRow(2, 'Firoz'), personRow(3, 'Geeta')],
        visits: [latest, waiting],
        rotation,
    });
});

test('send-back keeps the RSO present and the pointer moves to the next name', async () => {
    const rotation = { last_employee_id: 1, last_full_name: 'Farhan', last_emp_code: 'E1', last_visit_id: 10 };
    await withFloor(async ({ visits, rotation: saved }) => {
        const board = await sendBack(greeter, 10);
        const farhan = board.people.find((person) => person.name === 'Farhan');
        assert.equal(farhan.present, true);
        assert.equal(visits.find((visit) => visit.id === 10).status, 'void');
        assert.equal(visits.find((visit) => visit.id === 10).counts_as_walking, false);
        const handed = visits.find((visit) => visit.id !== 10);
        assert.equal(handed.assigned_employee_id, 2);
        assert.equal(handed.token_no, 1);
        assert.equal(saved.last_employee_id, 2);
    }, {
        people: [personRow(1, 'Farhan'), personRow(2, 'Geeta')],
        visits: [walking()],
        rotation,
    });
});

test('send-back with nobody else voids the walking and that customer stays first', async () => {
    const later = walking({
        id: 11, status: 'waiting_gate', assigned_employee_id: null, counts_as_walking: false,
        token_no: 2, opened_at: '2026-09-22T06:00:00.000Z',
    });
    const rotation = { last_employee_id: 1, last_full_name: 'Farhan', last_emp_code: 'E1', last_visit_id: 10 };
    const heard = [];
    const sink = { write: (chunk) => { heard.push(String(chunk)); return true; } };
    addClient('floor-send-back-gate', sink, { sub: 1, role: 'user', branch_ids: [7] }, ['staff:floor']);
    try {
    await withFloor(async ({ visits, rotation: saved }) => {
        const board = await sendBack(greeter, 10);
        const original = visits.find((visit) => visit.id === 10);
        assert.equal(original.status, 'void');
        assert.equal(original.counts_as_walking, false);
        const queued = visits.find((visit) => visit.status === 'waiting_gate' && visit.send_back_from_id === 1);
        assert.equal(queued.token_no, 1);
        assert.equal(queued.opened_at, '2026-09-22T04:00:00.000Z');
        assert.equal(saved.last_employee_id, 1);
        assert.equal(saved.last_visit_id, null);
        assert.equal(board.queue[0].token, 1);
        assert.equal(board.queue[1].token, 2);
        assert.equal(board.people.find((person) => person.name === 'Farhan').present, true);
        const events = heard.flatMap((line) => {
            const body = line.startsWith('data: ') ? line.slice(6).trim() : '';
            if (!body) return [];
            return [JSON.parse(body)];
        });
        const gate = events.find((event) => event.type === 'floor.turn' && event.payload?.turn === 'gate' && event.payload?.employee_id === 1);
        assert.equal(gate.payload.token, 1);
        assert.equal(gate.payload.visit_id, queued.id);
        assert.equal(gate.payload.customer_mobile, undefined);
    }, {
        people: [personRow(1, 'Farhan')],
        visits: [walking(), later],
        rotation,
    });
    } finally {
        removeClient('floor-send-back-gate');
    }
});

test('a personal customer still waiting elsewhere keeps that RSO off the next walking', async () => {
    await withFloor(async () => {
        const board = await closeAsException(manager, 10, 'Customer left before the details');
        const farhan = board.people.find((person) => person.name === 'Farhan');
        assert.equal(farhan.blocked, true);
        assert.equal(farhan.away, false);
        assert.equal(farhan.waitingElsewhere, true);
        assert.equal(farhan.waitingElsewhereToken, 12);
        assert.equal(farhan.waitingElsewhereSince, '2026-09-22T03:00:00.000Z');
        assert.equal(board.receiver.name, 'Firoz');
    }, {
        visits: [walking()],
        elsewhere: [{
            id: 80, token_no: 12, branch_id: 8, status: 'waiting_personal',
            requested_employee_id: 1, opened_at: '2026-09-22T03:00:00.000Z',
        }],
    });
});

test('closing a form hands the oldest personal customer waiting at the other showroom', async () => {
    const other = {
        id: 40, branch_id: 8, token_no: 8, opened_at: '2026-09-22T05:00:00.000Z', status: 'waiting_personal',
    };
    await withFloor(async ({ rotation, visits, transactions }) => {
        const board = await closeAsException(manager, 10, 'Customer left before the details');
        assert.equal(other.status, 'attending');
        assert.equal(other.assigned_employee_id, 1);
        assert.equal(visits[0].status, 'closed');
        assert.equal(visits[0].counts_as_walking, true);
        assert.equal(rotation.last_employee_id, null);
        assert.equal(board.people.find((person) => person.name === 'Farhan').walkingCount, 1);
        assert.equal(board.people.find((person) => person.name === 'Farhan').away, true);
        assert.equal(board.people.find((person) => person.name === 'Farhan').awayToken, 8);
        assert.equal(board.people.find((person) => person.name === 'Farhan').awaySince, '2026-09-22T05:00:00.000Z');
        assert.equal(board.receiver.name, 'Firoz');
        const statements = transactions[0];
        const locks = statements.map((sql, index) => (sql.includes('FOR UPDATE') ? index : -1)).filter((index) => index >= 0);
        const handed = statements.findIndex((sql) => sql.includes('UPDATE crm.floor_visits') && sql.includes("status = 'waiting_personal'"));
        assert.ok(locks.length >= 2 && handed > locks[1], 'the other showroom is locked before that customer is handed over');
    }, { visits: [walking()], otherWaiters: [other] });
});

test('a personal customer who arrived first is handed over at the other showroom', async () => {
    const later = {
        id: 20, branch_id: 8, token_no: 2, opened_at: '2026-09-22T06:00:00.000Z', status: 'waiting_personal',
    };
    const earlier = {
        id: 50, branch_id: 8, token_no: 9, opened_at: '2026-09-22T04:00:00.000Z', status: 'waiting_personal',
    };
    await withFloor(async ({ transactions }) => {
        await closeAsException(manager, 10, 'Customer left before the details');
        assert.equal(earlier.status, 'attending');
        assert.equal(earlier.assigned_employee_id, 1);
        assert.equal(later.status, 'waiting_personal');
        assert.ok(transactions.flat().some((sql) => sql.includes('ORDER BY v.opened_at')));
    }, { visits: [walking()], otherWaiters: [later, earlier] });
});

test('today lists the customer who arrived first ahead of a later record', async () => {
    const later = walking({
        id: 20, token_no: 8, status: 'waiting_personal', visit_kind: 'personal',
        requested_employee_id: 1, assigned_employee_id: null, counts_as_walking: false,
        opened_at: '2026-09-22T06:00:00.000Z',
    });
    const earlier = walking({
        id: 50, token_no: 4, status: 'waiting_personal', visit_kind: 'personal',
        requested_employee_id: 1, assigned_employee_id: null, counts_as_walking: false,
        opened_at: '2026-09-22T04:00:00.000Z',
    });
    await withFloor(async () => {
        const board = await saveRoster(greeter, 7, [1, 2]);
        const tokens = board.visits.map((visit) => visit.token);
        assert.ok(tokens.indexOf(4) < tokens.indexOf(8));
    }, { visits: [later, earlier] });
});

test('a later customer at another showroom does not hide the one waiting here', async () => {
    const earlierHere = walking({
        id: 20, token_no: 4, status: 'waiting_personal', visit_kind: 'personal',
        requested_employee_id: 1, assigned_employee_id: null, counts_as_walking: false,
        opened_at: '2026-09-22T04:00:00.000Z',
    });
    await withFloor(async () => {
        const board = await saveRoster(greeter, 7, [1, 2]);
        const farhan = board.people.find((person) => person.name === 'Farhan');
        assert.equal(farhan.waitingElsewhere, false);
        assert.equal(farhan.waitingElsewhereToken, null);
        assert.equal(farhan.waitingToken, 4);
    }, {
        visits: [earlierHere],
        elsewhere: [{
            id: 50, token_no: 9, branch_id: 8, status: 'waiting_personal',
            requested_employee_id: 1, opened_at: '2026-09-22T06:00:00.000Z',
        }],
    });
});

test('the same arrival time still hands the earlier record here', async () => {
    const same = '2026-09-22T06:00:00.000Z';
    const here = walking({
        id: 5, token_no: 4, status: 'waiting_personal', visit_kind: 'personal',
        requested_employee_id: 1, assigned_employee_id: null, counts_as_walking: false,
        opened_at: same,
    });
    await withFloor(async ({ visits }) => {
        await closeAsException(manager, 10, 'Customer left before the details');
        const handed = visits.find((visit) => visit.id === 5);
        assert.equal(handed.status, 'attending');
        assert.equal(handed.assigned_employee_id, 1);
    }, {
        visits: [walking(), here],
        peekWaiters: [{
            id: 40, branch_id: 8, token_no: 9, opened_at: same, status: 'waiting_personal',
        }],
        otherWaiters: [],
    });
});

test('the same arrival time keeps the earlier record ahead of the one here', async () => {
    const same = '2026-09-22T06:00:00.000Z';
    const here = walking({
        id: 40, token_no: 4, status: 'waiting_personal', visit_kind: 'personal',
        requested_employee_id: 1, assigned_employee_id: null, counts_as_walking: false,
        opened_at: same,
    });
    const earlierRecord = {
        id: 5, branch_id: 8, token_no: 9, opened_at: same, status: 'waiting_personal',
    };
    await withFloor(async ({ visits }) => {
        await closeAsException(manager, 10, 'Customer left before the details');
        assert.equal(visits.find((visit) => visit.id === 40).status, 'waiting_personal');
        assert.equal(earlierRecord.status, 'waiting_personal');
        assert.equal(visits.find((visit) => visit.status === 'attending' && visit.assigned_employee_id === 1), undefined);
    }, {
        visits: [walking(), here],
        peekWaiters: [earlierRecord],
        otherWaiters: [],
    });
});

test('an earlier personal customer who cannot be handed over yet stays ahead of a later one here', async () => {
    const laterHere = walking({
        id: 20, token_no: 4, status: 'waiting_personal', visit_kind: 'personal',
        requested_employee_id: 1, assigned_employee_id: null, counts_as_walking: false,
        opened_at: '2026-09-22T06:00:00.000Z',
    });
    const earlierThere = {
        id: 50, branch_id: 8, token_no: 9, opened_at: '2026-09-22T04:00:00.000Z', status: 'waiting_personal',
    };
    await withFloor(async ({ visits, rotation }) => {
        await closeAsException(manager, 10, 'Customer left before the details');
        assert.equal(visits.find((visit) => visit.id === 20).status, 'waiting_personal');
        assert.equal(earlierThere.status, 'waiting_personal');
        assert.equal(visits.find((visit) => visit.status === 'attending' && visit.assigned_employee_id === 1), undefined);
        assert.equal(rotation.last_employee_id, null);
    }, {
        visits: [walking(), laterHere],
        peekWaiters: [earlierThere],
        otherWaiters: [],
    });
});

test('an earlier personal customer at another showroom is handed over before a later one here', async () => {
    const laterHere = walking({
        id: 20, token_no: 4, status: 'waiting_personal', visit_kind: 'personal',
        requested_employee_id: 1, assigned_employee_id: null, counts_as_walking: false,
        opened_at: '2026-09-22T06:00:00.000Z',
    });
    const earlierThere = {
        id: 50, branch_id: 8, token_no: 9, opened_at: '2026-09-22T04:00:00.000Z', status: 'waiting_personal',
    };
    await withFloor(async ({ visits }) => {
        await closeAsException(manager, 10, 'Customer left before the details');
        assert.equal(earlierThere.status, 'attending');
        assert.equal(earlierThere.assigned_employee_id, 1);
        assert.equal(visits.find((visit) => visit.id === 20).status, 'waiting_personal');
    }, { visits: [walking(), laterHere], otherWaiters: [earlierThere] });
});

test('a later personal customer at another showroom stays waiting when one here arrived first', async () => {
    const earlierHere = walking({
        id: 20, token_no: 4, status: 'waiting_personal', visit_kind: 'personal',
        requested_employee_id: 1, assigned_employee_id: null, counts_as_walking: false,
        opened_at: '2026-09-22T04:00:00.000Z',
    });
    const laterThere = {
        id: 50, branch_id: 8, token_no: 9, opened_at: '2026-09-22T06:00:00.000Z', status: 'waiting_personal',
    };
    await withFloor(async ({ visits }) => {
        await closeAsException(manager, 10, 'Customer left before the details');
        assert.equal(visits.find((visit) => visit.id === 20).status, 'attending');
        assert.equal(visits.find((visit) => visit.id === 20).assigned_employee_id, 1);
        assert.equal(laterThere.status, 'waiting_personal');
    }, { visits: [walking(), earlierHere], otherWaiters: [laterThere] });
});

test('an exception close records who and why, still counts, and does not move the pointer back', async () => {
    const rotation = { last_employee_id: 1, last_full_name: 'Farhan', last_emp_code: 'E1', last_visit_id: 10 };
    await withFloor(async ({ visits, rotation: saved, connects, outbox }) => {
        await assert.rejects(() => closeAsException(greeter, 10, 'Customer left'), /manager/i);
        assert.equal(connects.n, 0);
        const board = await closeAsException(manager, 10, 'Customer left before the details');
        const closed = visits.find((visit) => visit.id === 10);
        assert.equal(closed.status, 'closed');
        assert.equal(closed.counts_as_walking, true);
        assert.equal(closed.close_reason, 'Customer left before the details');
        assert.equal(closed.closed_by_name, 'Mina');
        assert.ok(closed.closed_at);
        assert.equal(saved.last_employee_id, 1);
        assert.equal(saved.last_visit_id, 10);
        assert.equal(board.people.find((person) => person.name === 'Farhan').walkingCount, 1);
        assert.equal(board.visits.find((visit) => visit.id === 10).closedByName, 'Mina');
        assert.deepEqual(outbox, []);
    }, { visits: [walking()], rotation });
});

test('closing a form clears the current customer before an earlier waiter is handed over', async () => {
    const waiter = walking({
        id: 20, token_no: 2, status: 'waiting_personal', visit_kind: 'personal',
        assigned_employee_id: null, requested_employee_id: 1, counts_as_walking: false,
        opened_at: '2026-09-22T02:00:00.000Z',
    });
    const current = walking({ id: 30, token_no: 3, opened_at: '2026-09-22T08:00:00.000Z' });
    await withFloor(async ({ writes, visits }) => {
        await closeAsException(manager, 30, 'Customer left');
        const closedAt = writes.findIndex((item) => item.params[0] === 30 && item.params[1] === 'closed');
        const handedAt = writes.findIndex((item) => item.params[0] === 20 && item.params[1] === 'attending');
        assert.ok(closedAt >= 0 && handedAt > closedAt);
        assert.equal(visits.find((visit) => visit.id === 30).status, 'closed');
        assert.equal(visits.find((visit) => visit.id === 20).status, 'attending');
        assert.equal(visits.find((visit) => visit.id === 20).assigned_employee_id, 1);
    }, { visits: [waiter, current], people: [personRow(1, 'Farhan')] });
});

test('an RSO closes only their own complete form, and the pointer stays', async () => {
    const rotation = { last_employee_id: 1, last_full_name: 'Farhan', last_emp_code: 'E1', last_visit_id: 10 };
    const fields = { customer_name: 'Asha', customer_mobile: '9812345678', purchased: false, kitty_enrolled: true, source: 'gate', not_purchased_reason: 'come_later' };
    const farhan = { sub: 1, role: 'user', full_name: 'Farhan', branch_ids: [7] };
    await withFloor(async ({ visits, rotation: saved, connects, outbox, transactions }) => {
        await assert.rejects(() => closeAsRso(greeter, 10, fields), /RSO/i);
        assert.equal(connects.n, 0);
        await assert.rejects(() => closeAsRso({ ...farhan, sub: 2, full_name: 'Firoz' }, 10, fields), /own/i);
        await assert.rejects(() => closeAsRso(farhan, 10, { ...fields, customer_mobile: '9876543210' }), /mobile/i);
        assert.equal(visits[0].status, 'attending');
        assert.deepEqual(outbox, []);
        await closeAsRso(farhan, 10, fields);
        assert.equal(visits[0].status, 'closed');
        assert.equal(visits[0].visit_kind, 'walking');
        assert.equal(visits[0].counts_as_walking, true);
        assert.equal(visits[0].purchased, false);
        assert.equal(visits[0].kitty_enrolled, true);
        assert.equal(saved.last_employee_id, 1);
        assert.equal(saved.last_visit_id, 10);
        assert.deepEqual(outbox, [[10]]);
        const closeTransaction = transactions.find((sql) => sql.some((query) => query.includes('INSERT INTO crm.floor_np_lead_outbox')));
        const closeWrite = closeTransaction.findIndex((query) => query.includes('UPDATE crm.floor_visits'));
        assert.ok(closeWrite >= 0 && closeWrite < closeTransaction.findIndex((query) => query.includes('INSERT INTO crm.floor_np_lead_outbox')));
    }, { visits: [walking()], rotation });
});

test('an RSO who has moved showroom still closes the customer they are with', async () => {
    const rotation = { last_employee_id: 1, last_full_name: 'Farhan', last_emp_code: 'E1', last_visit_id: 10 };
    const moved = { sub: 1, role: 'user', full_name: 'Farhan', branch_ids: [8] };
    const fields = {
        customer_name: 'Asha', customer_mobile: '9812345678', purchased: true, kitty_enrolled: false,
        source: 'gate', source_detail: 'Wedding fair',
    };
    await withFloor(async ({ visits, outbox }) => {
        await saveRsoDraft(moved, 10, { customer_name: 'Asha', source: 'other', source_detail: 'Wedding fair' });
        assert.equal(visits[0].source, 'other');
        assert.equal(visits[0].source_detail, 'Wedding fair');
        await closeAsRso(moved, 10, fields);
        assert.equal(visits[0].status, 'closed');
        assert.equal(visits[0].source, 'gate');
        assert.equal(visits[0].source_detail, null);
        assert.deepEqual(outbox, []);
    }, { visits: [walking()], rotation });
});

test('an open customer stays named after that RSO leaves the showroom', async () => {
    await withFloor(async () => {
        const board = await giveWalking(greeter, 7);
        const kept = board.visits.find((visit) => visit.token === 4);
        assert.equal(kept.assignedName, 'Isha');
        assert.equal(kept.status, 'attending');
        assert.equal(board.people.some((person) => person.name === 'Isha'), false);
    }, {
        people: [personRow(2, 'Firoz')],
        former: [{ id: 9, full_name: 'Isha', emp_code: 'E9' }],
        visits: [walking({ token_no: 4, assigned_employee_id: 9, opened_at: '2026-09-21T08:30:00.000Z' })],
        rotation: { last_employee_id: 2, last_full_name: 'Firoz', last_emp_code: 'E2', last_visit_id: null },
    });
});

test('a started form is saved and cannot be sent back', async () => {
    const rotation = { last_employee_id: 1, last_full_name: 'Farhan', last_emp_code: 'E1', last_visit_id: 10 };
    const farhan = { sub: 1, role: 'user', full_name: 'Farhan', branch_ids: [7] };
    await withFloor(async ({ visits, rotation: saved }) => {
        await assert.rejects(() => saveRsoDraft(greeter, 10, { customer_name: 'Asha' }), /RSO/i);
        await saveRsoDraft(farhan, 10, { customer_name: 'Asha', customer_mobile: '98' });
        assert.equal(visits[0].status, 'attending');
        assert.equal(visits[0].customer_name, 'Asha');
        assert.equal(visits[0].empty_form, false);
        assert.equal(saved.last_employee_id, 1);
        assert.equal(saved.last_visit_id, 10);
        await assert.rejects(() => sendBack(greeter, 10), /details/i);
        assert.equal(visits[0].status, 'attending');
    }, { visits: [walking()], rotation });
});

test('a personal customer already waiting is handed over before that RSO takes a walking', async () => {
    const waiting = walking({
        id: 40, status: 'waiting_personal', visit_kind: 'personal', assigned_employee_id: null,
        requested_employee_id: 1, counts_as_walking: false, token_no: 4,
    });
    await withFloor(async ({ visits, rotation: saved }) => {
        const board = await giveWalking(greeter, 7);
        const personal = visits.find((visit) => visit.id === 40);
        assert.equal(personal.status, 'attending');
        assert.equal(personal.assigned_employee_id, 1);
        assert.equal(personal.visit_kind, 'personal');
        assert.equal(personal.counts_as_walking, false);
        const gate = visits.find((visit) => visit.id !== 40);
        assert.equal(gate.assigned_employee_id, 2);
        assert.equal(gate.counts_as_walking, true);
        assert.equal(saved.last_employee_id, 2);
        assert.equal(board.people.find((person) => person.name === 'Farhan').walkingCount, 0);
    }, { visits: [waiting] });
});

test('recording a wait does not hand over a personal customer waiting for someone else', async () => {
    const waiting = walking({
        id: 40, status: 'waiting_personal', visit_kind: 'personal', assigned_employee_id: null,
        requested_employee_id: 1, counts_as_walking: false, token_no: 4,
    });
    const busy = walking({ id: 41, assigned_employee_id: 2, token_no: 5 });
    await withFloor(async ({ visits }) => {
        await queueWalking(greeter, 7);
        const personal = visits.find((visit) => visit.id === 40);
        assert.equal(personal.status, 'waiting_personal');
        assert.equal(personal.assigned_employee_id, null);
        assert.equal(visits.some((visit) => visit.status === 'waiting_gate'), true);
    }, { visits: [waiting, busy] });
    await withFloor(async ({ visits }) => {
        await handPersonal(greeter, 7, 2, 'named');
        const personal = visits.find((visit) => visit.id === 40);
        assert.equal(personal.status, 'waiting_personal');
        assert.equal(personal.assigned_employee_id, null);
        const handed = visits.find((visit) => visit.id !== 40);
        assert.equal(handed.assigned_employee_id, 2);
        assert.equal(handed.visit_kind, 'personal');
        assert.equal(handed.counts_as_walking, false);
    }, { visits: [waiting] });
});

test('Give hands a customer already waiting for an RSO a customer did not wait for', async () => {
    const consent = walking({
        id: 30, token_no: 3, assigned_employee_id: 2, requested_employee_id: 1,
        consent_to_switch: true, visit_kind: 'personal', counts_as_walking: false,
    });
    const waiting = walking({
        id: 40, token_no: 4, status: 'waiting_personal', visit_kind: 'personal',
        assigned_employee_id: null, requested_employee_id: 1, counts_as_walking: false,
    });
    await withFloor(async ({ visits, rotation: saved }) => {
        const board = await giveWalking(greeter, 7);
        const personal = visits.find((visit) => visit.id === 40);
        assert.equal(personal.status, 'attending');
        assert.equal(personal.assigned_employee_id, 1);
        assert.equal(personal.counts_as_walking, false);
        const gate = visits.find((visit) => visit.id !== 30 && visit.id !== 40);
        assert.equal(gate.assigned_employee_id, 3);
        assert.equal(gate.counts_as_walking, true);
        assert.equal(saved.last_employee_id, 3);
        const farhan = board.people.find((person) => person.name === 'Farhan');
        assert.equal(farhan.held, true);
        assert.equal(farhan.attending.token, 4);
    }, {
        people: [personRow(1, 'Farhan'), personRow(2, 'Firoz'), personRow(3, 'Geeta')],
        visits: [consent, waiting],
    });
});

test('closing a form a customer did not wait for hands the RSO they asked for', async () => {
    const consent = walking({
        id: 30, token_no: 3, assigned_employee_id: 2, requested_employee_id: 1,
        consent_to_switch: true, visit_kind: 'personal', counts_as_walking: false,
    });
    const waiting = walking({
        id: 40, token_no: 4, status: 'waiting_personal', visit_kind: 'personal',
        assigned_employee_id: null, requested_employee_id: 1, counts_as_walking: false,
    });
    const fields = { customer_name: 'Asha', customer_mobile: '9812345678', purchased: false, kitty_enrolled: false, source: 'gate', not_purchased_reason: 'rate_high' };
    const firoz = { sub: 2, role: 'user', full_name: 'Firoz', branch_ids: [7] };
    await withFloor(async ({ visits, rotation: saved }) => {
        await closeAsRso(firoz, 30, fields);
        assert.equal(visits.find((visit) => visit.id === 30).status, 'closed');
        const personal = visits.find((visit) => visit.id === 40);
        assert.equal(personal.status, 'attending');
        assert.equal(personal.assigned_employee_id, 1);
        assert.equal(personal.counts_as_walking, false);
        assert.equal(saved.last_employee_id, null);
    }, { visits: [consent, waiting] });
});

test('a manager closing that form hands the same waiting customer', async () => {
    const consent = walking({
        id: 30, token_no: 3, assigned_employee_id: 2, requested_employee_id: 1,
        consent_to_switch: true, visit_kind: 'personal', counts_as_walking: false,
    });
    const waiting = walking({
        id: 40, token_no: 4, status: 'waiting_personal', visit_kind: 'personal',
        assigned_employee_id: null, requested_employee_id: 1, counts_as_walking: false,
    });
    await withFloor(async ({ visits, rotation: saved }) => {
        await closeAsException(manager, 30, 'Customer left before the details');
        assert.equal(visits.find((visit) => visit.id === 30).status, 'closed');
        const personal = visits.find((visit) => visit.id === 40);
        assert.equal(personal.status, 'attending');
        assert.equal(personal.assigned_employee_id, 1);
        assert.equal(saved.last_employee_id, null);
    }, { visits: [consent, waiting] });
});

test('the RSO closing that form is told who will be handed the waiting customer', async () => {
    const consent = walking({
        id: 30, token_no: 3, assigned_employee_id: 2, requested_employee_id: 1,
        consent_to_switch: true, visit_kind: 'personal', counts_as_walking: false,
    });
    const waiting = walking({
        id: 40, token_no: 4, status: 'waiting_personal', visit_kind: 'personal',
        assigned_employee_id: null, requested_employee_id: 1, counts_as_walking: false,
        opened_at: '2026-09-22T05:00:00.000Z',
    });
    const firoz = { sub: 2, role: 'user', full_name: 'Firoz', branch_ids: [7] };
    await withFloor(async () => {
        const mine = await myFloor(firoz);
        assert.deepEqual(mine.askedHand, { name: 'Farhan', token: 4 });
    }, { visits: [consent, waiting] });
    const earlierThere = {
        id: 50, branch_id: 8, token_no: 9, opened_at: '2026-09-22T03:00:00.000Z',
        status: 'waiting_personal', requested_employee_id: 1,
    };
    await withFloor(async () => {
        const mine = await myFloor(firoz);
        assert.equal(mine.askedHand, null);
    }, { visits: [consent, waiting], elsewhere: [earlierThere] });
    await withFloor(async () => {
        const mine = await myFloor(firoz);
        assert.equal(mine.askedHand, null);
    }, {
        visits: [consent, waiting],
        people: [personRow(1, 'Farhan', false), personRow(2, 'Firoz')],
    });
});

test('closing that form leaves an earlier customer at another showroom ahead', async () => {
    const consent = walking({
        id: 30, token_no: 3, assigned_employee_id: 2, requested_employee_id: 1,
        consent_to_switch: true, visit_kind: 'personal', counts_as_walking: false,
    });
    const waiting = walking({
        id: 40, token_no: 4, status: 'waiting_personal', visit_kind: 'personal',
        assigned_employee_id: null, requested_employee_id: 1, counts_as_walking: false,
        opened_at: '2026-09-22T06:00:00.000Z',
    });
    const earlierThere = {
        id: 50, branch_id: 8, token_no: 9, opened_at: '2026-09-22T04:00:00.000Z',
        status: 'waiting_personal', requested_employee_id: 1,
    };
    await withFloor(async ({ visits }) => {
        await closeAsException(manager, 30, 'Customer left before the details');
        assert.equal(visits.find((visit) => visit.id === 40).status, 'waiting_personal');
        assert.equal(earlierThere.status, 'waiting_personal');
    }, { visits: [consent, waiting], peekWaiters: [earlierThere] });
});

test('Give hands a skipped personal customer and leaves a later one waiting', async () => {
    const first = walking({
        id: 40, status: 'waiting_personal', visit_kind: 'personal', assigned_employee_id: null,
        requested_employee_id: 1, counts_as_walking: false, token_no: 4,
    });
    const later = walking({
        id: 41, status: 'waiting_personal', visit_kind: 'personal', assigned_employee_id: null,
        requested_employee_id: 3, counts_as_walking: false, token_no: 5,
    });
    await withFloor(async ({ visits, rotation: saved }) => {
        await giveWalking(greeter, 7);
        const skipped = visits.find((visit) => visit.id === 40);
        const untouched = visits.find((visit) => visit.id === 41);
        const gate = visits.find((visit) => visit.id !== 40 && visit.id !== 41);
        assert.equal(skipped.status, 'attending');
        assert.equal(skipped.assigned_employee_id, 1);
        assert.equal(skipped.counts_as_walking, false);
        assert.equal(untouched.status, 'waiting_personal');
        assert.equal(untouched.assigned_employee_id, null);
        assert.equal(gate.assigned_employee_id, 2);
        assert.equal(gate.counts_as_walking, true);
        assert.equal(saved.last_employee_id, 2);
    }, {
        visits: [first, later],
        people: [personRow(1, 'Farhan'), personRow(2, 'Firoz'), personRow(3, 'Geeta')],
    });
});

test('marking someone else in leaves a personal customer waiting for an RSO already in', async () => {
    const waiting = walking({
        id: 40, status: 'waiting_personal', visit_kind: 'personal', assigned_employee_id: null,
        requested_employee_id: 1, counts_as_walking: false, token_no: 4,
    });
    await withFloor(async ({ visits, rotation: saved }) => {
        await saveRoster(greeter, 7, [1, 2]);
        assert.equal(visits[0].status, 'waiting_personal');
        assert.equal(visits[0].assigned_employee_id, null);
        assert.equal(saved.last_employee_id, null);
    }, { visits: [waiting], people: [personRow(1, 'Farhan'), personRow(2, 'Firoz', false)] });
});

test('marking that RSO in hands the waiting personal customer over', async () => {
    const waiting = walking({
        id: 40, status: 'waiting_personal', visit_kind: 'personal', assigned_employee_id: null,
        requested_employee_id: 1, counts_as_walking: false, token_no: 4,
    });
    await withFloor(async ({ visits, rotation: saved }) => {
        const board = await saveRoster(greeter, 7, [1]);
        assert.equal(visits[0].status, 'attending');
        assert.equal(visits[0].assigned_employee_id, 1);
        assert.equal(visits[0].counts_as_walking, false);
        assert.equal(saved.last_employee_id, null);
        assert.equal(board.people.find((person) => person.name === 'Farhan').attending.kind, 'personal');
        assert.equal(board.giveEnabled, false);
    }, { people: [personRow(1, 'Farhan', false)], visits: [waiting] });
});

test('marking an RSO in hands the personal customer waiting at another showroom', async () => {
    const waiting = {
        id: 40, branch_id: 8, token_no: 8, opened_at: '2026-09-22T05:00:00.000Z', status: 'waiting_personal',
    };
    await withFloor(async ({ rotation, transactions }) => {
        const board = await saveRoster(greeter, 7, [1]);
        assert.equal(waiting.status, 'attending');
        assert.equal(waiting.assigned_employee_id, 1);
        assert.equal(rotation.last_employee_id, null);
        assert.equal(board.people.find((person) => person.name === 'Farhan').away, true);
        assert.equal(board.people.find((person) => person.name === 'Farhan').awayToken, 8);
        const statements = transactions[0];
        const firstLock = statements.findIndex((sql) => sql.includes('ORDER BY branch_id FOR UPDATE'));
        const handed = statements.findIndex((sql) => sql.includes('UPDATE crm.floor_visits') && sql.includes("status = 'waiting_personal'"));
        assert.ok(firstLock >= 0 && handed > firstLock, 'the other showroom is locked before that customer is handed over');
    }, {
        people: [personRow(1, 'Farhan', false)],
        elsewhere: [{ branch_id: 8, status: 'waiting_personal', requested_employee_id: 1 }],
        otherWaiters: [waiting],
    });
});

test('Give hands a personal customer waiting at another showroom before the walking', async () => {
    const waiting = {
        id: 40, branch_id: 8, token_no: 8, opened_at: '2026-09-22T05:00:00.000Z', status: 'waiting_personal',
    };
    await withFloor(async ({ visits, rotation }) => {
        const board = await giveWalking(greeter, 7);
        assert.equal(waiting.status, 'attending');
        assert.equal(waiting.assigned_employee_id, 1);
        assert.equal(visits[0].assigned_employee_id, 2);
        assert.equal(visits[0].counts_as_walking, true);
        assert.equal(rotation.last_employee_id, 2);
        assert.equal(board.people.find((person) => person.name === 'Farhan').away, true);
        assert.equal(board.people.find((person) => person.name === 'Farhan').awayToken, 8);
        assert.equal(board.people.find((person) => person.name === 'Farhan').awaySince, '2026-09-22T05:00:00.000Z');
    }, {
        elsewhere: [{
            branch_id: 8, status: 'waiting_personal', requested_employee_id: 1,
            opened_at: '2026-09-22T05:00:00.000Z',
        }],
        otherWaiters: [waiting],
    });
});

test('a customer who will wait is queued behind the earlier personal customer at another showroom', async () => {
    const earlier = {
        id: 40, branch_id: 8, token_no: 8, opened_at: '2026-09-22T04:00:00.000Z', status: 'waiting_personal',
    };
    await withFloor(async ({ visits, rotation }) => {
        const board = await handPersonal(greeter, 7, 1, 'wait');
        assert.equal(earlier.status, 'attending');
        assert.equal(earlier.assigned_employee_id, 1);
        const queued = visits.find((visit) => visit.status === 'waiting_personal' && visit.requested_employee_id === 1);
        assert.ok(queued, 'the new customer waits here');
        assert.equal(rotation.last_employee_id, null);
        assert.equal(board.people.find((person) => person.name === 'Farhan').away, true);
        assert.equal(board.people.find((person) => person.name === 'Farhan').awayToken, 8);
    }, {
        elsewhere: [{ branch_id: 8, status: 'waiting_personal', requested_employee_id: 1 }],
        otherWaiters: [earlier],
    });
});

test('a customer who will wait stays queued while that RSO is already with someone', async () => {
    const earlier = {
        id: 40, branch_id: 8, token_no: 8, opened_at: '2026-09-22T04:00:00.000Z', status: 'waiting_personal',
    };
    await withFloor(async ({ visits }) => {
        await handPersonal(greeter, 7, 1, 'wait');
        assert.equal(earlier.status, 'waiting_personal');
        assert.equal(visits.find((visit) => visit.id === 10).status, 'attending');
        assert.ok(visits.some((visit) => visit.status === 'waiting_personal' && visit.requested_employee_id === 1));
    }, {
        visits: [walking()],
        elsewhere: [{ branch_id: 8, status: 'waiting_personal', requested_employee_id: 1 }],
        otherWaiters: [earlier],
    });
});

test('a customer who will not wait is a personal switch and does not move the pointer', async () => {
    await withFloor(async ({ rotation }) => {
        const board = await handPersonal(greeter, 7, 1, 'switch');
        const handed = board.visits.find((visit) => visit.consent);
        assert.equal(handed.kind, 'personal');
        assert.equal(handed.assignedName, 'Firoz');
        assert.equal(handed.requestedName, 'Farhan');
        assert.equal(handed.requestedPresent, true);
        assert.equal(handed.counts, false);
        assert.equal(rotation.last_employee_id, null);
    }, { visits: [walking()] });
});

test('an absent ask does not say they are out while their form is still open', async () => {
    const open = walking({
        id: 50, visit_date: '2026-09-21', opened_at: '2026-09-21T08:30:00.000Z', assigned_employee_id: 1,
    });
    const asked = walking({
        id: 51, token_no: 6, visit_kind: 'personal', requested_employee_id: 1, assigned_employee_id: 2,
        counts_as_walking: false,
    });
    const stillOut = walking({
        id: 52, token_no: 7, visit_kind: 'personal', requested_employee_id: 3, assigned_employee_id: 2,
        counts_as_walking: false,
    });
    await withFloor(async () => {
        const board = await getBoard(greeter, 7);
        const row = board.visits.find((visit) => visit.id === 51);
        const out = board.visits.find((visit) => visit.id === 52);
        const farhan = board.people.find((person) => person.name === 'Farhan');
        assert.equal(farhan.present, false);
        assert.equal(farhan.attending.id, 50);
        assert.equal(row.requestedPresent, true);
        assert.equal(row.requestedName, 'Farhan');
        assert.equal(out.requestedPresent, false);
        assert.equal(out.requestedName, 'Geeta');
    }, {
        people: [personRow(1, 'Farhan', false), personRow(2, 'Firoz', true), personRow(3, 'Geeta', false)],
        visits: [open, asked, stillOut],
    });
});

test('a personal handoff and an absent ask do not move the pointer', async () => {
    await withFloor(async ({ visits, rotation, transactions }) => {
        await handPersonal(greeter, 7, 1, 'named');
        assert.equal(rotation.last_employee_id, null);
        assert.equal(visits[0].visit_kind, 'personal');
        assert.equal(visits[0].counts_as_walking, false);
        assert.equal(transactions.flat().some((sql) => sql.includes('UPDATE crm.floor_rotation')), false);
    });
    await withFloor(async ({ visits, rotation }) => {
        await handPersonal(greeter, 7, 1, 'absent_other');
        assert.equal(rotation.last_employee_id, null);
        assert.equal(visits[0].assigned_employee_id, 2);
        assert.equal(visits[0].visit_kind, 'personal');
        assert.equal(visits[0].counts_as_walking, false);
    }, { people: [personRow(1, 'Farhan', false), personRow(2, 'Firoz')] });
});

test('an open form is not written up as a customer who left', async () => {
    const open = walking({ visit_date: '2026-09-21', opened_at: '2026-09-21T08:30:00.000Z' });
    await withFloor(async ({ notes, visits }) => {
        await assert.rejects(
            () => saveGateNote(greeter, 7, { requested_employee_id: 1, customer_name: 'Asha', customer_mobile: '9812345678' }),
            /still with a customer/i,
        );
        await assert.rejects(() => handPersonal(greeter, 7, 1, 'absent_other'), /still with a customer/i);
        assert.equal(notes.length, 0);
        assert.equal(visits.length, 1);
        assert.equal(visits[0].status, 'attending');
    }, { people: [personRow(1, 'Farhan', false), personRow(2, 'Firoz')], visits: [open] });
});

test('an unmarked floor is not reported as nobody free', async () => {
    const rso = { sub: 1, role: 'user', full_name: 'Farhan', branch_ids: [7] };
    await withFloor(async () => {
        const mine = await myFloor(rso);
        assert.equal(mine.rosterMarked, false);
        assert.equal(mine.present, false);
        assert.equal(mine.nextName, null);
    }, {
        rosterMarked: false,
        people: [personRow(1, 'Farhan', false)],
        homeBranches: [{ id: 7 }],
    });
});

test('an open customer is the floor the RSO sees', async () => {
    const rso = { sub: 1, role: 'user', full_name: 'Farhan', branch_ids: [7, 8] };
    await withFloor(async () => {
        const mine = await myFloor(rso);
        assert.equal(mine.branchId, 8);
        assert.equal(mine.inVisit, true);
        assert.equal(mine.openVisit.token, 4);
        assert.equal(mine.yours.token, 4);
    }, {
        openBranch: 8,
        homeBranches: [{ id: 7 }],
        people: [personRow(1, 'Farhan')],
        visits: [walking({ id: 70, token_no: 4 })],
    });
});

test('a customer waiting at another showroom is the RSO\'s next turn', async () => {
    const rso = { sub: 1, role: 'user', full_name: 'Farhan', branch_ids: [7] };
    await withFloor(async () => {
        const mine = await myFloor(rso);
        assert.equal(mine.nextTurn.token, 12);
        assert.equal(mine.nextTurn.openedAt, '2026-09-22T03:00:00.000Z');
        assert.equal(mine.nextTurn.elsewhere, true);
        assert.equal(mine.gateNext, null);
        assert.equal(mine.yours, null);
    }, {
        people: [personRow(1, 'Farhan')],
        homeBranches: [{ id: 7 }],
        elsewhere: [{
            id: 80, token_no: 12, status: 'waiting_personal', requested_employee_id: 1,
            opened_at: '2026-09-22T03:00:00.000Z',
        }],
    });
});

test('with no open customer the RSO sees the showroom where they are in today', async () => {
    const rso = { sub: 1, role: 'user', full_name: 'Farhan', branch_ids: [7, 8] };
    await withFloor(async ({ transactions }) => {
        const mine = await myFloor(rso);
        assert.equal(mine.branchId, 8);
        assert.equal(mine.openVisit, null);
        assert.equal(mine.inVisit, false);
        const sql = transactions.flat().find((text) => text.includes('floor_roster') && text.includes('v_active_branches'));
        assert.match(sql, /r\.present = TRUE/);
        assert.match(sql, /ORDER BY \(r\.employee_id IS NOT NULL\) DESC, b\.code/);
    }, {
        homeBranches: [{ id: 8 }],
        people: [personRow(1, 'Farhan', false)],
    });
});

test('a warehouse is not a showroom on the floor', async () => {
    const admin = { sub: 2, role: 'admin', full_name: 'Ada', branch_ids: [] };
    const gate = { ...greeter, branch_ids: [7, 9] };
    const rso = { sub: 1, role: 'user', full_name: 'Farhan', branch_ids: [9, 7] };
    await withFloor(async ({ transactions }) => {
        const listed = await listShowrooms(admin);
        assert.deepEqual(listed.showrooms.map((row) => row.code), ['TST']);
        const own = await listShowrooms(gate);
        assert.deepEqual(own.showrooms.map((row) => row.id), [7]);
        const mine = await myFloor(rso);
        assert.equal(mine.branchId, 7);
        await assert.rejects(() => giveWalking(gate, 9), (error) => {
            assert.equal(error.status, 404);
            assert.equal(error.code, 'branch');
            return true;
        });
        const peopleSql = transactions.flat().find((text) => text.includes('FROM hr.employees') && text.includes('v_active_branches'));
        assert.match(peopleSql, /b\.sells = TRUE/);
    }, {
        showrooms: [
            { id: 9, code: 'KHO', name: 'Warehouse', sells: false },
            { id: 7, code: 'TST', name: 'Test showroom', sells: true },
        ],
        homeBranches: [
            { id: 9, code: 'KHO', sells: false },
            { id: 7, code: 'TST', sells: true },
        ],
    });
});

test('an open customer at a warehouse can still be closed', async () => {
    const rso = { sub: 1, role: 'user', full_name: 'Farhan', branch_ids: [7] };
    await withFloor(async ({ transactions }) => {
        const mine = await myFloor(rso);
        assert.equal(mine.branchId, 9);
        assert.equal(mine.openVisit.token, walking().token_no);
        const sql = transactions.flat().find((text) => text.includes("status = 'attending'") && text.includes('ORDER BY opened_at'));
        assert.doesNotMatch(sql, /sells/);
    }, {
        openBranch: 9,
        visits: [walking({ branch_id: 9 })],
        homeBranches: [{ id: 7, sells: true }],
    });
});

test('an RSO assigned only to a warehouse has no floor', async () => {
    const rso = { sub: 1, role: 'user', full_name: 'Farhan', branch_ids: [9] };
    await withFloor(async () => {
        const mine = await myFloor(rso);
        assert.equal(mine.branchId, null);
        assert.equal(mine.openVisit, null);
        assert.equal(mine.askedHand, null);
    }, {
        homeBranches: [{ id: 9, code: 'KHO', sells: false }],
    });
});

test('a rename is stored on the pointer while that person is still at the showroom', async () => {
    const rotation = { last_employee_id: 1, last_full_name: 'Farhan', last_emp_code: 'E1', last_visit_id: null };
    await withFloor(async ({ rotation: saved }) => {
        await saveRoster(greeter, 7, [1, 2, 3, 4]);
        assert.equal(saved.last_employee_id, 1);
        assert.equal(saved.last_full_name, 'Heena');
        assert.equal(saved.last_emp_code, 'E1');
        assert.equal(saved.last_visit_id, null);
    }, {
        rotation,
        people: [personRow(1, 'Heena'), personRow(2, 'Esha'), personRow(3, 'Farhan'), personRow(4, 'Geeta')],
    });
});

test('a departed person uses the renamed place, so the last name wraps to the first', async () => {
    await withFloor(async ({ visits }) => {
        await giveWalking(greeter, 7);
        assert.equal(visits[0].assigned_employee_id, 2);
    }, {
        rotation: { last_employee_id: 1, last_full_name: 'Heena', last_emp_code: 'E9', last_visit_id: null },
        people: [personRow(2, 'Esha'), personRow(3, 'Farhan'), personRow(4, 'Geeta')],
    });
});

test('a rename updates the floor pointer only when that table exists', async () => {
    const missing = [];
    await rememberFloorPointer({
        query: async (sql) => { missing.push(sql); return { rows: [{ rel: null }] }; },
    }, 1, 'Heena', 'E1');
    assert.equal(missing.length, 1);
    const wrote = [];
    await rememberFloorPointer({
        query: async (sql, params) => { wrote.push({ sql, params }); return { rows: [{ rel: 'crm.floor_rotation' }] }; },
    }, 1, 'Heena', 'E1');
    assert.match(wrote[1].sql, /UPDATE crm\.floor_rotation/);
    assert.match(wrote[1].sql, /e\.role = 'user'/);
    assert.match(wrote[1].sql, /r\.branch_id = ANY\(e\.branch_ids\)/);
    assert.deepEqual(wrote[1].params, [1, 'Heena', 'E1']);
});

test('a left note waits until today\'s floor is marked', async () => {
    await withFloor(async ({ notes }) => {
        await assert.rejects(
            () => saveGateNote(greeter, 7, { customer_name: 'Asha', customer_mobile: '9812345678', requested_employee_id: 1 }),
            /Mark who is in/i,
        );
        assert.equal(notes.length, 0);
    }, { rosterMarked: false, people: [personRow(1, 'Farhan', false)] });
});

test('two showrooms cannot both give the same RSO a customer', async () => {
    const sql = readFileSync(new URL('../db/migrations/2026_09_27_floor_greeter.sql', import.meta.url), 'utf8');
    assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_floor_visits_one_attending\s+ON crm\.floor_visits \(assigned_employee_id\)/);
    assert.match(sql, /WHERE status = 'attending' AND assigned_employee_id IS NOT NULL/);
    const connect = pool.connect;
    const reply = () => {
        const res = {
            statusCode: 0,
            body: null,
            status(code) { this.statusCode = code; return this; },
            json(body) { this.body = body; },
        };
        return res;
    };
    const failConnect = (constraint) => async () => ({
        release() {},
        query: async () => {
            const error = new Error('duplicate key');
            error.code = '23505';
            error.constraint = constraint;
            throw error;
        },
    });
    try {
        pool.connect = failConnect('uq_floor_visits_one_attending');
        const refused = reply();
        await give({ user: greeter, body: { branch_id: 7 }, method: 'POST' }, refused);
        assert.equal(refused.statusCode, 409);
        assert.equal(refused.body.message, 'That RSO is already with a customer.');
        assert.equal(refused.body.code, 'one_customer');
        pool.connect = failConnect('some_other_key');
        const other = reply();
        await give({ user: greeter, body: { branch_id: 7 }, method: 'POST' }, other);
        assert.equal(other.statusCode, 500);
        assert.equal(other.body.message, 'The floor could not be updated. Try again.');
    } finally {
        pool.connect = connect;
    }
});

test('a gate note needs a name and a valid mobile and does not assign anyone', async () => {
    await withFloor(async ({ connects, notes, visits, rotation }) => {
        await assert.rejects(() => saveGateNote(greeter, 7, { customer_name: 'Asha', customer_mobile: '12345', requested_employee_id: 1 }), /mobile/i);
        await assert.rejects(() => saveGateNote(greeter, 7, { customer_name: 'Asha', customer_mobile: '9876543210', requested_employee_id: 1 }), /mobile/i);
        await assert.rejects(() => saveGateNote(greeter, 7, { customer_name: '', customer_mobile: '9812345678', requested_employee_id: 1 }), /name/i);
        assert.equal(connects.n, 0);
        const board = await saveGateNote(greeter, 7, { customer_name: 'Asha', customer_mobile: '9812345678', requested_employee_id: 1 });
        assert.equal(notes.length, 1);
        assert.equal(notes[0].customer_mobile, '9812345678');
        assert.equal(visits.length, 0);
        assert.equal(rotation.last_employee_id, null);
        assert.equal(board.notes[0].customerName, 'Asha');
    }, { people: [personRow(1, 'Farhan', false)] });
});

test('a left note still names who wrote it when the account name is blank', async () => {
    const blank = { ...greeter, full_name: '   ', email: 'gate@sunaar.test' };
    await withFloor(async ({ notes }) => {
        await saveGateNote(blank, 7, { customer_name: 'Asha', customer_mobile: '9812345678', requested_employee_id: 1 });
        assert.equal(notes[0].recorded_by_name, 'gate@sunaar.test');
    }, { people: [personRow(1, 'Farhan', false)] });
});
