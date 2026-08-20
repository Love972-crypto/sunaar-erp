/*  purge-pre-opening-heal-cells.mjs
    ─────────────────────────────────────────────────────────────────────
    Delete heal-queue cells that were queued for dates BEFORE the branch
    ever opened. Those gaps can never be healed — there was nothing to
    sync — so they sit in the queue forever, and the 6-hourly
    `ON CONFLICT ... DO UPDATE SET status='pending'` re-arms them, burning
    real work (2,192 ledger recomputes across 55 dates, one date 84 times)
    and drowning genuine outages on the Sync Health screen.

    Root cause is fixed separately: every detector now floors its expected
    dates at core.v_active_branches.active_since, so these cells can never
    be created again. This script clears the ones already there.

    WHY CRM IS EXCLUDED
      crm.customers legitimately predates trading — JMI has 4 customers in
      Feb-2026 and 1 in Mar-2026 while it only started selling 2026-07-19
      (a migrated customer master). A trading-derived floor would delete
      cells that correspond to real data, so CRM needs its own floor and is
      deliberately left alone here.

    DRY RUN BY DEFAULT. Pass --apply to actually delete.
      node scripts/purge-pre-opening-heal-cells.mjs
      node scripts/purge-pre-opening-heal-cells.mjs --apply
    ───────────────────────────────────────────────────────────────────── */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const APPLY = process.argv.includes('--apply');

/* dateCol / idCol discovered against the live schema, not guessed. */
const QUEUES = [
    { table: 'sales.branch_heal_queue',            dateCol: 'sale_date',     idCol: 'branch_code' },
    { table: 'payments.branch_heal_queue',         dateCol: 'invoice_date',  idCol: 'branch_code' },
    { table: 'collections.branch_heal_queue',      dateCol: 'sale_date',     idCol: 'branch_code' },
    { table: 'kitty.branch_heal_queue',            dateCol: 'sale_date',     idCol: 'branch_code' },
    { table: 'inventory.branch_heal_queue',        dateCol: 'snapshot_date', idCol: '_branch_id'  },
    { table: 'analytics.ledger_branch_heal_queue', dateCol: 'ledger_date',   idCol: '_branch_id'  },
    /* crm.branch_heal_queue — intentionally omitted, see header. */
];

const joinFor = (q) => (q.idCol === 'branch_code' ? 'v.code = q.branch_code' : `v.id = q.${q.idCol}`);

/* A cell is fabricated when its date is before the branch opened, or the
   branch has never traded anywhere at all (active_since IS NULL). */
const predicate = (q) =>
    `(v.active_since IS NULL OR q.${q.dateCol}::date < v.active_since)`;

const banner = (t) => console.log(`\n${'─'.repeat(66)}\n${t}\n${'─'.repeat(66)}`);

const run = async () => {
    banner(`purge-pre-opening-heal-cells  ${APPLY ? '*** APPLY ***' : '(dry run)'}`);

    const client = await pool.connect();
    let grand = 0;
    try {
        if (APPLY) await client.query('BEGIN');

        for (const q of QUEUES) {
            const { rows: before } = await client.query(
                `SELECT COUNT(*)::int AS n FROM ${q.table}`);

            const { rows: doomed } = await client.query(`
                SELECT v.code, q.status, COUNT(*)::int AS n
                  FROM ${q.table} q
                  JOIN core.v_active_branches v ON ${joinFor(q)}
                 WHERE ${predicate(q)}
                 GROUP BY 1, 2 ORDER BY 1, 2`);

            const n = doomed.reduce((a, r) => a + r.n, 0);
            grand += n;
            const detail = doomed.map((r) => `${r.code}/${r.status}:${r.n}`).join('  ') || '—';
            console.log(`\n  ${q.table}`);
            console.log(`    total ${before[0].n}   pre-opening ${n}`);
            console.log(`    ${detail}`);

            if (APPLY && n > 0) {
                const del = await client.query(`
                    DELETE FROM ${q.table} q
                     USING core.v_active_branches v
                     WHERE ${joinFor(q)} AND ${predicate(q)}`);
                console.log(`    deleted ${del.rowCount}`);
            }
        }

        if (APPLY) {
            await client.query('COMMIT');
            console.log(`\n✓ committed — ${grand} pre-opening cells removed`);
        } else {
            console.log(`\n${grand} cells would be deleted. Re-run with --apply to do it.`);
        }
    } catch (err) {
        if (APPLY) await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    banner('Remaining queue state (all genuine — on/after the branch opened)');
    for (const q of QUEUES) {
        const { rows } = await pool.query(`
            SELECT v.code, q.status, COUNT(*)::int AS n
              FROM ${q.table} q
              JOIN core.v_active_branches v ON ${joinFor(q)}
             GROUP BY 1, 2 ORDER BY 1, 2`);
        const detail = rows.map((r) => `${r.code}/${r.status}:${r.n}`).join('  ') || '(empty)';
        console.log(`  ${q.table.padEnd(38)} ${detail}`);
    }
    console.log('');
};

run()
    .catch((e) => { console.error('\nFATAL:', e.message); process.exitCode = 1; })
    .finally(() => pool.end());
