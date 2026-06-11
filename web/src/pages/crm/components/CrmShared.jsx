import { AnimatePresence, motion } from 'framer-motion';

import { AnimatedRupee, AppButton, KpiCard } from '../../../components/shared/index.js';
import { SalesDateField } from '../../../components/sales/SalesDateField.jsx';
import { IconChevD, IconRotate } from '../../../components/ui/Icons.jsx';
import {
    DAILY_LIST_VARIANTS,
    PULSE_PARENT_VARIANTS,
    STAGGER_EASE,
    STAGGER_ITEM_VARIANTS,
} from '../../../components/sales/SalesCadenceParts.jsx';
import { compactRs, fullRs, fullN, prettyDate } from '../../../utils/numberFormat.js';

export {
    DAILY_LIST_VARIANTS,
    PULSE_PARENT_VARIANTS,
    STAGGER_ITEM_VARIANTS,
};

export const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const firstOfMonthYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

export const fmtN = (value) => fullN(value, 0);
export const fmtRs = (value) => compactRs(value);
export const fmtRsFull = (value) => fullRs(value);
export const safePct = (num, den) => {
    const n = Number(num) || 0;
    const d = Number(den) || 0;
    return d > 0 ? Number(((n / d) * 100).toFixed(1)) : 0;
};

export const SectionHeader = ({ children, accent = 'var(--text-muted)' }) => (
    <h3 className="crm-section-header" style={{ color: accent }}>{children}</h3>
);

export const CrmRangeControls = ({
    from,
    to,
    onFromChange,
    onToChange,
    onRefresh,
    busy = false,
    children,
}) => (
    <section className="rise d2 sales-range-controls is-sticky crm-range-controls">
        <SalesDateField label="From" value={from} onChange={onFromChange} />
        <SalesDateField label="To" value={to} onChange={onToChange} />
        {onRefresh && (
            <AppButton
                variant="ghost"
                size="sm"
                onClick={onRefresh}
                loading={busy}
                icon={<IconRotate size={13} />}
            >
                {busy ? 'Loading...' : 'Refresh'}
            </AppButton>
        )}
        {children}
    </section>
);

export const CrmKpiGrid = ({ children, className = '' }) => (
    <motion.section
        className={['kpi-grid sales-pulse-grid rise d2', className].filter(Boolean).join(' ')}
        initial="hidden"
        animate="show"
        variants={PULSE_PARENT_VARIANTS}
    >
        {children}
    </motion.section>
);

/* Map the legacy CSS-var accents the CRM page passes onto the new KpiCard's
   named accent palette, so every CRM KPI is the single shared KpiCard. */
const CRM_ACCENT_MAP = {
    'var(--emerald)':   'emerald',
    'var(--sapphire)':  'blue',
    'var(--ruby)':      'rose',
    'var(--gold-deep)': 'amber',
    'var(--gold)':      'amber',
    'var(--accent)':    'amber',
    'var(--violet)':    'violet',
};

export const CrmKpiCard = ({
    label,
    value,
    valueTitle,
    sub,
    accent = 'var(--emerald)',
    icon,
    currency = false,
}) => (
    <KpiCard
        accent={CRM_ACCENT_MAP[accent] || 'violet'}
        icon={icon}
        label={label}
        value={currency ? compactRs(value) : value}
        title={valueTitle}
        sub={sub}
    />
);

export const CrmPanel = ({ title, meta, children, className = '' }) => (
    <section className={['rise d3 panel', className].filter(Boolean).join(' ')}>
        {(title || meta) && (
            <div className="panel-head sales-trend-head">
                {title && <h3>{title}</h3>}
                {meta}
            </div>
        )}
        {children}
    </section>
);

export const CrmTrendSummary = ({
    label,
    value,
    valueTitle,
    currency = false,
    stats = [],
    children,
}) => (
    <article className="sales-trend-summary">
        <div className="sales-trend-summary__top">
            <div>
                <div className="sales-trend-summary__label">{label}</div>
                <div className="sales-trend-summary__value" title={valueTitle}>
                    {currency ? <AnimatedRupee value={value} /> : value}
                </div>
            </div>
            {!!stats.length && (
                <div className="sales-trend-summary__stats">
                    {stats.map((item) => (
                        <span key={item.label}>
                            {item.value}
                            {item.label && <> {item.label}</>}
                        </span>
                    ))}
                </div>
            )}
        </div>
        {children}
    </article>
);

