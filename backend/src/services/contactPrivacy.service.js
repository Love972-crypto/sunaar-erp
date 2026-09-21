/* ───────────────────────────────────────────────────────────────────────
   Contact privacy: role-based contact masking and do-not-contact
   (W9-02; findings C360-13, CRM-17, SEC-20).

   Owner decisions (docs/implementation/OWNER_DECISIONS_2026-09-14.md):
     OQ-05  Phone and email are masked below manager, except on the RSO's own
            assigned tasks. W8-04 counts floor_manager in the manager group.
     OQ-17  An export carries the same masking as the screen, enforced on the
            server. The CRM exports are built from these same list rows.
     OQ-04  Opt-out columns on crm.customers are approved (no separate table).
            The DDL lives in db/crm-schema.sql.
     OQ-06  Do-not-contact is captured in the app. Any staff member may set
            it, for example during a call, and must give a reason. Only
            branch_manager and above may clear it, for their own showrooms.
            Every change is audited. Queues and thank-you generation skip a
            restricted customer and say why.

   This module is the one home of that policy:
     - maskContact(value, user, { purpose, kind }): the masking policy table
       below. maskMobile, maskEmail, contactMasked and CONTACT_FULL_VALUE_ROLES
       moved here from crmCustomer.service.js (W8-04). That file keeps
       identical copies until its owner re-exports these (recorded follow-up);
       contactPrivacy.test.js fails if the two ever differ.
     - The do-not-contact state: SQL fragments for reads and filters, a
       normaliser for API rows, and changeContactRestrictionTx, the only
       writer. It refuses to change anything unless the caller audits the
       change in the same transaction.
     - withContactColumns: the columns are approved, but a database where
       crm-schema.sql has not been re-applied does not have them yet. A read
       that finds them missing is retried without them and reports the
       preference as 'not_configured'. A write that needs them is refused
       with 409 instead of silently dropping an opt-out.
   ─────────────────────────────────────────────────────────────────────── */

/* ─── Masking policy (OQ-05) ──────────────────────────────────────────── */

const MANAGER_GROUP = Object.freeze(['branch_manager', 'manager', 'floor_manager']);

/** Roles that see every phone and email in full. */
export const CONTACT_FULL_VALUE_ROLES = Object.freeze(['super_admin', 'admin', ...MANAGER_GROUP]);

/* The policy table.
     'full'               every contact value in full
     'own_assigned_calls' masked, except for purpose 'assigned_call'
   A role not listed here (inventory, vendor, anything new) is masked
   everywhere. Change a role's row here, never in a caller. */
export const CONTACT_VISIBILITY_POLICY = Object.freeze({
    super_admin: 'full',
    admin: 'full',
    branch_manager: 'full',
    manager: 'full',
    floor_manager: 'full',
    user: 'own_assigned_calls',
});

/* Why a contact value is being sent.
     'display'        a list, a detail or a profile
     'export'         a CSV built from the same rows: the same masking as
                      the screen (OQ-17)
     'assigned_call'  the viewer's own assigned follow-up, or a scheme
                      calling task carrying their RSO code: the one place an
                      RSO sees the full number */
export const CONTACT_PURPOSES = Object.freeze(['display', 'export', 'assigned_call']);

const roleOf = (user) => String(user?.role ?? '');

/** The viewer's policy row: 'full', 'own_assigned_calls' or 'masked'. */
export const contactVisibility = (user) => {
    const role = roleOf(user);
    return Object.hasOwn(CONTACT_VISIBILITY_POLICY, role) ? CONTACT_VISIBILITY_POLICY[role] : 'masked';
};

/** True when this viewer gets masked contact values for this purpose. */
export const contactMaskedFor = (user, { purpose = 'display' } = {}) => {
    if (!CONTACT_PURPOSES.includes(purpose)) throw new Error(`Unknown contact purpose: ${purpose}`);
    const visibility = contactVisibility(user);
    if (visibility === 'full') return false;
    if (visibility === 'own_assigned_calls') return purpose !== 'assigned_call';
    return true;
};

/** Display masking (lists, profile, exports): true below manager. */
export const contactMasked = (user) => contactMaskedFor(user, { purpose: 'display' });

