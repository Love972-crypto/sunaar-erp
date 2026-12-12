import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button, IconButton } from './Button.jsx';
import { Banner, EmptyState, SkeletonRows, keepDates } from './Data.jsx';
import { SearchField, SelectField, MultiSelect, DateField, TextField, Sheet } from './Fields.jsx';
import { leaveMs, prefersReducedMotion } from './format.js';
import { Icon } from './icons.jsx';
import { useMedia, usePortalNode, useShellPhoneAction, useTheme, PortalContext, ShellPhoneActionContext } from './theme.js';
import { ConfirmDialog } from '../components/ui/ConfirmDialog.jsx';
import { useDialogFocus } from '../hooks/useDialogFocus.js';
import { isAndroidSession } from '../utils/dailySession.js';
import appIconUrl from './brand/app-icon.svg';
import loginLightDesktop from './brand/login_light_desktop.webp';
import loginDarkDesktop from './brand/login_dark_desktop.webp';

/** Theme → desktop sign-in ground (ribbons left, card right). AI has no desktop plate — use dark. */
const FOCUS_GROUNDS = {
    light: loginLightDesktop,
    dark: loginDarkDesktop,
    ai: loginDarkDesktop,
};

export function PageHeader({ title, subtitle, primary, secondary }) {
    /* Below 905px the header's primary slot is hidden (layer.css); the action
       moves to the Shell's phone action bar so phones and tablets keep it. */
    const compact = useMedia('(max-width: 904px)');
    const setPhoneAction = useShellPhoneAction();
    const docked = Boolean(compact && primary && setPhoneAction);
    useLayoutEffect(() => {
        if (!docked) return undefined;
        setPhoneAction(primary);
        return () => setPhoneAction(null);
    }, [docked, primary, setPhoneAction]);
    return (
        <div className="ax-pagehead">
            <div>
                <div className="ax-pagehead-main">
                    <div>
                        <h1 className="ax-pagehead-title">{title}</h1>
                        {subtitle ? <p className="ax-pagehead-sub">{subtitle}</p> : null}
                    </div>
                </div>
            </div>
            {(primary || secondary) ? (
                <div className="ax-pagehead-actions">
                    {secondary}
                    {primary && !docked ? <span className="ax-pagehead-primary">{primary}</span> : null}
                </div>
            ) : null}
        </div>
    );
}

/* Several Tools bars on one phone page each used to portal a Filters FAB to
   the same corner, so only the top one could be tapped. The first mounted bar
   owns the FAB; the others use the bar's own Filters trigger. */
const fabQueue = [];
const fabListeners = new Set();
function useFabOwner() {
    const id = useId();
    const [owner, setOwner] = useState(false);
    useEffect(() => {
        const check = () => setOwner(fabQueue[0] === id);
        fabQueue.push(id);
        fabListeners.add(check);
        fabListeners.forEach((listener) => listener());
        return () => {
            const index = fabQueue.indexOf(id);
            if (index >= 0) fabQueue.splice(index, 1);
            fabListeners.delete(check);
            fabListeners.forEach((listener) => listener());
        };
    }, [id]);
    return owner;
}

