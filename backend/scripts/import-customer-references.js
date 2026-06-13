/* Import the showroom customer-reference (referral) register into
   customer_reference.referrals.

   Usage:
     node scripts/import-customer-references.js <file.xlsx|file.csv> [--dry]

   Expected headers (case/space-insensitive):
     Date | Showroom Code | Emp ID | Emp Name | Who gave the reference? |
     Referred Customer Name | Referred Customer Mobile

   Behaviour:
     - Resolves Showroom Code → core.branches.id (unknown codes skipped +
       reported, never guessed).
     - "Date" accepts Excel date cells AND "04-Jan-2026" style text.
     - Mobile is normalized to digits-only; rows without a usable mobile
       or Emp ID are skipped (a reference needs a callable number and an
       accountable RSO).
     - Idempotent: ON CONFLICT (branch_id, ref_date, rso_emp_code,
       referred_mobile) updates names in place — same file can re-run.
     - One transaction per run; writes a customer_reference.import_log row.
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
    console.error('Usage: node scripts/import-customer-references.js <file.xlsx|file.csv> [--dry]');
    process.exit(1);
}

/* ─── header + value helpers ─────────────────────────────────────────── */
const normKey = (k) => String(k || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const HEADERS = {
    date:        ['date', 'refdate', 'referencedate'],
    branch:      ['showroomcode', 'branchcode', 'showroom', 'branch'],
    empCode:     ['empid', 'empcode', 'employeeid', 'rsoempcode'],
    empName:     ['empname', 'employeename', 'rsoname', 'rso'],
    referrer:    ['whogavethereference', 'referencegivenby', 'referrer', 'referrername'],
    refName:     ['referredcustomername', 'referredname', 'customername'],
    refMobile:   ['referredcustomermobile', 'referredmobile', 'mobile', 'mobileno'],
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

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/* "04-Jan-2026" / "4 Jan 2026" / Excel Date cell / ISO → 'YYYY-MM-DD' */
const parseDateYMD = (v) => {
    if (v instanceof Date && !Number.isNaN(v.getTime())) {
        return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
    }
    const s = String(v ?? '').trim();
    const m = s.match(/^(\d{1,2})[\s\-/]([A-Za-z]{3,})[\s\-/](\d{4})$/);
    if (m) {
        const mon = MONTHS[m[2].slice(0, 3).toLowerCase()];
        if (mon != null) return `${m[3]}-${String(mon + 1).padStart(2, '0')}-${String(+m[1]).padStart(2, '0')}`;
    }
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    return null;
};

const parseEmpCode = (v) => {
    const n = parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10);
    return Number.isFinite(n) ? n : null;
};

/* digits-only; Excel often stores mobiles as numbers — String() is exact
   for integers in this range. 7+ digits required to count as callable. */
const parseMobile = (v) => {
    const digits = String(v ?? '').replace(/\D/g, '');
    return digits.length >= 7 ? digits : null;
};

const cleanText = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

/* ─── main ───────────────────────────────────────────────────────────── */
const main = async () => {
    const abs = path.resolve(file);
    console.log('━'.repeat(64));
    console.log(`  Customer Reference import ${dry ? '(DRY RUN — no writes)' : ''}`);
    console.log(`  file: ${abs}`);
    console.log('━'.repeat(64));

    const wb = xlsx.readFile(abs, { cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = xlsx.utils.sheet_to_json(ws, { defval: '', raw: true });
    console.log(`rows in sheet: ${rows.length}`);
    if (!rows.length) { console.log('Nothing to do.'); process.exit(0); }

    const { rows: branches } = await pool.query('SELECT id, UPPER(code) AS code FROM core.branches');
    const branchByCode = Object.fromEntries(branches.map((b) => [b.code, b.id]));

    const skipped = {};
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

            const ymd = parseDateYMD(f.date);
            if (!ymd) { skip('bad-or-missing date', String(f.date).slice(0, 40)); continue; }

            const code = cleanText(f.branch).toUpperCase();
            const branchId = branchByCode[code];
            if (!branchId) { skip(`unknown branch code "${code || '(blank)'}"`, cleanText(f.refName)); continue; }

            const empCode = parseEmpCode(f.empCode);
            if (empCode == null) { skip('missing emp id', `${ymd} ${cleanText(f.empName)}`); continue; }

            const mobile = parseMobile(f.refMobile);
            if (!mobile) { skip('missing/short mobile', `${ymd} ${cleanText(f.refName)}`); continue; }

            const res = await client.query(
                `INSERT INTO customer_reference.referrals
                    (branch_id, ref_date, rso_emp_code, referred_mobile,
                     rso_name, referrer_name, referred_name,
                     branch_code_snapshot, last_source, raw_row)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                 ON CONFLICT (branch_id, ref_date, rso_emp_code, referred_mobile) DO UPDATE SET
                    rso_name             = EXCLUDED.rso_name,
                    referrer_name        = EXCLUDED.referrer_name,
                    referred_name        = EXCLUDED.referred_name,
                    branch_code_snapshot = EXCLUDED.branch_code_snapshot,
                    last_synced_at       = NOW(),
                    last_source          = EXCLUDED.last_source,
                    raw_row              = EXCLUDED.raw_row
                 RETURNING (xmax = 0) AS is_insert`,
                [
                    branchId, ymd, empCode, mobile,
                    cleanText(f.empName) || null, cleanText(f.referrer), cleanText(f.refName),
                    code, path.basename(abs), JSON.stringify(row),
                ],
            );
            res.rows[0].is_insert ? inserted++ : updated++;
        }

        const skippedTotal = Object.values(skipped).reduce((a, s) => a + s.count, 0);
        if (!dry) {
            await client.query(
                `INSERT INTO customer_reference.import_log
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
