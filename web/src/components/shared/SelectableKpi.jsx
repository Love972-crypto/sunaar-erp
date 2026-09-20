import { Link } from 'react-router-dom';
import './kpi.css';

/* ───────────────────────────────────────────────────────────────────────
   SelectableKpi — the clickable-KPI pattern (U112). KpiCard stays THE
   single KPI card; this wrapper only makes one card a control: a filter
   tile that toggles a filter, a tab over a list, or a drill link. The card
   goes inside as children:

     <SelectableKpi selected={on} onSelect={toggle} aria-label="…">
         <KpiCard label="…" value={…} />
     </SelectableKpi>

   Props:
     selected   — the filter or tab this card stands for is applied. Shown
                  as a stronger border plus a gold inset bar (.is-on).
     onSelect   — click handler of the button.
     to         — render a router Link (drill-down) instead of a button;
                  a link has no selected state of its own.
     role       — 'tab' for a tab strip: the caller passes aria-selected and
                  no aria-pressed is added. Otherwise a button announces
                  aria-pressed={selected}.
     disabled   — the card cannot be chosen (for example a type that is not
                  configured). Say why in disabledReason: it becomes the
                  tooltip and is read after the accessible name.
   Any other prop (aria-label, aria-controls, id, …) reaches the element.
   Styles: .kpi-select in kpi.css, token-only and unscoped.
   ─────────────────────────────────────────────────────────────────────── */
export const SelectableKpi = ({
    selected = false,
    onSelect,
    to,
    role,
    disabled = false,
    disabledReason,
    className = '',
    children,
    ...rest
}) => {
    const classes = ['kpi-select', selected ? 'is-on' : '', disabled ? 'is-disabled' : '', className]
        .filter(Boolean).join(' ');
    if (to && !disabled) {
        return <Link {...rest} className={classes} to={to}>{children}</Link>;
    }
    const reason = disabled && typeof disabledReason === 'string' && disabledReason.trim() ? disabledReason.trim() : undefined;
    const ariaLabel = rest['aria-label'] && reason ? `${rest['aria-label']} ${reason}` : rest['aria-label'];
    return (
        <button
            {...rest}
            type="button"
            role={role}
            className={classes}
            aria-pressed={role ? undefined : Boolean(selected)}
            aria-label={ariaLabel}
            title={reason ?? rest.title}
            disabled={disabled}
            onClick={disabled ? undefined : onSelect}
        >
            {children}
        </button>
    );
};

export default SelectableKpi;
