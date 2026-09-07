/*  migrate-floor-managers.mjs
    ─────────────────────────────────────────────────────────────────────
    ONE-SHOT data migration (2026-09): move Floor Managers out of the
    non-login hr.staff roster into hr.employees as real login accounts
    with role 'floor_manager' — same rights as 'manager'.

    Deliberately NOT in backend/db/: migrate.js re-runs every file it
    lists on every deploy, and this is one-shot data carrying an
    owner-supplied email map plus a password hash that must be COMPUTED,
    never committed.

    WHY THE ORDER MATTERS
      targets.service.js computeStaffPayout must ALREADY read both tables
      (the UNION roster) before this runs. If it still reads hr.staff
      only, moving these rows returns an empty floor_manager roster —
      zero payout, no error, nobody notices. This script refuses to
      commit if the roster count moves.

      DRY RUN (default):  node scripts/migrate-floor-managers.mjs
      APPLY:              node scripts/migrate-floor-managers.mjs --apply
    ───────────────────────────────────────────────────────────────────── */
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { pool } from '../src/config/db.js';

/* ── FILL THIS IN before running with --apply ──────────────────────────
   One real, unique email per emp_code. hr.employees.email is UNIQUE NOT
   NULL and login is by email only, so there is no way around this. Real
   mailboxes also keep the OTP forgot-password flow working for them. */
const EMAILS = {
    '150':  '***REDACTED***',           // Raman Malhotra        · CHK
    '394':  '***REDACTED***',     // Nishu Chauhan         · DLK
    '387':  '***REDACTED***',       // Suraj Bansal          · DRG
    '395':  '***REDACTED***',     // Bhupender             · DRG
    '347':  '***REDACTED***',  // Hansul Swami          · JMI
    '342':  '***REDACTED***',     // Sanjay Kumar Yadav    · MMK
    '1141': '***REDACTED***',              // Ajeet Kumar Yadav     · N18
    '1142': '***REDACTED***',     // Sachin Kumar          · N18
    '507':  '***REDACTED***',              // Vinod Kumar Bhatnagar · PRA
    '560':  '***REDACTED***',      // Shreya S Pandey       · PRA
};

/* The owner's sheet listed three more people as Floor Managers who are NOT
   hr.staff floor_manager rows, so this script deliberately does not touch
   them — the pre-flight would reject them anyway:
     618 Manjeet Kaur  — already a LOGIN account, but with role 'user' (RSO)
     624 Jayant Kumar  — not in the database at all
     625 Nikhil Sharma — not in the database at all
   Each needs a decision, not a migration. See
   docs/FLOOR_MANAGER_MIGRATION_GAPS.md. */

const INITIAL_PASSWORD = '***REDACTED***';
const BCRYPT_COST = 12;                  // matches user.service.js + auth.controller.js
const APPLY = process.argv.includes('--apply');

const line = '─'.repeat(72);
const banner = (t) => console.log('\n' + line + '\n' + t + '\n' + line);
const die = (msg) => { console.error('\n✗ ' + msg + '\n'); process.exitCode = 1; };

/* The exact roster computeStaffPayout builds. This number must not move. */
const ROSTER_SQL = `
    SELECT emp_code, full_name, branch_id FROM (
        SELECT emp_code, full_name, branch_id FROM employees
         WHERE role=$1 AND is_active=TRUE AND branch_id IS NOT NULL
        UNION
        SELECT emp_code, full_name, branch_id FROM staff
         WHERE staff_role=$1 AND is_active=TRUE
    ) roster ORDER BY full_name`;

const rosterCount = async (client = pool) =>
    (await client.query(ROSTER_SQL, ['floor_manager'])).rowCount;

