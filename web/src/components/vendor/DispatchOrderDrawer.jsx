/* DispatchOrderDrawer — the vendor's "Mark dispatched" step (owner decision,
 * seventh batch: a Dispatched step with a dispatch date and reference).
 *
 * The owning vendor records when the pieces left and under which reference;
 * inventory or admin may record it on the vendor's behalf. Whoever opens this
 * form got the button from the server's allowed_actions ('vendor_dispatch'),
 * never from a local role or status rule, and the server re-checks all of it:
 * the transition, the reference (3 to 200 characters), the time (never in the
 * future, never before the vendor's confirmation) and the remarks (at most
 * 1000 characters). Its 422 messages are shown against the field they are
 * about; a 403 or 409 means the order moved on, so the owner re-reads it.
 *
 * The time is business time: the field reads and writes IST whatever the
 * browser's timezone. Left at its default it is sent as null and the server
 * stamps the moment it records the dispatch.
 *
 * Dispatched pieces stay an incoming commitment until a receipt is verified
 * in stock, so a dispatch refreshes the order lists and the norm allowance
 * views (in-transit pieces appear in the norm order drawer).
 *
 * Shared by VendorOrderDetail and OrderPeekDrawer so the two screens cannot
 * drift. Closing with typed values goes through the FormDrawer isDirty guard,
 * never a native browser confirm.
 */
import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';

import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { queryClient, invalidateOrderCapacityViews } from '../../api/queryClient.js';
import { FormDrawer } from '../ui/FormDrawer.jsx';
import { AppButton, AppInput, AppTextarea } from '../shared/index.js';
import { IconTruck } from '../ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

const REFERENCE_MIN = 3;
const REFERENCE_MAX = 200;
const REMARKS_MAX = 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

const REFERENCE_MESSAGE = 'Enter the dispatch reference (3 to 200 characters), such as the courier or challan number.';
const FUTURE_MESSAGE = 'The dispatch time cannot be later than now.';

/* The server's 422 codes, each shown against its own field. */
const FIELD_FOR_CODE = {
    DISPATCH_REFERENCE_REQUIRED: 'reference',
    DISPATCH_DATE_INVALID: 'at',
    DISPATCH_BEFORE_CONFIRMATION: 'at',
    DISPATCH_REMARKS_TOO_LONG: 'remarks',
};

const IST_LABEL = new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
});

/* 'YYYY-MM-DDTHH:mm' on the IST wall clock, for a datetime-local field. */
export const toIstInputValue = (date) => new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 16);

