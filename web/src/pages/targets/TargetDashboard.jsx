/* Achievement — Anvatrix Surface + RecordList + Stat / ax-meter.
 * Same /targets/dashboard APIs and maths; selling showrooms only (server
 * sells filter). Empty targets read "Target not set". Expanded heads: Sale/
 * Kitty meter = actual÷target; Diamond/Antique meter = share of sale with
 * tier-param ticks. Kitty stays outside Total sales. */

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { targetsApi } from '../../api/targets.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { toReportCsv, downloadCsv } from '../../utils/csv.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { isTargetConfigured, saleScopeNote, summarizeTargetHead } from '../../utils/targetReporting.js';
import { validMonthParam } from './targetEditorModel.js';
import { Surface, PageHeader, Section, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { MISSING, formatMoney } from '../../anvatrix/format.js';

const STORE_HEADS = [
    { slug: 'sale', label: 'Sale' },
    { slug: 'diamond', label: 'Diamond' },
    { slug: 'antique', label: 'Antique / PJWS' },
    { slug: 'kitty', label: 'Kitty' },
];
const RSO_HEADS = [...STORE_HEADS, { slug: 'collection', label: 'Collection' }];
const SET_ROLES = ['super_admin', 'admin'];

const currentMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const GRACE_DAYS = 3;
const activeMonth = () => {
    const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' })
        .format(new Date()).split('-').map(Number);
    if (d <= GRACE_DAYS) {
        const py = m === 1 ? y - 1 : y;
        const pm = m === 1 ? 12 : m - 1;
        return `${py}-${String(pm).padStart(2, '0')}`;
    }
    return `${y}-${String(m).padStart(2, '0')}`;
};
const prevMonthOf = (ym) => {
    const [y, m] = String(ym).split('-').map(Number);
    const py = m === 1 ? y - 1 : y;
    const pm = m === 1 ? 12 : m - 1;
    return `${py}-${String(pm).padStart(2, '0')}`;
};

const bySaleDesc = (a, b) => (b.heads?.sale?.achievement_pct ?? -1) - (a.heads?.sale?.achievement_pct ?? -1);
const known = (value) => value != null && value !== '' && Number.isFinite(Number(value));

const meterFillClass = (pct) => {
    if (pct == null) return 'ax-meter-fill';
    if (pct >= 90) return 'ax-meter-fill ax-meter-fill-success';
    if (pct >= 60) return 'ax-meter-fill ax-meter-fill-warning';
    return 'ax-meter-fill ax-meter-fill-danger';
};
const badgeTone = (pct) => {
    if (pct == null) return 'neutral';
    if (pct >= 100) return 'success';
    if (pct >= 80) return 'warning';
    return 'danger';
};

/** Anvatrix progress meter — width only when pct is known; never a fake 0 bar.
 *  Optional `marks` are share/scale ticks on the track (tier params), not chips. */
const Meter = ({ pct, label, valueLabel, fillPct, marks }) => {
    if (pct == null) return null;
    const width = Math.min(100, Math.max(0, Number(pct)));
    const tonePct = fillPct == null ? pct : fillPct;
    return (
        <div className="ax-meter" aria-hidden={label ? undefined : true} aria-label={label || undefined}>
            {label || valueLabel ? (
                <div className="ax-meter-head">
                    {label ? <span className="ax-list-meta">{label}</span> : <span />}
                    {valueLabel ? <span className="ax-meter-value">{valueLabel}</span> : null}
                </div>
            ) : null}
            <div className="ax-meter-track">
                <span className={meterFillClass(tonePct)} style={{ width: `${width}%` }} />
                {Array.isArray(marks) && marks.length ? marks.map((mark) => {
                    const at = Math.min(100, Math.max(0, Number(mark.at)));
                    if (!Number.isFinite(at)) return null;
                    return (
                        <span
                            key={mark.key}
                            className="ax-meter-mark"
                            data-done={mark.done ? 'true' : undefined}
                            style={{ left: `${at}%` }}
                            title={mark.title}
                        />
                    );
                }) : null}
            </div>
        </div>
    );
};

const money = (value, missing = MISSING.noData) => (known(value) ? formatMoney(value, { compact: true }) : missing);
const fullMoney = (value) => (known(value)
    ? Number(value).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })
    : MISSING.noData);
