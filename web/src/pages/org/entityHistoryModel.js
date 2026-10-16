import { orgDate } from './orgReportModel.js';

/* Change history of one master-data record (U166; owner decision OB-28,
   OWNER_DECISIONS_2026-09-14.md thirteenth batch, ref CLEANUP-R3-G3-FU3).

   The server half is GET /api/org/history, served by
   backend/src/services/entityChange.service.js over audit.entity_change_events.
   One row of that reply is:

     { id, entity_type, entity_id, action, actor_type, actor_id, actor_name,
       actor_role, reason, source_ref, before_state, after_state, created_at }

   with { data, pagination: { page, perPage, total, pages } } around it, newest
   first, fixed 15 per page. These are the field names the service selects —
   nothing here is guessed.

   Two rules run through every helper below:
   • Missing data is never shown as zero or blank. An actor the event did not
     record reads "Not available"; an optional reason that was never typed
     reads "Not recorded", because none being given is a fact, not a gap.
   • Role strings are shown EXACTLY as stored. They feed incentive payout
     maths, so nothing here prettifies, re-cases or renames one — and neither
     are the stored field keys, so an admin reads the record the audit table
     actually holds. */

export const NOT_AVAILABLE = 'Not available';
export const NOT_RECORDED = 'Not recorded';

/* Who may read a change. GET /api/org/history is admin-only on purpose
   (states can hold customer dates), and the controller narrows the 'admin'
   entity type to a super admin, exactly as /org/admins is. The panel repeats
   both checks so it can never be mounted on a screen that would widen them —
   it only ever NARROWS what the screen around it already allows. */
export const ENTITY_HISTORY_ROLES = Object.freeze(['super_admin', 'admin']);
export const ENTITY_HISTORY_SUPER_ADMIN_ONLY = Object.freeze(['admin']);

export const maySeeEntityHistory = (user, entityType) => {
    const role = user?.role;
    if (!ENTITY_HISTORY_ROLES.includes(role)) return false;
    if (ENTITY_HISTORY_SUPER_ADMIN_ONLY.includes(entityType)) return role === 'super_admin';
    return true;
};

/** A record id the endpoint will accept (a positive whole number), or null.
 *  Null means there is no record yet — an unsaved form, or a month with no
 *  scheme — and a panel with no record shows nothing rather than an empty
 *  trail that could read as "nobody ever changed this". */
export const historyEntityId = (value) => {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null;
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** The entity id a Kitty cut-off month is audited under. The writer stores
 *  kitty_cutoff events against year*100+month (backend/src/services/
 *  kittyStorage.service.js), not a scheme id, so the month key IS the record.
 *  Anything that is not a YYYY-MM month returns null, and a panel with a null
 *  id shows nothing. */
export const kittyCutoffEntityId = (month) => {
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(month ?? '').trim());
    return match ? Number(match[1]) * 100 + Number(match[2]) : null;
};

/** When the change was recorded, in India time, or "Not available". */
export const historyWhen = (row) => {
    if (!row?.created_at) return NOT_AVAILABLE;
    const text = orgDate(row.created_at, true);
    return text === '—' ? NOT_AVAILABLE : `${text} IST`;
};

/** The person who made the change. An event whose actor name was not
 *  recorded reads "Not available" — never blank, never a zero id. */
export const historyActorName = (row) => {
    const name = typeof row?.actor_name === 'string' ? row.actor_name.trim() : '';
    return name || NOT_AVAILABLE;
};

/** Their role AS STORED. Never renamed, never title-cased: these strings are
 *  payout maths. An event with no role recorded reads "Not available". */
export const historyActorRole = (row) => {
    const role = typeof row?.actor_role === 'string' ? row.actor_role.trim() : '';
    return role || NOT_AVAILABLE;
};

/** The account the change was made from, as stored, e.g. "employee #7". */
export const historyActorAccount = (row) => {
    const type = typeof row?.actor_type === 'string' ? row.actor_type.trim() : '';
    const id = historyEntityId(row?.actor_id);
    if (!type && id === null) return NOT_AVAILABLE;
    return `${type || NOT_AVAILABLE}${id === null ? '' : ` #${id}`}`;
};

