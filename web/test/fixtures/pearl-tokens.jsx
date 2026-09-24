import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
    AppButton,
    AppDataTable,
    AppDropdown,
    AppInput,
    AppPagination,
    EntityActiveFilters,
    KpiCard,
    PageContainer,
    SectionCard,
} from '../../src/components/shared/index.js';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
import '../../src/anvatrix/legacy-controls.css';

/* Synthetic UI only: no API calls and no business records. Renders the real
 * shared components so computed styles prove the Pearl & Platinum tokens. */
const ROWS = [
    { id: 'SA', showroom: 'Sample showroom A', total: '₹92.4 L', target: '₹1.80 Cr', achievement: '51.3%' },
    { id: 'SB', showroom: 'Sample showroom B', total: '₹81.7 L', target: '₹1.70 Cr', achievement: '48.1%' },
    { id: 'SC', showroom: 'Sample showroom C', total: '₹74.2 L', target: '₹1.50 Cr', achievement: '49.5%' },
];

const COLUMNS = [
    { key: 'showroom', label: 'Showroom' },
    { key: 'total', label: 'Total sales', align: 'right' },
    { key: 'target', label: 'Target', align: 'right' },
    { key: 'achievement', label: 'Achievement', align: 'right' },
];

const SHOWROOMS = ROWS.map((row) => ({ value: row.id, label: row.showroom }));

const MetricIcon = () => (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="M2 13h12M4 10V6m4 4V3m4 7V8" strokeLinecap="round" />
    </svg>
);

function Fixture() {
    const [selected, setSelected] = useState(() => new Set(['SA']));
    const [showroom, setShowroom] = useState('SA');
    const [reference, setReference] = useState('CB-0007');
    const [chips, setChips] = useState(['SA', 'SB']);
    const [page, setPage] = useState(1);
    return (
        <PageContainer as="section">
            <h1>Pearl and Platinum tokens</h1>
            <p>Synthetic UI only. No APIs or business data.</p>

            <div data-testid="buttons">
                <AppButton variant="primary">Save call log</AppButton>
                <AppButton variant="secondary">Export XLSX</AppButton>
                <AppButton variant="ghost">Discard draft</AppButton>
                <AppButton variant="danger">Cancel line</AppButton>
            </div>

            <div data-testid="controls">
                <AppInput label="Callback reference" value={reference} onChange={setReference} />
                <AppDropdown label="Showrooms" value={showroom} onChange={setShowroom} options={SHOWROOMS} />
            </div>

            <div data-testid="chips">
                <EntityActiveFilters groups={[{
                    key: 'showroom',
                    label: 'Showroom',
                    shortLabel: 'Showroom',
                    options: SHOWROOMS,
                    selected: chips,
                    onChange: setChips,
                }]} />
            </div>

            <KpiCard data-testid="kpi" label="Gross new Kitty value" value="₹38.4 L" sub="Not added to Total sales" icon={<MetricIcon />} />

            <div data-testid="section">
                <SectionCard id="pearl-section" title="Showroom performance" sub="Synthetic roster">
                    <div data-testid="table">
                        <AppDataTable
                            caption="Synthetic showroom performance"
                            rows={ROWS}
                            columns={COLUMNS}
                            selected={selected}
                            onSelectionChange={setSelected}
                            minRows={3}
                            pagination={{ page: 1, pageCount: 1, totalRecords: ROWS.length, onChange: () => {}, ariaLabel: 'Synthetic table pagination' }}
                        />
                    </div>
                </SectionCard>
            </div>

            <div data-testid="pagination">
                <AppPagination page={page} pageCount={3} totalRecords={41} onChange={setPage} ariaLabel="Standalone synthetic pagination" />
            </div>
        </PageContainer>
    );
}

createRoot(document.getElementById('root')).render(<Fixture />);
