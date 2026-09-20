/* Fulfilment controllers — thin wrappers over fulfilment.service.js.
   The composite order key (fy_year, branch_code, order_id) arrives in the
   query (GET) or body (POST); photos arrive as multipart on /send. */

import * as svc from '../services/fulfilment.service.js';
import { operationalPagination } from '../utils/pagination.js';

const keyFrom = (src = {}) => ({
    fy_year:     src.fy_year != null && src.fy_year !== '' ? Number(src.fy_year) : null,
    branch_code: String(src.branch_code || '').toUpperCase().trim(),
    order_id:    Number(src.order_id),
});
const validKey = (k) => k.branch_code && Number.isFinite(k.order_id);

/* A client error carries its machine code and details when the service set
   one (e.g. CANCEL_DISPOSITION_REQUIRED), so the drawer can react to it; a
   server error never exposes anything but a generic message. */
const onErr = (res, err, where) => {
    const status = err.status && err.status < 500 ? err.status : 500;
    if (status >= 500) console.error(`[fulfilment] ${where} failed:`, err.message);
    res.status(status).json(status < 500
        ? { message: err.message, ...(err.code ? { code: err.code, details: err.details || {} } : {}) }
        : { message: 'Something went wrong.' });
};

export const detail = async (req, res) => {
    try {
        const key = keyFrom(req.query);
        if (!validKey(key)) return res.status(400).json({ message: 'branch_code and order_id are required.' });
        res.json(await svc.getFulfilment({ user: req.user, key }));
    } catch (e) { onErr(res, e, 'detail'); }
};

export const vendors = async (_req, res) => {
    try { res.json(await svc.listActiveVendors()); } catch (e) { onErr(res, e, 'vendors'); }
};

export const photo = async (req, res) => {
    try {
        const p = await svc.getPhoto({ photoId: Number(req.params.id), user: req.user });
        if (!p) return res.status(404).end();
        res.set('Content-Type', p.mime_type || 'application/octet-stream');
        res.set('Cache-Control', 'private, max-age=86400');
        res.send(p.file_data);
    } catch (e) { onErr(res, e, 'photo'); }
};

export const send = async (req, res) => {
    try {
        const key = keyFrom(req.body);
        if (!validKey(key)) return res.status(400).json({ message: 'branch_code and order_id are required.' });
        const photos = (req.files || []).map((f) => ({
            buffer: f.buffer,
            mimetype: f.mimetype,
            size: f.size,
            originalname: f.originalname,
        }));
        res.json(await svc.sendToVendor({
            actor: req.user, key,
            vendorId: Number(req.body.vendorId) || null,
            remark: (req.body.remark || '').trim() || null,
            photos,
            brief: {
                productName: req.body.productName,
                category: req.body.category,
                grossWeightMin: req.body.grossWeightMin,
                grossWeightMax: req.body.grossWeightMax,
                netWeightMin: req.body.netWeightMin,
                netWeightMax: req.body.netWeightMax,
                goldCarat: req.body.goldCarat,
                diamondColor: req.body.diamondColor,
                clarity: req.body.clarity,
                goldColor: req.body.goldColor,
                diamondCaratMin: req.body.diamondCaratMin,
                diamondCaratMax: req.body.diamondCaratMax,
            },
        }));
    } catch (e) { onErr(res, e, 'send'); }
};

export const reassign = async (req, res) => {
    try {
        const key = keyFrom(req.body);
        if (!validKey(key)) return res.status(400).json({ message: 'branch_code and order_id are required.' });
        res.json(await svc.reassignVendor({
            actor: req.user, key,
            newVendorId: Number(req.body.newVendorId) || null,
            reason: req.body.reason,
        }));
    } catch (e) { onErr(res, e, 'reassign'); }
};

export const resendEmail = async (req, res) => {
    try {
        const key = keyFrom(req.body);
        if (!validKey(key)) return res.status(400).json({ message: 'branch_code and order_id are required.' });
        res.json(await svc.resendVendorEmail({ actor: req.user, key }));
    } catch (e) { onErr(res, e, 'resend-email'); }
};

export const hoReceive = async (req, res) => {
    try {
        const key = keyFrom(req.body);
        if (!validKey(key)) return res.status(400).json({ message: 'branch_code and order_id are required.' });
        const raw = req.body.tagIds;
        const tagIds = Array.isArray(raw) ? raw : String(raw || '').split(/[\n,;]+/);
        res.json(await svc.hoReceive({ actor: req.user, key, tagIds, remark: (req.body.remark || '').trim() || null }));
    } catch (e) { onErr(res, e, 'ho-receive'); }
};

