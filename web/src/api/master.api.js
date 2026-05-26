/* ───────────────────────────────────────────────────────────────────────
   Master reference API client — wraps /api/master endpoints exposing
   the canonical main-category + product-name lists used across vendor
   forms, catalog browse filters, and bulk-upload validation.
   ─────────────────────────────────────────────────────────────────── */

import { api } from './client.js';

export const masterApi = {
    /** GET /api/master/main-categories → [{ slug, label }, …] */
    listMainCategories: () =>
        api.get('/master/main-categories').then((r) => r.data),

    /** GET /api/master/product-names?main_category=… → ['NAME', …] */
    listProductNames: (mainCategory) =>
        api
            .get(`/master/product-names?main_category=${encodeURIComponent(mainCategory)}`)
            .then((r) => r.data),

    /** GET /api/master/product-names/all → { slug: ['NAME', …], … } */
    listAllProductNames: () =>
        api.get('/master/product-names/all').then((r) => r.data),
};

export default masterApi;
