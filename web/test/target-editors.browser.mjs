/* W1-09 target editor fixture: draft retention, explicit error states and
   guarded actions on Set Showroom Targets, Set RSO Targets, Kitty Schemes,
   Set Staff Incentive, Set Scoring and the incentive payout page.

   Every /api call is intercepted with synthetic data; nothing reaches a real
   service. The write mocks enforce the save contract the W1-08 backend in
   this tree applies (backend/src/services/targets.service.js and
   kittyStorage.service.js), so a payload the real API refuses fails here too:
     • staff incentive / scoring: config must be an object carrying the
       staff_class it was loaded for (else 422 CONFIG_NOT_LOADED /
       STAFF_CLASS_MISMATCH) and every list the save replaces; a stale
       expected_version is 409 CONFIG_CHANGED with the latest config;
     • Kitty cut-offs: perScheme must be a list of { scheme_name,
       prematured_inst_no } plus expected_fingerprint (else 422
       CUTOFFS_NOT_LOADED); a stale fingerprint is 409 CUTOFFS_CHANGED;
     • a value that is not a number is a 400 naming the row (rows from 1);
     • copy, unlock and both clears need a reason of 3-500 characters (else
       422 REASON_REQUIRED); a lock reason is optional (W9-01).
     • a saved target the admin blanks (owner decision OQ-16, W10-04) is named
       in the review dialog as counting as ₹0: a showroom Sale target is left
       out of the showroom's rows, and an RSO head is sent as
       { head_slug, clear: true }, which the RSO mock applies as a delete.
   Card redesign (owner direction, 24-Sep-2026): one card per showroom, RSO,
   scheme and slab head. Read mode shows every value as text (Indian grouping,
   exact rates) with no input or checkbox; the inputs appear only after Edit,
   so saved values are checked on the card text. Set Scoring's Active switch
   and showroom chips are .ax-check boxes with unchanged accessible names,
   44px targets at 360, and both toggles still reach the save.
   Manual numbers (owner screenshot, 2-Oct-2026): on Set Scoring the two
   cards of "<class> · Manual numbers" take the full width, one under the
   other. GET /targets/score-overrides is answered with synthetic rows (long
   parameter names, a long note, no note, one RSO with a long name, a row
   nobody is recorded for), and at every width no cell's text reaches the
   next cell or leaves its own, and the date-time of "Set by" is one line.
   U225: every Month pick goes through helpers/targetMonthFilter.mjs (inline
   from 600px, the phone Filters sheet below). Section 8 checks all eight
   widths: no horizontal overflow, a 44px Filters button on phones, one card
   per row on a phone and two or three on a desktop, and a clean pick
   changing the month.
   Run from the repo root against a local Vite server:
     SUNAAR_QA_NODE_MODULES=<dir containing playwright> SUNAAR_QA_BASE=http://127.0.0.1:5208 \
     node web/test/target-editors.browser.mjs
   Evidence (JSON + screenshots) goes through helpers/evidenceDir.mjs:
   SUNAAR_QA_EVIDENCE_DIR (legacy SUNAAR_QA_EVIDENCE), else the canonical
   evidence folder. */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { LEAVE_WHILE_SAVING, fieldId } from '../src/pages/targets/targetEditorModel.js';
import { targetMonthFilter } from './helpers/targetMonthFilter.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
import { assertOneLineLabels } from './helpers/label-lines.mjs';

const require = createRequire(import.meta.url);
/* CLEANUP-R2-G6-FU7: the repo's standard resolution — SUNAAR_QA_NODE_MODULES
   when it is set, otherwise plain 'playwright' from the usual resolution paths.
   path.join(undefined, …) used to throw here before the first assertion ran. */
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'target-editors-failure.png');

const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const prior = (() => { const [y, m] = month.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; })();
const BRANCHES = [{ id: 1, code: 'QA1', name: 'Synthetic One' }, { id: 2, code: 'QA2', name: 'Synthetic Two' }];
const sessionUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] };

const fresh = () => ({
    locked: false,
    onLock: null,
    store: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: '100000.0000' },
        { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: '9.0000' },
    ],
    /* 55 RSOs: more than one fixed 50-row server page. */
    rso: Array.from({ length: 55 }, (_, index) => ({
        emp_code: `QA-${101 + index}`, rso_key: `E:QA-${101 + index}`, user_exists: true, rso_name: `Synthetic RSO ${index + 1}`,
        branch_code: 'QA1', salary: '20000.00', heads: { sale: { multiple: '10.0000' } },
    })),
    untargeted: [{ rso_key: 'E:QA-900', name: 'Synthetic Untargeted', branch_codes: ['QA1'], value: 5000, kitty: 0 }],
    kitty: { default: 6, perScheme: { BDN: 8 }, schemes: ['BDN', 'YGS'] },
    staff: { sale: [{ threshold_pct: '80.00000000', rate: '500.0000', rate_type: 'flat' }], diamond: [{ threshold_pct: 10, rate: 1, rate_type: 'pct' }], antique: [], kitty: [] },
    staffOther: {},
    staffGates: Object.fromEntries(['store_manager', 'floor_manager', 'other_staff'].map((staffClass) => [staffClass,
        ['diamond', 'antique'].map((head_slug) => ({ head_slug, gate_metric: 'store_total_sale', gate_category: null, threshold_pct: 80, slabs_down: 1, direction: 'down' })),
    ])),
    scoring: {
        params: [
            { param_key: 'sale_ach', label: 'Sale achievement', section: 1, measure: 'percent', source: 'auto', source_key: 'sale', target_value: '100.00000000', target_method: 'pct', weightage: '60.00000000', is_active: true },
            { param_key: 'mystery_audit', label: 'Mystery audit', section: 1, measure: 'percent', source: 'manual', source_key: null, target_value: 90, target_method: 'pct', weightage: 40, is_active: true },
        ],
        slabs: [{ up_to_pct: 90, payout_pct: 90 }, { up_to_pct: null, payout_pct: 120 }],
        showroom_off: [],
        manual: { mystery_audit: { 1: 85 } },
    },
    grandTotal: 12345,
});

let db = fresh();
const fail = new Set();
const holds = new Map();
const writes = [];
const report = { fixtureOnly: true, month, checks: [], pageErrors: [], nativeDialogs: [], blockedExternal: [], overflow: [], routeErrors: [] };
/* Write counts are per flow: each flow starts from fresh synthetic data and
   only sees the requests it caused (the full log is still reported). */
let flowStart = 0;
/* While a test deliberately leaves a page mid-request, a mock can no longer
   answer the abandoned request; that is expected, not a mock failure. */
let navigationWindow = false;
const beginFlow = () => { db = fresh(); fail.clear(); refuseReason.clear(); flowStart = writes.length; };
const flowWrites = (signature) => writes.slice(flowStart).filter((write) => write.signature === signature);
const count = (signature) => flowWrites(signature).length;
const lastBody = (signature) => flowWrites(signature).at(-1)?.body;
const lastStatus = (signature) => flowWrites(signature).at(-1)?.status;
const lastResponse = (signature) => flowWrites(signature).at(-1)?.response;
const holdOnce = (signature) => {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    holds.set(signature, promise);
    return () => release();
};

/* ─── W1-08 save contract (mirrors the backend validators) ─── */
const STAFF_SLAB_HEADS = ['sale', 'diamond', 'antique', 'kitty'];
const LOAD_CONFIG = 'Load the saved configuration before saving.';
const STALE_CONFIG = 'This configuration was changed after you loaded it. Reload to see the latest saved values, then save again.';
const NUMERIC_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** readConfigNumber: blank, a finite number or numeric text is accepted; anything else is a 400. */
const numericOrBlank = (value) => value === null || value === undefined
    || (typeof value === 'number' && Number.isFinite(value))
    || (typeof value === 'string' && (value.trim() === '' || NUMERIC_TEXT.test(value.trim())));
/** readCutoff (kittyStorage.service.js): numeric input keeps today's clamp — blank
 *  or 0 → 6, below 1 → 1, 7.5 → 7 — and is listed in `adjusted`; input that is
 *  not a number, or above the SMALLINT column, is a 400. */
const readCutoff = (raw) => {
    let n;
    if (raw === null || raw === undefined) n = null;
    else if (typeof raw === 'number') n = Number.isFinite(raw) ? raw : NaN;
    else if (typeof raw === 'string') {
        const text = raw.trim();
        n = text === '' ? null : NUMERIC_TEXT.test(text) ? Number(text) : NaN;
        if (n !== null && !Number.isFinite(n)) n = NaN;
    } else n = NaN;
    if (Number.isNaN(n)) return { problem: 'must be a number' };
    const value = Math.max(1, Math.trunc(n || 6));
    if (value > 32767) return { problem: 'is too large' };
    return { value, adjusted: value !== n };
};
const schemeOf = () => ({ status: db.locked ? 'locked' : 'draft' });
const staffSlabs = (staffClass) => {
    if (staffClass === 'store_manager') return db.staff;
    return db.staffOther[staffClass] ||= structuredClone(fresh().staff);
};
const staffVersion = (staffClass) => digest('staff', staffClass, staffSlabs(staffClass), db.staffGates[staffClass]);
const scoringVersion = (staffClass) => digest('scoring', staffClass, db.scoring);
const kittyPrint = () => digest('kitty', db.kitty.default, db.kitty.perScheme);
const staffShape = (staffClass) => ({ scheme: schemeOf(), locked: db.locked, source: 'saved', staff_class: staffClass, slabs: staffSlabs(staffClass), gates: db.staffGates[staffClass], config_version: staffVersion(staffClass) });
const scoringShape = (staffClass) => ({
    scheme: schemeOf(), locked: db.locked, source: 'saved', staff_class: staffClass,
    params: db.scoring.params, slabs: db.scoring.slabs, showroom_off: db.scoring.showroom_off, manual: db.scoring.manual,
    config_version: scoringVersion(staffClass), branches: BRANCHES,
});
/* Manual numbers (Set Scoring, admins only). Fixed synthetic rows, shaped as
   getScoreOverrides (targets.service.js) answers: the active parameters, who
   a number can be set for, and the numbers set. 07:41Z is 13:11 IST. */
const MANUAL_LONG_PARAM = 'Mystery audit and grooming standards of the whole showroom floor team';
const MANUAL_LONG_RSO = 'Synthetic Raghuvendra Pratap Singh Chauhan · QA-101 · QA1';
const scoreOverridesShape = (staffClass) => {
    const all = staffClass === 'rso' ? 'Everyone (all RSOs)' : 'Every showroom';
    const one = staffClass === 'rso' ? { subject: 'E:QA-101', label: MANUAL_LONG_RSO } : { subject: 'B:1', label: 'QA1 · Synthetic One' };
    return {
        scheme: schemeOf(), locked: db.locked, staff_class: staffClass,
        params: [
            { param_key: 'google_review_value', label: 'Google Review In Value', section: 1, weightage: '15.00000000' },
            { param_key: 'mystery_grooming', label: MANUAL_LONG_PARAM, section: 2, weightage: '12.50000000' },
            { param_key: 'sale_ach', label: 'Sale achievement', section: 1, weightage: 60 },
        ],
        subjects: [{ subject: '*', label: all }, one],
        overrides: [
            { param_key: 'google_review_value', param_label: 'Google Review In Value', param_active: true, subject: '*', subject_label: all,
                score: 12.5, note: 'Stopped from 15 Sep', updated_by: 'Synthetic Administrator', updated_at: '2026-10-01T07:41:00.000Z' },
            { param_key: 'mystery_grooming', param_label: MANUAL_LONG_PARAM, param_active: true, subject: one.subject, subject_label: one.label,
                score: 7.25, note: 'The audit agency did not visit this showroom in the second half of the month, so the first-half number is carried for the whole month.',
                updated_by: 'Synthetic Administrator With A Long Name', updated_at: '2026-10-02T04:05:00.000Z' },
            { param_key: 'sale_ach', param_label: 'Sale achievement', param_active: true, subject: one.subject, subject_label: one.label,
                score: 60, note: null, updated_by: 'synthetic.administrator@example.test', updated_at: '2026-09-30T18:29:00.000Z' },
            { param_key: 'old_param', param_label: 'Walk-in conversion', param_active: false, subject: '*', subject_label: all,
                score: 3, note: null, updated_by: null, updated_at: null },
        ],
    };
};
const kittyShape = (forMonth) => ({ month: forMonth, default: db.kitty.default, perScheme: db.kitty.perScheme, fingerprint: kittyPrint() });

