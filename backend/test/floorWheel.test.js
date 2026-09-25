import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyExceptionClose, applyGive, applyPersonal, applyQueue, applyRsoClose, applyRsoDraft, applySendBack,
    floorStorageError, gateNoteError, mineView, orderPeople, planGive, walkingCount,
} from '../src/services/floorWheel.js';

const person = (id, name, extra = {}) => ({ id, name, empCode: String(id), present: true, blocked: false, openSince: null, ...extra });

const floor = (people, extra = {}) => ({
    people,
    last: null,
    queue: [],
    visits: [],
    seq: 1,
    ...extra,
});

const names = (...people) => orderPeople(people).map((item) => item.name);

test('a marked floor with nobody in is not a floor where nobody is free', () => {
    const state = floor([
        person(1, 'Farhan', { present: false }),
        person(2, 'Firoz', { present: false }),
    ], { rosterMarked: true });
    const view = mineView(state, 1);
    assert.equal(view.anyonePresent, false);
    assert.equal(view.nextName, null);
    const busy = mineView(floor([
        person(1, 'Farhan', { blocked: true }),
        person(2, 'Firoz', { present: false }),
    ], { rosterMarked: true }), 2);
    assert.equal(busy.anyonePresent, true);
    assert.equal(busy.nextName, null);
});

test('an open form still counts names ahead before today is marked', () => {
    const farhan = person(1, 'Farhan', { present: false, blocked: true });
    const firoz = person(2, 'Firoz');
    const geeta = person(3, 'Geeta');
    const state = floor([farhan, firoz, geeta], {
        last: { id: 1, name: 'Farhan', empCode: '1', visitId: 9 },
        visits: [{
            id: 9, status: 'attending', kind: 'walking', assignedId: 1,
            counts: true, empty: true, token: 4, consent: false, today: false,
        }],
    });
    const view = mineView(state, 1);
    assert.equal(view.inVisit, true);
    assert.equal(view.present, false);
    assert.equal(view.nextName, 'Firoz');
    assert.equal(view.ahead, 2);
    const out = mineView(floor([person(1, 'Farhan', { present: false }), firoz]), 1);
    assert.equal(out.inVisit, false);
    assert.equal(out.ahead, null);
});

test('a name already with a customer is not counted as ahead of the next walking', () => {
    const state = floor([
        person(1, 'Farhan', { blocked: true }),
        person(2, 'Firoz'),
        person(3, 'Geeta'),
    ]);
    const firoz = mineView(state, 2);
    const geeta = mineView(state, 3);
    assert.equal(firoz.nextName, 'Firoz');
    assert.equal(firoz.ahead, 0);
    assert.equal(geeta.nextName, 'Firoz');
    assert.equal(geeta.ahead, 1);
});

test('order is the next person, not the next letter', () => {
    const farhan = person(1, 'Farhan');
    const firoz = person(2, 'Firoz');
    const geeta = person(3, 'Geeta');
    assert.deepEqual(names(geeta, firoz, farhan), ['Farhan', 'Firoz', 'Geeta']);
    const given = applyGive(floor([farhan, firoz, geeta]));
    assert.equal(given.receiver.name, 'Farhan');
    const second = applyGive(given.state);
    assert.equal(second.receiver.name, 'Firoz');
    assert.notEqual(second.receiver.name, 'Geeta');
});

test('after the last name the same day starts again at the first free name', () => {
    const aarti = person(1, 'Aarti');
    const zara = person(2, 'Zara');
    const first = applyGive(floor([aarti, zara]));
    const second = applyGive(first.state);
    assert.equal(second.receiver.name, 'Zara');
    const third = applyGive(second.state);
    assert.equal(third.ok, false);
    const freed = third.code === 'nobody_free'
        ? applyRsoClose(second.state, {
            visitId: first.visit.id, employeeId: aarti.id,
            fields: { customerName: 'A', customerMobile: '9876543210', purchased: false, kittyEnrolled: false, source: 'gate', notPurchasedReason: 'just_looking' },
        })
        : null;
    assert.equal(freed.ok, true);
    const again = applyGive(freed.state);
    assert.equal(again.receiver.name, 'Aarti');
    assert.equal(walkingCount(again.state, aarti.id), 2);
});

test('a busy or absent name is skipped and does not get a makeup walking', () => {
    const farhan = person(1, 'Farhan', { blocked: true, openSince: '2026-09-21T12:00:00.000Z' });
    const firoz = person(2, 'Firoz', { present: false });
    const geeta = person(3, 'Geeta');
    const heena = person(4, 'Heena');
    const given = applyGive(floor([farhan, firoz, geeta, heena], {
        last: { id: 9, name: 'Esha', empCode: '9', visitId: null },
    }));
    assert.equal(given.receiver.name, 'Geeta');
    assert.equal(given.skipped, true);
    assert.equal(given.visit.skippedId, farhan.id);
    const closed = applyRsoClose(given.state, {
        visitId: given.visit.id, employeeId: geeta.id,
        fields: { customerName: 'A', customerMobile: '9876543210', purchased: true, kittyEnrolled: false, source: 'lead' },
    });
    farhan.blocked = false;
    const state = closed.state;
    state.people = state.people.map((item) => item.id === farhan.id ? { ...item, blocked: false, present: true } : item);
    const next = applyGive(state);
    assert.equal(next.receiver.name, 'Heena');
    assert.notEqual(next.receiver.name, 'Farhan');
});

