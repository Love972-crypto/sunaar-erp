/* Synthetic Tools filter fixtures (Anvatrix). Driven by filter-alignment.browser.mjs. */
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppInput, AppSearchBar, AppDropdown, AppDatePicker, PageContainer } from '../../src/components/shared/index.js';
import { SectionCard } from '../../src/components/shared/SectionCard.jsx';
import { SalesReportingFilters } from '../../src/components/sales/SalesReportingFilters.jsx';
import { Tools } from '../../src/anvatrix/Chrome.jsx';
import { Button } from '../../src/anvatrix/Button.jsx';
import { reportingRange, businessToday } from '../../src/utils/salesReporting.js';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
import '../../src/anvatrix/legacy-controls.css';
import '../../src/anvatrix/anvatrix.css';
/* org-pages.css was retired in batch 18; anvatrix.css (above) is the app's stylesheet. */

function Fixture() {
    const [error, setError] = useState(false);
    const [q, setQ] = useState('Synthetic query');
    const [selection, setSelection] = useState('one');
    const [sales, setSales] = useState({ ...reportingRange('mtd', businessToday()), branchCodes: [] });
    const options = [{ value: 'one', label: 'First option' }, { value: 'two', label: 'Second option' }];
    const fieldError = error ? 'Synthetic validation error that is deliberately long and wraps below its control.' : undefined;
    return (
        <PageContainer as="section">
            <h1>Shared filter alignment</h1>
            <p>Synthetic UI only. No APIs or business data.</p>
            <Button label="Toggle errors" onClick={() => setError((value) => !value)} />
            <div data-testid="small-mobile-actions">
                {['secondary', 'primary', 'danger', 'ghost'].map((variant) => (
                    <Button key={variant} size="sm" variant={variant} label={variant} />
                ))}
            </div>
            <section data-case="training">
                <h2>Search / helper / dropdown</h2>
                <Tools
                    search={q}
                    onSearch={setQ}
                    searchLabel="Search"
                    filters={[
                        { type: 'select', key: 'type', label: 'Type', value: selection, options, onChange: setSelection, error: fieldError, help: 'A helper below a dropdown.' },
                        { type: 'text', key: 'topic', label: 'Topic', value: q, onChange: setQ, error: fieldError, help: 'Matches the complete topic name.' },
                    ]}
                />
            </section>
            <section data-case="activity">
                <h2>Organization activity</h2>
                <Tools
                    search={q}
                    onSearch={setQ}
                    searchLabel="Account name, email or employee code"
                    filters={[
                        { type: 'date', key: 'from', label: 'From date · IST', value: '2026-08-01', onChange: () => {} },
                        { type: 'date', key: 'to', label: 'To date · IST', value: '2026-08-31', onChange: () => {} },
                    ]}
                />
            </section>
            <section data-case="staff">
                <h2>Organization staff</h2>
                <Tools
                    search={q}
                    onSearch={setQ}
                    searchLabel="Search"
                    filters={['Role', 'Status', 'Showroom'].map((label) => ({
                        type: 'select',
                        key: label,
                        label,
                        value: selection,
                        options,
                        onChange: setSelection,
                        error: label === 'Showroom' ? fieldError : undefined,
                    }))}
                />
            </section>
            <section data-case="sales">
                <h2>Sales and Payments reporting</h2>
                <SalesReportingFilters
                    value={sales}
                    onApply={setSales}
                    showrooms={[{ code: 'FX1', name: 'Synthetic showroom', activeSince: '2026-01-01' }]}
                    actions={<Button label="Refresh" variant="secondary" />}
                />
            </section>
            <section data-case="mixed">
                <h2>Mixed labelled and unlabelled controls</h2>
                <Tools
                    search={q}
                    onSearch={setQ}
                    searchLabel="Unlabelled search"
                    filters={[
                        { type: 'select', key: 'choice', label: 'Choice', value: selection, options, onChange: setSelection, error: fieldError },
                    ]}
                />
            </section>
            <section data-case="stock" className="stx stock-dashboard-page">
                <h2>Stock section header</h2>
                <SectionCard
                    id="fixture-stock"
                    title="Showroom Stock"
                    sub="Synthetic roster"
                    right={(
                        <>
                            <Button size="sm" variant="secondary" label="↻" className="stock-dashboard__icon-button" />
                            <Button size="sm" variant="secondary" label="↓" className="stock-dashboard__icon-button" />
                        </>
                    )}
                >
                    <Tools
                        search={q}
                        onSearch={setQ}
                        searchLabel="Search showroom"
                        sort={selection}
                        onSort={setSelection}
                        sortOptions={options}
                    />
                    <p>Fixture stock region</p>
                </SectionCard>
            </section>
        </PageContainer>
    );
}

createRoot(document.getElementById('root')).render(<Fixture />);