const refuse = (status, code, message, details = {}) => ({ status, body: { ...details, message, code } });
/* W9-01 change history: copy, unlock and both clears need a reason of 3-500
   characters (422 REASON_REQUIRED / REASON_TOO_LONG, as requireChangeReason
   in targets.service.js answers); a lock reason is optional. refuseReason
   makes the next call to a signature answer one synthetic refusal, so the
   page can show it on the reason field. */
const refuseReason = new Set();
const checkReason = (signature, body, action, { required = true } = {}) => {
    if (refuseReason.delete(signature)) return refuse(422, 'REASON_REQUIRED', 'Synthetic reason refusal.');
    const value = body?.reason;
    if (!required && (value === undefined || value === null)) return null;
    if (typeof value !== 'string') {
        return required ? refuse(422, 'REASON_REQUIRED', `Give a reason to ${action} (at least 3 characters).`) : refuse(422, 'REASON_INVALID', 'The reason must be text.');
    }
    const text = value.trim();
    if (required && text.length < 3) return refuse(422, 'REASON_REQUIRED', `Give a reason to ${action} (at least 3 characters).`);
    if (text.length > 500) return refuse(422, 'REASON_TOO_LONG', 'Keep the reason within 500 characters.');
    return null;
};
const checkStoreSave = (body) => {
    if (!Array.isArray(body?.rows)) return refuse(400, 'INVALID_TARGET_INPUT', 'rows[] required.');
    for (const [index, row] of body.rows.entries()) {
        if (!isPlain(row)) return refuse(400, 'INVALID_TARGET_INPUT', `Row ${index + 1} is not a showroom target row.`, { row: index + 1 });
        if (!numericOrBlank(row.param)) {
            return refuse(400, 'INVALID_TARGET_INPUT', `Row ${index + 1} (showroom ${row.branch_id} · ${row.head_slug}): target value must be a number.`,
                { row: index + 1, branch_id: row.branch_id, head_slug: row.head_slug, field: 'param' });
        }
    }
    return null;
};
const checkRsoSave = (body) => {
    if (!Array.isArray(body?.rows)) return refuse(400, 'INVALID_TARGET_INPUT', 'rows[] required.');
    for (const [index, row] of body.rows.entries()) {
        if (!isPlain(row)) return refuse(400, 'INVALID_TARGET_INPUT', `Row ${index + 1} is not an RSO target row.`, { row: index + 1 });
        const where = { row: index + 1, emp_code: row.emp_code };
        if (!numericOrBlank(row.salary)) return refuse(400, 'INVALID_TARGET_INPUT', `Row ${index + 1}: salary must be a number.`, { ...where, field: 'salary' });
        if (row.heads != null && !Array.isArray(row.heads)) return refuse(400, 'INVALID_TARGET_INPUT', `Row ${index + 1}: heads must be a list.`, { ...where, field: 'heads' });
        for (const head of row.heads || []) {
            if (!numericOrBlank(head?.multiple) || !numericOrBlank(head?.param)) {
                return refuse(400, 'INVALID_TARGET_INPUT', `Row ${index + 1}: target must be a number.`,
                    { ...where, head_slug: head?.head_slug, field: head?.method === 'absolute' ? 'param' : 'multiple' });
            }
        }
    }
    return null;
};
const checkLoadedClass = (body) => {
    const config = body?.config;
    if (!isPlain(config)) return refuse(422, 'CONFIG_NOT_LOADED', LOAD_CONFIG);
    const expected = body.expected_version ?? config.expected_version;
    if (expected != null && typeof expected !== 'string') {
        return refuse(400, 'INVALID_CONFIG_VERSION', 'expected_version must be the config_version returned when the configuration was loaded.');
    }
    if (config.staff_class === undefined || config.staff_class === null || config.staff_class === '') return refuse(422, 'CONFIG_NOT_LOADED', LOAD_CONFIG);
    if (config.staff_class !== body.staff_class) return refuse(422, 'STAFF_CLASS_MISMATCH', 'This configuration was loaded for a different staff class. Reload it before saving.');
    return null;
};
const checkStaffSave = (body) => {
    const refused = checkLoadedClass(body);
    if (refused) return refused;
    const { config } = body;
    if (!isPlain(config.slabs) || !STAFF_SLAB_HEADS.every((head) => Array.isArray(config.slabs[head]))) return refuse(422, 'CONFIG_NOT_LOADED', LOAD_CONFIG);
    if (!Array.isArray(config.gates)) return refuse(422, 'CONFIG_NOT_LOADED', LOAD_CONFIG);
    for (const head of STAFF_SLAB_HEADS) {
        for (const [index, slab] of config.slabs[head].entries()) {
            for (const field of ['threshold_pct', 'rate']) {
                if (!numericOrBlank(slab?.[field])) {
                    return refuse(400, 'INVALID_TARGET_INPUT', `${head} slab ${index + 1}: ${field} must be a number.`, { list: 'slabs', head_slug: head, row: index + 1, field });
                }
            }
        }
    }
    const expected = body.expected_version ?? config.expected_version;
    if (expected != null && expected !== staffVersion(body.staff_class)) return refuse(409, 'CONFIG_CHANGED', STALE_CONFIG, { latest: staffShape(body.staff_class) });
    return null;
};
const checkScoringSave = (body) => {
    const refused = checkLoadedClass(body);
    if (refused) return refused;
    const { config } = body;
    if (!Array.isArray(config.params) || !Array.isArray(config.slabs) || !Array.isArray(config.showroom_off) || !isPlain(config.manual)) {
        return refuse(422, 'CONFIG_NOT_LOADED', LOAD_CONFIG);
    }
    for (const [index, param] of config.params.entries()) {
        for (const field of ['target_value', 'weightage']) {
            if (!numericOrBlank(param?.[field])) return refuse(400, 'INVALID_TARGET_INPUT', `Parameter ${index + 1}: ${field} must be a number.`, { list: 'params', row: index + 1, param_key: param?.param_key, field });
        }
    }
    for (const [index, slab] of config.slabs.entries()) {
        for (const field of ['up_to_pct', 'payout_pct']) {
            if (!numericOrBlank(slab?.[field])) return refuse(400, 'INVALID_TARGET_INPUT', `Payout slab ${index + 1}: ${field} must be a number.`, { list: 'slabs', row: index + 1, field });
        }
    }
    for (const [paramKey, byBranch] of Object.entries(config.manual)) {
        for (const [branchId, value] of Object.entries(byBranch || {})) {
            if (!numericOrBlank(value)) return refuse(400, 'INVALID_TARGET_INPUT', `Manual ${paramKey} value for showroom ${branchId}: value must be a number.`, { list: 'manual', param_key: paramKey, branch_id: Number(branchId), field: 'value' });
        }
    }
    const expected = body.expected_version ?? config.expected_version;
    if (expected != null && expected !== scoringVersion(body.staff_class)) return refuse(409, 'CONFIG_CHANGED', STALE_CONFIG, { latest: scoringShape(body.staff_class) });
    return null;
};
/** → { refusal } or the normalised { same, overrides, adjusted } the API would store. */
const checkKittySave = (body) => {
    if (!Array.isArray(body?.perScheme) || typeof body.expected_fingerprint !== 'string' || !body.expected_fingerprint.trim()) {
        return { refusal: refuse(422, 'CUTOFFS_NOT_LOADED', 'Load the saved cut-offs before saving.') };
    }
    const adjusted = [];
    const same = readCutoff(body.same);
    if (same.problem) return { refusal: refuse(400, 'INVALID_CUTOFF', `"Same for all" ${same.problem}.`, { field: 'same' }) };
    if (same.adjusted) adjusted.push({ field: 'same', sent: body.same ?? null, saved: same.value });
    const seen = new Set();
    const overrides = [];
    for (const [index, entry] of body.perScheme.entries()) {
        const row = index + 1;
        const name = isPlain(entry) && typeof entry.scheme_name === 'string' ? entry.scheme_name.trim() : '';
        if (!name || name === '*') return { refusal: refuse(400, 'INVALID_CUTOFF', `Cut-off row ${row} needs a scheme name.`, { row, field: 'scheme_name' }) };
        if (seen.has(name)) return { refusal: refuse(400, 'INVALID_CUTOFF', `${name} is listed more than once.`, { row, scheme_name: name, field: 'scheme_name' }) };
        seen.add(name);
        const no = readCutoff(entry.prematured_inst_no);
        if (no.problem) return { refusal: refuse(400, 'INVALID_CUTOFF', `${name}: pre-matured instalment no. ${no.problem}.`, { row, scheme_name: name, field: 'prematured_inst_no' }) };
        if (no.adjusted) adjusted.push({ row, scheme_name: name, field: 'prematured_inst_no', sent: entry.prematured_inst_no ?? null, saved: no.value });
        overrides.push([name, no.value]);
    }
    if (body.expected_fingerprint !== kittyPrint()) {
        return { refusal: refuse(409, 'CUTOFFS_CHANGED', 'The cut-offs were changed after you loaded them. Reload to see the latest values, then save again.', { latest: kittyShape(body.month) }) };
    }
    return { same: same.value, overrides, adjusted };
};

