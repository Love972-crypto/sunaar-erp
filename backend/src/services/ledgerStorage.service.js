/* ───────────────────────────────────────────────────────────────────────
   Ledger storage — the heart of the Daily Stock Movement Ledger.

   Implements the 6-step diff algorithm from
   docs/DAILY_STOCK_LEDGER_RULEBOOK.md §4:

       STEP 1  Load YESTERDAY_TAGS  = snap(D)        — opening of day D
       STEP 2  Load TODAY_TAGS      = snap(D+1)      — closing of day D
       STEP 3  Load TODAY_SALES     = sales WHERE sale_date = D
       STEP 4  Set operations → tag_movement_events
       STEP 5  Roll up per (_branch_id, main_category) → daily_stock_ledger
       STEP 6  Reconcile + parity check (cross-branch transfer SUMs match)

   Public API:
     - computeLedgerForDate(ledgerDate, { source = 'manual' } = {})
                                  Pre-flight → diff → upsert → recon.
                                  Idempotent: ON CONFLICT updates every column.

   Mirrors the style of `salesStorage.service.js`:
     - sync_log row OPENED + CLOSED outside the main transaction (audit
       failures don't roll back data; data failures don't lose the audit
       trail).
     - Main work in pool.connect → BEGIN → COMMIT.
     - branch_day_sync refreshed atomically INSIDE the same transaction.
     - 500-row batched INSERTs for tag_movement_events.

   Convention (LOCK FOREVER, per rulebook §4):
       snapshot_date = D represents the OPENING of trading day D.
       Therefore:  open  = snap(D)
                   close = snap(D+1)
                   txns  = WHERE sale_date = D
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';

/* ─── Constants ────────────────────────────────────────────────────── */

const EVENT_BATCH_ROWS = 500;

const CANONICAL_CATS = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];

/* Key separators.  Both must be characters that cannot appear in any
 * legitimate input.  `|` is safe for our (branchId, cat) keys because
 * branch IDs are integers and category slugs are lower-case letters +
 * hyphens.  `||` doubles up so a bare `|` inside a tag id (theoretical)
 * still can't collide with a (tag, branchId) key. */
const KEY_SEP    = '||';
const BC_SEP     = '|';

const tagBranchKey = (tag, branchId) => `${tag}${KEY_SEP}${branchId}`;
const bcKey        = (branchId, cat) => `${branchId}${BC_SEP}${cat}`;
const splitBcKey   = (key) => {
    const idx = key.indexOf(BC_SEP);
    if (idx < 0) return [NaN, ''];
    return [Number(key.slice(0, idx)), key.slice(idx + BC_SEP.length)];
};

const EVENT_COLUMNS = [
    'event_date',
    '_tag_id',
    'event_type',
    'from_branch_id',
    'to_branch_id',
    'main_category',
    'net_weight',
    'carat',
    'value',
    'source',
    'confidence',
    'notes',
];
const EVENT_PER_ROW = EVENT_COLUMNS.length;

/* ─── Tiny helpers ─────────────────────────────────────────────────── */

const nextDayYMD = (ymd) => {
    const [y, m, d] = String(ymd).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d) + 24 * 60 * 60 * 1000);
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};

const monthKey = (ymd) => {
    const [y, m] = String(ymd).split('-');
    return `${y}-${m}`;
};

const toNumOrZero = (v) => {
    if (v === null || v === undefined || v === '') return 0;
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};

const buildEventValuesSql = (rowCount, startParam = 1) => {
    const groups = [];
    let p = startParam;
    for (let i = 0; i < rowCount; i++) {
        const cells = [];
        for (let c = 0; c < EVENT_PER_ROW; c++) cells.push('$' + (p++));
        groups.push('(' + cells.join(', ') + ')');
    }
    return groups.join(', ');
};

/* Resolve a raw _main_category coming off the snapshot/sales row to one
 * of the 4 canonical slugs the master rollup CHECK accepts.  Both
 * pipelines already populate _main_category via the unified resolver
 * (Phase 1), so this is a safety net only — NULL / unknown → 'others'. */
const coerceCat = (raw) => {
    if (!raw) return 'others';
    const s = String(raw).toLowerCase().trim();
    if (CANONICAL_CATS.includes(s)) return s;
    return 'others';
};

/* Does the inventory.stock_snapshots SP-derived "Stock_Value" column
 * exist?  Cached once per process — the column is added by a one-shot
 * ALTER and never removed at runtime. */
let hasStockValueColumnCache = null;
const hasStockValueColumn = async () => {
    if (hasStockValueColumnCache !== null) return hasStockValueColumnCache;
    try {
        const r = await pool.query(
            `SELECT 1 FROM information_schema.columns
              WHERE table_schema='inventory'
                AND table_name='stock_snapshots'
                AND column_name='Stock_Value'
              LIMIT 1`,
        );
        hasStockValueColumnCache = r.rowCount > 0;
    } catch {
        hasStockValueColumnCache = false;
    }
    return hasStockValueColumnCache;
};

/* ─── Pre-flight ───────────────────────────────────────────────────── */

