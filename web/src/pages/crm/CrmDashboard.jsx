/* CRM Overview — the new-customer console.
 *
 * Answers, in order: kitne NAYE customer ID bane, kitne CONVERT hue
 * (bill / kitty), kitne THANDE pade hain (non-conversion), aur paisa
 * (net purchase after returns) — phir showroom-wise & RSO-wise pulse.
 *
 * SOURCE NOTE (owner rule, do not regress): the API field `walked_in` counts
 * rows created in crm.v_customers for the window — i.e. CUSTOMER
 * REGISTRATIONS, not reception visits. Actual walk-ins live in the Reception
 * register / Excel, which is not connected. So every label here says
 * "registered" / "new customer IDs", and the conversion ratio is stated as a
 * share of new IDs — never as a visit-conversion rate. API field names and all
 * arithmetic are unchanged; only the display strings carry the real meaning.
 *
 * Data: /crm/dashboard (kpis + branches + rsos), branch-scoped
 * server-side for non-admin roles. ADMIN counter login is filtered out
 * of the RSO list client-side (utils/rso.js — owner-locked rule).
 *
 * UI contract: .sov toolbar/tables + master KpiCard/SectionCard,
 * ONE BrandLoader gated on data EXISTENCE. Styles: styles/crm-pages.css.
 */