/* What each stored action is shown as. Every action reads as stored
   ('update', 'deactivate', 'finalize'), except one whose stored word is not a
   word: owner 16-Oct-2026, a Super admin's undo of a month's finalize is
   stored as 'unfinalize' and reads "Finalize undone". */
export const HISTORY_ACTION_WORDS = Object.freeze({ unfinalize: 'Finalize undone' });

/** The action of the change in words, or "Not available" when none was stored. */
export const historyAction = (row) => {
    const action = typeof row?.action === 'string' ? row.action.trim() : '';
    if (!action) return NOT_AVAILABLE;
    return Object.prototype.hasOwnProperty.call(HISTORY_ACTION_WORDS, action) ? HISTORY_ACTION_WORDS[action] : action;
};

/** The reason typed with the change. A reason is optional on most changes
 *  (required on a few target commands), so "Not recorded" is the fact. */
export const historyReason = (row) => {
    const reason = typeof row?.reason === 'string' ? row.reason.trim() : '';
    return reason || NOT_RECORDED;
};

/** Where the change came from — a route or an import row. */
export const historySource = (row) => {
    const ref = typeof row?.source_ref === 'string' ? row.source_ref.trim() : '';
    return ref || NOT_RECORDED;
};

const isState = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/* How many entries of a stored row list are printed in full before the rest
   are counted. A Target state holds every store_targets row of every selected
   showroom (backend/src/services/targets.service.js readStoreTargetsState) and
   an RSO incentive state holds whole slab, gate and tag lists — printed as one
   JSON string those are a wall of text in a drawer-width column, so the count
   leads and the first entries follow. Nothing is dropped from the fact: the
   count is the whole list's length. This is the text of a list that is on ONE
   side of a change (a create, a delete); a list on both sides is read row by
   row, by historyListChange below. */
const ROWS_SHOWN = 2;

/** One stored value as text. Values are printed as the audit table holds
 *  them: no rounding, no "0" for an absent value, no invented wording. A
 *  stored LIST reads as its length and its first entries — "12 rows: {…}, {…}
 *  · and 10 more" — because the count is the fact an admin can act on and the
 *  whole array is not legible in a column this wide. */
export const historyValueText = (value) => {
    if (value === undefined || value === null) return NOT_RECORDED;
    if (typeof value === 'string') return value.trim() ? value : NOT_RECORDED;
    if (typeof value === 'boolean' || typeof value === 'number') return String(value);
    if (Array.isArray(value)) {
        if (!value.length) return 'No rows';
        const shown = value.slice(0, ROWS_SHOWN).map((entry) => JSON.stringify(entry)).join(', ');
        const rest = value.length - ROWS_SHOWN;
        return `${value.length} ${value.length === 1 ? 'row' : 'rows'}: ${shown}${rest > 0 ? ` · and ${rest} more` : ''}`;
    }
    return JSON.stringify(value);
};

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The audited fields this event changed, as { field, before, after }, in the
 * stored key order (before-state first, then keys only the after-state has).
 * A create has no before state, so every stored field is the change; a delete
 * has no after state, so every stored field is what was lost.
 */
export const historyChangedFields = (row) => {
    const before = isState(row?.before_state) ? row.before_state : null;
    const after = isState(row?.after_state) ? row.after_state : null;
    if (!before && !after) return [];
    const keys = [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])];
    return keys
        .filter((field) => !sameValue(before?.[field], after?.[field]))
        .map((field) => ({ field, before: before ? before[field] : undefined, after: after ? after[field] : undefined }));
};

