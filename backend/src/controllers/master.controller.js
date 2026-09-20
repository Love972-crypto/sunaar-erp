/* ───────────────────────────────────────────────────────────────────────
   Master controller — exposes canonical reference data (main categories,
   product names) sourced from masterProductNames.service.

   Mounted at /api/master. All routes require auth (any logged-in role —
   vendors need access for their create-product dropdowns).
   ─────────────────────────────────────────────────────────────────── */

import * as svc from '../services/masterProductNames.service.js';
import { sendError } from '../utils/httpError.js';

/* 4xx keeps the service's message; anything internal gets fixed copy. */
const fail = (res, err) =>
    sendError(res, err, 'Master reference data request failed.', 'master controller error:');

/* GET /api/master/main-categories */
export const getMainCategories = (_req, res) => {
    try {
        res.json(svc.listMainCategories());
    } catch (err) { fail(res, err); }
};

/* GET /api/master/product-names?main_category=diamond-jewellery */
export const getProductNames = async (req, res) => {
    try {
        const slug = String(req.query.main_category || '').trim();
        if (!slug) {
            return res.status(400).json({ message: 'main_category query param required.' });
        }
        const names = await svc.listProductNames(slug);
        res.json(names);
    } catch (err) { fail(res, err); }
};

/* GET /api/master/product-names/all
   Returns { [slug]: [names...] } for prefetching the whole map. */
export const getAllProductNames = async (_req, res) => {
    try {
        const map = await svc.listAllProductNames();
        res.json(map);
    } catch (err) { fail(res, err); }
};
