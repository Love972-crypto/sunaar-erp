/* ─────────────────────────────────────────────────────────────────────
 * SalesShowroomRangeSection.jsx
 *
 * Section component for the Sales Overview "Showroom Performance" block.
 * Renders a paginated, searchable, sortable list of every branch's
 * performance over the parent dashboard's selected date range.
 *
 * Each row collapses to a single bar (code + name + headline ₹ + share%);
 * expanding the row reveals the per-category breakdown via the shared
 * SalesCategoryGrid (Gold Plain · Diamond · PJWS · Others + TOTAL).
 *
 * Backend feed: salesApi.showroomsByRange({ from, to, page, perPage, q,
 * sortBy }). XLSX export: salesApi.showroomsByRangeExportXlsx(...).
 *
 * Owns purely its own local UI state — page, q, sortBy,
 * openShowrooms map. The parent SalesDashboard supplies `from` / `to`
 * and otherwise leaves us alone.
 *
 * Stylistically mirrors the existing SalesDashboard `.panel` + `.panel-head`
 * chrome, with extra hook classes (`sales-section`, `showroom-range-*`)
 * for SH-I1 to dress up. Row markup re-uses the same `.sales-daily-row`
 * classes as SalesShowroomCadenceRow so we inherit the established
 * expand/collapse styling.
 * ───────────────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import {
    AnimatedRupee,
    AppButton,
    AppInput,
    AppPagination,
} from '../../components/shared/index.js';
import { AsyncContentRegion, CardGridSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { SalesSortControl } from '../../components/sales/SalesSortControl.jsx';
import { IconChevD, IconDownload, IconSearch } from '../../components/ui/Icons.jsx';
import { compactRs, fullN, fullRs } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';

/* ─── Local helpers (kept self-contained so this file has no hard
 *     coupling to SalesDashboard's internals — easier to relocate
 *     later if we extract a shared sales-primitives module). */

const fmtN     = (n) => fullN(n);
const fmtRsFull = (n) => fullRs(n);

const CAT_META = {
    'gold-plain':        { label: 'Gold Plain', color: 'var(--gold-deep)' },
    'diamond-jewellery': { label: 'Diamond',    color: 'var(--sapphire)' },
    'pjws':              { label: 'PJWS',       color: 'var(--ruby)' },
    'others':            { label: 'Others',     color: 'var(--text)' },
};
const CAT_ORDER  = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];
const CAT_LABEL  = (slug) => CAT_META[slug]?.label || slug;
const CAT_COLOR  = (slug) => CAT_META[slug]?.color || 'var(--text-muted)';

const STAGGER_EASE = [0.32, 0.72, 0, 1];
const STAGGER_ITEM_VARIANTS = {
    hidden: { opacity: 0, y: 8 },
    show:   { opacity: 1, y: 0, transition: { duration: 0.25, ease: STAGGER_EASE } },
};
const LIST_VARIANTS = {
    hidden: { opacity: 1 },
    show:   { opacity: 1, transition: { staggerChildren: 0.04 } },
};

/* Standard 300ms debounce for the search box — long enough to avoid
 * spamming the backend on every keystroke, short enough that the user
 * doesn't feel a lag. */
function useDebouncedValue(value, delay = 300) {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const id = setTimeout(() => setDebounced(value), delay);
        return () => clearTimeout(id);
    }, [value, delay]);
    return debounced;
}

/* Inline category grid — same shape as SalesCategoryGrid in
 * SalesDashboard.jsx (4 cells + TOTAL footer). Re-implemented here so
 * this file remains independent of SalesDashboard's internal exports;
 * the markup is identical so it picks up the same .sales-cat-grid
 * styling. */
const SalesCategoryGrid = ({ byCategory = [], totalValue = 0, totalPieces = 0 }) => {
    const cats = CAT_ORDER.map((slug) => {
        const c = (byCategory || []).find((x) => x.slug === slug);
        return {
            slug,
            label: CAT_LABEL(slug),
            color: CAT_COLOR(slug),
            value:  Number(c?.value)  || 0,
            pct:    Number(c?.pct)    || 0,
            pieces: Number(c?.pieces) || 0,
        };
    });
    return (
        <div className="sales-cat-grid">
            {cats.map((c) => (
                <div
                    className="sales-cat-grid__cell"
                    key={c.slug}
                    style={{ '--sales-cat-color': c.color }}
                >
                    <div className="sales-cat-grid__cell-head">
                        <span className="sales-cat-grid__dot" aria-hidden style={{ background: c.color }} />
                        <strong>{c.label}</strong>
                        <span className="sales-cat-grid__cell-pct">{c.pct.toFixed(1)}%</span>
                    </div>
                    <div className="sales-cat-grid__cell-value" title={fmtRsFull(c.value)}>
                        <AnimatedRupee value={c.value} />
                    </div>
                    <div className="sales-cat-grid__cell-meta">
                        {fmtN(c.pieces)} pieces
                    </div>
                </div>
            ))}
            <div className="sales-cat-grid__total">
                <span className="sales-cat-grid__total-label">TOTAL</span>
                <strong className="sales-cat-grid__total-value" title={fmtRsFull(totalValue)}>
                    <AnimatedRupee value={totalValue} />
                </strong>
                <span className="sales-cat-grid__total-meta">{fmtN(totalPieces)} pcs · 100.0%</span>
            </div>
        </div>
    );
};

