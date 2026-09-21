/* ───────────────────────────────────────────────────────────────────────
   Customer Reference controller — the showroom referral register.
   Mounted at /api/customer-references. Branch-scoped server-side.
   ─────────────────────────────────────────────────────────────────── */

import multer from 'multer';
import * as svc from '../services/customerReference.service.js';
import { parseSheet, rowsToCsv } from '../services/bulkImport.service.js';
import { operationalPagination } from '../utils/pagination.js';
import { sendError } from '../utils/httpError.js';

/* In-memory upload (8 MB cap) for the bulk Excel/CSV — same as org. */
export const uploader = multer({
    storage: multer.memoryStorage(),
    limits:  { fileSize: 8 * 1024 * 1024 },
});

const ok   = (res, body) => res.json(body);
/* 4xx keeps the service's message; anything internal gets fixed copy. */
const fail = (res, err) =>
    sendError(res, err, 'Customer reference request failed.', 'customer-reference controller error:');

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const safeYmd = (v) => {
    const s = String(v || '').trim();
    return s && YMD_RE.test(s) ? s : null;
};
const parseRange = (req) => ({ from: safeYmd(req.query.from), to: safeYmd(req.query.to) });

const parsePaginated = (req) => {
    const { page, perPage } = operationalPagination(req.query);
    return {
        page,
        perPage,
        q: String(req.query.q || '').trim().slice(0, 100),
    };
};

// ─── GET /api/customer-references/overview?from&to ───────────────────
export const getOverview = async (req, res) => {
    try {
        ok(res, await svc.overview({ user: req.user, ...parseRange(req) }));
    } catch (err) { fail(res, err); }
};

// ─── GET /api/customer-references?from&to&page&perPage&q&branchId&rso ─
export const getList = async (req, res) => {
    try {
        ok(res, await svc.list({
            user: req.user,
            ...parseRange(req),
            ...parsePaginated(req),
            branchId: req.query.branchId ? Number(req.query.branchId) : null,
            rso:      String(req.query.rso || '').trim().slice(0, 40),
        }));
    } catch (err) { fail(res, err); }
};

// ─── GET /api/customer-references/form-options ───────────────────────
//     Showroom + RSO dropdown lists for the in-app Add-Reference form.
export const getFormOptions = async (req, res) => {
    try {
        ok(res, await svc.formOptions({ user: req.user }));
    } catch (err) { fail(res, err); }
};

// Friendly message per DB-function error code (shown in the form toast).
const friendlyError = (receipt) => {
    const e = receipt?.error;
    const ex = receipt?.existing;
    if (e === 'duplicate_mobile') {
        const when = ex?.ref_date ? String(ex.ref_date).slice(0, 10) : '';
        const who  = ex?.rso_name || (ex?.rso_emp_code ? `RSO ${ex.rso_emp_code}` : '');
        const where = ex?.showroom ? ` · ${ex.showroom}` : '';
        const tail = (when || who) ? ` (${[when, who].filter(Boolean).join(' · ')}${where})` : '';
        return `This mobile is already a reference${tail}.`;
    }
    return {
        unknown_showroom:        'Showroom not recognised.',
        inactive_showroom:       'This showroom is closed. References can only be added for active showrooms.',
        bad_date:                'Enter a valid date.',
        missing_emp_code:        'Select the RSO.',
        missing_or_short_mobile: 'Enter a valid mobile number.',
        invalid_mobile:          'Mobile must be 10 digits starting 6–9.',
        repeated_digit:          'Same digit can’t repeat 6 times in the number.',
        /* OB-23: a placeholder or a straight run of digits (9999999999,
           1234567890) is not a number anyone can be called on. */
        placeholder_mobile:      'That is a placeholder number, not a real mobile.',
    }[e] || 'Could not save reference.';
};

// ─── POST /api/customer-references ───────────────────────────────────
//     Save one referral. Body: showroom, date, empCode, empName,
//     referrer, referredName, mobile. Returns the ingest receipt; a
//     validation failure from the DB function comes back as 400 with a
//     human message (so the form toast reads cleanly).
export const createReferral = async (req, res) => {
    try {
        const b = req.body || {};
        const receipt = await svc.createReferral({
            user: req.user,
            showroom:     b.showroom,
            date:         b.date,
            empCode:      b.empCode      ?? b.emp_code,
            empName:      b.empName      ?? b.emp_name,
            referrer:     b.referrer,
            referredName: b.referredName ?? b.referred_name,
            mobile:       b.mobile,
        });
        if (receipt && receipt.ok === false) {
            return res.status(400).json({ ...receipt, message: friendlyError(receipt) });
        }
        ok(res, receipt);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/customer-references/check-mobile?mobile= ───────────────
//     Live "already a reference?" check for the form. { exists, existing }.
export const checkMobile = async (req, res) => {
    try {
        ok(res, await svc.checkMobile({ user: req.user, mobile: req.query.mobile }));
    } catch (err) { fail(res, err); }
};

/* Bulk template columns — match the owner's existing Excel headers exactly
   so an unedited export uploads cleanly. */
const TEMPLATE_COLS = [
    { key: 'date',          header: 'Date' },
    { key: 'showroom_code', header: 'Showroom Code' },
    { key: 'emp_id',        header: 'Emp ID' },
    { key: 'emp_name',      header: 'Emp Name' },
    { key: 'referrer',      header: 'Who gave the reference?' },
    { key: 'referred_name', header: 'Referred Customer Name' },
    { key: 'mobile',        header: 'Referred Customer Mobile' },
];

// ─── GET /api/customer-references/template ───────────────────────────
export const template = (_req, res) => {
    const sample = [{
        date: '04-Jan-2026', showroom_code: 'CHK', emp_id: '190', emp_name: 'Sagar',
        referrer: 'Punit Jain', referred_name: 'Punit Jain', mobile: '9216318001',
    }];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="customer-references-template.csv"');
    res.send(rowsToCsv(sample, TEMPLATE_COLS));
};

// ─── POST /api/customer-references/bulk  (super_admin / admin) ───────
//     Multipart file → parse → ingest each row → { inserted, updated,
//     skipped, errors[], total }.
export const bulkUpload = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: 'File required.' });
        const rows = parseSheet(req.file.buffer, req.file.originalname);
        const result = await svc.bulkImport({ rows });
        ok(res, { ...result, total: rows.length });
    } catch (err) { fail(res, err); }
};
