/* RSO detail — Anvatrix lists. Same rsoDetail APIs, filters and exports. */
import { useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { salesApi } from '../../api/sales.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useSalesReportingFilters } from '../../hooks/useSalesReportingFilters.js';
import { SalesReportingFilters } from '../../components/sales/SalesReportingFilters.jsx';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { CAT_LABEL, CAT_ORDER, SalesCategoryGrid, SalesTrendLineChart } from '../../components/sales/SalesCadenceParts.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { Surface, PageHeader } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat, keepDates } from '../../anvatrix/Data.jsx';
import { SearchField } from '../../anvatrix/Fields.jsx';
import { MISSING, formatMoney } from '../../anvatrix/format.js';
import { canExportSales } from '../../utils/permissions.js';
import { parseRsoLabel } from '../../utils/rso.js';
import { fullN, prettyDate, prettyMonth } from '../../utils/numberFormat.js';
import { toReportCsv, downloadCsv } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { salesDetailBackLink, salesDetailCategory } from './salesDetailNavigation.js';
import { rsoTrendExportMeta, rsoTrendExportRows, RSO_TREND_COLUMNS } from './rsoDetailModel.js';

const known = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const moneyText = (value) => (known(value) ? formatMoney(value, { compact: true }) : MISSING.noData);
const countText = (value) => (known(value) ? fullN(value, 0) : MISSING.noData);
const percentText = (value) => (known(value) ? `${Number(value).toFixed(1)}%` : 'Not available');
const coverageLabel = (row) => ({
    registered: 'Registered · trading date not set',
    not_open: 'Not open in this period',
    missing: 'No observed RSO sales',
    data_present: 'RSO sales observed',
}[row.coverageState] || (row.coverage ? 'RSO sales observed' : 'No observed RSO sales'));

const categoryGrid = (rows, totals, buckets) => (
    <SalesCategoryGrid
        byCategory={rows || []}
        buckets={buckets}
        totalValue={totals?.value}
        totalPieces={totals?.sourceLines ?? totals?.pieces}
        totalShare={known(totals?.value) && Number(totals.value) > 0 ? 100 : null}
        pieceLabel="source lines"
        pieceShortLabel="source lines"
        preserveMissing
        animateValues={false}
    />
);

function Section({ id, title, sub, children, loading, empty, emptyTitle, emptyBody, actions }) {
    return (
        <section className="ax-section" id={id} aria-label={title}>
            <div className="ax-pagehead" style={{ marginBottom: 'var(--space-2)' }}>
                <div>
                    <h2 className="ax-section-title">{title}</h2>
                    {sub ? <p className="ax-section-sub">{sub}</p> : null}
                </div>
                {actions ? <div className="ax-pagehead-actions">{actions}</div> : null}
            </div>
            {loading ? <SkeletonRows count={4} /> : null}
            {!loading && empty ? <EmptyState title={emptyTitle} body={emptyBody} /> : null}
            {!loading && !empty ? children : null}
        </section>
    );
}

function ProductSubcategories({ rows, label }) {
    const pager = useClientPager(rows, { searchKeys: ['subcat'] });
    const items = pager.pageRows.map((row) => ({
        id: `${row.mainCat}/${row.subcat}`,
        title: row.subcat,
        figure: moneyText(row.value),
        facts: [
            { k: 'Sales value', v: moneyText(row.value) },
            { k: 'Source lines', v: countText(row.sourceLines) },
            { k: 'Distinct bills', v: countText(row.bills) },
            { k: 'Overall share', v: percentText(row.pct) },
        ],
    }));
    return (
        <div className="rso-subcats">
            <SearchField
                label={`${label} sub-categories`}
                value={pager.q}
                onChange={pager.setQ}
                placeholder="Search sub-categories"
            />
            {!pager.pageRows.length ? (
                <EmptyState
                    title="No sub-category records"
                    body="No observed source lines for this category in the selected period."
                />
            ) : (
                <>
                    <RecordList items={items} />
                    <Pager
                        page={pager.page}
                        pages={pager.pages}
                        records={pager.filteredTotal}
                        onGo={pager.setPage}
                    />
                </>
            )}
            <p className="ax-muted" role="note">A bill can contain several sub-categories. Their distinct bill counts cannot be added together.</p>
        </div>
    );
}

export const SalesRsoDetail = () => {
    const { name = '' } = useParams();
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const { user } = useAuth();
    const allowExport = canExportSales(user);
    const reporting = useSalesReportingFilters();
    const category = salesDetailCategory(params);
    const filters = { ...reporting.filters, cat: category.cat };
    const filterKey = JSON.stringify(filters);
    const query = useApiQuery(
        ['sales', 'rso-detail', { name, ...filters }],
        () => salesApi.rsoDetail(name, filters),
        { enabled: !reporting.error && !category.error },
    );
    const data = query.data;
    const invalidSelection = data?.selection?.valid === false;
    const error = reporting.error?.message || category.error || query.error;
    const loading = !data && query.loading && !error;
    const [showMonths, setShowMonths] = useState(false);
    const [openMaster, setOpenMaster] = useState(null);
    const showroomPager = useClientPager(data?.branches, { searchKeys: ['code', 'name'] });
    const monthPager = useClientPager(data?.trend);
    useEffect(() => {
        setShowMonths(false);
        setOpenMaster(null);
        showroomPager.setPage(1);
        showroomPager.setQ('');
        monthPager.setPage(1);
    }, [name, filterKey]); // eslint-disable-line react-hooks/exhaustive-deps

    const identity = parseRsoLabel(data?.emp_code ? `${data.name}-${data.emp_code}` : data?.name || name);
    const titleText = identity.empCode
        ? `${identity.empCode} ${identity.name || ''}`.trim()
        : (identity.name || 'RSO profile');
    const headerTitle = identity.empCode
        ? (
            <span className="rso-detail-title">
                <span className="rso-detail-title__code">{identity.empCode}</span>
                {' '}
                <span>{identity.name}{category.cat && !category.error ? ` · ${category.label}` : ''}</span>
            </span>
        )
        : titleText;

    const subsByMaster = useMemo(() => {
        const groups = new Map(CAT_ORDER.map((slug) => [slug, []]));
        for (const row of data?.subCategories || []) {
            groups.get(CAT_ORDER.includes(row.mainCat) ? row.mainCat : 'others').push(row);
        }
        return groups;
    }, [data?.subCategories]);
    const masterRows = CAT_ORDER.map((slug) => ({
        ...(data?.byCategory || []).find((row) => row.slug === slug),
        slug,
        label: CAT_LABEL(slug),
    }));
    const totals = data?.totals;
    const rangeLabel = `${prettyDate(filters.from)} – ${prettyDate(filters.to)}`;
    const trendLabel = data?.trendRange
        ? `${prettyDate(data.trendRange.from)} – ${prettyDate(data.trendRange.to)}`
        : '13-month context to selected end date';

    const exportTrend = () => {
        if (!allowExport || !data || invalidSelection || query.isFetching) return;
        const subject = data.emp_code ? `${data.emp_code} ${data.name || ''}`.trim() : data.name;
        downloadCsv(
            `rso-${data.emp_code || 'profile'}-13m-trend.csv`,
            toReportCsv(rsoTrendExportMeta(data, filters, { subject, kind: 'RSO' }), rsoTrendExportRows(data, filters), RSO_TREND_COLUMNS),
        );
    };

    const showroomItems = showroomPager.pageRows.map((row) => ({
        id: String(row.branchId ?? row.code),
        title: `${row.code} · ${row.name}`,
        meta: `${coverageLabel(row)}${row.activeSince ? ` · Trading since ${prettyDate(row.activeSince)}` : ''}`,
        figure: moneyText(row.value),
        facts: [
            { k: 'Sales value', v: moneyText(row.value) },
            { k: 'Distinct bills', v: countText(row.bills) },
            { k: 'Source lines', v: countText(row.sourceLines) },
            { k: 'Share', v: percentText(row.pct) },
        ],
    }));

    const monthItems = monthPager.pageRows.map((row) => ({
        id: row.month,
        title: prettyMonth(row.month),
        meta: row.coverage ? 'Sales observed' : 'No observed sales',
        figure: moneyText(row.value),
        facts: [
            { k: 'Sales value', v: moneyText(row.value) },
            { k: 'Distinct bills', v: countText(row.bills) },
            { k: 'Source lines', v: countText(row.sourceLines) },
            { k: 'Average per bill', v: moneyText(row.avgTicket) },
        ],
        actions: row.coverage ? (
            <div>{categoryGrid(row.byCategory, row, row.buckets)}</div>
        ) : null,
    }));

    const masterItems = masterRows.map((row) => ({
        id: row.slug,
        title: row.label,
        figure: moneyText(row.value),
        facts: [
            { k: 'Sales value', v: moneyText(row.value) },
            { k: 'Source lines', v: countText(row.pieces) },
            { k: 'Overall share', v: percentText(row.pct) },
        ],
        actions: (
            <div>
                <Button
                    label={openMaster === row.slug ? 'Hide sub-categories' : 'Show sub-categories'}
                    variant="outline"
                    size="sm"
                    onClick={() => setOpenMaster((current) => (current === row.slug ? null : row.slug))}
                />
                {openMaster === row.slug ? (
                    <ProductSubcategories
                        key={`${filterKey}/${row.slug}`}
                        rows={subsByMaster.get(row.slug) || []}
                        label={row.label}
                    />
                ) : null}
            </div>
        ),
    }));

    const selectionBlocked = invalidSelection || reporting.error || category.error;

    return (
        <Surface>
            <PageHeader
                title={headerTitle}
                subtitle={`${category.label} · RSO contribution within the applied showroom and date selection.`}
                primary={(
                    <Button
                        label={query.isFetching ? 'Refreshing…' : 'Refresh report'}
                        variant="secondary"
                        disabled={query.isFetching || Boolean(reporting.error || category.error)}
                        onClick={query.refetch}
                    />
                )}
                secondary={(
                    <Button
                        label="Back to sales"
                        variant="ghost"
                        onClick={() => navigate(salesDetailBackLink(params, filters))}
                    />
                )}
            />

            <div className="rso-detail">
                <SalesReportingFilters
                    value={filters}
                    onApply={reporting.apply}
                    onReset={reporting.reset}
                    showrooms={data?.showrooms || []}
                    loading={loading}
                    error={query.error}
                    onRetry={query.refetch}
                />

                {query.backgroundError && (
                    <Banner
                        title="Refresh failed"
                        body="Previously loaded data remains visible."
                        action={<Button label="Try again" variant="ghost" onClick={query.refetch} />}
                    />
                )}

                {selectionBlocked ? (
                    <Section id="rso-selection" title="Report selection">
                        <Banner
                            tone="danger"
                            title="Selection unavailable"
                            body={reporting.error?.message || category.error || 'A selected showroom is unavailable or outside your access. Reset the selection to continue.'}
                        />
                        <Button label="Reset report selection" onClick={reporting.reset} />
                    </Section>
                ) : (
                    <>
                        {data && (
                            <>
                                <p className="ax-muted" role="note">
                                    {data.currentBranch
                                        ? <>Latest observed showroom: <strong>{data.currentBranch.code} · {data.currentBranch.name}</strong> on {keepDates(prettyDate(data.currentBranch.lastSaleDate))}. </>
                                        : 'No latest showroom observation is available. '}
                                    This is sales activity within the selected showrooms on or before the end date; it does not establish an employment assignment.
                                </p>
                                <div className="ax-field-grid">
                                    <Stat label="Sales value" value={moneyText(totals?.value)} missing={!known(totals?.value) ? MISSING.noData : undefined} caption="Signed source amounts · INR" />
                                    <Stat label="Distinct bills" value={countText(totals?.bills)} missing={!known(totals?.bills) ? MISSING.noData : undefined} caption="Financial year + showroom + invoice" />
                                    <Stat label="Source lines" value={countText(totals?.sourceLines)} missing={!known(totals?.sourceLines) ? MISSING.noData : undefined} caption="Includes return lines" />
                                    <Stat label="Average per bill" value={moneyText(totals?.avgTicket)} missing={!known(totals?.avgTicket) ? MISSING.noData : undefined} caption="Sales value / distinct bills" />
                                    <Stat label="Selected showrooms" value={countText(totals?.branches)} missing={!known(totals?.branches) ? MISSING.noData : undefined} caption={`${countText(totals?.observedBranches)} with observed RSO sales`} />
                                    <Stat label="Discount" value={moneyText(totals?.discount)} missing={!known(totals?.discount) ? MISSING.noData : undefined} caption="Observed source discount amounts" />
                                </div>
                                <p className="ax-muted" role="note">{category.label} · observed sales records; synchronization completeness is unverified. Missing observations do not establish zero sales.</p>
                                <Section id="rso-categories" title="Category contribution" sub={rangeLabel}>
                                    {categoryGrid(data.byCategory, totals, data.buckets)}
                                </Section>
                            </>
                        )}

                        <Section
                            id="rso-showrooms"
                            title="Selected showrooms"
                            sub={rangeLabel}
                            loading={loading}
                            empty={!loading && !showroomPager.pageRows.length && !error}
                            emptyTitle="No selected showrooms"
                            emptyBody="No authorized active showroom matches this search or selection."
                        >
                            {error && !data ? (
                                <Banner
                                    tone="danger"
                                    title="Showroom list could not load"
                                    body={typeof error === 'string' ? error : getApiErrorMessage(error, 'Try again.')}
                                    action={<Button label="Try again" variant="ghost" onClick={query.refetch} />}
                                />
                            ) : (
                                <>
                                    <SearchField
                                        label="Search showrooms"
                                        value={showroomPager.q}
                                        onChange={showroomPager.setQ}
                                        placeholder="Code or showroom name"
                                    />
                                    {showroomPager.pageRows.length ? (
                                        <>
                                            <RecordList items={showroomItems} />
                                            <Pager
                                                page={showroomPager.page}
                                                pages={showroomPager.pages}
                                                records={showroomPager.filteredTotal}
                                                onGo={showroomPager.setPage}
                                            />
                                        </>
                                    ) : null}
                                </>
                            )}
                        </Section>

                        {data && (
                            <>
                                <Section
                                    id="rso-trend"
                                    title="Monthly cadence"
                                    sub={trendLabel}
                                    actions={allowExport ? (
                                        <Button
                                            label="Export trend CSV"
                                            variant="ghost"
                                            disabled={query.isFetching || !data.trend?.length}
                                            onClick={exportTrend}
                                        />
                                    ) : null}
                                >
                                    <p className="ax-muted" data-testid="rso-trend-total" role="status">
                                        <strong>{moneyText(data.trendTotals?.value)}</strong>
                                        {' · '}
                                        {countText(data.trendTotals?.bills)} distinct bills
                                        {' · '}
                                        {countText(data.trendTotals?.sourceLines)} source lines across this context.
                                    </p>
                                    <p className="ax-muted" role="note">A bill with activity in several months is counted once in the context total. Missing months remain gaps; returns can make an observed month negative.</p>
                                    <SalesTrendLineChart
                                        data={data.trend || []}
                                        xKey="month"
                                        xLabel={prettyMonth}
                                        headTitle="Monthly sales value"
                                        preserveMissing
                                        pieceLabel="source lines"
                                    />
                                    <Button
                                        label={showMonths ? 'Hide monthly breakdown' : 'Show monthly breakdown'}
                                        variant="secondary"
                                        onClick={() => setShowMonths((value) => !value)}
                                    />
                                    {showMonths && (
                                        <div id="rso-month-rows">
                                            {categoryGrid(data.trendTotals?.byCategory, data.trendTotals, data.trendTotals?.buckets)}
                                            {!monthPager.pageRows.length ? (
                                                <EmptyState
                                                    title="No eligible monthly periods"
                                                    body="The selected showrooms had no trading period within this context."
                                                />
                                            ) : (
                                                <>
                                                    <RecordList items={monthItems} />
                                                    <Pager
                                                        page={monthPager.page}
                                                        pages={monthPager.pages}
                                                        records={monthPager.filteredTotal}
                                                        onGo={monthPager.setPage}
                                                    />
                                                </>
                                            )}
                                        </div>
                                    )}
                                </Section>

                                <Section id="rso-products" title="Product contribution" sub={rangeLabel}>
                                    <RecordList items={masterItems} />
                                </Section>
                            </>
                        )}
                    </>
                )}
            </div>
        </Surface>
    );
};

export default SalesRsoDetail;
