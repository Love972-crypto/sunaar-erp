import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, IconButton } from './Button.jsx';
import { formatDate, formatRange, leaveMs, MONTHS_SHORT, sameDay, toDate } from './format.js';
import { Icon } from './icons.jsx';
import { useMedia, usePortalNode } from './theme.js';
import { useDialogFocus } from '../hooks/useDialogFocus.js';

function Field({ label, required, error, help, children, className = '', htmlFor }) {
    const autoId = useId();
    const id = htmlFor || autoId;
    return (
        <div className={`ax-field${error ? ' ax-field-invalid' : ''} ${className}`.trim()}>
            {label ? (
                <label className="ax-field-label" htmlFor={id}>
                    {label}
                    {required ? <span className="ax-field-req" aria-hidden="true">*</span> : null}
                </label>
            ) : null}
            {/* The error or help line describes the control, and an error is announced. */}
            {typeof children === 'function' ? children(id, error ? `${id}-error` : help ? `${id}-help` : undefined) : children}
            {error ? <div className="ax-field-error" id={`${id}-error`} role="alert">{error}</div> : null}
            {!error && help ? <div className="ax-field-help" id={`${id}-help`}>{help}</div> : null}
        </div>
    );
}

export function TextField({
    label,
    value,
    onChange,
    placeholder,
    required,
    error,
    help,
    type = 'text',
    id: inputId,
    name,
    disabled = false,
    readOnly = false,
    inputMode,
    step,
    min,
    max,
    maxLength,
    autoComplete,
    autoFocus = false,
    autoCapitalize,
    spellCheck,
    inputRef,
    onBlur,
    onFocus,
    onKeyDown,
    onPaste,
    inputClassName = '',
    className = '',
    multiline = false,
    rows = 3,
    'aria-label': ariaLabel,
    'aria-describedby': ariaDescribedBy,
    'data-mfg-cell': dataMfgCell,
    invalid = false,
}) {
    return (
        <Field label={label} required={required} error={error} help={help} htmlFor={inputId} className={className}>
            {(id, describedBy) => (multiline ? (
                <textarea
                    ref={inputRef}
                    id={id}
                    name={name}
                    className={['ax-field-input', inputClassName].filter(Boolean).join(' ')}
                    value={value ?? ''}
                    placeholder={placeholder}
                    required={required}
                    disabled={disabled || undefined}
                    readOnly={readOnly || undefined}
                    rows={rows}
                    maxLength={maxLength}
                    autoFocus={autoFocus || undefined}
                    autoCapitalize={autoCapitalize}
                    spellCheck={spellCheck}
                    aria-label={ariaLabel || undefined}
                    aria-describedby={[ariaDescribedBy, describedBy].filter(Boolean).join(' ') || undefined}
                    aria-invalid={(error || invalid) ? 'true' : undefined}
                    onBlur={onBlur}
                    onFocus={onFocus}
                    onKeyDown={onKeyDown}
                    onPaste={onPaste}
                    onChange={(event) => onChange?.(event.target.value)}
                />
            ) : (
                <input
                    ref={inputRef}
                    id={id}
                    name={name}
                    className={['ax-field-input', inputClassName].filter(Boolean).join(' ')}
                    type={type}
                    value={value ?? ''}
                    placeholder={placeholder}
                    required={required}
                    disabled={disabled || undefined}
                    readOnly={readOnly || undefined}
                    inputMode={inputMode}
                    step={step}
                    min={min}
                    max={max}
                    maxLength={maxLength}
                    autoComplete={autoComplete}
                    autoFocus={autoFocus || undefined}
                    autoCapitalize={autoCapitalize}
                    spellCheck={spellCheck}
                    data-mfg-cell={dataMfgCell || undefined}
                    aria-label={ariaLabel || undefined}
                    aria-describedby={[ariaDescribedBy, describedBy].filter(Boolean).join(' ') || undefined}
                    aria-invalid={(error || invalid) ? 'true' : undefined}
                    onBlur={onBlur}
                    onFocus={onFocus}
                    onKeyDown={onKeyDown}
                    onPaste={onPaste}
                    onChange={(event) => onChange?.(event.target.value)}
                />
            ))}
        </Field>
    );
}

export function TextAreaField(props) {
    return <TextField {...props} multiline />;
}

export function FieldGrid({ children }) {
    return <div className="ax-field-grid">{children}</div>;
}

