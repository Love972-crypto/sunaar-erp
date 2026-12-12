import test from 'node:test';
import assert from 'node:assert/strict';
import { mergePresent, presentDirty, askedBusy, shownIn, failedLoadStatus, floorMark, rosterDirty, savedOff, shownOff } from '../src/pages/floor/presentEdits.js';
import { arrivingHandLine, carriedFromEarlierDay, closeLine, consentAskerLine, elapsedLabel, freeAskLine, gateWaitLine, myPlaceLine, offWalkingLine, openCustomerLine, personalAskPhrase, rsoCloseLine, sendBackLine, stripPlace, waitBehindLine, walkingSentence, willNotWaitLine } from '../src/pages/floor/walkingSentence.js';
test('send-back names who receives that customer', () => {
    const people = [
        { id: 1, name: 'Farhan', present: false },
        { id: 2, name: 'Firoz', present: true },
        { id: 3, name: 'Geeta', present: true, blocked: true },
    ];
    const visit = { id: 10, status: 'attending', kind: 'walking', empty: true, assignedId: 3 };
    assert.equal(sendBackLine({ lastVisitId: 10, people }, visit), 'This customer goes to Firoz. The pointer moves there.');
    assert.equal(sendBackLine({ lastVisitId: 10, people: people.map((person) => ({ ...person, present: false })) }, visit), 'No one else is free. This customer waits at the gate.');
    assert.equal(sendBackLine({ lastVisitId: 9, people }, visit), '');
});

test('send-back names a customer already waiting for a name the pointer passes', () => {
    const people = [
        { id: 1, name: 'Farhan', present: false },
        { id: 2, name: 'Firoz', present: true },
        { id: 3, name: 'Geeta', present: true, blocked: true, attending: { id: 10 } },
        { id: 4, name: 'Heena', present: true, away: true },
        { id: 5, name: 'Jaya', present: true, blocked: true, waitingToken: 11 },
    ];
    const visit = { id: 10, status: 'attending', kind: 'walking', empty: true, assignedId: 3 };
    const board = {
        lastVisitId: 10,
        people,
        visits: [{ id: 20, status: 'waiting_personal', requestedId: 3, token: 6, openedAt: '2026-09-22T05:00:00.000Z' }],
    };
    assert.equal(sendBackLine(board, visit), 'Geeta is handed token 6. Jaya is handed token 11. This customer goes to Firoz. The pointer moves there.');
    const none = people.map((person) => ({ ...person, present: false }));
    assert.equal(sendBackLine({ ...board, people: none }, visit), 'Geeta is handed token 6. No one else is free. This customer waits at the gate.');
});

test('closing an incomplete form names the customer already waiting and keeps the walking', () => {
    const visit = { id: 10, token: 4, status: 'attending', kind: 'walking', counts: true, assignedId: 3 };
    const board = {
        people: [{ id: 3, name: 'Geeta', present: true }],
        visits: [{ id: 20, status: 'waiting_personal', requestedId: 3, token: 6, openedAt: '2026-09-22T05:00:00.000Z' }],
    };
    assert.equal(closeLine(board, visit), 'Geeta is handed token 6. Closing token 4 still counts this walking. The pointer stays.');
    assert.equal(closeLine({ people: [{ id: 3, name: 'Geeta', away: true }] }, visit), 'Closing token 4 still counts this walking. The pointer stays.');
    assert.equal(closeLine(board, { ...visit, counts: false, token: 5 }), 'Geeta is handed token 6. Closing token 5 does not count as a walking. The pointer stays.');
    const consent = {
        id: 11, token: 3, status: 'attending', kind: 'personal', counts: false,
        assignedId: 2, requestedId: 1, consent: true,
    };
    const asked = {
        people: [
            { id: 1, name: 'Farhan', present: true, held: true, waitingToken: 4 },
            { id: 2, name: 'Firoz', present: true },
        ],
    };
    assert.equal(closeLine(asked, consent), 'Farhan is handed token 4. Closing token 3 does not count as a walking. The pointer stays.');
    assert.equal(closeLine({
        people: [{ id: 1, name: 'Farhan', present: false, held: true, waitingToken: 4 }],
    }, consent), 'Closing token 3 does not count as a walking. The pointer stays.');
    assert.equal(closeLine({
        people: [{ id: 1, name: 'Farhan', present: true, held: true, waitingToken: 4, waitingElsewhere: true }],
    }, consent), 'Closing token 3 does not count as a walking. The pointer stays.');
});

