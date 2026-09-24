/* Stock Overview — Anvatrix layer. Same stock APIs; warehouses stay tagged. */

import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';

import { stockApi } from '../../api/stock.js';
import { useApiQuery, useApiQueries } from '../../hooks/useApiQuery.js';
import { Surface, PageHeader, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { MISSING, formatDate, formatMoney } from '../../anvatrix/format.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { saveWorkbook, readBlobError } from '../../utils/workbookDownload.js';
import { prettyDate } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    stockToday as todayYMD,
    stockNumber,
    stockMoney as compactRs,
    stockMoneyTitle as fullRs,
    stockNumberLabel as fullN,
    stockPercentLabel as formatPct,
    stockDecimalSum,
    stockRatio,
    stockStateLabel,
    stockCoverageText,
} from '../../utils/stockReporting.js';

const SORT_OPTIONS = [
    { value: 'pieces', label: 'Pieces' },
    { value: 'dead', label: 'Dead stock' },
    { value: 'age', label: 'Showroom age' },
    { value: 'age_ho', label: 'HO age' },
];

const AGE_BUCKETS_UI = [
    { key: 'normal', label: 'Normal', loDays: 0, hiDays: 90 },
    { key: 'monitor', label: 'Monitor', loDays: 90, hiDays: 180 },
    { key: 'push', label: 'Push', loDays: 180, hiDays: 270 },
    { key: 'clearance', label: 'Clearance', loDays: 270, hiDays: 365 },
    { key: 'dead', label: 'Dead', loDays: 365, hiDays: null },
].map((b) => ({
    ...b,
    range: b.hiDays === null ? `${b.loDays}+ d` : `${b.loDays}–${b.hiDays} d`,
}));

const known = (value) => stockNumber(value) != null;
const moneyFig = (value, { hasReport } = {}) => {
    if (!hasReport) return { missing: MISSING.noData };
    if (!known(value)) return { missing: MISSING.noData };
    return { value: formatMoney(value, { compact: true }), title: fullRs(value) };
};
const countFig = (value, { hasReport, suffix = '' } = {}) => {
    if (!hasReport) return { missing: MISSING.noData };
    if (!known(value)) return { missing: MISSING.noData };
    return { value: `${fullN(value)}${suffix}` };
};
const deadValueOf = (category) => category?.deadValue ?? category?.buckets?.dead?.value ?? null;
const isWarehouse = (row) => row?.sells === false;

/** Status words beside RecordList meta — token color only for danger/success/warning/info. */
const statusMeta = (label, tone) => {
    if (!label) return null;
    const color = tone === 'danger' ? 'var(--danger)'
        : tone === 'success' ? 'var(--success)'
            : tone === 'warning' ? 'var(--warning)'
                : tone === 'info' ? 'var(--info)'
                    : undefined;
    return <span className="ax-list-meta" style={color ? { color } : undefined}>{label}</span>;
};
const withStatus = (base, status) => (
    <>
        {base}
        {status ? <>{base ? ' · ' : ''}{status}</> : null}
    </>
);
const deadTone = (pct) => (Number(pct) > 25 ? 'danger' : Number(pct) > 12 ? 'warning' : 'success');
const deadStatus = (pct, tone) => (known(pct)
    ? statusMeta(`${fullN(pct, 1)}% dead`, tone || deadTone(pct))
    : null);

const categoryBreakdown = (row = {}) => ([
    { key: 'gold', label: 'Gold', unit: 'g', metric: row.gold || {} },
    { key: 'diamond', label: 'Dia', unit: 'ct', metric: row.diamond || {} },
    { key: 'pjws', label: 'PJWS', unit: 'g', metric: row.pjws || {} },
    { key: 'other', label: 'Other', unit: 'g', metric: row.other || {} },
]);

const deadCatsLine = (row) => categoryBreakdown(row).map(({ label, unit, metric }) => {
    if (!known(metric?.weight)) return `${label}: ${MISSING.noData}`;
    if (!(Number(metric.weight) > 0)) return `${label}: no stock`;
    if (!known(metric.pct)) return `${label}: ${MISSING.noData}`;
    return `${label} ${fullN(metric.pct, 1)}% dead (${stockNumber(metric.dead) == null ? MISSING.noData : `${fullN(metric.dead, 2)} ${unit}`})`;
}).join(' · ');

