import {
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import {
    IconCheck,
    IconChevD,
    IconPlus,
    IconSearch,
    IconX,
} from './Icons.jsx';
import './searchable-select.css';

const normalizeText = (value) => String(value ?? '').trim().toLocaleLowerCase();

const keepOptionClickAlive = (event) => {
    // Options stay non-focusable while aria-activedescendant owns keyboard focus.
    // Prevent the wrapper blur from unmounting the panel before click can select.
    event.preventDefault();
};

const normalizeCreatedOption = (result, fallbackLabel) => {
    const candidate = result?.option ?? result;
    if (candidate && typeof candidate === 'object') {
        const value = candidate.value ?? candidate.id;
        if (value !== undefined && value !== null && String(value).trim()) {
            return {
                ...candidate,
                value,
                label: String(candidate.label ?? candidate.value ?? fallbackLabel).trim(),
            };
        }
    }

    if (candidate !== undefined && candidate !== null && String(candidate).trim()) {
        return { value: candidate, label: String(candidate).trim() };
    }

    return null;
};

/**
 * Searchable dropdown - single or multi select.
 *
 * `onCreateOption` turns a non-matching search into an async create action.
 * It may return an option, `{ option }`, or a primitive value. The new option
 * is cached locally and selected immediately while the parent refreshes its
 * canonical option list.
 */
export const SearchableSelect = ({
    id,
    multi = false,
    value,
    onChange,
    options = [],
    placeholder = 'Select...',
    disabled = false,
    allowClear = true,
    clearable,
    searchable = true,
    error,
    errorId,
    required = false,
    ariaLabel,
    ariaLabelledBy,
    ariaDescribedBy,
    searchPlaceholder = 'Type to search...',
    searchAriaLabel,
    emptyLabel = 'No matches.',
    loading = false,
    loadingLabel = 'Loading options...',
    /* A FAILED options fetch is not an empty result. Without this the caller
       passes options=[] and the listbox says "No matches." — telling the
       operator there are no branches/vendors when the request actually failed
       (STATE_PATTERNS: a failed request shows a message + Retry, never a
       silent empty state). */
    optionsError = null,
    optionsErrorLabel = 'Options could not be loaded.',
    onRetryOptions,
    onCreateOption,
    createOptionLabel = (query) => `Add “${query}”`,
    createActionLabel = 'Add new option',
    createTriggerLabel,
    createAriaLabel,
    createActionVariant = 'button',
    createInputPlaceholder = 'Enter a new value...',
    createSubmitLabel = 'Add value',
    createErrorMessage = "Couldn't add this option. Try again.",
    onOpenChange,
}) => {
    const generatedId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
    const controlId = id || `ss-${generatedId}`;
    const listboxId = `${controlId}-listbox`;
    const resolvedErrorId = errorId || `${controlId}-error`;

    const [open, setOpen] = useState(false);
    const [q, setQ] = useState('');
    const [highlight, setHighlight] = useState(0);
    const [flipUp, setFlipUp] = useState(false);
    const [creating, setCreating] = useState(false);
    const [createError, setCreateError] = useState('');
    const [createdOptions, setCreatedOptions] = useState([]);
    const [createMode, setCreateMode] = useState(false);

    const wrapRef = useRef(null);
    const triggerRef = useRef(null);
    const inputRef = useRef(null);
    const listRef = useRef(null);
    const typeaheadRef = useRef({ text: '', at: 0 });

    const safeOptions = Array.isArray(options) ? options : [];
    const mergedOptions = useMemo(() => {
        const next = [...safeOptions];
        createdOptions.forEach((created) => {
            const exists = next.some((option) => (
                option.value === created.value
                || normalizeText(option.label) === normalizeText(created.label)
            ));
            if (!exists) next.push(created);
        });
        return next;
    }, [safeOptions, createdOptions]);

    const arrVal = multi ? (Array.isArray(value) ? value : []) : null;
    const arrValSet = useMemo(() => new Set(arrVal || []), [arrVal]);
    const single = !multi ? mergedOptions.find((option) => option.value === value) : null;
    const selectedCount = multi ? selectedCountOf(mergedOptions, arrValSet) : 0;
    const singleSelected = multi && selectedCount === 1
        ? mergedOptions.find((option) => arrValSet.has(option.value))
        : null;

    const filtered = useMemo(() => {
        if (!searchable || !q) return mergedOptions;
        const term = normalizeText(q);
        return mergedOptions.filter((option) => (
            normalizeText(option.label).includes(term)
            || normalizeText(option.hint).includes(term)
            || normalizeText(option.value).includes(term)
        ));
    }, [mergedOptions, q, searchable]);

    const trimmedQuery = q.trim();
    const hasExactMatch = useMemo(() => {
        if (!trimmedQuery) return false;
        const queryKey = normalizeText(trimmedQuery);
        return mergedOptions.some((option) => (
            normalizeText(option.label) === queryKey
            || normalizeText(option.value) === queryKey
        ));
    }, [mergedOptions, trimmedQuery]);
    const supportsCreate = searchable && typeof onCreateOption === 'function';
    const textCreateAction = createActionVariant === 'text';
    const canCreate = supportsCreate
        && Boolean(trimmedQuery)
        && !hasExactMatch
        && !loading
        && !optionsError;

    const filteredSelectedCount = multi
        ? filtered.reduce((count, option) => count + (arrValSet.has(option.value) ? 1 : 0), 0)
        : 0;
    const allFilteredSelected = multi
        && filtered.length > 0
        && filteredSelectedCount === filtered.length;
    const multiCountLabel = q ? `${filtered.length} found` : `${filtered.length} available`;
    const multiActionLabel = q ? 'Select filtered' : 'Select all';

    const setPanelOpen = useCallback((nextOpen, { returnFocus = false } = {}) => {
        setOpen(nextOpen);
        onOpenChange?.(nextOpen);
        if (!nextOpen) {
            setQ('');
            setCreateError('');
            setCreateMode(false);
            if (returnFocus) {
                window.requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
            }
        }
    }, [onOpenChange]);

    useEffect(() => {
        if (import.meta.env.DEV && safeOptions.length > 0) {
            const seen = new Map();
            safeOptions.forEach((option, index) => {
                const key = typeof option.value === 'object' ? null : String(option.value);
                if (key !== null) {
                    if (seen.has(key)) {
                        console.warn(
                            `SearchableSelect: Duplicate option value "${key}" at indices ${seen.get(key)} and ${index}. `
                            + 'This may cause unexpected selection behavior.',
                        );
                    } else {
                        seen.set(key, index);
                    }
                }
            });
        }
    }, [safeOptions]);

    useEffect(() => {
        if (!open) return undefined;
        const onDown = (event) => {
            if (wrapRef.current && !wrapRef.current.contains(event.target)) {
                setPanelOpen(false);
            }
        };
        document.addEventListener('mousedown', onDown);
        return () => document.removeEventListener('mousedown', onDown);
    }, [open, setPanelOpen]);

    const choose = useCallback((option) => {
        if (multi) {
            const next = new Set(arrVal);
            if (next.has(option.value)) next.delete(option.value);
            else next.add(option.value);
            onChange?.([...next], option);
            inputRef.current?.focus({ preventScroll: true });
        } else {
            onChange?.(option.value, option);
            setPanelOpen(false, { returnFocus: true });
        }
    }, [multi, arrVal, onChange, setPanelOpen]);

    const createOption = useCallback(async () => {
        if (!canCreate || creating) return;
        setCreating(true);
        setCreateError('');
        try {
            const result = await onCreateOption(trimmedQuery);
            const created = normalizeCreatedOption(result, trimmedQuery);
            if (!created) throw new Error('Create option returned no value');

            setCreatedOptions((current) => [...current, created]);
            if (multi) {
                const next = new Set(arrVal);
                next.add(created.value);
                onChange?.([...next], created);
                setQ('');
                setHighlight(0);
                window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
            } else {
                onChange?.(created.value, created);
                setPanelOpen(false, { returnFocus: true });
            }
        } catch {
            setCreateError(createErrorMessage);
        } finally {
            setCreating(false);
        }
    }, [
        canCreate,
        creating,
        onCreateOption,
        trimmedQuery,
        multi,
        arrVal,
        onChange,
        setPanelOpen,
        createErrorMessage,
    ]);

    const startCreate = useCallback(() => {
        setCreateMode(true);
        setCreateError('');
        setQ('');
        setHighlight(0);
        window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    }, []);

    const cancelCreate = useCallback(() => {
        setCreateMode(false);
        setCreateError('');
        setQ('');
        setHighlight(0);
        window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    }, []);

    useLayoutEffect(() => {
        if (!open || !wrapRef.current) return undefined;

        const updatePlacement = () => {
            const rect = wrapRef.current?.getBoundingClientRect();
            if (!rect) return;
            const spaceBelow = window.innerHeight - rect.bottom;
            const spaceAbove = rect.top;
            setFlipUp(spaceBelow < 260 && spaceAbove > spaceBelow);
        };

        updatePlacement();
        window.addEventListener('resize', updatePlacement);
        window.addEventListener('scroll', updatePlacement, true);
        return () => {
            window.removeEventListener('resize', updatePlacement);
            window.removeEventListener('scroll', updatePlacement, true);
        };
    }, [open]);

    useEffect(() => {
        if (!open) return;
        const isMobile = typeof window !== 'undefined' && window.innerWidth <= 767;
        if (!isMobile && searchable) {
            window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
        }
        const selectedIndex = !multi
            ? filtered.findIndex((option) => option.value === value)
            : -1;
        setHighlight(Math.max(0, selectedIndex));
    }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        setHighlight((current) => Math.max(0, Math.min(current, filtered.length - 1)));
    }, [filtered.length]);

    useEffect(() => {
        if (!open || !listRef.current) return;
        const element = listRef.current.querySelector(`[data-idx="${highlight}"]`);
        element?.scrollIntoView({ block: 'nearest' });
    }, [highlight, open]);

    const clearAll = (event) => {
        event?.stopPropagation();
        onChange?.(multi ? [] : '', null);
        setCreateError('');
        triggerRef.current?.focus({ preventScroll: true });
    };

    const moveHighlight = (direction) => {
        if (!filtered.length) return;
        setHighlight((current) => {
            if (direction > 0) return current >= filtered.length - 1 ? 0 : current + 1;
            return current <= 0 ? filtered.length - 1 : current - 1;
        });
    };

    const navigateOptions = (event) => {
        if (!open || event.target === inputRef.current || !filtered.length) return false;
        if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            setHighlight(event.key === 'Home' ? 0 : filtered.length - 1);
            return true;
        }
        if (searchable || event.key.length !== 1 || event.key === ' '
            || event.ctrlKey || event.metaKey || event.altKey) return false;
        const now = Date.now();
        const previous = now - typeaheadRef.current.at < 700 ? typeaheadRef.current.text : '';
        const typed = previous + event.key.toLocaleLowerCase();
        typeaheadRef.current = { text: typed, at: now };
        const query = [...typed].every((character) => character === typed[0]) ? typed[0] : typed;
        const start = query.length === 1 ? highlight + 1 : highlight;
        for (let step = 0; step < filtered.length; step += 1) {
            const index = (start + step) % filtered.length;
            if (!filtered[index].disabled && String(filtered[index].label).toLocaleLowerCase().startsWith(query)) {
                setHighlight(index);
                break;
            }
        }
        event.preventDefault();
        return true;
    };

    const handleTriggerKeyDown = (event) => {
        if (disabled) return;
        if (navigateOptions(event)) return;
        if (event.key === 'Escape' && open) {
            event.preventDefault();
            setPanelOpen(false, { returnFocus: true });
            return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) setPanelOpen(true);
            else moveHighlight(event.key === 'ArrowDown' ? 1 : -1);
            return;
        }
        if (!open && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            setPanelOpen(true);
            return;
        }
        if (open && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            if (filtered[highlight]) choose(filtered[highlight]);
            else if (canCreate) createOption();
        }
    };

    const handlePanelKeyDown = (event) => {
        if (navigateOptions(event)) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            setPanelOpen(false, { returnFocus: true });
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            moveHighlight(event.key === 'ArrowDown' ? 1 : -1);
        } else if (event.key === 'Enter' && event.target === inputRef.current) {
            event.preventDefault();
            if (createMode && canCreate) createOption();
            else if (filtered[highlight]) choose(filtered[highlight]);
            else if (canCreate) createOption();
        }
    };

    const hasSelection = multi ? selectedCount > 0 : Boolean(single);
    const canClear = clearable ?? allowClear;
    const highlightedOptionId = open && filtered[highlight]
        ? `${listboxId}-option-${highlight}`
        : undefined;
    const describedBy = [ariaDescribedBy, error ? resolvedErrorId : null]
        .filter(Boolean)
        .join(' ') || undefined;
    const fallbackAriaLabel = `Select option${hasSelection
        ? ` (${multi ? `${selectedCount} selected` : single?.label || 'selected'})`
        : ''}`;

    return (
        <div
            className={[
                'ss ss--foundation',
                multi ? 'is-multi' : '',
                open ? 'is-open' : '',
                flipUp ? 'ss-flip-up' : '',
                disabled ? 'is-disabled' : '',
                error ? 'is-err' : '',
                searchable ? '' : 'ss-no-search',
                canClear && hasSelection ? 'has-clear' : '',
            ].filter(Boolean).join(' ')}
            ref={wrapRef}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setPanelOpen(false);
            }}
        >
            <div className="ss-control">
                <button
                    ref={triggerRef}
                    id={controlId}
                    type="button"
                    className="ss-trigger"
                    onClick={() => !disabled && setPanelOpen(!open)}
                    onKeyDown={handleTriggerKeyDown}
                    disabled={disabled}
                    role="combobox"
                    aria-expanded={open}
                    aria-haspopup="listbox"
                    aria-controls={listboxId}
                    aria-label={ariaLabelledBy ? undefined : (ariaLabel || fallbackAriaLabel)}
                    aria-labelledby={ariaLabelledBy}
                    aria-describedby={describedBy}
                    aria-activedescendant={highlightedOptionId}
                    aria-invalid={error ? 'true' : undefined}
                    aria-required={required || undefined}
                    aria-busy={loading || creating || undefined}
                >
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
                    <IconChevD size={12} />
                </button>

                {canClear && hasSelection && !disabled && (
                    <button
                        type="button"
                        className="ss-clear"
                        onClick={clearAll}
                        aria-label={multi ? 'Clear all selected options' : 'Clear selected option'}
                        title={multi ? 'Clear all' : 'Clear'}
                    >
                        <IconX size={12} />
                    </button>
                )}
            </div>

            {open && (
                <div
                    className="ss-panel"
                    onClick={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onKeyDown={handlePanelKeyDown}
                >
                    {searchable && (
                        <div className="ss-search">
                            <IconSearch size={12} />
                            <input
                                ref={inputRef}
                                type="text"
                                value={q}
                                onChange={(event) => {
                                    setQ(event.target.value);
                                    setHighlight(0);
                                    setCreateError('');
                                }}
                                placeholder={createMode ? createInputPlaceholder : searchPlaceholder}
                                aria-label={searchAriaLabel || (ariaLabel ? `Search ${ariaLabel}` : 'Search options')}
                                aria-controls={listboxId}
                                aria-activedescendant={highlightedOptionId}
                                aria-autocomplete="list"
                                autoComplete="off"
                            />
                            {q && !creating && (
                                <button
                                    type="button"
                                    className="ss-search-clear"
                                    onClick={() => {
                                        setQ('');
                                        setHighlight(0);
                                        setCreateError('');
                                        inputRef.current?.focus({ preventScroll: true });
                                    }}
                                    aria-label="Clear search"
                                >
                                    <IconX size={12} />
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
                                    <button
                                        type="button"
                                        className={`ss-clear-all ss-select-all ${allFilteredSelected ? 'is-complete' : ''}`}
                                        aria-label={`${multiActionLabel}: ${multiCountLabel}`}
                                        aria-pressed={allFilteredSelected}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            const next = new Set(arrVal);
                                            filtered.forEach((option) => next.add(option.value));
                                            onChange?.([...next]);
                                        }}
                                    >
                                        <IconCheck size={11} /> <span>{multiActionLabel}</span>
                                    </button>
                                )}
                                {selectedCount > 0 && (
                                    <button type="button" className="ss-clear-all ss-clear-selected" onClick={clearAll} aria-label="Clear selected options">
                                        <IconX size={11} /> <span>Clear</span>
                                    </button>
                                )}
                            </div>
                        </div>
                    )}

                    <ul
                        className="ss-list"
                        ref={listRef}
                        role="listbox"
                        id={listboxId}
                        aria-multiselectable={multi || undefined}
                        aria-label={ariaLabel || 'Options'}
                    >
                        {loading && <li className="ss-empty" role="presentation">{loadingLabel}</li>}
                        {!loading && optionsError && (
                            <li className="ss-empty ss-empty--error" role="alert">
                                <span>{typeof optionsError === 'string' ? optionsError : optionsErrorLabel}</span>
                                {onRetryOptions && (
                                    <button type="button" className="ss-retry" onClick={onRetryOptions}>
                                        Try again
                                    </button>
                                )}
                            </li>
                        )}
                        {!loading && !optionsError && filtered.length === 0 && (
                            <li className="ss-empty" role="presentation">
                                {canCreate ? 'No existing matches.' : emptyLabel}
                            </li>
                        )}
                        {!loading && filtered.map((option, index) => {
                            const selected = multi
                                ? arrValSet.has(option.value)
                                : option.value === value;
                            return (
                                <li
                                    key={`${String(option.value)}-${index}`}
                                    id={`${listboxId}-option-${index}`}
                                    role="option"
                                    aria-selected={selected}
                                    data-idx={index}
                                    className={`ss-opt ${index === highlight ? 'is-hl' : ''} ${selected ? 'is-sel' : ''}`}
                                    onMouseEnter={() => setHighlight(index)}
                                    onMouseDown={keepOptionClickAlive}
                                    onClick={() => choose(option)}
                                >
                                    {multi && (
                                        <span className={`ss-tick ${selected ? 'is-on' : ''}`} aria-hidden>
                                            {selected && <IconCheck size={10} />}
                                        </span>
                                    )}
                                    <span className="ss-opt-label">
                                        {option.label}
                                        {option.hint && <span className="ss-opt-hint">{option.hint}</span>}
                                    </span>
                                    {!multi && selected && <IconCheck size={12} />}
                                </li>
                            );
                        })}
                    </ul>

                    {(supportsCreate || creating || createError) && (
                        <div
                            className={[
                                'ss-create-row',
                                createMode ? 'is-active' : '',
                                textCreateAction ? 'is-text-action' : '',
                            ].filter(Boolean).join(' ')}
                            aria-live="polite"
                        >
                            {createMode && (
                                <div className="ss-create-copy">
                                    <strong>{createActionLabel}</strong>
                                    <span>
                                        {hasExactMatch
                                            ? 'This value already exists. Select it from the list.'
                                            : 'Type the new value in the field above.'}
                                    </span>
                                </div>
                            )}
                            <div className="ss-create-actions">
                                {createMode && (
                                    <button
                                        type="button"
                                        className="ss-create-cancel"
                                        onClick={cancelCreate}
                                        disabled={creating}
                                    >
                                        Cancel
                                    </button>
                                )}
                                <button
                                    type="button"
                                    className="ss-create"
                                    onClick={canCreate ? createOption : startCreate}
                                    disabled={creating || (createMode && !canCreate)}
                                    aria-busy={creating || undefined}
                                    aria-label={createAriaLabel || (canCreate
                                        ? createOptionLabel(trimmedQuery)
                                        : createActionLabel)}
                                >
                                    {!textCreateAction && <IconPlus size={14} aria-hidden />}
                                    <span>{creating
                                        ? 'Adding...'
                                        : createMode
                                            ? createSubmitLabel
                                            : createTriggerLabel || (canCreate
                                                ? createOptionLabel(trimmedQuery)
                                                : createActionLabel)}</span>
                                </button>
                            </div>
                            {createError && <p className="ss-create-error" role="alert">{createError}</p>}
                        </div>
                    )}
                </div>
            )}

            {error && <p id={resolvedErrorId} className="ss-error" role="alert">{error}</p>}
        </div>
    );
};

const selectedCountOf = (options, set) => {
    let count = 0;
    options.forEach((option) => {
        if (set.has(option.value)) count += 1;
    });
    return count;
};

export default SearchableSelect;