/**
 * Verify the upstream pipelines are ready BEFORE we touch any ledger
 * row.  Refuses cleanly with { skipped: true, reason } instead of
 * partially-writing — the cron driver (C2) re-runs us once the upstream
 * gates clear.
 *
 * Checks (all must pass):
 *   a) snap(D)   exists  in inventory.stock_snapshots — opening tags
 *   b) snap(D+1) exists  in inventory.stock_snapshots — closing tags
 *   c) sales.sync_log has status='success' for the month containing D
 *   d) Every showroom that was OPEN on D+1 (core.v_active_branches,
 *      active_since <= D+1) is present in snap(D+1). This is a soft gate:
 *      it does not refuse the run, it returns `missingBranches` so the
 *      caller logs status='partial', names them, and queues them for heal.
 */
const runPreflight = async (ledgerDate) => {
    const nextDate = nextDayYMD(ledgerDate);
    const month = monthKey(ledgerDate);

    /* (a) + (b) snapshot presence */
    const snapCounts = await pool.query(
        `SELECT
            (SELECT COUNT(*) FROM inventory.stock_snapshots WHERE snapshot_date = $1) AS open_rows,
            (SELECT COUNT(*) FROM inventory.stock_snapshots WHERE snapshot_date = $2) AS close_rows,
            (SELECT COUNT(DISTINCT _branch_id) FROM inventory.stock_snapshots
              WHERE snapshot_date = $2 AND _branch_id IS NOT NULL) AS close_branches`,
        [ledgerDate, nextDate],
    );
    const openRows     = Number(snapCounts.rows[0].open_rows)     || 0;
    const closeRows    = Number(snapCounts.rows[0].close_rows)    || 0;
    const closeBranches = Number(snapCounts.rows[0].close_branches) || 0;

    if (openRows === 0) {
        return { ok: false, reason: `snap(${ledgerDate}) missing — opening tags unavailable` };
    }
    if (closeRows === 0) {
        return { ok: false, reason: `snap(${nextDate}) missing — closing tags unavailable` };
    }

    /* (c) sales sync success for the month of D */
    const salesOk = await pool.query(
        `SELECT 1
           FROM sales.sync_log
          WHERE month_key = $1
            AND status    = 'success'
          ORDER BY started_at DESC
          LIMIT 1`,
        [month],
    );
    if (salesOk.rowCount === 0) {
        return { ok: false, reason: `sales.sync_log has no success entry for month ${month}` };
    }

    /* (d) Branch parity with the closing snapshot — still a SOFT warning
       (blocking would refuse the whole day's ledger for 7 good showrooms
       over one missing one), but it now NAMES the missing showrooms and
       hands them back so the caller can persist and queue them.

       FIX 2026-08-19: this used to compare against a bare COUNT of
       core.branches and console.warn "proceeding anyway", justified by
       "HO/BR1/BR2 placeholders from initial schema". Those placeholders are
       long gone — all 8 active rows are real showrooms — and the warning was
       exactly how N18 went unnoticed: 2026-08-14..18 each logged
       status='success', rows_written=21, with N18 absent and the screen
       printing "7 showrooms".

       Uses core.v_active_branches and its active_since floor, so a showroom
       registered but not yet open is NOT reported missing. See the Branch
       Roster Contract in AGENTS.md. */
    const { rows: expectedRows } = await pool.query(
        `SELECT v.id, v.code
           FROM core.v_active_branches v
          WHERE v.is_active = TRUE
            AND v.active_since IS NOT NULL
            AND v.active_since <= $1::date
            AND NOT EXISTS (
                SELECT 1 FROM inventory.stock_snapshots ss
                 WHERE ss._branch_id = v.id AND ss.snapshot_date = $1::date)`,
        [nextDate],
    );
    const missingBranches = expectedRows.map((r) => ({ id: r.id, code: r.code }));
    if (missingBranches.length) {
        console.warn(
            `[ledger-preflight] ${nextDate}: closing snapshot is missing `
            + `${missingBranches.map((b) => b.code).join(', ')} `
            + `(${closeBranches} branches present) — building the rest, and `
            + `recording the shortfall so it is visible on Sync Health.`,
        );
    }

    /* Returned, not just logged: a "success" that quietly omitted a
       showroom is the bug this whole audit came from. */
    return { ok: true, missingBranches };
};

/* ─── Snapshot loader ──────────────────────────────────────────────── */

/**
 * Load one snapshot date into JS Maps suitable for set-diff arithmetic.
 *
 * Returns:
 *   byTagBranch : Map<`${_tag_id}||${_branch_id}`, row>      — same-branch diff key
 *   byTagGlobal : Map<_tag_id, Set<_branch_id>>              — cross-branch transfer detection
 */
const loadSnapshot = async (snapshotDate) => {
    const hasVal = await hasStockValueColumn();
    const valExpr = hasVal
        ? `COALESCE(NULLIF(TRIM("Stock_Value"::text), '')::numeric, 0)`
        : `0::numeric`;

    const { rows } = await pool.query(
        `SELECT _tag_id,
                _branch_id,
                _main_category,
                COALESCE(NULLIF(TRIM("NW"::text),    ''), '0')::numeric    AS net_weight,
                COALESCE(NULLIF(TRIM("Carat"::text), ''), '0')::numeric    AS carat,
                ${valExpr}                                                  AS value
           FROM inventory.stock_snapshots
          WHERE snapshot_date = $1
            AND _tag_id    IS NOT NULL
            AND _branch_id IS NOT NULL`,
        [snapshotDate],
    );

    const byTagBranch = new Map();
    const byTagGlobal = new Map();
    for (const r of rows) {
        const tag      = String(r._tag_id).toUpperCase().trim();
        const branchId = Number(r._branch_id);
        if (!tag || !Number.isFinite(branchId)) continue;
        const cat      = coerceCat(r._main_category);
        const row      = {
            _tag_id:       tag,
            _branch_id:    branchId,
            main_category: cat,
            net_weight:    toNumOrZero(r.net_weight),
            carat:         toNumOrZero(r.carat),
            value:         toNumOrZero(r.value),
        };
        byTagBranch.set(tagBranchKey(tag, branchId), row);
        let set = byTagGlobal.get(tag);
        if (!set) { set = new Set(); byTagGlobal.set(tag, set); }
        set.add(branchId);
    }
    return { byTagBranch, byTagGlobal };
};

