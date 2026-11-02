/* ───────────────────────────────────────────────────────────────────────
   Kitty for a reporting date range (Home and Sales dashboards).

   GRAIN — Kitty is never split or pro-rated; only stored windows answer:
   - kitty.monthly_performance: SP_RSO-Wise-New-AND-PreMatured-Reports_HO has
     NO date column; the sync runs it over a month's bounds and stamps the
     rows with period_month (db/kitty-schema.sql). One figure per month.
   - kitty.period_performance, period_no > 0: the same SP over K day-windows
     of a month (targets.incentive_settings.kitty_periods_count ≥ 2,
     "2026-09#P3" in the sync log). One figure per stored window, with its
     own period_start/end.
   - kitty.period_performance, window_kind = 'day' (period_no < 0): the same
     SP over one IST day — the sync records today and yesterday (owner
     decision 24-Sep-2026; migrations/2026_10_01_kitty_day_windows.sql).
     Days before that were never recorded.
   - collections.daily_performance: one row per DAY per RSO in production
     (db/collections-schema.sql). This service still answers collection by
     whole months only: a month's figure is the SUM over the month.
   So a range is answered with the SMALLEST stored month/period window(s)
   that cover it; when those are wider and the range is ONE day with a
   stored day window, that day answers instead, exactly. A day window never
   answers a longer range: daily observations and the source's month/period
   reports can settle at different times, so summing days is not a substitute
   for the corresponding report window. Never a pro-rated or
   estimated share. A window that reaches today is "so far".
   Figures are strict sums: one unknown amount makes the figure unknown, and
   a showroom without rows in a window (a day included) has no figure
   ("No data"), never ₹0. Gross new (new_value_total) is the owner's Kitty
   achievement (kitty-schema.sql, owner rule 2026-06-09) and the figure the
   Home Kitty block headlines.
   ─────────────────────────────────────────────────────────────────── */

import { normalizeReportingBranches, reportingSelection as reportingSelectionAll } from './reportingScope.service.js';
import { withReportingSnapshot } from './reportingSnapshot.service.js';
import { reportingDateRange } from '../utils/reportingDates.js';
import { dateOnly } from '../utils/dateOnly.js';
import { loadReportCertifiedCoverage } from './reportCertifiedCoverage.service.js';

const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const DAY_MS = 86_400_000;
const days = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const monthEnd = (ym) => {
    const end = new Date(0);
    end.setUTCFullYear(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0);
    return end.toISOString().slice(0, 10);
};
/** Every 'YYYY-MM' from `from`'s month through `to`'s month. */
const monthsBetween = (from, to) => {
    const out = [];
    for (let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7)); ; m += 1) {
        if (m > 12) { m = 1; y += 1; }
        const ym = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
        out.push(ym);
        if (ym >= to.slice(0, 7)) return out;
    }
};

/** A month's stored period windows are usable only when they tile the month:
 *  start on the 1st, each next window the day after the last, end on the
 *  month end, one date pair per period and rows in every window. Anything
 *  else (K changed, a sync still catching up) → the month figure only. */
export const usablePeriods = (ym, stored = []) => {
    const sorted = [...stored].sort((a, b) => Number(a.no) - Number(b.no));
    if (sorted.length < 2) return [];
    let expected = `${ym}-01`;
    for (const period of sorted) {
        if (!(Number(period.rows) > 0) || period.start !== expected || period.end < period.start
            || (period.startMax && period.startMax !== period.start) || (period.endMax && period.endMax !== period.end)) return [];
        expected = addDays(period.end, 1);
    }
    return sorted[sorted.length - 1].end === monthEnd(ym) ? sorted.map((p) => ({ no: Number(p.no), start: p.start, end: p.end })) : [];
};

/** The stored day window of a ONE-day range (from = min(to, today)) when
 *  `daysStored` has it; otherwise null. Only single days (see the header). */
const storedDay = ({ from, to, today, daysStored }) => {
    const last = to < today ? to : today;
    if (from !== last || !daysStored?.has(from)) return null;
    return { available: true, pieces: [{ month: from.slice(0, 7), kind: 'day', periodNos: [], start: from, end: from }],
        from, to: from, exact: true, soFar: from >= today };
};

