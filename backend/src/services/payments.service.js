/* ───────────────────────────────────────────────────────────────────────
   Payments sync — orchestrates SP fetch → replace partition.

   Public API:
     - syncDay(yyyyMMdd)            single-day refresh (intraday cron)
     - syncMonth(yyyyMM)            full-month refresh (midnight cron)
     - syncCurrentMonth()           helper for cron
     - backfill({ from, to })       sweep monthly across a range
   ─────────────────────────────────────────────────────────────────── */

import { paymentWiseCollection } from './reports.service.js';
import * as storage from './paymentsStorage.service.js';

const MAX_RETRY = 3;
const RETRY_DELAY_MS = 30_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const toDdMmYyyy = (yyyyMMdd) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyyMMdd);
    if (!m) throw new Error(`Invalid date: ${yyyyMMdd}`);
    return `${m[3]}/${m[2]}/${m[1]}`;
};

const runSpWithRetry = async ({ fromDate, toDate }) => {
    let lastErr;
    for (let i = 0; i < MAX_RETRY; i += 1) {
        try {
            const res = await paymentWiseCollection({ fromDate, toDate });
            return res?.rows || [];
        } catch (e) {
            lastErr = e;
            console.warn(`[payments.sync] SP attempt ${i + 1} failed:`, e.message);
            if (i < MAX_RETRY - 1) await sleep(RETRY_DELAY_MS);
        }
    }
    throw lastErr;
};

/** Sync a single day (yyyy-mm-dd). The `opts` arg is accepted for parity
 *  with sales.service.syncDate(date, opts) — the source string flows into
 *  payments.sync_log so we can tell heal-runs from cron-runs in audit. */
export const syncDay = async (yyyyMMdd, opts = {}) => {
    const d = toDdMmYyyy(yyyyMMdd);
    const rows = await runSpWithRetry({ fromDate: d, toDate: d });
    return storage.replaceDay(yyyyMMdd, rows, opts.source || 'sp_PaymentWiseCollection');
};

/** Alias — sales healing calls `syncDate(date, opts)`. We mirror the
 *  name so the heal service can be written identically. */
export const syncDate = syncDay;

/** Sync a full month (yyyy-mm). */
export const syncMonth = async (yyyyMM) => {
    const [y, m] = yyyyMM.split('-').map(Number);
    const first = `${y}-${String(m).padStart(2, '0')}-01`;
    const nextY = m === 12 ? y + 1 : y;
    const nextM = m === 12 ? 1     : m + 1;
    const lastDayDate = new Date(Date.UTC(nextY, nextM - 1, 0));
    const last = `${y}-${String(m).padStart(2, '0')}-${String(lastDayDate.getUTCDate()).padStart(2, '0')}`;
    const rows = await runSpWithRetry({ fromDate: toDdMmYyyy(first), toDate: toDdMmYyyy(last) });
    return storage.replaceMonth(yyyyMM, rows);
};

/* IST month/day — the business runs in Asia/Kolkata. Using the server's
   local (UTC) clock here would, for the first 5.5h of every month boundary,
   sync the WRONG calendar month and skip the previous month's last day.
   todayYmdIST() (defined below) is the single IST source, mirroring sales. */
export const syncCurrentMonth = async () => syncMonth(todayYmdIST().slice(0, 7));

export const syncToday = async () => syncDay(todayYmdIST());

/* Rolling intraday window — sales mirrors this with
   SALES_INTRADAY_WINDOW_DAYS (default 3). Re-syncs today, yesterday, day
   before yesterday in one cron tick. Catches the case where an RSO
   updates yesterday's bills today before EOD — those edits flow into PG
   within 10 min instead of waiting for midnight. */
const INTRADAY_WINDOW_DAYS = Math.max(1, Number(process.env.PAYMENTS_INTRADAY_WINDOW_DAYS || 3));

const addDaysYMD = (yyyyMMdd, days) => {
    const [y, m, d] = String(yyyyMMdd).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d) + days * 24 * 60 * 60 * 1000);
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};

const todayYmdIST = () => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
}).format(new Date());

/** Sync the trailing N days (default 3). Used by the intraday cron. */
export const syncRecentWindow = async ({
    source = 'intraday-cron',
    days   = INTRADAY_WINDOW_DAYS,
} = {}) => {
    const today = todayYmdIST();
    const dates = Array.from({ length: days }, (_, i) => addDaysYMD(today, -(days - 1 - i)));
    const results = [];
    for (const date of dates) {
        try {
            const r = await syncDay(date, { source });
            results.push({ date, ...r });
        } catch (e) {
            console.warn(`[payments.syncRecentWindow] ${date} failed:`, e.message);
            results.push({ date, error: e.message });
        }
    }
    return {
        dates,
        results,
        inserted: results.reduce((s, r) => s + (Number(r.inserted) || 0), 0),
        deleted:  results.reduce((s, r) => s + (Number(r.deleted)  || 0), 0),
        sp_rows:  results.reduce((s, r) => s + (Number(r.sp_rows)  || 0), 0),
    };
};

/** Backfill across months (inclusive). from='2022-01', to='2026-05'. */
export const backfill = async ({ from, to }) => {
    const months = [];
    const [fy, fm] = from.split('-').map(Number);
    const [ty, tm] = to.split('-').map(Number);
    let y = fy, m = fm;
    while (y < ty || (y === ty && m <= tm)) {
        months.push(`${y}-${String(m).padStart(2, '0')}`);
        m += 1;
        if (m > 12) { m = 1; y += 1; }
    }
    const results = [];
    for (const mm of months) {
        try {
            const r = await syncMonth(mm);
            console.log(`[payments.backfill] ${mm} → inserted ${r.inserted}, sp_rows ${r.sp_rows}`);
            results.push({ month: mm, ...r });
        } catch (e) {
            console.error(`[payments.backfill] ${mm} FAILED:`, e.message);
            results.push({ month: mm, error: e.message });
        }
    }
    return results;
};
