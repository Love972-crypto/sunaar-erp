import { AppButton, AppDataTable, KpiCard, ResponsiveGrid, SectionCard } from '../../../components/shared/index.js';
import { useClientPager } from '../../../components/shared/useClientPager.js';
import { fullN, prettyDate } from '../../../utils/numberFormat.js';
import { useLocation } from 'react-router-dom';

const compactMoney = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', notation: 'compact', maximumFractionDigits: 2 });
const exactMoney = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fullRs = (value) => exactMoney.format(Number(value));
const money = (value, full = false) => value == null ? 'Not available' : full ? fullRs(value) : compactMoney.format(Number(value));
const count = (value) => value == null ? 'Not available' : fullN(value);
const date = (value) => value ? prettyDate(value) : 'Not set';
const textStatus = (value) => String(value || 'Not set').replaceAll('_', ' ');

function Facts({ items }) {
    return <ResponsiveGrid mobile={1} tablet={2} desktop={4}>
        {items.map(([label, value]) => <div className="customer360-fact" key={label}><span>{label}</span><strong>{value}</strong></div>)}
    </ResponsiveGrid>;
}

const OPPORTUNITY_OMISSIONS = {
    rollout_not_configured: 'A calling rollout date is not configured.',
    before_rollout: 'The source event is earlier than the configured rollout.',
    already_tracked: 'The source event already has a call record.',
    reason_disabled: 'A calling reason is disabled.',
    contact_stopped: 'Customer contact is stopped.',
    wrong_number: 'The recorded number is not valid for calling.',
    do_not_call: 'Customer contact is stopped.',
    contact_cooldown: 'A recent contact is within the configured cooldown.',
    source_identity_mismatch: 'A source could not be matched to this customer.',
    source_preopening: 'A source predates the showroom’s trading start.',
    financial_coverage_incomplete: 'Purchase source coverage is incomplete.',
    kitty_coverage_incomplete: 'Kitty source coverage is incomplete.',
    account_not_current: 'An account is retained history, not a current snapshot.',
    account_closed: 'An account has closed.',
    no_verified_open_account: 'No verified open account supports this reason.',
    no_actionable_scheme_task: 'No eligible existing scheme call is available.',
    resolved_call: 'An existing scheme call is already resolved.',
    outside_window: 'A source is outside the configured calling window.',
    leap_day_requires_leap_year: 'A leap-day occasion is not due this year.',
    invalid_source_date: 'A source date is invalid or unavailable.',
    superseded_callback: 'A newer callback supersedes this source event.',
    conflicting_source_rows: 'Source rows conflict and need verification.',
    task_cycle_outside_trading_history: 'The call cycle is outside verified showroom trading history.',
    invalid_contact_preference_date: 'A contact preference date needs verification.',
    no_verified_last_purchase: 'The last qualifying purchase is not verified.',
    no_retained_purchase: 'No qualifying purchase is retained in the available history.',
    unverified_bill_amounts: 'Bill amounts are not verified for this calling reason.',
    cancelled_bill: 'The source bill was cancelled.',
    branch_not_trading: 'The showroom is registered but not trading.',
    branch_not_yet_open: 'The calling date is before the showroom opens.',
    customer_source_unavailable: 'The customer source could not be verified.',
};

function opportunityAction(row) {
    const action = row.action;
    if (!action || typeof action.href !== 'string' || typeof action.label !== 'string' || !action.label.trim()
        || !action.href.startsWith('/') || action.href.startsWith('//')) return null;
    try {
        const target = new URL(action.href, 'https://sunaar.invalid');
        if (target.origin !== 'https://sunaar.invalid') return null;
        const scheme = action.kind === 'scheme_call' && target.pathname === '/crm/scheme-calling' && target.searchParams.get('taskId');
        const occasion = action.kind === 'celebration' && target.pathname === '/crm/celebrations'
            && target.searchParams.get('branchId') && target.searchParams.get('custId');
        return scheme || occasion ? { ...action, href: `${target.pathname}${target.search}` } : null;
    } catch { return null; }
}

/* Reasons whose authoritative editor is an existing register. Generic call
   logging must never be offered for these — it would create a second record
   of the same conversation. Mirrors SOURCE_OWNED_REASONS on the server. */
const SOURCE_OWNED_REASONS = ['occasion', 'kitty_collection', 'callback'];

