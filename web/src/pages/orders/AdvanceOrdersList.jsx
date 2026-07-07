/* ───────────────────────────────────────────────────────────────────────
   Advance Orders — currently-open advance orders across showrooms.
   Page: /advance-orders

   Source: orders.advance_orders (MSSQL SP_ADVPROORDERSTATUSREPORTS_AllBranchsInHo,
   snapshot + lifecycle). RBAC-scoped in the query layer:
     admin → all · branch_manager/manager → own branch · user(RSO) → own orders.

   Anvatrix v2 language (mirrors Sales Overview / Vendor Turn):
     slim .sov-toolbar (status chips · branch · search · sort · refresh · sync)
     shared KpiCard row · SectionCard grid table · shared Pager · ONE BrandLoader.
   Styles: styles/sales-overview.css (.sov-*) + styles/advance-orders.css (.aox-*)
   ─────────────────────────────────────────────────────────────────── */
import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { advanceOrdersApi } from '../../api/advanceOrders.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { compactRs, fullRs, fullN, prettyDate, prettyMonth } from '../../utils/numberFormat.js';
import {
    KpiCard, BrandLoader, SectionCard as Section, Pager, AppSearchBar,
} from '../../components/shared/index.js';
import {
    IconBag, IconRupee, IconStore, IconClock, IconRefresh, IconPhone, IconCalendar, IconDownload,
    IconGem, IconList, IconGrid,
} from '../../components/ui/Icons.jsx';
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx';
import { AdvanceOrderDrawer, StagePill } from './AdvanceOrderDrawer.jsx';

import '../../styles/sales-overview.css';
import '../../styles/advance-orders.css';

const PAGE_SIZE = 25;
const isAdmin = (u) => ['super_admin', 'admin'].includes(u?.role);

/* "YYYY-MM" for the current month in IST — matches the Targets/Kitty idiom. */
const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

const STATUS_TABS = [
    { value: 'open',   label: 'Open' },
    { value: 'closed', label: 'Delivered / closed' },
    { value: 'all',    label: 'All' },
];
const SORT_OPTIONS = [
    { value: 'date_desc',    label: 'Newest order first' },
    { value: 'date_asc',     label: 'Oldest pending first' },
    { value: 'balance_desc', label: 'Highest balance first' },
    { value: 'balance_asc',  label: 'Lowest balance first' },
    { value: 'branch',       label: 'Branch (A–Z)' },
];

const daysSince = (ymd) => {
    if (!ymd) return null;
    const d = new Date(String(ymd).slice(0, 10));
    if (Number.isNaN(d.getTime())) return null;
    return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86_400_000));
};
const ageTone = (days) => (days == null ? '' : days >= 365 ? 'aox-age--hot' : days >= 180 ? 'aox-age--warn' : '');

/* ─── Row ────────────────────────────────────────────────────────────── */
const OrderRow = ({ r, onOpen, thumbUrl }) => {
    const age = daysSince(r.order_date);
    const tel = String(r.mobile || '').replace(/[^\d+]/g, '');
    return (
        <div
            className="sov-tr aox-tr aox-tr--click"
            role="row"
            tabIndex={0}
            onClick={() => onOpen(r)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onOpen(r); } }}
            title="Open order tracking"
        >
            <span className="aox-thumb" role="cell" aria-hidden>
                {thumbUrl
                    ? <img src={thumbUrl} alt="" loading="lazy" />
                    : r.image_status === 'Image Available'
                        ? <span className="aox-thumb__ph is-loading" />
                        : <span className="aox-thumb__ph aox-thumb__ph--none" title="No image"><IconGem size={15} /></span>}
            </span>

            <span className="aox-branch" role="cell">{r.branch_code}</span>

            <span className="aox-order" role="cell">
                <strong>#{r.order_no || r.order_id}</strong>
                {r.cnno ? <small>CN {r.cnno}</small> : null}
                {r.delivery_date ? <small className="aox-deliver" title="Promised delivery">▸ {prettyDate(String(r.delivery_date).slice(0, 10))}</small> : null}
            </span>

            <span className="aox-date hide-sm" role="cell">
                {r.order_date ? prettyDate(String(r.order_date).slice(0, 10)) : '—'}
                {age != null && <small className={`aox-age ${ageTone(age)}`}>{fullN(age)}d pending</small>}
            </span>

            <span className="aox-cust" role="cell">
                <strong title={r.customer_name}>{r.customer_name || '—'}</strong>
                {r.mobile
                    ? <a className="aox-mob" href={`tel:${tel}`} onClick={(e) => e.stopPropagation()} title={`Call ${r.customer_name || ''}`}>
                        <IconPhone size={11} /> {r.mobile}
                      </a>
                    : null}
            </span>

            <span className="aox-prod hide-md" role="cell" title={r.product}>{r.product || '—'}</span>

            <span className="aox-wt hide-md num" role="cell">
                {r.total_order_wt != null ? `${fullN(r.total_order_wt)} g` : '—'}
                {r.rate_freeze ? <small className="aox-freeze" title="Gold rate frozen for this order">rate froze</small> : null}
            </span>

            <span className="aox-bal num" role="cell" title={fullRs(r.balance_amount)}>
                {compactRs(r.balance_amount)}
            </span>

            <span className="aox-stagecell" role="cell">
                <StagePill stage={r.stage || 'pending_send'} />
            </span>

            <span className="aox-rso hide-sm" role="cell">
                <strong title={r.rso_name_raw || r.rso_name}>{r.rso_name || '—'}</strong>
                {r.emp_code ? <span className="aox-emp">#{r.emp_code}</span> : null}
            </span>
        </div>
    );
};

