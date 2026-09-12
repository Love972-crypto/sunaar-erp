import { useTargetOperation } from './useTargetOperation.js';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { targetsApi, downloadBlob } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { PageContainer, AppButton, AppDropdown, SectionCard, BrandLoader } from '../../components/shared/index.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';
import { AppInput } from '../../components/shared/AppInput.jsx';

const ADMIN_ROLES = ['super_admin', 'admin'];
const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

/* Heads that carry slab ladders. unit drives the default rate type (% vs ₹). */
const SLAB_HEADS = [
    { slug: 'kitty',      label: 'Kitty (net value)',     unit: '%' },
    { slug: 'diamond',    label: 'Diamond (% of sale)',   unit: '%' },
    { slug: 'antique',    label: 'Antique / PJWS (% of sale)', unit: '%' },
    { slug: 'collection', label: 'Kitty Collection (flat ₹)',  unit: '₹' },
];
const BONUS_HEADS = ['gold-plain', 'diamond', 'antique', 'others', 'kitty', 'collection'];
const GATE_HEADS  = ['gold-plain', 'diamond', 'antique', 'others', 'kitty', 'collection'];
const GATE_METRICS = [
    { v: 'store_total_sale',     label: 'Store total sale' },
    { v: 'store_category_sale',  label: 'Store category sale' },
    { v: 'kitty_vs_store_kitty', label: 'Kitty vs store kitty target' },
    { v: 'collection',           label: 'Collection target' },
];
/* Friendly head labels — Antique IS PJWS (one and the same). */
const HEAD_LABEL = { 'gold-plain': 'Gold Plain', diamond: 'Diamond', antique: 'Antique / PJWS', others: 'Others', kitty: 'Kitty', collection: 'Kitty Collection' };
/* Canonical main categories. There is NO separate "antique" category — it is
   pjws. */
const MAIN_CATS = [
    { v: '',                  label: '(all categories)' },
    { v: 'gold-plain',        label: 'Gold Plain' },
    { v: 'diamond-jewellery', label: 'Diamond' },
    { v: 'pjws',              label: 'Antique / PJWS' },
    { v: 'others',            label: 'Others' },
];

const blankSlab  = (head) => ({ threshold_pct: '', rate: '', rate_type: head === 'collection' ? 'flat' : 'pct' });
const blankBonus = () => ({ head_slug: 'diamond', main_category: '', tag_threshold: 40000, bonus_pct: '', min_tier: 2 });
const blankGate  = () => ({ head_slug: 'diamond', gate_metric: 'store_total_sale', gate_category: '', threshold_pct: 80, slabs_down: 1, direction: 'down' });
/* Gate direction — Down: metric threshold se NEECHE ho to slab girti hai;
   Up: metric threshold par/upar ho to slab chadhti hai (owner 2026-07-05). */
const GATE_DIRECTIONS = [
    { v: 'down', label: 'Down — if below %' },
    { v: 'up',   label: 'Up — if ≥ %' },
];
/* Negative kitty WINDOW ka cut kis rate par kate (owner 2026-07-31; periods ≥ 2
   par hi lagta hai). Fixed = purana flat %; Previous = jis pichle window me
   actually paisa bana tha uska slab rate. */
const NEG_BASIS = [
    { v: 'fixed_pct',        label: 'Fixed % (below)' },
    { v: 'prev_period_slab', label: "Previous period's slab %" },
];

