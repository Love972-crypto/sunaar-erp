import { pool } from '../config/db.js';
import { reportingDateRange } from '../utils/reportingDates.js';
import { computePeriodWindows } from '../utils/kittyPeriods.js';
import { loadReportCertifiedCoverage } from './reportCertifiedCoverage.service.js';
import { planReportMonth } from '../utils/reportSyncPlanning.js';
import { recentFromDate, REPORT_SYNC_FRESHNESS_TARGET_SECONDS } from '../utils/reportSyncFreshness.js';
import { DEFAULT_CUTOFF } from './kittyStorage.service.js';
import { verifiedReportPublicationEnabled } from '../utils/reportPublicationMode.js';

const DAY_MS = 86_400_000;
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const badRange = (message) => Object.assign(new Error(message), { status: 400, code: 'INVALID_REPORT_HEALTH_RANGE' });
const addDays = (day, count) => new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);

/** Explicit, bounded dates; an audit never silently expands to all history. */
export const validateReportHealthRange = ({ from, to, today = istToday() } = {}) => {
    if (typeof from !== 'string' || !from || typeof to !== 'string' || !to) throw badRange('Supply both from and to dates (YYYY-MM-DD).');
    let range;
    try { range = reportingDateRange(from, to); reportingDateRange(today, today); }
    catch { throw badRange('Supply valid calendar dates with from on or before to.'); }
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
    if (days > 90) throw badRange('Audit at most 90 calendar days at a time.');
    if (to > today) throw badRange('The audit cannot include future dates.');
    return { ...range, today, days };
};