export function Tools({
    search,
    onSearch,
    searchPlaceholder,
    searchLabel,
    selects = [],
    filters = [],
    count,
    sort,
    onSort,
    sortOptions = [],
    leading,
    actions,
    phoneActions,
    ariaLabel,
}) {
    const phone = useMedia('(max-width: 599px)');
    const fabOwner = useFabOwner();
    const useFab = phone && fabOwner;
    const portalNode = usePortalNode() || (typeof document !== 'undefined' ? document.body : null);
    const [sheet, setSheet] = useState(false);
    const triggerRef = useRef(null);
    const items = useMemo(() => {
        const fromSelects = selects.map((item) => ({ type: 'select', ...item }));
        return [...fromSelects, ...filters];
    }, [selects, filters]);
    /* The sort select is hidden under 600px with the other tools, so the phone
       Filters sheet carries it too (it is not counted as an active filter). */
    const sheetItems = sortOptions.length
        ? [...items, { type: 'select', key: 'sort', label: 'Sort', value: sort, options: sortOptions, onChange: onSort }]
        : items;
    const useSheetActions = phone && sheetItems.length > 0 && Boolean(phoneActions);
    const active = items.filter((item) => {
        if (item.type === 'multi') return Array.isArray(item.values) && item.values.length > 0;
        if (item.type === 'date' || item.type === 'month') return Boolean(item.value) && item.value !== item.all;
        return item.value && item.value !== item.all && item.value !== '';
    }).length;
    return (
        <div
            className="ax-appbar-wrap ax-appbar-flat"
            role={ariaLabel ? 'group' : undefined}
            aria-label={ariaLabel || undefined}
        >
            <div className="ax-appbar-tools">
                {leading ? <div className="ax-appbar-leading">{leading}</div> : null}
                {onSearch || search !== undefined ? (
                    <div className="ax-appbar-search">
                        <SearchField
                            label={searchLabel}
                            value={search ?? ''}
                            onChange={onSearch}
                            placeholder={searchPlaceholder}
                        />
                    </div>
                ) : null}
                <div className="ax-appbar-wide">
                    {items.map((item) => (
                        <ToolsFilter key={item.label || item.key} item={item} />
                    ))}
                </div>
                <span className="ax-appbar-spacer" />
                {count ? <span className="ax-appbar-count">{count}</span> : null}
                {sortOptions.length ? (
                    <SelectField
                        className="ax-appbar-sort"
                        ariaLabel="Sort"
                        value={sort}
                        options={sortOptions}
                        onChange={onSort}
                    />
                ) : null}
                {/* A Tools bar narrower than 600px hides its filters (bundle.css
                    container query) and shows this trigger instead: a narrow
                    column on a wide screen, or a second bar on a phone page
                    (the first bar's Filters FAB does the job there). */}
                {!useFab && sheetItems.length ? (
                    <button type="button" className="ax-btn ax-btn-secondary ax-appbar-filters" onClick={(event) => { triggerRef.current = event.currentTarget; setSheet(true); }}>
                        <Icon name="filter" size={16} />
                        <span>Filters</span>
                        {active ? <span className="ax-appbar-filters-n">{active}</span> : null}
                    </button>
                ) : null}
                {actions && !useSheetActions ? <div className="ax-appbar-trailing">{actions}</div> : null}
            </div>
            {useFab && sheetItems.length && portalNode ? createPortal(
                <button type="button" className="ax-fab ax-fab-extended" onClick={(event) => { triggerRef.current = event.currentTarget; setSheet(true); }}>
                    <Icon name="filter" size={22} />
                    <span>Filters{active ? ` ${active}` : ''}</span>
                </button>,
                portalNode,
            ) : null}
            {sheet ? (
                <PhoneFilters
                    items={sheetItems}
                    actions={useSheetActions ? phoneActions : undefined}
                    count={useSheetActions ? count : undefined}
                    onClose={() => {
                        setSheet(false);
                        /* Focus goes back to the trigger that opened the sheet. */
                        requestAnimationFrame(() => triggerRef.current?.focus());
                    }}
                />
            ) : null}
        </div>
    );
}

function ToolsFilter({ item, inline = false }) {
    if (item.type === 'multi') {
        return (
            <MultiSelect
                label={inline ? item.label : undefined}
                ariaLabel={item.ariaLabel || item.label}
                values={item.values || []}
                options={item.options || []}
                onChange={item.onChange}
                placeholder={item.placeholder}
                disabled={item.disabled}
                error={item.error}
                help={item.help}
            />
        );
    }
    if (item.type === 'date') {
        return (
            <DateField
                label={inline ? item.label : undefined}
                ariaLabel={item.ariaLabel || item.label}
                value={item.value}
                onChange={item.onChange}
                placeholder={item.placeholder}
                range={item.range}
                start={item.start}
                end={item.end}
                withTime={item.withTime}
                min={item.min}
                max={item.max}
                marks={item.marks}
                marksLabel={item.marksLabel}
                openTo={item.openTo}
                clearLabel={item.clearLabel}
                disabled={item.disabled}
                error={item.error}
                help={item.help}
            />
        );
    }
    if (item.type === 'month') {
        return (
            <label className="ax-field ax-appbar-select">
                {inline && item.label ? <span className="ax-field-label">{item.label || 'Month'}</span> : null}
                <input
                    className="ax-field-input"
                    type="month"
                    aria-label={item.ariaLabel || item.label || 'Month'}
                    value={item.value ?? ''}
                    max={item.max || undefined}
                    disabled={item.disabled || undefined}
                    onChange={(event) => item.onChange?.(event.target.value)}
                />
            </label>
        );
    }
    if (item.type === 'text' || item.type === 'number') {
        return (
            <TextField
                label={inline || item.label ? item.label : undefined}
                aria-label={item.ariaLabel || item.label}
                type={item.type === 'number' ? 'number' : (item.inputType || 'text')}
                value={item.value ?? ''}
                onChange={item.onChange}
                placeholder={item.placeholder}
                disabled={item.disabled}
                error={item.error}
                help={item.help}
                inputMode={item.inputMode}
                min={item.min}
                max={item.max}
                maxLength={item.maxLength}
                step={item.step}
                className={item.className}
            />
        );
    }
    return (
        <SelectField
            inline={inline}
            label={inline ? item.label : undefined}
            ariaLabel={item.ariaLabel || item.label}
            value={item.value}
            options={item.options || []}
            placeholder={item.placeholder}
            onChange={item.onChange}
            disabled={item.disabled}
            error={item.error}
            help={item.help}
        />
    );
}