function useOutside(open, nodes, onClose) {
    useEffect(() => {
        if (!open) return undefined;
        const onPointer = (event) => {
            const inside = nodes.some((node) => node.current && node.current.contains(event.target));
            if (!inside) onClose();
        };
        const onKey = (event) => {
            /* Escape closes only this menu, not the drawer or dialog around it. */
            if (event.key === 'Escape') { event.preventDefault(); onClose(); }
        };
        document.addEventListener('pointerdown', onPointer);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('pointerdown', onPointer);
            document.removeEventListener('keydown', onKey);
        };
    }, [open, nodes, onClose]);
}

export function placePop(anchor, pop) {
    const rect = anchor.getBoundingClientRect();
    const height = pop.offsetHeight || 280;
    const below = window.innerHeight - rect.bottom;
    const above = rect.top;
    const flip = below < height + 8 && above > below;
    /* The menu is at least 220px wide, so a narrow trigger near the right edge
       (the owner's Showroom select, 24-Sep-2026) pushed it off screen. Keep it
       inside the viewport: shift it left, never past the 8px gutter. */
    const viewport = document.documentElement.clientWidth || window.innerWidth;
    const width = Math.min(Math.max(rect.width, 220), viewport - 16);
    pop.style.position = 'fixed';
    pop.style.left = `${Math.max(8, Math.min(rect.left, viewport - width - 8))}px`;
    pop.style.minWidth = `${Math.min(rect.width, width)}px`;
    pop.style.width = `${width}px`;
    /* Above --z-overlay so SelectField / MultiSelect / DateField menus stay
       visible when their trigger sits inside a FormDrawer / Drawer scrim.
       --z-dropdown (200) paints under --z-overlay (300). */
    pop.style.zIndex = 'calc(var(--z-overlay) + 1)';
    /* A menu taller than the room under its trigger and not flipped (a
       calendar with its note and foot in a low window, 4-Oct-2026) ran past
       the window's lower edge, where a fixed menu cannot be scrolled to. Its
       lower edge is held 4px inside the window, over the trigger if it must.
       A menu that fits is where it was, and one whose trigger has left the
       window upwards still leaves with it. */
    pop.style.top = flip
        ? `${Math.max(8, rect.top - height - 4)}px`
        : `${Math.min(rect.bottom + 4, Math.max(8, window.innerHeight - height - 4))}px`;
}

function useAnchorPortal() {
    return usePortalNode() || (typeof document !== 'undefined' ? document.body : null);
}

