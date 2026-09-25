/* Walking wheel for the showroom gate.
   Pure: no database. The service loads a snapshot, calls these, and writes
   the result inside the rotation-row lock. */

export const FLOOR_SOURCES = Object.freeze([
    'gate', 'lead', 'reference', 'social', 'google', 'old_customer', 'wedding', 'other',
]);

/* Why a customer did not buy (owner decision 24-Sep-2026). Keep identical to
   the CHECK in db/migrations/2026_09_30_floor_not_purchased_reason.sql and the
   list on My customer. "other" needs a written note. */
export const NOT_PURCHASED_REASONS = Object.freeze([
    'rate_high', 'design_not_liked', 'just_looking', 'come_later', 'no_stock', 'other',
]);

export const NOT_PURCHASED_LABELS = Object.freeze({
    rate_high: 'Rate zyada',
    design_not_liked: 'Design pasand nahi',
    just_looking: 'Sirf dekhne aaye',
    come_later: 'Baad me aayenge',
    no_stock: 'Stock nahi tha',
    other: 'Other',
});

/** The reason and note a form can hold: only on "did not purchase", and a
    note only with "other". Anything else is cleared, never kept stale. */
const notBoughtFields = (purchased, reason, note) => {
    if (purchased !== false || !NOT_PURCHASED_REASONS.includes(reason)) return { reason: null, note: null };
    return { reason, note: reason === 'other' ? (String(note || '').trim() || null) : null };
};

export const GATE_ROLES = Object.freeze([
    'greeter', 'floor_manager', 'manager', 'branch_manager', 'admin', 'super_admin',
]);

export const EXCEPTION_CLOSE_ROLES = Object.freeze([
    'floor_manager', 'manager', 'branch_manager', 'admin', 'super_admin',
]);

/* Walking band stays until someone removes it, so it is set by the same
   roles that may close a form the RSO could not finish. A greeter marks
   only today's "no walking". */
export const WALKING_BAND_ROLES = EXCEPTION_CLOSE_ROLES;

const compareText = (left, right) => String(left || '').localeCompare(String(right || ''), 'en', { sensitivity: 'base', numeric: true });

export const comparePeople = (left, right) => {
    const byName = compareText(left.name, right.name);
    if (byName) return byName;
    return compareText(left.empCode, right.empCode);
};

export const orderPeople = (people) => [...people].sort(comparePeople);

/** Index of the next name after whoever last received a walking.
    A person who has left the showroom still occupies their alphabetical place:
    the next walking is the following active name, or the first name when they
    were last. No saved pointer means the first name. */
export const startIndex = (ordered, last) => {
    if (!ordered.length) return 0;
    if (!last?.id && !last?.name) return 0;
    const here = ordered.findIndex((person) => person.id === last.id);
    if (here >= 0) return (here + 1) % ordered.length;
    const after = ordered.findIndex((person) => comparePeople(person, last) > 0);
    return after === -1 ? 0 : after;
};

const syncHeld = (state) => {
    for (const person of state.people) {
        const here = state.visits.some((visit) => (
            visit.status === 'attending' && visit.consent === true
            && visit.requestedId === person.id && visit.assignedId !== person.id
        ));
        person.held = person.heldElsewhere === true || here;
    }
};

/** Kept off walkings: "no walking" today, or a walking band at this
    showroom. A customer who asks for them by name still reaches them. */
export const offWalking = (person) => person?.noWalking === true || Boolean(person?.band);

/** Free for a walking: in today, taking walkings, not with a customer here
    or at another showroom, and not still skipped because a customer who
    asked for them did not wait. */
export const isEligible = (person) => (
    person.present === true && person.blocked !== true && person.held !== true && person.away !== true
    && !offWalking(person)
);

/** Someone is in, and every one of them is off walkings. Nobody will ever
    come free for a walking until the floor is changed. */
