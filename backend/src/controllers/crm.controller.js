/* ───────────────────────────────────────────────────────────────────────
   CRM controller — customer-level analytics endpoints.
   Mounted at /api/crm. Branch-scoped server-side for non-admin users.
   See docs/CONNECTION_AND_CONVERSION.md for locked definitions.
   ─────────────────────────────────────────────────────────────────── */

import * as insights from '../services/crmInsights.service.js';
import * as dataFill from '../services/crmDataFill.service.js';
import * as customers from '../services/crmCustomer.service.js';
import * as customerMis from '../services/crmCustomerMis.service.js';
import * as links from '../services/crmLinkOverrides.service.js';
import { exportPagination, exportRequested, operationalPagination } from '../utils/pagination.js';

const ok   = (res, body) => res.json(body);
const fail = (res, err, status = 500) => {
    console.error('crm controller error:', err.message);
    res.status(err.status || status)
       .json({ message: (err.status && err.status < 500) ? err.message : 'CRM analytics request failed. Try again.' });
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

// ─── GET /api/crm/customer/:uniqueCustomerId?from&to ─────────────────
//     uniqueCustomerId is "branch_id/customer_id" (e.g. "25/2215").
//     URL-encoded by the client — Express decodes for us. Optional from/to
//     (YYYY-MM-DD, both or neither) add the selected-period figures; the
//     service validates them and answers 400 for an invalid period.
export const getCustomer = async (req, res) => {
    try {
        const uniqueCustomerId = String(req.params.uniqueCustomerId || '').trim();
        if (!uniqueCustomerId) {
            return res.status(400).json({ message: 'uniqueCustomerId required.' });
        }
        const data = await insights.customerProfile({
            user: req.user, uniqueCustomerId, from: req.query.from, to: req.query.to,
        });
        if (!data) return res.status(404).json({ message: customers.CUSTOMER_OUT_OF_SCOPE_MESSAGE });
        // U202: the summary above applies current manual links when the link storage exists;
        // label its basis and count the corrections it includes (source links only without it).
        ok(res, { ...data, summary_link_basis: await links.profileSummaryLinkBasis(uniqueCustomerId) });
    } catch (err) { fail(res, err); }
};

// ─── GET /api/crm/customers/bill?customerId&billId ───────────────────
//     One linked bill: sale lines, payment documents, status, reconciliation.
export const getCustomerBill = async (req, res) => {
    try {
        ok(res, await customers.customerBill({
            user: req.user, uniqueCustomerId: req.query.customerId, billId: req.query.billId,
        }));
    } catch (err) { fail(res, err); }
};

// ─── GET /api/crm/customers?q&branchIds&ownerEmpCode&cohort&inactivity
//     &kittyStatus&callback&outcome&occasion&sort&dir&page&export ──────
//     Every filter and sort value is whitelisted in the service (400
//     otherwise, before any query). branchId is the legacy single showroom.
//
//     Export (GAP-15, owner decision 20-Sep-2026 batch 14: "add a Download
//     button" to the directory). The file is built in the browser from THIS
//     route, so export rights ARE view rights: the route guard
//     (CUSTOMER_PROFILE_ROLES) and the server-side contact masking on these
//     rows are the export's guard too, and no new route or export-policy
//     dataset is needed. ?export=1 asks for the bounded export page
//     (exportPagination) instead of the screen's fixed 15, so a filtered
//     segment does not cost one request per fifteen customers; the screen
//     path is untouched.
export const getCustomerDirectory = async (req, res) => {
    try {
        const { q, page } = parsePaginated(req);
        const exporting = exportRequested(req.query.export);
        const paging = exporting ? exportPagination({ page: req.query.page, perPage: req.query.perPage }) : null;
        ok(res, await customers.directory({
            user: req.user, q,
            page: exporting ? paging.page : page,
            ...(exporting ? { export: true, perPage: paging.perPage } : {}),
            branchIds: req.query.branchIds, branchId: req.query.branchId,
            ownerEmpCode: req.query.ownerEmpCode,
            cohort: req.query.cohort, inactivity: req.query.inactivity, kittyStatus: req.query.kittyStatus,
            callback: req.query.callback, outcome: req.query.outcome, occasion: req.query.occasion,
            sort: req.query.sort, dir: req.query.dir,
        }));
    } catch (err) { fail(res, err); }
};

// ─── GET /api/crm/customers/coverage?branchIds ───────────────────────
//     Read-only link coverage counts per active roster showroom.
export const getCustomerCoverage = async (req, res) => {
    try { ok(res, await customers.customerCoverage({ user: req.user, branchIds: req.query.branchIds })); }
    catch (err) { fail(res, err); }
};

export const getCustomerDirectoryOptions = async (req, res) => {
    try { ok(res, await customers.directoryOptions({ user: req.user })); }
    catch (err) { fail(res, err); }
};

export const getCustomerRecords = async (req, res) => {
    try {
        ok(res, await customers.relatedRecords({
            user: req.user, uniqueCustomerId: req.query.customerId,
            section: req.query.section, ...parsePaginated(req),
        }));
    } catch (err) { fail(res, err); }
};

export const getCustomerMis = async (req, res) => {
    try { ok(res, await customerMis.customerMis({ ...req.query, user: req.user })); }
    catch (err) { fail(res, err); }
};

export const getCustomerMisBills = async (req, res) => {
    try { ok(res, await customerMis.customerMisBills({ ...req.query, user: req.user })); }
    catch (err) { fail(res, err); }
};

/* A breakdown source that is not installed (the Kitty tables, the bill-net
   matview) is a configuration gap, not a server fault. Answer 503 with a plain
   message so the section can say "unavailable" instead of rendering zeros. */
const MISSING_RELATION = new Set(['42P01', '42703']);
const misFail = (res, err) => (MISSING_RELATION.has(err.code)
    ? res.status(503).json({ message: 'That customer MIS source is not configured yet.' })
    : fail(res, err));

// ─── GET /api/crm/customer-mis/breakdown?dimension&from&to&branchIds&… ──
//     dimension: category | payment_mode | salesperson | showroom, or all
//     (U215): every breakdown from one read-only snapshot, under breakdowns.
export const getCustomerMisBreakdown = async (req, res) => {
    try { ok(res, await customerMis.customerMisBreakdown({ ...req.query, user: req.user })); }
    catch (err) { misFail(res, err); }
};

// ─── GET /api/crm/customer-mis/kitty?from&to&branchIds ──────────────────
export const getCustomerMisKitty = async (req, res) => {
    try { ok(res, await customerMis.customerMisKitty({ ...req.query, user: req.user })); }
    catch (err) { misFail(res, err); }
};

// ─── GET /api/crm/customer-mis/unlinked-bills?from&to&branchIds&page ────
//     The records behind the unlinked / ambiguous reconciliation row.
export const getCustomerMisUnlinkedBills = async (req, res) => {
    try { ok(res, await customerMis.customerMisUnlinkedBills({ ...req.query, user: req.user })); }
    catch (err) { misFail(res, err); }
};

/* ─── Manual bill and Kitty account links (W10-02) ──────────────────────
   4xx bodies carry the service message plus `code` (request_key_reused,
   link_unchanged, customer_other_showroom, …) and `field`, so the drawer can
   say what blocked the change. A database without the approved override
   migration answers 503 with a plain message, never a 500. */
const OVERRIDES_NOT_CONFIGURED = 'Customer link corrections are not configured yet. Ask an administrator to apply the approved link override migration.';
const clientBody = (err) => ({
    message: err.message,
    ...(err.errorCode ? { code: err.errorCode } : {}),
    ...(err.field ? { field: err.field } : {}),
});
const linkFail = (res, err) => {
    if (links.isMissingLinkOverrides(err)) {
        return res.status(503).json({ message: OVERRIDES_NOT_CONFIGURED, code: 'link_overrides_not_configured' });
    }
    if (MISSING_RELATION.has(err.code)) return res.status(503).json({ message: 'A customer link source is not configured yet.' });
    if (err.status && err.status < 500) return res.status(err.status).json(clientBody(err));
    return fail(res, err);
};

// ─── GET /api/crm/customers/link-review?type&state&reason&branchIds&q&page ──
//     Records to review: ambiguous, blank or unknown customer IDs, unmatched
//     Kitty accounts, and every record with a current override. Fixed 15.
export const getCustomerLinkReview = async (req, res) => {
    try {
        ok(res, await links.linkReview({
            user: req.user, type: req.query.type, state: req.query.state, reason: req.query.reason,
            branchIds: req.query.branchIds, q: req.query.q, page: req.query.page,
        }));
    } catch (err) { linkFail(res, err); }
};

// ─── GET /api/crm/customers/link-history?type&key&page ───────────────────
//     Every link and unlink of one bill or Kitty account, newest first.
export const getCustomerLinkHistory = async (req, res) => {
    try {
        ok(res, await links.linkHistory({ user: req.user, type: req.query.type, key: req.query.key, page: req.query.page }));
    } catch (err) { linkFail(res, err); }
};

// ─── POST /api/crm/customers/links ──────────────────────────────────────
//     { entityType, entityKey, action: link|unlink, customerId (link only),
//       reason, requestKey }. 201 for a new change, 200 for a replay.
export const postCustomerLink = async (req, res) => {
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const result = await links.changeLink({
            user: req.user, entityType: body.entityType, entityKey: body.entityKey, action: body.action,
            customerId: body.customerId, reason: body.reason, requestKey: body.requestKey,
        });
        res.status(result.replayed ? 200 : 201).json(result);
    } catch (err) { linkFail(res, err); }
};

