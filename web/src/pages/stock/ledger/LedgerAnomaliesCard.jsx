import { useEffect, useState, useCallback } from 'react';
import { AnimatePresence, motion } from 'framer-motion';

import { IconChevD } from '../../../components/ui/Icons.jsx';
import { AppButton } from '../../../components/shared/AppButton.jsx';
import { api } from '../../../api/client.js';
import { compactRs, fullN, fullRs } from '../../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../../utils/errorText.js';

/* Inline warning icon — Icons.jsx has no IconWarning yet and adding a
 * token-system icon is a design-system change. We render a self-contained
 * SVG using currentColor so it inherits the card's tone (danger when
 * has-issues, success when clean). */
const WarnGlyph = ({ size = 16 }) => (
    <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
    >
        <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
);

const CheckGlyph = ({ size = 16 }) => (
    <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
    >
        <path d="M20 6 9 17l-5-5" />
    </svg>
);

const SectionList = ({ title, hint, items, ledgerDate, kind, onReviewed }) => {
    if (!items || items.length === 0) return null;

    return (
        <section className="ledger-anomalies-section">
            <header className="ledger-anomalies-section__head">
                <h4>{title}</h4>
                {hint && <p>{hint}</p>}
            </header>
            <ul className="ledger-anomalies-list">
                {items.slice(0, 20).map((it) => (
                    <AnomalyRow
                        key={`${kind}-${it.tag_id || it.id}`}
                        item={it}
                        ledgerDate={ledgerDate}
                        kind={kind}
                        onReviewed={onReviewed}
                    />
                ))}
            </ul>
            {items.length > 20 && (
                <p className="ledger-anomalies-section__more">
                    +{fullN(items.length - 20)} more not shown
                </p>
            )}
        </section>
    );
};

const AnomalyRow = ({ item, ledgerDate, kind, onReviewed }) => {
    const [busy, setBusy] = useState(false);
    const [reviewed, setReviewed] = useState(false);
    const [reviewError, setReviewError] = useState('');

    const markReviewed = useCallback(async () => {
        setBusy(true);
        setReviewError('');
        try {
            await api.post('/stock/daily-ledger/anomaly-review', {
                ledger_date: ledgerDate,
                _tag_id: item.tag_id,
                event_type: kind,
            });
            setReviewed(true);
            onReviewed?.(item);
        } catch (err) {
            setReviewError(getApiErrorMessage(err, 'Could not mark this anomaly reviewed. Try again.'));
        } finally {
            setBusy(false);
        }
    }, [item, ledgerDate, kind, onReviewed]);

    return (
        <li className={`ledger-anomalies-row${reviewed ? ' is-reviewed' : ''}`}>
            <div className="ledger-anomalies-row__id">
                <span className="ledger-anomalies-row__tag" title={item.tag_id}>{item.tag_id || '—'}</span>
                {item.branch_name && (
                    <span className="ledger-anomalies-row__branch" title={item.branch_name}>{item.branch_name}</span>
                )}
            </div>
            <div className="ledger-anomalies-row__value" title={item.value != null ? fullRs(item.value) : undefined}>
                {item.value != null ? compactRs(item.value) : '—'}
            </div>
            <div className="ledger-anomalies-row__action">
                {reviewed ? (
                    <span className="ledger-anomalies-row__done">Reviewed</span>
                ) : (
                    <AppButton
                        variant="secondary"
                        size="sm"
                        onClick={markReviewed}
                        loading={busy}
                    >
                        Mark Reviewed
                    </AppButton>
                )}
            </div>
            {reviewError && <p className="ledger-anomalies-row__error" role="alert">{reviewError}</p>}
        </li>
    );
};

