/*  relink-branch.mjs
    ─────────────────────────────────────────────────────────────────────
    Repair a showroom whose data is "orphaned" because its branch code was
    NOT yet a row in core.branches when the pipelines ingested it.

    BACKGROUND (see the JMI incident):
      Every pipeline maps an SP branch code -> core.branches.id. If the code
      is unknown at ingest time, resolveBranchId() returns null and the row
      is either
        • stored ORPHANED with _branch_id = null   (sales, payments,
          collections, kitty, advance-orders, stock), or
        • HARD-DROPPED, never stored                (crm), or
        • dropped downstream by an _branch_id IS NOT NULL filter (ledger,
          which is derived from sales + stock).
      Because every dashboard / RBAC scope keys on _branch_id, the showroom
      is invisible until it is registered AND its stored rows are relinked.

    WHAT THIS SCRIPT DOES (idempotent, surgical — only touches rows whose
    _branch_id IS NULL and whose stored raw code maps to the target branch):
      1. sales / payments / collections / kitty / advance-orders  →
         in-place  UPDATE ... SET _branch_id = <id>  (the raw code is stored
         on every row, so no SP re-pull is needed — this is exactly what the
         app's own relinkStockHelpers() does).
      2. stock  →  DEDUP first (the 3-col UNIQUE (snapshot_date,_tag_id,
         _branch_id) let duplicate NULL-branch rows in because NULL≠NULL;
         relinking them as-is would raise a unique violation), then relink.
      3. crm  →  rows were hard-dropped, so re-pull from the SP via
         crmStorage.syncRange(from, today).
      4. ledger  →  derived; recompute each affected date AFTER sales+stock
         are relinked, via computeLedgerForDate(date).
      5. refresh the payments/sales materialized views.

    SAFETY:
      • DRY-RUN by default. Nothing is written unless you pass --apply.
      • The branch MUST already exist in core.branches. Add it via the
        Branches page FIRST (adding through the UI also auto-relinks stock);
        this script refuses to run for an unknown code.

    USAGE:
      node scripts/relink-branch.mjs JMI                 # dry-run, show plan
      node scripts/relink-branch.mjs JMI --apply         # execute
      node scripts/relink-branch.mjs JMI --apply --from=2026-06-01
      node scripts/relink-branch.mjs JMI --only=sales,stock
      node scripts/relink-branch.mjs JMI --skip=crm,ledger

    Flags:
      --apply            actually write (default is dry-run)
      --from=YYYY-MM-DD  earliest date for the CRM re-pull / ledger recompute
                         (default: earliest orphan date found across pipelines)
      --only=a,b         run only these stages
      --skip=a,b         skip these stages
    Stages: stock, sales, payments, collections, kitty, advance_orders,
            matview, crm, ledger
    ───────────────────────────────────────────────────────────────────── */
import 'dotenv/config';
import { pool } from '../src/config/db.js';
import { refreshAnalyticsCache } from '../src/services/paymentsStorage.service.js';
import * as crmStore from '../src/services/crmStorage.service.js';
import { computeLedgerForDate } from '../src/services/ledgerStorage.service.js';

/* ─── args ─── */
const argv     = process.argv.slice(2);
const flags    = new Map(argv.filter((a) => a.startsWith('--')).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
}));
const codeArg  = argv.find((a) => !a.startsWith('--'));
const APPLY    = flags.has('apply');
const FROM_ARG = typeof flags.get('from') === 'string' ? flags.get('from') : null;
const ONLY     = typeof flags.get('only') === 'string' ? new Set(flags.get('only').split(',').map((s) => s.trim())) : null;
const SKIP     = typeof flags.get('skip') === 'string' ? new Set(flags.get('skip').split(',').map((s) => s.trim())) : new Set();

const wants = (stage) => (ONLY ? ONLY.has(stage) : true) && !SKIP.has(stage);

if (!codeArg) {
    console.error('ERROR: pass a showroom code, e.g.  node scripts/relink-branch.mjs JMI');
    process.exit(1);
}

