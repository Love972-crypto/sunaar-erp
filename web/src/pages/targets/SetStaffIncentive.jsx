import { useEffect, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import toast from 'react-hot-toast';

import { targetsApi } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { PageContainer, AppButton, SectionCard, BrandLoader } from '../../components/shared/index.js';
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
    if (cfgQ.data && cfgQ.data !== seededFrom) {
        setSeededFrom(cfgQ.data);
        setCfg(seedCfg(cfgQ.data));
        setEditing(false);
    }

    /* Cancel an edit → drop unsaved changes by re-seeding from current config. */
    const cancelEdit = () => { setEditing(false); if (cfgQ.data) setCfg(seedCfg(cfgQ.data)); };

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
        setSaving(true);
        try {
            await targetsApi.saveStaffIncentive(month, staffClass, cfg);
            toast.success('Staff incentive saved');
            invalidate();
        } catch (e) { toast.error(getApiErrorMessage(e, 'Could not save staff incentive.')); }
        finally { setSaving(false); }
    };
    const toggleLock = async () => {
        try {
            if (isLocked) { await targetsApi.unlock(month); toast.success('Unlocked'); }
            else          { await targetsApi.lock(month);   toast.success('Locked'); }
            invalidate();
            queryClient.invalidateQueries({ queryKey: ['targets', 'dashboard'] });
        } catch (e) { toast.error(getApiErrorMessage(e)); }
    };

    const ro = !editing;
    const activeLabel = CLASSES.find((c) => c.v === staffClass)?.label || '';
    const sourceLabel = source === 'saved' ? null
        : source === 'last_month' ? 'Pre-filled from the previous month — review & Save'
            : 'Default template (owner spec) — review & Save';

    return (
        <PageContainer className="tgx">
            <div className="tva-toolbar">
                <input type="month" className="sov-date" value={month} max={currentMonth()}
                    onChange={(e) => setParams({ month: e.target.value || currentMonth() })} aria-label="Select month" />
                {scheme && <span className={`tva-status tva-status--${scheme.status}`}>{isLocked ? 'Locked' : 'Draft'} · {prettyMonth(month)}</span>}
                {source !== 'saved' && <span className="tva-status tva-status--draft">{source === 'last_month' ? 'from last month' : 'template'}</span>}
                <span className="tva-toolbar__spacer" />
                <Link to={`/targets/incentive?month=${month}`}><AppButton variant="ghost" size="sm">RSO incentive</AppButton></Link>
                {isAdmin && !editing && <AppButton variant="primary" size="sm" onClick={() => setEditing(true)}>Edit</AppButton>}
                {isAdmin && editing && (
                    <>
                        <AppButton variant="ghost" size="sm" onClick={cancelEdit}>Cancel</AppButton>
                        <AppButton variant="primary" size="sm" loading={saving} onClick={onSave}>Save {activeLabel}</AppButton>
                    </>
                )}
                {isAdmin && !editing && <AppButton variant={isLocked ? 'secondary' : 'ghost'} size="sm" onClick={toggleLock}>{isLocked ? 'Unlock' : 'Lock month'}</AppButton>}
            </div>

            {/* staff-class tabs */}
            <div className="tva-tabs" role="tablist"
                 style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', margin: 'var(--space-2) 0 var(--space-3)' }}>
                {CLASSES.map((c) => (
                    <AppButton key={c.v} role="tab" aria-selected={staffClass === c.v}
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

            {loading || !cfg ? <BrandLoader label="Loading config…" className="tgx-loader" /> : (
                <SectionCard id="tgx-staff-slabs" title={`${activeLabel} — incentive slabs`} sub={`≥ threshold → rate · ${prettyMonth(month)}`}>
                    <div className="tva-store-grid">
                        {HEADS.map((h) => (
                            <div className="tva-head-box" key={h.slug}>
                                <div className="tva-head-box__title">
                                    {h.label}
                                    {!ro && <button type="button" className="tva-linkbtn" onClick={() => addSlab(h.slug)}>+ slab</button>}
                                </div>
                                {(cfg.slabs[h.slug] || []).length === 0 && <div className="tva-resolved">No slabs</div>}
                                {(cfg.slabs[h.slug] || []).map((r, i) => (
                                    <div className="tva-tier-row" key={i}>
                                        <span className="tva-resolved" style={{ minWidth: '1.6rem' }}>≥</span>
                                        <input type="number" step="0.01" className="tva-input tva-input--sm" placeholder="%" value={r.threshold_pct} disabled={ro}
                                            onChange={(e) => setSlab(h.slug, i, { threshold_pct: e.target.value })} title="Achievement / ratio % threshold" />
                                        <span className="tva-resolved">→</span>
                                        <input type="number" step="0.0001" className="tva-input tva-input--sm" placeholder={r.rate_type === 'flat' ? '₹' : '%'} value={r.rate} disabled={ro}
                                            onChange={(e) => setSlab(h.slug, i, { rate: e.target.value })} title="Incentive rate" />
                                        <select className="tva-input tva-input--sm" value={r.rate_type} disabled={ro}
                                            onChange={(e) => setSlab(h.slug, i, { rate_type: e.target.value })}>
                                            <option value="flat">₹</option>
                                            <option value="pct">%</option>
                                        </select>
                                        {!ro && <button type="button" className="tva-linkbtn tva-linkbtn--danger" onClick={() => rmSlab(h.slug, i)} aria-label="Remove">✕</button>}
                                    </div>
                                ))}
                                <p className="tva-card__hint" style={{ marginTop: 'var(--space-2)' }}>{h.hint}</p>
                            </div>
                        ))}
                    </div>
                    <p className="tva-card__hint" style={{ marginTop: 'var(--space-3)' }}>
                        “≥ X% → Y” = us % par/upar Y milega (flat ₹, ya us head ki value ka %). Diamond/Antique ka threshold = wo category total store sale ka kitna % hai; Sale/Kitty ka threshold = target ke against achievement %. Gate: agar store total sale &lt; 80% → Diamond &amp; Antique ek slab neeche. Har mahine yahan se badal sakte ho.
                    </p>
                </SectionCard>
            )}
        </PageContainer>
    );
}
