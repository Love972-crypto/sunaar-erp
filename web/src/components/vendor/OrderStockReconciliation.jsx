import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { orgApi } from '../../api/org.js';
import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { AppButton, AppDataTable, AppDropdown, AppTextarea } from '../shared/index.js';
import { FormDrawer } from '../ui/FormDrawer.jsx';
import { useClientPager } from '../shared/useClientPager.js';
import { canApproveVendorOrders } from '../../utils/permissions.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { prettyDate } from '../../utils/numberFormat.js';
import '../../styles/norm-procurement.css';

const readTags = (value) => String(value || '').split(/[\s,;]+/).map((tag) => tag.trim()).filter(Boolean);

/* Stock receipt is evidence-based: every ordered piece needs a unique tag.
   The server verifies current branch stock and acquisition timing before
   releasing any open-order allowance. */
export const OrderStockReconciliation = ({ order, onSaved }) => {
    const { user } = useAuth();
    const [mode, setMode] = useState(null);
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);
    const [error, setError] = useState('');
    const [tagDrafts, setTagDrafts] = useState({});
    const [remarks, setRemarks] = useState('');
    const [branchId, setBranchId] = useState('');
    const [branches, setBranches] = useState([]);
    const [branchesBusy, setBranchesBusy] = useState(false);
    const [branchError, setBranchError] = useState('');
    const [branchRetry, setBranchRetry] = useState(0);
    const [reason, setReason] = useState('');
    const pager = useClientPager(order.items || []);
    const isAdmin = ['super_admin', 'admin'].includes(user?.role);
    const canAssign = isAdmin && !order.branch_id;
    const verified = !!order.stock_receipt_verified_at;
    const canVerify = canApproveVendorOrders(user) && order.status === 'completed' && !!order.branch_id && !verified;
    const receiptItems = useMemo(() => (order.items || []).map((item) => ({
        order_item_id: item.id,
        tag_ids: readTags(tagDrafts[item.id]),
    })), [order.items, tagDrafts]);
    const allTags = receiptItems.flatMap((item) => item.tag_ids);
    const uniqueTags = new Set(allTags.map((tag) => tag.toUpperCase()));
    const hasDuplicate = uniqueTags.size !== allTags.length;
    const totalPcs = (order.items || []).reduce((sum, item) => sum + Number(item.quantity || 0), 0);
    const complete = !!order.items?.length && !hasDuplicate && receiptItems.every((receipt, index) => (
        receipt.tag_ids.length === Number(order.items[index].quantity)
    ));

    useEffect(() => {
        setMode(null); setTagDrafts({}); setRemarks(''); setReason(''); setError(''); setBranchId('');
    }, [order.id]);

    useEffect(() => {
        if (mode !== 'branch') return;
        let cancelled = false;
        setBranchesBusy(true); setBranchError('');
        orgApi.branchesLookup().then((rows) => {
            if (!cancelled) setBranches((rows || []).filter((branch) => branch.is_active !== false));
        }).catch(() => {
            if (!cancelled) setBranchError('Could not load active showrooms. Retry to select the receiving branch.');
        }).finally(() => { if (!cancelled) setBranchesBusy(false); });
        return () => { cancelled = true; };
    }, [mode, branchRetry]);

    const close = () => { if (!inFlight.current) setMode(null); };
    const open = (next) => { setError(''); setMode(next); pager.setPage(1); };
    const submit = async () => {
        if (inFlight.current) return;
        if (mode === 'receipt' && (!canVerify || !complete)) {
            setError('Enter one unique stock tag for every ordered piece before verifying.');
            return;
        }
        if (mode === 'branch' && (!canAssign || !branches.some((branch) => String(branch.id) === String(branchId)) || !reason.trim())) {
            setError('Select an active showroom and explain the branch assignment.');
            return;
        }
        inFlight.current = true; setBusy(true); setError('');
        try {
            const response = mode === 'receipt'
                ? await vendorOrderApi.verifyStockReceipt(order.id, { items: receiptItems, remarks: remarks.trim() || null })
                : await vendorOrderApi.assignBranch(order.id, { branch_id: branchId, reason: reason.trim() });
            onSaved?.(response.data);
            toast.success(mode === 'receipt' ? 'Stock receipt verified against showroom tags.' : 'Order branch assigned.');
            setMode(null);
        } catch (err) {
            setError(getApiErrorMessage(err, 'Could not save this stock reconciliation. Your entered details are kept; try again.'));
        } finally { inFlight.current = false; setBusy(false); }
    };

    const tagField = (item) => {
        const count = readTags(tagDrafts[item.id]).length;
        return <AppTextarea label={`Stock tags for ${item.product_name || item.name || item.vendor_tag_id || `item ${item.id}`}`}
            value={tagDrafts[item.id] || ''} required rows={3} disabled={busy}
            onChange={(value) => { setTagDrafts((previous) => ({ ...previous, [item.id]: value })); setError(''); }}
            placeholder="Scan or paste one stock tag per line"
            hint={`${count} of ${Number(item.quantity).toLocaleString('en-IN')} required tags entered`}
            error={count > Number(item.quantity) ? 'Too many tags for this order line' : undefined} />;
    };
    const columns = [
        { key: 'product', label: 'Order item', render: (item) => <><strong>{item.product_name || item.name}</strong><span className="norm-receipt-meta">{item.vendor_tag_id || item.product_id}</span></> },
        { key: 'quantity', label: 'Pieces', render: (item) => Number(item.quantity).toLocaleString('en-IN') },
        { key: 'tags', label: 'Received stock tags', render: tagField },
    ];

    if (user?.role === 'vendor') return null;
    return <>
        <section className="norm-context-banner" aria-label="Order stock receipt">
            <div className="norm-context-banner__head">
                <div>
                    <strong>{verified ? 'Stock Receipt Verified' : !order.branch_id ? 'Order Showroom Required' : 'Stock Receipt'}</strong>
                    <p>{verified ? `Verified ${prettyDate(order.stock_receipt_verified_at)}. This receipt is backed by showroom stock tags.`
                        : !order.branch_id ? 'Assign the receiving showroom before checking norms or releasing this order from committed stock.'
                            : 'Completed orders remain in committed stock until every piece is verified against showroom stock tags.'}</p>
                </div>
                {canAssign && <AppButton variant="secondary" onClick={() => open('branch')}>Assign order showroom</AppButton>}
                {canVerify && <AppButton variant="primary" onClick={() => open('receipt')}>Verify stock receipt</AppButton>}
            </div>
        </section>
        <FormDrawer open={mode === 'receipt'} onClose={close} title={`Verify Stock Receipt · ${order.order_no}`}
            sub={`${order.branch_code || 'Showroom'} · ${totalPcs.toLocaleString('en-IN')} pieces · Full receipt required`}
            width="var(--table-min)"
            footer={<><AppButton variant="secondary" onClick={close} disabled={busy}>Close</AppButton><AppButton variant="primary" loading={busy} disabled={!complete || !canVerify} onClick={submit}>Verify {totalPcs.toLocaleString('en-IN')} received pieces</AppButton></>}>
            <p className="norm-workflow-note">Enter one showroom stock tag per piece. Verification checks the product, current branch snapshot and receipt timing. Existing stock and reused tags cannot release this order.</p>
            <AppDataTable className="norm-receipt-table" caption="Order stock receipt evidence" rows={pager.pageRows} columns={columns} getRowId={(item) => item.id}
                minRows={1} emptyTitle="No order items" emptyMessage="A stock receipt requires order item lines."
                pagination={{ page: pager.page, pageCount: pager.pages, totalRecords: pager.filteredTotal, onChange: pager.setPage, disabled: busy }}
                mobileCard={(item) => ({ title: item.product_name || item.name, meta: `${item.quantity} pieces · ${item.vendor_tag_id || ''}`, actions: tagField(item) })} />
            {hasDuplicate && <p role="alert" className="norm-receipt-error">Each stock tag can appear only once across the entire order.</p>}
            <AppTextarea label="Receipt remarks" value={remarks} onChange={setRemarks} disabled={busy} rows={2} hint="Optional context retained with the stock receipt" />
            {error && mode === 'receipt' && <p role="alert" className="norm-receipt-error">{error}</p>}
        </FormDrawer>
        <FormDrawer open={mode === 'branch'} onClose={close} title={`Assign Order Showroom · ${order.order_no}`}
            sub="Set the receiving showroom for this existing order."
            footer={<><AppButton variant="secondary" onClick={close} disabled={busy}>Close</AppButton><AppButton variant="primary" loading={busy} disabled={!branchId || !reason.trim() || branchesBusy || !!branchError} onClick={submit}>Assign showroom</AppButton></>}>
            <AppDropdown label="Receiving showroom" required value={branchId} onChange={setBranchId} disabled={busy || branchesBusy}
                options={branches.map((branch) => ({ value: String(branch.id), label: `${branch.code} - ${branch.name}` }))}
                placeholder={branchesBusy ? 'Loading showrooms…' : 'Select showroom'} />
            {branchError && <p role="alert" className="norm-receipt-error">{branchError} <AppButton variant="secondary" onClick={() => setBranchRetry((value) => value + 1)}>Retry</AppButton></p>}
            <AppTextarea label="Assignment reason" required value={reason} onChange={setReason} disabled={busy} rows={3}
                hint="Explain which showroom requested or received this order; the reason is kept in its audit history" />
            {error && mode === 'branch' && <p role="alert" className="norm-receipt-error">{error}</p>}
        </FormDrawer>
    </>;
};