/* anomalies shape (counts + per-section item arrays expected from the
 * /api/stock/daily-ledger endpoint):
 * {
 *   unknown_out_pcs, unknown_out_weight,
 *   same_day_churn_pcs, same_day_churn_value,
 *   orphan_sale_pcs,
 *   recon_failures_count,
 *   unknown_out_items?:    [{ tag_id, branch_name, value, ... }],
 *   same_day_churn_items?: [...],
 *   orphan_sale_items?:    [...],
 * }
 *
 * When the *_items arrays are missing the counts still render in the
 * collapsed header. The expanded sections simply show nothing for that
 * kind — gracefully degrading instead of throwing. */
export const LedgerAnomaliesCard = ({ anomalies, ledgerDate }) => {
    const safe = anomalies || {};
    const unknownPcs   = Number(safe.unknown_out_pcs    || 0);
    const sameDayPcs   = Number(safe.same_day_churn_pcs || 0);
    const orphanPcs    = Number(safe.orphan_sale_pcs    || 0);
    const reconFails   = Number(safe.recon_failures_count || 0);
    const total        = unknownPcs + sameDayPcs + orphanPcs;
    const hasIssues    = total > 0 || reconFails > 0;

    const [open, setOpen] = useState(false);

    /* If a new ledgerDate arrives, collapse back. Avoids a stale "open
     * sections from a previous day still showing this day's headline". */
    useEffect(() => { setOpen(false); }, [ledgerDate]);

    return (
        <article
            className={
                `ledger-anomalies-card${open ? ' is-open' : ''}${hasIssues ? ' has-issues' : ''}`
            }
        >
            <AppButton variant="ghost" size="sm" contentLayout="grid"
                type="button"
                className="ledger-anomalies-card__head"
                onClick={() => setOpen((o) => (hasIssues ? !o : false))}
                aria-expanded={open}
                aria-controls="ledger-anomalies-body"
                disabled={!hasIssues}
            >
                <span className="ledger-anomalies-card__icon" aria-hidden>
                    {hasIssues ? <WarnGlyph size={18} /> : <CheckGlyph size={18} />}
                </span>
                <span className="ledger-anomalies-card__summary">
                    {hasIssues
                        ? `Today's anomalies: ${fullN(unknownPcs)} unknown · ${fullN(sameDayPcs)} same-day · ${fullN(orphanPcs)} orphan · ${fullN(reconFails)} recon-fail`
                        : 'No anomalies today — all movements reconciled cleanly'}
                </span>
                {hasIssues && (
                    <span className="ledger-anomalies-card__chev" aria-hidden>
                        <IconChevD size={14} />
                    </span>
                )}
            </AppButton>

            <AnimatePresence initial={false}>
                {open && hasIssues && (
                    <motion.div
                        id="ledger-anomalies-body"
                        className="ledger-anomalies-card__body"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
                    >
                        <div className="ledger-anomalies-card__body-inner">
                            <SectionList
                                title="Unknown disappearances"
                                hint={`Tags that left stock without a sale, transfer, or return event. ${fullN(unknownPcs)} pcs.`}
                                items={safe.unknown_out_items}
                                ledgerDate={ledgerDate}
                                kind="unknown_out"
                            />
                            <SectionList
                                title="Same-day churn"
                                hint={`Tags that arrived and exited the same day. ${fullN(sameDayPcs)} pcs.`}
                                items={safe.same_day_churn_items}
                                ledgerDate={ledgerDate}
                                kind="same_day_churn"
                            />
                            <SectionList
                                title="Orphan sales"
                                hint={`Sale rows with no matching stock-out movement. ${fullN(orphanPcs)} pcs.`}
                                items={safe.orphan_sale_items}
                                ledgerDate={ledgerDate}
                                kind="orphan_sale"
                            />
                            {reconFails > 0
                                && !safe.unknown_out_items?.length
                                && !safe.same_day_churn_items?.length
                                && !safe.orphan_sale_items?.length && (
                                    <p className="ledger-anomalies-card__hint">
                                        {fullN(reconFails)} reconciliation failure
                                        {reconFails === 1 ? '' : 's'} flagged. Detail rows are
                                        unavailable for this date.
                                    </p>
                                )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </article>
    );
};

export default LedgerAnomaliesCard;
