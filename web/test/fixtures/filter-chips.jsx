/* Owner decision U071 (19-Sep-2026): the shared filter bar's removable
   active-filter chips show on computers too, not only on phones. Synthetic
   UI only: no API, no business data. Driven by web/test/filter-alignment.browser.mjs. */
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppButton, AppInput, AppSearchBar, AppDropdown, AppFilterBar, PageContainer } from '../../src/components/shared/index.js';
import { SectionCard } from '../../src/components/shared/SectionCard.jsx';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
import '../../src/styles/shell.css';
import '../../src/styles/training-pages.css';
import '../../src/styles/stock-pages.css';

const TOOLBAR_FILTERS = ['Type: Video', 'Topic: Diamond grading', 'Search: Synthetic query'];
const MANY_FILTERS = [
    'Showroom: Synthetic showroom one', 'Showroom: Synthetic showroom two', 'Status: Awaiting vendor confirmation',
    'Vendor: Synthetic vendor with a long name', 'Category: Gold plain', 'Karat: 22 KT', 'From: 01 Sep 2026',
    'To: 19 Sep 2026', 'RSO: Synthetic relationship officer', 'Search: synthetic order reference',
];
const BODY_FILTERS = ['Showroom: Synthetic showroom one'];

function ChipsCase({ name, title, initial, className, actions, labelPlacement }) {
    const [filters, setFilters] = useState(initial);
    const [q, setQ] = useState('Synthetic query');
    const [choice, setChoice] = useState('one');
    const options = [{ value: 'one', label: 'First option' }, { value: 'two', label: 'Second option' }];
    const activeFilters = filters.map((label) => ({ key: label, label, onRemove: () => setFilters((list) => list.filter((item) => item !== label)) }));
    const bar = (
        <AppFilterBar className={className} mobileTitle={`${title} filters`} activeFilters={activeFilters} onReset={() => setFilters([])}
            actions={actions} labelPlacement={labelPlacement}>
            <AppSearchBar label="Search" value={q} onChange={setQ} />
            <AppDropdown label="Type" value={choice} onChange={setChoice} options={options} />
            <AppInput label="Topic" value={q} onChange={setQ} />
        </AppFilterBar>
    );
    return (
        <section data-case={name}>
            <h2>{title}</h2>
            {name === 'body' ? <SectionCard id="fixture-chips-body" title="Norm coverage" sub="Synthetic section body">{bar}</SectionCard> : bar}
            <output data-testid={`${name}-left`}>{filters.join('|')}</output>
        </section>
    );
}

function Fixture() {
    const actions = <><AppButton>Apply filters</AppButton><AppButton variant="secondary" size="sm">Refresh</AppButton><AppButton variant="secondary">Download</AppButton></>;
    return (
        <PageContainer as="section">
            <h1>Shared filter chips</h1>
            <p>Synthetic UI only. No APIs or business data.</p>
            <ChipsCase name="toolbar" title="Toolbar" initial={TOOLBAR_FILTERS} className="training-library-toolbar" actions={actions} />
            <ChipsCase name="many" title="Many filters" initial={MANY_FILTERS} actions={<AppButton variant="secondary">Refresh</AppButton>} />
            <div className="stx stock-dashboard-page">
                <ChipsCase name="body" title="Section body" initial={BODY_FILTERS} />
            </div>
        </PageContainer>
    );
}

createRoot(document.getElementById('root')).render(<Fixture />);