/**
 * The stored windows that answer a range. Pure.
 * @param {{ from, to, today, periodsByMonth?: Map<'YYYY-MM', Array<{no,start,end,rows}>>, periodsAllowed?: boolean,
 *           daysStored?: Set<'YYYY-MM-DD'> }} args
 *   `daysStored`: days with at least one selected showroom observed today or
 *   after that day ended. kittyForRange separately excludes stale showroom
 *   groups; this timestamp check does not certify source completeness.
 * @returns {{ available, reason?, pieces: Array<{ month, kind: 'month'|'periods'|'day', periodNos, start, end }>,
 *             from, to, exact, soFar }}
 *   `to` is clipped to today: no Kitty exists after it. `exact` is true when the
 *   pieces cover exactly the range (through today); otherwise they are the
 *   smallest stored windows that contain it. A month or period window that is
 *   exactly the range stays the answer for historical ranges;
 *   today's stored day takes priority even on a month/period's first day,
 *   when clipping an older aggregate to today would otherwise appear exact.
 *   only when those are wider does a stored day window answer — and only for
 *   a one-day range (through today).
 */
export const resolveKittyWindow = ({ from, to, today, periodsByMonth = new Map(), periodsAllowed = true, daysStored = new Set(), certifiedDays = new Set(), certifiedPeriodsByMonth = new Map() }) => {
    const currentDay = from === today || certifiedDays.has(from) ? storedDay({ from, to, today, daysStored }) : null;
    if (currentDay) return currentDay;
    const covering = coveringWindow({ from, to, today, periodsByMonth, periodsAllowed, certifiedPeriodsByMonth });
    if (!covering.available || covering.exact) return covering;
    return storedDay({ from, to, today, daysStored }) || covering;
};

/** The smallest stored month/period window(s) covering a range (see above). */
const coveringWindow = ({ from, to, today, periodsByMonth, periodsAllowed, certifiedPeriodsByMonth = new Map() }) => {
    if (from > today) return { available: false, reason: 'future', pieces: [], from, to, exact: false, soFar: false };
    const pieces = monthsBetween(from, to).map((ym) => {
        const first = `${ym}-01`, last = monthEnd(ym);
        const sub = { from: from > first ? from : first, to: to < last ? to : last };
        if (sub.from > today) return null;                                   // nothing recorded yet
        const candidates = [{ month: ym, kind: 'month', periodNos: [], start: first, end: last }];
        // A current-config certified period can answer its exact canonical
        // bounds even when other periods contain no physical rows. No invented
        // storage/row count is needed to make a certified empty selectable.
        if (periodsAllowed) for (const period of certifiedPeriodsByMonth.get(ym) || [])
            candidates.push({ month: ym, kind: 'periods', periodNos: [period.no], start: period.start, end: period.end });
        const periods = periodsAllowed ? usablePeriods(ym, periodsByMonth.get(ym) || []) : [];
        for (let i = 0; i < periods.length; i += 1) {
            for (let j = i; j < periods.length; j += 1) {
                if (i === 0 && j === periods.length - 1) continue;           // all periods = the month; the month table is the headline
                candidates.push({ month: ym, kind: 'periods', periodNos: periods.slice(i, j + 1).map((p) => p.no),
                    start: periods[i].start, end: periods[j].end });
            }
        }
        const covering = candidates.filter((c) => c.start <= sub.from && c.end >= sub.to);
        covering.sort((a, b) => days(a.start, a.end) - days(b.start, b.end) || (a.kind === 'month' ? -1 : 1));
        return { piece: covering[0], sub };
    }).filter(Boolean);
    if (!pieces.length) return { available: false, reason: 'future', pieces: [], from, to, exact: false, soFar: false };
    const clip = (value) => (value < today ? value : today);
    const exact = pieces.every(({ piece, sub }) => piece.start === sub.from && clip(piece.end) === clip(sub.to));
    const lastEnd = pieces[pieces.length - 1].piece.end;
    return {
        available: true,
        pieces: pieces.map(({ piece }) => piece),
        from: pieces[0].piece.start,
        to: clip(lastEnd),
        exact,
        soFar: lastEnd >= today,
    };
};