const monthWindows = (from, to) => {
    const result = [];
    const cursor = new Date(`${from.slice(0, 7)}-01T00:00:00Z`);
    while (cursor.toISOString().slice(0, 10) <= to) {
        const start = cursor.toISOString().slice(0, 10);
        const end = new Date(cursor); end.setUTCMonth(end.getUTCMonth() + 1, 0);
        result.push({ month: start.slice(0, 7), start, end: end.toISOString().slice(0, 10) });
        cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    return result;
};

const eligibility = (branch, end) => !branch.sells ? 'not_applicable'
    : branch.active_since === null ? 'not_trading' : branch.active_since > end ? 'not_open' : null;
const latestTimestamp = (values) => values.filter(Boolean).sort().at(-1) || null;
const groupDaysByBranch = (rows) => {
    const grouped = new Map();
    for (const row of rows) {
        const id = Number(row.branch_id);
        if (!grouped.has(id)) grouped.set(id, []);
        grouped.get(id).push(row);
    }
    return grouped;
};

/** Read-only attempt cadence, not source/data completeness. Expected cells come
 * from the active roster and current configuration, including never-queued
 * cells. Old/retired revisions cannot make a current window look fresh. */
export const loadRecentReportAttemptFreshness = async (client, { now = new Date(), scopes = null } = {}) => {
    if (!(now instanceof Date) || !Number.isFinite(+now) || (scopes !== null && (!Array.isArray(scopes)
        || scopes.some(scope => !Number.isSafeInteger(Number(scope.branch_id)) || Number(scope.branch_id) < 1
            || !['sales', 'kitty'].includes(scope.pipeline))))) throw new Error('Invalid report freshness scope.');
    const to = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now), from = recentFromDate(to);
    const base = { checkedAt: now.toISOString(), from, to, targetSeconds: REPORT_SYNC_FRESHNESS_TARGET_SECONDS,
        meaning: 'source_attempt_cadence_not_data_completeness' };
    const ready = (await client.query(`SELECT to_regclass('integrations.sync_jobs') IS NOT NULL AS jobs,
        to_regclass('integrations.sync_attempts') IS NOT NULL AS attempts,
        to_regclass('targets.schemes') IS NOT NULL AND to_regclass('targets.incentive_settings') IS NOT NULL
            AND to_regclass('kitty.scheme_cutoffs') IS NOT NULL AS configuration`)).rows[0];
    if (!ready?.jobs || !ready.attempts || !ready.configuration) return { ...base, state: 'storage_not_configured', branches: [] };
    const ids = scopes === null ? null : [...new Set(scopes.map(scope => Number(scope.branch_id)))];
    const roster = (await client.query(`SELECT id,code,active_since::text AS active_since FROM core.v_active_branches
        WHERE is_active=TRUE AND sells=TRUE AND active_since IS NOT NULL AND active_since<=$1::date
            AND ($2::int[] IS NULL OR id=ANY($2::int[])) ORDER BY id`, [to, ids])).rows;
    const months = [...new Set([from.slice(0, 7), to.slice(0, 7)])];
    const settings = (await client.query(`SELECT sc.period_month::text AS month_start,s.kitty_periods_count AS periods
        FROM targets.schemes sc JOIN targets.incentive_settings s ON s.scheme_id=sc.id
        WHERE sc.period_month=ANY($1::date[])`, [months.map(month => `${month}-01`)])).rows;
    const cutoffs = (await client.query(`SELECT period_month::text AS month_start,scheme_name,prematured_inst_no
        FROM kitty.scheme_cutoffs WHERE period_month=ANY($1::date[]) ORDER BY period_month,scheme_name`, [months.map(month => `${month}-01`)])).rows;
    const selected = scopes === null ? null : new Set(scopes.map(scope => `${Number(scope.branch_id)}|${scope.pipeline}`));
    const expected = [];
    for (const branch of roster) for (const pipeline of ['sales', 'kitty']) {
        if (selected && !selected.has(`${Number(branch.id)}|${pipeline}`)) continue;
        for (const month of months) {
            const config = settings.filter(row => row.month_start.slice(0, 7) === month);
            let revision = null;
            try {
                // Sales revision is independent of Kitty settings. Ambiguous
                // Kitty configuration must not hide an overdue Sales attempt.
                if (pipeline === 'kitty' && config.length > 1) throw new Error('Ambiguous Kitty configuration.');
                const plan = planReportMonth({ month, activeSince: branch.active_since, through: to,
                    periods: pipeline === 'sales' ? 1 : config.length ? Number(config[0].periods) : 1,
                    cutoffRows: pipeline === 'sales' ? [] : cutoffs.filter(row => row.month_start.slice(0, 7) === month), defaultCutoff: DEFAULT_CUTOFF });
                revision = plan.find(stream => stream.pipeline === pipeline && stream.windowKind === 'day')?.configRevision || null;
            } catch { /* Missing valid configuration remains an explicit unknown. */ }
            for (let date = from; date <= to; date = addDays(date, 1)) if (date.startsWith(month) && date >= branch.active_since) {
                expected.push({ branch_id: Number(branch.id), branch_code: branch.code, pipeline, date, config_revision: revision });
            }
        }
    }
    if (!expected.length) return { ...base, state: 'ready', branches: [] };
    const rows = (await client.query(`SELECT e.branch_id,e.branch_code,e.pipeline,e.date::text AS date,
        e.config_revision IS NOT NULL AS configuration_available,j.id IS NOT NULL AS job_present,
        j.status AS job_status,a.last_attempt_at,
        FLOOR(GREATEST(0,EXTRACT(EPOCH FROM ($2::timestamptz-COALESCE(a.last_attempt_at,
            GREATEST(j.created_at,e.date::timestamp AT TIME ZONE 'Asia/Kolkata'))))))::int AS monitor_age_seconds
        FROM jsonb_to_recordset($1::jsonb) AS e(branch_id int,branch_code text,pipeline text,date date,config_revision text)
        LEFT JOIN integrations.sync_jobs j ON j.branch_id=e.branch_id AND j.pipeline=e.pipeline AND j.mode='observed'
            AND j.window_kind='day' AND j.window_start=e.date AND j.window_end=e.date
            AND j.config_revision=e.config_revision AND j.retired_at IS NULL
        LEFT JOIN LATERAL (SELECT MAX(a.started_at) AS last_attempt_at FROM integrations.sync_attempts a
            WHERE a.job_id=j.id AND a.started_at<=$2::timestamptz
              AND COALESCE(a.error_code,'') NOT IN ('OBSERVATION_CONFIGURATION_CHANGED','CONFIG_SUPERSEDED',
                  'OBSERVATION_CONFIGURATION_AMBIGUOUS','OBSERVATION_BRANCH_INELIGIBLE',
                  'REPORT_CONFIG_AMBIGUOUS','REPORT_CONFIG_LIMIT_EXCEEDED')) a ON TRUE
        ORDER BY e.branch_id,e.pipeline,e.date`, [JSON.stringify(expected), now.toISOString()])).rows;
    const grouped = new Map();
    for (const row of rows) {
        const key = `${row.branch_id}|${row.pipeline}`;
        const group = grouped.get(key) || { branchId: Number(row.branch_id), branchCode: row.branch_code, pipeline: row.pipeline,
            state: 'within_target', expectedDays: 0, overdueDays: 0, missingJobDays: 0, neverAttemptedDays: 0,
            lastAttemptAt: null, overdueDates: [], cells: [] };
        const stamp = row.last_attempt_at ? new Date(row.last_attempt_at).toISOString() : null;
        const overdue = Number(row.monitor_age_seconds) >= REPORT_SYNC_FRESHNESS_TARGET_SECONDS;
        group.expectedDays++;
        if (!row.job_present) group.missingJobDays++;
        if (!stamp) group.neverAttemptedDays++;
        if (overdue) { group.overdueDays++; group.overdueDates.push(row.date); }
        if (stamp && (!group.lastAttemptAt || stamp > group.lastAttemptAt)) group.lastAttemptAt = stamp;
        group.cells.push({ date: row.date, jobPresent: row.job_present, configurationAvailable: row.configuration_available,
            jobStatus: row.job_status, lastAttemptAt: stamp, monitorAgeSeconds: Number(row.monitor_age_seconds), overdue });
        group.state = group.overdueDays ? 'overdue' : group.neverAttemptedDays ? 'awaiting_attempt' : 'within_target';
        grouped.set(key, group);
    }
    return { ...base, state: 'ready', branches: [...grouped.values()] };
};