function PhoneFilters({ items, onClose, actions, count }) {
    const portalNode = usePortalNode() || (typeof document !== 'undefined' ? document.body : null);
    /* A modal dialog closes on Escape (as Sheet does); an Escape that is
       closing an open menu (in this sheet or a menu sheet over it) is left
       to that menu. */
    const modalRef = useRef(null);
    useEffect(() => {
        const onKey = (event) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            const target = event.target;
            if (target?.closest?.('[aria-expanded="true"]')) return;
            const dialog = target?.closest?.('[role="dialog"]');
            if (dialog && dialog !== modalRef.current) return;
            onClose();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);
    return createPortal(
        <div className="ax-scrim ax-scrim-sheet ax-overlay" data-state="open" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
            <div ref={modalRef} className="ax-modal ax-modal-sheet ax-filtersheet-modal" role="dialog" aria-modal="true" aria-label="Filters">
                <div className="ax-sheet-grip" />
                <div className="ax-modal-head">
                    {count ? <div>
                        <h2 className="ax-modal-title">Filters</h2>
                        <span className="ax-muted">{count}</span>
                    </div> : <h2 className="ax-modal-title">Filters</h2>}
                    {actions && <Button variant="ghost" icon="close" aria-label="Close filters" onClick={onClose} />}
                </div>
                <div className="ax-modal-body">
                    {items.map((item) => (
                        <ToolsFilter key={item.label || item.key} item={item} inline />
                    ))}
                </div>
                <div className="ax-modal-foot">
                    {actions ? actions(onClose) : <Button label="Done" onClick={onClose} />}
                </div>
            </div>
        </div>,
        portalNode,
    );
}

export function Shell({
    nav = [],
    phoneNav = [],
    children,
    phoneAction: phoneActionProp,
    sideNav,
    appBarEnd,
    accountName,
    moreLinks = [],
    className = '',
}) {
    const [theme, setTheme] = useTheme();
    const wide = useMedia('(min-width: 1240px)');
    const phone = useMedia('(max-width: 904px)');
    const nativePhone = phone && isAndroidSession();
    const navigate = useNavigate();
    const location = useLocation();
    const [portalNode, setPortalNode] = useState(null);
    const [moreOpen, setMoreOpen] = useState(false);
    useEffect(() => { setMoreOpen(false); }, [location.key]);
    const [phoneActionSlot, setPhoneActionSlot] = useState(null);
    const phoneAction = phoneActionProp !== undefined ? phoneActionProp : phoneActionSlot;

    const pathActive = (item) => {
        if (!item?.to && !item?.match) return false;
        if (item.match) {
            const matches = Array.isArray(item.match) ? item.match : [item.match];
            return matches.some((prefix) => location.pathname === prefix || location.pathname.startsWith(`${prefix}/`));
        }
        if (item.end) return location.pathname === item.to;
        return location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
    };

    const phoneCurrent = phoneNav.find((item) => item.id !== 'more' && pathActive(item))
        || (moreOpen ? phoneNav.find((item) => item.id === 'more') : null)
        || phoneNav.find((item) => pathActive(item));

    const goPhone = (item) => {
        if (item.id === 'more') {
            setMoreOpen(true);
            return;
        }
        setMoreOpen(false);
        if (item.to) navigate(item.to);
    };

    const renderIcon = (item) => {
        if (typeof item.icon === 'string') return <Icon name={item.icon} size={20} />;
        if (typeof item.icon === 'function') {
            const Glyph = item.icon;
            return <Glyph size={20} />;
        }
        return item.icon || <Icon name="info" size={20} />;
    };

    const themeSwitch = (
        <div className="ax-segmented" role="radiogroup" aria-label="Theme">
            {['light', 'dark', 'ai'].map((name) => (
                <button
                    key={name}
                    type="button"
                    className="ax-segment"
                    role="radio"
                    aria-checked={theme === name}
                    onClick={() => setTheme(name)}
                >
                    {name === 'ai' ? 'AI' : name[0].toUpperCase() + name.slice(1)}
                </button>
            ))}
        </div>
    );

    const defaultSide = (
        <nav className={`ax-sidenav${wide ? '' : ' ax-sidenav-collapsed'}`} aria-label="Main">
            {nav.map((group) => (
                <div key={group.label} className="ax-sidenav-section">
                    {wide ? <div className="ax-sidenav-group">{group.label}</div> : null}
                    {group.items.map((item) => {
                        const active = pathActive(item);
                        const badge = item.badge;
                        const icon = (
                            <span className="ax-nav-icon">{renderIcon(item)}</span>
                        );
                        const label = wide ? <span className="ax-nav-label">{item.label}</span> : null;
                        const badgeEl = badge?.count > 0 ? (
                            <span className="ax-nav-badge" role="status" aria-label={badge.srLabel || undefined}>{badge.count}</span>
                        ) : null;
                        if (!item.to) {
                            return (
                                <button
                                    key={item.id || item.label}
                                    type="button"
                                    className="ax-nav-item"
                                    aria-label={item.label}
                                    title={item.label}
                                >
                                    {icon}{label}{badgeEl}
                                </button>
                            );
                        }
                        return (
                            /* A plain Link: NavLink drops aria-current whenever its own
                               `to` is not the route, so an item current through `match`
                               (e.g. a sibling norm-coverage tab) lost it. pathActive
                               already covers `to`, `end` and `match`. */
                            <Link
                                key={item.id || item.to}
                                to={item.to}
                                className={`ax-nav-item${active ? ' is-active' : ''}`}
                                aria-label={item.label}
                                title={item.label}
                                aria-current={active ? 'page' : undefined}
                            >
                                {icon}{label}{badgeEl}
                            </Link>
                        );
                    })}
                </div>
            ))}
        </nav>
    );

    return (
        <PortalContext.Provider value={portalNode}>
        <ShellPhoneActionContext.Provider value={setPhoneActionSlot}>
        <div className={`ax-root ax-app ${className}`.trim()} data-theme={theme} ref={setPortalNode}>
            {sideNav || defaultSide}
            <div className="ax-screen">
                <header className="ax-appbar">
                    {/* Two unbreakable parts: on a phone the wordmark wraps between
                        them (phone-layout.css), never mid-name and never cut. */}
                    <p className="ax-shell-name"><span className="ax-shell-name-part">Sunaar</span> <span className="ax-shell-name-part">The Jeweller</span></p>
                    <span className="ax-shell-spacer" />
                    {nativePhone ? (
                        <Button variant="ghost" className="pilot-account-trigger"
                            aria-label={accountName ? `Account and options for ${accountName}` : 'Account and options'}
                            aria-haspopup="dialog" aria-expanded={moreOpen} onClick={() => setMoreOpen(true)}>
                            <span className="pilot-account-initial" aria-hidden="true">
                                {accountName ? Array.from(accountName)[0].toUpperCase() : <Icon name="crm" size={16} />}
                            </span>
                            <span className="pilot-account-name">{accountName || 'Account'}</span>
                            <Icon name="chevronDown" size={16} />
                        </Button>
                    ) : <>{themeSwitch}{appBarEnd}</>}
                </header>
                <div className="ax-screen-body" data-pinned={phone ? 'both' : undefined}>
                    <div className="ax-column">{children}</div>
                </div>
                {phoneAction ? <div className="ax-actionbar">{phoneAction}</div> : null}
                {phone && phoneNav.length ? (
                    <nav className="ax-bottomnav" aria-label="Sections">
                        {phoneNav.map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                className="ax-bottomnav-item"
                                aria-current={phoneCurrent?.id === item.id ? 'page' : undefined}
                                aria-haspopup={nativePhone && item.id === 'more' ? 'dialog' : undefined}
                                aria-expanded={nativePhone && item.id === 'more' ? moreOpen : undefined}
                                onClick={() => goPhone(item)}
                            >
                                <span className="ax-bottomnav-ic">
                                    <Icon name={item.icon} size={22} />
                                    {item.badge?.count > 0 ? (
                                        <span className="ax-bottomnav-count" role="status" aria-label={item.badge.srLabel || undefined}>{item.badge.count}</span>
                                    ) : null}
                                </span>
                                <span className="ax-bottomnav-label">{item.label}</span>
                            </button>
                        ))}
                    </nav>
                ) : null}
            </div>
            <Sheet open={Boolean(phone && moreOpen)} title="More" onClose={() => setMoreOpen(false)}
                showClose={nativePhone}
                footer={nativePhone ? <div className="pilot-account-settings">{themeSwitch}{appBarEnd}</div> : undefined}>
                <div className="ax-stack ax-more-sheet">
                    {/* moreLinks is either flat links or sidebar-style groups ({ label, items }). */}
                    {moreLinks.map((entry) => (entry.items ? (
                        <div key={`group:${entry.label}`} className="ax-stack" role="group" aria-label={entry.label}>
                            <div className="ax-sidenav-group">{entry.label}</div>
                            {entry.items.map((link) => (
                                <Button
                                    key={link.to}
                                    label={link.badge?.count ? `${link.label} (${link.badge.count})` : link.label}
                                    variant="ghost"
                                    block
                                    aria-current={nativePhone && location.pathname === link.to ? 'page' : undefined}
                                    onClick={() => {
                                        setMoreOpen(false);
                                        navigate(link.to);
                                    }}
                                />
                            ))}
                        </div>
                    ) : (
                        <Button
                            key={entry.to}
                            label={entry.label}
                            variant="ghost"
                            block
                            onClick={() => {
                                setMoreOpen(false);
                                navigate(entry.to);
                            }}
                        />
                    )))}
                    {!moreLinks.length ? <p className="ax-muted">No further sections for your role.</p> : null}
                </div>
            </Sheet>
        </div>
        </ShellPhoneActionContext.Provider>
        </PortalContext.Provider>
    );
}