export function Sheet({ open, title, onClose, children, footer, showClose = false }) {
    const node = useAnchorPortal();
    const [shown, setShown] = useState(open);
    const [state, setState] = useState(open ? 'open' : 'closed');
    const panel = useRef(null);
    useDialogFocus({ open: Boolean(showClose && open && shown), containerRef: panel, onClose });
    useEffect(() => {
        if (open) {
            setShown(true);
            const frame = requestAnimationFrame(() => setState('open'));
            return () => cancelAnimationFrame(frame);
        }
        setState('closed');
        const timer = window.setTimeout(() => setShown(false), leaveMs());
        return () => window.clearTimeout(timer);
    }, [open]);
    useEffect(() => {
        if (!shown || showClose) return undefined;
        const onKey = (event) => {
            if (event.key === 'Escape') { event.preventDefault(); onClose(); }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [shown, showClose, onClose]);
    if (!shown) return null;
    return createPortal(
        <div className="ax-scrim ax-scrim-sheet ax-overlay" data-state={state} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
            <div ref={panel} className="ax-modal ax-modal-sheet" role="dialog" aria-modal="true" aria-label={title}>
                <div className="ax-sheet-grip" />
                <div className="ax-modal-head">
                    <h2 className="ax-modal-title">{title}</h2>
                    {showClose && <IconButton label={`Close ${title}`} icon="close" onClick={onClose} />}
                </div>
                <div className="ax-modal-body">{children}</div>
                {footer ? <div className="ax-modal-foot">{footer}</div> : null}
            </div>
        </div>,
        node,
    );
}

function OptionList({ options, active, selected, multi, onPick, listId }) {
    return (
        <div className="ax-pop-list" id={listId} role="listbox" aria-multiselectable={multi || undefined}>
            {options.length === 0 ? <div className="ax-opt-empty">No matches</div> : null}
            {options.map((option, index) => {
                const on = multi ? selected.includes(option.value) : selected === option.value;
                return (
                    <button
                        key={option.value}
                        type="button"
                        role="option"
                        className={multi ? 'ax-opt ax-opt-multi' : 'ax-opt'}
                        aria-selected={on}
                        aria-disabled={option.disabled ? 'true' : undefined}
                        disabled={option.disabled || undefined}
                        data-active={index === active ? 'true' : undefined}
                        onClick={() => { if (!option.disabled) onPick(option); }}
                    >
                        {multi ? (
                            <span className="ax-opt-box" aria-hidden="true"><Icon name="check" size={14} /></span>
                        ) : null}
                        <span>{option.label}</span>
                        {option.meta ? <span className="ax-opt-meta">{option.meta}</span> : null}
                    </button>
                );
            })}
        </div>
    );
}

export function SelectField({
    id: inputId,
    label,
    ariaLabel,
    value,
    options,
    onChange,
    placeholder = 'Choose',
    className = '',
    inline = false,
    disabled = false,
    error,
    help,
}) {
    const listId = useId();
    const anchorRef = useRef(null);
    const popRef = useRef(null);
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [active, setActive] = useState(0);
    const sheet = useMedia('(max-width: 904px)');
    const portalNode = useAnchorPortal();
    const chosen = options.find((option) => option.value === value);
    const filtered = options.filter((option) => (option.label || '').toLowerCase().includes(query.trim().toLowerCase()));
    const searchable = options.length >= 8;

    const close = () => { setOpen(false); setQuery(''); };
    useOutside(open && !sheet, [anchorRef, popRef], close);

    useLayoutEffect(() => {
        if (!open || sheet || !anchorRef.current || !popRef.current) return undefined;
        const pop = popRef.current;
        const move = () => placePop(anchorRef.current, pop);
        move();
        window.addEventListener('scroll', move, true);
        window.addEventListener('resize', move);
        return () => {
            window.removeEventListener('scroll', move, true);
            window.removeEventListener('resize', move);
        };
    }, [open, sheet, query, filtered.length]);

    const pick = (option) => {
        if (option?.disabled) return;
        onChange?.(option.value);
        close();
    };

    const onKeyDown = (event) => {
        const max = Math.max(filtered.length - 1, 0);
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            if (!open) setOpen(true);
            else setActive((index) => Math.min(max, index + 1));
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActive((index) => Math.max(0, index - 1));
        } else if (event.key === 'Home') {
            event.preventDefault();
            setActive(0);
        } else if (event.key === 'End') {
            event.preventDefault();
            setActive(max);
        } else if (event.key === 'Enter' || event.key === ' ') {
            if (!open) { event.preventDefault(); setOpen(true); return; }
            event.preventDefault();
            if (filtered[active]) pick(filtered[active]);
        } else if (event.key === 'Escape') {
            /* An open menu takes the Escape; a closed one lets the drawer have it. */
            if (open) event.preventDefault();
            close();
        } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) {
            const next = `${open ? query : ''}${event.key}`;
            const found = options.findIndex((option) => (option.label || '').toLowerCase().startsWith(next.trim().toLowerCase()));
            if (!open) setOpen(true);
            if (searchable) setQuery(next);
            if (found >= 0) setActive(options.slice(0, found).filter((option) => (option.label || '').toLowerCase().includes(next.trim().toLowerCase())).length);
        }
    };

    const panel = (
        <div className={sheet ? 'ax-sheet-pick' : 'ax-pop'} data-motion="in" ref={popRef} role="presentation">
            {searchable ? (
                <div style={{ padding: 'var(--space-2)' }}>
                    <input
                        className="ax-field-input"
                        value={query}
                        placeholder="Search"
                        aria-label="Search options"
                        onChange={(event) => { setQuery(event.target.value); setActive(0); }}
                    />
                </div>
            ) : null}
            <OptionList options={filtered} active={active} selected={value} onPick={pick} listId={listId} />
            {sheet ? (
                <div className="ax-pop-foot">
                    <Button label="Done" onClick={close} />
                </div>
            ) : null}
        </div>
    );

    return (
        <Field label={label} error={error} help={help} htmlFor={inputId} className={`ax-select-wrap ax-appbar-select ${className}`.trim()}>
            {(id, describedBy) => (
                <div className="ax-select-control" ref={anchorRef}>
                    <button
                        id={id}
                        type="button"
                        role="combobox"
                        className="ax-field-input ax-select-btn"
                        aria-haspopup="listbox"
                        aria-expanded={open}
                        aria-controls={listId}
                        aria-label={ariaLabel || label}
                        aria-describedby={describedBy}
                        aria-invalid={error ? 'true' : undefined}
                        data-empty={chosen ? undefined : 'true'}
                        disabled={disabled || undefined}
                        onClick={() => { if (!disabled) setOpen((current) => !current); }}
                        onKeyDown={disabled ? undefined : onKeyDown}
                    >
                        <span className="ax-select-value">{chosen ? chosen.label : placeholder}</span>
                    </button>
                    <span className="ax-select-caret"><Icon name="chevronDown" size={16} /></span>
                    {open && inline ? panel : null}
                    {open && !inline && sheet ? <Sheet open title={label || ariaLabel || 'Choose'} onClose={close}>{panel}</Sheet> : null}
                    {open && !inline && !sheet ? createPortal(panel, portalNode) : null}
                </div>
            )}
        </Field>
    );
}