test('a form left open since yesterday is not a pile of minutes', () => {
    const start = Date.parse('2026-09-22T04:00:00.000Z');
    assert.equal(elapsedLabel(start, start + 30 * 1000), 'under 1 min');
    assert.equal(elapsedLabel(start, start + 5 * 60 * 1000), '5 min');
    assert.equal(elapsedLabel(start, start + 90 * 60 * 1000), '1 hr 30 min');
    assert.equal(elapsedLabel(start, start + 26 * 60 * 60 * 1000), '1 day 2 hr');
    assert.equal(elapsedLabel(start, start + 48 * 60 * 60 * 1000), '2 days');
});

test('a wait that started yesterday names the day', () => {
    assert.equal(carriedFromEarlierDay('2026-09-21T08:30:00.000Z', '2026-09-22'), true);
    assert.equal(carriedFromEarlierDay('2026-09-22T04:00:00.000Z', '2026-09-22'), false);
    assert.equal(carriedFromEarlierDay('', '2026-09-22'), false);
});

test('a marked floor with nobody in asks who is in', () => {
    const sentence = walkingSentence({
        rosterMarked: true,
        waiting: false,
        message: 'Mark who is in before giving a walking.',
    });
    assert.equal(sentence, 'Mark who is in before giving a walking.');
});

test('everyone busy says no RSO is free', () => {
    assert.equal(walkingSentence({
        rosterMarked: true,
        waiting: true,
        due: { id: 1, name: 'Farhan' },
        people: [{ id: 1, name: 'Farhan', present: true, attending: { id: 9 } }],
    }), 'No RSO is free.');
});

test('a form left open still names the visit before today is marked', () => {
    assert.equal(walkingSentence({
        rosterMarked: true,
        skipped: true,
        due: { id: 1, name: 'Farhan' },
        receiver: { id: 2, name: 'Firoz' },
        people: [{ id: 1, name: 'Farhan', present: false, attending: { id: 9, token: 4 } }],
    }), 'Farhan is still in a visit. This walking goes to Firoz.');
});

test('an absent due name names who receives the walking', () => {
    assert.equal(walkingSentence({
        rosterMarked: true,
        skipped: true,
        due: { id: 1, name: 'Farhan' },
        receiver: { id: 2, name: 'Firoz' },
        people: [{ id: 1, name: 'Farhan', present: false }],
    }), 'Farhan is not in. This walking goes to Firoz.');
});

test('a form still open keeps that name in before today is marked', () => {
    const people = [{ id: 1, present: false, attending: { id: 9 } }];
    assert.equal(presentDirty(people, []), true);
    assert.equal(presentDirty([{ id: 1, present: true, attending: { id: 9 } }], [1]), false);
    assert.equal(shownIn(people[0], []), true);
    assert.equal(shownIn({ id: 2, present: false, away: true }, []), false);
    assert.equal(askedBusy({ present: true, away: true, blocked: false }), true);
    assert.equal(askedBusy({ present: true, blocked: false, attending: null }), false);
});

test('unsaved In and Out ticks are not the saved floor', () => {
    const people = [
        { id: 1, present: true, blocked: true },
        { id: 2, present: true },
    ];
    assert.equal(presentDirty(people, [2]), false);
    assert.equal(presentDirty(people, [1, 2]), false);
    assert.equal(presentDirty(people, []), true);
});

test('a tick changed while the floor is saving is kept, even back on the old floor', () => {
    assert.deepEqual(mergePresent([1, 2], [2], [2], true), [1, 2]);
    assert.deepEqual(mergePresent([2], [2], [2], true), [2]);
});

test('a live refresh keeps In and Out ticks that are not saved', () => {
    assert.deepEqual(mergePresent([1], [1, 2], [1, 2], true), [1]);
    assert.deepEqual(mergePresent([1], [2], [1], true), [2]);
    assert.deepEqual(mergePresent([1], [1, 2], [1], false), [1, 2]);
});

test('a customer waiting here is named with their token', () => {
    assert.equal(walkingSentence({
        rosterMarked: true,
        skipped: true,
        due: { id: 1, name: 'Farhan' },
        receiver: { id: 2, name: 'Firoz' },
        people: [{ id: 1, name: 'Farhan', present: true, waitingToken: 4 }],
    }), 'Farhan is handed token 4. This walking goes to Firoz.');
});

