/* Sales Audit — Anvatrix list. Same audit APIs; results open in the row. */

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { salesApi } from '../../api/sales.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useOwnedDraft } from '../../hooks/useOwnedDraft.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { businessToday, reportingFilterError, reportingRange } from '../../utils/salesReporting.js';
import { parseRsoLabel } from '../../utils/rso.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { downloadCsv, toReportCsv } from '../../utils/csv.js';
import {
    AUDIT_STATUSES, AUDIT_EXPORT_COLUMNS, auditStatusLabel, auditBranchLabel, auditItemLabel,
    auditFilters, writeAuditFilters, validateAuditReport, auditReviewBody, validateAuditReview,
    auditReviewSaveError, auditExportRows, auditExportMeta, auditDraftKey, emptyAuditDraft, sanitizeAuditDraft,
} from './salesAuditModel.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { Surface, PageHeader, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { TextField } from '../../anvatrix/Fields.jsx';
import { MISSING, formatDate, formatMoney } from '../../anvatrix/format.js';

const fmtTime = (value) => (value && Number.isFinite(Date.parse(value))
    ? `${new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23',
    }).format(new Date(value))} IST`
    : 'Not recorded');
const countText = (value) => (value == null ? MISSING.noData : new Intl.NumberFormat('en-IN').format(value));
const moneyText = (value) => (value == null ? MISSING.noData : formatMoney(value, { compact: true }));
const rsoText = (raw) => {
    if (!raw) return 'Not set';
    const { name, empCode } = parseRsoLabel(raw);
    return empCode ? `${empCode} ${name}` : name;
};
const eventLabel = (event) => ({
    change: 'RSO field changed',
    review: 'Review recorded',
    revoke: 'Review reopened',
    legacy_review: 'Historical review note',
}[event.event_kind] || 'Historical event');

