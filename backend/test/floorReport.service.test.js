/* Floor report service scope: unmarked days stay blank, role and showroom
   filters bind, and RSO role user is refused. Pool is stubbed — no production. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { getFloorReport, listFloorReportPeople } from '../src/services/floorReport.service.js';

const greeter = { sub: 9, role: 'greeter', full_name: 'Gate', branch_ids: [7] };
const admin = { sub: 1, role: 'admin', full_name: 'Admin', branch_ids: [] };
const rso = { sub: 44, role: 'user', full_name: 'Farhan', branch_ids: [7] };
const day = '2026-09-23';

const withReportDb = async (run, options = {}) => {
    const query = pool.query;
    const showrooms = options.showrooms || [
        { id: 7, code: 'TST', name: 'Test showroom' },
        { id: 8, code: 'OTH', name: 'Other showroom' },
    ];
    const roster = options.roster || [];
    const visits = options.visits || [];
    const notes = options.notes || [];
    const people = options.people || [
        { id: 1, full_name: 'Farhan', emp_code: 'E1' },
        { id: 2, full_name: 'Firoz', emp_code: 'E2' },
    ];
    pool.query = async (sql, params = []) => {
        const text = String(sql);
        if (text.includes("to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date")) {
            return { rows: [{ day }] };
        }
        if (text.includes('FROM core.v_active_branches') && text.includes('ORDER BY code') && !text.includes('JOIN')) {
            const head = params[0] === true;
            const ids = params[1] || [];
            const rows = showrooms.filter((row) => head || ids.map(Number).includes(Number(row.id)));
            return { rows };
        }
        if (text.includes('FROM crm.floor_roster') && text.includes('DISTINCT branch_id')) {
            const keys = new Map();
            for (const row of roster) {
                if (!params[0].map(Number).includes(Number(row.branch_id))) continue;
                if (row.roster_date < params[1] || row.roster_date > params[2]) continue;
                keys.set(`${row.branch_id}:${row.roster_date}`, {
                    branch_id: row.branch_id,
                    day: row.roster_date,
                });
            }
            return { rows: [...keys.values()] };
        }
        if (text.includes('FROM crm.floor_roster') && text.includes('COUNT(DISTINCT employee_id)')) {
            const ids = new Set();
            for (const row of roster) {
                if (!params[0].map(Number).includes(Number(row.branch_id))) continue;
                if (row.roster_date < params[1] || row.roster_date > params[2]) continue;
                if (params[3] != null && Number(row.employee_id) !== Number(params[3])) continue;
                if (row.present) ids.add(Number(row.employee_id));
            }
            return { rows: [{ n: ids.size }] };
        }
        if (text.includes('FROM crm.floor_roster') && text.includes('GROUP BY branch_id')) {
            const bags = new Map();
            for (const row of roster) {
                if (!params[0].map(Number).includes(Number(row.branch_id))) continue;
                if (row.roster_date < params[1] || row.roster_date > params[2]) continue;
                if (params[3] != null && Number(row.employee_id) !== Number(params[3])) continue;
                const bag = bags.get(row.branch_id) || { branch_id: row.branch_id, present: 0 };
                if (row.present) bag.present += 1;
                bags.set(row.branch_id, bag);
            }
            return { rows: [...bags.values()] };
        }
        if (text.includes('FROM crm.floor_roster') && text.includes('GROUP BY employee_id')) {
            const bags = new Map();
            for (const row of roster) {
                if (!params[0].map(Number).includes(Number(row.branch_id))) continue;
                if (row.roster_date < params[1] || row.roster_date > params[2]) continue;
                if (params[3] != null && Number(row.employee_id) !== Number(params[3])) continue;
                const bag = bags.get(row.employee_id) || { employee_id: row.employee_id, present: 0 };
                if (row.present) bag.present += 1;
                bags.set(row.employee_id, bag);
            }
            return { rows: [...bags.values()] };
        }
        if (text.includes('FROM crm.floor_roster') && text.includes('GROUP BY roster_date')) {
            const bags = new Map();
            for (const row of roster) {
                if (!params[0].map(Number).includes(Number(row.branch_id))) continue;
                if (row.roster_date < params[1] || row.roster_date > params[2]) continue;
                if (params[3] != null && Number(row.employee_id) !== Number(params[3])) continue;
                const bag = bags.get(row.roster_date) || { day: row.roster_date, present: 0 };
                if (row.present) bag.present += 1;
                bags.set(row.roster_date, bag);
            }
            return { rows: [...bags.values()] };
        }
        if (text.includes('FROM crm.floor_gate_notes') && text.includes('COUNT(*)')) {
            let n = 0;
            for (const row of notes) {
                if (!params[0].map(Number).includes(Number(row.branch_id))) continue;
                if (row.note_date < params[1] || row.note_date > params[2]) continue;
                if (params[3] != null && Number(row.requested_employee_id) !== Number(params[3])) continue;
                n += 1;
            }
            return { rows: [{ n }] };
        }
        if (text.includes('FROM crm.floor_visits')) {
            return {
                rows: visits.filter((row) => {
                    if (!params[0].map(Number).includes(Number(row.branch_id))) return false;
                    if (row.visit_date < params[1] || row.visit_date > params[2]) return false;
                    if (params[3] != null
                        && Number(row.assigned_employee_id) !== Number(params[3])
                        && Number(row.requested_employee_id) !== Number(params[3])) return false;
                    return true;
                }).map((row) => ({
                    ...row,
                    branch_code: showrooms.find((item) => Number(item.id) === Number(row.branch_id))?.code || 'X',
                    branch_name: showrooms.find((item) => Number(item.id) === Number(row.branch_id))?.name || 'X',
                    assigned_name: people.find((item) => Number(item.id) === Number(row.assigned_employee_id))?.full_name || null,
                    assigned_code: people.find((item) => Number(item.id) === Number(row.assigned_employee_id))?.emp_code || null,
                    requested_name: people.find((item) => Number(item.id) === Number(row.requested_employee_id))?.full_name || null,
                    requested_code: people.find((item) => Number(item.id) === Number(row.requested_employee_id))?.emp_code || null,
                })),
            };
        }
        if (text.includes('FROM crm.floor_gate_notes') && !text.includes('COUNT(*)')) {
            return {
                rows: notes.filter((row) => {
                    if (!params[0].map(Number).includes(Number(row.branch_id))) return false;
                    if (row.note_date < params[1] || row.note_date > params[2]) return false;
                    if (params[3] != null && Number(row.requested_employee_id) !== Number(params[3])) return false;
                    return true;
                }).map((row) => ({
                    ...row,
                    branch_code: showrooms.find((item) => Number(item.id) === Number(row.branch_id))?.code || 'X',
                    branch_name: showrooms.find((item) => Number(item.id) === Number(row.branch_id))?.name || 'X',
                    requested_name: people.find((item) => Number(item.id) === Number(row.requested_employee_id))?.full_name || null,
                    requested_code: people.find((item) => Number(item.id) === Number(row.requested_employee_id))?.emp_code || null,
                })),
            };
        }
        if (text.includes('FROM hr.employees') && text.includes("role = 'user'")) {
            return { rows: people };
        }
        throw new Error(`Unexpected SQL in floor report stub: ${text.slice(0, 120)}`);
    };
    try {
        return await run();
    } finally {
        pool.query = query;
    }
};

test('an RSO cannot open the floor report', async () => {
    await assert.rejects(() => getFloorReport(rso, {}), /permission/i);
});

test('a greeter only sees their own showroom', async () => {
    await withReportDb(async () => {
        const report = await getFloorReport(greeter, { from: day, to: day });
        assert.deepEqual(report.showrooms.map((row) => row.id), [7]);
        await assert.rejects(() => getFloorReport(greeter, { branch_id: 8 }), /not yours/i);
    }, {
        showrooms: [
            { id: 7, code: 'TST', name: 'Test showroom' },
            { id: 8, code: 'OTH', name: 'Other showroom' },
        ],
    });
});

test('an unmarked day keeps walking figures blank, not zero', async () => {
    await withReportDb(async () => {
        const report = await getFloorReport(greeter, { from: day, to: day, view: 'records' });
        assert.equal(report.summary.rosterMarked, false);
        assert.equal(report.summary.walkings, null);
        assert.equal(report.summary.present, null);
        assert.equal(report.summary.gateNotes, 1);
        assert.equal(report.rows.data.length, 1);
        assert.equal(report.rows.data[0].kind, 'visit');
        assert.equal(report.rows.data[0].rosterMarked, false);
        assert.equal(report.notes.data.length, 1);
        assert.equal(report.notes.data[0].kind, 'note');
        assert.equal(report.summary.showroomsUnmarked, 1);
        assert.equal(report.unmarkedShowroomDays, 1);
    }, {
        visits: [{
            id: 10, branch_id: 7, visit_date: day, token_no: 1, status: 'closed', visit_kind: 'walking',
            counts_as_walking: true, assigned_employee_id: 1, requested_employee_id: null,
            consent_to_switch: false, customer_name: 'Asha', customer_mobile: '9876543210',
            purchased: true, kitty_enrolled: false, source: 'gate', source_detail: null,
            close_reason: null, closed_by: null, closed_by_name: null, closed_at: null,
            opened_at: '2026-09-23T04:00:00.000Z', send_back_from_id: null, skipped_employee_id: null,
            empty_form: false,
        }],
        notes: [{
            id: 3, branch_id: 7, note_date: day, customer_name: 'Bina', customer_mobile: '9123456780',
            requested_employee_id: 2, recorded_by: 9, recorded_by_name: 'Gate',
            recorded_at: '2026-09-23T05:00:00.000Z',
        }],
        roster: [],
    });
});

test('a marked day counts walkings and scopes by RSO', async () => {
    await withReportDb(async () => {
        const all = await getFloorReport(admin, { from: day, to: day, view: 'rsos' });
        assert.equal(all.summary.rosterMarked, true);
        assert.equal(all.summary.walkings, 1);
        assert.equal(all.summary.personal, 1);
        assert.equal(all.summary.voids, 1);
        assert.equal(all.summary.present, 2);
        const farhan = await getFloorReport(admin, { from: day, to: day, employee_id: 1, view: 'records' });
        assert.equal(farhan.summary.walkings, 1);
        assert.equal(farhan.summary.personal, 0);
        assert.equal(farhan.rows.data.every((row) => (
            row.assignedId === 1 || row.requestedId === 1
        )), true);
    }, {
        roster: [
            { branch_id: 7, roster_date: day, employee_id: 1, present: true },
            { branch_id: 7, roster_date: day, employee_id: 2, present: true },
        ],
        visits: [
            {
                id: 10, branch_id: 7, visit_date: day, token_no: 1, status: 'closed', visit_kind: 'walking',
                counts_as_walking: true, assigned_employee_id: 1, requested_employee_id: null,
                consent_to_switch: false, customer_name: 'Asha', customer_mobile: '9876543210',
                purchased: true, kitty_enrolled: true, source: 'gate', source_detail: null,
                close_reason: null, closed_by: null, closed_by_name: null, closed_at: null,
                opened_at: '2026-09-23T04:00:00.000Z', send_back_from_id: null, skipped_employee_id: null,
                empty_form: false,
            },
            {
                id: 11, branch_id: 7, visit_date: day, token_no: 2, status: 'attending', visit_kind: 'personal',
                counts_as_walking: false, assigned_employee_id: 2, requested_employee_id: 2,
                consent_to_switch: false, customer_name: null, customer_mobile: null,
                purchased: null, kitty_enrolled: null, source: null, source_detail: null,
                close_reason: null, closed_by: null, closed_by_name: null, closed_at: null,
                opened_at: '2026-09-23T04:10:00.000Z', send_back_from_id: null, skipped_employee_id: null,
                empty_form: true,
            },
            {
                id: 12, branch_id: 7, visit_date: day, token_no: 3, status: 'void', visit_kind: 'walking',
                counts_as_walking: true, assigned_employee_id: 2, requested_employee_id: null,
                consent_to_switch: false, customer_name: null, customer_mobile: null,
                purchased: null, kitty_enrolled: null, source: null, source_detail: null,
                close_reason: null, closed_by: null, closed_by_name: null, closed_at: null,
                opened_at: '2026-09-23T04:20:00.000Z', send_back_from_id: 2, skipped_employee_id: null,
                empty_form: true,
            },
        ],
        notes: [],
    });
});

test('report people lists active RSOs for the scoped showrooms', async () => {
    await withReportDb(async () => {
        const { people } = await listFloorReportPeople(greeter, 7);
        assert.deepEqual(people.map((row) => row.id), [1, 2]);
    });
});

test('sent back and personal do not count, an incomplete close still does, and a blank purchase is left out of the rate', async () => {
    await withReportDb(async () => {
        const report = await getFloorReport(admin, { from: day, to: day, view: 'records' });
        assert.equal(report.summary.walkings, 2);
        assert.equal(report.summary.personal, 1);
        assert.equal(report.summary.voids, 1);
        assert.equal(report.summary.exceptionCloses, 1);
        assert.equal(report.summary.purchasedYes, 1);
        assert.equal(report.summary.purchasedNo, 0);
        assert.equal(report.summary.purchaseRecorded, 1);
        assert.equal(report.summary.purchaseRate, 1);
        assert.equal(report.exceptions.data.length, 1);
        assert.equal(report.exceptions.data[0].closeReason, 'Left early');
        const days = await getFloorReport(admin, { from: '2026-09-22', to: day, view: 'days' });
        const blank = days.rows.data.find((row) => row.day === '2026-09-22');
        assert.equal(blank.rosterMarked, false);
        assert.equal(blank.walkings, null);
    }, {
        roster: [
            { branch_id: 7, roster_date: day, employee_id: 1, present: true },
        ],
        visits: [
            {
                id: 20, branch_id: 7, visit_date: day, token_no: 1, status: 'closed', visit_kind: 'walking',
                counts_as_walking: true, assigned_employee_id: 1, requested_employee_id: null,
                consent_to_switch: false, customer_name: 'Asha', customer_mobile: null,
                purchased: true, kitty_enrolled: null, source: 'gate', source_detail: null,
                close_reason: 'Left early', closed_by: 1, closed_by_name: 'Gate',
                closed_at: '2026-09-23T06:00:00.000Z', opened_at: '2026-09-23T04:00:00.000Z',
                send_back_from_id: null, skipped_employee_id: null, empty_form: false,
            },
            {
                id: 21, branch_id: 7, visit_date: day, token_no: 2, status: 'closed', visit_kind: 'walking',
                counts_as_walking: true, assigned_employee_id: 1, requested_employee_id: null,
                consent_to_switch: false, customer_name: 'Bina', customer_mobile: null,
                purchased: null, kitty_enrolled: null, source: 'other', source_detail: 'Society fair',
                close_reason: null, closed_by: null, closed_by_name: null,
                closed_at: '2026-09-23T07:00:00.000Z', opened_at: '2026-09-23T05:00:00.000Z',
                send_back_from_id: null, skipped_employee_id: null, empty_form: false,
            },
            {
                id: 22, branch_id: 7, visit_date: day, token_no: 3, status: 'void', visit_kind: 'walking',
                counts_as_walking: true, assigned_employee_id: 1, requested_employee_id: null,
                consent_to_switch: false, customer_name: null, customer_mobile: null,
                purchased: true, kitty_enrolled: true, source: 'gate', source_detail: null,
                close_reason: null, closed_by: null, closed_by_name: null, closed_at: null,
                opened_at: '2026-09-23T04:30:00.000Z', send_back_from_id: 1, skipped_employee_id: null,
                empty_form: true,
            },
            {
                id: 23, branch_id: 7, visit_date: day, token_no: 4, status: 'attending', visit_kind: 'personal',
                counts_as_walking: false, assigned_employee_id: 1, requested_employee_id: 1,
                consent_to_switch: false, customer_name: null, customer_mobile: null,
                purchased: false, kitty_enrolled: false, source: 'lead', source_detail: null,
                close_reason: null, closed_by: null, closed_by_name: null, closed_at: null,
                opened_at: '2026-09-23T04:40:00.000Z', send_back_from_id: null, skipped_employee_id: null,
                empty_form: false,
            },
        ],
    });
});