export const MASKED_MOBILE_PREFIX = '******';
/* Fewer than 8 digits: showing the last 4 would reveal most of the value. */
const MASK_MIN_DIGITS_FOR_SUFFIX = 8;

/** '******' + the last 4 digits, '******' for a short or digit-free value, null when missing. */
export const maskMobile = (value) => {
    if (value === null || value === undefined) return null;
    const raw = String(value).trim();
    if (!raw) return null;
    const digits = raw.replace(/\D/g, '');
    return digits.length >= MASK_MIN_DIGITS_FOR_SUFFIX ? `${MASKED_MOBILE_PREFIX}${digits.slice(-4)}` : MASKED_MOBILE_PREFIX;
};

/** First character + '***@' + domain; '***' when the value is not an address; null when missing. */
export const maskEmail = (value) => {
    if (value === null || value === undefined) return null;
    const raw = String(value).trim();
    if (!raw) return null;
    const at = raw.lastIndexOf('@');
    if (at <= 0 || at === raw.length - 1) return '***';
    return `${raw[0]}***@${raw.slice(at + 1)}`;
};

/** A copy of `row` with its mobile and email masked when `masked`. */
export const maskContactFields = (row, masked) => {
    if (!masked || !row) return row;
    const next = { ...row };
    if (Object.hasOwn(next, 'mobile')) next.mobile = maskMobile(next.mobile);
    if (Object.hasOwn(next, 'email')) next.email = maskEmail(next.email);
    return next;
};

/**
 * One contact value as this viewer may see it.
 * @param {unknown} value  The stored mobile or email.
 * @param {object} user    The signed-in account (req.user shape).
 * @param {{purpose?: 'display'|'export'|'assigned_call', kind?: 'mobile'|'email'}} [options]
 * @returns {string|null} The value, its masked form, or null when missing.
 */
export const maskContact = (value, user, { purpose = 'display', kind = 'mobile' } = {}) => {
    if (kind !== 'mobile' && kind !== 'email') throw new Error(`Unknown contact kind: ${kind}`);
    const masked = contactMaskedFor(user, { purpose });
    if (value === null || value === undefined) return null;
    if (!masked) return value;
    return kind === 'email' ? maskEmail(value) : maskMobile(value);
};

/** The last 10 digits of a full mobile typed into a search, or null. A masked
 *  viewer may find a record by its full number only, never by a fragment that
 *  would reveal digits. */
export const exactMobileSearch = (q) => {
    const digits = String(q ?? '').replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : null;
};

/** SQL comparing a stored mobile column with a bound 10-digit value. */
export const exactMobileSql = (column, placeholder) => `right(regexp_replace(COALESCE(${column}, ''), '\\D', '', 'g'), 10) = ${placeholder}`;

/* ─── Do not contact (OQ-06) ──────────────────────────────────────────── */

export const CONTACT_RESTRICTIONS = Object.freeze(['unknown', 'allowed', 'do_not_call', 'do_not_contact']);
/* States that block outbound calls, follow-up queues and thank-you generation. */
export const RESTRICTED_CONTACT = Object.freeze(['do_not_call', 'do_not_contact']);
/* Where a change was made. 'customer_profile' is the customer-level
   endpoint (PATCH /api/crm/customers/contact-restriction, U203, OQ-06).
   Keep identical to customers_contact_restriction_source_check (both copies)
   in db/crm-schema.sql. */
export const CONTACT_RESTRICTION_SOURCES = Object.freeze(['call_disposition', 'follow_up_action', 'customer_profile']);
/* Any staff member with follow-up access may set do-not-contact. */
export const CONTACT_RESTRICTION_SET_ROLES = Object.freeze([...CONTACT_FULL_VALUE_ROLES, 'user']);
/* Only branch_manager and above may clear it; a branch manager only for their showrooms. */
export const CONTACT_RESTRICTION_CLEAR_ROLES = Object.freeze(['super_admin', 'admin', 'branch_manager']);
const ALL_SHOWROOM_ROLES = new Set(['super_admin', 'admin']);
export const CONTACT_REASON_MAX = 2000;

export const CONTACT_RESTRICTED_MESSAGE = 'This customer asked not to be contacted. Outbound calls are blocked until a branch manager or above clears the restriction.';
export const CONTACT_NOT_CONFIGURED_MESSAGE = 'Do not contact cannot be saved yet: the contact restriction columns are not applied to this database. Ask an administrator to apply crm-schema.sql.';

