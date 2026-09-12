/* ───────────────────────────────────────────────────────────────────────
   CRM controller — customer-level analytics endpoints.
   Mounted at /api/crm. Branch-scoped server-side for non-admin users.
   See docs/CONNECTION_AND_CONVERSION.md for locked definitions.
   ─────────────────────────────────────────────────────────────────── */

import * as insights from '../services/crmInsights.service.js';
import * as dataFill from '../services/crmDataFill.service.js';
import { operationalPagination } from '../utils/pagination.js';

const ok   = (res, body) => res.json(body);
/* A 4xx message is one this module wrote and is safe to show. A 5xx message
   comes from the driver and can carry SQL, a relation name, a host or the
   customer's own search text, so it is logged server-side and never returned. */
const fail = (res, err, status = 500) => {
    const code = err.status || status;
    if (code >= 500) console.error('crm controller error:', err.message);
    res.status(code).json(code < 500
        ? { message: err.message, detail: err.message }
        : { message: 'CRM analytics request failed. Try again.' });
};

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const safeYmd = (v) => {
    const s = String(v || '').trim();
    return s && YMD_RE.test(s) ? s : null;
};
const parseRange = (req) => ({
    from: safeYmd(req.query.from),
    to:   safeYmd(req.query.to),
});

const parsePaginated = (req) => {
    const { page, perPage } = operationalPagination(req.query);
    return {
        page,
        perPage,
        q: String(req.query.q || '').trim().slice(0, 100),
    };
};

const parseNamedPagination = (req, name) => operationalPagination({
    page: req.query[`${name}Page`],
    perPage: req.query[`${name}PerPage`],
});

// ─── GET /api/crm/dashboard?from&to ──────────────────────────────────
export const getDashboard = async (req, res) => {
    try {
        const data = await insights.dashboardOverview({
            user: req.user, ...parseRange(req),
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/crm/non-conversion?from&to&page&perPage&q&branchId&rso ─
export const getNonConversion = async (req, res) => {
    try {
        const data = await insights.nonConversionList({
            user: req.user,
            ...parseRange(req),
            ...parsePaginated(req),
            branchId: req.query.branchId ? Number(req.query.branchId) : null,
            rso:      String(req.query.rso || '').trim().slice(0, 200),
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/crm/returns?from&to ────────────────────────────────────
export const getReturns = async (req, res) => {
    try {
        const data = await insights.returnsAnalysis({
            user: req.user,
            ...parseRange(req),
            ...operationalPagination(req.query),
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/crm/conversion?from&to ─────────────────────────────────
export const getConversion = async (req, res) => {
    try {
        const data = await insights.conversionFunnel({
            user: req.user, ...parseRange(req),
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/crm/data-fill?from&to ──────────────────────────────────
//     RSO / showroom customer-data completeness ("Data Fill Rate").
//     Broader access than the CEO-only analytics (managers see own branch).
export const getDataFill = async (req, res) => {
    try {
        const showroomPagination = parseNamedPagination(req, 'showroom');
        const rsoPagination = parseNamedPagination(req, 'rso');
        ok(res, await dataFill.overview({
            user: req.user,
            ...parseRange(req),
            showroomPage: showroomPagination.page,
            showroomPerPage: showroomPagination.perPage,
            rsoPage: rsoPagination.page,
            rsoPerPage: rsoPagination.perPage,
        }));
    } catch (err) { fail(res, err); }
};

// ─── GET /api/crm/customer/:uniqueCustomerId ─────────────────────────
//     uniqueCustomerId is "branch_id/customer_id" (e.g. "25/2215").
//     URL-encoded by the client — Express decodes for us.
export const getCustomer = async (req, res) => {
    try {
        const uniqueCustomerId = String(req.params.uniqueCustomerId || '').trim();
        if (!uniqueCustomerId) {
            return res.status(400).json({ message: 'uniqueCustomerId required.' });
        }
        const data = await insights.customerProfile({
            user: req.user, uniqueCustomerId,
        });
        if (!data) return res.status(404).json({ message: 'Customer not found.' });
        ok(res, data);
    } catch (err) { fail(res, err); }
};