/* ─── Sales loader ─────────────────────────────────────────────────── */

/**
 * Load today's sales rows, split into S (sale, qty=+1) and R (return,
 * qty=-1), keyed for fast tag-branch lookup.
 *
 * The PK on sales.transactions is (sale_date, code, invno, tagid, qty)
 * so the same tagid CAN appear multiple times with the same qty across
 * different invoices.  We collapse to the FIRST hit per (tag, branch)
 * for diff purposes. Physical movement counts come from matched tags,
 * not from the number of invoice rows for those tags.
 */
const loadSales = async (ledgerDate) => {
    const { rows } = await pool.query(
        `SELECT UPPER(TRIM(tagid))                                    AS _tag_id,
                _branch_id,
                _main_category,
                qty,
                COALESCE(nw, 0)::numeric                              AS net_weight,
                COALESCE(dmdwt, 0)::numeric                           AS carat,
                COALESCE(finalsalepricewithtax, 0)::numeric           AS value,
                COALESCE(age_in_ho, 0)::int                           AS age_in_ho
           FROM sales.transactions
          WHERE sale_date  = $1
            AND tagid     IS NOT NULL
            AND TRIM(tagid) <> ''
            AND _branch_id IS NOT NULL`,
        [ledgerDate],
    );

    const sByTagBranch = new Map();   // qty=1  matched same-branch sale
    const rByTagBranch = new Map();   // qty=-1 customer return
    const sByTagAny    = new Map();   // tag → first qty=1 row regardless of branch
    const churnSeenTags    = new Map();   // tag → {branch, cat, weight, carat, value, age_in_ho}

    for (const r of rows) {
        const tag      = r._tag_id;
        const branchId = Number(r._branch_id);
        if (!tag || !Number.isFinite(branchId)) continue;
        const cat = coerceCat(r._main_category);
        const w   = toNumOrZero(r.net_weight);
        const c   = toNumOrZero(r.carat);
        const v   = toNumOrZero(r.value);
        const row = {
            _tag_id: tag, _branch_id: branchId, main_category: cat,
            net_weight: w, carat: c, value: v,
            age_in_ho: Number(r.age_in_ho) || 0,
        };

        const key  = tagBranchKey(tag, branchId);
        if (Number(r.qty) === 1) {
            if (!sByTagBranch.has(key)) sByTagBranch.set(key, row);
            if (!sByTagAny.has(tag))    sByTagAny.set(tag, row);
            /* Churn candidate: store first qty=1 sighting; we'll filter
             * by "tag ∉ Y AND tag ∉ T" in Step 4 below. */
            if (!churnSeenTags.has(tag)) churnSeenTags.set(tag, row);
        } else if (Number(r.qty) === -1) {
            if (!rByTagBranch.has(key)) rByTagBranch.set(key, row);
        }
    }

    return {
        sByTagBranch, rByTagBranch, sByTagAny,
        churnSeenTags,
    };
};

/* ─── Set diff: build the tag_movement_events list ─────────────────── */

/**
 * Step 4 of the algorithm.  Walks the three datasets and emits one
 * event per detected movement.  Aggregates per-(branch, cat) tallies
 * for the master rollup in the same pass so we don't re-walk later.
 */
