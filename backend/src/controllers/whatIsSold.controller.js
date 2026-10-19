import {
    applyWhatIsSoldActions,
    exportWhatIsSoldXlsx,
    getWhatIsSoldHistory,
    listWhatIsSold,
    listWhatIsSoldReadyRows,
    previewWhatIsSoldCapacity,
    sendWhatIsSoldToVendors,
    setWhatIsSoldVendorMapping,
} from '../services/whatIsSold.service.js';

const sendError = (res, err, operation) => {
    const status = Number(err?.status) || 500;
    if (status >= 500) {
        console.error(`[what-is-sold] ${operation} failed:`, err);
    } else {
        console.warn(`[what-is-sold] ${operation} rejected (${status}/${err?.code || 'NO_CODE'}): ${err.message}`);
    }
    const body = {
        message: status >= 500 ? 'What Is Sold operation failed. Try again.' : err.message,
    };
    if (err?.code) body.code = err.code;
    if (err?.freshness) body.freshness = err.freshness;
    if (err?.staleKeys) body.staleKeys = err.staleKeys;
    if (err?.items) body.items = err.items;
    if (err?.details) body.details = err.details;
    return res.status(status).json(body);
};

export const list = async (req, res) => {
    try {
        return res.json(await listWhatIsSold(req.query));
    } catch (err) {
        return sendError(res, err, 'list');
    }
};

/* Every Ready row of the list's filters across pages ("Select all ready";
   with portalVendorId, one vendor's send): { rows, total, truncated, limit }. */
export const readyRows = async (req, res) => {
    try {
        return res.json(await listWhatIsSoldReadyRows(req.query));
    } catch (err) {
        return sendError(res, err, 'ready rows');
    }
};

export const exportXlsx = async (req, res) => {
    try {
        const { buffer, filename, contentType } = await exportWhatIsSoldXlsx(req.query);
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        return res.end(buffer);
    } catch (err) {
        return sendError(res, err, 'export');
    }
};

export const applyActions = async (req, res) => {
    try {
        return res.json(await applyWhatIsSoldActions(req.body, req.user));
    } catch (err) {
        return sendError(res, err, 'action');
    }
};

export const setVendorMapping = async (req, res) => {
    try {
        return res.json(await setWhatIsSoldVendorMapping(req.body, req.user));
    } catch (err) {
        return sendError(res, err, 'vendor mapping');
    }
};

/* Dry run of a send: per-piece capacity decisions, always rolled back. */
export const capacityPreview = async (req, res) => {
    try {
        return res.json(await previewWhatIsSoldCapacity(req.body, req.user));
    } catch (err) {
        return sendError(res, err, 'capacity preview');
    }
};

export const sendToVendor = async (req, res) => {
    try {
        return res.json(await sendWhatIsSoldToVendors({ ...req.body,
            requestKey: req.get('Idempotency-Key') || req.body.requestKey }, req.user));
    } catch (err) {
        return sendError(res, err, 'send to vendor');
    }
};

export const history = async (req, res) => {
    try {
        return res.json(await getWhatIsSoldHistory(req.query));
    } catch (err) {
        return sendError(res, err, 'history');
    }
};