/* ─── Card (grid view) ────────────────────────────────────────────────── */
const OrderCard = ({ r, onOpen, thumbUrl }) => {
    const age = daysSince(r.order_date);
    const tel = String(r.mobile || '').replace(/[^\d+]/g, '');
    const hasImg = r.image_status === 'Image Available';
    return (
        <div
            className="aox-card"
            role="button"
            tabIndex={0}
            onClick={() => onOpen(r)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onOpen(r); } }}
            title="Open order tracking"
        >
            <div className="aox-card__photo">
                {thumbUrl
                    ? <img src={thumbUrl} alt="" loading="lazy" />
                    : <span className={`aox-card__ph ${thumbUrl == null && hasImg ? 'is-loading' : ''}`}>{!hasImg && <IconGem size={30} />}</span>}
                <span className="aox-card__branch">{r.branch_code}</span>
                <span className="aox-card__stage"><StagePill stage={r.stage || 'pending_send'} /></span>
            </div>
            <div className="aox-card__body">
                <div className="aox-card__row1">
                    <span className="aox-card__ord">#{r.order_no || r.order_id}{r.cnno ? <small> · CN {r.cnno}</small> : null}</span>
                    <span className="aox-card__bal" title={fullRs(r.balance_amount)}>{compactRs(r.balance_amount)}</span>
                </div>
                <div className="aox-card__cust" title={r.customer_name}>{r.customer_name || '—'}</div>
                {r.mobile
                    ? <a className="aox-mob" href={`tel:${tel}`} onClick={(e) => e.stopPropagation()}><IconPhone size={11} /> {r.mobile}</a>
                    : null}
                <div className="aox-card__prod" title={r.product || r.product_name}>{r.product || r.product_name || '—'}</div>
                <div className="aox-card__meta">
                    <span>{r.total_order_wt != null ? `${fullN(r.total_order_wt)} g` : '—'}</span>
                    {r.delivery_date ? <span className="aox-card__deliver" title="Promised delivery">▸ {prettyDate(String(r.delivery_date).slice(0, 10))}</span> : null}
                    {age != null && <span className={`aox-age ${ageTone(age)}`}>{fullN(age)}d</span>}
                </div>
                <div className="aox-card__foot">
                    <span className="aox-card__rso" title={r.rso_name_raw || r.rso_name}>
                        {r.rso_name || '—'}{r.emp_code ? <em>#{r.emp_code}</em> : null}
                    </span>
                </div>
            </div>
        </div>
    );
};