test('a personal customer and an absent ask do not move the pointer or the walking count', () => {
    const farhan = person(1, 'Farhan');
    const geeta = person(2, 'Geeta');
    const base = floor([farhan, geeta]);
    const personal = applyPersonal(base, { requestedId: geeta.id, choice: 'named' });
    assert.equal(personal.ok, true);
    assert.equal(personal.state.last, null);
    assert.equal(walkingCount(personal.state, geeta.id), 0);
    const away = floor([person(1, 'Farhan', { present: false }), geeta]);
    const other = applyPersonal(away, { requestedId: 1, choice: 'absent_other' });
    assert.equal(other.visit.assignedId, geeta.id);
    assert.equal(other.visit.kind, 'personal');
    assert.equal(other.state.last, null);
    assert.equal(walkingCount(other.state, geeta.id), 0);
});

test('an open form is not an absent ask, even before today is marked', () => {
    const farhan = person(1, 'Farhan', { present: false, blocked: true });
    const geeta = person(2, 'Geeta');
    const state = floor([farhan, geeta]);
    state.visits.push({
        id: 4, status: 'attending', kind: 'walking', requestedId: null, assignedId: farhan.id,
        counts: true, empty: false, token: 4, consent: false, today: false,
    });
    const absent = applyPersonal(state, { requestedId: farhan.id, choice: 'absent_other' });
    assert.equal(absent.ok, false);
    assert.equal(absent.code, 'busy');
    const named = applyPersonal(state, { requestedId: farhan.id, choice: 'named' });
    assert.equal(named.ok, false);
    assert.equal(named.code, 'busy');
    const waited = applyPersonal(state, { requestedId: farhan.id, choice: 'wait' });
    assert.equal(waited.ok, true);
    assert.equal(waited.visit.status, 'waiting_personal');
    assert.equal(waited.state.last, null);
    assert.equal(waited.state.visits.find((visit) => visit.id === 4).status, 'attending');
});

test('a customer who will not wait is personal and does not take the next walking turn', () => {
    const farhan = person(1, 'Farhan', { blocked: true });
    const geeta = person(2, 'Geeta');
    const state = floor([farhan, geeta]);
    state.visits.push({
        id: 9, status: 'attending', kind: 'walking', requestedId: null, assignedId: farhan.id,
        counts: true, empty: true, token: 1, consent: false,
    });
    const handed = applyPersonal(state, { requestedId: farhan.id, choice: 'switch' });
    assert.equal(handed.visit.kind, 'personal');
    assert.equal(handed.visit.consent, true);
    assert.equal(handed.state.last, null);
    const walking = applyGive(handed.state);
    assert.equal(walking.ok, false);
    assert.equal(walking.code, 'nobody_free');
    const notice = mineView(handed.state, farhan.id);
    assert.equal(notice.missed.length, 1);
    assert.equal(notice.missed[0].token, handed.visit.token);
    const heena = person(3, 'Heena');
    const open = handed.state;
    open.people = [...open.people.map((item) => item.id === farhan.id ? { ...item, blocked: false } : item), heena];
    const skipped = applyGive(open);
    assert.equal(skipped.receiver.name, 'Heena');
    assert.notEqual(skipped.receiver.name, 'Farhan');
    farhan.present = false;
    const away = mineView({ ...handed.state, people: handed.state.people.map((item) => item.id === farhan.id ? { ...item, present: false } : item) }, farhan.id);
    assert.equal(away.missed.length, 0);
});

test('a did-not-wait form at another showroom keeps that RSO off this walking', () => {
    const farhan = person(1, 'Farhan', {
        heldElsewhere: true,
        remoteMissed: [{ id: 30, token: 3, assignedId: 9, assignedName: 'Geeta' }],
    });
    const firoz = person(2, 'Firoz');
    const named = applyPersonal(floor([farhan, firoz]), { requestedId: farhan.id, choice: 'named' });
    assert.equal(named.ok, true);
    assert.equal(named.visit.assignedId, farhan.id);
    const given = applyGive(floor([farhan, firoz]));
    assert.equal(given.receiver.name, 'Firoz');
    assert.equal(given.due.name, 'Farhan');
    assert.equal(given.skipped, true);
    const notice = mineView(given.state, farhan.id);
    assert.equal(notice.missed.length, 1);
    assert.equal(notice.missed[0].token, 3);
    assert.equal(notice.missed[0].assignedName, 'Geeta');
});

test('a gate note needs a name and a mobile and does not touch the wheel', () => {
    assert.match(gateNoteError({ name: '', mobile: '9876543210' }), /name/i);
    assert.match(gateNoteError({ name: 'Asha', mobile: null }), /mobile/i);
    assert.equal(gateNoteError({ name: 'Asha', mobile: '9876543210' }), null);
});

