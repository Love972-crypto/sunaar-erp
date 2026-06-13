/* Payment Method — super-admin console for /payments/:view
 * (dashboard | gep | sls | advance | booking | customer-order | others).
 *
 * One mounted component serves every view: the :view param switches in
 * place, so data is NULL-RESET on view change and the page gates on
 * data EXISTENCE (`!data`) — ONE BrandLoader, never a stale-view flash,
 * never a ₹0 first paint (RULEBOOK §5).
 *
 * IA (RULEBOOK §4): decision KPIs first (net/gross/GRN/diff + method
 * count), then the payment-method mix, then showroom-wise collection &
 * reconciliation health, then RSO-wise — raw bill dumps are demoted
 * into collapsed sections with inner scroll.
 *
 * Data contracts kept 1:1 with the previous build:
 *   paymentsApi.insights / transactions / billHealth / gepIssued.
 *   headline.value is the backend's canonical number (locked per
 *   PAYMENTS_CALCULATION_SPEC.md §2.1) — never recomputed here.
 *
 * Method colour discipline: METHOD_HUES maps every mode to ONE of the
 * six soft tints (indigo/cyan/amber/rose/emerald/violet) so the same
 * method wears the same colour on every view, bar, chip and legend.
 *
 * Styles: styles/payments-pages.css (.pmx) on top of the global .sov-*
 * primitives (toolbar / chips / grid rows / pager / legend).
 */

import { useEffect, useMemo, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { paymentsApi } from '../../api/payments.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { compactRs, compactRsLoss, formatPct, fullRs, fullN, prettyDate } from '../../utils/numberFormat.js';
import { toCsv, downloadCsv } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { rsoDisplay, withoutAdminRso } from '../../utils/rso.js';
import {
    AppButton, AppSearchBar, BrandLoader, KpiCard, Pager, SectionCard as Section,
} from '../../components/shared/index.js';
import {
    IconCard, IconChevD, IconDownload, IconReceipt, IconRefresh, IconReports,
    IconReturn, IconRupee, IconScale, IconUsers,
} from '../../components/ui/Icons.jsx';
import '../../styles/payments-pages.css';

/* ─── View registry — labels/tags unchanged, accents on the locked
       palette (KpiCard accent name + hex for in-table emphasis) ────── */
const VIEW_META = {
    dashboard: {
        label: 'Payments Dashboard',
        tag: 'Payment analytics by showroom, method, RSO and customer.',
        amountLabel: 'Total Collection',
        accent: 'indigo', hue: '#6366f1',
    },
    gep: {
        label: 'GEP Collections',
        tag: 'Gold Exchange Program collections across the network.',
        amountLabel: 'GEP Amount',
        accent: 'amber', hue: '#f59e0b',
    },
    sls: {
        label: 'SLS Collections',
        tag: 'Sales-linked savings collection performance.',
        amountLabel: 'SLS Amount',
        accent: 'rose', hue: '#f43f5e',
    },
    advance: {
        label: 'Advance Collections',
        tag: 'Advance bookings and partial payments.',
        amountLabel: 'Advance Amount',
        accent: 'cyan', hue: '#06b6d4',
    },
    booking: {
        label: 'Booking Collections',
        tag: 'Order-booking payment performance.',
        amountLabel: 'Booking Amount',
        accent: 'violet', hue: '#8b5cf6',
    },
    'customer-order': {
        label: 'Customer Order Payments',
        tag: 'Special-order customer payment performance.',
        amountLabel: 'COA Amount',
        accent: 'blue', hue: '#2563eb',
    },
    others: {
        label: 'Other Payments',
        tag: 'Cash, cheque, UPI, NEFT, card and adjustment collections.',
        amountLabel: 'Other Amount',
        accent: 'teal', hue: '#14b8a6',
    },
};

const PAGE_SIZE = 10;

/* ─── Method palette — ONE colour per mode, everywhere ──────────────── */
const HUES = {
    indigo:  '#6366f1',
    cyan:    '#06b6d4',
    amber:   '#f59e0b',
    rose:    '#f43f5e',
    emerald: '#10b981',
    violet:  '#8b5cf6',
};

const METHOD_HUES = {
    cash:   HUES.emerald,
    upi:    HUES.indigo,
    cheque: HUES.cyan,
    cc:     HUES.violet,
    gep:    HUES.amber,
    sls:    HUES.rose,
    adv:    HUES.cyan,
    bok:    HUES.violet,
    coa:    HUES.indigo,
    neft:   HUES.emerald,
    app:    HUES.rose,
    credit: HUES.amber,
    cn:     HUES.violet,
    grn:    HUES.rose,
    ibt:    HUES.cyan,
    sep:    HUES.indigo,
};

const HUE_LIST = Object.values(HUES);

const methodColor = (mode) => {
    const key = String(mode || '').toLowerCase();
    if (METHOD_HUES[key]) return METHOD_HUES[key];
    let h = 0;
    for (let i = 0; i < key.length; i += 1) h = (h * 31 + key.charCodeAt(i)) % HUE_LIST.length;
    return HUE_LIST[h];
};

/* ─── Date helpers + presets (sov toolbar pattern) ──────────────────── */
const ymd = (d) => {
    const x = new Date(d);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
const todayYMD     = () => ymd(new Date());
const firstOfMonth = () => { const d = new Date(); d.setDate(1); return ymd(d); };
const lastMonthRange = () => {
    const d = new Date(); d.setDate(1); d.setDate(0);
    const to = ymd(d); d.setDate(1);
    return { from: ymd(d), to };
};
const fyStart = () => {
    const d = new Date();
    const fy = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
    return `${fy}-04-01`;
};

const PRESETS = [
    { key: 'today', label: 'Today',      range: () => ({ from: todayYMD(), to: todayYMD() }) },
    { key: 'mtd',   label: 'This Month', range: () => ({ from: firstOfMonth(), to: todayYMD() }) },
    { key: 'lm',    label: 'Last Month', range: lastMonthRange },
    { key: 'fy',    label: 'This FY',    range: () => ({ from: fyStart(), to: todayYMD() }) },
];
const presetFor = (from, to) =>
    PRESETS.find((p) => { const r = p.range(); return r.from === from && r.to === to; })?.key || 'custom';

/* ─── Data helpers (unchanged maths) ────────────────────────────────── */

/* Backend already labels modes (e.g. "GRN Credit" for the `grn` column)
 * and ships a `pct` per entry. We trust those — only sort/filter here. */
const normaliseMix = (mix = []) => (Array.isArray(mix) ? mix : [])
    .map((m) => ({
        mode:  String(m.mode  || '').toLowerCase(),
        label: String(m.label || m.mode || ''),
        value: Number(m.value) || 0,
        pct:   Number(m.pct)   || 0,
    }))
    .filter((m) => Math.abs(m.value) > 0)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));

const topMethod = (mix = []) => normaliseMix(mix)[0] || null;

const filterRows = (rows = [], q = '', fields = []) => {
    const term = q.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((row) => fields.some((field) =>
        String(row?.[field] ?? '').toLowerCase().includes(term)
    ));
};

const pageRows = (rows = [], page = 1, perPage = PAGE_SIZE) => {
    const start = (Math.max(1, page) - 1) * perPage;
    return rows.slice(start, start + perPage);
};

/* Per-mode aggregation: which showrooms used a method, with ₹ value. */
const aggregateByEntity = (rows, entityKey, methodMode) => {
    const out = [];
    for (const r of rows || []) {
        const mix = r.method_mix || r.methodMix || [];
        const hit = mix.find((m) => String(m.mode || '').toLowerCase() === methodMode);
        if (!hit || !Math.abs(Number(hit.value) || 0)) continue;
        out.push({
            key:    String(r[entityKey] || '—'),
            label:  r.name || r[entityKey] || '—',
            sub:    r.code || r.branch_code || '',
            value:  Math.abs(Number(hit.value) || 0),
            bills:  Number(r.bills) || 0,
        });
    }
    return out.sort((a, b) => b.value - a.value);
};

const PER_PAGE_METHOD = 10;

/* ─── Tiny shared pieces (page-local) ───────────────────────────────── */

const ShareBar = ({ pct, color }) => (
    <span className="sov-sharebar" aria-hidden>
        <span
            className="sov-sharebar__fill"
            style={{
                width: `${Math.max(0, Math.min(100, pct))}%`,
                ...(color ? { background: color } : {}),
            }}
        />
    </span>
);

const mixTitle = (mix = []) =>
    normaliseMix(mix)
        .map((m) => `${m.label} ${compactRs(m.value)}`)
        .join(' · ');

/* Stacked method-mix strip — colours from METHOD_HUES, always. */
const MixBar = ({ mix = [], row = false, title }) => {
    const active = normaliseMix(mix);
    const total = active.reduce((sum, m) => sum + Math.abs(m.value), 0);
    if (!active.length || total <= 0) {
        return <span className={`pmx-mixbar ${row ? 'pmx-mixbar--row' : ''}`} aria-hidden />;
    }
    return (
        <span className={`pmx-mixbar ${row ? 'pmx-mixbar--row' : ''}`} title={title} aria-label="Payment method share">
            {active.map((m) => {
                const pct = (Math.abs(m.value) / total) * 100;
                if (pct < 0.25) return null;
                return (
                    <span
                        key={m.mode}
                        className="pmx-mixbar__seg"
                        title={`${m.label}: ${fullRs(m.value)} (${formatPct(pct)})`}
                        style={{ width: `${pct}%`, background: methodColor(m.mode) }}
                    />
                );
            })}
        </span>
    );
};

