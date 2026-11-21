import React from 'react';
import { toReportCsv } from '../../utils/csv.js';
import { GATE_METRICS, gateFieldId } from './incentiveGateModel.js';

/* Target editor draft contract, shared by Set Showroom Targets, Set RSO
   Targets, Kitty Schemes, Set Staff Incentive and Set Scoring (the pattern
   SetRsoIncentive established):

     • seed(data) builds the editable draft from a server response; pages seed
       only while NOT editing, so a refetch never overwrites typed values.
     • fingerprint(draft) canonicalises numbers ("9.0000" === 9) so dirty and
       "server changed while editing" checks compare values, not spelling.
     • review(draft) returns { errors, warnings }. Errors block the save (a
       value that cannot be stored, a scoring parameter the API would drop,
       an impossible Kitty cut-off). Warnings never block: owner decision
       OQ-16 lets admins save blanks, negatives, tiers above 100% and scoring
       weightages that do not total 100 after one review dialog.
     • build…(draft, loaded) produces the exact W1-08 save contract: staff
       incentive and scoring configs carry the staff_class and config_version
       they were loaded with; Kitty cut-offs send perScheme as a list plus the
       loaded fingerprint. A stale copy is answered with 409 (isStaleSave).
     • …FieldForServerError(body) maps a 400 body (flat, rows numbered from 1)
       to the draft input, so the message lands on the field that caused it.

   Everything except useReasonPrompt is pure and covered by
   web/test/target-editor-model.test.mjs. useLeaveGuard now lives in
   web/src/hooks/useLeaveGuard.js and is re-exported here, so the target
   editors keep importing it from this module. */

/* ─── months ─────────────────────────────────────────────────────────── */

export const currentMonthKey = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

export const isMonthKey = (value) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value || ''));

export const previousMonthKey = (month) => {
    const [year, number] = String(month).split('-').map(Number);
    return number === 1 ? `${year - 1}-12` : `${year}-${String(number - 1).padStart(2, '0')}`;
};

/** Inclusive month count, e.g. 2026-06 → 2026-08 = 3. */
export const monthSpan = (from, to) => {
    const [fromYear, fromMonth] = String(from).split('-').map(Number);
    const [toYear, toMonth] = String(to).split('-').map(Number);
    return (toYear - fromYear) * 12 + (toMonth - fromMonth) + 1;
};

/** A ?month query parameter, or null: a real YYYY-MM no later than `max`
 *  (the current IST month by default). Anything else falls back to the page's
 *  own default instead of querying a month the API would refuse. */
export const validMonthParam = (value, max = currentMonthKey()) =>
    (isMonthKey(value) && String(value) <= max ? String(value) : null);

/* ─── IST times ──────────────────────────────────────────────────────
   Every time these pages show is the showroom's time, so it is formatted in
   Asia/Kolkata and labelled IST — never the viewer's browser zone. */

/* Numeric parts only: a locale's own short month name varies with the ICU data
   the browser or Node ships ("Sep" vs "Sept"), which would make the same
   timestamp read differently on two machines. The month name comes from this
   fixed list instead — the same one numberFormat.js uses. */
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const IST_PARTS = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

const istParts = (at) => {
    if (at === null || at === undefined || at === '') return null;
    const date = at instanceof Date ? at : new Date(at);
    if (!Number.isFinite(date.getTime())) return null;
    const parts = Object.fromEntries(IST_PARTS.formatToParts(date).map((part) => [part.type, part.value]));
    return { ...parts, monthName: MONTH_SHORT[Number(parts.month) - 1] || parts.month };
};

/** "16 Sep 2026, 09:48 IST", or null when the instant is unknown/unparseable. */
export const istDateTime = (at) => {
    const parts = istParts(at);
    return parts ? `${parts.day} ${parts.monthName} ${parts.year}, ${parts.hour}:${parts.minute} IST` : null;
};

/** "09:48 IST", or null when the instant is unknown/unparseable. */
export const istTime = (at) => {
    const parts = istParts(at);
    return parts ? `${parts.hour}:${parts.minute} IST` : null;
};

/* ─── values ─────────────────────────────────────────────────────────── */

/** DB numerics arrive as "9.0000" strings — show clean numbers in inputs. */
export const numClean = (value) => {
    if (value == null || value === '') return '';
    const number = Number(value);
    return Number.isFinite(number) ? String(number) : String(value);
};

export const isBlankValue = (value) => value == null || String(value).trim() === '';

const canonicalNumber = (value) => {
    if (isBlankValue(value)) return '';
    const number = Number(value);
    return Number.isFinite(number) ? number : String(value).trim();
};

const numberState = (value) => {
    if (isBlankValue(value)) return { blank: true };
    const number = Number(value);
    return Number.isFinite(number) ? { number } : { invalid: true };
};

/** A DOM id built from arbitrary parts (emp codes, scheme names). Every
 *  character outside [A-Za-z0-9] becomes _XXXX, so two different part lists
 *  can never produce the same id. */
export const fieldId = (...parts) => parts
    .map((part) => String(part).replace(/[^A-Za-z0-9]/g, (char) => `_${char.charCodeAt(0).toString(16).padStart(4, '0')}`))
    .join('-');

const ENTER_NUMBER = 'Enter a number.';
const negative = (subject, value) => `${subject} is negative (${numClean(value)}).`;

/* ─── Set Showroom Targets ───────────────────────────────────────────── */

/* Sale = ₹ only. Diamond / Antique-PJWS / Kitty: multiple ₹-or-% tiers. */
export const STORE_CAT_HEADS = [
    { slug: 'diamond', label: 'Diamond',        defMethod: 'ratio_of_total_sale' },
    { slug: 'antique', label: 'Antique / PJWS', defMethod: 'ratio_of_total_sale' },
    { slug: 'kitty',   label: 'Kitty',          defMethod: 'absolute' },
];

export const blankStoreTier = (method) => ({ method, param: '' });

/** A complete editable entry: every head array exists with at least one tier,
 *  so no setter can ever index into a missing array. */
export const blankStoreBranch = () => ({
    sale: '',
    ...Object.fromEntries(STORE_CAT_HEADS.map((head) => [head.slug, [blankStoreTier(head.defMethod)]])),
});

export const seedStoreTargets = (branches, store) => {
    const state = {};
    const ensure = (id) => (state[id] ||= { sale: '', ...Object.fromEntries(STORE_CAT_HEADS.map((head) => [head.slug, []])) });
    for (const branch of branches || []) ensure(branch.id);
    for (const row of store?.rows || []) {
        const entry = ensure(row.branch_id);
        if (row.head_slug === 'sale') entry.sale = numClean(row.param);
        else if (entry[row.head_slug]) entry[row.head_slug].push({ method: row.method, param: numClean(row.param) });
    }
    for (const entry of Object.values(state)) {
        for (const head of STORE_CAT_HEADS) if (entry[head.slug].length === 0) entry[head.slug] = [blankStoreTier(head.defMethod)];
    }
    return state;
};

export const storeFingerprint = (state) => JSON.stringify(
    Object.keys(state || {})
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
        .map((id) => {
            const entry = state[id] || {};
            return [id, canonicalNumber(entry.sale), STORE_CAT_HEADS.map((head) => (entry[head.slug] || []).map((tier) => [tier.method, canonicalNumber(tier.param)]))];
        }),
);

/** True when a showroom entry carries at least one value the API would store. */
const storeEntryHasValue = (entry) => Boolean(entry) && (!isBlankValue(entry.sale)
    || STORE_CAT_HEADS.some((head) => (entry[head.slug] || []).some((tier) => !isBlankValue(tier.param))));

/** Rows for PUT /targets/store plus the draft field id behind each row, so a
 *  server rejection naming a row can focus the right input. Blank values are
 *  not sent (no target), exactly as before.
 *
 *  `baseline` is the seeded server copy. A showroom that HAD saved targets and
 *  is now entirely blank sends `{ branch_id, clear: true }` (W2-03): the save
 *  full-replaces only the showrooms the payload names, so without that row an
 *  emptied showroom silently keeps its old targets. A showroom that was already
 *  blank sends nothing, and with no baseline (an unseeded caller) nothing is
 *  cleared. */
export const buildStoreRows = (branches, state, baseline) => {
    const rows = [];
    const fields = [];
    for (const branch of branches || []) {
        const entry = state?.[branch.id];
        if (!entry) continue;
        if (!isBlankValue(entry.sale)) {
            rows.push({ branch_id: branch.id, head_slug: 'sale', method: 'absolute', param: Number(entry.sale) });
            fields.push(fieldId('st', branch.id, 'sale'));
        }
        for (const head of STORE_CAT_HEADS) {
            (entry[head.slug] || []).forEach((tier, index) => {
                if (isBlankValue(tier.param)) return;
                rows.push({ branch_id: branch.id, head_slug: head.slug, method: tier.method, param: Number(tier.param) });
                fields.push(fieldId('st', branch.id, head.slug, index));
            });
        }
        if (!storeEntryHasValue(entry) && storeEntryHasValue(baseline?.[branch.id])) {
            rows.push({ branch_id: branch.id, clear: true });
            fields.push(fieldId('st', branch.id, 'sale'));
        }
    }
    return { rows, fields };
};

/** The showrooms buildStoreRows would clear, for the pre-save review. */
export const clearedStoreBranches = (branches, state, baseline) => (branches || []).filter(
    (branch) => !storeEntryHasValue(state?.[branch.id]) && storeEntryHasValue(baseline?.[branch.id]),
);

/** A saved showroom value as the admin typed it: "₹5,000" or "9% of total sale". */
const storeValueText = (method, value) => (method === 'ratio_of_total_sale'
    ? `${numClean(value)}% of total sale`
    : `₹${Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : numClean(value)}`);

/** `baseline` (optional) is the seeded server copy, as for buildStoreRows.
 *  With it, every saved value this save blanks is named (owner decision
 *  OQ-16): the save replaces the showroom's rows with only the values sent, so
 *  a blanked Sale target, or a head whose every tier is blanked, is deleted
 *  and counts as ₹0 in the payout; a blanked tier beside other tiers of its
 *  head is dropped from that head's ladder. A showroom left with no value at
 *  all is not named here: the page names it once through
 *  clearedStoreBranches, as a removal of every target of that showroom. */