test('giving a customer who already has a name does not reopen send-back', () => {
    const farhan = person(1, 'Farhan');
    const state = floor([farhan], { rosterMarked: true });
    state.visits.push({
        id: 4, status: 'waiting_gate', kind: 'walking', requestedId: null, assignedId: null,
        counts: false, empty: false, token: 4, customerName: 'Asha', openedAt: '2026-09-22T04:00:00.000Z', consent: false,
    });
    state.queue.push({ id: 4, at: 1 });
    const given = applyGive(state);
    assert.equal(given.ok, true);
    assert.equal(given.visit.customerName, 'Asha');
    assert.equal(given.visit.empty, false);
    const sent = applySendBack(given.state, { visitId: given.visit.id });
    assert.equal(sent.ok, false);
    assert.equal(sent.code, 'started');
});

test('a started form cannot be sent back, and clearing it can', () => {
    const farhan = person(1, 'Farhan');
    const given = applyGive(floor([farhan, person(2, 'Geeta')]));
    const drafted = applyRsoDraft(given.state, {
        visitId: given.visit.id, employeeId: farhan.id, fields: { customerName: 'Asha' },
    });
    assert.equal(drafted.ok, true);
    assert.equal(drafted.visit.empty, false);
    assert.equal(drafted.visit.kind, 'walking');
    assert.equal(drafted.state.last.id, farhan.id);
    const sent = applySendBack(drafted.state, { visitId: given.visit.id });
    assert.equal(sent.ok, false);
    assert.equal(sent.code, 'started');
    const cleared = applyRsoDraft(drafted.state, {
        visitId: given.visit.id, employeeId: farhan.id, fields: { customerName: '  ' },
    });
    assert.equal(cleared.visit.empty, true);
    assert.equal(applySendBack(cleared.state, { visitId: given.visit.id }).ok, true);
});

test('a later walking closes send-back on the earlier empty form', () => {
    const farhan = person(1, 'Farhan');
    const geeta = person(2, 'Geeta');
    const first = applyGive(floor([farhan, geeta]));
    const second = applyGive(first.state);
    assert.equal(second.receiver.name, 'Geeta');
    const refused = applySendBack(second.state, { visitId: first.visit.id });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'not_latest');
    assert.equal(second.state.visits.find((visit) => visit.id === first.visit.id).status, 'attending');
    assert.equal(second.state.people.find((item) => item.id === farhan.id).present, true);
});

test('send-back keeps the RSO present and moves the pointer past them', () => {
    const farhan = person(1, 'Farhan');
    const geeta = person(2, 'Geeta');
    const given = applyGive(floor([farhan, geeta]));
    const sent = applySendBack(given.state, { visitId: given.visit.id });
    assert.equal(sent.ok, true);
    assert.equal(sent.state.people.find((item) => item.id === farhan.id).present, true);
    assert.equal(walkingCount(sent.state, farhan.id), 0);
    assert.equal(sent.receiver.name, 'Geeta');
    assert.equal(sent.state.last.id, geeta.id);
    const later = applyGive(sent.state);
    assert.equal(later.receiver.name, 'Farhan');
    const refused = applySendBack(sent.state, { visitId: given.visit.id });
    assert.equal(refused.ok, false);
});

test('an RSO already with a customer at another showroom is not the next walking', () => {
    const farhan = person(1, 'Farhan', { away: true });
    const geeta = person(2, 'Geeta');
    const given = applyGive(floor([farhan, geeta]));
    assert.equal(given.ok, true);
    assert.equal(given.visit.assignedId, geeta.id);
    const asked = applyPersonal(floor([farhan, geeta]), { requestedId: farhan.id, choice: 'named' });
    assert.equal(asked.ok, false);
    assert.equal(asked.code, 'busy');
});

test('a customer who will wait hands over the personal customer already waiting when that RSO is free', () => {
    const farhan = person(1, 'Farhan', { blocked: true });
    const state = floor([farhan]);
    state.visits.push({
        id: 40, status: 'waiting_personal', kind: 'personal', requestedId: farhan.id,
        assignedId: null, counts: false, empty: true, token: 4, consent: false,
    });
    const waiting = applyPersonal(state, { requestedId: farhan.id, choice: 'wait' });
    const handed = waiting.state.visits.find((visit) => visit.id === 40);
    const queued = waiting.state.visits.find((visit) => visit.id !== 40);
    assert.equal(waiting.ok, true);
    assert.equal(handed.status, 'attending');
    assert.equal(handed.assignedId, farhan.id);
    assert.equal(handed.counts, false);
    assert.equal(queued.status, 'waiting_personal');
    assert.equal(queued.requestedId, farhan.id);
    assert.equal(waiting.state.last, null);
    const refused = applyPersonal(state, { requestedId: farhan.id, choice: 'switch' });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'not_busy');
});