export const isContactRestricted = (value) => RESTRICTED_CONTACT.includes(value);
export const canSetContactRestriction = (user) => CONTACT_RESTRICTION_SET_ROLES.includes(roleOf(user));
export const canClearContactRestriction = (user) => CONTACT_RESTRICTION_CLEAR_ROLES.includes(roleOf(user));

const failure = (message, status, extra = {}) => Object.assign(new Error(message), { status, ...extra });

/** 409 for an outbound call to a restricted customer. `errorCode` is the
 *  machine-readable code both call controllers return as `code`. */
export const contactRestrictedError = (restriction) => failure(CONTACT_RESTRICTED_MESSAGE, 409, {
    errorCode: 'contact_restricted',
    details: { contact_restriction: restriction ?? null },
});

/** 409 for a restriction write on a database without the columns. */
export const contactNotConfiguredError = () => failure(CONTACT_NOT_CONFIGURED_MESSAGE, 409, { errorCode: 'contact_restriction_not_configured' });

const SQL_ALIAS_RE = /^[a-z_][a-z0-9_]*$/;
const aliasOf = (alias) => {
    if (!SQL_ALIAS_RE.test(alias)) throw new Error('alias must be a SQL identifier.');
    return alias;
};
const RESTRICTED_SQL_LIST = RESTRICTED_CONTACT.map((value) => `'${value}'`).join(',');

/**
 * Boolean SQL: is the crm.customers row at `alias` restricted? FALSE for a
 * LEFT JOIN miss (a customer the CRM does not hold has nothing recorded) and
 * FALSE when the columns are not applied (nothing can have been recorded).
 */
export const contactRestrictedSql = (alias, columnsPresent = true) => (columnsPresent
    ? `COALESCE(${aliasOf(alias)}.contact_restriction IN (${RESTRICTED_SQL_LIST}), FALSE)`
    : 'FALSE');

/**
 * One JSONB column carrying the crm.customers row's restriction state, for a
 * SELECT list. Normalise it with contactRestrictionOf. NULL::jsonb when the
 * columns are not applied.
 */
export const contactRestrictionJsonSql = (alias, columnsPresent = true) => {
    if (!columnsPresent) return 'NULL::jsonb';
    const a = aliasOf(alias);
    return `jsonb_build_object('restriction', ${a}.contact_restriction, 'reason', ${a}.contact_restriction_reason,
        'source', ${a}.contact_restriction_source, 'updated_at', ${a}.contact_restriction_updated_at,
        'updated_by_name', ${a}.contact_restriction_updated_by_name)`;
};

const EMPTY_RESTRICTION = Object.freeze({
    restriction: 'unknown', restricted: false, reason: null, source: null, updated_at: null, updated_by_name: null,
});

/**
 * The API shape of a customer's contact preference.
 * @param {object|null|undefined} raw  The JSONB from contactRestrictionJsonSql.
 * @param {{configured?: boolean}} [options] false when the columns are not applied.
 * @returns {{restriction: string, restricted: boolean, reason: string|null, source: string|null,
 *   updated_at: string|null, updated_by_name: string|null, storage: 'configured'|'not_configured'}}
 */
export const contactRestrictionOf = (raw, { configured = true } = {}) => {
    if (!configured) return { ...EMPTY_RESTRICTION, storage: 'not_configured' };
    const value = raw && CONTACT_RESTRICTIONS.includes(raw.restriction) ? raw.restriction : 'unknown';
    if (value === 'unknown') return { ...EMPTY_RESTRICTION, storage: 'configured' };
    return {
        restriction: value,
        restricted: isContactRestricted(value),
        reason: raw.reason ?? null,
        source: raw.source ?? null,
        updated_at: raw.updated_at ?? null,
        updated_by_name: raw.updated_by_name ?? null,
        storage: 'configured',
    };
};

/* ─── Columns not applied yet ────────────────────────────────────────── */

/* After a read finds the columns missing, reads skip them for a minute, then
   try again, so applying crm-schema.sql takes effect without a restart. */
const ABSENT_RECHECK_MS = 60_000;
let columnsAbsentUntil = 0;