/** Page surface inside Shell. Theme lives on the app bar only — inherit Shell's data-theme. */
export function Surface({ children, className = '', themeControl = false }) {
    const [theme, setTheme] = useTheme();
    /* Rare specimen / standalone surfaces may opt into a local theme strip.
       Product pages leave themeControl false and inherit Shell. */
    if (themeControl) {
        return (
            <div className={`ax-root ax-surface ${className}`.trim()} data-theme={theme}>
                <div className="ax-surface-theme" role="radiogroup" aria-label="Theme">
                    {['light', 'dark', 'ai'].map((name) => (
                        <button
                            key={name}
                            type="button"
                            className="ax-segment"
                            role="radio"
                            aria-checked={theme === name}
                            onClick={() => setTheme(name)}
                        >
                            {name === 'ai' ? 'AI' : name[0].toUpperCase() + name.slice(1)}
                        </button>
                    ))}
                </div>
                {children}
            </div>
        );
    }
    return (
        <div className={`ax-surface ${className}`.trim()}>
            {children}
        </div>
    );
}

export function Drawer({
    open,
    title,
    sub,
    caption,
    onClose,
    children,
    footer,
    side = 'right',
    busy = false,
    isDirty = false,
    discardTitle = 'Discard unsaved changes?',
    discardMessage = 'Changes in this form have not been saved. Discard them and close the form?',
    discardConfirmLabel = 'Discard',
    discardCancelLabel = 'Keep editing',
    width,
    className = '',
    initialFocusRef,
    fallbackFocusRef,
    ariaLabel,
}) {
    const portalNode = usePortalNode() || (typeof document !== 'undefined' ? document.body : null);
    const drawerRef = useRef(null);
    const titleId = `${useId()}-drawer-title`;
    const [shown, setShown] = useState(open);
    const [state, setState] = useState(open ? 'open' : 'closed');
    const [confirmOpen, setConfirmOpen] = useState(false);
    const pendingDiscardRef = useRef(false);
    const onCloseRef = useRef(onClose);
    const guardRef = useRef({ isDirty, busy });
    guardRef.current = { isDirty, busy };
    const subText = sub ?? caption;
    const hasTitle = title !== undefined && title !== null && title !== false && title !== '';
    const resolvedWidth = width == null ? undefined : typeof width === 'number' ? `${width}px` : width;
    useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
    useEffect(() => {
        if (open) {
            setShown(true);
            const frame = requestAnimationFrame(() => setState('open'));
            return () => cancelAnimationFrame(frame);
        }
        setState('closed');
        setConfirmOpen(false);
        pendingDiscardRef.current = false;
        const timer = window.setTimeout(() => setShown(false), leaveMs());
        return () => window.clearTimeout(timer);
    }, [open]);
    useEffect(() => {
        if (drawerRef.current) drawerRef.current.inert = !open;
    }, [open, shown]);
    useEffect(() => {
        if (confirmOpen || !pendingDiscardRef.current) return;
        pendingDiscardRef.current = false;
        onCloseRef.current?.();
    }, [confirmOpen]);
    const requestClose = useCallback(() => {
        if (guardRef.current.busy) return;
        if (guardRef.current.isDirty) {
            setConfirmOpen(true);
            return;
        }
        onCloseRef.current?.();
    }, []);
    useDialogFocus({
        open: Boolean(shown && open),
        containerRef: drawerRef,
        onClose: requestClose,
        initialFocusRef,
        fallbackFocusRef,
        busy,
    });
    if (!shown) return null;
    return createPortal(
        <>
            <div
                className="ax-drawer-scrim ax-overlay"
                data-side={side}
                data-state={state}
                onClick={(event) => {
                    if (event.target === event.currentTarget) requestClose();
                }}
                aria-hidden={!open}
            >
                <aside
                    ref={drawerRef}
                    className={['ax-drawer', className].filter(Boolean).join(' ')}
                    style={resolvedWidth ? { width: resolvedWidth, maxWidth: '100%' } : undefined}
                    tabIndex={-1}
                    role="dialog"
                    aria-modal="true"
                    aria-hidden={!open}
                    aria-busy={busy || undefined}
                    aria-label={ariaLabel || (hasTitle ? undefined : 'Drawer')}
                    aria-labelledby={!ariaLabel && hasTitle ? titleId : undefined}
                >
                    <div className="ax-drawer-head">
                        <div>
                            <h2 className="ax-drawer-title" id={titleId}>{title}</h2>
                            {subText ? <p className="ax-drawer-sub">{subText}</p> : null}
                        </div>
                        <IconButton label="Close" variant="outline" className="drawer-x" onClick={requestClose} disabled={busy} icon="close" />
                    </div>
                    <div className="ax-drawer-body">{children}</div>
                    {footer ? (
                        <div className="ax-drawer-foot">
                            {typeof footer === 'function' ? footer({ requestClose, busy }) : footer}
                        </div>
                    ) : null}
                </aside>
            </div>
            <ConfirmDialog
                open={Boolean(open && confirmOpen)}
                title={discardTitle}
                message={discardMessage}
                confirmLabel={discardConfirmLabel}
                cancelLabel={discardCancelLabel}
                tone="danger"
                onConfirm={() => { pendingDiscardRef.current = true; setConfirmOpen(false); }}
                onCancel={() => { pendingDiscardRef.current = false; setConfirmOpen(false); }}
            />
        </>,
        portalNode,
    );
}

