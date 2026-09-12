import { useTargetOperation } from './useTargetOperation.js';
import { useEffect, useState } from 'react';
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

/* The three non-RSO staff classes (RSO has its own page). */
const CLASSES = [
    { v: 'store_manager', label: 'Showroom Manager' },
    { v: 'floor_manager', label: 'Floor Manager' },
    { v: 'other_staff',   label: 'Other Staff' },
];

/* Store-level heads. Threshold + rate meaning differs per head (see hints). */
const HEADS = [
    { slug: 'sale',    label: 'Sale',           hint: 'Threshold = store sale achievement %. Rate = flat ₹.' },
    { slug: 'diamond', label: 'Diamond',        hint: 'Threshold = diamond as % of total sale. Rate = flat ₹ OR % of diamond value.' },
    { slug: 'antique', label: 'Antique / PJWS', hint: 'Threshold = antique as % of total sale. Rate = flat ₹ OR % of antique value.' },
    { slug: 'kitty',   label: 'Kitty',          hint: 'Threshold = kitty achievement %. Rate = flat ₹ OR % of collection.' },
];

const blankSlab = () => ({ threshold_pct: '', rate: '', rate_type: 'flat' });

export default function SetStaffIncentive() {
    const operation = useTargetOperation();
    const { user } = useAuth();
    const isAdmin = ADMIN_ROLES.includes(user?.role);
    const [params, setParams] = useSearchParams();
    const month = params.get('month') || currentMonth();
    const [staffClass, setStaffClass] = useState('store_manager');

    usePageHeaderSet({
        label: 'Performance', title: 'Set Staff Incentive',
        tag: 'Showroom Manager / Floor Manager / Other Staff — Sale / Diamond / Antique / Kitty slabs. Edit, save, lock per month.',
    });

    const [cfg, setCfg]       = useState(null);
    const [seededFrom, setSeededFrom] = useState(null);
    const [saving, setSaving]   = useState(false);
    const [editing, setEditing] = useState(false);

    /* Config per (month, staff class). Drives the editable slab form below. */
    const cfgQ = useApiQuery(
        ['targets', 'staff-incentive', { month, staff_class: staffClass }],
        () => targetsApi.staffIncentive(month, staffClass),
    );
    const loading = cfgQ.loading;
    const scheme  = cfgQ.data?.scheme || null;
    const source  = cfgQ.data?.source || 'default';
    const isLocked = scheme?.status === 'locked';

    useEffect(() => { if (cfgQ.error) toast.error(cfgQ.error); }, [cfgQ.error]);

    /* Build the editable slabs from a fetched config response. */
    const seedCfg = (d) => ({ slabs: HEADS.reduce((acc, h) => { acc[h.slug] = (d.slabs?.[h.slug] || []).map((r) => ({ ...r })); return acc; }, {}) });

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

    /* Post-mutation refresh: re-pull this config + the staff payout it feeds. */
    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: ['targets', 'staff-incentive', { month, staff_class: staffClass }] });
        queryClient.invalidateQueries({ queryKey: ['targets', 'incentive-payout'] });
    };

    const upd     = (fn) => setCfg((c) => { const n = structuredClone(c); fn(n); return n; });
    const setSlab = (h, i, patch) => upd((n) => { n.slabs[h][i] = { ...n.slabs[h][i], ...patch }; });
    const addSlab = (h) => upd((n) => { n.slabs[h].push(blankSlab()); });
    const rmSlab  = (h, i) => upd((n) => { n.slabs[h].splice(i, 1); });

    const onSave = async () => {
        if (!operation.start()) return;
        try {
        setSaving(true);
        try {
            await targetsApi.saveStaffIncentive(month, staffClass, cfg);
            toast.success('Staff incentive saved');
            setEditing(false);
            invalidate();
        } catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e, 'Could not save staff incentive.')); }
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

    const ro = !editing;
    const activeLabel = CLASSES.find((c) => c.v === staffClass)?.label || '';
    const sourceLabel = source === 'saved' ? null
        : source === 'last_month' ? 'Pre-filled from the previous month — review & Save'
            : 'Default template (owner spec) — review & Save';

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
                <span className="tva-toolbar__spacer" />
                <AppButton disabled={operation.busy || editing} to={`/targets/incentive?month=${month}`} variant="ghost" size="sm">RSO incentive</AppButton>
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
                <div className="tva-note">
                    This month is <strong>locked</strong>. {isAdmin ? 'You can still amend as an admin (Edit).' : 'Ask an admin to unlock.'}
                </div>
            )}

            {cfgQ.error ? null : loading || !cfg ? <BrandLoader label="Loading config…" className="tgx-loader" /> : (
                <SectionCard id="tgx-staff-slabs" title={`${activeLabel} — incentive slabs`} sub={`≥ threshold → rate · ${prettyMonth(month)}`}>
                    <div className="tva-store-grid">
                        {HEADS.map((h) => (
                            <div className="tva-head-box" key={h.slug}>
                                <div className="tva-head-box__title">
                                    {h.label}
                                    {!ro && <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn" onClick={() => addSlab(h.slug)}>+ slab</AppButton>}
                                </div>
                                {(cfg.slabs[h.slug] || []).length === 0 && <div className="tva-resolved">No slabs</div>}
                                {(cfg.slabs[h.slug] || []).map((r, i) => (
                                    <div className="tva-tier-row" key={i}>
                                        <span className="tva-resolved" style={{ minWidth: '1.6rem' }}>≥</span>
                                        <AppInput layout="inline" aria-label={`${h.label} slab ${i + 1} achievement threshold`} type="number" step="any" className="tva-input tva-input--sm" placeholder="%" value={r.threshold_pct} disabled={(ro) || operation.busy}
                                            onChange={(_value, e) => setSlab(h.slug, i, { threshold_pct: e.target.value })} title="Achievement / ratio % threshold" />
                                        <span className="tva-resolved">→</span>
                                        <AppInput layout="inline" aria-label={`${h.label} slab ${i + 1} incentive rate`} type="number" step="any" className="tva-input tva-input--sm" placeholder={r.rate_type === 'flat' ? '₹' : '%'} value={r.rate} disabled={(ro) || operation.busy}
                                            onChange={(_value, e) => setSlab(h.slug, i, { rate: e.target.value })} title="Incentive rate" />
                                        <AppDropdown className="tva-dropdown tva-dropdown--sm" value={r.rate_type} disabled={(ro) || operation.busy}
                                            onChange={(nextValue) => setSlab(h.slug, i, { rate_type: nextValue })}
                                            options={[{ value: 'flat', label: '₹' }, { value: 'pct', label: '%' }]}
                                            searchable={false} allowClear={false}
                                            aria-label={`${h.label} slab ${i + 1} rate type`} />
                                        {!ro && <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn tva-linkbtn--danger" onClick={() => rmSlab(h.slug, i)} aria-label="Remove">✕</AppButton>}
                                    </div>
                                ))}
                                <p className="tva-card__hint" style={{ marginTop: 'var(--space-2)' }}>{h.hint}</p>
                            </div>
                        ))}
                    </div>
                    <p className="tva-card__hint" style={{ marginTop: 'var(--space-3)' }}>
                        “≥ X% → Y” = at or above X%, pay Y (flat ₹, or a % of that head's value). Diamond/Antique threshold = that category as a % of total store sale; Sale/Kitty threshold = achievement % against target. Gate: store total sale &lt; 80% → Diamond &amp; Antique drop one slab. Editable here every month.
                    </p>
                </SectionCard>
            )}
        </PageContainer>
    );
}