/* Sales expected-sets are selling showrooms only, as on every sales figure. */
const reportingSelection = (user, branchCode, branchCodes, opts = {}) =>
    reportingSelectionAll(user, branchCode, branchCodes, { ...opts, sellingOnly: true });
const strict = (column) => `(CASE WHEN COUNT(*) FILTER (WHERE ${column} IS NULL) > 0 THEN NULL ELSE SUM(${column}) END)`;
const num = (value) => (value == null || !Number.isFinite(Number(value)) ? null : Number(value));

/** Per-showroom strict sums over the pieces. A showroom not yet open for a
 *  piece skips it; an open showroom with no rows in a piece has no figure. */
const combine = (selection, pieces, rowsByPiece, measures) => {
    const stores = selection.selected.map((branch) => {
        const since = dateOnly(branch.active_since);
        const open = pieces.filter((piece) => since && since <= piece.end);
        const base = { branch_id: Number(branch.id), branch_code: branch.code, branch_name: branch.name };
        if (!open.length) return { ...base, status: since ? 'not_open' : 'registered', ...Object.fromEntries(measures.map((m) => [m, null])) };
        const found = open.map((piece) => rowsByPiece.get(piece)?.get(Number(branch.id)));
        if (found.some((row) => !row)) return { ...base, status: 'no_rows', ...Object.fromEntries(measures.map((m) => [m, null])) };
        const sum = (m) => (found.some((row) => num(row[m]) == null) ? null : found.reduce((total, row) => total + Number(row[m]), 0));
        const certified = found.filter(row => row.coverageSource === 'certified_empty');
        return { ...base, status: 'ok', ...Object.fromEntries(measures.map((m) => [m, sum(m)])),
            ...(certified.length ? { coverageSource: certified.length === found.length ? 'certified_empty' : 'observed_and_certified_empty',
                verifiedAsOf: certified.map(row => row.verifiedAsOf).sort()[0] } : {}) };
    });
    const withFigures = stores.filter((store) => store.status === 'ok');
    const eligible = stores.filter((store) => !['not_open', 'registered'].includes(store.status)).length;
    const total = Object.fromEntries(measures.map((m) => [m,
        withFigures.length && withFigures.every((store) => store[m] != null) ? withFigures.reduce((sum, store) => sum + store[m], 0) : null]));
    return { stores, total: { ...total, observedShowrooms: withFigures.length, eligibleShowrooms: eligible } };
};

/**
 * Kitty gross new, new accounts and JewelDB collection for a range, per
 * selected showroom and for the selection, each with the stored window that
 * answers it. `today` is the IST business date (tests pass it).
 */