function AuditWorkspace({ actor }) {
    const [params, setParams] = useSearchParams();
    const filters = auditFilters(params, businessToday());
    const scope = JSON.stringify(filters);
    const dateError = reportingFilterError(filters);
    const page = Math.max(1, Number.parseInt(params.get('page'), 10) || 1);
    const [historyPages, setHistoryPages] = useState({});
    const draft = useOwnedDraft(auditDraftKey(actor), emptyAuditDraft, sanitizeAuditDraft);
    const form = draft.state.form;
    const setForm = draft.setter('form');
    const [discard, setDiscard] = useState(false);
    const [busyExport, setBusyExport] = useState(false);
    const [exportError, setExportError] = useState('');
    const [draftQ, setDraftQ] = useState(filters.q || '');
    const [draftStatus, setDraftStatus] = useState(filters.status || 'all');
    const [draftFrom, setDraftFrom] = useState(filters.from);
    const [draftTo, setDraftTo] = useState(filters.to);
    const live = useRef(true);
    const exportVersion = useRef(0);
    const ownerScope = useRef(scope);
    const refreshButton = useRef(null);
    ownerScope.current = scope;

    useEffect(() => {
        live.current = true;
        return () => { live.current = false; exportVersion.current += 1; };
    }, []);
    useEffect(() => {
        setHistoryPages({});
        exportVersion.current += 1;
        setBusyExport(false);
        setExportError('');
        setDraftQ(filters.q || '');
        setDraftStatus(filters.status || 'all');
        setDraftFrom(filters.from);
        setDraftTo(filters.to);
    }, [scope, page, filters.q, filters.status, filters.from, filters.to]);

    const query = useApiQuery(
        ['sales', 'rso-audit', 'summary', actor, filters, page],
        async () => validateAuditReport(await salesApi.rsoAuditSummary({
            ...filters, page, perPage: PAGINATION_PAGE_SIZE,
        })),
        { enabled: !dateError, retry: false },
    );
    const data = query.data;
    const invalid = data?.selection?.valid === false;
    const blocked = Boolean(dateError || invalid || query.error || query.backgroundError);
    const setPage = (next) => setParams((previous) => {
        const value = new URLSearchParams(previous);
        if (next > 1) value.set('page', String(next));
        else value.delete('page');
        return value;
    });
    /* An empty result reports 0 pages; page 1 is already in range, so no duplicate history entry is pushed (Back works). */
    useEffect(() => {
        if (data && !query.isFetching && !blocked && page > Math.max(1, data.pages)) setPage(Math.max(1, data.pages));
    }, [data, query.isFetching, page, blocked]); // eslint-disable-line react-hooks/exhaustive-deps

    const apply = (next) => {
        if (reportingFilterError(next)) return false;
        setParams((previous) => writeAuditFilters(previous, next));
        return true;
    };
    const reset = () => apply({ ...reportingRange(), branchCodes: [], q: '', status: 'all' });
    const closeForm = () => {
        if (form?.busy) return;
        if (form?.note) { setDiscard(true); return; }
        setForm(null);
    };
    const openForm = (item, action) => setForm({
        item, action, note: '', busy: false, error: '', conflict: false,
    });
    const invalidate = () => draft.current() && queryClient.invalidateQueries({ queryKey: ['sales', 'rso-audit'] });

    const saveReview = async (event) => {
        event?.preventDefault();
        const captured = draft.read().form;
        if (!captured || captured.conflict) return;
        const ticket = draft.begin('review');
        if (!ticket) return;
        draft.update({ form: { ...captured, error: '' } }, ticket);
        try {
            const method = captured.action === 'revoke'
                ? salesApi.rsoAuditUnmarkReviewed
                : salesApi.rsoAuditMarkReviewed;
            const response = await method(auditReviewBody(captured.item, captured.note));
            validateAuditReview(response, captured.item, captured.action);
            if (!draft.current(ticket)) return;
            const visible = draft.visible();
            draft.reset(ticket);
            invalidate();
            if (visible && draft.visible()) {
                toast.success(captured.action === 'revoke'
                    ? 'Review reopened. Earlier notes remain in history.'
                    : 'Review recorded.');
            }
        } catch (error) {
            draft.update({ form: { ...captured, ...auditReviewSaveError(error) } }, ticket);
        } finally {
            draft.finish(ticket);
        }
    };

    const refreshItem = async () => {
        const captured = draft.read().form;
        if (!captured) return;
        const ticket = draft.begin('refresh');
        if (!ticket) return;
        try {
            const report = await salesApi.rsoAudit({
                from: captured.item.sale_date,
                to: captured.item.sale_date,
                group_id: captured.item.group_id,
                page: 1,
                perPage: PAGINATION_PAGE_SIZE,
            });
            if (!report.item || report.item.group_id !== captured.item.group_id
                || report.item.identity_state !== 'source_verified') {
                throw new Error('The exact audit item could not be refreshed.');
            }
            if (!draft.current(ticket)) return;
            const canUndo = captured.action !== 'revoke' || report.item.net_status === 'reviewed';
            draft.update({
                form: {
                    ...captured,
                    item: report.item,
                    conflict: !canUndo,
                    error: canUndo ? '' : 'This item no longer has a current review to undo.',
                },
            }, ticket);
            invalidate();
        } catch {
            draft.update({ form: { ...captured, error: 'Could not refresh this audit item. Try again.' } }, ticket);
        } finally {
            draft.finish(ticket);
        }
    };

    const exportCsv = async () => {
        if (busyExport || blocked || query.isFetching) return;
        const version = ++exportVersion.current;
        const capturedScope = scope;
        const current = () => live.current && draft.current()
            && version === exportVersion.current && ownerScope.current === capturedScope;
        setBusyExport(true);
        setExportError('');
        try {
            const report = await salesApi.rsoAuditExport(filters);
            const rows = auditExportRows(report, filters);
            if (!current()) return;
            if (!rows.length) {
                setExportError('No audit items match the applied filters.');
                return;
            }
            downloadCsv(
                `sales-rso-audit-${filters.from}-to-${filters.to}.csv`,
                toReportCsv(auditExportMeta(filters), rows, AUDIT_EXPORT_COLUMNS),
            );
            toast.success(`${rows.length} audit items downloaded.`);
        } catch (error) {
            if (current()) setExportError(getApiErrorMessage(error, 'Audit export could not be completed. Try again.'));
        } finally {
            if (current()) setBusyExport(false);
        }
    };

    const head = blocked ? null : data?.head;
    const items = (data?.rows || []).map((item) => {
        const historyPage = historyPages[item.group_id] || 1;
        const status = auditStatusLabel(item.net_status);
        const statusStyle = item.net_status === 'reviewed' ? { color: 'var(--success)' } : undefined;
        return {
            id: item.group_id,
            title: item.invno || auditItemLabel(item),
            meta: (
                <>
                    {`${item.tagid || MISSING.noData} · ${formatDate(item.sale_date)}`}
                    {' · '}
                    <span style={statusStyle}>{status}</span>
                </>
            ),
            figure: countText(item.flips),
            facts: [
                { k: 'Showroom', v: `${item.branch_code || 'Unresolved'} · ${auditBranchLabel(item)}` },
                { k: 'First observed RSO', v: item.item_kind === 'legacy_review' ? 'Not recorded' : rsoText(item.first_old_rso) },
                { k: 'Latest observed RSO', v: item.item_kind === 'legacy_review' ? 'Not recorded' : rsoText(item.last_new_rso) },
                { k: 'Changes', v: countText(item.flips) },
                { k: 'Review', v: item.review_expired ? 'Later change after review' : status },
                {
                    k: 'History page',
                    v: (
                        <HistoryFacts
                            item={item}
                            actor={actor}
                            page={historyPage}
                            onPage={(next) => setHistoryPages((current) => ({ ...current, [item.group_id]: next }))}
                        />
                    ),
                },
            ],
            actions: item.identity_state === 'source_verified' ? (
                <Button
                    label={item.net_status === 'reviewed' ? 'Undo review' : 'Review item'}
                    variant="outline"
                    size="sm"
                    disabled={query.isFetching || blocked}
                    onClick={() => openForm(item, item.net_status === 'reviewed' ? 'revoke' : 'review')}
                />
            ) : (
                <span className="ax-section-sub">Identity unresolved</span>
            ),
        };
    });

    return (
        <Surface className="sales-audit">
            <PageHeader
                title="Audit log"
                subtitle="RSO field observations and retained review history"
                primary={<Button ref={undefined} label="Export CSV" variant="outline" disabled={blocked || query.isFetching || !data || busyExport} onClick={exportCsv} />}
                secondary={<Button label="Reload" variant="ghost" disabled={Boolean(dateError)} onClick={() => query.refetch()} />}
            />

            <Tools
                ariaLabel="Audit filters"
                search={draftQ}
                searchLabel="Search audit"
                searchPlaceholder="Invoice, tag or RSO"
                onSearch={setDraftQ}
                filters={[
                    {
                        type: 'date',
                        key: 'from',
                        label: 'Start date',
                        value: draftFrom,
                        onChange: setDraftFrom,
                    },
                    {
                        type: 'date',
                        key: 'to',
                        label: 'End date',
                        value: draftTo,
                        onChange: setDraftTo,
                    },
                    {
                        type: 'select',
                        key: 'status',
                        label: 'Review status',
                        value: draftStatus,
                        options: AUDIT_STATUSES,
                        onChange: setDraftStatus,
                    },
                ]}
                count={`Status: ${auditStatusLabel(filters.status)}${filters.q ? ` · Search: ${filters.q}` : ''}`}
                actions={(
                    <>
                        <Button
                            label="Apply filters"
                            onClick={() => apply({
                                from: draftFrom,
                                to: draftTo,
                                branchCodes: filters.branchCodes || [],
                                q: draftQ,
                                status: draftStatus,
                            })}
                        />
                        <Button label="Reset" variant="ghost" onClick={reset} />
                    </>
                )}
            />

            {dateError ? <Banner tone="danger" title="Correct the dates" body={dateError.message} /> : null}
            {invalid ? <Banner tone="danger" title="Showroom selection unavailable" body="Reset the filters or choose active showrooms." /> : null}
            {exportError ? <Banner tone="danger" title="Export failed" body={exportError} /> : null}
            {(query.error || query.backgroundError) ? (
                <Banner tone="danger" title="Audit items could not load" body="Try again." />
            ) : null}

            <div className="ax-field-grid">
                <Stat label="Audit items" value={countText(head?.total_groups)} missing={head == null ? MISSING.noData : undefined} caption="Exact source groups and separate history" />
                <Stat label="Identified bills" value={countText(head?.identified_bills)} missing={head == null ? MISSING.noData : undefined} caption="Latest captured showroom / FY / invoice" />
                <Stat label="Unreviewed changes" value={countText(head?.active_count)} missing={head == null ? MISSING.noData : undefined} caption="Latest field differs from first observation" />
                <Stat label="Unresolved history" value={countText(head?.unresolved_count)} missing={head == null ? MISSING.noData : undefined} caption="Source identity was not captured" />
            </div>

            <section className="ax-section" id="sales-audit-items">
                <h2 className="ax-section-title">Audit items</h2>
                <p className="ax-section-sub">Reviews cover the displayed latest change. Later changes reopen the item.</p>
                {!data && query.loading && !dateError ? <SkeletonRows count={5} /> : null}
                {data && !(data.rows || []).length ? (
                    <EmptyState title="No audit items match" body="Try another sale-date range or clear the search." />
                ) : null}
                {items.length ? (
                    <>
                        <RecordList items={items} />
                        <Pager
                            page={page}
                            pages={Math.max(1, data?.pages || 1)}
                            records={data?.total || 0}
                            onGo={setPage}
                        />
                    </>
                ) : null}
            </section>

            <FormDrawer
                open={Boolean(form)}
                title={form?.action === 'revoke' ? 'Undo Review' : 'Review Audit Item'}
                sub={form ? auditItemLabel(form.item) : undefined}
                width="var(--drawer-w-responsive)"
                onClose={closeForm}
                fallbackFocusRef={refreshButton}
                footer={(
                    <>
                        <Button label="Cancel" variant="outline" disabled={form?.busy} onClick={closeForm} />
                        <Button
                            label={form?.action === 'revoke' ? 'Undo review' : 'Save review'}
                            disabled={form?.busy || form?.conflict}
                            onClick={saveReview}
                        />
                    </>
                )}
            >
                {form ? (
                    <form id="sales-audit-review-form" noValidate onSubmit={saveReview}>
                        <p className="ax-section-sub">{`${form.item.branch_code || 'Unresolved'} · ${auditBranchLabel(form.item)}`}</p>
                        <p className="ax-section-sub">{auditStatusLabel(form.item.net_status)}</p>
                        <p>{`First observed: ${rsoText(form.item.first_old_rso)}`}</p>
                        <p>{`Latest observed: ${rsoText(form.item.last_new_rso)}`}</p>
                        <TextField
                            label="Review note (optional)"
                            value={form.note}
                            onChange={(note) => setForm((current) => ({ ...current, note }))}
                            help="Describe what you verified."
                        />
                        {form.error ? <Banner tone="danger" title="Could not save" body={form.error} /> : null}
                        {form.conflict ? <Button label="Refresh item" variant="outline" onClick={refreshItem} /> : null}
                    </form>
                ) : null}
            </FormDrawer>

            <ConfirmDialog
                open={discard}
                title="Discard Review Note?"
                message="Your unsaved note will be cleared. Recorded audit history stays available."
                confirmLabel="Discard note"
                onCancel={() => setDiscard(false)}
                onConfirm={() => { setDiscard(false); setForm(null); }}
                fallbackFocusRef={refreshButton}
            />
        </Surface>
    );
}

