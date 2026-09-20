import { useId, useState } from 'react';
import { IconChevD, IconChevR, IconInfo, IconRefresh } from '../ui/Icons.jsx';
import { AppButton } from './AppButton.jsx';
import './section-card.css';

/* SectionCard — THE collapsible section wrapper for every report page.
 * One component everywhere ⇒ headers, padding and rhythm are identical
 * by construction (owner mandate). Paginated lists use the footer slot.
 *
 * Props: id (aria), title, sub (small uppercase note), subTone (the sub's
 * colour, below), right (header actions only), footer (attached content below
 * the body), defaultOpen, ariaLabel, children, plus the section-state props
 * below.
 *
 * Sub tone (owner decision OQ-18, D-Calling-workspace-deskto-9): a sub is
 * muted grey by default. subTone="provenance" turns it ice-blue
 * (--color-provenance), for a sub that states where the figures come from or
 * when they are from — the access scope ("Within your access · India time"),
 * the business date, a source or an as-of stamp. A sub that describes ordering
 * or a rule ("Newest first · earlier remarks stay") stays muted. Any other
 * value is ignored, so a typo never paints a sub an unintended colour.
 *
 * Open state: uncontrolled by default — `defaultOpen` sets the first state
 * and the header toggle flips it. Pass `open` (boolean) to control it: the
 * card then shows exactly `open`, and the toggle calls onOpenChange(!open)
 * instead of changing anything itself, so a page can open a section from
 * elsewhere (e.g. to focus a field inside it). `toggleRef` still reaches the
 * header toggle button for focus.
 *
 * Accessible name: ariaLabel wins; a string title is used as-is. A JSX title
 * (for example an icon plus text) is never stringified into aria-label, which
 * would name the region "[object Object]"; the region is labelled by the
 * rendered title text instead.
 *
 * Heading (accordion pattern): the header toggle sits inside an <h2
 * className="sov-card__heading"> (headingLevel 1-6 changes the level), so
 * screen-reader heading navigation reaches every section. The toggle keeps
 * aria-expanded and aria-controls; it is named by the title alone
 * (aria-labelledby) and described by the sub note (aria-describedby), so its
 * name never runs the title into the sub text.
 *
 * Section states (owner decision OQ-18: sections load independently). Each
 * card owns its loading, error, empty and stale state, so one slow or failed
 * section never blanks its siblings. The header (title, sub, right tools)
 * stays visible in every state; only the body changes. Precedence:
 *   error    — the load failed and there is nothing to show. A danger-toned
 *              role="alert" block with errorTitle, errorMessage (or a string
 *              error) and a "Try again" AppButton calling onRetry. It never
 *              looks like the empty state.
 *   loading  — first load, no data yet. A layout-matched skeleton: the
 *              `skeleton` node when given, else `skeletonRows` placeholder
 *              lines. The card sets aria-busy.
 *   empty    — loaded with nothing to show. A quiet role="status" block with
 *              emptyTitle, emptyMessage and an optional emptyAction.
 *   content  — children. With backgroundError, a role="status" note above
 *              the content says the refresh failed and when the shown data is
 *              from (updatedAt, shown as HH:MM IST), with "Try again"; the
 *              content stays visible. backgroundErrorMessage replaces the copy.
 * The props line up with useApiQuery:
 *   loading={q.loading} error={q.error} backgroundError={q.backgroundError}
 *   updatedAt={q.updatedAt} onRetry={q.refetch} retrying={q.isFetching}
 */
