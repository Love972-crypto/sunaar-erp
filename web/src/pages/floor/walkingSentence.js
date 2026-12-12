/** A local waiter Give or send-back will hand over on this tap. A customer
    waiting at another showroom is not named here. */
const localHandToken = (person) => (
    person?.present && !person.attending && !person.away && !person.waitingElsewhere && person.waitingToken
        ? person.waitingToken
        : null
);

const skipBecause = (board) => {
    const due = board?.due;
    if (!due) return '';
    const person = (board.people || []).find((item) => item.id === due.id);
    if (person?.attending) return `${due.name} is still in a visit`;
    if (!person?.present) return `${due.name} is not in`;
    if (person.away) return `${due.name} is with a customer at another showroom`;
    if (person.walkingBand) return `${due.name} has a walking band`;
    if (person.noWalking) return `${due.name} is on no walking today`;
    if (person.held) {
        const token = localHandToken(person);
        const hand = token ? `. ${due.name} is handed token ${token}` : '';
        return `${due.name} was asked for, and that customer did not wait${hand}`;
    }
    if (person.waitingElsewhere) {
        const token = person.waitingElsewhereToken ? `, token ${person.waitingElsewhereToken}` : '';
        return `${due.name} has a customer waiting at another showroom${token}`;
    }
    if (person.waitingToken) return `${due.name} is handed token ${person.waitingToken}`;
    return `${due.name} has a customer waiting`;
};

/** Names the pointer passes, other than the due name, who are handed the
    customer already waiting for them when Give is tapped. */
const handedAsPointerPasses = (board) => {
    const people = board?.people || [];
    const start = people.findIndex((person) => person.id === board?.due?.id);
    if (start < 0 || !board?.receiver) return '';
    const lines = [];
    for (let step = 0; step < people.length; step += 1) {
        const person = people[(start + step) % people.length];
        if (person.id === board.receiver.id) break;
        if (person.id === board.due.id) continue;
        const token = localHandToken(person);
        if (token) lines.push(`${person.name} is handed token ${token}`);
    }
    return lines.length ? `${lines.join('. ')}. ` : '';
};

/** Asia/Kolkata calendar day, YYYY-MM-DD. */
export const kolkataDay = (value) => {
    const date = value ? new Date(value) : new Date();
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(date);
};

/** A form or a wait that started before today's Kolkata date. */
export const carriedFromEarlierDay = (openedAt, today = kolkataDay()) => {
    const opened = kolkataDay(openedAt);
    return Boolean(opened && today && opened < today);
};

/** The walking strip. An unmarked floor is not the same as a floor where
    everyone is already with a customer. */
export const stripPlace = (mine) => {
    const ahead = Number.isInteger(mine?.ahead) ? mine.ahead : null;
    const aheadLine = ahead == null ? '' : `${ahead} present ${ahead === 1 ? 'name is' : 'names are'} ahead. `;
    const off = offWalkingLine(mine);
    if (mine?.inVisit) {
        const next = mine.nextName
            ? `The next walking goes to ${mine.nextName}. `
            : (mine.rosterMarked === false
                ? 'The floor has not been marked yet. '
                : (mine.anyonePresent === false
                    ? 'Nobody is marked in. '
                    : 'Nobody is free for the next walking. '));
        return `You are with a customer. You stay on the floor while this form is open. ${next}${aheadLine}`;
    }
    if (mine?.rosterMarked === false) return 'You are not marked in on the floor today. The floor has not been marked yet. ';
    if (mine?.anyonePresent === false) return 'You are not marked in on the floor today. Nobody is marked in. ';
    if (mine?.present) return `${off}${aheadLine}Next walking: ${mine.nextName || 'nobody is free'}. `;
    return `You are not marked in on the floor today. Next walking: ${mine.nextName || 'nobody is free'}. `;
};

/** Why the RSO is not in the walking order today. A customer who asks for
    them by name still reaches them. */