export const buildEvents = ({
    yesterday, today, sales,
}) => {
    const Y    = yesterday.byTagBranch;
    const Yg   = yesterday.byTagGlobal;
    const T    = today.byTagBranch;
    const Tg   = today.byTagGlobal;
    const S    = sales.sByTagBranch;
    const R    = sales.rByTagBranch;
    const Sany = sales.sByTagAny;
    const churnSeenTags = sales.churnSeenTags;

    const events = [];

    /* Per-(branch, cat) tallies for the master rollup.  Keyed via bcKey(). */
    const saleAgg        = new Map();    // matched-sale tally (tag was in Y at this branch)
    const returnAgg      = new Map();    // matched physical additions, one per closing tag
    const arrivalAgg     = new Map();
    const transferInAgg  = new Map();
    const transferOutAgg = new Map();
    const unknownOutAgg  = new Map();
    const churnAgg       = new Map();
    const orphanAgg      = new Map();

    const bump = (map, key, pcs, weight, carat, value) => {
        let a = map.get(key);
        if (!a) { a = { pcs: 0, weight: 0, carat: 0, value: 0 }; map.set(key, a); }
        a.pcs    += pcs;
        a.weight += weight;
        a.carat  += carat;
        a.value  += value;
    };

    /* ─── GONE_FROM_BRANCH (Y \ T, same branch) ─────────────────────
     * Priority: sale (same branch) → transfer_out (other branch today)
     *           → unknown_out (no trace anywhere). */
    for (const [key, yRow] of Y) {
        if (T.has(key)) continue;                       // still here, no movement
        const branchId = yRow._branch_id;
        const tag      = yRow._tag_id;
        const cat      = yRow.main_category;
        const bck      = bcKey(branchId, cat);
        const sameSale = S.get(key);

        if (sameSale) {
            /* Sale — only tallied here so sale_pcs matches the strict
             * rulebook definition: "qty=1 row matched to a Y-snapshot
             * tag at this branch."  Sales of tags not in Y get
             * absorbed by same_day_churn / orphan_sale below.  Weight
             * uses Y (snapshot) values so 1 tag = exactly 1 pc/wt; the
             * sales-row sale-value goes to value. */
            events.push({
                event_date:     null,                   // filled by caller
                _tag_id:        tag,
                event_type:     'sale',
                from_branch_id: branchId,
                to_branch_id:   null,
                main_category:  cat,
                net_weight:     yRow.net_weight,
                carat:          yRow.carat,
                value:          sameSale.value,
                source:         'sales_match',
                confidence:     'high',
                notes:          null,
            });
            bump(saleAgg, bck, 1, yRow.net_weight, yRow.carat, sameSale.value);
            continue;
        }

        const otherBranchesToday = Tg.get(tag);
        const wentElsewhere = otherBranchesToday
            && [...otherBranchesToday].some((bid) => bid !== branchId);
        if (wentElsewhere) {
            events.push({
                event_date:     null,
                _tag_id:        tag,
                event_type:     'transfer_out',
                from_branch_id: branchId,
                to_branch_id:   null,
                main_category:  cat,
                net_weight:     yRow.net_weight,
                carat:          yRow.carat,
                value:          null,
                source:         'snapshot_diff',
                confidence:     'high',
                notes:          null,
            });
            bump(transferOutAgg, bck, 1, yRow.net_weight, yRow.carat, 0);
            continue;
        }

        /* Disappeared entirely — RTV / lost / damaged / polishing */
        events.push({
            event_date:     null,
            _tag_id:        tag,
            event_type:     'unknown_out',
            from_branch_id: branchId,
            to_branch_id:   null,
            main_category:  cat,
            net_weight:     yRow.net_weight,
            carat:          yRow.carat,
            value:          null,
            source:         'inferred',
            confidence:     'low',
            notes:          'No sale, no return, no transfer detected',
        });
        bump(unknownOutAgg, bck, 1, yRow.net_weight, yRow.carat, 0);
    }

    /* ─── NEW_AT_BRANCH (T \ Y, same branch) ────────────────────────
     * Priority: transfer_in (was at other branch yesterday) → return
     *           (qty=-1 today same branch) → arrival. */
    for (const [key, tRow] of T) {
        if (Y.has(key)) continue;
        const branchId = tRow._branch_id;
        const tag      = tRow._tag_id;
        const cat      = tRow.main_category;
        const bck      = bcKey(branchId, cat);

        const otherBranchesYesterday = Yg.get(tag);
        const cameFromElsewhere = otherBranchesYesterday
            && [...otherBranchesYesterday].some((bid) => bid !== branchId);
        if (cameFromElsewhere) {
            const fromBranchId = [...otherBranchesYesterday]
                .find((bid) => bid !== branchId) ?? null;
            events.push({
                event_date:     null,
                _tag_id:        tag,
                event_type:     'transfer_in',
                from_branch_id: fromBranchId,
                to_branch_id:   branchId,
                main_category:  cat,
                net_weight:     tRow.net_weight,
                carat:          tRow.carat,
                value:          null,
                source:         'snapshot_diff',
                confidence:     'high',
                notes:          null,
            });
            bump(transferInAgg, bck, 1, tRow.net_weight, tRow.carat, 0);
            continue;
        }

        if (R.has(key)) {
            /* Only a returned tag newly present in closing stock adds a
             * piece. Invoice returns can be duplicated, absent from stock,
             * or use negative weights; use the closing snapshot's weight
             * and category, consistently with the movement event. */
            const ret = R.get(key);
            events.push({
                event_date:     null,
                _tag_id:        tag,
                event_type:     'return',
                from_branch_id: null,
                to_branch_id:   branchId,
                main_category:  cat,
                net_weight:     tRow.net_weight,
                carat:          tRow.carat,
                value:          ret.value,
                source:         'sales_match',
                confidence:     'high',
                notes:          null,
            });
            bump(returnAgg, bck, 1, tRow.net_weight, tRow.carat, ret.value);
            continue;
        }

        /* Fresh arrival — never seen at any branch yesterday. */
        events.push({
            event_date:     null,
            _tag_id:        tag,
            event_type:     'arrival',
            from_branch_id: null,
            to_branch_id:   branchId,
            main_category:  cat,
            net_weight:     tRow.net_weight,
            carat:          tRow.carat,
            value:          tRow.value,
            source:         'snapshot_diff',
            confidence:     'high',
            notes:          null,
        });
        bump(arrivalAgg, bck, 1, tRow.net_weight, tRow.carat, tRow.value);
    }

    /* ─── Same-day churn & orphan sale ──────────────────────────────
     * Sales where the tag was NEVER in any snapshot.  AGE_HO=0 → churn
     * (legit arrived-and-sold same day); else orphan (investigation). */
    for (const [tag, saleRow] of Sany) {
        if (Yg.has(tag) || Tg.has(tag)) continue;
        const branchId = saleRow._branch_id;
        const cat      = saleRow.main_category;
        const bck      = bcKey(branchId, cat);
        const seen     = churnSeenTags.get(tag) || saleRow;
        if (seen.age_in_ho === 0) {
            events.push({
                event_date:     null,
                _tag_id:        tag,
                event_type:     'same_day_churn',
                from_branch_id: branchId,
                to_branch_id:   branchId,
                main_category:  cat,
                net_weight:     seen.net_weight,
                carat:          seen.carat,
                value:          seen.value,
                source:         'sales_match',
                confidence:     'high',
                notes:          'AGE_HO=0 — arrived & sold same day, never in snap',
            });
            bump(churnAgg, bck, 1, seen.net_weight, seen.carat, seen.value);
        } else {
            events.push({
                event_date:     null,
                _tag_id:        tag,
                event_type:     'orphan_sale',
                from_branch_id: branchId,
                to_branch_id:   branchId,
                main_category:  cat,
                net_weight:     seen.net_weight,
                carat:          seen.carat,
                value:          seen.value,
                source:         'sales_match',
                confidence:     'low',
                notes:          `Sold (AGE_HO=${seen.age_in_ho}) but no snapshot history`,
            });
            bump(orphanAgg, bck, 1, 0, 0, 0);
        }
    }

    return {
        events,
        aggs: {
            sale:        saleAgg,
            customerReturn: returnAgg,
            arrival:     arrivalAgg,
            transferIn:  transferInAgg,
            transferOut: transferOutAgg,
            unknownOut:  unknownOutAgg,
            churn:       churnAgg,
            orphan:      orphanAgg,
        },
    };
};

