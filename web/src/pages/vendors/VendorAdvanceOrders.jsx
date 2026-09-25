import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { advanceOrdersApi } from '../../api/advanceOrders.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { fullN, prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { PageHeader, Surface, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows } from '../../anvatrix/Data.jsx';
import { AdvanceOrderDrawer, STAGE_META } from '../orders/AdvanceOrderDrawer.jsx';

const STAGE_LABEL_COLOR = {
    danger: 'var(--danger)',
    success: 'var(--success)',
    warning: 'var(--warning)',
    info: 'var(--info)',
};
const stageLabelStyle = (tone) => {
    const color = STAGE_LABEL_COLOR[tone];
    return color ? { color } : undefined;
};

const TABS = [
    { value: 'confirm', label: 'New Orders', countKey: 'to_confirm' },
    { value: 'dispatch', label: 'Ready to Dispatch', countKey: 'to_dispatch' },
    { value: 'history', label: 'History' },
];

/* reassigned_away reaches the vendor that LOST the order (W1-03); without it
   this list keeps showing an order that now belongs to someone else. */
const LIVE_EVENTS = [
    'fulfilment.sent_to_vendor',
    'fulfilment.confirmed_by_vendor',
    'fulfilment.rejected_by_vendor',
    'fulfilment.dispatched',
    'fulfilment.cancelled',
    'fulfilment.reassigned',
    'fulfilment.reassigned_away',
];

const CATEGORY_LABELS = {
    pjws: 'PJWS Jewellery',
    antique: 'PJWS Jewellery',
    gold_plain: 'Gold Plain',
    diamond: 'Diamond',
};

/* Business dates are IST and read in the Indian format on every page. */
const DATE_FORMATTER = new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
});
const FILE_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'Asia/Kolkata',
});
const EVENT_LABEL = {
    confirm: 'SENT',
    dispatch: 'CONFIRMED',
    history: 'LAST UPDATE',
};

/* The vendor manufactures to these numbers: a 12.345 g floor rounded to 12 g
   is a different brief. Weights and carats keep three decimals here, as they
   do on the staff list. */
const WEIGHT_DECIMALS = 3;

const orderNumber = (row) => row.order_no || row.order_id || 'Not recorded';
const rowKey = (row) => row.id || `${row.fy_year}-${row.branch_code}-${row.order_id || row.order_no}`;
const productName = (row) => row.product || row.product_name || row.source_product_name || 'Unnamed product';
const categoryLabel = (value) => CATEGORY_LABELS[value] || value || 'Not specified';

const displayDate = (value) => {
    if (!value) return 'Not recorded';
    const raw = String(value);
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    const parsed = dateOnly
        ? new Date(`${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}T00:00:00+05:30`)
        : new Date(raw);
    return Number.isNaN(parsed.getTime()) ? 'Not recorded' : DATE_FORMATTER.format(parsed);
};

const deliveryLabel = (row) => (
    row.delivery_date ? `Deliver by ${displayDate(row.delivery_date)}` : 'No delivery date'
);

const eventMeta = (row, tab) => {
    if (tab === 'dispatch') {
        return {
            date: row.confirmed_at || row.sent_at,
            detail: deliveryLabel(row),
        };
    }
    if (tab === 'history') {
        const rejected = row.stage === 'rejected_by_vendor';
        return {
            date: rejected ? row.rejected_at : (row.dispatched_at || row.confirmed_at || row.sent_at),
            detail: rejected ? 'Rejection recorded' : 'Dispatch recorded',
        };
    }
    return {
        date: row.sent_at,
        detail: deliveryLabel(row),
    };
};

const saveBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
};

const fileDateStamp = () => {
    const parts = Object.fromEntries(
        FILE_DATE_FORMATTER.formatToParts(new Date())
            .filter(({ type }) => type !== 'literal')
            .map(({ type, value }) => [type, value]),
    );
    return `${parts.year}-${parts.month}-${parts.day}`;
};