export const offWalkingLine = (mine) => {
    if (mine?.walkingBand) return 'You have a walking band. Customers who ask for you still come to you. ';
    if (mine?.present && mine?.noWalking) return 'You are on no walking today. Customers who ask for you still come to you. ';
    return '';
};

const ordinal = (n) => {
    const tens = n % 100;
    if (tens >= 11 && tens <= 13) return `${n}th`;
    return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th'}`;
};

/** The RSO's place in the walking order, in one line. Only when the
    server gave a place: not marked in, off walkings or before today is
    marked there is no place to show. */
export const myPlaceLine = (mine) => {
    if (!Number.isInteger(mine?.ahead)) return '';
    if (mine.inVisit) return 'You are with a customer.';
    if (mine.ahead === 0) return 'You are next for a walking.';
    return `You are ${ordinal(mine.ahead + 1)} in line.${mine.nextName ? ` Next walking: ${mine.nextName}.` : ''}`;
};

/** Who receives a walking that is sent back from this RSO. */
export const nextFreeAfter = (people, personId) => {
    const list = people || [];
    if (!list.length) return null;
    const here = list.findIndex((person) => person.id === personId);
    const start = here < 0 ? 0 : here + 1;
    for (let step = 0; step < list.length; step += 1) {
        const person = list[(start + step) % list.length];
        if (person.id === personId) continue;
        if (person.present && !person.blocked && !person.held && !person.away && !person.noWalking && !person.walkingBand) return person;
    }
    return null;
};

/** Where a sent-back walking goes. Only while it is still the latest empty walking.
    Names the pointer passes are handed the customer already waiting for them. */
const handedOnSendBack = (board, fromId, toId) => {
    const people = board?.people || [];
    const start = people.findIndex((person) => person.id === fromId);
    if (start < 0 || !toId) return '';
    const lines = [];
    for (let step = 1; step < people.length; step += 1) {
        const person = people[(start + step) % people.length];
        if (toId && person.id === toId) break;
        const token = localHandToken(person);
        if (token) lines.push(`${person.name} is handed token ${token}`);
    }
    return lines.length ? `${lines.join('. ')}. ` : '';
};

const oldestRequestedWait = (board, personId) => {
    const rows = (board?.visits || []).filter((visit) => (
        visit.status === 'waiting_personal' && visit.requestedId === personId
    ));
    const at = (visit) => {
        const time = visit.openedAt ? new Date(visit.openedAt).getTime() : NaN;
        return Number.isFinite(time) ? time : visit.id;
    };
    rows.sort((left, right) => at(left) - at(right) || left.id - right.id);
    return rows[0] || null;
};

/** What They will wait does when someone is already waiting for this RSO.
    A customer at another showroom stays ahead. This tap does not claim
    that handoff, because it happens only when the RSO is marked in there. */
export const waitBehindLine = (board, person) => {
    if (!person) return '';
    if (!person.attending && !person.away && person.waitingToken) {
        return `Token ${person.waitingToken} is handed to them now. This customer waits behind.`;
    }
    if (person.attending || person.away) {
        const waiter = oldestRequestedWait(board, person.id);
        if (waiter) return `Token ${waiter.token} is already waiting. This customer waits behind.`;
    }
    if (person.waitingElsewhere) {
        const token = person.waitingElsewhereToken;
        const waiting = token
            ? `Token ${token} is already waiting at another showroom. `
            : 'A customer is already waiting at another showroom. ';
        return `${waiting}This customer waits behind.`;
    }
    return '';
};

/** Saving a newly ticked-in name hands the customer already waiting for them. */
export const arrivingHandLine = (board, presentIds) => {
    const ids = new Set(presentIds || []);
    const lines = [];
    for (const person of board?.people || []) {
        if (person.present === true || !ids.has(person.id)) continue;
        if (person.attending || person.away || person.waitingElsewhere || !person.waitingToken) continue;
        lines.push(`${person.name} is handed token ${person.waitingToken}`);
    }
    return lines.length ? `${lines.join('. ')}.` : '';
};

