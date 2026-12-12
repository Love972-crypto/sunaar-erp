import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../../anvatrix/Button.jsx';
import { Drawer } from '../../../anvatrix/Chrome.jsx';
import { Banner, SkeletonRows } from '../../../anvatrix/Data.jsx';
import { TextField } from '../../../anvatrix/Fields.jsx';
import { IconPhone } from '../../../components/ui/Icons.jsx';
import { crmApi } from '../../../api/crm.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { VerifiedDial } from './VerifiedDial.jsx';
import { getApiErrorMessage } from '../../../utils/errorText.js';
import { customerCalendarDate } from './customerDisplay.js';

const PdfViewer = lazy(() => import('../../training/TrainingPdfViewer.jsx'));
const FILE_TYPES = '.jpg,.jpeg,.png,.webp,.pdf,.mp3,.wav,.m4a,.aac,.ogg,.webm,.mp4,image/jpeg,image/png,image/webp,application/pdf,audio/mpeg,audio/wav,audio/mp4,audio/aac,audio/ogg,audio/webm,video/webm,video/mp4';

function validLink(text) {
    try {
        const url = new URL(text);
        return url.protocol === 'https:' && !url.username && !url.password;
    } catch { return false; }
}

export function WishEvidence({ record, loadAttachment = crmApi.wishAttachment, attachmentAction = 'View attachment' }) {
    const { fileName, contentType, privateLink } = record.evidence || {};
    const [opened, setOpened] = useState(false);
    const [preview, setPreview] = useState(null);
    const [error, setError] = useState('');
    useEffect(() => {
        if (!opened || !fileName) return;
        const controller = new AbortController();
        let url;
        setError('');
        loadAttachment(record.id, controller.signal).then((blob) => {
            if (controller.signal.aborted) return;
            url = URL.createObjectURL(blob);
            setPreview({ url });
        }).catch(() => {
            if (!controller.signal.aborted) {
                setOpened(false);
                setError('The attachment could not be opened. Try again.');
            }
        });
        return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
    }, [record.id, fileName, opened, loadAttachment]);
    return <div className="customer360-cell">
        {fileName && <>
            <span>{fileName}</span>
            {!opened && <Button label={attachmentAction} variant="secondary" onClick={() => setOpened(true)} />}
            {opened && !preview && <p role="status">Opening attachment…</p>}
            {preview && (contentType?.startsWith('image/') ? <img src={preview.url} alt={fileName} style={{ maxWidth: '100%', height: 'auto' }} />
                : contentType?.startsWith('audio/') ? <audio src={preview.url} controls aria-label={fileName} preload="metadata"
                    style={{ width: '100%', minWidth: 0, height: 'var(--control-height-lg)', minHeight: 'var(--control-height-lg)' }} />
                : contentType?.startsWith('video/') ? <video src={preview.url} controls playsInline aria-label={fileName} preload="metadata"
                    style={{ width: '100%', minWidth: 0, aspectRatio: '16 / 9', minHeight: 'calc(var(--control-height-lg) * 2)', objectFit: 'contain' }} />
                : <Suspense fallback={<p role="status">Opening document…</p>}><PdfViewer source={preview} title={fileName} /></Suspense>)}
        </>}
        {error && <p role="alert" className="customer360-error">{error}</p>}
        {privateLink && validLink(privateLink) && <a className="celeb-tel" href={privateLink} target="_blank" rel="noopener noreferrer">Open private link</a>}
        {!privateLink && !fileName && <p className="customer360-note">No attachment or link added.</p>}
    </div>;
}