export const reviewStoreTargets = (branches, state, baseline = null) => {
    const errors = {};
    const warnings = [];
    for (const branch of branches || []) {
        const entry = state?.[branch.id];
        if (!entry) continue;
        const before = storeEntryHasValue(entry) ? baseline?.[branch.id] || null : null;
        const name = branch.code || branch.name || `Showroom ${branch.id}`;
        const saleId = fieldId('st', branch.id, 'sale');
        const sale = numberState(entry.sale);
        if (sale.invalid) errors[saleId] = ENTER_NUMBER;
        else if (!sale.blank && sale.number < 0) warnings.push({ id: saleId, message: negative(`${name} sale target`, sale.number) });
        let percentTiers = 0;
        for (const head of STORE_CAT_HEADS) {
            const tiers = entry[head.slug] || [];
            tiers.forEach((tier, index) => {
                const id = fieldId('st', branch.id, head.slug, index);
                const value = numberState(tier.param);
                if (value.blank) return;
                if (value.invalid) { errors[id] = ENTER_NUMBER; return; }
                const subject = `${name} ${head.label} tier ${index + 1}`;
                if (tier.method === 'ratio_of_total_sale') percentTiers += 1;
                if (value.number < 0) warnings.push({ id, message: negative(subject, value.number) });
                else if (tier.method === 'ratio_of_total_sale' && value.number > 100) {
                    warnings.push({ id, message: `${subject} is ${numClean(value.number)}% of total sale, above 100%.` });
                }
            });
            const saved = (before?.[head.slug] || []).filter((tier) => !isBlankValue(tier.param));
            if (!saved.length) continue;
            /* A saved tier whose input is still on screen and now blank. */
            const blanked = tiers
                .map((tier, index) => ({ tier, index, was: before[head.slug][index] }))
                .filter(({ tier, was }) => isBlankValue(tier.param) && was && !isBlankValue(was.param));
            if (!tiers.some((tier) => !isBlankValue(tier.param))) {
                const id = fieldId('st', branch.id, head.slug, blanked[0]?.index ?? 0);
                warnings.push({
                    id: tiers.length ? id : saleId,
                    message: `${name} ${head.label} target was ${saved.map((tier) => storeValueText(tier.method, tier.param)).join(', ')} and is now blank, so saving removes it and the ${head.label} target counts as ₹0.`,
                });
            } else {
                for (const { index, was } of blanked) {
                    warnings.push({
                        id: fieldId('st', branch.id, head.slug, index),
                        message: `${name} ${head.label} tier ${index + 1} was ${storeValueText(was.method, was.param)} and is now blank, so saving removes that tier.`,
                    });
                }
            }
        }
        const saleCleared = Boolean(before) && sale.blank && !isBlankValue(before.sale);
        if (saleCleared) {
            warnings.push({
                id: saleId,
                message: `${name} sale target was ${storeValueText('absolute', before.sale)} and is now blank, so saving removes it and the sale target counts as ₹0${percentTiers > 0 ? '; its % of total sale tiers resolve to ₹0' : ''}.`,
            });
        } else if (sale.blank && percentTiers > 0) {
            warnings.push({ id: saleId, message: `${name} sale target is blank, so its % of total sale tiers resolve to ₹0.` });
        }
    }
    return { errors, warnings };
};

/** 0-based payload index for a 1-based API row, or null. */
const rowIndexOf = (data) => {
    const row = Number(data?.row);
    return Number.isInteger(row) && row >= 1 ? row - 1 : null;
};

/** Map a 400 body ({ message, code, row, branch_id, head_slug, field }) to a
 *  draft field. The API numbers rows from 1; fields[i] is the input behind
 *  payload row i + 1. */
export const storeFieldForServerError = (data, fields = []) => {
    if (!data || typeof data !== 'object') return null;
    const index = rowIndexOf(data);
    const atRow = index == null ? undefined : fields[index];
    if (data.branch_id != null) {
        const head = data.head_slug || 'sale';
        const prefix = head === 'sale' ? fieldId('st', data.branch_id, 'sale') : `${fieldId('st', data.branch_id, head)}-`;
        if (String(atRow || '').startsWith(prefix)) return atRow;
        return fields.find((id) => id.startsWith(prefix)) || (head === 'sale' ? prefix : `${prefix}0`);
    }
    return atRow || null;
};

/* ─── Set RSO Targets ────────────────────────────────────────────────── */

/* × (salary-multiple) heads + a ₹ Collection head. antique = PJWS. */
export const RSO_MULT_HEADS = [
    { slug: 'sale',    label: 'Sale' },
    { slug: 'diamond', label: 'Diamond' },
    { slug: 'antique', label: 'Antique / PJWS' },
    { slug: 'kitty',   label: 'Kitty' },
];
const RSO_EDITABLE = ['salary', ...RSO_MULT_HEADS.map((head) => head.slug), 'collection'];

export const seedRsoRow = (row) => ({
    emp_code: row.emp_code, rso_key: row.rso_key, user_exists: row.user_exists,
    rso_name: row.rso_name, branch_code: row.branch_code,
    removal_version: row.removal_version,
    salary: numClean(row.salary),
    sale: numClean(row.heads?.sale?.multiple), diamond: numClean(row.heads?.diamond?.multiple),
    antique: numClean(row.heads?.antique?.multiple), kitty: numClean(row.heads?.kitty?.multiple),
    collection: numClean(row.heads?.collection?.param),
});

/** The incentive pages' name for the role held by someone who has a saved
 *  RSO target but was not an RSO when the month ended. Owner 1-Oct-2026:
 *  incentive follows the role, so that target is not counted. */
const NOT_RSO_ROLE_LABEL = {
    manager: 'Showroom Manager', floor_manager: 'Floor Manager', other_staff: 'Other Staff',
    branch_manager: 'Branch Manager', greeter: 'Greeter', inventory: 'Inventory',
};
export const notRsoRoleLabel = (role) => NOT_RSO_ROLE_LABEL[role] || String(role || 'Another role').replace(/_/g, ' ');

/** A manual scoring number (owner 1-Oct-2026): null when it can be saved,
 *  else what is wrong with it. It is a parameter's score, from 0 up to the
 *  parameter's weightage; the server checks the same rule. */
export const manualScoreProblem = (value, weightage) => {
    if (isBlankValue(value)) return 'Enter the number.';
    const n = Number(value);
    if (!Number.isFinite(n)) return 'Enter the number as a figure.';
    const max = Number(weightage) || 0;
    if (n < 0 || n > max) return `Use a number from 0 to the weightage, ${exactNumberText(max) ?? max}.`;
    return null;
};

/** Draft identity. The API tracks RSOs by emp code (rso_key = "E:<emp code>"). */
export const rsoDraftKey = (row) => row?.rso_key || `emp:${row?.emp_code ?? ''}`;

export const rsoRowFingerprint = (row) => JSON.stringify(RSO_EDITABLE.map((field) => canonicalNumber(row?.[field])));

/* The editable RSO targets: the × heads, then the ₹ Collection target. */
const RSO_TARGET_HEADS = [...RSO_MULT_HEADS, { slug: 'collection', label: 'Collection' }];

/** The loaded copy of a row from `baselines` (keyed by rsoDraftKey; a Map or
 *  a plain object), or null. */
const rsoBaselineOf = (baselines, row) => {
    const key = rsoDraftKey(row);
    return (baselines instanceof Map ? baselines.get(key) : baselines?.[key]) || null;
};

/** True when this save blanks a target the row was loaded with. */
const rsoHeadCleared = (row, before, slug) => Boolean(before) && isBlankValue(row?.[slug]) && !isBlankValue(before[slug]);

/** PUT /targets/rso rows. A blank salary is sent as 0 (owner decision OQ-16).
 *
 *  `baselines` (optional) is the loaded copy of each row, keyed by
 *  rsoDraftKey — a Map or a plain object. The API leaves a head it is not
 *  sent exactly as saved (Excel imports rely on that), so a target that was
 *  saved and is now blank is sent as { head_slug, clear: true }, which
 *  deletes it: it no longer reappears or pays, and the payout counts it as 0.
 *  A head that was already blank sends nothing, and with no baselines (an
 *  unseeded caller) nothing is cleared. */
export const buildRsoPayload = (rows, baselines = null) => (rows || []).map((row) => {
    const before = rsoBaselineOf(baselines, row);
    const heads = [];
    for (const head of RSO_TARGET_HEADS) {
        if (!isBlankValue(row[head.slug])) {
            heads.push(head.slug === 'collection'
                ? { head_slug: 'collection', method: 'absolute', param: Number(row.collection) }
                : { head_slug: head.slug, method: 'salary_multiple', multiple: Number(row[head.slug]) });
        } else if (rsoHeadCleared(row, before, head.slug)) heads.push({ head_slug: head.slug, clear: true });
    }
    return { emp_code: row.emp_code, rso_name: row.rso_name, branch_id: null,
        salary: isBlankValue(row.salary) ? 0 : Number(row.salary), heads };
});

/** `baselines` (optional) is the same loaded copy buildRsoPayload takes.
 *  With it, a multiple or collection target that was saved and is now blank
 *  is named too: the save deletes it (buildRsoPayload sends it as a clear)
 *  and, under owner decision OQ-16, the payout counts it as ₹0. A head that
 *  was already blank is not changed by the save and is not listed. */
export const reviewRsoRows = (rows, baselines = null) => {
    const errors = {};
    const warnings = [];
    for (const row of rows || []) {
        const key = rsoDraftKey(row);
        const before = rsoBaselineOf(baselines, row);
        const who = row.emp_code ? `${row.emp_code}${row.rso_name ? ` (${row.rso_name})` : ''}` : (row.rso_name || 'RSO');
        const salaryId = fieldId('rso', key, 'salary');
        const salary = numberState(row.salary);
        const hasMultiple = RSO_MULT_HEADS.some((head) => !isBlankValue(row[head.slug]));
        if (salary.invalid) errors[salaryId] = ENTER_NUMBER;
        else if (salary.blank) {
            warnings.push({ id: salaryId, message: `${who} salary is blank and will be saved as ₹0${hasMultiple ? ', so salary-multiple targets resolve to ₹0' : ''}.` });
        } else if (salary.number < 0) warnings.push({ id: salaryId, message: negative(`${who} salary`, salary.number) });
        for (const head of RSO_TARGET_HEADS) {
            const id = fieldId('rso', key, head.slug);
            const value = numberState(row[head.slug]);
            const subject = `${who} ${head.label}${head.slug === 'collection' ? ' target' : ' multiple'}`;
            if (value.invalid) errors[id] = ENTER_NUMBER;
            else if (value.blank) {
                if (rsoHeadCleared(row, before, head.slug)) {
                    warnings.push({ id, message: `${subject} was ${numClean(before[head.slug])} and is now blank, so saving removes the ${head.label} target and it counts as ₹0.` });
                }
            } else if (value.number < 0) warnings.push({ id, message: negative(subject, value.number) });
        }
    }
    return { errors, warnings };
};

/** Map a 400 body ({ message, code, row, emp_code, head_slug, field }) to a
 *  draft field; `rows` are the payload rows in order (API row 1 = rows[0]). */
export const rsoFieldForServerError = (data, rows = []) => {
    if (!data || typeof data !== 'object') return null;
    const index = rowIndexOf(data);
    const row = data.emp_code != null
        ? rows.find((item) => String(item.emp_code) === String(data.emp_code))
        : (index == null ? null : rows[index]);
    if (!row) return null;
    const field = RSO_EDITABLE.includes(data.head_slug) ? data.head_slug : 'salary';
    return fieldId('rso', rsoDraftKey(row), field);
};

/* ─── Set Staff Incentive ────────────────────────────────────────────── */

export const STAFF_HEADS = [
    { slug: 'sale',    label: 'Sale' },
    { slug: 'diamond', label: 'Diamond' },
    { slug: 'antique', label: 'Antique / PJWS' },
    { slug: 'kitty',   label: 'Kitty' },
];

export const seedStaffIncentive = (data) => ({
    slabs: Object.fromEntries(STAFF_HEADS.map((head) => [head.slug, (data?.slabs?.[head.slug] || []).map((row) => ({
        threshold_pct: numClean(row.threshold_pct),
        rate: numClean(row.rate),
        rate_type: row.rate_type === 'pct' ? 'pct' : 'flat',
    }))])),
    gates: (data?.gates || []).map((row) => ({
        head_slug: row.head_slug, gate_metric: row.gate_metric,
        gate_category: row.gate_category || '', direction: row.direction || 'down',
        threshold_pct: numClean(row.threshold_pct), slabs_down: numClean(row.slabs_down),
    })),
});