export default function SetRsoIncentive() {
    const operation = useTargetOperation();
    const { user } = useAuth();
    const isAdmin = ADMIN_ROLES.includes(user?.role);
    const [params, setParams] = useSearchParams();
    const month = params.get('month') || currentMonth();

    usePageHeaderSet({
        label: 'Performance', title: 'Set RSO Incentive',
        tag: 'Kitty / Diamond / Antique / Collection slabs + tag bonus + gates. Edit, save, lock per month.',
    });

    const [cfg, setCfg]       = useState(null);     // { settings, slabs:{head:[...]}, tagBonuses:[], gates:[] }
    const [seededFrom, setSeededFrom] = useState(null);
    const [saving, setSaving]   = useState(false);
    const [editing, setEditing] = useState(false);
    const fileRef = useRef(null);

    /* Incentive config (per month). Drives the editable slab/bonus/gate form. */
    const cfgQ = useApiQuery(
        ['targets', 'incentive', { month }],
        () => targetsApi.incentive(month),
    );
    const loading = cfgQ.loading;
    const scheme  = cfgQ.data?.scheme || null;
    const source  = cfgQ.data?.source || 'default';
    const isLocked = scheme?.status === 'locked';

    useEffect(() => { if (cfgQ.error) toast.error(cfgQ.error); }, [cfgQ.error]);

    /* Build the editable config from a fetched incentive response. */
    const seedCfg = (d) => {
        /* DB numerics arrive as "10.0000" strings — show clean numbers. */
        const settings = { ...(d.settings || {}) };
        if (settings.kitty_negative_deduct_pct != null && settings.kitty_negative_deduct_pct !== '') {
            const n = Number(settings.kitty_negative_deduct_pct);
            if (Number.isFinite(n)) settings.kitty_negative_deduct_pct = n;
        }
        {   // periods count arrives as a DB numeric string → clean integer (default 1 = monthly)
            const n = Number(settings.kitty_periods_count);
            settings.kitty_periods_count = Number.isFinite(n) && n >= 1 ? Math.trunc(n) : 1;
        }
        // negative-window cut basis — anything unknown/absent falls back to the legacy flat %
        settings.kitty_negative_basis = settings.kitty_negative_basis === 'prev_period_slab' ? 'prev_period_slab' : 'fixed_pct';
        return {
            settings,
            slabs: SLAB_HEADS.reduce((acc, h) => { acc[h.slug] = (d.slabs?.[h.slug] || []).map((r) => ({ ...r })); return acc; }, {}),
            tagBonuses: (d.tagBonuses || []).map((b) => ({ ...b, main_category: b.main_category || '' })),
            gates: (d.gates || []).map((g) => ({ ...g, gate_category: g.gate_category || '', direction: g.direction === 'up' ? 'up' : 'down' })),
            specialTags: (d.specialTags || []).map((t) => ({ ...t, main_category: t.main_category || '' })),
        };
    };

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

    /* Post-mutation refresh: this config + the RSO payout it feeds. */
    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: ['targets', 'incentive', { month }] });
        queryClient.invalidateQueries({ queryKey: ['targets', 'incentive-payout'] });
    };

    /* ── mutators ── */
    const upd = (fn) => setCfg((c) => { const n = structuredClone(c); fn(n); return n; });
    const setSetting = (patch) => upd((n) => { n.settings = { ...n.settings, ...patch }; });
    const setSlab    = (head, i, patch) => upd((n) => { n.slabs[head][i] = { ...n.slabs[head][i], ...patch }; });
    const addSlab    = (head) => upd((n) => { n.slabs[head].push(blankSlab(head)); });
    const rmSlab     = (head, i) => upd((n) => { n.slabs[head].splice(i, 1); });
    const setBonus   = (i, patch) => upd((n) => { n.tagBonuses[i] = { ...n.tagBonuses[i], ...patch }; });
    const addBonus   = () => upd((n) => { n.tagBonuses.push(blankBonus()); });
    const rmBonus    = (i) => upd((n) => { n.tagBonuses.splice(i, 1); });
    const setGate    = (i, patch) => upd((n) => { n.gates[i] = { ...n.gates[i], ...patch }; });
    const addGate    = () => upd((n) => { n.gates.push(blankGate()); });
    const rmGate     = (i) => upd((n) => { n.gates.splice(i, 1); });
    const setSpecial = (i, patch) => upd((n) => { n.specialTags[i] = { ...n.specialTags[i], ...patch }; });
    const addSpecial = () => upd((n) => { n.specialTags.push({ main_category: '', tag_id: '', rate: '', rate_type: 'pct' }); });
    const rmSpecial  = (i) => upd((n) => { n.specialTags.splice(i, 1); });

    const dlTemplate = async () => {
        try { downloadBlob(await targetsApi.incentiveSpecialTemplate(), 'special-tags-template.csv'); }
        catch (e) { toast.error(getApiErrorMessage(e)); }
    };
    const dlCurrent = () => {
        const csv = 'Main Category,Tag ID,Rate,Type\n'
            + (cfg.specialTags || []).map((t) => `${t.main_category || ''},${t.tag_id},${t.rate},${t.rate_type === 'flat' ? '₹' : '%'}`).join('\n') + '\n';
        downloadBlob(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }), `special-tags-${month}.csv`);
    };
    const onUploadSpecial = async (e) => {
        if (!operation.start()) return;
        try {
        const file = e.target.files?.[0]; e.target.value = '';
        if (!file) return;
        const tid = toast.loading('Parsing CSV…');
        try {
            const r = await targetsApi.incentiveSpecialImport(file);
            upd((n) => { n.specialTags = (r.rows || []).map((t) => ({ ...t, main_category: t.main_category || '' })); });
            toast.success(`${r.count} special tag(s) loaded — review & Save`, { id: tid });
        } catch (err) { operation.fail(getApiErrorMessage(err)); toast.error(getApiErrorMessage(err), { id: tid }); }
    
        } finally { operation.finish(); }
    };

    const onSave = async () => {
        if (!operation.start()) return;
        try {
        setSaving(true);
        try {
            await targetsApi.saveIncentive(month, cfg);
            toast.success('Incentive config saved');
            setEditing(false);
            invalidate();
        } catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e, 'Could not save incentive.')); }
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

    const ro = !editing;   // read-only unless editing
    const isPrevSlabBasis = cfg?.settings?.kitty_negative_basis === 'prev_period_slab';
    const sourceLabel = source === 'saved' ? null
        : source === 'last_month' ? `Pre-filled from ${prettyMonth(month)}'s previous month — review & Save`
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
                <AppButton disabled={operation.busy || editing} to={`/targets?month=${month}`} variant="ghost" size="sm">Dashboard</AppButton>
                <AppButton disabled={operation.busy || editing} to={`/targets/set/rso?month=${month}`} variant="ghost" size="sm">RSO targets</AppButton>
                {isAdmin && !editing && <AppButton disabled={operation.busy || loading || Boolean(cfgQ.error)} variant="primary" size="sm" onClick={() => setEditing(true)}>Edit</AppButton>}
                {isAdmin && editing && (
                    <>
                        <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={cancelEdit}>Cancel</AppButton>
                        <AppButton disabled={operation.busy} variant="primary" size="sm" loading={saving} onClick={onSave}>Save incentive</AppButton>
                    </>
                )}
                {isAdmin && !editing && <AppButton disabled={operation.busy} variant={isLocked ? 'secondary' : 'ghost'} size="sm" onClick={toggleLock}>{isLocked ? 'Unlock' : 'Lock month'}</AppButton>}
            </div>

            {sourceLabel && !loading && (
                <div className="tva-note tva-note--info">{sourceLabel}</div>
            )}
            {isLocked && !loading && (
                <div className="tva-note">
                    This month is <strong>locked</strong>. {isAdmin ? 'You can still amend as an admin (Edit).' : 'Ask an admin to unlock.'}
                </div>
            )}

            {cfgQ.error ? null : loading || !cfg ? <BrandLoader label="Loading incentive config…" className="tgx-loader" /> : (
                <>
                    {/* Kitty settings — negative-value cut + dynamic periods */}
                    <SectionCard id="tgx-inc-negcut" title="Kitty — negative cut & periods" sub={prettyMonth(month)}>
                        <div className="tva-store-grid">
                            <div className="tva-head-box">
                                <div className="tva-head-box__title">Negative cut basis</div>
                                <AppDropdown className="tva-dropdown" value={cfg.settings.kitty_negative_basis || 'fixed_pct'} disabled={(ro) || operation.busy}
                                    onChange={(nextValue) => setSetting({ kitty_negative_basis: nextValue })}
                                    options={NEG_BASIS.map((basis) => ({ value: basis.v, label: basis.label }))}
                                    searchable={false} allowClear={false} aria-label="Negative cut basis" />
                            </div>
                            <label className="tva-head-box">
                                <div className="tva-head-box__title">
                                    Deduct % of negative (new − pre-matured){isPrevSlabBasis ? ' · fallback only' : ''}
                                </div>
                                <AppInput layout="inline" type="number" step="any" min={0} className="tva-input" value={cfg.settings.kitty_negative_deduct_pct ?? 0} disabled={(ro) || operation.busy}
                                    onChange={(_value, e) => setSetting({ kitty_negative_deduct_pct: e.target.value })} />
                            </label>
                            <label className="tva-head-box">
                                <div className="tva-head-box__title">Kitty periods this month (1 = whole month)</div>
                                <AppInput layout="inline" type="number" step="1" min={1} max={10} className="tva-input" value={cfg.settings.kitty_periods_count ?? 1} disabled={(ro) || operation.busy}
                                    onChange={(_value, e) => setSetting({ kitty_periods_count: e.target.value })} />
                            </label>
                        </div>
                        <p className="tva-card__hint" style={{ marginTop: 'var(--space-3)' }}>
                            If an RSO's kitty net value (new − pre-matured) turns <strong>negative</strong>, this % of the negative amount is deducted from their incentive. (Editable every month — 10, 2, …)
                            <br />
                            <strong>Periods:</strong> 1 = one target for the whole month (default). 2/3/4… = the month splits into that many day-windows
                            (e.g. July with 3 → 1–10, 11–20, 21–31), each with target = monthly kitty target ÷ periods. Each window picks its own slab
                            from its GROSS ach% and pays out on its NET; month-end gates (collection / showroom kitty) shift every window together.
                            RSO only — SM/FM/Other stay monthly.
                            <br />
                            <strong>Negative cut basis:</strong> <em>Fixed %</em> = every negative window is cut at the % above (old behaviour).
                            <em> Previous period's slab %</em> = a negative window is cut at the rate of the nearest <strong>earlier window that
                            actually paid</strong> — e.g. 1–10 earned 8%, then 11–20 goes ₹−84,000 → cut = 8% (not the fixed %). A window that
                            paid ₹0 (no business) is skipped, and if no earlier window paid at all (e.g. 1–10 itself is negative) the fixed % above
                            is used. Same month only — no carry-over from the previous month. Needs periods ≥ 2.
                        </p>
                    </SectionCard>

                    {/* Slab ladders */}
                    <SectionCard id="tgx-inc-slabs" title="Incentive slabs" sub="≥ achievement % → rate">
                        <div className="tva-store-grid">
                            {SLAB_HEADS.map((h) => (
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
                                                onChange={(_value, e) => setSlab(h.slug, i, { threshold_pct: e.target.value })} title="Achievement % threshold" />
                                            <span className="tva-resolved">→</span>
                                            <AppInput layout="inline" aria-label={`${h.label} slab ${i + 1} incentive rate`} type="number" step="any" className="tva-input tva-input--sm" placeholder={r.rate_type === 'flat' ? '₹' : '%'} value={r.rate} disabled={(ro) || operation.busy}
                                                onChange={(_value, e) => setSlab(h.slug, i, { rate: e.target.value })} title="Incentive rate" />
                                            <AppDropdown className="tva-dropdown tva-dropdown--sm" value={r.rate_type} disabled={(ro) || operation.busy}
                                                onChange={(nextValue) => setSlab(h.slug, i, { rate_type: nextValue })}
                                                options={[{ value: 'pct', label: '%' }, { value: 'flat', label: '₹' }]}
                                                searchable={false} allowClear={false}
                                                aria-label={`${h.label} slab ${i + 1} rate type`} />
                                            {!ro && <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn tva-linkbtn--danger" onClick={() => rmSlab(h.slug, i)} aria-label="Remove">✕</AppButton>}
                                        </div>
                                    ))}
                                </div>
                            ))}
                        </div>
                        <p className="tva-card__hint" style={{ marginTop: 'var(--space-3)' }}>
                            “≥ X% → Y” = at/above X% achievement, pay Y (% of value, or flat ₹). Lowest row (≥0%) is the below-target floor.
                        </p>
                    </SectionCard>

                    {/* Tag bonuses */}
                    <SectionCard
                        id="tgx-inc-bonus"
                        title="Tag-value bonus"
                        sub={`${cfg.tagBonuses.length} rule${cfg.tagBonuses.length === 1 ? '' : 's'}`}
                        right={!ro && <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={addBonus}>+ bonus</AppButton>}
                    >
                        {cfg.tagBonuses.length === 0 ? <div className="tva-empty">No tag bonuses.</div> : (
                            <div className="tva-table-wrap">
                                <table className="tva-table tva-table--left">
                                    <thead><tr><th>Head</th><th>Main category</th><th>Tag &lt; ₹</th><th>Bonus %</th><th>From slab #</th><th aria-label="action" /></tr></thead>
                                    <tbody>{cfg.tagBonuses.map((b, i) => (
                                        <tr key={i}>
                                            <td><AppDropdown className="tva-dropdown" value={b.head_slug} disabled={(ro) || operation.busy}
                                                onChange={(nextValue) => setBonus(i, { head_slug: nextValue })}
                                                options={BONUS_HEADS.map((head) => ({ value: head, label: HEAD_LABEL[head] }))}
                                                searchable={false} allowClear={false} aria-label={`Bonus ${i + 1} head`} /></td>
                                            <td><AppDropdown className="tva-dropdown" value={b.main_category || ''} disabled={(ro) || operation.busy}
                                                onChange={(nextValue) => setBonus(i, { main_category: nextValue })}
                                                options={MAIN_CATS.map((category) => ({ value: category.v, label: category.label }))}
                                                searchable={false} allowClear={false} aria-label={`Bonus ${i + 1} category`} /></td>
                                            <td><AppInput layout="inline" aria-label={`Bonus ${i + 1} tag threshold`} type="number" className="tva-input tva-input--sm" value={b.tag_threshold} disabled={(ro) || operation.busy} onChange={(_value, e) => setBonus(i, { tag_threshold: e.target.value })} /></td>
                                            <td><AppInput layout="inline" aria-label={`Bonus ${i + 1} percentage`} type="number" step="any" className="tva-input tva-input--sm" value={b.bonus_pct} disabled={(ro) || operation.busy} onChange={(_value, e) => setBonus(i, { bonus_pct: e.target.value })} /></td>
                                            <td><AppInput layout="inline" aria-label={`Bonus ${i + 1} minimum tier`} type="number" className="tva-input tva-input--sm" value={b.min_tier} disabled={(ro) || operation.busy} onChange={(_value, e) => setBonus(i, { min_tier: e.target.value })} /></td>
                                            <td>{!ro && <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn tva-linkbtn--danger" onClick={() => rmBonus(i)}>✕</AppButton>}</td>
                                        </tr>
                                    ))}</tbody>
                                </table>
                            </div>
                        )}
                        <p className="tva-card__hint" style={{ marginTop: 'var(--space-2)' }}>Extra % when a line-item tag value is below the threshold (e.g. Diamond +0.50% if tag &lt; ₹40000), applied from the given slab upward.</p>
                    </SectionCard>

                    {/* Gates */}
                    <SectionCard
                        id="tgx-inc-gates"
                        title="Gates (slab-down rules)"
                        sub={`${cfg.gates.length} rule${cfg.gates.length === 1 ? '' : 's'}`}
                        right={!ro && <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={addGate}>+ gate</AppButton>}
                    >
                        {cfg.gates.length === 0 ? <div className="tva-empty">No gates.</div> : (
                            <div className="tva-table-wrap">
                                <table className="tva-table tva-table--left">
                                    <thead><tr><th>Head</th><th>If metric</th><th>Category</th><th>Direction</th><th>% threshold</th><th>Slabs</th><th aria-label="action" /></tr></thead>
                                    <tbody>{cfg.gates.map((g, i) => (
                                        <tr key={i}>
                                            <td><AppDropdown className="tva-dropdown" value={g.head_slug} disabled={(ro) || operation.busy}
                                                onChange={(nextValue) => setGate(i, { head_slug: nextValue })}
                                                options={GATE_HEADS.map((head) => ({ value: head, label: HEAD_LABEL[head] }))}
                                                searchable={false} allowClear={false} aria-label={`Gate ${i + 1} head`} /></td>
                                            <td><AppDropdown className="tva-dropdown" value={g.gate_metric} disabled={(ro) || operation.busy}
                                                onChange={(nextValue) => setGate(i, { gate_metric: nextValue })}
                                                options={GATE_METRICS.map((metric) => ({ value: metric.v, label: metric.label }))}
                                                searchable={false} allowClear={false} aria-label={`Gate ${i + 1} metric`} /></td>
                                            <td><AppDropdown className="tva-dropdown" value={g.gate_category || ''} disabled={(ro || g.gate_metric !== 'store_category_sale') || operation.busy}
                                                onChange={(nextValue) => setGate(i, { gate_category: nextValue })}
                                                options={MAIN_CATS.map((category) => ({ value: category.v, label: category.label }))}
                                                searchable={false} allowClear={false} aria-label={`Gate ${i + 1} category`} /></td>
                                            <td><AppDropdown className="tva-dropdown" value={g.direction || 'down'} disabled={(ro) || operation.busy}
                                                onChange={(nextValue) => setGate(i, { direction: nextValue })}
                                                options={GATE_DIRECTIONS.map((direction) => ({ value: direction.v, label: direction.label }))}
                                                searchable={false} allowClear={false} aria-label={`Gate ${i + 1} direction`} /></td>
                                            <td><AppInput layout="inline" aria-label={`Gate ${i + 1} threshold percentage`} type="number" step="any" className="tva-input tva-input--sm" value={g.threshold_pct} disabled={(ro) || operation.busy} onChange={(_value, e) => setGate(i, { threshold_pct: e.target.value })} /></td>
                                            <td><AppInput layout="inline" aria-label={`Gate ${i + 1} slabs down`} type="number" min={1} className="tva-input tva-input--sm" value={g.slabs_down} disabled={(ro) || operation.busy} onChange={(_value, e) => setGate(i, { slabs_down: e.target.value })} /></td>
                                            <td>{!ro && <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn tva-linkbtn--danger" onClick={() => rmGate(i)}>✕</AppButton>}</td>
                                        </tr>
                                    ))}</tbody>
                                </table>
                            </div>
                        )}
                        <p className="tva-card__hint" style={{ marginTop: 'var(--space-2)' }}>
                            Read each row — <strong>Down</strong>: “if the <strong>metric</strong> is below its <strong>%</strong>, that <strong>head</strong> drops that many slabs.”
                            <strong> Up</strong>: “if the metric is at or above the %, it climbs that many slabs” (capped at the top slab).
                            Example: store total sale &lt; 80% → Diamond &amp; Antique drop one slab; Collection ≥ 100% (Up rule) → Kitty climbs one.
                            In kitty periods mode the up/down shift applies to <strong>all periods together</strong>.
                        </p>
                    </SectionCard>

                    {/* Special tag incentives (CSV) */}
                    <SectionCard
                        id="tgx-inc-special"
                        title="Special tag incentives"
                        sub={`${cfg.specialTags.length} tag${cfg.specialTags.length === 1 ? '' : 's'}`}
                        right={
                            <div className="tgx-tools">
                                <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={dlTemplate}>CSV template</AppButton>
                                {cfg.specialTags.length > 0 && <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={dlCurrent}>Download current</AppButton>}
                                {!ro && (
                                    <>
                                        <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" hidden onChange={onUploadSpecial} />
                                        <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={() => fileRef.current?.click()}>Upload CSV</AppButton>
                                        <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={addSpecial}>+ row</AppButton>
                                        {cfg.specialTags.length > 0 && <AppButton disabled={operation.busy} variant="ghost" size="sm" className="tgx-btn-danger" onClick={() => upd((n) => { n.specialTags = []; })}>Clear all</AppButton>}
                                    </>
                                )}
                            </div>
                        }
                    >
                        {cfg.specialTags.length === 0 ? (
                            <div className="tva-empty">No special tags. Upload a CSV (Main Category, Tag ID, Rate, Type) — or it auto-loads from last month if unchanged.</div>
                        ) : (
                            <div className="tva-table-wrap">
                                <table className="tva-table tva-table--left">
                                    <thead><tr><th>Main category</th><th>Tag ID</th><th>Rate</th><th>Type</th><th aria-label="action" /></tr></thead>
                                    <tbody>{cfg.specialTags.map((t, i) => (
                                        <tr key={i}>
                                            <td><AppDropdown className="tva-dropdown" value={t.main_category || ''} disabled={(ro) || operation.busy}
                                                onChange={(nextValue) => setSpecial(i, { main_category: nextValue })}
                                                options={MAIN_CATS.map((category) => ({ value: category.v, label: category.label }))}
                                                searchable={false} allowClear={false} aria-label={`Special tag ${i + 1} category`} /></td>
                                            <td><AppInput layout="inline" aria-label={`Special tag ${i + 1} ID`} className="tva-input" value={t.tag_id} disabled={(ro) || operation.busy} onChange={(_value, e) => setSpecial(i, { tag_id: e.target.value })} /></td>
                                            <td><AppInput layout="inline" aria-label={`Special tag ${i + 1} incentive rate`} type="number" step="any" className="tva-input tva-input--sm" value={t.rate} disabled={(ro) || operation.busy} onChange={(_value, e) => setSpecial(i, { rate: e.target.value })} /></td>
                                            <td><AppDropdown className="tva-dropdown tva-dropdown--sm" value={t.rate_type} disabled={(ro) || operation.busy}
                                                onChange={(nextValue) => setSpecial(i, { rate_type: nextValue })}
                                                options={[{ value: 'pct', label: '%' }, { value: 'flat', label: '₹' }]}
                                                searchable={false} allowClear={false} aria-label={`Special tag ${i + 1} rate type`} /></td>
                                            <td>{!ro && <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn tva-linkbtn--danger" onClick={() => rmSpecial(i)}>✕</AppButton>}</td>
                                        </tr>
                                    ))}</tbody>
                                </table>
                            </div>
                        )}
                        <p className="tva-card__hint" style={{ marginTop: 'var(--space-2)' }}>
                            These tags earn their <strong>own</strong> rate instead of the slab (their value is removed from the slab base). Example: of ₹10 lac PJWS, ₹2 lac is special tags → normal slab on ₹8 lac, special rate on ₹2 lac. If the list is unchanged it carries over from last month automatically; upload a new CSV to replace it.
                        </p>
                    </SectionCard>
                </>
            )}
        </PageContainer>
    );
}
