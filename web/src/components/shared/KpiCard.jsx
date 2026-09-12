import './kpi.css';

/* ───────────────────────────────────────────────────────────────────────
   KpiCard — THE single KPI card for the whole app.
   Existing accent palettes remain available; neutral follows the shared
   foundation for compact operational summaries.

   Props:
     accent  — neutral (quiet foundation surface), or violet | emerald |
               blue | amber | rose | teal | indigo | cyan
     finish  — optional gold | diamond | antique material for neutral cards
     icon    — an icon element (rendered inside the colour chip)
     label   — short metric caption
     value   — the big headline value (string/number/node)
     title   — hover tooltip (e.g. exact ₹ figure)
     sub      — small muted sub-line
     deltas  — array of { value:Number, label:String } growth pills (▲/▼)
   ─────────────────────────────────────────────────────────────────────── */

const ACCENTS = ['neutral', 'violet', 'emerald', 'blue', 'amber', 'rose', 'teal', 'indigo', 'cyan'];
const FINISHES = ['gold', 'diamond', 'antique'];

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
    surface = 'pearl',
    finish,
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
    const material = acc === 'neutral' && FINISHES.includes(finish) ? ` kpi--material kpi--finish-${finish}` : '';
    const pills = Array.isArray(deltas) ? deltas.filter((d) => d && Number.isFinite(Number(d.value))) : [];
    return (
        <article className={`kpi kpi--${acc}${material}${surface === 'pearl' ? ' kpi--foundation' : ''} ${className}`.trim()} {...rest}>
            {acc !== 'neutral' && surface !== 'pearl' && <span className="kpi__bar" aria-hidden />}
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