export const staffFingerprint = (config) => JSON.stringify([
    STAFF_HEADS.map((head) => (config?.slabs?.[head.slug] || [])
        .map((row) => [canonicalNumber(row.threshold_pct), canonicalNumber(row.rate), row.rate_type === 'pct' ? 'pct' : 'flat'])),
    (config?.gates || []).map((row) => [row.head_slug, row.gate_metric, row.gate_category || '', row.direction || 'down',
        canonicalNumber(row.threshold_pct), canonicalNumber(row.slabs_down)]),
]);

export const reviewStaffIncentive = (config) => {
    const errors = {};
    const warnings = [];
    for (const head of STAFF_HEADS) {
        (config?.slabs?.[head.slug] || []).forEach((row, index) => {
            const subject = `${head.label} slab ${index + 1}`;
            const fields = [
                { key: 'threshold', value: numberState(row.threshold_pct), label: 'threshold' },
                { key: 'rate', value: numberState(row.rate), label: 'rate' },
            ];
            const blanks = [];
            for (const field of fields) {
                const id = fieldId('staff', head.slug, index, field.key);
                if (field.value.invalid) errors[id] = ENTER_NUMBER;
                else if (field.value.blank) blanks.push({ id, label: field.label });
                else if (field.value.number < 0) warnings.push({ id, message: negative(`${subject} ${field.label}`, field.value.number) });
            }
            if (blanks.length) {
                warnings.push({ id: blanks[0].id, message: `${subject} has a blank ${blanks.map((blank) => blank.label).join(' and ')}, so this slab will not be saved.` });
            }
        });
    }
    (config?.gates || []).forEach((row, index) => {
        const id = (field) => gateFieldId('staff-gate', index, field);
        if (!STAFF_HEADS.some((head) => head.slug === row.head_slug)) errors[id('head')] = 'Choose a staff incentive head.';
        if (!GATE_METRICS.some((metric) => metric.value === row.gate_metric)) errors[id('metric')] = 'Choose a gate metric.';
        if (!['up', 'down'].includes(row.direction)) errors[id('direction')] = 'Choose Up or Down.';
        if (row.gate_metric === 'store_category_sale' &&
            (!(row.gate_category || ['sale', 'diamond', 'antique'].includes(row.head_slug)) ||
                (row.gate_category && !['diamond', 'antique', 'diamond-jewellery', 'pjws'].includes(row.gate_category)))) {
            errors[id('category')] = 'Choose Diamond or Antique / PJWS for this gate.';
        }
        const threshold = numberState(row.threshold_pct);
        if (threshold.blank || threshold.invalid) errors[id('threshold')] = ENTER_NUMBER;
        else if (threshold.number < 0) warnings.push({ id: id('threshold'), message: negative(`Gate ${index + 1} threshold`, threshold.number) });
        const shift = numberState(row.slabs_down);
        if (shift.blank || shift.invalid) errors[id('slabs')] = ENTER_NUMBER;
        else if (!Number.isInteger(shift.number)) errors[id('slabs')] = 'Enter a whole number.';
        else if (shift.number < 1) errors[id('slabs')] = 'Enter 1 or more.';
    });
    return { errors, warnings };
};

/** A save refused because the saved copy changed after it was loaded (W1-08
 *  answers 409 CONFIG_CHANGED / CUTOFFS_CHANGED and writes nothing). */
export const isStaleSave = (error) => error?.response?.status === 409;

/** The identity + optimistic-concurrency token a config save must carry. A
 *  missing staff_class is refused (422 CONFIG_NOT_LOADED), never guessed. */
const loadedIdentity = (loaded) => ({
    staff_class: loaded?.staff_class ?? null,
    ...(loaded?.config_version ? { expected_version: String(loaded.config_version) } : {}),
});

/** PUT /targets/staff-incentive `config`: every head's slab list, plus the
 *  staff class and config_version the draft was seeded from. */
export const buildStaffIncentiveConfig = (draft, loaded) => ({
    ...loadedIdentity(loaded),
    slabs: Object.fromEntries(STAFF_HEADS.map((head) => [head.slug, (draft?.slabs?.[head.slug] || []).map((row) => ({
        threshold_pct: row.threshold_pct,
        rate: row.rate,
        rate_type: row.rate_type === 'pct' ? 'pct' : 'flat',
    }))])),
    gates: (draft?.gates || []).map((row) => ({
        head_slug: row.head_slug, gate_metric: row.gate_metric,
        gate_category: row.gate_category || null, direction: row.direction,
        threshold_pct: row.threshold_pct, slabs_down: row.slabs_down,
    })),
});

/** 400 body { list: 'slabs', head_slug, row (from 1), field: threshold_pct | rate }. */
export const staffFieldForServerError = (data) => {
    if (data?.list === 'gates') {
        const index = rowIndexOf(data);
        const name = { head_slug: 'head', gate_metric: 'metric', gate_category: 'category', direction: 'direction',
            threshold_pct: 'threshold', slabs_down: 'slabs' }[data.field];
        return index != null && name ? gateFieldId('staff-gate', index, name) : null;
    }
    if (!data || typeof data !== 'object' || !STAFF_HEADS.some((head) => head.slug === data.head_slug)) return null;
    const index = rowIndexOf(data);
    if (index == null) return null;
    return fieldId('staff', data.head_slug, index, data.field === 'rate' ? 'rate' : 'threshold');
};

/* ─── Set Scoring ────────────────────────────────────────────────────── */

export const seedScoring = (data) => ({
    params: (data?.params || []).map((param) => ({
        ...param,
        label: param.label ?? '',
        target_value: numClean(param.target_value),
        weightage: numClean(param.weightage),
        is_active: Boolean(param.is_active),
    })),
    slabs: (data?.slabs || []).map((slab) => ({ up_to_pct: numClean(slab.up_to_pct), payout_pct: numClean(slab.payout_pct) })),
    showroom_off: [...new Set((data?.showroom_off || []).map(Number))].sort((a, b) => a - b),
    manual: Object.fromEntries(Object.entries(data?.manual || {}).map(([key, byBranch]) => [key, Object.fromEntries(
        Object.entries(byBranch || {}).filter(([, value]) => !isBlankValue(value)).map(([branchId, value]) => [branchId, numClean(value)]),
    )])),
});

export const scoringFingerprint = (config) => JSON.stringify({
    params: (config?.params || []).map((param) => [
        param.param_key ?? '', String(param.label ?? ''), Number(param.section), param.measure ?? null, param.source ?? null,
        param.source_key ?? null, canonicalNumber(param.target_value), param.target_method ?? null,
        canonicalNumber(param.weightage), Boolean(param.is_active),
    ]),
    slabs: (config?.slabs || []).map((slab) => [canonicalNumber(slab.up_to_pct), canonicalNumber(slab.payout_pct)]),
    showroom_off: [...new Set((config?.showroom_off || []).map(Number))].sort((a, b) => a - b),
    manual: Object.keys(config?.manual || {}).sort().map((key) => [key, Object.keys(config.manual[key] || {})
        .filter((branchId) => !isBlankValue(config.manual[key][branchId]))
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
        .map((branchId) => [branchId, canonicalNumber(config.manual[key][branchId])])])
        .filter(([, entries]) => entries.length > 0),
});

export const activeWeightTotal = (config) => Math.round((config?.params || [])
    .filter((param) => param.is_active)
    .reduce((sum, param) => sum + (Number(param.weightage) || 0), 0) * 10) / 10;

export const reviewScoring = (config, branches = []) => {
    const errors = {};
    const warnings = [];
    const params = config?.params || [];
    params.forEach((param, index) => {
        const label = String(param.label ?? '').trim();
        const name = label || `Parameter ${index + 1}`;
        if (!label) errors[fieldId('score', 'p', index, 'label')] = 'Enter a parameter name. Unnamed parameters are not saved.';
        const numeric = [
            { key: 'target', value: numberState(param.target_value), label: 'target', blank: 'will be saved as 0' },
            { key: 'weight', value: numberState(param.weightage), label: 'weightage', blank: 'will count as 0' },
        ];
        for (const field of numeric) {
            const id = fieldId('score', 'p', index, field.key);
            if (field.value.invalid) errors[id] = ENTER_NUMBER;
            else if (field.value.blank) { if (param.is_active) warnings.push({ id, message: `${name} ${field.label} is blank and ${field.blank}.` }); }
            else if (field.value.number < 0) warnings.push({ id, message: negative(`${name} ${field.label}`, field.value.number) });
        }
    });
    const total = activeWeightTotal(config);
    if (total !== 100) {
        const firstActive = params.findIndex((param) => param.is_active);
        warnings.push({ id: firstActive >= 0 ? fieldId('score', 'p', firstActive, 'weight') : null,
            message: `Active weightages total ${total}, not 100.` });
    }
    (config?.slabs || []).forEach((slab, index) => {
        const upToId = fieldId('score', 'slab', index, 'upto');
        const upTo = numberState(slab.up_to_pct);
        if (upTo.invalid) errors[upToId] = ENTER_NUMBER;
        else if (!upTo.blank && upTo.number < 0) warnings.push({ id: upToId, message: negative(`Payout tier ${index + 1} “up to %”`, upTo.number) });
        const payoutId = fieldId('score', 'slab', index, 'payout');
        const payout = numberState(slab.payout_pct);
        if (payout.invalid) errors[payoutId] = ENTER_NUMBER;
        else if (payout.blank) warnings.push({ id: payoutId, message: `Payout tier ${index + 1} has a blank payout %, so this tier will not be saved.` });
        else if (payout.number < 0) warnings.push({ id: payoutId, message: negative(`Payout tier ${index + 1} payout %`, payout.number) });
    });
    /* Manual achievements: only the inputs the page renders (active manual
       parameters × showrooms that are on), so every flagged field is fixable. */
    const off = new Set((config?.showroom_off || []).map(Number));
    const onBranches = (branches || []).filter((branch) => !off.has(Number(branch.id)));
    for (const param of params.filter((item) => item.source === 'manual' && item.is_active)) {
        for (const branch of onBranches) {
            const value = config?.manual?.[param.param_key]?.[branch.id];
            const id = fieldId('score', 'm', param.param_key, branch.id);
            const state = numberState(value);
            if (state.invalid) errors[id] = ENTER_NUMBER;
            else if (!state.blank && state.number < 0) {
                warnings.push({ id, message: negative(`${param.label || param.param_key} for ${branch.code || branch.name || branch.id}`, state.number) });
            }
        }
    }
    return { errors, warnings };
};

/** PUT /targets/scoring `config`: params, slabs, showroom_off and manual (all
 *  four are required), plus the staff class and config_version it was loaded with. */
export const buildScoringConfig = (draft, loaded) => ({
    ...loadedIdentity(loaded),
    params: (draft?.params || []).map((param) => ({ ...param })),
    slabs: (draft?.slabs || []).map((slab) => ({ up_to_pct: slab.up_to_pct, payout_pct: slab.payout_pct })),
    showroom_off: [...(draft?.showroom_off || [])],
    manual: Object.fromEntries(Object.entries(draft?.manual || {}).map(([key, byBranch]) => [key, { ...(byBranch || {}) }])),
});

const SCORING_PARAM_FIELDS = { label: 'label', param_key: 'label', target_value: 'target', weightage: 'weight' };
const SCORING_SLAB_FIELDS = { up_to_pct: 'upto', payout_pct: 'payout' };

/** 400 bodies name the list: params { row, field: target_value | weightage |
 *  param_key }, slabs { row, field: up_to_pct | payout_pct }, manual
 *  { param_key, branch_id }. showroom_off entries have no typed input. */
