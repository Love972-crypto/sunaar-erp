import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
    IconX, IconDownload, IconUpload, IconFile,
} from './Icons.jsx';
import AppButton from '../shared/AppButton.jsx';
import { useModalFocus } from '../../hooks/useModalFocus.js';
import { cleanUiText, getApiErrorMessage } from '../../utils/errorText.js';
import { downloadCsv, toCsv } from '../../utils/csv.js';
import './form-overlays.css';

/**
 * Two-step bulk upload modal.
 *
 * Props:
 *   open                - boolean
 *   title               - string ("Bulk Upload - Branches")
 *   templateNote        - optional sub-line under the title
 *   acceptedColumns     - array of strings, shown as expected headers chip
 *   onClose             - () => void
 *   onDownloadTemplate  - () => void
 *   onUpload            - async (file) => any
 */
export const BulkUploadDialog = ({
    open, title, templateNote,
    acceptedColumns = [],
    onClose, onDownloadTemplate, onUpload,
}) => {
    const [file, setFile]         = useState(null);
    const [dragOver, setDragOver] = useState(false);
    const [busy, setBusy]         = useState(false);
    const [downloading, setDownloading] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState(null);
    const operationRef = useRef(false);
    const downloadRef = useRef(false);
    const sessionRef = useRef(0);
    const fileRef = useRef(null);
    const dialogRef = useRef(null);
    const closeRef = useRef(null);
    const id = useId();
    useModalFocus({ open, surfaceRef: dialogRef, onClose, busy, initialFocusRef: closeRef });

    useEffect(() => {
        sessionRef.current += 1;
        operationRef.current = false;
        downloadRef.current = false;
        if (!open) return;
        setFile(null); setBusy(false); setDownloading(false); setError(''); setResult(null);
        return () => { sessionRef.current += 1; };
    }, [open]);

    if (!open) return null;

    const close = () => { if (!operationRef.current) onClose?.(); };

    const chooseFile = (selected) => {
        if (operationRef.current) return;
        setError(''); setResult(null);
        if (!selected) { setFile(null); return; }
        if (!/\.(csv|xlsx|xls)$/i.test(selected.name) || selected.size === 0) {
            setFile(null);
            setError(selected.size === 0 ? 'This file is empty. Choose a completed template.' : 'Choose a CSV or Excel file (.csv, .xlsx or .xls).');
            return;
        }
        setFile(selected);
    };

    const onDrop = (e) => {
        e.preventDefault(); setDragOver(false);
        if (operationRef.current) return;
        const f = e.dataTransfer.files?.[0];
        if (f) chooseFile(f);
    };

    const submit = async () => {
        if (!file || operationRef.current || result) return;
        operationRef.current = true;
        const session = sessionRef.current;
        setBusy(true);
        setError('');
        try {
            const receipt = await onUpload(file);
            if (session === sessionRef.current && receipt?.summary) setResult(receipt);
        } catch (failure) {
            if (session === sessionRef.current) setError(getApiErrorMessage(failure, 'Upload failed. Your file is still selected. Try again.'));
        } finally {
            if (session === sessionRef.current) { operationRef.current = false; setBusy(false); }
        }
    };

    const downloadTemplate = async () => {
        if (downloadRef.current) return;
        downloadRef.current = true;
        const session = sessionRef.current;
        setDownloading(true); setError('');
        try { await onDownloadTemplate?.(); }
        catch (failure) { if (session === sessionRef.current) setError(getApiErrorMessage(failure, 'Could not download the template. Try again.')); }
        finally { if (session === sessionRef.current) { downloadRef.current = false; setDownloading(false); } }
    };
    const resultErrors = Array.isArray(result?.errors) ? result.errors : [];

    return createPortal(
        <div className="modal-scrim" onClick={close}>
            <div ref={dialogRef} className="modal-card glass bulk-modal" onClick={(e) => e.stopPropagation()}
                role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`}
                aria-busy={busy || undefined} tabIndex={-1}>
                <AppButton ref={closeRef} variant="ghost" className="modal-x" onClick={close}
                    aria-label="Close" disabled={busy} icon={<IconX size={16}/>} />

                <h3 className="modal-title" id={`${id}-title`}>{title}</h3>
                <p className="modal-body" id={`${id}-description`}>
                    {templateNote || 'Only files that match this template are accepted. Download the template, fill it, then upload it.'}
                </p>

                {/* Step 1 - Download template */}
                <div className="bulk-step">
                    <div className="bulk-step-num">1</div>
                    <div className="bulk-step-body">
                        <div className="bulk-step-title">Download template</div>
                        <p className="bulk-step-sub">Follow the exact template structure.</p>
                        {acceptedColumns.length > 0 && (
                            <div className="bulk-cols">
                                {acceptedColumns.map((c) => (
                                    <span key={c} className="bulk-col-pill">{c}</span>
                                ))}
                            </div>
                        )}
                        <AppButton
                            variant="ghost"
                            size="sm"
                            onClick={downloadTemplate}
                            loading={downloading}
                            disabled={busy}
                            icon={<IconDownload size={13}/>}
                            style={{ marginTop: 'var(--space-3)' }}
                        >
                            Download .csv template
                        </AppButton>
                    </div>
                </div>

                {/* Step 2 - Upload */}
                <div className="bulk-step">
                    <div className="bulk-step-num">2</div>
                    <div className="bulk-step-body" style={{ width: '100%' }}>
                        <div className="bulk-step-title">Upload filled file</div>
                        <p className="bulk-step-sub">Supports <b>.csv</b>, <b>.xlsx</b>, <b>.xls</b>.</p>

                        <AppButton variant="secondary" disabled={busy}
                             className={`drop-zone ${dragOver ? 'is-over' : ''} ${file ? 'is-filled' : ''}`}
                             aria-label={file ? `Change selected file: ${file.name}` : 'Choose file to upload'}
                             onClick={() => fileRef.current?.click()}
                             onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                             onDragLeave={() => setDragOver(false)}
                             onDrop={onDrop}>
                            <IconFile size={20} />
                            {file ? (
                                <>
                                    <span className="dz-name">{file.name}</span>
                                    <span className="dz-meta">{(file.size / 1024).toFixed(1)} KB - Click to change</span>
                                </>
                            ) : (
                                <>
                                    <span className="dz-name">Drag &amp; drop a file here</span>
                                    <span className="dz-meta">or click to choose</span>
                                </>
                            )}
                        </AppButton>
                            <input ref={fileRef} type="file" hidden accept=".csv,.xlsx,.xls" disabled={busy}
                                   onChange={(e) => chooseFile(e.target.files?.[0] || null)} />
                    </div>
                </div>

                {error && <p className="form-operation-error" role="alert">{error}</p>}
                {result && <section className="bulk-upload-result" aria-label="Upload result" role="status">
                    <strong>{result.summary}</strong>
                    {resultErrors.length > 0 && <>
                        <p>Correct the reported rows, then choose the corrected file.</p>
                        <ul>{resultErrors.slice(0, 5).map((item, index) => <li key={`${item.row}-${index}`}>
                            {item.row != null ? `Row ${item.row}: ` : ''}{cleanUiText(item.message || item.error, 'This row needs correction.')}
                        </li>)}</ul>
                        <AppButton variant="secondary" icon={<IconDownload size={13}/>} onClick={() => downloadCsv('upload-row-errors.csv', toCsv(resultErrors.map(item => ({ row: item.row, message: cleanUiText(item.message || item.error, 'This row needs correction.') })), [{ key: 'row', label: 'Row' }, { key: 'message', label: 'Issue' }]))}>
                            Download all {resultErrors.length} issues
                        </AppButton>
                    </>}
                </section>}
                <div className="modal-actions">
                    <AppButton
                        variant="ghost"
                        onClick={close}
                        disabled={busy}
                        icon={<IconX size={13}/>}
                    >
                        {result ? 'Close' : 'Cancel'}
                    </AppButton>
                    <AppButton
                        variant="primary"
                        onClick={submit}
                        disabled={!file || busy || !!result}
                        loading={busy}
                        icon={<IconUpload size={13}/>}
                    >
                        Upload
                    </AppButton>
                </div>
            </div>
        </div>,
        document.body,
    );
};

export default BulkUploadDialog;
