/* Import Google-review Excel exports into google_reviews.reviews.

   Usage:
     node scripts/import-google-reviews.js <file.xlsx|file.csv> [--dry]

   Expected headers (case/space-insensitive — "RSO NAme" etc. all match):
     Date | Showroom Code | Name | Comment | Reply | Rating | RSO Name | Emp Code

   Behaviour:
     - Resolves Showroom Code → core.branches.id (unknown codes are skipped
       and reported — the row is NEVER guessed).
     - Rating words (FIVE/FOUR/…) and numerics both parse to 1–5.
     - A blank Emp Code is filled from RSO Name when exactly one active RSO
       of that showroom has that name (google_reviews.match_rso).
     - Idempotent: ON CONFLICT (branch_id, review_ts, customer_name)
       updates comment/reply/rating/RSO in place. Re-running the same file
       is safe; an edited reply in the sheet flows into the row.
     - One transaction per run; writes a google_reviews.import_log row.
     - Manual script by design — do not wire into cron/boot. */

import 'dotenv/config';
import path from 'node:path';
import xlsx from 'xlsx';
import { pool } from '../src/config/db.js';

/* ─── tiny arg parse ──────────────────────────────────────────────────── */
const args = process.argv.slice(2).filter(Boolean);
const dry = args.includes('--dry');
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
    console.error('Usage: node scripts/import-google-reviews.js <file.xlsx|file.csv> [--dry]');
    process.exit(1);
}

/* ─── header + value helpers ─────────────────────────────────────────── */
const normKey = (k) => String(k || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Canonical field ← list of normalized header aliases
const HEADERS = {
    date:     ['date', 'reviewdate', 'datetime'],
    branch:   ['showroomcode', 'branchcode', 'showroom', 'branch'],
    name:     ['name', 'customername', 'customer'],
    comment:  ['comment', 'review', 'comments'],
    reply:    ['reply', 'response', 'ourreply'],
    rating:   ['rating', 'stars', 'star'],
    rsoName:  ['rsoname', 'rso'],
    empCode:  ['empcode', 'empid', 'employeecode', 'rsoempcode'],
};

const pickFields = (row) => {
    const byNorm = {};
    for (const [k, v] of Object.entries(row)) byNorm[normKey(k)] = v;
    const out = {};
    for (const [field, aliases] of Object.entries(HEADERS)) {
        for (const a of aliases) {
            if (a in byNorm && byNorm[a] !== '') { out[field] = byNorm[a]; break; }
        }
    }
    return out;
};

const RATING_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const parseRating = (v) => {
    if (v == null || v === '') return { rating: null, raw: null };
    const raw = String(v).trim();
    const word = RATING_WORDS[raw.toLowerCase()];
    if (word) return { rating: word, raw };
    const n = Math.round(Number(raw));
    if (Number.isFinite(n) && n >= 1 && n <= 5) return { rating: n, raw };
    return { rating: null, raw };
};

const parseTs = (v) => {
    if (v instanceof Date && !Number.isNaN(v.getTime())) return v;
    const d = new Date(String(v).trim());
    return Number.isNaN(d.getTime()) ? null : d;
};

const parseEmpCode = (v) => {
    const n = parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10);
    return Number.isFinite(n) ? n : null;
};

const cleanText = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

