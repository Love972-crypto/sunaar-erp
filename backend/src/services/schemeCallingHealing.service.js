/* Roster-driven healing for the scheme-customer snapshot.
   One global SP refresh is sufficient to test every pending branch; no legacy
   BOID map is used. */

import { pool } from '../config/db.js';
import { syncSchemeCallingSource } from './schemeCallingSource.service.js';

const TZ = process.env.SALES_CRON_TZ || 'Asia/Kolkata';
const MAX_ATTEMPTS = Math.max(1, Number(process.env.SCHEME_CALLING_HEAL_MAX_ATTEMPTS || 8));
const BACKOFF_MINUTES = [10, 30, 60, 120, 360, 720, 1440, 1440];

const todayYmd = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

/** Queue every already-open roster branch whose latest persisted coverage is
 * missing (including a just-added branch with no branch_sync row yet). */
export const detectAndQueueMissing = async () => {
    const today = todayYmd();
    const { rows } = await pool.query(`
        WITH expected AS (
            SELECT id, code
              FROM core.v_active_branches
             WHERE is_active=TRUE
               AND active_since IS NOT NULL
               AND active_since <= $1::date
        ), missing AS (
            SELECT e.id, e.code
              FROM expected e
              LEFT JOIN kitty.scheme_calling_branch_sync s ON s.branch_id=e.id
             WHERE s.branch_id IS NULL OR s.coverage_state='missing'
        )
        INSERT INTO kitty.scheme_calling_heal_queue (branch_id, branch_code)
        SELECT id, code FROM missing
        ON CONFLICT (branch_id) DO UPDATE SET
            branch_code=EXCLUDED.branch_code,
            status='pending', next_attempt_at=NOW(), healed_at=NULL,
            attempt_count=0, last_error=NULL
        WHERE kitty.scheme_calling_heal_queue.status='healed'
        RETURNING branch_id, branch_code`, [today]);
    return { queued: rows.length, branches: rows };
};

export const reapCovered = async () => {
    const { rowCount } = await pool.query(`
        UPDATE kitty.scheme_calling_heal_queue q
           SET status='healed', healed_at=NOW(), last_error=NULL
          FROM kitty.scheme_calling_branch_sync s
         WHERE s.branch_id=q.branch_id AND s.coverage_state='covered'
           AND q.status <> 'healed'`);
    return rowCount;
};

export const processHealQueue = async () => {
    const reaped = await reapCovered();
    const { rows } = await pool.query(`
        SELECT branch_id, branch_code, attempt_count
          FROM kitty.scheme_calling_heal_queue
         WHERE status='pending' AND next_attempt_at <= NOW()
         ORDER BY first_detected_at, branch_id
         LIMIT 1`);
    const target = rows[0];
    if (!target) return { reaped, attempts: 0, healed: 0, stillPending: 0, stuck: 0 };

    let errorText = null;
    try {
        const result = await syncSchemeCallingSource({ source: 'auto-heal' });
        if (result.status === 'partial') {
            errorText = `Full refresh remained partial; ${target.branch_code} is still missing.`;
        }
    } catch (error) {
        errorText = String(error?.message || error);
    }

    const coverage = await pool.query(`
        SELECT coverage_state
          FROM kitty.scheme_calling_branch_sync
         WHERE branch_id=$1`, [target.branch_id]);
    if (coverage.rows[0]?.coverage_state === 'covered') {
        await pool.query(`
            UPDATE kitty.scheme_calling_heal_queue
               SET status='healed', healed_at=NOW(), last_attempt_at=NOW(),
                   attempt_count=attempt_count+1, last_error=NULL
             WHERE branch_id=$1`, [target.branch_id]);
        return { reaped, attempts: 1, healed: 1, stillPending: 0, stuck: 0 };
    }

    const attempts = Number(target.attempt_count) + 1;
    if (attempts >= MAX_ATTEMPTS) {
        await pool.query(`
            UPDATE kitty.scheme_calling_heal_queue
               SET status='stuck', last_attempt_at=NOW(), attempt_count=$2,
                   last_error=$3
             WHERE branch_id=$1`, [target.branch_id, attempts, errorText || 'Branch remains absent.']);
        return { reaped, attempts: 1, healed: 0, stillPending: 0, stuck: 1 };
    }

    const delay = BACKOFF_MINUTES[Math.min(attempts - 1, BACKOFF_MINUTES.length - 1)];
    await pool.query(`
        UPDATE kitty.scheme_calling_heal_queue
           SET last_attempt_at=NOW(), attempt_count=$2,
               next_attempt_at=NOW() + ($3::text || ' minutes')::interval,
               last_error=$4
         WHERE branch_id=$1`, [target.branch_id, attempts, delay, errorText || 'Branch remains absent.']);
    return { reaped, attempts: 1, healed: 0, stillPending: 1, stuck: 0 };
};

export const healingStatus = async () => {
    const [summary, rows] = await Promise.all([
        pool.query(`
            SELECT status, COUNT(*)::int AS count
              FROM kitty.scheme_calling_heal_queue
             GROUP BY status ORDER BY status`),
        pool.query(`
            SELECT branch_id, branch_code, status, attempt_count,
                   first_detected_at, last_attempt_at, next_attempt_at,
                   healed_at, last_error
              FROM kitty.scheme_calling_heal_queue
             ORDER BY status, next_attempt_at, branch_code`),
    ]);
    return { summary: summary.rows, rows: rows.rows };
};