/* ─── Page ───────────────────────────────────────────────────────────── */
export const AdvanceOrdersList = () => {
    usePageHeaderSet({
        label: 'Sales',
        title: 'Advance Orders',
        tag: 'Booked advance orders with balance pending — live from the showroom order books.',
    });

    const { user } = useAuth();
    const admin = isAdmin(user);

    const [status, setStatus]   = useState('open');
    const [branch, setBranch]   = useState('');
    const [month, setMonth]     = useState('');       // '' = all months, else 'YYYY-MM'
    const [q, setQ]             = useState('');
    const [dQ, setDQ]           = useState('');
    const [sortBy, setSortBy]   = useState('date_desc');
    const [view, setView]       = useState(() => {
        try { return localStorage.getItem('sunaar.aox.view') === 'grid' ? 'grid' : 'list'; } catch { return 'list'; }
    });
    const [page, setPage]       = useState(1);
    const [syncing, setSyncing] = useState(false);
    const [downloading, setDownloading] = useState(false);
    const [drawerOrder, setDrawerOrder] = useState(null);   // row whose tracking drawer is open

    /* Debounce search. */
    useEffect(() => {
        const t = setTimeout(() => setDQ(q.trim()), 250);
        return () => clearTimeout(t);
    }, [q]);

    /* Any filter change → back to page 1. */
    useEffect(() => { setPage(1); }, [status, branch, month, dQ, sortBy]);

    /* Remember the chosen view. */
    useEffect(() => { try { localStorage.setItem('sunaar.aox.view', view); } catch { /* ignore */ } }, [view]);

    const summaryQ = useApiQuery(
        ['adv-orders', 'summary', { branch, month, q: dQ }],
        () => advanceOrdersApi.summary({ branch, month, q: dQ }),
        { staleTime: 0, refetchInterval: 60_000, placeholderData: (p) => p },
    );
    const listQ = useApiQuery(
        ['adv-orders', 'list', { status, branch, month, q: dQ, sortBy, page }],
        () => advanceOrdersApi.list({ status, branch, month, q: dQ, sortBy, page, perPage: PAGE_SIZE }),
        { staleTime: 0, refetchInterval: 60_000, placeholderData: (p) => p },
    );
    /* Orders-by-month (last 12 months) — RBAC-scoped, respects branch filter. */
    const byMonthQ = useApiQuery(
        ['adv-orders', 'by-month', { branch }],
        () => advanceOrdersApi.byMonth({ branch }),
        { staleTime: 60_000, placeholderData: (p) => p },
    );

    useEffect(() => { if (listQ.error) toast.error(listQ.error); }, [listQ.error]);

    const s = summaryQ.data || {};
    const data = listQ.data;
    const rows = data?.rows || [];
    const busy = listQ.isFetching || summaryQ.isFetching;

    /* Reference-photo thumbnails for the current page — fetch each as an auth'd
       blob URL (Bearer via axios), keyed by detail photo_id. Re-fetch only when
       the set of photo ids on the page changes. Mirrors the drawer gallery. */
    const [thumbs, setThumbs] = useState({});   // photo_id → objectURL
    const photoIdsKey = useMemo(
        () => rows.map((r) => r.photo_id).filter(Boolean).join(','),
        [rows],
    );
    useEffect(() => {
        const ids = photoIdsKey ? photoIdsKey.split(',').map(Number) : [];
        if (!ids.length) { setThumbs({}); return undefined; }
        let live = true; const made = [];
        Promise.all(ids.map((id) => advanceOrdersApi.orderPhotoUrl(id).then((url) => [id, url]).catch(() => null)))
            .then((pairs) => {
                if (!live) { pairs.forEach((p) => p && URL.revokeObjectURL(p[1])); return; }
                const map = {};
                pairs.forEach((p) => { if (p) { map[p[0]] = p[1]; made.push(p[1]); } });
                setThumbs(map);
            });
        return () => { live = false; made.forEach((u) => URL.revokeObjectURL(u)); };
    }, [photoIdsKey]);

    const branches = s.branches || [];
    const oldestAge = daysSince(s.oldest_open_date);

    const statusCount = useMemo(() => ({
        open: s.open_count ?? 0,
        closed: s.closed_count ?? 0,
        all: (s.open_count ?? 0) + (s.closed_count ?? 0),
    }), [s.open_count, s.closed_count]);

    const runSync = async () => {
        setSyncing(true);
        try {
            const r = await advanceOrdersApi.syncNow();
            toast.success(`Synced — ${r.opened} new · ${r.updated} updated · ${r.closed} closed`);
            summaryQ.refetch();
            listQ.refetch();
            byMonthQ.refetch();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Sync failed.'));
        } finally { setSyncing(false); }
    };

    const downloadReport = async () => {
        setDownloading(true);
        try {
            const blob = await advanceOrdersApi.exportReport({ status, branch, month, q: dQ });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `advance-orders-report-${new Date().toISOString().slice(0, 10)}.xlsx`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            toast.success('Report downloaded.');
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Export failed.'));
        } finally { setDownloading(false); }
    };

    const showBranchFilter = branches.length > 1 || (admin && branches.length >= 1);

    return (
        <div className="page sales-page sdx aox">

            {/* ── Toolbar ── */}
            <div className="sov-toolbar" role="group" aria-label="Advance order filters">
                <div className="aox-tabs" role="tablist" aria-label="Order status">
                    {STATUS_TABS.map((t) => (
                        <button
                            key={t.value}
                            type="button"
                            role="tab"
                            aria-selected={status === t.value}
                            className={`sov-chip ${status === t.value ? 'is-on' : ''}`}
                            onClick={() => setStatus(t.value)}
                        >
                            {t.label}
                            {summaryQ.data ? <span className="aox-chipcount">{fullN(statusCount[t.value])}</span> : null}
                        </button>
                    ))}
                </div>

                {showBranchFilter && (
                    <div className="aox-ss" title="Filter by showroom">
                        <SearchableSelect
                            value={branch}
                            onChange={setBranch}
                            allowClear={false}
                            options={[
                                { value: '', label: 'All showrooms' },
                                ...branches.map((b) => ({ value: b.branch_code, label: `${b.branch_code} (${fullN(b.open_count)})` })),
                            ]}
                            placeholder="All showrooms"
                        />
                    </div>
                )}

                <input
                    type="month"
                    className="sov-date aox-month"
                    value={month}
                    max={currentMonth()}
                    onChange={(e) => setMonth(e.target.value)}
                    aria-label="Filter by order month"
                    title="Filter by order month (clear to see all)"
                />
                {month && (
                    <button
                        type="button"
                        className="sov-chip aox-monthclear"
                        onClick={() => setMonth('')}
                        title="Clear month filter"
                    >
                        {prettyMonth(month)} ✕
                    </button>
                )}

                <div className="aox-search">
                    <AppSearchBar
                        value={q}
                        onChange={setQ}
                        placeholder="Customer, mobile, order no, CN, product…"
                        ariaLabel="Search advance orders"
                        width="100%"
                    />
                </div>

                <div className="sov-toolbar__end">
                    <div className="aox-viewtoggle" role="group" aria-label="View mode">
                        <button
                            type="button"
                            className={`aox-vt ${view === 'list' ? 'is-on' : ''}`}
                            onClick={() => setView('list')}
                            aria-pressed={view === 'list'}
                            title="List view"
                        >
                            <IconList size={15} />
                        </button>
                        <button
                            type="button"
                            className={`aox-vt ${view === 'grid' ? 'is-on' : ''}`}
                            onClick={() => setView('grid')}
                            aria-pressed={view === 'grid'}
                            title="Grid view (photo cards)"
                        >
                            <IconGrid size={15} />
                        </button>
                    </div>
                    <div className="aox-ss aox-ss--sort" title="Sort orders">
                        <SearchableSelect
                            value={sortBy}
                            onChange={setSortBy}
                            allowClear={false}
                            options={SORT_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                        />
                    </div>
                    <button
                        type="button"
                        className="sov-iconbtn"
                        onClick={downloadReport}
                        disabled={downloading}
                        aria-label="Download report"
                        title="Download full report (Excel — orders + all activity)"
                    >
                        <IconDownload size={15} />
                    </button>
                    <button
                        type="button"
                        className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
                        onClick={() => { summaryQ.refetch(); listQ.refetch(); byMonthQ.refetch(); }}
                        disabled={busy}
                        aria-label="Reload"
                        title="Reload"
                    >
                        <IconRefresh size={15} />
                    </button>
                    {admin && (
                        <button
                            type="button"
                            className={`aox-syncbtn ${syncing ? 'is-busy' : ''}`}
                            onClick={runSync}
                            disabled={syncing}
                            title="Pull the latest snapshot from the showroom order books now"
                        >
                            {syncing ? 'Syncing…' : 'Sync now'}
                        </button>
                    )}
                </div>
            </div>

            {/* ONE BrandLoader, gated on data existence. */}
            {!data ? (
                <BrandLoader label="Loading advance orders…" />
            ) : (
                <>
                    {/* ── KPI row ── */}
                    <div className="sov-kpis">
                        <KpiCard
                            accent="indigo"
                            icon={<IconBag size={16} />}
                            label="Open advance orders"
                            value={fullN(s.open_count)}
                            title="Orders booked with balance still pending (not yet delivered)"
                            sub={`across ${fullN(s.open_branches || branches.length)} showroom${(s.open_branches || branches.length) === 1 ? '' : 's'}`}
                        />
                        <KpiCard
                            accent="emerald"
                            icon={<IconRupee size={16} />}
                            label="Pending balance"
                            value={compactRs(s.open_value)}
                            title={fullRs(s.open_value)}
                            sub="total balance yet to be collected"
                        />
                        <KpiCard
                            accent="amber"
                            icon={<IconClock size={16} />}
                            label="Oldest pending"
                            value={oldestAge != null ? `${fullN(oldestAge)} d` : '—'}
                            title={s.oldest_open_date ? prettyDate(String(s.oldest_open_date).slice(0, 10)) : '—'}
                            sub={s.oldest_open_date ? `since ${prettyDate(String(s.oldest_open_date).slice(0, 10))}` : 'no open orders'}
                        />
                        <KpiCard
                            accent="violet"
                            icon={<IconStore size={16} />}
                            label="Delivered / closed"
                            value={fullN(s.closed_count)}
                            title="Orders that have dropped off the live order book (delivered or cancelled)"
                            sub="lifecycle-tracked"
                        />
                    </div>

                    {/* ── Orders by month (booking month, last 12) ── */}
                    {byMonthQ.data?.length > 0 && (
                        <Section
                            id="aox-bymonth"
                            title="Orders by month"
                            sub={`booking month · last ${byMonthQ.data.length} month${byMonthQ.data.length === 1 ? '' : 's'}${branch ? ` · ${branch}` : ''} · tap a month to filter`}
                            defaultOpen
                        >
                            <div className="aox-months">
                                {(() => {
                                    const maxN = Math.max(1, ...byMonthQ.data.map((m) => Number(m.orders) || 0));
                                    return byMonthQ.data.map((m) => (
                                        <button
                                            key={m.month}
                                            type="button"
                                            className={`aox-mrow ${month === m.month ? 'is-on' : ''}`}
                                            onClick={() => setMonth(month === m.month ? '' : m.month)}
                                            title={`${prettyMonth(m.month)} — ${fullN(m.orders)} orders · ${fullRs(m.balance)} balance pending`}
                                        >
                                            <span className="aox-mrow__lab"><IconCalendar size={12} /> {prettyMonth(m.month)}</span>
                                            <span className="aox-mrow__bar" aria-hidden>
                                                <span className="aox-mrow__fill" style={{ width: `${(Number(m.orders) / maxN) * 100}%` }} />
                                            </span>
                                            <span className="aox-mrow__n">{fullN(m.orders)}</span>
                                            <span className="aox-mrow__bal">{compactRs(m.balance)}</span>
                                        </button>
                                    ));
                                })()}
                            </div>
                        </Section>
                    )}

                    {/* ── Orders table ── */}
                    <Section
                        id="aox-list"
                        title={status === 'closed' ? 'Delivered / closed orders' : status === 'all' ? 'All advance orders' : 'Open advance orders'}
                        sub={`${fullN(data.total)} order${data.total === 1 ? '' : 's'}${dQ ? ` matching “${dQ}”` : ''}${branch ? ` · ${branch}` : ''}`}
                        right={<Pager page={data.page} pages={data.pages} busy={busy} onPage={setPage} />}
                    >
                        {rows.length === 0 ? (
                            <div className="sov-empty">
                                No advance orders match these filters. Try a different status or clear the search.
                            </div>
                        ) : view === 'grid' ? (
                            <div className={`aox-grid ${busy ? 'is-busy' : ''}`}>
                                {rows.map((r) => (
                                    <OrderCard key={`${r.branch_code}-${r.order_id}`} r={r} onOpen={setDrawerOrder} thumbUrl={thumbs[r.photo_id]} />
                                ))}
                            </div>
                        ) : (
                            <div className={`aox-table ${busy ? 'is-busy' : ''}`} role="table" aria-label="Advance orders">
                                <div className="sov-tr aox-tr aox-tr--head" role="row">
                                    <span role="columnheader" className="aox-thumb-h" aria-label="Photo" />
                                    <span role="columnheader">Branch</span>
                                    <span role="columnheader">Order</span>
                                    <span role="columnheader" className="hide-sm">Order date</span>
                                    <span role="columnheader">Customer</span>
                                    <span role="columnheader" className="hide-md">Product</span>
                                    <span role="columnheader" className="hide-md num">Weight</span>
                                    <span role="columnheader" className="num">Balance</span>
                                    <span role="columnheader">Stage</span>
                                    <span role="columnheader" className="hide-sm">RSO</span>
                                </div>
                                {rows.map((r) => (
                                    <OrderRow key={`${r.branch_code}-${r.order_id}`} r={r} onOpen={setDrawerOrder} thumbUrl={thumbs[r.photo_id]} />
                                ))}
                            </div>
                        )}

                        {data.total > PAGE_SIZE && (
                            <div className="aox-foot">
                                <Pager page={data.page} pages={data.pages} busy={busy} onPage={setPage} />
                            </div>
                        )}
                    </Section>
                </>
            )}

            {drawerOrder && (
                <AdvanceOrderDrawer
                    order={drawerOrder}
                    user={user}
                    onClose={() => setDrawerOrder(null)}
                    onChanged={() => { summaryQ.refetch(); listQ.refetch(); }}
                />
            )}
        </div>
    );
};

export default AdvanceOrdersList;
