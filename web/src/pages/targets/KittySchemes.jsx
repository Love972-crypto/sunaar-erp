import { useEffect, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import toast from 'react-hot-toast';

import { kittyApi } from '../../api/kitty.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQueries } from '../../hooks/useApiQuery.js';
import { PageContainer, AppButton, SectionCard, BrandLoader } from '../../components/shared/index.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';

const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const fmtNum = (v) => (v == null ? '-' : Number(v).toLocaleString('en-IN'));
const fmtTs = (v) => {
    if (!v) return '-';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '-'
        : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};
const clampNo = (v) => (v === '' ? '' : Math.max(1, parseInt(v, 10) || 1));

export default function KittySchemes() {
    const [params, setParams] = useSearchParams();
    const month = params.get('month') || currentMonth();

    usePageHeaderSet({
        label: 'Performance', title: 'Kitty Schemes',
        tag: 'Pre-matured instalment no. per scheme + the sync that feeds Kitty achievement.',
    });

    const [same, setSame]         = useState(6);
    const [overrides, setOverrides] = useState({});
    const [seededFrom, setSeededFrom] = useState(null);
    const [editing, setEditing]   = useState(false);
    const [saving, setSaving]     = useState(false);
    const [syncing, setSyncing]   = useState(false);
    const [bfFrom, setBfFrom]     = useState('');
    const [bfTo, setBfTo]         = useState('');

    /* Config (per month) + sync status load in parallel; config seeds the
       editable cutoffs below. Status rarely changes between syncs but is
       cheap — share the one loader gate. */
    const cfgQ = useApiQueries([
        { key: ['kitty', 'config', { month }], fetcher: () => kittyApi.config(month) },
        { key: ['kitty', 'status'],            fetcher: () => kittyApi.status(), options: { staleTime: 10 * 60 * 1000, retry: 0 } },
    ]);
    const [cfg, status] = cfgQ.results;
    const loading = cfgQ.loading;

    useEffect(() => { if (cfgQ.error) toast.error(cfgQ.error); }, [cfgQ.error]);

    /* Seed the editable cutoffs (same-for-all + per-scheme overrides) from a
       fetched config response. */
    const seedCutoffs = (d) => {
        setSame(d.default ?? 6);
        const ov = {};
        for (const s of d.schemes || []) ov[s] = (d.perScheme && d.perScheme[s] != null) ? d.perScheme[s] : '';
        setOverrides(ov);
    };

    /* Seed during render whenever fresh config arrives (first load — incl. a
       cached revisit, so no loader frame — or a save/sync refetch). Lands back
       in read-only, same as before. */
    if (cfg && cfg !== seededFrom) {
        setSeededFrom(cfg);
        seedCutoffs(cfg);
        setEditing(false);
    }

    /* Re-pull config + status; used as the post-mutation "load()" replacement. */
    const reload = () => {
        queryClient.invalidateQueries({ queryKey: ['kitty', 'config', { month }] });
        queryClient.invalidateQueries({ queryKey: ['kitty', 'status'] });
    };

    const lastSync = status?.syncLog?.find((r) => r.month_key === month && r.status === 'success');

    /* Cancel an edit → drop unsaved changes by re-seeding from current config. */
    const cancelEdit = () => { setEditing(false); if (cfg) seedCutoffs(cfg); };

    const onSave = async () => {
        setSaving(true);
        try {
            const perScheme = {};
            for (const [s, v] of Object.entries(overrides)) if (v !== '' && v != null) perScheme[s] = Number(v);
            await kittyApi.saveConfig(month, Math.max(1, parseInt(same, 10) || 6), perScheme);
            toast.success('Cutoffs saved — next sync will use them.');
            reload();
        } catch (e) {
            toast.error(getApiErrorMessage(e, 'Could not save cutoffs.'));
        } finally {
            setSaving(false);
        }
    };

    const runSync = async (fn, label) => {
        setSyncing(true);
        const t = toast.loading(`${label}…`);
        try {
            const r = await fn();
            toast.success(`${label} done — ${fmtNum(r.inserted ?? 0)} rows synced.`, { id: t });
            reload();
        } catch (e) {
            toast.error(getApiErrorMessage(e, `${label} failed.`), { id: t });
        } finally {
            setSyncing(false);
        }
    };

    const onBackfill = async () => {
        if (!isMonth(bfFrom) || !isMonth(bfTo)) { toast.error('Pick a valid From and To month.'); return; }
        try {
            const r = await kittyApi.backfill(bfFrom, bfTo, false);
            toast.success(r.message || 'Backfill started.');
            setTimeout(reload, 1500);
        } catch (e) {
            toast.error(getApiErrorMessage(e, 'Backfill failed to start.'));
        }
    };

    const schemes = cfg?.schemes || [];

    return (
        <PageContainer className="tgx">
            <div className="tva-toolbar">
                <input type="month" className="sov-date" value={month} max={currentMonth()}
                    onChange={(e) => setParams({ month: e.target.value || currentMonth() })} aria-label="Select month" />
                {lastSync && <span className="tva-status tva-status--locked">Synced · {fmtTs(lastSync.started_at)}</span>}
                <span className="tva-toolbar__spacer" />
                <Link to={`/targets?month=${month}`}><AppButton variant="ghost" size="sm">Dashboard</AppButton></Link>
                <AppButton variant="ghost" size="sm" disabled={syncing}
                    onClick={() => runSync(kittyApi.syncCurrent, 'Sync current month')}>Sync current</AppButton>
                <AppButton variant="secondary" size="sm" loading={syncing}
                    onClick={() => runSync(() => kittyApi.syncMonth(month), `Sync ${prettyMonth(month)}`)}>Sync this month</AppButton>
            </div>

            {loading ? <BrandLoader label="Loading Kitty config…" className="tgx-loader" /> : (
                <>
                    {/* ── Pre-matured cutoffs ── */}
                    <SectionCard
                        id="tgx-kitty-cutoffs"
                        title="Pre-matured instalment no."
                        sub={`${schemes.length} schemes · ${prettyMonth(month)}`}
                        right={
                            <div className="tgx-tools">
                                {!editing
                                    ? <AppButton variant="primary" size="sm" onClick={() => setEditing(true)}>Edit</AppButton>
                                    : (
                                        <>
                                            <AppButton variant="ghost" size="sm" onClick={cancelEdit}>Cancel</AppButton>
                                            <AppButton variant="primary" size="sm" loading={saving} onClick={onSave}>Save cutoffs</AppButton>
                                        </>
                                    )}
                            </div>
                        }
                    >
                        <div className="tva-store-grid">
                            <div className="tva-head-box">
                                <div className="tva-head-box__title">Same for all</div>
                                <input type="number" min={1} className="tva-input" value={same} disabled={!editing}
                                    onChange={(e) => setSame(clampNo(e.target.value))} aria-label="Same for all schemes" />
                            </div>
                            {schemes.map((s) => (
                                <div className="tva-head-box" key={s}>
                                    <div className="tva-head-box__title">{s}</div>
                                    <input type="number" min={1} className="tva-input" disabled={!editing}
                                        value={overrides[s] ?? ''} placeholder={`${same} (same)`}
                                        onChange={(e) => setOverrides((o) => ({ ...o, [s]: clampNo(e.target.value) }))}
                                        aria-label={`${s} pre-matured instalment no`} />
                                </div>
                            ))}
                        </div>

                        {schemes.length === 0 && (
                            <p className="tva-card__hint" style={{ marginTop: 'var(--space-3)' }}>
                                No schemes for {prettyMonth(month)} yet — run <strong>Sync this month</strong>. Schemes are
                                read automatically from the report columns.
                            </p>
                        )}
                        <p className="tva-card__hint" style={{ marginTop: 'var(--space-3)' }}>
                            “Same for all” applies everywhere; fill a box only where a scheme differs (e.g. BDN 8, YGS 12 → 7,
                            YGS 8 → 6). Default 6. Achievement uses gross New value, so cutoffs only affect pre-matured figures.
                        </p>
                    </SectionCard>

                    {/* ── Sync history + backfill ── */}
                    <SectionCard
                        id="tgx-kitty-sync"
                        title="Sync history"
                        sub={`${status?.syncLog?.length || 0} runs`}
                        right={
                            <div className="tgx-tools">
                                <input type="month" className="sov-date" value={bfFrom} max={currentMonth()}
                                    onChange={(e) => setBfFrom(e.target.value)} aria-label="Backfill from" />
                                <span className="tva-resolved">→</span>
                                <input type="month" className="sov-date" value={bfTo} max={currentMonth()}
                                    onChange={(e) => setBfTo(e.target.value)} aria-label="Backfill to" />
                                <AppButton variant="ghost" size="sm" onClick={onBackfill}>Run backfill</AppButton>
                            </div>
                        }
                    >
                        {status?.syncLog?.length ? (
                            <div className="tva-table-wrap">
                                <table className="tva-table tva-table--left">
                                    <thead>
                                        <tr>
                                            <th>Month</th><th>Started</th><th>Source</th>
                                            <th>SP calls</th><th>Inserted</th><th>Status</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {status.syncLog.slice(0, 20).map((r) => (
                                            <tr key={r.id}>
                                                <td>{r.month_key}</td>
                                                <td>{fmtTs(r.started_at)}</td>
                                                <td>{r.source}</td>
                                                <td>{fmtNum(r.sp_calls)}</td>
                                                <td>{fmtNum(r.inserted)}</td>
                                                <td>{r.status === 'success'
                                                    ? <span className="tva-pill tva-pill--good">{r.status}</span>
                                                    : <span className="tva-pill tva-pill--bad">{r.status}</span>}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        ) : <div className="tva-empty">No syncs yet — run a sync above.</div>}

                        <p className="tva-card__hint" style={{ marginTop: 'var(--space-3)' }}>
                            The cron syncs the active month automatically every 10 minutes — manual sync is only for an
                            instant refresh or to apply changed cutoffs.
                        </p>
                    </SectionCard>
                </>
            )}
        </PageContainer>
    );
}