/* ─── Component 2: Expandable per-showroom row ─────────────────────── */
const SalesShowroomRangeRow = ({ row, isOpen, onToggle }) => {
    const code = row?.branch_code || '—';
    const name = row?.branch_name || code;
    const value  = Number(row?.value)  || 0;
    const bills  = Number(row?.bills)  || 0;
    const pieces = Number(row?.pieces) || 0;
    const avg    = Number(row?.avg_ticket) || 0;
    const ratio  = Number(row?.ratio_pct);
    const detailId = `sales-range-row-${code.replace(/[^a-z0-9]+/gi, '_')}-detail`;

    return (
        <motion.article
            className={`sales-daily-row sales-range-row${isOpen ? ' is-open' : ''}`}
            variants={STAGGER_ITEM_VARIANTS}
            role="listitem"
        >
            <button
                type="button"
                className="sales-daily-row__head"
                onClick={onToggle}
                aria-expanded={isOpen}
                aria-controls={detailId}
            >
                <span className="sales-daily-row__code">{code}</span>
                <span className="sales-daily-row__main">
                    <strong title={name}>{name}</strong>
                    <span>
                        {fmtN(bills)} bills · {fmtN(pieces)} pcs · avg <span title={fmtRsFull(avg)}>{compactRs(avg)}</span>
                    </span>
                </span>
                <span className="sales-daily-row__value" title={fmtRsFull(value)}>
                    <AnimatedRupee value={value} />
                    {Number.isFinite(ratio) && (
                        <span className="sales-range-row__ratio">{ratio.toFixed(1)}%</span>
                    )}
                </span>
                <span className="sales-daily-row__chev" aria-hidden>
                    <IconChevD size={16} />
                </span>
            </button>
            <AnimatePresence initial={false}>
                {isOpen && (
                    <motion.div
                        key="body"
                        id={detailId}
                        className="sales-daily-row__body"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.25, ease: STAGGER_EASE }}
                    >
                        <div className="sales-daily-row__body-inner">
                            <SalesCategoryGrid
                                byCategory={row?.by_category || []}
                                totalValue={value}
                                totalPieces={pieces}
                            />
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.article>
    );
};

/* Sort options for the showroom-by-range grid. SalesSortControl handles
 * the popover chrome; we only pass the option set. */
const SORT_OPTIONS = [
    { value: 'value_desc',  label: 'Top value' },
    { value: 'value_asc',   label: 'Lowest value' },
    { value: 'name_asc',    label: 'Name A→Z' },
    { value: 'bills_desc',  label: 'Most bills' },
    { value: 'pieces_desc', label: 'Most pieces' },
    { value: 'ratio_desc',  label: 'Top share %' },
];