const nobodyTakesWalking = (people) => (
    people.some((person) => person.present === true)
    && people.every((person) => person.present !== true || offWalking(person))
);

/* Owner, 24-Sep-2026: Give stays off, but the customer can still wait. A
   waiting token is handed over by Give as soon as an RSO who takes walk-ins
   is free, exactly like a queue when nobody is free. */
export const NO_TAKER_MESSAGE = 'No RSO in today is taking walk-ins yet. Everyone in is on no walking or walking band. The customer can wait: they are handed to the first RSO who takes walk-ins.';

/** Free to be asked for. A personal request is not a walking, so the
    "did not wait" skip does not apply. Someone already with a customer
    at another showroom is not free. */
const isFree = (person) => person.present === true && person.blocked !== true && person.away !== true;

const attendingHere = (state, personId) => state.visits.some((visit) => (
    visit.status === 'attending' && visit.assignedId === personId
));

export const firstEligible = (ordered, start) => {
    if (!ordered.length) return null;
    for (let step = 0; step < ordered.length; step += 1) {
        const person = ordered[(start + step) % ordered.length];
        if (isEligible(person)) return person;
    }
    return null;
};

const firstEligibleAfter = (ordered, personId) => {
    const here = ordered.findIndex((person) => person.id === personId);
    if (here < 0) return firstEligible(ordered, 0);
    for (let step = 1; step <= ordered.length; step += 1) {
        const person = ordered[(here + step) % ordered.length];
        if (person.id !== personId && isEligible(person)) return person;
    }
    return null;
};

/** Present names who will receive a walking before this RSO.
    Someone already with a customer, away, or held is not ahead of the next walking.
    An open form still has a place in that order before today is marked. */
export const presentAhead = (ordered, start, personId, inVisit = false) => {
    if (!ordered.length) return null;
    let ahead = 0;
    for (let step = 0; step < ordered.length; step += 1) {
        const person = ordered[(start + step) % ordered.length];
        if (person.id === personId) return (person.present || inVisit) ? ahead : null;
        if (isEligible(person)) ahead += 1;
    }
    return null;
};

const clone = (state) => ({
    people: state.people.map((person) => ({ ...person })),
    last: state.last ? { ...state.last } : null,
    queue: state.queue.map((item) => ({ ...item })),
    visits: state.visits.map((visit) => ({ ...visit })),
    seq: state.seq,
    rosterMarked: state.rosterMarked,
    day: state.day,
    deferLocalPromote: state.deferLocalPromote ?? null,
    deferLocalPromoteIds: [...(state.deferLocalPromoteIds || [])],
});

const personById = (state, id) => state.people.find((person) => person.id === id) || null;

const block = (state, id, openSince) => {
    const person = personById(state, id);
    if (person) {
        person.blocked = true;
        person.openSince = openSince;
    }
};

const unblockIfClear = (state, id) => {
    const still = state.visits.some((visit) => (
        (visit.status === 'attending' && visit.assignedId === id)
        || (visit.status === 'waiting_personal' && visit.requestedId === id)
    ));
    const person = personById(state, id);
    if (person && !still) {
        if (person.away === true || person.remoteBlocked === true) person.blocked = true;
        else {
            person.blocked = false;
            person.openSince = null;
        }
    }
};

export const planGive = (state) => {
    syncHeld(state);
    const ordered = orderPeople(state.people);
    const anyPresent = ordered.some((person) => person.present);
    if (!anyPresent) {
        return { ok: false, code: 'roster_empty', message: 'Mark who is in before giving a walking.' };
    }
    const start = startIndex(ordered, state.last);
    const due = ordered[start] || null;
    const receiver = firstEligible(ordered, start);
    const queue = [...state.queue].sort((left, right) => left.at - right.at || left.id - right.id);
    const noTaker = !receiver && nobodyTakesWalking(ordered);
    return {
        ok: true,
        noTaker,
        message: noTaker ? NO_TAKER_MESSAGE : undefined,
        giveEnabled: Boolean(receiver),
        due,
        receiver,
        skipped: Boolean(due && receiver && due.id !== receiver.id),
        queueHead: queue[0] || null,
        ordered,
        start,
    };
};