/** An absent ask stays visible after that RSO is marked in. "Who is not in"
    is only while they are still out. A form left open keeps them on the floor,
    so the token does not call them out. */
export const personalAskPhrase = (visit, people) => {
    if (!visit || visit.kind !== 'personal' || visit.consent) return '';
    if (!visit.requestedName || visit.assignedName === visit.requestedName) return '';
    if (visit.status === 'void' || visit.status === 'waiting_gate' || visit.status === 'waiting_personal') return '';
    const person = (people || []).find((item) => item.id === visit.requestedId);
    const stillOut = person
        ? person.present === false && !person.attending
        : visit.requestedPresent === false;
    if (stillOut) return `asked for ${visit.requestedName}, who is not in`;
    return `asked for ${visit.requestedName}`;
};

/** “They will not wait” sends the customer to the next free name. Waiting does not. */
export const willNotWaitLine = (name) => (
  name
    ? `If they will not wait, they will see ${name}. Personal. The walking pointer stays.`
    : ''
);

/** Asking for an RSO who is free is a personal handoff. The walking pointer stays. */
export const freeAskLine = (person) => (
  person?.name
    ? `They will see ${person.name}. Personal. The walking pointer stays.`
    : ''
);

/** A new customer when nobody is free waits behind whoever is already at the gate. */
export const gateWaitLine = (board) => {
    if (!board?.waiting) return '';
    const queue = board.queue || [];
    const last = queue[queue.length - 1];
    if (!last?.token) return 'This customer waits at the gate.';
    return `This customer waits at the gate, behind token ${last.token}.`;
};

export const sendBackLine = (board, visit) => {
    if (!visit || visit.status !== 'attending' || visit.kind !== 'walking' || !visit.empty) return '';
    if (visit.id !== board?.lastVisitId) return '';
    const next = nextFreeAfter(board?.people, visit.assignedId);
    const assignee = (board?.people || []).find((person) => person.id === visit.assignedId);
    const ownWait = assignee && !assignee.away && !assignee.waitingElsewhere
        ? oldestRequestedWait(board, assignee.id)
        : null;
    const own = ownWait ? `${assignee.name} is handed token ${ownWait.token}. ` : '';
    const passed = handedOnSendBack(board, visit.assignedId, next?.id);
    if (next) return `${own}${passed}This customer goes to ${next.name}. The pointer moves there.`;
    return `${own}${passed}No one else is free. This customer waits at the gate.`;
};

/** What closing an incomplete form does. The walking still counts when it
    already counted, and the oldest customer waiting for that RSO is handed over.
    Closing a form a customer did not wait for also names the RSO they asked
    for, when that person is free to take the customer already waiting here. */
export const closeLine = (board, visit) => {
    if (!visit || visit.status !== 'attending') return '';
    const counted = visit.counts
        ? `Closing token ${visit.token} still counts this walking. The pointer stays.`
        : `Closing token ${visit.token} does not count as a walking. The pointer stays.`;
    const person = (board?.people || []).find((item) => item.id === visit.assignedId);
    const ownWait = person && !person.away && !person.waitingElsewhere
        ? oldestRequestedWait(board, person.id)
        : null;
    const own = ownWait ? `${person.name} is handed token ${ownWait.token}. ` : '';
    const asker = visit.consent
        ? (board?.people || []).find((item) => item.id === visit.requestedId && item.id !== visit.assignedId)
        : null;
    const askerToken = localHandToken(asker);
    const asked = askerToken ? `${asker.name} is handed token ${askerToken}. ` : '';
    return `${own}${asked}${counted}`;
};

/** The one sentence above Give. A floor with nobody marked in is not the
    same as a floor where everyone is already with a customer. When customers
    are already waiting, this names the oldest token, the one Give hands over. */