export const toShowroom = async (req, res) => {
    try {
        const key = keyFrom(req.body);
        if (!validKey(key)) return res.status(400).json({ message: 'branch_code and order_id are required.' });
        res.json(await svc.sendToShowroom({ actor: req.user, key, remark: (req.body.remark || '').trim() || null }));
    } catch (e) { onErr(res, e, 'to-showroom'); }
};

export const branchReceive = async (req, res) => {
    try {
        const key = keyFrom(req.body);
        if (!validKey(key)) return res.status(400).json({ message: 'branch_code and order_id are required.' });
        res.json(await svc.branchReceive({ actor: req.user, key }));
    } catch (e) { onErr(res, e, 'branch-receive'); }
};

export const deliver = async (req, res) => {
    try {
        const key = keyFrom(req.body);
        if (!validKey(key)) return res.status(400).json({ message: 'branch_code and order_id are required.' });
        res.json(await svc.markDelivered({ actor: req.user, key }));
    } catch (e) { onErr(res, e, 'deliver'); }
};

export const cancel = async (req, res) => {
    try {
        const key = keyFrom(req.body);
        if (!validKey(key)) return res.status(400).json({ message: 'branch_code and order_id are required.' });
        /* After dispatch the owner's OQ-11 rule needs what happened to the
           piece and its reference; the service decides on the locked row. */
        res.json(await svc.cancel({
            actor: req.user, key,
            reason: req.body.reason,
            disposition: req.body.disposition ?? null,
            dispositionReference: req.body.disposition_reference ?? req.body.dispositionReference ?? null,
        }));
    } catch (e) { onErr(res, e, 'cancel'); }
};

/** Admin-only: close an order outside the workflow — only with a receipt reference (OQ-11). */
export const markDone = async (req, res) => {
    try {
        const key = keyFrom(req.body);
        if (!validKey(key)) return res.status(400).json({ message: 'branch_code and order_id are required.' });
        res.json(await svc.markDoneDirect({
            actor: req.user, key,
            note: req.body.note,
            receiptReference: req.body.receipt_reference ?? req.body.receiptReference ?? null,
        }));
    } catch (e) { onErr(res, e, 'mark-done'); }
};

/** GET /api/advance-orders/fulfilment/ageing?group_by=vendor|branch[&vendor_id][&branch_id]. */
export const ageing = async (req, res) => {
    try {
        const filters = svc.normalizeAdvanceAgeingFilters(req.query);
        res.json(await svc.advanceOrderAgeing({ user: req.user, ...filters }));
    } catch (e) { onErr(res, e, 'ageing'); }
};

/* ── vendor-facing ── */
/* q (order number, product or showroom) and month (YYYY-MM, IST month sent)
   search the vendor's whole register, not the visible page (W6-04). */
export const vendorList = async (req, res) => {
    try {
        const { page, perPage } = operationalPagination(req.query);
        res.json(await svc.listVendorFulfilments({
            user: req.user,
            status: req.query.status || 'confirm',
            page,
            perPage,
            q: req.query.q ?? '',
            month: req.query.month ?? '',
        }));
    }
    catch (e) { onErr(res, e, 'vendor-list'); }
};
export const vendorExport = async (req, res) => {
    try {
        const { buffer, filename, contentType } = await svc.exportVendorFulfilmentsXlsx({
            user: req.user,
            status: req.query.status || 'confirm',
            q: req.query.q ?? '',
            month: req.query.month ?? '',
        });
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        res.end(buffer);
    } catch (e) { onErr(res, e, 'vendor-export'); }
};
export const vendorCounts = async (req, res) => {
    try { res.json(await svc.vendorPendingCounts({ user: req.user })); } catch (e) { onErr(res, e, 'vendor-counts'); }
};
export const vendorConfirm = async (req, res) => {
    try {
        const key = keyFrom(req.body);
        if (!validKey(key)) return res.status(400).json({ message: 'branch_code and order_id are required.' });
        res.json(await svc.vendorConfirm({ actor: req.user, key }));
    } catch (e) { onErr(res, e, 'vendor-confirm'); }
};
export const vendorReject = async (req, res) => {
    try {
        const key = keyFrom(req.body);
        if (!validKey(key)) return res.status(400).json({ message: 'branch_code and order_id are required.' });
        res.json(await svc.vendorReject({ actor: req.user, key, reason: req.body.reason }));
    } catch (e) { onErr(res, e, 'vendor-reject'); }
};
export const vendorDispatch = async (req, res) => {
    try {
        const key = keyFrom(req.body);
        if (!validKey(key)) return res.status(400).json({ message: 'branch_code and order_id are required.' });
        res.json(await svc.vendorDispatch({ actor: req.user, key, remark: (req.body.remark || '').trim() || null }));
    } catch (e) { onErr(res, e, 'vendor-dispatch'); }
};
