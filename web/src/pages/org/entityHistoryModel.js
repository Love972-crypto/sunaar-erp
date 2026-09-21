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
   count is the whole list's length. */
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
 *  empty cell. */
export const historySummary = (row) => {
    const changed = historyChangedFields(row).map((change) => change.field);
    if (!changed.length) return NOT_RECORDED;
    if (row?.action === 'create') return `Recorded: ${changed.join(', ')}`;
    if (row?.action === 'delete') return `Removed: ${changed.join(', ')}`;
    return changed.join(', ');
};