/* ── What changed INSIDE a list (owner 9-Oct-2026) ───────────────────────

   A save of a month's plan replaces whole lists, so the audited `slabs` of an
   RSO incentive config is every slab row of the month, before and after
   (backend/src/services/targets.service.js readRsoIncentiveState). As two
   values those read "12 rows: {…}, {…} · and 10 more" on both sides, and the
   one rate that moved is not on the screen at all. So a field that holds a
   list on BOTH sides is read row by row: the rows that differ with their
   before and after, the rows added, the rows removed, and the two row counts.
   A list on one side only, and every value that is not a list, keeps
   historyValueText above. */

/* How many rows of one list are spelt out before the rest are counted, and how
   many fields of one row. A month's Diamond and Antique ladders fit; a
   re-finalized payout snapshot, which changes the row of every RSO and holds a
   whole breakdown in each, does not. */
const LIST_ROWS_SHOWN = 12;
const ROW_FIELDS_SHOWN = 6;
/* Rows that share one identity are matched to each other by likeness. Past
   this many pairs to weigh they are matched in order instead: a list of
   hundreds of rows under one identity must not stall the screen. */
const LIKENESS_PAIRS_MAX = 400;
/* One entry past the limit is shown rather than counted: "and 1 more" would
   take the room the entry itself needs. */
const firstFew = (entries, limit) => (entries.length > limit + 1 ? entries.slice(0, limit) : entries);

const rowsText = (count) => (count ? `${count} ${count === 1 ? 'row' : 'rows'}` : 'No rows');
const isBlank = (value) => value === undefined || value === null || (typeof value === 'string' && !value.trim());
const collect = (map, key, value) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
};

/* The stored keys that say WHICH row of a list a row is: the columns the state
   readers key their rows by. store_targets (branch_id, head_slug, tier),
   rso_salary and the payout snapshots (rso_key / subject_key), rso_targets
   (rso_key, head_slug), incentive slabs (head_slug, tier), tag bonuses, gates
   and special tags (staff_class, head_slug, main_category, gate_metric,
   gate_category, tag_id), scorecard parameters and manual values (param_key,
   branch_id), Kitty cut-offs (scheme_name). They do two jobs. They pair a row
   with its earlier self, so "diamond tier 2" is compared with "diamond tier 2"
   when a row above it was added or removed (position alone would report every
   row below that one as changed). And they are what a line prints to name the
   row, as the screen that edits the list names it. PostgreSQL returns a jsonb
   row's keys sorted by length, so the order a row is named in is this list's,
   not the stored one. A list whose rows carry none of them (the scorecard
   payout slabs) is compared by position, and its rows are named by it. */
export const HISTORY_ROW_KEY_FIELDS = Object.freeze([
    'branch_id', 'rso_key', 'subject_key', 'staff_class', 'head_slug', 'main_category',
    'gate_metric', 'gate_category', 'param_key', 'tag_id', 'tier', 'scheme_name',
]);
/* A person's row is that person wherever they work: the showroom on an RSO's
   salary or payout row is a fact about the RSO, and it can change. The name
   stored beside the key is printed with it, because an emp code alone does not
   say who. */
const ROW_PERSON_FIELDS = ['rso_key', 'subject_key'];
const ROW_PERSON_NAME_FIELDS = ['rso_name', 'name'];

const rowIdentity = (row) => {
    if (!isState(row)) return [];
    const person = ROW_PERSON_FIELDS.some((field) => !isBlank(row[field]));
    return HISTORY_ROW_KEY_FIELDS
        .filter((field) => Object.prototype.hasOwnProperty.call(row, field) && !(person && field === 'branch_id'))
        .map((field) => ({ field, value: row[field] }));
};

/* One text per identity, or null for a row that stores no identity at all. */
const rowSignature = (row) => {
    const identity = rowIdentity(row);
    return identity.some(({ value }) => !isBlank(value))
        ? JSON.stringify(identity.map(({ field, value }) => [field, value ?? null]))
        : null;
};