function CustomerCallOpportunities({ opportunities, onLogCall, preparingKey }) {
    const location = useLocation();
    const available = opportunities?.mode === 'suggestions' && Array.isArray(opportunities.items);
    const items = available ? opportunities.items : [];
    const pager = useClientPager(items);
    const omissions = Array.isArray(opportunities?.omissions) ? opportunities.omissions : [];
    const warnings = Array.isArray(opportunities?.source_warnings) ? opportunities.source_warnings : [];
    const omissionMessages = [...new Set(omissions.map((item) => OPPORTUNITY_OMISSIONS[item.code]
        || 'A calling reason could not be assessed from available records.'))];
    const when = (row) => `${row.state === 'overdue' ? 'Overdue · ' : ''}${date(row.due_date)}`;
    const actionCell = (row) => {
        const action = opportunityAction(row);
        if (action) {
            const returnState = { from: location.pathname, customerView: 'overview', customerReturnState: location.state,
                ...(action.kind === 'celebration' ? { customerReturnTo: location.state?.from } : {}) };
            return <AppButton variant="secondary" size="sm" to={action.href} state={returnState}>{action.label}</AppButton>;
        }
        /* No exact source record to open. A generic reason can still be logged
           against a real task; a source-owned reason must not be, or the same
           conversation would exist twice. */
        if (onLogCall && !SOURCE_OWNED_REASONS.includes(row.reason)) {
            return <AppButton variant="secondary" size="sm"
                loading={preparingKey === row.key} disabled={Boolean(preparingKey)}
                onClick={() => onLogCall(row)}>Log call</AppButton>;
        }
        return <span className="customer360-call-pending">Opens in its own calling register</span>;
    };
    return <SectionCard id="customer360-call-opportunities" title="Call Opportunities"
        sub={available && opportunities.as_of ? `Suggestions as of ${date(opportunities.as_of)}` : available ? 'Suggestions from available source records' : 'Source check unavailable'}>
        <div className="customer360-opportunities">
            <p className="customer360-note">Suggested reasons are not assigned call tasks. Available actions open the existing calling register.</p>
            {items.some((row) => row.reason === 'kitty_collection') && <p className="customer360-note">Collection suggestions use installment estimates. Paid and outstanding receipt balances are not verified here.</p>}
            {warnings.length > 0 && <ul className="customer360-notices" aria-label="Call suggestion source warnings">
                {warnings.filter((warning) => typeof warning.message === 'string').map((warning, index) => <li key={`${warning.code || 'warning'}-${index}`}>{warning.message}</li>)}
            </ul>}
            <AppDataTable className="customer360-opportunity-table" caption="Customer call opportunities"
                rows={pager.pageRows} getRowId={(row) => row.key}
                columns={[
                    { key: 'label', header: 'Suggested reason', render: (row) => <strong>{row.label}</strong> },
                    { key: 'source', header: 'Source and context', render: (row) => <div className="customer360-cell"><strong>{row.source_label || 'Source details unavailable'}</strong>{row.context?.summary && <small>{row.context.summary}</small>}</div> },
                    { key: 'due_date', header: 'When', render: when },
                    { key: 'action', header: 'Available action', render: actionCell },
                ]}
                mobileCard={(row) => ({ title: row.label, meta: row.source_label || 'Source details unavailable', fields: [
                    { key: 'context', label: 'Context', value: row.context?.summary || 'No additional source context' },
                    { key: 'when', label: 'When', value: when(row) },
                ], actions: actionCell(row) })}
                renderExpandedRow={(row) => <Facts items={[
                    ['Source', row.source_label || 'Source details unavailable'],
                    ['Context', row.context?.summary || 'No additional source context'],
                    ['Source event', date(row.event_date)], ['Suggested date', when(row)],
                    ['Calling window ends', date(row.window_end)],
                ]} />}
                expandLabel={(row) => `${row.label} source details`}
                emptyTitle={available ? 'No call suggestions from available records' : 'Call opportunities unavailable'}
                emptyMessage={available ? 'Suggestions depend on available source dates, coverage and enabled calling rules.' : 'Refresh the customer profile to check available call suggestions.'}
                pagination={{ page: pager.page, pageCount: items.length ? pager.pages : 0, totalRecords: items.length,
                    onChange: pager.setPage, ariaLabel: 'Call opportunities pagination' }} />
            {omissions.length > 0 && <div className="customer360-opportunity-omissions" role="status">
                <p className="customer360-note">{fullN(omissions.length)} source checks did not produce a suggestion:</p>
                <ul className="customer360-notices">{omissionMessages.map((message) => <li key={message}>{message}</li>)}</ul>
            </div>}
        </div>
    </SectionCard>;
}