export const scoringFieldForServerError = (data) => {
    if (!data || typeof data !== 'object') return null;
    const index = rowIndexOf(data);
    switch (data.list) {
        case 'params': return index == null ? null : fieldId('score', 'p', index, SCORING_PARAM_FIELDS[data.field] || 'label');
        case 'slabs': return index == null ? null : fieldId('score', 'slab', index, SCORING_SLAB_FIELDS[data.field] || 'payout');
        case 'manual': return data.param_key != null && data.branch_id != null ? fieldId('score', 'm', data.param_key, data.branch_id) : null;
        default: return null;
    }
};

/* ─── Kitty Schemes ──────────────────────────────────────────────────── */

/* 6 is the API's documented default instalment number ("Default 6"). */
export const seedKittyCutoffs = (config) => ({
    same: numClean(config?.default ?? 6),
    overrides: Object.fromEntries((config?.schemes || []).map((scheme) => [
        scheme, config?.perScheme?.[scheme] != null ? numClean(config.perScheme[scheme]) : '',
    ])),
});

export const kittyFingerprint = (draft) => JSON.stringify([
    canonicalNumber(draft?.same),
    Object.keys(draft?.overrides || {}).sort().map((scheme) => [scheme, canonicalNumber(draft.overrides[scheme])]),
]);

const wholeNumberError = (value, { required }) => {
    const state = numberState(value);
    if (state.blank) return required ? 'Enter a whole number, 1 or more.' : null;
    if (state.invalid || !Number.isInteger(state.number)) return 'Enter a whole number.';
    if (state.number < 1) return 'Enter 1 or more.';
    return null;
};

export const validateKittyCutoffs = (draft) => {
    const errors = {};
    const same = wholeNumberError(draft?.same, { required: true });
    if (same) errors['kitty-same'] = same;
    for (const [scheme, value] of Object.entries(draft?.overrides || {})) {
        const message = wholeNumberError(value, { required: false });
        if (message) errors[fieldId('kitty', scheme)] = message;
    }
    return errors;
};

/** The value kittyStorage.service.js readCutoff() will actually store for a
 *  cut-off box: blank or 0 → 6, below 1 → 1, 7.5 → 7. null when the text is
 *  not a number at all (the API answers 400 for that). */
export const kittyCutoffSaveValue = (value) => {
    const state = numberState(value);
    if (state.invalid) return null;
    return Math.max(1, Math.trunc((state.blank ? null : state.number) || 6));
};

/** Owner decision (14-Sep-2026, OQ-16 + the Kitty cut-off ruling): an unusual
 *  cut-off WARNS and then saves after one review — it never blocks. Only text
 *  that is not a number at all is still an error, because the API refuses it
 *  with a 400. Each warning names the value that will actually be saved.
 *  validateKittyCutoffs stays exported unchanged for callers that want the old
 *  blocking contract. */
export const reviewKittyCutoffs = (draft) => {
    const errors = {};
    const warnings = [];
    const check = (id, value, subject, { required }) => {
        const state = numberState(value);
        if (state.invalid) { errors[id] = ENTER_NUMBER; return; }
        const saved = kittyCutoffSaveValue(value);
        if (state.blank) {
            if (required) warnings.push({ id, message: `${subject} is blank and will be saved as ${saved}.` });
            return;
        }
        if (saved !== state.number) {
            warnings.push({ id, message: `${subject} is ${numClean(value)} and will be saved as ${saved}.` });
        }
    };
    check('kitty-same', draft?.same, '“Same for all”', { required: true });
    for (const [scheme, value] of Object.entries(draft?.overrides || {})) {
        check(fieldId('kitty', scheme), value, `${scheme} pre-matured instalment no.`, { required: false });
    }
    return { errors, warnings };
};

/** PUT /kitty/config body (without month): perScheme is a list of
 *  { scheme_name, prematured_inst_no } for the filled boxes (a blank box uses
 *  "same for all"), plus the fingerprint GET /kitty/config returned. */
export const buildKittyPayload = (draft, expectedFingerprint) => ({
    same: Number(draft?.same),
    perScheme: Object.entries(draft?.overrides || {})
        .filter(([, value]) => !isBlankValue(value))
        .map(([scheme, value]) => ({ scheme_name: scheme, prematured_inst_no: Number(value) })),
    expected_fingerprint: expectedFingerprint ?? null,
});

/** 400 body { field: 'same' } or { row (from 1), scheme_name, field }. The row
 *  indexes the sent perScheme list, so a trimmed or repeated name still maps. */
export const kittyFieldForServerError = (data, perScheme = []) => {
    if (!data || typeof data !== 'object') return null;
    if (data.field === 'same') return 'kitty-same';
    const index = rowIndexOf(data);
    const scheme = (index == null ? null : perScheme[index]?.scheme_name) ?? data.scheme_name;
    return scheme != null ? fieldId('kitty', scheme) : null;
};

export const KITTY_BACKFILL_MAX_MONTHS = 24;

export const validateBackfillRange = ({ from, to, current = currentMonthKey() }) => {
    const errors = {};
    if (!isMonthKey(from)) errors['kitty-bf-from'] = 'Pick a From month.';
    else if (from > current) errors['kitty-bf-from'] = 'From cannot be a future month.';
    if (!isMonthKey(to)) errors['kitty-bf-to'] = 'Pick a To month.';
    else if (to > current) errors['kitty-bf-to'] = 'To cannot be a future month.';
    if (Object.keys(errors).length === 0) {
        if (from > to) errors['kitty-bf-to'] = 'To must be the same as or after From.';
        else if (monthSpan(from, to) > KITTY_BACKFILL_MAX_MONTHS) errors['kitty-bf-to'] = `Pick a range of ${KITTY_BACKFILL_MAX_MONTHS} months or fewer.`;
    }
    return errors;
};

/* ─── what the save actually did ─────────────────────────────────────
   Every targets/Kitty save and Excel import answers with the rows it could
   NOT store (`skipped`) and the values it stored differently from what was
   sent (`adjusted`). A success toast disappears, so the pages render these as
   a persistent role=status note listing each row and its reason in plain
   text. */

const SKIPPED_REASONS = {
    missing_showroom:      'the showroom was not recognised',
    unknown_showroom:      'the showroom code was not recognised',
    out_of_scope:          'that showroom is outside your access',
    missing_head:          'no target head was given',
    unknown_head:          'the head name was not recognised',
    missing_emp_code:      'no employee code was given',
    missing_metric:        'no gate metric was given',
    missing_tag_id:        'no tag ID was given',
    empty_row:             'the row was empty',
    blank_value:           'the value was blank',
    blank_label:           'the parameter name was blank',
    blank_payout:          'the payout % was blank',
    blank_threshold:       'the threshold was blank',
    blank_tag_threshold:   'the tag threshold was blank',
    blank_rate:            'the rate was blank',
    blank_bonus:           'the bonus % was blank',
    merged_with_later_row: 'a later row for the same person replaced it',
    showroom_off:          'scoring is off for that showroom',
    unknown_param:         'the parameter was not recognised',
};

const rowWhere = (item) => {
    const where = [];
    if (item?.list) where.push(String(item.list));
    if (item?.branch_id != null) where.push(`showroom ${item.branch_id}`);
    if (item?.emp_code) where.push(`emp code ${item.emp_code}`);
    if (item?.scheme_name) where.push(String(item.scheme_name));
    if (item?.head_slug) where.push(String(item.head_slug));
    if (item?.param_key) where.push(String(item.param_key));
    const label = item?.row != null ? `Row ${item.row}` : '';
    if (!label && !where.length) return 'One row';
    return where.length ? `${label || 'One row'} (${where.join(' · ')})` : label;
};

const sentValue = (value) => (value === null || value === undefined || value === '' ? 'blank' : String(value));

/** Plain-text lines for a save/import reply's skipped and adjusted rows.
 *  Empty when everything was stored exactly as sent. */
export const savedRowNotes = (reply) => {
    const lines = [];
    for (const item of reply?.skipped || []) {
        const reason = SKIPPED_REASONS[item?.reason] || String(item?.reason || 'unknown reason').replace(/_/g, ' ');
        lines.push(`${rowWhere(item)} was not saved — ${reason}.`);
    }
    for (const item of reply?.adjusted || []) {
        const what = item?.field === 'same' ? '“Same for all”' : rowWhere(item);
        lines.push(`${what} was saved as ${item?.saved} (you entered ${sentValue(item?.sent)}).`);
    }
    return lines;
};

/* ─── scoring parameter keys ─────────────────────────────────────────
   A new parameter must carry a real key BEFORE anything is typed into it:
   manual achievements are stored under manual[param_key], so two new
   parameters sharing a blank key would share one set of values and the
   server's own custom_N numbering would then save them under a different
   key than the one the page typed into. The rule matches the server
   (targets.service.js): the lowest custom_N no typed key, generated key or
   manual bucket already uses. */
export const nextCustomParamKey = (config) => {
    const used = new Set([
        ...(config?.params || []).map((param) => String(param?.param_key ?? '').trim()).filter(Boolean),
        ...Object.keys(config?.manual || {}),
    ]);
    let next = 1;
    while (used.has(`custom_${next}`)) next += 1;
    return `custom_${next}`;
};

/* ─── incentive payout: every showroom plus Unassigned (OQ-16) ────────
   Owner decision OQ-16 (14-Sep-2026): the "Incentive by showroom" breakdown
   lists EVERY showroom, even at ₹0, plus one "Unassigned" row for payout rows
   that carry no showroom, so the breakdown adds up to the grand total by
   construction.

     • A showroom is its branch id. Its label is the roster code, else the
       code saved on the row (a since-closed showroom keeps its history),
       else "#<id>".
     • `branches` is the viewer's showroom roster (GET /targets/branches,
       already scoped and is_active-filtered). Roster showrooms with no payout
       row are listed at ₹0 with rsos 0 — "nobody on this payout", not a
       missing figure. Pass `rosterKnown: false` when the roster could not be
       loaded: nothing is then claimed about showrooms that are not in the
       rows, and no row is marked as off the roster.
     • A showroom on the rows but not on the roster has onRoster false: closed
       since, or, for a viewer scoped to some showrooms, an active showroom
       outside them (a live RSO row carries the showroom the RSO mostly sold
       at, not the one they are assigned to). The page words it by role.
     • A row whose branch id is not a positive whole number (null, 0, text)
       goes to Unassigned.
     • A row whose total is not a finite number is counted under `missing`
       and never added as ₹0.
   Sums are rounded to paise once, at the end, so floating-point noise never
   opens a gap between the breakdown and the grand total. Pure. */