export const specificationSummary = (row) => {
    const specs = row.specifications || {};
    const category = row.category || specs.category;
    if (category === 'diamond') {
        return [specs.goldCarat, specs.diamondColor, specs.clarity, specs.goldColor].filter(Boolean).join(' · ') || 'Diamond brief';
    }
    if (category === 'pjws' || category === 'antique') {
        return specs.grossWeightMin != null && specs.grossWeightMax != null
            ? `Gross ${fullN(specs.grossWeightMin, WEIGHT_DECIMALS)}–${fullN(specs.grossWeightMax, WEIGHT_DECIMALS)} g`
            : 'PJWS brief';
    }
    if (category === 'gold_plain') {
        return specs.netWeightMin != null && specs.netWeightMax != null
            ? `Net ${fullN(specs.netWeightMin, WEIGHT_DECIMALS)}–${fullN(specs.netWeightMax, WEIGHT_DECIMALS)} g`
            : 'Gold Plain brief';
    }
    return row.total_order_wt ? `${fullN(row.total_order_wt, WEIGHT_DECIMALS)} g` : 'Specifications in order';
};

/* Search (q: order number, product or showroom) and the month sent (YYYY-MM,
   IST) run on the server over the vendor's whole register, for the list and
   the export alike (fulfilment.controller.js vendorList / vendorExport). */
const MONTH_CHOICES = 24;
const istMonthKey = (date) => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit',
}).format(date).slice(0, 7);
/* The current IST month and the 23 before it, newest first. */
const recentSentMonths = (now = new Date()) => {
    const [year, month] = istMonthKey(now).split('-').map(Number);
    return Array.from({ length: MONTH_CHOICES }, (_, index) => {
        const total = year * 12 + (month - 1) - index;
        return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
    });
};