const run = async () => {
    banner(APPLY
        ? 'FLOOR MANAGER MIGRATION — APPLY'
        : 'FLOOR MANAGER MIGRATION — DRY RUN (nothing is written)');

    /* ── 1. Who is actually there ─────────────────────────────────────── */
    const { rows: pending } = await pool.query(`
        SELECT s.emp_code, s.full_name, s.branch_id, b.code AS showroom, s.is_active
          FROM staff s
          LEFT JOIN core.branches b ON b.id = s.branch_id
         WHERE s.staff_role = 'floor_manager'
         ORDER BY b.code, s.emp_code`);

    const before = await rosterCount();
    console.log('hr.staff floor_manager rows : ' + pending.length);
    console.log('payout roster (both tables) : ' + before);
    if (!pending.length) { console.log('\nNothing left to migrate.'); return; }
    console.table(pending);

    /* ── 2. Pre-flight — every check here guards a silent corruption ──── */
    const problems = [];
    const seen = new Map();
    for (const p of pending) {
        const email = String(EMAILS[p.emp_code] || '').trim().toLowerCase();
        if (!email) { problems.push(p.emp_code + ' ' + p.full_name + ': no email supplied'); continue; }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            problems.push(p.emp_code + ': "' + email + '" is not a valid email'); continue;
        }
        if (seen.has(email)) {
            problems.push(p.emp_code + ': email "' + email + '" already used by ' + seen.get(email)); continue;
        }
        seen.set(email, p.emp_code);
        /* branch_ids drives allowedBranchIds()/branchScope(). A row without a
           branch logs in fine and then renders every page empty, with no error. */
        if (!p.branch_id) problems.push(p.emp_code + ' ' + p.full_name + ': no branch_id');
    }
    const extra = Object.keys(EMAILS).filter((c) => !pending.some((p) => p.emp_code === c));
    if (extra.length) problems.push('EMAILS lists emp_codes not in hr.staff: ' + extra.join(', '));

    /* findAccountByEmail searches admins -> employees -> vendors in order, so a
       collision in ANY of the three silently shadows the wrong account. */
    if (seen.size) {
        const emails = [...seen.keys()];
        const { rows: clash } = await pool.query(`
            SELECT LOWER(email) AS email, 'identity.admins'  AS tbl FROM identity.admins  WHERE LOWER(email) = ANY($1)
            UNION ALL
            SELECT LOWER(email),           'hr.employees'         FROM hr.employees      WHERE LOWER(email) = ANY($1)
            UNION ALL
            SELECT LOWER(email),           'vendors.accounts'     FROM vendors.accounts  WHERE LOWER(email) = ANY($1)`,
        [emails]);
        for (const c of clash) problems.push('email "' + c.email + '" already exists in ' + c.tbl);
    }

    const { rows: codeClash } = await pool.query(`
        SELECT e.emp_code, e.full_name, e.role
          FROM hr.employees e
         WHERE UPPER(TRIM(e.emp_code)) = ANY($1::text[])`,
    [pending.map((p) => p.emp_code.trim().toUpperCase())]);
    for (const c of codeClash) {
        problems.push('emp_code ' + c.emp_code + ' is already a Users account ('
            + c.full_name + ', ' + c.role + ')');
    }

    if (problems.length) {
        banner('PRE-FLIGHT FAILED — ' + problems.length + ' problem(s)');
        problems.forEach((p) => console.error('  • ' + p));
        return die('Nothing was written. Fix the above and re-run.');
    }
    console.log('\n✓ pre-flight clean — unique, unused, well-formed emails; every row has a branch.');

    if (!APPLY) {
        banner('DRY RUN — re-run with --apply to write');
        pending.forEach((p) => console.log('  would move ' + p.emp_code + ' ' + p.full_name
            + ' (' + p.showroom + ')  ->  hr.employees / floor_manager'));
        return;
    }

    /* ── 3. Move them, all or nothing ─────────────────────────────────── */
    const hash = await bcrypt.hash(INITIAL_PASSWORD, BCRYPT_COST);
    const client = await pool.connect();
    const moved = [];
    try {
        await client.query('BEGIN');
        for (const p of pending) {
            const { rows } = await client.query(`
                INSERT INTO employees (emp_code, full_name, email, password_hash, role,
                                       branch_id, branch_ids, is_active)
                SELECT s.emp_code, s.full_name, LOWER($2), $3, 'floor_manager',
                       s.branch_id, ARRAY[s.branch_id], s.is_active
                  FROM staff s
                 WHERE s.staff_role = 'floor_manager' AND s.emp_code = $1
                ON CONFLICT (emp_code) DO NOTHING
             RETURNING emp_code, full_name, email, branch_id, branch_ids`,
            [p.emp_code, EMAILS[p.emp_code].trim(), hash]);
            if (rows.length) moved.push(rows[0]);
        }

        /* Drop the Staff row only once its Users row demonstrably exists. */
        const del = await client.query(`
            DELETE FROM staff s
             WHERE s.staff_role = 'floor_manager'
               AND EXISTS (SELECT 1 FROM employees e
                            WHERE UPPER(TRIM(e.emp_code)) = UPPER(TRIM(s.emp_code)))`);

        const after = await rosterCount(client);
        if (after !== before) {
            await client.query('ROLLBACK');
            return die('ABORTED: payout roster would change ' + before + ' -> ' + after
                + '. That means computeStaffPayout is not reading both tables yet — '
                + 'ship the UNION roster fix in targets.service.js first.');
        }

        await client.query('COMMIT');
        banner('DONE — ' + moved.length + ' moved, ' + del.rowCount + ' staff rows removed');
        console.table(moved);
        console.log('payout roster unchanged: ' + before + ' -> ' + after);
        console.log('\nInitial password for all of them is "' + INITIAL_PASSWORD
            + '" — tell them to change it on first login.');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
};

run()
    .catch((err) => { console.error('\n✗ Migration failed:', err.message); process.exitCode = 1; })
    .finally(() => pool.end());
