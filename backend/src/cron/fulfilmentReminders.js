/* ───────────────────────────────────────────────────────────────────────
   Advance-order vendor reminders — a daily digest email to each vendor that
   still has orders pending their action (to confirm + to dispatch). Fires once
   per day (09:30 IST default), guarded by a per-day row in orders.system_flags
   so a restart never double-sends. Uses the vendor mailer (sendVendorOrderEmail).
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { pool } from '../config/db.js';

const SCHEDULE = process.env.ORDERS_REMINDER_CRON || '30 9 * * *';   // 09:30 IST daily
const TZ       = process.env.SALES_CRON_TZ || 'Asia/Kolkata';

let task = null, busy = false;
const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });
const todayYMD = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

const runReminders = async ({ force = false } = {}) => {
    if (busy) return { skipped: 'busy' };
    busy = true;
    try {
        const flag = `vendor-reminders:${todayYMD()}`;
        if (!force) {
            const seen = await pool.query(`SELECT 1 FROM orders.system_flags WHERE flag = $1`, [flag]);
            if (seen.rows.length) return { skipped: 'already-sent-today' };
        }

        const { rows } = await pool.query(`
            SELECT f.vendor_id, v.vendor_name, v.email,
                   COUNT(*) FILTER (WHERE f.stage = 'sent_to_vendor')::int      AS to_confirm,
                   COUNT(*) FILTER (WHERE f.stage = 'confirmed_by_vendor')::int AS to_dispatch,
                   (json_agg(json_build_object('order_no', COALESCE(f.order_no, f.order_id::text))
                             ORDER BY f.sent_at)
                    FILTER (WHERE f.stage IN ('sent_to_vendor','confirmed_by_vendor'))) AS items
              FROM orders.advance_fulfilment f
              JOIN vendors.accounts v ON v.id = f.vendor_id
             WHERE f.stage IN ('sent_to_vendor','confirmed_by_vendor')
               AND v.email IS NOT NULL AND v.is_active IS NOT FALSE
             GROUP BY f.vendor_id, v.vendor_name, v.email`);

        const { sendVendorOrderEmail } = await import('../services/email.service.js');
        let sent = 0;
        for (const r of rows) {
            if ((r.to_confirm + r.to_dispatch) === 0) continue;
            try {
                await sendVendorOrderEmail({
                    to: r.email, kind: 'reminder', vendorName: r.vendor_name,
                    toConfirm: r.to_confirm, toDispatch: r.to_dispatch, items: (r.items || []).slice(0, 12),
                });
                sent += 1;
            } catch (err) {
                console.warn(`[adv-reminders] mail to ${r.email} failed: ${err.message}`);
            }
        }
        await pool.query(
            `INSERT INTO orders.system_flags (flag, note) VALUES ($1, $2) ON CONFLICT (flag) DO NOTHING`,
            [flag, `vendor reminders: ${sent}/${rows.length} sent`]);
        console.log(`[adv-reminders ${stamp()}] sent ${sent} vendor digest email(s)`);
        return { vendors: rows.length, sent };
    } catch (err) {
        console.warn(`[adv-reminders ${stamp()}] failed: ${err.message}`);
        return { error: err.message };
    } finally { busy = false; }
};

export const startFulfilmentRemindersCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, () => runReminders(), { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: advance-order vendor reminders '${SCHEDULE}'  TZ=${TZ}`);
    return task;
};

/** Manual trigger (ignores the once-a-day guard). */
export const runFulfilmentRemindersNow = () => runReminders({ force: true });