const handleRoute = async (route) => {
    const request = route.request();
    const address = new URL(request.url());
    if (!address.pathname.startsWith('/api/')) {
        if (address.origin === new URL(base).origin) return route.continue();
        report.blockedExternal.push(address.origin);
        return route.abort();
    }
    /* The shell's stream-ticket POST (and its stream) is not a page write;
       every other non-GET call is still recorded in `writes` below. */
    const live = answerLiveEvents(route);
    if (live) return live;
    const endpoint = address.pathname.slice(4);
    const method = request.method();
    const signature = `${method} ${endpoint}`;
    const fulfill = (payload, status) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(payload) });
    if (endpoint === '/auth/me') return fulfill({ user: sessionUser }, 200);
    const held = holds.get(signature);
    if (held) { holds.delete(signature); await held; }
    if (fail.has(signature)) return fulfill({ message: `Synthetic ${endpoint} is unavailable.` }, 503);
    let body = null;
    let write = null;
    if (method !== 'GET') {
        try { body = request.postDataJSON(); } catch { body = null; }
        write = { signature, body, status: null };
        writes.push(write);
    }
    const json = (payload, status = 200) => { if (write) { write.status = status; write.response = payload; } return fulfill(payload, status); };
    const send = (refusal) => json(refusal.body, refusal.status);
    const scheme = schemeOf();
    const params = address.searchParams;
    switch (signature) {
        case 'GET /targets/branches': return json(BRANCHES);
        case 'GET /targets/store': return json({ scheme, rows: db.store });
        case 'PUT /targets/store': {
            const refused = checkStoreSave(body);
            if (refused) return send(refused);
            db.store = body.rows.map((row) => ({ ...row, param: String(row.param) }));
            return json({ ok: true, saved: body.rows.length, skipped: [] });
        }
        case 'POST /targets/lock': {
            const refused = checkReason(signature, body, 'lock this month', { required: false });
            if (refused) return send(refused);
            db.locked = true; db.onLock?.(); db.onLock = null; return json({ ok: true });
        }
        case 'POST /targets/unlock': {
            const refused = checkReason(signature, body, 'unlock this month');
            if (refused) return send(refused);
            db.locked = false; return json({ ok: true });
        }
        case 'POST /targets/copy': {
            const refused = checkReason(signature, body, 'copy targets into another month');
            return refused ? send(refused) : json({ ok: true });
        }
        case 'POST /targets/store/clear': {
            const refused = checkReason(signature, body, "clear this month's showroom targets");
            if (refused) return send(refused);
            const cleared = db.store.length; db.store = [];
            return json({ ok: true, cleared });
        }
        case 'POST /targets/rso/clear': {
            const refused = checkReason(signature, body, "clear this month's RSO targets");
            if (refused) return send(refused);
            const cleared = db.rso.length; db.rso = [];
            return json({ ok: true, cleared });
        }
        case 'GET /targets/rso': {
            const q = (params.get('q') || '').toLowerCase();
            const current = Number(params.get('page') || 1);
            const perPage = Number(params.get('perPage') || 50);
            const all = db.rso.filter((row) => !q || `${row.emp_code} ${row.rso_name}`.toLowerCase().includes(q));
            return json({ scheme, total: all.length, page: current, perPage, pages: Math.max(1, Math.ceil(all.length / perPage)), rows: all.slice((current - 1) * perPage, current * perPage) });
        }
        case 'PUT /targets/rso': {
            const refused = checkRsoSave(body);
            if (refused) return send(refused);
            for (const row of body.rows) {
                const target = db.rso.find((item) => item.emp_code === row.emp_code);
                if (!target) continue;
                target.salary = String(row.salary);
                /* A head the save does not name stays as saved; { clear: true } deletes it (OQ-16). */
                const heads = { ...(target.heads || {}) };
                for (const head of row.heads || []) {
                    if (head.clear === true) delete heads[head.head_slug];
                    else if (head.method === 'absolute') heads[head.head_slug] = { param: String(head.param) };
                    else heads[head.head_slug] = { multiple: String(head.multiple) };
                }
                target.heads = heads;
            }
            return json({ ok: true, saved: body.rows.length, skipped: [] });
        }
        case 'GET /targets/rso-missing': return json({ rows: [], total: 0, page: 1, perPage: 50, pages: 1 });
        case 'GET /targets/rso-untargeted': {
            const rows = params.get('status') === 'active' ? db.untargeted : [];
            return json({ rows, total: rows.length, page: 1, perPage: 50, pages: 1 });
        }
        case 'POST /targets/rso-status': return json({ ok: true });
        case 'GET /targets/incentive': return json({ source: 'saved', scheme, settings: { kitty_periods_count: 2 }, slabs: {}, tagBonuses: [], gates: [], specialTags: [] });
        case 'GET /kitty/config': return json({ ...kittyShape(params.get('month')), schemes: db.kitty.schemes, registry: [] });
        case 'PUT /kitty/config': {
            const checked = checkKittySave(body);
            if (checked.refusal) return send(checked.refusal);
            db.kitty = { ...db.kitty, default: checked.same, perScheme: Object.fromEntries(checked.overrides) };
            return json({ ...kittyShape(body.month), adjusted: checked.adjusted });
        }
        case 'GET /kitty/status': return json({ syncLog: [{ id: 1, month_key: month, started_at: `${month}-01T04:30:00Z`, source: 'cron', sp_calls: 2, inserted: 40, status: 'success' }], healQueue: [] });
        case 'POST /kitty/sync-month':
        case 'POST /kitty/sync-current': return json({ inserted: 40 });
        case 'POST /kitty/backfill': return json({ message: `Kitty backfill started for ${body.fromMonth} → ${body.toMonth}.` });
        case 'GET /targets/staff-incentive': return json(staffShape(params.get('staff_class')));
        case 'PUT /targets/staff-incentive': {
            const refused = checkStaffSave(body);
            if (refused) return send(refused);
            const slabs = Object.fromEntries(STAFF_SLAB_HEADS.map((head) => [head, body.config.slabs[head]
                .filter((slab) => String(slab.threshold_pct ?? '').trim() !== '' && String(slab.rate ?? '').trim() !== '')
                .map((slab) => ({ threshold_pct: String(slab.threshold_pct), rate: String(slab.rate), rate_type: slab.rate_type === 'flat' ? 'flat' : 'pct' }))]));
            if (body.staff_class === 'store_manager') db.staff = slabs;
            else db.staffOther[body.staff_class] = slabs;
            db.staffGates[body.staff_class] = structuredClone(body.config.gates);
            return json({ ...staffShape(body.staff_class), skipped: [] });
        }
        case 'GET /targets/scoring': return json(scoringShape(params.get('staff_class')));
        case 'PUT /targets/scoring': {
            const refused = checkScoringSave(body);
            if (refused) return send(refused);
            const { params: cards, slabs, showroom_off: off, manual } = body.config;
            db.scoring = {
                params: cards.filter((card) => String(card.label ?? '').trim()),
                slabs: slabs.filter((slab) => String(slab.payout_pct ?? '').trim() !== ''),
                showroom_off: off.map(Number),
                manual,
            };
            return json({ ...scoringShape(body.staff_class), skipped: [] });
        }
        case 'GET /targets/score-overrides': return json(scoreOverridesShape(params.get('staff_class')));
        case 'GET /targets/incentive-payout': return json({
            scheme: { status: 'locked' }, locked: true, finalized: false, grandTotal: db.grandTotal,
            rows: [{ rso_key: 'E:QA-101', emp_code: 'QA-101', name: 'Synthetic RSO 1', branch_id: 1, branch_code: 'QA1', total: db.grandTotal, heads: { diamond: { total: db.grandTotal } } }],
        });
        case 'POST /targets/incentive-finalize':
            await new Promise((resolve) => setTimeout(resolve, 600));
            return json({ count: 1, grandTotal: 13000, previousGrandTotal: 12345, grandTotalChanged: true });
        default: return json({ message: 'Synthetic unrelated data unavailable' }, 503);
    }
};

