/* ───────────────────────────────────────────────────────────────────────
   Advance Orders — open advance orders across showrooms, from the richer SP
   (SP_PROORDERSTATUSREPORTS_AllBranchInHO): item PHOTO + vendor + product /
   size / making / weight / delivery / qty + RSO. Page: /advance-orders

   2026-07-07 (owner): board driven by ONLY this SP — no customer name /
   mobile / CN / balance and no vendor-tracking workflow. A clean photo board
   with list + card views; clicking an order opens a read-only detail drawer.

   Source: orders.advance_order_detail (snapshot + open/closed lifecycle),
   RBAC-scoped in the query layer (admin/inventory all · BM/mgr own branch ·
   RSO own orders). Styles: sales-overview.css (.sov-*) + advance-orders.css (.aox-*).
   ─────────────────────────────────────────────────────────────────── */
import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { advanceOrdersApi } from '../../api/advanceOrders.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { fullN, prettyDate, prettyMonth } from '../../utils/numberFormat.js';
import {
    KpiCard, BrandLoader, SectionCard as Section, Pager, AppSearchBar,
} from '../../components/shared/index.js';
import {
    IconBag, IconScale, IconStore, IconClock, IconRefresh, IconCalendar, IconDownload,
    IconGem, IconList, IconGrid,
} from '../../components/ui/Icons.jsx';
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx';
import { AdvanceOrderDrawer, StagePill } from './AdvanceOrderDrawer.jsx';

import '../../styles/sales-overview.css';
import '../../styles/advance-orders.css';

const PAGE_SIZE = 25;
const isAdmin = (u) => ['super_admin', 'admin'].includes(u?.role);

const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

const STATUS_TABS = [
    { value: 'open',   label: 'Open' },
    { value: 'closed', label: 'Closed' },
    { value: 'all',    label: 'All' },
];
const SORT_OPTIONS = [
    { value: 'date_desc',     label: 'Newest order first' },
    { value: 'date_asc',      label: 'Oldest pending first' },
    { value: 'delivery_asc',  label: 'Delivery date (soonest)' },
    { value: 'weight_desc',   label: 'Heaviest first' },
    { value: 'branch',        label: 'Branch (A–Z)' },
];

const daysSince = (ymd) => {
    if (!ymd) return null;
    const d = new Date(String(ymd).slice(0, 10));
    if (Number.isNaN(d.getTime())) return null;
    return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86_400_000));
};
const ageTone = (days) => (days == null ? '' : days >= 90 ? 'aox-age--hot' : days >= 30 ? 'aox-age--warn' : '');
const g = (v) => (v != null && v !== '' ? `${fullN(v)} g` : '—');

/* ─── Thumbnail cell (shared) ─── */
const Thumb = ({ r, thumbUrl, className = 'aox-thumb' }) => (
    thumbUrl
        ? <img src={thumbUrl} alt="" loading="lazy" />
        : r.image_status === 'Image Available'
            ? <span className={`${className}__ph is-loading`} />
            : <span className={`${className}__ph ${className}__ph--none`} title="No image"><IconGem size={className === 'aox-thumb' ? 15 : 30} /></span>
);