export function CustomerKittyAccounts({ kitty }) {
    const location = useLocation();
    const accounts = kitty?.accounts || [];
    const pager = useClientPager(accounts);
    const summary = kitty?.summary || {};
    const accountStatus = (row) => row.account_close_date ? 'Closed' : row.is_actionable && row.seen_now ? 'Active' : row.seen_now ? textStatus(row.maturity_type || row.group_status) : 'Retained history';
    return <div className="customer360-sections">
        <ResponsiveGrid mobile={2} tablet={2} desktop={4}>
            <KpiCard accent="neutral" label="Kitty accounts" value={count(summary.total_accounts)} sub="Retained account lifecycles" />
            <KpiCard accent="neutral" label="Active accounts" value={count(summary.active_accounts)} sub="Current open accounts" />
            <KpiCard accent="neutral" label="Pending installments" value={count(summary.pending_installments)} sub="Across current active accounts" />
            <KpiCard accent="neutral" label="Estimated installments due" value={money(summary.estimated_due_amount)} title={money(summary.estimated_due_amount, true)} sub="Pending count × installment amount" />
        </ResponsiveGrid>
        <p className="customer360-note" role="status">{kitty?.coverage?.last_synced_at ? `Account source checked ${new Date(kitty.coverage.last_synced_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}. ` : 'Account source freshness is not available. '}Receipt-level paid amounts are not available with verified customer links. The estimate excludes unrecorded charges, adjustments and refunds.</p>
        <AppDataTable
            caption="Customer kitty accounts" rows={pager.pageRows} getRowId={(row) => row.source_record_key}
            columns={[
                { key: 'scheme_account_no', header: 'Account', render: (row) => <div className="customer360-cell"><strong>{row.scheme_account_no}</strong><small>{row.scheme_group_id}</small></div> },
                { key: 'scheme_type', header: 'Scheme', render: (row) => row.scheme_type || 'Not set' },
                { key: 'branch_code', header: 'Showroom' },
                { key: 'installment_amount', header: 'Installment', align: 'right', render: (row) => <span title={money(row.installment_amount, true)}>{money(row.installment_amount)}</span> },
                { key: 'paid_installments', header: 'Paid / Total', render: (row) => `${count(row.paid_installments)} / ${count(row.total_installments)}` },
                { key: 'pending_installments', header: 'Pending', align: 'right', render: (row) => count(row.pending_installments) },
                { key: 'draw_date', header: 'Next draw', render: (row) => date(row.draw_date) },
                { key: 'status', header: 'Status', render: accountStatus },
            ]}
            mobileCard={(row) => ({ title: `${row.scheme_type || 'Kitty'} · ${row.scheme_account_no}`, meta: `${row.branch_code || 'Showroom not set'} · ${accountStatus(row)}`, fields: [
                { key: 'amount', label: 'Installment', value: money(row.installment_amount, true) },
                { key: 'paid', label: 'Paid / Total', value: `${count(row.paid_installments)} / ${count(row.total_installments)}` },
                { key: 'pending', label: 'Pending installments', value: count(row.pending_installments) },
                { key: 'draw', label: 'Next draw', value: date(row.draw_date) },
            ] })}
            renderExpandedRow={(row) => <div className="customer360-detail"><Facts items={[
                ['Group / Account', `${row.scheme_group_id} / ${row.scheme_account_no}`],
                ['Enrolled', date(row.enrollment_date)], ['Maturity date', date(row.maturity_date)],
                ['Closed', date(row.account_close_date)], ['RSO', row.rso_name || 'Not set'],
                ['Scheme amount', money(row.scheme_amount, true)], ['Installment', money(row.installment_amount, true)],
                ['Maturity amount', money(row.maturity_amount, true)], ['Last payment', date(row.last_payment_date)],
                ['Draw number', row.draw_no == null ? 'Not set' : count(row.draw_no)],
                ['Draw status', textStatus(row.draw_status)], ['Account status', accountStatus(row)],
                ['Call status', row.current_call_task_id ? textStatus(row.current_call_status) : 'No current calling task'],
                ['Call follow-up', row.current_follow_up_date ? date(row.current_follow_up_date) : 'None scheduled'],
            ]} />{row.current_call_task_id && <AppButton variant="secondary"
                to={`/crm/scheme-calling?taskId=${encodeURIComponent(row.current_call_task_id)}`}
                state={{ from: location.pathname, customerView: 'kitty', customerReturnState: location.state }}>
                {row.call_editable ? 'Record scheme call' : 'View scheme call'}
            </AppButton>}</div>}
            expandLabel={(row) => `account ${row.scheme_account_no} details`}
            emptyTitle={kitty?.coverage?.state === 'missing' ? 'Account source unavailable' : 'No linked kitty accounts'}
            emptyMessage="Accounts appear here when the scheme source matches this showroom and customer ID."
            pagination={{ page: pager.page, pageCount: accounts.length ? pager.pages : 0, totalRecords: accounts.length, onChange: pager.setPage, ariaLabel: 'Kitty accounts pagination' }}
        />
    </div>;
}

