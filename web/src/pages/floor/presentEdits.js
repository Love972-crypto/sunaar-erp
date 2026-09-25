const sameIds = (left, right) => (
    left.length === right.length && left.every((id) => right.includes(id))
);

/** An open visit keeps the name on the floor, including a form left from yesterday. */
export const staysOnFloor = (person) => Boolean(person?.attending)
    || (person?.present === true && (person?.blocked === true || person?.away === true));

/** In on screen: the tick, or an open visit the floor has not saved yet. */
export const shownIn = (person, present) => staysOnFloor(person) || (present || []).includes(person?.id);

/** Not free to be asked for. A customer at another showroom counts even if the busy flag was left off. */
export const askedBusy = (person) => Boolean(person?.blocked || person?.away || person?.attending);

/** In/Out on screen, including a name the open visit keeps marked in. */
const shownPresent = (people, present) => (people || []).filter((person) => (
    staysOnFloor(person) || (present || []).includes(person.id)
)).map((person) => person.id);

/** Unsaved In/Out ticks. Give uses the saved floor, so it stays off until these match. */
export const presentDirty = (people, present) => {
    const server = (people || []).filter((person) => person.present === true).map((person) => person.id);
    return !sameIds(shownPresent(people, present), server);
};

/** Today's saved "In · no walking" names. */
export const savedOff = (people) => (people || [])
    .filter((person) => person.present === true && person.noWalking === true)
    .map((person) => person.id);

/** "No walking" on screen, only for names shown in. */
export const shownOff = (people, present, off) => (people || [])
    .filter((person) => shownIn(person, present) && (off || []).includes(person.id))
    .map((person) => person.id);

/** Unsaved In, No walking or Out. Give uses the saved floor, so it stays off until these match. */
export const rosterDirty = (people, present, off) => (
    presentDirty(people, present) || !sameIds(shownOff(people, present, off), savedOff(people))
);

/** In, No walking or Out, as the row's control shows it. */
export const floorMark = (person, present, off) => {
    if (!shownIn(person, present)) return 'out';
    return (off || []).includes(person?.id) ? 'no_walking' : 'in';
};

/** Status after a board load fails. A live refresh over a board already on
    screen keeps that board (null: leave the status alone). With no board
    yet, the page must say it failed and offer Try again, or it would say
    "Loading" forever. */
export const failedLoadStatus = (keepEdits, hasBoard) => (keepEdits && hasBoard ? null : 'error');

/** Keep unsaved ticks. `baseline` is the last saved floor on a live refresh,
    or the ticks at the moment of a tap. When nothing has changed since that
    list, the server's list is used. A fresh load passes no baseline. */
export const mergePresent = (current, server, baseline, keepEdits) => {
    if (!keepEdits || baseline == null) return server;
    return sameIds(current, baseline) ? server : current;
};
