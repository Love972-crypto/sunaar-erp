import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppButton, AppInput, AppSearchBar, AppDropdown, AppDatePicker, AppFilterBar, PageContainer } from '../../src/components/shared/index.js';
import { SectionCard } from '../../src/components/shared/SectionCard.jsx';
import { SalesReportingFilters } from '../../src/components/sales/SalesReportingFilters.jsx';
import { reportingRange, businessToday } from '../../src/utils/salesReporting.js';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
import '../../src/styles/shell.css';
import '../../src/styles/org-pages.css';
import '../../src/styles/training-pages.css';
import '../../src/styles/stock-pages.css';

function Fixture() {
    const [error, setError] = useState(false), [q, setQ] = useState('Synthetic query'), [selection, setSelection] = useState('one');
    const [sales, setSales] = useState({ ...reportingRange('mtd', businessToday()), branchCodes: [] });
    const options = [{ value: 'one', label: 'First option' }, { value: 'two', label: 'Second option' }];
    const actions = <><AppButton>Apply filters</AppButton><AppButton variant="secondary" size="sm">Refresh</AppButton><AppButton variant="secondary">Download</AppButton></>;
    const fieldError = error ? 'Synthetic validation error that is deliberately long and wraps below its control.' : undefined;
    return <PageContainer as="section"><h1>Shared filter alignment</h1><p>Synthetic UI only. No APIs or business data.</p>
        <AppButton onClick={() => setError(value => !value)}>Toggle errors</AppButton>
        <div data-testid="small-mobile-actions">
            {['secondary', 'primary', 'danger', 'ghost'].map(variant => <AppButton key={variant} size="sm" variant={variant}>{variant}</AppButton>)}
        </div>
        <section data-case="training"><h2>Search / helper / dropdown</h2>
            <AppFilterBar className="training-library-toolbar" mobileTitle="Training filters" activeCount={1} onReset={() => {}} actions={actions}>
                <AppSearchBar label="Search" value={q} onChange={setQ} error={fieldError} />
                <AppDropdown label="Type" value={selection} onChange={setSelection} options={options} hint="A helper below a dropdown." error={fieldError} />
                <AppInput label="Topic" value={q} onChange={setQ} helper="Matches the complete topic name." error={fieldError} />
            </AppFilterBar>
        </section>
        <section data-case="activity"><h2>Organization activity</h2>
            <AppFilterBar className="org-report-filters" mobileTitle="Activity filters" activeCount={1} onReset={() => {}} actions={actions}>
                <AppSearchBar label="Account name, email or employee code" value={q} onChange={setQ} error={fieldError} />
                <AppDatePicker label="From date · IST" value="2026-08-01" onChange={() => {}} error={fieldError} />
                <AppDatePicker label="To date · IST" value="2026-08-31" onChange={() => {}} />
            </AppFilterBar>
        </section>
        <section data-case="staff"><h2>Organization staff</h2>
            <AppFilterBar className="org-staff-filters" mobileTitle="Staff filters" activeCount={1} onReset={() => {}} actions={actions}>
                <AppSearchBar label="Search" value={q} onChange={setQ} />
                {['Role', 'Status', 'Showroom'].map(label => <AppDropdown key={label} label={label} value={selection} onChange={setSelection} options={options} error={label === 'Showroom' ? fieldError : undefined} />)}
            </AppFilterBar>
        </section>
        <section data-case="sales"><h2>Sales and Payments reporting</h2>
            <SalesReportingFilters value={sales} onApply={setSales} showrooms={[{ code: 'FX1', name: 'Synthetic showroom', activeSince: '2026-01-01' }]} actions={<AppButton variant="secondary">Refresh</AppButton>} />
        </section>
        <section data-case="mixed"><h2>Mixed labelled and unlabelled controls</h2>
            <AppFilterBar mobileTitle="Mixed filters" actions={<AppButton variant="secondary">Refresh</AppButton>}>
                <AppSearchBar value={q} onChange={setQ} ariaLabel="Unlabelled search" />
                <AppDropdown label="Choice" value={selection} onChange={setSelection} options={options} error={fieldError} />
            </AppFilterBar>
        </section>
        <section data-case="stock" className="stx stock-dashboard-page"><h2>Stock section header</h2>
            <SectionCard id="fixture-stock" title="Showroom Stock" sub="Synthetic roster" right={<AppFilterBar labelPlacement="inline" mobileTitle="Showroom filters" activeCount={1} onReset={() => {}}
                actions={<><AppButton size="sm" variant="secondary" className="stock-dashboard__icon-button" aria-label="Refresh stock">↻</AppButton><AppButton size="sm" variant="secondary" className="stock-dashboard__icon-button" aria-label="Download stock">↓</AppButton></>}>
                <AppSearchBar value={q} onChange={setQ} ariaLabel="Search showroom" />
                <AppDropdown className="stx-selectwrap" label="Sort" value={selection} onChange={setSelection} options={options} searchable={false} allowClear={false} />
            </AppFilterBar>}><p>Fixture stock region</p></SectionCard>
        </section>
    </PageContainer>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