/* What a line calls a row: the identity it stores and, for a person, the name. */
const rowNaming = (row) => {
    const identity = rowIdentity(row).filter(({ value }) => !isBlank(value));
    const person = identity.some(({ field }) => ROW_PERSON_FIELDS.includes(field));
    const names = person ? ROW_PERSON_NAME_FIELDS.filter((field) => !isBlank(row[field])) : [];
    return [...identity, ...names.map((field) => ({ field, value: row[field] }))];
};

/* "Changed row · head_slug diamond · tier 2". A row that stores no identity is
   named by its place in the list instead, "Changed row 2", with `beside` (the
   first fields of it that did not change) so the place is not all there is to
   go on. A removed row's place is its place in the list before the change. */
const ROW_BESIDE_FIELDS = 2;
const rowLabel = (verb, row, place, beside = []) => {
    const naming = rowNaming(row);
    return naming.length
        ? [`${verb} row`, ...naming.map(({ field, value }) => `${field} ${historyValueText(value)}`)].join(' · ')
        : [`${verb} row ${place + 1}`, ...beside].join(' · ');
};

const isPlain = (value) => !isState(value) && !Array.isArray(value) && !isBlank(value);
const unchangedFields = (before, after) => Object.keys(after)
    .filter((key) => isPlain(after[key]) && sameValue(before[key], after[key]))
    .slice(0, ROW_BESIDE_FIELDS)
    .map((key) => `${key} ${historyValueText(after[key])}`);

/* Top-level fields lead and the fields inside a nested object follow, each
   level in its stored order: a payout row's total is read before the forty
   figures of its breakdown, and stays inside the fields that are shown. */
const shallowFirst = (entries) => [...entries].sort((a, b) => a.depth - b.depth);

/* The stored fields that differ between two versions of one row. A nested
   object is opened down to the field that moved, named by its path. */
const rowDifferences = (before, after, prefix = '', depth = 0) => (
    [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) => {
        const was = before[key];
        const now = after[key];
        if (sameValue(was, now)) return [];
        const path = `${prefix}${key}`;
        return isState(was) && isState(now)
            ? rowDifferences(was, now, `${path}.`, depth + 1)
            : [{ path, depth, before: was, after: now }];
    })
);

/* A list inside a row is read as its counts only: its own rows are a level
   too deep to spell out in a line. */
const differenceText = ({ path, before, after }) => (
    Array.isArray(before) && Array.isArray(after)
        ? `${path} ${historyListChange(before, after).summary}`
        : `${path} ${historyValueText(before)} → ${historyValueText(after)}`
);

const changedLines = (before, after) => {
    const differences = shallowFirst(rowDifferences(before, after));
    /* Only the order of the stored keys differs: there is no field to name. */
    if (!differences.length) return [`${JSON.stringify(before)} → ${JSON.stringify(after)}`];
    const shown = firstFew(differences, ROW_FIELDS_SHOWN);
    const rest = differences.length - shown.length;
    return [...shown.map(differenceText), ...(rest ? [`and ${rest} more fields`] : [])];
};

/* What an added or removed row holds, beyond what its label already names. A
   field with nothing stored is left out: it reads "Not recorded" everywhere
   else, and on a whole new row that is one phrase per empty note. */
const rowFields = (row, named = new Set(), prefix = '', depth = 0) => (
    Object.keys(row).flatMap((key) => {
        if (named.has(key)) return [];
        const value = row[key];
        const path = `${prefix}${key}`;
        if (isState(value)) return rowFields(value, undefined, `${path}.`, depth + 1);
        if (Array.isArray(value)) return [{ depth, text: `${path} ${rowsText(value.length)}` }];
        return isBlank(value) ? [] : [{ depth, text: `${path} ${historyValueText(value)}` }];
    })
);

const heldLines = (row) => {
    const named = new Set([...rowIdentity(row), ...rowNaming(row)].map(({ field }) => field));
    const fields = shallowFirst(rowFields(row, named));
    if (!fields.length) return [];
    const shown = firstFew(fields, ROW_FIELDS_SHOWN);
    const rest = fields.length - shown.length;
    return [`${shown.map(({ text }) => text).join(' · ')}${rest ? ` · and ${rest} more fields` : ''}`];
};