export const CrmMetricGrid = ({ items = [] }) => (
    <div className="sales-daily-row__metrics">
        {items.map((item) => (
            <div key={item.label}>
                <span>{item.label}</span>
                <strong
                    title={item.title}
                    style={item.tone ? { color: item.tone } : undefined}
                >
                    {item.value}
                </strong>
            </div>
        ))}
    </div>
);

export const CrmExpandableRow = ({
    id,
    badge,
    title,
    subtitle,
    value,
    valueTitle,
    valueSub,
    isOpen,
    onToggle,
    children,
}) => {
    const expandable = Boolean(children);
    const detailId = id || `crm-row-${String(badge || title || 'row').replace(/[^a-z0-9]+/gi, '_')}`;

    return (
        <motion.article
            className={`sales-daily-row${expandable && isOpen ? ' is-open' : ''}${expandable ? '' : ' is-static'}`}
            variants={STAGGER_ITEM_VARIANTS}
            role="listitem"
        >
            <button
                type="button"
                className="sales-daily-row__head"
                onClick={expandable ? onToggle : undefined}
                aria-expanded={expandable ? isOpen : undefined}
                aria-controls={expandable ? detailId : undefined}
                disabled={!expandable}
            >
                <span className="sales-daily-row__code">{badge || '-'}</span>
                <span className="sales-daily-row__main">
                    <strong title={typeof title === 'string' ? title : undefined}>{title || '-'}</strong>
                    {subtitle && <span>{subtitle}</span>}
                </span>
                <span className="sales-daily-row__value" title={valueTitle}>
                    {value}
                    {valueSub && <span>{valueSub}</span>}
                </span>
                {expandable && (
                    <span className="sales-daily-row__chev" aria-hidden>
                        <IconChevD size={16} />
                    </span>
                )}
            </button>
            <AnimatePresence initial={false}>
                {expandable && isOpen && (
                    <motion.div
                        key="body"
                        id={detailId}
                        className="sales-daily-row__body"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.25, ease: STAGGER_EASE }}
                    >
                        <div className="sales-daily-row__body-inner">
                            {children}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.article>
    );
};

export const CrmRows = ({ children, nested = false }) => (
    <motion.div
        className={`sales-daily-rows${nested ? ' is-nested' : ''}`}
        role="list"
        initial="hidden"
        animate="show"
        variants={DAILY_LIST_VARIANTS}
    >
        {children}
    </motion.div>
);

export const CrmErrorBanner = ({ message, onRetry }) => (
    <div className="crm-error-banner" role="alert">
        <div>
            <strong>Something went wrong</strong>
            <span>{message || 'Could not load CRM data.'}</span>
        </div>
        {onRetry && (
            <AppButton variant="secondary" size="sm" onClick={onRetry}>
                Try again
            </AppButton>
        )}
    </div>
);

export const CrmEmptyState = ({ children }) => (
    <div className="empty">{children}</div>
);

export const CrmStatPills = ({ items = [] }) => (
    <div className="result-meta">
        {items.filter(Boolean).map((item) => (
            <span key={item}>{item}</span>
        ))}
    </div>
);

export const CrmProfileAction = ({ onClick, label = 'Open profile' }) => (
    <div className="sales-daily-row__actions">
        <AppButton variant="secondary" size="sm" onClick={onClick}>
            {label}
        </AppButton>
    </div>
);

export const CrmBarList = ({ rows = [] }) => (
    <div className="crm-bar-list">
        {rows.map((row) => (
            <div className="crm-bar-row" key={row.key || row.label}>
                <strong>{row.label}</strong>
                <span className="crm-bar-row__track" aria-hidden>
                    <i
                        style={{
                            width: `${Math.max(0, Math.min(100, Number(row.pct) || 0))}%`,
                            background: row.tone || 'var(--gold-deep)',
                        }}
                    />
                </span>
                <b>{row.value}</b>
                <em>{Number(row.pct || 0).toFixed(1)}%</em>
            </div>
        ))}
    </div>
);

export const CrmBadge = ({ children, tone = 'var(--sapphire)' }) => (
    <span className="crm-inline-badge" style={{ '--crm-badge-tone': tone }}>
        {children}
    </span>
);

export const formatDate = prettyDate;
