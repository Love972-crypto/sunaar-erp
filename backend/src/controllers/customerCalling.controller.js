/* ───────────────────────────────────────────────────────────────────────
   General CRM calling controller — mounted under /api/crm/calling.

   Scope, ownership and every version/idempotency check live in the service.
   This layer only shapes the request and makes sure no internal detail —
   SQL, host, driver text, stack or the customer's own search string —
   reaches the client on an error path.
   ─────────────────────────────────────────────────────────────────── */

import * as store from '../services/customerCallStore.service.js';
import { rosterFor } from '../services/branchRoster.service.js';

/* A 4xx carries the curated, already-safe message the service raised.
   Anything else is logged server-side and answered generically. */
const fail = (res, error, fallback) => {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error('calling controller error:', error?.message);
    const body = { message: status < 500 ? error.message : fallback };
    if (status < 500 && error?.code) body.code = error.code;
    if (status < 500 && error?.field) body.field = error.field;
    return res.status(status).json(body);
};

export const filterOptions = async (req, res) => {
    try {
        const [roster, rules] = await Promise.all([
            rosterFor(req.user),
            store.listCallRules({ user: req.user }),
        ]);
        const disabled = new Set(rules.rows.filter((rule) => rule.is_enabled === false && rule.branch_id === null)
            .map((rule) => rule.reason_code));
        res.json({
            branches: roster.map((branch) => ({
                id: branch.id, code: branch.code, name: branch.name,
                /* Null active_since is "registered, not yet trading" — a third
                   state the UI must show, never a missing value to default. */
                active_since: branch.activeSince ?? null,
            })),
            reasons: store.GENERAL_REASON_CODES.map((code) => ({
                code,
                source_owned: store.SOURCE_OWNED_REASONS.includes(code),
                enabled: !disabled.has(code),
            })),
            statuses: ['open', 'follow_up_scheduled', 'completed', 'suppressed'],
            states: ['all', 'overdue', 'due', 'upcoming'],
            outcomes: ['connected', 'no_answer', 'busy', 'wrong_number', 'declined', 'contact_stopped'],
        });
    } catch (error) { return fail(res, error, 'Calling filters could not be loaded. Try again.'); }
};

export const list = async (req, res) => {
    try {
        res.json(await store.listCallQueue({
            user: req.user,
            filters: {
                page: req.query.page, branchIds: req.query.branchIds, reasons: req.query.reasons,
                statuses: req.query.statuses, state: req.query.state, from: req.query.from,
                to: req.query.to, rsoEmpCode: req.query.rsoEmpCode, q: req.query.q,
                customerKey: req.query.customerKey,
            },
        }));
    } catch (error) { return fail(res, error, 'The calling queue could not be loaded. Try again.'); }
};

export const summary = async (req, res) => {
    try {
        res.json(await store.callQueueSummary({
            user: req.user, filters: { branchIds: req.query.branchIds },
        }));
    } catch (error) { return fail(res, error, 'The calling summary could not be loaded. Try again.'); }
};

export const customerRecords = async (req, res) => {
    try {
        res.json(await store.customerCallRecords({ user: req.user, customerKey: req.params.customerKey }));
    } catch (error) { return fail(res, error, 'Call records could not be loaded. Try again.'); }
};

export const materialise = async (req, res) => {
    try {
        res.json(await store.materialiseCallTasks({
            user: req.user, customerKey: req.params.customerKey,
            suggestions: req.body?.suggestions, assignedRso: req.body?.assignedRso || {},
        }));
    } catch (error) { return fail(res, error, 'Calling tasks could not be prepared. Try again.'); }
};

export const createTask = async (req, res) => {
    try {
        res.status(201).json(await store.createGeneralCallTask({ user: req.user, input: req.body || {} }));
    } catch (error) { return fail(res, error, 'The call task could not be created. Try again.'); }
};

export const saveCall = async (req, res) => {
    try {
        const result = await store.saveCustomerCall({ user: req.user, input: req.body || {} });
        res.status(result.replayed ? 200 : 201).json(result);
    } catch (error) { return fail(res, error, 'The call could not be saved. Try again.'); }
};

export const getPreferences = async (req, res) => {
    try {
        res.json(await store.getContactPreferences({ user: req.user, customerKey: req.params.customerKey }));
    } catch (error) { return fail(res, error, 'Contact preferences could not be loaded. Try again.'); }
};

export const savePreferences = async (req, res) => {
    try {
        res.json(await store.saveContactPreferences({
            user: req.user, customerKey: req.params.customerKey, input: req.body || {},
        }));
    } catch (error) { return fail(res, error, 'Contact preferences could not be saved. Try again.'); }
};

export const listRules = async (req, res) => {
    try {
        res.json(await store.listCallRules({ user: req.user }));
    } catch (error) { return fail(res, error, 'Calling rules could not be loaded. Try again.'); }
};

export const saveRule = async (req, res) => {
    try {
        res.json(await store.saveCallRule({ user: req.user, input: req.body || {} }));
    } catch (error) { return fail(res, error, 'The calling rule could not be saved. Try again.'); }
};
