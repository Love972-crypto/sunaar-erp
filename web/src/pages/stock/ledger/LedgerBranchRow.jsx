import { motion, AnimatePresence } from 'framer-motion';

import { AppButton } from '../../../components/shared/AppButton.jsx';
import { IconChevD } from '../../../components/ui/Icons.jsx';
import { fullN } from '../../../utils/numberFormat.js';

/* Stagger entry — mirrors the values in SalesDashboard.jsx (line ~77).
 * Re-inlined here so this file can be lifted into a separate package
 * without taking a hard dependency on the Sales dashboard module. */
export const STAGGER_EASE = [0.32, 0.72, 0, 1];
export const STAGGER_ITEM_VARIANTS = {
    hidden: { opacity: 0, y: 8 },
    show:   { opacity: 1, y: 0, transition: { duration: 0.25, ease: STAGGER_EASE } },
};

/* Compact integer formatter for pieces (locale grouping, no decimals). */
const fmtN = (n) => fullN(n, 0);

/* Weight formatter — grams to 3 dp, carats to 3 dp.  Mirrors the
 * grndt/grnwt convention used across stock pages. Empty / nullish values
 * render as the em-dash so a missing weight reads as "no data" rather
 * than 0.000 g (which would imply we measured and got zero). */
const fmtWt = (g, places = 3) => {
    const num = Number(g);
    /* Missing and zero are DIFFERENT: null/undefined/NaN means the source did
       not report a weight, while 0 means we measured and got zero. Returning
       '0' for both (the previous behaviour) contradicted this function's own
       contract above and fabricated a measurement. Callers render null as
       "No data". */
    if (g == null || g === '' || !Number.isFinite(num)) return null;
    return fullN(num, places);
};

/* Signed integer formatter — used inside the flow rows so a positive
 * arrival reads as "+12 arr" and a negative outflow reads as "-7 sale"
 * without the JSX having to ternary the sign every time. */
const fmtSigned = (n) => {
    const num = Number(n || 0);
    if (num === 0) return '0';
    const sign = num > 0 ? '+' : '−';
    return `${sign}${fmtN(Math.abs(num))}`;
};

/* Category meta — same slugs + accent colours as SalesDashboard's
 * CAT_META so a CEO who switches between Sales and Ledger sees the
 * same colour vocabulary (gold = plain, sapphire = diamond, ruby =
 * PJWS, neutral = others). Each entry knows which weight column matters
 * for that category (diamond cares about carat weight, the rest go by
 * net gold weight). */
const CAT_META = {
    'gold-plain':        { label: 'Gold Plain', color: 'var(--gold-deep)', weightKey: 'net_weight', weightLabel: 'g' },
    'diamond-jewellery': { label: 'Diamond',    color: 'var(--sapphire)',  weightKey: 'carat',      weightLabel: 'ct' },
    'pjws':              { label: 'PJWS',       color: 'var(--ruby)',      weightKey: 'net_weight', weightLabel: 'g' },
    'others':            { label: 'Others',     color: 'var(--text)',      weightKey: 'net_weight', weightLabel: 'g' },
};
const CAT_ORDER = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];

/* Reconciliation status -> pill class + label. SKIP_STALE is the
 * "we couldn't reconcile because today's snapshot hasn't arrived yet"
 * state — distinct from FAIL (which means we did reconcile and the
 * numbers don't match). */
const RECON_META = {
    OK:         { cls: 'is-ok',   label: 'OK' },
    WARN:       { cls: 'is-warn', label: 'WARN' },
    FAIL:       { cls: 'is-fail', label: 'FAIL' },
    SKIP_STALE: { cls: 'is-skip', label: 'STALE' },
};

export const ReconPill = ({ status }) => {
    const meta = RECON_META[String(status || '').toUpperCase()] || RECON_META.SKIP_STALE;
    return (
        <span className={`ledger-recon-pill ${meta.cls}`} title={`Reconciliation: ${meta.label}`}>
            {meta.label}
        </span>
    );
};