test('a name the pointer passes is handed the customer already waiting', () => {
    assert.equal(walkingSentence({
        rosterMarked: true,
        skipped: true,
        due: { id: 1, name: 'Farhan' },
        receiver: { id: 3, name: 'Geeta' },
        people: [
            { id: 1, name: 'Farhan', present: false },
            { id: 2, name: 'Firoz', present: true, waitingToken: 5 },
            { id: 3, name: 'Geeta', present: true },
        ],
    }), 'Farhan is not in. Firoz is handed token 5. This walking goes to Geeta.');
});

test('a customer waiting at another showroom is named before this gate', () => {
    assert.equal(walkingSentence({
        rosterMarked: true,
        skipped: true,
        due: { id: 1, name: 'Farhan' },
        receiver: { id: 2, name: 'Firoz' },
        people: [{ id: 1, name: 'Farhan', present: true, waitingElsewhere: true, waitingElsewhereToken: 12 }],
    }), 'Farhan has a customer waiting at another showroom, token 12. This walking goes to Firoz.');
});

test('a did-not-wait skip still names the customer already waiting here', () => {
    assert.equal(walkingSentence({
        rosterMarked: true,
        skipped: true,
        due: { id: 1, name: 'Farhan' },
        receiver: { id: 3, name: 'Geeta' },
        people: [
            { id: 1, name: 'Farhan', present: true, held: true, waitingToken: 4 },
            { id: 2, name: 'Firoz', present: true, held: true, waitingToken: 8 },
            { id: 3, name: 'Geeta', present: true },
        ],
    }), 'Farhan was asked for, and that customer did not wait. Farhan is handed token 4. Firoz is handed token 8. This walking goes to Geeta.');
    assert.equal(walkingSentence({
        rosterMarked: true,
        skipped: true,
        due: { id: 1, name: 'Farhan' },
        receiver: { id: 2, name: 'Firoz' },
        people: [{ id: 1, name: 'Farhan', present: true, held: true, waitingElsewhere: true, waitingToken: 4 }],
    }), 'Farhan was asked for, and that customer did not wait. This walking goes to Firoz.');
});

test('send-back names a customer waiting for an RSO a customer did not wait for', () => {
    const people = [
        { id: 1, name: 'Farhan', present: true, blocked: true, attending: { id: 10 } },
        { id: 2, name: 'Firoz', present: true, held: true, waitingToken: 5 },
        { id: 3, name: 'Geeta', present: true },
    ];
    const visit = { id: 10, status: 'attending', kind: 'walking', empty: true, assignedId: 1 };
    assert.equal(
        sendBackLine({ lastVisitId: 10, people, visits: [] }, visit),
        'Firoz is handed token 5. This customer goes to Geeta. The pointer moves there.',
    );
});

test('a due name who is still in a visit is described that way', () => {
    assert.equal(walkingSentence({
        rosterMarked: true,
        skipped: true,
        due: { id: 1, name: 'Farhan' },
        receiver: { id: 2, name: 'Firoz' },
        people: [{ id: 1, name: 'Farhan', present: true, attending: { id: 9 }, held: true }],
    }), 'Farhan is still in a visit. This walking goes to Firoz.');
});

test('not waiting names who they will see, and waiting does not', () => {
  assert.equal(
    willNotWaitLine('Firoz'),
    'If they will not wait, they will see Firoz. Personal. The walking pointer stays.',
  );
  assert.equal(willNotWaitLine(''), '');
});

test('asking for a free RSO says the handoff is personal', () => {
  assert.equal(
    freeAskLine({ name: 'Firoz' }),
    'They will see Firoz. Personal. The walking pointer stays.',
  );
  assert.equal(freeAskLine(null), '');
});

test('an absent ask still names who they asked for after that RSO is in', () => {
    const visit = { kind: 'personal', requestedName: 'Esha', assignedName: 'Heena', status: 'attending' };
    assert.equal(personalAskPhrase({ ...visit, requestedPresent: false }), 'asked for Esha, who is not in');
    assert.equal(personalAskPhrase({ ...visit, requestedPresent: true }), 'asked for Esha');
    assert.equal(personalAskPhrase({ ...visit, consent: true, requestedPresent: true }), '');
});