/* A list of plain values (showroom ids, RSO keys) is a set: a value is in it
   or it is not, so they are named together, not one line each. */
const plainValues = (label, values) => {
    if (!values.length) return [];
    const shown = firstFew(values, LIST_ROWS_SHOWN);
    const rest = values.length - shown.length;
    return [{ label, lines: [`${shown.map((value) => historyValueText(value)).join(', ')}${rest ? ` · and ${rest} more` : ''}`] }];
};

const rowText = (entry) => JSON.stringify(entry ?? null);

/* For each row of `after`, the place an identical row held in `before`, or -1.
   Identical rows are taken in turn, the next one below the last match first,
   so a repeated value keeps its order where it can. */
const untouchedRows = (before, after) => {
    const waiting = new Map();
    before.forEach((entry, place) => collect(waiting, rowText(entry), place));
    let last = -1;
    return after.map((entry) => {
        const places = waiting.get(rowText(entry));
        if (!places?.length) return -1;
        const next = places.findIndex((place) => place > last);
        last = places.splice(next < 0 ? 0 : next, 1)[0];
        return last;
    });
};

/* Of the untouched rows, the longest run that is still in its earlier order
   stayed where it was (a longest increasing subsequence); an untouched row
   outside that run changed places. Returns the places in `after` of the run. */
const rowsInOrder = (twin) => {
    const ends = [];
    const previous = twin.map(() => -1);
    twin.forEach((was, now) => {
        if (was < 0) return;
        let low = 0;
        let high = ends.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (twin[ends[middle]] < was) low = middle + 1;
            else high = middle;
        }
        previous[now] = low ? ends[low - 1] : -1;
        ends[low] = now;
    });
    const kept = new Set();
    for (let now = ends.length ? ends[ends.length - 1] : -1; now >= 0; now = previous[now]) kept.add(now);
    return kept;
};

/* How alike two versions of a row are: the stored fields they agree on. */
const sharedFields = (before, after) => Object.keys(before).filter((key) => sameValue(before[key], after[key])).length;

/* The rows that left and the rows that arrived under ONE identity, paired as
   earlier and later self. One of each is the usual case. Where several share
   an identity (two gates on the same measure), the two that agree on the most
   fields are paired first, so removing one gate and editing the other is not
   read as editing the first and removing the second. */
const pairAlike = (before, after, left, arrived) => {
    const pairsToWeigh = left.length * arrived.length;
    if (pairsToWeigh <= 1 || pairsToWeigh > LIKENESS_PAIRS_MAX) {
        return left.slice(0, arrived.length).map((was, index) => ({ was, now: arrived[index] }));
    }
    const pairs = left.flatMap((was) => arrived.map((now) => ({ was, now, shared: sharedFields(before[was], after[now]) })))
        .sort((a, b) => b.shared - a.shared);
    const taken = new Set();
    const filled = new Set();
    return pairs.filter(({ was, now }) => {
        if (taken.has(was) || filled.has(now)) return false;
        taken.add(was);
        filled.add(now);
        return true;
    });
};

/**
 * What changed inside a stored list, or null unless both sides are lists (a
 * list on one side only keeps historyValueText).
 *
 *   summary  "12 rows → 13 rows · 7 changed · 3 added · 2 removed": the two row
 *            counts, then what happened to the rows.
 *   rows     one { label, lines } per row that differs, in the order of the
 *            new list, a removed row where it stood:
 *              "Changed row · head_slug diamond · tier 2"
 *                  one line per field that differs: "rate 0.5 → 0.4"
 *              "Added row · head_slug diamond · tier 5"
 *              "Removed row · head_slug collection · tier 1"
 *                  one line: what the row holds
 *            A list of plain values names them together: "Added" / "Removed".
 *   more     "and 20 more rows" when more rows differ than are spelt out.
 *
 * Rows that are identical on both sides are never listed. When identical rows
 * stand in another order the summary says so ("same rows in a different
 * order", or "order changed" beside other changes) and those rows are not
 * spelt out: nothing inside them moved.
 */