test('send-back hands the oldest personal waiter to that RSO and the walking to the next name', () => {
    const farhan = person(1, 'Farhan');
    const geeta = person(2, 'Geeta');
    const heena = person(3, 'Heena');
    const given = applyGive(floor([farhan, geeta, heena]));
    const older = applyPersonal(given.state, { requestedId: farhan.id, choice: 'wait' });
    const newer = applyPersonal(older.state, { requestedId: farhan.id, choice: 'wait' });
    const sent = applySendBack(newer.state, { visitId: given.visit.id });
    assert.equal(sent.ok, true);
    assert.equal(sent.visit.status, 'void');
    assert.ok(sent.visit.closedAt);
    assert.equal(sent.receiver.name, 'Geeta');
    assert.equal(sent.state.last.id, geeta.id);
    assert.equal(sent.handed.token, given.visit.token);
    assert.equal(sent.state.people.find((item) => item.id === farhan.id).present, true);
    assert.equal(walkingCount(sent.state, farhan.id), 0);
    const handedPersonal = sent.state.visits.find((visit) => visit.status === 'attending' && visit.assignedId === farhan.id);
    assert.equal(handedPersonal.id, older.visit.id);
    assert.equal(handedPersonal.kind, 'personal');
    assert.equal(handedPersonal.counts, false);
    assert.equal(sent.state.visits.find((visit) => visit.id === newer.visit.id).status, 'waiting_personal');
    assert.equal(planGive(sent.state).receiver.name, 'Heena');
});

test('send-back with nobody else waits at the gate and still hands over a personal waiter', () => {
    const farhan = person(1, 'Farhan');
    const given = applyGive(floor([farhan]));
    const waiting = applyPersonal(given.state, { requestedId: farhan.id, choice: 'wait' });
    const sent = applySendBack(waiting.state, { visitId: given.visit.id });
    assert.equal(sent.ok, true);
    assert.equal(sent.receiver, null);
    assert.equal(sent.queued, true);
    assert.equal(sent.visit.status, 'void');
    assert.equal(sent.visit.assignedId, farhan.id);
    assert.equal(sent.visit.counts, false);
    assert.ok(sent.visit.closedAt);
    const queued = sent.state.visits.find((visit) => visit.status === 'waiting_gate');
    assert.equal(queued.token, sent.visit.token);
    assert.equal(queued.sendBackFromId, farhan.id);
    assert.equal(queued.counts, false);
    const personal = sent.state.visits.find((visit) => visit.status === 'attending' && visit.assignedId === farhan.id);
    assert.equal(personal.id, waiting.visit.id);
    assert.equal(personal.kind, 'personal');
    assert.equal(sent.state.last.id, farhan.id);
    assert.equal(sent.state.last.visitId, null);
    assert.equal(sent.state.people.find((item) => item.id === farhan.id).present, true);
    assert.equal(planGive(sent.state).giveEnabled, false);
});

test('a sent-back walking stays void and that customer stays ahead of a later one', () => {
    const farhan = person(1, 'Farhan', { blocked: true });
    const geeta = person(2, 'Geeta', { blocked: true });
    const state = floor([farhan, geeta], { seq: 10 });
    state.last = { id: farhan.id, name: 'Farhan', empCode: '1', visitId: 1 };
    state.visits.push(
        {
            id: 1, status: 'attending', kind: 'walking', requestedId: null, assignedId: farhan.id,
            counts: true, empty: true, token: 4, openedAt: '2026-09-22T04:00:00.000Z', consent: false,
        },
        {
            id: 2, status: 'attending', kind: 'walking', requestedId: null, assignedId: geeta.id,
            counts: true, empty: true, token: 5, openedAt: '2026-09-22T04:05:00.000Z', consent: false,
        },
    );
    const later = applyQueue(state);
    const sent = applySendBack(later.state, { visitId: 1 });
    assert.equal(sent.visit.status, 'void');
    assert.equal(sent.visit.counts, false);
    const head = sent.state.visits.find((visit) => visit.id === planGive(sent.state).queueHead.id);
    assert.equal(head.token, 4);
    assert.equal(head.status, 'waiting_gate');
    assert.notEqual(head.id, later.visit.id);
});

test('the gate kind cannot be changed when the RSO closes, and an exception close keeps the pointer', () => {
    const farhan = person(1, 'Farhan');
    const given = applyGive(floor([farhan, person(2, 'Geeta')]));
    const closed = applyRsoClose(given.state, {
        visitId: given.visit.id,
        employeeId: farhan.id,
        fields: { customerName: 'Asha', customerMobile: '9876543210', purchased: false, kittyEnrolled: true, source: 'other', sourceOther: 'Wedding card', kind: 'personal', notPurchasedReason: 'no_stock' },
    });
    assert.equal(closed.ok, true);
    assert.equal(closed.visit.kind, 'walking');
    assert.equal(closed.state.last.id, farhan.id);
    const open = applyGive(floor([farhan, person(2, 'Geeta')]));
    const exception = applyExceptionClose(open.state, { visitId: open.visit.id, closedBy: 50, reason: 'Customer left before details' });
    assert.equal(exception.ok, true);
    assert.equal(exception.visit.counts, true);
    assert.equal(exception.visit.closedBy, 50);
    assert.equal(exception.visit.closeReason, 'Customer left before details');
    assert.ok(exception.visit.closedAt);
    assert.equal(exception.state.last.id, farhan.id);
    assert.equal(walkingCount(exception.state, farhan.id), 1);
});