test('an absent ask does not say they are out while their form is still open', () => {
    const visit = {
        kind: 'personal', requestedId: 1, requestedName: 'Farhan', assignedName: 'Heena',
        status: 'attending', requestedPresent: false,
    };
    const open = [{ id: 1, name: 'Farhan', present: false, attending: { id: 9 } }];
    const out = [{ id: 1, name: 'Farhan', present: false }];
    assert.equal(personalAskPhrase(visit, open), 'asked for Farhan');
    assert.equal(personalAskPhrase(visit, out), 'asked for Farhan, who is not in');
});

test('a customer who waits at the gate is named behind the latest token', () => {
    assert.equal(gateWaitLine({ waiting: true, queue: [] }), 'This customer waits at the gate.');
    assert.equal(gateWaitLine({
        waiting: true,
        queue: [{ token: 7 }, { token: 9 }],
    }), 'This customer waits at the gate, behind token 9.');
    assert.equal(gateWaitLine({ waiting: false, queue: [{ token: 7 }] }), '');
});

test('saving a name who was out hands the customer already waiting', () => {
    const board = {
        people: [
            { id: 1, name: 'Farhan', present: false, waitingToken: 2 },
            { id: 2, name: 'Firoz', present: true, waitingToken: 8 },
        ],
    };
    assert.equal(arrivingHandLine(board, [1, 2]), 'Farhan is handed token 2.');
    assert.equal(arrivingHandLine(board, [2]), '');
    assert.equal(arrivingHandLine({ people: [{ id: 1, name: 'Farhan', present: false, waitingToken: 2, waitingElsewhere: true }] }, [1]), '');
});

test('a customer who will wait behind someone already with a form is named', () => {
    const person = { id: 3, name: 'Geeta', attending: { id: 10, token: 4 } };
    const board = {
        visits: [{ id: 16, status: 'waiting_personal', requestedId: 3, token: 12, openedAt: '2026-09-22T05:30:00.000Z' }],
    };
    assert.equal(waitBehindLine(board, person), 'Token 12 is already waiting. This customer waits behind.');
    assert.equal(waitBehindLine(board, { id: 5, waitingToken: 11 }), 'Token 11 is handed to them now. This customer waits behind.');
    assert.equal(
        waitBehindLine(board, { id: 5, waitingElsewhere: true, waitingElsewhereToken: 9 }),
        'Token 9 is already waiting at another showroom. This customer waits behind.',
    );
    assert.equal(
        waitBehindLine(board, { id: 5, attending: { id: 1 }, waitingElsewhere: true, waitingElsewhereToken: 9 }),
        'Token 9 is already waiting at another showroom. This customer waits behind.',
    );
    assert.equal(
        waitBehindLine(board, { id: 3, attending: { id: 10 }, waitingElsewhere: true, waitingElsewhereToken: 9 }),
        'Token 12 is already waiting. This customer waits behind.',
    );
});

test('a showroom that has not started trading is not an empty visit', () => {
    assert.equal(openCustomerLine({ branchId: null, openVisit: null }, 'ready'), 'No active showroom is assigned.');
    assert.equal(openCustomerLine({ branchId: 7, openVisit: null }, 'ready'), 'You have no open customer.');
    assert.equal(openCustomerLine(null, 'loading'), 'Loading the floor.');
    assert.equal(openCustomerLine(null, 'error'), 'The floor could not be loaded.');
});

test('closing the open form names the customer already waiting here', () => {
    const mine = {
        openVisit: { id: 11 },
        nextTurn: { token: 6, openedAt: '2026-09-22T06:10:00.000Z' },
    };
    assert.equal(rsoCloseLine(mine), 'Closing this form hands token 6 to you.');
    assert.equal(rsoCloseLine({ ...mine, nextTurn: { ...mine.nextTurn, elsewhere: true } }), '');
    assert.equal(rsoCloseLine({ ...mine, openVisit: null }), '');
    assert.equal(consentAskerLine({ askedHand: { name: 'Farhan', token: 4 } }), 'Closing this form hands token 4 to Farhan.');
    assert.equal(consentAskerLine(mine), '');
    assert.equal(consentAskerLine({ askedHand: { name: 'Farhan' } }), '');
});

