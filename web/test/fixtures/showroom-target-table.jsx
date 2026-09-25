/* Isolated ShowroomTargetTable fixture. Synthetic showrooms only; no API requests.
 * ?state=loading|error|empty switches the table state; ?window=unstarted shows
 * a target month that has not started; ?large=1 adds a lakh-scale showroom. */
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useLocation } from 'react-router-dom';
import { AppButton } from '../../src/components/shared/AppButton.jsx';
import { PageContainer } from '../../src/components/shared/PageContainer.jsx';
import { SectionCard } from '../../src/components/shared/SectionCard.jsx';
import { ShowroomTargetTable } from '../../src/components/sales/ShowroomTargetTable.jsx';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
// The real app entry (src/main.jsx) loads the anvatrix layer last; RecordList collapse and Pager live there.
import '../../src/anvatrix/anvatrix.css';

const notSet = (actual = null) => ({
    method: null, param: null, is_ratio: false, target: null, actual, actual_ratio: null, achievement_pct: null,
    pending: false, state: 'not-set', coverage: actual != null, tiers: [], tier_count: 0, tiers_met: null, active_tier: null,
    actual_unit: 'INR', target_unit: 'INR', param_unit: null,
});
/* Mirrors targetDashboard.rules.js: the active tier is the first unmet one. */
const absolute = (actual, targets, extra = {}) => {
    const tiers = targets.map((target, index) => ({ tier: index + 1, method: 'absolute', param: target, is_ratio: false, target }));
    const met = (tier) => actual != null && tier.target > 0 && actual >= tier.target;
    const active = tiers.find((tier) => !met(tier)) || tiers.at(-1);
    return {
        ...notSet(actual), method: 'absolute', param: active.target, target: active.target, state: 'set', param_unit: 'INR',
        tiers, tier_count: tiers.length, tiers_met: actual == null ? null : tiers.filter(met).length, active_tier: active.tier,
        achievement_pct: actual != null && active.target > 0 ? Math.round(actual / active.target * 1000) / 10 : null,
        ...extra,
    };
};

let nextId = 1;
const store = (code, name, coverageState, heads, extra = {}) => ({
    branch_id: nextId++, branch_code: code, branch_name: name, active_since: '2024-04-01',
    state: 'set', coverage: coverageState === 'data_present', has_actuals: coverageState === 'data_present',
    coverage_state: coverageState, scope: 'showroom_total',
    heads: { sale: notSet(), diamond: notSet(), antique: notSet(), kitty: notSet(), ...heads },
    ...extra,
});

