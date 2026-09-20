import { motion, AnimatePresence } from 'framer-motion';

import { IconChevD } from '../../../components/ui/Icons.jsx';
import { DisclosureButton } from '../../../components/shared/DisclosureButton.jsx';
import { fullN } from '../../../utils/numberFormat.js';

/* Stagger entry — mirrors the values in SalesDashboard.jsx (line ~77).
 * Re-inlined here so this file can be lifted into a separate package
 * without taking a hard dependency on the Sales dashboard module. */
export const STAGGER_EASE = [0.32, 0.72, 0, 1];
export const STAGGER_ITEM_VARIANTS = {
    hidden: { opacity: 0, y: 8 },
    show:   { opacity: 1, y: 0, transition: { duration: 0.25, ease: STAGGER_EASE } },
};

/* A figure is known only when the ledger actually reported a finite number.
 * Missing is never zero (UNIFIED §1/§6, AGENTS rule 28). */
const known = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const NOT_REPORTED = 'Not reported by the ledger for this date';

/* Compact integer formatter for pieces (locale grouping, no decimals). */
const fmtN = (n) => (known(n) ? fullN(n, 0) : '—');

/* Weight formatter — grams to 3 dp, carats to 3 dp. A missing or
 * non-finite weight renders as the em-dash ("no data"); a real zero
 * renders as 0, because it was measured. */
const fmtWt = (g, places = 3) => (known(g) ? fullN(g, places) : '—');

/* Signed integer formatter for flow rows: +12, −7, 0, or — when unknown. */
const fmtSigned = (n) => {
    if (!known(n)) return '—';
    const num = Number(n);
    if (num === 0) return '0';
    return `${num > 0 ? '+' : '−'}${fullN(Math.abs(num), 0)}`;
};

/* Category meta — same slugs and label vocabulary as SalesDashboard. The
 * colour comes from the category data-series tokens through a class
 * modifier (.ledger-cat-cell--<slug>) and always sits beside the label.
 * Each entry knows which weight column matters for that category (diamond
 * uses carat weight, the rest net gold weight). Antique and PJWS are one
 * category. */
export const CAT_META = {
    'gold-plain':        { label: 'Gold Plain', weightKey: 'net_weight', weightLabel: 'g' },
    'diamond-jewellery': { label: 'Diamond',    weightKey: 'carat',      weightLabel: 'ct' },
    'pjws':              { label: 'PJWS',       weightKey: 'net_weight', weightLabel: 'g' },
    'others':            { label: 'Others',     weightKey: 'net_weight', weightLabel: 'g' },
};
export const CAT_ORDER = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];

/* Reconciliation status -> pill class + label. SKIP_STALE is the
 * "we couldn't reconcile because today's snapshot hasn't arrived yet"
 * state — distinct from FAIL (which means we did reconcile and the
 * numbers don't match). A missing status is its own neutral state. */
const RECON_META = {
    OK:         { cls: 'is-ok',   label: 'OK' },
    WARN:       { cls: 'is-warn', label: 'WARN' },
    FAIL:       { cls: 'is-fail', label: 'FAIL' },
    SKIP_STALE: { cls: 'is-skip', label: 'STALE' },
};
const RECON_UNKNOWN = { cls: 'is-unknown', label: 'NO STATUS' };

export const ReconPill = ({ status }) => {
    const meta = RECON_META[String(status || '').toUpperCase()] || RECON_UNKNOWN;
    return (
        <span className={`ledger-recon-pill ${meta.cls}`} title={`Reconciliation: ${meta.label}`}>
            {meta.label}
        </span>
    );
};

/* Close-balance weight in the unit the category is measured in. A diamond
 * row without carat weight stays unknown rather than borrowing grams. */
const pickWeight = (cat, slug, suffix) => {
    const meta = CAT_META[slug] || CAT_META.others;
    const val  = cat?.[`${suffix}_${meta.weightKey}`];
    return known(val) ? Number(val) : null;
};

const numberOrNull = (cat, key) => (known(cat?.[key]) ? Number(cat[key]) : null);
const sumOrNull = (...values) => (values.every((v) => v !== null) ? values.reduce((s, v) => s + v, 0) : null);

const FlowRow = ({ short, label, value, risk = false }) => (
    <div className={`ledger-cat-cell__flow-row${risk ? ' is-risk' : ''}`} title={label}>
        <span aria-hidden>{short}</span>
        <span className="sr-only">{label}</span>
        <b>{value}</b>
    </div>
);

