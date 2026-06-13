import './kpi.css';

/* ───────────────────────────────────────────────────────────────────────
   KpiCard — THE single KPI card for the whole app.
   Colorful + premium + consistent. Every KPI everywhere uses this one
   component, so spacing / typography / icon / colour / layout are identical
   by construction.

   Props:
     accent  — semantic colour: violet | emerald | blue | amber | rose |
               teal | indigo | cyan   (drives the icon chip + top bar + tint)
     icon    — an icon element (rendered inside the colour chip)
     label   — small uppercase caption
     value   — the big headline value (string/number/node)
     title   — hover tooltip (e.g. exact ₹ figure)
     sub      — small muted sub-line
     deltas  — array of { value:Number, label:String } growth pills (▲/▼)
   ─────────────────────────────────────────────────────────────────────── */

const ACCENTS = ['violet', 'emerald', 'blue', 'amber', 'rose', 'teal', 'indigo', 'cyan'];

const DeltaPill = ({ value, label }) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    const dir = n > 0.05 ? 'up' : n < -0.05 ? 'down' : 'flat';
    const arrow = dir === 'up' ? '▲' : dir === 'down' ? '▼' : '■';
    return (
        <span className={`kpi-delta kpi-delta--${dir}`} title={label ? `${label}: ${n.toFixed(1)}%` : undefined}>
            <span className="kpi-delta__arrow" aria-hidden>{arrow}</span>
            {Math.abs(n).toFixed(1)}%{label ? ` ${label}` : ''}
        </span>
    );
};

export const KpiCard = ({
    accent = 'violet',
    icon,
    label,
    value,
    title,
    sub,
    deltas,
    className = '',
    ...rest
}) => {
    const acc = ACCENTS.includes(accent) ? accent : 'violet';
    const pills = Array.isArray(deltas) ? deltas.filter((d) => d && Number.isFinite(Number(d.value))) : [];
    return (
        <article className={`kpi kpi--${acc} ${className}`.trim()} {...rest}>
            <span className="kpi__bar" aria-hidden />
            <div className="kpi__head">
                <span className="kpi__label">{label}</span>
                {icon && <span className="kpi__icon" aria-hidden>{icon}</span>}
            </div>
            <div className="kpi__value" title={title}>{value}</div>
            {(pills.length > 0 || sub) && (
                <div className="kpi__foot">
                    {pills.map((d, i) => <DeltaPill key={i} value={d.value} label={d.label} />)}
                    {sub && <span className="kpi__sub">{sub}</span>}
                </div>
            )}
        </article>
    );
};

export default KpiCard;
