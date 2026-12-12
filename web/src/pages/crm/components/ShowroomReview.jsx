import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '../../../anvatrix/Button.jsx';
import { Drawer, Section } from '../../../anvatrix/Chrome.jsx';
import { Banner, Pager, RecordList, SkeletonRows, Stat } from '../../../anvatrix/Data.jsx';
import { SelectField } from '../../../anvatrix/Fields.jsx';
import { crmApi } from '../../../api/crm.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { businessDay } from '../../../utils/dailySession.js';
import { getApiErrorMessage } from '../../../utils/errorText.js';
import { customerCalendarDate, customerCount, customerDate, customerStatus } from './customerDisplay.js';
import { WishEvidence } from './OccasionWish.jsx';

export const REVIEW_TAB = { value: 'review', label: 'Showroom review', id: 'follow-ups-tab-review', panelId: 'follow-ups-panel-review' };
export const canReviewCalls = user => user?.account_type === 'employee' && ['branch_manager', 'manager', 'floor_manager'].includes(user.role);

const sections = [
    { value: 'attendance', label: 'Attendance', empty: 'No employees in this showroom' },
    { value: 'wishes', label: 'Wishes', empty: 'No wishes recorded today' },
    { value: 'callbacks', label: 'Callbacks', empty: 'No open callbacks' },
    { value: 'overdue', label: 'Overdue calls', empty: 'No overdue calls' },
].map(section => ({ ...section, id: 'review-tab-' + section.value, panelId: 'review-records' }));

function EvidenceDrawer({ row, managerId, onClose }) {
    const query = useApiQuery(['crm', 'manager-evidence', managerId, row.id],
        ({ signal }) => crmApi.managerWish(row.id, signal), { gcTime: 0, retry: false });
    const record = query.refreshError ? null : query.data;
    return <Drawer open title={row.customer_name} sub="Wish evidence" onClose={onClose}
        footer={<Button label="Done" onClick={onClose} />}>
        <div className="customer360-form">
            {query.loading && <SkeletonRows count={2} />}
            {query.refreshError && <Banner tone="danger" title="Evidence unavailable" body={query.refreshError}
                action={<Button label="Retry evidence" onClick={query.refetch} variant="secondary" />} />}
            {record && <>
                {(record.evidence?.fileName || record.evidence?.privateLink || !record.has_photo) &&
                    <WishEvidence record={record} loadAttachment={crmApi.managerWishAttachment} />}
                {record.has_photo && <WishEvidence record={{ id: record.id, evidence: { fileName: 'Celebration photo', contentType: 'image/jpeg' } }}
                    loadAttachment={crmApi.managerWishPhoto} attachmentAction="View celebration photo" />}
            </>}
        </div>
    </Drawer>;
}

function ReassignDrawer({ row, managerId, onClose, onSaved, onConflict }) {
    const [recipient, setRecipient] = useState('');
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const [conflict, setConflict] = useState(false);
    const pending = useRef(false);
    const request = useRef(null);
    const query = useApiQuery(['crm', 'manager-assignees', managerId, row.branch_id],
        ({ signal }) => crmApi.managerCallAssignees(row.branch_id, signal), { gcTime: 0, retry: false });
    const choices = (query.data?.rows || []).filter(person => String(person.id) !== String(row.employee_id))
        .map(person => ({ value: String(person.id), label: [person.full_name, person.emp_code].filter(Boolean).join(' · ') }));
    async function save() {
        if (!recipient || pending.current || conflict || query.refreshError) return;
        pending.current = true;
        setSaving(true);
        setError('');
        try {
            request.current ||= Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
            await crmApi.reassignManagerCall({ source: row.source, id: row.id, version: row.version,
                employeeId: Number(recipient), requestKey: request.current });
            onSaved(choices.find(option => option.value === recipient)?.label || 'the selected RSO');
        } catch (problem) {
            setError(getApiErrorMessage(problem, 'Reassignment could not be confirmed. Try again.'));
            if ([403, 404, 409].includes(problem.response?.status)) {
                setConflict(true);
                onConflict();
            }
        } finally { pending.current = false; setSaving(false); }
    }
    return <Drawer open title="Reassign call" sub={row.customer_name} onClose={onClose} busy={saving}
        footer={<Button label="Assign call" disabled={!recipient || saving || conflict || Boolean(query.refreshError)} loading={saving} onClick={save} />}>
        <div className="customer360-form">
            <p className="customer360-note">Current RSO · {row.employee_name || 'Unassigned'}</p>
            {query.loading && <SkeletonRows count={2} />}
            {query.refreshError ? <Banner tone="danger" title="RSOs unavailable" body={query.refreshError}
                action={<Button label="Retry RSOs" onClick={query.refetch} variant="secondary" />} /> : query.data &&
                (choices.length ? <SelectField label="Assign to RSO" placeholder="Choose an RSO" value={recipient} options={choices}
                    disabled={saving || conflict} onChange={value => { setRecipient(value); request.current = null; setError(''); }} />
                    : <p role="status">No other active RSO is available in this showroom.</p>)}
            {error && <p role="alert" className="customer360-error">{error}{conflict && ' Close this panel to review the updated list.'}</p>}
        </div>
    </Drawer>;
}