/* Per-category breakdown grid. `categories` names the cells to render: all
 * four canonical slugs normally, or only the filtered category. Each cell
 * shows open → close pieces, the in/out flows and the close weight. A
 * category the response does not carry renders a "No movement data"
 * placeholder, never zeros, and the TOTAL line then adds only the known
 * categories and says "partial". */
export const LedgerCategoryGrid = ({
    byCategory = [],
    branchCode,
    categories = CAT_ORDER,
    verificationAvailable = false,
}) => {
    const totals = { open: 0, close: 0, in: 0, out: 0, knownCells: 0, partial: false };

    const cells = categories.map((slug) => {
        const meta = CAT_META[slug] || { label: slug, weightKey: 'net_weight', weightLabel: 'g' };
        const cat  = (byCategory || []).find((x) => x.main_category === slug || x.slug === slug);
        if (!cat) {
            totals.partial = true;
            return { slug, meta, missing: true };
        }

        const open   = numberOrNull(cat, 'open_pcs');
        const close  = numberOrNull(cat, 'close_pcs');
        const arr    = numberOrNull(cat, 'new_arrival_pcs');
        const vin    = numberOrNull(cat, 'verified_inward_pcs');
        const unv    = numberOrNull(cat, 'unverified_arrival_pcs');
        const tIn    = numberOrNull(cat, 'transfer_in_pcs');
        const cRet   = numberOrNull(cat, 'customer_return_pcs');
        const sale   = numberOrNull(cat, 'sale_pcs');
        const tOut   = numberOrNull(cat, 'transfer_out_pcs');
        const unk    = numberOrNull(cat, 'unknown_out_pcs');
        const inSum  = sumOrNull(arr, tIn, cRet);
        const outSum = sumOrNull(sale, tOut, unk);
        const closeWt = pickWeight(cat, slug, 'close');

        if ([open, close, inSum, outSum].some((v) => v === null)) totals.partial = true;
        if ([open, close, inSum, outSum].some((v) => v !== null)) totals.knownCells += 1;
        if (open   !== null) totals.open  += open;
        if (close  !== null) totals.close += close;
        if (inSum  !== null) totals.in    += inSum;
        if (outSum !== null) totals.out   += outSum;

        return { slug, meta, missing: false, open, close, arr, vin, unv, tIn, cRet, sale, tOut, unk, closeWt };
    });

    const totalKnown = totals.knownCells > 0;
    const totalLabel = `${categories.length === 1 ? 'Category total' : 'Total'}${totals.partial ? ' · partial' : ''}`;

    return (
        <div
            className="ledger-cat-grid"
            role="group"
            aria-label={branchCode ? `${branchCode} category breakdown` : 'Category breakdown'}
        >
            {cells.map((c) => (
                <div
                    key={c.slug}
                    className={`ledger-cat-cell ledger-cat-cell--${c.slug}${c.missing ? ' is-missing' : ''}`}
                >
                    <div className="ledger-cat-cell__head">
                        <span className="ledger-cat-cell__dot" aria-hidden />
                        <strong>{c.meta.label}</strong>
                        <span className="ledger-cat-cell__head-unit">{c.meta.weightLabel}</span>
                    </div>
                    {c.missing ? (
                        <p className="ledger-cat-cell__missing" title={NOT_REPORTED}>No movement data</p>
                    ) : (
                        <>
                            <div className="ledger-cat-cell__pcs">
                                <span>Open</span>
                                <b>{fmtN(c.open)}</b>
                                <span>→ Close</span>
                                <b>{fmtN(c.close)}</b>
                            </div>
                            <div className="ledger-cat-cell__flow">
                                <div className="ledger-cat-cell__flow-in">
                                    {verificationAvailable ? (
                                        <>
                                            <FlowRow short="vin" label="Verified inward" value={fmtSigned(c.vin)} />
                                            <FlowRow
                                                short="unv"
                                                label="Unverified arrivals"
                                                value={fmtSigned(c.unv)}
                                                risk={known(c.unv) && c.unv < 0}
                                            />
                                        </>
                                    ) : (
                                        <FlowRow short="arr" label="New arrivals" value={fmtSigned(c.arr)} />
                                    )}
                                    <FlowRow short="tin" label="Transfers in" value={fmtSigned(c.tIn)} />
                                    <FlowRow short="ret" label="Customer returns" value={fmtSigned(c.cRet)} />
                                </div>
                                <div className="ledger-cat-cell__flow-out">
                                    <FlowRow short="sale" label="Sales" value={fmtSigned(known(c.sale) ? -c.sale : null)} />
                                    <FlowRow short="tout" label="Transfers out" value={fmtSigned(known(c.tOut) ? -c.tOut : null)} />
                                    <FlowRow
                                        short="unexp"
                                        label="Unexplained out (adjustment candidate)"
                                        value={fmtSigned(known(c.unk) ? -c.unk : null)}
                                        risk
                                    />
                                </div>
                            </div>
                            <div className="ledger-cat-cell__weight">
                                <span>Close {c.meta.weightLabel === 'ct' ? 'carat' : 'wt'}</span>
                                <strong title={known(c.closeWt) ? undefined : NOT_REPORTED}>
                                    {known(c.closeWt) ? `${fmtWt(c.closeWt)} ${c.meta.weightLabel}` : '—'}
                                </strong>
                            </div>
                        </>
                    )}
                </div>
            ))}
            <div className="ledger-cat-total">
                <span className="ledger-cat-total__label">{totalLabel}</span>
                <strong className="ledger-cat-total__value">
                    {totalKnown ? `${fmtN(totals.open)} → ${fmtN(totals.close)} pcs` : '—'}
                </strong>
                <span className="ledger-cat-total__meta">
                    {totalKnown ? `+${fmtN(totals.in)} in · −${fmtN(totals.out)} out` : 'No movement data'}
                </span>
            </div>
        </div>
    );
};