/** A missing-column error that names one of the contact restriction columns. */
export const isMissingContactColumns = (error) => error?.code === '42703'
    && /contact_restriction/.test(String(error?.message ?? ''));

/**
 * Run `work(columnsPresent)`. If the columns turn out to be missing, run it
 * again with columnsPresent = false. `work` must be safe to repeat: a read, or
 * a transaction that the missing column rolled back before it wrote anything.
 * @template T
 * @param {(columnsPresent: boolean) => Promise<T>} work
 * @param {{now?: () => number}} [options] `now` is for tests only.
 * @returns {Promise<T>}
 */
export const withContactColumns = async (work, { now = Date.now } = {}) => {
    const present = now() >= columnsAbsentUntil;
    try {
        return await work(present);
    } catch (error) {
        if (!present || !isMissingContactColumns(error)) throw error;
        columnsAbsentUntil = now() + ABSENT_RECHECK_MS;
        console.warn('[contact-privacy] crm.customers has no contact restriction columns yet; contact preference reads as not configured until crm-schema.sql is applied.');
        return work(false);
    }
};

/** Forget a remembered missing-column result (tests, or after applying crm-schema.sql by hand). */
export const resetContactColumnCache = () => { columnsAbsentUntil = 0; };

/* ─── WhatsApp consent (OB-19, owner decision 20-Sep-2026) ──────────
   "WhatsApp consent is ASSUMED YES for every customer." There is no recorded
   consent, so there is nothing to store for the ordinary case and no column
   that could ever read "yes, recorded". The screens say "Assumed yes" and say
   that it is an assumption. The only fact worth storing is the EXCEPTION — a
   customer who objects — and the owner directed it onto the already-approved
   crm.customers opt-out columns (OQ-04), not a new table.

   Do-not-contact is unchanged and still wins: this flag only ever CLOSES the
   WhatsApp channel, and can never re-open a channel do-not-contact closed.
   isContactRestricted() is checked before contact exactly where it was
   before, and nothing here touches it.

   Roles mirror OQ-06, because the owner asked for the same shape: any staff
   member with customer access may record a "No" (a customer objects on a
   call, at the counter, by message), and only branch_manager and above may
   put it back to the assumed yes — a branch manager for their own showrooms.
   Every change is audited exactly like do-not-contact, in the same
   transaction, under the audit entity type customer_whatsapp_consent. */

export const WHATSAPP_CONSENT_STATES = Object.freeze(['assumed_yes', 'no']);
export const WHATSAPP_ASSUMED_LABEL = 'Assumed yes';
export const WHATSAPP_CONSENT_BASIS = 'assumed_yes_unless_the_customer_objected';
export const WHATSAPP_NOT_CONFIGURED_MESSAGE = 'A WhatsApp opt-out cannot be saved yet: the opt-out columns are not applied to this database. Ask an administrator to apply crm-schema.sql.';

/** Any staff member with customer access may record a "No" (the OQ-06 shape). */
export const canSetWhatsappOptOut = (user) => CONTACT_RESTRICTION_SET_ROLES.includes(roleOf(user));
/** Only branch_manager and above may clear it back to the assumed yes. */
export const canClearWhatsappOptOut = (user) => CONTACT_RESTRICTION_CLEAR_ROLES.includes(roleOf(user));

/** A missing-column error naming one of the WhatsApp opt-out columns. */
export const isMissingWhatsappColumns = (error) => error?.code === '42703'
    && /whatsapp_opt_out/.test(String(error?.message ?? ''));

/** 409 for a WhatsApp opt-out write on a database without the columns. */
export const whatsappNotConfiguredError = () => failure(WHATSAPP_NOT_CONFIGURED_MESSAGE, 409, { errorCode: 'whatsapp_consent_not_configured' });

let whatsappAbsentUntil = 0;

/**
 * Run `work(columnsPresent)`, retrying once without the WhatsApp opt-out
 * columns when they turn out to be missing. Same contract as
 * withContactColumns: `work` must be safe to repeat.
 * @template T
 * @param {(columnsPresent: boolean) => Promise<T>} work
 * @param {{now?: () => number}} [options] `now` is for tests only.
 * @returns {Promise<T>}
 */
