/* Home Dashboard — the first screen after login.
 *
 * Real numbers only: today's sale + MTD (vs LM/LY) from /sales, and the
 * month's TARGET VS ACHIEVEMENT (showroom sales categories and Kitty + the user's own
 * RSO targets when applicable) from /targets/dashboard — with a direct
 * "Set Targets" entry for admins (the Sales ↔ Targets connection the owner
 * asked for). Role-gated quick links mirror the sidebar permissions.
 * Styles: styles/dashboard.css (.dbx namespace).
 */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { useAuth } from '../context/AuthContext.jsx';
import { usePageHeaderSet } from '../context/PageHeaderContext.jsx';
import { salesApi } from '../api/sales.js';
import { targetsApi } from '../api/targets.js';
import { useApiQuery, useApiQueries } from '../hooks/useApiQuery.js';
import { compactRs, fullRs, fullN, formatPct, prettyDate, prettyMonth } from '../utils/numberFormat.js';
import { toCsv } from '../utils/csv.js';
import { AppButton, AppDataTable, AppDropdown, AppFilterBar, AppInput, KpiCard, PageContainer, ResponsiveGrid, SectionCard } from '../components/shared/index.js';
import { downloadCsv } from '../utils/csv.js';
import { AsyncContentRegion } from '../components/ui/AsyncContentRegion.jsx';
import { useClientPager } from '../components/shared/useClientPager.js';
import {
    IconTrendUp, IconBox, IconTarget, IconUserCheck, IconCard,
    IconBuilding, IconTruck, IconReports, IconRupee, IconStore, IconRefresh, IconChevR, IconDownload, IconSearch,
} from '../components/ui/Icons.jsx';

import '../styles/dashboard.css';
import FounderCustomerInsights from './dashboard/FounderCustomerInsights.jsx';

const ymd = (d = new Date()) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const thisMonth = () => ymd().slice(0, 7);

// Guard before calling the shared formatters: an absent field is not zero.
const hasNumber = (value) => (typeof value === 'number' || typeof value === 'string')
    && String(value).trim() !== '' && Number.isFinite(Number(value));
const amount = (value) => hasNumber(value) ? compactRs(value) : 'No data';
const exactAmount = (value) => hasNumber(value) ? fullRs(value) : 'No data';
const count = (value) => hasNumber(value) ? fullN(value) : '—';
const percentage = (value) => hasNumber(value) ? (Number(value) === 0 ? '0%' : formatPct(value)) : '—';
const hasTarget = (head) => head?.state !== 'not-set' && hasNumber(head?.target) && Number(head.target) > 0;
const targetText = (head) => head?.pending ? 'Pending' : hasTarget(head) ? amount(head.target) : 'Not set';
const achievement = (head) => hasTarget(head) ? percentage(head.achievement_pct) : '—';
// Kitty may have a configured percentage target resolved to ₹0 when sale is
// zero. Only an absent/not-set head is unset; a supplied numeric zero is valid.
const hasKittyTarget = (head) => head?.state !== 'not-set' && hasNumber(head?.target);
const kittyTargetText = (head) => hasKittyTarget(head) ? amount(head.target) : 'Not set';
const kittyAchievement = (head) => head?.pending || !hasKittyTarget(head) ? '—' : percentage(head.achievement_pct);
const dateLabel = (value) => value ? prettyDate(value).replaceAll('-', ' ') : 'Date unavailable';
const HEAD_LABELS = { sale: 'Sale', diamond: 'Diamond', antique: 'Antique', kitty: 'Kitty', collection: 'Collection' };
const SHOWROOM_METRICS = [
    { key: 'sale', label: 'Sale' },
    { key: 'diamond', label: 'Diamond' },
    { key: 'antique', label: 'Antique / PJWS' },
    { key: 'kitty', label: 'Kitty' },
];
const isCategory = (metric) => metric === 'diamond' || metric === 'antique';
const categoryTargetSet = (head) => head?.state !== 'not-set'
    && (hasNumber(head?.target) || (head?.is_ratio && hasNumber(head?.param)));
const categoryRatio = (row, head) => {
    if (!head || head.pending || head.coverage === false || row.coverage === false) return null;
    if (hasNumber(head.actual_ratio)) return Number(head.actual_ratio);
    const sale = row.sale;
    if (sale?.pending || sale?.coverage === false || !hasNumber(sale?.actual)
        || Number(sale.actual) <= 0 || !hasNumber(head.actual)) return null;
    // Same monthly showroom values and rounding as the targets service.
    return Math.round((Number(head.actual) / Number(sale.actual)) * 1000) / 10;
};

/* Export the already filtered showroom snapshot without currency abbreviation
   or a second target/achievement calculation. Status text preserves missing
   data, and identity text cannot become a spreadsheet formula. */