/**
 * Cold-open splash: page ground + wordmark. Font and saved theme sit on the
 * surface before the mark paints. Ease in 220ms (opacity), out 160ms once
 * `ready` (session) is true. Under ~300ms total, or reduced motion, skip the
 * hold — do not play the out just to play it. Specimen demos leave `ready`
 * at its default (true).
 */
export function Splash({ play, ready = true, onDone }) {
    const [theme] = useTheme();
    const [leaving, setLeaving] = useState(false);
    const [mounted, setMounted] = useState(Boolean(play));
    const [markOn, setMarkOn] = useState(false);
    const startedRef = useRef(0);
    const markAtRef = useRef(0);
    const doneRef = useRef(false);

    useEffect(() => {
        if (!play) return undefined;
        doneRef.current = false;
        startedRef.current = performance.now();
        markAtRef.current = 0;
        setMounted(true);
        setLeaving(false);
        setMarkOn(false);
        let cancelled = false;
        const fontReady = (typeof document !== 'undefined' && document.fonts?.load)
            ? document.fonts.load('600 32px "Roboto Condensed"').catch(() => undefined)
            : Promise.resolve();
        fontReady.then(() => {
            if (cancelled) return;
            markAtRef.current = performance.now();
            setMarkOn(true);
        });
        return () => { cancelled = true; };
    }, [play]);

    useEffect(() => {
        if (!play || !mounted || !markOn || !ready || doneRef.current) return undefined;
        let leaveTimer = 0;
        let inTimer = 0;
        const dismiss = () => {
            if (doneRef.current) return;
            doneRef.current = true;
            setMounted(false);
            onDone?.();
        };
        const leave = () => {
            const elapsed = performance.now() - startedRef.current;
            // Fast path: do not hold the splash just to play the out ceremony.
            if (prefersReducedMotion() || elapsed < 300) {
                dismiss();
                return;
            }
            setLeaving(true);
            leaveTimer = window.setTimeout(dismiss, leaveMs());
        };
        const elapsed = performance.now() - startedRef.current;
        if (prefersReducedMotion() || elapsed < 300) {
            leave();
        } else {
            const sinceMark = performance.now() - (markAtRef.current || startedRef.current);
            inTimer = window.setTimeout(leave, Math.max(0, 220 - sinceMark));
        }
        return () => {
            window.clearTimeout(leaveTimer);
            window.clearTimeout(inTimer);
        };
    }, [play, mounted, markOn, ready, onDone]);

    if (!mounted) return null;
    return createPortal(
        <div className="ax-root ax-splash" data-theme={theme} data-leaving={leaving || undefined}>
            {markOn ? <p className="ax-splash-mark">Sunaar The Jeweller</p> : null}
            <p className="ax-sr" role="status">Opening Sunaar The Jeweller</p>
        </div>,
        document.body,
    );
}

