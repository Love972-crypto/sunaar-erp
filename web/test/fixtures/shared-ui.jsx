import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppButton } from '../../src/components/shared/AppButton.jsx';
import { AppInput } from '../../src/components/shared/AppInput.jsx';
import { AppSearchBar } from '../../src/components/shared/AppSearchBar.jsx';
import { AppDropdown } from '../../src/components/shared/AppDropdown.jsx';
import { PageContainer } from '../../src/components/shared/PageContainer.jsx';
import { IconCheckCircle } from '../../src/components/ui/Icons.jsx';
import { FormDrawer } from '../../src/components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../src/components/ui/ConfirmDialog.jsx';
import ConfirmWithReasonDialog from '../../src/components/ui/ConfirmWithReasonDialog.jsx';
import AppTextarea from '../../src/components/shared/AppTextarea.jsx';
import KpiCard from '../../src/components/shared/KpiCard.jsx';
import { AppDataTable } from '../../src/components/shared/AppDataTable.jsx';
import { MobileDataCard } from '../../src/components/shared/MobileDataCard.jsx';
import { PhotoLightbox } from '../../src/components/ui/PhotoLightbox.jsx';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
// The real app entry (src/main.jsx) loads the whole anvatrix layer; it owns the drawer/control sizing.
import '../../src/anvatrix/anvatrix.css';