const payoutBranchId = (value) => {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const toPaise = (value) => Math.round(value * 100) / 100;
const codeOrder = (a, b) => String(a.code).localeCompare(String(b.code), 'en', { numeric: true });

export const payoutShowroomRows = (rows, { branches = [], branchMap = {}, headKeys = [], rosterKnown = true } = {}) => {
    const byId = new Map();
    const blankEntry = (extra) => ({ total: 0, rsos: 0, paid: 0, missing: 0, heads: {}, ...extra });
    if (rosterKnown) {
        for (const branch of branches || []) {
            const id = payoutBranchId(branch?.id);
            if (id == null || byId.has(id)) continue;
            byId.set(id, blankEntry({ key: `branch:${id}`, branch_id: id, code: branch.code || branchMap[id] || `#${id}`, name: branch.name || null, onRoster: true }));
        }
    }
    const unassigned = blankEntry({ key: 'unassigned', branch_id: null, code: 'Unassigned', name: null, unassigned: true, onRoster: null });
    let rowsTotal = 0;
    let missing = 0;
    for (const row of rows || []) {
        const id = payoutBranchId(row?.branch_id);
        let entry = unassigned;
        if (id != null) {
            entry = byId.get(id);
            if (!entry) {
                entry = blankEntry({ key: `branch:${id}`, branch_id: id, code: branchMap[id] || row.branch_code || `#${id}`, name: null,
                    onRoster: rosterKnown ? false : null });
                byId.set(id, entry);
            }
        }
        entry.rsos += 1;
        const total = row?.total === null || row?.total === undefined || row?.total === '' ? Number.NaN : Number(row.total);
        if (!Number.isFinite(total)) { entry.missing += 1; missing += 1; continue; }
        entry.total += total;
        rowsTotal += total;
        if (total > 0) entry.paid += 1;
        headKeys.forEach((key) => {
            const value = Number(row?.heads?.[key]?.total);
            if (Number.isFinite(value)) entry.heads[key] = (entry.heads[key] || 0) + value;
        });
    }
    const settle = (entry) => ({
        ...entry,
        total: toPaise(entry.total),
        heads: Object.fromEntries(Object.entries(entry.heads).map(([key, value]) => [key, toPaise(value)])),
    });
    const showrooms = [...byId.values()].map(settle).sort((a, b) => (b.total - a.total) || codeOrder(a, b));
    const showroomTotal = toPaise(showrooms.reduce((sum, entry) => sum + entry.total, 0));
    const unassignedRow = unassigned.rsos > 0 ? settle(unassigned) : null;
    const unassignedTotal = unassignedRow ? unassignedRow.total : 0;
    return {
        showrooms,
        unassigned: unassignedRow,
        showroomTotal,
        unassignedTotal,
        total: toPaise(showroomTotal + unassignedTotal),
        rowsTotal: toPaise(rowsTotal),
        missing,
    };
};

/** How far the breakdown is from the grand total, in whole rupees: 0 when
 *  they agree (the normal case, because every row is placed), positive when
 *  the breakdown is short, negative when it is above. null when the grand
 *  total itself is unknown. */
export const payoutBreakdownGap = (grandTotal, breakdown) => {
    if (grandTotal === null || grandTotal === undefined || grandTotal === '' || !Number.isFinite(Number(grandTotal))) return null;
    return Math.round(Number(grandTotal) - Number(breakdown?.total || 0));
};

/** The target part of one payout head line. 'not set' when the figure is
 *  missing. A head whose target was left blank carries target_blank from the
 *  engine: owner decision OQ-16 keeps today's math (a blank target counts as
 *  ₹0), and the breakdown says so instead of showing a bare ₹0. */
export const payoutTargetText = (head, format) => {
    const target = head?.target;
    if (target === null || target === undefined || target === '' || !Number.isFinite(Number(target))) return 'not set';
    const amount = format(Number(target));
    return head.target_blank ? `${amount} · counted as 0 (blank)` : amount;
};

/* ─── incentive payout: the October-2026 options (owner 9-Oct-2026) ────
   Two things a month can switch on, both saved per month on Set RSO
   Incentive. A payout that carries neither reads exactly as it did.

     • Diamond / Antique slab picked by SHOWROOM SHARE: the head carries
       basis 'showroom_share', the showroom's category sale and its total
       sale. The slab % is still paid on the RSO's own sale, and the RSO's
       own target plays no part, so the head has no target to show.
     • "Kitty on bill": a flat amount for each qualifying sale bill, shared
       equally between the RSOs who sold on the bill. Owner 10-Oct-2026,
       midday: which bill qualifies is redefined. On the new method the
       bill's invoice amount must be the month's set number of times the
       SLS amount paid on it, or more. Owner 10-Oct-2026, afternoon: the
       same method is now saved in the owner's own formula, the bill's
       upsell, (invoice amount − SLS paid) ÷ invoice amount, at the month's
       "Min upsell %" or more; a month saved as a number of times keeps
       those words until it is saved again. A month whose rule was saved
       before the new method is still paid on the old one: Kitty (SLS +
       Draw discount) at the month's set share or more of the bill's value,
       its MRP with tax or its final sale price with tax (billWords). The
       head says which method paid it and in which form (billMethod), and
       every line is worded from the head.

   These lines explain pay, so a figure the engine did not send is a word
   here, never ₹0. `format` is the page's own rupee format. Pure. */
const payoutFigure = (value) => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value));
const payoutAmount = (value, format, missing = 'not reported') => (payoutFigure(value) ? format(Number(value)) : missing);

/** An RSO's part of a "Kitty on bill" amount. Owner 9-Oct-2026: the bill's
 *  amount is shared equally between the RSOs who sold on it, so a part can
 *  carry paise: ₹25 between two is ₹12.50 each, between three ₹8.33. The
 *  page's rupee format rounds to whole rupees and would print ₹13 and ₹8, so
 *  these figures keep their paise; a whole amount stays whole (₹25, never
 *  ₹25.00). A figure the engine did not send is `missing`, never ₹0. */
export const payoutPartRs = (value, missing = '—') => (payoutFigure(value)
    ? `₹${Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\.00$/, '')}`
    : missing);

/** The showroom-share part of a Diamond / Antique head line: the share that
 *  picked the slab, the two showroom figures behind it, and the RSO's own
 *  sale the slab % is paid on. The share is printed as the engine sent it
 *  (floored to 2 decimals there), never rounded here: 8.99 must not read as
 *  9 beside a 9% slab. `codes` names the showrooms pooled for an RSO who sold
 *  in two or more ("QA1 + QA2"), the way the gate notes do. A share that
 *  could not be worked out (the showroom has no sale) is said in words. */
export const payoutShareText = (head, label, format, codes = '') => {
    const where = codes ? ` (${codes})` : '';
    const share = payoutFigure(head?.share_pct)
        ? `showroom share${where} ${head.share_pct}% (${label} ${payoutAmount(head.share_actual, format)} of total sale ${payoutAmount(head.share_total, format)})`
        : `showroom share${where} not available (no showroom sale)`;
    return `${share} · own sale ${payoutAmount(head?.actual, format)}`;
};

/* ─── Kitty: a negative cycle carries to the next (owner 16-Oct-2026) ───
   The owner's Table 2, "only RSO". On a month whose "Negative cut basis" is
   'carry_next_period' a cycle before the last whose Final Value is negative
   pays ₹0, is cut nothing, and that negative is taken off the next cycle as
   "Old Cycle Premature". The slab is still picked by New Value ÷ the cycle's
   target (owner's answer 1). The LAST cycle's negative Final Value, the
   carried negative included, is cut at the month's Deduct % (owner
   16-Oct-2026, later the same morning: "last wale me to cut krna he hame",
   "% cut hona chaiye"; their −9,000 → −₹900). It replaced the morning's
   answer, a last negative dropped with the month uncut.
   The engine marks such a Kitty head with negative_basis and gives each
   window carry_in (≤ 0), premature and final_value besides today's figures;
   a cut last window also negative_cut and cut_rate, as a Fixed % window
   has them, and the head the cut in negative_cut; a window whose first day
   (IST) is still ahead not_started: true, with nothing worked out for it
   (owner 16-Oct-2026, 09:45). A head without the key
   (every other month, every snapshot finalized before it) reads exactly as
   before. */
export const KITTY_CARRY_BASIS = 'carry_next_period';
export const payoutKittyCarries = (head) => head?.negative_basis === KITTY_CARRY_BASIS;

/** A pending cycle has dates and a target, but contributes no figures yet. */
export const payoutKittyPendingNote = (head) => {
    if (!head?.periods_pending) return '';
    const names = (head.periods || []).filter((period) => period.sync_pending).map((period) => `P${period.no}`);
    return `${names.join(', ') || 'Kitty cycle'} sync pending. Totals include only synced Kitty cycles.`;
};

/* A figure of a carry line written the way the owner's sheet writes it, the
   minus before the ₹ ("−₹2,000"). The sign goes with the figure as shown:
   −0, and a negative under half a rupee (−0.40), read ₹0, never "−₹0";
   −0.50 shows as −₹1. A figure the engine did not send is `missing`. A
   figure of 0 or more reads exactly as `format` prints it. */
const carrySigned = (value, format, missing) => {
    if (!payoutFigure(value)) return missing;
    const number = Number(value) || 0;
    const shown = format(Math.abs(number));
    return number < 0 && shown !== format(0) ? `−${shown}` : shown;
};

/* A carry cycle that has not started yet (owner 16-Oct-2026, 09:45: "jab tak
   cyce start na ho tab tak prematur value us cycle me mt dikana na he uski
   clauclation"). The engine marks it not_started: true and works nothing out
   for it, no carried negative, no Final Value and no cut, until its first
   day in IST. A window without the key (every live window that has started,
   every snapshot finalized before the rule) is not one. */
const carryNotStarted = (window) => window?.not_started === true;

/* "2026-10-21" → "starts 21 Oct": the day a cycle not started yet opens. The
   month name comes from MONTH_SHORT, as a bill's day does ("Sep", never the
   browser's "Sept"). A start the engine did not send reads "not started yet". */
const carryStarts = (from) => {
    const match = /^\d{4}-(\d{2})-(\d{2})/.exec(String(from ?? '').trim());
    const month = match ? MONTH_SHORT[Number(match[1]) - 1] : null;
    return month ? `starts ${Number(match[2])} ${month}` : 'not started yet';
};

/** A carry cycle's amount at the right end of its line: a cut last cycle
 *  reads −₹900, as its cut does on the line (owner 16-Oct-2026); a paid or
 *  ₹0 cycle exactly as the page's `format` prints it. Not sent is "—", and
 *  so is a cycle that has not started: nothing is worked out for it yet. */
export const payoutCarryAmount = (window, format) => (carryNotStarted(window) ? '—' : carrySigned(window?.total, format, '—'));

/** One cycle's line of a carry month, in the owner's own column words and in
 *  full rupees (`format` is the page's whole-rupee format), so it reads the
 *  way the owner's sheet does:
 *    target ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature −₹2,000 ·
 *    PreMature ₹16,000 · Final Value −₹6,000 → carried to P3
 *  A negative Final Value says where it went: to the next cycle `nextNo`;
 *  on the last cycle (nextNo null) into its cut,
 *    … · Final Value −₹9,000 → cut −₹900 @10% (last cycle)
 *  or, when the window holds no cut (a snapshot finalized before the cut, or
 *  a Deduct % of 0), nowhere ("not carried (month ends)"). A paid or ₹0
 *  Final Value names its slab. Only the cut last cycle names a cut.
 *  A cycle that has not started yet names only its target and its first day,
 *    target ₹40,000 · starts 21 Oct
 *  never a New Value, a carried Old Cycle Premature, a PreMature, a Final
 *  Value or a cut (owner 16-Oct-2026, 09:45: "esa na ho ki cyclce 11-20 me
 *  -1000 h wo cycle me 21 se 31 me bhi dikha di"). The cycle before it still
 *  reads "→ carried to P3": that is where its negative goes.
 *  A figure the engine did not send is a word, never ₹0. `keepGroups` (the
 *  page) puts no-break spaces inside each column word and its figure, so on
 *  a phone the line breaks at a " · " or before the arrow, never inside
 *  "Old Cycle Premature −₹2,000". Pure. */