test('two taps from the same snapshot name one RSO; the second tap after the lock names the next', () => {
    const state = floor([person(1, 'Farhan'), person(2, 'Firoz')]);
    const firstPlan = planGive(state);
    const secondPlan = planGive(state);
    assert.equal(firstPlan.receiver.id, secondPlan.receiver.id);
    const first = applyGive(state);
    const second = applyGive(first.state);
    assert.equal(first.receiver.name, 'Farhan');
    assert.equal(second.receiver.name, 'Firoz');
    assert.notEqual(first.visit.id, second.visit.id);
});

test('the personal customer who arrived first is handed over, even with a later id', () => {
    const farhan = person(1, 'Farhan', { blocked: true });
    const state = floor([farhan], { seq: 100 });
    state.visits.push(
        {
            id: 30, status: 'attending', kind: 'walking', requestedId: null, assignedId: farhan.id,
            counts: true, empty: true, token: 1, openedAt: '2026-09-22T03:00:00.000Z', consent: false,
        },
        {
            id: 20, status: 'waiting_personal', kind: 'personal', requestedId: farhan.id, assignedId: null,
            counts: false, empty: true, token: 8, openedAt: '2026-09-22T06:00:00.000Z', consent: false,
        },
        {
            id: 50, status: 'waiting_personal', kind: 'personal', requestedId: farhan.id, assignedId: null,
            counts: false, empty: true, token: 9, openedAt: '2026-09-22T04:00:00.000Z', consent: false,
        },
    );
    const before = mineView(state, farhan.id);
    assert.equal(before.nextTurn.token, 9);
    assert.equal(before.nextTurn.elsewhere, false);
    const closed = applyExceptionClose(state, { visitId: 30, closedBy: 7, reason: 'Customer left' });
    const handed = closed.state.visits.find((visit) => visit.status === 'attending' && visit.assignedId === farhan.id);
    assert.equal(handed.id, 50);
    assert.equal(closed.state.visits.find((visit) => visit.id === 20).status, 'waiting_personal');
});

test('a customer waiting at another showroom is the next turn when they arrived first', () => {
    const farhan = person(1, 'Farhan', {
        blocked: true,
        remoteWaiters: [{ id: 80, token: 12, openedAt: '2026-09-22T03:00:00.000Z', elsewhere: true }],
    });
    const state = floor([farhan]);
    state.visits.push({
        id: 20, status: 'waiting_personal', kind: 'personal', requestedId: farhan.id, assignedId: null,
        counts: false, empty: true, token: 4, openedAt: '2026-09-22T06:00:00.000Z', consent: false,
    });
    const mine = mineView(state, farhan.id);
    assert.equal(mine.nextTurn.token, 12);
    assert.equal(mine.nextTurn.openedAt, '2026-09-22T03:00:00.000Z');
    assert.equal(mine.nextTurn.elsewhere, true);
});

test('an earlier personal customer at another showroom is not skipped for a later one here', () => {
    const farhan = person(1, 'Farhan', { blocked: true });
    const state = floor([farhan], { seq: 100, deferLocalPromote: farhan.id });
    state.visits.push(
        {
            id: 30, status: 'attending', kind: 'walking', requestedId: null, assignedId: farhan.id,
            counts: true, empty: true, token: 1, openedAt: '2026-09-22T03:00:00.000Z', consent: false,
        },
        {
            id: 20, status: 'waiting_personal', kind: 'personal', requestedId: farhan.id, assignedId: null,
            counts: false, empty: true, token: 8, openedAt: '2026-09-22T06:00:00.000Z', consent: false,
        },
    );
    const closed = applyExceptionClose(state, { visitId: 30, closedBy: 7, reason: 'Customer left' });
    assert.equal(closed.state.visits.find((visit) => visit.id === 20).status, 'waiting_personal');
    assert.equal(closed.state.visits.some((visit) => visit.status === 'attending' && visit.assignedId === farhan.id), false);
});

test('the oldest personal waiter is handed over before that RSO can take a gate walking', () => {
    const farhan = person(1, 'Farhan', { blocked: true });
    const geeta = person(2, 'Geeta');
    let state = floor([farhan, geeta]);
    const waiting = applyPersonal(state, { requestedId: farhan.id, choice: 'wait' });
    state = waiting.state;
    const older = applyPersonal(state, { requestedId: farhan.id, choice: 'wait' });
    state = older.state;
    const walking = applyGive(state);
    assert.equal(walking.receiver.name, 'Geeta');
    state.people = state.people.map((item) => item.id === farhan.id ? { ...item, blocked: false } : item);
    state.visits.push({
        id: 90, status: 'attending', kind: 'walking', requestedId: null, assignedId: farhan.id,
        counts: true, empty: true, token: 90, openedAt: '2026-09-22T04:00:00.000Z', consent: false,
    });
    state.people = state.people.map((item) => item.id === farhan.id ? { ...item, blocked: true } : item);
    const closed = applyExceptionClose(state, { visitId: 90, closedBy: 7, reason: 'Number not given' });
    const still = closed.state.visits.find((visit) => visit.status === 'attending' && visit.assignedId === farhan.id);
    assert.equal(still.kind, 'personal');
    assert.equal(still.id, waiting.visit.id);
    const queued = applyQueue(applyGive(closed.state).ok ? closed.state : closed.state);
    assert.equal(planGive(closed.state).receiver?.id === farhan.id, false);
    assert.ok(queued);
});