/* Method colour legend — under every table that paints method colours.
 * Dedupes by mode so callers can feed concatenated per-row mixes. */
const MethodLegend = ({ modes = [] }) => {
    const seen = new Set();
    const active = normaliseMix(modes).filter((m) => {
        if (seen.has(m.mode)) return false;
        seen.add(m.mode);
        return true;
    });
    if (!active.length) return null;
    return (
        <div className="sov-legend" aria-hidden>
            {active.map((m) => (
                <span key={m.mode} className="sov-legend__item">
                    <span className="sov-legend__dot" style={{ background: methodColor(m.mode) }} />
                    {m.label}
                </span>
            ))}
        </div>
    );
};

/* Clean chips: dot · label · value · local share of THIS row's mix. */
const MethodChipRow = ({ mix = [], limit = 6 }) => {
    const active = normaliseMix(mix).slice(0, limit);
    if (!active.length) return <div className="pmx-health-note">No method split</div>;
    const total = active.reduce((s, m) => s + Math.abs(m.value), 0);
    return (
        <div className="pmx-chips">
            {active.map((m) => {
                const share = total > 0 ? (Math.abs(m.value) / total) * 100 : 0;
                return (
                    <span key={m.mode} className="pmx-chip" title={`${m.label}: ${fullRs(m.value)} · ${share.toFixed(1)}% of row`}>
                        <span className="pmx-chip__dot" style={{ background: methodColor(m.mode) }} aria-hidden />
                        <b>{m.label}</b>
                        {compactRs(m.value)}
                        {share >= 0.1 && <em>{share >= 10 ? share.toFixed(0) : share.toFixed(1)}%</em>}
                    </span>
                );
            })}
        </div>
    );
};

/* Label/value metric strip used inside expands. */
const Stats = ({ items = [] }) => (
    <div className="pmx-stats">
        {items.filter(Boolean).map(({ label, value, title }) => (
            <div key={label}>
                <span>{label}</span>
                <strong title={title}>{value}</strong>
            </div>
        ))}
    </div>
);

/* RSO identity — emp-code chip + clean name (never "Name-259"). */
const RsoCell = ({ raw, fallback = 'Unassigned' }) => {
    const { name, empCode } = rsoDisplay({ name: raw });
    return (
        <span className="sov-entity">
            <span className="sov-code sov-code--emp">{empCode || '—'}</span>
            <span className="sov-entity__name">{name || fallback}</span>
        </span>
    );
};

/* Rows-per-page — native select on the shared 36px control shell. */
const RowsSelect = ({ value, onChange, options = [10, 20, 50] }) => (
    <select
        className="sov-date"
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label="Rows per page"
    >
        {options.map((n) => <option key={n} value={n}>{n} / page</option>)}
    </select>
);

const CsvButton = ({ onClick, busy = false, label = 'Download CSV' }) => (
    <button
        type="button"
        className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
        onClick={onClick}
        disabled={busy}
        title={label}
        aria-label={label}
    >
        <IconDownload size={15} />
    </button>
);

/* ─── Reconciliation severity + plain-English explanations (kept) ───── */

const diffSeverity = (rupees) => {
    const abs = Math.abs(Number(rupees) || 0);
    if (abs <  10)  return { label: 'PAISE',  pill: 'muted',  hex: '#8a93a8' };
    if (abs < 100)  return { label: 'MINOR',  pill: 'indigo', hex: '#6366f1' };
    if (abs < 1000) return { label: 'CHECK',  pill: 'amber',  hex: '#f59e0b' };
    return                  { label: 'REVIEW', pill: 'rose',   hex: '#f43f5e' };
};

const explainDiff = (diff, sev) => {
    const abs = Math.abs(diff);
    const dir = diff > 0
        ? `Customer paid ${compactRs(abs)} more than the invoice.`
        : diff < 0
        ? `Customer paid ${compactRs(abs)} less than the invoice.`
        : 'No actual rupee gap.';

    if (sev.label === 'PAISE') {
        return {
            headline: 'Rounding noise — safe to ignore.',
            body: `Diff is under ₹10 — this is just floating-point or paise rounding from invoice maths. ${dir}`,
            action: 'No action needed.',
        };
    }
    if (sev.label === 'MINOR') {
        return {
            headline: 'Cash-handling round-off.',
            body: `Diff is under ₹100 — usually the cashier or customer rounded to the nearest ₹50/₹100. ${dir}`,
            action: 'Single-bill impact is negligible. Flag the RSO only if the same name keeps showing up.',
        };
    }
    if (sev.label === 'CHECK') {
        return {
            headline: 'Possible adjustment or extra payment.',
            body: `Diff is between ₹100 and ₹1,000. ${dir} Common causes: customer paid a round amount, branch added a service charge not in the invoice, or an advance was partially carried over.`,
            action: 'Verify with the branch — refund the extra, hold as advance, or adjust into the next bill.',
        };
    }
    return {
        headline: 'Significant gap — needs investigation.',
        body: `Diff is ₹1,000 or more. ${dir} Likely cause: a voucher entry was missed, a partial payment was logged without follow-up, or an invoice line is missing from this bill.`,
        action: 'Resolve before month-close. Pull the bill copy and the day\'s voucher register at the branch and reconcile manually.',
    };
};

/* One expandable bill row — `type="diff"` (Other Charges gap, severity
 * graded) or `type="missing"` (sale recorded, no voucher). Click opens
 * the "why this exists + what to do" panel. */
