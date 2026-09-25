import { useId, useState } from 'react';
import { Badge, Button } from './Button.jsx';
import { PAGINATION_PAGE_SIZE } from '../constants/pagination.js';
import { Icon } from './icons.jsx';

/* A date such as 01-Aug-2026 (or 31-Jul) never breaks at its hyphens: in a
   half-width phone tile a caption used to read "01-Sep-2026 – 01-" over
   "Sep-2026", and a phone banner "sent sales in 01-" over "Aug-2026". A
   list card's meta ("Trading since 01-Jan-" over "2024") and a Section's
   subtitle (Chrome.jsx) keep their dates whole the same way. The text is
   unchanged; only its break points are. */
const DATE_TOKEN = /(\d{1,2}-[A-Z][a-z]{2}(?:-\d{4})?)/;
export function keepDates(text) {
    if (typeof text !== 'string' || !DATE_TOKEN.test(text)) return text;
    return text.split(DATE_TOKEN).map((part, index) => (
        index % 2 ? <span key={index} style={{ whiteSpace: 'nowrap' }}>{part}</span> : part
    ));
}

/* The exact figure behind a compact one (₹1.2L → "₹1,23,456"). Pages pass it
   already formatted; nothing here formats or invents a number. Empty means
   there is none to show, and a 0 the page passes is still shown. */
const hasExact = (exact) => exact != null && exact !== '' && exact !== false;

/* `exact` puts the exact figure in the value's hover title (attribute only:
   the tile looks the same). It is dropped while `missing` is shown, so a
   "Loading" or "No data" tile never carries a number. */
export function Stat({ label, value, caption, missing, subTone, exact }) {
    return (
        <div className="ax-stat">
            <div className="ax-stat-eyebrow">{label}</div>
            <div
                className={missing ? 'ax-stat-value ax-stat-missing' : 'ax-stat-value'}
                title={!missing && value != null && hasExact(exact) ? String(exact) : undefined}
            >{missing || value}</div>
            {caption ? (
                <div className={subTone === 'provenance' ? 'ax-stat-foot ax-stat-foot--provenance' : 'ax-stat-foot'}>
                    <span>{keepDates(caption)}</span>
                </div>
            ) : null}
        </div>
    );
}