/* ─── Component 1: Showroom Performance section ────────────────────── */
export const SalesShowroomRangeSection = ({ from, to }) => {
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [page, setPage] = useState(1);
    const [q, setQ] = useState('');
    const [sortBy, setSortBy] = useState('value_desc');
    const [openShowrooms, setOpenShowrooms] = useState({});
    const [exporting, setExporting] = useState(false);

    const debouncedQ = useDebouncedValue(q, 300);

    /* Reset to page 1 whenever any filter/sort that affects the row set
     * changes — otherwise a user on page 7 of "all branches" could land
     * on an empty page after typing a search query that yields 3 rows. */
    useEffect(() => {
        setPage(1);
    }, [from, to, debouncedQ, sortBy]);

    /* Track abort across re-fires so a slow first request can't clobber
     * the rendered state of a fresher second request. */
    const abortRef = useRef(null);

    useEffect(() => {
        if (!from || !to) return undefined;

        const controller = new AbortController();
        if (abortRef.current) abortRef.current.abort();
        abortRef.current = controller;

        let cancelled = false;
        setBusy(true);
        setError(null);

        salesApi.showroomsByRange({
            from, to, page, perPage: PAGINATION_PAGE_SIZE, q: debouncedQ || undefined, sortBy,
        })
            .then((res) => {
                if (cancelled || controller.signal.aborted) return;
                setData(res || null);
            })
            .catch((err) => {
                if (cancelled || controller.signal.aborted) return;
                if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') return;
                setError(getApiErrorMessage(err, 'Failed to load showroom performance.'));
                setData(null);
            })
            .finally(() => {
                if (cancelled || controller.signal.aborted) return;
                setBusy(false);
            });

        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [from, to, page, debouncedQ, sortBy]);

    const toggleShowroom = useCallback((key) => {
        setOpenShowrooms((m) => ({ ...m, [key]: !m[key] }));
    }, []);

    const handleDownload = useCallback(async () => {
        if (!from || !to || exporting) return;
        setExporting(true);
        try {
            const blob = await salesApi.showroomsByRangeExportXlsx({
                from, to, q: debouncedQ || undefined, sortBy,
            });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `showrooms_${from}_to_${to}.xlsx`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Export failed. Please try again.'));
        } finally {
            setExporting(false);
        }
    }, [from, to, debouncedQ, sortBy, exporting]);

    const rows = data?.rows || [];
    const total = Number(data?.total) || 0;
    const totalPages = Math.max(1, Number(data?.pages) || Math.ceil(total / PAGINATION_PAGE_SIZE));
    const isEmpty = !busy && !error && rows.length === 0;
    const ready = !!data || !!error;
    const rangeTotal = data?.rangeTotal;

    useEffect(() => {
        if (!data || busy) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(data.page, 10) || 1),
            totalPages,
        );
        if (page !== validPage) setPage(validPage);
    }, [busy, data, page, totalPages]);

    return (
        <section
            className="rise d3 panel sales-section showroom-range-section"
            style={{ marginBottom: 'var(--section-gap)' }}
        >
            <header className="panel-head sales-section-head">
                <div>
                    <h2 style={{
                        margin: 0,
                        fontFamily: 'var(--font)',
                        fontSize: 'var(--fs-h3)',
                        fontWeight: 'var(--font-weight-heading)',
                        color: 'var(--text)',
                    }}>
                        Showroom Performance
                    </h2>
                    <span
                        className="sales-section-head__hint"
                        style={{
                            display: 'block',
                            marginTop: 'var(--space-1)',
                            fontFamily: 'var(--font)',
                            fontSize: 'var(--fs-label)',
                            letterSpacing: 'var(--ls-label)',
                            color: 'var(--text-muted)',
                        }}
                    >
                        Across selected date range
                        {rangeTotal && total > 0 && (
                            <>
                                {'  ·  '}
                                {fmtN(total)} {total === 1 ? 'showroom' : 'showrooms'}
                                {'  ·  '}
                                <span title={fmtRsFull(rangeTotal.value)}>{compactRs(rangeTotal.value)}</span>
                                {'  ·  '}
                                {fmtN(rangeTotal.bills)} bills
                                {'  ·  '}
                                {fmtN(rangeTotal.pieces)} pcs
                            </>
                        )}
                    </span>
                </div>
            </header>

            <div className="showroom-range-toolbar">
                <div className="showroom-range-toolbar-search">
                    <AppInput
                        type="search"
                        value={q}
                        onChange={setQ}
                        placeholder="Search by code or name…"
                        prefix={<IconSearch size={14} />}
                        aria-label="Search showrooms"
                    />
                </div>
                <div className="showroom-range-toolbar-actions">
                    <SalesSortControl
                        value={sortBy}
                        onChange={setSortBy}
                        options={SORT_OPTIONS}
                    />
                    <AppButton
                        variant="secondary"
                        size="sm"
                        onClick={handleDownload}
                        loading={exporting}
                        disabled={!from || !to || total === 0}
                        icon={<IconDownload size={14} />}
                    >
                        Export
                    </AppButton>
                </div>
            </div>

            <div id="sales-showroom-range-results">
            <AsyncContentRegion
                busy={busy}
                ready={ready}
                /* 20rem ≈ 320px — no exact token; derived from --space-20 (5rem). */
                minHeight={'calc(var(--space-20) * 4)'}
                skeleton={<CardGridSkeleton cards={6} />}
            >
                {error && (
                    <div className="empty" role="alert">{error}</div>
                )}
                {!error && isEmpty && (
                    <div className="empty">No showrooms matched this filter.</div>
                )}
                {!error && rows.length > 0 && (
                    <motion.div
                        className="sales-daily-rows"
                        role="list"
                        initial="hidden"
                        animate="show"
                        variants={LIST_VARIANTS}
                    >
                        {rows.map((row) => {
                            const key = row.branch_code
                                || (row._branch_id != null ? `id-${row._branch_id}` : `idx-${rows.indexOf(row)}`);
                            return (
                                <SalesShowroomRangeRow
                                    key={key}
                                    row={row}
                                    isOpen={!!openShowrooms[key]}
                                    onToggle={() => toggleShowroom(key)}
                                />
                            );
                        })}
                    </motion.div>
                )}
            </AsyncContentRegion>
            </div>
            <AppPagination
                page={data ? (data.page || page) : page}
                pageCount={data && total ? totalPages : 0}
                totalRecords={data ? total : 0}
                onChange={setPage}
                loading={busy}
                ariaControls="sales-showroom-range-results"
                ariaLabel="Showroom performance pagination"
            />
        </section>
    );
};

export default SalesShowroomRangeSection;