function Fixture() {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    const [query, setQuery] = useState('Synthetic search');
    const [value, setValue] = useState('');
    const [drawer, setDrawer] = useState(false);
    const [confirm, setConfirm] = useState(false);
    const [reasonOpen, setReasonOpen] = useState(false);
    const [remark, setRemark] = useState('');
    const [savedReason, setSavedReason] = useState('');
    const [tableReference, setTableReference] = useState('0007');
    const [tableNote, setTableNote] = useState('Synthetic detail');
    const [tableSelection, setTableSelection] = useState(new Set());
    const [compactState, setCompactState] = useState('loaded');
    const [summarySelection, setSummarySelection] = useState(new Set());
    const [mappedChoice, setMappedChoice] = useState('one');
    const [mappedChoices, setMappedChoices] = useState([]);
    const [photoOpen, setPhotoOpen] = useState(false);
    const [photoIndex, setPhotoIndex] = useState(0);
    const mappingOptions = [{ value: 'one', label: 'Mapped first choice' }, { value: 'blocked', label: 'Unavailable mapping', disabled: true }, { value: 'three', label: 'Mapped third choice' }];
    return <PageContainer>
        <h1>Isolated UI verification</h1>
        <p>Test fixtures only. No business records or API requests.</p>
        <AppButton icon={<IconCheckCircle />} loading={busy} onClick={() => setBusy(true)}>Save changes</AppButton>
        <AppButton variant="secondary" onClick={() => setError(true)}>Show validation error</AppButton>
        <p id="external-help">Synthetic external description</p>
        <AppInput label="Reference" helper="Keep leading zeros" error={error ? 'Reference is required' : undefined} aria-describedby="external-help" />
        <AppTextarea label="Fixture remark" value={remark} onChange={setRemark} helper="Synthetic hint" error={error ? 'Synthetic error' : undefined} aria-describedby="external-help" />
        <KpiCard label="Unknown fixture" value={null} deltas={[{ value: null, label: 'Unknown' }, { value: -1.2, label: 'Prior period' }]} data-testid="unknown-kpi" />
        <KpiCard label="Zero fixture" value={0} data-testid="zero-kpi" />
        <AppSearchBar value={query} onChange={setQuery} ariaLabel="Find fixture" />
        <output data-testid="committed-search">{query}</output>
        <AppDropdown label="Fixture option" value={value} onChange={setValue} options={[
            { value: 'one', label: 'Short choice' },
            { value: 'two', label: 'A deliberately long choice to verify menu wrapping and overflow behavior' },
        ]} />
        <div data-testid="clipped-dropdown" style={{ overflow: 'hidden', height: 'var(--control-height-lg)', transform: 'translateX(0)' }}>
            <AppDropdown aria-label="Clipped fixture option" searchable={false} allowClear={false} value={value} onChange={setValue}
                options={[{ value: 'one', label: 'First clipped choice' }, { value: 'two', label: 'Second clipped choice' }]} />
        </div>
        <AppButton onClick={() => setDrawer(true)}>Open fixture drawer</AppButton>
        <AppButton onClick={() => setReasonOpen(true)}>Open reason fixture</AppButton>
        <AppDropdown label="Mapping choice" searchable={false} allowClear={false} value={mappedChoice} onChange={setMappedChoice} options={mappingOptions} />
        <AppDropdown label="Multiple mapping choices" searchable={false} multiple value={mappedChoices} onChange={setMappedChoices} options={mappingOptions} />
        <output data-testid="mapped-choices">{mappedChoices.join(',')}</output>
        <div data-testid="punctuation-identities"><AppDataTable rows={[{ id: 'AA/TAG/1', name: 'Slash identity' }, { id: 'AA/TAG-1', name: 'Hyphen identity' }]}
            columns={[{ key: 'name', header: 'Identity' }]} expandLabel={row => row.name}
            renderExpandedRow={row => <span>{row.id}</span>} /></div>
        <AppButton onClick={() => setPhotoOpen(true)}>Open photo fixture</AppButton>
        <PhotoLightbox open={photoOpen} onClose={() => setPhotoOpen(false)} index={photoIndex} onIndexChange={setPhotoIndex} caption="Synthetic gallery"
            photos={[{ url: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="300" height="200"%3E%3Ctext x="20" y="100"%3ESynthetic photo%3C/text%3E%3C/svg%3E', alt: 'First fixture photo' }, { url: '/synthetic-missing-photo', alt: 'Second fixture photo' }]} />
        <div data-testid="editable-table">
            <AppDataTable caption="Editable fixture table" rows={[{ id: 'fixture', name: 'Fixture row' }]}
                selected={tableSelection} onSelectionChange={setTableSelection} minRows={2}
                pagination={{ page: 1, pageCount: 1, totalRecords: 1, onChange: () => {}, ariaLabel: 'Editable fixture pagination' }}
                columns={[{ key: 'name', label: 'Record' }, { key: 'reference', label: 'Reference', render: () =>
                    <AppInput id="table-reference" aria-label="Editable row reference" value={tableReference} onChange={setTableReference} /> }]}
                mobileCard={() => <MobileDataCard title="Fixture row" fields={[{ label: 'Reference', value:
                    <AppInput id="table-reference" aria-label="Editable row reference" value={tableReference} onChange={setTableReference} /> }]} />}
                expandLabel="fixture detail" renderExpandedRow={() =>
                    <AppInput id="table-detail-note" label="Editable row note" value={tableNote} onChange={setTableNote} />} />
        </div>
        <div data-testid="compact-table">
            <AppButton onClick={() => setCompactState('loading')}>Load compact fixture</AppButton>
            <AppButton onClick={() => setCompactState('empty')}>Empty compact fixture</AppButton>
            <AppButton onClick={() => setCompactState('error')}>Fail compact fixture</AppButton>
            <AppDataTable caption="Compact analytical fixture" density="compact" minRows={3}
                rows={compactState === 'loaded' ? [{ id: 'short', label: 'Short observed breakdown' }] : []}
                columns={[{ key: 'label', label: 'Breakdown' }]} loading={compactState === 'loading'}
                error={compactState === 'error' ? 'Synthetic unavailable source' : null}
                onRetry={() => setCompactState('loaded')} />
        </div>
        {/* U157: summaryRow is a tfoot row / one summary card, never a record. */}
        <div data-testid="summary-table">
            <AppDataTable caption="Summary row fixture"
                rows={[{ id: 's1', name: 'First summed record', amount: '₹10' }, { id: 's2', name: 'Second summed record', amount: 'No data' }]}
                selected={summarySelection} onSelectionChange={setSummarySelection}
                columns={[{ key: 'name', label: 'Record' }, { key: 'amount', label: 'Amount', align: 'right' }]}
                expandLabel={(row) => row.name} renderExpandedRow={(row) => <span>Detail for {row.name}</span>}
                pagination={{ page: 1, pageCount: 1, totalRecords: 2, onChange: () => {}, ariaLabel: 'Summary fixture pagination' }}
                summaryRow={{ label: 'Fixture total · 2 records', cells: { amount: '₹10 · 1 unknown' } }} />
            <output data-testid="summary-selection">{[...summarySelection].join(',')}</output>
        </div>
        <output data-testid="saved-reason">{savedReason}</output>
        <FormDrawer open={drawer} title="Fixture drawer" onClose={() => setDrawer(false)}
            footer={<AppButton onClick={() => setConfirm(true)}>Review fixture action</AppButton>}>
            <AppInput label="Drawer reference" />
            <AppDropdown label="Drawer option" value={value} onChange={setValue}
                options={[{ value: 'one', label: 'Short choice' }]} />
            <AppButton disabled>Disabled fixture action</AppButton>
        </FormDrawer>
        <ConfirmDialog open={confirm} title="Fixture confirmation" message="Synthetic action only."
            confirmLabel="Apply fixture" onCancel={() => setConfirm(false)} onConfirm={() => setConfirm(false)} />
        <ConfirmWithReasonDialog open={reasonOpen} title="Reason fixture" confirmLabel="Save reason fixture"
            onCancel={() => setReasonOpen(false)} onConfirm={value => { setSavedReason(value); setReasonOpen(false); }} />
    </PageContainer>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