const isTextTitle = (title) => typeof title === 'string' || typeof title === 'number';
const hasNode = (node) => node !== undefined && node !== null && node !== false && node !== '';
const textOr = (value, fallback) => (typeof value === 'string' && value.trim() ? value : fallback);
const istTime = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata' });
const formatIstTime = (at) => {
    if (at === undefined || at === null || at === '') return '';
    const date = at instanceof Date ? at : new Date(at);
    return Number.isFinite(date.getTime()) ? `${istTime.format(date)} IST` : '';
};
const clampRows = (rows) => Math.min(20, Math.max(1, Math.trunc(Number(rows)) || 3));
/* The sub tones the card knows. Anything else keeps the muted default. */
const SUB_TONES = Object.freeze(['provenance']);
const subClass = (tone) => (SUB_TONES.includes(tone) ? `sov-card__sub sov-card__sub--${tone}` : 'sov-card__sub');
const headingTag = (level) => {
    const value = Math.trunc(Number(level));
    return value >= 1 && value <= 6 ? `h${value}` : 'h2';
};
export const SectionCard = ({
    id,
    title,
    sub,
    subTone,
    right,
    footer,
    defaultOpen = true,
    open: controlledOpen,
    onOpenChange,
    toggleRef,
    ariaLabel,
    headingLevel = 2,
    loading = false,
    skeleton,
    skeletonRows = 3,
    error,
    errorTitle = 'Could not load this section',
    errorMessage,
    onRetry,
    retryLabel = 'Try again',
    retrying = false,
    empty = false,
    emptyTitle = 'Nothing to show',
    emptyMessage,
    emptyAction,
    backgroundError,
    backgroundErrorMessage,
    updatedAt,
    children,
}) => {
    const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
    const controlled = controlledOpen !== undefined;
    const open = controlled ? Boolean(controlledOpen) : uncontrolledOpen;
    const toggle = () => {
        if (controlled) onOpenChange?.(!open);
        else setUncontrolledOpen((current) => !current);
    };
    const baseId = useId();
    const titleId = `${baseId}-section-title`;
    const subId = `${baseId}-section-sub`;
    const Heading = headingTag(headingLevel);
    const label = ariaLabel ?? (isTextTitle(title) ? String(title) : undefined);
    const hasTitle = hasNode(title);
    const failed = Boolean(error);
    const showSkeleton = !failed && Boolean(loading);
    const showEmpty = !failed && !showSkeleton && Boolean(empty);

    const retryButton = (variant) => (onRetry ? (
        <AppButton
            variant={variant}
            size="sm"
            className="sov-card__retry"
            icon={<IconRefresh size={13} />}
            loading={Boolean(retrying)}
            onClick={() => onRetry()}
        >
            {retryLabel}
        </AppButton>
    ) : null);

    let body;
    if (failed) {
        body = (
            <div className="sov-card__state sov-card__state--error" role="alert">
                <span className="sov-card__state-icon" aria-hidden><IconInfo size={16} /></span>
                <div className="sov-card__state-copy">
                    <strong>{errorTitle}</strong>
                    <span>{textOr(errorMessage, textOr(error, 'Try again. If this keeps happening, contact support.'))}</span>
                </div>
                {retryButton('secondary')}
            </div>
        );
    } else if (showSkeleton) {
        body = (
            <div className="sov-card__state sov-card__state--loading">
                <span className="sr-only">Loading</span>
                {hasNode(skeleton)
                    ? <div className="sov-card__skeleton" aria-hidden>{skeleton}</div>
                    : Array.from({ length: clampRows(skeletonRows) }, (_, index) => (
                        <span className="sov-card__sk-line" key={index} aria-hidden />
                    ))}
            </div>
        );
    } else if (showEmpty) {
        body = (
            <div className="sov-card__state sov-card__state--empty" role="status">
                <div className="sov-card__state-copy">
                    <strong>{emptyTitle}</strong>
                    {hasNode(emptyMessage) && <span>{emptyMessage}</span>}
                </div>
                {emptyAction}
            </div>
        );
    } else {
        const shownAt = formatIstTime(updatedAt);
        body = (
            <>
                {backgroundError && (
                    <div className="sov-card__stale" role="status">
                        <span>{textOr(backgroundErrorMessage, shownAt
                            ? `Refresh failed · showing data from ${shownAt}`
                            : 'Refresh failed · showing the last loaded data')}</span>
                        {retryButton('ghost')}
                    </div>
                )}
                {children}
            </>
        );
    }

    return (
        <section
            className={[
                'sov-card',
                open ? '' : 'is-closed',
                footer ? 'has-footer' : '',
                showSkeleton ? 'is-loading' : '',
                failed ? 'has-error' : '',
            ].filter(Boolean).join(' ')}
            aria-label={label}
            aria-labelledby={label === undefined && hasTitle ? titleId : undefined}
            aria-busy={showSkeleton || undefined}
        >
            <header className="sov-card__head">
                <Heading className="sov-card__heading">
                    <button
                        ref={toggleRef}
                        type="button"
                        className="sov-card__toggle"
                        onClick={toggle}
                        aria-expanded={open}
                        aria-controls={id}
                        aria-labelledby={hasTitle ? titleId : undefined}
                        aria-describedby={sub ? subId : undefined}
                    >
                        <span className="sov-card__chev">{open ? <IconChevD size={14} /> : <IconChevR size={14} />}</span>
                        <span className="sov-card__title" id={titleId}>{title}</span>
                        {sub && <span className={subClass(subTone)} id={subId}>{sub}</span>}
                    </button>
                </Heading>
                {right && <div className="sov-card__right">{right}</div>}
            </header>
            {open && (
                <>
                    <div className="sov-card__body" id={id}>{body}</div>
                    {footer && <div className="sov-card__footer">{footer}</div>}
                </>
            )}
        </section>
    );
};

export default SectionCard;