const daySummary = (branch, range, facts, available, firstCapturedDate = null, certificates = null) => {
    const ineligible = eligibility(branch, range.to);
    if (ineligible) return { state: ineligible, sourceProofAvailable: false, eligibleDays: 0, observedDays: 0, noDataDays: 0, missingDates: [] };
    if (!available) return { state: 'not_configured', sourceProofAvailable: false, eligibleDays: null, observedDays: null, noDataDays: null, missingDates: null };
    const start = branch.active_since > range.from ? branch.active_since : range.from;
    const byDate = new Map(facts.filter((row) => Number(row.branch_id) === branch.id && row.date >= start && row.date <= range.to).map((row) => [row.date, row]));
    const missingDates = [];
    let eligibleDays = 0, verifiedDays = 0, certifiedEmptyDays = 0;
    const stamps = [];
    for (let day = start; day <= range.to; day = addDays(day, 1)) {
        eligibleDays += 1;
        const cert = certificates?.exactWindow(branch.id, 'day', day, day, { emptyOnly: false });
        const factCount = Number(byDate.get(day)?.row_count || 0);
        const verified = cert && cert.proof.expectedRowCount === factCount;
        if (verified) { verifiedDays += 1; stamps.push(cert.verifiedAsOf); if (!factCount) certifiedEmptyDays += 1; }
        if (!byDate.has(day) && !verified) missingDates.push(day);
    }
    return { state: verifiedDays === eligibleDays ? certifiedEmptyDays === eligibleDays ? 'certified_empty' : 'verified' : byDate.size ? 'observed' : 'no_data', sourceProofAvailable: verifiedDays > 0,
        verifiedDays, certifiedEmptyDays, verifiedAsOf: stamps.sort()[0] || null,
        eligibleDays, observedDays: byDate.size, noDataDays: missingDates.length, missingDates,
        observedRows: [...byDate.values()].reduce((sum, row) => sum + Number(row.row_count), 0),
        lastObservedDate: [...byDate.keys()].sort().at(-1) || null,
        lastStoredAt: latestTimestamp([...byDate.values()].map((row) => row.last_stored_at)),
        beforeFirstCapturedDate: firstCapturedDate ? missingDates.filter((day) => day < firstCapturedDate).length : null };
};

