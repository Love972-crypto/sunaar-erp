import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { PageContainer } from '../../src/components/shared/PageContainer.jsx';
import { SalesReportingFilters } from '../../src/components/sales/SalesReportingFilters.jsx';
import { useSalesReportingFilters } from '../../src/hooks/useSalesReportingFilters.js';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
import '../../src/anvatrix/legacy-controls.css';

/* A 90-character name: the closed showroom control truncates it, so its full
   label must stay readable as the control's tooltip (DASH-21). */
export const LONG_SHOWROOM_NAME = 'Synthetic Four Carrying An Exceptionally Lengthy Display Title For Closed Control Tooltips';

function Fixture() {
    const { filters, apply, reset } = useSalesReportingFilters();
    return <PageContainer>
        <h1>Isolated reporting filter verification</h1>
        <p>Synthetic showroom options only. No API requests.</p>
        <SalesReportingFilters value={filters} onApply={apply} onReset={reset} showrooms={[
            { code: 'QA1', name: 'Synthetic One' },
            { code: 'QA2', name: 'Synthetic Two With A Deliberately Long Showroom Name' },
            { code: 'QA3', name: 'Synthetic Registered', activeSince: null },
            { code: 'QA4', name: LONG_SHOWROOM_NAME },
        ]} />
        <output data-testid="applied">{JSON.stringify(filters)}</output>
    </PageContainer>;
}
createRoot(document.getElementById('root')).render(<BrowserRouter><Fixture /></BrowserRouter>);