const ageMixLine = (buckets, basis = 'weight') => {
    const safe = buckets || {};
    if (!AGE_BUCKETS_UI.some((bucket) => safe[bucket.key])) return MISSING.noData;
    return AGE_BUCKETS_UI.map((bucket) => {
        const pct = stockNumber(safe[bucket.key]?.pct);
        return `${bucket.label} ${bucket.range}: ${formatPct(pct)} by ${basis}`;
    }).join(' · ');
};

function Section({ id, title, sub, children, loading, actions }) {
    return (
        <section className="ax-section" id={id}>
            <div className="ax-pagehead" style={{ marginBottom: 'var(--space-2)' }}>
                <div>
                    <h2 className="ax-section-title">{title}</h2>
                    {sub ? <p className="ax-section-sub">{sub}</p> : null}
                </div>
                {actions ? <div className="ax-pagehead-actions">{actions}</div> : null}
            </div>
            {loading ? <SkeletonRows count={4} /> : children}
        </section>
    );
}

export const StockDashboard = () => {
    const { user } = useAuth();
    const allowExport = canExportStock(user);

    const [date, setDate] = useState(todayYMD());
    const [brPage, setBrPage] = useState(1);
    const [brQ, setBrQ] = useState('');
    const [brDebouncedQ, setBrDQ] = useState('');
    const [brSortBy, setBrSortBy] = useState('pieces');
    const [vnPage, setVnPage] = useState(1);
    const [vnQ, setVnQ] = useState('');
    const [vnDebouncedQ, setVnDQ] = useState('');
    const [vnSortBy, setVnSortBy] = useState('pieces');
    const [busyExport, setBusyExport] = useState(null);
    const exportLock = useRef(false);
    const exportEpoch = useRef(0);

    useEffect(() => {
        exportEpoch.current += 1;
        exportLock.current = false;
        setBusyExport(null);
        return () => { exportEpoch.current += 1; exportLock.current = false; };
    }, [user?.id, user?.sub, user?.account_type, date]);

    const coreQ = useApiQueries([
        { key: ['stock', 'overview', { date }], fetcher: () => stockApi.overview(date) },
        { key: ['stock', 'summary', { date }], fetcher: () => stockApi.summary(date) },
    ], { refetchInterval: 60_000 });
    const [data, summary] = coreQ.results;
    const busy = coreQ.isFetching;
    const loadError = coreQ.error;

    const brQuery = useApiQuery(
        ['stock', 'overview-branches', { date, page: brPage, perPage: PAGINATION_PAGE_SIZE, q: brDebouncedQ, sortBy: brSortBy }],
        () => stockApi.overviewBranches({ date, page: brPage, perPage: PAGINATION_PAGE_SIZE, q: brDebouncedQ, sortBy: brSortBy }),
        { refetchInterval: 60_000 },
    );
    const br = brQuery.data;
    const busyBr = brQuery.isFetching;
    const brError = brQuery.error;

    const vnQuery = useApiQuery(
        ['stock', 'overview-vendors', { date, page: vnPage, perPage: PAGINATION_PAGE_SIZE, q: vnDebouncedQ, sortBy: vnSortBy }],
        () => stockApi.overviewVendors({ date, page: vnPage, perPage: PAGINATION_PAGE_SIZE, q: vnDebouncedQ, sortBy: vnSortBy }),
        { refetchInterval: 60_000 },
    );
    const vn = vnQuery.data;
    const busyVn = vnQuery.isFetching;
    const vnError = vnQuery.error;

    const load = () => Promise.all([coreQ.refetchAll(), brQuery.refetch(), vnQuery.refetch()]);
    const refreshError = coreQ.refreshError || brQuery.refreshError || vnQuery.refreshError;
    const mixedVersions = new Set([data, summary, br, vn].map((report) => report?.sourceVersion).filter(Boolean)).size > 1;

    useEffect(() => { if (coreQ.error) toast.error(coreQ.error); }, [coreQ.error]);
    useEffect(() => { if (brQuery.error) toast.error(brQuery.error); }, [brQuery.error]);
    useEffect(() => { if (vnQuery.error) toast.error(vnQuery.error); }, [vnQuery.error]);
    useEffect(() => {
        const t = setTimeout(() => setBrDQ(brQ.trim()), 250);
        return () => clearTimeout(t);
    }, [brQ]);
    useEffect(() => {
        const t = setTimeout(() => setVnDQ(vnQ.trim()), 250);
        return () => clearTimeout(t);
    }, [vnQ]);
    useEffect(() => { setBrPage(1); }, [date, brDebouncedQ, brSortBy]);
    useEffect(() => { setVnPage(1); }, [date, vnDebouncedQ, vnSortBy]);
    useEffect(() => {
        if (!br || busyBr) return;
        const validPage = Math.min(Math.max(1, Number.parseInt(br.page, 10) || 1), Math.max(1, Number.parseInt(br.pages, 10) || 1));
        if (brPage !== validPage) setBrPage(validPage);
    }, [br, brPage, busyBr]);
    useEffect(() => {
        if (!vn || busyVn) return;
        const validPage = Math.min(Math.max(1, Number.parseInt(vn.page, 10) || 1), Math.max(1, Number.parseInt(vn.pages, 10) || 1));
        if (vnPage !== validPage) setVnPage(validPage);
    }, [busyVn, vn, vnPage]);

    const exportSection = async (kind) => {
        if (!allowExport || exportLock.current) return;
        const epoch = exportEpoch.current;
        exportLock.current = true;
        setBusyExport(kind);
        try {
            if ((kind === 'branches' && brQ.trim() !== brDebouncedQ) || (kind === 'vendors' && vnQ.trim() !== vnDebouncedQ)) {
                throw new Error('Wait for the search to finish before exporting.');
            }
            const request = {
                branches: {
                    run: stockApi.overviewBranchesExportXlsx,
                    params: { date, q: brDebouncedQ, sortBy: brSortBy },
                    shown: br,
                    fallback: `stock-showrooms-overview-${date}.xlsx`,
                },
                vendors: {
                    run: stockApi.overviewVendorsExportXlsx,
                    params: { date, q: vnDebouncedQ, sortBy: vnSortBy },
                    shown: vn,
                    fallback: `stock-vendors-overview-${date}.xlsx`,
                },
            }[kind];
            if (!request) return;
            if (request.shown && stockNumber(request.shown.total) === 0) {
                toast.error('Nothing to export for this selection.');
                return;
            }
            const response = await request.run(request.params);
            if (epoch !== exportEpoch.current) return;
            saveWorkbook(response, request.fallback);
            toast.success('Excel report downloaded.');
        } catch (err) {
            if (epoch === exportEpoch.current) toast.error(getApiErrorMessage(await readBlobError(err), 'Export failed.'));
        } finally {
            if (epoch === exportEpoch.current) { exportLock.current = false; setBusyExport(null); }
        }
    };

    const totals = data?.totals;
    const categories = data?.categories || [];
    const hasReport = Boolean(data);

    const worstDeadCategory = useMemo(() => {
        const cats = categories.filter((c) => Number(stockNumber(c.pieces)) > 0 && stockNumber(c.deadPct) != null);
        if (!cats.length) return null;
        return [...cats].sort((a, b) => Number(b.deadPct) - Number(a.deadPct))[0];
    }, [categories]);

    const deadHouse = useMemo(() => {
        const deadValue = stockDecimalSum(categories.map(deadValueOf));
        const totalValue = stockNumber(totals?.value);
        return { value: deadValue, pct: stockRatio(deadValue, totalValue) };
    }, [categories, totals]);

    const houseBuckets = useMemo(() => {
        const out = {};
        for (const b of AGE_BUCKETS_UI) {
            out[b.key] = { value: stockDecimalSum(categories.map((c) => c?.buckets?.[b.key]?.value)) };
        }
        const total = stockDecimalSum(Object.values(out).map((bucket) => bucket.value));
        for (const b of AGE_BUCKETS_UI) {
            out[b.key].pct = stockRatio(out[b.key].value, total);
        }
        return out;
    }, [categories]);

    const valueFig = moneyFig(totals?.value, { hasReport });
    const piecesFig = countFig(totals?.pieces, { hasReport });
    const deadFig = !hasReport
        ? { missing: MISSING.noData }
        : known(deadHouse.pct)
            ? { value: `${fullN(deadHouse.pct, 1)}%`, title: fullRs(deadHouse.value) }
            : { missing: MISSING.noData };
    const ageFig = countFig(totals?.avgAge, { hasReport, suffix: ' d' });

    const categoryItems = categories.map((row) => ({
        id: row.key,
        title: row.label,
        meta: withStatus(
            prettyDate(date),
            known(row.deadPct)
                ? statusMeta(`${fullN(row.deadPct, 1)}% dead`, deadTone(row.deadPct))
                : statusMeta(MISSING.noData, 'neutral'),
        ),
        figure: known(row.value) ? formatMoney(row.value, { compact: true }) : MISSING.noData,
        facts: [
            { k: 'Pieces', v: known(row.pieces) ? fullN(row.pieces) : MISSING.noData },
            { k: 'Weight / carat', v: known(row.weight) ? `${fullN(row.weight, 2)} ${row.unit || ''}`.trim() : MISSING.noData },
            { k: 'Showroom age', v: known(row.avgAge) ? `${fullN(row.avgAge)} d` : MISSING.noData },
            { k: 'Age mix', v: ageMixLine(row.buckets, row.unit === 'ct' ? 'carat' : 'weight') },
        ],
    }));
    if (categories.length) {
        categoryItems.push({
            id: 'total',
            title: 'Total',
            meta: prettyDate(date),
            figure: known(totals?.value) ? formatMoney(totals.value, { compact: true }) : MISSING.noData,
            facts: [
                { k: 'Pieces', v: known(totals?.pieces) ? fullN(totals.pieces) : MISSING.noData },
                { k: 'Weight / carat', v: 'Mixed units' },
                { k: 'Showroom age', v: known(totals?.avgAge) ? `${fullN(totals.avgAge)} d` : MISSING.noData },
                { k: 'Dead stock', v: known(deadHouse.pct) ? `${fullN(deadHouse.pct, 1)}% · ${compactRs(deadHouse.value)}` : MISSING.noData },
                { k: 'Age mix by value', v: ageMixLine(houseBuckets, 'stock value') },
            ],
        });
    }

    const branchItems = (br?.rows || []).map((row) => ({
        id: String(row.branchId || row.code),
        title: row.name || row.code,
        meta: withStatus(
            `${row.code}${isWarehouse(row) ? '' : ` · ${stockStateLabel(row.state)}`}`,
            isWarehouse(row)
                ? statusMeta('Warehouse', 'neutral')
                : deadStatus(row.deadPct, 'warning'),
        ),
        figure: known(row.value) ? formatMoney(row.value, { compact: true }) : MISSING.noData,
        facts: [
            { k: 'Coverage', v: stockStateLabel(row.state) },
            { k: 'Type', v: isWarehouse(row) ? 'Warehouse' : 'Selling showroom' },
            { k: 'Pieces', v: known(row.pieces) ? fullN(row.pieces) : MISSING.noData },
            { k: 'Showroom age', v: known(row.avgAge) ? `${fullN(row.avgAge)} d` : MISSING.noData },
            { k: 'HO age', v: known(row.avgAgeHo) ? `${fullN(row.avgAgeHo)} d` : MISSING.noData },
            { k: 'Dead by category', v: deadCatsLine(row) },
        ],
    }));

    const vendorItems = (vn?.rows || []).map((row) => ({
        id: row.name || String(row.key || Math.random()),
        title: row.name || 'Vendor',
        meta: 'Observed vendor stock',
        figure: known(row.value) ? formatMoney(row.value, { compact: true }) : MISSING.noData,
        facts: [
            { k: 'Pieces', v: known(row.pieces) ? fullN(row.pieces) : MISSING.noData },
            { k: 'Showroom age', v: known(row.avgAge) ? `${fullN(row.avgAge)} d` : MISSING.noData },
            { k: 'HO age', v: known(row.avgAgeHo) ? `${fullN(row.avgAgeHo)} d` : MISSING.noData },
            { k: 'Dead by category', v: deadCatsLine(row) },
        ],
    }));

    const unmapped = Array.isArray(data?.coverage?.unmappedSourceCodes) ? data.coverage.unmappedSourceCodes : [];
    const duplicates = stockNumber(data?.coverage?.sameDayDuplicateTags?.tags);

    return (
        <Surface className="stock-overview-page">
            <PageHeader
                title="Stock"
                subtitle={`Inventory health · ${formatDate(date)} · showrooms and warehouses`}
                primary={<Button label={busy ? 'Refreshing…' : 'Refresh'} variant="ghost" disabled={busy} onClick={load} />}
            />

            <Tools
                ariaLabel="Stock date"
                filters={[
                    {
                        type: 'date',
                        key: 'date',
                        label: 'Snapshot date',
                        value: date,
                        onChange: (value) => { if (value) setDate(value); },
                    },
                ]}
            />
            {summary?.lastRun ? (
                <p className="ax-muted">
                    Last pipeline · {summary.lastRun.source} · {summary.lastRun.created_at
                        ? new Date(summary.lastRun.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
                        : MISSING.noData}
                </p>
            ) : null}

            {refreshError || mixedVersions ? (
                <Banner
                    tone="warning"
                    title={refreshError ? 'Refresh failed' : 'Mixed source versions'}
                    body={refreshError
                        ? `Showing the last loaded stock. ${refreshError}`
                        : 'Stock changed between sections. Refresh all sections to compare the same source.'}
                />
            ) : null}
            {loadError ? <Banner tone="danger" title="Stock could not load" body={String(loadError)} /> : null}
            <Banner
                tone={data?.coverage?.complete ? 'info' : 'warning'}
                title="Source coverage"
                body={[
                    data ? stockCoverageText(data.coverage) : (loadError ? 'Stock coverage could not be loaded.' : 'Loading stock coverage…'),
                    Number(totals?.unknownAgePieces) > 0 ? `${fullN(totals.unknownAgePieces)} ${Number(totals.unknownAgePieces) === 1 ? 'piece has' : 'pieces have'} no valid age.` : '',
                    Number(totals?.unclassifiedPieces) > 0 ? `${fullN(totals.unclassifiedPieces)} pieces need category mapping.` : '',
                ].filter(Boolean).join(' ')}
            />
            {unmapped.length > 0 ? (
                <Banner
                    tone="warning"
                    title="Source codes outside the showroom roster"
                    body={unmapped.map((item) => `${item.code || 'Blank code'} · ${fullN(item.tags)} tags`).join(' · ')}
                />
            ) : null}
            {duplicates > 0 ? (
                <Banner
                    tone="warning"
                    title="Duplicate same-day tags"
                    body={`${fullN(duplicates)} ${duplicates === 1 ? 'tag appears' : 'tags appear'} under more than one showroom on ${prettyDate(date)}.`}
                />
            ) : null}
            {(data?.alerts || []).map((alert, index) => (
                <Banner key={`${alert.level}-${index}`} tone={alert.level === 'warn' ? 'warning' : alert.level === 'error' ? 'danger' : 'info'} title="Stock alert" body={alert.message} />
            ))}

            <div className="ax-field-grid">
                <Stat
                    label="Stock value"
                    value={valueFig.value}
                    missing={valueFig.missing}
                    caption={`${known(totals?.branches) ? fullN(totals.branches) : MISSING.noData} showrooms · ${known(totals?.vendors) ? fullN(totals.vendors) : MISSING.noData} vendors`}
                />
                <Stat
                    label="Total pieces"
                    value={piecesFig.value}
                    missing={piecesFig.missing}
                    caption={`Tags counted · ${known(totals?.categories) ? fullN(totals.categories) : MISSING.noData} categories`}
                />
                <Stat
                    label="Dead stock"
                    value={deadFig.value}
                    missing={deadFig.missing}
                    caption={worstDeadCategory
                        ? `${compactRs(deadHouse.value)} stuck · worst: ${worstDeadCategory.label} ${fullN(worstDeadCategory.deadPct, 1)}%`
                        : `${compactRs(deadHouse.value)} stuck over 365 d`}
                />
                <Stat
                    label="Avg age"
                    value={ageFig.value}
                    missing={ageFig.missing}
                    caption="For this showroom snapshot"
                />
            </div>

            <Section
                id="stx-cats"
                title="Category age profile"
                sub={`Value tied per age bucket · ${prettyDate(date)}`}
                loading={!data && !loadError}
            >
                {loadError ? null : <RecordList items={categoryItems} empty="No category observations" />}
            </Section>

            <Section
                id="stx-showrooms"
                title="Showroom stock"
                sub={`${known(br?.total) ? fullN(br.total) : MISSING.noData} roster rows · warehouses tagged`}
                loading={!br && !brError}
                actions={(
                    <div className="ax-inline-actions" style={{ marginTop: 0 }}>
                        <Button label="Reload" variant="ghost" disabled={busyBr} onClick={() => brQuery.refetch()} />
                        {allowExport ? <Button label={busyExport === 'branches' ? 'Exporting…' : 'Export Excel'} variant="ghost" disabled={Boolean(busyExport)} onClick={() => exportSection('branches')} /> : null}
                    </div>
                )}
            >
                <Tools
                    ariaLabel="Showroom stock filters"
                    search={brQ}
                    searchLabel="Search showroom"
                    searchPlaceholder="Code or name"
                    onSearch={setBrQ}
                    sort={brSortBy}
                    onSort={setBrSortBy}
                    sortOptions={SORT_OPTIONS}
                />
                {brError ? (
                    <Banner tone="danger" title="Showroom stock failed" body={String(brError)} action={<Button label="Try again" variant="ghost" onClick={() => brQuery.refetch()} />} />
                ) : (
                    <>
                        <RecordList items={branchItems} empty="No showrooms match" />
                        <Pager
                            page={br?.page || brPage}
                            pages={br?.pages || 0}
                            records={br?.total || 0}
                            recordLabel="Showrooms"
                            onGo={setBrPage}
                        />
                    </>
                )}
            </Section>

            <Section
                id="stx-vendors"
                title="Vendor stock"
                sub={`${known(vn?.total) ? fullN(vn.total) : MISSING.noData} vendors · all categories`}
                loading={!vn && !vnError}
                actions={(
                    <div className="ax-inline-actions" style={{ marginTop: 0 }}>
                        <Button label="Reload" variant="ghost" disabled={busyVn} onClick={() => vnQuery.refetch()} />
                        {allowExport ? <Button label={busyExport === 'vendors' ? 'Exporting…' : 'Export Excel'} variant="ghost" disabled={Boolean(busyExport)} onClick={() => exportSection('vendors')} /> : null}
                    </div>
                )}
            >
                <Tools
                    ariaLabel="Vendor stock filters"
                    search={vnQ}
                    searchLabel="Search vendor"
                    searchPlaceholder="Vendor name"
                    onSearch={setVnQ}
                    sort={vnSortBy}
                    onSort={setVnSortBy}
                    sortOptions={SORT_OPTIONS}
                />
                {vnError ? (
                    <Banner tone="danger" title="Vendor stock failed" body={String(vnError)} action={<Button label="Try again" variant="ghost" onClick={() => vnQuery.refetch()} />} />
                ) : (
                    <>
                        <RecordList items={vendorItems} empty="No vendor observations" />
                        <Pager
                            page={vn?.page || vnPage}
                            pages={vn?.pages || 0}
                            records={vn?.total || 0}
                            recordLabel="Vendors"
                            onGo={setVnPage}
                        />
                    </>
                )}
            </Section>
        </Surface>
    );
};

export default StockDashboard;