/* Read the close-balance weight key the category cares about, falling
 * back to net_weight so a row missing dmd_weight still renders a number
 * rather than NaN. */
const pickWeight = (cat, slug, suffix) => {
    const meta = CAT_META[slug] || CAT_META.others;
    const key  = `${suffix}_${meta.weightKey}`;
    const val  = cat?.[key];
    if (val != null) return Number(val);
    /* CROSS-UNIT GUARD: the fallback is only legitimate when the category is
       already measured in net grams. Diamond is labelled 'ct', so falling back
       to `close_net_weight` used to print a GRAM figure under a carat label —
       a fabricated measurement in the wrong unit. Return null instead and let
       the cell say "No data". */
    if (meta.weightKey !== 'net_weight') return null;
    const net = cat?.[`${suffix}_net_weight`];
    return net == null ? null : Number(net);
};

/* Per-category breakdown grid — 4 cells (gold-plain, diamond, pjws,
 * others) + a sticky TOTAL footer that sums pieces and the category-
 * appropriate weights. Each cell shows:
 *   - label + colored dot + weight unit
 *   - open pcs -> close pcs (headline)
 *   - +arrivals / +transfers_in / +returns
 *   - -sales   / -transfers_out / -unknown
 *   - net weight at close (carat for diamond, grams for everyone else)
 * Missing categories render as empty placeholders so the 4-up grid
 * stays visually stable across branches. */
export const LedgerCategoryGrid = ({ byCategory = [], branchCode }) => {
    const totals = { open: 0, close: 0, in: 0, out: 0 };

    const cells = CAT_ORDER.map((slug) => {
        const meta = CAT_META[slug];
        const cat  = (byCategory || []).find((x) => x.main_category === slug || x.slug === slug);

        const open   = Number(cat?.open_pcs)             || 0;
        const close  = Number(cat?.close_pcs)            || 0;
        const arr    = Number(cat?.new_arrival_pcs)      || 0;
        const tIn    = Number(cat?.transfer_in_pcs)      || 0;
        const cRet   = Number(cat?.customer_return_pcs)  || 0;
        const sale   = Number(cat?.sale_pcs)             || 0;
        const tOut   = Number(cat?.transfer_out_pcs)     || 0;
        const unk    = Number(cat?.unknown_out_pcs)      || 0;
        const inSum  = arr + tIn + cRet;
        const outSum = sale + tOut + unk;
        const closeWt = pickWeight(cat, slug, 'close');

        totals.open  += open;
        totals.close += close;
        totals.in    += inSum;
        totals.out   += outSum;

        return { slug, meta, cat, open, close, arr, tIn, cRet, sale, tOut, unk, closeWt };
    });

    return (
        <div className="ledger-cat-grid" aria-label={branchCode ? `${branchCode} category breakdown` : 'Category breakdown'}>
            {cells.map((c) => (
                <div
                    key={c.slug}
                    className="ledger-cat-cell"
                    style={{ '--ledger-cat-color': c.meta.color }}
                >
                    <div className="ledger-cat-cell__head">
                        <span className="ledger-cat-cell__dot" aria-hidden style={{ background: c.meta.color }} />
                        <strong>{c.meta.label}</strong>
                        <span className="ledger-cat-cell__head-unit">{c.meta.weightLabel}</span>
                    </div>
                    <div className="ledger-cat-cell__pcs">
                        <span>Open</span>
                        <b>{fmtN(c.open)}</b>
                        <span>→ Close</span>
                        <b>{fmtN(c.close)}</b>
                    </div>
                    <div className="ledger-cat-cell__flow">
                        <div className="ledger-cat-cell__flow-in">
                            <div className="ledger-cat-cell__flow-row" title="New arrivals">
                                <span>arr</span><b>{fmtSigned(c.arr)}</b>
                            </div>
                            <div className="ledger-cat-cell__flow-row" title="Transfers in">
                                <span>tin</span><b>{fmtSigned(c.tIn)}</b>
                            </div>
                            <div className="ledger-cat-cell__flow-row" title="Customer returns">
                                <span>ret</span><b>{fmtSigned(c.cRet)}</b>
                            </div>
                        </div>
                        <div className="ledger-cat-cell__flow-out">
                            <div className="ledger-cat-cell__flow-row" title="Sales">
                                <span>sale</span><b>{fmtSigned(-c.sale)}</b>
                            </div>
                            <div className="ledger-cat-cell__flow-row" title="Transfers out">
                                <span>tout</span><b>{fmtSigned(-c.tOut)}</b>
                            </div>
                            <div className="ledger-cat-cell__flow-row" title="Unaccounted out">
                                <span>unk</span><b>{fmtSigned(-c.unk)}</b>
                            </div>
                        </div>
                    </div>
                    <div className="ledger-cat-cell__weight">
                        <span>Close {c.meta.weightLabel === 'ct' ? 'carat' : 'wt'}</span>
                        <strong>{fmtWt(c.closeWt) == null
                            ? 'No data'
                            : `${fmtWt(c.closeWt)} ${c.meta.weightLabel}`}</strong>
                    </div>
                </div>
            ))}
            <div className="ledger-cat-total">
                <span className="ledger-cat-total__label">TOTAL</span>
                <strong className="ledger-cat-total__value">
                    {fmtN(totals.open)} → {fmtN(totals.close)} pcs
                </strong>
                <span className="ledger-cat-total__meta">
                    +{fmtN(totals.in)} in · −{fmtN(totals.out)} out
                </span>
            </div>
        </div>
    );
};

