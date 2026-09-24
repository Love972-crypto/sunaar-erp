import { Button, IconButton } from '../../anvatrix/Button.jsx';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconDownload, IconUpload, IconFile } from './Icons.jsx';

import { ConfirmDialog } from './ConfirmDialog.jsx';
import { EmptyState, Pager, RecordList } from '../../anvatrix/Data.jsx';
import { useDialogFocus } from '../../hooks/useDialogFocus.js';
import { useCompactView } from '../shared/useCompactView.js';
import { cleanUiText, getApiErrorMessage } from '../../utils/errorText.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';

// onUpload must reject failures. Returning { inserted, updated, errors, total }
// lets callers keep partial results reviewable; legacy close-on-success callers
// remain supported. Only row number/message are rendered, never source payloads.
export const BulkUploadDialog = ({ open, title, templateNote, acceptedColumns = [], maxFileBytes, onClose, onDownloadTemplate, onUpload, uploadState, onUploadReset }) => {
  const id = useId();
  const [file, setFile] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [operation, setOperation] = useState('');
  const [localFailure, setFailure] = useState('');
  const [localResult, setResult] = useState(null);
  const [discard, setDiscard] = useState(false);
  const [errorPage, setErrorPage] = useState(1);
  const pending = useRef(false);
  const dialogRef = useRef(null);
  const fileRef = useRef(null);
  const chooseRef = useRef(null);
  const statusRef = useRef(null);
  const failureRef = useRef(null);
  const compact = useCompactView();
  // Optional actor-owned state lets a caller restore an in-flight upload or
  // its safe result. The File itself always belongs to this mounted dialog.
  const externalPending = useRef(false);
  externalPending.current = Boolean(uploadState?.pending);
  const isPending = () => pending.current || externalPending.current;
  const result = uploadState ? uploadState.result : localResult;
  const failure = localFailure || uploadState?.failure || '';
  const busy = Boolean(operation || uploadState?.pending);
  const close = () => {
    if (isPending()) return;
    if (file && !result) setDiscard(true);else
    onClose?.();
  };
  useDialogFocus({ open, containerRef: dialogRef, onClose: close, initialFocusRef: chooseRef, busy });
  useEffect(() => {
    if (!open) return;
    setFile(null);setDragOver(false);setOperation('');setFailure('');setResult(null);setDiscard(false);setErrorPage(1);
  }, [open]);
  useEffect(() => {if (open && !busy) (failure ? failureRef : result ? statusRef : null)?.current?.focus();}, [open, busy, failure, result]);
  useEffect(() => {
    if (!open) return undefined;
    const unload = (event) => {if (isPending() || file && !result) {event.preventDefault();event.returnValue = '';}};
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [open, file, result]);

  const selectFile = (selected) => {
    if (isPending() || !selected) return;
    if (!/\.(csv|xlsx|xls)$/i.test(selected.name)) {setFailure('Choose a CSV or Excel file (.csv, .xlsx or .xls).');return;}
    if (!selected.size) {setFailure('This file is empty. Choose a completed CSV or Excel file.');return;}
    if (maxFileBytes && selected.size > maxFileBytes) {setFailure('This file exceeds the size limit shown above. Choose a smaller file.');return;}
    onUploadReset?.();setFile(selected);setFailure('');setResult(null);setErrorPage(1);
  };
  const choose = () => {if (!isPending()) {fileRef.current.value = '';fileRef.current.click();}};
  const download = async () => {
    if (isPending()) return;
    pending.current = true;setOperation('template');setFailure('');
    try {await onDownloadTemplate?.();}
    catch (error) {setFailure(getApiErrorMessage(error, 'Template download failed. Try again.'));} finally
    {pending.current = false;setOperation('');}
  };
  const submit = async () => {
    if (!file || isPending() || result) return;
    pending.current = true;setOperation('upload');setFailure('');
    try {
      const response = await onUpload(file);
      // Legacy callers own their success close and sometimes swallow a
      // rejection. A void return must not fabricate a completed result
      // or disable their existing retry path.
      setResult(response && typeof response === 'object' ? response : null);
      setErrorPage(1);
    }
    catch (error) {setFailure(getApiErrorMessage(error, 'Upload failed. Your selected file is retained. Try again.'));} finally
    {pending.current = false;setOperation('');}
  };
  if (!open) return null;
  const count = (value) => value == null || value === '' || !Number.isFinite(Number(value)) ? 'Not reported' : new Intl.NumberFormat('en-IN').format(Number(value));
  const rowErrors = Array.isArray(result?.errors) ? result.errors : [];
  const errors = rowErrors.map((row, index) => ({ id: index, row: row?.row ?? 'Not reported', message: cleanUiText(typeof row === 'string' ? row : row?.message || row?.error, 'This row could not be imported.') }));
  const sheet = compact;
  return createPortal(<>
        <div
      className={`ax-scrim ax-overlay ax-bulk-upload-scrim${sheet ? ' ax-scrim-sheet' : ''}`}
      data-state="open"
      role="presentation"
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
            <div
        ref={dialogRef}
        className={`ax-modal ax-bulk-upload${sheet ? ' ax-modal-sheet' : ''}`}
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-description`}
        aria-busy={busy || undefined}
        tabIndex={-1}>
                {sheet ? <div className="ax-sheet-grip" aria-hidden="true" /> : null}
                <header className="ax-modal-head bulk-upload-head">
                    <h2 id={`${id}-title`} className="ax-modal-title">{title}</h2>
                    {sheet ? null : (
                      <IconButton label="Close upload" variant="outline" onClick={close} disabled={busy} icon="close" />
                    )}
                </header>
                <div className="ax-modal-body bulk-upload-body">
                    <p id={`${id}-description`}>{templateNote || 'Download the template, fill its columns, then upload the completed file.'}</p>
                    {uploadState?.pending && !file && <p role="status">Your upload is still running. Its result will appear here. Selected files are not restored after navigation.</p>}
                    <section className="bulk-upload-step" aria-label="Upload template">
                        <h4>1. Download template</h4>
                        {acceptedColumns.length > 0 && <p>Expected columns: {acceptedColumns.join(', ')}.</p>}
                        <Button label="Download .csv template" variant="secondary" onClick={download} disabled={busy} loading={operation === 'template'} icon={<IconDownload size={13} />} />
                    </section>
                    <section className="bulk-upload-step" aria-label="Choose upload file">
                        <h4>2. Choose the completed file</h4><p>Supports .csv, .xlsx and .xls{maxFileBytes ? ` · Maximum ${new Intl.NumberFormat('en-IN').format(maxFileBytes / 1024 / 1024)} MB` : ''}.</p>
                        <div className={`bulk-upload-drop${dragOver ? ' is-over' : ''}`} onDragOver={(event) => {event.preventDefault();if (!isPending()) setDragOver(true);}}
            onDragLeave={() => setDragOver(false)} onDrop={(event) => {event.preventDefault();setDragOver(false);if (isPending()) return;if (event.dataTransfer.files?.length > 1) {setFailure('Choose one file per upload.');return;}selectFile(event.dataTransfer.files?.[0]);}}>
                            <IconFile size={20} />
                            <p className="bulk-upload-filename" aria-live="polite">{file ? file.name : 'Drop one file here or use Choose file.'}</p>
                            {file && <p>{new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(file.size < 1024 ? file.size : file.size / 1024)} {file.size < 1024 ? 'bytes' : 'KB'}</p>}
                            <Button label={file ? 'Choose another file' : 'Choose file'} ref={chooseRef} variant="secondary" onClick={choose} disabled={busy} />
                            {file && !result && <Button label="Remove file" variant="ghost" disabled={busy} onClick={() => {if (!isPending()) {onUploadReset?.();setFile(null);setFailure('');fileRef.current.value = '';}}} />}
                            <input ref={fileRef} type="file" hidden disabled={busy} accept=".csv,.xlsx,.xls" onChange={(event) => selectFile(event.target.files?.[0])} aria-label="Upload file" />
                        </div>
                    </section>
                    {failure && <p ref={failureRef} tabIndex={-1} role="alert" className="bulk-upload-failure">{failure}</p>}
                    {result && <section ref={statusRef} tabIndex={-1} className="bulk-upload-result" aria-label="Upload result">
                        <h4>{rowErrors.length ? 'Upload finished with row errors' : 'Upload result'}</h4>
                        <>
                            <p role="status">Inserted: {count(result.inserted)} · Updated: {count(result.updated)} · Row errors: {count(Array.isArray(result.errors) ? result.errors.length : null)}</p>
                            {result.skipped != null && <p>Skipped: {count(result.skipped)}.</p>}
                            {result.total != null && <p>File rows: {count(result.total)}.</p>}
                            {rowErrors.length > 0 && <>
                                <p>Review the reported totals and correct the listed rows before choosing the file again.</p>
                                <RecordList
                  items={errors.
                  slice((errorPage - 1) * PAGINATION_PAGE_SIZE, errorPage * PAGINATION_PAGE_SIZE).
                  map((row) => ({
                    id: row.id,
                    title: `File row ${row.row}`,
                    facts: [{ k: 'Issue', v: row.message || 'Not recorded' }]
                  }))}
                  empty="No row errors" />
                
                                {!errors.length ?
                <EmptyState title="No row errors" body="Every uploaded row was accepted." /> :
                null}
                                <Pager
                  page={errorPage}
                  pages={Math.max(1, Math.ceil(errors.length / PAGINATION_PAGE_SIZE))}
                  records={errors.length}
                  recordLabel="Records"
                  onGo={setErrorPage} />
                
                            </>}
                        </>
                    </section>}
                </div>
                <footer className="ax-modal-foot bulk-upload-actions">
                    <Button label={result ? 'Done' : 'Cancel'} variant="secondary" onClick={close} disabled={busy} />
                    {!result && <Button label="Upload" variant="primary" onClick={submit} disabled={!file || busy} loading={operation === 'upload' || Boolean(uploadState?.pending)} icon={<IconUpload size={13} />} />}
                </footer>
            </div>
        </div>
        <ConfirmDialog open={discard} title="Discard selected upload?" message="The selected file has not completed an upload. Closing will clear this selection."
    confirmLabel="Discard file" cancelLabel="Keep file" onCancel={() => setDiscard(false)} onConfirm={() => {setDiscard(false);onClose?.();}} />
    </>, document.body);
};
export default BulkUploadDialog;