/* ─── Build per-(branch, cat) open/close rollups from snap Maps ────── */

export const buildSnapAgg = (snap) => {
    const agg = new Map();
    for (const r of snap.byTagBranch.values()) {
        const key = bcKey(r._branch_id, r.main_category);
        let a = agg.get(key);
        if (!a) { a = { pcs: 0, weight: 0, carat: 0, value: 0 }; agg.set(key, a); }
        a.pcs    += 1;
        a.weight += r.net_weight;
        a.carat  += r.carat;
        a.value  += r.value;
    }
    return agg;
};

/* ─── Step 5: roll up the per-(branch, cat) ledger rows ────────────── */

export const buildLedgerRows = ({ ledgerDate, openAgg, closeAgg, eventAggs }) => {
    /* Union of all (branchId, cat) keys that appeared anywhere. */
    const keys = new Set();
    for (const k of openAgg.keys())                  keys.add(k);
    for (const k of closeAgg.keys())                 keys.add(k);
    for (const k of eventAggs.customerReturn.keys()) keys.add(k);
    for (const k of eventAggs.sale.keys())           keys.add(k);
    for (const k of eventAggs.arrival.keys())        keys.add(k);
    for (const k of eventAggs.transferIn.keys())     keys.add(k);
    for (const k of eventAggs.transferOut.keys())    keys.add(k);
    for (const k of eventAggs.unknownOut.keys())     keys.add(k);
    for (const k of eventAggs.churn.keys())          keys.add(k);
    for (const k of eventAggs.orphan.keys())         keys.add(k);

    const zero = { pcs: 0, weight: 0, carat: 0, value: 0 };
    const g = (m, k) => m.get(k) || zero;

    const rows = [];
    for (const key of keys) {
        const [branchId, cat] = splitBcKey(key);
        if (!Number.isFinite(branchId)) continue;
        if (!CANONICAL_CATS.includes(cat)) continue;

        const o   = g(openAgg, key);
        const c   = g(closeAgg, key);
        const sa  = g(eventAggs.sale, key);
        const ra  = g(eventAggs.customerReturn, key);
        const ar  = g(eventAggs.arrival, key);
        const tin = g(eventAggs.transferIn, key);
        const tou = g(eventAggs.transferOut, key);
        const uno = g(eventAggs.unknownOut, key);
        const ch  = g(eventAggs.churn, key);
        const orp = g(eventAggs.orphan, key);

        rows.push({
            ledger_date:            ledgerDate,
            _branch_id:             branchId,
            main_category:          cat,
            open_pcs:               o.pcs,
            open_net_weight:        o.weight,
            open_carat:             o.carat,
            open_value:             o.value,
            new_arrival_pcs:        ar.pcs,
            new_arrival_weight:     ar.weight,
            new_arrival_carat:      ar.carat,
            new_arrival_value:      ar.value,
            transfer_in_pcs:        tin.pcs,
            transfer_in_weight:     tin.weight,
            transfer_in_carat:      tin.carat,
            customer_return_pcs:    ra.pcs,
            customer_return_weight: ra.weight,
            customer_return_carat:  ra.carat,
            sale_pcs:               sa.pcs,
            sale_weight:            sa.weight,
            sale_carat:             sa.carat,
            sale_value:             sa.value,
            transfer_out_pcs:       tou.pcs,
            transfer_out_weight:    tou.weight,
            transfer_out_carat:     tou.carat,
            unknown_out_pcs:        uno.pcs,
            unknown_out_weight:     uno.weight,
            same_day_churn_pcs:     ch.pcs,
            same_day_churn_weight:  ch.weight,
            same_day_churn_value:   ch.value,
            orphan_sale_pcs:        orp.pcs,
            close_pcs:              c.pcs,
            close_net_weight:       c.weight,
            close_carat:            c.carat,
            close_value:            c.value,
        });
    }
    return rows;
};

/* ─── Step 6: reconcile each row ───────────────────────────────────── */