const BillRow = ({ bill, type = 'diff' }) => {
    const [open, setOpen] = useState(false);
    const missing = type === 'missing';
    const diff = Number(bill.net_value_diff) || 0;
    const sale = Number(bill.sale_net_value) || 0;
    const pay  = Number(bill.pay_net_value)  || 0;
    const sev  = missing
        ? { label: 'NO PAYMENT', pill: 'rose', hex: '#f43f5e' }
        : diffSeverity(diff);
    const reason = missing ? null : explainDiff(diff, sev);
    const rso = rsoDisplay({ name: bill.rso_name });

    return (
        <article className="pmx-billrow" style={{ '--pmx-sev': sev.hex }}>
            <button
                type="button"
                className="pmx-billrow__head"
                onClick={() => setOpen((o) => !o)}
                aria-expanded={open}
            >
                <span>
                    <span className="pmx-billrow__bill">#{bill.invoice_no || '—'}</span>
                    <span className="pmx-billrow__date">{prettyDate(bill.sale_date)}</span>
                </span>
                <span style={{ minWidth: 0 }}>
                    <span className="pmx-billrow__cust">{bill.customer_name || 'Walk-in / Unknown'}</span>
                    <span className="pmx-billrow__custid">{bill.customer_id ? `#${bill.customer_id}` : '—'}</span>
                </span>
                <span className="pmx-billrow__eq">
                    {missing ? (
                        <span>
                            Sale recorded <strong title={fullRs(sale)}>{compactRs(sale)}</strong>
                            {' — '}<strong style={{ color: sev.hex }}>no voucher received</strong>
                        </span>
                    ) : (
                        <>
                            <span>Sale <strong title={fullRs(sale)}>{compactRs(sale)}</strong></span>
                            <span>Pay <strong title={fullRs(pay)}>{compactRs(pay)}</strong></span>
                            <span>
                                Diff{' '}
                                <strong style={{ color: sev.hex }} title={fullRs(diff)}>
                                    {diff < 0 ? '−' : diff > 0 ? '+' : ''}{compactRs(Math.abs(diff))}
                                </strong>
                            </span>
                        </>
                    )}
                </span>
                <span className={`pmx-pill pmx-pill--${sev.pill}`}>{sev.label}</span>
                <span className="pmx-chev" style={open ? { transform: 'rotate(180deg)' } : undefined} aria-hidden>
                    <IconChevD size={14} />
                </span>
            </button>

            {open && (
                <div className="pmx-billrow__body">
                    <div>
                        <h5 style={{ color: sev.hex }}>{missing ? "What's missing" : 'Why this diff exists'}</h5>
                        {missing ? (
                            <>
                                <p className="pmx-headline">Sale was recorded but no matching payment voucher came in.</p>
                                <p>
                                    Either the payment is genuinely outstanding (customer hasn’t paid yet) OR the
                                    voucher entry was missed at the branch when the customer paid.
                                </p>
                            </>
                        ) : (
                            <>
                                <p className="pmx-headline">{reason.headline}</p>
                                <p>{reason.body}</p>
                            </>
                        )}
                    </div>
                    <div>
                        <h5>Recommended action</h5>
                        <p>
                            {missing
                                ? 'Ask the branch to either log the voucher (if paid) or move this bill to outstanding receivables and follow up with the customer.'
                                : reason.action}
                        </p>
                    </div>
                    <div className="pmx-billrow__facts">
                        <div>
                            <span>RSO</span>
                            <strong>
                                {rso.empCode ? <span className="sov-code sov-code--emp">{rso.empCode}</span> : null}
                                {rso.empCode ? ' ' : ''}{rso.name || 'Unassigned'}
                            </strong>
                        </div>
                        <div>
                            <span>Branch</span>
                            <strong>{bill.branch_code || '—'}</strong>
                        </div>
                        {!missing && bill.top_mode_label && (
                            <div>
                                <span>Paid Via</span>
                                <strong>
                                    {bill.top_mode_label}
                                    {bill.top_mode_value > 0 && ` (${compactRs(bill.top_mode_value)})`}
                                </strong>
                            </div>
                        )}
                        {!missing && bill.sale_has_return && (
                            <div>
                                <span>Return Component</span>
                                <strong style={{ color: '#e11d48' }} title={fullRs(bill.sale_return || 0)}>
                                    {compactRs(Number(bill.sale_return) || 0)}
                                </strong>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </article>
    );
};

const HealthBillList = ({ title, subtitle, total, rows = [], type, pill }) => {
    if (!rows.length) return null;
    return (
        <div>
            <div className="pmx-billhead">
                <h4>{title}</h4>
                <span className={`pmx-pill pmx-pill--${pill}`}>{fullN(total ?? rows.length)}</span>
                {subtitle && <span className="pmx-billhead__sub">{subtitle}</span>}
            </div>
            <div className="pmx-billlist">
                {rows.map((bill) => (
                    <BillRow
                        key={bill.unique_bill_id || `${bill.invoice_no}-${bill.sale_date}`}
                        bill={bill}
                        type={type}
                    />
                ))}
            </div>
        </div>
    );
};

const ShowroomHealthDrilldown = ({ detail }) => {
    if (!detail || detail.busy) {
        return (
            <div className="pmx-skel" aria-hidden>
                <span className="sk-cell" /><span className="sk-cell" /><span className="sk-cell" />
            </div>
        );
    }
    const diff = detail.diffBills    || [];
    const miss = detail.missingBills || [];
    if (!diff.length && !miss.length) {
        return <div className="pmx-health-note is-good">No actionable differences — all bills reconcile for this showroom.</div>;
    }
    return (
        <>
            <HealthBillList
                title="Missing payment vouchers"
                subtitle="sale recorded but no payment came in"
                total={detail.missTotal ?? miss.length}
                rows={miss}
                type="missing"
                pill="rose"
            />
            <HealthBillList
                title="Other Charges differences"
                subtitle="paise rounding, extra payment, or manual adjustment (GRN-driven diffs already explained by GRN Returns)"
                total={detail.diffTotal ?? diff.length}
                rows={diff}
                type="diff"
                pill="amber"
            />
        </>
    );
};

/* ─── Method deep-dive: showrooms that used a method ────────────────── */

const MethodShowroomList = ({ rows = [] }) => {
    const [q, setQ] = useState('');
    const [page, setPage] = useState(1);
    const total = rows.reduce((s, r) => s + r.value, 0);

    const filtered = useMemo(() => {
        const term = q.trim().toLowerCase();
        if (!term) return rows;
        return rows.filter((r) =>
            String(r.label).toLowerCase().includes(term)
            || String(r.sub).toLowerCase().includes(term)
        );
    }, [rows, q]);

    const pages = Math.max(1, Math.ceil(filtered.length / PER_PAGE_METHOD));
    const start = (Math.max(1, page) - 1) * PER_PAGE_METHOD;
    const visible = filtered.slice(start, start + PER_PAGE_METHOD);

    useEffect(() => {
        if (page > pages) setPage(pages);
    }, [page, pages]);

    if (!rows.length) {
        return <div className="pmx-health-note">No showrooms used this method in the picked window.</div>;
    }

    return (
        <div>
            <div className="pmx-subhead">
                <span className="pmx-subhead__label">Showrooms using this method · {fullN(rows.length)}</span>
                <div className="sov-rso-tools">
                    <AppSearchBar
                        value={q}
                        onChange={(v) => { setQ(v); setPage(1); }}
                        placeholder="Search showroom…"
                        ariaLabel="Search showrooms using this method"
                    />
                    <Pager page={page} pages={pages} onPage={setPage} />
                </div>
            </div>
            <div className="pmx-sublist">
                {visible.length === 0 && <div className="sov-empty">No showroom matches “{q}”.</div>}
                {visible.map((r, idx) => {
                    const pct = total > 0 ? (r.value / total) * 100 : 0;
                    const rank = start + idx + 1;
                    return (
                        <div key={r.key} className="pmx-subrow">
                            <span className="pmx-subrow__rank">{rank}</span>
                            <span style={{ minWidth: 0 }}>
                                <span className="pmx-subrow__name">{r.label}</span>
                                {r.sub && <span className="pmx-subrow__meta">{r.sub} · {fullN(r.bills)} bills</span>}
                            </span>
                            <span className="pmx-subrow__val" title={fullRs(r.value)}>
                                {compactRs(r.value)}
                                {pct >= 0.1 && <em>{pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%</em>}
                            </span>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

/* ─── Payment Method Mix section ────────────────────────────────────── */

const MethodsSection = ({ modes, branches, totals, methodTotal, rangeLabel, busy, onExport }) => {
    const active = useMemo(() => normaliseMix(modes), [modes]);
    const totalAbs = active.reduce((s, m) => s + Math.abs(m.value || 0), 0) || Math.abs(methodTotal) || 1;
    const totalsValue = Number(totals?.value) || 0;
    const [open, setOpen] = useState({});
    const toggle = (mode) => setOpen((s) => ({ ...s, [mode]: !s[mode] }));

    /* Per-mode showroom spread (client-side, from branches' method_mix). */
    const spread = useMemo(() => {
        const m = new Map();
        for (const mode of active) m.set(mode.mode, aggregateByEntity(branches, 'code', mode.mode));
        return m;
    }, [active, branches]);

    return (
        <Section
            id="pmx-methods"
            title="Payment Method Mix"
            sub={`${active.length} methods · ${compactRs(totalAbs)} · ${rangeLabel}`}
            right={active.length > 0 && onExport ? <CsvButton onClick={onExport} label="Download method mix CSV" /> : null}
        >
            {active.length === 0 ? (
                <div className="sov-empty">No payment collections in this range.</div>
            ) : (
                <div className={busy ? 'pmx-dim' : undefined}>
                    <MixBar mix={active} title={mixTitle(active)} />
                    <MethodLegend modes={active} />
                    <div className="sov-table pmx-table--methods" role="table" aria-label="Payment method mix">
                        <div className="sov-tr sov-tr--head" role="row">
                            <span role="columnheader">Method</span>
                            <span role="columnheader" className="num">Value</span>
                            <span role="columnheader" className="num">Share</span>
                            <span role="columnheader" className="num hide-md">Showrooms</span>
                            <span role="columnheader" aria-hidden />
                        </div>
                        {active.map((m) => {
                            const color = methodColor(m.mode);
                            const rows = spread.get(m.mode) || [];
                            const isOpen = !!open[m.mode];
                            const shareOfAll = totalsValue > 0 ? (Math.abs(m.value) / totalsValue) * 100 : m.pct;
                            const avgPerBranch = rows.length ? m.value / rows.length : 0;
                            return (
                                <div key={m.mode} className={`pmx-rowwrap ${isOpen ? 'is-open' : ''}`}>
                                    <button
                                        type="button"
                                        className="sov-tr sov-tr--click"
                                        role="row"
                                        onClick={() => toggle(m.mode)}
                                        aria-expanded={isOpen}
                                        title={`${m.label} — ${fullRs(m.value)}`}
                                    >
                                        <span className="sov-entity" role="cell">
                                            <span className="pmx-mdot" style={{ background: color }} aria-hidden />
                                            <span className="sov-entity__name">{m.label}</span>
                                            <span className="sov-code sov-code--soft">{m.mode.toUpperCase()}</span>
                                        </span>
                                        <span className="num strong" role="cell" title={fullRs(m.value)}>{compactRs(m.value)}</span>
                                        <span className="num" role="cell">
                                            <ShareBar pct={m.pct} color={color} />
                                            {formatPct(m.pct)}
                                        </span>
                                        <span className="num hide-md" role="cell">{fullN(rows.length)}</span>
                                        <span className="pmx-chev" role="cell" aria-hidden><IconChevD size={14} /></span>
                                    </button>
                                    {isOpen && (
                                        <div className="pmx-expand" style={{ borderLeftColor: color }}>
                                            <Stats
                                                items={[
                                                    { label: 'Method Value',     value: compactRs(m.value), title: fullRs(m.value) },
                                                    { label: 'Share of All',     value: formatPct(shareOfAll) },
                                                    { label: 'Active Showrooms', value: fullN(rows.length) },
                                                    { label: 'Avg / Showroom',   value: compactRs(avgPerBranch), title: fullRs(avgPerBranch) },
                                                ]}
                                            />
                                            <MethodShowroomList rows={rows} />
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
        </Section>
    );
};

/* ─── Showroom Wise — Collection & Health ───────────────────────────── */

const computeShowroomStatus = (row) => {
    const billsOther = Number(row?.bills_diff_other) || 0;
    const billsGrn   = Number(row?.bills_diff_grn)   || 0;
    const billsMiss  = Number(row?.bills_missing)    || 0;
    if (billsMiss > 0)  return { key: 'missing', label: 'MISSING', pill: 'rose' };
    if (billsOther > 0) return { key: 'other',   label: `${billsOther} OTHER`, pill: 'amber' };
    if (billsGrn > 0)   return { key: 'grn',     label: 'GRN ONLY', pill: 'cyan' };
    return { key: 'clean', label: 'CLEAN', pill: 'emerald' };
};

const STATUS_FILTER_OPTIONS = [
    { value: 'all',     label: 'All' },
    { value: 'issues',  label: 'Has Issues' },
    { value: 'missing', label: 'Missing' },
    { value: 'other',   label: 'Other Diff' },
    { value: 'clean',   label: 'Clean' },
];

const ShowroomSection = ({
    branches = [],
    healthRows = [],
    busy,
    rangeLabel,
    search, setSearch,
    statusFilter, setStatusFilter,
    page, setPage,
    perPage, setPerPage,
    openCodes = {},
    onToggle,
    detailFor,
    onExport,
}) => {
    /* Join collection-side branches with health-side rollup on `code`.
     * Branches list is sorted by ₹ collected (the canonical ranking).
     * Showrooms only present in health (no collection in this window)
     * are appended after, so reconciliation completeness isn't lost. */
    const merged = useMemo(() => {
        const healthByCode = new Map();
        for (const h of healthRows) {
            if (h?.code) healthByCode.set(String(h.code).toUpperCase(), h);
        }
        const seen = new Set();
        const rows = [];
        for (const b of branches) {
            const upper = String(b.code || '').toUpperCase();
            seen.add(upper);
            const h = healthByCode.get(upper) || {};
            rows.push({ ...h, ...b, _hasCollection: true });
        }
        for (const h of healthRows) {
            const upper = String(h.code || '').toUpperCase();
            if (seen.has(upper)) continue;
            rows.push({
                ...h,
                code: h.code,
                name: h.name,
                value: 0,
                bills: h.bills_total || 0,
                method_mix: [],
                _hasCollection: false,
            });
        }
        return rows;
    }, [branches, healthRows]);

    const counts = useMemo(() => {
        const c = { all: merged.length, missing: 0, other: 0, grn: 0, clean: 0, issues: 0 };
        for (const r of merged) {
            const s = computeShowroomStatus(r);
            c[s.key] += 1;
            if (s.key === 'missing' || s.key === 'other') c.issues += 1;
        }
        return c;
    }, [merged]);

    const filtered = useMemo(() => {
        const bySearch = filterRows(merged, search, ['code', 'name']);
        if (statusFilter === 'all') return bySearch;
        return bySearch.filter((r) => {
            const s = computeShowroomStatus(r);
            if (statusFilter === 'issues') return s.key === 'missing' || s.key === 'other';
            return s.key === statusFilter;
        });
    }, [merged, search, statusFilter]);

    const pages = Math.max(1, Math.ceil(filtered.length / perPage));
    const visible = pageRows(filtered, page, perPage);
    const totalCollection = useMemo(
        () => merged.reduce((s, r) => s + Math.abs(Number(r.value) || 0), 0),
        [merged],
    );
    const maxVal = useMemo(
        () => Math.max(1, ...visible.map((r) => Math.abs(Number(r.value) || 0))),
        [visible],
    );

    useEffect(() => {
        if (page > pages) setPage(pages);
    }, [page, pages, setPage]);

    return (
        <Section
            id="pmx-showrooms"
            title="Showroom Collection & Health"
            sub={`${fullN(merged.length)} showrooms · ${compactRs(totalCollection)} · ${rangeLabel}`}
            right={
                <div className="sov-rso-tools">
                    <AppSearchBar
                        value={search}
                        onChange={(v) => { setSearch(v); setPage(1); }}
                        placeholder="Search code / name…"
                        ariaLabel="Search showrooms"
                    />
                    <Pager page={page} pages={pages} busy={busy} onPage={setPage} />
                    <RowsSelect value={perPage} onChange={(v) => { setPerPage(v); setPage(1); }} />
                    {merged.length > 0 && onExport && <CsvButton onClick={onExport} label="Download showroom CSV" />}
                </div>
            }
        >
            <div className="pmx-fchips" role="group" aria-label="Reconciliation status filter">
                {STATUS_FILTER_OPTIONS.map((opt) => {
                    const isOn = statusFilter === opt.value;
                    const cnt = opt.value === 'all' ? counts.all
                              : opt.value === 'issues' ? counts.issues
                              : counts[opt.value] || 0;
                    return (
                        <button
                            key={opt.value}
                            type="button"
                            className={`sov-chip ${isOn ? 'is-on' : ''}`}
                            onClick={() => { setStatusFilter(opt.value); setPage(1); }}
                        >
                            {opt.label}
                            <span className="pmx-fchip-count">{fullN(cnt)}</span>
                        </button>
                    );
                })}
            </div>

            <div className={`sov-table pmx-table--showrooms ${busy ? 'pmx-dim' : ''}`} role="table" aria-label="Showroom collection and reconciliation health">
                <div className="sov-tr sov-tr--head" role="row">
                    <span role="columnheader">Showroom</span>
                    <span role="columnheader" className="num">Collection</span>
                    <span role="columnheader" className="num hide-sm">Share</span>
                    <span role="columnheader" className="num hide-md">Bills</span>
                    <span role="columnheader" className="num hide-md">Customers</span>
                    <span role="columnheader" className="hide-sm">Method mix</span>
                    <span role="columnheader">Status</span>
                    <span role="columnheader" aria-hidden />
                </div>
                {visible.length === 0 && <div className="sov-empty">No showrooms match this filter.</div>}
                {visible.map((row) => {
                    const billsOther = Number(row.bills_diff_other) || 0;
                    const billsGrn   = Number(row.bills_diff_grn)   || 0;
                    const billsMiss  = Number(row.bills_missing)    || 0;
                    const matchCount = Number(row.bills_match)      || 0;
                    const status     = computeShowroomStatus(row);
                    const isOpen     = !!openCodes[row.code];
                    const mix        = row.method_mix || row.methodMix || [];
                    const val        = Math.abs(Number(row.value) || 0);
                    const billsCount = row.bills_total || row.bills || 0;
                    const share      = totalCollection > 0 ? (val / totalCollection) * 100 : 0;
                    return (
                        <div key={row.code} className={`pmx-rowwrap ${isOpen ? 'is-open' : ''}`}>
                            <button
                                type="button"
                                className="sov-tr sov-tr--click"
                                role="row"
                                onClick={() => onToggle(row.code, billsOther > 0 || billsMiss > 0)}
                                aria-expanded={isOpen}
                                title={`${row.name || row.code} — match ${fullN(matchCount)} · GRN ${fullN(billsGrn)} · other ${fullN(billsOther)} · missing ${fullN(billsMiss)}`}
                            >
                                <span className="sov-entity" role="cell">
                                    <span className="sov-code">{row.code || '—'}</span>
                                    <span className="sov-entity__name">{row.name || row.code}</span>
                                </span>
                                <span className="num strong" role="cell" title={fullRs(val)}>{compactRs(val)}</span>
                                <span className="num hide-sm" role="cell">
                                    <ShareBar pct={(val / maxVal) * 100} />
                                    {formatPct(share)}
                                </span>
                                <span className="num hide-md" role="cell">{fullN(billsCount)}</span>
                                <span className="num hide-md" role="cell">{row.customers !== undefined ? fullN(row.customers || 0) : '—'}</span>
                                <span className="hide-sm" role="cell">
                                    <MixBar mix={mix} row title={mixTitle(mix)} />
                                </span>
                                <span role="cell">
                                    <span className={`pmx-pill pmx-pill--${status.pill}`}>{status.label}</span>
                                </span>
                                <span className="pmx-chev" role="cell" aria-hidden><IconChevD size={14} /></span>
                            </button>
                            {isOpen && (
                                <div className="pmx-expand">
                                    <Stats
                                        items={[
                                            { label: 'Collection',   value: compactRs(row.value || 0), title: fullRs(row.value || 0) },
                                            { label: 'Sales Net',    value: compactRs(row.sale_net_value || 0), title: fullRs(row.sale_net_value || 0) },
                                            { label: 'Payments Net', value: compactRs(row.pay_net_value || 0),  title: fullRs(row.pay_net_value || 0) },
                                            { label: 'GRN Diff',     value: compactRs(row.value_diff_grn || 0), title: fullRs(row.value_diff_grn || 0) },
                                            { label: 'Other Diff',   value: compactRs(row.value_diff_other || 0), title: fullRs(row.value_diff_other || 0) },
                                            { label: 'Bills',        value: fullN(billsCount) },
                                            { label: 'Matched',      value: fullN(matchCount) },
                                            { label: 'Issues',       value: fullN(billsOther + billsMiss) },
                                        ]}
                                    />
                                    {mix.length > 0 && (
                                        <>
                                            <MixBar mix={mix} title={mixTitle(mix)} />
                                            <MethodChipRow mix={mix} limit={8} />
                                        </>
                                    )}
                                    <ShowroomHealthDrilldown detail={detailFor(row.code)} />
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
            <MethodLegend modes={visible.flatMap((r) => r.method_mix || [])} />
        </Section>
    );
};

/* ─── RSO Wise ──────────────────────────────────────────────────────── */

const RsoSection = ({
    rows = [],
    busy,
    rangeLabel,
    search, setSearch,
    page, setPage,
    perPage, setPerPage,
    openMap = {},
    onToggle,
    onExport,
}) => {
    const filtered = useMemo(() => filterRows(rows, search, ['name']), [rows, search]);
    const pages = Math.max(1, Math.ceil(filtered.length / perPage));
    const visible = pageRows(filtered, page, perPage);
    const total = useMemo(
        () => rows.reduce((s, r) => s + Math.abs(Number(r.value) || 0), 0),
        [rows],
    );
    const maxVal = useMemo(
        () => Math.max(1, ...visible.map((r) => Math.abs(Number(r.value) || 0))),
        [visible],
    );

    useEffect(() => {
        if (page > pages) setPage(pages);
    }, [page, pages, setPage]);

    return (
        <Section
            id="pmx-rsos"
            title="RSO Wise Payments"
            sub={`${fullN(rows.length)} RSOs · ${compactRs(total)} · ${rangeLabel}`}
            right={
                <div className="sov-rso-tools">
                    <AppSearchBar
                        value={search}
                        onChange={(v) => { setSearch(v); setPage(1); }}
                        placeholder="Search name / emp code…"
                        ariaLabel="Search RSOs"
                    />
                    <Pager page={page} pages={pages} busy={busy} onPage={setPage} />
                    <RowsSelect value={perPage} onChange={(v) => { setPerPage(v); setPage(1); }} />
                    {rows.length > 0 && onExport && <CsvButton onClick={onExport} label="Download RSO CSV" />}
                </div>
            }
        >
            <div className={`sov-table pmx-table--rsos ${busy ? 'pmx-dim' : ''}`} role="table" aria-label="RSO payments">
                <div className="sov-tr sov-tr--head" role="row">
                    <span role="columnheader">RSO</span>
                    <span role="columnheader" className="num">Collection</span>
                    <span role="columnheader" className="num hide-sm">Share</span>
                    <span role="columnheader" className="num hide-md">Bills</span>
                    <span role="columnheader" className="num hide-md">Customers</span>
                    <span role="columnheader" className="hide-sm">Method mix</span>
                    <span role="columnheader" aria-hidden />
                </div>
                {visible.length === 0 && (
                    <div className="sov-empty">
                        {search ? `No RSOs match “${search}”.` : 'No RSO payment data for this range.'}
                    </div>
                )}
                {visible.map((row, index) => {
                    const key = row.name || `rso-${(page - 1) * perPage + index + 1}`;
                    const isOpen = !!openMap[key];
                    const mix = row.method_mix || row.methodMix || [];
                    const val = Math.abs(Number(row.value) || 0);
                    const share = total > 0 ? (val / total) * 100 : 0;
                    return (
                        <div key={key} className={`pmx-rowwrap ${isOpen ? 'is-open' : ''}`}>
                            <button
                                type="button"
                                className="sov-tr sov-tr--click"
                                role="row"
                                onClick={() => onToggle(key)}
                                aria-expanded={isOpen}
                                title={`${row.name || 'Unassigned RSO'} — ${fullRs(row.value || 0)}`}
                            >
                                <span role="cell"><RsoCell raw={row.name} fallback="Unassigned RSO" /></span>
                                <span className="num strong" role="cell" title={fullRs(row.value || 0)}>{compactRs(row.value || 0)}</span>
                                <span className="num hide-sm" role="cell">
                                    <ShareBar pct={(val / maxVal) * 100} />
                                    {formatPct(share)}
                                </span>
                                <span className="num hide-md" role="cell">{fullN(row.bills || 0)}</span>
                                <span className="num hide-md" role="cell">{row.customers !== undefined ? fullN(row.customers || 0) : '—'}</span>
                                <span className="hide-sm" role="cell">
                                    <MixBar mix={mix} row title={mixTitle(mix)} />
                                </span>
                                <span className="pmx-chev" role="cell" aria-hidden><IconChevD size={14} /></span>
                            </button>
                            {isOpen && (
                                <div className="pmx-expand">
                                    <Stats
                                        items={[
                                            { label: 'Collection', value: compactRs(row.value || 0), title: fullRs(row.value || 0) },
                                            { label: 'Bills',      value: fullN(row.bills || 0) },
                                            row.customers !== undefined ? { label: 'Customers', value: fullN(row.customers || 0) } : null,
                                            row.last_date ? { label: 'Last Payment', value: prettyDate(row.last_date) } : null,
                                        ]}
                                    />
                                    <MixBar mix={mix} title={mixTitle(mix)} />
                                    <MethodChipRow mix={mix} limit={6} />
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
            <MethodLegend modes={visible.flatMap((r) => r.method_mix || [])} />
        </Section>
    );
};

/* ─── Per-mode bill dump (gep / sls / advance / booking / coa / others)
 *  Every bill where this mode's amount > 0, server-paginated +
 *  searchable, demoted into a collapsed section with inner scroll.
 *  CSV export walks up to 20k rows so legacy-report reconciliation
 *  can happen in Excel. */

const VIEW_TO_MODE_FIELD = {
    gep:              'gep',
    sls:              'sls',
    advance:          'adv',
    booking:          'bok',
    'customer-order': 'coa',
    /* "others" view sums many fields; bill-list still works but the
     *  per-row amount we show is the sum of all "others" modes. */
    others: null,
};

const OTHERS_FIELDS = ['cash', 'cheque', 'upi', 'neft', 'cc', 'app', 'credit', 'cn', 'grn', 'ibt', 'sep'];

const modeAmountOf = (row, view) => {
    const k = VIEW_TO_MODE_FIELD[view];
    if (k) return Number(row[k]) || 0;
    if (view === 'others') {
        return OTHERS_FIELDS.reduce((s, f) => s + (Number(row[f]) || 0), 0);
    }
    return Number(row.view_amount) || 0;
};

const ModeBillsSection = ({ view, viewMeta, from, to, branchCode, rangeLabel }) => {
    const [rows, setRows]       = useState([]);
    const [total, setTotal]     = useState(0);
    const [page, setPage]       = useState(1);
    const [perPage, setPerPage] = useState(25);
    const [q, setQ]             = useState('');
    const [ready, setReady]     = useState(false);
    const [busy, setBusy]       = useState(false);
    const [exporting, setExporting] = useState(false);

    const label = viewMeta?.amountLabel || view.toUpperCase();
    const hue   = viewMeta?.hue || '#6366f1';

    useEffect(() => { setPage(1); }, [view, from, to, q, branchCode]);

    useEffect(() => {
        let cancelled = false;
        const fetchRows = async () => {
            setBusy(true);
            try {
                const res = await paymentsApi.transactions({
                    view, from, to, page, perPage, q,
                    branchCode: branchCode || null,
                });
                if (cancelled) return;
                setRows(res.rows || []);
                setTotal(res.total || 0);
                setReady(true);
            } catch (err) {
                if (cancelled) return;
                toast.error(getApiErrorMessage(err, `Could not load ${label} bills.`));
            } finally {
                if (!cancelled) setBusy(false);
            }
        };
        fetchRows();
        return () => { cancelled = true; };
    }, [view, from, to, q, page, perPage, branchCode, label]);

    const pages = Math.max(1, Math.ceil(total / perPage));

    const exportCsv = async () => {
        if (exporting) return;
        setExporting(true);
        try {
            /* Paginate through up to 20k rows */
            const all = [];
            const PER = 500;
            const maxPages = 40;
            for (let p = 1; p <= maxPages; p += 1) {
                const res = await paymentsApi.transactions({
                    view, from, to, page: p, perPage: PER, q,
                    branchCode: branchCode || null,
                });
                const list = res.rows || [];
                all.push(...list);
                if (list.length < PER) break;
                if (p >= Math.ceil((res.total || 0) / PER)) break;
            }
            const cols = [
                { key: 'date',         label: 'Date' },
                { key: 'branch_code',  label: 'Branch' },
                { key: 'invoice_no',   label: 'Bill #' },
                { key: 'customer_id',  label: 'Customer ID' },
                { key: 'cut_name',     label: 'Customer Name' },
                { key: 'rso_name',     label: 'RSO' },
                { key: 'mode_amount',  label: `${label} (₹)`, format: (_, r) => String(Math.round(modeAmountOf(r, view))) },
                { key: 'invoice_amt',  label: 'Total Invoice (₹)', format: (v) => String(Math.round(Number(v) || 0)) },
            ];
            downloadCsv(`payments-${view}-bills-${from}-to-${to}.csv`, toCsv(all, cols));
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'CSV export failed.'));
        } finally {
            setExporting(false);
        }
    };

    return (
        <Section
            id="pmx-mode-bills"
            title={`Every ${label} Bill`}
            sub={`${fullN(total)} bills · ${rangeLabel}`}
            defaultOpen={false}
            right={
                <div className="sov-rso-tools">
                    <AppSearchBar
                        value={q}
                        onChange={(v) => { setQ(v); setPage(1); }}
                        placeholder="Bill #, customer, RSO, branch…"
                        ariaLabel={`Search ${label} bills`}
                    />
                    <Pager page={page} pages={pages} busy={busy} onPage={setPage} />
                    <RowsSelect value={perPage} onChange={(v) => { setPerPage(v); setPage(1); }} options={[10, 25, 50, 100]} />
                    {total > 0 && <CsvButton onClick={exportCsv} busy={exporting} label="Download bill CSV" />}
                </div>
            }
        >
            {/* What this list measures vs the legacy Revenue Report. */}
            <div className="pmx-note">
                <span className="pmx-note__icon" aria-hidden>i</span>
                <p style={{ margin: 0 }}>
                    <strong>{label} dikhata kya hai —</strong> yeh page un sale-invoices ko count
                    karta hai jin pe {label} use hua tha (vouchers <strong>applied</strong> to
                    invoices). Legacy ERP ka Revenue Report alag event measure karta hai — woh tab
                    record hota hai jab showroom ne customer se old gold liya aur voucher{' '}
                    <strong>issue</strong> kiya tha. Issued ≠ applied (timing different hota hai),
                    so dono numbers same nahi aayenge. CSV download karke bill-by-bill
                    cross-verify kar sakte hain.
                </p>
            </div>

            {!ready ? (
                <div className="pmx-skel" aria-hidden>
                    <span className="sk-cell" /><span className="sk-cell" /><span className="sk-cell" />
                    <span className="sk-cell" /><span className="sk-cell" /><span className="sk-cell" />
                </div>
            ) : rows.length === 0 ? (
                <div className="sov-empty">No {label.toLowerCase()} bills in this range{q ? ` matching “${q}”` : ''}.</div>
            ) : (
                <div className={`pmx-rawwrap ${busy ? 'pmx-dim' : ''}`}>
                    <table className="pmx-rawtable">
                        <thead>
                            <tr>
                                <th>Date</th>
                                <th>Branch</th>
                                <th>Bill #</th>
                                <th>Customer</th>
                                <th>RSO</th>
                                <th className="num">Invoice</th>
                                <th className="num" style={{ color: hue }}>{label}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r, idx) => {
                                const mAmt = modeAmountOf(r, view);
                                const rso = rsoDisplay({ name: r.rso_name });
                                return (
                                    <tr key={r.unique_bill_id || `${r.branch_code}-${r.invoice_no}-${idx}`}>
                                        <td>{prettyDate(r.date)}</td>
                                        <td><span className="sov-code sov-code--soft">{r.branch_code || '—'}</span></td>
                                        <td>#{r.invoice_no || '—'}</td>
                                        <td>
                                            {r.cut_name || 'Walk-in / Unknown'}
                                            {r.customer_id ? <span style={{ color: '#9aa3b5' }}> · #{r.customer_id}</span> : null}
                                        </td>
                                        <td>
                                            {rso.empCode ? <span className="sov-code sov-code--emp">{rso.empCode}</span> : null}
                                            {rso.empCode ? ' ' : ''}{rso.name || '—'}
                                        </td>
                                        <td className="num" title={fullRs(r.invoice_amt)}>{compactRs(Number(r.invoice_amt) || 0)}</td>
                                        <td className="num strong" style={{ color: hue }} title={fullRs(mAmt)}>{compactRs(mAmt)}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </Section>
    );
};

/* ─── GEP Issued vs Applied — Revenue Report parity (gep view only) ─── */

const GepIssuedPanel = ({ from, to, byBranchApplied = [], rangeLabel }) => {
    const [data,  setData]  = useState(null);
    const [busy,  setBusy]  = useState(false);
    const [ready, setReady] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        let cancelled = false;
        const run = async () => {
            setBusy(true); setError('');
            try {
                const res = await paymentsApi.gepIssued({ from, to });
                if (cancelled) return;
                setData(res);
                setReady(true);
            } catch (err) {
                if (cancelled) return;
                setError(getApiErrorMessage(err, 'Could not load GEP issued data.'));
            } finally {
                if (!cancelled) setBusy(false);
            }
        };
        run();
        return () => { cancelled = true; };
    }, [from, to]);

    /* Map applied GEP per branch from the main insights response */
    const appliedByCode = useMemo(() => {
        const m = new Map();
        for (const b of byBranchApplied) {
            const code = String(b.code || '').toUpperCase();
            const gepHit = (b.method_mix || []).find((x) => String(x.mode || '').toLowerCase() === 'gep');
            m.set(code, Math.abs(Number(gepHit?.value) || 0));
        }
        return m;
    }, [byBranchApplied]);

    const rows = useMemo(() => {
        const issued = data?.byBranch || [];
        return issued.map((b) => {
            const applied = appliedByCode.get(String(b.branch_code).toUpperCase()) || 0;
            const delta = b.total_value - applied;
            return { ...b, applied, delta };
        });
    }, [data, appliedByCode]);

    const totals = useMemo(() => rows.reduce((acc, r) => ({
        issued:  acc.issued  + r.total_value,
        applied: acc.applied + r.applied,
        delta:   acc.delta   + r.delta,
    }), { issued: 0, applied: 0, delta: 0 }), [rows]);

    const deltaColor = (delta) =>
        Math.abs(delta) < 1000 ? '#7a8398' : delta > 0 ? '#e11d48' : '#047857';

    return (
        <Section
            id="pmx-gep-issued"
            title="GEP Issued vs Applied"
            sub={ready ? `Revenue Report parity · ${fullN(rows.length)} branches · ${rangeLabel}` : 'Revenue Report parity · loading…'}
        >
            <div className="pmx-note">
                <span className="pmx-note__icon" aria-hidden>i</span>
                <p style={{ margin: 0 }}>
                    <strong>Issued</strong> = vouchers given to customers when their old gold was
                    bought (live from the legacy ERP's purchase ledger — same source as the Revenue
                    Report). <strong>Applied</strong> = vouchers later used to pay sales invoices.{' '}
                    <strong>Delta</strong> = pending voucher liability (issued but not yet redeemed
                    in this period).
                </p>
            </div>

            {error && <div className="pmx-health-note" style={{ color: '#be123c' }}>{error}</div>}

            {!error && !ready && (
                <div className="pmx-skel" aria-hidden>
                    <span className="sk-cell" /><span className="sk-cell" /><span className="sk-cell" />
                    <span className="sk-cell" /><span className="sk-cell" />
                </div>
            )}

            {!error && ready && (
                <div className={busy ? 'pmx-dim' : undefined}>
                    <Stats
                        items={[
                            { label: 'Issued (Total)',      value: compactRs(totals.issued),  title: fullRs(totals.issued) },
                            { label: 'Applied (Total)',     value: compactRs(totals.applied), title: fullRs(totals.applied) },
                            { label: 'Δ Pending Liability', value: compactRs(totals.delta),   title: fullRs(totals.delta) },
                            { label: 'Receipts',            value: fullN(data?.totals?.receipts || 0) },
                            { label: 'Old Gold (g)',        value: (Number(data?.totals?.weight) || 0).toFixed(1) },
                        ]}
                    />
                    {rows.length === 0 ? (
                        <div className="sov-empty">No GEP voucher receipts found for this period.</div>
                    ) : (
                        <div className="sov-table pmx-table--gep" role="table" aria-label="GEP issued vs applied per branch">
                            <div className="sov-tr sov-tr--head" role="row">
                                <span role="columnheader">Branch</span>
                                <span role="columnheader" className="num hide-md">Receipts</span>
                                <span role="columnheader" className="num">Issued</span>
                                <span role="columnheader" className="num">Applied</span>
                                <span role="columnheader" className="num">Δ Pending</span>
                                <span role="columnheader" className="num hide-sm">Wt (g)</span>
                            </div>
                            {rows.map((r) => (
                                <div key={r.boid} className="sov-tr" role="row">
                                    <span className="sov-entity" role="cell">
                                        <span className="sov-code">{r.branch_code}</span>
                                    </span>
                                    <span className="num hide-md" role="cell">{fullN(r.receipt_count)}</span>
                                    <span className="num strong" role="cell" title={fullRs(r.total_value)}>{compactRs(r.total_value)}</span>
                                    <span className="num" role="cell" style={{ color: '#047857' }} title={fullRs(r.applied)}>{compactRs(r.applied)}</span>
                                    <span className="num strong" role="cell" style={{ color: deltaColor(r.delta) }} title={fullRs(r.delta)}>
                                        {r.delta < 0 ? '−' : ''}{compactRs(Math.abs(r.delta))}
                                    </span>
                                    <span className="num hide-sm" role="cell">{(Number(r.total_weight) || 0).toFixed(1)}</span>
                                </div>
                            ))}
                            <div className="sov-tr pmx-tr--total" role="row">
                                <span role="cell">TOTAL</span>
                                <span className="num hide-md" role="cell">{fullN(data?.totals?.receipts || 0)}</span>
                                <span className="num" role="cell" title={fullRs(totals.issued)}>{compactRs(totals.issued)}</span>
                                <span className="num" role="cell" title={fullRs(totals.applied)}>{compactRs(totals.applied)}</span>
                                <span className="num" role="cell" style={{ color: deltaColor(totals.delta) }} title={fullRs(totals.delta)}>
                                    {totals.delta < 0 ? '−' : ''}{compactRs(Math.abs(totals.delta))}
                                </span>
                                <span className="num hide-sm" role="cell">{(Number(data?.totals?.weight) || 0).toFixed(1)}</span>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </Section>
    );
};

/* ─── Page ──────────────────────────────────────────────────────────── */

export const PaymentMethodPage = () => {
    const { view: routeView = 'dashboard' } = useParams();
    const view = VIEW_META[routeView] ? routeView : 'dashboard';
    const meta = VIEW_META[view];

    usePageHeaderSet({
        label: 'Payments',
        title: meta.label,
        tag: meta.tag,
    });

    const [from, setFrom] = useState(firstOfMonth());
    const [to, setTo]     = useState(todayYMD());
    const preset = presetFor(from, to);

    const [busy, setBusy] = useState(false);
    const [data, setData] = useState(null);
    const [error, setError] = useState('');
    const [refreshKey, setRefreshKey] = useState(0);
    const [lastSyncAt, setLastSyncAt] = useState(null);

    /* Showroom merged section state — search + status filter +
     * pagination + multi-open expand. */
    const [showroomQ, setShowroomQ] = useState('');
    const [showroomStatus, setShowroomStatus] = useState('all');
    const [showroomPage, setShowroomPage] = useState(1);
    const [showroomPerPage, setShowroomPerPage] = useState(PAGE_SIZE);
    const [openShowroomCodes, setOpenShowroomCodes] = useState({});
    const [healthDetails, setHealthDetails] = useState({});

    const [rsoQ, setRsoQ] = useState('');
    const [rsoPage, setRsoPage] = useState(1);
    const [rsoPerPage, setRsoPerPage] = useState(PAGE_SIZE);
    const [openRsos, setOpenRsos] = useState({});

    /* :view switches inside the SAME mounted component — null the data
     * so the single BrandLoader gates the incoming view (RULEBOOK §5).
     * Date changes refresh in place (sov pattern: old data stays, the
     * toolbar refresh button spins). */
    useEffect(() => {
        setData(null);
        setError('');
    }, [view]);

    useEffect(() => {
        let cancelled = false;
        const fetchData = async () => {
            setBusy(true);
            setError('');
            try {
                const response = await paymentsApi.insights({ view, from, to });
                if (cancelled) return;
                setData(response);
                setLastSyncAt(new Date());
            } catch (err) {
                if (cancelled) return;
                const message = getApiErrorMessage(err, 'Could not load payments dashboard.');
                setError(message);
                toast.error(message);
            } finally {
                if (!cancelled) setBusy(false);
            }
        };
        fetchData();
        return () => { cancelled = true; };
    }, [view, from, to, refreshKey]);

    useEffect(() => {
        setShowroomPage(1);
        setRsoPage(1);
        setOpenShowroomCodes({});
        setHealthDetails({});
        setOpenRsos({});
    }, [view, from, to]);

    if (!VIEW_META[routeView]) return <Navigate to="/payments/dashboard" replace />;

    const totals = data?.totals || {};
    const byMode = data?.byMode || [];
    const branches = data?.branches || [];
    const rsos = data?.rsos || [];
    const returns = data?.returns || {};
    const showroomHealth = data?.showroomHealth || [];
    const recon = data?.reconciliation || null;

    const activeModes = normaliseMix(byMode);
    const methodSummary = data?.methodSummary || {};
    const headline = data?.headline || { value: totals.value || 0, basis: 'gross', label: meta.amountLabel };
    /* Frontend MUST consume backend's canonical headline.value (locked
     * per PAYMENTS_CALCULATION_SPEC.md §2.1). No view-switch here. */
    const headlineValue = headline.value;
    const headlineBasis = headline.basis;            // 'net' | 'gross' | 'mode-gross'
    const headlineLabel = headline.label || meta.amountLabel;
    const headlineBills = (returns?.bills_total ?? totals.bills) || 0;
    const avgBill       = (returns?.avg_bill_net != null && view === 'dashboard')
        ? Number(returns.avg_bill_net) || 0
        : (Number(totals.avg_bill) || 0);
    const activeMethodCount = Number.isFinite(methodSummary.activeMethodCount)
        ? methodSummary.activeMethodCount
        : activeModes.length;
    const topMode = topMethod(byMode);

    /* ADMIN is the shared counter login — never an RSO (UI rule). */
    const rsoRows = withoutAdminRso(rsos);

    const toggleOpen = (setter) => (key) => {
        setter((state) => ({ ...state, [key]: !state[key] }));
    };

    const cacheKey = (code) => `${code}:${from}:${to}`;
    const toggleShowroomRow = async (code, hasIssues = true) => {
        /* Multi-open: toggle this row's flag independently of others.
         * Closing the row preserves its loaded details in the cache so
         * re-opening is instant. */
        const willOpen = !openShowroomCodes[code];
        setOpenShowroomCodes((state) => ({ ...state, [code]: willOpen }));
        if (!willOpen) return;
        const key = cacheKey(code);
        if (!hasIssues) {
            setHealthDetails((state) => ({
                ...state,
                [key]: { diffBills: [], missingBills: [], loaded: true, busy: false },
            }));
            return;
        }
        if (healthDetails[key]?.loaded) return;
        setHealthDetails((state) => ({ ...state, [key]: { ...(state[key] || {}), busy: true } }));
        try {
            /* Fetch only DIFF_OTHER (non-return mismatches) for the
             * drilldown — GRN-driven diffs are already explained by
             * the GRN Returns block. */
            const [diff, miss] = await Promise.all([
                paymentsApi.billHealth({ from, to, branchCode: code, status: 'DIFF_OTHER', perPage: 200 }),
                paymentsApi.billHealth({ from, to, branchCode: code, status: 'MISSING',    perPage: 200 }),
            ]);
            setHealthDetails((state) => ({
                ...state,
                [key]: {
                    diffBills:    diff.rows  || [],
                    missingBills: miss.rows  || [],
                    diffTotal:    diff.total || 0,
                    missTotal:    miss.total || 0,
                    loaded: true,
                    busy: false,
                },
            }));
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load bill details.'));
            setHealthDetails((state) => ({ ...state, [key]: { ...(state[key] || {}), busy: false } }));
        }
    };

    /* CSV exports — flatten the in-memory data so the user can download
     * what's currently on screen for the picked from/to window. */
    const exportMethodMixCsv = () => {
        const active = normaliseMix(byMode);
        const rows = active.map((m, idx) => ({
            rank: idx + 1,
            code: m.mode.toUpperCase(),
            method: m.label,
            value: Math.round(m.value || 0),
            share_pct: Number((m.pct || 0).toFixed(2)),
        }));
        const cols = [
            { key: 'rank',      label: 'Rank' },
            { key: 'code',      label: 'Code' },
            { key: 'method',    label: 'Method' },
            { key: 'value',     label: 'Value (₹)' },
            { key: 'share_pct', label: 'Share %' },
        ];
        downloadCsv(`payments-method-mix-${from}-to-${to}.csv`, toCsv(rows, cols));
    };

    const flattenMethodMix = (mix = []) => {
        const out = {};
        for (const m of mix) {
            const code = String(m.mode || '').toUpperCase();
            if (!code) continue;
            out[`mode_${code}`] = Math.round(Number(m.value) || 0);
        }
        return out;
    };

    const collectMethodCodes = () => {
        const codes = new Set();
        for (const m of byMode) codes.add(String(m.mode || '').toUpperCase());
        return Array.from(codes);
    };

    const exportShowroomsCsv = () => {
        const allMethodCodes = collectMethodCodes();
        const healthByCode = new Map();
        for (const h of showroomHealth) {
            if (h?.code) healthByCode.set(String(h.code).toUpperCase(), h);
        }
        const seen = new Set();
        const rows = [];
        for (const b of branches) {
            const upper = String(b.code || '').toUpperCase();
            seen.add(upper);
            const h = healthByCode.get(upper) || {};
            rows.push({
                code: b.code,
                name: b.name,
                collection:   Math.round(Number(b.value) || 0),
                bills:        Number(b.bills) || 0,
                customers:    Number(b.customers) || 0,
                sale_net:     Math.round(Number(h.sale_net_value) || 0),
                pay_net:      Math.round(Number(h.pay_net_value)  || 0),
                value_diff:   Math.round(Number(h.value_diff) || 0),
                bills_match:    Number(h.bills_match) || 0,
                bills_diff_grn: Number(h.bills_diff_grn) || 0,
                bills_diff_oth: Number(h.bills_diff_other) || 0,
                bills_missing:  Number(h.bills_missing) || 0,
                ...flattenMethodMix(b.method_mix),
            });
        }
        for (const h of showroomHealth) {
            const upper = String(h.code || '').toUpperCase();
            if (seen.has(upper)) continue;
            rows.push({
                code: h.code, name: h.name,
                collection: 0, bills: h.bills_total || 0, customers: 0,
                sale_net:   Math.round(Number(h.sale_net_value) || 0),
                pay_net:    Math.round(Number(h.pay_net_value)  || 0),
                value_diff: Math.round(Number(h.value_diff) || 0),
                bills_match:    Number(h.bills_match) || 0,
                bills_diff_grn: Number(h.bills_diff_grn) || 0,
                bills_diff_oth: Number(h.bills_diff_other) || 0,
                bills_missing:  Number(h.bills_missing) || 0,
            });
        }
        const cols = [
            { key: 'code',          label: 'Code' },
            { key: 'name',          label: 'Showroom' },
            { key: 'collection',    label: 'Collection (₹)' },
            { key: 'bills',         label: 'Bills' },
            { key: 'customers',     label: 'Customers' },
            { key: 'sale_net',      label: 'Sales Net (₹)' },
            { key: 'pay_net',       label: 'Payments Net (₹)' },
            { key: 'value_diff',    label: 'Diff (₹)' },
            { key: 'bills_match',   label: 'Bills Match' },
            { key: 'bills_diff_grn',label: 'Bills GRN' },
            { key: 'bills_diff_oth',label: 'Bills Other Diff' },
            { key: 'bills_missing', label: 'Bills Missing' },
            ...allMethodCodes.map((c) => ({ key: `mode_${c}`, label: `${c} (₹)` })),
        ];
        downloadCsv(`payments-showrooms-${from}-to-${to}.csv`, toCsv(rows, cols));
    };

    const exportRsosCsv = () => {
        const allMethodCodes = collectMethodCodes();
        /* Mirror the on-screen list: ADMIN (counter login) excluded. */
        const rows = rsoRows.map((r, idx) => ({
            rank: idx + 1,
            name: r.name,
            value: Math.round(Number(r.value) || 0),
            bills: Number(r.bills) || 0,
            customers: Number(r.customers) || 0,
            ...flattenMethodMix(r.method_mix),
        }));
        const cols = [
            { key: 'rank',      label: 'Rank' },
            { key: 'name',      label: 'RSO' },
            { key: 'value',     label: 'Collection (₹)' },
            { key: 'bills',     label: 'Bills' },
            { key: 'customers', label: 'Customers' },
            ...allMethodCodes.map((c) => ({ key: `mode_${c}`, label: `${c} (₹)` })),
        ];
        downloadCsv(`payments-rsos-${from}-to-${to}.csv`, toCsv(rows, cols));
    };

    const applyPreset = (p) => { const r = p.range(); setFrom(r.from); setTo(r.to); };
    const rangeLabel = `${prettyDate(from)} → ${prettyDate(to)}`;

    return (
        <div className="page pmx">

            {/* ── Toolbar — presets · custom dates · refresh (sov pattern) ── */}
            <div className="sov-toolbar" role="group" aria-label="Date range">
                <div className="sov-toolbar__presets">
                    {PRESETS.map((p) => (
                        <button
                            key={p.key}
                            type="button"
                            className={`sov-chip ${preset === p.key ? 'is-on' : ''}`}
                            onClick={() => applyPreset(p)}
                        >
                            {p.label}
                        </button>
                    ))}
                </div>

                <div className="sov-toolbar__dates">
                    <input
                        type="date" className="sov-date" value={from} max={to}
                        onChange={(e) => e.target.value && setFrom(e.target.value)}
                        aria-label="From date"
                    />
                    <span className="sov-toolbar__arrow" aria-hidden>→</span>
                    <input
                        type="date" className="sov-date" value={to} min={from} max={todayYMD()}
                        onChange={(e) => e.target.value && setTo(e.target.value)}
                        aria-label="To date"
                    />
                </div>

                <div className="sov-toolbar__end">
                    {lastSyncAt && (
                        <span className="sov-toolbar__sync" title="Last refreshed">
                            {lastSyncAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                    )}
                    <button
                        type="button"
                        className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
                        onClick={() => setRefreshKey((key) => key + 1)}
                        disabled={busy}
                        aria-label="Refresh"
                        title="Refresh"
                    >
                        <IconRefresh size={15} />
                    </button>
                </div>
            </div>

            {/* ONE BrandLoader for the page, gated on data EXISTENCE — the
               :view param switches in place and data is nulled above, so
               the previous view never flashes under the new heading. */}
            {!data ? (
                error ? (
                    <section className="pmx-error" role="alert">
                        <div>
                            <strong>Could not load payments</strong>
                            <span>{error}</span>
                        </div>
                        <AppButton variant="secondary" size="sm" onClick={() => setRefreshKey((key) => key + 1)}>
                            Try again
                        </AppButton>
                    </section>
                ) : (
                    <BrandLoader label={`Loading ${meta.label.toLowerCase()}…`} className="sov-pageloader" />
                )
            ) : (
            <>
            {/* ── KPI row — decision numbers first ── */}
            <div className="sov-kpis">
                <KpiCard
                    accent={meta.accent}
                    icon={<IconRupee size={16} />}
                    label={headlineLabel}
                    value={compactRs(headlineValue)}
                    title={fullRs(headlineValue)}
                    sub={view === 'dashboard'
                        ? `Gross ${compactRs(returns?.gross_value || 0)} ${compactRsLoss(Math.abs(returns?.return_value || 0))} GRN = Net`
                        : (headlineBasis === 'mode-gross' ? 'Gross collection (this mode)' : 'Mode total')}
                />
                {view === 'dashboard' && (
                    <KpiCard
                        accent="blue"
                        icon={<IconReports size={16} />}
                        label="Gross Collection"
                        value={compactRs(Number(returns?.gross_value) || 0)}
                        title={fullRs(Number(returns?.gross_value) || 0)}
                        sub={`Before GRN impact · ${fullN(headlineBills)} bills`}
                    />
                )}
                {view === 'dashboard' && (
                    <KpiCard
                        accent="rose"
                        icon={<IconReturn size={16} />}
                        label="GRN Returns"
                        value={compactRs(Math.abs(Number(returns?.return_value) || 0))}
                        title={fullRs(Math.abs(Number(returns?.return_value) || 0))}
                        sub={`${fullN(returns?.bills_with_return || 0)} bills · ${fullN(returns?.bills_fully_returned || 0)} full · ${fullN(returns?.bills_partial_return || 0)} partial`}
                    />
                )}
                {view === 'dashboard' && recon && (
                    <KpiCard
                        accent="amber"
                        icon={<IconScale size={16} />}
                        label="Sales ↔ Pay Diff"
                        value={compactRs(Math.abs(Number(recon.diff_net) || 0))}
                        title={fullRs(Math.abs(Number(recon.diff_net) || 0))}
                        sub={`Sales ${compactRs(recon.sales_net || 0)} − Pay ${compactRs(recon.pay_net || 0)} = GRN by math`}
                    />
                )}
                <KpiCard
                    accent="emerald"
                    icon={<IconCard size={16} />}
                    label="Payment Methods"
                    value={fullN(activeMethodCount)}
                    sub={topMode ? `Top ${topMode.label} · ${compactRs(topMode.value)}` : 'No method split yet'}
                />
                <KpiCard
                    accent="violet"
                    icon={<IconReceipt size={16} />}
                    label={view === 'dashboard' ? 'Average Bill (net)' : `Average ${meta.amountLabel.split(' ')[0]}/Bill`}
                    value={compactRs(avgBill || (totals.bills > 0 ? totals.value / totals.bills : 0))}
                    title={fullRs(avgBill || (totals.bills > 0 ? totals.value / totals.bills : 0))}
                    sub={view === 'dashboard'
                        ? `Net ÷ ${fullN(headlineBills)} bills · ${fullN(totals.branches || 0)} showrooms`
                        : `${meta.amountLabel} ÷ ${fullN(totals.bills || 0)} bills (this mode only)`}
                />
                <KpiCard
                    accent="cyan"
                    icon={<IconUsers size={16} />}
                    label="Customers Touched"
                    value={fullN(totals.customers || 0)}
                    sub={`${fullN(totals.rsos || 0)} RSOs active`}
                />
            </div>

            {/* ── Payment-mix — how the money came in ── */}
            <MethodsSection
                modes={byMode}
                branches={branches}
                totals={totals}
                methodTotal={methodSummary?.total || 0}
                rangeLabel={rangeLabel}
                busy={busy}
                onExport={exportMethodMixCsv}
            />

            {/* ── Showroom-wise collection + reconciliation health ── */}
            <ShowroomSection
                branches={branches}
                healthRows={showroomHealth}
                busy={busy}
                rangeLabel={rangeLabel}
                search={showroomQ}
                setSearch={setShowroomQ}
                statusFilter={showroomStatus}
                setStatusFilter={setShowroomStatus}
                page={showroomPage}
                setPage={setShowroomPage}
                perPage={showroomPerPage}
                setPerPage={setShowroomPerPage}
                openCodes={openShowroomCodes}
                onToggle={toggleShowroomRow}
                detailFor={(code) => healthDetails[cacheKey(code)]}
                onExport={exportShowroomsCsv}
            />

            {/* ── RSO-wise (emp_code chip + clean name, ADMIN excluded) ── */}
            <RsoSection
                rows={rsoRows}
                busy={busy}
                rangeLabel={rangeLabel}
                search={rsoQ}
                setSearch={setRsoQ}
                page={rsoPage}
                setPage={setRsoPage}
                perPage={rsoPerPage}
                setPerPage={setRsoPerPage}
                openMap={openRsos}
                onToggle={toggleOpen(setOpenRsos)}
                onExport={exportRsosCsv}
            />

            {/* ── Per-mode raw bill dump (demoted, collapsed by default) ── */}
            {view !== 'dashboard' && (
                <ModeBillsSection
                    key={view}
                    view={view}
                    viewMeta={meta}
                    from={from}
                    to={to}
                    rangeLabel={rangeLabel}
                />
            )}

            {/* ── GEP-specific: issued vs applied parity vs Revenue Report ── */}
            {view === 'gep' && (
                <GepIssuedPanel from={from} to={to} byBranchApplied={branches} rangeLabel={rangeLabel} />
            )}
            </>
            )}
        </div>
    );
};

export default PaymentMethodPage;