export const walkingSentence = (board) => {
    const waitingToken = board?.queue?.[0]?.token;
    const token = waitingToken ? `, token ${waitingToken}` : '';
    if (!board?.rosterMarked) return 'Mark who is in before giving a walking.';
    if (board.skipped && board.due && board.receiver) {
        return `${skipBecause(board)}. ${handedAsPointerPasses(board)}This walking goes to ${board.receiver.name}${token}.`;
    }
    if (board.receiver) return `This walking goes to ${board.receiver.name}${token}.`;
    if (board.noTaker) return board.message || 'No RSO in today is taking walk-ins.';
    if (board.waiting) return 'No RSO is free.';
    return board.message || 'Mark who is in before giving a walking.';
};

/** How long a visit has been open. A form left from yesterday is not a pile of minutes. */
export const elapsedLabel = (value, now = Date.now()) => {
    if (!value) return '';
    const started = new Date(value).getTime();
    if (!Number.isFinite(started)) return '';
    const minutes = Math.max(0, Math.floor((now - started) / 60000));
    if (minutes < 1) return 'under 1 min';
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) {
        const rest = minutes % 60;
        return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
    }
    const days = Math.floor(hours / 24);
    const hourRest = hours % 24;
    const dayLabel = days === 1 ? '1 day' : `${days} days`;
    return hourRest ? `${dayLabel} ${hourRest} hr` : dayLabel;
};

/** My customer when there is no form on screen. A showroom that has not
    started trading is not an empty visit. */
export const openCustomerLine = (mine, status) => {
    if (status === 'loading') return 'Loading the floor.';
    if (status === 'error') return 'The floor could not be loaded.';
    if (mine && mine.branchId == null) return 'No active showroom is assigned.';
    return 'You have no open customer.';
};

/** Closing the open form hands the oldest customer waiting here. A customer
    waiting at another showroom is not claimed, because that handoff only
    happens when this RSO is marked in there. */
export const rsoCloseLine = (mine) => {
    const turn = mine?.nextTurn;
    if (!mine?.openVisit || !turn || turn.elsewhere || turn.token == null) return '';
    return `Closing this form hands token ${turn.token} to you.`;
};

/** Closing a form a customer did not wait for hands the RSO they asked for
    the customer already waiting here. The server only sends this when that
    handoff will happen. */
export const consentAskerLine = (mine) => {
    const hand = mine?.askedHand;
    if (!hand?.name || hand.token == null) return '';
    return `Closing this form hands token ${hand.token} to ${hand.name}.`;
};

/** Why a customer did not buy. Same codes as NOT_PURCHASED_REASONS on the
    server and the CHECK on crm.floor_visits (owner decision 24-Sep-2026). */
export const NOT_PURCHASED_OPTIONS = Object.freeze([
    { value: 'rate_high', label: 'Rate zyada' },
    { value: 'design_not_liked', label: 'Design pasand nahi' },
    { value: 'just_looking', label: 'Sirf dekhne aaye' },
    { value: 'come_later', label: 'Baad me aayenge' },
    { value: 'no_stock', label: 'Stock nahi tha' },
    { value: 'other', label: 'Other' },
]);

/** A "did not purchase" close needs a reason, and "Other" needs words.
    A purchase needs neither. */
export const notPurchasedReady = (form) => {
    if (form?.purchased !== false) return true;
    if (!NOT_PURCHASED_OPTIONS.some((option) => option.value === form.not_purchased_reason)) return false;
    return form.not_purchased_reason !== 'other' || Boolean(String(form.not_purchased_note || '').trim());
};

/** The reason as the RSO sees it on today's list. */
export const notPurchasedText = (visit) => {
    const option = NOT_PURCHASED_OPTIONS.find((item) => item.value === visit?.notPurchasedReason);
    if (!option) return '';
    const note = String(visit.notPurchasedNote || '').trim();
    return option.value === 'other' && note ? `Other: ${note}` : option.label;
};