/* Expandable branch row for the Daily Stock Movement Ledger.
 *
 * Props:
 *   row: {
 *     branch_code, branch_name,
 *     open_pcs, close_pcs,
 *     open_net_weight, close_net_weight,
 *     recon_status: 'OK' | 'WARN' | 'FAIL' | 'SKIP_STALE',
 *     categories: [{ main_category, open_pcs, close_pcs,
 *                    new_arrival_pcs, transfer_in_pcs, customer_return_pcs,
 *                    sale_pcs, transfer_out_pcs, unknown_out_pcs,
 *                    open_net_weight, close_net_weight,
 *                    open_dmd_weight, close_dmd_weight, ... }]
 *   }
 *   isOpen: boolean
 *   onToggle: () => void
 *
 * Collapsed: badge (branch_code) + name + open→close pcs + close gram
 * weight + recon pill + chevron.
 * Expanded: LedgerCategoryGrid for the 4 category buckets.
 *
 * Mirrors SalesShowroomCadenceRow in SalesDashboard.jsx so a CEO who
 * has internalised the Sales pulse pattern reads this with zero new
 * vocabulary. */
const LedgerBranchRow = ({ row, isOpen, onToggle }) => {
    const code     = String(row?.branch_code || '').trim() || '—';
    const name     = String(row?.branch_name || code);
    const detailId = `ledger-row-${code}-detail`;
    const openPcs  = Number(row?.open_pcs)  || 0;
    const closePcs = Number(row?.close_pcs) || 0;
    const closeWt  = Number(row?.close_net_weight) || 0;

    return (
        <motion.article
            className={`ledger-row${isOpen ? ' is-open' : ''}`}
            variants={STAGGER_ITEM_VARIANTS}
            role="listitem"
        >
            <AppButton variant="ghost" size="sm" contentLayout="grid"
                type="button"
                className="ledger-row__head"
                onClick={onToggle}
                aria-expanded={isOpen}
                aria-controls={detailId}
            >
                <span className="ledger-row__code">{code}</span>
                <span className="ledger-row__main">
                    <strong title={name}>{name}</strong>
                    <span>
                        Open {fmtN(openPcs)} → Close {fmtN(closePcs)} pcs · {fmtWt(closeWt) == null
                            ? 'weight not reported'
                            : `${fmtWt(closeWt)} g`}
                    </span>
                </span>
                <span className="ledger-row__recon">
                    <ReconPill status={row?.recon_status} />
                </span>
                <span className="ledger-row__chev" aria-hidden>
                    <IconChevD size={16} />
                </span>
            </AppButton>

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
