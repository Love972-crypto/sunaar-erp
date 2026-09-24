import { useCallback, useMemo, useState } from 'react';
import { Button } from '../../anvatrix/Button.jsx';
import { Shell, PageHeader, Tools, Splash } from '../../anvatrix/Chrome.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { DateField, FieldGrid, MultiSelect, Sheet, TextField } from '../../anvatrix/Fields.jsx';
import { MISSING, formatMoney } from '../../anvatrix/format.js';

const NAV = [
    {
        label: 'Floor',
        items: [
            { id: 'home', label: 'Home', icon: 'home' },
            { id: 'sales', label: 'Sales', icon: 'sales' },
            { id: 'stock', label: 'Stock', icon: 'stock' },
            { id: 'crm', label: 'CRM', icon: 'crm' },
        ],
    },
    {
        label: 'House',
        items: [
            { id: 'more', label: 'More', icon: 'more' },
        ],
    },
];

const PHONE = [
    { id: 'home', label: 'Home', icon: 'home' },
    { id: 'sales', label: 'Sales', icon: 'sales' },
    { id: 'stock', label: 'Stock', icon: 'stock' },
    { id: 'crm', label: 'CRM', icon: 'crm' },
    { id: 'more', label: 'More', icon: 'more' },
];

const PERIODS = [
    { value: 'fy', label: 'This financial year' },
    { value: 'month', label: 'This month' },
    { value: 'today', label: 'Today' },
];

const ROWS = [
    { id: 'jmi', title: 'JMI', meta: 'Showroom · selling', figure: formatMoney(4280000), badge: { label: 'Open', tone: 'success' }, facts: [{ k: 'Period', v: '1-Apr-2026 – 22-Sep-2026' }, { k: 'Scope', v: 'This showroom' }, { k: 'Target', v: MISSING.target }] },
    { id: 'n18', title: 'N18', meta: 'Showroom · selling', figure: formatMoney(2150000), badge: { label: 'Open', tone: 'success' }, facts: [{ k: 'Period', v: 'Today, partial' }, { k: 'Bills received', v: '16:20:55' }] },
    { id: 'kho', title: 'KHO', meta: 'Warehouse', figure: MISSING.noData, badge: { label: 'Warehouse', tone: 'neutral' }, facts: [{ k: 'Sells', v: 'No' }, { k: 'Stock', v: 'Shown on stock, tagged Warehouse' }] },
];

export default function Specimen() {
    const [search, setSearch] = useState('');
    const [period, setPeriod] = useState('fy');
    const [sort, setSort] = useState('name');
    const [metals, setMetals] = useState(['gold']);
    const [page, setPage] = useState(1);
    const [sheet, setSheet] = useState(false);
    const [splash, setSplash] = useState(false);
    const [banner, setBanner] = useState(true);
    const stopSplash = useCallback(() => setSplash(false), []);
    const rows = useMemo(
        () => ROWS.filter((row) => row.title.toLowerCase().includes(search.trim().toLowerCase())),
        [search],
    );
    return (
        <Shell nav={NAV} phoneNav={PHONE} phoneAction={<Button label="Add showroom" block />}>
            <PageHeader
                title="Showrooms"
                subtitle="Selling showrooms for this financial year"
                primary={<Button label="Add showroom" />}
                secondary={<Button label="Open sheet" variant="outline" onClick={() => setSheet(true)} />}
            />
            <Tools
                search={search}
                onSearch={setSearch}
                count={`${rows.length} of 340 showrooms`}
                selects={[{
                    label: 'Period',
                    value: period,
                    all: '',
                    options: PERIODS,
                    onChange: setPeriod,
                }]}
                sort={sort}
                onSort={setSort}
                sortOptions={[
                    { value: 'name', label: 'Name' },
                    { value: 'sales', label: 'Sales' },
                ]}
            />
            {banner ? (
                <Banner
                    title="Partial day"
                    body="Bills received up to 16:20:55. Kitty is not inside Total sales."
                    onDismiss={() => setBanner(false)}
                />
            ) : null}
            <div className="ax-field-grid" style={{ margin: 'var(--space-4) 0' }}>
                <Stat label="Total sales" value={formatMoney(14280000)} caption="All selling showrooms · This financial year" />
                <Stat label="Old gold" missing={MISSING.noData} caption="Not a sales head · This financial year" />
                <Stat label="Target" missing={MISSING.target} caption="JMI · September 2026" />
                <Stat label="Incentive" missing={MISSING.role} caption="Your role · This month" />
            </div>
            <div className="ax-card ax-card-flush">
                {rows.length ? <RecordList items={rows} /> : <EmptyState title="No showrooms" body="Nothing matches this search." />}
                <Pager page={page} pages={7} records={340} onGo={setPage} />
            </div>
            <h2 className="h2" style={{ margin: 'var(--space-6) 0 var(--space-3)' }}>Target editor</h2>
            <FieldGrid>
                <TextField label="Showroom target" value="4280000" help="JMI · September 2026" onChange={() => {}} />
                <MultiSelect
                    label="Metals"
                    values={metals}
                    options={[{ value: 'gold', label: 'Gold' }, { value: 'diamond', label: 'Diamond' }, { value: 'silver', label: 'Silver' }]}
                    onChange={setMetals}
                />
                <DateField label="As of" value={new Date(2026, 8, 22)} onChange={() => {}} />
            </FieldGrid>
            <div style={{ marginTop: 'var(--space-6)' }}>
                <h2 className="h2" style={{ margin: '0 0 var(--space-3)' }}>Loading</h2>
                <SkeletonRows count={2} />
            </div>
            <div style={{ marginTop: 'var(--space-4)' }}>
                <Button label="Play opening" variant="secondary" onClick={() => setSplash(true)} />
            </div>
            <Sheet
                open={sheet}
                title="Showroom note"
                onClose={() => setSheet(false)}
                footer={<Button label="Done" onClick={() => setSheet(false)} />}
            >
                <p className="body">A sheet enters from the bottom and leaves the same way.</p>
            </Sheet>
            <Splash play={splash} onDone={stopSplash} />
        </Shell>
    );
}