test('a personal customer waiting at another showroom keeps that RSO off the next walking', () => {
    const farhan = person(1, 'Farhan', { blocked: true, remoteBlocked: true });
    const geeta = person(2, 'Geeta');
    const state = floor([farhan, geeta]);
    state.visits.push({
        id: 9, status: 'attending', kind: 'walking', requestedId: null, assignedId: farhan.id,
        counts: true, empty: true, token: 1, consent: false, today: true,
    });
    const closed = applyExceptionClose(state, { visitId: 9, closedBy: 50, reason: 'Customer left' });
    const row = closed.state.people.find((item) => item.id === farhan.id);
    assert.equal(closed.ok, true);
    assert.equal(row.blocked, true);
    assert.notEqual(planGive(closed.state).receiver?.id, farhan.id);
    assert.equal(planGive(closed.state).receiver?.name, 'Geeta');
});

test('closing a form does not hand a personal customer while that RSO is at another showroom', () => {
    const farhan = person(1, 'Farhan', { blocked: true, away: true });
    const state = floor([farhan]);
    state.visits.push({
        id: 9, status: 'attending', kind: 'walking', requestedId: null, assignedId: farhan.id,
        counts: true, empty: true, token: 1, consent: false,
    });
    state.visits.push({
        id: 10, status: 'waiting_personal', kind: 'personal', requestedId: farhan.id, assignedId: null,
        counts: false, empty: true, token: 2, consent: false,
    });
    const closed = applyExceptionClose(state, { visitId: 9, closedBy: 50, reason: 'Customer left' });
    assert.equal(closed.ok, true);
    const waiting = closed.state.visits.find((visit) => visit.id === 10);
    assert.equal(waiting.status, 'waiting_personal');
    assert.equal(waiting.assignedId, null);
});

test('closing a local form keeps that RSO on the floor while they are with a customer elsewhere', () => {
    const farhan = person(1, 'Farhan', { blocked: false, away: true, openSince: '2026-09-22T04:00:00.000Z' });
    const state = floor([farhan]);
    state.visits.push({
        id: 9, status: 'attending', kind: 'walking', requestedId: null, assignedId: farhan.id,
        counts: true, empty: true, token: 1, consent: false, openedAt: '2026-09-22T04:00:00.000Z',
    });
    const closed = applyExceptionClose(state, { visitId: 9, closedBy: 50, reason: 'Customer left' });
    const row = closed.state.people.find((item) => item.id === farhan.id);
    assert.equal(row.blocked, true);
    assert.equal(row.away, true);
    assert.equal(row.openSince, '2026-09-22T04:00:00.000Z');
    assert.equal(planGive(closed.state).receiver, null);
});

test('a name the pointer has already passed is not inserted as the next walking', () => {
    const esha = person(1, 'Esha');
    const geeta = person(3, 'Geeta');
    const heena = person(4, 'Heena', { present: false });
    const given = applyGive(floor([esha, geeta, heena]));
    const arrived = given.state;
    arrived.people = arrived.people.map((item) => item.id === heena.id ? { ...item, present: true } : item);
    const next = applyGive(arrived);
    assert.notEqual(next.receiver.name, 'Heena');
    assert.equal(next.receiver.name, 'Geeta');
});

test('someone marked in after the pointer has passed them waits until it comes around', () => {
    const esha = person(1, 'Esha', { present: false });
    const farhan = person(2, 'Farhan');
    const firoz = person(3, 'Firoz');
    const geeta = person(4, 'Geeta');
    const state = floor([esha, farhan, firoz, geeta], {
        last: { id: firoz.id, name: 'Firoz', empCode: '3', visitId: 9 },
    });
    state.people = state.people.map((item) => item.id === esha.id ? { ...item, present: true } : item);
    const next = planGive(state);
    assert.equal(next.due.name, 'Geeta');
    assert.equal(next.receiver.name, 'Geeta');
});

test('a missing floor table is not a temporary load error', () => {
    assert.deepEqual(floorStorageError({ code: '42P01' }), {
        status: 503,
        message: 'The floor database update has not been applied.',
        code: 'floor_storage',
    });
    assert.deepEqual(floorStorageError({ code: '42703' }), {
        status: 503,
        message: 'The floor database update has not been applied.',
        code: 'floor_storage',
    });
    assert.equal(floorStorageError({ code: '23505' }), null);
});

test('a new joiner takes the alphabetical gap and does not pull the pointer back', () => {
    const farhan = person(2, 'Farhan');
    const geeta = person(4, 'Geeta');
    const before = planGive(floor([person(5, 'Esha'), farhan, geeta], {
        last: { id: farhan.id, name: 'Farhan', empCode: '2', visitId: 4 },
    }));
    const between = planGive(floor([farhan, person(6, 'Firoz'), geeta], {
        last: { id: farhan.id, name: 'Farhan', empCode: '2', visitId: 4 },
    }));
    assert.equal(before.receiver.name, 'Geeta');
    assert.equal(between.receiver.name, 'Firoz');
});