test('an open form with nobody else free does not invent a next name', () => {
    assert.equal(stripPlace({
        rosterMarked: true, present: true, inVisit: true, nextName: null, ahead: 0,
    }), 'You are with a customer. You stay on the floor while this form is open. Nobody is free for the next walking. 0 present names are ahead. ');
    assert.equal(stripPlace({
        rosterMarked: false, present: false, inVisit: true, nextName: null, ahead: 0,
    }), 'You are with a customer. You stay on the floor while this form is open. The floor has not been marked yet. 0 present names are ahead. ');
});

test('an open form tells the RSO they stay on the floor', () => {
    assert.equal(stripPlace({
        rosterMarked: true, present: false, inVisit: true, nextName: 'Firoz', ahead: 2,
    }), 'You are with a customer. You stay on the floor while this form is open. The next walking goes to Firoz. 2 present names are ahead. ');
    assert.equal(stripPlace({
        rosterMarked: true, present: true, inVisit: true, nextName: 'Firoz', ahead: 1,
    }), 'You are with a customer. You stay on the floor while this form is open. The next walking goes to Firoz. 1 present name is ahead. ');
});

test('an unmarked floor does not tell an RSO that nobody is free', () => {
    assert.equal(stripPlace({
        rosterMarked: false, present: false, inVisit: false, nextName: null, ahead: null,
    }), 'You are not marked in on the floor today. The floor has not been marked yet. ');
});

test('a floor marked with nobody in does not say nobody is free', () => {
    assert.equal(stripPlace({
        rosterMarked: true, anyonePresent: false, present: false, inVisit: false, nextName: null, ahead: null,
    }), 'You are not marked in on the floor today. Nobody is marked in. ');
    assert.equal(stripPlace({
        rosterMarked: true, anyonePresent: false, present: false, inVisit: true, nextName: null, ahead: 0,
    }), 'You are with a customer. You stay on the floor while this form is open. Nobody is marked in. 0 present names are ahead. ');
    assert.equal(stripPlace({
        rosterMarked: true, anyonePresent: true, present: false, inVisit: false, nextName: null, ahead: null,
    }), 'You are not marked in on the floor today. Next walking: nobody is free. ');
});

test('a marked floor with nobody free still says so', () => {
    assert.equal(stripPlace({
        rosterMarked: true, present: true, inVisit: false, nextName: null, ahead: 0,
    }), '0 present names are ahead. Next walking: nobody is free. ');
});

test('the oldest customer waiting at the gate is named on this walking', () => {
    assert.equal(walkingSentence({
        rosterMarked: true,
        due: { id: 2, name: 'Firoz' },
        receiver: { id: 2, name: 'Firoz' },
        queue: [{ id: 13, token: 7 }, { id: 20, token: 8 }],
        people: [{ id: 2, name: 'Firoz', present: true }],
    }), 'This walking goes to Firoz, token 7.');
});

test('the due name is named when they will receive the walking', () => {
    assert.equal(walkingSentence({
        rosterMarked: true,
        due: { id: 1, name: 'Farhan' },
        receiver: { id: 1, name: 'Farhan' },
        people: [{ id: 1, name: 'Farhan', present: true }],
    }), 'This walking goes to Farhan.');
});

test('an RSO off walkings is named as the reason the order passed them', () => {
    const people = [
        { id: 1, name: 'Farhan', present: true, noWalking: true },
        { id: 2, name: 'Firoz', present: true, walkingBand: { setByName: 'Mina' } },
        { id: 3, name: 'Geeta', present: true },
    ];
    const board = { rosterMarked: true, skipped: true, due: { id: 1, name: 'Farhan' }, receiver: { id: 3, name: 'Geeta' }, people, queue: [] };
    assert.equal(walkingSentence(board), 'Farhan is on no walking today. This walking goes to Geeta.');
    assert.equal(walkingSentence({ ...board, due: { id: 2, name: 'Firoz' } }), 'Firoz has a walking band. This walking goes to Geeta.');
});

test('when everyone in is off walkings the sentence says so plainly', () => {
    const message = 'No RSO in today is taking walk-ins. Everyone in is on no walking or walking band. Mark someone In to give this walking.';
    const board = { rosterMarked: true, receiver: null, waiting: false, noTaker: true, message, people: [], queue: [] };
    assert.equal(walkingSentence(board), message);
});

