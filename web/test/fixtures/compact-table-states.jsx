import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppDataTable } from '../../src/components/shared/AppDataTable.jsx';
import { AppButton } from '../../src/components/shared/AppButton.jsx';
import { PageContainer } from '../../src/components/shared/PageContainer.jsx';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
// The real app entry (src/main.jsx) loads the anvatrix layer last; it owns every token (--touch-target etc.).
import '../../src/anvatrix/anvatrix.css';

function Fixture() {
    const params = new URLSearchParams(location.search);
    const [state, setState] = useState(params.get('state') || 'empty');
    const [actions, setActions] = useState(0);
    const long = params.get('long') === '1';
    return <PageContainer title="Recovery visibility fixture">
        <div><AppButton onClick={() => setState('loading')}>Loading fixture</AppButton>
            <AppButton onClick={() => setState('empty')}>Empty fixture</AppButton>
            <AppButton onClick={() => setState('error')}>Error fixture</AppButton></div>
        <AppDataTable density="compact" caption="Synthetic breakdown" rows={[]} minRows={5}
            columns={['Record', 'Type', 'Status', 'Duration', 'Updated', 'Actions'].map(label => ({ key: label, header: label }))}
            loading={state === 'loading'} error={state === 'error' ? 'Training resources are temporarily unavailable. Try again.' : null}
            onRetry={() => setActions(value => value + 1)} emptyTitle="No resources yet"
            emptyMessage={long ? 'A deliberately long explanation of the missing records. '.repeat(20) : 'Add the first Drive video, PDF, Google Doc or Google Slides resource.'}
            emptyAction={<AppButton size="sm" onClick={() => setActions(value => value + 1)}>Add resource</AppButton>}
            pagination={{ page: 1, pageCount: 1, totalRecords: 0, onChange: () => {} }} />
        <output data-testid="actions">{actions}</output>
    </PageContainer>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