const allocate = (state) => {
    const id = state.seq;
    state.seq += 1;
    return id;
};

const remember = (state, person, visitId) => {
    state.last = { id: person.id, name: person.name, empCode: person.empCode, visitId };
};

/** Arrival order for customers waiting at the gate. A sent-back customer
    keeps the time they first arrived, so a new row does not jump the line. */
export const queueArrival = (visit) => {
    const time = visit?.openedAt ? new Date(visit.openedAt).getTime() : NaN;
    return Number.isFinite(time) ? time : visit.id;
};

const oldestFirst = (left, right) => queueArrival(left) - queueArrival(right) || left.id - right.id;

/** The left visit reached the floor before the right one. The same arrival
    time keeps the earlier record, the lower id. */
export const arrivedBefore = (left, right) => {
    const byTime = queueArrival(left) - queueArrival(right);
    if (byTime) return byTime < 0;
    return Number(left?.id) < Number(right?.id);
};

/** Assign the oldest gate customer, or a new one, to the next free name.
    Moves the pointer. Does nothing in the background: the caller taps Give. */
export const applyGive = (state) => {
    const plan = planGive(state);
    if (!plan.ok) return { ok: false, ...plan };
    if (!plan.receiver && plan.noTaker) return { ok: false, code: 'no_walking_taker', message: NO_TAKER_MESSAGE, plan };
    if (!plan.receiver) return { ok: false, code: 'nobody_free', message: 'No RSO is free. The customer waits at the gate.', plan };
    const next = clone(state);
    const receiver = personById(next, plan.receiver.id);
    let visit;
    if (plan.queueHead) {
        visit = next.visits.find((item) => item.id === plan.queueHead.id);
        if (!visit) return { ok: false, code: 'queue_missing', message: 'The waiting customer could not be found.' };
        next.queue = next.queue.filter((item) => item.id !== plan.queueHead.id);
        visit.status = 'attending';
        visit.kind = 'walking';
        visit.assignedId = receiver.id;
        visit.counts = true;
        visit.empty = !formStarted(visit);
        if (visit.today === false) {
            visit.today = true;
            if (next.day) visit.visitDate = next.day;
        }
    } else {
        const id = allocate(next);
        visit = {
            id,
            status: 'attending',
            kind: 'walking',
            requestedId: null,
            assignedId: receiver.id,
            counts: true,
            empty: true,
            token: id,
            openedAt: new Date().toISOString(),
            consent: false,
        };
        next.visits.push(visit);
    }
    if (plan.skipped && plan.due) visit.skippedId = plan.due.id;
    block(next, receiver.id, visit.openedAt);
    remember(next, receiver, visit.id);
    return { ok: true, state: next, visit, receiver, due: plan.due, skipped: plan.skipped };
};

/** Record a customer at the gate when nobody is free, including when
    nobody in is taking walk-ins yet. Does not assign. */
export const applyQueue = (state) => {
    const plan = planGive(state);
    if (!plan.ok) return { ok: false, ...plan };
    if (plan.receiver) return { ok: false, code: 'someone_free', message: 'An RSO is free. Give this walking instead of leaving the customer waiting.' };
    const next = clone(state);
    const id = allocate(next);
    const visit = {
        id,
        status: 'waiting_gate',
        kind: 'walking',
        requestedId: null,
        assignedId: null,
        counts: false,
        empty: true,
        token: id,
        openedAt: new Date().toISOString(),
        consent: false,
    };
    next.visits.push(visit);
    next.queue.push({ id: visit.id, at: queueArrival(visit) });
    return { ok: true, state: next, visit, plan };
};

