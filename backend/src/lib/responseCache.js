/* ───────────────────────────────────────────────────────────────────────
   responseCache — tiny in-memory TTL cache for heavy analytics READ
   endpoints (dashboard pulse, insights, branch-trend, targets dashboard…).

   Same shape as services/masterProductNames.service.js (Map<key,{data,
   expires}>) generalised into a withCache() wrapper, plus in-flight
   coalescing (mirrors the requestSyncLocks pattern in sales.service.js)
   so a burst of identical requests runs the producer only once.

   • Process-local. Single pm2 process per deploy (see memory: VPS runs one
     `sunaar-erp-api`), so a shared store across the app is enough — no Redis,
     no new dependency.
   • TTL only. With a ~60s TTL the 10-min intraday cron / live-refresh heals
     any staleness well inside the window, so no explicit invalidation is
     needed. bustNamespace() is exposed for the rare manual-sync case.

   ── SECURITY ────────────────────────────────────────────────────────────
   Most analytics is branch/role scoped (see branchScope in
   salesInsights.service.js). Callers MUST fold the caller's scope into the
   key via scopeKey(req.user); otherwise a branch-scoped user could be served
   another scope's payload. scopeKey() is the single source of truth for that.
   ─────────────────────────────────────────────────────────────────────── */

/** Default TTL for analytics responses. Env override; set to 0 to disable
 *  the cache entirely (kill-switch — withCache then just runs the producer). */
export const ANALYTICS_TTL_MS = Math.max(0, Number(process.env.ANALYTICS_CACHE_TTL_MS ?? 60_000));

/** Hard cap on stored entries. Key space = scopes × params, realistically a
 *  few hundred; this is a runaway backstop, not an expected ceiling. */
const MAX_ENTRIES = Math.max(50, Number(process.env.ANALYTICS_CACHE_MAX_ENTRIES ?? 500));

const store = new Map(); // key -> { data, expires }  |  { pending: Promise }

/**
 * RBAC scope fragment for a cache key. Encodes exactly what branchScope()
 * keys off: role, the branch_ids set (sorted so [2,1]===[1,2]), and the
 * numeric emp code (only meaningful for the 'user' role, included always so
 * the formula is uniform). admin/super_admin collapse to "role||" — they see
 * everything, so no branch/emp dimension.
 */
export const scopeKey = (user) => {
    const role = user?.role || 'anon';
    /* admin / super_admin see ALL data (branchScope applies no filter for
       them), so the role ALONE is a complete, collision-free scope key —
       and lets every admin share one cache entry. */
    if (role === 'super_admin' || role === 'admin') return role;
    /* Non-admins are branch-scoped (and 'user' also emp-scoped). Use the
       FULL emp_code (not just its digits) so two distinct RSOs can never
       collide on the same cache entry; drop non-positive branch ids. */
    const ids = Array.isArray(user?.branch_ids)
        ? user.branch_ids.map(Number).filter((n) => n > 0).sort((a, b) => a - b).join(',')
        : '';
    const emp = String(user?.emp_code ?? '').trim().toLowerCase();
    return `${role}|${ids}|${emp}`;
};

const evictIfNeeded = () => {
    if (store.size <= MAX_ENTRIES) return;
    const now = Date.now();
    for (const [k, v] of store) {
        if (v.expires && now > v.expires) store.delete(k);
    }
    if (store.size <= MAX_ENTRIES) return;
    /* Still over after dropping expired → shed the oldest ~20% by expiry. */
    const drop = Math.ceil(store.size * 0.2);
    const oldest = [...store.entries()]
        .filter(([, v]) => v.expires)               // never evict in-flight entries
        .sort((a, b) => a[1].expires - b[1].expires)
        .slice(0, drop);
    for (const [k] of oldest) store.delete(k);
};

const buildKey = (namespace, keyParts) =>
    `${namespace}::${keyParts.map((p) => (p == null ? '' : String(p))).join('|')}`;

/**
 * Return the cached value for (namespace, keyParts) or run producer() and
 * cache its resolved value for ttlMs. Concurrent misses for the same key
 * coalesce onto a single producer() call. A rejected producer() is NOT
 * cached — the next caller retries.
 *
 * @param {string}   namespace  logical group, e.g. 'sales:pulse'
 * @param {Array}    keyParts   serialisable parts; FIRST should be scopeKey(user)
 * @param {number}   ttlMs      time-to-live; <=0 disables caching for this call
 * @param {Function} producer   () => Promise<data>
 */
export const withCache = (namespace, keyParts, ttlMs, producer) => {
    if (!ttlMs || ttlMs <= 0) return Promise.resolve().then(producer); // kill-switch

    const key = buildKey(namespace, keyParts);
    const hit = store.get(key);
    if (hit) {
        if (hit.pending) return hit.pending;                 // in-flight → coalesce
        if (Date.now() < hit.expires) return Promise.resolve(hit.data); // fresh
        store.delete(key);                                   // stale → drop & refetch
    }

    /* Mark in-flight synchronously (before producer runs) so concurrent
       callers in the same tick coalesce onto this promise. */
    const pending = Promise.resolve()
        .then(producer)
        .then((data) => {
            store.set(key, { data, expires: Date.now() + ttlMs });
            evictIfNeeded();
            return data;
        })
        .catch((err) => {
            store.delete(key);   // don't cache failures
            throw err;
        });
    store.set(key, { pending });
    return pending;
};

/** Drop every entry under a namespace (e.g. after an admin manual re-sync). */
export const bustNamespace = (namespace) => {
    const prefix = `${namespace}::`;
    let n = 0;
    for (const k of store.keys()) {
        if (k.startsWith(prefix)) { store.delete(k); n += 1; }
    }
    return n;
};

/** Clear the whole cache. */
export const clearCache = () => { store.clear(); };

/** Lightweight stats for an admin debug endpoint. */
export const cacheStats = () => ({
    ttlMs: ANALYTICS_TTL_MS,
    size: store.size,
    namespaces: [...new Set([...store.keys()].map((k) => k.split('::')[0]))].sort(),
});