export const kittyForRange = async ({ user, from, to, branchCodes = null, today = istToday() }) => {
    const codes = normalizeReportingBranches(branchCodes);
    const range = reportingDateRange(from, to);
    return withReportingSnapshot(async (client) => {
        const selection = await reportingSelection(user, null, codes, { client });
        const ids = selection.ids;
        const presence = (await client.query(`SELECT to_regclass('kitty.monthly_performance') IS NOT NULL AS kitty,
                to_regclass('kitty.period_performance') IS NOT NULL AS periods,
                EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('kitty.period_performance')
                          AND attname = 'window_kind' AND NOT attisdropped) AS day_windows,
                to_regclass('collections.daily_performance') IS NOT NULL AS collection`)).rows[0] || {};
        const months = monthsBetween(range.from, range.to).map((ym) => `${ym}-01`);
        const certificates = await loadReportCertifiedCoverage(client, { pipeline: 'kitty', branchIds: ids,
            from: range.from, to: range.to, today });
        const certifiedDays = new Set(certificates.windows.filter(proof => proof.windowKind === 'day' && proof.expectedRowCount === 0).map(proof => proof.fromDate));
        const certifiedPeriodsByMonth = new Map();
        for (const proof of certificates.windows.filter(proof => proof.windowKind === 'period' && proof.expectedRowCount === 0)) {
            const month = proof.fromDate.slice(0, 7), stored = certifiedPeriodsByMonth.get(month) || [];
            if (!stored.some(period => period.no === proof.periodNo)) stored.push({ no: proof.periodNo, start: proof.canonicalStart, end: proof.toDate });
            certifiedPeriodsByMonth.set(month, stored);
        }

        /* Kitty: stored period windows (period_no > 0 — day windows are not
           periods) and stored days first, then the pieces' rows. */
        const periodsByMonth = new Map();
        if (presence.kitty === true && presence.periods === true) {
            const { rows } = await client.query(
                `SELECT to_char(period_month, 'YYYY-MM') AS ym, period_no AS no,
                        MIN(period_start)::text AS start, MAX(period_start)::text AS start_max,
                        MIN(period_end)::text AS "end", MAX(period_end)::text AS end_max, COUNT(*)::int AS rows
                   FROM kitty.period_performance WHERE period_month = ANY($1::date[]) AND period_no > 0
                  GROUP BY period_month, period_no`, [months]);
            for (const row of rows) {
                const list = periodsByMonth.get(row.ym) || [];
                list.push({ no: Number(row.no), start: row.start, end: row.end, startMax: row.start_max, endMax: row.end_max, rows: row.rows });
                periodsByMonth.set(row.ym, list);
            }
        }
        /* A day window answers only a one-day range. Closed-day readiness is
           per selected showroom: every one of that showroom's rows must have
           been observed after the next IST midnight. A stale peer must neither
           suppress a ready showroom nor inherit its ready status. */
        const daysStored = new Set();
        for (const day of certifiedDays) daysStored.add(day);
        const lastDay = range.to < today ? range.to : today;
        if (presence.kitty === true && presence.day_windows === true && range.from === lastDay) {
            const { rows } = await client.query(
                `SELECT period_start::text AS day FROM kitty.period_performance
                  WHERE window_kind = 'day' AND period_start = $1::date AND _branch_id = ANY($3::int[])
                  GROUP BY period_start, _branch_id
                 HAVING period_start >= $2::date
                     OR MIN(synced_at) >= ((period_start + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`, [range.from, today, ids]);
            for (const row of rows) daysStored.add(row.day);
        }
        const kittyWindow = resolveKittyWindow({ from: range.from, to: range.to, today, periodsByMonth, daysStored, certifiedDays, certifiedPeriodsByMonth });
        const kittyRows = new Map();
        const dayPieces = kittyWindow.pieces.filter((piece) => piece.kind === 'day');
        if (presence.kitty === true && dayPieces.length && ids.length) {
            const { rows } = await client.query(
                `SELECT period_start::text AS day, _branch_id,
                        ${strict('new_value_total')}::float AS gross_new_value, ${strict('new_acc_total')}::bigint AS new_accounts
                   FROM kitty.period_performance
                  WHERE window_kind = 'day' AND period_start = ANY($1::date[]) AND _branch_id = ANY($2::int[])
                  GROUP BY period_start, _branch_id
                 HAVING period_start >= $3::date
                     OR MIN(synced_at) >= ((period_start + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`,
                [dayPieces.map((piece) => piece.start), ids, today]);
            for (const piece of dayPieces) {
                kittyRows.set(piece, new Map(rows.filter((row) => row.day === piece.start).map((row) => [Number(row._branch_id), row])));
            }
        }
        if (presence.kitty === true && kittyWindow.available && ids.length) {
            for (const piece of kittyWindow.pieces.filter((p) => p.kind !== 'day')) {
                const selectedBounds = piece.periodNos.map(no => (certifiedPeriodsByMonth.get(piece.month) || []).find(period => period.no === no)
                    || (periodsByMonth.get(piece.month) || []).find(period => Number(period.no) === no)).filter(Boolean);
                const { rows } = piece.kind === 'month'
                    ? await client.query(
                        `SELECT _branch_id, ${strict('new_value_total')}::float AS gross_new_value, ${strict('new_acc_total')}::bigint AS new_accounts
                           FROM kitty.monthly_performance WHERE period_month = $1::date AND _branch_id = ANY($2::int[])
                          GROUP BY _branch_id`, [`${piece.month}-01`, ids])
                    : await client.query(
                        `SELECT _branch_id, ${strict('new_value_total')}::float AS gross_new_value, ${strict('new_acc_total')}::bigint AS new_accounts
                           FROM kitty.period_performance p WHERE period_month = $1::date AND period_no = ANY($3::int[]) AND _branch_id = ANY($2::int[])
                            AND EXISTS(SELECT 1 FROM jsonb_to_recordset($4::jsonb) AS w(no integer,start date,"end" date)
                                WHERE w.no=p.period_no AND w.start=p.period_start AND w."end"=p.period_end)
                          GROUP BY _branch_id`, [`${piece.month}-01`, ids, piece.periodNos, JSON.stringify(selectedBounds.map(({no,start,end})=>({no:Number(no),start,end})))]);
                kittyRows.set(piece, new Map(rows.map((row) => [Number(row._branch_id), row])));
            }
        }

        // Physical rows (including unknown numeric values) always win. Only a
        // fully empty, exact current-config proof supplies an absent figure.
        for (const piece of kittyWindow.pieces) {
            const byBranch = kittyRows.get(piece) || new Map();
            for (const branch of selection.selected) {
                if (byBranch.has(Number(branch.id))) continue;
                const through = piece.end < today ? piece.end : today;
                const evidence = piece.kind === 'periods'
                    ? piece.periodNos.map(no => {
                        const proof = certificates.windows.find(proof => proof.branchId === Number(branch.id)
                            && proof.windowKind === 'period' && proof.periodNo === no && proof.fromDate.slice(0, 7) === piece.month);
                        return proof ? certificates.exactWindow(branch.id, 'period', proof.fromDate, proof.toDate) : null;
                    })
                    : [certificates.exactWindow(branch.id, piece.kind, piece.start, piece.end, { through })];
                if (evidence.length && evidence.every(Boolean)) byBranch.set(Number(branch.id), {
                    gross_new_value: 0, new_accounts: 0, coverageSource: 'certified_empty',
                    verifiedAsOf: evidence.map(item => item.verifiedAsOf).sort()[0],
                });
            }
            kittyRows.set(piece, byBranch);
        }

        /* JewelDB collection: whole months only, each the sum of that month's rows. */
        const collectionWindow = resolveKittyWindow({ from: range.from, to: range.to, today, periodsAllowed: false });
        const collectionRows = new Map();
        if (presence.collection === true && collectionWindow.available && ids.length) {
            for (const piece of collectionWindow.pieces) {
                const { rows } = await client.query(
                    `SELECT _branch_id, ${strict('collection_value')}::float AS collection_value
                       FROM collections.daily_performance
                      WHERE collection_date >= $1::date AND collection_date < ($1::date + INTERVAL '1 month') AND _branch_id = ANY($2::int[])
                      GROUP BY _branch_id`, [`${piece.month}-01`, ids]);
                collectionRows.set(piece, new Map(rows.map((row) => [Number(row._branch_id), row])));
            }
        }

        const kittyPart = presence.kitty !== true ? { status: 'storage_not_configured', stores: [], total: null }
            : !kittyWindow.available ? { status: 'no_window', stores: [], total: null }
                : { status: 'ok', ...combine(selection, kittyWindow.pieces, kittyRows, ['gross_new_value', 'new_accounts']) };
        const collectionPart = presence.collection !== true ? { status: 'storage_not_configured', stores: [], total: null }
            : !collectionWindow.available ? { status: 'no_window', stores: [], total: null }
                : { status: 'ok', ...combine(selection, collectionWindow.pieces, collectionRows, ['collection_value']) };
        return {
            range, today, selection: selection.public,
            kitty: { window: kittyWindow, ...kittyPart },
            collection: { window: collectionWindow, ...collectionPart },
            metadata: {
                grain: 'kitty_per_month_or_stored_period_window_or_stored_day;collection_per_month;never_pro_rated',
                kittyHeadline: 'gross_new_value', includedInTotalSales: false,
            },
        };
    });
};