const Amount = ({ value, missing }) => (
    <span title={known(value) ? fullMoney(value) : (missing || MISSING.noData)}>
        {money(value, missing || MISSING.noData)}
    </span>
);

const coverageText = (row) => ({
    registered: 'Registered · not yet trading',
    not_open: 'Not open in this month',
    missing: 'No actual records available',
    data_present: 'Observed records',
}[row.coverage_state] || MISSING.noData);

const tierMark = (tier) => (tier?.is_ratio
    ? (known(tier.param) ? `${tier.param}%` : MISSING.noData)
    : money(tier?.target, 'Not available'));

/** Fill-tone for ratio heads: progress toward the top tier param (not ₹ vs effective). */
const ratioTonePct = (head, share) => {
    if (share == null) return null;
    const params = (Array.isArray(head?.tiers) ? head.tiers : [])
        .map((tier) => Number(tier.param))
        .filter((value) => Number.isFinite(value) && value > 0);
    if (!params.length) return share;
    return (share / Math.max(...params)) * 100;
};

const missingHeadValue = (head, configured) => {
    if (head?.pending) return 'Not available';
    if (!configured) return MISSING.target;
    return MISSING.noData;
};

/** Money-target head (Sale / Kitty / Collection): ach% hero, ₹ of ₹, Achievement meter. */
const moneyHeadCopy = (head) => {
    const configured = isTargetConfigured(head);
    const targetMissing = !head || head.state === 'not-set' ? MISSING.target : 'Not available';
    const achPct = head?.pending ? null : (known(head?.achievement_pct) ? Number(head.achievement_pct) : null);
    const fact = [
        known(head?.actual) ? money(head.actual) : MISSING.noData,
        'of',
        known(head?.target) ? money(head.target) : targetMissing,
    ].join(' ');
    return {
        headline: achPct,
        missing: achPct == null ? missingHeadValue(head, configured) : undefined,
        fact,
        meterPct: achPct,
        meterLabel: 'Achievement',
        marks: undefined,
        meta: null,
    };
};

/** Share-of-sale head (Diamond / Antique): share% hero, ticks only, no ₹-vs-effective on the bar. */
const ratioHeadCopy = (head) => {
    const configured = isTargetConfigured(head);
    const sharePct = head?.pending ? null : (known(head?.actual_ratio) ? Number(head.actual_ratio) : null);
    const tiers = Array.isArray(head?.tiers) ? head.tiers : [];
    const fact = [
        known(head?.actual) ? `Actual ${money(head.actual)}` : `Actual ${MISSING.noData}`,
        known(head?.param) ? `target ${head.param}% of sale` : `target ${MISSING.target}`,
    ].join(' · ');
    const marks = tiers.length > 1
        ? tiers.map((tier) => {
            const at = known(tier.param) ? Number(tier.param) : null;
            const met = known(head.actual) && Number(tier.target) > 0
                && Number(head.actual) >= Number(tier.target);
            return {
                key: tier.tier,
                at,
                done: met,
                title: `Tier ${tier.tier}: ${tierMark(tier)}${tier.tier === head.active_tier ? ' · current' : ''}`,
            };
        }).filter((mark) => mark.at != null)
        : undefined;
    const meta = tiers.length > 1
        && (known(head?.active_tier) || known(head?.tiers_met) || known(head?.tier_count))
        ? [
            known(head.active_tier) ? `Tier ${head.active_tier}` : null,
            known(head.tiers_met) && known(head.tier_count)
                ? `${head.tiers_met} of ${head.tier_count} met`
                : null,
        ].filter(Boolean).join(' · ')
        : null;
    return {
        headline: sharePct,
        missing: sharePct == null ? missingHeadValue(head, configured) : undefined,
        fact,
        meterPct: sharePct,
        meterLabel: '% of sale',
        fillPct: ratioTonePct(head, sharePct),
        marks,
        meta,
    };
};