export function OccasionWish({ customer, occasion, employeeId, readOnly = false, onClose, onSaved }) {
    const inputId = useId();
    const input = useRef(null);
    const submitting = useRef(false);
    const key = useRef(null);
    const [file, setFile] = useState(null);
    const [link, setLink] = useState('');
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const [receipt, setReceipt] = useState(null);
    const query = useApiQuery(['crm', 'occasion-wish', employeeId, occasion],
        ({ signal }) => crmApi.occasionWish(occasion, { signal }), { retry: false, gcTime: 0, staleTime: 0 });
    const record = receipt || (!query.refreshError && query.data);
    const wished = record?.call_status === 'wished';
    const number = String(record?.mobile || '').replace(/[\s().-]/g, '');
    const callable = /^\+?\d{6,15}$/.test(number);
    const changeFile = (selected) => {
        input.current.value = '';
        if (!selected) return;
        if (!selected.size || selected.size > 10 * 1024 * 1024) {
            setError('Choose a non-empty file up to 10 MB.');
            return;
        }
        setFile(selected);
        setError('');
    };
    async function markWished() {
        if (!record || wished || readOnly || submitting.current) return;
        const privateLink = link.trim();
        if (privateLink && !validLink(privateLink)) {
            setError('Enter an HTTPS link without a username or password.');
            return;
        }
        submitting.current = true;
        setSaving(true);
        setError('');
        try {
            key.current ||= Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
            const saved = await crmApi.markOccasionWished(occasion, { requestKey: key.current, attachment: file, privateLink });
            if (saved?.call_status !== 'wished') throw new Error('ERP could not confirm the wish.');
            setReceipt(saved);
            setFile(null);
            setLink('');
            onSaved?.();
        } catch (problem) {
            setError(problem.response ? getApiErrorMessage(problem, 'ERP could not confirm the wish.')
                : 'ERP has not confirmed this wish. Reconnect and tap Mark Wished to retry.');
            if ([403, 404, 409].includes(problem.response?.status)) void query.refetch();
        } finally {
            submitting.current = false;
            setSaving(false);
        }
    }
    return <Drawer open title={customer} sub={customerCalendarDate(occasion.celebrationDate)} onClose={onClose}
        isDirty={!wished && Boolean(file || link.trim())} busy={saving}
        footer={wished || readOnly ? <Button label="Done" onClick={onClose} />
            : record ? <Button label={saving ? 'Saving…' : 'Mark Wished'} icon="check" block loading={saving} onClick={markWished} /> : null}>
        <div className="customer360-form">
            {query.loading && !record && <SkeletonRows count={2} />}
            {query.refreshError && !receipt && <Banner tone="danger" title="Wish details unavailable" body={query.refreshError}
                action={<Button label="Retry" variant="secondary" onClick={query.refetch} />} />}
            {wished ? <>
                <p role="status"><strong>Wished</strong>{' · Saved in ERP'}</p>
                <WishEvidence record={record} />
            </> : record && (readOnly ? <p role="status">No wish recorded for this occasion.</p> : <>
                {callable ? <VerifiedDial label="Call customer" icon={<IconPhone size={18} />} variant="secondary" disabled={saving}
                    loadNumber={async signal => (await crmApi.occasionWish(occasion, { signal })).mobile}
                    onUnavailable={() => { void query.refetch(); }} />
                    : <p className="customer360-note">No callable number in ERP.</p>}
                <div className="ax-field">
                    <label className="ax-field-label" htmlFor={inputId}>Call or wish attachment (optional)</label>
                    <input ref={input} id={inputId} hidden type="file" accept={FILE_TYPES} disabled={saving}
                        onChange={(event) => changeFile(event.target.files?.[0])} />
                    <Button label={file ? 'Change attachment' : 'Choose attachment'} variant="secondary" disabled={saving} onClick={() => input.current.click()} />
                    {file && <div className="customer360-cell"><span>{file.name}</span><Button label="Remove attachment"
                        variant="ghost" size="sm" disabled={saving} onClick={() => { setFile(null); setError(''); }} /></div>}
                    <small className="ax-field-help">Photo, PDF, audio or video · up to 10 MB</small>
                </div>
                <TextField label="Private link (optional)" value={link} type="url" inputMode="url" autoComplete="off" autoCapitalize="none"
                    placeholder="https://" maxLength={2048} disabled={saving} onChange={(value) => { setLink(value); setError(''); }}
                    help="Use a link restricted to the people who may view it." />
            </>)}
            {error && <p className="customer360-error" role="alert">{error}</p>}
        </div>
    </Drawer>;
}
