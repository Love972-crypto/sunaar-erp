import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
    IconX, IconDownload, IconUpload, IconFile,
} from './Icons.jsx';
import AppButton from '../shared/AppButton.jsx';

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
    const fileRef = useRef(null);

    useEffect(() => {
        if (!open) return;
        setFile(null); setBusy(false);
        const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose?.(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open]); // eslint-disable-line

    if (!open) return null;

    const close = () => { if (!busy) onClose?.(); };

    const onDrop = (e) => {
        e.preventDefault(); setDragOver(false);
        const f = e.dataTransfer.files?.[0];
        if (f && /\.(csv|xlsx|xls)$/i.test(f.name)) setFile(f);
    };

    const submit = async () => {
        if (!file || busy) return;
        setBusy(true);
        try { await onUpload(file); }
        finally { setBusy(false); }
    };

    return createPortal(
        <div className="modal-scrim" onClick={close}>
            <div className="modal-card glass bulk-modal" onClick={(e) => e.stopPropagation()} role="dialog">
                <button className="modal-x" onClick={close} aria-label="Close" disabled={busy}>
                    <IconX size={16}/>
                </button>

                <h3 className="modal-title">{title}</h3>
                <p className="modal-body" style={{ marginBottom: 18 }}>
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
                            onClick={onDownloadTemplate}
                            icon={<IconDownload size={13}/>}
                            style={{ marginTop: 12 }}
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

                        <div className={`drop-zone ${dragOver ? 'is-over' : ''} ${file ? 'is-filled' : ''}`}
                             onClick={() => fileRef.current?.click()}
                             onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                             onDragLeave={() => setDragOver(false)}
                             onDrop={onDrop}>
                            <IconFile size={20} />
                            {file ? (
                                <>
                                    <div className="dz-name">{file.name}</div>
                                    <div className="dz-meta">{(file.size / 1024).toFixed(1)} KB - Click to change</div>
                                </>
                            ) : (
                                <>
                                    <div className="dz-name">Drag &amp; drop a file here</div>
                                    <div className="dz-meta">or click to choose</div>
                                </>
                            )}
                            <input ref={fileRef} type="file" hidden accept=".csv,.xlsx,.xls"
                                   onChange={(e) => setFile(e.target.files?.[0] || null)} />
                        </div>
                    </div>
                </div>

                <div className="modal-actions">
                    <AppButton
                        variant="ghost"
                        onClick={close}
                        disabled={busy}
                        icon={<IconX size={13}/>}
                    >
                        Cancel
                    </AppButton>
                    <AppButton
                        variant="primary"
                        onClick={submit}
                        disabled={!file || busy}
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