/* ─── Row (list view) ─── */
const OrderRow = ({ r, onOpen, thumbUrl }) => {
    const age = daysSince(r.order_date);
    return (
        <div
            className="sov-tr aox-tr aox-tr--click"
            role="row" tabIndex={0}
            onClick={() => onOpen(r)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onOpen(r); } }}
            title="Open order detail"
        >
            <span className="aox-thumb" role="cell" aria-hidden><Thumb r={r} thumbUrl={thumbUrl} /></span>

            <span className="aox-branch" role="cell">{r.branch_code}</span>

            <span className="aox-order" role="cell">
                <strong>#{r.order_no}</strong>
                {r.delivery_date ? <small className="aox-deliver" title="Promised delivery">▸ {prettyDate(String(r.delivery_date).slice(0, 10))}</small> : null}
                <StagePill stage={r.stage || 'pending_send'} />
            </span>

            <span className="aox-date hide-sm" role="cell">
                {r.order_date ? prettyDate(String(r.order_date).slice(0, 10)) : '—'}
                {age != null && <small className={`aox-age ${ageTone(age)}`}>{fullN(age)}d pending</small>}
            </span>

            <span className="aox-prod" role="cell">
                <strong title={r.product_name}>{r.product_name || '—'}</strong>
                {(r.size || r.making_per != null) && (
                    <small>{[r.size, r.making_per != null && r.making_per !== '' ? `mk ${r.making_per}` : null].filter(Boolean).join(' · ')}</small>
                )}
            </span>

            <span className="aox-vend hide-md" role="cell">
                <strong title={r.src_vendor_name}>{r.src_vendor_name || '—'}</strong>
                {r.src_vendor_tag ? <small title={r.src_vendor_tag}>{r.src_vendor_tag}</small> : null}
            </span>

            <span className="aox-wt hide-md num" role="cell">
                {g(r.total_order_wt)}
                {r.rate_freeze ? <small className="aox-freeze" title="Gold rate frozen">rate froze</small> : null}
            </span>

            <span className="aox-rso hide-sm" role="cell">
                <strong title={r.rso_name_raw || r.rso_name}>{r.rso_name || '—'}</strong>
                {r.emp_code ? <span className="aox-emp">#{r.emp_code}</span> : null}
            </span>
        </div>
    );
};

/* ─── Card (grid view) ─── */
const OrderCard = ({ r, onOpen, thumbUrl }) => {
    const age = daysSince(r.order_date);
    return (
        <div
            className="aox-card"
            role="button" tabIndex={0}
            onClick={() => onOpen(r)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onOpen(r); } }}
            title="Open order detail"
        >
            <div className="aox-card__photo">
                <Thumb r={r} thumbUrl={thumbUrl} className="aox-card" />
                <span className="aox-card__branch">{r.branch_code}</span>
                {r.status === 'closed'
                    ? <span className="aox-card__closed">Closed</span>
                    : <span className="aox-card__stage"><StagePill stage={r.stage || 'pending_send'} /></span>}
            </div>
            <div className="aox-card__body">
                <div className="aox-card__row1">
                    <span className="aox-card__ord">#{r.order_no}</span>
                    <span className="aox-card__wt">{g(r.total_order_wt)}</span>
                </div>
                <div className="aox-card__cust" title={r.product_name}>{r.product_name || '—'}</div>
                <div className="aox-card__prod" title={r.src_vendor_name}>{r.src_vendor_name || '—'}</div>
                <div className="aox-card__meta">
                    {r.size ? <span>{r.size}</span> : null}
                    {r.making_per != null && r.making_per !== '' ? <span>mk {r.making_per}</span> : null}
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

