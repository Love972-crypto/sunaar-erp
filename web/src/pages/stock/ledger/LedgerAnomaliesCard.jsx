import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';

import { IconChevD, IconInfo } from '../../../components/ui/Icons.jsx';
import { AppButton } from '../../../components/shared/AppButton.jsx';
import { DisclosureButton } from '../../../components/shared/DisclosureButton.jsx';
import { api } from '../../../api/client.js';
import { compactRs, fullN, fullRs, prettyDate } from '../../../utils/numberFormat.js';

/* A count is known only when the ledger reported a finite number. The
 * clean state needs every count explicitly reported as zero; an absent
 * count makes the check unavailable, never clean (UIA-07). */
const known = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

const REVIEW_ERROR = 'Could not mark reviewed. Try again.';

/* Inline warning icon — Icons.jsx has no IconWarning yet and adding a
 * token-system icon is a design-system change. We render a self-contained
 * SVG using currentColor so it inherits the card's tone. */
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

const AnomalyRow = ({ item, ledgerDate, kind }) => {
    const [busy, setBusy] = useState(false);
    const [reviewed, setReviewed] = useState(false);
    const [error, setError] = useState('');
    const pending = useRef(false);

    const markReviewed = useCallback(async () => {
        if (pending.current) return;
        pending.current = true;
        setBusy(true);
        setError('');
        try {
            await api.post('/stock/daily-ledger/anomaly-review', {
                ledger_date: ledgerDate,
                _tag_id: item.tag_id,
                event_type: kind,
            });
            setReviewed(true);
        } catch {
            // The row stays listed; the next ledger refresh re-lists it too.
            setError(REVIEW_ERROR);
        } finally {
            pending.current = false;
            setBusy(false);
        }
    }, [item, ledgerDate, kind]);

    return (
        <li className={`ledger-anomalies-row${reviewed ? ' is-reviewed' : ''}`}>
            <div className="ledger-anomalies-row__id">
                <span className="ledger-anomalies-row__tag">{item.tag_id || '—'}</span>
                {item.branch_name && (
                    <span className="ledger-anomalies-row__branch">{item.branch_name}</span>
                )}
            </div>
            <div className="ledger-anomalies-row__value" title={known(item.value) ? fullRs(item.value) : undefined}>
                {known(item.value) ? compactRs(item.value) : '—'}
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
                {error && (
                    <span role="alert" className="ledger-anomalies-row__error">{error}</span>
                )}
            </div>
        </li>
    );
};

const SectionList = ({ title, hint, items, count, ledgerDate, kind }) => {
    if (!items || items.length === 0) return null;
    const shownOf = known(count) && Number(count) > items.length
        ? `Showing the top ${fullN(items.length)} of ${fullN(count)} by value.`
        : null;

    return (
        <section className="ledger-anomalies-section">
            <header className="ledger-anomalies-section__head">
                <h4>{title}</h4>
                {hint && <p>{hint}</p>}
            </header>
            <ul className="ledger-anomalies-list">
                {items.map((it) => (
                    <AnomalyRow
                        key={`${kind}-${it.tag_id || it.id}`}
                        item={it}
                        ledgerDate={ledgerDate}
                        kind={kind}
                    />
                ))}
            </ul>
            {shownOf && <p className="ledger-anomalies-section__more">{shownOf}</p>}
        </section>
    );
};

/* anomalies shape (from GET /api/stock/daily-ledger):
 * {
 *   unknown_out_pcs, unknown_out_weight,
 *   same_day_churn_pcs, same_day_churn_value,
 *   orphan_sale_pcs,
 *   recon_failures_count,
 *   arrival_verification_conflicts,   // null while receipt verification is unavailable
 *   unknown_out_items?:    [{ tag_id, branch_name, value, ... }],   // top 20 by value
 *   same_day_churn_items?: [...],
 *   orphan_sale_items?:    [...],
 * }
 *
 * States:
 *   has issues   — any reported count above zero; expandable.
 *   clean        — all four counts explicitly reported as zero.
 *   unavailable  — any of the four counts absent; neutral, never "clean". */