/** Session / route boot gate — stays up until `show` is false. No BrandLoader ring.
 *  Cold open uses Splash (with ready=session). Keep this for rare auth races only. */
export function BootSplash({ show, label = 'Opening Sunaar The Jeweller' }) {
    const [theme] = useTheme();
    if (!show) return null;
    return createPortal(
        <div className="ax-root ax-splash" data-theme={theme}>
            <p className="ax-splash-mark" style={{ opacity: 1, animation: 'none' }}>Sunaar The Jeweller</p>
            <p className="ax-sr" role="status">{label}</p>
        </div>,
        document.body,
    );
}

/**
 * Page section — replaces shared SectionCard on migrated screens.
 * Always uses ax-section + .h2 / .h3 (no new font). Collapse is optional
 * (defaultOpen / open / onOpenChange) so controlled credentials panels keep
 * the same open state without the legacy sov-card chrome.
 */
export function Section({
    id,
    title,
    sub,
    caption,
    actions,
    right,
    children,
    loading = false,
    skeleton,
    skeletonRows = 4,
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
    footer,
    defaultOpen = true,
    open: controlledOpen,
    onOpenChange,
    toggleRef,
    ariaLabel,
    headingLevel = 2,
    className = '',
    subTone,
}) {
    const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
    const controlled = controlledOpen !== undefined;
    const open = controlled ? Boolean(controlledOpen) : uncontrolledOpen;
    const collapsible = controlled || defaultOpen === false || typeof onOpenChange === 'function';
    const toggle = () => {
        if (controlled) onOpenChange?.(!open);
        else setUncontrolledOpen((current) => !current);
    };
    const subText = sub ?? caption;
    const headerActions = actions ?? right;
    const level = Math.trunc(Number(headingLevel));
    const Heading = level === 3 ? 'h3' : 'h2';
    const headingClass = level === 3 ? 'h3' : 'h2';
    const label = ariaLabel ?? (typeof title === 'string' || typeof title === 'number' ? String(title) : undefined);
    const failed = Boolean(error);
    const showSkeleton = !failed && Boolean(loading);
    const showEmpty = !failed && !showSkeleton && Boolean(empty);
    const rows = Math.min(20, Math.max(1, Math.trunc(Number(skeletonRows)) || 4));

    const retry = onRetry ? (
        <Button
            label={retryLabel}
            variant="secondary"
            size="sm"
            loading={Boolean(retrying)}
            onClick={() => onRetry()}
        />
    ) : null;

    let body = null;
    if (failed) {
        body = (
            <Banner
                tone="danger"
                title={errorTitle}
                body={typeof errorMessage === 'string' && errorMessage.trim()
                    ? errorMessage
                    : (typeof error === 'string' && error.trim()
                        ? error
                        : 'Try again. If this keeps happening, contact support.')}
                action={retry}
            />
        );
    } else if (showSkeleton) {
        body = skeleton || <SkeletonRows count={rows} />;
    } else if (showEmpty) {
        body = <EmptyState title={emptyTitle} body={emptyMessage} action={emptyAction} />;
    } else {
        let staleNote = null;
        if (backgroundError) {
            let shownAt = '';
            if (updatedAt !== undefined && updatedAt !== null && updatedAt !== '') {
                const date = updatedAt instanceof Date ? updatedAt : new Date(updatedAt);
                if (Number.isFinite(date.getTime())) {
                    shownAt = `${new Intl.DateTimeFormat('en-IN', {
                        hour: '2-digit',
                        minute: '2-digit',
                        hourCycle: 'h23',
                        timeZone: 'Asia/Kolkata',
                    }).format(date)} IST`;
                }
            }
            staleNote = (
                <Banner
                    tone="warning"
                    title={typeof backgroundErrorMessage === 'string' && backgroundErrorMessage.trim()
                        ? backgroundErrorMessage
                        : (shownAt ? `Refresh failed · showing data from ${shownAt}` : 'Refresh failed · showing the last loaded data')}
                    action={retry ? (
                        <Button
                            label={retryLabel}
                            variant="ghost"
                            size="sm"
                            loading={Boolean(retrying)}
                            onClick={() => onRetry()}
                        />
                    ) : null}
                />
            );
        }
        body = (
            <>
                {staleNote}
                {children}
            </>
        );
    }

    const titleInner = collapsible ? (
        <button
            ref={toggleRef}
            type="button"
            className="ax-section-toggle"
            onClick={toggle}
            aria-expanded={open}
            aria-controls={id}
        >
            <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} />
            <span>{title}</span>
        </button>
    ) : title;

    const titleNode = title ? (
        <Heading className={headingClass} style={{ margin: 0 }}>{titleInner}</Heading>
    ) : null;

    return (
        <section
            className={['ax-section', className].filter(Boolean).join(' ')}
            id={collapsible ? undefined : id}
            aria-label={label}
            aria-busy={showSkeleton || undefined}
        >
            <div className="ax-pagehead" style={{ marginBottom: 'var(--space-2)' }}>
                <div>
                    {titleNode}
                    {subText ? (
                        <p className={subTone === 'provenance' ? 'ax-section-sub ax-section-sub--provenance' : 'ax-section-sub'}>
                            {keepDates(subText)}
                        </p>
                    ) : null}
                </div>
                {headerActions ? <div className="ax-pagehead-actions">{headerActions}</div> : null}
            </div>
            {(!collapsible || open) ? (
                <>
                    {/* One element carries the id: the section, or the body its toggle controls. */}
                    <div className="ax-section-body" id={collapsible ? id : undefined}>{body}</div>
                    {footer ? <div className="ax-section-footer">{footer}</div> : null}
                </>
            ) : null}
        </section>
    );
}