export const payoutCarryWindowText = (window, nextNo, format, { keepGroups = false } = {}) => {
    const signed = (value, missing = 'not reported') => carrySigned(value, format, missing);
    const group = (text) => (keepGroups ? text.replace(/ /g, '\u00a0') : text);
    if (carryNotStarted(window)) return [`target ${signed(window?.target, 'not set')}`, carryStarts(window?.from)].map(group).join(' · ');
    const ach = payoutFigure(window?.achievement_pct) ? ` (${window.achievement_pct}%)` : '';
    /* The engine leaves the slab out (null) exactly when the Final Value is
       negative, and cuts only the last such window (negative_cut over 0, at
       cut_rate %, the month's Deduct %). */
    const negative = window?.slab_rate == null || Number(window?.final_value) < 0;
    const cut = payoutFigure(window?.negative_cut) && Number(window.negative_cut) > 0;
    const outcome = cut
        ? `→ cut ${signed(-Number(window.negative_cut))}${payoutFigure(window.cut_rate) ? ` @${window.cut_rate}%` : ''}${nextNo == null ? ' (last cycle)' : ''}`
        : negative
            ? (nextNo != null ? `→ carried to P${nextNo}` : '→ not carried (month ends)')
            : `→ slab ${window.slab_rate}%`;
    return `${[
        `target ${signed(window?.target, 'not set')}`,
        `New Value ${signed(window?.actual)}${ach}`,
        `Old Cycle Premature ${signed(window?.carry_in)}`,
        `PreMature ${signed(window?.premature)}`,
        `Final Value ${signed(window?.final_value)}`,
    ].map(group).join(' · ')} ${group(outcome)}`;
};

/* The three rate classes of a bill, highest rate first in the owner's plan
   (₹100 / ₹50 / ₹25). A class this page does not know is named as sent. */
const BILL_CLASS_LABELS = { diamond: 'Diamond', antique: 'Antique', gold_plain: 'Gold Plain' };
const billClassLabel = (key) => BILL_CLASS_LABELS[key] || String(key ?? '').replace(/_/g, ' ').trim();
/* "2026-10-03" → "3 Oct": the bill's day inside the payout month. The month
   name comes from MONTH_SHORT, not from the browser ("Sep" vs "Sept"). */
const billDay = (date) => {
    const text = String(date ?? '').trim();
    const match = /^\d{4}-(\d{2})-(\d{2})/.exec(text);
    const month = match ? MONTH_SHORT[Number(match[1]) - 1] : null;
    return month ? `${Number(match[2])} ${month}` : text;
};

/* What a bill's Kitty share is measured against. Owner 10-Oct-2026: it is an
   option of the month's rule on Set RSO Incentive, the bill's MRP with tax
   (the report's MRPWITHTAX) or its final sale price with tax, because the
   final price is what is left after the discount: the owner's draw bill
   (₹70,000 off an MRP of ₹80,336) reads 677% of its final price and 87% of
   its MRP. The engine names the base on the head only when it is MRP
   (`base: 'mrp_with_tax'`), and `bill_value` and `share_pct` of its bills
   are then on MRP (a line whose MRP is missing or below its final price
   counts at its final price there). A head without the key is on the final
   sale price, which is every head paid before the option existed, and keeps
   the words it always had. Those words name no price, so a base this page
   does not know reads the same way and never as a sentence that could be
   false. `value` names the bill's value on a bill row; `of` and `note` end
   "… or more of …" under the head and in the CSV report block. These are
   the old method's words only: a head on the new method measures no share
   and is never worded from here (billMethod). */
const BILL_WORDS = { value: 'bill', of: 'the bill', note: 'the bill value' };
const BILL_WORDS_MRP = { value: 'MRP', of: 'the MRP', note: 'the bill\'s MRP with tax' };
const billWords = (head) => (head?.base === 'mrp_with_tax' ? BILL_WORDS_MRP : BILL_WORDS);

/* Which method a "Kitty on bill" head was paid on. Owner 10-Oct-2026, midday:
   which bill qualifies is redefined. On the new method a bill earns its
   amount when its INVOICE AMOUNT is at least the month's "Min bill ÷ SLS"
   times the SLS amount PAID on it, both read from the Payment-Wise
   Collection data (the owner's bill 6851: ₹84,930 on an SLS of ₹40,000 is
   2.12 times). The engine names it on the head (`method: 'sls_upsell'`, with
   `min_multiple`), and each bill then carries `sls_amount` and `multiple`
   where a bill of the old method carries `kitty_amount` and `share_pct`.
   The old method is the Kitty DISCOUNT (SLS + Draw) at a share of the bill's
   value or more ('share' here). A month saved on it is paid on it until a
   Super admin saves the rule again, and its head has no `method`: that is
   every head paid before the new method existed, and it keeps its words to
   the letter.
   Owner 10-Oct-2026, afternoon: the owner did not recognise the rule in
   "2.12 times" and gave it in the owner's own formula, "(Invoice_Amt − SLS)
   ÷ Invoice_Amt ≥ 50%". The rule is now saved as that upsell %, the month's
   "Min upsell %", and the engine sends it on the head as `min_upsell_pct`
   beside the same `method`, with `upsell_pct` on each bill where `multiple`
   was ('upsell_pct' here; bill 6851 is an upsell of 52.9%). At 50% it pays
   the bills that 2 times pays. A rule saved between midday and this release
   is not moved by it: its head still carries `min_multiple` and no
   `min_upsell_pct`, and keeps the midday words to the letter ('sls_upsell'
   here) until a Super admin saves the rule again. The key decides, not its
   value: a head that carries it reads by upsell % even beside a
   `min_multiple`, as the engine reads such a rule.
   A `method` this page does not know is a rule it cannot word. Such a head
   reads as the old method only when it carries that method's own figure
   (`min_share_pct`); otherwise the page says the rule was not reported,
   never a sentence about a method the month may not be on. */
const billMethod = (head) => {
    if (head?.method === 'sls_upsell') return head.min_upsell_pct !== undefined ? 'upsell_pct' : 'sls_upsell';
    return head?.method === undefined || payoutFigure(head.min_share_pct) ? 'share' : 'unknown';
};
/* "2 times", for "… 2 times the SLS amount …" on the new method: the
   month's saved "Min bill ÷ SLS", printed as the engine sent it. A number
   that was not sent is a word, never a number made up here. */
const billTimes = (head) => (payoutFigure(head?.min_multiple) ? `${head.min_multiple} times` : 'the set multiple of');
/* "50%", for "… an upsell of 50% or more" by upsell %: the month's saved
   "Min upsell %", printed as the engine sent it. A number that was not sent
   is a word here too, never a number made up on the page. */
const billUpsell = (head) => (payoutFigure(head?.min_upsell_pct) ? `${head.min_upsell_pct}%` : 'the set upsell %');

/** The line under the "Kitty on bill" head: how many bills qualified and on
 *  what (billMethod: at what upsell %, at how many times the SLS amount, or
 *  at what Kitty share and of what, billWords), then what each rate class
 *  earned this RSO ("Diamond 1 bill ₹100"). Owner 9-Oct-2026: a bill's
 *  amount is shared equally between the RSOs who sold on it, so the figure
 *  is the RSO's own rupees for the class (`pay`), never count × rate: one
 *  Gold Plain bill sold with another RSO is ₹12.50, not ₹25. A head with no
 *  `pay` (the shape before the split, which was never released) names its
 *  bills and says the amount was not reported. */
export const payoutBillSummary = (head) => {
    if (!payoutFigure(head?.bills)) return 'bills not reported';
    const bills = Number(head.bills);
    if (bills <= 0) return 'no qualifying bill';
    const share = payoutFigure(head.min_share_pct) ? `${head.min_share_pct}%` : 'the set share';
    /* No-break spaces inside one group: on a phone the line then breaks at
       a " · " and never between a count and its amount ("Diamond 3 bills" /
       "₹300"). */
    const group = (text) => text.replace(/ /g, '\u00a0');
    const classes = [...new Set([...Object.keys(BILL_CLASS_LABELS), ...Object.keys(head.counts || {})])]
        .filter((key) => Number(head.counts?.[key]) > 0)
        .map((key) => {
            const count = Number(head.counts[key]);
            const named = `${billClassLabel(key)} ${count} bill${count === 1 ? '' : 's'}`;
            const pay = head.pay?.[key];
            return payoutFigure(pay) ? group(`${named} ${payoutPartRs(pay)}`) : `${group(named)} amount not reported`;
        });
    const counted = `${bills} bill${bills === 1 ? '' : 's'}`;
    const method = billMethod(head);
    const lead = method === 'upsell_pct' ? `${counted} with an upsell of ${billUpsell(head)} or more`
        : method === 'sls_upsell' ? `${counted} at ${billTimes(head)} the SLS amount or more`
            : method === 'share' ? `${counted} with Kitty at ${share} or more of ${billWords(head).of}`
                : `${counted}, rule not reported`;
    return [lead, ...classes].join(' · ');
};

/* Why one bill qualified, in the words of the method its head was paid on
   (billMethod). On the new method (owner 10-Oct-2026, midday): the bill's
   invoice amount, the SLS amount paid on it and how many times the one is of
   the other, "bill ₹84,930 · SLS ₹40,000 (2.12 times)". The engine cuts that
   number to 2 decimals and it is printed as sent, never rounded here, so
   it cannot read as more than the bill really reached. By upsell % (owner
   10-Oct-2026, afternoon) the same two amounts and, in place of the times,
   the bill's upsell: "bill ₹84,930 · SLS ₹40,000 (upsell 52.9%)". That % is
   cut to 2 decimals by the engine as well and printed as sent for the same
   reason: 49.99 must never read as 50 beside a "Min upsell %" of 50. A % that
   was not sent is left out, never worked out here. On the old method:
   the words it always had, the bill's value named by the head's base ("MRP
   ₹80,336" or "bill ₹10,336", owner 10-Oct-2026 morning), so the % beside
   the Kitty amount is never read against the wrong price. A method this
   page does not know has figures it cannot name, and the row says so. */
const billReason = (head, bill, format) => {
    const method = billMethod(head);
    if (method === 'upsell_pct') {
        return `bill ${payoutAmount(bill?.bill_value, format)} · SLS ${payoutAmount(bill?.sls_amount, format)}`
            + `${payoutFigure(bill?.upsell_pct) ? ` (upsell ${bill.upsell_pct}%)` : ''}`;
    }
    if (method === 'sls_upsell') {
        return `bill ${payoutAmount(bill?.bill_value, format)} · SLS ${payoutAmount(bill?.sls_amount, format)}`
            + `${payoutFigure(bill?.multiple) ? ` (${bill.multiple} time${String(bill.multiple).trim() === '1' ? '' : 's'})` : ''}`;
    }
    if (method !== 'share') return `bill ${payoutAmount(bill?.bill_value, format)} · rule figures not reported`;
    return `${billWords(head).value} ${payoutAmount(bill?.bill_value, format)} · Kitty ${payoutAmount(bill?.kitty_amount, format)}`
        + `${payoutFigure(bill?.share_pct) ? ` (${bill.share_pct}%)` : ''}`;
};

/** The bills behind a "Kitty on bill" head, one row each: which bill, why it
 *  qualified and what it was paid as, and this RSO's part of its amount. A
 *  bill sold by two or more RSOs says so with the bill's full amount ("₹25
 *  split between 2 RSOs", owner 9-Oct-2026); the row's amount is still the
 *  RSO's own part. `more` is how many qualifying bills are counted in the
 *  head but not listed (the engine lists the first 100, by date). A bill
 *  with no main category on it has an empty mix and is paid at the general
 *  rate. `format` prints the bill's own figures, which are named by the
 *  method the head was paid on (billReason). */