/** One head inside the expanded RecordList panel. */
const HeadPanel = ({ label, head }) => {
    const copy = head?.is_ratio ? ratioHeadCopy(head) : moneyHeadCopy(head);
    return (
        <div className="dbx-ach-head">
            <Stat
                label={label}
                missing={copy.missing}
                value={copy.headline == null ? undefined : `${copy.headline}%`}
                caption={copy.fact}
            />
            <Meter
                pct={copy.meterPct}
                fillPct={copy.fillPct}
                valueLabel={copy.meterPct == null ? undefined : `${copy.meterPct}%`}
                label={copy.meterPct == null ? undefined : copy.meterLabel}
                marks={copy.marks}
            />
            {copy.meta ? <p className="dbx-ach-head__meta ax-list-meta">{copy.meta}</p> : null}
        </div>
    );
};

const saleRowCopy = (sale) => {
    if (sale?.pending) return { badge: 'Not available', amounts: null, pct: null };
    const pct = known(sale?.achievement_pct) ? Number(sale.achievement_pct) : null;
    if (pct == null) {
        const label = sale?.state === 'not-set' || !sale || !isTargetConfigured(sale)
            ? MISSING.target
            : MISSING.noData;
        return { badge: label, amounts: sale, pct: null };
    }
    return { badge: `${pct}%`, amounts: sale, pct };
};