/* An IST wall-clock field value back to an instant; null when unreadable. */
export const fromIstInputValue = (value) => {
    const text = String(value || '').trim();
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2})?$/.exec(text);
    if (!match) return null;
    const parsed = new Date(`${match[1]}${match[2] || ':00'}+05:30`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const validInstant = (value) => {
    if (!value) return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const blankDraft = () => {
    const at = toIstInputValue(new Date());
    return { reference: '', at, initialAt: at, remarks: '' };
};

export const DispatchOrderDrawer = ({ open, order, isVendor, onClose, onDispatched, onStale }) => {
    const [draft, setDraft] = useState(blankDraft);
    const [errors, setErrors] = useState({});
    const [busy, setBusy] = useState(false);
    const saving = useRef(false);
    const referenceRef = useRef(null);

    /* Every opening starts clean, with "now" as the default time. */
    useEffect(() => {
        if (!open) return;
        setDraft(blankDraft());
        setErrors({});
    }, [open, order?.id]);

    /* The server measures "before the confirmation" from confirmed_at, or
       sent_at for an order confirmed before that column existed. */
    const earliest = validInstant(order?.confirmed_at) || validInstant(order?.sent_at);
    const earliestMin = earliest ? toIstInputValue(new Date(Math.ceil(earliest.getTime() / MINUTE_MS) * MINUTE_MS)) : undefined;
    const atChanged = draft.at !== draft.initialAt;
    const dirty = Boolean(draft.reference.trim() || draft.remarks.trim() || atChanged);

    const update = (field, value) => {
        setDraft((current) => ({ ...current, [field]: value }));
        setErrors((current) => (current[field] || current.form ? { ...current, [field]: undefined, form: undefined } : current));
    };

    const validate = () => {
        const problems = {};
        const reference = draft.reference.trim();
        if (reference.length < REFERENCE_MIN || reference.length > REFERENCE_MAX) problems.reference = REFERENCE_MESSAGE;
        if (atChanged) {
            const at = fromIstInputValue(draft.at);
            if (!at) problems.at = 'Enter the dispatch date and time, or leave the default to record now.';
            else if (at.getTime() > Date.now() + MINUTE_MS) problems.at = FUTURE_MESSAGE;
            else if (earliest && at.getTime() < earliest.getTime()) {
                problems.at = `The dispatch time cannot be before the vendor confirmed the order (${IST_LABEL.format(earliest)} IST).`;
            }
        }
        if (draft.remarks.trim().length > REMARKS_MAX) problems.remarks = 'Remarks cannot exceed 1000 characters.';
        return problems;
    };

    const submit = async () => {
        if (saving.current || !order?.id) return;
        const problems = validate();
        if (Object.keys(problems).length) {
            setErrors(problems);
            if (problems.reference) referenceRef.current?.focus();
            return;
        }
        const remarks = draft.remarks.trim();
        const body = {
            dispatch_reference: draft.reference.trim(),
            dispatched_at: atChanged ? fromIstInputValue(draft.at).toISOString() : null,
            remarks: remarks || null,
        };
        saving.current = true;
        setBusy(true);
        setErrors({});
        try {
            const response = isVendor
                ? await vendorOrderApi.dispatchMine(order.id, body)
                : await vendorOrderApi.dispatch(order.id, body);
            toast.success(`Order ${order.order_no || ''} marked dispatched.`.replace(/\s+/g, ' '));
            queryClient.invalidateQueries({ queryKey: ['vendors', 'orders'] });
            queryClient.invalidateQueries({ queryKey: ['vendors', 'order-stats'] });
            queryClient.invalidateQueries({ queryKey: ['vendors', 'order-analytics'] });
            invalidateOrderCapacityViews();
            onDispatched?.(response?.data ?? null);
        } catch (err) {
            const status = err?.response?.status;
            const code = err?.response?.data?.code;
            const message = getApiErrorMessage(err, 'The dispatch was not recorded. Check the details and try again.');
            if (status === 422 && FIELD_FOR_CODE[code]) {
                setErrors({ [FIELD_FOR_CODE[code]]: message });
            } else if ([403, 409].includes(status)) {
                /* The order moved on (or this viewer lost the action): nothing
                   was recorded. Re-read it so the buttons follow the server. */
                toast.error(message);
                invalidateOrderCapacityViews();
                onStale?.();
            } else {
                setErrors({ form: message });
            }
        } finally {
            saving.current = false;
            setBusy(false);
        }
    };

    const subject = [order?.order_no ? `Order ${order.order_no}` : 'Order', order?.vendor_name].filter(Boolean).join(' · ');

    return (
        <FormDrawer
            open={open}
            title="Mark order dispatched"
            sub={subject}
            onClose={onClose}
            width="var(--drawer-w-responsive)"
            initialFocusRef={referenceRef}
            isDirty={dirty}
            busy={busy}
            discardTitle="Discard this dispatch?"
            discardMessage="Nothing has been recorded yet. Discard the reference and details you entered?"
            footer={({ requestClose }) => (
                <>
                    <AppButton variant="secondary" onClick={requestClose} disabled={busy}>Close</AppButton>
                    <AppButton variant="primary" icon={<IconTruck size={14} />} onClick={submit} loading={busy}>
                        Mark dispatched
                    </AppButton>
                </>
            )}
        >
            <form
                noValidate
                style={{ display: 'grid', gap: 'var(--space-4)' }}
                onSubmit={(event) => { event.preventDefault(); submit(); }}
            >
                <p style={{ margin: 0, fontSize: 'var(--fs-sm)', color: 'var(--text-soft)', overflowWrap: 'anywhere' }}>
                    {isVendor
                        ? 'Record when the pieces left and the courier or challan number. The showroom sees the order as in transit.'
                        : `Record the dispatch on behalf of ${order?.vendor_name || 'the vendor'}. The order shows as in transit.`}
                    {' '}The pieces stay committed until a receipt is verified in stock.
                </p>
                <AppInput
                    ref={referenceRef}
                    label="Dispatch reference"
                    value={draft.reference}
                    onChange={(value) => update('reference', value)}
                    maxLength={REFERENCE_MAX}
                    hint="Courier or challan number, 3 to 200 characters."
                    error={errors.reference}
                    disabled={busy}
                    autoComplete="off"
                    required
                />
                <AppInput
                    label="Dispatch date and time (IST)"
                    type="datetime-local"
                    value={draft.at}
                    onChange={(value) => update('at', value)}
                    min={earliestMin}
                    max={toIstInputValue(new Date())}
                    hint="Optional. Leave as it is to record the time you save; it cannot be later than now or before the vendor’s confirmation."
                    error={errors.at}
                    disabled={busy}
                />
                <AppTextarea
                    label="Remarks"
                    value={draft.remarks}
                    onChange={(value) => update('remarks', value)}
                    rows={3}
                    maxLength={REMARKS_MAX}
                    hint="Optional. Recorded on the order timeline with your name."
                    error={errors.remarks}
                    disabled={busy}
                />
                {errors.form && (
                    <p style={{ margin: 0, color: 'var(--danger)', overflowWrap: 'anywhere' }} role="alert">{errors.form}</p>
                )}
            </form>
        </FormDrawer>
    );
};

export default DispatchOrderDrawer;