const windowSummary = (branch, window, facts, available, range, kind, certificates = null) => {
    const end = window.end < range.to ? window.end : range.to;
    const ineligible = eligibility(branch, end);
    const row = facts.get(`${branch.id}|${window.month}${kind === 'period' ? `|${window.no}` : ''}`);
    const hasRows = Boolean(row && Number(row.row_count) > 0);
    const cert = !ineligible && available ? certificates?.exactWindow(branch.id, kind, window.start, window.end, { emptyOnly: false }) : null;
    const verified = cert && cert.proof.expectedRowCount === (hasRows ? Number(row.row_count) : 0);
    return { month: window.month, ...(kind === 'period' ? { periodNo: window.no } : {}),
        from: window.start, to: window.end,
        state: ineligible || (!available ? 'not_configured' : verified ? hasRows ? 'verified' : 'certified_empty' : hasRows ? 'observed' : 'no_data'),
        sourceProofAvailable: Boolean(verified), verifiedAsOf: verified ? cert.verifiedAsOf : null,
        observedRows: ineligible || !available ? null : hasRows ? Number(row.row_count) : 0,
        lastStoredAt: ineligible || !hasRows ? null : row.last_stored_at,
        ...(kind === 'period' ? { storedBoundsMatch: hasRows ? row.start === window.start && row.end === window.end && row.start_max === row.start && row.end_max === row.end : null } : {}) };
};

/** Aggregate-only diagnostics for an operator/admin. No source procedures,
 * schema preparation, recovery or queue mutations. The caller owns access
 * control; this service intentionally inspects the complete active roster. */
