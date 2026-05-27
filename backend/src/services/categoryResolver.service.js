/* ───────────────────────────────────────────────────────────────────────
   Category Resolver — single source of truth for `_main_category`.

   Before this file existed, sales and stock pipelines had DIFFERENT
   resolvers even though both produced the same 4 canonical slugs:

       gold-plain | diamond-jewellery | pjws | others

   - salesStorage used a hardcoded MASTERCAT_MAP (UPPER → slug).
   - stockStorage used the `core.categories` table + a fuzzy regex.

   Two code paths → two ways to silently disagree. This module unifies
   them. Both pipelines should call `resolveMainCategory()` (async, with
   DB lookup) or `slugifyMain()` (sync, no DB) and get the SAME answer
   for the SAME input — every time.

   Resolution order (first match wins):
     1. Exact match in `core.categories` (5-min TTL cache)
     2. Hardcoded MASTERCAT_MAP                 (mastercat short labels)
     3. MAIN_CATEGORY_ALIASES from norm.service (slug + spaced variants)
     4. Fuzzy regex on keywords (gold/diamond/pjws/precious jewel)
     5. Default to 'others' — we NEVER return NULL.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';

/* The 4 canonical slugs every downstream view filters on. Anything
   else is a bug — keep this list exported so callers can validate. */
export const CANONICAL_MAIN_CATEGORIES = Object.freeze([
    'gold-plain',
    'diamond-jewellery',
    'pjws',
    'others',
]);

/* ─── Hardcoded master-category map ─────────────────────────────────
   Copied verbatim from salesStorage.service.js (lines 88-97). Keys are
   the short MASTERCAT labels the upstream MSSQL SP emits — they don't
   appear in core.categories so the table lookup misses them. Keep both
   in sync if either changes. */
const MASTERCAT_MAP = {
    'GOLD PLAIN':        'gold-plain',
    'GOLD':              'gold-plain',
    'DIAMOND':           'diamond-jewellery',
    'DIAMOND JEWELLERY': 'diamond-jewellery',
    'DIAMOND JEWELRY':   'diamond-jewellery',
    'PJWS':              'pjws',
    'OTHERS':            'others',
    'OTHER':             'others',
};

/* ─── Slug / spaced aliases ─────────────────────────────────────────
   Mirrors norm.service.js MAIN_CATEGORY_ALIASES. We import a local
   copy (instead of re-exporting from norm.service) so this file has
   ZERO upstream dependencies on a service that itself does heavy DB
   work — keeps the resolver cheap to call from anywhere. If you change
   one, change the other.

   Both `raw` (lowercased, hyphens kept) and `spaced` (hyphens/under-
   scores → spaces) lookups are attempted by `slugifyMain`. */
const MAIN_CATEGORY_ALIASES = {
    'gold plain':         'gold-plain',
    'gold-plain':         'gold-plain',
    goldplain:            'gold-plain',
    gold:                 'gold-plain',
    diamond:              'diamond-jewellery',
    'diamond jewellery':  'diamond-jewellery',
    'diamond jewelry':    'diamond-jewellery',
    'diamond-jewellery':  'diamond-jewellery',
    'diamond-jewelry':    'diamond-jewellery',
    pjws:                 'pjws',
    'precious jewellery': 'pjws',
    'precious jewelry':   'pjws',
    other:                'others',
    others:               'others',
};

/* ─── core.categories cache ─────────────────────────────────────────
   Tiny module-level Map; refreshed lazily every 5 min so newly added
   rows in core.categories surface without a backend restart. Same TTL
   policy as the per-service helper caches in salesStorage / norm. */
const CATEGORY_TTL_MS = 5 * 60 * 1000;
let categoryCache = new Map();   // UPPER(category_name) → main_category slug
let categoryLoadedAt = 0;

const loadCategoryCache = async (force = false) => {
    if (!force && categoryLoadedAt && (Date.now() - categoryLoadedAt) < CATEGORY_TTL_MS) {
        return categoryCache;
    }
    try {
        const { rows } = await pool.query(
            'SELECT category_name, main_category FROM core.categories',
        );
        const next = new Map();
        for (const r of rows) {
            if (r.category_name && r.main_category) {
                next.set(String(r.category_name).toUpperCase().trim(), String(r.main_category));
            }
        }
        categoryCache = next;
        categoryLoadedAt = Date.now();
    } catch (err) {
        /* DB unavailable — keep using the last good snapshot if we have
           one, otherwise return empty. The downstream MAP + alias +
           fuzzy fallbacks still produce a valid slug. */
        console.warn('[category-resolver] core.categories load failed:', err.message);
    }
    return categoryCache;
};