test('send-back never names an RSO off walkings', () => {
    const people = [
        { id: 1, name: 'Farhan', present: true, blocked: true },
        { id: 2, name: 'Firoz', present: true, noWalking: true },
        { id: 3, name: 'Geeta', present: true, walkingBand: { setByName: 'Mina' } },
        { id: 4, name: 'Heena', present: true },
    ];
    const visit = { id: 10, status: 'attending', kind: 'walking', empty: true, assignedId: 1 };
    assert.equal(sendBackLine({ lastVisitId: 10, people }, visit), 'This customer goes to Heena. The pointer moves there.');
});

test('the RSO sees their place in line, or why they have none', () => {
    assert.equal(myPlaceLine({ ahead: 5, nextName: 'Aditya' }), 'You are 6th in line. Next walking: Aditya.');
    assert.equal(myPlaceLine({ ahead: 0, nextName: 'Me' }), 'You are next for a walking.');
    assert.equal(myPlaceLine({ ahead: 1, nextName: 'Aditya' }), 'You are 2nd in line. Next walking: Aditya.');
    assert.equal(myPlaceLine({ ahead: 10, nextName: null }), 'You are 11th in line.');
    assert.equal(myPlaceLine({ ahead: null, nextName: 'Aditya' }), '');
    assert.equal(myPlaceLine({ ahead: 2, inVisit: true }), 'You are with a customer.');
    assert.equal(offWalkingLine({ present: true, noWalking: true }), 'You are on no walking today. Customers who ask for you still come to you. ');
    assert.equal(offWalkingLine({ present: false, walkingBand: true }), 'You have a walking band. Customers who ask for you still come to you. ');
    assert.equal(offWalkingLine({ present: true }), '');
    assert.equal(stripPlace({ present: true, noWalking: true, ahead: null, nextName: 'Firoz' }),
        'You are on no walking today. Customers who ask for you still come to you. Next walking: Firoz. ');
});

test('In, No walking and Out are one control, and a change is unsaved until saved', () => {
    const people = [
        { id: 1, name: 'Farhan', present: true, noWalking: true },
        { id: 2, name: 'Firoz', present: true },
        { id: 3, name: 'Geeta', present: false },
    ];
    assert.deepEqual(savedOff(people), [1]);
    assert.equal(floorMark(people[0], [1, 2], [1]), 'no_walking');
    assert.equal(floorMark(people[1], [1, 2], [1]), 'in');
    assert.equal(floorMark(people[2], [1, 2], [1]), 'out');
    assert.equal(rosterDirty(people, [1, 2], [1]), false);
    assert.equal(rosterDirty(people, [1, 2], []), true);
    assert.equal(rosterDirty(people, [1, 2], [1, 2]), true);
    assert.equal(rosterDirty(people, [2], [1]), true, 'marking them out is a change');
    assert.deepEqual(shownOff(people, [2], [1]), [], 'an out name is not no walking');
});

test('a failed board load with nothing on screen is an error, not endless loading', () => {
    assert.equal(failedLoadStatus(true, false), 'error');
    assert.equal(failedLoadStatus(false, false), 'error');
    assert.equal(failedLoadStatus(false, true), 'error');
    assert.equal(failedLoadStatus(true, true), null);
});

test('a customer who did not buy needs a reason, and Other needs words', async () => {
    const { notPurchasedReady, notPurchasedText, NOT_PURCHASED_OPTIONS } = await import('../src/pages/floor/walkingSentence.js');
    assert.deepEqual(NOT_PURCHASED_OPTIONS.map((item) => item.label),
        ['Rate zyada', 'Design pasand nahi', 'Sirf dekhne aaye', 'Baad me aayenge', 'Stock nahi tha', 'Other']);
    assert.equal(notPurchasedReady({ purchased: true }), true);
    assert.equal(notPurchasedReady({ purchased: false }), false);
    assert.equal(notPurchasedReady({ purchased: false, not_purchased_reason: 'rate_high' }), true);
    assert.equal(notPurchasedReady({ purchased: false, not_purchased_reason: 'other', not_purchased_note: ' ' }), false);
    assert.equal(notPurchasedReady({ purchased: false, not_purchased_reason: 'other', not_purchased_note: 'Gold coin' }), true);
    assert.equal(notPurchasedText({ notPurchasedReason: 'no_stock' }), 'Stock nahi tha');
    assert.equal(notPurchasedText({ notPurchasedReason: 'other', notPurchasedNote: 'Gold coin' }), 'Other: Gold coin');
    assert.equal(notPurchasedText({}), '');
});