export function RecordList({ items, empty, onOpenChange, openId: controlledOpenId }) {
    const [internalOpenId, setInternalOpenId] = useState(null);
    const openId = controlledOpenId !== undefined ? controlledOpenId : internalOpenId;
    /* Each row head is a disclosure: it says whether it is open
       (aria-expanded) and which region it opens (aria-controls → the row
       body, which is always in the document, collapsed by CSS). */
    const listId = useId();
    if (!items.length && empty) {
        return (
            <div className="ax-list">
                <div className="ax-list-card ax-list-empty">
                    {typeof empty === 'string' ? <EmptyState title={empty} /> : empty}
                </div>
            </div>
        );
    }
    return (
        <div className="ax-list">
            {items.map((item, index) => {
                const open = openId === item.id;
                const bodyId = `${listId}-body-${index}`;
                /* item.exact: the exact figure behind a compact `figure`. It is
                   the figure's hover title and, since a phone has no hover, the
                   first fact of the opened card, keyed by item.exactLabel
                   ('Exact value' by default; false keeps it hover-only). No
                   figure, no exact. */
                const exact = item.figure && hasExact(item.exact) ? String(item.exact) : null;
                const exactFact = exact && item.exactLabel !== false ? (item.exactLabel || 'Exact value') : null;
                return (
                    <div key={item.id} className="ax-list-card" data-open={open} data-selected={item.selected || undefined}>
                        <button
                            type="button"
                            className="ax-list-head"
                            aria-expanded={open}
                            aria-controls={bodyId}
                            onClick={() => {
                                const next = open ? null : item.id;
                                if (controlledOpenId === undefined) setInternalOpenId(next);
                                onOpenChange?.(next, item);
                            }}
                        >
                            <div className="ax-list-main">
                                <span className="ax-list-title">{item.title}</span>
                                {item.meta ? <span className="ax-list-meta">{keepDates(item.meta)}</span> : null}
                            </div>
                            <div className="ax-list-aside">
                                {item.figure ? <span className="ax-list-figure" title={exact ?? undefined}>{item.figure}</span> : null}
                                {item.badge ? <Badge label={item.badge.label} tone={item.badge.tone} /> : null}
                            </div>
                            <span className="ax-list-caret"><Icon name="chevronRight" size={18} /></span>
                        </button>
                        <div className="ax-list-body" id={bodyId}>
                            <div className="ax-list-body-clip">
                                {item.facts?.length || exactFact ? (
                                    <div className="ax-list-facts">
                                        {exactFact ? (
                                            <div data-exact="">
                                                <div className="ax-list-fact-k">{exactFact}</div>
                                                <div className="ax-list-fact-v">{exact}</div>
                                            </div>
                                        ) : null}
                                        {(item.facts || []).map((fact) => (
                                            <div key={fact.k}>
                                                <div className="ax-list-fact-k">{fact.k}</div>
                                                <div className="ax-list-fact-v">{fact.v}</div>
                                            </div>
                                        ))}
                                    </div>
                                ) : null}
                                {item.detail ? <div className="ax-list-detail">{item.detail}</div> : null}
                                {item.actions ? <div className="ax-list-actions">{item.actions}</div> : null}
                            </div>
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

export function Pager({ page, pages, records, recordLabel = 'Records', onGo }) {
    const atStart = page <= 1;
    const atEnd = page >= pages;
    const go = (target) => {
        if (target < 1 || target > pages || target === page) return;
        onGo?.(target);
    };
    return (
        <nav className="ax-pager" aria-label="Pagination">
            <div className="ax-pager-stats">
                <span>Total pages: </span><b>{pages}</b>
                <span className="ax-pager-sep">|</span>
                <span>{recordLabel}: </span><b>{records}</b>
                <span className="ax-pager-sep">|</span>
                <span className="ax-pager-size">{PAGINATION_PAGE_SIZE} per page</span>
            </div>
            <span className="ax-pager-spacer" />
            <div className="ax-pager-nav">
                <button type="button" className="ax-pager-step" aria-label="First page" disabled={atStart} onClick={() => go(1)}>
                    <Icon name="chevronFirst" size={18} />
                </button>
                <button type="button" className="ax-pager-step" aria-label="Previous page" disabled={atStart} onClick={() => go(page - 1)}>
                    <Icon name="chevronLeft" size={18} />
                </button>
                <span className="ax-pager-page" aria-live="polite"><span>Page</span><b>{page}</b></span>
                <button type="button" className="ax-pager-step" aria-label="Next page" disabled={atEnd} onClick={() => go(page + 1)}>
                    <Icon name="chevronRight" size={18} />
                </button>
                <button type="button" className="ax-pager-step" aria-label="Last page" disabled={atEnd} onClick={() => go(pages)}>
                    <Icon name="chevronLast" size={18} />
                </button>
            </div>
        </nav>
    );
}

export function EmptyState({ title, body, action }) {
    return (
        <div className="ax-empty">
            <div className="ax-empty-art"><Icon name="inbox" size={40} /></div>
            <h3 className="ax-empty-title">{title}</h3>
            {body ? <p className="ax-empty-body">{body}</p> : null}
            {action ? <div className="ax-empty-actions">{action}</div> : null}
        </div>
    );
}

export function SkeletonRows({ count = 3 }) {
    return (
        <div className="ax-skel-group" aria-hidden="true">
            {Array.from({ length: count }, (_, index) => (
                <div className="ax-skel-row" key={index}>
                    <span className="ax-skel ax-skel-circle" style={{ width: 32, height: 32, flex: 'none' }} />
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <span className="ax-skel" style={{ height: 14, width: `${54 - index * 6}%` }} />
                        <span className="ax-skel" style={{ height: 12, width: `${34 - index * 4}%` }} />
                    </div>
                </div>
            ))}
        </div>
    );
}

/* A banner's icon says what its tone says: only a success banner wears the
   check. An error must never carry a success tick (the owner saw a green tick
   on the red "Could not load receipts" banner); danger is a cross, warning a
   warning triangle, anything else the info mark. */
export const BANNER_ICONS = Object.freeze({ success: 'check', danger: 'close', warning: 'warning' });
export const bannerIcon = (tone) => BANNER_ICONS[tone] || 'info';

export function Banner({ title, body, tone = 'info', onDismiss, action }) {
    return (
        <div className={`ax-banner ax-banner-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
            <div className="ax-banner-icon"><Icon name={bannerIcon(tone)} size={20} /></div>
            <div className="ax-banner-main">
                <div className="ax-banner-title">{title}</div>
                {body ? <div className="ax-banner-body">{keepDates(body)}</div> : null}
                {action ? <div className="ax-banner-actions" style={{ marginTop: 'var(--space-2)' }}>{action}</div> : null}
            </div>
            {onDismiss ? <Button label="Dismiss" variant="ghost" size="sm" onClick={onDismiss} /> : null}
        </div>
    );
}