export function MultiSelect({ label, ariaLabel, values = [], options, onChange, placeholder = 'All', disabled = false, error, help }) {
    const anchorRef = useRef(null);
    const popRef = useRef(null);
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [active, setActive] = useState(0);
    const sheet = useMedia('(max-width: 904px)');
    const portalNode = useAnchorPortal();
    const filtered = options.filter((option) => (option.label || '').toLowerCase().includes(query.trim().toLowerCase()));
    const close = () => setOpen(false);
    useOutside(open && !sheet, [anchorRef, popRef], close);

    useLayoutEffect(() => {
        if (!open || sheet || !anchorRef.current || !popRef.current) return undefined;
        const move = () => placePop(anchorRef.current, popRef.current);
        move();
        window.addEventListener('scroll', move, true);
        window.addEventListener('resize', move);
        return () => {
            window.removeEventListener('scroll', move, true);
            window.removeEventListener('resize', move);
        };
    }, [open, sheet, query]);

    const toggle = (option) => {
        if (disabled) return;
        const next = values.includes(option.value)
            ? values.filter((item) => item !== option.value)
            : [...values, option.value];
        onChange?.(next);
    };

    const summary = values.length === 0
        ? placeholder
        : values.length === 1
            ? (options.find((option) => option.value === values[0])?.label || placeholder)
            : `${values.length} selected`;

    const panel = (
        <div className={sheet ? '' : 'ax-pop'} data-motion="in" ref={popRef}>
            {options.length >= 8 ? (
                <div style={{ padding: 'var(--space-2)' }}>
                    <input className="ax-field-input" value={query} placeholder="Search" aria-label="Search options" onChange={(event) => setQuery(event.target.value)} />
                </div>
            ) : null}
            <OptionList options={filtered} active={active} selected={values} multi onPick={toggle} />
            <div className="ax-pop-foot">
                <span className="ax-toolbar-spacer" />
                <Button label="Done" onClick={close} />
            </div>
        </div>
    );

    return (
        <Field label={label} error={error} help={help} className="ax-ms ax-appbar-select">
            {(id, describedBy) => (
                <div ref={anchorRef}>
                    <button
                        id={id}
                        type="button"
                        className="ax-ms-control"
                        aria-haspopup="listbox"
                        aria-expanded={open}
                        aria-label={ariaLabel || label}
                        aria-describedby={describedBy}
                        disabled={disabled || undefined}
                        onClick={() => { if (!disabled) setOpen((current) => !current); }}
                        onKeyDown={(event) => {
                            if (disabled) return;
                            if (event.key === 'ArrowDown') { event.preventDefault(); setActive((index) => Math.min(filtered.length - 1, index + 1)); }
                            if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                if (!open) setOpen(true);
                                else if (filtered[active]) toggle(filtered[active]);
                            }
                        }}
                    >
                        <span className={values.length ? 'ax-select-value' : 'ax-ms-placeholder'}>{summary}</span>
                        <span className="ax-ms-caret"><Icon name="chevronDown" size={16} /></span>
                    </button>
                    {open && sheet ? <Sheet open title={label || 'Choose'} onClose={close}>{panel}</Sheet> : null}
                    {open && !sheet ? createPortal(panel, portalNode) : null}
                </div>
            )}
        </Field>
    );
}

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function monthGrid(year, month) {
    const first = new Date(year, month, 1);
    const startOffset = (first.getDay() + 6) % 7;
    const days = [];
    for (let index = 0; index < 42; index += 1) {
        const date = new Date(year, month, 1 - startOffset + index);
        days.push({ date, outside: date.getMonth() !== month });
    }
    return days;
}