/* ─── Page ─── */
export const AdvanceOrdersList = () => {
    usePageHeaderSet({
        label: 'Sales',
        title: 'Advance Orders',
        tag: 'Open advance orders with product photo, vendor and making detail — live from the showroom order books.',
    });

    const { user } = useAuth();
    const admin = isAdmin(user);

    const [status, setStatus]   = useState('open');
    const [branch, setBranch]   = useState('');
    const [month, setMonth]     = useState('');
    const [q, setQ]             = useState('');
    const [dQ, setDQ]           = useState('');
    const [sortBy, setSortBy]   = useState('date_desc');
    const [view, setView]       = useState(() => {
        try { return localStorage.getItem('sunaar.aox.view') === 'list' ? 'list' : 'grid'; } catch { return 'grid'; }
    });
    const [page, setPage]       = useState(1);
    const [syncing, setSyncing] = useState(false);
    const [downloading, setDownloading] = useState(false);
    const [drawerOrder, setDrawerOrder] = useState(null);

    useEffect(() => {
        const t = setTimeout(() => setDQ(q.trim()), 250);
        return () => clearTimeout(t);
    }, [q]);

    useEffect(() => { setPage(1); }, [status, branch, month, dQ, sortBy]);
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
    const branches = s.branches || [];
    const oldestAge = daysSince(s.oldest_open_date);

    /* Reference-photo thumbnails for the current page — auth'd blob URLs keyed
       by detail photo_id. Re-fetch only when the page's photo id set changes. */
    const [thumbs, setThumbs] = useState({});
    const photoIdsKey = useMemo(() => rows.map((r) => r.photo_id).filter(Boolean).join(','), [rows]);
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
            summaryQ.refetch(); listQ.refetch(); byMonthQ.refetch();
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
            document.body.appendChild(a); a.click(); document.body.removeChild(a);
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
                            key={t.value} type="button" role="tab"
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
                            value={branch} onChange={setBranch} allowClear={false}
                            options={[
                                { value: '', label: 'All showrooms' },
                                ...branches.map((b) => ({ value: b.branch_code, label: `${b.branch_code} (${fullN(b.open_count)})` })),
                            ]}
                            placeholder="All showrooms"
                        />
                    </div>
                )}

                <input
                    type="month" className="sov-date aox-month" value={month} max={currentMonth()}
                    onChange={(e) => setMonth(e.target.value)}
                    aria-label="Filter by order month" title="Filter by order month (clear to see all)"
                />
                {month && (
                    <button type="button" className="sov-chip aox-monthclear" onClick={() => setMonth('')} title="Clear month filter">
                        {prettyMonth(month)} ✕
                    </button>
                )}

                <div className="aox-search">
                    <AppSearchBar
                        value={q} onChange={setQ}
                        placeholder="Order no, product, vendor, tag, RSO…"
                        ariaLabel="Search advance orders" width="100%"
                    />
                </div>

                <div className="sov-toolbar__end">
                    <div className="aox-viewtoggle" role="group" aria-label="View mode">
                        <button type="button" className={`aox-vt ${view === 'list' ? 'is-on' : ''}`} onClick={() => setView('list')} aria-pressed={view === 'list'} title="List view"><IconList size={15} /></button>
                        <button type="button" className={`aox-vt ${view === 'grid' ? 'is-on' : ''}`} onClick={() => setView('grid')} aria-pressed={view === 'grid'} title="Grid view (photo cards)"><IconGrid size={15} /></button>
                    </div>
                    <div className="aox-ss aox-ss--sort" title="Sort orders">
                        <SearchableSelect
                            value={sortBy} onChange={setSortBy} allowClear={false}
                            options={SORT_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                        />
                    </div>
                    <button type="button" className="sov-iconbtn" onClick={downloadReport} disabled={downloading} aria-label="Download report" title="Download report (Excel)"><IconDownload size={15} /></button>
                    <button type="button" className={`sov-iconbtn ${busy ? 'is-busy' : ''}`} onClick={() => { summaryQ.refetch(); listQ.refetch(); byMonthQ.refetch(); }} disabled={busy} aria-label="Reload" title="Reload"><IconRefresh size={15} /></button>
                    {admin && (
                        <button type="button" className={`aox-syncbtn ${syncing ? 'is-busy' : ''}`} onClick={runSync} disabled={syncing} title="Pull the latest snapshot from the order books now">
                            {syncing ? 'Syncing…' : 'Sync now'}
                        </button>
                    )}
                </div>
            </div>

            {!data ? (
                <BrandLoader label="Loading advance orders…" />
            ) : (
                <>
                    {/* ── KPI row ── */}
                    <div className="sov-kpis">
                        <KpiCard
                            accent="indigo" icon={<IconBag size={16} />}
                            label="Open advance orders" value={fullN(s.open_count)}
                            title="Orders booked and not yet delivered"
                            sub={`across ${fullN(s.open_branches || branches.length)} showroom${(s.open_branches || branches.length) === 1 ? '' : 's'}`}
                        />
                        <KpiCard
                            accent="emerald" icon={<IconScale size={16} />}
                            label="On order (weight)" value={g(s.open_weight)}
                            title="Total ordered weight of open orders"
                            sub="gold to be made / delivered"
                        />
                        <KpiCard
                            accent="amber" icon={<IconClock size={16} />}
                            label="Oldest pending"
                            value={oldestAge != null ? `${fullN(oldestAge)} d` : '—'}
                            title={s.oldest_open_date ? prettyDate(String(s.oldest_open_date).slice(0, 10)) : '—'}
                            sub={s.oldest_open_date ? `since ${prettyDate(String(s.oldest_open_date).slice(0, 10))}` : 'no open orders'}
                        />
                        <KpiCard
                            accent="violet" icon={<IconStore size={16} />}
                            label="Delivered / closed" value={fullN(s.closed_count)}
                            title="Orders that dropped off the live order book"
                            sub="lifecycle-tracked"
                        />
                    </div>

                    {/* ── Orders by month ── */}
                    {byMonthQ.data?.length > 0 && (
                        <Section
                            id="aox-bymonth" title="Orders by month"
                            sub={`booking month · last ${byMonthQ.data.length} month${byMonthQ.data.length === 1 ? '' : 's'}${branch ? ` · ${branch}` : ''} · tap a month to filter`}
                            defaultOpen
                        >
                            <div className="aox-months">
                                {(() => {
                                    const maxN = Math.max(1, ...byMonthQ.data.map((m) => Number(m.orders) || 0));
                                    return byMonthQ.data.map((m) => (
                                        <button
                                            key={m.month} type="button"
                                            className={`aox-mrow ${month === m.month ? 'is-on' : ''}`}
                                            onClick={() => setMonth(month === m.month ? '' : m.month)}
                                            title={`${prettyMonth(m.month)} — ${fullN(m.orders)} orders · ${g(m.weight)}`}
                                        >
                                            <span className="aox-mrow__lab"><IconCalendar size={12} /> {prettyMonth(m.month)}</span>
                                            <span className="aox-mrow__bar" aria-hidden>
                                                <span className="aox-mrow__fill" style={{ width: `${(Number(m.orders) / maxN) * 100}%` }} />
                                            </span>
                                            <span className="aox-mrow__n">{fullN(m.orders)}</span>
                                            <span className="aox-mrow__bal">{g(m.weight)}</span>
                                        </button>
                                    ));
                                })()}
                            </div>
                        </Section>
                    )}

                    {/* ── Orders ── */}
                    <Section
                        id="aox-list"
                        title={status === 'closed' ? 'Closed orders' : status === 'all' ? 'All advance orders' : 'Open advance orders'}
                        sub={`${fullN(data.total)} order${data.total === 1 ? '' : 's'}${dQ ? ` matching “${dQ}”` : ''}${branch ? ` · ${branch}` : ''}`}
                        right={<Pager page={data.page} pages={data.pages} busy={busy} onPage={setPage} />}
                    >
                        {rows.length === 0 ? (
                            <div className="sov-empty">No advance orders match these filters. Try a different status or clear the search.</div>
                        ) : view === 'grid' ? (
                            <div className={`aox-grid ${busy ? 'is-busy' : ''}`}>
                                {rows.map((r) => (
                                    <OrderCard key={`${r.branch_code}-${r.order_no}`} r={r} onOpen={setDrawerOrder} thumbUrl={thumbs[r.photo_id]} />
                                ))}
                            </div>
                        ) : (
                            <div className={`aox-table ${busy ? 'is-busy' : ''}`} role="table" aria-label="Advance orders">
                                <div className="sov-tr aox-tr aox-tr--head" role="row">
                                    <span role="columnheader" className="aox-thumb-h" aria-label="Photo" />
                                    <span role="columnheader">Branch</span>
                                    <span role="columnheader">Order</span>
                                    <span role="columnheader" className="hide-sm">Order date</span>
                                    <span role="columnheader">Product</span>
                                    <span role="columnheader" className="hide-md">Vendor</span>
                                    <span role="columnheader" className="hide-md num">Weight</span>
                                    <span role="columnheader" className="hide-sm">RSO</span>
                                </div>
                                {rows.map((r) => (
                                    <OrderRow key={`${r.branch_code}-${r.order_no}`} r={r} onOpen={setDrawerOrder} thumbUrl={thumbs[r.photo_id]} />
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