const STORES = [
    store('QA1', 'Synthetic Targeted One', 'data_present', {
        sale: absolute(50, [100], { base_target: 100 }),
        diamond: {
            ...notSet(8), method: 'ratio_of_total_sale', param: 20, is_ratio: true, target: 10, actual_ratio: 16,
            achievement_pct: 80, state: 'set', tier_count: 1, tiers_met: 0, active_tier: 1, param_unit: 'percent',
            tiers: [{ tier: 1, method: 'ratio_of_total_sale', param: 20, is_ratio: true, target: 10, actual: 8, actual_ratio: 16, achievement_pct: 80 }],
        },
        antique: absolute(5, [20]),
        kitty: absolute(30, [40]),
    }, {
        kitty: {
            grossNewValue: 30, newAccounts: 3, preMaturedValue: 12, preMaturedAccounts: 1, netValue: 18, collectionValue: 55,
            granularity: 'month', sources: { kitty: 'kitty.monthly_performance', collection: 'collections.daily_performance' },
            linkedInvoiceSales: { available: false, reason: 'source_not_configured' },
        },
        category_actuals: {
            gold_plain: { value: 30, pieces: 3 }, diamond: { value: 8, pieces: 1 },
            pjws: { value: 5, pieces: 1 }, others: { value: 7, pieces: 2 },
        },
        /* The five disjoint buckets (U154): ₹3 of the ₹7 Others has no main
           category, so Others is ₹4 and Unclassified ₹3; they add up to ₹50. */
        category_unclassified: { value: 3, pieces: 1 },
        category_buckets: { gold_plain: 30, diamond: 8, pjws: 5, others: 4, unclassified: 3 },
    }),
    store('QA2', 'Synthetic Tiered Two', 'data_present', {
        sale: absolute(300, [300, 450]),
        diamond: absolute(60, [0]),
        antique: notSet(20),
        kitty: notSet(10),
    }),
    store('QA3', 'Synthetic Missing Records', 'missing', { sale: absolute(null, [1000]) }),
    store('QA4', 'Synthetic Registered', 'registered', {}, { active_since: null, state: 'not-set' }),
    /* An older payload: four-bucket category_actuals only, so the expanded grid
       falls back to four cells and discloses Unclassified inside Others. */
    store('QA5', 'Synthetic Untargeted Sales', 'data_present', { sale: notSet(150), diamond: notSet(30), kitty: notSet(0) }, {
        category_actuals: { gold_plain: 100, diamond: 30, pjws: 0, others: 20 },
        category_unclassified: { value: 5, pieces: 1 },
    }),
    store('QA6', 'Synthetic Showroom With A Deliberately Long Display Name For Wrapping Checks', 'data_present', { sale: notSet(0) }),
    ...Array.from({ length: 12 }, (_, index) => {
        const code = `F${String(index + 1).padStart(2, '0')}`;
        return store(code, `Synthetic Future ${code}`, 'not_open', {}, { active_since: '2026-10-01', state: 'not-set' });
    }),
];

/* ?large=1 adds one showroom with lakh-scale figures, whose exact rupees say
   more than the compact ones (the phone exact-rupee lines). */
const LARGE_STORES = [...STORES, store('QL1', 'Synthetic Lakh Scale', 'data_present', {
    sale: absolute(612345, [700000]), diamond: notSet(123456), antique: notSet(54321), kitty: notSet(33333),
}, { category_buckets: { gold_plain: 400000, diamond: 123456, pjws: 54321, others: 34568, unclassified: 0 } })];

function Fixture() {
    const params = new URLSearchParams(window.location.search);
    const ready = params.get('large') === '1' ? LARGE_STORES : STORES;
    const [state, setState] = useState(params.get('state') || 'ready');
    const [retries, setRetries] = useState(0);
    const location = useLocation();
    const unstarted = params.get('window') === 'unstarted';
    const month = unstarted ? '2026-10' : '2026-09';
    const actualWindow = unstarted
        ? { from: '2026-10-01', to: null, available: false }
        : { from: '2026-09-01', to: '2026-09-14', available: true };
    return (
        <PageContainer title="Showroom target table fixture">
            <div>
                <AppButton variant="secondary" size="sm" onClick={() => setState('ready')}>Ready fixture</AppButton>
                <AppButton variant="secondary" size="sm" onClick={() => setState('loading')}>Loading fixture</AppButton>
                <AppButton variant="secondary" size="sm" onClick={() => setState('error')}>Error fixture</AppButton>
                <AppButton variant="secondary" size="sm" onClick={() => setState('empty')}>Empty fixture</AppButton>
            </div>
            <SectionCard id="fixture-targets" title="Showroom targets" sub="Synthetic showrooms · no API requests">
                <ShowroomTargetTable
                    stores={state === 'ready' ? ready : []}
                    month={month}
                    actualWindow={actualWindow}
                    loading={state === 'loading'}
                    error={state === 'error' ? 'Showroom targets are temporarily unavailable. Try again.' : null}
                    onRetry={() => setRetries((value) => value + 1)}
                    branchCodes={['QA3', 'QA1', 'QA2']} />
            </SectionCard>
            <output data-testid="retries">{retries}</output>
            <output data-testid="location">{`${location.pathname}${location.search}`}</output>
        </PageContainer>
    );
}

createRoot(document.getElementById('root')).render(<BrowserRouter><Fixture /></BrowserRouter>);