export const buildShowroomReport = (rows, month) => {
    const numeric = (value, missing = 'No data') => hasNumber(value) ? Number(value) : missing;
    const identity = (value) => {
        const text = String(value ?? '');
        return /^(?:[\t\r\n]|\s*[=+\-@])/.test(text) ? `'${text}` : text;
    };
    const columns = [
        { key: 'month', label: 'Month' },
        { key: 'code', label: 'Showroom Code' },
        { key: 'name', label: 'Showroom' },
        ...SHOWROOM_METRICS.flatMap(({ key, label }) => [
            { key: `${key}_actual`, label: `${label} Actual (₹)` },
            ...(isCategory(key) ? [{ key: `${key}_ratio`, label: `${label} Actual % of sale` }] : []),
            { key: `${key}_target`, label: `${label} Target (₹)` },
            ...(key !== 'sale' ? [{ key: `${key}_target_ratio`, label: `${label} Target % of sale` }] : []),
            { key: `${key}_achievement`, label: `${label} Achievement (%)` },
        ]),
    ];
    const reportRows = rows.map((row) => {
        const result = { month: identity(month), code: identity(row.code), name: identity(row.name) };
        SHOWROOM_METRICS.forEach(({ key }) => {
            const head = row[key];
            const configured = isCategory(key) ? categoryTargetSet(head)
                : key === 'kitty' ? hasKittyTarget(head) : hasTarget(head);
            const missing = row.coverage === false || head?.coverage === false;
            result[`${key}_actual`] = head?.pending ? 'Pending' : missing ? 'No data' : numeric(head?.actual);
            result[`${key}_target`] = key === 'sale' && head?.pending ? 'Pending'
                : configured ? numeric(head?.target) : 'Not set';
            result[`${key}_achievement`] = head?.pending ? 'Pending'
                : missing || !configured ? 'Unavailable' : numeric(head?.achievement_pct, 'Unavailable');
            if (isCategory(key)) {
                result[`${key}_ratio`] = head?.pending ? 'Pending' : numeric(categoryRatio(row, head), 'Unavailable');
            }
            if (key !== 'sale') {
                result[`${key}_target_ratio`] = !configured ? 'Not set'
                    : head?.is_ratio ? numeric(head.param, 'Unavailable') : 'Unavailable';
            }
        });
        return result;
    });
    return toCsv(reportRows, columns);
};

const Metric = ({ loaded, loading, label, value, title, sub, finish, unavailableLabel = 'Sales unavailable', ...rest }) => (
    <AsyncContentRegion
        busy={loading && !loaded}
        ready={loaded || !loading}
        minHeight="var(--dbx-metric-min-height)"
        className="dbx-metric"
        skeleton={
            <KpiCard
                accent="neutral"
                finish={finish}
                label={label}
                value={<span className="sk-cell dbx-skeleton-value" />}
                sub={<span className="sk-cell dbx-skeleton-copy" />}
                aria-hidden="true"
            />
        }
    >
        <KpiCard
            {...rest}
            accent="neutral"
            finish={finish}
            label={label}
            value={loaded ? value : '—'}
            title={loaded ? title : unavailableLabel}
            sub={loaded ? sub : unavailableLabel}
        />
    </AsyncContentRegion>
);