export const historyListChange = (before, after) => {
    if (!Array.isArray(before) || !Array.isArray(after)) return null;
    const twin = untouchedRows(before, after);
    const kept = rowsInOrder(twin);
    const keptFrom = new Set(twin.filter((was, now) => was >= 0 && kept.has(now)));
    const reordered = twin.some((was, now) => was >= 0 && !kept.has(now));
    const untouched = new Set(twin.filter((was) => was >= 0));
    const gone = before.map((_, was) => was).filter((was) => !untouched.has(was));
    const fresh = after.map((_, now) => now).filter((now) => twin[now] < 0);

    /* A row that left and a row that arrived under one identity are one row
       that changed. Rows that store no identity are paired by position,
       between the same two rows that stayed. */
    const gaps = (size, isKept) => { let gap = 0; return Array.from({ length: size }, (_, place) => (isKept(place) ? gap++ : gap)); };
    const group = (rows, places, gapOf) => {
        const by = { identity: new Map(), gap: new Map() };
        for (const place of places) {
            if (!isState(rows[place])) continue;
            const identity = rowSignature(rows[place]);
            if (identity === null) collect(by.gap, gapOf[place], place);
            else collect(by.identity, identity, place);
        }
        return by;
    };
    const left = group(before, gone, gaps(before.length, (was) => keptFrom.has(was)));
    const arrived = group(after, fresh, gaps(after.length, (now) => kept.has(now)));
    const changed = [
        ...[...left.identity].flatMap(([identity, places]) => pairAlike(before, after, places, arrived.identity.get(identity) || [])),
        ...[...left.gap].flatMap(([gap, places]) => {
            const facing = arrived.gap.get(gap) || [];
            return places.slice(0, facing.length).map((was, index) => ({ was, now: facing[index] }));
        }),
    ];

    const changedFrom = new Map(changed.map(({ was, now }) => [was, now]));
    const changedTo = new Set(changedFrom.values());
    const removed = gone.filter((was) => !changedFrom.has(was));
    const added = fresh.filter((now) => !changedTo.has(now));

    /* A removed row is read where it stood: after the last row above it that
       is still in the list. */
    const stillAt = new Map(changedFrom);
    twin.forEach((was, now) => { if (was >= 0 && kept.has(now)) stillAt.set(was, now); });
    const stood = new Map();
    let turn = -1;
    before.forEach((_, was) => {
        if (stillAt.has(was)) turn = stillAt.get(was);
        else stood.set(was, turn + 0.5);
    });

    /* Put in order first and worded after: only the rows that are spelt out
       are read field by field, however many hundred changed. */
    const differing = [
        ...changed.map(({ was, now }) => ({ at: now, was, now })),
        ...added.filter((now) => isState(after[now])).map((now) => ({ at: now, now })),
        ...removed.filter((was) => isState(before[was])).map((was) => ({ at: stood.get(was), was })),
    ].sort((a, b) => a.at - b.at);
    const spelt = firstFew(differing, LIST_ROWS_SHOWN).map(({ was, now }) => {
        if (was === undefined) return { label: rowLabel('Added', after[now], now), lines: heldLines(after[now]) };
        if (now === undefined) return { label: rowLabel('Removed', before[was], was), lines: heldLines(before[was]) };
        return {
            label: rowLabel('Changed', after[now], now, unchangedFields(before[was], after[now])),
            lines: changedLines(before[was], after[now]),
        };
    });
    const rest = differing.length - spelt.length;

    const tally = [[changed.length, 'changed'], [added.length, 'added'], [removed.length, 'removed']]
        .filter(([count]) => count).map(([count, word]) => `${count} ${word}`);
    if (reordered) tally.push(tally.length ? 'order changed' : 'same rows in a different order');

    return {
        summary: [`${rowsText(before.length)} → ${rowsText(after.length)}`, ...tally].join(' · '),
        rows: [
            ...plainValues('Added', added.filter((now) => !isState(after[now])).map((now) => after[now])),
            ...plainValues('Removed', removed.filter((was) => !isState(before[was])).map((was) => before[was])),
            ...spelt,
        ],
        more: rest ? `and ${rest} more rows` : null,
    };
};