export const withWhatsappColumns = async (work, { now = Date.now } = {}) => {
    const present = now() >= whatsappAbsentUntil;
    try {
        return await work(present);
    } catch (error) {
        if (!present || !isMissingWhatsappColumns(error)) throw error;
        whatsappAbsentUntil = now() + ABSENT_RECHECK_MS;
        console.warn('[contact-privacy] crm.customers has no WhatsApp opt-out columns yet; WhatsApp consent reads as not configured until crm-schema.sql is applied.');
        return work(false);
    }
};

/** Forget a remembered missing-column result (tests, or after applying crm-schema.sql by hand). */
export const resetWhatsappColumnCache = () => { whatsappAbsentUntil = 0; };

/**
 * One JSONB column carrying the crm.customers row's WhatsApp opt-out state,
 * for a SELECT list. Normalise it with whatsappConsentOf. NULL::jsonb when the
 * columns are not applied.
 */
export const whatsappConsentJsonSql = (alias, columnsPresent = true) => {
    if (!columnsPresent) return 'NULL::jsonb';
    const a = aliasOf(alias);
    return `jsonb_build_object('opted_out', ${a}.whatsapp_opt_out, 'reason', ${a}.whatsapp_opt_out_reason,
        'at', ${a}.whatsapp_opt_out_at, 'by_name', ${a}.whatsapp_opt_out_by_name)`;
};

const WHATSAPP_ASSUMED = Object.freeze({
    consent: 'assumed_yes', opted_out: false, recorded: false, reason: null, at: null, by_name: null,
});

/**
 * The API shape of a customer's WhatsApp consent.
 *
 * `recorded` is FALSE for the assumed yes and TRUE only for a stored "No":
 * there is no such thing here as a recorded yes, and no screen may present
 * one. storage 'not_configured' means the approved columns are not applied
 * yet — the assumption still holds, but no exception can be recorded.
 *
 * @param {object|null|undefined} raw  The JSONB from whatsappConsentJsonSql.
 * @param {{configured?: boolean}} [options] false when the columns are not applied.
 */
export const whatsappConsentOf = (raw, { configured = true } = {}) => {
    if (!configured) return { ...WHATSAPP_ASSUMED, basis: WHATSAPP_CONSENT_BASIS, storage: 'not_configured' };
    if (!raw || raw.opted_out !== true) return { ...WHATSAPP_ASSUMED, basis: WHATSAPP_CONSENT_BASIS, storage: 'configured' };
    return {
        consent: 'no',
        opted_out: true,
        recorded: true,
        reason: raw.reason ?? null,
        at: raw.at ?? null,
        by_name: raw.by_name ?? null,
        basis: WHATSAPP_CONSENT_BASIS,
        storage: 'configured',
    };
};

const WHATSAPP_COLUMNS = 'whatsapp_opt_out, whatsapp_opt_out_reason, whatsapp_opt_out_at, whatsapp_opt_out_by_name';
const whatsappStateOf = (row) => ({
    opted_out: row.whatsapp_opt_out === true,
    reason: row.whatsapp_opt_out_reason ?? null,
    at: row.whatsapp_opt_out_at instanceof Date ? row.whatsapp_opt_out_at.toISOString() : (row.whatsapp_opt_out_at ?? null),
    by_name: row.whatsapp_opt_out_by_name ?? null,
});

/**
 * Record or clear one customer's WhatsApp opt-out inside the caller's
 * transaction, audited in that same transaction — the same row lock, the same
 * mandatory reason and the same shape as changeContactRestrictionTx.
 *
 * `next` is 'no' (the customer objected) or 'assumed_yes' (put it back to the
 * assumption). There is deliberately no 'yes': a recorded consent is a claim
 * this app has no data for.
 *
 * @param {import('pg').PoolClient} db
 * @param {object} change
 * @param {number|string} change.customerId  crm.customers.id
 * @param {'no'|'assumed_yes'} change.next
 * @param {string} change.reason  Mandatory, 1 to CONTACT_REASON_MAX characters.
 * @param {object} change.user    The signed-in account.
 * @param {(applied: object) => Promise<unknown>} change.audit
 * @returns {Promise<{customer_id: string, branch_id: number, before: object, after: object, audit: unknown}>}
 */