function HistoryFacts({ item, actor, page, onPage }) {
    const query = useApiQuery(
        ['sales', 'rso-audit', 'history', actor, item.group_id, page],
        () => salesApi.rsoAudit({
            from: item.sale_date,
            to: item.sale_date,
            group_id: item.group_id,
            page,
            perPage: PAGINATION_PAGE_SIZE,
        }),
        { retry: false },
    );
    const rows = query.data?.rows || [];
    if (query.loading && !query.data) return 'Loading history…';
    if (query.error) return 'History could not be refreshed.';
    if (!rows.length) return 'No history in this view.';
    return (
        <div>
            {rows.map((event) => (
                <div key={event.event_id} style={{ marginBottom: 'var(--space-2)' }}>
                    <strong>{eventLabel(event)}</strong>
                    <div>{fmtTime(event.detected_at)}</div>
                    <div>
                        {event.event_kind === 'change'
                            ? `${rsoText(event.old_rso)} → ${rsoText(event.new_rso)} · ${moneyText(event.before_snapshot?.sales_value)} → ${moneyText(event.after_snapshot?.sales_value)}`
                            : `${event.reviewer_name || 'Reviewer not recorded'} · ${event.note || 'No note recorded'}`}
                    </div>
                </div>
            ))}
            <Pager
                page={query.data?.page || page}
                pages={Math.max(1, query.data?.pages || 1)}
                records={query.data?.total || 0}
                onGo={onPage}
            />
        </div>
    );
}

export const SalesAudit = () => {
    const { user } = useAuth();
    if (!['admin', 'super_admin'].includes(user?.role)) {
        return (
            <Surface>
                <Banner tone="danger" title="Not available for your role" body="Sales Audit is available to administrators." />
            </Surface>
        );
    }
    const actor = JSON.stringify([user.account_type, user.sub ?? user.id, user.role]);
    return <AuditWorkspace key={actor} actor={actor} />;
};

export default SalesAudit;