/* ─── main ───────────────────────────────────────────────────────────── */
const main = async () => {
    const abs = path.resolve(file);
    console.log('━'.repeat(64));
    console.log(`  Google Reviews import ${dry ? '(DRY RUN — no writes)' : ''}`);
    console.log(`  file: ${abs}`);
    console.log('━'.repeat(64));

    const wb = xlsx.readFile(abs, { cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = xlsx.utils.sheet_to_json(ws, { defval: '', raw: true });
    console.log(`rows in sheet: ${rows.length}`);
    if (!rows.length) { console.log('Nothing to do.'); process.exit(0); }

    // Branch map: UPPER(code) → id
    const { rows: branches } = await pool.query('SELECT id, UPPER(code) AS code FROM core.branches');
    const branchByCode = Object.fromEntries(branches.map((b) => [b.code, b.id]));

    const skipped = {};         // reason → { count, samples[] }
    const skip = (reason, sample) => {
        skipped[reason] ??= { count: 0, samples: [] };
        skipped[reason].count++;
        if (skipped[reason].samples.length < 5) skipped[reason].samples.push(sample);
    };

    let inserted = 0, updated = 0;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        for (const row of rows) {
            const f = pickFields(row);

            const ts = parseTs(f.date);
            if (!ts) { skip('bad-or-missing date', String(f.date).slice(0, 40)); continue; }

            const code = cleanText(f.branch).toUpperCase();
            const branchId = branchByCode[code];
            if (!branchId) { skip(`unknown branch code "${code || '(blank)'}"`, cleanText(f.name)); continue; }

            const { rating, raw: ratingRaw } = parseRating(f.rating);

            const res = await client.query(
                `INSERT INTO google_reviews.reviews
                    (branch_id, review_ts, customer_name, comment, reply,
                     rating, rating_raw, rso_name, rso_emp_code,
                     branch_code_snapshot, last_source, raw_row)
                 -- No Emp Code in the sheet: the RSO Name is matched to the one
                 -- active RSO of that showroom it names (google_reviews.match_rso).
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
                         COALESCE($9::int, google_reviews.match_rso($1::int, $8::text)),
                         $10,$11,$12)
                 -- A manual RSO decision (assign or admin clear, both stamp
                 -- rso_assigned_at) survives a re-import; see ingest_review.
                 ON CONFLICT (branch_id, review_ts, customer_name) DO UPDATE SET
                    comment              = EXCLUDED.comment,
                    reply                = EXCLUDED.reply,
                    rating               = EXCLUDED.rating,
                    rating_raw           = EXCLUDED.rating_raw,
                    rso_name             = CASE WHEN google_reviews.reviews.rso_assigned_at IS NOT NULL
                                                THEN google_reviews.reviews.rso_name
                                                ELSE EXCLUDED.rso_name END,
                    rso_emp_code         = CASE WHEN google_reviews.reviews.rso_assigned_at IS NOT NULL
                                                THEN google_reviews.reviews.rso_emp_code
                                                ELSE EXCLUDED.rso_emp_code END,
                    branch_code_snapshot = EXCLUDED.branch_code_snapshot,
                    last_synced_at       = NOW(),
                    last_source          = EXCLUDED.last_source,
                    raw_row              = EXCLUDED.raw_row
                 RETURNING (xmax = 0) AS is_insert`,
                [
                    branchId, ts.toISOString(), cleanText(f.name),
                    cleanText(f.comment) || null, cleanText(f.reply) || null,
                    rating, ratingRaw,
                    cleanText(f.rsoName) || null, parseEmpCode(f.empCode),
                    code, path.basename(abs), JSON.stringify(row),
                ],
            );
            res.rows[0].is_insert ? inserted++ : updated++;
        }

        const skippedTotal = Object.values(skipped).reduce((a, s) => a + s.count, 0);
        if (!dry) {
            await client.query(
                `INSERT INTO google_reviews.import_log
                    (source_file, rows_in_file, inserted, updated, skipped, skipped_detail)
                 VALUES ($1,$2,$3,$4,$5,$6)`,
                [path.basename(abs), rows.length, inserted, updated, skippedTotal, JSON.stringify(skipped)],
            );
            await client.query('COMMIT');
        } else {
            await client.query('ROLLBACK');
        }

        console.log('\n[result]');
        console.log(`  inserted: ${inserted}`);
        console.log(`  updated:  ${updated}`);
        console.log(`  skipped:  ${skippedTotal}`);
        for (const [reason, s] of Object.entries(skipped)) {
            console.log(`    - ${reason}: ${s.count}  e.g. ${s.samples.join(' | ')}`);
        }
        if (dry) console.log('\nDRY RUN — transaction rolled back, nothing written.');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
        await pool.end();
    }
};

main().catch((err) => { console.error('\nIMPORT FAILED:', err); process.exit(1); });