function reviewItem(section, row, openEvidence, reassign) {
    const room = row.branch_code || 'Showroom unavailable';
    if (section === 'attendance') {
        const firstLogin = row.login_at ? customerDate(row.login_at, true) : 'No login recorded';
        return { id: row.id + ':' + row.branch_id, title: row.employee_name, meta: [room, row.employee_code].filter(Boolean).join(' · '),
            badge: { label: row.present ? 'Present' : 'No login', tone: row.present ? 'success' : 'neutral' },
            facts: [{ k: row.login_source === 'latest_saved_login' ? 'Last saved login · IST' : 'First login · IST', v: firstLogin }] };
    }
    const employee = row.employee_name || 'Unassigned';
    if (section === 'wishes') {
        const hasEvidence = row.has_attachment || row.has_link || row.has_photo;
        return { id: row.id, title: row.customer_name, meta: [room, employee].join(' · '),
            badge: { label: 'Wished', tone: 'success' },
            facts: [{ k: 'Saved · IST', v: row.wished_at ? customerDate(row.wished_at, true) : 'Time unavailable' },
                { k: 'Evidence', v: [row.has_attachment && 'Attachment', row.has_link && 'Private link', row.has_photo && 'Celebration photo'].filter(Boolean).join(' · ') || 'None added' }],
            actions: hasEvidence ? <Button label="View evidence" variant="secondary" onClick={() => openEvidence(row)} /> : null };
    }
    return { id: row.source + ':' + row.id, title: row.customer_name, meta: [room, employee].join(' · '),
        badge: { label: section === 'overdue' ? 'Overdue' : customerStatus(row.kind || 'Callback'), tone: section === 'overdue' ? 'warning' : 'neutral' },
        facts: [{ k: 'Due', v: customerCalendarDate(row.due_date) }, { k: 'Call type', v: customerStatus(row.kind) },
            { k: 'Status', v: customerStatus(row.state) }],
        actions: row.can_reassign ? <Button label="Reassign call" variant="secondary" onClick={() => reassign(row)} /> : null };
}

export function ShowroomReview({ user, Tabs }) {
    const queryClient = useQueryClient();
    const [section, setSection] = useState('attendance');
    const [branchId, setBranchId] = useState('');
    const [page, setPage] = useState(1);
    const [evidence, setEvidence] = useState(null);
    const [missed, setMissed] = useState(null);
    const [feedback, setFeedback] = useState('');
    const day = businessDay();
    const query = useApiQuery(['crm', 'manager-calls', user.id, day, section, branchId, page],
        ({ signal }) => crmApi.managerCalls({ section, branchId, page }, signal),
        { staleTime: 0, gcTime: 0, retry: false, refetchOnWindowFocus: true });
    const data = query.refreshError || query.data?.business_date !== day ? null : query.data;
    const summary = data?.summary;
    const branches = data?.branches || [];
    const active = sections.find(item => item.value === section);
    const refresh = () => { void queryClient.invalidateQueries({ queryKey: ['crm', 'manager-calls', user.id] }); };
    return <div className="customer360-page">
        <Section title="Showroom review" sub={customerCalendarDate(day) + ' · India time'}
            actions={<Button label="Refresh review" variant="secondary" disabled={query.isFetching} onClick={refresh} />}>
            {(branches.length > 1 || branchId) && <SelectField label="Showroom" value={branchId}
                options={[{ value: '', label: 'All my showrooms' }, ...branches.map(b => ({ value: String(b.id), label: [b.code, b.name].filter(Boolean).join(' · ') }))]}
                onChange={value => { setBranchId(value); setPage(1); setFeedback(''); }} />}
            {branches.length === 1 && !branchId && <p className="customer360-note">{[branches[0].code, branches[0].name].filter(Boolean).join(' · ')}</p>}
            <div className="ax-field-grid">
                <Stat label="Present" value={summary ? customerCount(summary.present) + ' / ' + customerCount(summary.employees) : null}
                    missing={!summary ? (query.loading ? 'Loading' : 'Unavailable') : undefined} caption="Daily ERP login is attendance" />
                {[['Wishes today', 'wishes'], ['Open callbacks', 'callbacks'], ['Overdue calls', 'overdue']].map(([label, key]) =>
                    <Stat key={key} label={label} value={summary ? customerCount(summary[key]) : null}
                        missing={!summary ? (query.loading ? 'Loading' : 'Unavailable') : undefined} />)}
            </div>
        </Section>
        <Tabs label="Showroom review sections" tabs={sections} value={section}
            onChange={value => { setSection(value); setPage(1); setFeedback(''); }} />
        <div id="review-records" role="tabpanel" aria-labelledby={active.id}>
            {feedback && <p role="status">{feedback}</p>}
            <Section title={active.label} loading={!data && query.loading} error={query.refreshError} onRetry={query.refetch}
                empty={data?.total === 0} emptyTitle={active.empty}
                footer={data && <Pager page={data.page} pages={data.total_pages} records={data.total} onGo={setPage} />}>
                {data && <RecordList key={[section, branchId, page].join(':')}
                    items={data.rows.map(row => reviewItem(section, row, setEvidence, setMissed))} />}
            </Section>
        </div>
        {evidence && <EvidenceDrawer key={evidence.id} row={evidence} managerId={user.id} onClose={() => setEvidence(null)} />}
        {missed && <ReassignDrawer key={missed.source + ':' + missed.id} row={missed} managerId={user.id} onClose={() => setMissed(null)}
            onConflict={refresh} onSaved={name => { setMissed(null); setFeedback('Call assigned to ' + name + '.'); refresh();
                void queryClient.invalidateQueries({ queryKey: ['crm', 'work-queue'] });
                void queryClient.invalidateQueries({ queryKey: ['crm', 'follow-ups'] });
            }} />}
    </div>;
}

