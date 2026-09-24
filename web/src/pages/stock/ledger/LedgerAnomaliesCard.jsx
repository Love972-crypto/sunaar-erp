/* Ledger anomalies — Anvatrix Banner + RecordList. Same review API. */
import { useCallback, useMemo, useRef, useState } from 'react';

import { api } from '../../../api/client.js';
import { Button } from '../../../anvatrix/Button.jsx';
import { Banner, RecordList } from '../../../anvatrix/Data.jsx';
import { MISSING, formatMoney } from '../../../anvatrix/format.js';
import { fullN, prettyDate } from '../../../utils/numberFormat.js';

const known = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const REVIEW_ERROR = 'Could not mark reviewed. Try again.';

function AnomalyActions({ item, ledgerDate, kind }) {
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
            setError(REVIEW_ERROR);
        } finally {
            pending.current = false;
            setBusy(false);
        }
    }, [item, ledgerDate, kind]);

    if (reviewed) {
        return <span className="ax-muted">Reviewed</span>;
    }
    return (
        <div className="ax-inline-actions">
            <Button label={busy ? 'Saving…' : 'Mark reviewed'} variant="secondary" disabled={busy} onClick={markReviewed} />
            {error ? <span className="ax-field-error" role="alert">{error}</span> : null}
        </div>
    );
}

function itemsFor(kind, rows, ledgerDate) {
    return (rows || []).map((it) => ({
        id: `${kind}-${it.tag_id || it.id}`,
        title: String(it.tag_id || MISSING.noData),
        meta: it.branch_name || MISSING.noData,
        figure: known(it.value) ? formatMoney(it.value) : MISSING.noData,
        facts: [
            { k: 'Tag', v: String(it.tag_id || MISSING.noData) },
            { k: 'Showroom', v: it.branch_name || MISSING.noData },
            { k: 'Value', v: known(it.value) ? formatMoney(it.value) : MISSING.noData },
        ],
        actions: <AnomalyActions item={it} ledgerDate={ledgerDate} kind={kind} />,
    }));
}