export const changeWhatsappConsentTx = async (db, { customerId, next, reason, user, audit } = {}) => {
    if (typeof audit !== 'function') throw new Error('A WhatsApp consent change must be audited in the same transaction.');
    if (!WHATSAPP_CONSENT_STATES.includes(next)) throw new Error(`Unsupported WhatsApp consent state: ${next}`);
    const optingOut = next === 'no';
    if (optingOut ? !canSetWhatsappOptOut(user) : !canClearWhatsappOptOut(user)) {
        throw failure(optingOut
            ? 'Your role cannot record a WhatsApp opt-out.'
            : 'Only a branch manager or above can clear a WhatsApp opt-out.', 403, { errorCode: 'whatsapp_consent_forbidden' });
    }
    const who = actorOf(user);
    const note = String(reason ?? '').trim();
    if (!note || note.length > CONTACT_REASON_MAX) {
        throw failure(`Enter why, in 1 to ${CONTACT_REASON_MAX} characters.`, 400, { field: 'reason' });
    }
    const { rows } = await db.query(`SELECT id, branch_id, ${WHATSAPP_COLUMNS}
          FROM crm.customers WHERE id=$1 FOR UPDATE`, [customerId]);
    const current = rows[0];
    if (!current) throw failure('Customer not found or outside your access.', 404);
    if (!optingOut && !ALL_SHOWROOM_ROLES.has(roleOf(user)) && !branchIdsOf(user).includes(Number(current.branch_id))) {
        throw failure('A branch manager can clear a WhatsApp opt-out only for their own showrooms.', 403, { errorCode: 'whatsapp_consent_forbidden' });
    }
    if ((current.whatsapp_opt_out === true) === optingOut) {
        throw failure(optingOut
            ? 'This customer is already recorded as not wanting WhatsApp.'
            : 'This customer has no WhatsApp opt-out to clear.', 409, { errorCode: 'whatsapp_consent_unchanged' });
    }
    /* Cleared back to the assumption, the exception is erased whole: the row
       must never keep half a record of a change that no longer applies. */
    const { rows: updated } = await db.query(`UPDATE crm.customers
           SET whatsapp_opt_out=$2,
               whatsapp_opt_out_reason=CASE WHEN $2 THEN $3::text END,
               whatsapp_opt_out_at=CASE WHEN $2 THEN NOW() END,
               whatsapp_opt_out_by_type=CASE WHEN $2 THEN $4::text END,
               whatsapp_opt_out_by_id=CASE WHEN $2 THEN $5::int END,
               whatsapp_opt_out_by_name=CASE WHEN $2 THEN $6::text END
         WHERE id=$1
     RETURNING id, branch_id, ${WHATSAPP_COLUMNS}`,
    [current.id, optingOut, note, who.type, who.id, who.name]);
    const applied = {
        customer_id: String(current.id),
        branch_id: Number(current.branch_id),
        before: whatsappStateOf(current),
        after: whatsappStateOf(updated[0]),
    };
    return { ...applied, audit: await audit(applied) };
};

/* ─── The only writer ─────────────────────────────────────────────────── */

const RESTRICTION_COLUMNS = `contact_restriction, contact_restriction_reason, contact_restriction_source,
        contact_restriction_updated_at, contact_restriction_updated_by_name`;
const stateOf = (row) => ({
    restriction: row.contact_restriction,
    reason: row.contact_restriction_reason ?? null,
    source: row.contact_restriction_source ?? null,
    updated_at: row.contact_restriction_updated_at instanceof Date
        ? row.contact_restriction_updated_at.toISOString() : (row.contact_restriction_updated_at ?? null),
    updated_by_name: row.contact_restriction_updated_by_name ?? null,
});
const branchIdsOf = (user) => (Array.isArray(user?.branch_ids)
    ? user.branch_ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) : []);
const actorOf = (user) => {
    const id = Number(user?.sub ?? user?.id);
    if (!['admin', 'employee'].includes(user?.account_type) || !Number.isSafeInteger(id) || id <= 0) {
        throw failure('Sign in again to change a contact restriction.', 401);
    }
    const name = [user.full_name, user.name].find((value) => typeof value === 'string' && value.trim());
    return { type: user.account_type, id, name: name ? name.trim().slice(0, 200) : null };
};