export const LedgerAnomaliesCard = ({ anomalies, ledgerDate, className = '', busy = false }) => {
    const safe = anomalies || {};
    const counts = {
        unknown: safe.unknown_out_pcs,
        sameDay: safe.same_day_churn_pcs,
        orphan:  safe.orphan_sale_pcs,
        recon:   safe.recon_failures_count,
    };
    const value = (v) => (known(v) ? Number(v) : 0);
    const checkAvailable = Object.values(counts).every(known);
    const conflicts = value(safe.arrival_verification_conflicts);
    const issueTotal = value(counts.unknown) + value(counts.sameDay) + value(counts.orphan) + value(counts.recon) + conflicts;
    const hasIssues = checkAvailable && issueTotal > 0;
    const dateLabel = prettyDate(ledgerDate);

    const [open, setOpen] = useState(false);

    /* If a new ledgerDate arrives, collapse back. Avoids a stale "open
     * sections from a previous day still showing this day's headline". */
    useEffect(() => { setOpen(false); }, [ledgerDate]);

    const issueParts = [
        `${fullN(value(counts.unknown))} unexplained out`,
        `${fullN(value(counts.sameDay))} same-day churn`,
        `${fullN(value(counts.orphan))} orphan sales`,
        `${fullN(value(counts.recon))} recon failures`,
    ];
    if (conflicts > 0) issueParts.push(`${fullN(conflicts)} receipt mismatches`);

    const reportedParts = [
        known(counts.unknown) && Number(counts.unknown) > 0 && `${fullN(counts.unknown)} unexplained out`,
        known(counts.sameDay) && Number(counts.sameDay) > 0 && `${fullN(counts.sameDay)} same-day churn`,
        known(counts.orphan) && Number(counts.orphan) > 0 && `${fullN(counts.orphan)} orphan sales`,
        known(counts.recon) && Number(counts.recon) > 0 && `${fullN(counts.recon)} recon failures`,
    ].filter(Boolean);

    const summary = !checkAvailable
        ? `Anomaly check unavailable for ${dateLabel}${reportedParts.length ? ` · reported so far: ${reportedParts.join(' · ')}` : ''}`
        : hasIssues
            ? `Anomalies · ${dateLabel}: ${issueParts.join(' · ')}`
            : `Anomalies · ${dateLabel}: none. All movements reconciled cleanly.`;

    const stateClass = !checkAvailable ? ' is-unavailable' : hasIssues ? ' has-issues' : ' is-clean';

    return (
        <article
            className={`ledger-anomalies-card${open ? ' is-open' : ''}${stateClass}${className ? ` ${className}` : ''}`}
            aria-busy={busy || undefined}
        >
            <DisclosureButton
                className="ledger-anomalies-card__head"
                onClick={() => setOpen((o) => (hasIssues ? !o : false))}
                expanded={hasIssues ? open : undefined}
                controls={hasIssues ? 'ledger-anomalies-body' : undefined}
                disabled={!hasIssues}
            >
                <span className="ledger-anomalies-card__icon" aria-hidden>
                    {!checkAvailable ? <IconInfo size={18} /> : hasIssues ? <WarnGlyph size={18} /> : <CheckGlyph size={18} />}
                </span>
                <span className="ledger-anomalies-card__summary">{summary}</span>
                {hasIssues && (
                    <span className="ledger-anomalies-card__chev" aria-hidden>
                        <IconChevD size={14} />
                    </span>
                )}
            </DisclosureButton>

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
                                title="Unexplained out (adjustment candidates)"
                                hint={`Tags that left stock without a sale, transfer, or return event. ${fullN(value(counts.unknown))} pcs.`}
                                items={safe.unknown_out_items}
                                count={counts.unknown}
                                ledgerDate={ledgerDate}
                                kind="unknown_out"
                            />
                            <SectionList
                                title="Same-day churn"
                                hint={`Tags that arrived and exited the same day. ${fullN(value(counts.sameDay))} pcs.`}
                                items={safe.same_day_churn_items}
                                count={counts.sameDay}
                                ledgerDate={ledgerDate}
                                kind="same_day_churn"
                            />
                            <SectionList
                                title="Orphan sales"
                                hint={`Sale rows with no matching stock-out movement. ${fullN(value(counts.orphan))} pcs.`}
                                items={safe.orphan_sale_items}
                                count={counts.orphan}
                                ledgerDate={ledgerDate}
                                kind="orphan_sale"
                            />
                            {conflicts > 0 && (
                                <p className="ledger-anomalies-card__hint">
                                    {fullN(conflicts)} showroom-category {conflicts === 1 ? 'cell reports' : 'cells report'} more
                                    verified receipts than snapshot arrivals. Check those receipts against the stock snapshot.
                                </p>
                            )}
                            {value(counts.recon) > 0
                                && !safe.unknown_out_items?.length
                                && !safe.same_day_churn_items?.length
                                && !safe.orphan_sale_items?.length && (
                                    <p className="ledger-anomalies-card__hint">
                                        {fullN(value(counts.recon))} reconciliation failure
                                        {value(counts.recon) === 1 ? '' : 's'} flagged. Detail rows are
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