export const LedgerAnomaliesCard = ({ anomalies, ledgerDate, className = '', busy = false }) => {
    const safe = anomalies || {};
    const counts = {
        unknown: safe.unknown_out_pcs,
        sameDay: safe.same_day_churn_pcs,
        orphan: safe.orphan_sale_pcs,
        recon: safe.recon_failures_count,
    };
    const asNum = (v) => (known(v) ? Number(v) : 0);
    const checkAvailable = Object.values(counts).every(known);
    const conflicts = asNum(safe.arrival_verification_conflicts);
    const issueTotal = asNum(counts.unknown) + asNum(counts.sameDay) + asNum(counts.orphan) + asNum(counts.recon) + conflicts;
    const hasIssues = checkAvailable && issueTotal > 0;
    const dateLabel = prettyDate(ledgerDate);

    const sections = useMemo(() => {
        const out = [];
        if (safe.unknown_out_items?.length) {
            out.push({
                key: 'unknown_out',
                title: 'Unexplained out (adjustment candidates)',
                body: `Tags that left stock without a sale, transfer, or return. ${fullN(asNum(counts.unknown))} pcs.`,
                items: itemsFor('unknown_out', safe.unknown_out_items, ledgerDate),
                more: known(counts.unknown) && Number(counts.unknown) > safe.unknown_out_items.length
                    ? `Showing the top ${fullN(safe.unknown_out_items.length)} of ${fullN(counts.unknown)} by value.`
                    : null,
            });
        }
        if (safe.same_day_churn_items?.length) {
            out.push({
                key: 'same_day_churn',
                title: 'Same-day churn',
                body: `Tags that arrived and exited the same day. ${fullN(asNum(counts.sameDay))} pcs.`,
                items: itemsFor('same_day_churn', safe.same_day_churn_items, ledgerDate),
                more: known(counts.sameDay) && Number(counts.sameDay) > safe.same_day_churn_items.length
                    ? `Showing the top ${fullN(safe.same_day_churn_items.length)} of ${fullN(counts.sameDay)} by value.`
                    : null,
            });
        }
        if (safe.orphan_sale_items?.length) {
            out.push({
                key: 'orphan_sale',
                title: 'Orphan sales',
                body: `Sale rows with no matching stock-out movement. ${fullN(asNum(counts.orphan))} pcs.`,
                items: itemsFor('orphan_sale', safe.orphan_sale_items, ledgerDate),
                more: known(counts.orphan) && Number(counts.orphan) > safe.orphan_sale_items.length
                    ? `Showing the top ${fullN(safe.orphan_sale_items.length)} of ${fullN(counts.orphan)} by value.`
                    : null,
            });
        }
        return out;
    }, [safe, counts.unknown, counts.sameDay, counts.orphan, ledgerDate]);

    const reportedParts = [
        known(counts.unknown) && Number(counts.unknown) > 0 && `${fullN(counts.unknown)} unexplained out`,
        known(counts.sameDay) && Number(counts.sameDay) > 0 && `${fullN(counts.sameDay)} same-day churn`,
        known(counts.orphan) && Number(counts.orphan) > 0 && `${fullN(counts.orphan)} orphan sales`,
        known(counts.recon) && Number(counts.recon) > 0 && `${fullN(counts.recon)} recon failures`,
    ].filter(Boolean);

    const issueParts = [
        `${fullN(asNum(counts.unknown))} unexplained out`,
        `${fullN(asNum(counts.sameDay))} same-day churn`,
        `${fullN(asNum(counts.orphan))} orphan sales`,
        `${fullN(asNum(counts.recon))} recon failures`,
    ];
    if (conflicts > 0) issueParts.push(`${fullN(conflicts)} receipt mismatches`);

    const title = !checkAvailable
        ? `Anomaly check unavailable for ${dateLabel}`
        : hasIssues
            ? `Anomalies · ${dateLabel}`
            : `Anomalies · ${dateLabel}: none`;
    const body = !checkAvailable
        ? (reportedParts.length ? `Reported so far: ${reportedParts.join(' · ')}` : 'Some anomaly counts were not reported for this date.')
        : hasIssues
            ? issueParts.join(' · ')
            : 'All movements reconciled cleanly.';

    return (
        <section className={`ax-section${className ? ` ${className}` : ''}`} aria-busy={busy || undefined}>
            <Banner
                tone={!checkAvailable ? 'info' : hasIssues ? 'warning' : 'success'}
                title={title}
                body={body}
            />
            {hasIssues ? (
                <>
                    {sections.map((section) => (
                        <div key={section.key} style={{ marginTop: 'var(--space-3)' }}>
                            <h3 className="ax-section-title">{section.title}</h3>
                            <p className="ax-section-sub">{section.body}</p>
                            <RecordList items={section.items} empty="No detail rows" />
                            {section.more ? <p className="ax-muted" style={{ marginTop: 'var(--space-2)' }}>{section.more}</p> : null}
                        </div>
                    ))}
                    {conflicts > 0 ? (
                        <p className="ax-muted" style={{ marginTop: 'var(--space-3)' }}>
                            {fullN(conflicts)} showroom-category {conflicts === 1 ? 'cell reports' : 'cells report'} more
                            verified receipts than snapshot arrivals. Check those receipts against the stock snapshot.
                        </p>
                    ) : null}
                    {asNum(counts.recon) > 0
                        && !safe.unknown_out_items?.length
                        && !safe.same_day_churn_items?.length
                        && !safe.orphan_sale_items?.length ? (
                        <p className="ax-muted" style={{ marginTop: 'var(--space-3)' }}>
                            {fullN(asNum(counts.recon))} reconciliation failure
                            {asNum(counts.recon) === 1 ? '' : 's'} flagged. Detail rows are unavailable for this date.
                        </p>
                    ) : null}
                </>
            ) : null}
        </section>
    );
};

export default LedgerAnomaliesCard;