await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    const context = await browser.newContext();
    const seedSession = (user) => {
        localStorage.setItem('sunaar.token', 'synthetic-target-editor-token');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    };
    const answer = async (route) => {
        try { await handleRoute(route); } catch (error) {
            if (!navigationWindow) report.routeErrors.push(`${route.request().method()} ${route.request().url()}: ${error.message}`);
        }
    };
    await context.addInitScript(seedSession, sessionUser);
    await context.route('**/*', answer);

    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    page.on('dialog', (dialog) => { report.nativeDialogs.push(dialog.type()); dialog.dismiss().catch(() => {}); });

    const goto = (pathname) => page.goto(`${base}${pathname}`);
    /* Phones repeat a page's main action (Edit, Finalize & Save) in the
       anvatrix action bar; both copies are the same control state. */
    const button = (name) => page.getByRole('button', { name, exact: true }).filter({ visible: true }).first();
    const dialog = () => page.getByRole('alertdialog');
    const monthFilter = targetMonthFilter(page);
    const byId = (id) => page.locator(`[id="${id}"]`);
    const waitEnabled = async (locator) => {
        await locator.waitFor();
        await page.waitForFunction((element) => element && !element.disabled, await locator.elementHandle());
    };
    const waitFocus = (id) => page.waitForFunction((expected) => document.activeElement?.id === expected, id);
    const waitValue = (id, value) => page.waitForFunction(([target, expected]) => document.getElementById(target)?.value === expected, [id, value]);
    const openDialog = async (pattern) => {
        await dialog().waitFor();
        assert.match(await dialog().innerText(), pattern);
    };
    const closeDialog = async (label) => {
        await dialog().getByRole('button', { name: label, exact: true }).click();
        await dialog().waitFor({ state: 'detached' });
    };
    /* A Month change while dirty meets the unsaved-changes guard. On a phone
       the anvatrix Filters sheet applies the month as it changes, so the guard
       opens over the sheet; the sheet is closed after the guard answers. */
    const pickWhileDirty = async (value) => {
        if (!monthFilter.phone()) return monthFilter.pick(value);
        await monthFilter.openDrawer();
        await monthFilter.drawerField().fill(value);
    };
    const closeMonthSheet = async () => { if (monthFilter.phone() && await monthFilter.drawer().count()) await monthFilter.closeDrawer('Done'); };
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    const recordOverflow = async (label) => { if (!(await noOverflow())) report.overflow.push(label); };
    const beforeUnloadBlocked = () => page.evaluate(() => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
    });
    /* A plain same-origin anchor above the app shell, standing in for a sidebar link. */
    const addSyntheticLink = (href) => page.evaluate((target) => {
        document.getElementById('qa-synthetic-link')?.remove();
        const link = document.createElement('a');
        link.href = target; link.textContent = 'Synthetic in-app link'; link.id = 'qa-synthetic-link';
        link.style.cssText = 'position:fixed;top:0;left:0;z-index:2147483647;padding:12px;background:#fff';
        document.body.appendChild(link);
    }, href);
    const removeSyntheticLink = () => page.evaluate(() => document.getElementById('qa-synthetic-link')?.remove());
    /* Make every cached query stale, then signal a reconnect: TanStack refetches
       stale queries on "online", like a real network blip after a minute. */
    const forceRefetch = () => page.evaluate(() => {
        window.__qaShift = (window.__qaShift || 0) + 10 * 60 * 1000;
        if (!window.__qaNow) { window.__qaNow = Date.now.bind(Date); Date.now = () => window.__qaNow() + window.__qaShift; }
        window.dispatchEvent(new Event('offline'));
        window.dispatchEvent(new Event('online'));
    });
    /* Read mode shows values as text (owner direction, 24-Sep-2026): inputs
       exist only after Edit, so a saved value is read from its card. */
    const cardText = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ');
    const waitCardText = async (locator, pattern) => {
        await locator.waitFor();
        for (let attempt = 0; attempt < 50; attempt += 1) {
            if (pattern.test(await cardText(locator))) return;
            await page.waitForTimeout(100);
        }
        assert.match(await cardText(locator), pattern);
    };
    const rowOf = (scope, name) => scope.locator('tr').filter({ has: page.locator('th').filter({ hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
    const savedOk = (signature, label) => assert.equal(lastStatus(signature), 200, `${label}: ${signature} was refused by the API contract: ${JSON.stringify(lastBody(signature))}`);
    /* W9-01: the reason dialog for unlock / copy / clear. Confirm stays disabled
       until the reason has 3 characters, the field is capped at the server's
       500, and the reason reaches the request body. */
    const reasonField = (label = /^Reason \(required\)/) => dialog().getByLabel(label);
    const dialogButton = (label) => dialog().getByRole('button', { name: label, exact: true });
    /* Narrow screens fold Import / Clear behind a More actions toggle; wide screens show them inline. */
    const openMoreActions = async () => {
        const toggle = page.getByRole('button', { name: 'More actions', exact: true });
        if (await toggle.isVisible()) await toggle.click();
    };
    const confirmWithReason = async ({ pattern, confirm, reason, signature, label }) => {
        await openDialog(pattern);
        assert.equal(await dialogButton(confirm).isDisabled(), true, `${label}: confirm usable without a reason`);
        await reasonField().fill('no');
        assert.equal(await dialogButton(confirm).isDisabled(), true, `${label}: confirm usable with a 2-character reason`);
        assert.equal(await reasonField().getAttribute('maxlength'), '500', `${label}: reason not capped at the server's 500 characters`);
        await reasonField().fill(reason);
        const before = count(signature);
        await dialogButton(confirm).click();
        await dialog().waitFor({ state: 'detached' });
        assert.equal(count(signature) - before, 1, `${label}: expected one ${signature}`);
        savedOk(signature, label);
    };

    /* Manual numbers on Set Scoring (owner screenshot, 2-Oct-2026: a long
       parameter name ran over the next column, the "Set by" date broke in
       two, six columns sat in a half-width card). Measured on the page as it
       is: every text box of a cell (and its Remove button) stays inside the
       cell and clear of the next cell on the same line, the date-time is one
       line, and both cards take the full width, one under the other. */
    const measureManualNumbers = () => page.evaluate(() => {
        const px = (value) => Math.round(value * 10) / 10;
        const box = (r) => ({ left: px(r.left), right: px(r.right), top: px(r.top), bottom: px(r.bottom), width: px(r.right - r.left), height: px(r.bottom - r.top) });
        /* The boxes of what a cell shows: each line of its text, and its button. */
        const shownRects = (el) => {
            const rects = [];
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                if (!node.nodeValue.trim()) continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                rects.push(...[...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0));
            }
            for (const control of el.querySelectorAll('button')) rects.push(control.getBoundingClientRect());
            return rects;
        };
        const union = (rects) => (rects.length ? box({
            left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)),
            top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)),
        }) : null);
        const lines = (el) => new Set(shownRects(el).map((r) => Math.round(r.top))).size;
        const lineHeight = (el) => {
            const cs = getComputedStyle(el);
            return Number.parseFloat(cs.lineHeight) || Number.parseFloat(cs.fontSize) * 1.5;
        };
        const form = document.getElementById('tgs-score-override-new');
        const list = document.getElementById('tgs-score-override-list');
        const table = list.querySelector('table');
        const rows = [...table.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((cell) => {
            const before = getComputedStyle(cell, '::before').content;
            const button = cell.querySelector('button');
            return {
                name: cell.matches('th') ? 'Parameter' : (cell.dataset.label || 'Remove'),
                text: (cell.innerText || '').trim().replace(/\s+/g, ' '),
                cell: box(cell.getBoundingClientRect()),
                shown: union(shownRects(cell)),
                scrollWidth: cell.scrollWidth, clientWidth: cell.clientWidth,
                label: before && before !== 'none' && before !== 'normal' ? before.replace(/^"|"$/g, '') : null,
                button: button ? box(button.getBoundingClientRect()) : null,
            };
        }));
        const whens = [...table.querySelectorAll('.tgs-tiers__when')].map((el) => ({
            text: el.textContent, lines: lines(el), height: px(el.getBoundingClientRect().height), lineHeight: px(lineHeight(el)),
            color: getComputedStyle(el).color, cellColor: getComputedStyle(el.closest('td')).color,
        }));
        const figures = [...table.querySelectorAll('.tgs-tiers__fig')].map((el) => ({ text: el.textContent, lines: lines(el) }));
        const whos = [...table.querySelectorAll('.tgs-tiers__who')].map((el) => ({ text: el.textContent, lines: lines(el) }));
        const controls = [...form.querySelectorAll('.tgs-fields .ax-field-input')].map((el) => ({
            name: el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.id, ...box(el.getBoundingClientRect()),
        }));
        const save = [...form.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Save number');
        const head = table.querySelector('thead');
        return {
            stacked: getComputedStyle(table).display !== 'table',
            headShown: Boolean(head) && getComputedStyle(head).display !== 'none',
            grid: box(form.parentElement.getBoundingClientRect()),
            formCard: box(form.getBoundingClientRect()), listCard: box(list.getBoundingClientRect()),
            formBody: box(form.querySelector('.tgs-card__body').getBoundingClientRect()),
            rows, whens, whos, figures, controls, save: save ? box(save.getBoundingClientRect()) : null,
            pageFits: document.documentElement.scrollWidth <= window.innerWidth + 1,
        };
    });
    const assertManualNumbers = async (width, where) => {
        const at = `manual numbers at ${width} (${where})`;
        await page.locator('#tgs-score-override-list tbody tr').first().waitFor();
        await page.evaluate(async () => { await document.fonts?.ready; });
        const m = await measureManualNumbers();
        assert.equal(m.rows.length, 4, `${at}: ${m.rows.length} rows`);
        assert.equal(m.pageFits, true, `${at}: the page scrolls sideways`);
        /* Both cards: the whole width of the section, one under the other. */
        for (const [name, card] of [['Set a number', m.formCard], ['Numbers set this month', m.listCard]]) {
            assert.ok(Math.abs(card.left - m.grid.left) <= 1 && Math.abs(card.right - m.grid.right) <= 1,
                `${at}: "${name}" is not the full width of the section: ${JSON.stringify(card)} in ${JSON.stringify(m.grid)}`);
        }
        assert.ok(m.listCard.top >= m.formCard.bottom, `${at}: the list is not under the form`);
        for (const [index, cells] of m.rows.entries()) {
            const row = `${at}, row ${index + 1}`;
            assert.deepEqual(cells.map((cell) => cell.name), ['Parameter', 'For', 'Number', 'Note', 'Set by', 'Remove'], `${row}: cells`);
            for (const cell of cells) {
                assert.ok(cell.shown, `${row}: "${cell.name}" shows nothing`);
                assert.ok(cell.shown.left >= cell.cell.left - 1 && cell.shown.right <= cell.cell.right + 1,
                    `${row}: "${cell.name}" (${cell.text}) is wider than its cell: shown ${cell.shown.left}..${cell.shown.right}, cell ${cell.cell.left}..${cell.cell.right}`);
                assert.ok(cell.scrollWidth <= cell.clientWidth + 1, `${row}: "${cell.name}" overflows its cell (${cell.scrollWidth} > ${cell.clientWidth})`);
            }
            /* Cells on one line, left to right: neither the cells nor what they show overlap. */
            const byLeft = [...cells].sort((a, b) => a.cell.left - b.cell.left);
            for (let i = 0; i < byLeft.length; i += 1) {
                for (let j = i + 1; j < byLeft.length; j += 1) {
                    const prev = byLeft[i];
                    const next = byLeft[j];
                    const sameLine = Math.min(prev.cell.bottom, next.cell.bottom) - Math.max(prev.cell.top, next.cell.top) > 1;
                    if (!sameLine) continue;
                    assert.ok(prev.shown.right <= next.shown.left + 1,
                        `${row}: "${prev.name}" (${prev.text}) reaches ${prev.shown.right}, past the start of "${next.name}" at ${next.shown.left}`);
                    assert.ok(prev.cell.right <= next.cell.left + 1, `${row}: the "${prev.name}" cell overlaps the "${next.name}" cell`);
                }
            }
        }
        /* "Set by": the name, then the date-time on ONE line, muted. Nobody recorded: only the dash. */
        assert.deepEqual(m.whens.map((when) => when.text), ['01 Oct 2026, 13:11 IST', '02 Oct 2026, 09:35 IST', '30 Sep 2026, 23:59 IST'], `${at}: date-times`);
        for (const when of m.whens) {
            assert.equal(when.lines, 1, `${at}: "${when.text}" is on ${when.lines} lines`);
            assert.ok(when.height <= when.lineHeight + 1, `${at}: "${when.text}" is ${when.height}px tall, one line is ${when.lineHeight}px`);
            assert.notEqual(when.color, when.cellColor, `${at}: the date-time is not muted`);
        }
        assert.equal(m.whos[0].text, 'Synthetic Administrator');
        assert.equal(m.whos[0].lines, 1, `${at}: a short name is on ${m.whos[0].lines} lines`);
        assert.equal(m.rows[3][4].text, '—', `${at}: a number nobody is recorded for shows "${m.rows[3][4].text}"`);
        assert.equal(m.rows[2][3].text, '—', `${at}: a missing note shows "${m.rows[2][3].text}"`);
        for (const figure of m.figures) assert.equal(figure.lines, 1, `${at}: the number "${figure.text}" is on ${figure.lines} lines`);
        assert.equal(m.figures[0].text, '12.5 of 15');
        /* The form's controls and Save stay inside the card. */
        assert.equal(m.controls.length, 4, `${at}: ${m.controls.length} controls`);
        for (const control of [...m.controls, m.save]) {
            assert.ok(control && control.left >= m.formBody.left - 1 && control.right <= m.formBody.right + 1, `${at}: a form control leaves the card: ${JSON.stringify(control)}`);
        }
        return m;
    };
    /* The Shell scrolls inside .ax-screen-body: the viewport is made as tall
       as the page for the shot of one section, then put back. */
    const sectionShot = async (locator, file) => {
        const viewport = page.viewportSize();
        const extra = await page.evaluate(() => {
            const scroller = [...document.querySelectorAll('.ax-screen-body')].find((el) => el.scrollHeight > el.clientHeight + 1);
            return scroller ? scroller.scrollHeight - scroller.clientHeight : 0;
        });
        if (extra > 0) await page.setViewportSize({ width: viewport.width, height: Math.min(viewport.height + extra, 8000) });
        try {
            await locator.screenshot({ path: file, animations: 'disabled' });
        } finally {
            if (extra > 0) {
                await page.setViewportSize(viewport);
                await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            }
        }
    };
    const spread = (values) => Math.round((Math.max(...values) - Math.min(...values)) * 10) / 10;

    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });

        /* ── 1. A 503 on the primary query: role=alert + Try again, never empty copy, never a loader, no writes ── */
        const errorCases = [
            { name: 'showroom', path: `/targets/set/showroom?month=${month}`, fail: 'GET /targets/store', heading: 'Could not load showroom targets', forbidden: ['No showrooms', 'No active showrooms'], measure: '#tgx-store-targets' },
            { name: 'rso', path: `/targets/set/rso?month=${month}`, fail: 'GET /targets/rso', heading: 'Could not load RSO targets', forbidden: ['No RSOs yet'] },
            { name: 'kitty', path: `/targets/kitty?month=${month}`, fail: 'GET /kitty/config', heading: 'Could not load Kitty cut-offs', forbidden: ['No schemes for'] },
            { name: 'staff', path: `/targets/staff-incentive?month=${month}`, fail: 'GET /targets/staff-incentive', heading: 'Could not load Showroom Manager incentive slabs', forbidden: ['No slabs'] },
            { name: 'scoring', path: `/targets/scoring?month=${month}`, fail: 'GET /targets/scoring', heading: 'Could not load RSO scoring configuration', forbidden: ['No showrooms', 'No parameters'] },
            { name: 'payout', path: `/sales/incentive?month=${month}`, fail: 'GET /targets/incentive-payout', heading: 'Could not load RSO incentive', forbidden: ['No RSO incentive for this month'] },
        ];
        for (const item of errorCases) {
            beginFlow(); fail.add(item.fail);
            const writesBefore = writes.length;
            const release = item.measure ? holdOnce(item.fail) : null;
            await goto(item.path);
            let loadingHeight = null;
            if (release) {
                const loadingState = page.locator(`${item.measure} .tgx-state--loading`);
                await loadingState.waitFor();
                loadingHeight = (await loadingState.boundingBox()).height;
                release();
            }
            const alert = page.getByRole('alert').filter({ has: page.getByRole('heading', { name: item.heading, exact: true }) });
            await alert.waitFor();
            const retry = alert.getByRole('button', { name: 'Try again', exact: true });
            assert.equal(await retry.count(), 1, `${item.name}: Try again`);
            for (const text of item.forbidden) assert.equal(await page.getByText(text, { exact: false }).count(), 0, `${item.name}: "${text}" shown for a failed load`);
            assert.equal(await page.locator('.brand-loader').count(), 0, `${item.name}: loader still visible after the failure`);
            assert.ok(await noOverflow(), `${item.name}: error state overflows at ${width}`);
            const edit = button('Edit');
            if (await edit.count()) assert.equal(await edit.isDisabled(), true, `${item.name}: Edit usable after a failed load`);
            if (item.name === 'payout') assert.equal(await button('Finalize & Save').isDisabled(), true, 'payout: Finalize usable after a failed load');
            let errorHeight = null;
            if (item.measure) {
                errorHeight = (await page.locator(`${item.measure} .tgx-state--error`).boundingBox()).height;
                // Retired: pre-batch-18 design (loading and error frames of equal height; anvatrix skeleton vs Banner).
            }
            await page.screenshot({ path: path.join(output, `target-editors-${item.name}-error-${width}.png`) });
            assert.equal(writes.length, writesBefore, `${item.name}: a write was sent during a failed load`);
            fail.clear();
            await retry.click();
            await alert.waitFor({ state: 'detached' });
            if (await edit.count()) await waitEnabled(edit);
            else await waitEnabled(button('Finalize & Save'));
            report.checks.push({ width, page: item.name, failedLoadAlert: 'pass', retry: 'pass', editLockedAfterFailure: 'pass', loadingHeight, errorHeight });
        }

        /* RSO alert queues report their own failure instead of "nothing to fix". */
        beginFlow(); fail.add('GET /targets/rso-missing');
        await goto(`/targets/set/rso?month=${month}`);
        const missingAlert = page.getByRole('alert').filter({ hasText: 'Could not check RSOs in sales without an emp code.' });
        await missingAlert.waitFor();
        assert.equal(await missingAlert.getByRole('button', { name: 'Retry', exact: true }).count(), 1);
        fail.clear();
        await missingAlert.getByRole('button', { name: 'Retry', exact: true }).click();
        await missingAlert.waitFor({ state: 'detached' });
        report.checks.push({ width, page: 'rso', alertQueueFailure: 'pass' });

        /* ── 2. Set Showroom Targets ── */
        beginFlow();
        await goto(`/targets/set/showroom?month=${month}`);
        await waitEnabled(button('Edit'));
        await recordOverflow(`showroom read-only ${width}`);
        /* One card per showroom; read mode is text (Indian grouping + Cr/L),
           never a greyed-out input. */
        const qa1Card = page.locator('#tgs-store-1');
        await waitCardText(qa1Card, /QA1 · Synthetic One.*Sale target ?₹1L.*Sale target ?₹1,00,000 · ₹1L.*Diamond.*Tier 1 ?% of sale ?9% of sale ?₹9K/);
        assert.equal(await qa1Card.locator('input').count(), 0, 'showroom: read mode renders inputs');
        assert.match(await cardText(page.getByRole('group', { name: /^Showroom target totals/ })), /Selling showrooms ?2.*Sale target ?₹1L ?1 of 2 set.*Antique \/ PJWS ?Target not set/i);
        await button('Edit').click();
        const sale = byId(fieldId('st', 1, 'sale'));
        await sale.fill('120000');
        assert.equal(await beforeUnloadBlocked(), true, 'showroom: beforeunload guard while dirty');
        await pickWhileDirty(prior);
        await openDialog(/Discard unsaved showroom target changes\?/);
        await closeDialog('Keep editing');
        await closeMonthSheet();
        assert.equal(await monthFilter.applied(), month);
        assert.equal(await sale.inputValue(), '120000');
        await page.getByRole('button', { name: /^Copy / }).click();
        await openDialog(/Discard changes and copy/);
        await closeDialog('Keep editing');
        await button('Lock month').click();
        await openDialog(/Discard changes and lock/);
        await closeDialog('Keep editing');
        assert.equal(count('POST /targets/copy') + count('POST /targets/lock'), 0, 'showroom: copy/lock ran while dirty');
        assert.equal(await sale.inputValue(), '120000');
        await addSyntheticLink('/targets');
        await page.locator('#qa-synthetic-link').click();
        await openDialog(/Discard unsaved showroom target changes\?/);
        await closeDialog('Keep editing');
        assert.match(page.url(), /\/targets\/set\/showroom/);
        await removeSyntheticLink();
        await recordOverflow(`showroom editing ${width}`);

        /* W10-04 (OQ-16): the saved Sale target blanked while the Diamond
           % tier stays is named as counting as ₹0. Go back saves nothing and
           keeps the field focused; Save anyway leaves Sale out of QA1's rows
           (the save replaces the showroom's rows), with no clear row because
           QA1 still holds a value. */
        await sale.fill('');
        await button('Save showrooms').click();
        await openDialog(/Review 1 value before saving[\s\S]*QA1 sale target was ₹1,00,000 and is now blank, so saving removes it and the sale target counts as ₹0; its % of total sale tiers resolve to ₹0\./);
        await closeDialog('Go back');
        await waitFocus(fieldId('st', 1, 'sale'));
        assert.equal(count('PUT /targets/store'), 0, 'showroom: Go back after a blanked sale target still saved');
        assert.equal(await sale.inputValue(), '', 'showroom: Go back lost the blanked value');
        await button('Save showrooms').click();
        await openDialog(/QA1 sale target was ₹1,00,000 and is now blank/);
        await closeDialog('Save anyway');
        await waitEnabled(button('Edit'));
        assert.equal(count('PUT /targets/store'), 1, 'showroom: Save anyway after a blanked sale target');
        savedOk('PUT /targets/store', 'showroom blanked sale');
        assert.deepEqual(lastBody('PUT /targets/store').rows, [{ branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: 9 }],
            'showroom: a blanked sale target must be left out of the rows, and the Diamond tier kept');
        assert.deepEqual(db.store.map((row) => row.head_slug), ['diamond'], 'showroom: the saved copy still holds the blanked sale target');
        report.checks.push({ width, page: 'showroom', blankedSaleNamedAsZero: 'pass', blankedGoBackSavesNothing: 'pass', blankedSaveAnywayBody: 'pass' });

        await button('Edit').click();
        await sale.waitFor();
        assert.equal(await sale.inputValue(), '', 'showroom: the reloaded sale target is blank');
        await sale.fill('-1');
        await button('Save showrooms').click();
        await openDialog(/Review 1 value before saving[\s\S]*QA1 sale target is negative \(-1\)/);
        await page.screenshot({ path: path.join(output, `target-editors-review-dialog-${width}.png`) });
        await closeDialog('Go back');
        await waitFocus(fieldId('st', 1, 'sale'));
        assert.equal(count('PUT /targets/store'), 1, 'showroom: Go back still saved');
        await button('Save showrooms').click();
        await openDialog(/Review 1 value/);
        await closeDialog('Save anyway');
        await waitEnabled(button('Edit'));
        assert.equal(count('PUT /targets/store'), 2);
        savedOk('PUT /targets/store', 'showroom');
        assert.deepEqual(lastBody('PUT /targets/store').rows.find((row) => row.head_slug === 'sale'), { branch_id: 1, head_slug: 'sale', method: 'absolute', param: -1 });

        /* Lock needs confirmation; two confirm activations send one request; a changed server copy blocks Save. */
        await button('Edit').click();
        db.onLock = () => { db.store = db.store.map((row) => (row.head_slug === 'diamond' ? { ...row, param: '10.0000' } : row)); };
        const locksBefore = count('POST /targets/lock');
        await button('Lock month').click();
        await openDialog(/Lock .*\?/);
        await dialog().getByRole('button', { name: 'Lock month', exact: true }).evaluate((element) => { element.click(); element.click(); });
        await dialog().waitFor({ state: 'detached' });
        await page.getByText('Saved targets changed while you were editing', { exact: false }).first().waitFor();
        assert.equal(count('POST /targets/lock') - locksBefore, 1, 'showroom: double lock confirm sent two requests');
        assert.deepEqual(lastBody('POST /targets/lock'), { month }, 'showroom: a blank optional lock reason was sent');
        await sale.fill('130000');
        assert.equal(await button('Save showrooms').isDisabled(), true, 'showroom: Save enabled while the server copy changed');
        await button('Load latest').click();
        await openDialog(/Load the latest showroom targets\?/);
        await closeDialog('Discard and load latest');
        await waitEnabled(button('Edit'));
        /* Negative money reads with the typographic minus. */
        await waitCardText(qa1Card, /Sale target ?−₹1\b.*Tier 1 ?% of sale ?10% of sale/);

        /* W9-01: unlock, copy and clear carry a required reason. A refused
           reason stays on the dialog's field with the typed text kept. */
        await button('Unlock').click();
        await openDialog(/Unlock .*\?/);
        await reasonField().fill('Synthetic month reopened for a correction');
        refuseReason.add('POST /targets/unlock');
        await dialogButton('Unlock month').click();
        await dialog().getByRole('alert').filter({ hasText: 'Synthetic reason refusal.' }).waitFor();
        assert.equal(lastStatus('POST /targets/unlock'), 422);
        assert.equal(await reasonField().inputValue(), 'Synthetic month reopened for a correction', 'showroom: a refused reason was lost');
        await page.screenshot({ path: path.join(output, `target-editors-reason-refused-${width}.png`) });
        await closeDialog('Cancel');
        await button('Unlock').click();
        await confirmWithReason({ pattern: /Unlock .*\?/, confirm: 'Unlock month', reason: 'Synthetic month reopened for a correction', signature: 'POST /targets/unlock', label: 'showroom unlock' });
        assert.deepEqual(lastBody('POST /targets/unlock'), { month, reason: 'Synthetic month reopened for a correction' });
        await waitEnabled(button('Lock month'));
        await page.getByRole('button', { name: /^Copy / }).click();
        await confirmWithReason({ pattern: /Copy .* targets into .*\?/, confirm: 'Copy targets', reason: 'Synthetic carry-forward of the prior month', signature: 'POST /targets/copy', label: 'showroom copy' });
        assert.deepEqual(lastBody('POST /targets/copy'), { from_month: prior, to_month: month, reason: 'Synthetic carry-forward of the prior month' });
        await waitEnabled(button('Edit'));
        await button('Edit').click();
        await openMoreActions();
        await button('Clear all').click();
        await confirmWithReason({ pattern: /Clear all showroom targets/, confirm: 'Clear all', reason: 'Synthetic reset before a re-import', signature: 'POST /targets/store/clear', label: 'showroom clear' });
        assert.deepEqual(lastBody('POST /targets/store/clear'), { month, reason: 'Synthetic reset before a re-import' });
        await waitEnabled(button('Edit'));
        report.checks.push({ width, page: 'showroom', monthCopyLockLinkGuards: 'pass', beforeunload: 'pass', reviewDialog: 'pass', saveAcceptedByContract: 'pass', lockConfirmSingleRequest: 'pass', serverChangedBlocksSave: 'pass', reasonRequiredUnlockCopyClear: 'pass', reasonRefusalInline: 'pass' });

        /* ── 3. Set RSO Targets: a month-scoped draft map across server pages ── */
        beginFlow();
        await goto(`/targets/set/rso?month=${month}`);
        await waitEnabled(button('Edit'));
        await recordOverflow(`rso read-only ${width}`);
        /* One card per RSO: "Name · emp code", a small showroom chip, salary
           and every head in full words with Indian grouping. */
        const rso101Card = page.locator(`[id="tgs-rso-${fieldId('E:QA-101')}"]`);
        await waitCardText(rso101Card, /Synthetic RSO 1 · QA-101 ?Sale target ?₹2L ?QA1.*Salary ?₹20,000.*Sale ?10 × salary ?₹2L/);
        assert.equal(await rso101Card.locator('input').count(), 0, 'rso: read mode renders inputs');
        const chip = await rso101Card.locator('.ax-badge', { hasText: 'QA1' }).boundingBox();
        const cardBox = await rso101Card.boundingBox();
        assert.ok(chip.width < cardBox.width / 2, `rso: the showroom chip stretches (${chip.width} of ${cardBox.width})`);
        await button('Edit').click();
        const rsoSection = page.getByRole('region', { name: 'RSO targets', exact: true });
        const salary101 = byId(fieldId('rso', 'E:QA-101', 'salary'));
        await salary101.fill('21000');
        await rsoSection.getByRole('button', { name: 'Next page', exact: true }).click();
        const salary116 = byId(fieldId('rso', 'E:QA-152', 'salary'));
        await salary116.fill('25000');
        await rsoSection.getByRole('button', { name: 'Previous page', exact: true }).click();
        await salary101.waitFor();
        assert.equal(await salary101.inputValue(), '21000', 'rso: page change dropped the draft');
        await page.getByText('Unsaved changes · 2 RSOs', { exact: true }).waitFor();
        await pickWhileDirty(prior);
        await openDialog(/Discard unsaved RSO target changes\?/);
        await closeDialog('Keep editing');
        await closeMonthSheet();
        await page.getByRole('button', { name: /^Copy / }).click();
        await openDialog(/Discard changes and copy/);
        await closeDialog('Keep editing');
        await button('Lock month').click();
        await openDialog(/Discard changes and lock/);
        await closeDialog('Keep editing');
        assert.equal(await salary101.inputValue(), '21000');
        await page.locator('.tva-alert--info').getByRole('button', { name: 'Show', exact: true }).click();
        const queueCard = page.locator('.tva-alert--info .ax-list-card').filter({ hasText: 'QA-900 ·' });
        if ((await queueCard.getAttribute('data-open')) !== 'true') await queueCard.locator('button.ax-list-head').click();
        await queueCard.getByRole('button', { name: 'Mark inactive', exact: true }).click();
        await openDialog(/Mark Synthetic Untargeted \(QA-900\) inactive\?/);
        await closeDialog('Cancel');
        assert.equal(count('POST /targets/rso-status'), 0, 'rso: Mark inactive ran without confirmation');
        await recordOverflow(`rso editing ${width}`);
        /* W10-04 (OQ-16): QA-101's saved Sale multiple blanked is named as
           counting as ₹0; Go back saves nothing; Save anyway sends it as a
           clear while QA-152's untouched target is sent as saved. */
        const sale101 = byId(fieldId('rso', 'E:QA-101', 'sale'));
        await sale101.fill('');
        const clearedRsoTarget = /Review 1 value before saving[\s\S]*QA-101 \(Synthetic RSO 1\) Sale multiple was 10 and is now blank, so saving removes the Sale target and it counts as ₹0\./;
        await button('Save changes (2 RSOs)').click();
        await openDialog(clearedRsoTarget);
        await closeDialog('Go back');
        await waitFocus(fieldId('rso', 'E:QA-101', 'sale'));
        assert.equal(count('PUT /targets/rso'), 0, 'rso: Go back after a blanked target still saved');
        await button('Save changes (2 RSOs)').click();
        await openDialog(clearedRsoTarget);
        await closeDialog('Save anyway');
        await waitEnabled(button('Edit'));
        assert.equal(count('PUT /targets/rso'), 1);
        savedOk('PUT /targets/rso', 'rso');
        const rsoBody = lastBody('PUT /targets/rso');
        assert.deepEqual(rsoBody.rows.map((row) => [row.emp_code, row.salary]).sort(), [['QA-101', 21000], ['QA-152', 25000]]);
        assert.ok(rsoBody.rows.find((row) => row.emp_code === 'QA-101').heads.some((head) => head.head_slug === 'sale' && head.clear === true),
            `rso: the blanked Sale target was not sent as a clear: ${JSON.stringify(rsoBody.rows)}`);
        assert.deepEqual(rsoBody.rows.find((row) => row.emp_code === 'QA-101').heads, [{ head_slug: 'sale', clear: true }]);
        assert.deepEqual(rsoBody.rows.find((row) => row.emp_code === 'QA-152').heads, [{ head_slug: 'sale', method: 'salary_multiple', multiple: 10 }], 'rso: an untouched target changed');
        assert.equal(db.rso.find((row) => row.emp_code === 'QA-101').heads.sale, undefined, 'rso: the clear did not delete the saved target');
        report.checks.push({ width, page: 'rso', blankedTargetNamedAsZero: 'pass', blankedGoBackSavesNothing: 'pass', blankedTargetSentAsClear: 'pass' });

        await button('Edit').click();
        await salary101.waitFor();
        await salary101.fill('22000');
        db.rso[0].salary = '30000.00';
        await page.getByLabel('Search RSO', { exact: true }).fill('QA-101');
        await page.getByText('Saved targets changed while you were editing.', { exact: false }).waitFor();
        assert.equal(await page.getByRole('button', { name: /^Save changes/ }).isDisabled(), true, 'rso: Save enabled while the server copy changed');
        await button('Load latest').click();
        await openDialog(/Load the latest RSO targets\?/);
        await closeDialog('Discard and load latest');
        await waitEnabled(button('Edit'));
        await waitCardText(rso101Card, /Salary ?₹30,000/);
        /* W9-01: clearing RSO targets needs a reason, which reaches the body. */
        await button('Edit').click();
        await openMoreActions();
        await button('Clear all').click();
        await confirmWithReason({ pattern: /Clear all RSO targets/, confirm: 'Clear all', reason: 'Synthetic RSO roster reset', signature: 'POST /targets/rso/clear', label: 'rso clear' });
        assert.deepEqual(lastBody('POST /targets/rso/clear'), { month, reason: 'Synthetic RSO roster reset' });
        await waitEnabled(button('Edit'));
        report.checks.push({ width, page: 'rso', draftAcrossPages: 'pass', saveSendsAllDirtyRows: 'pass', saveAcceptedByContract: 'pass', monthCopyLockGuards: 'pass', markInactiveConfirm: 'pass', serverChangedBlocksSave: 'pass', clearReasonRequired: 'pass' });

        /* ── 4. Kitty Schemes ── */
        beginFlow();
        await goto(`/targets/kitty?month=${month}`);
        await waitEnabled(button('Edit'));
        const kittyLoadedPrint = kittyPrint();
        await recordOverflow(`kitty read-only ${width}`);
        await button('Edit').click();
        const bdn = byId(fieldId('kitty', 'BDN'));
        await bdn.fill('9');
        await pickWhileDirty(prior);
        await openDialog(/Discard unsaved cut-off changes\?/);
        await closeDialog('Keep editing');
        await closeMonthSheet();
        await button('Sync this month').click();
        await openDialog(/Discard unsaved cut-offs and sync\?/);
        await closeDialog('Keep editing');
        assert.equal(count('POST /kitty/sync-month'), 0);
        assert.equal(await bdn.inputValue(), '9');
        /* Owner decision (14-Sep-2026, docs/implementation/OWNER_DECISIONS_2026-09-14.md,
           "Invalid Kitty cut-off"): an unusual cut-off shows a warning that names
           the value that will actually be saved, and then saves after
           confirmation. It never blocks. Go back keeps the draft and saves nothing. */
        await bdn.fill('0');
        await button('Save cutoffs').click();
        await openDialog(/Review 1 value before saving[\s\S]*BDN pre-matured instalment no\. is 0 and will be saved as 6\./);
        assert.equal(await page.getByText('Enter 1 or more.', { exact: true }).count(), 0, 'kitty: an unusual cut-off was blocked instead of warned');
        await closeDialog('Go back');
        await waitFocus(fieldId('kitty', 'BDN'));
        assert.equal(count('PUT /kitty/config'), 0, 'kitty: Go back still saved the unusual cut-off');
        assert.equal(await bdn.inputValue(), '0', 'kitty: Go back dropped the draft');
        await bdn.fill('9');
        await button('Save cutoffs').click();
        await waitEnabled(button('Edit'));
        savedOk('PUT /kitty/config', 'kitty');
        assert.deepEqual(lastBody('PUT /kitty/config'), { month, same: 6, perScheme: [{ scheme_name: 'BDN', prematured_inst_no: 9 }], expected_fingerprint: kittyLoadedPrint });
        assert.deepEqual(lastResponse('PUT /kitty/config').adjusted, [], 'kitty: the page sent a cut-off the API had to clamp');
        const cutoffs = page.locator('#tgx-kitty-cutoffs table');
        await waitCardText(rowOf(cutoffs, 'BDN'), /BDN ?9 ?Own cut-off/);

        /* Save anyway: the page sends what was typed, the API clamps it (0 -> 6)
           and the page lists that clamp in a persistent note, not only a toast. */
        const kittySavedPrint = kittyPrint();
        await button('Edit').click();
        await bdn.fill('0');
        await button('Save cutoffs').click();
        await openDialog(/Review 1 value before saving[\s\S]*BDN pre-matured instalment no\. is 0 and will be saved as 6\./);
        await closeDialog('Save anyway');
        await waitEnabled(button('Edit'));
        savedOk('PUT /kitty/config', 'kitty');
        assert.equal(count('PUT /kitty/config'), 2, 'kitty: Save anyway did not save exactly once');
        assert.deepEqual(lastBody('PUT /kitty/config'), { month, same: 6, perScheme: [{ scheme_name: 'BDN', prematured_inst_no: 0 }], expected_fingerprint: kittySavedPrint });
        assert.deepEqual(lastResponse('PUT /kitty/config').adjusted, [{ row: 1, scheme_name: 'BDN', field: 'prematured_inst_no', sent: 0, saved: 6 }]);
        const clampNote = page.locator('.tgx-rows-note');
        await clampNote.waitFor();
        assert.equal(await clampNote.getAttribute('role'), 'status');
        assert.match(await clampNote.innerText(), /1 cut-off were saved differently from what you entered[\s\S]*BDN[\s\S]*was saved as 6 \(you entered 0\)/);
        await waitCardText(rowOf(cutoffs, 'BDN'), /BDN ?6 ?Own cut-off/);

        /* Stale fingerprint: another admin saved after this page loaded → 409, nothing replaced, draft kept, Save off, Load latest. */
        await button('Edit').click();
        const ygs = byId(fieldId('kitty', 'YGS'));
        await ygs.fill('7');
        db.kitty = { ...db.kitty, default: 5 };
        await button('Save cutoffs').click();
        await page.getByText('Saved cut-offs or schemes changed while you were editing.', { exact: false }).waitFor();
        assert.equal(lastStatus('PUT /kitty/config'), 409, 'kitty: the stale save was not refused');
        assert.equal(await button('Save cutoffs').isDisabled(), true, 'kitty: Save enabled after a stale save');
        assert.equal(await ygs.inputValue(), '7', 'kitty: a stale save dropped the draft');
        assert.equal(db.kitty.perScheme.YGS, undefined, 'kitty: a stale save was written');
        await button('Load latest').click();
        await closeDialog('Discard and load latest');
        await waitEnabled(button('Edit'));
        await waitCardText(rowOf(cutoffs, 'Same for all'), /Same for all ?5/);
        await waitCardText(rowOf(cutoffs, 'YGS'), /YGS ?5 ?Same for all/);

        await byId('kitty-bf-from').fill(month);
        await byId('kitty-bf-to').fill(prior);
        await button('Run backfill').click();
        await page.getByText('To must be the same as or after From.', { exact: true }).waitFor();
        assert.equal(count('POST /kitty/backfill'), 0, 'kitty: a reversed backfill range was sent');
        await byId('kitty-bf-from').fill(prior);
        await byId('kitty-bf-to').fill(month);
        await button('Run backfill').click();
        await openDialog(/Run Kitty backfill[\s\S]*2 months/);
        await closeDialog('Run backfill');
        await page.getByText('Kitty backfill started for', { exact: false }).waitFor();
        assert.equal(count('POST /kitty/backfill'), 1);
        await recordOverflow(`kitty after backfill ${width}`);

        /* With nothing unsaved, a long sync never traps the page: an in-app link opens while it is still running. */
        const releaseSync = holdOnce('POST /kitty/sync-month');
        await button('Sync this month').click();
        await page.getByText('Syncing from the source report. This can take several minutes.', { exact: true }).waitFor();
        await addSyntheticLink(`/targets/set/showroom?month=${month}`);
        navigationWindow = true;
        await page.locator('#qa-synthetic-link').click();
        await page.waitForURL((url) => url.pathname === '/targets/set/showroom');
        releaseSync();
        report.checks.push({ width, page: 'kitty', monthSyncGuards: 'pass', cutoffWarnGoBackKeepsDraft: 'pass', cutoffWarnSaveAnywayClampNoted: 'pass', saveAcceptedByContract: 'pass', staleFingerprint409: 'pass', backfillRangeValidation: 'pass', backfillConfirm: 'pass', linkOpensDuringSync: 'pass' });

        /* ── 5. Set Staff Incentive ── */
        beginFlow();
        await goto(`/targets/staff-incentive?month=${month}`);
        await waitEnabled(button('Edit'));
        navigationWindow = false;
        await recordOverflow(`staff read-only ${width}`);
        await button('Edit').click();
        const threshold = byId(fieldId('staff', 'sale', 0, 'threshold'));
        const rate = byId(fieldId('staff', 'sale', 0, 'rate'));
        await threshold.fill('85');
        await page.getByRole('tab', { name: 'Floor Manager', exact: true }).click();
        await openDialog(/Discard unsaved incentive changes\?/);
        await closeDialog('Keep editing');
        assert.equal(await page.getByRole('tab', { name: 'Showroom Manager', exact: true }).getAttribute('aria-selected'), 'true');
        assert.equal(await threshold.inputValue(), '85');
        await pickWhileDirty(prior);
        await openDialog(/Discard unsaved incentive changes\?/);
        await closeDialog('Keep editing');
        await closeMonthSheet();
        db.staff = { ...db.staff, sale: [{ threshold_pct: '80.00000000', rate: '600.0000', rate_type: 'flat' }] };
        await forceRefetch();
        await page.getByText('Saved Showroom Manager incentive rules changed while you were editing.', { exact: false }).waitFor();
        assert.equal(await button('Save Showroom Manager').isDisabled(), true, 'staff: Save enabled while the server copy changed');
        assert.equal(await threshold.inputValue(), '85', 'staff: refetch overwrote the draft');
        await button('Load latest').click();
        await closeDialog('Discard and load latest');
        await waitEnabled(button('Edit'));
        const staffSale = page.locator('#tgs-staff-sale');
        await waitCardText(staffSale, /Slab 1 ?≥ 80% ?₹600 flat ?Store sale achievement ≥ 80% → ₹600 flat/);
        assert.equal(await staffSale.locator('input').count(), 0, 'staff: read mode renders inputs');
        await button('Edit').click();
        const staffLoadedVersion = staffVersion('store_manager');
        await rate.fill('-1');
        await button('Save Showroom Manager').click();
        await openDialog(/Sale slab 1 rate is negative \(-1\)/);
        await closeDialog('Go back');
        await waitFocus(fieldId('staff', 'sale', 0, 'rate'));
        assert.equal(count('PUT /targets/staff-incentive'), 0);
        await button('Save Showroom Manager').click();
        await closeDialog('Save anyway');
        await waitEnabled(button('Edit'));
        assert.equal(count('PUT /targets/staff-incentive'), 1);
        savedOk('PUT /targets/staff-incentive', 'staff');
        const staffBody = lastBody('PUT /targets/staff-incentive');
        assert.equal(staffBody.staff_class, 'store_manager');
        assert.ok(staffBody.config && typeof staffBody.config === 'object', 'staff: saved config is not an object');
        assert.equal(staffBody.config.staff_class, 'store_manager', 'staff: config does not carry the loaded staff class');
        assert.equal(staffBody.config.expected_version, staffLoadedVersion, 'staff: config does not carry the loaded config_version');
        assert.deepEqual(Object.keys(staffBody.config.slabs).sort(), ['antique', 'diamond', 'kitty', 'sale']);
        assert.equal(staffBody.config.slabs.sale[0].rate, '-1');

        /* A link clicked while unsaved changes are still saving is held with a visible reason; nothing is dropped silently. */
        await button('Edit').click();
        await threshold.fill('90');
        await rate.fill('700');
        const releaseSave = holdOnce('PUT /targets/staff-incentive');
        await button('Save Showroom Manager').click();
        await addSyntheticLink('/targets');
        await page.locator('#qa-synthetic-link').click();
        const holdNote = page.getByRole('status').filter({ hasText: LEAVE_WHILE_SAVING });
        await holdNote.waitFor();
        assert.match(page.url(), /\/targets\/staff-incentive/, 'staff: navigated away while unsaved changes were saving');
        releaseSave();
        await waitEnabled(button('Edit'));
        await holdNote.waitFor({ state: 'detached' });
        await removeSyntheticLink();
        savedOk('PUT /targets/staff-incentive', 'staff (held save)');

        /* Stale config_version: another admin saved after this page loaded → 409, nothing written, draft kept, Save off. */
        await button('Edit').click();
        await threshold.fill('95');
        db.staff = { ...db.staff, kitty: [{ threshold_pct: '100', rate: '50', rate_type: 'flat' }] };
        await button('Save Showroom Manager').click();
        await page.getByText('Saved Showroom Manager incentive rules changed while you were editing.', { exact: false }).waitFor();
        assert.equal(lastStatus('PUT /targets/staff-incentive'), 409, 'staff: the stale save was not refused');
        assert.equal(await button('Save Showroom Manager').isDisabled(), true, 'staff: Save enabled after a stale save');
        assert.equal(await threshold.inputValue(), '95', 'staff: a stale save dropped the draft');
        await button('Load latest').click();
        await closeDialog('Discard and load latest');
        await waitEnabled(button('Edit'));
        await waitCardText(page.locator('#tgs-staff-kitty'), /Slab 1 ?≥ 100% ?₹50 flat/);
        await waitCardText(staffSale, /Slab 1 ?≥ 90% ?₹700 flat/);
        /* Owner decision (24-Sep-2026, "Sort slabs by threshold on save"): a
           slab typed below the others is sent, stored and shown as Slab 1. */
        await button('Edit').click();
        await page.getByRole('button', { name: 'Add Sale slab', exact: true }).click();
        await byId(fieldId('staff', 'sale', 1, 'threshold')).fill('0');
        await byId(fieldId('staff', 'sale', 1, 'rate')).fill('100');
        await button('Save Showroom Manager').click();
        await waitEnabled(button('Edit'));
        savedOk('PUT /targets/staff-incentive', 'staff sorted save');
        assert.deepEqual(lastBody('PUT /targets/staff-incentive').config.slabs.sale.map((slab) => [String(slab.threshold_pct), String(slab.rate)]),
            [['0', '100'], ['90', '700']], 'staff: the save did not put the slabs in threshold order');
        await waitCardText(staffSale, /Slab 1 ?≥ 0% ?₹100 flat.*Slab 2 ?≥ 90% ?₹700 flat/);
        report.checks.push({ width, page: 'staff', tabMonthGuards: 'pass', refetchKeepsDraft: 'pass', serverChangedBlocksSave: 'pass', reviewDialog: 'pass', configCarriesClassAndVersion: 'pass', saveAcceptedByContract: 'pass', linkHeldWhileSaving: 'pass', staleVersion409: 'pass', slabsSortedOnSave: 'pass' });

        /* ── 6. Set Scoring ── */
        beginFlow();
        await goto(`/targets/scoring?month=${month}`);
        await waitEnabled(button('Edit'));
        const scoringLoadedVersion = scoringVersion('rso');
        await recordOverflow(`scoring read-only ${width}`);

        /* Manual numbers (admin): the list and the one-line form, before any edit. */
        const manual = await assertManualNumbers(width, 'as loaded');
        await sectionShot(page.locator('#tgx-score-overrides'), path.join(output, `manual-numbers-${width}.png`));
        if (width === 1440) {
            assert.equal(!manual.stacked && manual.headShown, true, 'manual numbers at 1440: the list is not a table with its column headers');
            /* Parameter, For, Number and Note on one line: one top edge, one height. */
            const oneLine = (controls, state) => {
                assert.ok(spread(controls.map((control) => control.top)) <= 1 && spread(controls.map((control) => control.height)) <= 1,
                    `manual numbers at 1440 (${state}): the four controls differ: ${JSON.stringify(controls)}`);
                for (let i = 1; i < controls.length; i += 1) assert.ok(controls[i - 1].right <= controls[i].left + 1, `manual numbers at 1440 (${state}): controls overlap`);
            };
            oneLine(manual.controls, 'help under Number');
            assert.ok(manual.save.top >= Math.max(...manual.controls.map((control) => control.bottom)), 'manual numbers at 1440: Save number is not under the fields');
            assert.ok(Math.abs(manual.save.right - manual.controls[3].right) <= 1, `manual numbers at 1440: Save number does not end where the last field ends: ${JSON.stringify(manual.save)}`);
            /* A refused number puts its message under the Number field; no control moves, nothing is sent. */
            const form = page.locator('#tgs-score-override-new');
            await form.getByRole('combobox', { name: 'Parameter', exact: true }).click();
            await page.getByRole('option', { name: 'Google Review In Value · out of 15', exact: true }).click();
            await form.getByText('Out of 15, its weightage', { exact: true }).waitFor();
            await byId('score-override-number').fill('99');
            await form.getByRole('button', { name: 'Save number', exact: true }).click();
            await form.getByText('Use a number from 0 to the weightage, 15.', { exact: true }).waitFor();
            oneLine((await measureManualNumbers()).controls, 'error under Number');
            assert.equal(count('PUT /targets/score-overrides'), 0, 'manual numbers: a number above the weightage was sent');
            await byId('score-override-number').fill('');
        } else {
            /* A phone: each row is labelled pairs under the parameter name, Remove is a 44px target. */
            assert.equal(manual.stacked, true, 'manual numbers at 360: the list is still a table');
            assert.equal(manual.headShown, false, 'manual numbers at 360: the column headers show beside the pair labels');
            for (const [index, cells] of manual.rows.entries()) {
                const row = `manual numbers at 360, row ${index + 1}`;
                assert.deepEqual(cells.map((cell) => cell.label), [null, 'For', 'Number', 'Note', 'Set by', null], `${row}: pair labels`);
                assert.ok(cells[5].button && cells[5].button.height >= 44 && cells[5].button.width >= 44, `${row}: Remove is ${JSON.stringify(cells[5].button)}`);
                assert.ok(cells[0].cell.width >= cells[1].cell.width + cells[2].cell.width, `${row}: the parameter name is not the full row`);
                assert.ok(cells[1].cell.top >= cells[0].cell.bottom, `${row}: the pairs are not under the parameter name`);
            }
            assert.ok(spread(manual.controls.map((control) => control.left)) <= 1 && spread(manual.controls.map((control) => control.width)) <= 1,
                `manual numbers at 360: the stacked fields differ: ${JSON.stringify(manual.controls)}`);
        }
        report.checks.push({ width, page: 'scoring manual numbers', layout: manual.stacked ? 'labelled pairs' : 'table', fullWidthCards: 'pass', noCellOverlap: 'pass',
            dateTimeOneLine: 'pass', controlsShareTopAndHeight: width === 1440 ? 'pass' : 'stacked, one per line', noSidewaysScroll: 'pass',
            listCard: manual.listCard, rows: manual.rows.map((cells) => cells.map((cell) => ({ name: cell.name, cell: [cell.cell.left, cell.cell.right], shown: [cell.shown.left, cell.shown.right] }))) });
        await button('Edit').click();
        const label0 = byId(fieldId('score', 'p', 0, 'label'));
        await label0.fill('');
        await button('Save RSO').click();
        await page.getByText('Enter a parameter name. Unnamed parameters are not saved.', { exact: true }).waitFor();
        await waitFocus(fieldId('score', 'p', 0, 'label'));
        assert.equal(count('PUT /targets/scoring'), 0, 'scoring: a blank parameter name was saved');
        await label0.fill('Sale achievement');
        await byId(fieldId('score', 'p', 0, 'weight')).fill('50');
        await button('Save RSO').click();
        await openDialog(/Active weightages total 90, not 100/);
        await closeDialog('Save anyway');
        await waitEnabled(button('Edit'));
        assert.equal(count('PUT /targets/scoring'), 1);
        savedOk('PUT /targets/scoring', 'scoring');
        const scoringBody = lastBody('PUT /targets/scoring');
        assert.equal(scoringBody.staff_class, 'rso');
        assert.equal(scoringBody.config.staff_class, 'rso', 'scoring: config does not carry the loaded staff class');
        assert.equal(scoringBody.config.expected_version, scoringLoadedVersion, 'scoring: config does not carry the loaded config_version');
        assert.ok(Array.isArray(scoringBody.config.showroom_off) && scoringBody.config.manual && typeof scoringBody.config.manual === 'object');
        assert.equal(scoringBody.config.params[0].weightage, '50');
        await button('Edit').click();
        await byId(fieldId('score', 'p', 0, 'weight')).fill('55');
        await page.getByRole('tab', { name: 'Showroom Manager', exact: true }).click();
        await openDialog(/Discard unsaved scoring changes\?/);
        await closeDialog('Keep editing');
        assert.equal(await page.getByRole('tab', { name: 'RSO', exact: true }).getAttribute('aria-selected'), 'true');
        await pickWhileDirty(prior);
        await openDialog(/Discard unsaved scoring changes\?/);
        await closeDialog('Keep editing');
        await closeMonthSheet();
        db.scoring = { ...db.scoring, slabs: [{ up_to_pct: 90, payout_pct: 95 }, { up_to_pct: null, payout_pct: 120 }] };
        await forceRefetch();
        await page.getByText('Saved RSO scoring changed while you were editing.', { exact: false }).waitFor();
        assert.equal(await button('Save RSO').isDisabled(), true, 'scoring: Save enabled while the server copy changed');
        assert.equal(await byId(fieldId('score', 'p', 0, 'weight')).inputValue(), '55');
        await button('Cancel').click();
        await openDialog(/Discard unsaved scoring changes\?/);
        await closeDialog('Discard changes');
        await waitEnabled(button('Edit'));
        await waitCardText(page.locator('#tgx-score-slabs table'), /Tier 1 ?≤ 90% ?95%.*Tier 2 ?∞ \(top band\) ?120%/);

        /* Stale config_version → 409: draft kept, Save off, Load latest brings the other admin's values. */
        await button('Edit').click();
        await byId(fieldId('score', 'p', 0, 'weight')).fill('60');
        db.scoring = { ...db.scoring, manual: { mystery_audit: { 1: 70 } } };
        await button('Save RSO').click();
        await page.getByText('Saved RSO scoring changed while you were editing.', { exact: false }).waitFor();
        assert.equal(lastStatus('PUT /targets/scoring'), 409, 'scoring: the stale save was not refused');
        assert.equal(await button('Save RSO').isDisabled(), true, 'scoring: Save enabled after a stale save');
        assert.equal(await byId(fieldId('score', 'p', 0, 'weight')).inputValue(), '60', 'scoring: a stale save dropped the draft');
        await button('Load latest').click();
        await closeDialog('Discard and load latest');
        await waitEnabled(button('Edit'));
        await waitCardText(rowOf(page.locator('#tgx-score-manual table'), 'QA1'), /QA1 ?70/);

        /* U107, card redesign (24-Sep-2026): read mode shows the Active state
           and each showroom's On / Off as text, with no checkbox at all.
           After Edit, the Active switch and the showroom chips are Anvatrix
           .ax-check boxes with unchanged accessible names, every hit target
           (the label that receives the click) is at least 44px at 360, and
           both toggles still reach the save. */
        const checkboxNames = ['Active: Sale achievement', 'Active: Mystery audit', 'Scoring for QA1', 'Scoring for QA2'];
        assert.equal(await page.locator('.tgs input[type="checkbox"]').count(), 0, 'scoring: read mode renders checkboxes');
        await waitCardText(page.locator('#tgx-score-showrooms'), /QA1 ?Synthetic One ?On.*QA2 ?Synthetic Two ?On/);
        await button('Edit').click();
        const checkboxAudit = await page.evaluate(() => [...document.querySelectorAll('.tgs input[type="checkbox"]')].map((input) => {
            const target = input.closest('label') || input;
            const box = target.getBoundingClientRect();
            return {
                name: input.getAttribute('aria-label'), wrapped: Boolean(input.closest('.ax-check')),
                inline: Boolean(input.closest('.ax-check-inline')), disabled: input.disabled,
                target: { width: Math.round(box.width * 100) / 100, height: Math.round(box.height * 100) / 100 },
            };
        }));
        report.checks.push({ width, page: 'scoring', checkboxAudit });
        assert.deepEqual(checkboxAudit.map((item) => item.name).sort(), [...checkboxNames].sort(), `scoring: unexpected checkboxes ${JSON.stringify(checkboxAudit)}`);
        assert.deepEqual(checkboxAudit.filter((item) => !item.wrapped).map((item) => item.name), [], 'scoring: a native checkbox sits outside .ax-check');
        assert.deepEqual(checkboxAudit.filter((item) => item.inline).map((item) => item.name).sort(), ['Scoring for QA1', 'Scoring for QA2'],
            'scoring: only the showroom chips (already a clickable label) use the inline variant');
        assert.deepEqual(checkboxAudit.filter((item) => item.disabled).map((item) => item.name), [], 'scoring: a checkbox is disabled while editing');
        if (width === 360) {
            const small = checkboxAudit.filter((item) => item.target.width < 44 || item.target.height < 44);
            assert.deepEqual(small, [], `scoring: checkbox targets under 44px at 360: ${JSON.stringify(small)}`);
        }
        /* The handlers still drive the draft: a click at the corner of the
           Active label (outside the small box) turns Mystery audit off, and a
           click on a showroom chip's text turns QA2 off; the save carries both. */
        const mysteryActive = page.getByRole('checkbox', { name: 'Active: Mystery audit', exact: true });
        await waitEnabled(mysteryActive);
        assert.equal(await mysteryActive.isChecked(), true);
        await page.locator('label.ax-check', { has: mysteryActive }).click({ position: { x: 2, y: 2 } });
        assert.equal(await mysteryActive.isChecked(), false, 'scoring: the Active label corner did not toggle the checkbox');
        const qa2 = page.getByRole('checkbox', { name: 'Scoring for QA2', exact: true });
        await page.locator('label.tgs-onoff__item', { has: qa2 }).getByText('Synthetic Two', { exact: true }).click();
        assert.equal(await qa2.isChecked(), false, 'scoring: the showroom chip text did not toggle its checkbox');
        await button('Save RSO').click();
        await openDialog(/Active weightages total 50, not 100/);
        await closeDialog('Save anyway');
        await waitEnabled(button('Edit'));
        savedOk('PUT /targets/scoring', 'scoring checkboxes');
        const toggledBody = lastBody('PUT /targets/scoring');
        assert.equal(toggledBody.config.params.find((item) => item.param_key === 'mystery_audit')?.is_active, false, 'scoring: Active off was not saved');
        assert.equal(toggledBody.config.params.find((item) => item.param_key === 'sale_ach')?.is_active, true, 'scoring: an untouched Active box changed');
        assert.deepEqual(toggledBody.config.showroom_off.map(Number), [2], 'scoring: the QA2 chip toggle was not saved');
        await waitCardText(page.locator('#tgx-score-showrooms'), /QA1 ?Synthetic One ?On.*QA2 ?Synthetic Two ?Off/);
        await waitCardText(page.locator('#tgx-score-s1'), /Mystery audit.*Off/);

        report.checks.push({ width, page: 'scoring', blankLabelBlocks: 'pass', weightageReview: 'pass', configCarriesClassAndVersion: 'pass', saveAcceptedByContract: 'pass', tabMonthGuards: 'pass', serverChangedBlocksSave: 'pass', cancelGuard: 'pass', staleVersion409: 'pass', readModeTextOnOff: 'pass', axCheck: 'pass', checkboxNamesUnchanged: 'pass', checkboxTargets44At360: width === 360 ? 'pass' : 'not measured', checkboxHandlersSave: 'pass' });

        /* ── 7. Incentive payout: ConfirmDialog finalize, one request, persistent total-change note ── */
        beginFlow();
        await goto(`/sales/incentive?month=${month}`);
        await waitEnabled(button('Finalize & Save'));
        await button('Finalize & Save').click();
        await openDialog(/Finalize RSO incentive — [\s\S]*₹12,345/);
        await closeDialog('Cancel');
        assert.equal(count('POST /targets/incentive-finalize'), 0, 'payout: Cancel still finalized');
        await button('Finalize & Save').click();
        await dialog().waitFor();
        await dialog().getByRole('button', { name: 'Finalize & save', exact: true }).dblclick();
        await dialog().waitFor({ state: 'detached' });
        assert.equal(count('POST /targets/incentive-finalize'), 1, 'payout: double-click sent more than one finalize');
        const note = page.getByRole('status').filter({ hasText: 'Grand total changed from ₹12,345 to ₹13,000' });
        await note.waitFor();
        await page.waitForTimeout(1500);
        assert.equal(await note.count(), 1, 'payout: total-change note auto-dismissed');
        await page.screenshot({ path: path.join(output, `target-editors-payout-note-${width}.png`) });
        await note.getByRole('button', { name: 'Dismiss', exact: true }).click();
        await note.waitFor({ state: 'detached' });
        report.checks.push({ width, page: 'payout', finalizeConfirm: 'pass', cancelSendsNothing: 'pass', doubleClickSingleRequest: 'pass', persistentTotalChangeNote: 'pass' });
    }

    /* ── 8. The Month filter and the card grid at all eight widths. From
       600px the Month field is inline in the Anvatrix tools bar; below it the
       month sits in the phone Filters sheet behind the Filters button (at
       least 44px). No page scrolls sideways, cards sit one per row on a phone
       and two or three per row on a desktop, and a pick on a clean page
       changes the month without asking. (A pick on a dirty page meets the
       discard guard in sections 2-6.) ── */
    const monthPages = [
        { name: 'showroom', path: '/targets/set/showroom', ready: () => button('Edit'), cards: '#tgx-store-targets .tgs-card' },
        { name: 'rso', path: '/targets/set/rso', ready: () => button('Edit'), cards: '#tgx-rso-targets .tgs-card' },
        { name: 'kitty', path: '/targets/kitty', ready: () => button('Sync this month'), cards: null },
        { name: 'incentive', path: '/targets/incentive', ready: () => button('Edit'), cards: null },
        { name: 'staff', path: '/targets/staff-incentive', ready: () => button('Edit'), cards: '#tgx-staff-slabs .tgs-card' },
        { name: 'scoring', path: '/targets/scoring', ready: () => button('Edit'), cards: null },
        { name: 'payout', path: '/sales/incentive', ready: () => button('Finalize & Save'), cards: null },
        { name: 'achievement', path: '/sales/achievement', ready: null, cards: null },
    ];
    const manualLayouts = [];
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        for (const item of monthPages) {
            beginFlow();
            await goto(`${item.path}?month=${month}`);
            if (item.ready) await waitEnabled(item.ready());
            await monthFilter.bar().waitFor();
            assert.equal(await noOverflow(), true, `${item.name}: horizontal overflow at ${width}`);
            if (item.name === 'scoring') {
                const manual = await assertManualNumbers(width, 'width sweep');
                manualLayouts.push({ width, layout: manual.stacked ? 'labelled pairs' : 'table', listCard: manual.listCard.width });
            }
            if (monthFilter.phone()) {
                assert.equal(await monthFilter.inline().isVisible(), false, `${item.name}: inline Month visible at ${width}`);
                const box = await monthFilter.trigger().boundingBox();
                assert.ok(box && box.height >= 44, `${item.name}: Filters button ${box?.height}px tall at ${width}`);
            } else {
                assert.equal(await monthFilter.inline().isVisible(), true, `${item.name}: inline Month hidden at ${width}`);
            }
            if (item.cards) {
                const lefts = await page.locator(item.cards).evaluateAll((nodes) => [...new Set(nodes.map((node) => Math.round(node.getBoundingClientRect().left)))]);
                const perRow = lefts.length;
                if (width < 600) assert.equal(perRow, 1, `${item.name}: ${perRow} cards per row at ${width}`);
                if (width >= 1280) assert.ok(perRow >= 2 && perRow <= 3, `${item.name}: ${perRow} cards per row at ${width}`);
            }
        }
        /* The pick itself, on a clean page. */
        beginFlow();
        await goto(`/targets/set/showroom?month=${month}`);
        await waitEnabled(button('Edit'));
        if (monthFilter.phone()) {
            /* The Filters sheet applies the pick at once; the editor then
               remounts for the new month and the sheet goes with it. */
            await (await monthFilter.openDrawer()).fill(prior);
            await page.waitForURL((current) => current.searchParams.get('month') === prior);
            if (await monthFilter.drawer().count()) await monthFilter.closeDrawer('Done');
        } else await monthFilter.pick(prior);
        await page.waitForURL((current) => current.searchParams.get('month') === prior);
        await waitEnabled(button('Edit'));
        assert.equal(await monthFilter.applied(), prior);
        assert.equal(await dialog().count(), 0, `a clean page asked before changing the month at ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `target-editors-showroom-cards-${width}.png`) });
        report.checks.push({ width, page: 'month filter + card grid', pages: monthPages.length, overflow: 'none',
            placement: monthFilter.phone() ? 'phone Filters sheet, 44px button' : 'inline', cleanPickChangesMonth: 'pass' });
    }

    report.checks.push({ page: 'scoring manual numbers', widthSweep: manualLayouts, noCellOverlap: 'pass', dateTimeOneLine: 'pass' });

    /* ── 9. Phone layout (owner 24-Sep-2026): every editor read-only and,
       where it has one, in edit mode, on a touch phone at 360 / 390 / 430. ── */
    report.phoneLayout = [];
    const phoneStates = [];
    /* One-line labels (owner decision 25-Sep-2026: no tile, field or fact
       label wraps on a phone). Collected, so the layout probe still runs at
       every width, and kept in the report even when the sweep fails. */
    report.labelLines = [];
    const oneLine = async (phone, label) => {
        try {
            await assertOneLineLabels(phone, label);
        } catch (error) {
            report.labelLines.push(error.message);
        }
    };
    /* The Achievement page has its own sweep (target-dashboard.browser.mjs); this mock does not serve it. */
    const readyName = { kitty: 'Sync this month', payout: 'Finalize & Save' };
    for (const item of monthPages.filter((entry) => entry.name !== 'achievement')) {
        const name = readyName[item.name] || 'Edit';
        const open = async (phone) => {
            beginFlow();
            await phone.goto(`${base}${item.path}?month=${month}`);
            const control = phone.getByRole('button', { name, exact: true }).filter({ visible: true }).first();
            await control.waitFor();
            await phone.waitForFunction((element) => element && !element.disabled, await control.elementHandle());
            await oneLine(phone, item.path);
        };
        phoneStates.push({ label: item.path, open });
        if (['showroom', 'rso', 'staff', 'scoring'].includes(item.name)) {
            phoneStates.push({ label: `${item.path} editing`, open: async (phone) => {
                await open(phone);
                await phone.getByRole('button', { name: 'Edit', exact: true }).filter({ visible: true }).first().click();
                await phone.getByRole('button', { name: 'Cancel', exact: true }).filter({ visible: true }).first().waitFor();
                await oneLine(phone, `${item.path} editing`);
            } });
        }
    }
    await phoneSweep(browser, {
        name: 'target-editors', output, results: report.phoneLayout,
        prepare: async (phoneContext) => { await phoneContext.addInitScript(seedSession, sessionUser); await phoneContext.route('**/*', answer); },
        onPage: (phone) => {
            phone.on('pageerror', (error) => report.pageErrors.push(error.message));
            phone.on('dialog', (native) => { report.nativeDialogs.push(native.type()); native.dismiss().catch(() => {}); });
        },
        states: phoneStates,
    });
    assert.deepEqual(report.labelLines, [], `Phone labels:\n${report.labelLines.join('\n')}`);
    report.checks.push({ phoneLayoutProbe: 'pass', oneLineLabels: 'pass', widths: [360, 390, 430], states: phoneStates.length });

    assert.deepEqual(report.nativeDialogs, [], 'a native dialog fired');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
    assert.deepEqual(report.routeErrors, [], 'a mock route failed');
} catch (error) {
    report.failure = error.message;
    if (page) {
        report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable');
        await page.screenshot({ path: path.join(output, 'target-editors-failure.png') }).catch(() => {});
    }
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'target-editors-browser.json'), JSON.stringify({ ...report, writes: writes.map((write) => `${write.signature} → ${write.status}`) }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks.length, overflow: report.overflow, pageErrors: report.pageErrors, nativeDialogs: report.nativeDialogs, routeErrors: report.routeErrors, evidence: output }, null, 2));