const assignPersonal = (state, { assignedId, requestedId, consent }) => {
    const next = clone(state);
    const id = allocate(next);
    const visit = {
        id,
        status: 'attending',
        kind: 'personal',
        requestedId,
        assignedId,
        counts: false,
        empty: true,
        token: id,
        openedAt: new Date().toISOString(),
        consent: Boolean(consent),
    };
    next.visits.push(visit);
    block(next, assignedId, visit.openedAt);
    return { ok: true, state: next, visit, last: next.last };
};

/* "Someone else" follows the walking order, so an RSO off walkings is not
   that someone. Said plainly when nobody in is taking walk-ins. */
const nobodyForOther = (ordered) => (nobodyTakesWalking(ordered)
    ? { ok: false, code: 'no_walking_taker', message: 'No RSO in today is taking walk-ins, so nobody else can see them.' }
    : { ok: false, code: 'nobody_free', message: 'No RSO is free.' });

/** A customer who asks for an RSO by name. Personal: the walking pointer
    and walking counts stay. "No walking" and walking band do not apply,
    because they only keep that RSO off the walking order. */
export const applyPersonal = (state, { requestedId, choice }) => {
    const ordered = orderPeople(state.people);
    const requested = state.people.find((person) => person.id === requestedId);
    if (!requested) return { ok: false, code: 'unknown_rso', message: 'That RSO is not on this showroom.' };
    const start = startIndex(ordered, state.last);
    syncHeld(state);
    const freeNamed = isFree(requested);
    if (choice === 'named') {
        if (attendingHere(state, requested.id)) return { ok: false, code: 'busy', message: 'That RSO is already with a customer.' };
        if (!requested.present) return { ok: false, code: 'absent', message: 'That RSO is not in today.' };
        if (!freeNamed) return { ok: false, code: 'busy', message: 'That RSO is already with a customer.' };
        return assignPersonal(state, { assignedId: requested.id, requestedId: requested.id, consent: false });
    }
    if (choice === 'absent_other') {
        if (attendingHere(state, requested.id)) return { ok: false, code: 'busy', message: 'That RSO is still with a customer.' };
        if (requested.present) return { ok: false, code: 'present', message: 'That RSO is in. Ask the customer to wait or to see someone else only when they are busy.' };
        const receiver = firstEligible(ordered, start);
        if (!receiver) return nobodyForOther(ordered);
        return assignPersonal(state, { assignedId: receiver.id, requestedId: requested.id, consent: false });
    }
    if (choice === 'wait') {
        if (!requested.present && !attendingHere(state, requested.id)) return { ok: false, code: 'absent', message: 'That RSO is not in today.' };
        if (freeNamed) return { ok: false, code: 'free', message: 'That RSO is free. Give them the customer.' };
        const next = clone(state);
        const withCustomer = requested.away === true || next.visits.some((visit) => (
            visit.status === 'attending' && visit.assignedId === requested.id
        ));
        if (!withCustomer) promoteWaiter(next, requested.id);
        const id = allocate(next);
        const visit = {
            id,
            status: 'waiting_personal',
            kind: 'personal',
            requestedId: requested.id,
            assignedId: null,
            counts: false,
            empty: true,
            token: id,
            openedAt: new Date().toISOString(),
            consent: false,
        };
        next.visits.push(visit);
        block(next, requested.id, personById(next, requested.id)?.openSince || visit.openedAt);
        return { ok: true, state: next, visit, last: next.last };
    }
    if (choice === 'switch') {
        const withCustomer = requested.away === true || state.visits.some((visit) => (
            visit.status === 'attending' && visit.assignedId === requested.id
        ));
        if ((!requested.present && !attendingHere(state, requested.id)) || freeNamed || !withCustomer) return { ok: false, code: 'not_busy', message: 'A switch is only for a customer who will not wait for a busy RSO.' };
        const receiver = firstEligible(ordered, start);
        if (!receiver) return nobodyForOther(ordered);
        return assignPersonal(state, { assignedId: receiver.id, requestedId: requested.id, consent: true });
    }
    return { ok: false, code: 'bad_choice', message: 'Choose how this customer is handed over.' };
};