export const payoutBillList = (head, format) => {
    const list = Array.isArray(head?.list) ? head.list : [];
    const rows = list.map((bill, index) => {
        const mix = String(bill?.mix ?? '').split('+').map((part) => part.trim()).filter(Boolean);
        /* A split is said only when the engine says between how many RSOs
           (it sends `rsos` for two or more). A row that carries `shared`
           instead (the shape built before the split, never released) named
           no number and paid one RSO the whole amount: it is not a split. */
        const rsos = payoutFigure(bill?.rsos) && Number(bill.rsos) > 1 ? Number(bill.rsos) : 0;
        return {
            key: `${index}:${bill?.showroom ?? ''}:${bill?.invno ?? ''}`,
            id: [
                `Bill ${isBlankValue(bill?.invno) ? 'number not recorded' : String(bill.invno).trim()}`,
                isBlankValue(bill?.showroom) ? '' : String(bill.showroom).trim(),
                billDay(bill?.date),
            ].filter(Boolean).join(' · '),
            detail: billReason(head, bill, format)
                + ` · ${mix.length ? mix.map(billClassLabel).join(' + ') : 'other items only'}`
                + ` → ${isBlankValue(bill?.paid_as) ? 'not reported' : billClassLabel(bill.paid_as)}`
                + `${rsos ? ` · ${payoutPartRs(bill.rate, 'rate not reported,')} split between ${rsos} RSOs` : ''}`,
            amount: payoutPartRs(bill?.amount),
        };
    });
    const counted = payoutFigure(head?.bills) ? Number(head.bills) : rows.length;
    const more = payoutFigure(head?.list_more) && Number(head.list_more) > 0 ? Number(head.list_more) : Math.max(0, counted - rows.length);
    return { rows, more };
};

/** Labels of the heads whose slab this payout picked by showroom share. */
export const payoutShareHeads = (rows, headDefs) => (headDefs || [])
    .filter((head) => (rows || []).some((row) => row?.heads?.[head.key]?.basis === 'showroom_share'))
    .map((head) => head.label);

/** The month's "Kitty on bill" head, from the first row that carries one
 *  (the engine puts it on every RSO row while the rule is on); else null. */
export const payoutBillRule = (rows) => (rows || []).find((row) => row?.heads?.kitty_bill)?.heads.kitty_bill ?? null;

/** Report-block notes for a payout that uses the October-2026 options: one
 *  sentence each on what the figure in that head's column is. Empty for a
 *  payout that uses neither, so an older month's file gains no line. */
export const payoutHeadNotes = (rows, headDefs) => {
    const notes = [];
    if (rows?.some((row) => row.heads?.kitty?.periods_pending)) {
        notes.push(['Kitty cycle sync pending', 'Totals include only synced Kitty cycles. See Kitty cycle status for each RSO.']);
    }
    const shareHeads = payoutShareHeads(rows, headDefs);
    if (shareHeads.length) {
        notes.push(['Showroom share', `${shareHeads.join(' and ')}: the slab is picked by showroom share `
            + '(the category\'s sale ÷ the total sale of the showroom the RSO sold in), and the slab % is paid on the RSO\'s own sale.']);
    }
    const bill = payoutBillRule(rows);
    if (bill) {
        /* Owner 9-Oct-2026: every RSO who sold on the bill gets an equal part
           of its amount; it is not credited to the one who sold the most.
           Owner 10-Oct-2026: the file says what the share is measured
           against, as the page does (billWords). Owner 10-Oct-2026, midday:
           and which method the month is on (billMethod); on the new method
           it names the report both amounts are read from. Owner 10-Oct-2026,
           afternoon: a month saved by upsell % is told in the owner's own
           formula, so whoever opens the file can work a bill out from the
           report's two columns. A method this page does not know is not
           described: nothing is claimed for it. */
        const method = billMethod(bill);
        notes.push(['Kitty on bill', method === 'upsell_pct'
            ? `A flat amount for each sale bill whose upsell, (invoice amount − SLS paid) ÷ invoice amount, is ${billUpsell(bill)} or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill.`
            : method === 'sls_upsell'
                ? `A flat amount for each sale bill whose invoice amount is ${billTimes(bill)} the SLS amount paid on it or more (Payment-Wise Collection), shared equally between the RSOs who sold on the bill.`
                : method === 'share'
                    ? 'A flat amount for each sale bill on which Kitty (SLS + Draw discount) is '
                        + `${payoutFigure(bill.min_share_pct) ? `${bill.min_share_pct}%` : 'the set share'} or more of ${billWords(bill).note}, shared equally between the RSOs who sold on the bill.`
                    : 'A flat amount for each qualifying sale bill (rule not reported).']);
    }
    return notes;
};

/** The notice above the RSO payout list for a month whose plan was never
 *  saved on Set RSO Incentive. Owner 9-Oct-2026: such a month is still worked
 *  out, on last month's plan or on the built-in template, and the engine
 *  says which (`plan_source`); the page must say so, and Finalize is refused
 *  until the plan is saved. null for a saved month, which carries no
 *  plan_source, and for any value this page does not know. */
export const payoutPlanNote = (planSource) => {
    const basis = planSource === 'last_month' ? 'last month\'s plan' : planSource === 'default' ? 'the built-in template' : null;
    return basis ? `This month's incentive plan is not saved yet. It is worked out on ${basis} until it is saved on Set RSO Incentive.` : null;
};

/** The words of a Super admin's "Undo finalize" on Incentive (₹). Owner
 *  16-Oct-2026: October's Showroom Manager payout was finalized by mistake,
 *  so it was no longer worked out live, and there was no way back. One class
 *  of one month at a time: the title names the class and the month, the
 *  message the snapshot that goes (how many people, its total, as the page
 *  shows them), that everyone sees the live figures until it is finalized
 *  again, and where the removed snapshot can still be read. Every
 *  incentive_config event of the month is listed on both Set RSO Incentive
 *  and Set Staff Incentive; the message names the one that edits this class.
 *  `format` prints the total (the page's whole rupees, "—" when unknown). */
export const payoutUndoFinalizeText = ({ classLabel, unit, monthLabel, count, total, isRso }, format) => {
    const people = `${count} ${unit}${count === 1 ? '' : 's'}`;
    return {
        title: `Undo finalize — ${classLabel} incentive, ${monthLabel}?`,
        message: `The saved ${classLabel} snapshot for ${monthLabel} (${people}, ${format(total)}) is removed. `
            + 'Everyone sees the live figures again until it is finalized again. '
            + `The removed snapshot stays in the Change history on ${isRso ? 'Set RSO Incentive' : 'Set Staff Incentive'}.`,
    };
};

/** The payout list's columns, one list for the CSV and the Excel's Payout
 *  sheet (owner 22-Oct-2026: "Download Excel" carries the CSV's sheet as it
 *  is, so the two files can never disagree on a cell). Each column is the
 *  toCsv column ({ key, label, text?, format }) plus `type`, the sheet's
 *  number format ('text' | 'money' | 'pct' | 'number'), which toCsv never
 *  reads. Emp code and showroom code are text columns, so a code such as
 *  0012 keeps its zeros in a spreadsheet. A head a person has no line for is
 *  ₹0, exactly as on screen; the scoring columns stay blank when that person
 *  was not scored. */
export const payoutReportColumns = ({ rows = [], headDefs = [] } = {}) => {
    const scoreParams = [];
    const seen = new Set();
    for (const row of rows) {
        for (const param of (row.scoring?.params || [])) {
            if (!seen.has(param.param_key)) { seen.add(param.param_key); scoreParams.push({ key: param.param_key, label: param.label }); }
        }
    }
    const hasScoring = scoreParams.length > 0;
    const rupees = (value) => {
        const number = Number(value);
        return value === null || value === undefined || value === '' || !Number.isFinite(number) ? '' : Math.round(number);
    };
    const pct = (value) => (value === null || value === undefined ? '' : value);
    const paramOf = (row, key) => (row.scoring?.params || []).find((param) => param.param_key === key);
    const columns = [
        { key: 'emp_code', label: 'Emp Code', text: true, type: 'text', format: (value) => value ?? '' },
        { key: 'name', label: 'Name', type: 'text', format: (value) => value ?? '' },
        { key: 'branch_code', label: 'Showroom', text: true, type: 'text', format: (value, row) => value || (payoutBranchId(row.branch_id) == null ? 'Unassigned' : '') },
        ...headDefs.map((head) => ({ key: `heads.${head.key}.total`, label: `${head.label} (₹)`, type: 'money',
            format: (value, row) => rupees(head.key === 'kitty' && (row?.heads?.kitty?.periods_pending || row?.heads?.kitty?.not_trading) ? value : value ?? 0) })),
    ];
    if (hasScoring) columns.push({ key: 'base_incentive', label: 'Base Incentive (₹)', type: 'money', format: (value, row) => rupees(value ?? row.total) });
    columns.push({ key: 'total', label: 'Incentive Total (₹)', type: 'money', format: rupees });
    if (hasScoring) {
        columns.push({ key: 'scoring.total_score_pct', label: 'Score %', type: 'pct', format: pct });
        columns.push({ key: 'scoring.payout_pct', label: 'Payout %', type: 'pct', format: pct });
        for (const param of scoreParams) {
            columns.push({ key: `score:${param.key}:score`, label: `${param.label} Score`, type: 'number', format: (_value, row) => paramOf(row, param.key)?.score ?? '' });
            columns.push({ key: `score:${param.key}:ach`, label: `${param.label} Ach %`, type: 'pct', format: (_value, row) => pct(paramOf(row, param.key)?.ach_pct) });
        }
    }
    if (rows.some((row) => row.heads?.kitty?.periods_pending || row.heads?.kitty?.not_trading)) {
        columns.push({ key: 'heads.kitty', label: 'Kitty cycle status', type: 'text',
            format: (kitty) => kitty?.not_trading ? 'Showroom not trading' : payoutKittyPendingNote(kitty) });
    }
    return { columns, hasScoring };
};

/** CSV for the payout list: the report block (month, class, view, as-of,
 *  coverage) and one row per person, in payoutReportColumns. */
export const payoutReportCsv = ({ rows = [], headDefs = [], meta = {} } = {}) => {
    const { columns, hasScoring } = payoutReportColumns({ rows, headDefs });
    return { csv: toReportCsv(meta, rows, columns), hasScoring };
};

/* ─── card presentation (Set Targets card redesign, 24-Sep-2026) ─────────
   The six Set Targets pages show one card per showroom / RSO / scheme / head.
   Everything below only READS the draft for display: the save contract above
   is unchanged. A figure that cannot be known is null — never 0 — and the
   page words it ("Target not set", "No data"). */

/** The same month one year earlier: 2026-09 → 2025-09. */
export const sameMonthLastYear = (month) => {
    const [year, number] = String(month).split('-').map(Number);
    return `${year - 1}-${String(number).padStart(2, '0')}`;
};

const finiteOrNull = (value) => (isBlankValue(value) || !Number.isFinite(Number(value)) ? null : Number(value));
/* Money computed on screen (salary × multiple, a sum of targets) to the paise,
   so floating-point noise never shows as a figure. */
const paise = (value) => (value == null ? null : Math.round(value * 100) / 100);

/** A saved number exactly as stored, for read mode: Indian grouping on the
 *  whole part, EVERY significant decimal kept and only trailing zeros
 *  trimmed — a rate of 0.0001 never reads as 0, 0.015 never as 0.01
 *  ("12.50000000" → "12.5", "140000000" → "14,00,00,000"). null when the
 *  value is blank or not a number. */
