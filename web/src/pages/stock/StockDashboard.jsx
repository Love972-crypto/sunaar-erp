/* Stock Overview — Anvatrix layer. Same stock APIs; warehouses stay tagged. */

import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';

import { stockApi } from '../../api/stock.js';
import { useApiQuery, useApiQueries } from '../../hooks/useApiQuery.js';
import { Surface, PageHeader, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { MISSING, formatDate } from '../../anvatrix/format.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { saveWorkbook, readBlobError } from '../../utils/workbookDownload.js';
import { prettyDate } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    stockToday as todayYMD,
    stockNumber,
    stockMoneyTitle as fullRs,
    stockNumberLabel as fullN,
    stockDecimalSum,
    stockRatio,
    stockStateLabel,
    stockCoverageText,
} from '../../utils/stockReporting.js';
import { ageMixParts, measurePart, moneyPart, partialMoneySum, sumMoneyPart } from './stockMoneyModel.js';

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
/* SK-01 (restored 25-Sep-2026): a compact ₹ figure keeps the exact source
   amount in its title, as the pre-batch-18 cells did; unknown reads No data. */
const Money = ({ value }) => {
    const part = moneyPart(value);
    return part.title ? <span title={part.title}>{part.text}</span> : part.text;
};
/* SKC-02: a rounded or compacted weight / carat keeps its exact digits. */
const Measure = ({ value, unit }) => {
    const part = measurePart(value, unit || '', 2);
    return part.title ? <span title={part.title}>{part.text}</span> : part.text;
};
const moneyFig = (value, { hasReport } = {}) => {
    if (!hasReport) return { missing: MISSING.noData };
    if (!known(value)) return { missing: MISSING.noData };
    return { value: <Money value={value} /> };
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

/* SK-02 (restored 25-Sep-2026): each age bucket says its share and the
   rupees sitting in it ("where ₹ is stuck"), one bucket per line. A total's
   bucket names how many categories its rupees cover when some are unknown. */
const AgeMix = ({ buckets, basis = 'weight' }) => {
    const parts = ageMixParts(buckets, AGE_BUCKETS_UI, basis);
    if (!parts) return MISSING.noData;
    return parts.map((part) => (
        <span key={part.key} style={{ display: 'block' }} data-age-bucket={part.key}>
            {part.text} · {part.money.title ? <span title={part.money.title}>{part.money.text}</span> : part.money.text}{part.money.suffix}
        </span>
    ));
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
        const values = categories.map(deadValueOf);
        const deadValue = stockDecimalSum(values);
        const totalValue = stockNumber(totals?.value);
        /* value (every category known) drives the share; sum is the plain sum
           of the known category dead rupees, read like the Dead bucket. */
        return { value: deadValue, pct: stockRatio(deadValue, totalValue), sum: partialMoneySum(values) };
    }, [categories, totals]);

    const houseBuckets = useMemo(() => {
        const out = {};
        for (const b of AGE_BUCKETS_UI) {
            const values = categories.map((c) => c?.buckets?.[b.key]?.value);
            /* value (every category known) drives the share; sum is the plain
               sum of the known category rupees listed above the total. */
            out[b.key] = { value: stockDecimalSum(values), sum: partialMoneySum(values) };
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
            ? { value: <span title={fullRs(deadHouse.value)}>{`${fullN(deadHouse.pct, 1)}%`}</span> }
            : { missing: MISSING.noData };
    /* The stuck rupees are the plain sum of the known categories, labelled
       "(3 of 4 categories)" when some are unknown; the share above needs all. */
    const deadMoney = sumMoneyPart(deadHouse.sum);
    const deadRupees = deadMoney.title ? <span title={deadMoney.title}>{deadMoney.text}</span> : null;
    const deadStuck = deadRupees ? <>{deadRupees} stuck</> : `Stuck value ${MISSING.noData}`;
    const deadCaption = worstDeadCategory
        ? <>{deadStuck}{deadMoney.suffix} · worst: {worstDeadCategory.label} {fullN(worstDeadCategory.deadPct, 1)}%</>
        : (deadRupees ? <>{deadStuck} over 365 d{deadMoney.suffix}</> : deadStuck);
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
        figure: <Money value={row.value} />,
        facts: [
            { k: 'Pieces', v: known(row.pieces) ? fullN(row.pieces) : MISSING.noData },
            { k: 'Weight / carat', v: <Measure value={row.weight} unit={row.unit} /> },
            { k: 'Showroom age', v: known(row.avgAge) ? `${fullN(row.avgAge)} d` : MISSING.noData },
            { k: 'Age mix', v: <AgeMix buckets={row.buckets} basis={row.unit === 'ct' ? 'carat' : 'weight'} /> },
        ],
    }));
    if (categories.length) {
        categoryItems.push({
            id: 'total',
            title: 'Total',
            meta: prettyDate(date),
            figure: <Money value={totals?.value} />,
            facts: [
                { k: 'Pieces', v: known(totals?.pieces) ? fullN(totals.pieces) : MISSING.noData },
                { k: 'Weight / carat', v: 'Mixed units' },
                { k: 'Showroom age', v: known(totals?.avgAge) ? `${fullN(totals.avgAge)} d` : MISSING.noData },
                { k: 'Dead stock', v: deadRupees
                    ? <>{known(deadHouse.pct) ? `${fullN(deadHouse.pct, 1)}%` : MISSING.noData} · {deadRupees}{deadMoney.suffix}</>
                    : MISSING.noData },
                { k: 'Age mix by value', v: <AgeMix buckets={houseBuckets} basis="stock value" /> },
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
        figure: <Money value={row.value} />,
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
        figure: <Money value={row.value} />,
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

            {/* SK-03: while the first overview read is out the tiles are skeletons,
                never "No data" (StockCategory gates its tiles the same way). */}
            {!data && !loadError ? <SkeletonRows count={2} /> : (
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
                    caption={deadCaption}
                />
                <Stat
                    label="Avg age"
                    value={ageFig.value}
                    missing={ageFig.missing}
                    caption="For this showroom snapshot"
                />
            </div>
            )}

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