const useReferencePhotos = (rows) => {
    const [urls, setUrls] = useState({});
    const ids = useMemo(
        () => [...new Set(rows.map((row) => row.reference_photo_id).filter(Boolean))],
        [rows],
    );
    const key = ids.join(',');

    useEffect(() => {
        if (!ids.length) {
            setUrls({});
            return undefined;
        }
        let active = true;
        const created = [];
        Promise.all(ids.map(async (id) => {
            try {
                return [id, await advanceOrdersApi.fulfilmentPhotoUrl(id)];
            } catch {
                return null;
            }
        })).then((pairs) => {
            if (!active) {
                pairs.forEach((pair) => pair?.[1] && URL.revokeObjectURL(pair[1]));
                return;
            }
            const next = {};
            pairs.forEach((pair) => {
                if (!pair) return;
                next[pair[0]] = pair[1];
                created.push(pair[1]);
            });
            setUrls(next);
        });
        return () => {
            active = false;
            created.forEach((url) => URL.revokeObjectURL(url));
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    return (row) => urls[row.reference_photo_id] || null;
};

export const VendorAdvanceOrders = () => {

    const { user } = useAuth();
    const [tab, setTab] = useState('confirm');
    const [page, setPage] = useState(1);
    const [searchInput, setSearchInput] = useState('');
    const [search, setSearch] = useState('');
    const [month, setMonth] = useState('');
    const [drawerOrder, setDrawerOrder] = useState(null);
    const [exporting, setExporting] = useState(false);

    /* 300ms debounce: the server searches the whole register once typing
       pauses, not on every keystroke. A new search or month starts again
       from page 1 in the SAME update, so no request ever goes out for the
       new filter on the old page. */
    useEffect(() => {
        const timer = setTimeout(() => {
            const next = searchInput.trim();
            if (next === search) return;
            setSearch(next);
            setPage(1);
        }, 300);
        return () => clearTimeout(timer);
    }, [searchInput, search]);
    const changeMonth = useCallback((value) => {
        const next = value || '';
        if (next === month) return;
        setMonth(next);
        setPage(1);
    }, [month]);

    const monthOptions = useMemo(() => [
        { value: '', label: 'All months' },
        ...recentSentMonths().map((value) => ({ value, label: prettyMonth(value) })),
    ], []);

    const listQ = useApiQuery(
        ['vendor-advance-orders', tab, { page, perPage: PAGINATION_PAGE_SIZE, q: search, month }],
        () => advanceOrdersApi.vendorList({
            status: tab,
            page,
            perPage: PAGINATION_PAGE_SIZE,
            q: search || undefined,
            month: month || undefined,
        }),
        {
            staleTime: 0,
            refetchInterval: 60_000,
            /* Keep the current page's rows on screen while the NEXT page loads,
               so paging never swaps the table for a skeleton. Scoped to the
               same queue: another tab's rows are never shown under its head. */
            placeholderData: (previous, previousQuery) => (
                previousQuery?.queryKey?.[1] === tab ? previous : undefined
            ),
        },
    );
    const countsQ = useApiQuery(
        ['vendor-advance-orders', 'counts'],
        () => advanceOrdersApi.vendorCounts(),
        { staleTime: 0, refetchInterval: 60_000, placeholderData: (previous) => previous },
    );

    const refresh = useCallback(
        () => Promise.allSettled([listQ.refetch(), countsQ.refetch()]),
        [listQ.refetch, countsQ.refetch],
    );
    useRealTimeEvents(LIVE_EVENTS, refresh);

    const data = listQ.data || {
        rows: [],
        total: 0,
        page,
        perPage: PAGINATION_PAGE_SIZE,
        pages: 1,
    };
    const rows = data.rows || [];
    const getPhotoUrl = useReferencePhotos(rows);

    useEffect(() => {
        if (!listQ.data || listQ.isFetching) return;
        const validPage = Math.min(page, Math.max(1, Number(data.pages) || 1));
        if (validPage !== page) setPage(validPage);
    }, [data.pages, listQ.data, listQ.isFetching, page]);

    const counts = countsQ.data || {};
    const currentTabLabel = TABS.find((item) => item.value === tab)?.label;

    const clearSearch = useCallback(() => {
        setSearchInput('');
        setSearch('');
        setPage(1);
    }, []);
    const clearFilters = useCallback(() => {
        clearSearch();
        setMonth('');
    }, [clearSearch]);
    const monthLabel = month ? prettyMonth(month) : '';
    const filtered = Boolean(search || month);

    /* The search and month cover the whole register, so they stay applied
       when the queue changes. */
    const activateTab = useCallback((value) => {
        setTab(value);
        setPage(1);
    }, []);

    const exportOrders = async () => {
        setExporting(true);
        try {
            const blob = await advanceOrdersApi.vendorExport({
                status: tab,
                q: search || undefined,
                month: month || undefined,
            });
            saveBlob(
                blob,
                `vendor-advance-orders-${tab}-${fileDateStamp()}.xlsx`,
            );
            toast.success(`${currentTabLabel} exported`);
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not export orders. Try again.'));
        } finally {
            setExporting(false);
        }
    };

    const matchLabel = [search ? `matching “${search}”` : '', month ? `sent in ${monthLabel}` : ''].filter(Boolean).join(' · ');
    const headingCount = !listQ.data
        ? 'Loading orders'
        : filtered
            ? `${fullN(data.total)} order${data.total === 1 ? '' : 's'} in ${currentTabLabel} ${matchLabel}`
            : `${fullN(data.total)} order${data.total === 1 ? '' : 's'}`;

    const items = (listQ.error ? [] : rows).map((row) => {
        const meta = eventMeta(row, tab);
        const stage = STAGE_META[row.stage] || STAGE_META.pending_send;
        return {
            id: rowKey(row),
            title: `#${orderNumber(row)}`,
            meta: (
                <>
                    {row.branch_code || 'Showroom not recorded'}
                    {' · '}
                    <span style={stageLabelStyle(stage.tone)}>{stage.label}</span>
                </>
            ),
            figure: displayDate(meta.date),
            facts: [
                { k: 'Product', v: productName(row) },
                { k: 'Category', v: categoryLabel(row.category || row.specifications?.category) },
                { k: 'Specifications', v: specificationSummary(row) },
                { k: EVENT_LABEL[tab], v: `${displayDate(meta.date)} · ${meta.detail}` },
                { k: 'Photos', v: row.photo_count == null ? 'Not recorded' : fullN(row.photo_count) },
                { k: 'Reference photo', v: getPhotoUrl(row) ? 'On file' : 'No reference photo' },
            ],
            actions: <Button label="Review order" variant="ghost" size="sm" onClick={() => setDrawerOrder(row)} />,
        };
    });

    return (
        <Surface themeControl={false} className="vendor-advance-orders">
            <PageHeader
                title="Advance Orders"
                subtitle="Review new order briefs, confirm them, and record dispatch."
                primary={(
                    <Button
                        label={exporting ? 'Exporting…' : 'Export Excel'}
                        variant="ghost"
                        disabled={!listQ.data || data.total === 0 || exporting}
                        onClick={exportOrders}
                        title={filtered
                            ? `Exports every order in ${currentTabLabel} that matches the search and month, not only this page`
                            : `Exports every order in ${currentTabLabel}, not only this page`}
                    />
                )}
                secondary={(
                    <Button
                        label={listQ.isFetching || countsQ.isFetching ? 'Refreshing…' : 'Refresh'}
                        variant="ghost"
                        disabled={listQ.isFetching || countsQ.isFetching}
                        onClick={refresh}
                    />
                )}
            />

            <div className="ax-inline-actions aox-tabstrip" role="tablist" aria-label="Vendor advance order queues" style={{ flexWrap: 'wrap' }}>
                {TABS.map((item) => {
                    const count = item.countKey != null ? counts[item.countKey] : null;
                    const label = item.countKey
                        ? `${item.label}${countsQ.data ? ` (${fullN(count || 0)})` : ''}`
                        : item.label;
                    return (
                        <Button
                            key={item.value}
                            id={`vendor-advance-tab-${item.value}`}
                            role="tab"
                            aria-selected={tab === item.value}
                            aria-controls="vendor-advance-panel"
                            label={label}
                            variant={tab === item.value ? 'primary' : 'ghost'}
                            size="sm"
                            onClick={() => activateTab(item.value)}
                        />
                    );
                })}
            </div>
            {countsQ.error ? <Banner tone="warning" title="Queue counts unavailable" /> : null}
            {countsQ.backgroundError ? <Banner tone="warning" title="Queue counts may be outdated" /> : null}

            <Tools
                ariaLabel="Vendor advance order filters"
                search={searchInput}
                searchLabel={`Search every order in ${currentTabLabel}`}
                searchPlaceholder="Order no, product or showroom"
                onSearch={setSearchInput}
                filters={[
                    {
                        type: 'select',
                        key: 'month',
                        label: 'Month sent · IST',
                        value: month,
                        onChange: changeMonth,
                        options: monthOptions,
                    },
                ]}
                actions={filtered ? <Button label="Clear filters" variant="ghost" onClick={clearFilters} /> : null}
            />

            <div id="vendor-advance-panel" role="tabpanel" aria-labelledby={`vendor-advance-tab-${tab}`}>
                <h2 className="ax-section-title">{currentTabLabel}</h2>
                <p className="ax-muted">{headingCount}</p>
                {listQ.backgroundError ? <Banner tone="warning" title="Could not refresh orders" body="Previously loaded records remain visible." /> : null}

                {listQ.loading && !listQ.data && !listQ.error ? <SkeletonRows count={5} /> : null}
                {listQ.error ? (
                    <Banner
                        tone="danger"
                        title="Could not load orders"
                        body={String(listQ.error)}
                        action={<Button label="Try again" variant="ghost" onClick={() => listQ.refetch()} />}
                    />
                ) : null}
                {!listQ.error && (listQ.data || !listQ.loading) ? (
                    <>
                        <RecordList
                            items={items}
                            empty={filtered
                                ? 'No matching orders'
                                : tab === 'history' ? 'No order history yet' : 'No orders need this action'}
                        />
                        {!rows.length ? (
                            <EmptyState
                                title={filtered
                                    ? 'No matching orders'
                                    : tab === 'history' ? 'No order history yet' : 'No orders need this action'}
                                body={filtered
                                    ? `No order in ${currentTabLabel} matches the search or month. Clear the filters to see every order.`
                                    : tab === 'history'
                                        ? 'Rejected and dispatched orders will appear here.'
                                        : 'New assignments will appear here as soon as they are sent.'}
                                action={filtered ? <Button label="Clear filters" variant="ghost" onClick={clearFilters} /> : null}
                            />
                        ) : null}
                        <Pager
                            page={page}
                            pages={listQ.data && data.total ? data.pages : 0}
                            records={listQ.data ? data.total : 0}
                            recordLabel="Orders"
                            onGo={setPage}
                        />
                    </>
                ) : null}
            </div>

            {drawerOrder && (
                <AdvanceOrderDrawer
                    order={drawerOrder}
                    user={user}
                    onClose={() => setDrawerOrder(null)}
                    onChanged={refresh}
                />
            )}
        </Surface>
    );
};

export default VendorAdvanceOrders;