const QUICK_LINKS = [
    { to: '/sales/dashboard', label: 'Sales Overview', desc: 'Total, showrooms, vendors, RSOs', icon: IconTrendUp,
      roles: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'] },
    { to: '/stock/dashboard', label: 'Stock', desc: 'Stock across showrooms', icon: IconBox,
      roles: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory'] },
    { to: '/targets', label: 'Target vs Achievement', desc: 'Monthly targets and results', icon: IconTarget,
      roles: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'] },
    { to: '/targets/incentive-payout', label: 'RSO Incentive (₹)', desc: 'Payout estimate for the month', icon: IconRupee,
      roles: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'] },
    { to: '/crm/dashboard', label: 'CRM', desc: 'Walk-ins, conversion, returns', icon: IconUserCheck,
      roles: ['super_admin'] },
    { to: '/payments/dashboard', label: 'Payment Method', desc: 'GEP, SLS, advance, booking', icon: IconCard,
      roles: ['super_admin'] },
    { to: '/org/dashboard', label: 'Organization', desc: 'Branches, users, categories', icon: IconBuilding,
      roles: ['super_admin', 'admin'] },
    { to: '/vendors/dashboard', label: 'Vendors', desc: 'Catalog, approvals, orders', icon: IconTruck,
      roles: ['super_admin', 'admin'] },
    { to: '/reports', label: 'Reports', desc: 'House report centre', icon: IconReports,
      roles: ['super_admin'] },
];

export const Dashboard = () => {
    usePageHeaderSet({ label: 'Home', title: 'Dashboard' });
    const { user } = useAuth();

    const isAdmin = ['super_admin', 'admin'].includes(user?.role);
    const month = thisMonth();
    const todayYmd = ymd();
    const [searchParams, setSearchParams] = useSearchParams();
    const showroomQuery = searchParams.get('showroom_q') || '';
    const selectedShowrooms = [...new Set(searchParams.getAll('showroom').filter(Boolean))];
    const selectionKey = JSON.stringify(selectedShowrooms);
    const filterKey = JSON.stringify([showroomQuery.trim().toLocaleLowerCase(), selectedShowrooms]);
    const [exportError, setExportError] = useState('');

    /* Sales pulse + today's snapshot — parallel, cached 60s (revisit = instant,
       no loader). The keys vary by date/month, so a new period refetches. */
    const salesQ = useApiQueries([
        { key: ['sales', 'pulse', {}],               fetcher: () => salesApi.pulse({}) },
        { key: ['sales', 'day', { date: todayYmd }], fetcher: () => salesApi.day({ date: todayYmd }) },
    ], { refetchInterval: 60_000 });   // auto-refresh while viewing → new data appears on its own
    const [pulse, today] = salesQ.results;   // `today` = day snapshot (used by the KPI cards below)

    // Kitty is gross new value for its own current-month window. It stays
    // separate from sales and from the target table's showroom filters.
    const kittyFrom = `${month}-01`;
    const kittyQ = useApiQuery(
        ['sales', 'kitty-range', { from: kittyFrom, to: todayYmd, branch: '' }],
        () => salesApi.kittyRange({ from: kittyFrom, to: todayYmd }),
        { staleTime: 60_000, refetchInterval: 60_000 },
    );
    const kittyTodayQ = useApiQuery(
        ['sales', 'kitty-range', { from: todayYmd, to: todayYmd, branch: '' }],
        () => salesApi.kittyRange({ from: todayYmd, to: todayYmd }),
        { staleTime: 60_000, refetchInterval: 60_000 },
    );
    const kittySameDay = kittyFrom === todayYmd;
    const kittyToday = kittyTodayQ.data;
    const kittyTodaySummary = kittyToday?.summary;
    const kittyTodayHasValue = hasNumber(kittyTodaySummary?.value)
        && Number(kittyTodaySummary?.coveredShowrooms) > 0;
    const kittyTodayComplete = kittyTodaySummary?.complete === true;
    const kittyTodayLoading = !kittyToday && (kittyTodayQ.loading || kittyTodayQ.isFetching);
    const kittyTodayFailed = !kittyToday && !kittyTodayLoading;
    const kittyTodayCoverage = hasNumber(kittyTodaySummary?.coveredShowrooms) && hasNumber(kittyTodaySummary?.eligibleShowrooms)
        ? `${count(kittyTodaySummary.coveredShowrooms)} of ${count(kittyTodaySummary.eligibleShowrooms)} showrooms`
        : 'Coverage unavailable';
    const kitty = kittyQ.data;
    const kittySummary = kitty?.summary;
    const kittyHasValue = hasNumber(kittySummary?.value)
        && Number(kittySummary?.coveredShowrooms) > 0;
    const kittyComplete = kittySummary?.complete === true;
    const kittyLoading = !kitty && (kittyQ.loading || kittyQ.isFetching);
    const kittyFailed = !kitty && !kittyLoading;
    const kittyPeriod = kitty?.range?.from && kitty?.range?.to
        ? `${dateLabel(kitty.range.from)} – ${dateLabel(kitty.range.to)}` : 'Date range unavailable';
    const kittyCoverage = hasNumber(kittySummary?.coveredShowrooms) && hasNumber(kittySummary?.eligibleShowrooms)
        ? `${count(kittySummary.coveredShowrooms)} of ${count(kittySummary.eligibleShowrooms)} showrooms`
        : 'Coverage unavailable';
    const kittyAsOf = kitty?.asOf ? new Date(kitty.asOf) : null;
    const kittyUpdated = kittyAsOf && Number.isFinite(kittyAsOf.getTime())
        ? kittyAsOf.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
        : null;

    /* Preserve the existing query and automatic retry policy. Manual refresh
       and retry below only refetch these same queries. */
    /* Per-showroom bills / pieces / contribution and the category split for the
       expandable rows. The targets payload carries only target/actual per head,
       so bills, pieces and showroom contribution come from the existing
       showrooms-range report for the same month window — no new endpoint and no
       backend change. One page large enough to cover the roster; the rows are
       joined by branch code below. */
    const showroomStatsQ = useApiQuery(
        ['sales', 'showrooms-range', { from: kittyFrom, to: todayYmd, perPage: 200 }],
        () => salesApi.showroomsByRange({ from: kittyFrom, to: todayYmd, page: 1, perPage: 200 }),
        { staleTime: 60_000, placeholderData: (previous) => previous },
    );
    /* Keyed by branch code — the targets rows and this report both carry it. */
    const showroomStats = useMemo(() => {
        const map = new Map();
        for (const row of (showroomStatsQ.data?.rows || [])) {
            if (row?.branch_code) map.set(String(row.branch_code), row);
        }
        return map;
    }, [showroomStatsQ.data]);

    const tvaQ = useApiQuery(
        ['targets', 'dashboard', { month }],
        () => targetsApi.dashboard(month),
        { retry: 0, refetchInterval: 60_000 },
    );
    const tva    = tvaQ.data;

    const totals = pulse?.thisMtd?.totals;
    const g = pulse?.growth;

    /* Overall house target (sale head) — sum across visible stores. */
    const overall = useMemo(() => {
        const stores = tva?.stores || [];
        let target = 0, actual = 0;
        for (const s of stores) {
            target += Number(s.heads?.sale?.target) || 0;
            actual += Number(s.heads?.sale?.actual) || 0;
        }
        return { target, actual, pct: target > 0 ? (actual / target) * 100 : null };
    }, [tva]);

    /* The signed-in user's own RSO targets (emp_code keyed). */
    const myRso = useMemo(() => {
        if (!user?.emp_code || !tva?.rsos) return null;
        return tva.rsos.find((r) => String(r.emp_code) === String(user.emp_code)) || null;
    }, [tva, user]);

    const storeRows = useMemo(() => {
        const rows = (tva?.stores || []).map((s) => ({
            id: s.branch_id,
            code: s.branch_code,
            name: s.branch_name,
            sale: s.heads?.sale || null,
            diamond: s.heads?.diamond || null,
            antique: s.heads?.antique || null,
            kitty: s.heads?.kitty || null,
            state: s.state,
            coverage: s.coverage,
        }));
        // Keep the configured-row ranking; retain targetless roster entries
        // after it instead of removing those showrooms from the page/count.
        return rows.sort((a, b) => Number(hasTarget(b.sale)) - Number(hasTarget(a.sale))
            || (Number(b.sale?.achievement_pct) || 0) - (Number(a.sale?.achievement_pct) || 0));
    }, [tva]);
    // Options come from the complete, access-scoped report roster, including
    // targetless showrooms. Search and selection only narrow this response.
    const showroomOptions = useMemo(() => storeRows.map((row) => ({
        value: String(row.id ?? row.code), label: `${row.name || row.code} (${row.code})`,
    })), [storeRows]);
    const filteredStores = useMemo(() => {
        const selected = new Set(JSON.parse(selectionKey));
        const query = showroomQuery.trim().toLocaleLowerCase();
        return storeRows.filter((row) => (!selected.size || selected.has(String(row.id ?? row.code)))
            && (!query || [row.name, row.code].some((value) => String(value ?? '').toLocaleLowerCase().includes(query))));
    }, [storeRows, selectionKey, showroomQuery]);
    const storePager = useClientPager(filteredStores);
    /* Controlled expansion: COMPONENT_RULES requires open rows to collapse when
       the page or the filters change, otherwise a stale detail panel stays open
       against a different record. */
    const [expandedShowrooms, setExpandedShowrooms] = useState(() => new Set());
    useEffect(() => { setExpandedShowrooms(new Set()); }, [filterKey, storePager.page]);
    useEffect(() => { storePager.setPage(1); setExportError(''); }, [filterKey, storePager.setPage]);
    const updateShowroomFilters = (query, selected) => {
        storePager.setPage(1);
        setSearchParams((previous) => {
            const next = new URLSearchParams(previous);
            next.delete('showroom_q');
            next.delete('showroom');
            if (query) next.set('showroom_q', query);
            [...new Set(selected)].forEach((id) => next.append('showroom', String(id)));
            return next;
        }, { replace: true });
    };
    const resetShowrooms = () => updateShowroomFilters('', []);
    const hasShowroomFilters = Boolean(showroomQuery.trim() || selectedShowrooms.length);
    const showroomFilters = [
        ...(showroomQuery.trim() ? [{ key: 'search', label: `Search: ${showroomQuery.trim()}`,
            onRemove: () => updateShowroomFilters('', selectedShowrooms) }] : []),
        ...selectedShowrooms.map((id) => ({ key: id,
            label: showroomOptions.find((option) => option.value === id)?.label || 'Unavailable showroom',
            onRemove: () => updateShowroomFilters(showroomQuery, selectedShowrooms.filter((value) => value !== id)),
        })),
    ];
    const exportShowrooms = () => {
        if (tvaQ.loading || !tva || !storePager.filtered.length) return;
        try {
            const reportMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(tva.scheme?.month?.slice(0, 7))
                ? tva.scheme.month.slice(0, 7) : month;
            downloadCsv(`dashboard-showrooms-${reportMonth}${hasShowroomFilters ? '-filtered' : ''}.csv`,
                buildShowroomReport(storePager.filtered, reportMonth));
            setExportError('');
        } catch {
            setExportError('Report could not be downloaded. Try Export CSV again.');
        }
    };

    const links = QUICK_LINKS.filter((l) => l.roles.includes(user?.role));
    const salesScope = user?.role === 'user' ? 'Your sales' : isAdmin ? 'All visible showrooms' : 'Your showroom sales';
    const targetScope = isAdmin ? 'All visible showrooms' : 'Your showrooms';
    const window = pulse?.thisMtd?.window;
    const salesPeriod = window?.from && window?.to
        ? `${dateLabel(window.from)} – ${dateLabel(window.to)}` : 'Sales period unavailable';
    const targetMonth = prettyMonth(tva?.scheme?.month?.slice(0, 7) || month);
    const unsetStores = storeRows.filter((row) => !hasTarget(row.sale)).length;
    const personalHeads = Object.entries(myRso?.heads || {});
    const refresh = () => {
        salesQ.refetchAll(); tvaQ.refetch(); kittyQ.refetch();
        // On day one, both observers share the same cached Kitty query.
        if (!kittySameDay) kittyTodayQ.refetch();
    };
    const refreshing = salesQ.isFetching || tvaQ.isFetching || kittyQ.isFetching || kittyTodayQ.isFetching;
    const salesFailed = !salesQ.loading && (!pulse || !today);
    const comparisons = [
        { value: g?.mom?.value, label: 'vs last month' },
        { value: g?.yoy?.value, label: 'vs last year' },
    ];

    const showroomIdentity = (row) => (
        <AppButton
            to={`/sales/branch/${encodeURIComponent(row.code)}`}
            variant="ghost"
            className="dbx-showroom-link"
            title={`${row.name} (${row.code})`}
        >
            <span className="dbx-code">{row.code}</span>
            <span className="dbx-showroom-name">{row.name}</span>
        </AppButton>
    );
    const actualCell = (row, metric = 'sale') => {
        const head = row[metric];
        if (isCategory(metric)) {
            const missing = row.coverage === false || head?.coverage === false;
            const ratio = categoryRatio(row, head);
            return <span className="dbx-category-value">
                <span className="dbx-number" title={head?.pending ? 'Achievement is pending' : missing ? 'No data' : exactAmount(head?.actual)}>
                    {head?.pending ? 'Pending' : missing ? 'No data' : amount(head?.actual)}
                </span>
                <span className="dbx-value-secondary">{ratio == null ? 'Ratio —' : `${percentage(ratio).replace('-', '−')} of sale`}</span>
            </span>;
        }
        const pending = metric === 'kitty' && head?.pending;
        return <span className="dbx-number" title={pending ? 'Kitty achievement is pending' : exactAmount(head?.actual)}>
            {pending ? 'Pending' : amount(head?.actual)}
        </span>;
    };
    const targetCell = (row, metric = 'sale') => {
        const head = row[metric];
        if (isCategory(metric)) {
            if (!categoryTargetSet(head)) return <span className="dbx-not-set">Not set</span>;
            return head.is_ratio && hasNumber(head.param)
                ? <span className="dbx-number" title={`${percentage(head.param)} of sale · Resolved target ${exactAmount(head.target)}`}>{percentage(head.param)}</span>
                : <span className="dbx-number" title={exactAmount(head.target)}>{amount(head.target)}</span>;
        }
        const configured = metric === 'kitty' ? hasKittyTarget(head) : hasTarget(head);
        const targetTitle = configured
            ? `${exactAmount(head.target)}${metric === 'kitty' && head.is_ratio && hasNumber(head.param) ? ` · ${percentage(head.param)} of total sale` : ''}`
            : undefined;
        return <span className={configured ? 'dbx-number' : 'dbx-not-set'} title={targetTitle}>
            {metric === 'kitty' ? kittyTargetText(head) : targetText(head)}
        </span>;
    };
    const achievementCell = (row, metric = 'sale') => {
        const head = row[metric];
        const value = isCategory(metric)
            ? head?.pending || head?.coverage === false || row.coverage === false || !categoryTargetSet(head) ? '—' : percentage(head.achievement_pct)
            : metric === 'kitty' ? kittyAchievement(row.kitty) : achievement(row.sale);
        return <span className="dbx-number">{value}</span>;
    };
    const metricCell = (row, metric) => <dl className="dbx-metric-cell" aria-label={`${metric.label} details`}>
        <div className="dbx-metric-actual">
            <dt className="sr-only">{metric.label} actual: </dt>
            <dd>{actualCell(row, metric.key)}</dd>
        </div>
        <div className="dbx-metric-target">
            <dt><span className="sr-only">{metric.label} </span>Target</dt>
            <dd>{targetCell(row, metric.key)}</dd>
        </div>
        <div className="dbx-metric-achievement">
            <dt className="sr-only">{metric.label} achievement: </dt>
            <dd>{achievementCell(row, metric.key)}<span className="dbx-achieved-label"> achieved</span></dd>
        </div>
    </dl>;
    /* Expanded showroom detail (owner requirement): total jewellery sale,
       category-wise sale, Kitty value, bills, pieces, targets and achievement
       percentage in one place. Sale/Kitty/target/achievement come from the
       targets payload; bills, pieces, contribution and the category split come
       from the showrooms-range report. A showroom the report does not cover
       renders "No data" — never a fabricated zero. */
    const CATEGORY_LABELS = {
        'gold-plain': 'Gold Plain',
        'diamond-jewellery': 'Diamond',
        pjws: 'Antique / PJWS',
        others: 'Others',
    };
    const renderShowroomDetail = (row) => {
        const stats = showroomStats.get(String(row.code));
        const statsPending = showroomStatsQ.loading && !showroomStatsQ.data;
        const rosterOnly = row.coverage === false;
        return (
            <div className="dbx-detail">
                <dl className="dbx-detail__facts">
                    <div>
                        <dt>Total jewellery sale</dt>
                        <dd title={exactAmount(row.sale?.actual)}>
                            {row.sale?.pending ? 'Pending'
                                : rosterOnly ? 'No data' : amount(row.sale?.actual)}
                        </dd>
                    </div>
                    <div>
                        <dt>Kitty value</dt>
                        <dd title={exactAmount(row.kitty?.actual)}>
                            {row.kitty?.pending ? 'Pending'
                                : rosterOnly ? 'No data' : amount(row.kitty?.actual)}
                        </dd>
                    </div>
                    <div>
                        <dt>Bills</dt>
                        <dd>{statsPending ? 'Loading…' : stats ? count(stats.bills) : 'No data'}</dd>
                    </div>
                    <div>
                        <dt>Pieces</dt>
                        <dd>{statsPending ? 'Loading…'
                            : stats ? `${count(stats.pieces)} pcs` : 'No data'}</dd>
                    </div>
                    <div>
                        <dt>Showroom contribution</dt>
                        <dd>{statsPending ? 'Loading…'
                            : stats && hasNumber(stats.ratio_pct) ? `${percentage(stats.ratio_pct)} of network`
                                : 'No data'}</dd>
                    </div>
                    <div>
                        <dt>Average bill</dt>
                        <dd title={exactAmount(stats?.avg_ticket)}>
                            {statsPending ? 'Loading…'
                                : stats && hasNumber(stats.avg_ticket) ? amount(stats.avg_ticket) : 'No data'}
                        </dd>
                    </div>
                </dl>

                <div className="dbx-detail__section">
                    <h4>Category-wise sale</h4>
                    {statsPending ? <p className="dbx-muted">Loading category split…</p>
                        : !stats ? <p className="dbx-muted">No category data for this showroom in {targetMonth}.</p>
                            : (
                                <table className="dbx-detail__table">
                                    <caption className="sr-only">
                                        {`${row.name || row.code} category-wise sale for ${targetMonth}`}
                                    </caption>
                                    <thead>
                                        <tr>
                                            <th scope="col">Category</th>
                                            <th scope="col" className="dbx-detail__num">Sale</th>
                                            <th scope="col" className="dbx-detail__num">Pieces</th>
                                            <th scope="col" className="dbx-detail__num">Share</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {(stats.by_category || []).map((cat) => (
                                            <tr key={cat.slug}>
                                                <th scope="row">{CATEGORY_LABELS[cat.slug] || cat.slug}</th>
                                                <td className="dbx-detail__num" title={exactAmount(cat.value)}>
                                                    {amount(cat.value)}
                                                </td>
                                                <td className="dbx-detail__num">{count(cat.pieces)} pcs</td>
                                                <td className="dbx-detail__num">
                                                    {hasNumber(cat.pct) ? `${percentage(cat.pct)}` : '—'}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                </div>

                <div className="dbx-detail__section">
                    <h4>Target vs achievement</h4>
                    <table className="dbx-detail__table">
                        <caption className="sr-only">
                            {`${row.name || row.code} target and achievement for ${targetMonth}`}
                        </caption>
                        <thead>
                            <tr>
                                <th scope="col">Head</th>
                                <th scope="col" className="dbx-detail__num">Actual</th>
                                <th scope="col" className="dbx-detail__num">Target</th>
                                <th scope="col" className="dbx-detail__num">Achievement</th>
                            </tr>
                        </thead>
                        <tbody>
                            {SHOWROOM_METRICS.map((metric) => (
                                <tr key={metric.key}>
                                    <th scope="row">{metric.label}</th>
                                    <td className="dbx-detail__num">{actualCell(row, metric.key)}</td>
                                    <td className="dbx-detail__num">{targetCell(row, metric.key)}</td>
                                    <td className="dbx-detail__num">{achievementCell(row, metric.key)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>

                {showroomStatsQ.error && !showroomStatsQ.data && (
                    <p className="dbx-detail__error" role="alert">
                        Bills, pieces and the category split could not be loaded.
                        {' '}
                        <AppButton variant="ghost" size="sm" onClick={showroomStatsQ.refetch}
                            loading={showroomStatsQ.isFetching}>Retry</AppButton>
                    </p>
                )}
            </div>
        );
    };

    const storeColumns = [
        { key: 'showroom', header: 'SHOWROOM', render: showroomIdentity },
        ...SHOWROOM_METRICS.map((metric) => ({
            key: metric.key, header: metric.label.toUpperCase(), align: 'right',
            render: (row) => metricCell(row, metric),
        })),
    ];

    return (
        <PageContainer as="section" className="dbx">
            <header className="dbx-context">
                <div>
                    <h2>Performance overview</h2>
                    <p>{salesScope}{user?.branch_name ? ` · ${user.branch_name}` : ''} · {dateLabel(todayYmd)}</p>
                </div>
                <AppButton variant="secondary" icon={<IconRefresh />} loading={refreshing} onClick={refresh}>
                {refreshing ? 'Refreshing…' : 'Refresh'}
                </AppButton>
            </header>
            <section className="dbx-sales" aria-label="Sales and Kitty summary">
                <ResponsiveGrid mobile={2} tablet={2} desktop={5} className="dbx-kpis">
                    <Metric loaded={!!today} loading={salesQ.loading} icon={<IconTrendUp />}
                        label="Today’s Sale" value={amount(today?.totals?.value)} title={exactAmount(today?.totals?.value)}
                        sub={<>{dateLabel(today?.date || todayYmd)}<br />{count(today?.totals?.bills)} bills · {count(today?.totals?.pieces)} pcs</>}
                    />
                    <Metric loaded={!!kittyToday} loading={kittyTodayLoading} icon={<IconCard />}
                        label="Today’s Kitty" unavailableLabel="Today’s Kitty unavailable"
                        value={kittyTodayHasValue ? <>{!kittyTodayComplete && <span className="dbx-kitty-available">Available </span>}{amount(kittyTodaySummary.value)}</> : 'Awaiting data'}
                        title={kittyTodayHasValue ? `${kittyTodayComplete ? 'Gross new Kitty today' : 'Available gross new Kitty today'}: ${exactAmount(kittyTodaySummary.value)} · ${kittyTodayCoverage}` : 'Today’s showroom reports are not available. A confirmed zero is shown as ₹0.'}
                        sub={<>{dateLabel(kittyToday?.range?.to || todayYmd)}<br />
                            {hasNumber(kittyTodaySummary?.accounts) ? `${count(kittyTodaySummary.accounts)} new accounts` : 'Showroom reports not available'}
                            {kittyTodayHasValue && !kittyTodayComplete && <><br />{kittyTodayCoverage} covered</>}
                        </>}
                    />
                    <Metric loaded={!!pulse} loading={salesQ.loading} icon={<IconStore />}
                        label="Sales (MTD)" value={amount(totals?.value)} title={exactAmount(totals?.value)}
                        sub={<>{salesPeriod}<br />{count(totals?.bills)} bills · {count(totals?.pieces)} pcs</>}
                    />
                    <Metric loaded={!!kitty} loading={kittyLoading} icon={<IconCard />}
                        label="Kitty (MTD)" unavailableLabel="Kitty MTD unavailable"
                        value={kittyHasValue ? <>{!kittyComplete && <span className="dbx-kitty-available">Available </span>}{amount(kittySummary.value)}</> : 'No data'}
                        title={kittyHasValue ? `${kittyComplete ? 'Gross new Kitty value' : 'Available gross new Kitty value'}: ${exactAmount(kittySummary.value)} · ${kittyCoverage}` : 'No Kitty MTD data'}
                        sub={<>{kittyPeriod}<br />
                            {hasNumber(kittySummary?.accounts) ? `${count(kittySummary.accounts)} new accounts` : 'Accounts unavailable'}
                            {kitty && !kittyComplete && <><br />{kittyCoverage} covered</>}
                        </>}
                    />
                    <Metric loaded={!!pulse} loading={salesQ.loading} icon={<IconRupee />}
                        label="Avg Bill Value" value={amount(totals?.avgTicket)} title={exactAmount(totals?.avgTicket)}
                        sub="Per bill · MTD sales period"
                    />
                </ResponsiveGrid>
                <div className="dbx-source-note" role="status" aria-live="polite">
                    <div>
                        {pulse && <>
                            <p className="dbx-comparisons">{comparisons.map((comparison) => <span key={comparison.label}>
                                {comparison.label}: {hasNumber(comparison.value)
                                    ? `${Number(comparison.value) > 0 ? '+' : ''}${percentage(comparison.value).replace('-', '−')}` : 'Unavailable'}
                            </span>)}<span className="dbx-comparison-scope">All reported sales · showroom mix may differ</span></p>
                        </>}
                        {salesFailed ? <p>{!pulse && !today ? 'Sales could not be loaded.' : !today ? 'Today’s sales could not be loaded.' : 'Monthly sales could not be loaded.'}</p>
                            : !pulse && <p>Fetching the sales period…</p>}
                    </div>
                    {salesFailed && <AppButton variant="ghost" onClick={salesQ.refetchAll} loading={salesQ.isFetching}>Retry sales</AppButton>}
                </div>
                <div className="dbx-source-note" role="status" aria-live="polite">
                    <div>
                        {kitty && <p className="dbx-kitty-scope">Kitty · {kitty.scope?.label || 'Scope unavailable'}
                            {kittyUpdated ? ` · Updated ${kittyUpdated} IST` : ''}
                        </p>}
                        {kittyToday && (!kitty || kittyToday.scope?.label !== kitty.scope?.label) && <p>
                            Today’s Kitty · {kittyToday.scope?.label || 'Scope unavailable'}
                        </p>}
                        {kittyFailed ? <p>Kitty MTD could not be loaded.</p>
                            : kittyQ.backgroundError ? <p>Kitty could not refresh. Showing the previous result.</p>
                                : kittyQ.isFetching && kitty ? <p>Updating Kitty. Previous values remain visible.</p>
                                    : kittyLoading ? <p>Fetching Kitty for this month…</p>
                                        : kitty && !kittyComplete ? <p>{kittyHasValue ? 'Available Kitty is a partial amount; other showroom data is missing.' : 'No Kitty data is available for this period.'}</p> : null}
                        {kittyTodayFailed ? <p>Today’s Kitty could not be loaded.</p>
                            : kittyTodayQ.backgroundError ? <p>Today’s Kitty could not refresh. Showing the previous result.</p>
                                : kittyTodayQ.isFetching && kittyToday ? <p>Updating today’s Kitty. Previous values remain visible.</p>
                                    : kittyTodayLoading ? <p>Fetching Kitty for today…</p>
                                        : kittyToday && !kittyTodayComplete ? <p>{kittyTodayHasValue ? 'Today’s Kitty is an available subtotal; some showroom reports are missing.' : 'Today’s Kitty reports are not available yet. Confirmed zero activity will show ₹0.'}</p> : null}
                    </div>
                    <div className="dbx-retry-actions">
                        {(kittyFailed || kittyQ.backgroundError || (kitty && !kittyComplete)) &&
                            <AppButton variant="ghost" onClick={kittyQ.refetch} loading={kittyQ.isFetching}>Retry Kitty</AppButton>}
                        {(kittyTodayFailed || kittyTodayQ.backgroundError || (kittyToday && !kittyTodayComplete)) &&
                            <AppButton variant="ghost" onClick={kittyTodayQ.refetch} loading={kittyTodayQ.isFetching}>Retry today’s Kitty</AppButton>}
                    </div>
                </div>
                <div className="dbx-data-details">
                    <SectionCard id="dbx-data-details" title="Data details" defaultOpen={false}>
                        {pulse && <p>Sales MTD: {salesPeriod} · {count(totals?.branches)} showrooms with sales · {count(totals?.rsos)} RSOs with sales.</p>}
                        <p>Kitty is gross new value (₹), shown separately from jewellery sales. Today’s Kitty covers {dateLabel(todayYmd)}; Kitty MTD covers {kittyPeriod}. Missing showroom reports are not counted as zero.</p>
                        <p>Targets compare monthly sales with configured showroom targets. Kitty actual is gross new monthly value (₹).</p>
                    </SectionCard>
                </div>
            </section>

            {user?.role === 'super_admin' && <FounderCustomerInsights />}

            <div className="dbx-workspace">
            <div className="dbx-targets">
            <SectionCard
                id="dbx-tva"
                title="Target vs Achievement"
                sub={`${targetMonth} · ${targetScope}`}
                right={
                    <div className="dbx-tva-actions">
                        {isAdmin && (
                            <AppButton to="/targets/set/showroom" variant="brand">Set targets</AppButton>
                        )}
                        <AppButton to="/targets" variant="ghost" iconRight={<IconChevR />}>View achievement</AppButton>
                    </div>
                }
            >
                <AsyncContentRegion busy={tvaQ.loading} ready={!!tva || !tvaQ.loading}
                    minHeight="calc(var(--control-height-md) + var(--space-4))" className="dbx-target-summary"
                    skeleton={<span className="sk-cell dbx-skeleton-value" />}>
                    {tva && overall.pct != null ? (
                        <div className="dbx-overall">
                            <div className="dbx-overall__amounts">
                                <span className="dbx-label">Sale · Visible Showroom Total</span>
                                <span title={`${fullRs(overall.actual)} of ${fullRs(overall.target)}`}>
                                    <strong>{compactRs(overall.actual)}</strong><span className="dbx-muted"> / {compactRs(overall.target)}</span>
                                </span>
                            </div>
                            <div className="dbx-overall__achievement"><strong>{percentage(overall.pct)}</strong><span className="dbx-label">Sale Achievement</span></div>
                        </div>
                    ) : <p className="dbx-muted">{tva ? `No sale targets set for ${targetMonth}.` : 'Target summary unavailable.'}</p>}
                </AsyncContentRegion>
                {((tva && !tva.scheme) || unsetStores > 0) && <p className="dbx-target-note">
                    {tva && !tva.scheme ? 'Targets are not configured for this month. Unavailable amounts are shown as No data.'
                        : `${count(unsetStores)} showroom${unsetStores === 1 ? '' : 's'} without a sale target; available sales remain in the total.`}
                </p>}
                {tvaQ.backgroundError && <div className="dbx-source-note" role="status">
                    <span>Targets could not refresh. Showing the previous result.</span>
                    <AppButton variant="ghost" onClick={tvaQ.refetch} loading={tvaQ.isFetching}>Retry targets</AppButton>
                </div>}
                <AppFilterBar className="dbx-showroom-filters" mobileTitle="Showrooms" applyLabel="Show results"
                    onReset={resetShowrooms} activeFilters={showroomFilters} keyboardShortcut="/"
                    shortcutFocusSelector=".dbx-showroom-search input"
                    actions={<AppButton variant="secondary" icon={<IconDownload />} onClick={exportShowrooms}
                        disabled={tvaQ.loading || !tva || !storePager.filteredTotal}
                        title="Download all matching showrooms with full rupee values">Export CSV</AppButton>}>
                    <AppInput className="dbx-showroom-search" type="search" label="Search showrooms"
                        placeholder="Name or code" value={showroomQuery} prefix={<IconSearch />}
                        onChange={(query) => updateShowroomFilters(query, selectedShowrooms)}
                        onKeyDown={(event) => {
                            if (event.key === 'Escape' && showroomQuery) {
                                event.preventDefault(); event.stopPropagation();
                                updateShowroomFilters('', selectedShowrooms);
                            }
                        }} />
                    <AppDropdown label="Showrooms" multiple searchable value={selectedShowrooms}
                        options={showroomOptions} loading={tvaQ.loading}
                        /* Keep the control enabled on failure so the operator can
                           read the reason and retry, instead of a dead control that
                           looks like "this house has no showrooms". */
                        disabled={!tva && !tvaQ.error}
                        optionsError={tvaQ.error || (!tvaQ.loading && !tva)
                            ? 'Showrooms could not be loaded.' : null}
                        onRetryOptions={tvaQ.refetch}
                        placeholder={selectedShowrooms.length ? `${selectedShowrooms.length} selected` : 'All showrooms'}
                        searchPlaceholder="Find name or code" emptyLabel="No matching showrooms"
                        onChange={(selected) => updateShowroomFilters(showroomQuery, selected)} />
                </AppFilterBar>
                <p className="dbx-filter-status" role="status" aria-live="polite">
                    {tva ? `${count(storePager.filteredTotal)} of ${count(storeRows.length)} showrooms · Export includes all matches`
                        : 'Showroom filters and export become available when the report loads.'}
                </p>
                {exportError && <p className="dbx-export-error" role="alert">{exportError}</p>}
                <AppDataTable
                    className="dbx-target-table"
                    columns={storeColumns}
                    rows={storePager.pageRows}
                    getRowId={(row) => row.id ?? row.code}
                    caption={`${targetScope}: Sale, Diamond, Antique / PJWS and Kitty target achievement for ${targetMonth}`}
                    loading={tvaQ.loading}
                    refreshing={tvaQ.isFetching && !!tva}
                    error={tvaQ.error || (!tvaQ.loading && !tva) ? 'Targets could not be loaded. Try again; contact your administrator if this continues.' : null}
                    onRetry={tvaQ.refetch}
                    retryLabel="Retry targets"
                    emptyTitle={hasShowroomFilters ? 'No matching showrooms' : 'No showroom targets available'}
                    emptyMessage={hasShowroomFilters ? 'Change your search or reset the showroom filters.'
                        : `No showrooms were returned for your access in ${targetMonth}.`}
                    minRows={5}
                    expanded={expandedShowrooms}
                    onExpandedChange={setExpandedShowrooms}
                    renderExpandedRow={renderShowroomDetail}
                    expandLabel={(row) => `${row.name || row.code} detail`}
                    pagination={{ page: storePager.page, pageCount: storePager.pages, totalRecords: storePager.filteredTotal,
                        onChange: storePager.setPage, ariaLabel: 'Showroom target achievement pagination' }}
                    mobileCard={(row) => ({
                        title: showroomIdentity(row),
                        fields: SHOWROOM_METRICS.map((metric) => ({
                            key: metric.key, label: metric.label, value: metricCell(row, metric),
                        })),
                    })}
                />
                {tva && (myRso || user?.role === 'user') && <section className="dbx-personal" aria-label="My targets">
                    <h3>My Targets{myRso && <span className="dbx-code">{myRso.emp_code}</span>}</h3>
                    {personalHeads.length > 0 ? <ResponsiveGrid mobile={1} tablet={2} desktop={2} className="dbx-personal-grid">
                        {personalHeads.map(([head, h]) => <div key={head} className="dbx-personal-head">
                            <strong>{HEAD_LABELS[head] || head}</strong>
                            <span className="dbx-number" title={`${exactAmount(h.actual)} actual; ${hasTarget(h) ? exactAmount(h.target) : targetText(h)} target`}>
                                {amount(h.actual)}<span className="dbx-muted"> / {targetText(h)}</span>
                            </span>
                            <span className="dbx-number">{achievement(h)}</span>
                        </div>)}
                    </ResponsiveGrid> : <p className="dbx-muted">No personal targets set for {targetMonth}. Contact your manager to check your targets.</p>}
                </section>}
            </SectionCard>
            </div>
            <aside className="dbx-quick-access" aria-label="Quick access">
                <SectionCard id="dbx-links" title="Quick Access">
                    <nav className="dbx-links" aria-label="Dashboard shortcuts">
                        {links.map((link) => {
                            const Icon = link.icon;
                            return <AppButton key={link.to} to={link.to} variant="ghost" className="dbx-quick-link"
                                icon={<Icon />} iconRight={<IconChevR />} title={link.desc}>
                                {link.label}
                            </AppButton>;
                        })}
                    </nav>
                </SectionCard>
            </aside>
            </div>
        </PageContainer>
    );
};

export default Dashboard;