export function CustomerActivity({ activity = [] }) {
    const location = useLocation();
    const pager = useClientPager(activity);
    const when = (value) => value ? new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : 'Not recorded';
    const callLink = (row) => row.kind === 'scheme_call' && row.task_id ? <AppButton variant="secondary" size="sm"
        to={`/crm/scheme-calling?taskId=${encodeURIComponent(row.task_id)}`}
        state={{ from: location.pathname, customerView: 'activity', customerReturnState: location.state }}>
        View call record
    </AppButton> : null;
    return <AppDataTable caption="Customer call and celebration history" rows={pager.pageRows} getRowId={(row) => row.id}
        columns={[
            { key: 'occurred_at', header: 'When', render: (row) => when(row.occurred_at) },
            { key: 'label', header: 'Reason' },
            { key: 'status', header: 'Outcome', render: (row) => textStatus(row.status) },
            { key: 'remark', header: 'Remark', render: (row) => <span className="customer360-remark">{row.remark || 'No remark'}</span> },
            { key: 'actor_name', header: 'Updated by', render: (row) => row.actor_name || 'Not recorded' },
            { key: 'follow_up_date', header: 'Follow-up', render: (row) => row.follow_up_date ? date(row.follow_up_date) : 'None scheduled' },
            { key: 'record', header: 'Record', render: (row) => callLink(row) || '—' },
        ]}
        mobileCard={(row) => ({ title: row.label, meta: `${when(row.occurred_at)} · ${textStatus(row.status)}`, fields: [
            { key: 'remark', label: 'Remark', value: row.remark || 'No remark' },
            { key: 'actor', label: 'Updated by', value: row.actor_name || 'Not recorded' },
            { key: 'followup', label: 'Follow-up', value: row.follow_up_date ? date(row.follow_up_date) : 'None scheduled' },
            ...(row.kind === 'scheme_call' && row.task_id ? [{ key: 'record', label: 'Call record', value: callLink(row) }] : []),
        ] })}
        emptyTitle="No recorded calls or celebrations"
        emptyMessage="Existing scheme calls and saved occasion updates will appear here."
        pagination={{ page: pager.page, pageCount: activity.length ? pager.pages : 0, totalRecords: activity.length, onChange: pager.setPage, ariaLabel: 'Customer activity pagination' }}
    />;
}

const grams = (value) => (value == null ? 'Not available' : `${fullN(value, 3)} g`);
const carats = (value) => (value == null ? 'Not available' : `${fullN(value, 3)} ct`);

/**
 * Jewellery quantity, weight/carat and payment-method mix for the customer.
 * Sold and returned are shown side by side and never netted into one number;
 * an unreported measure reads "Not available", never zero.
 */
function CustomerItemsAndPayments({ items, paymentMix }) {
    const unavailable = !items && !paymentMix;
    const missingNote = (missing) => (Number(missing) > 0
        ? `${fullN(missing)} line(s) carried no measure` : null);
    return <SectionCard id="customer360-items" title="Quantity, Weight and Payment Mix"
        sub={unavailable ? 'Withheld while purchase coverage is incomplete' : 'From the sale lines and bills linked to this customer'}
        defaultOpen={!unavailable}>
        {unavailable ? (
            <p className="customer360-note">
                Purchase coverage for this showroom is incomplete, so quantity, weight and payment mix are withheld.
                This is not a claim that the customer bought nothing.
            </p>
        ) : <>
            <Facts items={[
                ['Pieces bought', items?.gross_pieces == null ? 'Not available' : count(items.gross_pieces)],
                ['Pieces returned', items?.return_pieces == null ? 'Not available' : count(items.return_pieces)],
                ['Gross weight bought', grams(items?.gross_weight)],
                ['Gross weight returned', grams(items?.return_weight)],
                ['Net weight bought', grams(items?.gross_net_weight)],
                ['Net weight returned', grams(items?.return_net_weight)],
                ['Diamond carat bought', carats(items?.gross_diamond_weight)],
                ['Diamond carat returned', carats(items?.return_diamond_weight)],
            ]} />
            {(missingNote(items?.gross_weight_missing_lines) || missingNote(items?.diamond_weight_missing_lines)) && (
                <ul className="customer360-notices" aria-label="Weight coverage notes">
                    {missingNote(items?.gross_weight_missing_lines) && <li>Gross weight: {missingNote(items.gross_weight_missing_lines)}.</li>}
                    {missingNote(items?.net_weight_missing_lines) && <li>Net weight: {missingNote(items.net_weight_missing_lines)}.</li>}
                    {missingNote(items?.diamond_weight_missing_lines) && <li>Diamond carat: {missingNote(items.diamond_weight_missing_lines)}.</li>}
                </ul>
            )}
            <p className="customer360-note">
                Payment mix is the source invoice-side split across this customer&rsquo;s bills. It is not a receipt or a collection total,
                and a mode no bill reported is shown as not available rather than zero.
            </p>
            <Facts items={(paymentMix || []).map((mode) => [
                mode.label,
                mode.amount == null
                    ? 'Not available'
                    : <span title={`${fullRs(mode.amount)} · reported by ${fullN(mode.reported_bills)} bill(s)`}>{money(mode.amount)}</span>,
            ])} />
        </>}
    </SectionCard>;
}