export default function TargetDashboard() {
    const { user } = useAuth();
    const navigate = useNavigate();
    const canSet = SET_ROLES.includes(user?.role);
    const [params, setParams] = useSearchParams();
    const month = validMonthParam(params.get('month'), currentMonth()) || activeMonth();
    const setMonth = (value) => {
        const next = validMonthParam(value, currentMonth());
        if (!next || next === month) return;
        setParams((current) => {
            const nextParams = new URLSearchParams(current);
            nextParams.set('month', next);
            return nextParams;
        }, { replace: true });
    };

    const [tab, setTab] = useState('showrooms');
    const [q, setQ] = useState('');
    const [page, setPage] = useState(1);
    const [openId, setOpenId] = useState(null);

    const dashQ = useApiQuery(['targets', 'dashboard', { month }], () => targetsApi.dashboard(month), { refetchInterval: 60_000 });
    const prevQ = useApiQuery(
        ['targets', 'dashboard', { month: prevMonthOf(month) }],
        () => targetsApi.dashboard(prevMonthOf(month)),
        { retry: 0 },
    );
    const data = dashQ.data;
    const stores = useMemo(() => [...(data?.stores || [])].sort(bySaleDesc), [data]);
    const prevStores = prevQ.data?.stores || null;
    const scopeNote = saleScopeNote(data?.metadata?.storeSaleScope, prevQ.data?.metadata?.storeSaleScope);
    const allRsos = data?.rsos || [];
    const scheme = data?.scheme;

    useEffect(() => { setPage(1); setOpenId(null); }, [q, tab, month]);

    const filtered = useMemo(() => {
        const needle = q.trim().toLowerCase();
        if (tab === 'showrooms') {
            const rows = needle
                ? stores.filter((row) => `${row.branch_name || ''} ${row.branch_code || ''}`.toLowerCase().includes(needle))
                : stores;
            return [...rows].sort(bySaleDesc);
        }
        const rows = needle
            ? allRsos.filter((row) => `${row.rso_name || ''} ${row.emp_code || ''} ${row.branch_code || ''}`.toLowerCase().includes(needle))
            : allRsos;
        return [...rows].sort(bySaleDesc);
    }, [allRsos, q, stores, tab]);

    const pages = Math.max(1, Math.ceil(filtered.length / PAGINATION_PAGE_SIZE) || 1);
    const pageRows = filtered.slice((page - 1) * PAGINATION_PAGE_SIZE, page * PAGINATION_PAGE_SIZE);
    const heads = tab === 'showrooms' ? STORE_HEADS : RSO_HEADS;

    const listItems = useMemo(() => pageRows.map((row) => {
        const kind = tab === 'showrooms' ? 'store' : 'rso';
        const id = kind === 'store' ? `s:${row.branch_id}` : `r:${row.rso_key}`;
        const code = kind === 'store' ? row.branch_code : row.emp_code;
        const name = kind === 'store' ? (row.branch_name || row.branch_code) : row.rso_name;
        const sale = row.heads?.sale;
        const rowCopy = saleRowCopy(sale);
        const actualTitle = known(sale?.actual) ? fullMoney(sale.actual) : MISSING.noData;
        const targetTitle = known(sale?.target) ? fullMoney(sale.target) : MISSING.target;

        return {
            id,
            title: name || MISSING.noData,
            meta: kind === 'store'
                ? `${code || MISSING.noData} · ${coverageText(row)}`
                : `${code || MISSING.noData} · Showroom ${row.branch_code || MISSING.noData}`,
            badge: {
                label: rowCopy.badge,
                tone: rowCopy.pct == null ? 'neutral' : badgeTone(rowCopy.pct),
            },
            figure: (
                <div className="dbx-ach-row">
                    <span className="ax-list-meta" title={`${actualTitle} / ${targetTitle}`}>
                        <Amount value={sale?.actual} />
                        {' / '}
                        <Amount value={sale?.target} missing={MISSING.target} />
                    </span>
                    <Meter pct={rowCopy.pct} label={rowCopy.pct == null ? undefined : 'Achievement'} />
                </div>
            ),
            detail: (
                <div className="dbx-ach-heads">
                    {heads.map((head) => (
                        <HeadPanel key={head.slug} label={head.label} head={row.heads?.[head.slug]} />
                    ))}
                </div>
            ),
        };
    }), [heads, pageRows, tab]);

    const exportCsv = () => {
        if (!filtered.length) return;
        const isStore = tab === 'showrooms';
        const num = (value) => (value == null || value === '' ? '' : Number(value));
        const pctFmt = (value) => (value == null ? '' : value);
        const idCols = isStore
            ? [
                { key: 'branch_code', label: 'Showroom Code', text: true },
                { key: 'branch_name', label: 'Showroom' },
                { key: 'coverage_state', label: 'Coverage' },
                { key: 'active_since', label: 'Trading Since' },
            ]
            : [
                { key: 'emp_code', label: 'Emp Code', text: true },
                { key: 'rso_name', label: 'RSO Name' },
                { key: 'branch_code', label: 'Showroom', text: true },
            ];
        const headCols = heads.flatMap((head) => [
            { key: `heads.${head.slug}.actual`, label: `${head.label} Actual (₹)`, format: num },
            { key: `heads.${head.slug}.target`, label: `${head.label} Target (₹)`, format: num },
            { key: `heads.${head.slug}.achievement_pct`, label: `${head.label} Ach %`, format: pctFmt },
        ]);
        const meta = {
            report: isStore ? 'Target achievement by showroom' : 'Target achievement by salesperson',
            scope: user?.role === 'user' ? 'Your own showroom' : 'Showrooms within your access',
            filters: [
                ['Month', prettyMonth(month)],
                ['Search', q.trim() || 'None'],
                ['Showrooms', 'All showrooms in scope'],
            ],
            dateBasis: `Calendar month ${month} (IST), actuals as observed so far`,
            coverage: 'Observed source records; complete synchronization is unverified. A missing actual, target or achievement is blank, never 0.',
        };
        downloadCsv(`achievement-${tab}-${month}.csv`, toReportCsv(meta, filtered, [...idCols, ...headCols]));
        toast.success(`${filtered.length} ${isStore ? 'showrooms' : 'RSOs'} downloaded.`);
    };

    return (
        <Surface className="tgx tgx--achievement" themeControl={false}>
            <PageHeader
                title="Achievement"
                subtitle={`Showroom and RSO targets vs live sales · ${prettyMonth(month)}`}
                primary={canSet ? (
                    <Button
                        label="Set showroom targets"
                        onClick={() => navigate(`/targets/set/showroom?month=${month}`)}
                    />
                ) : null}
                secondary={(
                    <Button
                        label="Export CSV"
                        variant="outline"
                        disabled={!filtered.length || Boolean(dashQ.error) || dashQ.isFetching}
                        onClick={exportCsv}
                    />
                )}
            />

            <Tools
                ariaLabel="Achievement filters"
                search={q}
                onSearch={(value) => { setQ(value); setPage(1); }}
                searchLabel={tab === 'showrooms' ? 'Search showrooms' : 'Search name / emp code'}
                searchPlaceholder={tab === 'showrooms' ? 'Search showrooms' : 'Search name / emp code'}
                filters={[{
                    type: 'month',
                    key: 'month',
                    label: 'Month',
                    ariaLabel: `Month · ${prettyMonth(month)}`,
                    value: month,
                    max: currentMonth(),
                    onChange: setMonth,
                }]}
            />

            {dashQ.error ? <Banner tone="danger" title="Achievement could not load" body="Try again shortly." /> : null}
            {prevQ.error ? (
                <Banner
                    tone="info"
                    title="Last-month comparison is unavailable"
                    action={<Button label="Retry comparison" variant="ghost" size="sm" onClick={() => prevQ.refetch()} />}
                />
            ) : null}
            {data && !scheme ? (
                <p className="ax-section-sub" role="status">
                    {`Targets are not set for ${prettyMonth(month)}. Observed actuals remain visible.`}
                </p>
            ) : null}
            <p className="ax-section-sub" role="note">
                Observed source records · complete synchronization is unverified. Kitty uses gross new value for the month.
            </p>
            {scopeNote ? <p className="ax-section-sub" role="note">{scopeNote}</p> : null}

            {dashQ.loading && !data ? <SkeletonRows count={5} /> : null}

            {data ? (
                <>
                    <div className="ax-field-grid" style={{ marginTop: 'var(--space-4)' }}>
                        {STORE_HEADS.map((head) => {
                            const summary = summarizeTargetHead(stores, prevStores, head.slug);
                            const configured = stores.some((store) => isTargetConfigured(store.heads?.[head.slug]));
                            if (!configured) {
                                return (
                                    <Stat
                                        key={head.slug}
                                        label={head.label}
                                        missing={MISSING.target}
                                        caption={`${prettyMonth(month)} · selling showrooms`}
                                    />
                                );
                            }
                            if (summary.target == null) {
                                return (
                                    <Stat
                                        key={head.slug}
                                        label={head.label}
                                        missing={MISSING.noData}
                                        caption={`${prettyMonth(month)} · no showroom has both target and actual`}
                                    />
                                );
                            }
                            return (
                                <Stat
                                    key={head.slug}
                                    label={head.label}
                                    value={`${summary.achievement}%`}
                                    caption={`${formatMoney(summary.targetActual, { compact: true })} of ${formatMoney(summary.target, { compact: true })} · ${prettyMonth(month)} · sum actual ÷ sum target`}
                                />
                            );
                        })}
                    </div>

                    <Section
                        id="tgx-perf"
                        title={tab === 'showrooms' ? 'Showroom achievement' : 'RSO achievement'}
                        sub={`${filtered.length} ${tab === 'showrooms' ? 'selling showrooms' : 'RSOs'} · warehouses omitted · ${prettyMonth(month)}${scheme ? ` · ${scheme.status === 'locked' ? 'Locked' : 'Draft'}` : ''}`}
                        footer={pageRows.length ? (
                            <Pager
                                page={page}
                                pages={pages}
                                records={filtered.length}
                                recordLabel={tab === 'showrooms' ? 'Showrooms' : 'Salespeople'}
                                onGo={(next) => { setOpenId(null); setPage(next); }}
                            />
                        ) : undefined}
                    >
                        <div
                            className="tgx-tabs"
                            role="group"
                            aria-label="Performance view"
                            style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', marginBottom: 'var(--space-3)' }}
                        >
                            <Button
                                size="sm"
                                variant={tab === 'showrooms' ? 'primary' : 'ghost'}
                                aria-pressed={tab === 'showrooms'}
                                onClick={() => { setTab('showrooms'); setPage(1); }}
                            >
                                {`Showrooms (${stores.length})`}
                            </Button>
                            <Button
                                size="sm"
                                variant={tab === 'rsos' ? 'primary' : 'ghost'}
                                aria-pressed={tab === 'rsos'}
                                onClick={() => { setTab('rsos'); setPage(1); }}
                            >
                                {`Salespeople (${allRsos.length})`}
                            </Button>
                        </div>

                        {pageRows.length === 0 ? (
                            <EmptyState
                                title={tab === 'showrooms' ? 'No showrooms' : 'No RSOs'}
                                body={q ? 'Nothing matches this search.' : 'No rows for this month.'}
                            />
                        ) : (
                            <RecordList
                                items={listItems}
                                openId={openId}
                                onOpenChange={setOpenId}
                                empty={tab === 'showrooms' ? 'No showrooms' : 'No RSOs'}
                            />
                        )}
                    </Section>
                </>
            ) : null}
        </Surface>
    );
}
