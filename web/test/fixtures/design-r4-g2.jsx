import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { PageContainer } from '../../src/components/shared/PageContainer.jsx';
import { SalesReportingFilters } from '../../src/components/sales/SalesReportingFilters.jsx';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
import '../../src/anvatrix/legacy-controls.css';

/* The report's as-of stamp (D-Main-Dashboard-mobile-39-21), mounted with the
   Main Dashboard's own two provenance props (web/src/pages/Dashboard.jsx):
       freshness={pulse.freshness}
       todayFeedAt={today?.branchFreshness?.lastSyncAt ?? today?.freshness?.lastSyncAt ?? null}
   so what web/test/design-r4-g2.browser.mjs measures at 390px is what that
   dashboard renders. Synthetic instants only; no API request is made.

   `?shape=` picks the two production shapes:
   - equal  the applied range ends today, so the sales load the figures are
            "as of" IS today's feed: ONE ice chip carrying both facts.
   - wider  a range wider than today (the shape design-r3-g1.browser.mjs
            fixtures): two ice chips, as the canvas's dashboard frame draws.
   - earlier the sales load is from an EARLIER IST day than today's feed, which
            is the Main Dashboard's own fixture payload (a 31-Aug load with a
            1-Sep feed, web/test/dashboard.browser.mjs): the compacted stamp
            has to name the load's day, or a phone reads week-old data as
            loaded this morning. */
const LOAD_1340 = '2026-09-14T08:10:00.000Z';   // 13:40 IST
const LOAD_0612 = '2026-09-14T00:42:00.000Z';   // 06:12 IST
const AUG31_1340 = '2026-08-31T08:10:00.000Z';  // 31-Aug-2026 13:40 IST
const AUG31_1230 = '2026-08-31T07:00:00.000Z';  // 31-Aug-2026 12:30 IST
const SEP01_0540 = '2026-09-01T00:10:00.000Z';  // 01-Sep-2026 05:40 IST
const SHAPES = {
    equal: {
        freshness: { lastSyncAt: LOAD_1340, oldestBranchSyncAt: LOAD_0612, eligibleShowrooms: 3, showroomsWithSyncRecord: 3 },
        todayFeedAt: LOAD_1340,
    },
    wider: {
        freshness: { lastSyncAt: LOAD_0612, oldestBranchSyncAt: LOAD_0612, eligibleShowrooms: 3, showroomsWithSyncRecord: 3 },
        todayFeedAt: LOAD_1340,
    },
    earlier: {
        freshness: { lastSyncAt: AUG31_1340, oldestBranchSyncAt: AUG31_1230, eligibleShowrooms: 3, showroomsWithSyncRecord: 3 },
        todayFeedAt: SEP01_0540,
    },
};
const scenario = SHAPES[new URLSearchParams(window.location.search).get('shape')] || SHAPES.equal;
/* The Main Dashboard's applied range and its one scope chip. */
const VALUE = { from: '2026-09-01', to: '2026-09-14', branchCodes: [] };
const STATUS_CHIPS = [{ key: 'targets', label: 'Targets · September 2026', title: 'Targets, Kitty and showroom targets cover this whole month' }];
const SHOWROOMS = [
    { code: 'QA1', name: 'Synthetic One' },
    { code: 'QA2', name: 'Synthetic Two' },
    { code: 'QA3', name: 'Synthetic Three' },
];

function Fixture() {
    return <PageContainer>
        <h1>Isolated as-of stamp verification</h1>
        <p>Synthetic instants only. No API requests.</p>
        <SalesReportingFilters card appliedPreset value={VALUE} onApply={() => {}} showrooms={SHOWROOMS}
            freshness={scenario.freshness} todayFeedAt={scenario.todayFeedAt} statusChips={STATUS_CHIPS} />
    </PageContainer>;
}

createRoot(document.getElementById('root')).render(<BrowserRouter><Fixture /></BrowserRouter>);
