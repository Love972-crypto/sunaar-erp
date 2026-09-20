/* Advance-orders controllers — list + summary (RBAC-scoped via req.user),
   plus admin-only pipeline status + on-demand sync. */

import * as q from '../services/advanceOrdersQuery.service.js';
import { listSyncLog, listBranchSnapshot } from '../services/advanceOrdersStorage.service.js';
import { syncSnapshot } from '../services/advanceOrders.service.js';
import { listSpecOptions, createSpecOption } from '../services/advanceOrderSpecs.service.js';
import { getOrderReferencePhoto } from '../services/fulfilment.service.js';
import { operationalPagination } from '../utils/pagination.js';
import { errorStatus, logInternalError, sendError } from '../utils/httpError.js';

const SOURCE_STATUSES = new Set(['open', 'closed', 'all']);
const QUEUES = new Set(['needs_send', 'awaiting_vendor', 'confirmed', 'in_transit', 'completed', 'all']);
const ATTENTIONS = new Set(['delayed', 'rejected', 'email_failed']);

/* Query values are strings; a repeated parameter arrives as an array and is ignored. */
const text = (value) => (typeof value === 'string' ? value.trim() : '');

/** One parser for the command-center list AND its export, so an export on a
 *  queue or attention view applies exactly the list's predicates, scope and
 *  ordering. `status` remains a legacy alias of `sourceStatus`. */
const commandFilters = (query = {}, { defaultSourceStatus }) => {
    const sourceInput = text(query.sourceStatus) || text(query.status);
    const queueInput = text(query.queue);
    const attentionRaw = text(query.attention);
    const attentionInput = attentionRaw === 'vendor_rejected' ? 'rejected' : attentionRaw;
    const queue = QUEUES.has(queueInput) ? queueInput : 'all';
    return {
        sourceStatus: SOURCE_STATUSES.has(sourceInput) ? sourceInput : defaultSourceStatus,
        queue,
        attention: ATTENTIONS.has(attentionInput) ? attentionInput : null,
        branch: text(query.branch) || null,
        month: text(query.month) || null,
        q: text(query.q),
        sortBy: text(query.sortBy) || (queue === 'needs_send' ? 'needs_send' : 'date_desc'),
    };
};

export const list = async (req, res) => {
    try {
        const { page, perPage } = operationalPagination(req.query);
        const filters = commandFilters(req.query, { defaultSourceStatus: 'open' });
        const data = await q.listOrders({ user: req.user, ...filters, page, perPage });
        res.json(data);
    } catch (err) {
        sendError(res, err, 'Failed to load advance orders.', '[adv-orders] list failed:');
    }
};

export const summary = async (req, res) => {
    try {
        const branch = text(req.query.branch) || null;
        const month  = text(req.query.month) || null;
        const search = text(req.query.q);
        const sourceInput = text(req.query.sourceStatus) || text(req.query.status);
        const sourceStatus = SOURCE_STATUSES.has(sourceInput) ? sourceInput : 'all';
        res.json(await q.ordersSummary({ user: req.user, sourceStatus, branch, month, q: search }));
    } catch (err) {
        sendError(res, err, 'Failed to load summary.', '[adv-orders] summary failed:');
    }
};

export const specOptions = async (_req, res) => {
    try { res.json(await listSpecOptions()); }
    catch (err) {
        sendError(res, err, 'Failed to load specification options.', '[adv-orders] spec-options failed:');
    }
};

export const addSpecOption = async (req, res) => {
    try {
        const result = await createSpecOption({ actor: req.user, optionType: req.body?.optionType, value: req.body?.value });
        res.status(result.created ? 201 : 200).json(result);
    } catch (err) {
        sendError(res, err, 'Something went wrong.', '[adv-orders] add spec-option failed:');
    }
};

/** Month counts under the list's source status and search, so a month label
 *  counts the orders the list can show. The month filter is not applied (the
 *  dropdown lists every month). Older callers that send no source status keep
 *  every source record. */
export const byMonth = async (req, res) => {
    try {
        const branch = text(req.query.branch) || null;
        const search = text(req.query.q);
        const sourceInput = text(req.query.sourceStatus) || text(req.query.status);
        const sourceStatus = SOURCE_STATUSES.has(sourceInput) ? sourceInput : 'all';
        res.json(await q.ordersByMonth({ user: req.user, sourceStatus, branch, q: search }));
    } catch (err) {
        sendError(res, err, 'Failed to load monthly counts.', '[adv-orders] by-month failed:');
    }
};

/** Full XLSX report of the current command-center view: the same queue,
 *  attention, source status, showroom, month, search, RBAC scope and ordering
 *  as the list (export rights = view rights). Without a source status it keeps
 *  its historical default of every source record. */
export const exportXlsx = async (req, res) => {
    try {
        const filters = commandFilters(req.query, { defaultSourceStatus: 'all' });
        const { buffer, filename, contentType } = await q.exportOrdersXlsx({ user: req.user, ...filters });
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        res.end(buffer);
    } catch (err) {
        sendError(res, err, 'Export failed.', '[adv-orders] export failed:');
    }
};

/** Serve one order's reference photo (from the richer SP), streamed by detail id. */
export const orderPhoto = async (req, res) => {
    try {
        const p = await getOrderReferencePhoto({ detailId: Number(req.params.id), user: req.user });
        if (!p || !p.photo_data) return res.status(404).end();
        res.set('Content-Type', p.photo_mime || 'image/webp');
        res.set('Cache-Control', 'private, max-age=86400');
        res.send(p.photo_data);
    } catch (err) {
        /* Image endpoint: status only, no body. Same status rules as sendError. */
        const status = errorStatus(err);
        if (status >= 500) logInternalError('[adv-orders] order-photo failed:', err);
        res.status(status).end();
    }
};

/** Admin-only: pipeline health — recent sync runs + per-branch completeness. */
export const status = async (_req, res) => {
    try {
        res.json({ syncLog: await listSyncLog(20), branches: await listBranchSnapshot() });
    } catch (err) {
        sendError(res, err, 'Failed to load pipeline status.', '[adv-orders] status failed:');
    }
};

/** Admin-only: pull the latest snapshot from MSSQL on demand. */
export const syncNow = async (_req, res) => {
    try {
        const r = await syncSnapshot({ source: 'manual-api' });
        res.json(r);
    } catch (err) {
        /* MSSQL / PostgreSQL error text stays in the server log as a code only. */
        sendError(res, err, 'Sync failed. Try again.', '[adv-orders] sync failed:');
    }
};