/**
 * Identity equation:
 *   close = open + arrivals + transfer_in + returns
 *               - sales - transfer_out - unknown_out
 * (same_day_churn cancels — pcs both arrive and depart the same day)
 *
 * Status thresholds (per rulebook §1):
 *   |delta| = 0      → OK
 *   |delta| <= 2     → WARN
 *   |delta| >= 5     → FAIL
 *   3 or 4           → WARN (still tolerable)
 */
export const reconcileRow = (r) => {
    const expectedClose = r.open_pcs
        + r.new_arrival_pcs + r.transfer_in_pcs + r.customer_return_pcs
        - r.sale_pcs - r.transfer_out_pcs - r.unknown_out_pcs;
    const pcsDelta = r.close_pcs - expectedClose;

    const expectedCloseW = r.open_net_weight
        + r.new_arrival_weight + r.transfer_in_weight + r.customer_return_weight
        - r.sale_weight - r.transfer_out_weight - r.unknown_out_weight;
    const wDelta = Number((r.close_net_weight - expectedCloseW).toFixed(3));

    const abs = Math.abs(pcsDelta);
    const status = abs === 0 ? 'OK' : abs >= 5 ? 'FAIL' : 'WARN';
    return { recon_pcs_delta: pcsDelta, recon_weight_delta: wDelta, recon_status: status };
};

/**
 * A showroom present in snap(D) but ABSENT from snap(D+1) has no evidence
 * of what left it. The set-diff sees every one of its opening tags vanish
 * and classifies them as `unknown_out` — then the identity equation
 * balances perfectly (open − unknown_out = 0 = close) and reconcileRow
 * certifies the row 'OK'. That is a fabricated stock exit for an entire
 * showroom, signed off as balanced, and because the stock SP is today-only
 * the snapshot can never be re-fetched to correct it.
 *
 * The rulebook already names the right answer (DAILY_STOCK_LEDGER_RULEBOOK
 * §"Both snap(D) and snap(D+1) must exist → recon_status=SKIP_STALE") and
 * the schema already allows the value. Carry opening through, zero every
 * movement and both closing sides, and mark the row stale so no report can
 * read it as a real day.
 */
export const markStaleRow = (r) => ({
    ...r,
    new_arrival_pcs: 0, new_arrival_weight: 0, new_arrival_carat: 0, new_arrival_value: 0,
    transfer_in_pcs: 0, transfer_in_weight: 0, transfer_in_carat: 0,
    customer_return_pcs: 0, customer_return_weight: 0, customer_return_carat: 0,
    sale_pcs: 0, sale_weight: 0, sale_carat: 0, sale_value: 0,
    transfer_out_pcs: 0, transfer_out_weight: 0, transfer_out_carat: 0,
    unknown_out_pcs: 0, unknown_out_weight: 0,
    same_day_churn_pcs: 0, same_day_churn_weight: 0, same_day_churn_value: 0,
    orphan_sale_pcs: 0,
    close_pcs: 0, close_net_weight: 0, close_carat: 0, close_value: 0,
    recon_pcs_delta: 0,
    recon_weight_delta: 0,
    recon_status: 'SKIP_STALE',
});

/* ─── Step 7: cross-branch transfer parity ────────────────────────── */

const checkTransferParity = (rows) => {
    let outPcs = 0, inPcs = 0;
    let outW   = 0, inW   = 0;
    for (const r of rows) {
        outPcs += r.transfer_out_pcs;
        inPcs  += r.transfer_in_pcs;
        outW   += r.transfer_out_weight;
        inW    += r.transfer_in_weight;
    }
    return {
        pcsDelta:    inPcs - outPcs,
        weightDelta: Number((inW - outW).toFixed(3)),
        outPcs, inPcs,
    };
};

/* ─── Persistence helpers (run inside client TX) ───────────────────── */

const LEDGER_COLS = [
    'ledger_date', '_branch_id', 'main_category',
    'open_pcs', 'open_net_weight', 'open_carat', 'open_value',
    'new_arrival_pcs', 'new_arrival_weight', 'new_arrival_carat', 'new_arrival_value',
    'transfer_in_pcs', 'transfer_in_weight', 'transfer_in_carat',
    'customer_return_pcs', 'customer_return_weight', 'customer_return_carat',
    'sale_pcs', 'sale_weight', 'sale_carat', 'sale_value',
    'transfer_out_pcs', 'transfer_out_weight', 'transfer_out_carat',
    'unknown_out_pcs', 'unknown_out_weight',
    'same_day_churn_pcs', 'same_day_churn_weight', 'same_day_churn_value',
    'orphan_sale_pcs',
    'close_pcs', 'close_net_weight', 'close_carat', 'close_value',
    'recon_pcs_delta', 'recon_weight_delta', 'recon_status',
];

const upsertLedgerRow = async (client, row) => {
    const params = LEDGER_COLS.map((c) => row[c]);
    const placeholders = LEDGER_COLS.map((_, i) => '$' + (i + 1)).join(', ');
    const updateSet = LEDGER_COLS
        .filter((c) => !['ledger_date', '_branch_id', 'main_category'].includes(c))
        .map((c) => `${c} = EXCLUDED.${c}`).join(', ');
    await client.query(
        `INSERT INTO analytics.daily_stock_ledger (${LEDGER_COLS.join(', ')})
         VALUES (${placeholders})
         ON CONFLICT (ledger_date, _branch_id, main_category) DO UPDATE SET
             ${updateSet},
             computed_at = NOW()`,
        params,
    );
};