export const exactNumberText = (value) => {
    if (isBlankValue(value)) return null;
    let text = String(value).trim();
    const number = Number(text);
    if (!Number.isFinite(number)) return null;
    if (!/^[+-]?\d+(\.\d+)?$/.test(text)) text = number.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 });
    const negative = text.startsWith('-');
    const [rawWhole, rawFraction = ''] = text.replace(/^[+-]/, '').split('.');
    const whole = rawWhole.replace(/^0+(?=\d)/, '');
    const fraction = rawFraction.replace(/0+$/, '');
    const grouped = whole.length <= 3 ? whole : `${whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${whole.slice(-3)}`;
    const body = fraction ? `${grouped}.${fraction}` : grouped;
    return negative && number !== 0 ? `−${body}` : body;
};

/** Slab rows in the order the payout engine applies them: ascending by
 *  threshold (targets.service.js sorts every staff and RSO ladder this way
 *  and pays the highest threshold met), blank thresholds last. Each row keeps
 *  its entry `index`. Display only: the draft keeps the order it was typed. */
export const slabsByThreshold = (rows, key = 'threshold_pct') => (rows || [])
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
        const x = finiteOrNull(a.row?.[key]);
        const y = finiteOrNull(b.row?.[key]);
        if (x == null || y == null) return (x == null) - (y == null) || a.index - b.index;
        return x - y || a.index - b.index;
    });

/** Scoring payout tiers in the engine's order: ascending "up to %", the blank
 *  (∞, top band) last — the order targets.service.js reads them in. */
export const payoutTiersInOrder = (slabs) => slabsByThreshold(slabs, 'up_to_pct');

/* Owner decision (24-Sep-2026, "Sort slabs by threshold on save"): the save
   stores every ladder in threshold order (backend sortLadder), so the editor
   puts its draft in that order when Save is pressed. The review, the payload
   and a server error's row number then all name the rung the screen shows.
   Equal thresholds keep their entry order, as on the server. */

/** Every head's slab list in threshold order: { head: [slab, …] }. */
export const slabLaddersForSave = (slabs) => Object.fromEntries(Object.entries(slabs || {})
    .map(([head, rows]) => [head, slabsByThreshold(rows).map(({ row }) => row)]));

/** Scoring payout tiers in "up to %" order, the top band last. */
export const payoutTiersForSave = (slabs) => payoutTiersInOrder(slabs).map(({ row }) => row);

/** Whether a showroom traded in `month`, from its active_since (YYYY-MM-DD).
 *  Mirrors storeEligibleForMonth in backend targetDashboard.rules.js: it
 *  counts once it opened before the month ends. undefined → 'unknown' (the
 *  roster did not say), null → 'registered' (no opening date yet). */
export const tradingState = (activeSince, month) => {
    if (activeSince === undefined) return 'unknown';
    if (activeSince === null || activeSince === '') return 'registered';
    const [year, number] = String(month).split('-').map(Number);
    const nextMonth = number === 12 ? `${year + 1}-01-01` : `${year}-${String(number + 1).padStart(2, '0')}-01`;
    return String(activeSince).slice(0, 10) < nextMonth ? 'trading' : 'not_open';
};

/** Per-showroom actuals from a GET /targets/dashboard reply, keyed by branch
 *  id: { sale, diamond, antique, kitty, state, activeSince }. A head the
 *  dashboard did not observe stays null, never 0; `state` is the reply's own
 *  coverage_state. An unreadable reply gives an empty map. */
export const storeActualsFrom = (dashboard) => {
    const map = new Map();
    for (const store of Array.isArray(dashboard?.stores) ? dashboard.stores : []) {
        const id = Number(store?.branch_id);
        if (!Number.isFinite(id)) continue;
        const head = (slug) => finiteOrNull(store?.heads?.[slug]?.actual);
        map.set(id, {
            sale: head('sale'), diamond: head('diamond'), antique: head('antique'), kitty: head('kitty'),
            state: store.coverage_state || null,
            activeSince: store.active_since === undefined ? undefined : store.active_since,
        });
    }
    return map;
};

/** Per-RSO actuals from a GET /targets/dashboard reply, keyed by rso_key. The
 *  dashboard carries an actual only for a head that had a target that month,
 *  so any other head is null ("No data"), never 0. */
export const rsoActualsFrom = (dashboard) => {
    const map = new Map();
    for (const row of Array.isArray(dashboard?.rsos) ? dashboard.rsos : []) {
        if (!row?.rso_key) continue;
        map.set(row.rso_key, Object.fromEntries(['sale', 'diamond', 'antique', 'kitty', 'collection']
            .map((slug) => [slug, finiteOrNull(row.heads?.[slug]?.actual)])));
    }
    return map;
};

/** One showroom tier in ₹: an absolute tier is its value; a % of total sale
 *  tier is ROUND(sale target × % ÷ 100), the value the save stores as
 *  resolved_value. null when the tier is blank or the sale target is. */
export const storeTierRupees = (entry, tier) => {
    const param = finiteOrNull(tier?.param);
    if (param == null) return null;
    if (tier.method !== 'ratio_of_total_sale') return param;
    const sale = finiteOrNull(entry?.sale);
    return sale == null ? null : Math.round(sale * param / 100);
};

/** The headline ₹ of a showroom head: its first filled tier (the base tier,
 *  owner decision OQ-13), resolved as above. Sale is the sale target. */
export const storeHeadRupees = (entry, slug) => {
    if (slug === 'sale') return finiteOrNull(entry?.sale);
    const tier = (entry?.[slug] || []).find((item) => !isBlankValue(item?.param));
    return tier ? storeTierRupees(entry, tier) : null;
};

/** Summary strip totals over the listed showrooms: for sale and each head,
 *  { sum, count, of }. sum is the plain sum of the figures shown; it is null
 *  (not ₹0) when no showroom has a figure for that head. */
export const storeTotals = (branches, state) => {
    const list = branches || [];
    return Object.fromEntries(['sale', ...STORE_CAT_HEADS.map((head) => head.slug)].map((slug) => {
        const values = list.map((branch) => storeHeadRupees(state?.[branch.id], slug)).filter((value) => value != null);
        return [slug, { sum: values.length ? paise(values.reduce((total, value) => total + value, 0)) : null, count: values.length, of: list.length }];
    }));
};

/** True when this showroom's draft differs from the loaded copy. */
export const storeEntryChanged = (draft, baseline, id) =>
    storeFingerprint({ [id]: draft?.[id] || blankStoreBranch() }) !== storeFingerprint({ [id]: baseline?.[id] || blankStoreBranch() });

/** An RSO head target in ₹: salary × multiple for the × heads, the ₹ value
 *  for Collection. null when either part is blank. */
export const rsoHeadRupees = (row, slug) => {
    if (slug === 'collection') return finiteOrNull(row?.collection);
    const salary = finiteOrNull(row?.salary);
    const multiple = finiteOrNull(row?.[slug]);
    return salary == null || multiple == null ? null : paise(salary * multiple);
};

/** Summary strip totals over the RSO rows on screen: salary, each × head in
 *  ₹ and Collection, as { sum, count, of }; sum null when none is set. */
export const rsoTotals = (rows) => {
    const list = rows || [];
    const total = (read) => {
        const values = list.map(read).filter((value) => value != null);
        return { sum: values.length ? paise(values.reduce((sum, value) => sum + value, 0)) : null, count: values.length, of: list.length };
    };
    return {
        salary: total((row) => finiteOrNull(row?.salary)),
        ...Object.fromEntries(RSO_TARGET_HEADS.map((head) => [head.slug, total((row) => rsoHeadRupees(row, head.slug))])),
    };
};

/* ─── shared view pieces (no JSX: this module is also loaded by node --test) ── */

const h = React.createElement;

/** Layout-stable first-load skeleton; the same min-height as the error panel. */
export const TargetLoadingState = ({ label, rows = 6 }) => h('div', { className: 'tgx-state tgx-state--loading', role: 'status', 'aria-label': label },
    Array.from({ length: rows }, (_, index) => h('span', { key: index, className: 'tgx-skeleton-line' })));

/** Failed first load: never an empty or onboarding state. `children` is the retry button. */
export const TargetLoadFailure = ({ title, message, children }) => h('div', { className: 'tgx-state tgx-state--error', role: 'alert' },
    h('h2', null, title), h('p', null, message), children);

/** ConfirmDialog message (rendered inside its <p>) listing every value that will be saved as-is. */
export const reviewDialogMessage = (warnings) => h(React.Fragment, null,
    h('span', { className: 'tgx-review-intro' }, 'These values will be saved exactly as shown. Go back to change them, or save anyway.'),
    h('span', { className: 'tgx-review-list' }, warnings.map((warning, index) => h('span', { key: `${warning.id}-${index}`, className: 'tgx-review-item' }, warning.message))));

export const reviewDialogTitle = (warnings) => `Review ${warnings.length} value${warnings.length === 1 ? '' : 's'} before saving`;

/* ─── change reasons (W9-01) ─────────────────────────────────────────── */

/** The server's reason limit for target changes. Copy, unlock, both clears
 *  and hiding or restoring an RSO in the "no target set" alert (U165) need
 *  3-500 characters; a lock may carry one. */
export const TARGET_REASON_MAX = 500;

/** A server refusal of the typed reason (422 REASON_REQUIRED, REASON_TOO_LONG,
 *  REASON_INVALID) as the message for the reason field; '' for any other
 *  failure, which the page reports in its own alert. */
export const reasonRefusal = (error) => {
    const response = error?.response;
    if (response?.status !== 422 || !/^REASON_/.test(String(response?.data?.code || ''))) return '';
    const message = typeof response.data.message === 'string' ? response.data.message.trim() : '';
    return message || `Give a reason of 3 to ${TARGET_REASON_MAX} characters.`;
};

/** One reason dialog per page for the recorded month actions. open({ title,
 *  message, label, cancelLabel, tone, required, run }) shows it; run(reason)
 *  returns null when it did not start (another action is running), a
 *  refusal message to keep the dialog open with that message on the field,
 *  or anything else once it has finished. Spread `dialogProps` onto
 *  <ConfirmWithReasonDialog/> together with the page's busy flag. */
export const useReasonPrompt = () => {
    const [ask, setAsk] = React.useState(null);
    const open = (next) => setAsk({ required: true, error: '', ...next });
    const confirm = async (reason) => {
        const current = ask;
        if (!current) return;
        const outcome = await current.run(reason);
        if (outcome === null) return;
        if (typeof outcome === 'string' && outcome) setAsk({ ...current, error: outcome });
        else setAsk(null);
    };
    const optional = ask?.required === false;
    return {
        open,
        dialogProps: {
            open: Boolean(ask),
            title: ask?.title,
            message: ask?.message,
            confirmLabel: ask?.label,
            cancelLabel: ask?.cancelLabel || 'Cancel',
            tone: ask?.tone || 'primary',
            reasonRequired: !optional,
            reasonLabel: optional ? 'Reason (optional)' : 'Reason (required)',
            placeholder: 'Recorded with your name in the target change history.',
            maxLength: TARGET_REASON_MAX,
            error: ask?.error || undefined,
            onCancel: () => setAsk(null),
            onConfirm: confirm,
        },
    };
};

/* ─── leave guard ────────────────────────────────────────────────────── */

/** Shown when a link is held because unsaved changes are still being saved. */
export const LEAVE_WHILE_SAVING = 'Your changes are still saving, so this page stayed open. Open the link again once saving finishes.';

/* useLeaveGuard lives in web/src/hooks/useLeaveGuard.js; the target editors
   keep importing it from here. */
export { useLeaveGuard } from '../../hooks/useLeaveGuard.js';