const todayIST = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const minusOneDay = (ymd) => {
    const d = new Date(`${ymd}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
};

/* In-place pipelines. matchExpr uses the token $CODE for the branch-code
   param; it is substituted with the correct positional placeholder per
   query. Every match is additionally guarded by "_branch_id IS NULL" so the
   script can only ever fill in a missing link, never overwrite a good one. */
const PIPELINES = [
    { key: 'sales',          table: 'sales.transactions',           dateCol: 'sale_date',      match: `UPPER(TRIM(code)) = $CODE` },
    { key: 'payments',       table: 'payments.collections',         dateCol: 'invoice_date',   match: `UPPER(TRIM(code)) = $CODE` },
    { key: 'collections',    table: 'collections.daily_performance', dateCol: 'collection_date', match: `UPPER(TRIM(COALESCE(NULLIF(code, ''), regexp_replace(UPPER(store_code), '^[0-9]+\\s*-\\s*', '')))) = $CODE` },
    { key: 'kitty',          table: 'kitty.monthly_performance',    dateCol: 'period_month',   match: `UPPER(TRIM(COALESCE(NULLIF(code, ''), regexp_replace(UPPER(store_code), '^[0-9]+\\s*-\\s*', '')))) = $CODE` },
    { key: 'kitty',          table: 'kitty.period_performance',     dateCol: 'period_month',   match: `UPPER(TRIM(COALESCE(NULLIF(code, ''), regexp_replace(UPPER(store_code), '^[0-9]+\\s*-\\s*', '')))) = $CODE` },
    { key: 'advance_orders', table: 'orders.advance_order_detail',  dateCol: 'order_date',     match: `UPPER(TRIM(branch_code)) = $CODE` },
];
const STOCK = { key: 'stock', table: 'inventory.stock_snapshots', dateCol: 'snapshot_date', match: `UPPER(TRIM(_branch_code)) = $CODE` };

const fmt = (n) => Number(n).toLocaleString('en-IN');
const banner = (t) => console.log(`\n${'─'.repeat(64)}\n${t}\n${'─'.repeat(64)}`);

const run = async () => {
    banner(`relink-branch  •  code=${codeArg.toUpperCase()}  •  mode=${APPLY ? 'APPLY (writing)' : 'DRY-RUN (no writes)'}`);

    /* 1) Resolve the branch. Refuse to proceed if it isn't registered. */
    const { rows: brRows } = await pool.query(
        `SELECT id, code, name, city, is_active FROM core.branches WHERE UPPER(TRIM(code)) = UPPER(TRIM($1))`,
        [codeArg],
    );
    if (!brRows.length) {
        console.error(
            `\n✗ Branch "${codeArg}" is NOT in core.branches.\n` +
            `  Add it FIRST via the Branches page (code + city). Adding through the UI also\n` +
            `  auto-relinks stock. Then re-run this script.\n`,
        );
        process.exit(2);
    }
    const branch = brRows[0];
    const CODE = branch.code.toUpperCase().trim();
    console.log(`✓ Found branch  id=${branch.id}  code=${branch.code}  name=${branch.name || '—'}  city=${branch.city || '—'}  is_active=${branch.is_active}`);
    if (!branch.is_active) {
        console.warn(`  ⚠ is_active = FALSE — showroom dropdowns/grids (which filter is_active) will hide it even after relink.`);
    }

    const q = (sql, params) => pool.query(sql, params);
    const dateBounds = [];                 // collect min/max orphan dates for crm+ledger scoping
    const summary = [];

    /* 2) In-place relink for the orphan-store pipelines. */
    for (const p of [...PIPELINES.filter((x) => wants(x.key)), ...(wants('stock') ? [STOCK] : [])]) {
        const isStock = p.key === 'stock';
        const whereOrphan = `_branch_id IS NULL AND ${p.match.replace('$CODE', '$1')}`;

        const { rows: cnt } = await q(
            `SELECT COUNT(*)::int AS n,
                    to_char(MIN(${p.dateCol}), 'YYYY-MM-DD') AS min_d,
                    to_char(MAX(${p.dateCol}), 'YYYY-MM-DD') AS max_d
               FROM ${p.table} WHERE ${whereOrphan}`,
            [CODE],
        );
        const n = cnt[0].n;
        /* to_char → real 'YYYY-MM-DD' strings (pg would otherwise hand back JS
           Date objects, whose String() form breaks sort + downstream parsers). */
        if (cnt[0].min_d) dateBounds.push(cnt[0].min_d);
        if (cnt[0].max_d) dateBounds.push(cnt[0].max_d);

        let dupDeleted = 0;
        if (isStock && n > 0 && APPLY) {
            /* Dedup FIRST so the relink can't hit the 3-col UNIQUE
               (snapshot_date,_tag_id,_branch_id) — NULL≠NULL let dupes in.
               (a) NULL-vs-NULL dupes → keep the highest id. */
            const del = await q(
                `DELETE FROM inventory.stock_snapshots a
                   USING inventory.stock_snapshots b
                  WHERE a._branch_id IS NULL AND b._branch_id IS NULL
                    AND UPPER(TRIM(a._branch_code)) = $1
                    AND UPPER(TRIM(b._branch_code)) = $1
                    AND a.snapshot_date = b.snapshot_date
                    AND a._tag_id       = b._tag_id
                    AND a.id < b.id`,
                [CODE],
            );
            /* (b) NULL orphan that already has a RESOLVED twin at
               (date,tag,branch.id) — a later heal/re-sync re-ingested the
               date after registration. Drop the stale orphan so the relink
               UPDATE below can't collide with the resolved row. */
            const del2 = await q(
                `DELETE FROM inventory.stock_snapshots a
                  WHERE a._branch_id IS NULL
                    AND UPPER(TRIM(a._branch_code)) = $1
                    AND EXISTS (
                        SELECT 1 FROM inventory.stock_snapshots r
                         WHERE r.snapshot_date = a.snapshot_date
                           AND r._tag_id       = a._tag_id
                           AND r._branch_id    = $2
                    )`,
                [CODE, branch.id],
            );
            dupDeleted = del.rowCount + del2.rowCount;
        } else if (isStock && n > 0) {
            const { rows: dup } = await q(
                `SELECT
                    (SELECT COALESCE(SUM(c - 1), 0)::int FROM (
                         SELECT COUNT(*) AS c FROM inventory.stock_snapshots
                          WHERE _branch_id IS NULL AND UPPER(TRIM(_branch_code)) = $1
                          GROUP BY snapshot_date, _tag_id HAVING COUNT(*) > 1
                     ) t) AS null_dupes,
                    (SELECT COUNT(*)::int FROM inventory.stock_snapshots a
                      WHERE a._branch_id IS NULL AND UPPER(TRIM(a._branch_code)) = $1
                        AND EXISTS (SELECT 1 FROM inventory.stock_snapshots r
                                     WHERE r.snapshot_date = a.snapshot_date
                                       AND r._tag_id = a._tag_id AND r._branch_id = $2)) AS resolved_twins`,
                [CODE, branch.id],
            );
            dupDeleted = dup[0].null_dupes + dup[0].resolved_twins;   // would-be deletions (dry-run estimate)
        }

        let updated = 0;
        if (n > 0 && APPLY) {
            const upd = await q(
                `UPDATE ${p.table} SET _branch_id = $2
                  WHERE _branch_id IS NULL AND ${p.match.replace('$CODE', '$1')}`,
                [CODE, branch.id],
            );
            updated = upd.rowCount;
        }

        const label = `${p.key} (${p.table})`;
        summary.push({ stage: label, orphans: n, dupDeleted, updated });
        console.log(
            `  • ${label.padEnd(46)} orphans=${String(fmt(n)).padStart(8)}` +
            (isStock ? `  dup${APPLY ? '-deleted' : '-would-del'}=${fmt(dupDeleted)}` : '') +
            (APPLY ? `  relinked=${fmt(updated)}` : `  → would relink ${fmt(n - (isStock ? dupDeleted : 0))}`),
        );
    }

    /* 3) Refresh materialized views. Run whenever sales/payments were
       relinked (they feed v_bill_origin / v_bill_net), unless matview is
       explicitly skipped; also honour an explicit --only=matview. */
    const doMatview = !SKIP.has('matview')
        && (wants('sales') || wants('payments') || (ONLY && ONLY.has('matview')));
    if (doMatview) {
        if (APPLY) {
            console.log('\n  • refreshing matviews (payments.v_bill_origin, sales.v_bill_net, payments.v_bill_net)…');
            await refreshAnalyticsCache({ force: true });
        } else {
            console.log('\n  • [dry-run] would refresh matviews (v_bill_origin, sales.v_bill_net, payments.v_bill_net)');
        }
    }

    /* Earliest orphan date across pipelines → default start for the CRM
       re-pull (dateBounds now hold real 'YYYY-MM-DD' strings, so sort() is
       chronological). */
    const detectedMin = dateBounds.length ? dateBounds.sort()[0] : null;
    const fromDate = FROM_ARG || detectedMin;

    /* 4) CRM — hard-dropped rows must be re-pulled from the SP. */
    if (wants('crm')) {
        if (!fromDate) {
            console.warn('\n  • crm: no orphan dates detected and no --from given → skipping. ' +
                'Pass --from=YYYY-MM-DD to re-pull CRM customers for this showroom.');
        } else if (APPLY) {
            console.log(`\n  • crm: re-pulling SP customers ${fromDate} → ${todayIST} (all branches; JMI now resolves)…`);
            const r = await crmStore.syncRange(fromDate, todayIST, 'branch-relink');
            console.log(`    crm.syncRange done: ${JSON.stringify(r)}`);
        } else {
            console.log(`\n  • [dry-run] crm: would re-pull SP customers ${fromDate} → ${todayIST} via crmStorage.syncRange()`);
        }
    }

    /* 5) Ledger — derived; recompute each affected date AFTER sales+stock relinked. */
    if (wants('ledger')) {
        /* Ledger derives from sales + stock (loadSnapshot/loadSales BOTH
           filter _branch_id IS NOT NULL). If EITHER still has orphans for this
           branch and isn't being relinked in this run, recomputing now would
           persist ledger rows with missing movement → skip + warn. */
        const { rows: so } = await q(
            `SELECT
                (SELECT COUNT(*)::int FROM inventory.stock_snapshots
                  WHERE _branch_id IS NULL AND UPPER(TRIM(_branch_code)) = $1) AS stock_n,
                (SELECT COUNT(*)::int FROM sales.transactions
                  WHERE _branch_id IS NULL AND UPPER(TRIM(code)) = $1) AS sales_n`,
            [CODE],
        );
        const stockBlocks = so[0].stock_n > 0 && !wants('stock');
        const salesBlocks = so[0].sales_n > 0 && !wants('sales');
        if (stockBlocks || salesBlocks) {
            const parts = [];
            if (stockBlocks) parts.push(`${fmt(so[0].stock_n)} stock`);
            if (salesBlocks) parts.push(`${fmt(so[0].sales_n)} sales`);
            console.warn(
                `\n  ⚠ ledger: SKIPPED — ${parts.join(' + ')} rows for ${CODE} are still orphaned ` +
                `(_branch_id IS NULL) and not being relinked in this run. Ledger derives from sales + stock; ` +
                `relink those first (don't --skip them), then re-run ledger.`,
            );
        } else {
            /* APPLY reads by the now-linked branch.id; dry-run reads by the
               still-NULL orphan code (rows aren't linked yet). Dates come back
               as 'YYYY-MM-DD' text so minusOneDay()/computeLedgerForDate() get
               valid input. */
            const dateSql = APPLY
                ? `SELECT to_char(d, 'YYYY-MM-DD') AS d FROM (
                       SELECT DISTINCT sale_date AS d FROM sales.transactions WHERE _branch_id = $1
                       UNION
                       SELECT DISTINCT snapshot_date AS d FROM inventory.stock_snapshots WHERE _branch_id = $1
                   ) u WHERE d IS NOT NULL ORDER BY d`
                : `SELECT to_char(d, 'YYYY-MM-DD') AS d FROM (
                       SELECT DISTINCT sale_date AS d FROM sales.transactions
                        WHERE _branch_id IS NULL AND UPPER(TRIM(code)) = $1
                       UNION
                       SELECT DISTINCT snapshot_date AS d FROM inventory.stock_snapshots
                        WHERE _branch_id IS NULL AND UPPER(TRIM(_branch_code)) = $1
                   ) u WHERE d IS NOT NULL ORDER BY d`;
            const { rows } = await q(dateSql, [APPLY ? branch.id : CODE]);
            let dates = rows.map((r) => r.d);
            /* Honour --from as a lower bound (matches the CRM re-pull window). */
            if (FROM_ARG) dates = dates.filter((d) => d >= FROM_ARG);
            /* Also recompute the day before the first date (stock diff is snap(D) vs snap(D+1)). */
            if (dates.length) dates = [minusOneDay(dates[0]), ...dates];

            if (!dates.length) {
                console.log('\n  • ledger: no JMI sales/stock dates found → nothing to recompute.');
            } else if (APPLY) {
                console.log(`\n  • ledger: recomputing ${dates.length} date(s) ${dates[0]} … ${dates.at(-1)}`);
                let ok = 0;
                for (const d of dates) {
                    try { await computeLedgerForDate(d, { source: 'branch-relink' }); ok += 1; }
                    catch (e) { console.warn(`    ledger ${d} FAILED: ${e.message}`); }
                }
                console.log(`    ledger recompute done: ${ok}/${dates.length} dates`);
            } else {
                console.log(`\n  • [dry-run] ledger: would recompute ${dates.length} date(s) ${dates[0]} … ${dates.at(-1)} (from sales/stock orphan dates)`);
            }
        }
    }

    /* 6) Verification — remaining orphans per table. */
    banner('Verification — remaining orphan rows (should be 0 after --apply)');
    for (const p of [...PIPELINES, STOCK]) {
        const { rows } = await q(
            `SELECT COUNT(*)::int AS n FROM ${p.table}
              WHERE _branch_id IS NULL AND ${p.match.replace('$CODE', '$1')}`,
            [CODE],
        );
        console.log(`  ${p.table.padEnd(40)} orphans=${fmt(rows[0].n)}`);
    }

    banner('Summary');
    for (const s of summary) {
        console.log(`  ${s.stage.padEnd(46)} orphans=${String(fmt(s.orphans)).padStart(8)}  relinked=${fmt(s.updated)}${s.dupDeleted ? `  dup=${fmt(s.dupDeleted)}` : ''}`);
    }
    if (!APPLY) {
        console.log(`\n  DRY-RUN only. Re-run with --apply to execute.\n`);
    } else {
        console.log(`\n  ✓ Done. If non-admin users still can't see ${CODE}, add branch id ${branch.id} to their user.branch_ids and create the showroom's RSOs as Users.\n`);
    }
};

run()
    .catch((e) => { console.error('\nFATAL:', e); process.exitCode = 1; })
    .finally(() => pool.end());