// ─── PATCH /api/crm/customers/whatsapp-consent ──────────────────
//     { customerId, next: no | assumed_yes, reason }. OB-19: WhatsApp consent
//     is ASSUMED YES, so the only thing this records is a customer who
//     objected, and putting it back to the assumption needs branch_manager or
//     above. Audited exactly like do-not-contact.
export const patchCustomerWhatsappConsent = async (req, res) => {
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        ok(res, await customers.changeCustomerWhatsappConsent({
            user: req.user, customerId: body.customerId, next: body.next, reason: body.reason,
        }));
    } catch (err) {
        if (err.status && err.status < 500) return res.status(err.status).json(clientBody(err));
        return fail(res, err);
    }
};

// ─── PATCH /api/crm/customers/contact-restriction ───────────────────────
//     { customerId, next: do_not_contact | do_not_call | allowed, reason }.
//     A customer-level do-not-contact change with no follow-up task (W9-02).
export const patchCustomerContactRestriction = async (req, res) => {
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        ok(res, await customers.changeCustomerContactRestriction({
            user: req.user, customerId: body.customerId, next: body.next, reason: body.reason,
        }));
    } catch (err) {
        if (err.status && err.status < 500) return res.status(err.status).json(clientBody(err));
        return fail(res, err);
    }
};