/**
 * The fields an event changed, each ready to show, as { field, text, list }.
 * `text` is the one line of the field: the stored value before and after, or
 * for a list on both sides its row counts and what happened to its rows.
 * `list` is that list's historyListChange (its rows, to spell out under the
 * line), and null for every other field.
 */
export const historyChanges = (row) => historyChangedFields(row).map((change) => {
    const list = historyListChange(change.before, change.after);
    return {
        field: change.field,
        text: list ? list.summary : `${historyValueText(change.before)} → ${historyValueText(change.after)}`,
        list,
    };
});

/* WHICH record inside the entity a change belongs to.
 *
 * One audited entity id can hold several editable records. The Targets writer
 * stores EVERY incentive_config event of a month against the scheme id, whether
 * it is the RSO scheme or one of the three staff classes
 * (backend/src/services/targets.service.js: writeTargetsChange takes
 * schemeId as the entity id at :1430, :1570, :1822, :2250, :3263 and :3788),
 * and target_scheme likewise covers store targets, RSO targets, lock, copy and
 * delete. So one trail legitimately mixes them, and the row has to SAY which
 * one it is — otherwise the panel would show another record's change under the
 * record on screen, which the data does not support.
 *
 * These are the stored keys the writers put in the state for exactly that
 * purpose. They are printed as stored, never re-worded, and a key whose value
 * actually moved is a change, not a scope, so it stays in "What changed". */
export const HISTORY_SCOPE_FIELDS = Object.freeze(['period_month', 'part', 'staff_class', 'branch_ids', 'rso_keys']);

/** A short list of stored identity keys, as { field, value }, or []. */
export const historyScopeFields = (row) => {
    const before = isState(row?.before_state) ? row.before_state : null;
    const after = isState(row?.after_state) ? row.after_state : null;
    const state = after || before;
    if (!state) return [];
    return HISTORY_SCOPE_FIELDS
        .filter((field) => Object.prototype.hasOwnProperty.call(state, field))
        .filter((field) => !(before && after && !sameValue(before[field], after[field])))
        .map((field) => ({ field, value: scopeValueText(state[field]) }));
};

/** The same, as one line — "staff_class store_manager · period_month 2026-09"
 *  — or null when the event stored no identity key at all (most Organisation
 *  records ARE the entity id, so they have none and nothing is printed). */
export const historyScopeText = (row) => {
    const fields = historyScopeFields(row);
    return fields.length ? fields.map((entry) => `${entry.field} ${entry.value}`).join(' · ') : null;
};

/* A scope key is a short id list or a scalar, so it is read out in full — the
 * "12 rows" summary above would hide the very thing this line exists to say. */
function scopeValueText(value) {
    if (!Array.isArray(value)) return historyValueText(value);
    if (!value.length) return historyValueText(value);
    return value.map((entry) => (entry !== null && typeof entry === 'object' ? JSON.stringify(entry) : String(entry))).join(', ');
}

/** What the event did, in one line: the stored field keys it touched. An
 *  event whose states recorded nothing reads "Not recorded" rather than an
 *  empty cell. An undone finalize (owner 16-Oct-2026) removed the month's
 *  snapshot of one class (its run stamp and its payout rows, the before
 *  state), so it reads as removed, as a delete does. */
export const historySummary = (row) => {
    const changed = historyChangedFields(row).map((change) => change.field);
    if (!changed.length) return NOT_RECORDED;
    if (row?.action === 'create') return `Recorded: ${changed.join(', ')}`;
    if (row?.action === 'delete' || row?.action === 'unfinalize') return `Removed: ${changed.join(', ')}`;
    return changed.join(', ');
};