const promoteWaiter = (state, employeeId) => {
    if (state.deferLocalPromote === employeeId || (state.deferLocalPromoteIds || []).includes(employeeId)) return false;
    const person = personById(state, employeeId);
    if (!person || person.away === true) return false;
    if (state.visits.some((visit) => visit.status === 'attending' && visit.assignedId === employeeId)) return false;
    const waiting = state.visits
        .filter((visit) => visit.status === 'waiting_personal' && visit.requestedId === employeeId)
        .sort(oldestFirst);
    const oldest = waiting[0];
    if (!oldest) return false;
    oldest.status = 'attending';
    oldest.assignedId = employeeId;
    block(state, employeeId, oldest.openedAt);
    return true;
};

const finishVisit = (state, visit, { reason, closedBy, fields }) => {
    visit.status = 'closed';
    visit.closeReason = reason || null;
    visit.closedBy = closedBy ?? null;
    visit.closedAt = new Date().toISOString();
    if (fields) {
        visit.customerName = fields.customerName;
        visit.customerMobile = fields.customerMobile;
        visit.purchased = fields.purchased;
        visit.kittyEnrolled = fields.kittyEnrolled;
        visit.source = fields.source;
        visit.sourceOther = fields.source === 'other' ? (String(fields.sourceOther || '').trim() || null) : null;
        const notBought = notBoughtFields(fields.purchased, fields.notPurchasedReason, fields.notPurchasedNote);
        visit.notPurchasedReason = notBought.reason;
        visit.notPurchasedNote = notBought.note;
        visit.empty = false;
    }
    const ownerId = visit.assignedId;
    unblockIfClear(state, ownerId);
    if (ownerId) promoteWaiter(state, ownerId);
};

const formStarted = (visit) => Boolean(
    String(visit.customerName || '').trim()
    || String(visit.customerMobile || '').trim()
    || typeof visit.purchased === 'boolean'
    || typeof visit.kittyEnrolled === 'boolean'
    || visit.source
);

/** The RSO has started the form. Kind stays whatever the gate set.
    Send-back is only for a form that is still empty. */
export const applyRsoDraft = (state, { visitId, employeeId, fields }) => {
    const next = clone(state);
    const visit = next.visits.find((item) => item.id === visitId);
    if (!visit || visit.status !== 'attending') return { ok: false, code: 'not_open', message: 'That visit is not open.' };
    if (visit.assignedId !== employeeId) return { ok: false, code: 'not_yours', message: 'An RSO updates only their own visit.' };
    const yesNo = (value) => (value === true ? true : value === false ? false : null);
    visit.customerName = String(fields?.customerName || '').trim() || null;
    visit.customerMobile = String(fields?.customerMobile || '').trim() || null;
    visit.purchased = yesNo(fields?.purchased);
    visit.kittyEnrolled = yesNo(fields?.kittyEnrolled);
    visit.source = FLOOR_SOURCES.includes(fields?.source) ? fields.source : null;
    visit.sourceOther = visit.source === 'other' ? (String(fields?.sourceOther || '').trim() || null) : null;
    const notBought = notBoughtFields(visit.purchased, fields?.notPurchasedReason, fields?.notPurchasedNote);
    visit.notPurchasedReason = notBought.reason;
    visit.notPurchasedNote = notBought.note;
    visit.empty = !formStarted(visit);
    return { ok: true, state: next, visit };
};