/** Force-clear the cache. Call after any insert/update on
 *  `core.categories` so the next resolveMainCategory() sees the change
 *  without waiting for the 5-min TTL. */
export const invalidateCategoryCache = () => {
    categoryCache = new Map();
    categoryLoadedAt = 0;
};

/* ─── Fuzzy keyword fallback ────────────────────────────────────────
   Same rules as stockStorage.fuzzyMain + the SQL CASE block in
   relinkStockHelpers. Returns one of the 4 slugs or null if no keyword
   hits — the caller then falls through to the default. */
const fuzzyMain = (category) => {
    if (!category) return null;
    const u = String(category).toUpperCase();
    if (u.includes('GOLD PLAIN') || u.includes('PLAIN GOLD')) return 'gold-plain';
    if (u.includes('DIAMOND'))                                return 'diamond-jewellery';
    if (u.includes('PJWS') || u.includes('PRECIOUS JEWEL'))   return 'pjws';
    return null;
};

/* ─── Normalise input → upper/trim/collapse-whitespace ──────────────
   The same `raw` string can show up with stray spaces, mixed case, or
   tabs between words. Canonicalise once so all lookups see the same
   shape. */
const normaliseInput = (raw) => {
    if (raw === null || raw === undefined) return '';
    return String(raw).trim().replace(/\s+/g, ' ').toUpperCase();
};

/**
 * Sync helper — steps b + c + e only (no DB lookup).
 * Use this from code paths that can't (or shouldn't) await, e.g.:
 *   - bulk row mapping where the DB cache is already primed elsewhere
 *   - unit tests / scripts that don't have a live pool
 *   - hot-loop coercion inside a single INSERT batch
 *
 * Guarantee: NEVER returns null. Unknown input → 'others'.
 *
 * @param {string|null|undefined} rawCategory
 * @returns {'gold-plain'|'diamond-jewellery'|'pjws'|'others'}
 */
export const slugifyMain = (rawCategory) => {
    const upper = normaliseInput(rawCategory);
    if (!upper) return 'others';

    // (b) hardcoded MASTERCAT_MAP
    if (MASTERCAT_MAP[upper]) return MASTERCAT_MAP[upper];

    // (c) MAIN_CATEGORY_ALIASES — try lowercased raw, then space-flattened
    const lower  = upper.toLowerCase();
    const spaced = lower.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (MAIN_CATEGORY_ALIASES[lower])  return MAIN_CATEGORY_ALIASES[lower];
    if (MAIN_CATEGORY_ALIASES[spaced]) return MAIN_CATEGORY_ALIASES[spaced];

    // (e) default — caller-visible fallback handled by resolveMainCategory
    return 'others';
};

/**
 * Async unified resolver. Resolves `rawCategory` → one of the 4
 * canonical slugs by checking, in order:
 *
 *   a) Exact match in core.categories (cached 5 min)
 *   b) Hardcoded MASTERCAT_MAP
 *   c) MAIN_CATEGORY_ALIASES (slug + spaced)
 *   d) Fuzzy regex keywords (gold/diamond/pjws/precious)
 *   e) Default 'others'
 *
 * @param {string|null|undefined} rawCategory
 * @param {{fallbackToFuzzy?: boolean}} [opts]
 *   fallbackToFuzzy=false skips step (d) — useful when the caller
 *   wants ONLY explicit matches and prefers to mark unknowns as
 *   'others' for downstream review.
 * @returns {Promise<'gold-plain'|'diamond-jewellery'|'pjws'|'others'>}
 */
export const resolveMainCategory = async (rawCategory, { fallbackToFuzzy = true } = {}) => {
    const upper = normaliseInput(rawCategory);
    if (!upper) return 'others';

    // (a) DB lookup — exact match in core.categories
    const cache = await loadCategoryCache();
    if (cache.has(upper)) return cache.get(upper);

    // (b) MASTERCAT_MAP
    if (MASTERCAT_MAP[upper]) return MASTERCAT_MAP[upper];

    // (c) MAIN_CATEGORY_ALIASES
    const lower  = upper.toLowerCase();
    const spaced = lower.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (MAIN_CATEGORY_ALIASES[lower])  return MAIN_CATEGORY_ALIASES[lower];
    if (MAIN_CATEGORY_ALIASES[spaced]) return MAIN_CATEGORY_ALIASES[spaced];

    // (d) fuzzy regex — log when this fires so we can spot drift
    if (fallbackToFuzzy) {
        const fuzzy = fuzzyMain(upper);
        if (fuzzy) {
            console.warn(`[category-resolver] fuzzy fallback: "${rawCategory}" → "${fuzzy}"`);
            return fuzzy;
        }
    }

    // (e) final fallback — never NULL
    return 'others';
};

export default resolveMainCategory;