test('the same name is ordered by employee code, then the next person', () => {
    const later = person(10, 'Farhan', { empCode: 'E10' });
    const earlier = person(2, 'Farhan', { empCode: 'E2' });
    const ordered = orderPeople([later, earlier]);
    assert.equal(ordered[0].empCode, 'E2');
    assert.equal(ordered[1].empCode, 'E10');
    const given = applyGive(floor([later, earlier]));
    assert.equal(given.receiver.empCode, 'E2');
    const second = applyGive(given.state);
    assert.equal(second.receiver.empCode, 'E10');
});

test('a person renamed to the last place, then gone, wraps instead of keeping the old name', () => {
    const esha = person(2, 'Esha');
    const farhan = person(3, 'Farhan');
    const geeta = person(4, 'Geeta');
    const renamed = applyGive(floor([esha, farhan, geeta], {
        last: { id: 1, name: 'Heena', empCode: '9', visitId: null },
    }));
    const stale = applyGive(floor([esha, farhan, geeta], {
        last: { id: 1, name: 'Farhan', empCode: '3', visitId: null },
    }));
    assert.equal(renamed.receiver.name, 'Esha');
    assert.equal(stale.receiver.name, 'Geeta');
});

test('someone who has left still leaves the next walking on the following name', () => {
    const geeta = person(2, 'Geeta');
    const heena = person(3, 'Heena');
    const given = applyGive(floor([geeta, heena], {
        last: { id: 1, name: 'Farhan', empCode: '1', visitId: null },
    }));
    assert.equal(given.receiver.name, 'Geeta');
});

test('a customer already waiting is handed over before one recorded later', () => {
    const farhan = person(1, 'Farhan', { blocked: true });
    const waiting = {
        id: 40, status: 'waiting_gate', kind: 'walking', requestedId: null, assignedId: null,
        counts: false, empty: true, token: 40, openedAt: '2026-09-22T04:00:00.000Z', consent: false,
    };
    const state = floor([farhan], { seq: 80, visits: [waiting], queue: [{ id: 40, at: 40 }] });
    const later = applyQueue(state);
    assert.notEqual(later.visit.id, 40);
    const freed = {
        ...later.state,
        people: later.state.people.map((item) => ({ ...item, blocked: false })),
    };
    const given = applyGive(freed);
    assert.equal(given.visit.id, 40);
});

test('a customer who waited from yesterday counts as today\'s walking when they are given', () => {
    const farhan = person(1, 'Farhan', { blocked: true });
    const queued = applyQueue(floor([farhan], { day: '2026-09-22' }));
    queued.visit.today = false;
    queued.visit.visitDate = '2026-09-21';
    const ready = queued.state;
    ready.people = ready.people.map((item) => ({ ...item, blocked: false }));
    const given = applyGive(ready);
    assert.equal(given.visit.id, queued.visit.id);
    assert.equal(given.visit.today, true);
    assert.equal(given.visit.visitDate, '2026-09-22');
    assert.equal(walkingCount(given.state, farhan.id), 1);
});

test('when everyone is busy the oldest gate customer is the one Give hands over', () => {
    const farhan = person(1, 'Farhan', { blocked: true });
    const state = floor([farhan]);
    const queued = applyQueue(state);
    assert.equal(queued.ok, true);
    assert.equal(planGive(queued.state).giveEnabled, false);
    queued.state.people[0].blocked = false;
    const given = applyGive(queued.state);
    assert.equal(given.visit.id, queued.visit.id);
    assert.equal(given.receiver.name, 'Farhan');
});

test('an RSO on no walking or walking band is skipped by Give, and their count stays', () => {
    const farhan = person(1, 'Farhan', { noWalking: true });
    const firoz = person(2, 'Firoz', { band: { setByName: 'Mina' } });
    const geeta = person(3, 'Geeta');
    const state = floor([farhan, firoz, geeta]);
    const plan = planGive(state);
    assert.equal(plan.due.name, 'Farhan');
    assert.equal(plan.receiver.name, 'Geeta');
    assert.equal(plan.noTaker, false);
    const given = applyGive(state);
    assert.equal(given.receiver.name, 'Geeta');
    assert.equal(walkingCount(given.state, farhan.id), 0);
    assert.equal(walkingCount(given.state, firoz.id), 0);
    assert.equal(walkingCount(given.state, geeta.id), 1);
});

test('when everyone in is off walkings the gate is told, not that nobody is free', () => {
    const state = floor([
        person(1, 'Farhan', { noWalking: true }),
        person(2, 'Firoz', { band: { setByName: 'Mina' } }),
        person(3, 'Geeta', { present: false }),
    ], { rosterMarked: true });
    const plan = planGive(state);
    assert.equal(plan.receiver, null);
    assert.equal(plan.noTaker, true);
    assert.match(plan.message, /No RSO in today is taking walk-ins/);
    const given = applyGive(state);
    assert.equal(given.ok, false);
    assert.equal(given.code, 'no_walking_taker');
    const queued = applyQueue(state);
    assert.equal(queued.ok, true, 'the customer can still wait for a token');
    assert.equal(queued.visit.status, 'waiting_gate');
    queued.state.people = queued.state.people.map((item) => item.id === 1 ? { ...item, noWalking: false } : item);
    const handed = applyGive(queued.state);
    assert.equal(handed.receiver.name, 'Farhan');
    assert.equal(handed.visit.id, queued.visit.id, 'the waiting token is the one handed over');
    const busy = floor([person(1, 'Farhan', { noWalking: true }), person(2, 'Firoz', { blocked: true })]);
    assert.equal(planGive(busy).noTaker, false);
    assert.equal(applyGive(busy).code, 'nobody_free');
});

