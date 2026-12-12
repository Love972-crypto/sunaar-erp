/* Floor gate on a real PostgreSQL server: "In · no walking" for today,
 * walking band until a manager removes it, and a customer who asks for an
 * RSO by name.
 *
 * The floor tables come from the real migrations
 * (2026_09_27_floor_greeter.sql, then 2026_09_29_floor_no_walking.sql, run
 * twice to prove it is idempotent). Only the branch and employee tables the
 * floor reads are written here.
 *
 * PostgreSQL part: set FLOOR_NO_WALKING_TEST_URL to a NEWLY CREATED EMPTY
 * loopback database named sunaar_floor_no_walking_test_<suffix>, with DB_*
 * pointing at the same database (the suite drives the application pool).
 * The shared guard (helpers/disposableDatabase.js) refuses anything else and
 * skips when the database is missing or not empty. Drop it afterwards.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { getFloorReport } from '../src/services/floorReport.service.js';
import {
    closeAsException, closeAsRso, getBoard, giveWalking, handPersonal, myFloor, queueWalking,
    saveGateNote, saveRoster, setWalkingBand,
} from '../src/services/floor.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('FLOOR_NO_WALKING_TEST_URL', /^sunaar_floor_no_walking_test_[a-z0-9_]+$/, {
    appPool: process.env.FLOOR_NO_WALKING_TEST_URL ? pool : null,
});
after(async () => {
    await disposable.close();
    await pool.end().catch(() => {});
});

const MIGRATIONS = new URL('../db/migrations/', import.meta.url);

const FIXTURE_SQL = `
CREATE SCHEMA core;
CREATE SCHEMA hr;
CREATE SCHEMA crm;
CREATE TABLE core.branches (
    id           INTEGER PRIMARY KEY,
    code         TEXT    NOT NULL,
    name         TEXT    NOT NULL,
    is_active    BOOLEAN NOT NULL DEFAULT TRUE,
    active_since DATE,
    sells        BOOLEAN NOT NULL DEFAULT TRUE
);
-- Production shape: the view does not filter, the service does.
CREATE VIEW core.v_active_branches AS
    SELECT id, code, name, is_active, active_since, sells FROM core.branches;
CREATE TABLE hr.employees (
    id         INTEGER PRIMARY KEY,
    emp_code   TEXT      NOT NULL,
    full_name  TEXT      NOT NULL,
    role       TEXT      NOT NULL,
    is_active  BOOLEAN   NOT NULL DEFAULT TRUE,
    branch_ids INTEGER[] NOT NULL DEFAULT '{}'
);
INSERT INTO core.branches (id, code, name, active_since) VALUES
    (7, 'TST', 'Synthetic showroom', '2020-01-01'),
    (8, 'TS2', 'Other synthetic showroom', '2020-01-01');
INSERT INTO hr.employees (id, emp_code, full_name, role, branch_ids) VALUES
    (1, 'E1', 'Aarti', 'user', '{7}'),
    (2, 'E2', 'Bina', 'user', '{7}'),
    (3, 'E3', 'Chitra', 'user', '{7}'),
    (4, 'E4', 'Deepa', 'user', '{7}'),
    (8, 'M1', 'Mina', 'manager', '{7}'),
    (9, 'G1', 'Gate', 'greeter', '{7}'),
    (10, 'F1', 'Lata', 'floor_manager', '{7}'),
    (11, 'M2', 'Other manager', 'manager', '{8}');
`;

const greeter = { sub: 9, role: 'greeter', account_type: 'employee', full_name: 'Gate', branch_ids: [7] };
const manager = { sub: 8, role: 'manager', account_type: 'employee', full_name: 'Mina', branch_ids: [7] };
const floorManager = { sub: 10, role: 'floor_manager', account_type: 'employee', full_name: 'Lata', branch_ids: [7] };
const otherManager = { sub: 11, role: 'manager', account_type: 'employee', full_name: 'Other manager', branch_ids: [8] };
const aartiUser = { sub: 1, role: 'user', account_type: 'employee', full_name: 'Aarti', branch_ids: [7] };

const person = (board, name) => board.people.find((item) => item.name === name);
const openFor = (board, name) => board.visits.find((visit) => visit.status === 'attending' && visit.assignedName === name);

test('no walking, walking band and asked-for customers on a real floor', {
    skip: disposable.skip,
    timeout: 60000,
}, async (t) => {
    const db = disposable.pool;
    await db.query(FIXTURE_SQL);
    await db.query(await fs.readFile(new URL('2026_09_27_floor_greeter.sql', MIGRATIONS), 'utf8'));
    const noWalkingSql = await fs.readFile(new URL('2026_09_29_floor_no_walking.sql', MIGRATIONS), 'utf8');
    await db.query(noWalkingSql);
    await db.query(noWalkingSql);
    const reasonSql = await fs.readFile(new URL('2026_09_30_floor_not_purchased_reason.sql', MIGRATIONS), 'utf8');
    await db.query(reasonSql);
    await db.query(reasonSql);
    const outboxSql = await fs.readFile(new URL('2026_12_04_floor_np_lead_outbox.sql', MIGRATIONS), 'utf8');
    await db.query(outboxSql);
    await db.query(outboxSql);

    const reset = () => db.query(`TRUNCATE crm.floor_np_lead_outbox, crm.floor_visits, crm.floor_roster, crm.floor_rotation, crm.floor_gate_notes`);
    /* The next business day: today's roster becomes yesterday's. */
    const nextDay = () => db.query(`UPDATE crm.floor_roster SET roster_date = roster_date - 1`);

    await t.test('the columns refuse a no-walking mark on someone who is out', async () => {
        await assert.rejects(db.query(
            `INSERT INTO crm.floor_roster (branch_id, roster_date, employee_id, present, no_walking, marked_by)
             VALUES (7, CURRENT_DATE, 1, FALSE, TRUE, 9)`), (error) => error.code === '23514');
        await assert.rejects(db.query(`INSERT INTO crm.floor_rotation (branch_id, walking_band) VALUES (8, '{}'::jsonb)`),
            (error) => error.code === '23514');
    });

    await t.test('no walking today: the gate marks it, Give skips them, their count stays, and it is gone the next day', async () => {
        await reset();
        await assert.rejects(saveRoster(greeter, 7, [1, 2], [3]), (error) => error.status === 422 && error.code === 'no_walking');
        let board = await saveRoster(greeter, 7, [1, 2, 3], [1]);
        assert.equal(person(board, 'Aarti').noWalking, true);
        assert.equal(person(board, 'Bina').noWalking, false);
        const stored = await db.query(`SELECT employee_id, present, no_walking FROM crm.floor_roster ORDER BY employee_id`);
        assert.deepEqual(stored.rows.map((row) => [row.employee_id, row.present, row.no_walking]),
            [[1, true, true], [2, true, false], [3, true, false], [4, false, false]]);
        assert.equal(board.receiver.name, 'Bina');
        board = await giveWalking(greeter, 7);
        assert.ok(openFor(board, 'Bina'));
        board = await giveWalking(greeter, 7);
        assert.ok(openFor(board, 'Chitra'));
        assert.equal(person(board, 'Aarti').walkingCount, 0);
        assert.equal(person(board, 'Bina').walkingCount, 1);
        assert.equal(person(board, 'Chitra').walkingCount, 1);
        const token = board.visits.find((visit) => visit.assignedName === 'Bina');
        assert.equal(token.skippedName, 'Aarti', 'the token names who the order passed');
        /* A roster save that does not send the list keeps today's mark. */
        board = await saveRoster(greeter, 7, [1, 2, 3]);
        assert.equal(person(board, 'Aarti').noWalking, true);
        const mine = await myFloor(aartiUser);
        assert.equal(mine.noWalking, true);
        assert.equal(mine.ahead, null);
        await db.query(`UPDATE crm.floor_visits SET status = 'closed', closed_at = NOW()`);
        await nextDay();
        board = await getBoard(greeter, 7);
        assert.equal(board.rosterMarked, false);
        assert.equal(person(board, 'Aarti').noWalking, false);
        board = await saveRoster(greeter, 7, [1, 2, 3]);
        assert.equal(person(board, 'Aarti').noWalking, false, 'yesterday\'s no walking does not carry over');
    });

    await t.test('walking band: a manager sets it, Give skips them every day, and removing it is recorded', async () => {
        await reset();
        await saveRoster(greeter, 7, [1, 2, 3], []);
        let board = await setWalkingBand(manager, 7, 2, true);
        assert.equal(person(board, 'Bina').walkingBand.setByName, 'Mina');
        assert.ok(person(board, 'Bina').walkingBand.setAt);
        board = await setWalkingBand(manager, 7, 2, true);
        const once = await db.query(`SELECT walking_band FROM crm.floor_rotation WHERE branch_id = 7`);
        assert.equal(once.rows[0].walking_band.length, 1, 'setting it twice keeps one entry');
        assert.equal(once.rows[0].walking_band[0].set_by, 8);
        assert.equal(once.rows[0].walking_band[0].set_by_role, 'manager');
        assert.equal(once.rows[0].walking_band[0].removed_at, null);
        board = await giveWalking(greeter, 7);
        assert.ok(openFor(board, 'Aarti'));
        board = await giveWalking(greeter, 7);
        assert.ok(openFor(board, 'Chitra'), 'the order passes Bina');
        assert.equal(person(board, 'Bina').walkingCount, 0);
        await db.query(`UPDATE crm.floor_visits SET status = 'closed', closed_at = NOW()`);
        await nextDay();
        await saveRoster(greeter, 7, [1, 2, 3], []);
        board = await getBoard(greeter, 7);
        assert.ok(person(board, 'Bina').walkingBand, 'the band stays the next day');
        assert.equal(board.receiver.name, 'Aarti');
        board = await setWalkingBand(floorManager, 7, 2, false);
        assert.equal(person(board, 'Bina').walkingBand, null);
        const removed = await db.query(`SELECT walking_band FROM crm.floor_rotation WHERE branch_id = 7`);
        const entry = removed.rows[0].walking_band[0];
        assert.equal(removed.rows[0].walking_band.length, 1);
        assert.equal(entry.set_by_name, 'Mina');
        assert.equal(entry.removed_by, 10);
        assert.equal(entry.removed_by_name, 'Lata');
        assert.ok(entry.removed_at);
        board = await setWalkingBand(manager, 7, 2, true);
        const again = await db.query(`SELECT walking_band FROM crm.floor_rotation WHERE branch_id = 7`);
        assert.equal(again.rows[0].walking_band.length, 2, 'a new band is a new entry; the old one stays on record');
    });

    await t.test('only a manager role sets or removes a walking band, and only at their showroom', async () => {
        await reset();
        await saveRoster(greeter, 7, [1, 2], []);
        await assert.rejects(setWalkingBand(greeter, 7, 1, true), (error) => error.status === 403 && error.code === 'role');
        await assert.rejects(setWalkingBand(aartiUser, 7, 1, true), (error) => error.status === 403 && error.code === 'role');
        await assert.rejects(setWalkingBand(otherManager, 7, 1, true), (error) => error.status === 403 && error.code === 'branch');
        await assert.rejects(setWalkingBand(manager, 7, 99, true), (error) => error.status === 422);
        await assert.rejects(setWalkingBand(manager, 7, 1, 'yes'), (error) => error.status === 422 && error.code === 'band');
        const rows = await db.query(`SELECT walking_band FROM crm.floor_rotation WHERE branch_id = 7`);
        assert.deepEqual(rows.rows[0]?.walking_band || [], []);
        const board = await setWalkingBand(floorManager, 7, 1, true);
        assert.equal(person(board, 'Aarti').walkingBand.setByName, 'Lata');
    });

    await t.test('when everyone in is off walkings the gate is told so, and nothing is assigned', async () => {
        await reset();
        await setWalkingBand(manager, 7, 2, true);
        const board = await saveRoster(greeter, 7, [1, 2], [1]);
        assert.equal(board.noTaker, true);
        assert.equal(board.giveEnabled, false);
        assert.equal(board.waiting, true, 'the gate can still record the customer waiting');
        assert.equal(board.receiver, null);
        assert.match(board.message, /No RSO in today is taking walk-ins/);
        await assert.rejects(giveWalking(greeter, 7), (error) => error.status === 409 && error.code === 'no_walking_taker');
        await assert.rejects(handPersonal(greeter, 7, 3, 'absent_other'), (error) => error.status === 409 && error.code === 'no_walking_taker');
        const queued = await queueWalking(greeter, 7);
        assert.equal(queued.queue.length, 1, 'the customer has a waiting token');
        const token = queued.queue[0].token;
        assert.equal(queued.noTaker, true);
        await assert.rejects(giveWalking(greeter, 7), (error) => error.status === 409 && error.code === 'no_walking_taker');
        /* Aarti is marked In: the waiting token is hers on the next Give. */
        const ready = await saveRoster(greeter, 7, [1, 2], []);
        assert.equal(ready.giveEnabled, true);
        assert.equal(ready.receiver.name, 'Aarti');
        const given = await giveWalking(greeter, 7);
        const visit = given.visits.find((item) => item.token === token);
        assert.equal(visit.status, 'attending');
        assert.equal(visit.assignedName, 'Aarti');
        assert.equal(visit.counts, true);
        assert.equal(given.queue.length, 0);
        /* The same when a band is lifted instead. */
        await db.query(`UPDATE crm.floor_visits SET status = 'closed', closed_at = NOW()`);
        await saveRoster(greeter, 7, [1, 2], [1]);
        const again = await queueWalking(greeter, 7);
        const second = again.queue[0].token;
        await setWalkingBand(manager, 7, 2, false);
        const lifted = await giveWalking(greeter, 7);
        assert.equal(lifted.visits.find((item) => item.token === second).assignedName, 'Bina');
    });

    await t.test('asked for by name: free, busy and waiting, will not wait, and absent all work for an RSO off walkings', async () => {
        await reset();
        await setWalkingBand(manager, 7, 2, true);
        let board = await saveRoster(greeter, 7, [1, 2, 3], [1]);
        /* Free: handed to them as personal, the pointer and counts stay. */
        board = await handPersonal(greeter, 7, 1, 'named');
        const aarti = openFor(board, 'Aarti');
        assert.equal(aarti.kind, 'personal');
        assert.equal(aarti.counts, false);
        board = await handPersonal(greeter, 7, 2, 'named');
        assert.equal(openFor(board, 'Bina').kind, 'personal', 'a walking band does not stop an asked-for customer');
        const pointer = await db.query(`SELECT last_employee_id FROM crm.floor_rotation WHERE branch_id = 7`);
        assert.equal(pointer.rows[0].last_employee_id, null);
        assert.equal(person(board, 'Aarti').walkingCount, 0);
        assert.equal(person(board, 'Bina').walkingCount, 0);
        /* Busy, will wait: handed over the moment that form closes. */
        await assert.rejects(handPersonal(greeter, 7, 1, 'named'), (error) => error.status === 409 && error.code === 'busy');
        board = await handPersonal(greeter, 7, 1, 'wait');
        const waiting = board.visits.find((visit) => visit.status === 'waiting_personal');
        assert.equal(waiting.requestedName, 'Aarti');
        board = await closeAsException(manager, aarti.id, 'Customer left');
        const handed = board.visits.find((visit) => visit.id === waiting.id);
        assert.equal(handed.status, 'attending');
        assert.equal(handed.assignedName, 'Aarti');
        /* The RSO sees both of today's customers on My customer. */
        const mine = await myFloor(aartiUser);
        assert.deepEqual(mine.today.map((visit) => [visit.token, visit.kind, visit.status]),
            [[aarti.token, 'personal', 'closed'], [waiting.token, 'personal', 'attending']]);
        assert.equal(mine.today[0].closeReason, 'Customer left');
        assert.equal(mine.today[0].closedByName, 'Mina');
        assert.equal(mine.noWalking, true);
        assert.equal(mine.openVisit.token, waiting.token);
        /* Busy, will not wait: someone else who takes walkings. */
        board = await handPersonal(greeter, 7, 1, 'switch');
        const switched = board.visits.find((visit) => visit.consent === true);
        assert.equal(switched.assignedName, 'Chitra', 'not Bina, who has a walking band');
        assert.equal(switched.kind, 'personal');
        /* Absent: a left note, and nothing assigned. */
        await assert.rejects(saveGateNote(greeter, 7, { requested_employee_id: 1, customer_name: 'Asha', customer_mobile: '9812345678' }),
            (error) => error.status === 409);
        board = await saveGateNote(greeter, 7, { requested_employee_id: 4, customer_name: 'Asha', customer_mobile: '9812345678' });
        assert.equal(board.notes.length, 1);
        assert.equal(board.notes[0].requestedName, 'Deepa');
        const final = await db.query(`SELECT last_employee_id FROM crm.floor_rotation WHERE branch_id = 7`);
        assert.equal(final.rows[0].last_employee_id, null, 'no asked-for customer moved the walking order');
    });

    await t.test('absent and someone else goes to an RSO taking walkings', async () => {
        await reset();
        await saveRoster(greeter, 7, [1, 2, 3], [1]);
        await setWalkingBand(manager, 7, 2, true);
        const board = await handPersonal(greeter, 7, 4, 'absent_other');
        const visit = board.visits.find((item) => item.requestedName === 'Deepa');
        assert.equal(visit.assignedName, 'Chitra');
        assert.equal(visit.kind, 'personal');
    });

    await t.test('a customer who did not buy needs a reason from the list; the database refuses anything else', async () => {
        await reset();
        await saveRoster(greeter, 7, [1], []);
        const board = await giveWalking(greeter, 7);
        const open = openFor(board, 'Aarti');
        const fields = { visit_id: open.id, customer_name: 'Asha', customer_mobile: '9812345678', purchased: false, kitty_enrolled: false, source: 'gate' };
        await assert.rejects(closeAsRso(aartiUser, open.id, fields), (error) => error.status === 422 && error.code === 'not_purchased_reason');
        await assert.rejects(closeAsRso(aartiUser, open.id, { ...fields, not_purchased_reason: 'too_far' }), (error) => error.status === 422);
        await assert.rejects(closeAsRso(aartiUser, open.id, { ...fields, not_purchased_reason: 'other', not_purchased_note: ' ' }),
            (error) => error.status === 422 && error.code === 'not_purchased_note');
        const completed = { ...fields, not_purchased_reason: 'other', not_purchased_note: 'Wants a gold coin' };
        await db.query(`ALTER TABLE crm.floor_np_lead_outbox ADD CONSTRAINT test_refuse_enqueue CHECK (FALSE)`);
        try {
            await assert.rejects(closeAsRso(aartiUser, open.id, completed), (error) => error.code === '23514');
            const visit = await db.query(`SELECT status, purchased FROM crm.floor_visits WHERE id = $1`, [open.id]);
            assert.deepEqual(visit.rows, [{ status: 'attending', purchased: null }]);
        } finally {
            await db.query(`ALTER TABLE crm.floor_np_lead_outbox DROP CONSTRAINT test_refuse_enqueue`);
        }
        await closeAsRso(aartiUser, open.id, completed);
        await assert.rejects(closeAsRso(aartiUser, open.id, completed), (error) => error.code === 'not_open');
        const saved = await db.query(`SELECT status, purchased, not_purchased_reason, not_purchased_note, close_reason FROM crm.floor_visits WHERE id = $1`, [open.id]);
        assert.deepEqual(saved.rows[0], { status: 'closed', purchased: false, not_purchased_reason: 'other', not_purchased_note: 'Wants a gold coin', close_reason: null });
        const queued = await db.query(`SELECT visit_id::text, attempts, delivered_at FROM crm.floor_np_lead_outbox`);
        assert.deepEqual(queued.rows, [{ visit_id: String(open.id), attempts: 0, delivered_at: null }]);
        const bad = (sql) => assert.rejects(db.query(sql), (error) => error.code === '23514');
        await bad(`UPDATE crm.floor_visits SET not_purchased_reason = 'cheap' WHERE id = ${open.id}`);
        await bad(`UPDATE crm.floor_visits SET not_purchased_note = NULL WHERE id = ${open.id}`);
        await bad(`UPDATE crm.floor_visits SET purchased = TRUE WHERE id = ${open.id}`);
    });

    await t.test('turn fairness splits walkings only among RSOs taking walk-ins, and personal visits are not turns', async () => {
        await reset();
        await setWalkingBand(manager, 7, 3, true);
        await saveRoster(greeter, 7, [1, 2, 3, 4], [2]);
        let board = await giveWalking(greeter, 7);
        board = await giveWalking(greeter, 7);
        assert.ok(openFor(board, 'Aarti') && openFor(board, 'Deepa'));
        board = await handPersonal(greeter, 7, 2, 'named');
        const aartiOpen = openFor(board, 'Aarti');
        await closeAsRso(aartiUser, aartiOpen.id, {
            customer_name: 'Asha', customer_mobile: '9812345678', purchased: false, kitty_enrolled: false,
            source: 'gate', not_purchased_reason: 'rate_high',
        });
        /* A form closed before the reason existed. */
        await db.query(`INSERT INTO crm.floor_visits (branch_id, visit_date, token_no, status, visit_kind, assigned_employee_id,
                            counts_as_walking, purchased, customer_name, closed_at, created_by, empty_form)
                        VALUES (7, (NOW() AT TIME ZONE 'Asia/Kolkata')::date, 90, 'closed', 'personal', 4, FALSE, FALSE, 'Old', NOW(), 9, FALSE)`);
        const queued = await db.query(`SELECT visit_id::text FROM crm.floor_np_lead_outbox`);
        assert.deepEqual(queued.rows, [{ visit_id: String(aartiOpen.id) }]);
        const report = await getFloorReport(manager, { view: 'mis', branch_id: 7 });
        const row = (name) => report.analysis.rsos.find((item) => item.name === name);
        assert.equal(row('Aarti').turnsActual, 1);
        assert.equal(row('Aarti').turnsExpected, 1);
        assert.equal(row('Deepa').turnsExpected, 1);
        assert.equal(row('Bina').turnsExpected, 0, 'no walking today keeps Bina out of the split');
        assert.equal(row('Bina').turnsActual, 0, 'her asked-for customer is not a turn');
        assert.equal(row('Bina').keptOffDays, 1);
        assert.equal(row('Chitra').turnsExpected, 0, 'a walking band keeps Chitra out of the split');
        assert.equal(row('Chitra').keptOffDays, 1);
        const reasons = report.analysis.outcomes.notPurchasedReasons;
        assert.deepEqual(reasons.map((item) => [item.label, item.count, item.share]), [
            ['Rate zyada', 1, 0.5], ['No reason recorded', 1, 0.5],
        ]);
    });
});