/* Expandable branch row for the Daily Stock Movement Ledger.
 *
 * Props:
 *   row: {
 *     _branch_id, branch_code, branch_name,
 *     open_pcs, close_pcs, open_net_weight, close_net_weight,
 *     recon_status: 'OK' | 'WARN' | 'FAIL' | 'SKIP_STALE',
 *     categories: [{ main_category, open_pcs, close_pcs,
 *                    new_arrival_pcs, verified_inward_pcs, unverified_arrival_pcs,
 *                    transfer_in_pcs, customer_return_pcs,
 *                    sale_pcs, transfer_out_pcs, unknown_out_pcs,
 *                    close_net_weight, close_carat, ... }]
 *   }
 *   isOpen: boolean
 *   onToggle: () => void
 *   categories: slugs to show in the expanded grid (the category filter)
 *   verificationAvailable: whether arrivals split into verified/unverified
 *
 * Collapsed: code chip + name + open→close pcs + close gram weight + recon
 * pill + chevron. Expanded: LedgerCategoryGrid. */
const LedgerBranchRow = ({ row, isOpen, onToggle, categories = CAT_ORDER, verificationAvailable = false }) => {
    const code     = String(row?.branch_code || '').trim() || '—';
    const name     = String(row?.branch_name || code);
    const detailId = `ledger-row-${row?._branch_id ?? code}-detail`;
    const closeWt  = row?.close_net_weight;

    return (
        <motion.article
            className={`ledger-row${isOpen ? ' is-open' : ''}`}
            variants={STAGGER_ITEM_VARIANTS}
            role="listitem"
        >
            <DisclosureButton
                className="ledger-row__head"
                onClick={onToggle}
                expanded={Boolean(isOpen)}
                controls={detailId}
            >
                <span className="ledger-row__code">{code}</span>
                <span className="ledger-row__main">
                    <strong title={name}>{name}</strong>
                    <span>
                        Open {fmtN(row?.open_pcs)} → Close {fmtN(row?.close_pcs)} pcs
                        {' · '}
                        {known(closeWt) ? `${fmtWt(closeWt)} g` : 'weight —'}
                    </span>
                </span>
                <span className="ledger-row__recon">
                    <ReconPill status={row?.recon_status} />
                </span>
                <span className="ledger-row__chev" aria-hidden>
                    <IconChevD size={16} />
                </span>
            </DisclosureButton>

            <AnimatePresence initial={false}>
                {isOpen && (
                    <motion.div
                        key="body"
                        id={detailId}
                        className="ledger-row__body"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.25, ease: STAGGER_EASE }}
                    >
                        <div className="ledger-row__body-inner">
                            <LedgerCategoryGrid
                                byCategory={row?.categories || []}
                                branchCode={code}
                                categories={categories}
                                verificationAvailable={verificationAvailable}
                            />
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.article>
    );
};

export default LedgerBranchRow;
export { LedgerBranchRow };