/** RSO closes a complete form. Kind stays whatever the gate set. */
export const applyRsoClose = (state, { visitId, employeeId, fields }) => {
    const next = clone(state);
    const visit = next.visits.find((item) => item.id === visitId);
    if (!visit || visit.status !== 'attending') return { ok: false, code: 'not_open', message: 'That visit is not open.' };
    if (visit.assignedId !== employeeId) return { ok: false, code: 'not_yours', message: 'An RSO closes only their own visit.' };
    if (!fields?.customerName?.trim()) return { ok: false, code: 'name', message: 'Customer name is required.' };
    if (!fields.customerMobile) return { ok: false, code: 'mobile', message: 'A mobile number is required. A manager closes a visit when the customer will not give one.' };
    if (typeof fields.purchased !== 'boolean' || typeof fields.kittyEnrolled !== 'boolean') {
        return { ok: false, code: 'outcome', message: 'Say whether they purchased and whether they joined kitty.' };
    }
    if (fields.purchased === false) {
        if (!NOT_PURCHASED_REASONS.includes(fields.notPurchasedReason)) {
            return { ok: false, code: 'not_purchased_reason', message: 'Choose why the customer did not buy.' };
        }
        if (fields.notPurchasedReason === 'other' && !String(fields.notPurchasedNote || '').trim()) {
            return { ok: false, code: 'not_purchased_note', message: 'Write why the customer did not buy.' };
        }
    }
    if (!FLOOR_SOURCES.includes(fields.source)) return { ok: false, code: 'source', message: 'Choose where the customer came from.' };
    if (fields.source === 'other' && !String(fields.sourceOther || '').trim()) {
        return { ok: false, code: 'source_other', message: 'Write where the customer came from.' };
    }
    const kind = visit.kind;
    finishVisit(next, visit, { reason: null, closedBy: employeeId, fields: { ...fields, customerName: fields.customerName.trim() } });
    if (visit.kind !== kind) visit.kind = kind;
    return { ok: true, state: next, visit };
};

/** Manager close when the form cannot be completed. The walking still counts.
    The pointer does not move. */
export const applyExceptionClose = (state, { visitId, closedBy, reason }) => {
    const why = String(reason || '').trim();
    if (!why) return { ok: false, code: 'reason', message: 'Write why this visit is being closed.' };
    const next = clone(state);
    const visit = next.visits.find((item) => item.id === visitId);
    if (!visit || visit.status !== 'attending') return { ok: false, code: 'not_open', message: 'That visit is not open.' };
    const counts = visit.counts;
    const last = next.last ? { ...next.last } : null;
    finishVisit(next, visit, { reason: why, closedBy, fields: null });
    visit.counts = counts;
    next.last = last;
    return { ok: true, state: next, visit };
};

/** The RSO did not take the customer and the form is still empty.
    Only while this visit is the pointer's latest walking. */
export const applySendBack = (state, { visitId }) => {
    const next = clone(state);
    syncHeld(next);
    const visit = next.visits.find((item) => item.id === visitId);
    if (!visit || visit.status !== 'attending' || visit.kind !== 'walking') {
        return { ok: false, code: 'not_walking', message: 'Only an open walking can be sent back.' };
    }
    if (!visit.empty) return { ok: false, code: 'started', message: 'The form already has details. It cannot be sent back.' };
    if (!next.last || next.last.visitId !== visit.id) {
        return { ok: false, code: 'not_latest', message: 'A later walking has already been given. Send-back is closed.' };
    }
    const skippedId = visit.assignedId;
    const skipped = personById(next, skippedId);
    visit.status = 'void';
    visit.counts = false;
    visit.closedAt = new Date().toISOString();
    unblockIfClear(next, skippedId);
    const ordered = orderPeople(next.people);
    const receiver = firstEligibleAfter(ordered, skippedId);
    let handed = null;
    let queued = false;
    if (!receiver) {
        const queuedId = allocate(next);
        const queuedVisit = {
            id: queuedId,
            status: 'waiting_gate',
            kind: 'walking',
            requestedId: null,
            assignedId: null,
            counts: false,
            empty: true,
            token: visit.token,
            openedAt: visit.openedAt,
            consent: false,
            sendBackFromId: skippedId,
        };
        next.visits.push(queuedVisit);
        next.queue.push({ id: queuedVisit.id, at: queueArrival(queuedVisit) });
        if (skipped) remember(next, skipped, null);
        queued = true;
    } else {
        const handedId = allocate(next);
        handed = {
            id: handedId,
            status: 'attending',
            kind: 'walking',
            requestedId: null,
            assignedId: receiver.id,
            counts: true,
            empty: true,
            token: visit.token,
            openedAt: new Date().toISOString(),
            consent: false,
            sendBackFromId: skippedId,
        };
        next.visits.push(handed);
        block(next, receiver.id, handed.openedAt);
        remember(next, personById(next, receiver.id), handed.id);
    }
    /* The RSO is free of this walking. A customer who asked for them and
       is already waiting is handed over now, oldest only. That handoff
       does not move the pointer. */
    promoteWaiter(next, skippedId);
    return { ok: true, state: next, visit, handed, receiver: receiver || null, queued, skippedId };
};

