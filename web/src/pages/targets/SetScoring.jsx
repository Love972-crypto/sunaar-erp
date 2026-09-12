import { useTargetOperation } from './useTargetOperation.js';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { AppInput } from '../../components/shared/AppInput.jsx';
import { targetsApi } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { PageContainer, AppButton, AppDropdown, SectionCard, BrandLoader } from '../../components/shared/index.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';

const ADMIN_ROLES = ['super_admin', 'admin'];
const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

const CLASSES = [
    { v: 'rso',            label: 'RSO' },
    { v: 'store_manager',  label: 'Showroom Manager' },
    { v: 'floor_manager',  label: 'Floor Manager' },
];
const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

/* Target suffix per row — Sec-1 = %, Sec-2 RSO = plain, SM/FM = × Total RSO. */
const targetSuffix = (row) => {
    if (Number(row.section) === 1) return '%';
    return row.target_method === 'per_rso_multiple' ? '× RSO' : '';
};

const blankParam = (section) => ({
    param_key: '', label: '', section,
    measure: section === 1 ? 'percent' : 'count',
    source: 'manual', source_key: null,
    target_value: '', target_method: section === 1 ? 'pct' : 'flat',
    weightage: '', is_active: true,
});

export default function SetScoring() {
    const operation = useTargetOperation();
    const { user } = useAuth();
    const isAdmin = ADMIN_ROLES.includes(user?.role);
    const [params, setParams] = useSearchParams();
    const month = params.get('month') || currentMonth();
    const [staffClass, setStaffClass] = useState('rso');

    usePageHeaderSet({
        label: 'Performance', title: 'Set Scoring',
        tag: 'RSO / Showroom Manager / Floor Manager scorecard — parameters, target, weightage, payout slabs. Edit, save, lock per month.',
    });

    const [cfg, setCfg]       = useState(null);   // { params:[], slabs:[], showroom_off:[] }
    const [seededFrom, setSeededFrom] = useState(null);
    const [saving, setSaving]   = useState(false);
    const [editing, setEditing] = useState(false);

    /* Config per (month, staff class). Drives the editable scorecard form. */
    const cfgQ = useApiQuery(
        ['targets', 'scoring', { month, staff_class: staffClass }],
        () => targetsApi.scoring(month, staffClass),
    );
    const loading  = cfgQ.loading;
    const scheme   = cfgQ.data?.scheme || null;
    const source   = cfgQ.data?.source || 'default';
    const branches = useMemo(() => cfgQ.data?.branches || [], [cfgQ.data]);
    const isLocked = scheme?.status === 'locked';

    useEffect(() => { if (cfgQ.error) toast.error(cfgQ.error); }, [cfgQ.error]);

    /* Build the editable config object from a fetched scoring response. */
    const seedCfg = (d) => ({
        params: (d.params || []).map((r) => ({ ...r })),
        slabs:  (d.slabs || []).map((s) => ({ ...s })),
        showroom_off: [...(d.showroom_off || [])],
        manual: JSON.parse(JSON.stringify(d.manual || {})),
    });

    /* Seed during render whenever fresh config arrives (first load — incl. a
       cached revisit, so no loader frame — or a save/lock refetch). Lands back
       in read-only, exactly as the old load() did. */
    if (!editing && cfgQ.data && cfgQ.data !== seededFrom) {
        setSeededFrom(cfgQ.data);
        setCfg(seedCfg(cfgQ.data));
        setEditing(false);
    }

    /* Cancel an edit → drop unsaved changes by re-seeding from current config. */
    const cancelEdit = () => { if (operation.busy) return; setEditing(false); if (cfgQ.data) setCfg(seedCfg(cfgQ.data)); };

    /* Post-mutation refresh: this config + the payout whose scoring it drives. */
    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: ['targets', 'scoring', { month, staff_class: staffClass }] });
        queryClient.invalidateQueries({ queryKey: ['targets', 'incentive-payout'] });
    };

    const ro = !editing;
    const upd = (fn) => setCfg((c) => { const n = structuredClone(c); fn(n); return n; });
    const setP   = (i, patch) => upd((n) => { n.params[i] = { ...n.params[i], ...patch }; });
    const addP   = (section) => upd((n) => { n.params.push(blankParam(section)); });
    const rmP    = (i) => upd((n) => { n.params.splice(i, 1); });
    const setSl  = (i, patch) => upd((n) => { n.slabs[i] = { ...n.slabs[i], ...patch }; });
    const addSl  = () => upd((n) => { n.slabs.push({ up_to_pct: '', payout_pct: '' }); });
    const rmSl   = (i) => upd((n) => { n.slabs.splice(i, 1); });
    const isOn   = (branchId) => !(cfg?.showroom_off || []).includes(branchId);
    const toggleShowroom = (branchId) => upd((n) => {
        const set = new Set(n.showroom_off || []);
        set.has(branchId) ? set.delete(branchId) : set.add(branchId);
        n.showroom_off = [...set];
    });
    const manualVal = (pk, branchId) => cfg?.manual?.[pk]?.[branchId] ?? '';
    const setManual = (pk, branchId, value) => upd((n) => {
        n.manual = n.manual || {};
        n.manual[pk] = { ...(n.manual[pk] || {}) };
        if (value === '' || value == null) delete n.manual[pk][branchId];
        else n.manual[pk][branchId] = value;
    });

    const activeWeight = useMemo(
        () => round1((cfg?.params || []).filter((p) => p.is_active).reduce((a, p) => a + (Number(p.weightage) || 0), 0)),
        [cfg],
    );

    const onSave = async () => {
        if (!operation.start()) return;
        try {
        setSaving(true);
        try {
            await targetsApi.saveScoring(month, staffClass, cfg);
            toast.success('Scoring saved');
            setEditing(false);
            invalidate();
        } catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e, 'Could not save scoring.')); }
        finally { setSaving(false); }
    
        } finally { operation.finish(); }
    };
    const toggleLock = async () => {
        if (!operation.start()) return;
        try {
        try {
            if (isLocked) { await targetsApi.unlock(month); toast.success('Unlocked'); }
            else          { await targetsApi.lock(month);   toast.success('Locked'); }
            invalidate();
            queryClient.invalidateQueries({ queryKey: ['targets', 'dashboard'] });
        } catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e)); }
    
        } finally { operation.finish(); }
    };

    const activeLabel = CLASSES.find((c) => c.v === staffClass)?.label || '';
    const sourceLabel = source === 'saved' ? null
        : source === 'last_month' ? 'Pre-filled from the previous month — review & Save'
            : 'Default template (owner spec) — review & Save';

    const renderSection = (section, title) => {
        const idxRows = (cfg.params || []).map((p, i) => ({ p, i })).filter((x) => Number(x.p.section) === section);
        return (
            <SectionCard
                id={`tgx-score-s${section}`}
                title={title}
                sub={`${idxRows.length} parameter${idxRows.length === 1 ? '' : 's'}`}
                right={!ro && <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={() => addP(section)}>+ parameter</AppButton>}
            >
                {idxRows.length === 0 ? <div className="tva-empty">No parameters.</div> : (
                    <div className="tva-table-wrap">
                        <table className="tva-table tva-table--left">
                            <thead>
                                <tr>
                                    <th>Parameter</th>
                                    <th>Target</th>
                                    <th>Weightage</th>
                                    <th>Source</th>
                                    <th>Active</th>
                                    {!ro && <th aria-label="action" />}
                                </tr>
                            </thead>
                            <tbody>
                                {idxRows.map(({ p, i }) => (
                                    <tr key={p.param_key || i} className={p.is_active ? '' : 'tgx-row-off'}>
                                        <td>
                                            <AppInput layout="inline" aria-label={`Parameter ${i + 1} name`} className="tva-input" value={p.label} disabled={(ro) || operation.busy}
                                                onChange={(_value, e) => setP(i, { label: e.target.value })} placeholder="Parameter name" />
                                        </td>
                                        <td>
                                            <span className="tva-tier-row" style={{ gap: '.3rem' }}>
                                                <AppInput layout="inline" aria-label={`${p.label || "Parameter"} target`} type="number" step="any" className="tva-input tva-input--sm" value={p.target_value} disabled={(ro) || operation.busy}
                                                    onChange={(_value, e) => setP(i, { target_value: e.target.value })} />
                                                <span className="tva-resolved">{targetSuffix(p)}</span>
                                            </span>
                                        </td>
                                        <td>
                                            <AppInput layout="inline" aria-label={`${p.label || "Parameter"} weightage`} type="number" step="any" className="tva-input tva-input--sm" value={p.weightage} disabled={(ro) || operation.busy}
                                                onChange={(_value, e) => setP(i, { weightage: e.target.value })} />
                                        </td>
                                        <td>
                                            <AppDropdown className="tva-dropdown tva-dropdown--sm" value={p.source} disabled={(ro) || operation.busy}
                                                onChange={(nextValue) => setP(i, { source: nextValue })}
                                                options={[{ value: 'auto', label: 'Auto' }, { value: 'manual', label: 'Manual' }]}
                                                searchable={false} allowClear={false}
                                                aria-label={`Parameter ${i + 1} source`} />
                                        </td>
                                        <td>
                                            <input type="checkbox" checked={!!p.is_active} disabled={ro}
                                                onChange={(e) => setP(i, { is_active: e.target.checked })} aria-label="Active" />
                                        </td>
                                        {!ro && <td><AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn tva-linkbtn--danger" onClick={() => rmP(i)} aria-label="Remove">✕</AppButton></td>}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </SectionCard>
        );
    };

    return (
        <PageContainer as="section" className="tgx">
            {editing && <p className="tva-note" role="status">Save or cancel your edits before changing the month or record page. Background refreshes keep your changes.</p>}
            {operation.error && <p className="tva-note" role="alert">{operation.error}</p>}
            {cfgQ.error && <div className="tva-note" role="alert"><span>Could not load this configuration. {cfgQ.error}</span><AppButton variant="secondary" onClick={cfgQ.refetch}>Retry</AppButton></div>}

            <div className="tva-toolbar">
                <AppInput disabled={operation.busy || editing} layout="inline" type="month" className="sov-date" value={month} max={currentMonth()}
                    onChange={(_value, e) => setParams({ month: e.target.value || currentMonth() })} aria-label="Select month" />
                {scheme && <span className={`tva-status tva-status--${scheme.status}`}>{isLocked ? 'Locked' : 'Draft'} · {prettyMonth(month)}</span>}
                {source !== 'saved' && <span className="tva-status tva-status--draft">{source === 'last_month' ? 'from last month' : 'template'}</span>}
                <span className={`tva-status ${activeWeight === 100 ? 'tva-status--locked' : 'tva-status--draft'}`}>Σ weightage {activeWeight} / 100</span>
                <span className="tva-toolbar__spacer" />
                <AppButton disabled={operation.busy || editing} to={`/targets/incentive?month=${month}`} variant="ghost" size="sm">Incentive</AppButton>
                {isAdmin && !editing && <AppButton disabled={operation.busy || loading || Boolean(cfgQ.error)} variant="primary" size="sm" onClick={() => setEditing(true)}>Edit</AppButton>}
                {isAdmin && editing && (
                    <>
                        <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={cancelEdit}>Cancel</AppButton>
                        <AppButton disabled={operation.busy} variant="primary" size="sm" loading={saving} onClick={onSave}>Save {activeLabel}</AppButton>
                    </>
                )}
                {isAdmin && !editing && <AppButton disabled={operation.busy} variant={isLocked ? 'secondary' : 'ghost'} size="sm" onClick={toggleLock}>{isLocked ? 'Unlock' : 'Lock month'}</AppButton>}
            </div>

            {/* staff-class tabs */}
            <div className="tva-tabs" role="tablist"
                 style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', margin: 'var(--space-2) 0 var(--space-3)' }}>
                {CLASSES.map((c) => (
                    <AppButton disabled={operation.busy || editing} key={c.v} role="tab" aria-selected={staffClass === c.v}
                        variant={staffClass === c.v ? 'primary' : 'ghost'} size="sm"
                        onClick={() => { if (staffClass !== c.v) setStaffClass(c.v); }}>
                        {c.label}
                    </AppButton>
                ))}
            </div>

            {sourceLabel && !loading && <div className="tva-note tva-note--info">{sourceLabel}</div>}
            {isLocked && !loading && (
                <div className="tva-note">This month is <strong>locked</strong>. {isAdmin ? 'You can still amend as an admin (Edit).' : 'Ask an admin to unlock.'}</div>
            )}

            {cfgQ.error ? null : loading || !cfg ? <BrandLoader label="Loading scoring config…" className="tgx-loader" /> : (
                <>
                    <SectionCard
                        id="tgx-score-showrooms"
                        title={`${activeLabel} · Scoring applies to showrooms`}
                        sub={`${branches.filter((b) => isOn(b.id)).length} of ${branches.length} on`}
                    >
                        {branches.length === 0 ? <div className="tva-empty">No showrooms.</div> : (
                            <div className="tva-store-grid">
                                {branches.map((b) => (
                                    <label key={b.id} className="tva-head-box" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', cursor: ro ? 'default' : 'pointer', opacity: isOn(b.id) ? 1 : 0.5 }}>
                                        <input type="checkbox" checked={isOn(b.id)} disabled={ro} onChange={() => toggleShowroom(b.id)} aria-label={`Scoring for ${b.code}`} />
                                        <span className="tva-head-box__title" style={{ margin: 0 }}>{b.code}<span className="tva-resolved" style={{ display: 'block', fontWeight: 400 }}>{b.name || ''}</span></span>
                                        <span className={`tva-status ${isOn(b.id) ? 'tva-status--locked' : 'tva-status--draft'}`} style={{ marginLeft: 'auto' }}>{isOn(b.id) ? 'On' : 'Off'}</span>
                                    </label>
                                ))}
                            </div>
                        )}
                        <p className="tva-card__hint" style={{ marginTop: 'var(--space-3)' }}>
                            Only “On” showrooms’ {activeLabel} enter staff scoring/payout — an “Off” showroom is excluded from scoring entirely. Each role tab has its own on/off; copy-last-month carries it forward.
                        </p>
                    </SectionCard>

                    {renderSection(1, `${activeLabel} · Section 1 — Percentage-based parameters`)}
                    {renderSection(2, `${activeLabel} · Section 2 — Value-based parameters`)}

                    {(() => {
                        const manualParams = (cfg.params || []).filter((p) => p.source === 'manual' && p.is_active);
                        if (!manualParams.length) return null;
                        const onBranches = branches.filter((b) => isOn(b.id));
                        return (
                            <SectionCard id="tgx-score-manual"
                                title={`${activeLabel} · Manual achievements (showroom-wise)`}
                                sub={`${manualParams.length} manual param${manualParams.length === 1 ? '' : 's'} · ${prettyMonth(month)}`}>
                                {manualParams.map((p) => (
                                    <div key={p.param_key} style={{ marginBottom: 'var(--space-3)' }}>
                                        <div className="tva-head-box__title">
                                            {p.label} <span className="tva-resolved" style={{ fontWeight: 400 }}>(target {p.target_value}{Number(p.section) === 1 ? '%' : ''})</span>
                                        </div>
                                        <div className="tva-store-grid">
                                            {onBranches.map((b) => (
                                                <label key={b.id} className="tva-head-box" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                                    <span className="tva-head-box__title" style={{ margin: 0, minWidth: '3.2rem' }}>{b.code}</span>
                                                    <AppInput layout="inline" type="number" step="any" className="tva-input tva-input--sm" value={manualVal(p.param_key, b.id)} disabled={(ro) || operation.busy}
                                                        onChange={(_value, e) => setManual(p.param_key, b.id, e.target.value)} placeholder="—" />
                                                </label>
                                            ))}
                                        </div>
                                    </div>
                                ))}
                                <p className="tva-card__hint" style={{ marginTop: 'var(--space-2)' }}>
                                    Manual number per showroom (e.g. Mystery Audit %). Only “On” showrooms are listed. The value applies to every {activeLabel} in that showroom. Update it every month.
                                </p>
                            </SectionCard>
                        );
                    })()}

                    <SectionCard
                        id="tgx-score-slabs"
                        title="Incentive slab (Total Score % → payout %)"
                        sub={`${(cfg.slabs || []).length} tier${(cfg.slabs || []).length === 1 ? '' : 's'}`}
                        right={!ro && <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={addSl}>+ tier</AppButton>}
                    >
                        {(cfg.slabs || []).length === 0 ? <div className="tva-empty">No slabs.</div> : (
                            <div className="tva-table-wrap">
                                <table className="tva-table tva-table--left">
                                    <thead><tr><th>Total Score up to %</th><th>Payout %</th>{!ro && <th aria-label="action" />}</tr></thead>
                                    <tbody>
                                        {(cfg.slabs || []).map((s, i) => (
                                            <tr key={i}>
                                                <td>
                                                    <AppInput layout="inline" aria-label={`Slab ${i + 1} upper score percentage`} type="number" step="any" className="tva-input tva-input--sm" value={s.up_to_pct ?? ''} disabled={(ro) || operation.busy}
                                                        onChange={(_value, e) => setSl(i, { up_to_pct: e.target.value })} placeholder="∞ (top)" />
                                                </td>
                                                <td>
                                                    <AppInput layout="inline" aria-label={`Slab ${i + 1} payout percentage`} type="number" step="any" className="tva-input tva-input--sm" value={s.payout_pct} disabled={(ro) || operation.busy}
                                                        onChange={(_value, e) => setSl(i, { payout_pct: e.target.value })} />
                                                </td>
                                                {!ro && <td><AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn tva-linkbtn--danger" onClick={() => rmSl(i)} aria-label="Remove">✕</AppButton></td>}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        <p className="tva-card__hint" style={{ marginTop: 'var(--space-2)' }}>
                            A Total Score % at or below a tier's “up to %” earns that payout %; leave the last “up to” blank for the top band (∞). Example: ≤90 → 90%, ≤100.99 → 100%, ≤124.99 → 110%, ∞ → 120%.
                        </p>
                    </SectionCard>

                    <div className="tva-note">
                        Weightage 0 + Active off = that parameter is off for the month. Active weightages must total <strong>100</strong> (currently {activeWeight}). Scores flow automatically into payout: Ach% → Score → Total Score % → payout %.
                    </div>
                </>
            )}
        </PageContainer>
    );
}
