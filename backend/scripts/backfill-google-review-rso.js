/* Fill rso_emp_code on Google reviews that already came in with only an
   AI-given RSO name, using the same rule as the live ingest
   (google_reviews.match_rso: one active RSO of that showroom, else nothing).

   Usage:
     node scripts/backfill-google-review-rso.js [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--apply]

   - Without --apply it only reports what would change (nothing is written).
   - --from defaults to the 1st of the current month (IST): a month whose
     incentive is already paid out is touched only when you name it.
   - Never touches a review a person has assigned or cleared
     (rso_assigned_at set), and leaves rso_assigned_at NULL on the rows it
     fills, so a manager can still correct them once.
   - Manual script by design — do not wire into cron/boot. */

import 'dotenv/config';
import { pool } from '../src/config/db.js';

const args = process.argv.slice(2);
const flag = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
};
const apply = args.includes('--apply');
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? ''));

const todayIST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const from = flag('--from') ?? `${todayIST.slice(0, 7)}-01`;
const to = flag('--to') ?? todayIST;
if (!isDate(from) || !isDate(to) || from > to) {
    console.error('Usage: node scripts/backfill-google-review-rso.js [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--apply]');
    process.exit(1);
}

const CANDIDATES = `
    SELECT r.id, google_reviews.match_rso(r.branch_id, r.rso_name) AS emp
      FROM google_reviews.reviews r
     WHERE r.rso_emp_code IS NULL
       AND r.rso_assigned_at IS NULL
       AND r.rso_name IS NOT NULL AND btrim(r.rso_name) <> ''
       AND (r.review_ts AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date`;

const main = async () => {
    console.log(`Google review RSO backfill ${apply ? '(APPLY)' : '(report only, add --apply to write)'}`);
    console.log(`window (IST): ${from} → ${to}`);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows: summary } = await client.query(`
            WITH c AS (${CANDIDATES})
            SELECT to_char((r.review_ts AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM') AS month,
                   b.code AS showroom,
                   COUNT(*)::int AS unassigned,
                   COUNT(c.emp)::int AS matched
              FROM c
              JOIN google_reviews.reviews r ON r.id = c.id
              JOIN core.branches b ON b.id = r.branch_id
             GROUP BY 1, 2
             ORDER BY 1, 2`, [from, to]);

        if (!summary.length) {
            console.log('No unassigned AI-named reviews in this window.');
        } else {
            console.table(summary);
            const t = summary.reduce((a, s) => ({ u: a.u + s.unassigned, m: a.m + s.matched }), { u: 0, m: 0 });
            console.log(`total: ${t.m} of ${t.u} can be matched; ${t.u - t.m} stay for a manager (no match or ambiguous).`);
        }

        if (apply) {
            const res = await client.query(`
                WITH c AS (${CANDIDATES})
                UPDATE google_reviews.reviews r
                   SET rso_emp_code = c.emp
                  FROM c
                 WHERE r.id = c.id AND c.emp IS NOT NULL
                   AND r.rso_emp_code IS NULL AND r.rso_assigned_at IS NULL`, [from, to]);
            await client.query('COMMIT');
            console.log(`updated: ${res.rowCount} reviews.`);
        } else {
            await client.query('ROLLBACK');
        }
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
        await pool.end();
    }
};

main().catch((err) => { console.error('\nBACKFILL FAILED:', err); process.exit(1); });