const insertEventsBatched = async (client, ledgerDate, events) => {
    let inserted = 0;
    for (let i = 0; i < events.length; i += EVENT_BATCH_ROWS) {
        const batch = events.slice(i, i + EVENT_BATCH_ROWS);
        const params = [];
        for (const e of batch) {
            params.push(ledgerDate);
            params.push(e._tag_id);
            params.push(e.event_type);
            params.push(e.from_branch_id);
            params.push(e.to_branch_id);
            params.push(e.main_category);
            params.push(e.net_weight);
            params.push(e.carat);
            params.push(e.value);
            params.push(e.source);
            params.push(e.confidence);
            params.push(e.notes);
        }
        const valuesSql = buildEventValuesSql(batch.length);
        const res = await client.query(
            `INSERT INTO analytics.tag_movement_events (${EVENT_COLUMNS.join(', ')})
             VALUES ${valuesSql}`,
            params,
        );
        inserted += res.rowCount;
    }
    return inserted;
};

/* Refresh analytics.ledger_branch_day_sync for the ledger date —
 * mirrors how salesStorage's refreshBranchDaySync wipes-then-replaces
 * inside the same TX so the snapshot can never diverge from the master. */
const refreshLedgerBranchDaySync = async (client, { ledgerDate, source }) => {
    await client.query(
        `DELETE FROM analytics.ledger_branch_day_sync
          WHERE ledger_date = $1`,
        [ledgerDate],
    );
    await client.query(`
        INSERT INTO analytics.ledger_branch_day_sync
            (ledger_date, _branch_id, cats_count, last_sync_at, last_source)
        SELECT ledger_date, _branch_id, COUNT(*)::int AS cats_count, NOW(), $2
          FROM analytics.daily_stock_ledger
         WHERE ledger_date = $1
         GROUP BY ledger_date, _branch_id
    `, [ledgerDate, source]);
};

const recordReconFailures = async (client, ledgerDate, rows, parity) => {
    /* Per-row WARN / FAIL diagnostics. */
    let writtenRows = 0;
    for (const r of rows) {
        if (r.recon_status === 'WARN' || r.recon_status === 'FAIL') {
            await client.query(
                `INSERT INTO analytics.ledger_recon_failures
                    (ledger_date, _branch_id, main_category,
                     recon_pcs_delta, recon_weight_delta, resolution_note)
                 VALUES ($1, $2, $3, $4, $5, NULL)
                 ON CONFLICT (ledger_date, _branch_id, main_category) DO UPDATE SET
                    recon_pcs_delta    = EXCLUDED.recon_pcs_delta,
                    recon_weight_delta = EXCLUDED.recon_weight_delta,
                    detected_at        = NOW(),
                    resolved_at        = NULL`,
                [r.ledger_date, r._branch_id, r.main_category,
                 r.recon_pcs_delta, r.recon_weight_delta],
            );
            writtenRows += 1;
        }
    }
    /* Step 7 — cross-branch transfer parity.  If outs ≠ ins, log under
     * sentinel branch_id=0 + main_category='others' so it's findable in
     * one query (no real row uses branch_id=0). */
    if (parity.pcsDelta !== 0 || parity.weightDelta !== 0) {
        await client.query(
            `INSERT INTO analytics.ledger_recon_failures
                (ledger_date, _branch_id, main_category,
                 recon_pcs_delta, recon_weight_delta, resolution_note)
             VALUES ($1, 0, 'others', $2, $3, $4)
             ON CONFLICT (ledger_date, _branch_id, main_category) DO UPDATE SET
                recon_pcs_delta    = EXCLUDED.recon_pcs_delta,
                recon_weight_delta = EXCLUDED.recon_weight_delta,
                resolution_note    = EXCLUDED.resolution_note,
                detected_at        = NOW(),
                resolved_at        = NULL`,
            [ledgerDate, parity.pcsDelta, parity.weightDelta,
             `transfer parity mismatch — Σtransfer_in=${parity.inPcs} vs Σtransfer_out=${parity.outPcs}`],
        );
        writtenRows += 1;
    }
    return writtenRows;
};

/* ─── Public API ───────────────────────────────────────────────────── */

/**
 * Compute the Daily Stock Movement Ledger for a single trading day.
 *
 * Idempotent: re-running the same date replaces every row for that
 * ledger_date and re-derives the recon status from scratch.
 *
 * @param {string} ledgerDate          'YYYY-MM-DD' — the trading day D
 * @param {{source?: string}} opts
 *        source labels the sync_log entry ('manual' | 'daily-cron' |
 *        'healing' | 'backfill').
 * @returns {Promise<{
 *   ledger_date: string,
 *   branches_processed: number,
 *   events_emitted: number,
 *   ledger_rows_written: number,
 *   recon_failures: number,
 *   duration_ms: number,
 *   skipped?: boolean,
 *   reason?: string,
 * }>}
 */