import { Fragment, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { withoutAdminRso } from '../../utils/rso.js';
import {
    AppPagination, BrandLoader, SectionCard as Section, AppButton, AppSearchBar,
} from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import {
    IconUsers, IconUserCheck, IconUserX, IconCoins, IconRupee, IconReturn,
} from '../../components/ui/Icons.jsx';
import {
    CrmToolbar, CrmKpiCard, CrmErrorBanner, CrmStaleNotice, CrmEmptyState,
    CrmMetrics, CrmBars, ShareBar, RsoCell, ChevCell,
    TONES, firstOfMonthYMD, todayYMD,
    fmtN, fmtRs, fmtRsFull, fmtRsLoss, safePct, pctStr, formatDate,
} from './components/CrmShared.jsx';
import '../../styles/crm-pages.css';

const prettyRange = (from, to) => `${formatDate(from)} → ${formatDate(to)}`;

export default function CrmDashboard() {
    usePageHeaderSet({
        label: 'CRM',
        title: 'CRM Overview',
        tag: 'New customer registrations, conversion, returns and showroom follow-up pulse.',
    });

    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonthYMD());
    const [to, setTo] = useState(searchParams.get('to') || todayYMD());
    const [openBranches, setOpenBranches] = useState({});
    const [openRsos, setOpenRsos] = useState({});

    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from);
        sp.set('to', to);
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to]);

    /* React Query: cached 60s, instant on revisit. Key varies by range so each
       window caches independently. (No mutations on this page → no invalidate.) */
    const q = useApiQuery(
        ['crm', 'dashboard', { from, to }],
        () => crmApi.dashboard({ from, to }),
        {
            refetchInterval: 60_000,   // auto-refresh while viewing
            /* The key carries only the date window, so the previous window is a
               safe placeholder while the new one loads — `busy` already drives
               the refreshing hint. Without this a date change blanked the whole
               Overview to the page loader (STATE_PATTERNS: the page loader is
               for initial readiness only). */
            placeholderData: (previous) => previous,
        },
    );
    const data = q.data;
    const busy = q.isFetching;
    const err  = q.error;
    const stale = q.backgroundError;
    const load = q.refetch;

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (q.error) toast.error(q.error); }, [q.error]);

    /* ── derived ── */
    const kpis = data?.kpis || {};
    const branches = data?.branches || [];
    /* ADMIN (shared counter login) is NOT an RSO — never in RSO lists. */
    const rsos = useMemo(
        () => withoutAdminRso(data?.rsos || []),
        [data],
    );

    /* Showroom + RSO pulse — searchable + canonical client pagination. */
    const branchPager = useClientPager(branches, { searchKeys: ['code', 'name'] });
    const rsoPager    = useClientPager(rsos,     { searchKeys: ['rso_name', 'rso_emp_code'] });

    /* Totals follow the FILTERED set: a search narrows the grand total to the
       matching rows; with no search it's every row (the true grand total). */
    const totals = useMemo(() => branchPager.filtered.reduce((acc, r) => ({
        walked_in:    acc.walked_in    + (Number(r.walked_in) || 0),
        converted:    acc.converted    + (Number(r.converted) || 0),
        kitty:        acc.kitty        + (Number(r.kitty_count) || 0),
        bills:        acc.bills        + (Number(r.bills) || 0),
        gross_value:  acc.gross_value  + (Number(r.gross_value) || 0),
        return_value: acc.return_value + (Number(r.return_value) || 0),
        net_value:    acc.net_value    + (Number(r.net_value) || 0),
    }), { walked_in: 0, converted: 0, kitty: 0, bills: 0, gross_value: 0, return_value: 0, net_value: 0 }), [branchPager.filtered]);

    const rsoTotals = useMemo(() => rsoPager.filtered.reduce((acc, r) => ({
        net:       acc.net       + (Number(r.net_value) || 0),
        returns:   acc.returns   + (Number(r.return_value) || 0),
        bills:     acc.bills     + (Number(r.bills) || 0),
        withRet:   acc.withRet   + (Number(r.bills_with_return) || 0),
        customers: acc.customers + (Number(r.customers) || 0),
    }), { net: 0, returns: 0, bills: 0, withRet: 0, customers: 0 }), [rsoPager.filtered]);

    /* funnel: bill buyers · kitty-only · not converted (of walked-in) */
    const funnel = useMemo(() => {
        const segs = [
            { key: 'bill',  label: 'Bought (bill)', n: Number(kpis.bill_total) || 0,     tone: TONES.emerald },
            { key: 'kitty', label: 'Kitty-only',    n: Number(kpis.kitty_only) || 0,     tone: TONES.sky },
            { key: 'cold',  label: 'Not converted', n: Number(kpis.non_conversion) || 0, tone: TONES.rose },
        ];
        const sum = segs.reduce((a, s) => a + s.n, 0);
        return { segs, sum };
    }, [kpis]);

    const rangeLabel = prettyRange(from, to);

    /* ── render ── */
    return (
        <div className="page crx crm-dashboard-page">

            <CrmToolbar
                from={from} to={to} onFrom={setFrom} onTo={setTo}
                onRefresh={load} busy={busy}
            />

            {err && <CrmErrorBanner message={err} onRetry={load} />}
            {stale && !err && <CrmStaleNotice message={stale} onRetry={load} busy={busy} />}

            {/* ONE Brand loader until data EXISTS — gating on `busy` would
               flash zero-value KPIs on the first paint. */}
            {!data ? (
                !err && <BrandLoader label="Loading CRM overview…" className="sov-pageloader" />
            ) : (
            <>
            {/* ── KPI row — the new-customer story in six numbers ── */}
            <div className="sov-kpis">
                <CrmKpiCard
                    accent="indigo"
                    icon={<IconUsers size={16} />}
                    label="New Customer IDs"
                    value={fmtN(kpis.walked_in)}
                    sub="registered in this period"
                />
                <CrmKpiCard
                    accent="emerald"
                    icon={<IconUserCheck size={16} />}
                    label="Converted"
                    value={fmtN(kpis.converted)}
                    sub={`${Number(kpis.conversion_pct || 0).toFixed(1)}% of new IDs · ${fmtN(kpis.bill_total)} bill · ${fmtN(kpis.kitty_total)} kitty`}
                />
                <CrmKpiCard
                    accent="cyan"
                    icon={<IconCoins size={16} />}
                    label="Kitty"
                    value={fmtN(kpis.kitty_total)}
                    sub={`${fmtN(kpis.kitty_only)} kitty-only · ${fmtN(kpis.bill_and_kitty)} also bought`}
                />
                <CrmKpiCard
                    accent="amber"
                    icon={<IconUserX size={16} />}
                    label="Non-conversion"
                    value={fmtN(kpis.non_conversion)}
                    sub="cold leads needing follow-up"
                />
                <CrmKpiCard
                    accent="teal"
                    icon={<IconRupee size={16} />}
                    label="Net Purchase"
                    value={fmtRs(kpis.net_purchase_value)}
                    title={fmtRsFull(kpis.net_purchase_value)}
                    sub={`gross ${fmtRs(kpis.gross_purchase_value)} · ${fmtN(kpis.bills)} bills`}
                />
                <CrmKpiCard
                    accent="rose"
                    icon={<IconReturn size={16} />}
                    label="Return Value"
                    value={fmtRsLoss(kpis.return_value)}
                    title={fmtRsFull(kpis.return_value)}
                    sub={`${Number(kpis.return_pct || 0).toFixed(1)}% of gross · ${fmtN(kpis.bills_with_return)} bills`}
                />
            </div>

            {/* Source disclosure (owner rule): these counts are customer IDs
                created in the period, not counted reception visits. */}
            <p className="crx-source-note" role="note">
                Counts are new customer IDs registered in this period, not reception walk-ins.
                Conversion is stated as a share of those new IDs. Actual visit counts live in the
                Reception register and are not connected to this report.
            </p>

            {/* ── Registration → purchase funnel — read it in 3 seconds ── */}
            <Section
                id="crx-funnel"
                title="Registration → Purchase Funnel"
                sub={rangeLabel}
                right={
                    <AppButton
                        variant="secondary"
                        size="sm"
                        onClick={() => navigate('/crm/non-conversion')}
                    >
                        Open non-conversion list
                    </AppButton>
                }
            >
                <div className="crx-funnel">
                    <div className="crx-funnel__bar" role="img" aria-label="Registration to purchase split">
                        {funnel.segs.filter((s) => s.n > 0).map((s) => (
                            <span
                                key={s.key}
                                className="crx-funnel__seg"
                                style={{ width: `${safePct(s.n, funnel.sum)}%`, background: s.tone }}
                                title={`${s.label} — ${fmtN(s.n)} (${pctStr(s.n, kpis.walked_in)})`}
                            />
                        ))}
                    </div>
                    <div className="crx-funnel__legend">
                        <span className="crx-funnel__item">
                            <span className="crx-funnel__dot" style={{ background: TONES.indigo }} />
                            Registered <strong>{fmtN(kpis.walked_in)}</strong>
                        </span>
                        {funnel.segs.map((s) => (
                            <span key={s.key} className="crx-funnel__item">
                                <span className="crx-funnel__dot" style={{ background: s.tone }} />
                                {s.label} <strong>{fmtN(s.n)}</strong> · {pctStr(s.n, kpis.walked_in)}
                            </span>
                        ))}
                    </div>
                </div>
            </Section>

            {/* ── Showroom pulse ── */}
            <Section
                id="crx-showrooms"
                title="Showroom Pulse"
                sub={branchPager.qx
                    ? `${branchPager.filtered.length} of ${branchPager.total} matching “${branchPager.q}” · ${rangeLabel}`
                    : `${branches.length} showrooms · ${rangeLabel}`}
                right={branchPager.total > 0 ? (
                    <div className="crx-tools">
                        <AppSearchBar
                            value={branchPager.q} onChange={branchPager.setQ}
                            placeholder="Search showroom…" ariaLabel="Search showrooms"
                        />
                    </div>
                ) : undefined}
                footer={(
                    <AppPagination
                        page={branchPager.page}
                        pageCount={branchPager.filteredTotal ? branchPager.pages : 0}
                        totalRecords={branchPager.filteredTotal}
                        onChange={branchPager.setPage}
                        loading={busy}
                        ariaControls="crx-showrooms-table"
                        ariaLabel="CRM showroom pagination"
                    />
                )}
            >
                <div id="crx-showrooms-table" className={`sov-table sov-table--exp sov-table--crmshowrooms ${busy ? 'is-busy' : ''}`} role="table" aria-label="Showroom CRM pulse">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Showroom</span>
                        <span role="columnheader" className="num">New IDs</span>
                        <span role="columnheader" className="num hide-sm">Conv</span>
                        <span role="columnheader" className="num">Conv % of new IDs</span>
                        <span role="columnheader" className="num hide-md">Kitty</span>
                        <span role="columnheader" className="num hide-md">Cold</span>
                        <span role="columnheader" className="num hide-md">Bills</span>
                        <span role="columnheader" className="num">Net</span>
                        <span role="columnheader" className="num hide-sm">Ret %</span>
                        <span role="columnheader" aria-hidden />
                    </div>

                    {branchPager.pageRows.map((row) => {
                        const code = row.code || '—';
                        const key = row.branch_id || code;
                        const walked = Number(row.walked_in) || 0;
                        const converted = Number(row.converted) || 0;
                        const cold = Math.max(walked - converted, 0);
                        const gross = Number(row.gross_value) || 0;
                        const returned = Number(row.return_value) || 0;
                        const net = Number(row.net_value) || 0;
                        const convPct = Number(row.conversion_pct) || safePct(converted, walked);
                        const retPct = Number(row.return_pct) || safePct(returned, gross);
                        const open = !!openBranches[key];
                        return (
                            <Fragment key={key}>
                                <AppButton variant="ghost" size="sm" contentLayout="grid"
                                    type="button"
                                    className={`sov-tr sov-tr--click ${open ? 'is-open' : ''}`}
                                    role="row"
                                    aria-expanded={open}
                                    onClick={() => setOpenBranches((s) => ({ ...s, [key]: !s[key] }))}
                                    title={`${row.name && row.name !== code ? row.name : code} — detail`}
                                >
                                    <span className="sov-entity" role="cell">
                                        <span className="sov-code">{code}</span>
                                        <span className="sov-entity__name">{row.name && row.name !== code ? row.name : code}</span>
                                    </span>
                                    <span className="num" role="cell">{fmtN(walked)}</span>
                                    <span className="num hide-sm" role="cell">{fmtN(converted)}</span>
                                    <span className="num" role="cell">
                                        <ShareBar pct={convPct} />
                                        {convPct.toFixed(1)}%
                                    </span>
                                    <span className="num hide-md" role="cell">{fmtN(row.kitty_count)}</span>
                                    <span className="num hide-md" role="cell">{fmtN(cold)}</span>
                                    <span className="num hide-md" role="cell">{fmtN(row.bills)}</span>
                                    <span className="num strong" role="cell" title={fmtRsFull(net)}>{fmtRs(net)}</span>
                                    <span className="num hide-sm" role="cell">{retPct.toFixed(1)}%</span>
                                    <ChevCell />
                                </AppButton>
                                {open && (
                                    <div className="crx-exp" role="row">
                                        <CrmMetrics
                                            items={[
                                                { label: 'Gross purchase', value: fmtRs(gross), title: fmtRsFull(gross) },
                                                { label: 'Return value', value: fmtRsLoss(returned), title: fmtRsFull(returned), tone: '#be123c' },
                                                { label: 'Return rate', value: `${retPct.toFixed(1)}%` },
                                                { label: 'Bills with return', value: fmtN(row.bills_with_return) },
                                                { label: 'Kitty', value: fmtN(row.kitty_count) },
                                                { label: 'Non-conversion', value: fmtN(cold), tone: '#be123c' },
                                            ]}
                                        />
                                        <CrmBars
                                            rows={[
                                                { key: 'conv', label: 'Converted', value: fmtN(converted), pct: safePct(converted, walked), tone: TONES.emerald },
                                                { key: 'cold', label: 'Non-conversion', value: fmtN(cold), pct: safePct(cold, walked), tone: TONES.rose },
                                                { key: 'kitty', label: 'Kitty', value: fmtN(row.kitty_count), pct: safePct(row.kitty_count, walked), tone: TONES.sky },
                                            ]}
                                        />
                                        <div>
                                            <AppButton
                                                variant="secondary"
                                                size="sm"
                                                onClick={() => toast(`Showroom CRM detail for ${code} coming soon`)}
                                            >
                                                Open showroom CRM detail
                                            </AppButton>
                                        </div>
                                    </div>
                                )}
                            </Fragment>
                        );
                    })}

                    {branchPager.filtered.length > 0 && (
                        <div className="sov-tr crx-total" role="row">
                            <span className="crx-total__label" role="cell">Total · {branchPager.filtered.length} showrooms</span>
                            <span className="num" role="cell">{fmtN(totals.walked_in)}</span>
                            <span className="num hide-sm" role="cell">{fmtN(totals.converted)}</span>
                            <span className="num" role="cell">{pctStr(totals.converted, totals.walked_in)}</span>
                            <span className="num hide-md" role="cell">{fmtN(totals.kitty)}</span>
                            <span className="num hide-md" role="cell">{fmtN(Math.max(totals.walked_in - totals.converted, 0))}</span>
                            <span className="num hide-md" role="cell">{fmtN(totals.bills)}</span>
                            <span className="num strong" role="cell" title={fmtRsFull(totals.net_value)}>{fmtRs(totals.net_value)}</span>
                            <span className="num hide-sm" role="cell">{pctStr(totals.return_value, totals.gross_value)}</span>
                            <span role="cell" aria-hidden />
                        </div>
                    )}
                    {!branchPager.filtered.length && (
                        <CrmEmptyState>{branchPager.qx ? `No showroom matches “${branchPager.q}”.` : 'No showroom CRM data for this window.'}</CrmEmptyState>
                    )}
                </div>
            </Section>

            {/* ── RSO pulse (emp_code-keyed, ADMIN excluded) ── */}
            <Section
                id="crx-rsos"
                title="RSO Pulse"
                sub={rsoPager.qx
                    ? `${rsoPager.filtered.length} of ${rsoPager.total} matching “${rsoPager.q}” · by emp code`
                    : `${rsos.length} RSOs · by emp code`}
                right={rsoPager.total > 0 ? (
                    <div className="crx-tools">
                        <AppSearchBar
                            value={rsoPager.q} onChange={rsoPager.setQ}
                            placeholder="Search RSO…" ariaLabel="Search RSOs"
                        />
                    </div>
                ) : undefined}
                footer={(
                    <AppPagination
                        page={rsoPager.page}
                        pageCount={rsoPager.filteredTotal ? rsoPager.pages : 0}
                        totalRecords={rsoPager.filteredTotal}
                        onChange={rsoPager.setPage}
                        loading={busy}
                        ariaControls="crx-rsos-table"
                        ariaLabel="CRM RSO pagination"
                    />
                )}
            >
                <div id="crx-rsos-table" className={`sov-table sov-table--exp sov-table--crmrsos ${busy ? 'is-busy' : ''}`} role="table" aria-label="RSO CRM pulse">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">RSO</span>
                        <span role="columnheader" className="num">Net</span>
                        <span role="columnheader" className="num hide-sm">Returns</span>
                        <span role="columnheader" className="num">Bills</span>
                        <span role="columnheader" className="num hide-md">With ret</span>
                        <span role="columnheader" className="num hide-md">Customers</span>
                        <span role="columnheader" className="num hide-sm">Avg ticket</span>
                        <span role="columnheader" className="num hide-md">Ret %</span>
                        <span role="columnheader" aria-hidden />
                    </div>

                    {rsoPager.pageRows.map((row, index) => {
                        const key = `${row.rso_name || '_'}-${row.rso_emp_code || index}`;
                        const net = Number(row.net_value) || 0;
                        const returns = Number(row.return_value) || 0;
                        const bills = Number(row.bills) || 0;
                        const customers = Number(row.customers) || 0;
                        const gross = net + returns;
                        const open = !!openRsos[key];
                        return (
                            <Fragment key={key}>
                                <AppButton variant="ghost" size="sm" contentLayout="grid"
                                    type="button"
                                    className={`sov-tr sov-tr--click ${open ? 'is-open' : ''}`}
                                    role="row"
                                    aria-expanded={open}
                                    onClick={() => setOpenRsos((s) => ({ ...s, [key]: !s[key] }))}
                                >
                                    <span role="cell">
                                        <RsoCell raw={row.rso_name} empCode={row.rso_emp_code} />
                                    </span>
                                    <span className="num strong" role="cell" title={fmtRsFull(net)}>{fmtRs(net)}</span>
                                    <span className="num crx-neg hide-sm" role="cell" title={fmtRsFull(returns)}>{fmtRsLoss(returns)}</span>
                                    <span className="num" role="cell">{fmtN(bills)}</span>
                                    <span className="num hide-md" role="cell">{fmtN(row.bills_with_return)}</span>
                                    <span className="num hide-md" role="cell">{fmtN(customers)}</span>
                                    <span className="num hide-sm" role="cell">{bills > 0 ? fmtRs(net / bills) : '—'}</span>
                                    <span className="num hide-md" role="cell">{gross > 0 ? pctStr(returns, gross) : '—'}</span>
                                    <ChevCell />
                                </AppButton>
                                {open && (
                                    <div className="crx-exp" role="row">
                                        <CrmMetrics
                                            items={[
                                                { label: 'Bills', value: fmtN(bills) },
                                                { label: 'Customers', value: fmtN(customers) },
                                                { label: 'Avg bills/customer', value: customers > 0 ? (bills / customers).toFixed(2) : '—' },
                                                { label: 'Net purchase', value: fmtRs(net), title: fmtRsFull(net) },
                                                { label: 'Return value', value: fmtRsLoss(returns), title: fmtRsFull(returns), tone: '#be123c' },
                                                { label: 'Bills with return', value: fmtN(row.bills_with_return) },
                                                { label: 'Avg ticket', value: bills > 0 ? fmtRs(net / bills) : '—', title: bills > 0 ? fmtRsFull(net / bills) : undefined },
                                                { label: 'Return rate', value: gross > 0 ? pctStr(returns, gross) : '—' },
                                            ]}
                                        />
                                    </div>
                                )}
                            </Fragment>
                        );
                    })}

                    {rsoPager.filtered.length > 0 && (
                        <div className="sov-tr crx-total" role="row">
                            <span className="crx-total__label" role="cell">Total · {rsoPager.filtered.length} RSOs</span>
                            <span className="num" role="cell" title={fmtRsFull(rsoTotals.net)}>{fmtRs(rsoTotals.net)}</span>
                            <span className="num hide-sm" role="cell" title={fmtRsFull(rsoTotals.returns)}>{fmtRsLoss(rsoTotals.returns)}</span>
                            <span className="num" role="cell">{fmtN(rsoTotals.bills)}</span>
                            <span className="num hide-md" role="cell">{fmtN(rsoTotals.withRet)}</span>
                            <span className="num hide-md" role="cell">{fmtN(rsoTotals.customers)}</span>
                            <span className="num hide-sm" role="cell">{rsoTotals.bills > 0 ? fmtRs(rsoTotals.net / rsoTotals.bills) : '—'}</span>
                            <span className="num hide-md" role="cell" aria-hidden />
                            <span role="cell" aria-hidden />
                        </div>
                    )}
                    {!rsoPager.filtered.length && (
                        <CrmEmptyState>{rsoPager.qx ? `No RSO matches “${rsoPager.q}”.` : 'No RSO CRM data for this window.'}</CrmEmptyState>
                    )}
                </div>
            </Section>
            </>
            )}
        </div>
    );
}