test('a customer who asks for an RSO off walkings is still handed to them', () => {
    const farhan = person(1, 'Farhan', { noWalking: true });
    const firoz = person(2, 'Firoz', { band: { setByName: 'Mina' } });
    const geeta = person(3, 'Geeta');
    const named = applyPersonal(floor([farhan, firoz, geeta]), { requestedId: firoz.id, choice: 'named' });
    assert.equal(named.ok, true);
    assert.equal(named.visit.assignedId, firoz.id);
    assert.equal(named.visit.kind, 'personal');
    assert.equal(named.visit.counts, false);
    assert.equal(named.state.last, null);
    const busy = floor([person(1, 'Farhan', { noWalking: true, blocked: true }), geeta]);
    busy.visits.push({ id: 5, status: 'attending', kind: 'personal', assignedId: 1, requestedId: 1, counts: false, empty: true, token: 5, consent: false });
    const waits = applyPersonal(busy, { requestedId: 1, choice: 'wait' });
    assert.equal(waits.ok, true);
    assert.equal(waits.visit.status, 'waiting_personal');
    const closed = applyExceptionClose(waits.state, { visitId: 5, closedBy: 8, reason: 'left' });
    const handed = closed.state.visits.find((visit) => visit.id === waits.visit.id);
    assert.equal(handed.status, 'attending');
    assert.equal(handed.assignedId, 1);
    const other = applyPersonal(busy, { requestedId: 1, choice: 'switch' });
    assert.equal(other.visit.assignedId, geeta.id);
});

test('someone else for an absent ask is never an RSO off walkings', () => {
    const state = floor([
        person(1, 'Farhan', { present: false }),
        person(2, 'Firoz', { noWalking: true }),
        person(3, 'Geeta', { band: { setByName: 'Mina' } }),
    ]);
    const other = applyPersonal(state, { requestedId: 1, choice: 'absent_other' });
    assert.equal(other.ok, false);
    assert.equal(other.code, 'no_walking_taker');
});

test('an RSO off walkings is told so, and is not counted as ahead', () => {
    const state = floor([
        person(1, 'Farhan', { noWalking: true }),
        person(2, 'Firoz'),
        person(3, 'Geeta'),
    ], { rosterMarked: true });
    const off = mineView(state, 1);
    assert.equal(off.noWalking, true);
    assert.equal(off.ahead, null);
    assert.equal(off.nextName, 'Firoz');
    assert.equal(mineView(state, 3).ahead, 1);
});

test('a customer who did not buy needs a reason from the list, and Other needs a note', () => {
    const geeta = person(1, 'Geeta', { blocked: true });
    const state = floor([geeta]);
    state.visits.push({ id: 5, status: 'attending', kind: 'walking', assignedId: 1, counts: true, empty: false, token: 5, consent: false });
    const base = { customerName: 'Asha', customerMobile: '9812345678', purchased: false, kittyEnrolled: false, source: 'gate' };
    assert.equal(applyRsoClose(state, { visitId: 5, employeeId: 1, fields: base }).code, 'not_purchased_reason');
    assert.equal(applyRsoClose(state, { visitId: 5, employeeId: 1, fields: { ...base, notPurchasedReason: 'too_far' } }).code, 'not_purchased_reason');
    assert.equal(applyRsoClose(state, { visitId: 5, employeeId: 1, fields: { ...base, notPurchasedReason: 'other', notPurchasedNote: '  ' } }).code, 'not_purchased_note');
    const other = applyRsoClose(state, { visitId: 5, employeeId: 1, fields: { ...base, notPurchasedReason: 'other', notPurchasedNote: ' Wants gold coin ' } });
    assert.equal(other.visit.notPurchasedReason, 'other');
    assert.equal(other.visit.notPurchasedNote, 'Wants gold coin');
    const rate = applyRsoClose(state, { visitId: 5, employeeId: 1, fields: { ...base, notPurchasedReason: 'rate_high', notPurchasedNote: 'ignored' } });
    assert.equal(rate.visit.notPurchasedReason, 'rate_high');
    assert.equal(rate.visit.notPurchasedNote, null);
    const bought = applyRsoClose(state, { visitId: 5, employeeId: 1, fields: { ...base, purchased: true, notPurchasedReason: 'rate_high' } });
    assert.equal(bought.ok, true);
    assert.equal(bought.visit.notPurchasedReason, null, 'a purchase carries no reason');
    const draft = applyRsoDraft(state, { visitId: 5, employeeId: 1, fields: { ...base, purchased: true, notPurchasedReason: 'rate_high' } });
    assert.equal(draft.visit.notPurchasedReason, null);
    const kept = applyRsoDraft(state, { visitId: 5, employeeId: 1, fields: { ...base, notPurchasedReason: 'come_later' } });
    assert.equal(kept.visit.notPurchasedReason, 'come_later');
});
