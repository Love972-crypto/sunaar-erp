/* Advance-orders controllers — list + summary (RBAC-scoped via req.user),
   plus admin-only pipeline status + on-demand sync. */

import * as q from '../services/advanceOrdersQuery.service.js';
import { listSyncLog, listBranchSnapshot } from '../services/advanceOrdersStorage.service.js';
import { syncSnapshot } from '../services/advanceOrders.service.js';
import { listSpecOptions, createSpecOption } from '../services/advanceOrderSpecs.service.js';
import { getOrderReferencePhoto } from '../services/fulfilment.service.js';

const isAdmin = (req) => ['super_admin', 'admin'].includes(req.user?.role);
const MAX_PER_PAGE = (req) => (isAdmin(req) ? 5000 : 500);

export const list = async (req, res) => {
    try {
        const page    = Math.max(1, Number(req.query.page) || 1);
        const perPage = Math.min(Math.max(1, Number(req.query.perPage) || 25), MAX_PER_PAGE(req));
        const sourceInput = req.query.sourceStatus ?? req.query.status;
        const sourceStatus = ['open', 'closed', 'all'].includes(sourceInput) ? sourceInput : 'open';
        const queue = ['needs_send', 'awaiting_vendor', 'confirmed', 'in_transit', 'completed', 'all'].includes(req.query.queue)
            ? req.query.queue : 'all';
        const attentionInput = req.query.attention === 'vendor_rejected' ? 'rejected' : req.query.attention;
        const attention = ['delayed', 'rejected', 'email_failed'].includes(attentionInput)
            ? attentionInput : null;
        const branch  = (req.query.branch || '').trim() || null;
        const month   = (req.query.month || '').trim() || null;
        const search  = (req.query.q || '').trim();
        const sortBy  = (req.query.sortBy || (queue === 'needs_send' ? 'needs_send' : 'date_desc')).trim();
        const data = await q.listOrders({
            user: req.user, sourceStatus, queue, attention, branch, month,
            q: search, page, perPage, sortBy,
        });
        res.json(data);
    } catch (err) {
        console.error('[adv-orders] list failed:', err.message);
        res.status(500).json({ message: 'Failed to load advance orders.' });
    }
};

export const summary = async (req, res) => {
    try {
        const branch = (req.query.branch || '').trim() || null;
        const month  = (req.query.month || '').trim() || null;
        const search = (req.query.q || '').trim();
        const sourceStatus = ['open', 'closed', 'all'].includes(req.query.sourceStatus)
            ? req.query.sourceStatus : 'all';
        res.json(await q.ordersSummary({ user: req.user, sourceStatus, branch, month, q: search }));
    } catch (err) {
        console.error('[adv-orders] summary failed:', err.message);
        res.status(500).json({ message: 'Failed to load summary.' });
    }
};

export const specOptions = async (_req, res) => {
    try { res.json(await listSpecOptions()); }
    catch (err) {
        console.error('[adv-orders] spec-options failed:', err.message);
        res.status(500).json({ message: 'Failed to load specification options.' });
    }
};

export const addSpecOption = async (req, res) => {
    try {
        const result = await createSpecOption({ actor: req.user, optionType: req.body?.optionType, value: req.body?.value });
        res.status(result.created ? 201 : 200).json(result);
    } catch (err) {
        const status = err.status && err.status < 500 ? err.status : 500;
        if (status >= 500) console.error('[adv-orders] add spec-option failed:', err.message);
        res.status(status).json({ message: status < 500 ? err.message : 'Something went wrong.' });
    }
};

export const byMonth = async (req, res) => {
    try {
        const branch = (req.query.branch || '').trim() || null;
        res.json(await q.ordersByMonth({ user: req.user, branch }));
    } catch (err) {
        console.error('[adv-orders] by-month failed:', err.message);
        res.status(500).json({ message: 'Failed to load monthly counts.' });
    }
};

/** Full XLSX report (Orders + Activity), respecting the current filters + RBAC. */
export const exportXlsx = async (req, res) => {
    try {
        const status = ['open', 'closed', 'all'].includes(req.query.status) ? req.query.status : 'all';
        const branch = (req.query.branch || '').trim() || null;
        const month  = (req.query.month || '').trim() || null;
        const search = (req.query.q || '').trim();
        const { buffer, filename, contentType } = await q.exportOrdersXlsx({ user: req.user, status, branch, month, q: search });
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        res.end(buffer);
    } catch (err) {
        console.error('[adv-orders] export failed:', err.message);
        res.status(500).json({ message: 'Export failed.' });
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
        const status = err.status && err.status < 500 ? err.status : 500;
        if (status >= 500) console.error('[adv-orders] order-photo failed:', err.message);
        res.status(status).end();
    }
};

/** Admin-only: pipeline health — recent sync runs + per-branch completeness. */
export const status = async (_req, res) => {
    try {
        res.json({ syncLog: await listSyncLog(20), branches: await listBranchSnapshot() });
    } catch (err) {
        console.error('[adv-orders] status failed:', err.message);
        res.status(500).json({ message: 'Failed to load pipeline status.' });
    }
};

/** Admin-only: pull the latest snapshot from MSSQL on demand. */
export const syncNow = async (_req, res) => {
    try {
        const r = await syncSnapshot({ source: 'manual-api' });
        res.json(r);
    } catch (err) {
        console.error('[adv-orders] sync failed:', err.message);
        res.status(502).json({ message: `Sync failed: ${err.message}` });
    }
};