const toYmd = (date) => {
    if (!date) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

/* A marked day is named in full, then by what it holds: "10 Oct 2026, 312 accounts". */
const markedDayName = (date, mark) => [`${date.getDate()} ${MONTHS_SHORT[date.getMonth()]} ${date.getFullYear()}`, mark].filter(Boolean).join(', ');

export function DateField({
    label,
    ariaLabel,
    value,
    onChange,
    range = false,
    start,
    end,
    withTime = false,
    placeholder,
    min,
    max,
    marks,
    marksLabel,
    openTo,
    clearLabel,
    disabled = false,
    error,
    help,
}) {
    const anchorRef = useRef(null);
    const popRef = useRef(null);
    const today = new Date();
    const selected = value ? toDate(value) : null;
    const minDate = min ? toDate(min) : null;
    const maxDate = max ? toDate(max) : null;
    const openDate = openTo ? toDate(openTo) : null;
    const [open, setOpen] = useState(false);
    const [cursor, setCursor] = useState(() => selected || new Date());
    const [rangeStart, setRangeStart] = useState(start ? toDate(start) : null);
    const [rangeEnd, setRangeEnd] = useState(end ? toDate(end) : null);
    const [time, setTime] = useState('16:20:55');
    const sheet = useMedia('(max-width: 904px)');
    const portalNode = useAnchorPortal();
    /* marks is { 'YYYY-MM-DD': 'label' }: the days that hold something. The
       note under the grid explains them, so it shows only when there are any. */
    const hasMarks = Boolean(marks) && Object.keys(marks).length > 0;
    const hasNote = Boolean(marksLabel) && hasMarks;
    const canClear = Boolean(clearLabel) && !range && Boolean(selected);
    const close = () => setOpen(false);
    useOutside(open && !sheet, [anchorRef, popRef], close);
    /* The note and the clear button change the popover's height, so it is
       placed again when either comes or goes. */
    useLayoutEffect(() => {
        if (!open || sheet || !anchorRef.current || !popRef.current) return undefined;
        const move = () => placePop(anchorRef.current, popRef.current);
        move();
        window.addEventListener('scroll', move, true);
        window.addEventListener('resize', move);
        return () => {
            window.removeEventListener('scroll', move, true);
            window.removeEventListener('resize', move);
        };
    }, [open, sheet, cursor, hasNote, canClear]);

    /* With openTo the calendar is turned to a month each time the picker
       opens: the selected date's, or openTo's while no date is selected, so a
       date cleared or chosen again from outside never opens on a stale month.
       Without openTo it stays on the month it was left on. */
    const openPicker = () => {
        if (!open && openDate) setCursor((range ? rangeStart : selected) || openDate);
        setOpen(true);
    };

    const display = range
        ? (formatRange(rangeStart, rangeEnd) || placeholder || 'dd-MMM-yyyy – dd-MMM-yyyy')
        : (selected ? `${formatDate(selected)}${withTime ? ` ${time}` : ''}` : (placeholder || 'dd-MMM-yyyy'));

    const dayAllowed = (date) => {
        if (minDate && date < new Date(minDate.getFullYear(), minDate.getMonth(), minDate.getDate())) return false;
        if (maxDate && date > new Date(maxDate.getFullYear(), maxDate.getMonth(), maxDate.getDate())) return false;
        return true;
    };

    const pickDay = (date) => {
        if (!dayAllowed(date)) return;
        if (range) {
            if (!rangeStart || (rangeStart && rangeEnd)) {
                setRangeStart(date);
                setRangeEnd(null);
                return;
            }
            if (date < rangeStart) {
                setRangeEnd(rangeStart);
                setRangeStart(date);
            } else {
                setRangeEnd(date);
            }
            return;
        }
        onChange?.(toYmd(date));
        if (!withTime) close();
    };

    const days = monthGrid(cursor.getFullYear(), cursor.getMonth());
    const needsDone = range || withTime;
    const panel = (
        <div className={sheet ? 'ax-dp' : 'ax-pop ax-dp-pop'} data-motion="in" ref={popRef}>
            <div className="ax-dp-head">
                <button type="button" className="ax-dp-step" aria-label="Previous month" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))}>
                    <Icon name="chevronLeft" size={16} />
                </button>
                <div className="ax-dp-switches">
                    <span className="ax-dp-switch">{MONTHS_SHORT[cursor.getMonth()]} {cursor.getFullYear()}</span>
                </div>
                <button type="button" className="ax-dp-step" aria-label="Next month" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))}>
                    <Icon name="chevronRight" size={16} />
                </button>
            </div>
            <div className="ax-dp-grid">
                {DOW.map((name) => <div key={name} className="ax-dp-dow">{name}</div>)}
                {days.map(({ date, outside }) => {
                    const inRange = range && rangeStart && rangeEnd && date >= rangeStart && date <= rangeEnd;
                    const isSelected = range
                        ? sameDay(date, rangeStart) || sameDay(date, rangeEnd)
                        : sameDay(date, selected);
                    const blocked = !dayAllowed(date);
                    const mark = hasMarks ? marks[toYmd(date)] : undefined;
                    const marked = mark != null;
                    return (
                        <button
                            key={date.toISOString()}
                            type="button"
                            className="ax-dp-day"
                            data-outside={outside || undefined}
                            data-today={sameDay(date, today) || undefined}
                            data-range={inRange || undefined}
                            data-has={marked || undefined}
                            title={mark || undefined}
                            aria-label={marked ? markedDayName(date, mark) : undefined}
                            aria-selected={isSelected || undefined}
                            disabled={blocked || undefined}
                            onClick={() => pickDay(date)}
                        >
                            {date.getDate()}
                        </button>
                    );
                })}
            </div>
            {hasNote ? <p className="ax-dp-note">{marksLabel}</p> : null}
            {withTime ? (
                <div className="ax-dp-time">
                    <span className="ax-dp-time-label">Time</span>
                    <input className="ax-dp-time-input" value={time} aria-label="Time" onChange={(event) => setTime(event.target.value)} />
                </div>
            ) : null}
            {needsDone || canClear ? (
                <div className="ax-pop-foot">
                    {canClear ? <Button label={clearLabel} variant="ghost" onClick={() => { onChange?.(''); close(); }} /> : null}
                    {needsDone ? (
                        <Button label="Done" onClick={() => {
                            if (range) onChange?.({ start: toYmd(rangeStart), end: toYmd(rangeEnd) });
                            else onChange?.(toYmd(selected));
                            close();
                        }} />
                    ) : null}
                </div>
            ) : null}
        </div>
    );

    return (
        <Field label={label} error={error} help={help} className="ax-dp ax-field-mono">
            {(id, describedBy) => (
                <div className="ax-combo-control" ref={anchorRef}>
                    <input
                        id={id}
                        className="ax-field-input"
                        readOnly
                        disabled={disabled || undefined}
                        value={selected || rangeStart ? display : ''}
                        placeholder={display}
                        aria-label={ariaLabel || label || 'Date'}
                        aria-describedby={describedBy}
                        aria-invalid={error ? 'true' : undefined}
                        onClick={() => { if (!disabled) openPicker(); }}
                        onKeyDown={(event) => {
                            if (disabled) return;
                            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openPicker(); }
                            if (event.key === 'Escape') { if (open) event.preventDefault(); close(); }
                        }}
                    />
                    <span className="ax-combo-caret"><Icon name="calendar" size={18} /></span>
                    {open && sheet ? (
                        <Sheet open title={label || ariaLabel || 'Date'} onClose={close}>{panel}</Sheet>
                    ) : null}
                    {open && !sheet ? createPortal(panel, portalNode) : null}
                </div>
            )}
        </Field>
    );
}

export function SearchField({ value, onChange, placeholder = 'Search', label = 'Search', disabled = false, maxLength }) {
    const inputRef = useRef(null);
    return (
        <div className="ax-search">
            <span className="ax-search-icon"><Icon name="search" size={18} /></span>
            <input
                ref={inputRef}
                type="search"
                value={value}
                placeholder={placeholder}
                aria-label={label}
                disabled={disabled || undefined}
                maxLength={maxLength}
                onChange={(event) => onChange(event.target.value)}
            />
            {value && !disabled ? (
                <IconButton
                    className="ax-search-clear"
                    icon="close"
                    size="sm"
                    label="Clear search"
                    /* The clear button leaves with the text, so focus returns to the input. */
                    onClick={() => { onChange(''); inputRef.current?.focus(); }}
                />
            ) : null}
        </div>
    );
}