export const computeLedgerForDate = async (ledgerDate, { source = 'manual' } = {}) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ledgerDate || ''))) {
        throw new Error(`Invalid ledgerDate "${ledgerDate}" — expected YYYY-MM-DD.`);
    }
    const t0 = Date.now();

    /* ─── Pre-flight (outside TX — cheap, refuses before sync_log) ─── */
    const pre = await runPreflight(ledgerDate);
    if (!pre.ok) {
        return {
            ledger_date:         ledgerDate,
            branches_processed:  0,
            events_emitted:      0,
            ledger_rows_written: 0,
            recon_failures:      0,
            duration_ms:         Date.now() - t0,
            skipped:             true,
            reason:              pre.reason,
        };
    }

    /* ─── Open sync_log row OUTSIDE the main TX so an audit failure
     *    can't roll back the data write (and vice-versa). */
    const startRes = await pool.query(
        `INSERT INTO analytics.ledger_sync_log
            (target_date, sync_kind, source, status)
         VALUES ($1, 'day', $2, 'running')
         RETURNING id`,
        [ledgerDate, source],
    );
    const logId = startRes.rows[0].id;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        /* Steps 1-3 — load datasets. */
        const nextDate  = nextDayYMD(ledgerDate);
        const yesterday = await loadSnapshot(ledgerDate);    // = opening of D
        const today     = await loadSnapshot(nextDate);      // = closing of D
        const sales     = await loadSales(ledgerDate);

        /* Step 4 — set diff → events + per-(branch, cat) aggs. */
        const { events: rawEvents, aggs } = buildEvents({ yesterday, today, sales });

        /* Branches whose CLOSING snapshot never arrived. Their tags only
           "disappeared" because there is nothing to compare against, so
           neither their inferred exits nor their reconciliation may be
           treated as real. See markStaleRow. */
        const staleBranchIds = new Set(
            (pre.missingBranches || []).map((b) => Number(b.id)),
        );

        /* Drop the inferred exits for those showrooms — writing them to
           tag_movement_events would leave a permanent audit trail of
           departures that were never observed. Everything actually
           evidenced (sales, transfers with a real destination) is kept. */
        const events = staleBranchIds.size === 0 ? rawEvents : rawEvents.filter((e) => !(
            e.event_type === 'unknown_out' && staleBranchIds.has(Number(e.from_branch_id))
        ));

        /* Step 5 — build & upsert master rollup rows. */
        const openAgg  = buildSnapAgg(yesterday);
        const closeAgg = buildSnapAgg(today);
        const rawRows  = buildLedgerRows({
            ledgerDate, openAgg, closeAgg, eventAggs: aggs,
        });

        /* Step 6 — reconcile each row in place, except the stale ones. */
        const rows = rawRows.map((r) => (staleBranchIds.has(Number(r._branch_id))
            ? markStaleRow(r)
            : { ...r, ...reconcileRow(r) }));

        /* Replace this date's existing event log so re-runs don't pile
         * up duplicates.  Master table is upsert-on-conflict so its
         * rows mutate in place; the events table has no natural key. */
        await client.query(
            `DELETE FROM analytics.tag_movement_events WHERE event_date = $1`,
            [ledgerDate],
        );

        let eventsWritten = 0;
        if (events.length > 0) {
            eventsWritten = await insertEventsBatched(client, ledgerDate, events);
        }

        let ledgerRowsWritten = 0;
        for (const r of rows) {
            await upsertLedgerRow(client, r);
            ledgerRowsWritten += 1;
        }

        /* Step 7 — cross-branch transfer parity check. */
        const parity = checkTransferParity(rows);

        /* Persist recon diagnostics inside the same TX so the master
         * row & its failure entry can never diverge. */
        const reconFailures = await recordReconFailures(
            client, ledgerDate, rows, parity,
        );

        /* Atomic per-branch completeness snapshot — must be inside TX. */
        await refreshLedgerBranchDaySync(client, {
            ledgerDate, source,
        });

        await client.query('COMMIT');

        const branchesProcessed = new Set(rows.map((r) => r._branch_id)).size;

        /* Close sync_log OUTSIDE the main TX. */
        /* A run that skipped a showroom is NOT a clean success. Record it
           as 'partial' with the missing codes in `error`, so Sync Health can
           say "built 7 of 8 — N18 missing" instead of a green tick.
           2026-08-14..18 all logged status='success' with N18 absent; that
           silence is what let the gap run for five days. */
        const missing = pre.missingBranches || [];
        await pool.query(
            `UPDATE analytics.ledger_sync_log
                SET finished_at  = NOW(),
                    status       = $3,
                    rows_written = $2,
                    error        = $4
              WHERE id = $1`,
            [
                logId,
                ledgerRowsWritten,
                missing.length ? 'partial' : 'success',
                missing.length
                    ? `missing showrooms in closing snapshot: ${missing.map((b) => b.code).join(', ')}`
                    : null,
            ],
        );

        /* Queue the shortfall so the healer retries it instead of nobody
           noticing. Best-effort: a queue failure must not fail the build. */
        if (missing.length) {
            try {
                await pool.query(
                    `INSERT INTO analytics.ledger_branch_heal_queue (ledger_date, _branch_id)
                     SELECT $1::date, UNNEST($2::int[])
                     ON CONFLICT (ledger_date, _branch_id) DO NOTHING`,
                    [ledgerDate, missing.map((b) => b.id)],
                );
            } catch (e) {
                console.warn('[ledger] could not queue missing branches:', e.message);
            }
        }

        return {
            ledger_date:         ledgerDate,
            branches_processed:  branchesProcessed,
            events_emitted:      eventsWritten,
            ledger_rows_written: ledgerRowsWritten,
            recon_failures:      reconFailures,
            missing_branches:    missing,
            duration_ms:         Date.now() - t0,
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        await pool.query(
            `UPDATE analytics.ledger_sync_log
                SET finished_at = NOW(),
                    status      = 'failed',
                    error       = $2
              WHERE id = $1`,
            [logId, err.message],
        );
        throw err;
    } finally {
        client.release();
    }
};

export default { computeLedgerForDate };
