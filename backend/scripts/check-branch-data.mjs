/*  check-branch-data.mjs   (READ-ONLY — never writes)
    ─────────────────────────────────────────────────────────────────────
    Answer "does showroom <CODE> actually have data, and if not, is it
    hiding under a different SP branch code?".

    Prints, per pipeline:
      • LINKED   — rows whose _branch_id = <CODE>'s core.branches id
      • ORPHANS  — rows with _branch_id IS NULL grouped by their raw code
                   (so a showroom whose SP code ≠ its core.branches code
                    shows up here under the SP's code)
      • UNREGISTERED CODES — distinct raw codes present in the data that do
                   NOT match any core.branches.code (silently dropped/orphaned
                   showrooms)

    USAGE:
      node scripts/check-branch-data.mjs JMI
      node scripts/check-branch-data.mjs           # orphan/unregistered landscape only
    ───────────────────────────────────────────────────────────────────── */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const codeArg = process.argv.slice(2).find((a) => !a.startsWith('--'));
const banner = (t) => console.log(`\n${'─'.repeat(64)}\n${t}\n${'─'.repeat(64)}`);
const fmt = (n) => Number(n).toLocaleString('en-IN');

/* rawCode = expression giving the branch code stored on the row (qualified
   to alias `t`, since sections 2/3 join core.branches which also has `code`).
   linkCol = the resolved branch-id column. */
const PIPES = [
    { key: 'sales',          table: 'sales.transactions',            linkCol: '_branch_id', dateCol: 'sale_date',       rawCode: `UPPER(TRIM(t.code))` },
    { key: 'payments',       table: 'payments.collections',          linkCol: '_branch_id', dateCol: 'invoice_date',    rawCode: `UPPER(TRIM(t.code))` },
    { key: 'collections',    table: 'collections.daily_performance', linkCol: '_branch_id', dateCol: 'collection_date', rawCode: `UPPER(TRIM(COALESCE(NULLIF(t.code, ''), t.store_code)))` },
    { key: 'kitty',          table: 'kitty.monthly_performance',     linkCol: '_branch_id', dateCol: 'period_month',    rawCode: `UPPER(TRIM(COALESCE(NULLIF(t.code, ''), t.store_code)))` },
    { key: 'scheme_calling', table: 'kitty.scheme_customer_accounts', linkCol: '_branch_id', dateCol: 'enrollment_date', rawCode: `UPPER(TRIM(t.branch_code))` },
    { key: 'advance_orders', table: 'orders.advance_order_detail',   linkCol: '_branch_id', dateCol: 'order_date',      rawCode: `UPPER(TRIM(t.branch_code))` },
    { key: 'stock',          table: 'inventory.stock_snapshots',     linkCol: '_branch_id', dateCol: 'snapshot_date',   rawCode: `UPPER(TRIM(t._branch_code))` },
    { key: 'crm',            table: 'crm.customers',                 linkCol: 'branch_id',  dateCol: 'created_date',    rawCode: null }, // crm hard-drops unresolved rows (no orphans); branch_code_snapshot kept for stored rows
];

const run = async () => {
    banner(`check-branch-data  •  code=${codeArg ? codeArg.toUpperCase() : '(landscape only)'}`);

    let branch = null;
    if (codeArg) {
        const { rows } = await pool.query(
            `SELECT id, code, name, city, is_active FROM core.branches WHERE UPPER(TRIM(code)) = UPPER(TRIM($1))`,
            [codeArg],
        );
        branch = rows[0] || null;
        if (!branch) console.log(`⚠ "${codeArg}" is NOT in core.branches — cannot report LINKED counts.`);
        else console.log(`✓ branch id=${branch.id}  code=${branch.code}  name=${branch.name || '—'}  city=${branch.city || '—'}  is_active=${branch.is_active}`);
    }

    /* 1) LINKED counts for the target branch. */
    if (branch) {
        banner(`LINKED rows for ${branch.code} (id=${branch.id}) — this is the data that WOULD show in the app`);
        for (const p of PIPES) {
            const { rows } = await pool.query(
                `SELECT COUNT(*)::int AS n,
                        to_char(MIN(${p.dateCol}), 'YYYY-MM-DD') AS min_d,
                        to_char(MAX(${p.dateCol}), 'YYYY-MM-DD') AS max_d
                   FROM ${p.table} WHERE ${p.linkCol} = $1`,
                [branch.id],
            );
            const r = rows[0];
            console.log(`  ${p.table.padEnd(40)} linked=${String(fmt(r.n)).padStart(9)}${r.n ? `   ${r.min_d} … ${r.max_d}` : ''}`);
        }
    }

    /* 2) ORPHANS grouped by raw code — reveals a showroom under a different code. */
    banner('ORPHAN rows (_branch_id IS NULL) grouped by the raw code on the row');
    for (const p of PIPES) {
        if (!p.rawCode) { console.log(`  ${p.table.padEnd(40)} (no raw code kept — hard-drops on unresolved)`); continue; }
        const { rows } = await pool.query(
            `SELECT ${p.rawCode} AS code, COUNT(*)::int AS n
               FROM ${p.table} t WHERE t.${p.linkCol} IS NULL
              GROUP BY 1 ORDER BY 2 DESC LIMIT 15`,
            [],
        );
        if (!rows.length) { console.log(`  ${p.table.padEnd(40)} (no orphans)`); continue; }
        console.log(`  ${p.table}`);
        for (const r of rows) console.log(`      ${String(r.code ?? '(null)').padEnd(24)} ${String(fmt(r.n)).padStart(9)}`);
    }

    /* 3) UNREGISTERED codes — raw codes in the data with no core.branches match. */
    banner('UNREGISTERED codes producing data (raw code NOT in core.branches)');
    for (const p of PIPES) {
        if (!p.rawCode) continue;
        const { rows } = await pool.query(
            `SELECT ${p.rawCode} AS code, COUNT(*)::int AS n
               FROM ${p.table} t
               LEFT JOIN core.branches b ON UPPER(TRIM(b.code)) = ${p.rawCode}
              WHERE ${p.rawCode} IS NOT NULL AND b.id IS NULL
              GROUP BY 1 ORDER BY 2 DESC LIMIT 15`,
            [],
        );
        if (!rows.length) { console.log(`  ${p.table.padEnd(40)} (all codes registered)`); continue; }
        console.log(`  ${p.table}`);
        for (const r of rows) console.log(`      ${String(r.code ?? '(null)').padEnd(24)} ${String(fmt(r.n)).padStart(9)}`);
    }

    console.log('');
};

run()
    .catch((e) => { console.error('\nFATAL:', e); process.exitCode = 1; })
    .finally(() => pool.end());