/** Sign-in / forgot / unauthorized — no nav; desktop card on the right with Anvatrix above it. */
export function Focus({ eyebrow, title, sub, children, footer }) {
    const [theme] = useTheme();
    const titleId = useId();
    const android = isAndroidSession();
    const ground = FOCUS_GROUNDS[theme] || FOCUS_GROUNDS.light;
    return (
        <div
            className="ax-root ax-focus"
            data-theme={theme}
            style={{ '--ax-focus-ground': `url(${ground})` }}
        >
            <div className="ax-focus-art" aria-hidden="true" />
            <main className="ax-focus-center">
                {android ? (
                    <div className="pilot-auth-wordmark" aria-label="Sunaar The Jeweller">
                        <span>Sunaar</span><span>The Jeweller</span>
                    </div>
                ) : <div className="ax-focus-lockup">
                    <img className="ax-focus-mark" src={appIconUrl} alt="" width={64} height={64} decoding="async" />
                    <p className="ax-focus-product">Anvatrix</p>
                </div>}
                <section className="ax-focus-card" aria-labelledby={titleId}>
                    {!android && <p className="ax-focus-brand">Sunaar The Jeweller</p>}
                    <header className="ax-focus-head">
                        {eyebrow ? <p className="ax-focus-eyebrow">{eyebrow}</p> : null}
                        <h1 id={titleId} className="ax-focus-title">{title}</h1>
                        {sub ? <p className="ax-focus-sub">{sub}</p> : null}
                    </header>
                    {children}
                    {footer ? <footer className="ax-focus-foot">{footer}</footer> : null}
                    {!android && <p className="ax-focus-credit">Created by <strong>Anvatrix</strong></p>}
                </section>
                {android && <p className="pilot-auth-credit"><img src={appIconUrl} alt="" width="20" height="20" /> Anvatrix</p>}
            </main>
        </div>
    );
}