export function CustomerOverview({ data, onLogCall, preparingKey, callRecords }) {
    const location = useLocation();
    const orders = data.related_records?.orders || [];
    const orderPager = useClientPager(orders);
    const celebrationYear = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(new Date());
    return <div className="customer360-sections">
        <CustomerCallOpportunities opportunities={data.call_opportunities}
            onLogCall={onLogCall} preparingKey={preparingKey} />
        {callRecords}
        <CustomerItemsAndPayments items={data.item_summary} paymentMix={data.payment_mix} />
        <SectionCard id="customer360-dates" title="Relationship Details">
            <Facts items={[
                ['Birthday', date(data.occasions?.birthday)], ['Anniversary', date(data.occasions?.anniversary)],
                ['Registered', date(data.identity?.created_date)], ['First recorded purchase', date(data.lifetime?.first_purchase)],
                ['Last recorded purchase', date(data.lifetime?.last_purchase)], ['Address', data.identity?.address || 'Not set'],
                ['Marital status', data.identity?.marital_status || 'Not set'], ['GST number', data.identity?.gst_no || 'Not set'],
            ]} />
            {(data.occasions?.birthday || data.occasions?.anniversary) && <AppButton variant="secondary"
                to={`/crm/celebrations?branchId=${data.identity.branch_id}&custId=${encodeURIComponent(data.identity.customer_id)}&from=${celebrationYear}-01-01&to=${celebrationYear}-12-31`}
                state={{ from: location.pathname, customerView: 'overview', customerReturnTo: location.state?.from }}>
                Birthday / Anniversary Calls
            </AppButton>}
        </SectionCard>
        <SectionCard id="customer360-source" title="Data Coverage">
            <p className="customer360-note">Purchase totals cover available linked history. Kitty deposits are separate from jewellery sales.</p>
            {data.source_quality?.warnings?.length > 0 && <ul className="customer360-notices">{data.source_quality.warnings.map((warning) => <li key={warning.code}>{warning.message}</li>)}</ul>}
        </SectionCard>
        <SectionCard id="customer360-orders" title="Linked Orders" defaultOpen={orders.length > 0}>
            <AppDataTable caption="Customer orders" rows={orderPager.pageRows} getRowId={(row) => row.id}
                columns={[
                    { key: 'order_no', header: 'Order' }, { key: 'product_name', header: 'Product' },
                    { key: 'order_date', header: 'Ordered', render: (row) => date(row.order_date) },
                    { key: 'delivery_date', header: 'Delivery', render: (row) => date(row.delivery_date) },
                    { key: 'status', header: 'Status', render: (row) => textStatus(row.status) },
                ]}
                mobileCard={(row) => ({ title: `Order ${row.order_no}`, meta: textStatus(row.status), fields: [
                    { key: 'product', label: 'Product', value: row.product_name || 'Not set' },
                    { key: 'delivery', label: 'Delivery', value: date(row.delivery_date) },
                ] })}
                emptyTitle="No verified order links" emptyMessage="Orders are shown only when the source customer and showroom IDs match."
                pagination={{ page: orderPager.page, pageCount: orders.length ? orderPager.pages : 0, totalRecords: orders.length, onChange: orderPager.setPage, ariaLabel: 'Customer orders pagination' }}
            />
        </SectionCard>
    </div>;
}