export const getReportSyncHealth = async (options = {}) => {
    const range = validateReportHealthRange(options);
    const client = await pool.connect();
    let broken;
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query(`SET LOCAL statement_timeout = '15s'`);
        await client.query(`SET LOCAL lock_timeout = '2s'`);
        const availability = (await client.query(`SELECT
            to_regclass('sales.transactions') IS NOT NULL AS sales,
            to_regclass('sales.branch_heal_queue') IS NOT NULL AS sales_queue,
            to_regclass('sales.sync_log') IS NOT NULL AS sales_log,
            to_regclass('kitty.monthly_performance') IS NOT NULL AS kitty_month,
            to_regclass('kitty.period_performance') IS NOT NULL AS kitty_period,
            EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('kitty.period_performance') AND attname='window_kind' AND NOT attisdropped) AS kitty_day,
            to_regclass('kitty.branch_heal_queue') IS NOT NULL AS kitty_queue,
            to_regclass('kitty.sync_log') IS NOT NULL AS kitty_log,
            to_regclass('targets.schemes') IS NOT NULL AND to_regclass('targets.incentive_settings') IS NOT NULL AS period_config`)).rows[0];
        const roster = (await client.query(`SELECT id,code,active_since::text AS active_since,sells
            FROM core.v_active_branches WHERE is_active=TRUE ORDER BY code`)).rows.map((row) => ({ ...row, id: Number(row.id) }));
        const attemptFreshness = verifiedReportPublicationEnabled()
            ? { state: 'not_applicable_authoritative', meaning: 'observed_worker_attempt_cadence', branches: [] }
            : await loadRecentReportAttemptFreshness(client);
        const sellingIds = roster.filter((branch) => branch.sells && branch.active_since !== null && branch.active_since <= range.to).map((branch) => branch.id);
        const certificates = {};
        for (const pipeline of ['sales', 'kitty']) certificates[pipeline] = await loadReportCertifiedCoverage(client,
            { pipeline, branchIds: sellingIds, from: range.from, to: range.to, today: range.today, includeNonEmpty: true });
        const params = [range.from, range.to, sellingIds];
        const salesDays = availability.sales ? (await client.query(`SELECT _branch_id AS branch_id,sale_date::text AS date,
            COUNT(*)::int AS row_count,MAX(synced_at)::text AS last_stored_at FROM sales.transactions
            WHERE sale_date BETWEEN $1::date AND $2::date AND _branch_id=ANY($3::int[]) GROUP BY _branch_id,sale_date`, params)).rows : [];
        const kittyDays = availability.kitty_day ? (await client.query(`SELECT _branch_id AS branch_id,period_start::text AS date,
            COUNT(*)::int AS row_count,MAX(synced_at)::text AS last_stored_at FROM kitty.period_performance
            WHERE window_kind='day' AND period_start BETWEEN $1::date AND $2::date AND _branch_id=ANY($3::int[]) GROUP BY _branch_id,period_start`, params)).rows : [];
        const firstCapturedDay = availability.kitty_day ? (await client.query(`SELECT MIN(period_start)::text AS first_day
            FROM kitty.period_performance WHERE window_kind='day'`)).rows[0]?.first_day || null : null;
        const months = monthWindows(range.from, range.to);
        const monthParams = [months.map((month) => `${month.month}-01`), sellingIds];
        const kittyMonths = availability.kitty_month ? (await client.query(`SELECT _branch_id AS branch_id,to_char(period_month,'YYYY-MM') AS month,
            COUNT(*)::int AS row_count,MAX(synced_at)::text AS last_stored_at FROM kitty.monthly_performance
            WHERE period_month=ANY($1::date[]) AND _branch_id=ANY($2::int[]) GROUP BY _branch_id,period_month`, monthParams)).rows : [];
        const kittyPeriods = availability.kitty_period ? (await client.query(`SELECT _branch_id AS branch_id,to_char(period_month,'YYYY-MM') AS month,period_no,
            MIN(period_start)::text AS start,MAX(period_start)::text AS start_max,MIN(period_end)::text AS end,MAX(period_end)::text AS end_max,
            COUNT(*)::int AS row_count,MAX(synced_at)::text AS last_stored_at FROM kitty.period_performance
            WHERE period_no>0 AND period_month=ANY($1::date[]) AND _branch_id=ANY($2::int[]) GROUP BY _branch_id,period_month,period_no`, monthParams)).rows : [];
        const settings = availability.period_config ? (await client.query(`SELECT to_char(sc.period_month,'YYYY-MM') AS month,cfg.kitty_periods_count
            FROM targets.schemes sc JOIN targets.incentive_settings cfg ON cfg.scheme_id=sc.id
            WHERE sc.period_month=ANY($1::date[])`, [monthParams[0]])).rows : [];
        const settingsByMonth = new Map();
        for (const row of settings) {
            const k = Number(row.kitty_periods_count);
            const valid = row.kitty_periods_count != null && Number.isInteger(k) && k >= 1 && k <= 31;
            settingsByMonth.set(row.month, settingsByMonth.has(row.month) || !valid
                ? { periodsCount: null, state: 'invalid_configuration' }
                : { periodsCount: k, state: k > 1 ? 'enabled' : 'disabled' });
        }
        const expectedPeriods = months.flatMap(({ month }) => {
            const k = settingsByMonth.get(month)?.periodsCount;
            return k > 1 ? computePeriodWindows(month, k).filter((window) => window.start <= range.to && window.end >= range.from)
                .map((window) => ({ ...window, month })) : [];
        });
        const salesByBranch = groupDaysByBranch(salesDays);
        const kittyByBranch = groupDaysByBranch(kittyDays);
        const monthByBranch = new Map(kittyMonths.map((row) => [`${Number(row.branch_id)}|${row.month}`, row]));
        const periodByBranch = new Map(kittyPeriods.map((row) => [`${Number(row.branch_id)}|${row.month}|${Number(row.period_no)}`, row]));
        const queues = {};
        const recentRuns = {};
        const latestIssues = {};
        const rosterJson = JSON.stringify(roster.filter((branch) => branch.sells && branch.active_since !== null));
        // Schema names come only from this fixed allowlist, never from options.
        for (const pipeline of ['sales', 'kitty']) {
            queues[pipeline] = availability[`${pipeline}_queue`] ? (await client.query(`SELECT q.branch_code,q.status,COUNT(*)::int AS cells,
                MIN(q.sale_date)::text AS oldest_date,MAX(q.sale_date)::text AS newest_date,MIN(q.next_attempt_at)::text AS next_attempt_at,
                MAX(q.attempt_count)::int AS max_attempt_count
                FROM ${pipeline}.branch_heal_queue q JOIN jsonb_to_recordset($1::jsonb) AS r(code text,active_since date) ON r.code=q.branch_code
                WHERE q.status IN ('pending','stuck') AND q.sale_date >= ${pipeline === 'kitty' ? "date_trunc('month',r.active_since)::date" : 'r.active_since'}
                GROUP BY q.branch_code,q.status ORDER BY q.branch_code,q.status`, [rosterJson])).rows : [];
            recentRuns[pipeline] = availability[`${pipeline}_log`] ? (await client.query(`SELECT sync_kind,status,COUNT(*)::int AS runs,
                MIN(started_at)::text AS first_started_at,MAX(started_at)::text AS last_started_at FROM ${pipeline}.sync_log
                WHERE started_at >= NOW()-INTERVAL '7 days' GROUP BY sync_kind,status ORDER BY sync_kind,status`)).rows : [];
            latestIssues[pipeline] = availability[`${pipeline}_log`] ? (await client.query(`SELECT month_key,sync_kind,target_date::text AS target_date,status,
                started_at::text AS started_at,finished_at::text AS finished_at,
                CASE WHEN status='partial' THEN 'unverified_observations'
                     WHEN status='running' THEN 'running_unverified'
                     WHEN error LIKE 'SOURCE_REPORT_INCOMPLETE%' OR error ILIKE '%source%incomplete%' THEN 'source_incomplete'
                     ELSE 'sync_failed' END AS reason
                FROM ${pipeline}.sync_log WHERE status IN ('failed','partial','running') AND started_at>=NOW()-INTERVAL '7 days'
                ORDER BY started_at DESC,id DESC LIMIT 20`)).rows : [];
        }
        const branches = roster.map((branch) => ({ id: branch.id, code: branch.code, sells: branch.sells, activeSince: branch.active_since,
            state: eligibility(branch, range.to) || 'trading',
            sales: { daily: daySummary(branch, range, salesByBranch.get(branch.id) || [], availability.sales, null, certificates.sales),
                currentDay: range.to === range.today ? daySummary(branch, { ...range, from: range.today }, salesByBranch.get(branch.id) || [], availability.sales, null, certificates.sales) : null,
                queue: queues.sales.filter((row) => row.branch_code === branch.code) },
            kitty: { daily: daySummary(branch, range, kittyByBranch.get(branch.id) || [], availability.kitty_day, firstCapturedDay, certificates.kitty),
                currentDay: range.to === range.today ? daySummary(branch, { ...range, from: range.today }, kittyByBranch.get(branch.id) || [], availability.kitty_day, firstCapturedDay, certificates.kitty) : null,
                monthly: months.map((window) => windowSummary(branch, window, monthByBranch, availability.kitty_month, range, 'month', certificates.kitty)),
                periods: expectedPeriods.map((window) => windowSummary(branch, window, periodByBranch, availability.kitty_period, range, 'period', certificates.kitty)),
                periodConfigurationAvailable: availability.period_config,
                queue: queues.kitty.filter((row) => row.branch_code === branch.code) } }));
        const totals = (pipeline) => ({
            observedShowrooms: branches.filter((branch) => branch[pipeline].daily.observedDays > 0).length,
            verifiedShowrooms: branches.filter((branch) => ['verified', 'certified_empty'].includes(branch[pipeline].daily.state)).length,
            verifiedBranchDays: branches.reduce((total, branch) => total + (branch[pipeline].daily.verifiedDays || 0), 0),
            certifiedEmptyBranchDays: branches.reduce((total, branch) => total + (branch[pipeline].daily.certifiedEmptyDays || 0), 0),
            noDataShowrooms: branches.filter((branch) => branch[pipeline].daily.state === 'no_data').length,
            notConfiguredShowrooms: branches.filter((branch) => branch[pipeline].daily.state === 'not_configured').length,
            eligibleBranchDays: branches.some((branch) => branch[pipeline].daily.eligibleDays === null) ? null : branches.reduce((total, branch) => total + branch[pipeline].daily.eligibleDays, 0),
            observedBranchDays: branches.some((branch) => branch[pipeline].daily.observedDays === null) ? null : branches.reduce((total, branch) => total + branch[pipeline].daily.observedDays, 0),
            noDataBranchDays: branches.some((branch) => branch[pipeline].daily.noDataDays === null) ? null : branches.reduce((total, branch) => total + branch[pipeline].daily.noDataDays, 0),
            pendingCells: !availability[`${pipeline}_queue`] ? null : queues[pipeline].filter((row) => row.status === 'pending').reduce((total, row) => total + Number(row.cells), 0),
            stuckCells: !availability[`${pipeline}_queue`] ? null : queues[pipeline].filter((row) => row.status === 'stuck').reduce((total, row) => total + Number(row.cells), 0),
        });
        const report = { generatedAt: new Date().toISOString(), range, sourceProofAvailable: branches.some(branch =>
            branch.sales.daily.sourceProofAvailable || branch.kitty.daily.sourceProofAvailable
            || branch.kitty.monthly.some(window => window.sourceProofAvailable) || branch.kitty.periods.some(window => window.sourceProofAvailable)),
            coverageMeaning: 'observed rows plus exact current-config source evidence; certified empty is zero, absence without proof remains unknown; verifiedAsOf discloses snapshot age',
            currentDayIncluded: range.to === range.today, recentLogDays: 7,
            kittyDailyFirstCapturedDate: firstCapturedDay,
            kittyWindowMeaning: 'whole stored month/period bounds; never prorated to the selected dates',
            kittyPeriodSettings: months.map(({ month }) => ({ month,
                ...(settingsByMonth.get(month) || { periodsCount: null, state: 'not_configured' }) })),
            availability, attemptFreshness, roster: { activeBranches: branches.length, sellingShowrooms: branches.filter((branch) => branch.sells).length,
                tradingShowrooms: branches.filter((branch) => branch.state === 'trading').length,
                notTradingShowrooms: branches.filter((branch) => branch.state === 'not_trading').length,
                notOpenShowrooms: branches.filter((branch) => branch.state === 'not_open').length,
                nonSellingBranches: branches.filter((branch) => !branch.sells).length },
            summary: { sales: totals('sales'), kitty: totals('kitty') }, branches, recentRuns, latestIssues };
        await client.query('ROLLBACK');
        return report;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { broken = rollbackError; }
        throw error;
    } finally { client.release(broken); }
};
