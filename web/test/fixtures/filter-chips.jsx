/* Owner decision U071 adapted for Anvatrix Tools: active filters no longer
   render as removable chip rows. This fixture keeps three synthetic filter
   toolbars so the alignment browser still has toolbars to measure. */
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PageContainer } from '../../src/components/shared/index.js';
import { SectionCard } from '../../src/components/shared/SectionCard.jsx';
import { Tools } from '../../src/anvatrix/Chrome.jsx';
import { Button } from '../../src/anvatrix/Button.jsx';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
import '../../src/anvatrix/legacy-controls.css';
import '../../src/anvatrix/anvatrix.css';

function ChipsCase({ name, title, className }) {
    const [q, setQ] = useState('Synthetic query');
    const [choice, setChoice] = useState('one');
    const options = [{ value: 'one', label: 'First option' }, { value: 'two', label: 'Second option' }];
    const bar = (
        <div className={className} data-tools-case={name}>
            <Tools
                search={q}
                onSearch={setQ}
                searchLabel="Search"
                filters={[
                    { type: 'select', key: 'type', label: 'Type', value: choice, options, onChange: setChoice },
                    { type: 'text', key: 'topic', label: 'Topic', value: q, onChange: setQ },
                ]}
            />
            <div className="customer360-filter-actions">
                <Button label="Apply filters" />
                <Button label="Refresh" variant="secondary" size="sm" />
            </div>
        </div>
    );
    return (
        <section data-case={name}>
            <h2>{title}</h2>
            {name === 'body' ? <SectionCard id="fixture-chips-body" title="Norm coverage" sub="Synthetic section body">{bar}</SectionCard> : bar}
            <output data-testid={`${name}-left`}>tools</output>
        </section>
    );
}

function Fixture() {
    return (
        <PageContainer as="section">
            <h1>Shared filter chips</h1>
            <p>Synthetic UI only. No APIs or business data. Tools replaces AppFilterBar chips.</p>
            <ChipsCase name="toolbar" title="Toolbar" className="training-library-toolbar" />
            <ChipsCase name="many" title="Many filters" />
            <div className="stx stock-dashboard-page">
                <ChipsCase name="body" title="Section body" />
            </div>
        </PageContainer>
    );
}

createRoot(document.getElementById('root')).render(<Fixture />);