/**
 * Set or clear one customer's do-not-contact inside the caller's transaction.
 *
 * The customer row is locked FOR UPDATE, so the before-state is exactly the
 * one this change replaces. `audit({ customer_id, branch_id, before, after })`
 * runs in the same transaction: the change and its audit row commit or roll
 * back together (OQ-06, every change audited).
 *
 * Rules: any staff role may set; clearing needs branch_manager or above, and a
 * branch manager only for their own showrooms. Setting an already restricted
 * customer, or clearing an unrestricted one, is refused with 409 so no empty
 * change is recorded. The caller has already checked the customer is within
 * the viewer's own scope.
 *
 * @param {import('pg').PoolClient} db
 * @param {object} change
 * @param {number|string} change.customerId  crm.customers.id
 * @param {'do_not_contact'|'do_not_call'|'allowed'} change.next
 * @param {string} change.reason   Mandatory, 1 to 2000 characters.
 * @param {'call_disposition'|'follow_up_action'} change.source
 * @param {object} change.user     The signed-in account.
 * @param {(applied: {customer_id: string, branch_id: number, before: object, after: object}) => Promise<unknown>} change.audit
 * @param {boolean} [change.skipUnchanged] Return null instead of 409 when the
 *   locked row already holds `next` (a call answer racing another opt-out).
 * @returns {Promise<{customer_id: string, branch_id: number, before: object, after: object, audit: unknown}|null>}
 */
export const changeContactRestrictionTx = async (db, {
    customerId, next, reason, source, user, audit, skipUnchanged = false,
} = {}) => {
    if (typeof audit !== 'function') throw new Error('A contact restriction change must be audited in the same transaction.');
    if (!CONTACT_RESTRICTIONS.includes(next) || next === 'unknown') throw new Error(`Unsupported contact restriction: ${next}`);
    if (!CONTACT_RESTRICTION_SOURCES.includes(source)) throw new Error(`Unsupported contact restriction source: ${source}`);
    const clearing = !isContactRestricted(next);
    if (clearing ? !canClearContactRestriction(user) : !canSetContactRestriction(user)) {
        throw failure(clearing
            ? 'Only a branch manager or above can clear do not contact.'
            : 'Your role cannot record do not contact.', 403, { errorCode: 'contact_restriction_forbidden' });
    }
    const who = actorOf(user);
    const note = String(reason ?? '').trim();
    if (!note || note.length > CONTACT_REASON_MAX) {
        throw failure(`Enter why, in 1 to ${CONTACT_REASON_MAX} characters.`, 400, { field: 'reason' });
    }
    const { rows } = await db.query(`SELECT id, branch_id, ${RESTRICTION_COLUMNS}
          FROM crm.customers WHERE id=$1 FOR UPDATE`, [customerId]);
    const current = rows[0];
    if (!current) throw failure('Customer not found or outside your access.', 404);
    if (clearing && !ALL_SHOWROOM_ROLES.has(roleOf(user)) && !branchIdsOf(user).includes(Number(current.branch_id))) {
        throw failure('A branch manager can clear do not contact only for their own showrooms.', 403, { errorCode: 'contact_restriction_forbidden' });
    }
    const unchanged = clearing ? !isContactRestricted(current.contact_restriction) : current.contact_restriction === next;
    if (unchanged && skipUnchanged) return null;
    if (unchanged) {
        throw failure(clearing ? 'This customer has no do-not-contact restriction to clear.' : 'This customer is already marked do not contact.',
            409, { errorCode: 'contact_restriction_unchanged' });
    }
    const { rows: updated } = await db.query(`UPDATE crm.customers
           SET contact_restriction=$2, contact_restriction_reason=$3, contact_restriction_source=$4,
               contact_restriction_updated_at=NOW(), contact_restriction_updated_by_type=$5,
               contact_restriction_updated_by_id=$6, contact_restriction_updated_by_name=$7
         WHERE id=$1
     RETURNING id, branch_id, ${RESTRICTION_COLUMNS}`, [current.id, next, note, source, who.type, who.id, who.name]);
    const applied = {
        customer_id: String(current.id),
        branch_id: Number(current.branch_id),
        before: stateOf(current),
        after: stateOf(updated[0]),
    };
    return { ...applied, audit: await audit(applied) };
};
