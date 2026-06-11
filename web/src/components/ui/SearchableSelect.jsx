import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { IconChevD, IconSearch, IconX, IconCheck } from './Icons.jsx';

/**
 * Searchable dropdown - single OR multi select.
 *
 * Multi-select trigger shows "N selected" only (no pills) so the
 * trigger height never changes when items are added/removed.  The panel
 * stays open across clicks in multi mode - only closes on outside click
 * or Escape.
 */
export const SearchableSelect = ({
    multi = false,
    value, onChange,
    options = [],
    placeholder = 'Select...',
    disabled = false,
    allowClear = true,
    searchable = true,
    error,
}) => {
    const [open, setOpen]           = useState(false);
    const [q, setQ]                 = useState('');
    const [highlight, setHighlight] = useState(0);
    const [flipUp, setFlipUp]       = useState(false);
    const [alignRight, setAlignRight] = useState(false);
    const [panelMaxHeight, setPanelMaxHeight] = useState('');
    const wrapRef  = useRef(null);
    const inputRef = useRef(null);
    const listRef  = useRef(null);
    const selectId = useId().replace(/:/g, '');
    const listboxId = `${selectId}-listbox`;

    const arrVal       = multi ? (Array.isArray(value) ? value : []) : null;
    const arrValSet    = useMemo(() => new Set(arrVal || []), [arrVal]);
    const single       = !multi ? options.find((o) => o.value === value) : null;
    const selectedCount = multi ? selectedCountOf(options, arrValSet) : 0;
    const singleSelected = multi
        ? (selectedCount === 1 ? options.find((o) => arrValSet.has(o.value)) : null)
        : null;

    const filtered = useMemo(() => {
        if (!searchable || !q) return options;
        const t = q.toLowerCase();
        return options.filter((o) =>
            (o.label || '').toLowerCase().includes(t) ||
            (o.hint  || '').toLowerCase().includes(t) ||
            String(o.value).toLowerCase().includes(t),
        );
    }, [options, q, searchable]);

    const filteredSelectedCount = multi
        ? filtered.reduce((n, o) => n + (arrValSet.has(o.value) ? 1 : 0), 0)
        : 0;
    const allFilteredSelected = multi && filtered.length > 0 && filteredSelectedCount === filtered.length;
    const multiCountLabel = q ? `${filtered.length} found` : `${filtered.length} available`;
    const multiActionLabel = q ? 'Select filtered' : 'Select all';

    /* ─── Dev-only: detect duplicate primitive values ──────────────── */
    useEffect(() => {
        if (process.env.NODE_ENV === 'development' && options.length > 0) {
            const seen = new Map();
            options.forEach((opt, idx) => {
                const val = opt.value;
                const key = typeof val === 'object' ? null : String(val);
                if (key !== null) {
                    if (seen.has(key)) {
                        console.warn(
                            `SearchableSelect: Duplicate option value "${key}" at indices ${seen.get(key)} and ${idx}. ` +
                            `This may cause unexpected behavior with React keys.`
                        );
                    } else {
                        seen.set(key, idx);
                    }
                }
            });
        }
    }, [options]);

    /* ─── Outside-click closes the panel (only depends on `open`) ──── */
    useEffect(() => {
        if (!open) return;
        const onDown = (e) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target)) {
                setOpen(false);
                setQ('');
            }
        };
        document.addEventListener('mousedown', onDown);
        return () => document.removeEventListener('mousedown', onDown);
    }, [open]);

    /* `choose` must be declared BEFORE the keyboard-nav effect below
       references it in its deps array — otherwise TDZ throws on render. */
    const choose = useCallback((opt) => {
        if (multi) {
            const next = new Set(arrVal);
            if (next.has(opt.value)) next.delete(opt.value);
            else                     next.add(opt.value);
            onChange?.([...next]);
            // Multi-mode: stay open, refocus the search.  Outside click closes.
        } else {
            onChange?.(opt.value);
            setOpen(false);
            setQ('');
        }
    }, [multi, arrVal, onChange]);

    /* ─── Keyboard nav (Esc / Arrow / Enter) ──────────────────────── */
    useEffect(() => {
        if (!open) return;
        const onKey = (e) => {
            if (e.key === 'Escape') { setOpen(false); setQ(''); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight((h) => Math.min(filtered.length - 1, h + 1)); }
            else if (e.key === 'ArrowUp')   { e.preventDefault(); setHighlight((h) => Math.max(0, h - 1)); }
            else if (e.key === 'Enter')     { e.preventDefault(); if (filtered[highlight]) choose(filtered[highlight]); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, filtered, highlight, choose]);

    useLayoutEffect(() => {
        if (!open || !wrapRef.current) return;

        const updatePlacement = () => {
            const rect = wrapRef.current?.getBoundingClientRect();
            if (!rect) return;
            const spaceBelow = window.innerHeight - rect.bottom;
            const spaceAbove = rect.top;
            const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
            const gutter = 16;
            const panelWidth = Math.max(rect.width, 240);
            const nextFlipUp = spaceBelow < 260 && spaceAbove > spaceBelow;
            const availableHeight = nextFlipUp ? spaceAbove : spaceBelow;

            setFlipUp(nextFlipUp);
            setAlignRight(
                rect.left + panelWidth > viewportWidth - gutter &&
                rect.right - panelWidth >= gutter,
            );
            setPanelMaxHeight(`${Math.max(160, Math.min(430, availableHeight - 12))}px`);
        };

        updatePlacement();
        window.addEventListener('resize', updatePlacement);
        window.addEventListener('scroll', updatePlacement, true);
        return () => {
            window.removeEventListener('resize', updatePlacement);
            window.removeEventListener('scroll', updatePlacement, true);
        };
    }, [open]);

    /* ─── Focus on open + scroll highlight into view ──────────────── */
    useEffect(() => {
        if (open) {
            const isMobile = typeof window !== 'undefined' && window.innerWidth <= 767;
            if (!isMobile && searchable) setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
            const idx = !multi
                ? filtered.findIndex((o) => o.value === value)
                : -1;
            setHighlight(Math.max(0, idx));
        }
    }, [open]); // eslint-disable-line

    useEffect(() => {
        if (!open || !listRef.current) return;
        const el = listRef.current.querySelector(`[data-idx="${highlight}"]`);
        el?.scrollIntoView({ block: 'nearest' });
    }, [highlight, open]);

    const clearAll = (e) => {
        e?.stopPropagation();
        onChange?.(multi ? [] : '');
    };

    const hasSelection = multi ? selectedCount > 0 : !!single;

    const highlightedOptId = open && filtered[highlight] ? `${selectId}-opt-${highlight}` : undefined;
    const rootStyle = panelMaxHeight ? { '--ss-panel-max-height': panelMaxHeight } : undefined;

    return (
        <div
            className={`ss ${multi ? 'is-multi' : ''} ${open ? 'is-open' : ''} ${flipUp ? 'ss-flip-up' : ''} ${alignRight ? 'ss-align-right' : ''} ${disabled ? 'is-disabled' : ''} ${error ? 'is-err' : ''} ${searchable ? '' : 'ss-no-search'}`}
            ref={wrapRef}
            style={rootStyle}
        >
            <button type="button" className="ss-trigger"
                    onClick={() => !disabled && setOpen((o) => !o)}
                    disabled={disabled}
                    role="combobox"
                    aria-expanded={open}
                    aria-haspopup="listbox"
                    aria-controls={listboxId}
                    aria-label={`Select option${hasSelection ? ` (${multi ? selectedCount + ' selected' : single?.label || 'selected'})` : ''}`}
                    aria-activedescendant={highlightedOptId}>
                {multi ? (
                    selectedCount === 0
                        ? <span className="ss-placeholder">{placeholder}</span>
                        : selectedCount === 1
                            ? <span className="ss-val">{singleSelected?.label || '1 selected'}</span>
                            : <span className="ss-val">{selectedCount} selected</span>
                ) : (
                    single
                        ? <span className="ss-val">{single.label}</span>
                        : <span className="ss-placeholder">{placeholder}</span>
                )}

                {allowClear && hasSelection && !disabled && (
                    <span className="ss-clear" onClick={clearAll}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                              if (e.key !== 'Enter' && e.key !== ' ') return;
                              e.preventDefault();
                              clearAll(e);
                          }}
                          title={multi ? 'Clear all' : 'Clear'}>
                        <IconX size={12}/>
                    </span>
                )}
                <IconChevD size={12} />
            </button>

            {open && (
                /* stopPropagation: when SS is rendered inside a <label>,
                   bubbled clicks would otherwise reach the label and the
                   browser would re-dispatch them to the trigger button -
                   which would toggle the panel closed. */
                <div className="ss-panel"
                     onClick={(e) => e.stopPropagation()}
                     onMouseDown={(e) => e.stopPropagation()}>
                    {searchable && (
                        <div className="ss-search">
                            <IconSearch size={12} />
                            <input
                                ref={inputRef}
                                type="text"
                                value={q}
                                onChange={(e) => { setQ(e.target.value); setHighlight(0); }}
                                placeholder="Type to search..."
                            />
                            {q && (
                                <button type="button" className="ss-search-clear"
                                        onClick={() => setQ('')} aria-label="Clear search">
                                    <IconX size={12}/>
                                </button>
                            )}
                        </div>
                    )}

                    {multi && (
                        <div className="ss-multi-foot">
                            <span className="ss-multi-count">
                                <strong>{filtered.length}</strong> {q ? 'found' : 'available'}
                                {selectedCount > 0 && <em>{selectedCount} selected</em>}
                            </span>
                            <div className="ss-multi-actions">
                                {filtered.length > 0 && (
                                    <button type="button"
                                            className={`ss-clear-all ss-select-all ${allFilteredSelected ? 'is-complete' : ''}`}
                                            aria-label={multiCountLabel ? `${multiActionLabel}: ${multiCountLabel}` : multiActionLabel}
                                            aria-pressed={allFilteredSelected}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                // Select all currently filtered options
                                                const next = new Set(arrVal);
                                                for (const o of filtered) next.add(o.value);
                                                onChange?.([...next]);
                                            }}>
                                        <IconCheck size={11}/> <span>{multiActionLabel}</span>
                                    </button>
                                )}
                                {selectedCount > 0 && (
                                    <button type="button" className="ss-clear-all ss-clear-selected" onClick={clearAll}>
                                        <IconX size={11}/> <span>Clear</span>
                                    </button>
                                )}
                            </div>
                        </div>
                    )}

                    <ul className="ss-list" ref={listRef} role="listbox" id={listboxId}>
                        {filtered.length === 0 && <li className="ss-empty">No matches.</li>}
                        {filtered.map((o, i) => {
                            const sel = multi ? arrValSet.has(o.value) : (o.value === value);
                            return (
                                <li key={`${i}-${o.value}`}
                                    id={`${selectId}-opt-${i}`}
                                    role="option"
                                    aria-selected={sel}
                                    data-idx={i}
                                    className={`ss-opt ${i === highlight ? 'is-hl' : ''} ${sel ? 'is-sel' : ''}`}
                                    onMouseEnter={() => setHighlight(i)}
                                    onClick={() => choose(o)}>
                                    {multi && (
                                        <span className={`ss-tick ${sel ? 'is-on' : ''}`}>
                                            {sel && <IconCheck size={10}/>}
                                        </span>
                                    )}
                                    <span className="ss-opt-label">
                                        {o.label}
                                        {o.hint && <span className="ss-opt-hint">{o.hint}</span>}
                                    </span>
                                    {!multi && sel && <IconCheck size={12} />}
                                </li>
                            );
                        })}
                    </ul>
                </div>
            )}
            {error && <em className="ss-error">{error}</em>}
        </div>
    );
};

const selectedCountOf = (options, set) => {
    let n = 0;
    for (const o of options) if (set.has(o.value)) n++;
    return n;
};

export default SearchableSelect;