export const walkingCount = (state, employeeId) => state.visits.filter((visit) => (
    visit.assignedId === employeeId && visit.counts === true && visit.today !== false
    && visit.status !== 'void' && visit.status !== 'waiting_gate'
)).length;

export const mineView = (state, employeeId) => {
    const plan = planGive(state);
    const ordered = plan.ordered || orderPeople(state.people);
    const start = plan.start ?? startIndex(ordered, state.last);
    const mine = ordered.find((person) => person.id === employeeId) || null;
    const yours = state.visits.find((visit) => visit.status === 'attending' && visit.assignedId === employeeId) || null;
    const waiting = [
        ...state.visits.filter((visit) => visit.status === 'waiting_personal' && visit.requestedId === employeeId),
        ...(mine?.remoteWaiters || []),
    ].sort(oldestFirst);
    const missed = [
        ...state.visits.filter((visit) => visit.status === 'attending' && visit.requestedId === employeeId && mine?.present === true
            && visit.assignedId && visit.assignedId !== employeeId && visit.consent),
        ...(mine?.present === true ? (mine.remoteMissed || []) : []),
    ];
    const queued = plan.queueHead ? state.visits.find((visit) => visit.id === plan.queueHead.id) : null;
    return {
        nextName: plan.receiver?.name || null,
        anyonePresent: ordered.some((person) => person.present === true),
        present: mine?.present === true,
        noWalking: mine?.noWalking === true,
        walkingBand: Boolean(mine?.band),
        noTaker: plan.noTaker === true,
        ahead: mine && !offWalking(mine) ? presentAhead(ordered, start, employeeId, Boolean(yours)) : null,
        walkingCount: walkingCount(state, employeeId),
        inVisit: Boolean(yours),
        yours: yours ? { id: yours.id, token: yours.token, kind: yours.kind, openedAt: yours.openedAt } : null,
        nextTurn: waiting[0] ? {
            id: waiting[0].id,
            token: waiting[0].token,
            openedAt: waiting[0].openedAt,
            elsewhere: waiting[0].elsewhere === true,
        } : null,
        gateNext: !yours && plan.receiver?.id === employeeId && queued
            ? { id: queued.id, token: queued.token, openedAt: queued.openedAt }
            : null,
        missed: missed.map((visit) => ({
            id: visit.id,
            token: visit.token,
            assignedId: visit.assignedId,
            assignedName: visit.assignedName || null,
        })),
        giveEnabled: Boolean(plan.giveEnabled),
    };
};

/** A missing floor table or the sells column. Retrying the same request cannot create them. */
export const floorStorageError = (error) => (
    error?.code === '42P01' || error?.code === '42703'
        ? { status: 503, message: 'The floor database update has not been applied.', code: 'floor_storage' }
        : null
);

export const gateNoteError = ({ name, mobile }) => {
    if (!String(name || '').trim()) return 'Customer name is required.';
    if (!mobile) return 'A valid mobile number is required.';
    return null;
};
