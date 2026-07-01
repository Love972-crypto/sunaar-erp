/* ───────────────────────────────────────────────────────────────────────
   Purge back-dated celebration edits.

   Context: before the "current-month only" lock existed, staff could set a
   call status / celebrated flag / photo on a PREVIOUS-month celebration.
   This one-off cleanup removes those bad entries — rows that were TOUCHED
   TODAY (IST) but whose celebration_date falls in an EARLIER calendar month.

   Match rule (IST, Asia/Kolkata):
     · updated_at (IST) = today            → the row was written today
     · celebration_date < first-of-this-month → the celebration is back-dated

   Future-month rows are deliberately NOT touched (someone may legitimately
   pre-set a future celebration today).

   SAFE BY DEFAULT — dry run unless you pass --apply:
     node scripts/purge-backdated-celebrations.mjs            # preview only
     node scripts/purge-backdated-celebrations.mjs --apply    # actually delete

   By default "today" = current IST date. If you run this a day late, pass the
   day the bad edits were made so the match stays correct:
     node scripts/purge-backdated-celebrations.mjs --date=2026-07-01
     node scripts/purge-backdated-celebrations.mjs --date=2026-07-01 --apply

   To delete ONE specific row (or a few), target its id — this overrides the
   date/month filter and touches only the id(s) you pass:
     node scripts/purge-backdated-celebrations.mjs --id=2215           # preview
     node scripts/purge-backdated-celebrations.mjs --id=2215 --apply   # delete
     node scripts/purge-backdated-celebrations.mjs --ids=2215,2301 --apply

   It prints the target DB host so you can confirm you're on the right server.
   ─────────────────────────────────────────────────────────────────── */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const APPLY = process.argv.includes('--apply');
const TZ    = 'Asia/Kolkata';

/* Target specific celebration id(s) — precise single/multi-row delete.
   e.g. --id=2215  or  --ids=2215,2301  (overrides the date/month filter). */
const idsArg = (process.argv.find((a) => a.startsWith('--id=') || a.startsWith('--ids=')) || '').split('=')[1] || '';
const ids    = idsArg.split(',').map((s) => s.trim()).filter(Boolean);
if (idsArg && (!ids.length || ids.some((s) => !/^\d+$/.test(s)))) {
    console.error('Bad --id= value. Use numeric id(s), e.g. --id=2215 or --ids=2215,2301');
    process.exit(1);
}
const BY_ID = ids.length > 0;

const dateArg = (process.argv.find((a) => a.startsWith('--date=')) || '').slice(7);
if (dateArg && !/^\d{4}-\d{2}-\d{2}$/.test(dateArg)) {
    console.error('Bad --date= value. Use YYYY-MM-DD, e.g. --date=2026-07-01');
    process.exit(1);
}

const istToday      = dateArg || new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date()); // YYYY-MM-DD
const istMonthStart = `${istToday.slice(0, 7)}-01`;                                                      // YYYY-MM-01

/* WHERE shared by preview, breakdown and delete. Two modes:
     · by id   → exact rows      (params: $1 = id[])
     · by date → touched today + back-dated (params: $1 = today, $2 = month start) */
const WHERE = BY_ID
    ? `id = ANY($1::bigint[])`
    : `(updated_at AT TIME ZONE '${TZ}')::date = $1::date AND celebration_date < $2::date`;
const whereCe = BY_ID
    ? `ce.id = ANY($1::bigint[])`
    : `(ce.updated_at AT TIME ZONE '${TZ}')::date = $1::date AND ce.celebration_date < $2::date`;

const params = BY_ID ? [ids] : [istToday, istMonthStart];

const log = (...a) => console.log(...a);

try {
    log('─────────────────────────────────────────────────────────────');
    log(`  DB host : ${process.env.DB_HOST}   db: ${process.env.DB_NAME}`);
    log(`  Today   : ${istToday} (IST)`);
    log(`  Deletes : ${BY_ID ? `celebration id(s) ${ids.join(', ')}` : `celebrations TOUCHED ${istToday} (IST) with celebration_date < ${istMonthStart}`}`);
    log(`  Mode    : ${APPLY ? '⚠  APPLY (will DELETE)' : 'DRY RUN (no changes)'}`);
    log('─────────────────────────────────────────────────────────────');

    const summary = (await pool.query(`
        SELECT count(*)::int                                         AS total,
               count(*) FILTER (WHERE photo_data IS NOT NULL)::int   AS with_photo,
               count(*) FILTER (WHERE celebrated)::int               AS celebrated,
               count(*) FILTER (WHERE call_status <> 'pending')::int AS status_set
          FROM crm.celebrations
         WHERE ${WHERE}`, params)).rows[0];

    log(`Matched rows: ${summary.total}`);
    log(`  · with photo      : ${summary.with_photo}`);
    log(`  · marked celebrated: ${summary.celebrated}`);
    log(`  · call status set  : ${summary.status_set}`);

    if (summary.total === 0) {
        log('\nNothing to purge. Exiting.');
    } else {
        const byMonth = (await pool.query(`
            SELECT to_char(date_trunc('month', celebration_date), 'YYYY-MM') AS month, count(*)::int AS n
              FROM crm.celebrations
             WHERE ${WHERE}
             GROUP BY 1 ORDER BY 1`, params)).rows;
        log('\nBy celebration month:');
        for (const r of byMonth) log(`  ${r.month} : ${r.n}`);

        const sample = (await pool.query(`
            SELECT ce.id, b.code AS showroom, ce.cust_id, c.name,
                   to_char(ce.celebration_date, 'YYYY-MM-DD') AS celebration_date,
                   ce.call_status, ce.celebrated,
                   (ce.photo_data IS NOT NULL) AS has_photo,
                   to_char(ce.created_at AT TIME ZONE '${TZ}', 'YYYY-MM-DD HH24:MI') AS created_ist,
                   to_char(ce.updated_at AT TIME ZONE '${TZ}', 'YYYY-MM-DD HH24:MI') AS updated_ist,
                   ce.wished_by_name
              FROM crm.celebrations ce
              JOIN core.branches   b ON b.id = ce.branch_id
              LEFT JOIN crm.customers c ON c.branch_id = ce.branch_id AND c.cust_id = ce.cust_id
             WHERE ${whereCe}
             ORDER BY ce.celebration_date, b.code, ce.cust_id
             LIMIT 50`, params)).rows;
        log(`\nSample (up to 50 of ${summary.total}):`);
        console.table(sample);

        if (!APPLY) {
            log('\nDRY RUN only — nothing deleted. Re-run with --apply to delete these rows.');
        } else {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const del = await client.query(
                    `DELETE FROM crm.celebrations WHERE ${WHERE} RETURNING id`, params);
                await client.query('COMMIT');
                log(`\n✓ Deleted ${del.rowCount} row(s).`);
            } catch (e) {
                await client.query('ROLLBACK');
                throw e;
            } finally {
                client.release();
            }
        }
    }
} catch (err) {
    console.error('purge-backdated-celebrations failed:', err.message);
    process.exitCode = 1;
} finally {
    await pool.end();
}
